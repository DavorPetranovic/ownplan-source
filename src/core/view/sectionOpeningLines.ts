/**
 * Opening lines in a section view (v81, 2026-11-21): the doors and
 * windows the section looks at, beyond its plane, drawn closed with their
 * panels' opening lines (openingObjects/motion.ts), solid where the panel opens
 * toward the viewer, dashed where it opens away; a slider's arrow is solid.
 *
 * A typed opening takes part when its wall runs along the section plane (its
 * run within about 14 degrees of the drawing's horizontal) and every line of
 * a panel lies beyond the plane and inside the far clip; an opening the plane
 * cuts is drawn in its cut. The lines sit 1 mm in front of the panel's body
 * (its slab) on the side the viewer sees, and the beyond bodies hide them
 * where nearer geometry stands in front (the HLR only resolves mesh edges, so
 * this pass tests each line against the same slab-clipped bodies: sampled,
 * every body but the opening's own parts). The host wall hides them too, but
 * only from more than its thickness nearer: the reveal around the hole cannot
 * hide the lines, a nearer run of the same wall can.
 *
 * Speed: the occluder triangles are indexed once per scene in a uniform
 * (h, v) grid, so a sample tests only the triangles of its cell, and each
 * opening first drops the bodies outside its own h, v and depth extent.
 *
 * Pure: everything is in section frame (h, v), like the rest of the content.
 */
import { isFreeOpening, type Id, type OpeningLinesMode, type SceneModel, type SectionLine } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { planeH, planeW } from '../geometry/meshSection';
import { isLayerHidden } from '../model';
import { hostFramePoint, openingHostFrame } from '../openingObjects/hostFrame';
import { OPENING_LINE_OFFSET, openingTypeMotion, panelOpeningLines } from '../openingObjects/motion';
import type { ElevationOpeningLines } from './project';
import { occluderIndex, type OccluderIndex } from './sectionOccluders';
import { sectionPlaneOf, type SectionScene } from './sectionScene';
import { type RenoContext, isRenoHidden } from '../renovation';

/** A wall runs along the plane when its direction is this close to the drawing's horizontal (cosine). */
const FACING_COS = 0.97;
/** Pieces each line is tested in for occlusion. */
const PIECES = 12;
/** A body hides a point only when it is this much nearer (mm). */
const DEPTH_EPS = 1;

/** True when triangle t covers (h, v) at a depth more than `margin` nearer than `w`. */
const hides = (X: OccluderIndex, t: number, h: number, v: number, w: number, margin: number): boolean => {
  const k = t * 3;
  const h0 = X.th[k];
  const h1 = X.th[k + 1];
  const h2 = X.th[k + 2];
  const v0 = X.tv[k];
  const v1 = X.tv[k + 1];
  const v2 = X.tv[k + 2];
  const det = (v1 - v2) * (h0 - h2) + (h2 - h1) * (v0 - v2);
  if (Math.abs(det) < 1e-9) return false;
  const a = ((v1 - v2) * (h - h2) + (h2 - h1) * (v - v2)) / det;
  const b = ((v2 - v0) * (h - h2) + (h0 - h2) * (v - v2)) / det;
  const c = 1 - a - b;
  if (a < -1e-9 || b < -1e-9 || c < -1e-9) return false;
  return a * X.tw[k] + b * X.tw[k + 1] + c * X.tw[k + 2] < w - margin;
};

/**
 * The opening lines a section view draws, in section frame (h, v). Empty
 * when `mode` is 'off', the line is degenerate or nothing beyond operates.
 */
