/**
 * Actions for a selected **roof** (v83, stage 3): verbs only. The first row is
 * the shared Move / Rotate / Mirror pills every whole element offers (`+` on a
 * copy, `++` copies until Esc); then Gable ends, Downpipe and Skylight (v101),
 * Trim walls to roof and Release walls (v92, stage 5), Delete. Gable
 * ends arms an edge pick on the roof's footprint in plan, where each click
 * toggles one edge (Escape ends it). Its values (pitch, plate height,
 * overhangs, thickness, material, storey) are edited in Properties. A roof the
 * solver refused shows one line with the reason.
 */
import { resolveRoof, roofUnsolvedLine, wallsTrimmedTo } from '@core/index';
import { useStore } from '@state/store';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills } from './pills';
import { PalHead } from './PalHead';

export const RoofActions = ({ roofId }: { roofId: string }) => {
  const roof = useStore((s) => s.model.roofs?.[roofId] ?? null);
  const levels = useStore((s) => s.model.levels);
  const parameters = useStore((s) => s.model.parameters);
  const deleteRoof = useStore((s) => s.deleteRoof);
  const startRoofGablePick = useStore((s) => s.startRoofGablePick);
  const trimWallsToRoof = useStore((s) => s.trimWallsToRoof);
  const releaseWallsFromRoof = useStore((s) => s.releaseWallsFromRoof);
  const trimmed = useStore((s) => (s.model.roofs?.[roofId] ? wallsTrimmedTo(s.model, roofId).length : 0));
  const closePalette = useStore((s) => s.closePalette);
  if (!roof) return null;
  const res = resolveRoof({ levels, parameters }, roof);
  const unsolved = roofUnsolvedLine(res);
  const misfit = res.status === 'solved' ? res.misfitOpenings.length : 0;
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{roof.name}</span>
      </PalHead>
      {unsolved && <div className="palette-note warn">{unsolved}</div>}
      {misfit > 0 && <div className="palette-note warn">{misfit === 1 ? 'A skylight does not fit on one face' : `${misfit} skylights do not fit on one face`}</div>}
      <TransformPills />
      <PalRow>
        <PalBtn
          icon="gable"
          label="Gable ends"
          title="Click footprint edges in plan to make them gable ends or pitched again; Escape ends"
          onClick={() => startRoofGablePick(roof.id)}
        />
        <PalBtn
          icon="downpipe"
          label="Downpipe"
          title="Click near an eave in plan to add a downpipe there; Escape ends"
          onClick={() => startRoofGablePick(roof.id, 'downpipe')}
        />
        <PalBtn
          icon="skylight"
          label="Skylight"
          title="Click a roof face in plan to place a skylight centred there; Escape ends"
          onClick={() => startRoofGablePick(roof.id, 'skylight')}
        />
        <PalBtn
          icon="wallTrim"
          label="Trim walls to roof"
          title="Walls under the roof reach up to its underside"
          disabled={!!unsolved}
          onClick={() => trimWallsToRoof(roof.id)}
        />
        {trimmed > 0 && (
          <PalBtn
            icon="wallRelease"
            label="Release walls"
            title={`Release walls: ${trimmed} trimmed to this roof get their flat tops back`}
            onClick={() => releaseWallsFromRoof(roof.id)}
          />
        )}
        <PalFill />
        <PalDelete
          label="Delete roof"
          onClick={() => {
            deleteRoof(roof.id);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
