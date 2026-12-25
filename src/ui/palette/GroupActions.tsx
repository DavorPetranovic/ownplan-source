import { useMemo } from 'react';
import { useStore } from '@state/store';
import { orderedLevels, LEVEL_0_ID } from '@core/index';
import { linksInScope } from '@core/linkFreeze';
import type { PaletteState } from '@state/store';
import { MoveControls } from './shared';
import { PalRow, PalBtn, PalPill } from './pills';
import { Icon } from '../Icon';
import { PalHead } from './PalHead';

/**
 * Group palette: open (enter the group's editing context), move it as a unit,
 * rename, or ungroup. While a group move is running it takes over the palette
 * (reusing the shared `MoveControls`).
 */
export const GroupActions = ({ palette }: { palette: PaletteState }) => {
  const groupId = palette.target.kind === 'group' ? palette.target.id : '';
  const group = useStore((s) => s.model.groups[groupId]);
  const memberCount = useStore((s) => {
    const g = s.model.groups[groupId];
    return g ? s.model.componentDefs[g.defId]?.memberIds.length ?? 0 : 0;
  });
  // How many instances share this group's definition (>1 ⇒ it's a component).
  const instanceCount = useStore((s) => {
    const g = s.model.groups[groupId];
    return g ? Object.values(s.model.groups).filter((x) => x.defId === g.defId).length : 0;
  });
  const move = useStore((s) => s.move);
  const enterGroup = useStore((s) => s.enterGroup);
  const startMoveGroup = useStore((s) => s.startMoveGroup);
  const startSelectionMove = useStore((s) => s.startSelectionMove);
  const startSelectionRotate = useStore((s) => s.startSelectionRotate);
  const ungroupGroup = useStore((s) => s.ungroupGroup);
  const duplicateInstance = useStore((s) => s.duplicateInstance);
  const makeInstanceUnique = useStore((s) => s.makeInstanceUnique);
  const copyInstanceToLevel = useStore((s) => s.copyInstanceToLevel);
  const freezeLinks = useStore((s) => s.freezeLinks);
  const bakeLinks = useStore((s) => s.bakeLinks);
  // The object definition's links (stage 13, decision 3): how many, and how many are frozen.
  // Derived once per model (a commit), never in a selector: a selector runs on every store
  // update, hover and pointer moves included (about 1 ms per call on the large stress model).
  const model = useStore((s) => s.model);
  const defId = group?.defId;
  const [linkCount, frozenCount] = useMemo(() => {
    if (!defId) return [0, 0];
    const { links, fillets } = linksInScope(model, { kind: 'def', defId });
    const frozen = links.filter((id) => model.links[id].frozen).length + fillets.filter((id) => model.filletLinks![id].frozen).length;
    return [links.length + fillets.length, frozen];
  }, [model, defId]);
  // Storeys other than this instance's home — the targets for "Copy to storey".
  // Derive with useMemo over the (commit-stable) model rather than returning a
  // fresh array straight from the selector: an unstable selector result trips
  // Zustand's snapshot check → "getSnapshot should be cached" → infinite render
  // loop → the whole tree unmounts (blank app) the moment this palette mounts.
  const otherLevels = useMemo(() => {
    if (!group) return [];
    const home = group.levelId ?? LEVEL_0_ID;
    return orderedLevels(model).filter((l) => l.id !== home);
  }, [model, group]);

  // A whole-group move takes over the palette.
  if (move && move.target.kind === 'group' && move.target.groupId === groupId)
    return <MoveControls label={group?.name ?? 'group'} />;

  if (!group) return null;

  const linked = instanceCount > 1;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{group.name}</span>
        <span className="palette-note">
          {memberCount} object{memberCount === 1 ? '' : 's'}
          {linked ? ` · ${instanceCount} linked` : ''}
        </span>
      </PalHead>
      <PalRow>
        <PalPill>
          <button aria-label="Move" title="Move (Ctrl+D)" onClick={() => startMoveGroup(groupId)}>
            <Icon name="move" size={15} />
          </button>
          <button className="mod" aria-label="Move a copy" title="Move a copy" onClick={() => startSelectionMove(undefined, true)}>
            +
          </button>
          <button className="mod" aria-label="Move copies" title="Move copies until Esc" onClick={() => startSelectionMove(undefined, true, true)}>
            ++
          </button>
        </PalPill>
        <PalPill>
          <button aria-label="Rotate" title="Rotate (Ctrl+E)" onClick={() => startSelectionRotate(undefined, false)}>
            <Icon name="rotate" size={15} />
          </button>
          <button className="mod" aria-label="Rotate a copy" title="Rotate a copy" onClick={() => startSelectionRotate(undefined, true)}>
            +
          </button>
          <button className="mod" aria-label="Rotate copies" title="Rotate copies until Esc" onClick={() => startSelectionRotate(undefined, true, true)}>
            ++
          </button>
        </PalPill>
      </PalRow>
      <PalRow>
        <PalBtn
          icon="open"
          label="Open"
          title={linked ? 'Open to edit inside (updates every linked instance); also double-click' : 'Open to edit inside (also double-click)'}
          onClick={() => enterGroup(groupId)}
        />
        <PalBtn icon="duplicate" label="Duplicate (linked)" title="Duplicate as a linked instance" onClick={() => duplicateInstance(groupId)} />
        {linked && (
          <PalBtn icon="unique" label="Make unique" title="Make unique: unlink this instance from the others" onClick={() => makeInstanceUnique(groupId)} />
        )}
        <PalBtn icon="ungroup" label="Ungroup" onClick={() => ungroupGroup(groupId)} />
      </PalRow>
      {linkCount > 0 && (
        <PalRow>
          {frozenCount < linkCount ? (
            <PalBtn icon="hide" label="Freeze links" title={`Freeze the object's ${linkCount} link${linkCount === 1 ? '' : 's'}: kept, not solved (every linked instance)`} onClick={() => freezeLinks({ defId: group.defId }, true)} />
          ) : null}
          {frozenCount > 0 ? (
            <PalBtn icon="show" label="Unfreeze links" title={`Solve the object's ${frozenCount} frozen link${frozenCount === 1 ? '' : 's'} again`} onClick={() => freezeLinks({ defId: group.defId }, false)} />
          ) : null}
          <PalBtn icon="unlink" label="Bake links" title="Delete the object's links and keep its geometry where it is" onClick={() => bakeLinks({ defId: group.defId })} />
        </PalRow>
      )}
      {otherLevels.length > 0 && (
        <select
          className="palette-action"
          value=""
          onChange={(e) => {
            if (e.target.value) copyInstanceToLevel(groupId, e.target.value);
          }}
        >
          <option value="" disabled>
            Copy to storey…
          </option>
          {otherLevels.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
};
