// @vitest-environment jsdom
/**
 * The elevation commands in the store (v84): Elevations creates four markers
 * and their views in one undo step, the interior elevation tool places one
 * marker in two clicks, and renaming a marker renames its view.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, it, expect, afterEach } from 'vitest';
import { useStore } from '@state/store';
import { tileOrder } from '@state/tileLayout';
import { LEVEL_0_ID, elevationMarkerOnLevel } from '@core/index';
import { tileTitle, viewpointGroups } from '@ui/tiles/tileModel';
import { viewIcon } from '@ui/navigator/navModel';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

/** A 6 x 4 m walled room on the active model. */
const seedRoom = () => {
  const m = structuredClone(s().model);
  const pts: [number, number][] = [
    [0, 0],
    [6000, 0],
    [6000, 4000],
    [0, 4000],
  ];
  pts.forEach((p, i) => {
    m.walls[`w${i}`] = { id: `w${i}`, name: 'W', baseline: [p, pts[(i + 1) % 4]], justification: 'center', thickness: 200, height: 2700 };
  });
  useStore.setState({ model: m });
};

describe('Interior elevations across storey edits', () => {
  const placeOn = (levelId: string): string => {
    s().setActiveLevel(levelId);
    s().startInteriorElevation();
    s().placeSectionPoint([3000, 1000]);
    s().placeSectionPoint([3000, 3000]);
    return Object.values(s().model.sectionLines).find((l) => l.marker === 'interior')!.id;
  };

  it('deleting a storey moves its interior elevation markers to the fallback storey', () => {
    seedRoom();
    const upper = s().addLevel('Upper', 3000);
    const id = placeOn(upper);
    expect(s().model.sectionLines[id].levelId).toBe(upper);
    s().deleteLevel(upper);
    const line = s().model.sectionLines[id];
    expect(line.levelId).toBe(LEVEL_0_ID);
    expect(elevationMarkerOnLevel(line, LEVEL_0_ID)).toBe(true);
  });

  it('removing a storey in the Levels window does the same', () => {
    seedRoom();
    const upper = s().addLevel('Upper', 3000);
    const id = placeOn(upper);
    s().applyLevels(Object.values(s().model.levels).filter((l) => l.id !== upper).map((l) => ({ ...l })));
    expect(s().model.levels[upper]).toBeUndefined();
    expect(s().model.sectionLines[id].levelId).toBe(LEVEL_0_ID);
  });
});

describe('Tile view picker', () => {
  it('lists elevations under Elevations and sections under Sections, with their icons', () => {
    seedRoom();
    s().createElevations();
    s().startInteriorElevation();
    s().placeSectionPoint([3000, 1000]);
    s().placeSectionPoint([3000, 3000]);
    s().startSectionLine();
    s().placeSectionPoint([0, 2000]);
    s().placeSectionPoint([6000, 2000]);
    const m = s().model;
    const plain = Object.values(m.sectionLines).find((l) => !l.marker)!;
    const tile = s().tiles.tiles[tileOrder(s().tiles.tree)[0]];
    const groups = viewpointGroups(s(), tile);
    const labels = (g: string) => groups.find((x) => x.label === g)!.entries.map((e) => e.label).sort();
    expect(labels('Elevations')).toEqual(['East Elevation', 'IE-01', 'North Elevation', 'South Elevation', 'West Elevation']);
    expect(labels('Sections')).toEqual([plain.name]);
    expect(viewIcon(m.views[plain.viewId], m)).toBe('section');
    const north = Object.values(m.views).find((v) => v.name === 'North Elevation')!;
    expect(tileTitle(s(), { ...tile, item: { kind: 'cut', refId: north.id } }).icon).toBe('elevation');
    expect(viewIcon(north, m)).toBe('elevation');
  });
});

