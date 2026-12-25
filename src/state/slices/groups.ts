/**
 * Groups slice (organizational layer): the `activeGroupId` editing context
 * (open a group to author its members in a local frame) plus group CRUD —
 * create from selection, ungroup, rename, and the linked-instance operations
 * (duplicate a linked copy, detach to a private def, copy onto another storey).
 * `worldToActive` / `activeToWorld` convert between world and the active
 * context's local frame (identity at top level; a group's own transform once
 * inside one) — shared by every command that needs to work in the open
 * context's frame (move, draw, …).
 *
 * Named `groups.ts` (not `group.ts`) to stay distinct from `core/group.ts`,
 * which owns the pure geometry (`createGroup`, `ungroup`, `groupTransform`, …);
 * this file is the store-level slice wrapping those in commit/selection.
 */
import {
  LEVEL_0_ID,
  makeId,
  createGroup,
  ungroup as ungroupCore,
  duplicateAsInstance,
  copyInstanceToLevel as copyInstanceToLevelCore,
  makeUnique,
  instancesOfDef,
  groupOfMember,
  groupableMemberIds,
  groupTransform,
  applyTransform,
  invertTransform,
} from '@core/index';
import type { AppState, LinkCommandScope } from '../store';
import { bakeLinks as bakeLinksCore, linksInScope, selectionEdgeIds, setLinksFrozen, type LinkScope } from '@core/linkFreeze';
import type { StoreSlice } from './types';
import { planTransformRefused } from './tiles';
import { clearedSelection } from './clearTransient';
import { freeformStandDown } from './freeformTool';

type GroupsSlice = Pick<
  AppState,
  | 'activeGroupId'
  | 'selectGroup'
  | 'enterGroup'
  | 'exitGroup'
  | 'createGroupFromSelection'
  | 'ungroupGroup'
  | 'duplicateInstance'
  | 'makeInstanceUnique'
  | 'freezeLinks'
  | 'bakeLinks'
  | 'copyInstanceToLevel'
  | 'renameGroup'
  | 'startMoveGroup'
  | 'worldToActive'
  | 'activeToWorld'
>;

