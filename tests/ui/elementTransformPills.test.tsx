// @vitest-environment jsdom
/**
 * Dev Note 869c067e: a column's palette offered Move, Edit profile and Delete
 * only. Beams, columns, stairs, rooms, roofs and free railings now carry the
 * same Move / Rotate / Mirror pills as a wall or a slab (`TransformPills`),
 * each running the shared selection command on the element the pick selected.
 * Every verb is driven from the palette button, checked on the model, and
 * undone in one step.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore, type PaletteTarget } from '@state/store';
import { renderPalette } from '@ui/selection/palettes';
import {
  createRailing,
  createRoof,
  createRoom,
  createStair,
  createStructuralMember,
  emptyModel,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
} from '@core/index';

type Vec2 = [number, number];
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

interface Kind {
  name: string;
  palette: PaletteTarget['kind'];
  table: (m: SceneModel) => Record<Id, unknown> | undefined;
  make: (m: SceneModel) => Id;
}

const KINDS: Kind[] = [
  {
    name: 'column',
    palette: 'structural',
    table: (m) => m.structuralMembers,
    make: (m) => createStructuralMember(m, { kind: 'column', position: [1000, 500], levelId: LEVEL_0_ID }),
  },
  {
    name: 'beam',
    palette: 'structural',
    table: (m) => m.structuralMembers,
    make: (m) => createStructuralMember(m, { kind: 'beam', start: [1000, 500], end: [3000, 500], levelId: LEVEL_0_ID }),
  },
  {
    name: 'stair',
    palette: 'stair',
    table: (m) => m.stairs,
    make: (m) => createStair(m, { position: [1000, 500], levelId: LEVEL_0_ID }),
  },
  {
    name: 'room',
    palette: 'room',
    table: (m) => m.rooms,
    make: (m) => createRoom(m, { boundary: [[1000, 500], [3000, 500], [3000, 2000], [1000, 2000]], levelId: LEVEL_0_ID }),
  },
  {
    name: 'roof',
    palette: 'roof',
    table: (m) => m.roofs,
    make: (m) => createRoof(m, { footprint: [[1000, 500], [5000, 500], [5000, 4000], [1000, 4000]], levelId: LEVEL_0_ID }),
  },
  {
    name: 'free railing',
    palette: 'railing',
    table: (m) => m.railings,
    make: (m) => createRailing(m, { path: [[1000, 500], [2000, 500], [2000, 1500]], levelId: LEVEL_0_ID }),
  },
];

/** Seed one element of the kind, pick it (its palette selects it) and render that palette. */
const pick = (k: Kind): Id => {
  const m = emptyModel();
  const id = k.make(m);
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
  reopen(k, id);
  return id;
};
const reopen = (k: Kind, id: Id) => {
  cleanup();
  s().openPalette({ kind: k.palette, id } as PaletteTarget, 0, 0);
  render(<>{renderPalette(s().palette!)}</>);
};
const snap = (k: Kind, id: Id) => JSON.stringify(k.table(s().model)?.[id]);
const count = (k: Kind) => Object.keys(k.table(s().model) ?? {}).length;
const press = (label: string) => fireEvent.click(screen.getByRole('button', { name: label }));