export const sectionOpeningLines = (
  model: SceneModel,
  line: SectionLine,
  mode: OpeningLinesMode,
  scene: SectionScene,
  hiddenLayerIds: Record<Id, boolean> = {},
  reno: RenoContext | null = null,
): ElevationOpeningLines => {
  const out: ElevationOpeningLines = { solid: [], dashed: [] };
  const plane = sectionPlaneOf(line);
  if (mode === 'off' || !plane) return out;
  const far = plane.depth ?? Infinity;
  let X: OccluderIndex | null = null;
  // Per body, the serial of the opening that may be hidden by it (and, in hostOf, of the opening it hosts).
  let allowed: Int32Array | null = null;
  let hostOf: Int32Array | null = null;
  let serial = 0;
  for (const o of Object.values(model.openings ?? {})) {
    const type = o.typeId ? model.openingTypes?.[o.typeId] : undefined;
    if (!type) continue;
    // A free opening (v118) hides by its own layer and status; a hosted one by its wall's.
    const by = isFreeOpening(o) ? o : model.walls[o.wallId];
    if (!by || isLayerHidden(by.layerId, hiddenLayerIds) || isRenoHidden(by, reno)) continue;
    // Its own parts (sectionScene job ids) never hide it; a free opening has no host body.
    const hostId = isFreeOpening(o) ? undefined : o.wallId;
    const own = `${hostId ?? o.id}/${o.id}#`;
    const f = openingHostFrame(model, o);
    if (!f) continue;
    // Local +X and +Y in the world (the flips mirror them).
    const ex: Vec2 = [Math.cos(f.angle) * f.scale[0], Math.sin(f.angle) * f.scale[0]];
    const ey: Vec2 = [-Math.sin(f.angle) * f.scale[1], Math.cos(f.angle) * f.scale[1]];
    if (Math.abs(ex[0] * plane.h[0] + ex[1] * plane.h[1]) < FACING_COS) continue;
    const yAway = ey[0] * plane.n[0] + ey[1] * plane.n[1]; // > 0: local +Y points away from the viewer
    const motion = openingTypeMotion(type, { width: f.width, height: f.height, thickness: f.thickness }, o.values, model.parameters);
    if (motion.panels.length === 0) continue;
    // Every panel's lines in section frame (h, v, w); a panel the plane cuts or the far clip drops is left out.
    const drawn: { away: boolean; lines: [number, number, number][][] }[] = [];
    let hMin = Infinity;
    let hMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    let wMax = -Infinity;
    for (const panel of motion.panels) {
      // The body face the viewer sees, 1 mm toward the viewer.
      const y = yAway > 0 ? panel.slab[0] - OPENING_LINE_OFFSET : panel.slab[1] + OPENING_LINE_OFFSET;
      const lines = panelOpeningLines(panel, mode, y).map((pl) =>
        pl.map(([x, yy, z]): [number, number, number] => {
          const p = hostFramePoint(f, x, yy, z);
          return [planeH(plane, p[0], p[1]), p[2], planeW(plane, p[0], p[1])];
        }),
      );
      if (lines.some((pl) => pl.some((p) => !(p[2] > 0 && p[2] <= far)))) continue; // cut by the plane, or past the far clip
      for (const pl of lines)
        for (const [h, v, w] of pl) {
          hMin = Math.min(hMin, h);
          hMax = Math.max(hMax, h);
          vMin = Math.min(vMin, v);
          vMax = Math.max(vMax, v);
          wMax = Math.max(wMax, w);
        }
      drawn.push({ away: panel.openSide !== 0 && panel.openSide * yAway > 0, lines });
    }
    if (drawn.length === 0) continue;
    X ??= occluderIndex(scene);
    allowed ??= new Int32Array(X.ids.length);
    hostOf ??= new Int32Array(X.ids.length);
    const idx = X;
    const s = ++serial;
    // The bodies that can stand in front of this opening: overlapping its h, v extent, starting nearer than its far line.
    for (let b = 0; b < idx.ids.length; b++) {
      const k = b * 5;
      if (idx.bb[k + 1] < hMin || idx.bb[k] > hMax || idx.bb[k + 3] < vMin || idx.bb[k + 2] > vMax || idx.bb[k + 4] >= wMax - DEPTH_EPS) continue;
      const id = idx.ids[b];
      if (id.startsWith(own)) continue;
      allowed[b] = s;
      if (hostId !== undefined && id === hostId) hostOf[b] = s;
    }
    const hostMargin = f.thickness + DEPTH_EPS;
    const A = allowed;
    const Hst = hostOf;
    const visible = (h: number, v: number, w: number): boolean => {
      const i = Math.floor((h - idx.h0) / idx.ch);
      const j = Math.floor((v - idx.v0) / idx.cv);
      if (i < 0 || i >= idx.nh || j < 0 || j >= idx.nv) return true;
      const c = j * idx.nh + i;
      for (let n = idx.start[c]; n < idx.start[c + 1]; n++) {
        const t = idx.items[n];
        const b = idx.tBody[t];
        if (A[b] !== s) continue;
        const margin = Hst[b] === s ? hostMargin : DEPTH_EPS;
        const k = t * 5;
        if (idx.tb[k + 4] >= w - margin || h < idx.tb[k] || h > idx.tb[k + 1] || v < idx.tb[k + 2] || v > idx.tb[k + 3]) continue;
        if (hides(idx, t, h, v, w, margin)) return false;
      }
      return true;
    };
    for (const { away, lines } of drawn) {
      const target = away ? out.dashed : out.solid;
      for (const pl of lines)
        for (let i = 0; i + 1 < pl.length; i++) {
          const a = pl[i];
          const b = pl[i + 1];
          const at = (u: number): [number, number, number] => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
          // Keep the runs of pieces whose middles nothing nearer hides.
          let start: number | null = null;
          for (let k = 0; k <= PIECES; k++) {
            const shown = k < PIECES && visible(...at((k + 0.5) / PIECES));
            if (shown && start === null) start = k;
            if (!shown && start !== null) {
              const p = at(start / PIECES);
              const q = at(k / PIECES);
              target.push([
                [p[0], p[1]],
                [q[0], q[1]],
              ]);
              start = null;
            }
          }
        }
    }
  }
  return out;
};