export const createGroupsSlice: StoreSlice<GroupsSlice> = (set, get, commit) => ({
  activeGroupId: null,

  selectGroup: (groupId) => set({ ...clearedSelection(), selectedGroupId: groupId }),

  enterGroup: (groupId) => {
    const g = get().model.groups[groupId];
    if (!g) return;
    // A placed object (v56, `group.source`) is SEALED: its members are rebuilt
    // from the editor on re-sync, so hand-edits would be clobbered. Editing goes
    // to the object editor Space instead; ungroup first to detach into plain
    // geometry.
    if (g.source) {
      get().setNotice('This is a placed object — edit it in its Object editor (or ungroup to detach).');
      return;
    }
    set({
      ...clearedSelection(),
      activeGroupId: groupId,
      activeTerrainId: null, // contexts are mutually exclusive
      ...freeformStandDown(get()),
      activeSheetId: null, // entering a model context closes any open sheet
      palette: null,
      linkSourceId: null,
    });
  },

  exitGroup: () =>
    set({ ...clearedSelection(), activeGroupId: null, palette: null, linkSourceId: null }),

  // enterTerrain / exitTerrain → terrain slice (createTerrainSlice).

  createGroupFromSelection: () => {
    const { selectedEdgeIds, selectedExtrusionId, selectedRevolveId, model } = get();
    // Resolve the selection to its groupable members — any mix of solids (by
    // face or by edge), revolves, and standalone open paths (polylines).
    const members = groupableMemberIds(model, {
      edgeIds: selectedEdgeIds,
      extrusionId: selectedExtrusionId,
      revolveId: selectedRevolveId,
    });
    if (members.length === 0) return;
    // No nesting yet: refuse if any member is already inside a group.
    if (members.some((id) => groupOfMember(model, id))) return;

    const gid = makeId('group');
    const count = Object.keys(model.groups).length + 1;
    commit((m) => {
      createGroup(m, members, `Group ${count}`, gid);
      return m;
    });
    set({ ...clearedSelection(), selectedGroupId: gid, palette: null });
  },

  ungroupGroup: (groupId) => {
    commit((m) => ungroupCore(m, groupId));
    set((s) => ({
      selectedGroupId: s.selectedGroupId === groupId ? null : s.selectedGroupId,
      activeGroupId: s.activeGroupId === groupId ? null : s.activeGroupId,
      palette: null,
    }));
  },

  duplicateInstance: (groupId) => {
    if (!get().model.groups[groupId]) return;
    let newId = '';
    commit((m) => {
      newId = duplicateAsInstance(m, groupId);
      return m;
    });
    // Select the linked copy so it can be moved into place straight away.
    if (newId) set({ ...clearedSelection(), selectedGroupId: newId, palette: null });
  },

  makeInstanceUnique: (groupId) => {
    const g = get().model.groups[groupId];
    if (!g || instancesOfDef(get().model, g.defId).length <= 1) return; // already private
    commit((m) => {
      makeUnique(m, groupId);
      return m;
    });
  },

  freezeLinks: (scope, frozen) => {
    const sc = linkScopeOf(get(), scope);
    const { links, fillets } = linksInScope(get().model, sc);
    if (!links.length && !fillets.length) {
      get().setNotice('No links there.');
      return;
    }
    let n = 0;
    commit((m) => {
      n = setLinksFrozen(m, sc, frozen);
      return m;
    }, frozen ? 'links.freeze' : 'links.unfreeze');
    get().setNotice(n === 0 ? `Those links are already ${frozen ? 'frozen' : 'live'}.` : `${n} link${n === 1 ? '' : 's'} ${frozen ? 'frozen: kept, not solved' : 'unfrozen'}.`);
  },

  bakeLinks: (scope) => {
    const sc = linkScopeOf(get(), scope);
    let n = 0;
    commit((m) => {
      n = bakeLinksCore(m, sc);
      return m;
    }, 'links.bake');
    get().setNotice(n === 0 ? 'No links there.' : `${n} link${n === 1 ? '' : 's'} baked: removed, geometry kept.`);
    if (get().selectedLinkId && !get().model.links[get().selectedLinkId!]) set({ selectedLinkId: null });
  },

  copyInstanceToLevel: (groupId, levelId) => {
    const g = get().model.groups[groupId];
    if (!g || !get().model.levels[levelId]) return;
    if ((g.levelId ?? LEVEL_0_ID) === levelId) return; // already on that storey
    let newId = '';
    commit((m) => {
      newId = copyInstanceToLevelCore(m, groupId, levelId);
      return m;
    });
    // Jump to the target storey and select the copy so the result is visible.
    if (newId)
      set({ ...clearedSelection(), selectedGroupId: newId, activeLevelId: levelId, palette: null });
  },

  renameGroup: (groupId, name) =>
    commit((m) => {
      const g = m.groups[groupId];
      if (g) g.name = name;
      return m;
    }),

  startMoveGroup: (groupId) =>
    planTransformRefused(get()) ||
    // Keep the palette open (like startMove): its GroupActions renders the
    // shared MoveControls HUD while the group move runs.
    set({
      move: { target: { kind: 'group', groupId }, base: null, dx: 0, dy: 0, keyboard: false },
    }),

  worldToActive: (p) => {
    const { model, activeGroupId } = get();
    return invertTransform(groupTransform(model, activeGroupId), p);
  },
  activeToWorld: (p) => {
    const { model, activeGroupId } = get();
    return applyTransform(groupTransform(model, activeGroupId), p);
  },
});

/** The core scope of a link command: the selection's edges, the whole Space, or one object definition. */
const linkScopeOf = (s: AppState, scope: LinkCommandScope): LinkScope => {
  if (scope === 'space') return { kind: 'space' };
  if (scope === 'selection') return { kind: 'edges', edgeIds: selectionEdgeIds(s.model, s.currentSelectionRefs()) };
  return { kind: 'def', defId: scope.defId };
};
