/**
 * The stair editor's handles and typed dimensions for builder 'basic': each
 * gives a parameter patch, rounded and clamped, that the seed gate accepts.
 */
import { describe, expect, it } from 'vitest';
import { basicStairEndLimits, basicStairProfile, type BasicStairParams } from '../src/core/stairs/basic';
import { patchStairSeed } from '../src/core/stairs/edit';
import { stairEditor } from '../src/core/stairs/editors';
import type { StairSite } from '../src/core/stairs/types';
import { fullBasic } from './helpers/basicParams';

/** A storey of 3040 above the stair: 17 risers of 178.8, so a tread is at most 143.06. */
const SITE: StairSite = { baseZ: 0, storeyRise: 3_040 };
const editor = stairEditor('basic')!;

const drag = (handle: string, delta: number, over: Partial<BasicStairParams> = {}) => editor.drag(handle, fullBasic(over), SITE, delta);
const typed = (dim: string, value: number, over: Partial<BasicStairParams> = {}) => editor.typed(dim, fullBasic(over), SITE, value);

describe('stair editor drag (basic)', () => {
  it('width+ and width- move both long edges, in 10 mm steps, down to 100', () => {
    expect(drag('width+', 52)).toEqual({ width: 1_000 }); // 900 + 104 = 1004
    expect(drag('width-', 52)).toEqual({ width: 1_000 });
    expect(drag('width+', 53)).toEqual({ width: 1_010 }); // 1006
    expect(drag('width+', -100)).toEqual({ width: 700 });
    expect(drag('width-', -1_000)).toEqual({ width: 100 });
    expect(drag('width+', 0)).toEqual({ width: 900 });
  });

  it('run stretches the going, in 5 mm steps, down to 50', () => {
    expect(drag('run', 160)).toEqual({ going: 260 }); // 4160 / 16
    expect(drag('run', 100)).toEqual({ going: 255 }); // 256.25
    expect(drag('run', -400)).toEqual({ going: 225 });
    expect(drag('run', -10_000)).toEqual({ going: 50 });
    expect(drag('run', 0)).toEqual({ going: 250 });
    // The step count is the divisor.
    expect(drag('run', 100, { risers: 3 })).toEqual({ going: 300 });
  });

  it('run keeps the going above the riser plate and the nosing', () => {
    expect(drag('run', -10_000, { riserThickness: 60 })).toEqual({ going: 65 });
    expect(drag('run', -10_000, { nosing: 100 })).toEqual({ going: 105 });
  });

  it('waist follows the soffit normal, in 5 mm steps, down to 20', () => {
    expect(drag('waist', 12)).toEqual({ waist: 160 }); // 162
    expect(drag('waist', 13)).toEqual({ waist: 165 });
    expect(drag('waist', -500)).toEqual({ waist: 20 });
  });

  it('treadThickness is whole millimetres between 5 and 0.8 of the riser height', () => {
    expect(drag('treadThickness', 10.4)).toEqual({ treadThickness: 50 });
    expect(drag('treadThickness', 10.6)).toEqual({ treadThickness: 51 });
    expect(drag('treadThickness', -100)).toEqual({ treadThickness: 5 });
    // 0.8 x 178.82 = 143.06: the limit is taken on the millimetre grid, never above it.
    expect(drag('treadThickness', 1_000)).toEqual({ treadThickness: 143 });
    const rh = 3_000 / 17;
    const p = editor.drag('treadThickness', fullBasic(), { baseZ: 0, storeyRise: 3_000 }, 1_000);
    expect(p.treadThickness).toBe(141); // 141.18
    expect(p.treadThickness as number).toBeLessThanOrEqual(0.8 * rh);
  });

  it('riserThickness is whole millimetres between 5 and half the going', () => {
    expect(drag('riserThickness', 5.4)).toEqual({ riserThickness: 25 });
    expect(drag('riserThickness', -100)).toEqual({ riserThickness: 5 });
    expect(drag('riserThickness', 1_000)).toEqual({ riserThickness: 125 });
    expect(drag('riserThickness', 1_000, { going: 255 })).toEqual({ riserThickness: 127 });
  });

  it('nosing moves in 5 mm steps between 0 and half the going', () => {
    expect(drag('nosing', 23)).toEqual({ nosing: 25 });
    expect(drag('nosing', 22)).toEqual({ nosing: 20 });
    expect(drag('nosing', -50)).toEqual({ nosing: 0 });
    expect(drag('nosing', 1_000)).toEqual({ nosing: 125 });
    expect(drag('nosing', 10, { nosing: 25 })).toEqual({ nosing: 35 });
  });

  it('a plate stored over its limit drags from where it is drawn', () => {
    // Stored 300 / 200 / 200 pass the seed gate and are drawn at 143.06 / 125 / 125.
    // The edge follows the pointer from the first millimetre inwards.
    expect(drag('treadThickness', -30, { treadThickness: 300 })).toEqual({ treadThickness: 113 });
    expect(drag('riserThickness', -30, { riserThickness: 200 })).toEqual({ riserThickness: 95 });
    expect(drag('nosing', -30, { nosing: 200 })).toEqual({ nosing: 95 });
    // A press with no travel, or a pull outwards, leaves the plate at its limit: nothing is written.
    for (const delta of [0, 0.2, 30]) {
      expect(drag('treadThickness', delta, { treadThickness: 300 })).toEqual({});
      expect(drag('riserThickness', delta, { riserThickness: 200 })).toEqual({});
      expect(drag('nosing', delta, { nosing: 200 })).toEqual({});
    }
    // A size within its limit is not touched by this: a press writes the value it has.
    expect(drag('treadThickness', 0)).toEqual({ treadThickness: 40 });
    expect(drag('riserThickness', 0, { riserThickness: 125 })).toEqual({ riserThickness: 125 });
  });

  it('an unknown handle, an unreadable seed or a broken delta changes nothing', () => {
    expect(drag('rise', 100)).toEqual({});
    expect(drag('nope', 100)).toEqual({});
    expect(editor.drag('width+', { width: 'wide' }, SITE, 100)).toEqual({});
    expect(drag('width+', Number.NaN)).toEqual({});
  });

  it('every drag patch passes the seed gate and never draws a clamped tread', () => {
    const handles = ['width+', 'width-', 'run', 'waist', 'treadThickness', 'riserThickness', 'nosing'];
    const starts: Partial<BasicStairParams>[] = [{}, { risers: 2 }, { going: 80, riserThickness: 30, nosing: 30 }, { treadOn: false, riserOn: false }];
    for (const over of starts)
      for (const handle of handles)
        for (const delta of [-100_000, -37.3, 0, 37.3, 100_000]) {
          const seed = { builder: 'basic', params: fullBasic(over) };
          const patch = drag(handle, delta, over);
          const next = patchStairSeed(seed, patch);
          expect(next, `${handle} ${delta}`).not.toBeNull();
          expect(basicStairProfile(next!.params as BasicStairParams, SITE)!.treadClamped).toBe(false);
        }
  });

  it('the start parameters are never changed', () => {
    const start = fullBasic();
    editor.drag('width+', start, SITE, 100);
    editor.typed('going', start, SITE, 300);
    expect(start).toEqual(fullBasic());
  });
});

