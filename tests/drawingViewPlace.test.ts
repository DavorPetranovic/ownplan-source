// @vitest-environment jsdom
/**
 * Dev Note 40d7017a (2026-12-08): "2d drawings, placing a view on a sheet
 * doesn't work". A 2D drawing's saved view (v115: in the model's one view
 * list, `itemId` naming the drawing) placed on a sheet through every entry
 * point the UI calls, drawn from the drawing's own content (never the model's
 * storey of the same id), and the whole drawing placed for comparison.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { placedUnderlayIds } from '@state/itemDrawings';
import {
  alignHostOf,
  drawingSvgChunks,
  hostModelOf,
  projectItemsOf,
  resolveDrawing,
  sheetPickCandidatesAt,
  sheetToSvg,
  viewScaleOf,
  type ViewCamera,
} from '@core/index';
import { dropOnSheet, placeOnOpenSheet, planDrawingFor } from '@ui/navigator/navActions';
import { menuFor, type NavNode } from '@ui/navigator/navModel';
import { placeMenuLines } from '@ui/navigator/placeMenu';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const REF = 'space_reference';
const camera: ViewCamera = { x: 12000, y: -3400, zoom: 0.05 };

/** A saved view of the Reference drawing, then the model open on a fresh sheet. */
const setup = () => {
  s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
  expect(s().openItem({ kind: 'drawing-2d', id: REF })).toBe(true);
  const viewId = s().saveCurrentView(camera);
  expect(hostModelOf(s()).views[viewId]?.itemId).toBe(REF);
  s().ensureHostActive();
  const sheetId = s().addSheet('A1', 'Drawing view test');
  useStore.setState({ activeSheetId: sheetId });
  return { viewId, sheetId };
};

const SHAPES = /<(path|line|polyline|polygon|text)\b/g;

/**
 * A drawing's content as SVG (no frame, title, scale bar or north point: a
 * plan view prints the last two by default, a whole 2D drawing does not),
 * with its viewport id taken out of clip ids.
 */
const contentSvg = (sheetId: string, vpId: string): string => {
  const m = s().model;
  const sheet = m.sheets[sheetId];
  return drawingSvgChunks(m, sheet, sheet.viewports[vpId], 594, s().itemsForRender(), undefined, { frame: false, title: false, marks: false })
    .join('')
    .split(vpId)
    .join('VP');
};

/** A sheet's SVG with one drawing's id taken out and its scale bar and north point dropped. */
const sheetSvg = (sheetId: string, vpId: string): string =>
  sheetToSvg(s().model, sheetId, s().mastersForRender(), undefined, { items: s().itemsForRender() })
    .replace(/<g class="drawing-marks">[\s\S]*?<\/g>/g, '')
    .split(vpId)
    .join('VP');

/** The whole Reference drawing placed at the view's scale on the view drawing's frame. */
const wholeDrawingLike = (sheetId: string, vpId: string, viewId: string): string => {
  const m = s().model;
  const scale = viewScaleOf(m.views[viewId], m);
  const id = s().placeItemDrawing(sheetId, REF, { scale, rect: { ...m.sheets[sheetId].viewports[vpId].sheetRect } });
  expect(id).not.toBeNull();
  return id!;
};

