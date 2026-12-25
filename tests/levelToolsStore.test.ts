// @vitest-environment jsdom
/**
 * The level tools in the store (v94, gap G16): a level marker clicked on a
 * storey datum follows the storey, a spot level goes on the plan of the
 * active storey, the angular dimension takes three clicks and the level
 * dimension two, each tool stays armed, a hosted kind ignores plan clicks
 * and a spot level ignores section clicks; the datum is one undo step;
 * Escape drops picked points, then ends the tool; the status bar prompts.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, it, expect, afterEach } from 'vitest';
import { useStore } from '@state/store';
import {
  LEVEL_0_ID,
  formatRL,
  levelMarkerHeight,
  annotationPrintSet,
  type LevelDimAnno,
  type LevelMarkerAnno,
  type SpotLevelAnno,
  type View,
} from '@core/index';
import { getCommand } from '../src/ui/commands';
import { EXCLUSIVE_TOOLS } from '../src/ui/commands/appCommands';
import { handleGlobalKey } from '@ui/globalKeys';
import { commandHint } from '@ui/StatusBar';
import { isCommandActive2d } from '../src/render/scene2d/commandActive';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

/** A 6 x 4 m walled room and a second storey at 3000. */
const seed = () => {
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
  m.levels['l1'] = { id: 'l1', name: 'Level 1', elevation: 3000 };
  useStore.setState({ model: m });
  const [north] = s().createElevations();
  return s().model.sectionLines[north].viewId;
};

const annos = () => Object.values(s().model.annotations);
const esc = () => handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Escape' }));

describe('level tools', () => {
  it('a level marker on a storey datum follows it; off a datum it holds its height', () => {
    const viewId = seed();
    s().startLevelTool('levelMarker');
    expect(isCommandActive2d(s())).toBe(true);
    expect(commandHint(s())).toBe('Level marker: click a height in a section or elevation');
    expect(s().placeLevelToolPoint([-500, 3000], viewId)).not.toBeNull();
    expect(s().placeLevelToolPoint([-500, 1800], viewId)).not.toBeNull();
    expect(s().placeLevelToolPoint([-500, 1800])).toBeNull(); // a plan click places no marker
    const [onStorey, free] = annos().filter((a): a is LevelMarkerAnno => a.kind === 'levelMarker');
    expect(onStorey).toMatchObject({ hostViewId: viewId, position: [-500, 3000], levelId: 'l1' });
    expect(free.levelId).toBeUndefined();
    expect(s().levelTool?.kind).toBe('levelMarker'); // still armed
  });

  it('a spot level goes on the plan of the active storey and ignores section clicks', () => {
    const viewId = seed();
    s().setActiveLevel('l1');
    s().startLevelTool('spotLevel');
    expect(s().placeLevelToolPoint([100, 100], viewId)).toBeNull();
    const id = s().placeLevelToolPoint([1000, 1000])!;
    expect(s().model.annotations[id]).toMatchObject({ kind: 'spotLevel', position: [1000, 1000], levelId: 'l1' } satisfies Partial<SpotLevelAnno>);
  });

  it('the angular dimension takes three clicks and the level dimension two, and Escape steps back', () => {
    const viewId = seed();
    s().startLevelTool('angleDim');
    expect(commandHint(s())).toBe('Angle: click the vertex');
    s().placeLevelToolPoint([0, 0], viewId);
    s().placeLevelToolPoint([1000, 0], viewId);
    expect(commandHint(s())).toBe('Angle: click a point on the second arm');
    esc(); // drops the picked points, keeps the tool
    expect(s().levelTool).toMatchObject({ kind: 'angleDim', clicks: [] });
    s().placeLevelToolPoint([0, 0], viewId);
    s().placeLevelToolPoint([1000, 0], viewId);
    const id = s().placeLevelToolPoint([1000, 1000], viewId)!;
    expect(s().model.annotations[id]).toMatchObject({ kind: 'angleDim', hostViewId: viewId, vertex: [0, 0] });

    s().startLevelTool('levelDim');
    s().placeLevelToolPoint([7000, 0], viewId);
    const ldId = s().placeLevelToolPoint([7300, 5000], viewId)!;
    const ld = s().model.annotations[ldId] as LevelDimAnno;
    expect(ld.h).toBe(7000);
    expect(ld.points.map((p) => p.v)).toEqual([0, 3000, 5000]);
    esc();
    expect(s().levelTool).toBeNull();
  });

  it('the datum is one undo step and shifts every RL', () => {
    seed();
    expect(formatRL(s().model, 3000)).toBe('RL 3.000');
    s().setDatumOffset(23500);
    expect(s().model.docSettings.datumOffset).toBe(23500);
    expect(formatRL(s().model, 3000)).toBe('RL 26.500');
    s().undo();
    expect(s().model.docSettings.datumOffset).toBeUndefined();
    s().setDatumOffset(0);
    expect('datumOffset' in s().model.docSettings).toBe(false);
  });

  it('the levels demo places one of each kind', () => {
    s().insertLevelsDemo();
    const kinds = annos().map((a) => a.kind).sort();
    expect(kinds).toEqual(['angleDim', 'levelDim', 'levelMarker', 'levelMarker', 'spotLevel', 'spotLevel', 'spotLevel']);
    expect(annos().filter((a) => a.kind === 'spotLevel').every((a) => (a as SpotLevelAnno).levelId === LEVEL_0_ID)).toBe(true);
  });
});