describe.each(KINDS)('$name palette: the shared Move / Rotate / Mirror pills', (k) => {
  it('shows every pill', () => {
    pick(k);
    for (const label of ['Move', 'Move a copy', 'Move copies', 'Rotate', 'Rotate a copy', 'Rotate copies', 'Mirror', 'Mirror a copy'])
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
  });

  it('Move runs the selection Move on it (base point, then destination) and undoes in one step', () => {
    const id = pick(k);
    const before = snap(k, id);
    press('Move');
    expect(s().move?.target).toMatchObject({ kind: 'selection' });
    expect(s().palette?.target.kind).toBe('selection');
    s().setMoveBase([1000, 500]);
    s().setMoveDelta('x', 700);
    s().setMoveDelta('y', -300);
    s().commitMove();
    expect(snap(k, id)).not.toBe(before);
    expect(count(k)).toBe(1);
    s().undo();
    expect(snap(k, id)).toBe(before);
  });

  it('Rotate turns it about the picked pivot and undoes', () => {
    const id = pick(k);
    const before = snap(k, id);
    press('Rotate');
    expect(s().rotate).not.toBeNull();
    s().addRotatePoint([0, 0]);
    s().setRotateAngle(90);
    s().commitRotate();
    expect(snap(k, id)).not.toBe(before);
    s().undo();
    expect(snap(k, id)).toBe(before);
  });

  it('Mirror reflects it across the picked line and undoes', () => {
    const id = pick(k);
    const before = snap(k, id);
    press('Mirror');
    expect(s().mirror).not.toBeNull();
    s().addMirrorPoint([0, 0]);
    s().addMirrorPoint([0, 1000]);
    expect(snap(k, id)).not.toBe(before);
    s().undo();
    expect(snap(k, id)).toBe(before);
  });

  it('Move a copy leaves the original and adds a moved copy; undo takes the copy away', () => {
    const id = pick(k);
    const before = snap(k, id);
    press('Move a copy');
    s().setMoveBase([1000, 500]);
    s().setMoveDelta('x', 8000);
    s().commitMove();
    expect(snap(k, id)).toBe(before);
    expect(count(k)).toBe(2);
    s().undo();
    expect(count(k)).toBe(1);
  });

  it('Rotate a copy and Mirror a copy each add one copy', () => {
    const id = pick(k);
    press('Rotate a copy');
    s().addRotatePoint([0, 0]);
    s().setRotateAngle(180);
    s().commitRotate();
    expect(count(k)).toBe(2);
    reopen(k, id);
    press('Mirror a copy');
    s().addMirrorPoint([-20_000, 0]);
    s().addMirrorPoint([-20_000, 1000]);
    expect(count(k)).toBe(3);
    s().undo();
    s().undo();
    expect(count(k)).toBe(1);
  });

  it('Move copies keeps placing copies until Esc', () => {
    pick(k);
    press('Move copies');
    expect(s().move).toMatchObject({ multi: true, copy: true });
    s().setMoveBase([1000, 500]);
    s().setMoveDelta('x', 8000);
    s().commitMove();
    s().setMoveDelta('x', 16_000);
    s().commitMove();
    expect(count(k)).toBe(3);
    s().cancelMove();
    expect(s().move).toBeNull();
    s().undo();
    s().undo();
    expect(count(k)).toBe(1);
  });

  it('Rotate copies keeps stamping copies about the pivot until Esc; each stamp undoes alone', () => {
    const id = pick(k);
    const before = snap(k, id);
    press('Rotate copies');
    expect(s().rotate).toMatchObject({ multi: true, copy: true });
    s().addRotatePoint([0, 0]);
    s().setRotateAngle(90);
    s().commitRotate();
    s().setRotateAngle(180);
    s().commitRotate();
    expect(count(k)).toBe(3);
    expect(snap(k, id)).toBe(before);
    s().cancelRotate();
    expect(s().rotate).toBeNull();
    s().undo();
    expect(count(k)).toBe(2);
    s().undo();
    expect(count(k)).toBe(1);
  });
});

