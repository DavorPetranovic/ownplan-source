// @vitest-environment jsdom
/**
 * View presets in the Views tab and the view preset dialog (v72):
 * - the Views tab lists the presets in a View presets box;
 * - double-click, Enter, the row's button and the context menu's Edit preset…
 *   each open the dialog; + New > View preset opens it on the new preset;
 * - Scale, Layer preset and Trace write the preset (read back through a view
 *   on it); Left to each view clears scale and trace; Escape closes.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { emptyModel, resolveViewSettings, type SceneModel } from '@core/index';
import { useStore, hostModel } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { ViewPresetDialog } from '@ui/navigator/ViewPresetDialog';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

/** Plan view v1 on preset p1 (scale 50), layer preset lp1, view v2 Manual. */
const host = (): SceneModel => {
  const m = emptyModel();
  m.layerPresets.lp1 = { id: 'lp1', name: 'Planning', states: {}, otherLayers: 'visible' };
  m.viewPresets.p1 = { id: 'p1', name: 'DA plan', settings: { scale: 50 } };
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100, settingsMode: 'preset', viewPresetId: 'p1' };
  m.views.v2 = { id: 'v2', name: 'Upper', kind: 'plan', levelId: 'level-0', scale: 100 };
  return m;
};

/** The dialog mounted the way App mounts it. */
const Mount = () => {
  const id = useStore((st) => st.presetEditorId);
  return id ? <ViewPresetDialog key={id} presetId={id} /> : null;
};

const setup = () => {
  useStore.setState({ model: host(), history: { past: [], future: [] } });
  render(
    <>
      <DocNavigator />
      <Mount />
    </>,
  );
};

const v1 = () => resolveViewSettings(hostModel(s()).views.v1, hostModel(s()));
const dialog = () => screen.queryByRole('dialog', { name: 'Edit view preset' });
const presetRow = () => screen.getByRole('treeitem', { name: /DA plan/ });

beforeEach(() => {
  useDisplayPrefs.setState({ navTab: 'views', navOpen: {} });
});

describe('the Views tab lists the view presets', () => {
  it('under a View presets box, after the views', () => {
    setup();
    expect(screen.getByRole('treeitem', { name: /View presets/ })).toBeInTheDocument();
    expect(presetRow()).toBeInTheDocument();
  });

  it('no box without presets', () => {
    const m = host();
    m.viewPresets = {};
    m.views.v1 = { ...m.views.v1, settingsMode: 'manual', viewPresetId: undefined };
    useStore.setState({ model: m, history: { past: [], future: [] } });
    render(<DocNavigator />);
    expect(screen.queryByRole('treeitem', { name: /View presets/ })).toBeNull();
  });
});

describe('ways into the dialog', () => {
  it('double-click on the row', () => {
    setup();
    fireEvent.doubleClick(presetRow());
    expect(dialog()).toBeInTheDocument();
  });

  it('Enter on the selected row', () => {
    setup();
    fireEvent.click(presetRow());
    expect(dialog()).toBeNull();
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Enter' });
    expect(dialog()).toBeInTheDocument();
  });

  it("the row's Edit view preset button", async () => {
    setup();
    await userEvent.click(within(presetRow()).getByRole('button', { name: /edit view preset/i }));
    expect(dialog()).toBeInTheDocument();
  });

  it("the context menu's Edit preset…", async () => {
    setup();
    fireEvent.contextMenu(presetRow());
    await userEvent.click(screen.getByRole('menuitem', { name: /Edit preset…/ }));
    expect(dialog()).toBeInTheDocument();
  });

  it('+ New > View preset opens it on the new preset and stays in the Views tab', async () => {
    setup();
    const before = Object.keys(hostModel(s()).viewPresets);
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: /^View preset/ }));
    const id = Object.keys(hostModel(s()).viewPresets).find((k) => !before.includes(k))!;
    expect(id).toBeTruthy();
    expect(s().presetEditorId).toBe(id);
    expect(dialog()).toBeInTheDocument();
    expect(useDisplayPrefs.getState().navTab).toBe('views');
    // The name typed in the dialog joins the create step: one undo takes the preset away.
    const name = within(dialog()!).getByRole('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(name);
    const steps = s().history.past.length;
    fireEvent.change(name, { target: { value: 'Working' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(hostModel(s()).viewPresets[id].name).toBe('Working');
    expect(s().history.past.length).toBe(steps);
  });
});

describe('editing writes the preset', () => {
  const open = () => {
    setup();
    act(() => s().openPresetEditor('p1'));
    return dialog()!;
  };

  it('Scale, and Left to each view clears it', () => {
    const d = open();
    expect(v1().scale).toBe(50);
    fireEvent.change(within(d).getByRole('combobox', { name: 'Scale' }), { target: { value: '200' } });
    expect(v1().scale).toBe(200);
    fireEvent.change(within(d).getByRole('combobox', { name: 'Scale' }), { target: { value: '' } });
    expect(hostModel(s()).viewPresets.p1.settings.scale).toBeUndefined();
    expect(v1().scale).toBe(100);
  });

  it('Layer preset', () => {
    const d = open();
    fireEvent.change(within(d).getByRole('combobox', { name: 'Layer preset' }), { target: { value: 'lp1' } });
    expect(v1().layerPresetId).toBe('lp1');
    fireEvent.change(within(d).getByRole('combobox', { name: 'Layer preset' }), { target: { value: '' } });
    expect(v1().layerPresetId).toBeNull();
  });

  it('Trace: a drawing, its colour, Off, and Left to each view', () => {
    setup();
    let drawing = '';
    act(() => {
      drawing = s().addItem('drawing-2d');
    });
    act(() => {
      s().ensureHostActive();
      s().openPresetEditor('p1');
    });
    const d = dialog()!;
    const trace = () => within(d).getByRole('combobox', { name: 'Trace' });
    fireEvent.change(trace(), { target: { value: `d:${drawing}` } });
    expect(v1().trace).toMatchObject({ spaceId: drawing, enabled: true });
    const swatch = within(d).getByLabelText('Trace colour');
    fireEvent.change(swatch, { target: { value: '#112233' } });
    expect(v1().trace?.color).toBe('#112233');
    fireEvent.change(trace(), { target: { value: 'off' } });
    expect(v1().trace).toMatchObject({ enabled: false });
    fireEvent.change(trace(), { target: { value: '' } });
    expect(hostModel(s()).viewPresets.p1.settings.trace).toBeUndefined();
    expect(v1().trace).toBeNull();
  });

  it('counts the views on the preset', () => {
    const d = open();
    expect(within(d).getByText(/Used by 1 view$/)).toBeInTheDocument();
  });
});

describe('closing', () => {
  it('Escape closes; Escape in the name field only puts the name back', () => {
    setup();
    act(() => s().openPresetEditor('p1'));
    const name = within(dialog()!).getByRole('textbox', { name: 'Name' });
    name.focus();
    fireEvent.change(name, { target: { value: 'Something else' } });
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(dialog()).toBeInTheDocument();
    expect(hostModel(s()).viewPresets.p1.name).toBe('DA plan');
    expect(name).toHaveValue('DA plan');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(dialog()).toBeNull();
  });

  it('the close button', async () => {
    setup();
    act(() => s().openPresetEditor('p1'));
    await userEvent.click(within(dialog()!).getByRole('button', { name: 'Close' }));
    expect(dialog()).toBeNull();
  });
});