describe('stair editor drag (basic): connections', () => {
  const RECESS = { bottomType: 'recess' } as const;
  const SLAB = { topType: 'slab' } as const;
  const BOTH = { ...RECESS, ...SLAB };
  const END_HANDLES = ['bottomDrop', 'topDrop', 'topThickness', 'topLength'] as const;
  const exact = (handle: string, delta: number, over: Partial<BasicStairParams> = {}) =>
    editor.drag(handle, fullBasic(over), SITE, delta, { exact: true });
  /** Limits of the default flight: set-down 224.42, slab drop 178.82, length 70, thickness 131.44. */
  const lim = basicStairEndLimits(fullBasic(), SITE)!;

  it('the limits of the default flight', () => {
    const rh = 3_040 / 17;
    const d = (150 * Math.sqrt(250 * 250 + rh * rh)) / 250;
    expect(lim.bottomDrop).toBeCloseTo(40 + d, 9);
    expect(lim.topDrop).toBeCloseTo(rh, 9);
    expect(lim.topLengthMin).toBe(70);
    expect(lim.topThicknessMin).toBeCloseTo(3_040 - ((rh / 250) * (4_400 - 20) - 40 - d), 9);
  });

  it('bottomDrop moves in 5 mm steps between 0 and the set-down limit', () => {
    expect(drag('bottomDrop', 12, RECESS)).toEqual({ bottomDrop: 60 }); // 62
    expect(drag('bottomDrop', 13, RECESS)).toEqual({ bottomDrop: 65 });
    expect(drag('bottomDrop', -20, RECESS)).toEqual({ bottomDrop: 30 });
    expect(drag('bottomDrop', -1_000, RECESS)).toEqual({ bottomDrop: 0 });
    // The limit itself is reached, off the grid: the foot closes to a point there.
    expect(drag('bottomDrop', 1_000, RECESS)).toEqual({ bottomDrop: lim.bottomDrop });
    expect(basicStairProfile(fullBasic({ ...RECESS, bottomDrop: lim.bottomDrop }), SITE)!.bottomClamped).toBe(false);
  });

  it('topDrop moves in 5 mm steps between 0 and one riser', () => {
    expect(drag('topDrop', 37, SLAB)).toEqual({ topDrop: 35 });
    expect(drag('topDrop', 38, SLAB)).toEqual({ topDrop: 40 });
    expect(drag('topDrop', -50, SLAB)).toEqual({ topDrop: 0 });
    expect(drag('topDrop', 1_000, SLAB)).toEqual({ topDrop: lim.topDrop });
    // At the limit the piece lies on the top tread level: no top riser plate, nothing clamped.
    const f = basicStairProfile(fullBasic({ ...SLAB, topDrop: lim.topDrop }), SITE)!;
    expect(f.topClamped).toBe(false);
    expect(f.risers.length).toBe(16);
  });

  it('topLength moves in 5 mm steps between the riser plate plus 50 and 3000', () => {
    expect(drag('topLength', 37, SLAB)).toEqual({ topLength: 435 });
    expect(drag('topLength', -100, SLAB)).toEqual({ topLength: 300 });
    expect(drag('topLength', -1_000, SLAB)).toEqual({ topLength: 70 });
    expect(drag('topLength', 100_000, SLAB)).toEqual({ topLength: 3_000 });
    expect(drag('topLength', -1_000, { ...SLAB, riserThickness: 33 })).toEqual({ topLength: 83 });
    expect(drag('topLength', -1_000, { ...SLAB, riserOn: false })).toEqual({ topLength: 50 });
  });

  it('topThickness moves in 5 mm steps, down to where the soffit reaches the end face', () => {
    expect(drag('topThickness', 12, SLAB)).toEqual({ topThickness: 210 });
    expect(drag('topThickness', 13, SLAB)).toEqual({ topThickness: 215 });
    expect(drag('topThickness', -50, SLAB)).toEqual({ topThickness: 150 });
    expect(drag('topThickness', -1_000, SLAB)).toEqual({ topThickness: lim.topThicknessMin });
    expect(drag('topThickness', 100_000, SLAB)).toEqual({ topThickness: 100_200 });
    // The smallest thickness follows the stored length and drop.
    const long = basicStairEndLimits(fullBasic({ ...SLAB, topLength: 600, topDrop: 50 }), SITE)!;
    expect(long.topThicknessMin).toBeLessThan(lim.topThicknessMin);
    expect(drag('topThickness', -1_000, { ...SLAB, topLength: 600, topDrop: 50 })).toEqual({ topThickness: long.topThicknessMin });
  });

  it('an exact drag skips the grid, rounds to 0.1 mm and keeps the clamp', () => {
    expect(exact('bottomDrop', 12.34, RECESS)).toEqual({ bottomDrop: 62.3 });
    expect(exact('topDrop', 37.26, SLAB)).toEqual({ topDrop: 37.3 });
    expect(exact('topLength', 33.33, SLAB)).toEqual({ topLength: 433.3 });
    expect(exact('topThickness', -12.71, SLAB)).toEqual({ topThickness: 187.3 });
    expect(exact('bottomDrop', 1_000, RECESS)).toEqual({ bottomDrop: lim.bottomDrop });
    expect(exact('bottomDrop', -1_000, RECESS)).toEqual({ bottomDrop: 0 });
    expect(exact('topDrop', 1_000, SLAB)).toEqual({ topDrop: lim.topDrop });
    expect(exact('topLength', -1_000, SLAB)).toEqual({ topLength: 70 });
    expect(exact('topLength', 100_000, SLAB)).toEqual({ topLength: 3_000 });
    expect(exact('topThickness', -1_000, SLAB)).toEqual({ topThickness: lim.topThicknessMin });
    // The other handles take no notice of it.
    expect(exact('width+', 52)).toEqual({ width: 1_000 });
    expect(exact('waist', 12)).toEqual({ waist: 160 });
  });

  it('every snap handle moves 1 mm per 1 mm of travel', () => {
    const along = (params: BasicStairParams, id: string): number => {
      const h = editor.scene(params, SITE)!.handles.find((x) => x.id === id)!;
      expect(h.snap).toBe(true);
      return h.at[0] * h.dir[0] + h.at[1] * h.dir[1];
    };
    for (const id of END_HANDLES)
      for (const delta of [12.3, -7.9, 41]) {
        const start = fullBasic({ ...BOTH, topDrop: 40 });
        const next = { ...start, ...editor.drag(id, start, SITE, delta, { exact: true }) };
        expect(along(next, id) - along(start, id), `${id} ${delta}`).toBeCloseTo(delta, 9);
      }
    // On the grid too, from grid values.
    for (const id of END_HANDLES) {
      const start = fullBasic({ ...BOTH, topDrop: 40 });
      const next = { ...start, ...editor.drag(id, start, SITE, 15) };
      expect(along(next, id) - along(start, id), id).toBeCloseTo(15, 9);
    }
  });

  it('a connection stored past its limit drags from where it is drawn', () => {
    // Thickness 50 is drawn at 131.44: the face follows the pointer from there.
    expect(drag('topThickness', 30, { ...SLAB, topThickness: 50 })).toEqual({ topThickness: 160 }); // 161.44
    expect(exact('topThickness', 30, { ...SLAB, topThickness: 50 })).toEqual({ topThickness: Math.round((lim.topThicknessMin + 30) * 10) / 10 });
    expect(drag('bottomDrop', -30, { ...RECESS, bottomDrop: 500 })).toEqual({ bottomDrop: 195 }); // 194.42
    expect(drag('topDrop', -30, { ...SLAB, topDrop: 500 })).toEqual({ topDrop: 150 }); // 148.82
    expect(drag('topLength', 37, { ...SLAB, topLength: 30 })).toEqual({ topLength: 105 }); // 107
    // A press with no travel, or a pull further past the limit, writes nothing.
    for (const delta of [0, -0.2, -30]) {
      expect(drag('topThickness', delta, { ...SLAB, topThickness: 50 })).toEqual({});
      expect(drag('topLength', delta, { ...SLAB, topLength: 30 })).toEqual({});
      expect(drag('bottomDrop', -delta, { ...RECESS, bottomDrop: 500 })).toEqual({});
      expect(drag('topDrop', -delta, { ...SLAB, topDrop: 500 })).toEqual({});
    }
  });

  it('a slab length stored over the 3000 cap is drawn as stored: it drags from there and only comes down', () => {
    // Properties takes any length, and the body draws it: the cap is the editor's own.
    const LONG = { ...SLAB, topLength: 3_500 };
    expect(basicStairProfile(fullBasic(LONG), SITE)!.ends.top!.length).toBe(3_500);
    expect(drag('topLength', -5, LONG)).toEqual({ topLength: 3_495 });
    expect(exact('topLength', -12.34, LONG)).toEqual({ topLength: 3_487.7 });
    expect(drag('topLength', 0, LONG)).toEqual({ topLength: 3_500 });
    expect(drag('topLength', 200, LONG)).toEqual({ topLength: 3_500 });
    expect(drag('topLength', -1_000, LONG)).toEqual({ topLength: 2_500 });
    // Typed: down from the stored length, never past it.
    expect(editor.typed('topLength', fullBasic(LONG), SITE, 3_200)).toEqual({ topLength: 3_200 });
    expect(editor.typed('topLength', fullBasic(LONG), SITE, 3_600)).toBeNull();
  });

  it('a press with no travel keeps a snapped, off-grid size', () => {
    expect(drag('topThickness', 0, { ...SLAB, topThickness: 187.3 })).toEqual({ topThickness: 187.3 });
    expect(drag('topLength', 0, { ...SLAB, topLength: 412.6 })).toEqual({ topLength: 412.6 });
    expect(drag('bottomDrop', 0, { ...RECESS, bottomDrop: 62.3 })).toEqual({ bottomDrop: 62.3 });
    expect(drag('topDrop', 0, SLAB)).toEqual({ topDrop: 0 });
  });

  it('a degenerate flight or a broken delta changes nothing', () => {
    for (const id of END_HANDLES) {
      expect(drag(id, 20, { ...BOTH, risers: 1 })).toEqual({});
      expect(drag(id, Number.NaN, BOTH)).toEqual({});
      expect(editor.drag(id, { width: 'wide' }, SITE, 20)).toEqual({});
    }
  });

  it('every connection drag patch passes the seed gate and is drawn as stored', () => {
    const starts: Partial<BasicStairParams>[] = [
      BOTH,
      { ...BOTH, risers: 2 },
      { ...BOTH, risers: 3, waist: 20 },
      { ...BOTH, treadOn: false, riserOn: false },
      { ...BOTH, bottomDrop: 900, topLength: 5, topThickness: 3, topDrop: 900 },
      { ...BOTH, concreteOn: false },
      {},
    ];
    for (const over of starts)
      for (const handle of END_HANDLES)
        for (const delta of [-100_000, -37.3, 0, 37.3, 100_000])
          for (const opts of [undefined, { exact: true }]) {
            const start = fullBasic(over);
            const frozen = JSON.stringify(start);
            const patch = editor.drag(handle, start, SITE, delta, opts);
            expect(JSON.stringify(start)).toBe(frozen);
            const next = patchStairSeed({ builder: 'basic', params: start }, patch);
            expect(next, `${handle} ${delta}`).not.toBeNull();
            // A written size is inside its limits: the body draws it, not a limit.
            if (handle in patch) {
              const p = next!.params as BasicStairParams;
              const l = basicStairEndLimits(p, SITE)!;
              const v = p[handle];
              const [lo, hi] = {
                bottomDrop: [0, l.bottomDrop],
                topDrop: [0, l.topDrop],
                topLength: [l.topLengthMin, 3_000],
                topThickness: [l.topThicknessMin, Infinity],
              }[handle];
              expect(v, `${handle} ${delta}`).toBeGreaterThanOrEqual(lo);
              expect(v, `${handle} ${delta}`).toBeLessThanOrEqual(hi);
            }
          }
  });
});

