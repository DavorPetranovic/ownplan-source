// @vitest-environment jsdom
/**
 * Browser-test round 34, review of groups a and b:
 * 1. A folder preset question asks only on the surface it was picked in, so
 *    it ends (as a cancel) when that surface goes away; the other surface's
 *    note never points at a question no longer on screen.
 * 2. The Navigator sheet order still lists a sheet whose group chain loops,
 *    so Move to sheet never loses it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, type SceneModel, type View } from '@core/index';
import { useStore } from '@state/store';
import { sheetsInNavigatorOrder } from '@ui/navigator/navModel';
import { otherSheets } from '@ui/palette/DrawingActions';
import { FolderOptionsBlock } from '@ui/navigator/ViewOptionsBlock';
import { DocRail } from '@ui/panels/DocRail';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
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

const Nav = () => {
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

describe('1. a folder preset question ends with the surface that asks it', () => {
  it('Properties going away cancels its own question; the Navigator note goes with it', () => {
    useStore.setState({ model: folderModel() });
    const rail = render(<DocRail item={{ kind: 'folder', id: 'plans' }} />);
    render(<Nav />);
    act(() => {
      fireEvent.change(screen.getByLabelText('View preset'), { target: { value: 'p' } });
    });
    expect(s().pendingFolderPreset?.origin).toBe('properties');
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your choice in Properties');
    act(() => rail.unmount());
    expect(s().pendingFolderPreset).toBeNull();
    expect(s().model.viewFolders.plans.viewPresetId).toBeUndefined();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('the Navigator options going away cancel their own question', () => {
    useStore.setState({ model: folderModel() });
    const nav = render(<Nav />);
    act(() => s().chooseFolderPreset('plans', 'p'));
    expect(s().pendingFolderPreset?.origin).toBe('navigator');
    act(() => nav.unmount());
    expect(s().pendingFolderPreset).toBeNull();
    expect(s().model.viewFolders.plans.viewPresetId).toBeUndefined();
  });

  it('the surface showing only the note leaves the question waiting', () => {
    useStore.setState({ model: folderModel() });
    render(<Nav />);
    const rail = render(<DocRail item={{ kind: 'folder', id: 'plans' }} />);
    act(() => s().chooseFolderPreset('plans', 'p'));
    act(() => rail.unmount());
    expect(s().pendingFolderPreset).toMatchObject({ folderId: 'plans', origin: 'navigator' });
    expect(screen.getByRole('alert')).toHaveTextContent(/inherit Plans 1:200\?/);
  });
});

describe('2. Navigator sheet order keeps a sheet in a looping group chain', () => {
  it('lists it last, and Move to sheet offers it', () => {
    const m = emptyModel();
    m.sheetGroups.a = { id: 'a', name: 'A', order: 0, parentId: 'b' };
    m.sheetGroups.b = { id: 'b', name: 'B', order: 1, parentId: 'a' };
    m.sheets.s1 = { id: 's1', name: 'One', number: '1', size: 'A1', viewports: {} };
    m.sheets.s2 = { id: 's2', name: 'Two', number: '2', size: 'A1', viewports: {}, groupId: 'a' };
    m.sheetOrder = ['s2', 's1'];
    expect(sheetsInNavigatorOrder(m).map((sh) => sh.id)).toEqual(['s1', 's2']);
    expect(otherSheets(m, 's1').map((sh) => sh.id)).toEqual(['s2']);
  });
});
