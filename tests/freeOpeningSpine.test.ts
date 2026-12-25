// @vitest-environment jsdom
/**
 * Free doors and windows (v118, Requests cb9573c0), the spine: a door or
 * window with no host wall stands at its own point on its own storey. It
 * survives every commit, including deleting every wall, while a hosted
 * opening still goes with its wall; it validates on its own numbers, draws its
 * own span, quad, frame and plan symbol, and round-trips through save/load.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  createOpening,
  createWall,
  deserializeModel,
  emptyModel,
  isFreeOpening,
  isHostedOpening,
  LEVEL_0_ID,
  openingHostFrame,
  openingPlanSymbol,
  openingQuad,
  openingSpanPoints,
  SCHEMA_VERSION,
  serializeModel,
  validateOpening,
  type Id,
  type SceneModel,
  type WallOpening,
} from '@core/index';
import { DEFAULT_FREE_OPENING_THICKNESS, type FreeOpeningSpec } from '@core/wall/openings';
import type { Vec2 } from '@core/geometry/vec2';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A free window 900 wide at (1000, 500), width axis along +X, 100 deep, on level 0. */
const freeSpec = (over: Partial<FreeOpeningSpec> = {}): FreeOpeningSpec => ({
  free: { at: [1000, 500], angle: 0, thickness: 100 },
  levelId: LEVEL_0_ID,
  width: 900,
  kind: 'window',
  sillHeight: 900,
  headHeight: 2100,
  ...over,
});

const free = (m: SceneModel, id: Id) => {
  const o = m.openings?.[id];
  if (!o || !isFreeOpening(o)) throw new Error(`expected a free opening ${id}`);
  return o;
};

const close2 = (a: Vec2, b: Vec2) => {
  expect(a[0]).toBeCloseTo(b[0], 6);
  expect(a[1]).toBeCloseTo(b[1], 6);
};
const closeAll = (a: Vec2[], b: Vec2[]) => {
  expect(a).toHaveLength(b.length);
  a.forEach((p, i) => close2(p, b[i]));
};

/** Two walls (one with a door) and a free window clear of both. */
const storeModel = () => {
  const m = emptyModel();
  const wallA = createWall(m, [[0, 0], [6000, 0]], 'A');
  const wallB = createWall(m, [[0, 3000], [6000, 3000]], 'B');
  const door = createOpening(m, { wallId: wallA, segIndex: 0, distance: 2000, width: 900, kind: 'door' })!;
  const win = createOpening(m, freeSpec({ free: { at: [3000, 1500], angle: 0, thickness: 100 } }))!;
  expect(door).toBeTruthy();
  expect(win).toBeTruthy();
  useStore.setState({ model: m });
  return { wallA, wallB, door, win };
};

describe('a free opening in the commit pipeline', () => {
  it('survives an unrelated commit unchanged', () => {
    const { wallA, door, win } = storeModel();
    const before = free(s().model, win);
    s().renameWall(wallA, 'Renamed');
    const m = s().model;
    expect(m.walls[wallA].name).toBe('Renamed');
    expect(m.openings![win]).toEqual(before);
    expect(isHostedOpening(m.openings![door])).toBe(true);
  });

  it('survives deleting every wall; the hosted door goes with its wall', () => {
    const { wallA, wallB, door, win } = storeModel();
    const before = free(s().model, win);
    useStore.setState({ multiSelection: [{ kind: 'wall', id: wallA }, { kind: 'wall', id: wallB }] as never });
    s().deleteSelection();
    const m = s().model;
    expect(Object.keys(m.walls)).toEqual([]);
    expect(m.openings![door]).toBeUndefined();
    expect(Object.keys(m.openings ?? {})).toEqual([win]);
    expect(m.openings![win]).toEqual(before);
  });
});