describe('stair editor typed dimensions (basic): connections', () => {
  const BOTH = { bottomType: 'recess', topType: 'slab' } as const;
  const lim = basicStairEndLimits(fullBasic(), SITE)!;

  it('each connection dimension writes its key', () => {
    expect(typed('bottomDrop', 80, BOTH)).toEqual({ bottomDrop: 80 });
    expect(typed('bottomDrop', 0, BOTH)).toEqual({ bottomDrop: 0 });
    expect(typed('topDrop', 62.5, BOTH)).toEqual({ topDrop: 62.5 });
    expect(typed('topDrop', 0, BOTH)).toEqual({ topDrop: 0 });
    expect(typed('topLength', 612.5, BOTH)).toEqual({ topLength: 612.5 });
    expect(typed('topLength', 3_000, BOTH)).toEqual({ topLength: 3_000 });
    expect(typed('topThickness', 187.3, BOTH)).toEqual({ topThickness: 187.3 });
    // The limits come from the stored numbers, whatever type is picked.
    expect(typed('bottomDrop', 80)).toEqual({ bottomDrop: 80 });
    expect(typed('topLength', 600)).toEqual({ topLength: 600 });
  });

  it('a size the body would draw at a limit is refused', () => {
    expect(typed('bottomDrop', -1, BOTH)).toBeNull();
    expect(typed('bottomDrop', 225, BOTH)).toBeNull(); // over 224.42
    expect(typed('bottomDrop', 224, BOTH)).toEqual({ bottomDrop: 224 });
    expect(typed('topDrop', -1, BOTH)).toBeNull();
    expect(typed('topDrop', 179, BOTH)).toBeNull(); // over one riser, 178.82
    expect(typed('topDrop', 178, BOTH)).toEqual({ topDrop: 178 });
    expect(typed('topLength', 69, BOTH)).toBeNull(); // under the 20 mm riser plate plus 50
    expect(typed('topLength', 70, BOTH)).toEqual({ topLength: 70 });
    expect(typed('topLength', 3_001, BOTH)).toBeNull();
    expect(typed('topLength', 0, BOTH)).toBeNull();
    expect(typed('topThickness', 131, BOTH)).toBeNull(); // under 131.44
    expect(typed('topThickness', 132, BOTH)).toEqual({ topThickness: 132 });
    expect(typed('topThickness', 0, BOTH)).toBeNull();
    // The thickness limit follows the stored length.
    expect(typed('topThickness', 100, { ...BOTH, topLength: 600 })).toEqual({ topThickness: 100 });
    for (const id of ['bottomDrop', 'topDrop', 'topLength', 'topThickness']) {
      expect(typed(id, Number.NaN, BOTH)).toBeNull();
      expect(typed(id, 100, { ...BOTH, risers: 1 })).toBeNull();
    }
  });

  it('a limit typed as the dimension shows it, to one decimal, is taken as the limit', () => {
    // 131.44 reads 131.4, 224.42 reads 224.4, 178.82 reads 178.8.
    const shown = (v: number): number => Math.round(v * 10) / 10;
    expect(shown(lim.topThicknessMin)).toBeLessThan(lim.topThicknessMin);
    expect(typed('topThickness', shown(lim.topThicknessMin), BOTH)).toEqual({ topThickness: lim.topThicknessMin });
    expect(typed('bottomDrop', shown(lim.bottomDrop), BOTH)).toEqual({ bottomDrop: shown(lim.bottomDrop) });
    expect(typed('bottomDrop', lim.bottomDrop + 0.04, BOTH)).toEqual({ bottomDrop: lim.bottomDrop });
    expect(typed('bottomDrop', lim.bottomDrop + 0.06, BOTH)).toBeNull();
    expect(typed('topDrop', lim.topDrop + 0.04, BOTH)).toEqual({ topDrop: lim.topDrop });
    expect(typed('topThickness', lim.topThicknessMin - 0.06, BOTH)).toBeNull();
  });

  it('every accepted typed connection patch passes the seed gate', () => {
    const seed = { builder: 'basic', params: fullBasic(BOTH) };
    for (const [dim, value] of [['bottomDrop', 120], ['topDrop', 90], ['topLength', 800], ['topThickness', 260]] as const) {
      const patch = typed(dim, value, BOTH);
      expect(patch).not.toBeNull();
      expect(patchStairSeed(seed, patch!)).not.toBeNull();
    }
  });
});