describe("a 2D drawing's view on a sheet", () => {
  it('addDrawing (the store action every view entry point calls) places it and it draws the drawing', () => {
    const { viewId, sheetId } = setup();
    const id = s().addDrawing(sheetId, viewId);
    expect(id).not.toBeNull();
    const m = s().model;
    const d = resolveDrawing(m, m.sheets[sheetId], m.sheets[sheetId].viewports[id!], s().itemsForRender())!;
    // Its content is the drawing's, not the model's storey that shares the view's level id.
    expect(d.item?.name).toBe(s().spaces[REF].name);
    expect(d.model.edges).toBe(s().inactiveSpaceData[REF].model.edges);
    expect(d.model.views).toBe(m.views);
    const svg = contentSvg(sheetId, id!);
    expect((svg.match(SHAPES) ?? []).length).toBeGreaterThan(0);
    // The same content the whole drawing prints at the view's scale on the same frame.
    const whole = wholeDrawingLike(sheetId, id!, viewId);
    expect(svg).toBe(contentSvg(sheetId, whole));
  });

  it('a view row dropped on the sheet places it, at a drop point too', () => {
    const { viewId, sheetId } = setup();
    expect(dropOnSheet(sheetId, { kind: 'view', id: viewId })).toBe(true);
    s().removeViewport(sheetId, Object.keys(s().model.sheets[sheetId].viewports)[0]);
    expect(dropOnSheet(sheetId, { kind: 'view', id: viewId }, [300, 300])).toBe(true);
  });

  it("a row's Place on open sheet places it", () => {
    const { viewId, sheetId } = setup();
    // The view row's context menu offers it while the sheet is open.
    const node = { key: viewId, label: 'view', action: { kind: 'none' }, target: { t: 'view', id: viewId } } as unknown as NavNode;
    const menu = () => menuFor(node, { sheetOpen: true, host: s().model, onModel: false, openSheetId: sheetId });
    const place = menu().find((i) => i.id === 'place');
    expect(place).toBeDefined();
    expect(place && 'disabled' in place ? place.disabled : false).toBeFalsy();
    expect(placeOnOpenSheet({ t: 'view', id: viewId } as Parameters<typeof placeOnOpenSheet>[0])).toBe(true);
    // Placed, the entry stays and says why it waits.
    const again = menu().find((i) => i.id === 'place');
    expect(again && 'disabled' in again ? again.disabled : false).toBe(true);
  });

  it('a placed drawing view is no plan drawing a whole 2D drawing lines up with', () => {
    const { viewId, sheetId } = setup();
    const host = s().addDrawing(sheetId, viewId)!;
    const sheet = () => s().model.sheets[sheetId];
    expect(planDrawingFor(s().model, sheet())).toBeUndefined();
    expect(placeMenuLines(s().model, sheet(), projectItemsOf(s())).some((l) => 'label' in l && l.label.includes(', lined up with '))).toBe(false);
    // The row dropped on the sheet stands alone, and the store refuses a forced alignment.
    expect(dropOnSheet(sheetId, { kind: 'item2d', id: REF })).toBe(true);
    const whole = Object.values(sheet().viewports).find((vp) => vp.itemId === REF)!;
    expect(whole.alignWith).toBeUndefined();
    s().setDrawingAlign(sheetId, whole.id, host);
    expect(sheet().viewports[whole.id].alignWith).toBeUndefined();
    expect(s().placeItemDrawing(sheetId, REF, { alignWith: host })).toBeNull();
    expect(alignHostOf(s().model, sheet(), { ...whole, alignWith: host })).toBeNull();
  });

  it("the sheet's Place view picker offers it and the armed place lands it", () => {
    const { viewId, sheetId } = setup();
    const m = s().model;
    const line = placeMenuLines(m, m.sheets[sheetId], projectItemsOf(s())).find((l) => 'label' in l && l.label === m.views[viewId].name);
    expect(line && 'disabled' in line ? line.disabled : false).toBeFalsy();
    (line as { onClick: () => void }).onClick();
    expect(s().sheetPlaceArm).toEqual({ kind: 'view', id: viewId });
    // SheetView's click with the arm set.
    expect(s().addViewport(sheetId, viewId, { x: 20, y: 200, w: 200, h: 150 })).not.toBeNull();
  });

  it('dropped on a sheet group it lands on a new sheet', () => {
    const { viewId } = setup();
    const sheetId = s().placeViewOnNewSheet(viewId, null);
    expect(sheetId).not.toBeNull();
    const vp = Object.values(s().model.sheets[sheetId!].viewports)[0];
    expect(vp.viewId).toBe(viewId);
    expect((contentSvg(sheetId!, vp.id).match(SHAPES) ?? []).length).toBeGreaterThan(0);
  });

  it('prints like the whole drawing, waits for its underlays, and picks whole (no crop yet)', () => {
    const { viewId, sheetId } = setup();
    const id = s().addDrawing(sheetId, viewId)!;
    const m = s().model;
    // Its frame picks whole: crop handles would map through the model's storey.
    const r = m.sheets[sheetId].viewports[id].sheetRect;
    const kinds = sheetPickCandidatesAt(m, m.sheets[sheetId], [r.x, r.y], 1).map((c) => c.candidate.kind);
    expect(kinds).toContain('drawing');
    expect(kinds).not.toContain('drawingVertex');
    // The print path (sheetToSvg; the PDF, DXF and marks share resolveDrawing).
    const printed = sheetSvg(sheetId, id);
    expect((printed.match(SHAPES) ?? []).length).toBeGreaterThan(0);
    const underlays = placedUnderlayIds(s(), m, [sheetId]);
    expect(underlays).toContain('ref_example_plan'); // the Reference drawing's survey DXF
    // The whole drawing at the view's scale, in the same frame of the same sheet, prints the same sheet.
    const scale = viewScaleOf(m.views[viewId], m);
    s().removeViewport(sheetId, id);
    const whole = s().placeItemDrawing(sheetId, REF, { scale, rect: { ...r } })!;
    expect(printed).toBe(sheetSvg(sheetId, whole));
    // An export of the sheet waits for the drawing's vector underlays, as for the drawing itself.
    expect(underlays).toEqual(placedUnderlayIds(s(), s().model, [sheetId]));
  });

  it('the whole 2D drawing still places and draws', () => {
    const { sheetId } = setup();
    const id = s().placeItemDrawing(sheetId, REF);
    expect(id).not.toBeNull();
    expect((contentSvg(sheetId, id!).match(SHAPES) ?? []).length).toBeGreaterThan(0);
  });
});