describe('validateOpening, free branch', () => {
  const m = emptyModel();

  it('accepts a well-formed free opening and createOpening writes it whole', () => {
    expect(validateOpening(m, freeSpec())).toBeNull();
    const mm = emptyModel();
    const id = createOpening(mm, freeSpec({ kind: 'door', sillHeight: undefined }))!;
    expect(mm.openings![id]).toEqual({
      id,
      free: { at: [1000, 500], angle: 0, thickness: 100 },
      levelId: LEVEL_0_ID,
      width: 900,
      kind: 'door',
      headHeight: 2100,
    });
    expect(DEFAULT_FREE_OPENING_THICKNESS).toBeGreaterThan(0);
  });

  it('refuses a width at or below 0', () => {
    expect(validateOpening(m, freeSpec({ width: 0 }))).not.toBeNull();
    expect(validateOpening(m, freeSpec({ width: -10 }))).not.toBeNull();
    expect(validateOpening(m, freeSpec({ width: Number.NaN }))).not.toBeNull();
  });

  it('refuses a sill at or above the head, and a missing head', () => {
    expect(validateOpening(m, freeSpec({ sillHeight: 2100 }))).not.toBeNull();
    expect(validateOpening(m, freeSpec({ sillHeight: 2500 }))).not.toBeNull();
    expect(validateOpening(m, { ...freeSpec(), headHeight: undefined as unknown as number })).not.toBeNull();
  });

  it('refuses an unknown storey and a depth at or below 0', () => {
    expect(validateOpening(m, freeSpec({ levelId: 'no-such-level' }))).not.toBeNull();
    expect(validateOpening(m, freeSpec({ free: { at: [0, 0], angle: 0, thickness: 0 } }))).not.toBeNull();
    expect(validateOpening(m, freeSpec({ free: { at: [0, 0], angle: 0, thickness: -5 } }))).not.toBeNull();
    expect(validateOpening(m, freeSpec({ free: { at: [Number.NaN, 0], angle: 0, thickness: 100 } }))).not.toBeNull();
  });

  it('accepts a free opening standing over a wall and its hosted window', () => {
    const mm = emptyModel();
    const wallId = createWall(mm, [[-2000, 0], [2000, 0]], 'W');
    expect(createOpening(mm, { wallId, segIndex: 0, distance: 1500, width: 1000, kind: 'window' })).toBeTruthy();
    expect(validateOpening(mm, freeSpec({ free: { at: [0, 0], angle: 0, thickness: 200 } }))).toBeNull();
    // ... and the hosted window still validates beside it.
    const hostedOne = Object.values(mm.openings!).find(isHostedOpening)!;
    expect(validateOpening(mm, { wallId, segIndex: 0, distance: 1500, width: 1000, kind: 'window' }, hostedOne.id)).toBeNull();
  });
});

describe('free opening shapes', () => {
  it('openingSpanPoints: the width centred on its point, along its angle', () => {
    const m = emptyModel();
    const a = createOpening(m, freeSpec())!;
    const span = openingSpanPoints(m, m.openings![a])!;
    close2(span.start, [550, 500]);
    close2(span.end, [1450, 500]);
    const b = createOpening(m, freeSpec({ free: { at: [0, 0], angle: Math.PI / 2, thickness: 100 }, width: 1000 }))!;
    const up = openingSpanPoints(m, m.openings![b])!;
    close2(up.start, [0, -500]);
    close2(up.end, [0, 500]);
  });

  it('openingSpanPoints is null for a free record that cannot be drawn', () => {
    const m = emptyModel();
    const id = createOpening(m, freeSpec())!;
    const o = free(m, id);
    expect(openingSpanPoints(m, { ...o, width: Number.NaN })).toBeNull();
    expect(openingSpanPoints(m, { ...o, free: { ...o.free, thickness: 0 } })).toBeNull();
  });

  it('openingQuad: the depth centred on the width axis', () => {
    const m = emptyModel();
    const id = createOpening(m, freeSpec())!;
    const q = openingQuad(m, m.openings![id])!;
    closeAll(q.corners, [[550, 550], [1450, 550], [1450, 450], [550, 450]]);
    closeAll(q.jambs[0], [[550, 550], [550, 450]]);
    closeAll(q.jambs[1], [[1450, 550], [1450, 450]]);
    close2(q.dir, [1, 0]);
    close2(q.normal, [0, 1]);
  });
});

