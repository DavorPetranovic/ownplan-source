/**
 * Actions for a selected **sweep** and a selected **loft** (gap G34): verbs
 * only. A sweep's body is derived from two plan elements, its cross-section
 * (a slab's or a fill's outline) and its rail (an open polyline), so the
 * palette hands the user to those: Edit profile opens the section's own
 * palette, Edit path opens the rail's. Move carries the rail (the section is
 * centred on the rail, so it does not need to move). A loft's sections are
 * placed in plan, so its Move carries every section outline and Edit sections
 * selects the section elements together. Both take Solid operations like a
 * slab does (the shared Solid ops pill and op list, FaceActions).
 */
import type { Id, SceneModel } from '@core/index';
import { useStore, type SelectedRef } from '@state/store';
import { clearedSelection } from '@state/slices/clearTransient';
import { PalRow, PalBtn, PalFill, PalDelete, SolidOpsPill } from './pills';
import { SolidOpList } from './shared';
import { PalHead } from './PalHead';

/** The plan element whose outer outline is `profileId`: a slab (extrusion) or a fill. */
export const sectionOwner = (m: SceneModel, profileId: Id): SelectedRef | null => {
  for (const ex of Object.values(m.extrusions)) if (ex.outerProfileId === profileId) return { kind: 'extrusion', id: ex.id };
  for (const fr of Object.values(m.filledRegions)) if (fr.outerProfileId === profileId) return { kind: 'filledRegion', id: fr.id };
  return null;
};

/** Every edge of the given profiles (the Move refs of a sweep rail or loft sections). */
const profileEdgeIds = (m: SceneModel, profileIds: Id[]): Id[] =>
  profileIds.flatMap((pid) => m.profiles[pid]?.edgeIds ?? []);

const EMPTY_REFS = {
  extrusionIds: [],
  revolveIds: [],
  wallIds: [],
  terrainIds: [],
  groupIds: [],
  annotationIds: [],
  filledRegionIds: [],
};

export const SweepActions = ({ sweepId }: { sweepId: Id }) => {
  const sweep = useStore((s) => s.model.sweeps[sweepId] ?? null);
  const deleteSweep = useStore((s) => s.deleteSweep);
  const closePalette = useStore((s) => s.closePalette);
  // Object Editor member focus makes a second solid (the cutter) unreachable (as FaceActions).
  const memberFocused = useStore((s) => s.objectMemberFocus !== null);
  if (!sweep) return null;
  const st = () => useStore.getState();
  const at = () => st().palette ?? { x: 0, y: 0 };

  const editProfile = () => {
    const owner = sectionOwner(st().model, sweep.profileId);
    const { x, y } = at();
    if (owner?.kind === 'extrusion') st().openPalette({ kind: 'face', id: owner.id }, x, y);
    else if (owner?.kind === 'filledRegion') st().openPalette({ kind: 'filledRegion', id: owner.id }, x, y);
  };
  const editPath = () => {
    const { x, y } = at();
    if (st().model.profiles[sweep.railProfileId]) st().openPalette({ kind: 'openPath', id: sweep.railProfileId }, x, y);
  };
  const move = () =>
    st().startSelectionMove({ ...EMPTY_REFS, edgeIds: profileEdgeIds(st().model, [sweep.railProfileId]) });

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{sweep.name}</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" title="Move: pick a base point, then the destination" onClick={move} />
        <PalBtn icon="profile" label="Edit profile" title="Edit the cross-section outline" onClick={editProfile} />
        <PalBtn icon="rail" label="Edit path" title="Edit the path the section follows" onClick={editPath} />
        {!memberFocused && <SolidOpsPill targetId={sweep.id} />}
        <PalFill />
        <PalDelete
          label="Delete sweep"
          onClick={() => {
            deleteSweep(sweep.id);
            closePalette();
          }}
        />
      </PalRow>
      {!memberFocused && <SolidOpList targetId={sweep.id} />}
    </div>
  );
};

export const LoftActions = ({ loftId }: { loftId: Id }) => {
  const loft = useStore((s) => s.model.lofts[loftId] ?? null);
  const deleteLoft = useStore((s) => s.deleteLoft);
  const closePalette = useStore((s) => s.closePalette);
  const memberFocused = useStore((s) => s.objectMemberFocus !== null);
  if (!loft) return null;
  const st = () => useStore.getState();

  const editSections = () => {
    const m = st().model;
    const refs = loft.sectionProfileIds.map((pid) => sectionOwner(m, pid)).filter((r): r is SelectedRef => r !== null);
    if (refs.length === 0) return;
    const p = st().palette;
    useStore.setState({ ...clearedSelection(), multiSelection: refs });
    if (p) st().openSelectionPalette(p.x, p.y);
  };
  const move = () =>
    st().startSelectionMove({ ...EMPTY_REFS, edgeIds: profileEdgeIds(st().model, loft.sectionProfileIds) });

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{loft.name}</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" title="Move: pick a base point, then the destination" onClick={move} />
        <PalBtn icon="profile" label="Edit sections" title="Select the section outlines" onClick={editSections} />
        {!memberFocused && <SolidOpsPill targetId={loft.id} />}
        <PalFill />
        <PalDelete
          label="Delete loft"
          onClick={() => {
            deleteLoft(loft.id);
            closePalette();
          }}
        />
      </PalRow>
      {!memberFocused && <SolidOpList targetId={loft.id} />}
    </div>
  );
};
