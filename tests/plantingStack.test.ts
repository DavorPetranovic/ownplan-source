/** The order of planting areas that meet, what it costs, and what lies over a plain face. */
import { describe, expect, it } from 'vitest';
import { clipTrianglesToRegions, emptyModel, groundReader, stackAreas, type PlantingArea } from '@core/index';
import { areaBody, areaPieces } from '../src/render/vegetation/bodies';
import { rimStrip } from '../src/render/vegetation/rimStrip';

const model = emptyModel();
const flat = groundReader(model);
const square = (r: number, x = 0, y = 0): [number, number][] => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
const area = (id: string, boundary: PlantingArea['boundary']): PlantingArea => ({ id, name: id, kind: 'lawn', seed: 1, boundary }) as PlantingArea;
const places = (list: PlantingArea[]): Record<string, number> => Object.fromEntries(stackAreas(list, () => 0, flat).map((s) => [s.area.id, s.layer]));

describe('the place of an area', () => {
  it('is above a larger one that it only laps over, also when that one lies high itself', () => {
    const list = [area('field', square(20000)), area('lawn', square(9000)), area('bed', square(5000, 13000))];
    // Most of the bed lies on the field, a metre of it on the lawn.
    expect(places(list)).toEqual({ field: 0, lawn: 1, bed: 2 });
    expect(places([area('bank', square(20000)), area('lapping', square(8000, 27000))])).toEqual({ bank: 0, lapping: 1 });
  });

  it('does not climb along a row of areas that touch, or overlap by less than a hand', () => {
    const row = Array.from({ length: 9 }, (_, i) => area(`r${i}`, square(5000 - i, 9990 * i)));
    expect(new Set(Object.values(places(row)))).toEqual(new Set([0, 1]));
  });

  it('is above the larger one also where they cross without a corner in one another', () => {
    const wide = area('wide', [[-20000, -3000], [20000, -3000], [20000, 3000], [-20000, 3000]]);
    const tall = area('tall', [[-1000, -9000], [1000, -9000], [1000, 9000], [-1000, 9000]]);
    expect(places([tall, wide])).toEqual({ wide: 0, tall: 1 });
  });
});

describe('the order of all areas', () => {
  it('is worked out once for a change, and then only for the pairs of what changed', () => {
    let reads = 0;
    const counted = (id: string, boundary: PlantingArea['boundary']): PlantingArea => {
      const a = area(id, boundary);
      Object.defineProperty(a, 'boundary', { enumerable: true, get: () => (reads++, boundary) });
      return a;
    };
    const lawn = counted('lawn', square(20000));
    const beds = Array.from({ length: 12 }, (_, i) => counted(`bed${i}`, square(700 - i, 1500 * i - 9000)));
    const first = stackAreas([lawn, ...beds], () => 0, flat);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    expect(stackAreas([...beds, lawn], () => 0, flat)).toBe(first);
    // Once each, for what it stands on.
    expect(reads).toBeLessThanOrEqual(13);
    reads = 0;
    // A bed far from the others moves: none of the rest is read again but the lawn it lies on.
    const moved = area('bed0', square(700, 0, 12000));
    const next = stackAreas([lawn, moved, ...beds.slice(1)], () => 0, flat);
    expect(next[0].above).toHaveLength(12);
    expect(next.find((s) => s.area === moved)!.layer).toBe(1);
    expect(reads).toBeLessThan(40);
  });

  it('follows a storey that moves and a ground that changes', () => {
    const list = [area('lawn', square(9000)), { ...area('bed', square(3000)), standsOn: 'level' as const }];
    const land = Object.assign(() => 500, { parts: [{}] });
    const cut = (z: number, ground: typeof flat): number => stackAreas(list, (a) => (a.id === 'bed' ? z : 0), ground)[0].above.length;
    expect([cut(0, flat), cut(3000, flat), cut(0, flat), cut(0, land), cut(500, land)]).toEqual([1, 0, 1, 0, 1]);
  });
});