describe('openingHostFrame, free branch', () => {
  /** A window 800 wide at (2000, 1000), width axis along +Y, 120 deep, on a storey at 3000. */
  const frameModel = () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Upper', elevation: 3000 };
    const id = createOpening(
      m,
      freeSpec({ free: { at: [2000, 1000], angle: Math.PI / 2, thickness: 120 }, levelId: 'up', width: 800, sillHeight: 900, headHeight: 2100 }),
    )!;
    return { m, o: free(m, id) };
  };

  for (const flipHinge of [false, true]) {
    for (const flipSwing of [false, true]) {
      it(`hinge ${flipHinge ? 'far' : 'near'}, swing ${flipSwing ? 'flipped' : 'unflipped'}`, () => {
        const { m, o } = frameModel();
        const f = openingHostFrame(m, { ...o, flipHinge, flipSwing })!;
        expect(f).not.toBeNull();
        close2(f.origin, flipHinge ? [2000, 1400] : [2000, 600]);
        expect(f.angle).toBeCloseTo(Math.PI / 2, 9);
        expect(f.scale).toEqual([flipHinge ? -1 : 1, flipSwing ? -1 : 1]);
        expect(f.sillZ).toBe(3000 + 900);
        expect(f.height).toBe(2100 - 900);
        expect(f.width).toBe(800);
        expect(f.thickness).toBe(120);
        expect(f.hosted).toBe(false);
      });
    }
  }

  it('a hosted opening still reports hosted = true', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    expect(openingHostFrame(m, m.openings![id])!.hosted).toBe(true);
  });
});

describe('openingPlanSymbol of an untyped free opening', () => {
  it('a window: its depth outline and the glazing line', () => {
    const m = emptyModel();
    const id = createOpening(m, freeSpec())!;
    const sym = openingPlanSymbol(m, m.openings![id])!;
    expect(sym.dashed).toEqual([]);
    expect(sym.solid).toHaveLength(2);
    closeAll(sym.solid[0], [[550, 550], [1450, 550], [1450, 450], [550, 450], [550, 550]]);
    closeAll(sym.solid[1], [[550, 500], [1450, 500]]);
  });

  it('a hinged door: both jambs, the leaf square to its width axis, and the arc to the far jamb', () => {
    const m = emptyModel();
    const id = createOpening(m, freeSpec({ kind: 'door', sillHeight: undefined }))!;
    const sym = openingPlanSymbol(m, m.openings![id])!;
    expect(sym.solid).toHaveLength(3);
    closeAll(sym.solid[0], [[550, 550], [550, 450]]);
    closeAll(sym.solid[1], [[1450, 550], [1450, 450]]);
    closeAll(sym.solid[2], [[550, 500], [550, 1400]]); // swings to the left of +X
    expect(sym.dashed).toHaveLength(1);
    const arc = sym.dashed[0];
    close2(arc[0], [550, 1400]);
    close2(arc[arc.length - 1], [1450, 500]);

    // Flipped swing and hinge: the leaf stands on the far jamb, to the right.
    const o: WallOpening = { ...free(m, id), flipSwing: true, flipHinge: true };
    const flipped = openingPlanSymbol(m, o)!;
    closeAll(flipped.solid[2], [[1450, 500], [1450, -400]]);
  });
});

describe('save and load', () => {
  it('a v118 free opening round-trips', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Upper', elevation: 3000 };
    const id = createOpening(
      m,
      freeSpec({ kind: 'door', levelId: 'up', sillHeight: undefined, free: { at: [1234.5, -50], angle: 0.3, thickness: 140 } }),
    )!;
    const o = m.openings![id];
    o.flipSwing = true;
    o.doorStyle = 'double';
    const json = serializeModel(m);
    expect((JSON.parse(json) as { version: number }).version).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const back = deserializeModel(json);
    expect(back.openings![id]).toEqual(o);
    expect(isFreeOpening(back.openings![id])).toBe(true);
  });
});