describe('a copy stays on the storey of its source', () => {
  it('a column from L0 to L2 copied with L1 active keeps L0 and L2', () => {
    const m = emptyModel();
    m.levels.L1 = { id: 'L1', name: 'Level 1', elevation: 3000 };
    m.levels.L2 = { id: 'L2', name: 'Level 2', elevation: 6000 };
    const id = createStructuralMember(m, { kind: 'column', position: [1000, 500], levelId: LEVEL_0_ID });
    (m.structuralMembers![id] as { topLevelId?: Id }).topLevelId = 'L2';
    useStore.setState({ model: m, activeLevelId: 'L1', hiddenLayerIds: {} });
    s().openPalette({ kind: 'structural', id }, 0, 0);
    render(<>{renderPalette(s().palette!)}</>);
    press('Move a copy');
    s().setMoveBase([1000, 500]);
    s().setMoveDelta('x', 2000);
    s().commitMove();
    const copy = Object.values(s().model.structuralMembers!).find((x) => x.id !== id)!;
    expect(copy).toMatchObject({ levelId: LEVEL_0_ID, topLevelId: 'L2' });
    expect(s().model.structuralMembers![id]).toMatchObject({ levelId: LEVEL_0_ID, topLevelId: 'L2' });
  });

  it('a stair copied with another storey active keeps its storey, and so does its railing', () => {
    const m = emptyModel();
    m.levels.L1 = { id: 'L1', name: 'Level 1', elevation: 3000 };
    const stairId = createStair(m, { position: [0, 0], levelId: LEVEL_0_ID });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    s().addRailingsOnStair(stairId, 'left');
    useStore.setState({ activeLevelId: 'L1' });
    s().openPalette({ kind: 'stair', id: stairId }, 0, 0);
    render(<>{renderPalette(s().palette!)}</>);
    press('Mirror a copy');
    s().addMirrorPoint([-5000, 0]);
    s().addMirrorPoint([-5000, 1000]);
    const stairs = Object.values(s().model.stairs!);
    expect(stairs).toHaveLength(2);
    for (const st of stairs) expect(st.levelId).toBe(LEVEL_0_ID);
    const railings = Object.values(s().model.railings!);
    expect(railings).toHaveLength(2);
    for (const r of railings) expect(r.levelId).toBe(LEVEL_0_ID);
  });
});

describe('beam and column land where the command puts them', () => {
  it('a column moves by the typed offset; a beam rotates both ends about the pivot', () => {
    const col = KINDS[0];
    const cid = pick(col);
    press('Move');
    s().setMoveBase([1000, 500]);
    s().setMoveDelta('x', 700);
    s().setMoveDelta('y', -300);
    s().commitMove();
    expect((s().model.structuralMembers![cid] as { position: Vec2 }).position).toEqual([1700, 200]);

    const beam = KINDS[1];
    const bid = pick(beam);
    press('Rotate');
    s().addRotatePoint([1000, 500]);
    s().setRotateAngle(90);
    s().commitRotate();
    const b = s().model.structuralMembers![bid] as { start: Vec2; end: Vec2 };
    expect(b.start[0]).toBeCloseTo(1000, 6);
    expect(b.start[1]).toBeCloseTo(500, 6);
    expect(b.end[0]).toBeCloseTo(1000, 6);
    expect(b.end[1]).toBeCloseTo(2500, 6);
  });

  it("a roof's running edge pick stands down when a Move, Rotate or Mirror starts", () => {
    const k = KINDS[4];
    for (const verb of ['Move', 'Rotate', 'Mirror']) {
      const id = pick(k);
      s().startRoofGablePick(id);
      expect(s().roofGablePick).not.toBeNull();
      reopen(k, id);
      press(verb);
      expect(s().roofGablePick).toBeNull();
    }
  });

  it('a railing hosted on a stair keeps one disabled Move and no transform pills', () => {
    const m = emptyModel();
    const stairId = createStair(m, { position: [0, 0], levelId: LEVEL_0_ID });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const [id] = s().addRailingsOnStair(stairId, 'left');
    s().openPalette({ kind: 'railing', id }, 0, 0);
    render(<>{renderPalette(s().palette!)}</>);
    expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Rotate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mirror' })).not.toBeInTheDocument();
  });

  it('a column palette keeps Edit profile and Delete', () => {
    pick(KINDS[0]);
    expect(screen.getByRole('button', { name: 'Edit profile' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete column' })).toBeInTheDocument();
  });
});
