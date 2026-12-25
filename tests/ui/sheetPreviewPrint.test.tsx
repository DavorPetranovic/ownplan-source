// @vitest-environment jsdom
/**
 * The on-screen sheet draws what print draws (P4 A): every drawing on a sheet
 * tile is the SVG exporter's own content, so a plan of walls shows its walls
 * (the tile used to draw plan edges only), and the primitives inside each
 * drawing's clip match the exported SVG one for one on the demo sheets.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import {
  LEVEL_0_ID,
  PROJECTION_INK,
  SHEET_DEMO_PLAN_SHEET,
  SHEET_DEMO_SECTION_SHEET,
  createPolygonProfile,
  createWall,
  emptyModel,
  insertSheetPrintDemo,
  makeId,
  sheetToSvg,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { planPrintOptionsFor } from '@render/projection/planExport';
import { precomputeSectionBeyond } from '@render/projection/sectionExport';
import { SheetView } from '@ui/SheetView';
import { sheetDrawingBuilds } from '@ui/sheetDrawing';

const INITIAL_STATE = useStore.getState();
const INITIAL_PLAN_CUT = useDisplayPrefs.getState().planCut;
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState({ planCut: INITIAL_PLAN_CUT });
});

/**
 * What File > Export SVG writes for `sheetId` (the same print options the
 * export passes), parsed as inline SVG in HTML so it serializes as the sheet
 * tile's own markup does.
 */
const exportedSvg = (m: SceneModel, sheetId: string): Document =>
  new DOMParser().parseFromString(
    sheetToSvg(m, sheetId, undefined, precomputeSectionBeyond(m, [sheetId]), planPrintOptionsFor(m, [sheetId])),
    'text/html',
  );

const clipHtml = (root: ParentNode, vpId: string): string | undefined =>
  root.querySelector(`g[clip-path="url(#clip-${vpId})"]`)?.innerHTML;

const frame = () => act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
const until = async (done: () => boolean, frames = 600) => {
  for (let i = 0; i < frames && !done(); i++) await frame();
};

/** A tilted extrusion (projected through the HLR in plan) on a plan sheet. */
const tiltedPlan = (): SceneModel => {
  const m = emptyModel();
  const pid = createPolygonProfile(m, [[0, 0], [2000, 0], [2000, 1000], [0, 1000]], 'P');
  const ex = makeId('extrusion');
  m.extrusions[ex] = {
    id: ex,
    name: 'Tilted',
    type: 'extrudeRegion',
    outerProfileId: pid,
    holeProfileIds: [],
    height: 2000,
    tilt: { pivot: [0, 0], pivotZ: 0, axisDir: [1, 0], angle: 0.3 },
  };
  m.views.plan = { id: 'plan', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 50 };
  m.sheets.s1 = {
    id: 's1',
    name: 'Plans',
    size: 'A3',
    viewports: { vp1: { id: 'vp1', viewId: 'plan', sheetRect: { x: 20, y: 40, w: 300, h: 200 } } },
  };
  m.sheetOrder = ['s1'];
  return m;
};

const PRIMITIVES = 'path, line, polyline, polygon, rect, circle, ellipse, text, image';