describe('PR #82 review fixes', () => {
  /** A marker and a level dimension point following l1, and a spot level on l1. */
  const onL1 = (viewId: string) => {
    const m = structuredClone(s().model);
    m.annotations['mk'] = { id: 'mk', kind: 'levelMarker', hostViewId: viewId, position: [0, 3000], levelId: 'l1' };
    m.annotations['sp'] = { id: 'sp', kind: 'spotLevel', position: [3000, 2000], levelId: 'l1' };
    m.annotations['ld'] = { id: 'ld', kind: 'levelDim', hostViewId: viewId, h: 7000, points: [{ v: 0, levelId: LEVEL_0_ID }, { v: 3000, levelId: 'l1' }] };
    useStore.setState({ model: m });
    s().setLevelElevation('l1', 3300);
  };
  const marker = () => s().model.annotations['mk'] as LevelMarkerAnno;
  const spot = () => s().model.annotations['sp'] as SpotLevelAnno;
  const dim = () => s().model.annotations['ld'] as LevelDimAnno;

  it('deleting a storey freezes its markers and level dimension points at its height and moves its spot levels down', () => {
    onL1(seed());
    expect(levelMarkerHeight(s().model, marker())).toBe(3300);
    s().deleteLevel('l1');
    expect(marker().levelId).toBeUndefined();
    expect(levelMarkerHeight(s().model, marker())).toBe(3300); // the height it showed, never the stale 3000
    expect(spot().levelId).toBe(LEVEL_0_ID);
    expect(dim().points).toEqual([{ v: 0, levelId: LEVEL_0_ID }, { v: 3300 }]);
    // The spot level now prints on the fallback storey's plan.
    const plan: View = { id: 'p0', name: 'Ground', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
    expect(annotationPrintSet(s().model, plan, LEVEL_0_ID).texts.some((t) => t.text.startsWith('RL'))).toBe(true);
  });

  it('the Levels window removing a storey does the same', () => {
    onL1(seed());
    s().applyLevels(Object.values(s().model.levels).filter((l) => l.id !== 'l1'));
    expect(marker().levelId).toBeUndefined();
    expect(marker().position[1]).toBe(3300);
    expect(spot().levelId).toBe(LEVEL_0_ID);
    expect(dim().points[1]).toEqual({ v: 3300 });
  });

  it('a level tool stands down Mirror, Copy array and Rotate, and the next tool stands it down', () => {
    for (const id of ['draw.levelMarker', 'draw.spotLevel', 'draw.angleDim', 'draw.levelDim']) {
      useStore.setState(INITIAL_STATE, true);
      useStore.setState({ mirror: { refs: {} } as never, copyArray: {} as never, rotate: {} as never });
      getCommand(id)!.run(s());
      expect(EXCLUSIVE_TOOLS).toContain(id);
      expect(s().levelTool).not.toBeNull();
      expect([s().mirror, s().copyArray, s().rotate]).toEqual([null, null, null]);
      getCommand('draw.dimension')!.run(s());
      expect(s().levelTool).toBeNull();
    }
  });
});
