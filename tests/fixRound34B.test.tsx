// @vitest-environment jsdom
/**
 * Browser-test round 34, group b:
 * 1. A drawing's Move to sheet list follows the Navigator's sheet order
 *    (groups with their sheets, then the sheets in no group), not the raw
 *    sheetOrder.
 * 2. Place on open sheet stays in the row menu for a view the open sheet
 *    already shows, disabled with the reason the Place view picker gives.
 * 3. A folder View preset question shows once, on the surface where the pick
 *    was made; the other surface shows a one-line note pointing there.
 * 4. The sheet and sheet group row menus carry Add to issue set (UI-23).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, newIssueDocument, type SceneModel, type Sheet, type View } from '@core/index';
import { useStore } from '@state/store';
import { otherSheets } from '@ui/palette/DrawingActions';
import {
  MENU_ON_THIS_SHEET,
  issueDocChoices,
  menuFor,
  sheetsInNavigatorOrder,
  sheetsNodes,
  type NavNode,
} from '@ui/navigator/navModel';
import { ON_THIS_SHEET, ON_THIS_SHEET_TITLE } from '@ui/navigator/placeMenu';
import { ContextMenu } from '@ui/navigator/ContextMenu';
import { addToIssueDocument } from '@ui/navigator/navActions';
import { FolderOptionsBlock } from '@ui/navigator/ViewOptionsBlock';
import { DocRail } from '@ui/panels/DocRail';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const sheet = (id: string, number: string, groupId?: string, viewports: Sheet['viewports'] = {}): Sheet => ({
  id,
  name: `Sheet ${number}`,
  number,
  size: 'A1',
  viewports,
  ...(groupId ? { groupId } : {}),
});

/**
 * The reported layout: sheetOrder DA2, DA100, DA101, CC01, DA102, CC01 in
 * group CC, the DA sheets in group DA (DA first), plus a loose sheet L1 and a
 * subgroup DA/Sub holding DA101.
 */
