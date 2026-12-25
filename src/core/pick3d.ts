/**
 * What a click on a solid in the 3D view selects (decision 6 of the
 * incremental-scale design: 3D clicks select walls, extrusions and openings
 * with the plan's selection rules).
 *
 * The plan's rules (`pickCandidatesAt` in pick.ts, and the store's hover
 * filter) restated for a solid the 3D view draws:
 *
 * - at top level a wall picks as `wall`, an opening as `opening`, an
 *   ungrouped extrusion as `face` and a grouped one as its `group` (a closed
 *   group is one unit), and so does a grouped revolve; an ungrouped revolve
 *   picks as `revolve`; stairs, roofs, beams and columns, railings, imported
 *   models, sweeps, lofts and free forms (top level only, never group
 *   members) and terrains pick as themselves;
 * - inside an open group, only that instance's own extrusion members pick, as
 *   `face`; walls, openings and every other solid select nothing;
 * - inside an open terrain context nothing here picks;
 * - with an Object Editor member focused, only the focused member picks;
 * - with a free form open for editing in place (`freeformEditId`), only that
 *   free form picks, as the `freeformEdge` the renderer found at the cursor,
 *   else as the `freeformFace` under it; every other solid selects nothing,
 *   and so does a target that names neither;
 * - an element on a locked layer selects nothing (locked = drawn but not
 *   selectable, DM-20); an opening follows its wall's layer, a grouped solid
 *   its group's.
 *
 * The plan's storey filter does not apply: the 3D view shows every storey, and
 * what it shows is what a click can reach. Hidden elements are not drawn in 3D,
 * so they never reach this function.
 */
import { isFreeOpening, type Id, type SceneModel } from './types';
import type { PickCandidate } from './pick';

/** A solid as the 3D view draws it. */
export type Solid3dTarget =
  | { kind: 'wall'; id: Id }
  | { kind: 'opening'; id: Id }
  /** An extrusion placement: `groupId` is the instance placing it, null when ungrouped. */
  | { kind: 'extrusion'; id: Id; groupId: Id | null }
  /**
   * A revolve placement. A grouped one picks as its closed group (the plan's
   * group candidate counts revolve members' footprints), an ungrouped one as
   * `revolve`. A member inside its open group has no 3D rule yet.
   */
  | { kind: 'revolve'; id: Id; groupId: Id | null }
  | { kind: 'stair'; id: Id }
  | { kind: 'roof'; id: Id }
  /** A beam or column. */
  | { kind: 'structural'; id: Id }
  | { kind: 'railing'; id: Id }
  /** An imported model: top level only, never a group member (pick.ts). */
  | { kind: 'importedModel'; id: Id }
  /** A sweep or a loft: top level only, never a group member (pick.ts). */
  | { kind: 'sweep'; id: Id }
  | { kind: 'loft'; id: Id }
  /**
   * A free form (v119): `face` is the face under the cursor (an index into its faces) when the renderer knows it;
   * `edge` is the edge of the free form in edit at the cursor (two vertex indices), which wins over the face.
   */
  | { kind: 'freeform'; id: Id; face?: number; edge?: [number, number] }
  /** A plant (v124): by its trunk or the middle of its crown. */
  | { kind: 'plant'; id: Id }
  /** A planting area (v124): by its ground skin. */
  | { kind: 'plantingArea'; id: Id }
  /** A lamp (v126): by its small body. */
  | { kind: 'lamp'; id: Id }
  | { kind: 'terrain'; id: Id };

/** The editing context a 3D click is read in (store fields). */
export interface Pick3dContext {
  activeGroupId: Id | null;
  activeTerrainId: Id | null;
  /** The focused Object Editor member, or null. */
  focusMemberId: Id | null;
  /** Locked layers (the working layer preset's locks included). */
  lockedLayerIds: Record<Id, boolean>;
  /** The free form open for editing in place (absent or null = none). */
  freeformEditId?: Id | null;
}

const locked = (ctx: Pick3dContext, layerId: Id | undefined | null): boolean =>
  layerId != null && ctx.lockedLayerIds[layerId] === true;

/** The element kinds that pick only at top level, as themselves. */
export type TopLevel3dKind = 'stair' | 'roof' | 'structural' | 'railing' | 'importedModel' | 'sweep' | 'loft' | 'freeform' | 'plant' | 'plantingArea' | 'lamp' | 'terrain';

/** A top-level-only element: picks as itself outside any open group, unless its layer is locked. */
const topLevelPick = (
  ctx: Pick3dContext,
  kind: TopLevel3dKind,
  el: { id: Id; layerId?: Id | null } | undefined,
): PickCandidate | null => {
  if (!el || ctx.activeGroupId !== null || locked(ctx, el.layerId)) return null;
  return { kind, id: el.id };
};

