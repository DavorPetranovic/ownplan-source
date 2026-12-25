// @vitest-environment jsdom
/**
 * The documentation Navigator (S4) against the real store: one click opens a
 * view and a second click does nothing (UI-18); the tab dot follows the open
 * item; a folder preset previews the manual views it would change and Apply
 * makes them inherit (UI-5 A), in one undo step; a view's options block shows
 * its mode; Delete with the Navigator focused confirms a cascade (UI-22);
 * search clears on Esc (UI-24); the new S4 documentation actions undo.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { getCommand } from '@ui/commands';
import { resolveViewSettings } from '@core/index';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

beforeEach(() => {
  useDisplayPrefs.setState({ navTab: 'views', navOpen: {}, inheritanceMarks: 'both' });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

/** Two plan views, a layer preset and a view preset that hides layer L1. */
const seed = () => {
  const level = s().activeLevelId;
  const layer = s().addLayer('L1');
  const a = s().addView('plan', 'Plan A', { levelId: level });
  const b = s().addView('plan', 'Plan B', { levelId: level });
  const lp = s().addLayerPreset('Hide L1', [layer])!;
  const vp = s().addViewPreset('DA plan', { layerPresetId: lp })!;
  return { level, layer, a, b, lp, vp };
};

const rowOf = (title: string) => screen.getByTitle(title);