const booked = (): SceneModel => {
  const m = emptyModel();
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.v2 = { id: 'v2', name: 'Upper', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.sheetGroups.da = { id: 'da', name: 'DA', order: 0 };
  m.sheetGroups.sub = { id: 'sub', name: 'Sub', order: 0, parentId: 'da' };
  m.sheetGroups.cc = { id: 'cc', name: 'CC', order: 1 };
  m.sheets.l1 = sheet('l1', 'L1');
  m.sheets.da2 = sheet('da2', 'DA2', 'da', { p1: { id: 'p1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } });
  m.sheets.da100 = sheet('da100', 'DA100', 'da');
  m.sheets.da101 = sheet('da101', 'DA101', 'sub');
  m.sheets.cc01 = sheet('cc01', 'CC01', 'cc');
  m.sheets.da102 = sheet('da102', 'DA102', 'da');
  m.sheetOrder = ['l1', 'da2', 'da100', 'da101', 'cc01', 'da102'];
  return m;
};

/** The sheet ids in the order the Navigator's Sheets lens shows their rows (its tree, depth first). */
const navSheetIds = (m: SceneModel): string[] => {
  const input = { host: m, items: { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] }, templateSizes: {}, issuedSheetIds: new Set(), issues: [], revisions: {} };
  const out: string[] = [];
  const walk = (ns: NavNode[]) => {
    for (const n of ns) {
      if (n.target.t === 'sheet') out.push(n.target.id);
      else if (n.children) walk(n.children);
    }
  };
  walk(sheetsNodes(input as unknown as Parameters<typeof sheetsNodes>[0]));
  return out;
};

describe('1. Move to sheet lists sheets in Navigator order', () => {
  it('groups (subgroups first) with their sheets, then loose sheets, minus the drawing\'s own sheet', () => {
    const m = booked();
    expect(sheetsInNavigatorOrder(m).map((sh) => sh.id)).toEqual(['da101', 'da2', 'da100', 'da102', 'cc01', 'l1']);
    expect(otherSheets(m, 'da2').map((sh) => sh.id)).toEqual(['da101', 'da100', 'da102', 'cc01', 'l1']);
  });

  it('matches the rows the Navigator shows', () => {
    const m = booked();
    const ids = navSheetIds(m);
    expect(ids).toHaveLength(6);
    expect(sheetsInNavigatorOrder(m).map((sh) => sh.id)).toEqual(ids);
  });
});

const viewRow = (id: string): NavNode => ({ key: `view:${id}`, label: id, action: 'open', target: { t: 'view', id } });
const sheetRow = (id: string): NavNode => ({ key: `sheet:${id}`, label: id, action: 'open', target: { t: 'sheet', id } });

describe('2. Place on open sheet shows disabled for a view already on the open sheet', () => {
  it('menuFor lists it disabled with the picker\'s reason; other views keep it enabled', () => {
    const m = booked();
    const place = (id: string) => menuFor(viewRow(id), { sheetOpen: true, host: m, openSheetId: 'da2' }).find((i) => i.id === 'place');
    expect(place('v1')).toEqual({
      id: 'place',
      label: 'Place on open sheet',
      disabled: true,
      reason: ON_THIS_SHEET,
      reasonTitle: ON_THIS_SHEET_TITLE,
    });
    expect(MENU_ON_THIS_SHEET).toBe(ON_THIS_SHEET);
    expect(place('v2')).toEqual({ id: 'place', label: 'Place on open sheet' });
  });

  it('the context menu renders it disabled with the reason, and a click runs nothing', () => {
    const m = booked();
    useStore.setState({ model: m, activeSheetId: 'da2' });
    const ran: string[] = [];
    render(
      <ContextMenu
        node={viewRow('v1')}
        anchor={{ x: 10, y: 10 }}
        host={m}
        sheetOpen
        onClose={() => {}}
        onRun={(id) => ran.push(id)}
        onMoveTo={() => {}}
      />,
    );
    const item = screen.getByRole('menuitem', { name: /Place on open sheet/ });
    expect(item).toBeDisabled();
    expect(item).toHaveTextContent('On this sheet');
    expect(item).toHaveAttribute('title', ON_THIS_SHEET_TITLE);
    fireEvent.click(item);
    expect(ran).toEqual([]);
  });
});

/** Folder 'plans' with manual views; vg differs from preset p, so a pick asks first. */
const folderModel = (): SceneModel => {
  const m = emptyModel();
  for (const id of ['A', 'B']) m.layers[id] = { id, name: `Layer ${id}` };
  const plan = (id: string, extra: Partial<View> = {}): View => ({ id, name: id, kind: 'plan', levelId: 'level-0', scale: 100, ...extra });
  m.views.v1 = plan('v1', { hiddenLayers: ['A'], scale: 200 });
  m.views.vg = plan('vg', { hiddenLayers: ['B'] });
  m.viewPresets.p = { id: 'p', name: 'Plans 1:200', settings: { hiddenLayers: ['A'], scale: 200 } };
  m.viewFolders.plans = { id: 'plans', name: 'Plans', order: 0, items: ['vg', 'v1'] };
  return m;
};

/** The Navigator folder options, re-rendering with the store as the real Navigator does. */
const NavLive = () => {
  const host = useStore((st) => st.model);
  const pending = useStore((st) => st.pendingFolderPreset);
  return (
    <FolderOptionsBlock
      host={host}
      folderId="plans"
      pad={0}
      marks={[]}
      openCell={null}
      openPicker={() => {}}
      pending={pending}
      onPreset={(id) => s().chooseFolderPreset('plans', id)}
      onResolvePending={(p) => s().resolveFolderPreset(p)}
    />
  );
};

describe('3. the folder preset question shows in one place', () => {
  it('a Navigator pick asks in the Navigator; Properties shows only the note', () => {
    useStore.setState({ model: folderModel() });
    // Both surfaces stay on screen: the question ends when its own surface goes.
    const nav = render(<NavLive />);
    const rail = render(<DocRail item={{ kind: 'folder', id: 'plans' }} />);
    act(() => s().chooseFolderPreset('plans', 'p'));
    expect(s().pendingFolderPreset?.origin).toBe('navigator');
    expect(within(nav.container).getByRole('alert')).toHaveTextContent(/inherit Plans 1:200\?/);
    expect(within(nav.container).getByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(within(rail.container).queryByRole('alert')).toBeNull();
    expect(within(rail.container).queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(within(rail.container).getByRole('status')).toHaveTextContent('Waiting for your choice in Navigator');
  });

  it('a Properties pick asks in Properties; the Navigator shows only the note', () => {
    useStore.setState({ model: folderModel() });
    const rail = render(<DocRail item={{ kind: 'folder', id: 'plans' }} />);
    const nav = render(<NavLive />);
    act(() => {
      fireEvent.change(within(rail.container).getByLabelText('View preset'), { target: { value: 'p' } });
    });
    expect(s().pendingFolderPreset?.origin).toBe('properties');
    expect(within(rail.container).getByRole('alert')).toHaveTextContent(/inherit Plans 1:200\?/);
    expect(within(rail.container).queryByRole('status')).toBeNull();
    expect(within(nav.container).queryByRole('alert')).toBeNull();
    expect(within(nav.container).queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(within(nav.container).getByRole('status')).toHaveTextContent('Waiting for your choice in Properties');
  });
});

describe('4. Add to issue set on the sheet and sheet group row menus (UI-23)', () => {
  const withSets = (): SceneModel => {
    const m = booked();
    m.issueSets.a = { id: 'a', name: 'DA set', documents: [newIssueDocument('d1', 'Drawings', [{ kind: 'group', groupId: 'cc' }])] };
    m.issueSets.b = {
      id: 'b',
      name: 'CC set',
      documents: [newIssueDocument('d2', 'Main'), newIssueDocument('d3', 'Extra', [{ kind: 'sheet', sheetId: 'l1' }])],
    };
    return m;
  };

  it('menuFor lists it for sheets and sheet groups, disabled with a reason when there are no issue sets', () => {
    const m = withSets();
    expect(menuFor(sheetRow('da2'), { sheetOpen: false, host: m }).map((i) => i.id)).toEqual([
      'open',
      'rename',
      'duplicate',
      'addToIssueSet',
      'delete',
    ]);
    const group: NavNode = { key: 'sgroup:da', label: 'DA', action: 'toggle', target: { t: 'sheetGroup', id: 'da' } };
    expect(menuFor(group, { sheetOpen: false, host: m }).map((i) => i.id)).toEqual(['rename', 'addToIssueSet', 'delete']);
    const none = booked();
    expect(menuFor(sheetRow('da2'), { sheetOpen: false, host: none }).find((i) => i.id === 'addToIssueSet')).toMatchObject({
      disabled: true,
      reason: 'No issue sets',
    });
  });

  it('lists every issue set document and marks the ones that already hold the sheet', () => {
    const m = withSets();
    expect(issueDocChoices(m, { kind: 'sheet', sheetId: 'cc01' })).toEqual([
      { setId: 'b', docId: 'd2', label: 'CC set: Main', has: false },
      { setId: 'b', docId: 'd3', label: 'CC set: Extra', has: false },
      { setId: 'a', docId: 'd1', label: 'DA set', has: true },
    ]);
  });

  it('picking a document adds the entry as one undo step; a held one adds nothing', () => {
    useStore.setState({ model: withSets(), history: { past: [], future: [] } });
    render(
      <ContextMenu
        node={sheetRow('da2')}
        anchor={{ x: 10, y: 10 }}
        host={s().model}
        sheetOpen={false}
        onClose={() => {}}
        onRun={() => {}}
        onMoveTo={() => {}}
      />,
    );
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Add to issue set/ }));
    });
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'CC set: Main' }));
    });
    expect(s().model.issueSets.b.documents[0].entries).toEqual([{ kind: 'sheet', sheetId: 'da2' }]);
    act(() => s().undo());
    expect(s().model.issueSets.b.documents[0].entries).toEqual([]);
    expect(addToIssueDocument({ t: 'sheet', id: 'cc01' }, 'a', 'd1')).toBe(false);
    expect(s().model.issueSets.a.documents[0].entries).toEqual([{ kind: 'group', groupId: 'cc' }]);
    expect(addToIssueDocument({ t: 'sheetGroup', id: 'da' }, 'a', 'd1')).toBe(true);
    expect(s().model.issueSets.a.documents[0].entries).toEqual([
      { kind: 'group', groupId: 'cc' },
      { kind: 'group', groupId: 'da' },
    ]);
  });
});
