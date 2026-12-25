// @vitest-environment jsdom
/**
 * Underlays in a 2D drawing (Dev Note 29b1670f): the References panel is
 * retired. The 2D drawing's Navigator row places a PDF, an image or a DXF; the
 * drawing's underlays list under its row and select from there or from the
 * canvas; a selected underlay shows its values in Properties (name, X, Y,
 * scale, rotation, opacity, a DXF's status) and its verbs on its palette (Set
 * origin, Rotate, Crop, Add hole, Clear crop, Delete). A click on the canvas
 * selects an underlay as it selects a fill; its boundary parts are covered in
 * tests/underlayBoundary.test.ts.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { PLACE_FILE_LABEL } from '@ui/navigator/navModel';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { ReferenceActions } from '@ui/palette/ReferenceActions';
import { PALETTES } from '@ui/selection/palettes';
import { KIND_PANELS } from '@ui/selection/kindPanels';
import { shownNumber } from '@ui/panels/ReferenceProperties';
import { selectElements } from '@ui/navigator/navActions';
import { getCommand } from '@ui/commands';
import { REFERENCE_ACCEPT } from '@state/referenceImport';
import { handleGlobalKey } from '@ui/globalKeys';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

const IMAGE = { mime: 'image/jpeg', data: 'aGVsbG8=', width: 400, height: 300 };

/** A 2D drawing holding an image and a DXF underlay; the model is open again afterwards. */
const seed = () => {
  const host = s().activeSpaceId;
  const item = s().addItem('drawing-2d');
  const image = s().addReference({ name: 'site.pdf, page 2', kind: 'image', fileName: 'site.pdf', mimeType: 'application/pdf', image: { ...IMAGE }, placement: { x: 0, y: 0, scale: 0.5, rotation: 0 } });
  const dxf = s().addReference({ name: 'survey.dxf', kind: 'dxf', fileName: 'survey.dxf', placement: { x: 0, y: 0, scale: 1, rotation: 0 } });
  s().switchSpace(host);
  expect(s().activeSpaceId).toBe(host);
  return { host, item, image, dxf };
};

const row = (key: string) => document.querySelector(`[data-key="${CSS.escape(key)}"]`) as HTMLElement | null;

describe('the References panel is retired', () => {
  it('no References panel module and no References section on the side panel', async () => {
    const mods = import.meta.glob('../../src/ui/panels/ReferencesPanel.tsx');
    expect(Object.keys(mods)).toEqual([]);
  });
});

describe('the 2D drawing row places and lists underlays', () => {
  it('its menu offers Place PDF, image or DXF', () => {
    const { item } = seed();
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'project', navOpen: { 'p:src': true, 'pk:drawings': true } });
    render(<DocNavigator />);
    fireEvent.contextMenu(row(`drawing:${item}`)!);
    expect(screen.getByRole('menuitem', { name: PLACE_FILE_LABEL })).toBeInTheDocument();
  });

  it('its menu item opens the drawing, picks files and places them in it, the last selected', async () => {
    const { item } = seed();
    let input: HTMLInputElement | null = null;
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      input = this;
    });
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'project', navOpen: { 'p:src': true, 'pk:drawings': true } });
    render(<DocNavigator />);
    fireEvent.contextMenu(row(`drawing:${item}`)!);
    fireEvent.click(screen.getByRole('menuitem', { name: PLACE_FILE_LABEL }));
    expect(s().activeSpaceId).toBe(item);
    expect(input).not.toBeNull();
    const picker = input as unknown as HTMLInputElement;
    expect(picker.accept).toBe(REFERENCE_ACCEPT);
    expect(picker.multiple).toBe(true);
    const text = '0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n';
    const file = new File([text], 'boundary.dxf', { type: '' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(text).buffer });
    Object.defineProperty(picker, 'files', { value: [file] });
    picker.onchange?.(new Event('change'));
    await vi.waitFor(() => expect(Object.values(s().model.references).some((r) => r.name === 'boundary.dxf')).toBe(true));
    const placed = Object.values(s().model.references).find((r) => r.name === 'boundary.dxf')!;
    await vi.waitFor(() => expect(s().selection).toEqual({ kind: 'reference', id: placed.id }));
    expect(s().activeSpaceId).toBe(item);
  });

  it('is also a File command, enabled only while a 2D drawing is open', () => {
    const { item } = seed();
    const cmd = getCommand('file.placeUnderlay')!;
    expect(cmd.label).toBe(PLACE_FILE_LABEL);
    expect(cmd.enabled!(s())).toBe(false);
    s().switchSpace(item);
    expect(cmd.enabled!(s())).toBe(true);
  });

  it('a Model lens underlay row selects the underlay', () => {
    // The Model lens lists the model's own underlays (a save from before 2D drawings held them).
    const id = s().addReference({ name: 'old.dxf', kind: 'dxf', fileName: 'old.dxf', placement: { x: 0, y: 0, scale: 1, rotation: 0 } });
    selectElements([{ kind: 'underlay', id }]);
    expect(s().selection).toEqual({ kind: 'reference', id });
  });

  it('lists the drawing underlays; a click opens the drawing and selects one', () => {
    const { item, image, dxf } = seed();
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'project', navOpen: { 'p:src': true, 'pk:drawings': true, [`drawing:${item}`]: true } });
    render(<DocNavigator />);
    expect(row(`underlay:${item}:${dxf}`)).not.toBeNull();
    fireEvent.click(row(`underlay:${item}:${image}`)!);
    expect(s().activeSpaceId).toBe(item);
    expect(s().selection).toEqual({ kind: 'reference', id: image });
  });
});

