// @vitest-environment jsdom
/**
 * Roof stage 3: the Roof tool (rectangle, axis-locked L / T / U outlines
 * closed on the first point or a double-click, Roof over walls), picking in
 * plan through the shared candidates, select / Delete / Move / undo, the gable
 * pick changing the solved faces, and Properties edits committing once.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import {
  LEVEL_0_ID,
  ROOF_INTERIOR_RANK,
  closeRoofOutline,
  createWall,
  emptyModel,
  levelHeight,
  modelPlanBounds,
  pickCandidatesAt,
  resolveRoof,
  roofUnsolvedLine,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { RoofProperties } from '@ui/panels/RoofProperties';
import { getCommand } from '@ui/commands';
import { handleGlobalKey } from '@ui/globalKeys';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const start = (m: SceneModel = emptyModel()): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
const roofs = () => Object.values(s().model.roofs ?? {});
const key = (p: Vec2): string => `${Math.round(p[0])},${Math.round(p[1])}`;
const keys = (r: Vec2[]): Set<string> => new Set(r.map(key));
const area = (r: Vec2[]): number => r.reduce((a, p, i) => a + (p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1]), 0) / 2;

const L: Vec2[] = [
  [0, 0],
  [12000, 0],
  [12000, 6000],
  [6000, 6000],
  [6000, 10000],
  [0, 10000],
];

describe('Roof tool: outlines', () => {
  it('two diagonal corners give a rectangle and the tool stays armed', () => {
    start();
    act(() => getCommand('model.roof')!.run(s()));
    expect(s().roofTool?.mode).toBe('outline');
    expect(s().clickRoofTool([0, 0])).toBeNull();
    const id = s().clickRoofTool([8000, 5000]);
    expect(id).toBeTruthy();
    const r = s().model.roofs![id!];
    expect(keys(r.footprint)).toEqual(keys([[0, 0], [8000, 0], [8000, 5000], [0, 5000]]));
    // No walls under it: the plate sits at the storey height.
    expect(r.baseOffset).toBe(levelHeight(s().model, LEVEL_0_ID));
    expect(s().roofTool).toEqual({ mode: 'outline', points: [], cursor: null });
    expect(s().selectedRoofId).toBeNull();
    expect(resolveRoof(s().model, r).status).toBe('solved');
  });

  it('an L outline: points lock to the axes and a click on the first point closes it', () => {
    start();
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    s().clickRoofTool([12000, 60]); // within 4 degrees of +x: starts an outline, locked to y = 0
    expect(s().roofTool?.points).toEqual([[0, 0], [12000, 0]]);
    s().clickRoofTool([12000, 6000]);
    s().clickRoofTool([6000, 6100]); // locked to y = 6000
    s().clickRoofTool([6000, 10000]);
    s().clickRoofTool([0, 10000]);
    const id = s().clickRoofTool([20, 10], 100); // on the first point
    expect(id).toBeTruthy();
    const r = s().model.roofs![id!];
    expect(keys(r.footprint)).toEqual(keys(L));
    expect(resolveRoof(s().model, r).status).toBe('solved');
  });

  it('a U outline closes square on a double-click (finish), adding the last corner', () => {
    start();
    s().startRoofTool();
    for (const p of [
      [0, 0],
      [10000, 0],
      [10000, 8000],
      [7000, 8000],
      [7000, 3000],
      [3000, 3000],
      [3000, 8000],
      [3000, 8000], // the second click of the double-click adds nothing
    ] as Vec2[])
      s().clickRoofTool(p);
    const id = s().finishRoofTool();
    expect(id).toBeTruthy();
    const fp = s().model.roofs![id!].footprint;
    expect(fp).toHaveLength(8);
    expect(keys(fp).has('0,8000')).toBe(true);
    expect(area(fp)).toBeCloseTo(10000 * 8000 - 4000 * 5000, 0);
  });

  it('a T outline closes too', () => {
    const t = closeRoofOutline([
      [0, 0],
      [3000, 0],
      [3000, -6000],
      [6000, -6000],
      [6000, 0],
      [9000, 0],
      [9000, 3000],
    ]);
    expect(t).not.toBeNull();
    expect(t).toHaveLength(8);
    expect(Math.abs(area(t!))).toBeCloseTo(9000 * 3000 + 3000 * 6000, 0);
  });

  it('an outline that cannot close is refused with a note; Escape drops it, then ends the tool', () => {
    start();
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    s().clickRoofTool([5000, 0]);
    expect(s().finishRoofTool()).toBeNull();
    expect(s().roofTool?.note).toBeTruthy();
    expect(roofs()).toHaveLength(0);
    s().cancelRoofTool(true);
    expect(s().roofTool?.points).toEqual([]);
    s().cancelRoofTool(true);
    expect(s().roofTool).toBeNull();
  });

  it('uses the tool values', () => {
    start();
    s().setToolDefaults('roof', { pitch: (30 * Math.PI) / 180, plateHeight: 2400, overhang: 600, thickness: 300 });
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    const id = s().clickRoofTool([6000, 4000])!;
    expect(s().model.roofs![id]).toMatchObject({ baseOffset: 2400, overhang: 600, thickness: 300 });
    expect(s().model.roofs![id].pitch).toBeCloseTo((30 * Math.PI) / 180, 12);
  });
});

describe('Roof over walls', () => {
  const house = (): SceneModel => {
    const m = emptyModel();
    L.forEach((a, i) => {
      const id = createWall(m, [a, L[(i + 1) % L.length]], `W${i}`, { thickness: 200, levelId: LEVEL_0_ID });
      m.walls[id].height = 2700;
    });
    return m;
  };

  it('a click inside the loop places a roof on its outer face at the wall top', () => {
    start(house());
    act(() => getCommand('model.roofOverWalls')!.run(s()));
    expect(s().roofTool?.mode).toBe('walls');
    const id = s().clickRoofTool([3000, 3000]);
    expect(id).toBeTruthy();
    const r = s().model.roofs![id!];
    expect(keys(r.footprint)).toEqual(
      keys([
        [-100, -100],
        [12100, -100],
        [12100, 6100],
        [6100, 6100],
        [6100, 10100],
        [-100, 10100],
      ]),
    );
    expect(r.baseOffset).toBe(2700);
    expect(resolveRoof(s().model, r).status).toBe('solved');
  });

  it('a click outside any loop places nothing and leaves a note', () => {
    start(house());
    s().startRoofTool('walls');
    expect(s().clickRoofTool([20000, 20000])).toBeNull();
    expect(roofs()).toHaveLength(0);
    expect(s().roofTool?.note).toMatch(/loop/);
  });
});

describe('roof picking, selection, Move, Delete and undo', () => {
  const placeRect = (): string => {
    start();
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    return s().clickRoofTool([8000, 5000])!;
  };

  it('picks on the eave outline as a line and inside it behind everything else', () => {
    const id = placeRect();
    const m = s().model;
    // The eave outline runs 450 mm outside the plate line.
    const onEdge = pickCandidatesAt(m, [4000, -450], 50, null, null, LEVEL_0_ID);
    expect(onEdge[0].candidate).toEqual({ kind: 'roof', id });
    const inside = pickCandidatesAt(m, [4000, 2500], 50, null, null, LEVEL_0_ID);
    const hit = inside.find((c) => c.candidate.kind === 'roof');
    expect(hit?.rank).toBe(ROOF_INTERIOR_RANK);
    // Another storey does not see it.
    expect(pickCandidatesAt(m, [4000, 2500], 50, null, null, 'level-other').some((c) => c.candidate.kind === 'roof')).toBe(false);
  });

  it('a wall inside the roof stays the first pick', () => {
    const id = placeRect();
    useStore.setState((st) => {
      const m = structuredClone(st.model);
      createWall(m, [[1000, 2500], [7000, 2500]], 'W', { thickness: 200, levelId: LEVEL_0_ID });
      return { model: m };
    });
    const c = pickCandidatesAt(s().model, [4000, 2500], 50, null, null, LEVEL_0_ID);
    expect(c[0].candidate.kind).toBe('wall');
    expect(c.some((x) => x.candidate.kind === 'roof' && x.candidate.id === id)).toBe(true);
  });

  it('the palette target selects; Delete removes; undo restores', () => {
    const id = placeRect();
    s().clearSelection();
    s().openPalette({ kind: 'roof', id }, 100, 100);
    expect(s().selectedRoofId).toBe(id);
    s().deleteSelection();
    expect(s().model.roofs?.[id]).toBeUndefined();
    expect(s().selectedRoofId).toBeNull();
    s().undo();
    expect(s().model.roofs?.[id]).toBeDefined();
  });

  it('Move moves the footprint as one undo step', () => {
    const id = placeRect();
    s().startMoveRoof(id);
    expect(s().move?.target).toEqual({ kind: 'roof', id });
    useStore.setState({ move: { ...s().move!, base: [0, 0], dx: 1000, dy: -500 } });
    s().commitMove();
    expect(keys(s().model.roofs![id].footprint)).toEqual(keys([[1000, -500], [9000, -500], [9000, 4500], [1000, 4500]]));
    s().undo();
    expect(keys(s().model.roofs![id].footprint)).toEqual(keys([[0, 0], [8000, 0], [8000, 5000], [0, 5000]]));
  });
});

describe('gable ends', () => {
  it('each toggle changes the solved faces and is one undo step', () => {
    start();
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    const id = s().clickRoofTool([8000, 5000])!;
    const faces = () => {
      const res = resolveRoof(s().model, s().model.roofs![id]);
      return res.status === 'solved' ? res.faces.length : -1;
    };
    expect(faces()).toBe(4); // a hip roof
    s().startRoofGablePick(id);
    expect(s().roofGablePick).toEqual({ roofId: id });
    expect(s().selectedRoofId).toBe(id);
    // Edge 1 runs (8000,0) -> (8000,5000), edge 3 (0,5000) -> (0,0): the two short ends.
    s().toggleRoofGable(id, 1);
    expect(faces()).toBe(3);
    s().toggleRoofGable(id, 3);
    expect(faces()).toBe(2); // a gable roof
    expect(s().model.roofs![id].edges?.[1]?.gable).toBe(true);
    s().undo();
    expect(faces()).toBe(3);
    s().toggleRoofGable(id, 1); // back to pitched
    expect(faces()).toBe(4);
    s().endRoofGablePick();
    expect(s().roofGablePick).toBeNull();
  });

  it('an unsolvable layout reads as one line', () => {
    start();
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    const id = s().clickRoofTool([8000, 5000])!;
    for (let i = 0; i < 4; i++) s().toggleRoofGable(id, i);
    const line = roofUnsolvedLine(resolveRoof(s().model, s().model.roofs![id]));
    expect(line).toMatch(/^Not solved: /);
  });
});

describe('roof Properties', () => {
  it('a typed pitch commits once, on Enter', () => {
    start();
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    const id = s().clickRoofTool([8000, 5000])!;
    render(<RoofProperties roofId={id} />);
    const before = s().history.past.length;
    const pitch = screen.getByLabelText('Pitch');
    fireEvent.change(pitch, { target: { value: '3' } });
    fireEvent.change(pitch, { target: { value: '30' } });
    expect(s().history.past.length).toBe(before);
    fireEvent.keyDown(pitch, { key: 'Enter' });
    expect(s().history.past.length).toBe(before + 1);
    expect(s().model.roofs![id].pitch).toBeCloseTo((30 * Math.PI) / 180, 9);
    // Blur after the commit adds nothing.
    fireEvent.blur(pitch);
    expect(s().history.past.length).toBe(before + 1);
  });

  it('overhang, thickness and storey write the roof', () => {
    start();
    const upper = s().addLevel('Upper', 3000);
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    const id = s().clickRoofTool([8000, 5000])!;
    render(<RoofProperties roofId={id} />);
    const ov = screen.getByLabelText('Overhang');
    fireEvent.change(ov, { target: { value: '600' } });
    fireEvent.blur(ov);
    const th = screen.getByLabelText('Thickness');
    fireEvent.change(th, { target: { value: '300' } });
    fireEvent.blur(th);
    fireEvent.change(screen.getByLabelText('Storey'), { target: { value: upper } });
    expect(s().model.roofs![id]).toMatchObject({ overhang: 600, thickness: 300, levelId: upper });
  });
});

describe('review fixes (PR #70)', () => {
  const box = (): SceneModel => {
    const m = emptyModel();
    const c: Vec2[] = [[0, 0], [10000, 0], [10000, 6000], [0, 6000]];
    c.forEach((a, i) => createWall(m, [a, c[(i + 1) % c.length]], `W${i}`, { thickness: 200, levelId: LEVEL_0_ID }));
    return m;
  };

  it('the wall stays the first pick where the roof outline lies on its outer face', () => {
    start(box());
    s().setToolDefaults('roof', { overhang: 0 });
    s().startRoofTool('walls');
    const id = s().clickRoofTool([5000, 3000])!;
    expect(id).toBeTruthy();
    const c = pickCandidatesAt(s().model, [5000, -60], 50, null, null, LEVEL_0_ID);
    expect(c[0].candidate.kind).toBe('wall');
    expect(c.some((x) => x.candidate.kind === 'roof' && x.candidate.id === id)).toBe(true);
    expect(s().model.roofs![id].overhang).toBe(0); // the eave lies on the wall's outer face
  });

  it('Enter and Escape typed in a field do not reach the Roof tool or the gable pick', () => {
    start();
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    s().clickRoofTool([8000, 0]);
    s().clickRoofTool([8000, 5000]);
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    try {
      handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
      handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      expect(roofs()).toHaveLength(0);
      expect(s().roofTool?.points).toHaveLength(3);
      input.blur();
      handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
      expect(roofs()).toHaveLength(1);
      expect(s().roofTool?.points).toEqual([]);
      const id = roofs()[0].id;
      s().startRoofGablePick(id);
      input.focus();
      handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
      expect(s().roofGablePick).toEqual({ roofId: id });
      input.blur();
      handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      expect(s().roofGablePick).toBeNull();
    } finally {
      input.remove();
    }
  });

  it('Properties refuses a pitch the solver refuses, with no undo step', () => {
    start();
    s().startRoofTool();
    s().clickRoofTool([0, 0]);
    const id = s().clickRoofTool([8000, 5000])!;
    const stored = s().model.roofs![id].pitch;
    render(<RoofProperties roofId={id} />);
    const before = s().history.past.length;
    const pitch = screen.getByLabelText('Pitch') as HTMLInputElement;
    for (const v of ['89', '80', '0', '-10']) {
      fireEvent.change(pitch, { target: { value: v } });
      fireEvent.keyDown(pitch, { key: 'Enter' });
    }
    expect(s().model.roofs![id].pitch).toBe(stored);
    expect(s().history.past.length).toBe(before);
    expect(resolveRoof(s().model, s().model.roofs![id]).status).toBe('solved');
    expect(Number(pitch.value)).toBeCloseTo((stored * 180) / Math.PI, 1);
  });

  it('Fit view frames the roof eave outline', () => {
    start(box());
    s().startRoofTool();
    s().clickRoofTool([20000, 0]);
    s().clickRoofTool([26000, 4000]);
    const b = modelPlanBounds(s().model)!;
    // The default eave overhang is 450 mm past the drawn outline.
    expect(b).toMatchObject({ minX: 0, minY: -450, maxX: 26450, maxY: 6000 });
  });
});
