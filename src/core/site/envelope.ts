/**
 * The site's planning envelope (v93, gap G27): setback lines in plan and the
 * height check against natural ground.
 *
 * - **Setbacks**: each boundary edge may carry a distance; the buildable area
 *   is the lot minus a strip that deep along each such edge, and the setback
 *   lines are the parts of that area's outline lying on an edge's offset line.
 *   Strips run past their edge's ends (ten times the largest setback) so an
 *   obtuse corner meets its neighbour's line, as a half-plane would on a
 *   convex lot. The 2D difference goes through the polygon-boolean slot.
 * - **Breaches**: every vertex of every built solid against the natural ground
 *   directly below it plus the maximum height (the LEP reading, point-wise as
 *   `maxHeightAboveGroundMm`).
 *
 * Pure: no React, no three.js.
 */
import type { SceneModel, Terrain, Id, SetbackRole, SiteEnvelope, SiteEdgeSetback, SectionLine } from '../types';
import { buildingPlanBox } from '../view/elevations';
import { sectionNormal } from '../view/sectionLine';
import type { Vec2 } from '../geometry/vec2';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { naturalGroundSampler } from '../view/ground';
import { gatherSectionJobs } from '../view/sectionScene';
import { metresLabel, siteMaxHeight } from '../view/sectionEnvelope';

export { siteMaxHeight };
export { envelopeAfterBoundaryRewrite } from './edgeRemap';

/** One edge's setback line: its segments on the buildable outline and its caption. */
export interface SetbackLine {
  /** The boundary edge index (from `boundary[edge]` to the next vertex). */
  edge: number;
  role?: SetbackRole;
  distance: number;
  segments: [Vec2, Vec2][];
  label: string;
  /** Caption anchor: the middle of the setback strip beside the longest segment. */
  labelAt: Vec2;
  /** Caption direction (radians CCW), kept upright. */
  angle: number;
}

export const SETBACK_INK = '#b45309';
/** Paper-mm weight and dash of a printed setback line. */
export const SETBACK_WEIGHT = 0.25;
export const SETBACK_DASH = [3, 1.5];
/** Caption height on paper (mm). */
export const SETBACK_TEXT_HEIGHT = 2.5;

const ROLE_LABEL: Record<SetbackRole, string> = { front: 'FRONT', side: 'SIDE', rear: 'REAR' };
export const SETBACK_ROLES: SetbackRole[] = ['front', 'side', 'rear'];

/** The caption of a setback line: "FRONT SETBACK 6.0 m". */
export const setbackLabel = (role: SetbackRole | undefined, distance: number): string =>
  `${role ? `${ROLE_LABEL[role]} ` : ''}SETBACK ${metresLabel(distance)}`;