describe('a selected underlay: values in Properties, verbs on its palette', () => {
  const openWith = (pick: 'image' | 'dxf') => {
    const ids = seed();
    s().switchSpace(ids.item);
    s().selectReference(ids[pick]);
    return ids;
  };

  it('shows placement values rounded: two decimals, four significant figures below 1', () => {
    expect(shownNumber(0.0846774775)).toBe(0.08468);
    expect(shownNumber(12345.678)).toBe(12345.68);
    expect(shownNumber(0)).toBe(0);
  });

  it('registers a Properties panel and a palette for the kind', () => {
    expect(KIND_PANELS.reference).toBeTruthy();
    expect(PALETTES.reference).toBeTruthy();
  });

  it('Properties edits name, X, Y, scale, rotation and opacity of an image', () => {
    const { image } = openWith('image');
    render(<SelectionSettingsPanel />);
    // The header name already says the file and page: no source card repeats it.
    expect(screen.queryByText('PDF page (picture)')).toBeNull();
    expect(screen.queryByText(/400 × 300 px/)).toBeNull();
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    expect(name.value).toBe('site.pdf, page 2');
    fireEvent.change(screen.getByLabelText('X'), { target: { value: '1500' } });
    fireEvent.keyDown(screen.getByLabelText('X'), { key: 'Enter' });
    expect(s().model.references[image].placement!.x).toBe(1500);
    fireEvent.change(screen.getByLabelText('Scale'), { target: { value: '50' } });
    fireEvent.keyDown(screen.getByLabelText('Scale'), { key: 'Enter' });
    expect(s().model.references[image].placement!.scale).toBe(50);
    fireEvent.change(screen.getByLabelText('Rotation'), { target: { value: '90' } });
    fireEvent.keyDown(screen.getByLabelText('Rotation'), { key: 'Enter' });
    expect(s().model.references[image].placement!.rotation).toBeCloseTo(90);
    expect(screen.getByLabelText('Opacity')).toBeInTheDocument();
    fireEvent.change(name, { target: { value: 'Ground floor' } });
    fireEvent.blur(name);
    expect(s().model.references[image].name).toBe('Ground floor');
    // Renamed, the card names the source file; pixel size waits in its tooltip.
    expect(screen.getByText('PDF page (picture)')).toBeInTheDocument();
    expect(screen.getByText('site.pdf').getAttribute('title')).toMatch(/400 × 300 px/);
  });

  it('a DXF shows its status and no opacity', () => {
    openWith('dxf');
    render(<SelectionSettingsPanel />);
    expect(screen.getByText('DXF drawing')).toBeInTheDocument();
    expect(screen.getByText('Reading…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Opacity')).toBeNull();
  });

  it('the palette holds Set origin, Rotate, Crop and Delete; a crop adds Add hole and Clear crop', () => {
    const { image } = openWith('image');
    const { rerender } = render(<ReferenceActions referenceId={image} />);
    for (const label of ['Set origin', 'Rotate', 'Crop', 'Delete underlay'])
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    // The boundary is edited by its edges and corners, as a fill's outline: no second way.
    expect(screen.queryByRole('button', { name: 'Edit boundary' })).toBeNull();
    expect(screen.getByTitle('Tab over an edge to edit it')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add hole' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Set origin' }));
    expect(s().setOrigin?.referenceId).toBe(image);
    s().setReferenceClip(image, { outer: [[0, 0], [100, 0], [100, 100]], holes: [] });
    rerender(<ReferenceActions referenceId={image} />);
    expect(screen.getByRole('button', { name: 'Redraw crop' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear crop' }));
    expect(s().model.references[image].clip).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Delete underlay' }));
    expect(s().model.references[image]).toBeUndefined();
    expect(s().selection).toBeNull();
  });

  it('Move is the shared Move: base point, then destination, with the Move HUD in the palette', () => {
    const { image } = openWith('image');
    const { rerender } = render(<ReferenceActions referenceId={image} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(s().move?.target).toEqual({ kind: 'reference', id: image });
    rerender(<ReferenceActions referenceId={image} />);
    expect(screen.queryByRole('button', { name: 'Set origin' })).toBeNull();
    s().setMoveBase([10, 10]);
    s().moveCursor([110, 60]);
    s().commitMove();
    expect(s().model.references[image].placement).toMatchObject({ x: 100, y: 50, scale: 0.5 });
    expect(s().selection).toEqual({ kind: 'reference', id: image });
    s().undo();
    expect(s().model.references[image].placement).toMatchObject({ x: 0, y: 0 });
  });

  it('a verb started from the palette keeps the underlay selected and shows as running', () => {
    const { image } = openWith('image');
    s().openPalette({ kind: 'reference', id: image }, 10, 10);
    const { rerender } = render(<ReferenceActions referenceId={image} />);
    for (const [label, running] of [
      ['Set origin', () => s().setOrigin?.referenceId],
      ['Rotate', () => s().rotateRef?.referenceId],
      ['Crop', () => s().crop?.referenceId],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      rerender(<ReferenceActions referenceId={image} />);
      expect(running()).toBe(image);
      expect(s().selection).toEqual({ kind: 'reference', id: image });
      expect(s().palette?.target).toEqual({ kind: 'reference', id: image });
      expect(screen.getByRole('button', { name: label }).className).toMatch(/open/);
    }
  });

  it('Delete on the keyboard removes the selected underlay (selection table)', () => {
    const { dxf } = openWith('dxf');
    s().deleteSelection();
    expect(s().model.references[dxf]).toBeUndefined();
  });

  it('the Delete key reaches a selected underlay', () => {
    const { image } = openWith('image');
    handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(s().model.references[image]).toBeUndefined();
    expect(s().selection).toBeNull();
  });
});

describe('canvas picks select the underlay', () => {
  it('a click on a DXF line opens the underlay palette', () => {
    const { item, dxf } = seed();
    s().switchSpace(item);
    useStore.setState({ hover: { candidates: [{ kind: 'reference', refId: dxf, index: 0, layer: '0' }], index: 0, screen: [0, 0], listVisible: false } });
    s().commitPick(false, 10, 10);
    expect(s().selection).toEqual({ kind: 'reference', id: dxf });
    expect(s().palette?.target).toEqual({ kind: 'reference', id: dxf });
  });

  it('a plain click inside an image underlay selects it, as a click on a fill does', () => {
    const { item, image, dxf } = seed();
    s().switchSpace(item);
    s().selectReference(dxf);
    s().updateHoverAt([100, 75], 5, [0, 0]);
    expect(s().hover?.candidates[s().hover!.index]).toEqual({ kind: 'reference', refId: image, index: -1, layer: '' });
    s().commitPick(false, 10, 10);
    expect(s().selection).toEqual({ kind: 'reference', id: image });
    expect(s().palette?.target).toEqual({ kind: 'reference', id: image });
  });

  it('off the underlay nothing is under the cursor; Escape clears the selection', () => {
    const { item, image } = seed();
    s().switchSpace(item);
    s().selectReference(image);
    s().updateHoverAt([900, 900], 5, [0, 0]);
    expect(s().hover).toBeNull();
    handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(s().selection).toBeNull();
  });

  it('a vector PDF page picks like a picture: anywhere on the page a plain click selects it; off the page nothing', () => {
    const { item, dxf } = seed();
    s().switchSpace(item);
    const pdf = s().addReference({ name: 'plan.pdf, page 2', kind: 'pdf', page: 2, pageSize: [420, 297], fileName: 'plan.pdf', placement: { x: 1000, y: 0, scale: 1, rotation: 0 } });
    s().selectReference(dxf);
    s().updateHoverAt([1300, 200], 5, [0, 0]);
    expect(s().hover?.candidates[s().hover!.index]).toMatchObject({ kind: 'reference', refId: pdf, index: -1 });
    s().commitPick(false, 10, 10);
    expect(s().selection).toEqual({ kind: 'reference', id: pdf });
    s().updateHoverAt([1500, 200], 5, [0, 0]);
    expect((s().hover?.candidates ?? []).some((x) => x.kind === 'reference' && x.refId === pdf)).toBe(false);
  });

  it('the hover finds an image under the cursor, behind everything else, and not outside it', () => {
    const { item, image } = seed();
    s().switchSpace(item);
    // 400 x 300 px at 0.5 mm per px: 200 x 150 mm from the origin.
    s().updateHoverAt([100, 75], 5, [0, 0]);
    const c = s().hover?.candidates ?? [];
    expect(c.some((x) => x.kind === 'reference' && x.refId === image)).toBe(true);
    s().updateHoverAt([300, 75], 5, [0, 0]);
    expect((s().hover?.candidates ?? []).some((x) => x.kind === 'reference' && x.refId === image)).toBe(false);
  });
});