describe('Elevations command', () => {
  it('creates four elevations and their views as one undo step', () => {
    seedRoom();
    const before = Object.keys(s().model.views).length;
    const ids = s().createElevations();
    expect(ids).toHaveLength(4);
    expect(ids.map((id) => s().model.sectionLines[id].marker)).toEqual(['elevation', 'elevation', 'elevation', 'elevation']);
    expect(Object.keys(s().model.views)).toHaveLength(before + 4);
    expect(s().selectedSectionLineId).toBe(ids[0]);
    s().undo();
    expect(Object.keys(s().model.sectionLines)).toHaveLength(0);
    expect(Object.keys(s().model.views)).toHaveLength(before);
  });

  it('renaming a marker renames its elevation view', () => {
    seedRoom();
    const [north] = s().createElevations();
    s().renameSectionLine(north, 'Street Elevation');
    const line = s().model.sectionLines[north];
    expect(s().model.views[line.viewId].name).toBe('Street Elevation');
  });
});

describe('Interior elevation tool', () => {
  it('places an interior elevation in two clicks and stays armed for the next', () => {
    seedRoom();
    s().startInteriorElevation();
    expect(s().sectionTool?.mode).toBe('interior');
    s().placeSectionPoint([3000, 1000]);
    s().placeSectionPoint([3000, 3000]);
    expect(s().sectionTool).toEqual({ a: null, cursor: null, mode: 'interior' });
    const line = Object.values(s().model.sectionLines)[0];
    expect(line.marker).toBe('interior');
    expect(s().selectedSectionLineId).toBeNull();
    expect(s().model.views[line.viewId].kind).toBe('section');
  });
});

describe('Elevations command, run again (v86)', () => {
  it('creates only the missing directions and keeps the names', () => {
    seedRoom();
    expect(s().createElevations()).toHaveLength(4);
    const count = Object.keys(s().model.sectionLines).length;
    const undoDepth = s().history.past.length;
    expect(s().createElevations()).toEqual([]);
    expect(Object.keys(s().model.sectionLines)).toHaveLength(count);
    expect(s().history.past.length).toBe(undoDepth); // no empty undo step
    const east = Object.values(s().model.sectionLines).find((l) => l.name === 'East Elevation')!;
    s().deleteSectionLine(east.id);
    const again = s().createElevations();
    expect(again.map((id) => s().model.sectionLines[id].name)).toEqual(['East Elevation']);
  });
});

describe('Dimension and Text tools in an elevation view (v86)', () => {
  it('place annotations hosted on the view, in its (h, v) frame', () => {
    seedRoom();
    const [north] = s().createElevations();
    const viewId = s().model.sectionLines[north].viewId;
    s().startDimension();
    s().placeDimensionPoint([0, 0], viewId);
    s().placeDimensionPoint([3000, 400], viewId);
    const dim = Object.values(s().model.annotations).find((a) => a.kind === 'dimension')!;
    expect(dim).toMatchObject({ hostViewId: viewId, a: { point: [0, 0] }, b: { point: [3000, 400] }, direction: 0 });
    expect(s().annoDim).toEqual({ aRef: null, cursor: null }); // re-armed
    s().startTextTool();
    s().setTextToolText('RENDER');
    s().placeText([1500, 2000], viewId);
    const note = Object.values(s().model.annotations).find((a) => a.kind === 'text')!;
    expect(note).toMatchObject({ hostViewId: viewId, position: [1500, 2000], text: 'RENDER' });
    expect('levelId' in note).toBe(false);
  });

  it('a first point in the elevation and a second on the plan starts a plan dimension', () => {
    seedRoom();
    const [north] = s().createElevations();
    const viewId = s().model.sectionLines[north].viewId;
    s().startDimension();
    s().placeDimensionPoint([0, 0], viewId);
    s().placeDimensionPoint([100, 100]);
    expect(s().annoDim?.hostViewId).toBeUndefined();
    expect(s().annoDim?.aRef).not.toBeNull();
    expect(Object.values(s().model.annotations).some((a) => a.kind === 'dimension')).toBe(false);
  });
});
