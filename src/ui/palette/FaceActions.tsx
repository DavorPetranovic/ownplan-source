import { useStore } from '@state/store';
import { planInputBlocked } from '@state/slices/tiles';
import type { PaletteState } from '@state/store';
import { SolidOpList } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills, SolidOpsPill } from './pills';
import { ObjectTiltControls } from './ObjectTiltControls';
import { OffsetControls, OffsetBtn, CombineBtns } from './OffsetControls';
import { PalHead } from './PalHead';

/**
 * Face (solid) palette: a polygon picked in the plan (or a member box picked
 * in the Object Editor's elevation) selects its extrusion. From here you can
 * add/subtract area to reshape it, adjust its height, or delete the solid.
 * "Add area…" / "Subtract area…" start a boolean-draw against the face
 * (Subtract supersedes the old hole tool — an interior subtract makes a hole).
 * Inside an elevation (v59), "Tilt…" starts the hinge+lean gesture instead.
 */
export const FaceActions = ({ palette }: { palette: PaletteState }) => {
  const extrusionId = palette.target.kind === 'face' ? palette.target.id : '';
  const model = useStore((s) => s.model);
  const objectTilt = useStore((s) => s.objectTilt);
  // An object editor elevation tile in hand (a 3D tile counts as plan).
  const inElevation = useStore(planInputBlocked);
  // Object Editor member focus (v60): the pick filter already confines hover/
  // selection to the focused member, so this palette only ever opens for it —
  // but "Solid operations" needs a SECOND solid as the cutter, which focus
  // makes unreachable. Hide it rather than leave a draft with no way to finish.
  const memberFocused = useStore((s) => s.objectMemberFocus !== null);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  const startDrawHole = useStore((s) => s.startDrawHole);
  const startObjectTilt = useStore((s) => s.startObjectTilt);
  const deleteExtrusion = useStore((s) => s.deleteExtrusion);
  const offsetting = useStore((s) => s.offset?.target.kind === 'extrusion' && s.offset.target.id === extrusionId);
  const addRailingOnSlab = useStore((s) => s.addRailingOnSlab);
  // Railing on slab edge (v95): a slab of the model itself, not a group member or an editor solid.
  const modelSlab = useStore(
    (s) => s.activeGroupId === null && !s.spaces[s.activeSpaceId]?.revolve && !s.spaces[s.activeSpaceId]?.object && !s.spaces[s.activeSpaceId]?.profile,
  );

  // An active tilt gesture takes over the palette with its own HUD, exactly
  // how SelectionActions swaps to RotateControls mid-rotate.
  if (objectTilt) return <ObjectTiltControls />;
  if (offsetting) return <OffsetControls />;

  const ex = model.extrusions[extrusionId];
  if (!ex) return null;
  const holes = ex.holeProfileIds.length;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{ex.name}</span>
        {holes > 0 && <span className="palette-note">{`${holes} hole${holes > 1 ? 's' : ''}`}</span>}
      </PalHead>
      {/* Move / Rotate / Mirror work in plan XY: offered in the Top tile only. */}
      {!inElevation && <TransformPills />}
      <PalRow>
        {inElevation && <PalBtn icon="tilt" label="Tilt" title="Tilt: pick the hinge, then lean the solid" onClick={() => startObjectTilt(extrusionId)} />}
        {/* Add / Subtract area draw a plan outline: offered in the Top tile only. */}
        {!inElevation && (
          <>
            <PalBtn
              icon="areaAdd"
              label="Add area"
              title={ex.tilt ? "Tilted solids can't be reshaped by area yet" : 'Add area: draw a shape overlapping the solid to merge it in'}
              disabled={!!ex.tilt}
              onClick={() => startRegionAdd({ kind: 'extrusion', id: extrusionId })}
            />
            <PalBtn
              icon="areaSubtract"
              label="Subtract area"
              title={ex.tilt ? "Tilted solids can't be reshaped by area yet" : 'Subtract area: draw a shape overlapping the solid to carve it out (inside makes a hole)'}
              disabled={!!ex.tilt}
              onClick={() => startRegionSubtract({ kind: 'extrusion', id: extrusionId })}
            />
            <PalBtn
              icon="hole"
              label="Add hole"
              title={ex.tilt ? "Tilted solids can't take a hole yet" : 'Add hole: draw the hole outline inside the slab'}
              disabled={!!ex.tilt}
              onClick={() => startDrawHole(extrusionId)}
            />
          </>
        )}
        {!memberFocused && <SolidOpsPill targetId={extrusionId} />}
        {!inElevation && modelSlab && (
          <PalBtn icon="railing" label="Railing on edge" title="Railing on slab edge: a railing around this slab, on its top" onClick={() => addRailingOnSlab(extrusionId)} />
        )}
        <PalFill />
        <PalDelete label="Delete solid" onClick={() => deleteExtrusion(extrusionId)} />
      </PalRow>
      {!inElevation && !ex.tilt && (
        <PalRow>
          <OffsetBtn target={{ kind: 'extrusion', id: extrusionId }} />
          {!memberFocused && <CombineBtns kind="extrusion" id={extrusionId} />}
        </PalRow>
      )}
      {!memberFocused && <SolidOpList targetId={extrusionId} />}
    </div>
  );
};