/** The candidate a click on `target` commits, or null when it selects nothing. */
export const pickCandidate3d = (m: SceneModel, target: Solid3dTarget, ctx: Pick3dContext): PickCandidate | null => {
  // A free form in edit owns the view: its faces pick, the rest of the model does not.
  if (ctx.freeformEditId != null) {
    if (target.kind !== 'freeform' || target.id !== ctx.freeformEditId || !m.freeforms?.[target.id]) return null;
    if (target.edge) {
      const [p, q] = target.edge;
      return { kind: 'freeformEdge', id: target.id, a: Math.min(p, q), b: Math.max(p, q) };
    }
    return target.face === undefined ? null : { kind: 'freeformFace', id: target.id, face: target.face };
  }
  if (ctx.activeTerrainId !== null) return null;
  if (ctx.focusMemberId !== null) {
    return target.kind === 'extrusion' && target.id === ctx.focusMemberId ? { kind: 'face', id: target.id } : null;
  }
  switch (target.kind) {
    case 'wall': {
      const w = m.walls[target.id];
      if (!w || ctx.activeGroupId !== null || locked(ctx, w.layerId)) return null;
      return { kind: 'wall', id: w.id };
    }
    case 'opening': {
      const o = m.openings?.[target.id];
      if (!o || ctx.activeGroupId !== null || locked(ctx, isFreeOpening(o) ? o.layerId : m.walls[o.wallId]?.layerId)) return null;
      return { kind: 'opening', id: o.id };
    }
    case 'extrusion': {
      const ex = m.extrusions[target.id];
      if (!ex) return null;
      if (ctx.activeGroupId !== null) {
        if (target.groupId !== ctx.activeGroupId || locked(ctx, ex.layerId)) return null;
        return { kind: 'face', id: ex.id };
      }
      if (target.groupId !== null) {
        const g = m.groups[target.groupId];
        if (!g || locked(ctx, g.layerId)) return null;
        return { kind: 'group', id: g.id };
      }
      if (locked(ctx, ex.layerId)) return null;
      return { kind: 'face', id: ex.id };
    }
    case 'revolve': {
      const r = m.revolves[target.id];
      if (!r || ctx.activeGroupId !== null) return null;
      if (target.groupId === null) return locked(ctx, r.layerId) ? null : { kind: 'revolve', id: r.id };
      const g = m.groups[target.groupId];
      if (!g || locked(ctx, g.layerId)) return null;
      return { kind: 'group', id: g.id };
    }
    case 'stair':
      return topLevelPick(ctx, 'stair', m.stairs?.[target.id]);
    case 'roof':
      return topLevelPick(ctx, 'roof', m.roofs?.[target.id]);
    case 'structural':
      return topLevelPick(ctx, 'structural', m.structuralMembers?.[target.id]);
    case 'railing':
      return topLevelPick(ctx, 'railing', m.railings?.[target.id]);
    case 'importedModel':
      return topLevelPick(ctx, 'importedModel', m.importedModels?.[target.id]);
    case 'sweep':
      return topLevelPick(ctx, 'sweep', m.sweeps?.[target.id]);
    case 'loft':
      return topLevelPick(ctx, 'loft', m.lofts?.[target.id]);
    case 'freeform':
      return topLevelPick(ctx, 'freeform', m.freeforms?.[target.id]);
    case 'plant':
      return topLevelPick(ctx, 'plant', m.plants?.[target.id]);
    case 'plantingArea':
      return topLevelPick(ctx, 'plantingArea', m.plantingAreas?.[target.id]);
    case 'lamp':
      return topLevelPick(ctx, 'lamp', m.lamps?.[target.id]);
    case 'terrain':
      return topLevelPick(ctx, 'terrain', m.terrains?.[target.id]);
  }
};

/**
 * The 3D target of a boolean target body (BooleanSolids3D draws it from its
 * cut mesh, not Walls3D / Extrusions3D / Revolves3D / Sweeps3D / Lofts3D /
 * Structural3D):
 * each picks as its plain self, ungrouped (solid ops relate top-level operands
 * only). A terrain is drawn by Terrain3D, so it has none here: null.
 */
export const booleanTarget3d = (m: SceneModel, id: Id): Solid3dTarget | null => {
  if (m.walls[id]) return { kind: 'wall', id };
  if (m.extrusions[id]) return { kind: 'extrusion', id, groupId: null };
  if (m.revolves[id]) return { kind: 'revolve', id, groupId: null };
  if (m.sweeps[id]) return { kind: 'sweep', id };
  if (m.lofts[id]) return { kind: 'loft', id };
  if (m.structuralMembers?.[id]) return { kind: 'structural', id };
  return null;
};