describe('stair editor typed dimensions (basic)', () => {
  it('each editable dimension writes its key', () => {
    expect(typed('width', 1_050)).toEqual({ width: 1_050 });
    expect(typed('going', 262.5)).toEqual({ going: 262.5 });
    expect(typed('waist', 180)).toEqual({ waist: 180 });
    expect(typed('treadThickness', 32)).toEqual({ treadThickness: 32 });
    expect(typed('riserThickness', 18)).toEqual({ riserThickness: 18 });
    expect(typed('nosing', 0)).toEqual({ nosing: 0 });
    expect(typed('nosing', 30)).toEqual({ nosing: 30 });
  });

  it('typed run sets going', () => {
    expect(typed('run', 4_160)).toEqual({ going: 260 });
    expect(typed('run', 600, { risers: 3 })).toEqual({ going: 300 });
  });

  it('typed rise is refused', () => {
    expect(typed('rise', 3_000)).toBeNull();
    expect(typed('nope', 100)).toBeNull();
  });

  it('a value the builder would refuse or clamp is refused', () => {
    expect(typed('width', 0)).toBeNull();
    expect(typed('width', -900)).toBeNull();
    expect(typed('going', 0)).toBeNull();
    expect(typed('going', 20)).toBeNull(); // not above the 20 mm riser plate
    expect(typed('run', 0)).toBeNull();
    expect(typed('waist', 0)).toBeNull();
    expect(typed('treadThickness', 0)).toBeNull();
    expect(typed('treadThickness', 144)).toBeNull(); // over 0.8 of the riser height
    expect(typed('treadThickness', 143)).toEqual({ treadThickness: 143 });
    expect(typed('riserThickness', 0)).toBeNull();
    expect(typed('riserThickness', 126)).toBeNull(); // over half the going
    expect(typed('riserThickness', 125)).toEqual({ riserThickness: 125 });
    expect(typed('nosing', -1)).toBeNull();
    expect(typed('nosing', 126)).toBeNull();
    expect(typed('width', Number.NaN)).toBeNull();
    expect(typed('width', Number.POSITIVE_INFINITY)).toBeNull();
    expect(editor.typed('width', { width: 'wide' }, SITE, 1_000)).toBeNull();
  });

  it('every accepted typed patch passes the seed gate', () => {
    const seed = { builder: 'basic', params: fullBasic() };
    for (const [dim, value] of [['width', 1_200], ['run', 4_800], ['going', 280], ['waist', 200], ['treadThickness', 50], ['riserThickness', 25], ['nosing', 20]] as const) {
      const patch = typed(dim, value);
      expect(patch).not.toBeNull();
      expect(patchStairSeed(seed, patch!)).not.toBeNull();
    }
  });
});