const walledRoom = (): SceneModel => {
  const m = emptyModel();
  const pts: [number, number][] = [
    [0, 0],
    [6000, 0],
    [6000, 4000],
    [0, 4000],
  ];
  pts.forEach((a, i) => createWall(m, [a, pts[(i + 1) % 4]], `W${i}`, { levelId: LEVEL_0_ID, thickness: 200 }));
  m.views.plan = { id: 'plan', name: 'Ground floor', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  m.sheets.s1 = {
    id: 's1',
    name: 'Plans',
    size: 'A3',
    number: 'A-101',
    viewports: { d1: { id: 'd1', viewId: 'plan', number: '1', sheetRect: { x: 40, y: 60, w: 200, h: 150 } } },
  };
  m.sheetOrder = ['s1'];
  return m;
};

const show = (model: SceneModel, sheetId: string) => {
  useStore.setState({ model, history: { past: [], future: [] } });
  return render(<SheetView sheetId={sheetId} />);
};

/** Primitives inside a drawing's clipped content group, in a parsed SVG. */
const clippedCount = (root: ParentNode, vpId: string): number => {
  const g = root.querySelector(`g[clip-path="url(#clip-${vpId})"]`);
  return g ? g.querySelectorAll(PRIMITIVES).length : -1;
};

describe('the on-screen sheet draws what print draws', () => {
  it('a plan of walls shows the walls on screen', () => {
    const m = walledRoom();
    expect(Object.keys(m.edges)).toHaveLength(0); // walls only: no plan edges to fall back on
    const { container } = show(m, 's1');
    const drawing = container.querySelector('g[data-drawing="d1"]');
    expect(drawing).not.toBeNull();
    const clipped = drawing!.querySelector('g[clip-path="url(#clip-d1)"]')!;
    expect(clipped.querySelectorAll('path').length).toBeGreaterThan(0);
    // The scale bar and north point print outside the clip, and show here too.
    expect(drawing!.querySelectorAll(PRIMITIVES).length).toBeGreaterThan(clipped.querySelectorAll(PRIMITIVES).length);
  });

  it.each([SHEET_DEMO_PLAN_SHEET, SHEET_DEMO_SECTION_SHEET])('demo sheet %s: screen primitives equal the export', async (sheetId) => {
    const m = emptyModel();
    insertSheetPrintDemo(m);
    const { container } = show(m, sheetId);
    // Compared against the export as File > Export runs it: section beyond and plan print options included.
    const exported = exportedSvg(m, sheetId);
    const vps = Object.keys(m.sheets[sheetId].viewports);
    expect(vps.length).toBeGreaterThan(0);
    const screenCount = (id: string) => clippedCount(container.querySelector(`g[data-drawing="${id}"]`)!, id);
    // HLR linework lands a few frames later on screen.
    await until(() => vps.every((id) => screenCount(id) === clippedCount(exported, id)));
    for (const id of vps) {
      expect(screenCount(id)).toBeGreaterThan(0);
      expect(screenCount(id)).toBe(clippedCount(exported, id));
    }
  });

  it('a plan with a projected solid shows its hidden-line projection, as the export prints it', async () => {
    const m = tiltedPlan();
    const exported = exportedSvg(m, 's1');
    expect(clipHtml(exported, 'vp1')).toContain(`stroke="${PROJECTION_INK}"`);
    const { container } = show(m, 's1');
    const onScreen = () => clipHtml(container.querySelector('g[data-drawing="vp1"]')!, 'vp1') ?? '';
    await until(() => onScreen().includes(PROJECTION_INK));
    expect(onScreen()).toContain(`stroke="${PROJECTION_INK}"`);
    expect(onScreen()).toBe(clipHtml(exported, 'vp1'));
  });

  it('the sheet follows View > Plan Cut as the export does', () => {
    const m = walledRoom();
    useDisplayPrefs.setState({ planCut: false });
    const { container } = show(m, 's1');
    const onScreen = () => clipHtml(container.querySelector('g[data-drawing="d1"]')!, 'd1');
    const uncut = onScreen();
    expect(uncut).toBe(clipHtml(exportedSvg(m, 's1'), 'd1'));
    act(() => useDisplayPrefs.setState({ planCut: true }));
    const cut = onScreen();
    expect(cut).not.toBe(uncut);
    expect(cut).toBe(clipHtml(exportedSvg(m, 's1'), 'd1'));
  });

  it('a plan view that shows the storey below draws it on screen as in print', () => {
    const m = walledRoom();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
    // The underlay draws the storey below's edges (a slab profile here), as the tile did before P4.
    const pid = createPolygonProfile(m, [[0, 0], [6000, 0], [6000, 4000], [0, 4000]], 'Slab');
    const ex = makeId('extrusion');
    m.extrusions[ex] = { id: ex, name: 'Slab', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 200 };
    createWall(m, [[1000, 1000], [3000, 1000]], 'Up', { levelId: 'level-1', thickness: 200 });
    m.views.plan = { ...m.views.plan, levelId: 'level-1', showBelow: true };
    const { container } = show(m, 's1');
    const html = clipHtml(container.querySelector('g[data-drawing="d1"]')!, 'd1');
    expect(html).toBe(clipHtml(exportedSvg(m, 's1'), 'd1'));
    expect(html).toContain('stroke="#cbd5e1"');
  });

  it('a 2D drawing shows its image reference, cropped, as print draws it', () => {
    const st = useStore.getState();
    const itemId = 'space_reference';
    const parked = st.inactiveSpaceData[itemId];
    expect(parked).toBeTruthy();
    const references = {
      ...parked!.model.references,
      img1: {
        id: 'img1',
        name: 'aerial.png',
        kind: 'image' as const,
        image: { mime: 'image/png', data: 'iVBORw0KGgo=', width: 400, height: 200 },
        placement: { x: 0, y: 0, scale: 50, rotation: 0 },
        clip: { outer: [[0, 0], [300, 0], [300, 200], [0, 200]] as [number, number][], holes: [] },
      },
    };
    useStore.setState({
      inactiveSpaceData: { ...st.inactiveSpaceData, [itemId]: { ...parked!, model: { ...parked!.model, references } } },
    });
    const sh = useStore.getState().addSheet('A3', 'Survey');
    const vpId = useStore.getState().placeItemDrawing(sh, itemId, { rect: { x: 50, y: 50, w: 200, h: 120 } })!;
    const { container } = render(<SheetView sheetId={sh} />);
    const drawing = container.querySelector(`g[data-drawing="${vpId}"]`)!;
    const image = drawing.querySelector('image');
    expect(image).not.toBeNull();
    expect(image!.getAttribute('href')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(drawing.querySelector(`clipPath#clip-${vpId}-img1`)).not.toBeNull();
  });

  it('zoom reuses the cached drawing', () => {
    // jsdom has no SVG geometry: an identity screen matrix maps client px to user units.
    const proto = (window as unknown as { SVGSVGElement: { prototype: Record<string, unknown> } }).SVGSVGElement.prototype;
    const ident = { a: 1, d: 1, inverse: () => ident };
    proto.getScreenCTM = () => ident;
    proto.createSVGPoint = () => {
      const p = { x: 0, y: 0, matrixTransform: () => ({ x: p.x, y: p.y }) };
      return p;
    };
    const { container } = show(walledRoom(), 's1');
    const before = sheetDrawingBuilds();
    const html = container.querySelector('g[data-drawing="d1"]')!.innerHTML;
    const svg = container.querySelector('svg.sheet-svg')!;
    const zoomGroup = svg.querySelector(':scope > g')!;
    const t0 = zoomGroup.getAttribute('transform');
    act(() => {
      svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    });
    expect(zoomGroup.getAttribute('transform')).not.toBe(t0);
    expect(sheetDrawingBuilds()).toBe(before);
    expect(container.querySelector('g[data-drawing="d1"]')!.innerHTML).toBe(html);
  });
});