const signedArea = (r: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** The setback lines of a terrain's site boundary (empty when it carries none). */
export const setbackLines = (t: Terrain): SetbackLine[] => {
  const ring: Vec2[] = t.boundary.map((p) => [p[0], p[1]]);
  const n = ring.length;
  const edges = t.envelope?.edges ?? [];
  if (n < 3 || edges.length === 0) return [];
  const ccw = signedArea(ring) > 0;
  const specs: { i: number; d: number; role?: SetbackRole; a: Vec2; u: Vec2; nIn: Vec2; len: number }[] = [];
  for (let i = 0; i < n; i++) {
    const d = edges[i]?.distance;
    if (typeof d !== 'number' || !(d > 0)) continue;
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    const u: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const nIn: Vec2 = ccw ? [-u[1], u[0]] : [u[1], -u[0]];
    specs.push({ i, d, role: edges[i]?.role, a, u, nIn, len });
  }
  if (specs.length === 0) return [];
  const ext = 10 * Math.max(...specs.map((s) => s.d));
  const strips = specs.map(({ a, u, nIn, d, len }) => {
    const at = (s: number, o: number): Vec2 => [a[0] + u[0] * s + nIn[0] * o, a[1] + u[1] * s + nIn[1] * o];
    // A millimetre outside the boundary, so the strip never shares its edge.
    return { outer: [at(-ext, -1), at(len + ext, -1), at(len + ext, d), at(-ext, d)], holes: [] };
  });
  const r = polyBool('difference', [{ outer: ring, holes: [] }], strips);
  if (!r.ok) return [];

  const out: SetbackLine[] = [];
  for (const s of specs) {
    const off = (p: Vec2): number => (p[0] - s.a[0]) * s.nIn[0] + (p[1] - s.a[1]) * s.nIn[1];
    const tol = Math.max(1, s.d * 1e-6);
    const segs: [Vec2, Vec2][] = [];
    for (const piece of r.value)
      for (const rr of [piece.outer, ...piece.holes])
        for (let k = 0; k < rr.length; k++) {
          const p = rr[k];
          const q = rr[(k + 1) % rr.length];
          if (Math.abs(off(p) - s.d) < tol && Math.abs(off(q) - s.d) < tol && Math.hypot(q[0] - p[0], q[1] - p[1]) > tol)
            segs.push([p, q]);
        }
    if (segs.length === 0) continue;
    let best = segs[0];
    for (const g of segs) if (Math.hypot(g[1][0] - g[0][0], g[1][1] - g[0][1]) > Math.hypot(best[1][0] - best[0][0], best[1][1] - best[0][1])) best = g;
    const mid: Vec2 = [(best[0][0] + best[1][0]) / 2, (best[0][1] + best[1][1]) / 2];
    let angle = Math.atan2(s.u[1], s.u[0]);
    if (angle > Math.PI / 2 + 1e-9) angle -= Math.PI;
    else if (angle <= -Math.PI / 2 + 1e-9) angle += Math.PI;
    out.push({
      edge: s.i,
      ...(s.role ? { role: s.role } : {}),
      distance: s.d,
      segments: segs,
      label: setbackLabel(s.role, s.d),
      labelAt: [mid[0] - s.nIn[0] * (s.d / 2), mid[1] - s.nIn[1] * (s.d / 2)],
      angle,
    });
  }
  return out;
};

/**
 * The distance (mm) along a section line's viewing direction to the nearest
 * face of the building's plan box: where an elevation should read its ground
 * (the "Face" pick for `SectionLine.groundAt`). Null with no building, or
 * when the line stands inside the box.
 */
export const buildingFaceDistance = (m: SceneModel, line: Pick<SectionLine, 'a' | 'b' | 'side'>): number | null => {
  const box = buildingPlanBox(m);
  const n = sectionNormal(line);
  if (!box || !n) return null;
  const corners: Vec2[] = [
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.maxX, box.maxY],
    [box.minX, box.maxY],
  ];
  const d = Math.min(...corners.map((c) => (c[0] - line.a[0]) * n[0] + (c[1] - line.a[1]) * n[1]));
  return d > 0 ? Math.round(d) : null;
};

/** One solid that rises above the height plane. */
export interface EnvelopeBreach {
  solidId: Id;
  /** Greatest height above the plane (mm). */
  excess: number;
  /** Where (world x, y, z). */
  at: [number, number, number];
}

/**
 * Every built solid above the site's height plane, worst first: each mesh
 * vertex against natural ground directly below it plus the maximum height.
 * Empty when no terrain carries a maximum height.
 */
