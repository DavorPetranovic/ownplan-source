// @vitest-environment jsdom
/**
 * Sections stage 1 (v64): section-line helpers, the two-click placement
 * command (marker + driving view created as ONE undo step), deletion (marker
 * and view live and die as one, viewports cleaned), Escape/Delete routing,
 * and persistence (round-trip + absent-safe default on old files).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  sectionDir,
  sectionNormal,
  defaultSectionSide,
  nextSectionName,
  distToSectionLine,
  nearestSectionLine,
  deserializeModel,
  serializeModel,
  makeId,
} from '../src/core/index';
import { useStore } from '@state/store';
import { handleGlobalKey } from '@ui/globalKeys';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const press = (key: string): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key, cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};

/** Place a section line A→B through the armed tool, end the tool and select the line. */
const placeSection = (a: [number, number], b: [number, number]) => {
  s().startSectionLine();
  s().placeSectionPoint(a);
  s().placeSectionPoint(b);
  s().cancelSectionLine();
  const lines = Object.values(s().model.sectionLines);
  const line = lines[lines.length - 1];
  s().selectSectionLine(line.id);
  return line;
};

describe('section-line helpers', () => {
  it('derives direction + viewing normal from the endpoints and side', () => {
    const line = { a: [0, 0] as [number, number], b: [1000, 0] as [number, number], side: 1 as const };
    expect(sectionDir(line)).toEqual([1, 0]);
    expect(sectionNormal(line)).toEqual([-0, 1]); // rot90 CCW
    expect(sectionNormal({ ...line, side: -1 })).toEqual([0, -1]);
    expect(sectionDir({ a: [5, 5], b: [5, 5] })).toBeNull(); // degenerate
  });

  it('defaults the viewing side toward the model centroid', () => {
    const m = emptyModel();
    // A rectangle north of the line y=0 → the viewer should look north (+1
    // for a west→east line, whose CCW normal points +y).
    createPolygonProfile(m, [[0, 1000], [4000, 1000], [4000, 3000], [0, 3000]], 'P');
    expect(defaultSectionSide(m, [0, 0], [4000, 0])).toBe(1);
    // Same line drawn east→west: the CCW normal points -y, away from the
    // model — side flips to -1 so the viewer still faces the geometry.
    expect(defaultSectionSide(m, [4000, 0], [0, 0])).toBe(-1);
    // Empty model: side 1 by convention.
    expect(defaultSectionSide(emptyModel(), [0, 0], [1000, 0])).toBe(1);
  });

  it('names markers S-01, S-02, … skipping taken names', () => {
    const m = emptyModel();
    expect(nextSectionName(m)).toBe('S-01');
    m.sectionLines['x'] = { id: 'x', name: 'S-01', a: [0, 0], b: [1, 0], side: 1, viewId: 'v' };
    expect(nextSectionName(m)).toBe('S-02');
  });

  it('hit-tests the marker segment (not its infinite line)', () => {
    const line = { a: [0, 0] as [number, number], b: [1000, 0] as [number, number] };
    expect(distToSectionLine(line, [500, 200])).toBeCloseTo(200);
    expect(distToSectionLine(line, [1500, 0])).toBeCloseTo(500); // past the end
    const m = emptyModel();
    m.sectionLines['x'] = { id: 'x', name: 'S-01', a: [0, 0], b: [1000, 0], side: 1, viewId: 'v' };
    expect(nearestSectionLine(m, [500, 100], 200)).toBe('x');
    expect(nearestSectionLine(m, [500, 500], 200)).toBeNull();
  });
});

describe('two-click placement command', () => {
  it('creates the marker + its section view as one undo step', () => {
    s().startSectionLine();
    s().placeSectionPoint([0, 0]);
    s().placeSectionPoint([4000, 0]);
    const line = Object.values(s().model.sectionLines)[0];
    expect(line.name).toBe('S-01');
    const view = s().model.views[line.viewId];
    expect(view?.kind).toBe('section');
    expect(view?.sectionLineId).toBe(line.id);
    expect(view?.name).toBe('S-01');
    // The tool stays armed for the next line.
    expect(s().sectionTool).toEqual({ a: null, cursor: null });
    expect(s().selectedSectionLineId).toBeNull();
    // One undo removes BOTH the marker and the view.
    s().undo();
    expect(Object.keys(s().model.sectionLines)).toHaveLength(0);
    expect(s().model.views[line.viewId]).toBeUndefined();
  });

  it('ignores a zero-length second click and keeps waiting', () => {
    s().startSectionLine();
    s().placeSectionPoint([100, 100]);
    s().placeSectionPoint([100, 100]);
    expect(Object.keys(s().model.sectionLines)).toHaveLength(0);
    expect(s().sectionTool?.a).toEqual([100, 100]);
    s().cancelSectionLine();
  });

  it('Escape cancels the armed tool via the app-level key handler', () => {
    s().startSectionLine();
    s().placeSectionPoint([0, 0]);
    const e = press('Escape');
    expect(e.defaultPrevented).toBe(true);
    expect(s().sectionTool).toBeNull();
    expect(Object.keys(s().model.sectionLines)).toHaveLength(0);
  });
});

