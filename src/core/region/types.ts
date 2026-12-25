/**
 * Shared vocabulary for the higher-order **Add area / Subtract area** region
 * boolean tools. A {@link RegionTarget} names the thing being edited (a solid, a
 * filled region, a terrain, a terrain material region or a text box); {@link applyRegionBoolean}
 * (see `dispatch.ts`) switches on `kind` to the right mapper, all of which share the
 * pure `regionBoolean` core and report back a {@link RegionBooleanOutcome}.
 */
import { type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { type BooleanFailure } from '../geometry/regionBoolean';

/** Union (`add`) or difference (`subtract`) of the drawn area against the target. */
export type RegionBooleanOp = 'add' | 'subtract';

/**
 * The result of applying a region boolean. On success `ok` is true and
 * `createdIds` lists any **sibling** records spawned when the result split into
 * several pieces (empty otherwise). On failure `ok` is false, `reason` says why
 * (see {@link BooleanFailure}; `oneRing`: the result would split into pieces,
 * or hold a hole the target cannot keep, e.g. a text box), and the model is
 * left untouched.
 */
export interface RegionBooleanOutcome {
  ok: boolean;
  reason?: BooleanFailure | 'oneRing';
  /** Ids of sibling records created by a split (kind matches the target). */
  createdIds: Id[];
}

/**
 * What an Add/Subtract gesture targets. A discriminated union so the draw slice
 * carries one field and the dispatcher fans out per kind. `terrainRegion` names a
 * material region *within* a terrain (hence `terrainId`); `textBox` names the
 * text note whose box outline (v112) is reshaped; `column` names a column whose
 * section profile is reshaped (copied first when other members share it);
 * `planRegion` names a plan region (v73 cut-height zone) whose one-ring outline
 * is reshaped; `room` names a drawn (or detached) room whose outline and holes
 * are reshaped (a wall-bound room is refused: its outline follows the walls);
 * `plantingArea` names a planting area (v124);
 * `referenceCrop` names an underlay whose crop (outer + holes, local frame) is
 * reshaped, `bounds` being a vector underlay's drawn bounds from the device's
 * DXF store (its frame while it has no crop); `drawingCrop` names a plan
 * drawing on a sheet whose crop (model coordinates) is reshaped.
 */
export type RegionTarget =
  | { kind: 'extrusion'; id: Id }
  | { kind: 'filledRegion'; id: Id }
  | { kind: 'terrain'; id: Id }
  | { kind: 'terrainRegion'; terrainId: Id; id: Id }
  | { kind: 'textBox'; id: Id }
  | { kind: 'column'; id: Id }
  | { kind: 'planRegion'; id: Id }
  | { kind: 'room'; id: Id }
  | { kind: 'plantingArea'; id: Id }
  | { kind: 'referenceCrop'; id: Id; bounds?: { min: Vec2; max: Vec2 } }
  | { kind: 'drawingCrop'; sheetId: Id; viewportId: Id };

/**
 * The word for what an Add/Subtract gesture reshapes, in its prompt and its
 * notices ("Added area must overlap the room."). A crop is named for what it
 * crops.
 */
export const regionTargetNoun = (target: RegionTarget | null | undefined): string => {
  switch (target?.kind) {
    case 'filledRegion':
      return 'fill';
    case 'terrain':
      return 'terrain';
    case 'terrainRegion':
    case 'planRegion':
      return 'region';
    case 'textBox':
      return 'text box';
    case 'column':
      return 'column';
    case 'room':
      return 'room';
    case 'plantingArea':
      return 'planting area';
    case 'referenceCrop':
      return 'underlay';
    case 'drawingCrop':
      return 'drawing';
    case 'extrusion':
    case undefined:
      return 'solid';
  }
};
