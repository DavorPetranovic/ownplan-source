/**
 * The host frame of a wall opening (v81, doors and windows as object types):
 * where an opening object type's local frame sits in the world. Derived, never
 * stored.
 *
 * The convention the type author sees in the Object Editor: origin at the
 * hinge-side jamb, mid wall thickness, sill level; +X along the opening, +Y
 * toward the swing side (`normalLeft(dir)`, the side `doorSwingSymbol` swings
 * to), +Z up. `flipHinge` moves the origin to the span end and mirrors X;
 * `flipSwing` mirrors Y. The band centre honours the wall's justification
 * (baseline + n * (left - right) / 2), and the sill and head follow the exact
 * formula of the wall cut (`buildWallMesh`), so the body fills the hole.
 */
import { isFreeOpening, type SceneModel, type WallOpening } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { normalLeft } from '../geometry/vec2';
import { baseZOfWall, wallHeight, wallThickness } from '../model';
import { wallOffsets } from '../wall/outline';
import { freeOpeningDir, freeOpeningSpan, openingBaseZ, openingSpanPoints } from '../wall/openings';

export interface OpeningHostFrame {
  /** World plan point of the local origin: the hinge jamb at the band centre. */
  origin: Vec2;
  /** Direction of the wall run (radians, atan2 of the run direction). */
  angle: number;
  /** Local axis mirrors: X by `flipHinge`, Y by `flipSwing`. */
  scale: [1 | -1, 1 | -1];
  /** World Z of the sill (the local Z origin). */
  sillZ: number;
  /** Clear width along the run (mm). */
  width: number;
  /** Sill to head (mm). */
  height: number;
  /** Wall thickness (mm), or a free opening's nominal depth. */
  thickness: number;
  /** False for a free opening (v118): no wall band around it. */
  hosted: boolean;
}

/** The host frame of an opening, or null when its wall or span is invalid. */
export const openingHostFrame = (m: SceneModel, o: WallOpening): OpeningHostFrame | null => {
  if (isFreeOpening(o)) {
    // A free opening (v118): the same frame, built from its own centre, angle,
    // depth and storey. The width axis runs through the depth centre.
    if (!openingSpanPoints(m, o)) return null;
    const span = freeOpeningSpan(o);
    const dir = freeOpeningDir(o.free);
    const jamb = o.flipHinge ? span.end : span.start;
    const baseZ = openingBaseZ(m, o);
    const sillZ = baseZ + (o.sillHeight ?? 0);
    return {
      origin: [jamb[0], jamb[1]],
      angle: Math.atan2(dir[1], dir[0]),
      scale: [o.flipHinge ? -1 : 1, o.flipSwing ? -1 : 1],
      sillZ,
      width: o.width,
      height: baseZ + o.headHeight - sillZ,
      thickness: o.free.thickness,
      hosted: false,
    };
  }
  const w = m.walls[o.wallId];
  const span = openingSpanPoints(m, o);
  if (!w || !span) return null;
  const dx = span.end[0] - span.start[0];
  const dy = span.end[1] - span.start[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return null;
  const dir: Vec2 = [dx / len, dy / len];
  const n = normalLeft(dir);
  const thickness = wallThickness(m, w);
  const { left, right } = wallOffsets(w.justification, thickness);
  const c = (left - right) / 2;
  const jamb = o.flipHinge ? span.end : span.start;
  const baseZ = baseZOfWall(m, o.wallId);
  const h = wallHeight(m, w);
  const sillZ = baseZ + (o.sillHeight ?? 0);
  const headZ = baseZ + (o.headHeight ?? h); // absent head = full-height cut (wall/mesh.ts)
  return {
    origin: [jamb[0] + n[0] * c, jamb[1] + n[1] * c],
    angle: Math.atan2(dir[1], dir[0]),
    scale: [o.flipHinge ? -1 : 1, o.flipSwing ? -1 : 1],
    sillZ,
    width: o.width,
    height: headZ - sillZ,
    thickness,
    hosted: true,
  };
};

/** Map a local point of the frame to world coordinates. */
export const hostFramePoint = (f: OpeningHostFrame, x: number, y: number, z: number): [number, number, number] => {
  const lx = x * f.scale[0];
  const ly = y * f.scale[1];
  const cos = Math.cos(f.angle);
  const sin = Math.sin(f.angle);
  return [f.origin[0] + cos * lx - sin * ly, f.origin[1] + sin * lx + cos * ly, f.sillZ + z];
};