describe('editing + deletion', () => {
  it('rename keeps the driving view in step; flip toggles the side', () => {
    const line = placeSection([0, 0], [4000, 0]);
    s().renameSectionLine(line.id, 'Section AA');
    expect(s().model.sectionLines[line.id].name).toBe('Section AA');
    expect(s().model.views[line.viewId].name).toBe('Section AA');
    const before = s().model.sectionLines[line.id].side;
    s().flipSectionLineSide(line.id);
    expect(s().model.sectionLines[line.id].side).toBe(-before);
    s().setSectionDepth(line.id, 5000);
    expect(s().model.sectionLines[line.id].depth).toBe(5000);
    s().setSectionDepth(line.id, null);
    expect(s().model.sectionLines[line.id].depth).toBeUndefined();
  });

  it('deleting the marker deletes its view and any viewports showing it', () => {
    const line = placeSection([0, 0], [4000, 0]);
    const sheetId = s().addSheet('A1');
    s().addViewport(sheetId, line.viewId);
    expect(Object.keys(s().model.sheets[sheetId].viewports)).toHaveLength(1);
    s().deleteSectionLine(line.id);
    expect(s().model.sectionLines[line.id]).toBeUndefined();
    expect(s().model.views[line.viewId]).toBeUndefined();
    expect(Object.keys(s().model.sheets[sheetId].viewports)).toHaveLength(0);
  });

  it('deleting the marker clears a second view of the line that was active (D3)', () => {
    const line = placeSection([0, 0], [4000, 0]);
    const extra = { ...s().model.views[line.viewId], id: 'v-extra', name: 'Second' };
    useStore.setState({
      model: { ...s().model, views: { ...s().model.views, [extra.id]: extra } },
      activeViewId: extra.id,
      activeView3dId: extra.id,
    });
    s().deleteSectionLine(line.id);
    expect(s().model.views[extra.id]).toBeUndefined();
    expect(s().activeViewId).toBeNull();
    expect(s().activeView3dId).toBeNull();
  });

  it('Delete removes the selected marker (with its view) through deleteSelection', () => {
    const line = placeSection([0, 0], [4000, 0]);
    expect(s().selectedSectionLineId).toBe(line.id);
    const e = press('Delete');
    expect(e.defaultPrevented).toBe(true);
    expect(s().model.sectionLines[line.id]).toBeUndefined();
    expect(s().model.views[line.viewId]).toBeUndefined();
    expect(s().selectedSectionLineId).toBeNull();
  });
});

describe('palette move', () => {
  it('slides the marker rigidly through the shared move gesture', () => {
    const line = placeSection([0, 0], [4000, 0]);
    s().startMoveSectionLine(line.id);
    expect(s().move?.target).toEqual({ kind: 'sectionLine', id: line.id });
    s().setMoveBase([2000, 0]);
    s().moveCursor([2500, 1200]);
    s().commitMove();
    const moved = s().model.sectionLines[line.id];
    expect(moved.a).toEqual([500, 1200]);
    expect(moved.b).toEqual([4500, 1200]);
    expect(s().move).toBeNull();
    // One undo restores the original placement.
    s().undo();
    expect(s().model.sectionLines[line.id].a).toEqual([0, 0]);
    expect(s().model.sectionLines[line.id].b).toEqual([4000, 0]);
  });

  it('Escape cancels an armed marker move without touching the line', () => {
    const line = placeSection([0, 0], [4000, 0]);
    s().startMoveSectionLine(line.id);
    s().setMoveBase([0, 0]);
    const e = press('Escape');
    expect(e.defaultPrevented).toBe(true);
    expect(s().move).toBeNull();
    expect(s().model.sectionLines[line.id].a).toEqual([0, 0]);
  });
});

describe('persistence', () => {
  it('round-trips section lines and defaults the collection on old files', () => {
    const m = emptyModel();
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'S-01', kind: 'section', scale: 100, sectionLineId: 'sl' };
    m.sectionLines['sl'] = { id: 'sl', name: 'S-01', a: [0, 0], b: [4000, 0], side: -1, depth: 6000, viewId };
    const back = deserializeModel(serializeModel(m));
    expect(back.sectionLines['sl']).toEqual(m.sectionLines['sl']);
    expect(back.views[viewId].sectionLineId).toBe('sl');
    // A pre-v64 file (no collection) loads with an empty table.
    const legacy = JSON.parse(serializeModel(emptyModel()));
    delete legacy.sectionLines;
    expect(deserializeModel(JSON.stringify(legacy)).sectionLines).toEqual({});
  });
});
