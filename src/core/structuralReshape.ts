/**
 * Reshaping a section profile without moving the members that draw with it.
 *
 * A member places its profile by a cardinal point of the (mirrored) rings'
 * bounding box (or their centroid, anchor 10), and `customSectionFromRings`
 * recentres a reshaped outline on its bounding box. So any reshape that changes
 * the bounding box moves the reference point inside the outline, and with the
 * member's reference line fixed the untouched part of the body would jump.
 * {@link holdMembersInPlace} moves each member's reference line by the world
 * image of that anchor shift, so every raw profile point stays where it was in
 * the world: the body keeps its place, the reference point follows the outline.
 */
import { DEFAULT_SECTION_PROFILE_ID, type Id, type SceneModel, type StructuralMember } from './types';
import type { Vec2 } from './geometry/vec2';
import { cardinalPointOf, type SectionRings } from './profiles/shapes';
import { resolveSectionProfile } from './profiles/resolve';
import { DEFAULT_BEAM_ANCHOR, DEFAULT_COLUMN_ANCHOR, structuralFrame } from './structural';

/** The members whose profile resolves to `profileId` (a dangling id counts for the profile it falls back to). */
export const sectionProfileUsers = (m: Pick<SceneModel, 'sectionProfiles' | 'structuralMembers'>, profileId: Id): StructuralMember[] =>
  Object.values(m.structuralMembers ?? {}).filter((x) => resolveSectionProfile(m, x.sectionProfileId).id === profileId);

/**
 * Whether reshaping `x`'s section must copy its profile first, so no other
 * member changes: another member draws it, or it is the default profile, a
 * catalogue size or the built-in stand-in (not in the model's table).
 */
export const reshapeCopiesProfile = (m: Pick<SceneModel, 'sectionProfiles' | 'structuralMembers'>, x: StructuralMember): boolean => {
  const rec = resolveSectionProfile(m, x.sectionProfileId);
  if (rec.id === DEFAULT_SECTION_PROFILE_ID || !!rec.catalogueKey || m.sectionProfiles?.[rec.id] !== rec) return true;
  return sectionProfileUsers(m, rec.id).some((u) => u.id !== x.id);
};

const mirrored =(r: SectionRings, on: boolean | undefined): SectionRings => {
  if (!on) return r;
  const mir = (ring: Vec2[]): Vec2[] => ring.map(([x, y]): Vec2 => [-x, y]);
  return { outer: mir(r.outer), holes: r.holes.map(mir) };
};

/**
 * Move each of `members` so its body does not move when its profile's raw rings
 * change from `before` to `after`. Both must be in ONE raw profile frame: pass
 * the reshaped rings before `customSectionFromRings` recentres them (a stored
 * translation of `after` is harmless: the reference point translates with it,
 * so the placement is unchanged). A column moves
 * its `position`; a beam moves `start` / `end` in plan and `startZ` / `endZ`
 * (a sloped beam's profile y has a vertical part). A degenerate member is left alone.
 */
export const holdMembersInPlace = (m: SceneModel, members: StructuralMember[], before: SectionRings, after: SectionRings): void => {
  for (const x of members) {
    const f = structuralFrame(m, x);
    if (!f) continue;
    const anchor = x.anchor ?? (x.kind === 'beam' ? DEFAULT_BEAM_ANCHOR : DEFAULT_COLUMN_ANCHOR);
    const a0 = cardinalPointOf(mirrored(before, x.mirrored), anchor);
    const a1 = cardinalPointOf(mirrored(after, x.mirrored), anchor);
    const roll = typeof x.roll === 'number' && Number.isFinite(x.roll) ? x.roll : 0;
    const dx = a1[0] - a0[0];
    const dy = a1[1] - a0[1];
    const du = dx * Math.cos(roll) - dy * Math.sin(roll);
    const dv = dx * Math.sin(roll) + dy * Math.cos(roll);
    const w = [0, 1, 2].map((i) => f.x[i] * du + f.y[i] * dv);
    if (Math.hypot(w[0], w[1], w[2]) < 1e-9) continue;
    if (x.kind === 'column') {
      x.position = [x.position[0] + w[0], x.position[1] + w[1]];
    } else {
      x.start = [x.start[0] + w[0], x.start[1] + w[1]];
      x.end = [x.end[0] + w[0], x.end[1] + w[1]];
      x.startZ = (Number.isFinite(x.startZ) ? x.startZ : 0) + w[2];
      x.endZ = (Number.isFinite(x.endZ) ? x.endZ : 0) + w[2];
    }
  }
};