describe('a plain face among areas of the plant engine', () => {
  it('ends at its outline, whatever slivers the cuts before have left', () => {
    const point = [[10.25, 20.5, 0], [10.25, 20.5, 0.001], [10.25, 20.5, 0]] as [number, number, number][];
    const { positions } = clipTrianglesToRegions([point as never], { regions: { r: { id: 'r', outline: square(5000), materialId: '' } } } as never);
    expect([...positions].every((v) => Math.abs(v) < 30)).toBe(true);
  });

  it('has a small pull under many small areas, but for the strips that their rims reach', () => {
    const field = area('field', square(60000));
    const small = Array.from({ length: 7 }, (_, i) => area(`s${i}`, square(4000 - 300 * i, 3000 * i)));
    const shown = [field, ...small].map((a) => ({ area: a, z: 0 }));
    expect(Math.max(...Object.values(places([field, ...small])))).toBeGreaterThan(3);
    const [face, ...strips] = areaPieces(model, shown, flat, (a) => a.area === field);
    expect([face.id, face.over]).toEqual(['field', 0]);
    expect(strips).toHaveLength(7);
    for (const s of strips) {
      expect(s.over).toBeGreaterThan(1);
      expect(Math.max(...s.mesh.positions)).toBeLessThan(30000);
    }
    // A small one lies over the rim of the field along its own outline, and has no pull from its place.
    const [bed, rim] = areaPieces(model, shown, flat, (a) => a.area === small[6]);
    expect([bed.over, rim.id]).toEqual([0, 's6']);
    // All of them plain: no rims, so no strips.
    expect(areaPieces(model, shown, flat).map((x) => x.over)).toEqual(Array(8).fill(0));
  });

  it('is covered by the strip as wide as the rim, round the corners too', () => {
    const face = areaBody(model, area('a', square(20000)), flat);
    const bed = area('b', square(5000));
    const strip = rimStrip(face, bed, 900);
    expect(rimStrip(face, bed, 900)).toBe(strip);
    const { positions: p } = strip;
    const covers = (x: number, y: number): boolean => {
      for (let i = 0; i < p.length; i += 9) {
        const side = (a: number, b: number): number => (p[i + b] - p[i + a]) * (y - p[i + a + 1]) - (p[i + b + 1] - p[i + a + 1]) * (x - p[i + a]);
        const s = [side(0, 3), side(3, 6), side(6, 0)];
        if (s.every((v) => v >= 0) || s.every((v) => v <= 0)) return true;
      }
      return false;
    };
    for (const [x, y, on] of [[5880, 111, true], [-113, -5890, true], [5890, 5880, true], [4200, 60, true], [6200, 90, false], [0, 33, false], [9000, 9000, false]] as const) {
      expect([x, y, covers(x, y)]).toEqual([x, y, on]);
    }
    expect(rimStrip(face, area('c', square(500, 90000)), 900).indices).toHaveLength(0);
  });

  it('costs little under sixty beds, and an edit of one of them builds one strip', () => {
    const lawn = area('lawn', square(70000));
    const bed = (i: number, by = 0): PlantingArea => {
      const round = (k: number): [number, number] => {
        const [a, r] = [(k / 60) * 2 * Math.PI, 2500 + 250 * (i % 7)];
        const wavy = r * (1 + 0.2 * Math.sin(7 * a));
        return [(i % 10) * 12000 - 54000 + by + wavy * Math.cos(a), Math.floor(i / 10) * 12000 - 54000 + wavy * Math.sin(a)];
      };
      return area(`bed${i}`, Array.from({ length: 60 }, (_, k) => round(k)));
    };
    const beds = Array.from({ length: 60 }, (_, i) => bed(i));
    const pieces = (list: PlantingArea[]) => areaPieces(model, [lawn, ...list].map((a) => ({ area: a, z: 0 })), flat, (a) => a.area === lawn);
    const triangles = (p: ReturnType<typeof pieces>): number => p.reduce((n, { mesh }) => n + mesh.indices.length / 3, 0);
    const first = pieces(beds);
    expect(first).toHaveLength(61);
    // Some 200 a bed; a piece of face for every stretch of every outline made it over 100000.
    expect(triangles(first)).toBeLessThan(25000);
    const was = new Set(first.map((p) => p.mesh));
    for (let i = 0; i < 6; i++) {
      beds[i] = bed(i, 30);
      // The face and the strip of the bed that moved, also after many edits.
      const next = pieces(beds);
      expect(next.filter((p) => !was.has(p.mesh))).toHaveLength(2);
      for (const p of next) was.add(p.mesh);
    }
  });
});
