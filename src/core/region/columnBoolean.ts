/**
 * Apply a 2D region boolean (Add area / Subtract area) to a column's section.
 *
 * A column draws its section profile in plan exactly (`structuralPlan`), so the
 * gesture runs on those placed plan rings with the shared `regionBoolean` core,
 * and the result is mapped back into the raw profile frame (the inverse of the
 * column frame, the roll, the reference point and the mirror) as a custom
 * profile, recentred as "From selection" does.
 *
 * Copy-on-write: a profile is a shared attribute, and an area gesture on one
 * element changes that element only. So when the profile is also drawn by
 * another member, or is the default or a catalogue size (or the built-in
 * stand-in), a new custom profile "<profile> (<column>)" is made and the column
 * points at it; otherwise the column's own profile is reshaped in place (and
 * becomes custom). The column's body does not move: its position follows the
 * reference point's shift inside the new outline (`holdMembersInPlace`).
 *
 * Holes are kept (custom profiles carry holes). A result that splits into
 * pieces is refused (`oneRing`): a column is one body. A refused gesture leaves
 * the model untouched.
 */
import { type Id, type SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { unionRegion, subtractRegion, type Ring } from '../geometry/regionBoolean';
import { makeId } from '../model';
import { cardinalPointOf, sectionProfileRings, type SectionRings } from '../profiles/shapes';
import { customSectionFromRings, freeSectionProfileName, resolveSectionProfile, resolvedSectionRings } from '../profiles/resolve';
import { DEFAULT_COLUMN_ANCHOR, structuralFrame, structuralPlan } from '../structural';
import { holdMembersInPlace, reshapeCopiesProfile } from '../structuralReshape';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

const fail = (reason: RegionBooleanOutcome['reason']): RegionBooleanOutcome => ({ ok: false, reason, createdIds: [] });

export const applyColumnBoolean = (m: SceneModel, columnId: Id, op: RegionBooleanOp, cutter: Ring): RegionBooleanOutcome => {
  const x = m.structuralMembers?.[columnId];
  if (x?.kind !== 'column') return fail('degenerate');
  const f = structuralFrame(m, x);
  const plan = structuralPlan(m, x);
  if (!f || !plan || plan.rings.length === 0) return fail('degenerate');
  const [outer, ...holes] = plan.rings;
  const res = op === 'add' ? unionRegion([{ outer, holes }], cutter) : subtractRegion([{ outer, holes }], cutter);
  if (!res.ok) return fail(res.reason);
  if (res.pieces.length !== 1) return fail('oneRing');
  const piece = res.pieces[0];

  // Plan -> raw profile frame: undo the column frame, the roll, the reference point and the mirror.
  const rec = resolveSectionProfile(m, x.sectionProfileId);
  const before: SectionRings = resolvedSectionRings(m, x.sectionProfileId);
  const mir = (p: Vec2): Vec2 => (x.mirrored ? [-p[0], p[1]] : p);
  const mirroredBefore: SectionRings = { outer: before.outer.map(mir), holes: before.holes.map((h) => h.map(mir)) };
  const a = cardinalPointOf(mirroredBefore, x.anchor ?? DEFAULT_COLUMN_ANCHOR);
  const roll = typeof x.roll === 'number' && Number.isFinite(x.roll) ? x.roll : 0;
  const c = Math.cos(roll);
  const s = Math.sin(roll);
  const toRaw = (ring: Vec2[]): Vec2[] =>
    ring.map(([px, py]): Vec2 => {
      const dx = px - f.origin[0];
      const dy = py - f.origin[1];
      const u = dx * f.x[0] + dy * f.x[1];
      const v = dx * f.y[0] + dy * f.y[1];
      return mir([u * c + v * s + a[0], -u * s + v * c + a[1]]);
    });

  const fork = reshapeCopiesProfile(m, x);
  const id = fork ? makeId('sp') : rec.id;
  const name = fork ? freeSectionProfileName(m, `${rec.name} (${x.name})`) : rec.name;
  const outerRaw = toRaw(piece.outer);
  const holesRaw = piece.holes.map(toRaw);
  // `after` stays in the old raw frame (the stored record is recentred; see holdMembersInPlace).
  const after = sectionProfileRings({ shape: 'custom', outer: outerRaw, holes: holesRaw });
  const next = customSectionFromRings(outerRaw, holesRaw, id, name);
  if (!next || !after || !sectionProfileRings(next)) return fail('degenerate');

  if (!m.sectionProfiles) m.sectionProfiles = {};
  m.sectionProfiles[id] = next;
  if (fork) x.sectionProfileId = id;
  holdMembersInPlace(m, [x], before, after);
  return { ok: true, createdIds: [] };
};
