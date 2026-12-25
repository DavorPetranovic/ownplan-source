/**
 * Actions for a selected **beam or column** (v82): verbs only. The first row is
 * the shared Move / Rotate / Mirror pills every whole element offers (a wall's,
 * a slab's): `+` on a copy, `++` copies until Esc. They run on the selection the
 * pick made, so they are the same commands as Ctrl+D / Ctrl+E / Ctrl+M. A
 * column also offers Add area / Subtract area (the shared region boolean draw
 * flow, plan tile only) on its section as drawn in plan; a shared, default or
 * catalogue profile is copied for this column first. Edit profile opens the
 * Profiles window on the profile this member draws with. Solid operations (both
 * kinds, every tile) arm the shared solid-op draft on this member, as on a slab
 * or a sweep; its existing operations list under the verbs. Its values (profile,
 * heights, reference point, name) are edited in Properties
 * (panels/ToolProperties.tsx). Placement is the Beam and Column tools.
 */
import { useStore } from '@state/store';
import { planInputBlocked } from '@state/slices/tiles';
import { reshapeCopiesProfile, resolveSectionProfile } from '@core/index';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills, SolidOpsPill } from './pills';
import { SolidOpList } from './shared';
import { PalHead } from './PalHead';

export const StructuralActions = ({ structuralId }: { structuralId: string }) => {
  const member = useStore((s) => s.model.structuralMembers?.[structuralId] ?? null);
  const profileId = useStore((s) => {
    const x = s.model.structuralMembers?.[structuralId];
    return x ? resolveSectionProfile(s.model, x.sectionProfileId).id : null;
  });
  const profileName = useStore((s) => {
    const x = s.model.structuralMembers?.[structuralId];
    return x ? resolveSectionProfile(s.model, x.sectionProfileId).name : '';
  });
  const copies = useStore((s) => {
    const x = s.model.structuralMembers?.[structuralId];
    return !!x && reshapeCopiesProfile(s.model, x);
  });
  const inElevation = useStore(planInputBlocked);
  const deleteStructural = useStore((s) => s.deleteStructural);
  const openSectionProfiles = useStore((s) => s.openSectionProfiles);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  const closePalette = useStore((s) => s.closePalette);
  const memberFocused = useStore((s) => s.objectMemberFocus !== null);
  if (!member) return null;
  const word = member.kind === 'beam' ? 'beam' : 'column';
  const copyNote = copies ? ` (makes a copy of ${profileName} for this column; other members keep it)` : '';

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{member.name}</span>
      </PalHead>
      <TransformPills />
      <PalRow>
        {/* Add / Subtract area draw a plan outline: columns only, offered in the Top tile only. */}
        {member.kind === 'column' && !inElevation && (
          <>
            <PalBtn
              icon="areaAdd"
              label="Add area"
              title={`Add area: draw a shape overlapping the column to merge it in${copyNote}`}
              onClick={() => startRegionAdd({ kind: 'column', id: member.id })}
            />
            <PalBtn
              icon="areaSubtract"
              label="Subtract area"
              title={`Subtract area: draw a shape overlapping the column to carve it out (inside makes a hole)${copyNote}`}
              onClick={() => startRegionSubtract({ kind: 'column', id: member.id })}
            />
          </>
        )}
        <PalBtn
          icon="profile"
          label="Edit profile"
          title="Open the Profiles window on this member's profile (every member using it changes)"
          onClick={() => profileId && openSectionProfiles(profileId)}
        />
        {!memberFocused && <SolidOpsPill targetId={member.id} />}
        <PalFill />
        <PalDelete
          label={`Delete ${word}`}
          onClick={() => {
            deleteStructural(member.id);
            closePalette();
          }}
        />
      </PalRow>
      {!memberFocused && <SolidOpList targetId={member.id} />}
    </div>
  );
};