export const envelopeBreaches = (m: SceneModel, tolMm = 1): EnvelopeBreach[] => {
  const maxHeight = siteMaxHeight(m);
  if (maxHeight === null) return [];
  const zAt = naturalGroundSampler(m);
  const out: EnvelopeBreach[] = [];
  for (const job of gatherSectionJobs(m, {}, { terrains: false, imported: false, plants: false })) {
    let best: EnvelopeBreach | null = null;
    for (const mesh of job.meshes) {
      const p = mesh.positions;
      for (let i = 0; i < p.length; i += 3) {
        const g = zAt([p[i], p[i + 1]]);
        if (g === null) continue;
        const e = p[i + 2] - (g + maxHeight);
        if (e > tolMm && (!best || e > best.excess)) best = { solidId: job.solidId, excess: e, at: [p[i], p[i + 1], p[i + 2]] };
      }
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => b.excess - a.excess);
};

const finitePos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** A loaded envelope with malformed values dropped (v93); null when nothing valid is left. */
export const normalizeSiteEnvelope = (raw: unknown): SiteEnvelope | null => {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as { maxHeight?: unknown; edges?: unknown };
  const out: SiteEnvelope = {};
  if (finitePos(e.maxHeight)) out.maxHeight = e.maxHeight;
  if (Array.isArray(e.edges)) {
    const edges = e.edges.map((x): SiteEdgeSetback | null => {
      if (!x || typeof x !== 'object') return null;
      const r = x as { role?: unknown; distance?: unknown };
      const s: SiteEdgeSetback = {};
      if (typeof r.role === 'string' && (SETBACK_ROLES as string[]).includes(r.role)) s.role = r.role as SetbackRole;
      if (finitePos(r.distance)) s.distance = r.distance;
      return s.role || s.distance ? s : null;
    });
    if (edges.some((x) => x)) out.edges = edges;
  }
  return out.maxHeight || out.edges ? out : null;
};

/**
 * Keep per-edge setbacks on their edges when boundary vertex `newIndex` is
 * inserted (splitting edge `newIndex - 1`): both halves keep the setback.
 */
export const envelopeAfterVertexInsert = (t: Terrain, newIndex: number): void => {
  const edges = t.envelope?.edges;
  if (!edges) return;
  const split = edges[newIndex - 1] ?? null;
  while (edges.length < newIndex) edges.push(null);
  edges.splice(newIndex, 0, split ? { ...split } : null);
};

/**
 * Keep per-edge setbacks on their edges when boundary vertex `index` is
 * removed: the merged edge keeps the setback of the edge that ended there.
 */
export const envelopeAfterVertexDelete = (t: Terrain, index: number): void => {
  const edges = t.envelope?.edges;
  // Edge `index` starts at the removed vertex and goes; the edge before it
  // (the closing edge, for vertex 0) now runs on to the next vertex.
  if (!edges || index >= edges.length) return;
  edges.splice(index, 1);
};

/**
 * Set one boundary edge's setback (v93). A null patch, or one leaving neither
 * a role nor a positive distance, clears the edge; an envelope left empty is
 * removed.
 */
export const setEdgeSetback = (t: Terrain, edge: number, patch: SiteEdgeSetback | null): void => {
  if (edge < 0 || edge >= t.boundary.length) return;
  const env: SiteEnvelope = t.envelope ?? {};
  const edges = env.edges ?? [];
  while (edges.length <= edge) edges.push(null);
  const next: SiteEdgeSetback = patch ? { ...(edges[edge] ?? {}), ...patch } : {};
  if (!(typeof next.distance === 'number' && next.distance > 0)) delete next.distance;
  if (!next.role) delete next.role;
  edges[edge] = next.role || next.distance ? next : null;
  while (edges.length && !edges[edges.length - 1]) edges.pop();
  if (edges.length) env.edges = edges;
  else delete env.edges;
  if (env.edges || env.maxHeight) t.envelope = env;
  else delete t.envelope;
};

/** Set or clear (null) the site's maximum height above natural ground (mm, v93). */
export const setSiteMaxHeight = (t: Terrain, mm: number | null): void => {
  const env: SiteEnvelope = t.envelope ?? {};
  if (mm !== null && Number.isFinite(mm) && mm > 0) env.maxHeight = mm;
  else delete env.maxHeight;
  if (env.edges || env.maxHeight) t.envelope = env;
  else delete t.envelope;
};

/** v93 load pass on one terrain: keep a valid `ground` and `envelope`, drop the rest. */
export const normalizeTerrainEnvelope = (t: Terrain): void => {
  if (t.ground !== undefined && t.ground !== 'finished') delete t.ground;
  if (t.envelope !== undefined) {
    const env = normalizeSiteEnvelope(t.envelope);
    if (env) t.envelope = env;
    else delete t.envelope;
  }
};