describe('DocNavigator', () => {
  it('opens a view on one click; a second click on the open view does nothing (UI-18)', async () => {
    const { a } = seed();
    render(<DocNavigator />);
    await userEvent.click(rowOf('Plan A'));
    expect(s().activeViewId).toBe(a);
    expect(rowOf('Plan A')).toHaveAttribute('aria-current', 'true');
    await userEvent.click(rowOf('Plan A'));
    expect(s().activeViewId).toBe(a);
  });

  it('puts a dot on the tab that holds the open item', async () => {
    const { a } = seed();
    // Plan pane alone (a split also shows the 3D row as open, in the Project tab).
    s().setViewportLayout('2d');
    s().openView(a);
    useDisplayPrefs.setState({ navTab: 'project' });
    render(<DocNavigator />);
    const views = screen.getByRole('tab', { name: /Views/ });
    expect(views.querySelector('.dn-dot')).not.toBeNull();
    expect(views).toHaveAttribute('title', 'Holds the open item');
    const sheets = screen.getByRole('tab', { name: /Sheets/ });
    expect(sheets.querySelector('.dn-dot')).toBeNull();
    expect(sheets).not.toHaveAttribute('title');
  });

  it('a folder preset previews the manual views it would change; Apply makes them inherit in one undo step', async () => {
    const { a, b, vp, layer } = seed();
    const folder = s().addViewFolder('Plans')!;
    s().moveViewToFolder(a, folder);
    s().moveViewToFolder(b, folder);
    s().openView(a);
    render(<DocNavigator />);

    await userEvent.click(screen.getAllByRole('button', { name: 'folder options' })[0]);
    await userEvent.click(screen.getByTitle('No view preset on this folder'));
    await userEvent.click(screen.getByRole('menuitem', { name: 'DA plan' }));
    expect(screen.getByText(/Make 2 manual views inherit DA plan?/)).toBeInTheDocument();
    // Nothing changed yet.
    expect(s().model.viewFolders[folder].viewPresetId).toBeUndefined();

    const before = s().history.past.length;
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(s().model.viewFolders[folder].viewPresetId).toBe(vp);
    expect(s().model.views[a].settingsMode).toBe('inherit');
    expect(s().history.past.length).toBe(before + 1);
    // The open view now shows through the preset: its layer is hidden on the canvas.
    expect(s().hiddenLayerIds[layer]).toBe(true);

    s().undo();
    expect(s().model.viewFolders[folder].viewPresetId).toBeUndefined();
    expect(s().hiddenLayerIds[layer]).toBeFalsy();
  });

  it('Keep manual views gives the folder its preset and marks the views as exceptions', async () => {
    const { a, b, vp } = seed();
    const folder = s().addViewFolder('Plans')!;
    s().moveViewToFolder(a, folder);
    s().moveViewToFolder(b, folder);
    render(<DocNavigator />);
    await userEvent.click(screen.getAllByRole('button', { name: 'folder options' })[0]);
    await userEvent.click(screen.getByTitle('No view preset on this folder'));
    await userEvent.click(screen.getByRole('menuitem', { name: 'DA plan' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep manual views' }));
    expect(s().model.viewFolders[folder].viewPresetId).toBe(vp);
    expect(s().model.views[a].settingsMode ?? 'manual').toBe('manual');
    expect(rowOf('Plan A').className).toContain('xc');
    // Exception tone off: no tone.
    act(() => useDisplayPrefs.getState().setInheritanceMarks('lines'));
    expect(rowOf('Plan A').className).not.toContain('xc');
  });

  it('the view options block shows the mode and switches a view to a preset', async () => {
    const { a, vp, layer } = seed();
    render(<DocNavigator />);
    const row = rowOf('Plan A');
    await userEvent.click(within(row).getByRole('button', { name: 'view settings' }));
    expect(screen.getByTitle('Manual: the view sets its own values')).toBeInTheDocument();
    await userEvent.click(screen.getByTitle('Manual: the view sets its own values'));
    await userEvent.click(screen.getByRole('menuitem', { name: 'DA plan' }));
    expect(s().model.views[a]).toMatchObject({ settingsMode: 'preset', viewPresetId: vp });
    expect(screen.getByTitle('View preset: DA plan')).toBeInTheDocument();
    expect(resolveViewSettings(s().model.views[a], s().model).hiddenLayers).toEqual([layer]);
  });

  it('Delete with the Navigator focused confirms a cascade and names it (UI-22)', async () => {
    const { a } = seed();
    const sheet = s().addSheet('A1', 'Site');
    s().addDrawing(sheet, a);
    render(<DocNavigator />);
    await userEvent.click(rowOf('Plan B'));
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'ArrowUp' });
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Delete' });
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Also removes 1 drawing on sheet Site.');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(s().model.views[a]).toBeUndefined();
    expect(Object.keys(s().model.sheets[sheet].viewports)).toHaveLength(0);
    s().undo();
    expect(s().model.views[a]).toBeDefined();
  });

  it('search filters by name and Esc clears it (UI-24)', async () => {
    seed();
    render(<DocNavigator />);
    const box = screen.getByRole('textbox', { name: 'Filter' });
    await userEvent.type(box, 'plan b');
    expect(screen.queryByTitle('Plan A')).toBeNull();
    expect(rowOf('Plan B')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(box).toHaveValue('');
    expect(rowOf('Plan A')).toBeInTheDocument();
  });

  it('the Placed chip cycles and says how many rows it hides', async () => {
    const { a } = seed();
    const sheet = s().addSheet('A1', 'Site');
    s().addDrawing(sheet, a);
    render(<DocNavigator />);
    await userEvent.click(screen.getByRole('button', { name: 'Placed: all' }));
    expect(screen.getByRole('button', { name: 'Placed' })).toBeInTheDocument();
    expect(screen.queryByTitle('Plan B')).toBeNull();
    expect(screen.getByText('1 hidden')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(rowOf('Plan B')).toBeInTheDocument();
  });

  it('Place view is enabled only while a sheet is open', () => {
    seed();
    useDisplayPrefs.setState({ navTab: 'sheets' });
    const { unmount } = render(<DocNavigator />);
    expect(screen.getByRole('button', { name: 'Place view' })).toBeDisabled();
    unmount();
    s().openSheet(s().addSheet('A1', 'Site'));
    render(<DocNavigator />);
    expect(screen.getByRole('button', { name: 'Place view' })).toBeEnabled();
  });
});

describe('S4 documentation actions and commands', () => {
  it('folder sort, view scale and view layer preset are one undo step each', () => {
    const { a, lp, layer } = seed();
    const folder = s().addViewFolder('Plans')!;
    s().setFolderSort(folder, 'name');
    expect(s().model.viewFolders[folder].sort).toBe('name');
    s().undo();
    expect(s().model.viewFolders[folder].sort).toBeUndefined();

    s().setViewScale(a, 50);
    expect(s().model.views[a].scale).toBe(50);
    s().setViewScale(a, -1); // refused: no step
    s().undo();
    expect(s().model.views[a].scale).toBe(100);

    s().openView(a);
    s().setViewLayerPreset(a, lp);
    expect(s().hiddenLayerIds[layer]).toBe(true);
    // Back to the view's own layers keeps what the preset hid.
    s().setViewLayerPreset(a, null);
    expect(resolveViewSettings(s().model.views[a], s().model)).toMatchObject({ layerPresetId: null, hiddenLayers: [layer] });
  });

  it('Options > Navigator > Inheritance marks sets the preference', () => {
    getCommand('navigator.inheritanceMarks.tone')!.run(s());
    expect(useDisplayPrefs.getState().inheritanceMarks).toBe('tone');
    expect(getCommand('navigator.inheritanceMarks.tone')!.active!(s())).toBe(true);
    getCommand('navigator.inheritanceMarks.both')!.run(s());
    expect(useDisplayPrefs.getState().inheritanceMarks).toBe('both');
  });
});
