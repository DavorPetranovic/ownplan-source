import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { PreparedDxf, PreparedFill, PolylineMeta, Vec2 } from '@state/dxf/prepareDxf';
import { LineMaterial } from 'three-stdlib';
import { WebGLRenderList } from 'three/src/renderers/webgl/WebGLRenderLists.js';
import {
  UNDERLAY_FILL_RENDER_ORDER,
  UNDERLAY_LINE_RENDER_ORDER,
  WIDTH_STEP_MM,
  applyUnderlayBlend,
  buildUnderlayFillArrays,
  buildUnderlayLineArrays,
  widthBucketKey,
} from '../src/render/scene2d/underlayFills';

const prep = (fills: PreparedFill[], polylines: Vec2[][] = [], meta: PolylineMeta[] = []): PreparedDxf =>
  ({
    polylines,
    polylineMeta: meta,
    fills,
    textLabels: [],
    layers: {},
    bounds: null,
    entityCount: 0,
  }) as unknown as PreparedDxf;

const hex = (layer: string, color: number | null): string =>
  color != null ? '#' + color.toString(16).padStart(6, '0') : layer === 'blue' ? '#0000ff' : '#000000';

const square = (x0: number, y0: number, s: number): Vec2[] => [
  [x0, y0],
  [x0 + s, y0],
  [x0 + s, y0 + s],
  [x0, y0 + s],
];

/** Total area of the indexed triangles. */
const triArea = (a: { positions: Float32Array; index: Uint32Array }): number => {
  let sum = 0;
  for (let t = 0; t < a.index.length; t += 3) {
    const [i, j, k] = [a.index[t] * 3, a.index[t + 1] * 3, a.index[t + 2] * 3];
    const ax = a.positions[i], ay = a.positions[i + 1];
    const bx = a.positions[j], by = a.positions[j + 1];
    const cx = a.positions[k], cy = a.positions[k + 1];
    sum += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
  }
  return sum;
};

describe('buildUnderlayFillArrays', () => {
  it('triangulates a square with a hole to the right area', () => {
    const a = buildUnderlayFillArrays(
      prep([{ polys: [{ outer: square(0, 0, 10), holes: [square(2, 2, 4)] }], color: null, layer: '0' }]),
      new Set(),
      undefined,
      hex,
    )!;
    expect(a).not.toBeNull();
    expect(triArea(a)).toBeCloseTo(100 - 16, 6);
    expect(a.positions.length / 3).toBe(8);
    expect(a.colors.length).toBe(8 * 4);
    for (let i = 2; i < a.positions.length; i += 3) expect(a.positions[i]).toBe(0);
  });

  it('skips a fill on a hidden layer', () => {
    const p = prep([
      { polys: [{ outer: square(0, 0, 1), holes: [] }], color: null, layer: 'hidden' },
      { polys: [{ outer: square(5, 5, 2), holes: [] }], color: null, layer: '0' },
    ]);
    const a = buildUnderlayFillArrays(p, new Set(['hidden']), undefined, hex)!;
    expect(triArea(a)).toBeCloseTo(4, 6);
    expect(buildUnderlayFillArrays(p, new Set(['hidden', '0']), undefined, hex)).toBeNull();
  });

  it('cuts each polygon with the crop', () => {
    const a = buildUnderlayFillArrays(
      prep([{ polys: [{ outer: square(0, 0, 10), holes: [] }], color: null, layer: '0' }]),
      new Set(),
      { outer: square(5, 5, 10), holes: [] },
      hex,
    )!;
    expect(triArea(a)).toBeCloseTo(25, 6);
    for (let i = 0; i < a.positions.length; i += 3) {
      expect(a.positions[i]).toBeGreaterThanOrEqual(5 - 1e-9);
      expect(a.positions[i + 1]).toBeGreaterThanOrEqual(5 - 1e-9);
    }
  });

  it('a crop that misses the fill leaves nothing', () => {
    const a = buildUnderlayFillArrays(
      prep([{ polys: [{ outer: square(0, 0, 1), holes: [] }], color: null, layer: '0' }]),
      new Set(),
      { outer: square(5, 5, 1), holes: [] },
      hex,
    );
    expect(a).toBeNull();
  });

  it('writes RGBA per vertex in paint order, with the fill alpha', () => {
    const a = buildUnderlayFillArrays(
      prep([
        { polys: [{ outer: square(0, 0, 1), holes: [] }], color: 0xff0000, layer: '0' },
        { polys: [{ outer: square(2, 0, 1), holes: [] }], color: null, alpha: 0.5, layer: 'blue' },
      ]),
      new Set(),
      undefined,
      hex,
    )!;
    const red = new THREE.Color('#ff0000');
    expect(Array.from(a.colors.slice(0, 4))).toEqual([red.r, red.g, red.b, 1]);
    const blue = new THREE.Color('#0000ff');
    expect(Array.from(a.colors.slice(16, 20))).toEqual([blue.r, blue.g, blue.b, 0.5]);
    // The first fill's vertices come first.
    expect(a.positions[0]).toBe(0);
    expect(a.positions[12]).toBe(2);
  });

  it('skips a polygon with a non-finite point and keeps the rest', () => {
    const a = buildUnderlayFillArrays(
      prep([
        { polys: [{ outer: [[NaN, 0], [1, 0], [1, 1]] as Vec2[], holes: [] }, { outer: square(0, 0, 3), holes: [] }], color: null, layer: '0' },
      ]),
      new Set(),
      undefined,
      hex,
    );
    expect(a).not.toBeNull();
    expect(triArea(a!)).toBeCloseTo(9, 6);
  });
});

describe('buildUnderlayLineArrays', () => {
  const line = (x: number): Vec2[] => [
    [x, 0],
    [x, 10],
  ];

  it('never draws a fill outline', () => {
    const a = buildUnderlayLineArrays(
      prep([], [line(0), line(1)], [
        { layer: '0', color: null, fillEdge: true },
        { layer: '0', color: null },
      ]),
      new Set(),
      undefined,
      hex,
    );
    expect(a.layers).toHaveLength(1);
    expect(Array.from(a.layers[0].plain)).toEqual([1, 0, 0, 1, 10, 0]);
    expect(a.wide).toHaveLength(0);
  });

  it('keeps lines without a width plain and buckets pen widths', () => {
    const a = buildUnderlayLineArrays(
      prep([], [line(0), line(1), line(2), line(3)], [
        { layer: '0', color: null },
        { layer: '0', color: 0xff0000, width: 0.25 },
        { layer: '0', color: null, width: 0.2512 },
        { layer: '0', color: null, width: 0 },
      ]),
      new Set(),
      undefined,
      hex,
    );
    expect(a.layers[0].plain.length).toBe(6);
    expect(a.layers[0].weighted.length).toBe(18);
    expect(a.wide.map((b) => b.width)).toEqual([0, 0.25]);
    const b = a.wide[1];
    expect(b.positions.length).toBe(12);
    expect(b.colors.length).toBe(12);
    const red = new THREE.Color('#ff0000');
    expect(Array.from(b.colors.slice(0, 3))).toEqual([red.r, red.g, red.b]);
  });

  it('skips hidden layers and cuts with the crop', () => {
    const a = buildUnderlayLineArrays(
      prep([], [line(0), line(5)], [
        { layer: 'off', color: null, width: 0.5 },
        { layer: '0', color: null, width: 0.5 },
      ]),
      new Set(['off']),
      { outer: square(4, 4, 2), holes: [] },
      hex,
    );
    expect(a.wide).toHaveLength(1);
    const pos = Array.from(a.wide[0].positions);
    expect(pos[0]).toBeCloseTo(5);
    expect(Math.min(pos[1], pos[4])).toBeCloseTo(4);
    expect(Math.max(pos[1], pos[4])).toBeCloseTo(6);
  });

  it('quantises widths to the step', () => {
    expect(widthBucketKey(0.25) * WIDTH_STEP_MM).toBeCloseTo(0.25);
    expect(widthBucketKey(0.2512)).toBe(widthBucketKey(0.25));
    expect(widthBucketKey(0.2526)).toBe(widthBucketKey(0.255));
    expect(widthBucketKey(-1)).toBe(0);
  });
});

/**
 * Draw order against the model (regression: a PDF fill was `transparent`, so three
 * drew it in the transparent pass after the model's opaque line work and tinted
 * the walls). Pushes render items through three's own WebGLRenderList and reads
 * the order WebGLRenderer draws them in: opaque list, then transparent list.
 */
describe('vector underlay draw order', () => {
  type Item = { name: string; renderOrder: number; z: number; material: THREE.Material };
  const drawOrder = (items: Item[]): string[] => {
    const list = new WebGLRenderList({} as never);
    list.init();
    for (const it of items) {
      const obj = Object.assign(new THREE.Object3D(), { renderOrder: it.renderOrder, name: it.name });
      list.push(obj, {} as never, it.material, 0, it.z, null as never);
    }
    list.sort(null as never, null as never);
    return [...list.opaque, ...list.transparent].map((r) => r.object.name);
  };

  it('underlay materials stay in the opaque list but alpha-blend', () => {
    for (const m of [
      applyUnderlayBlend(new THREE.MeshBasicMaterial({ opacity: 0.5 })),
      applyUnderlayBlend(new THREE.LineBasicMaterial({ opacity: 0.5 })),
      applyUnderlayBlend(new LineMaterial()),
    ]) {
      expect(m.transparent).toBe(false);
      // NormalBlending with transparent: false would switch blending off in WebGLState.
      expect(m.blending).toBe(THREE.CustomBlending);
      expect(m.blendSrc).toBe(THREE.SrcAlphaFactor);
      expect(m.blendDst).toBe(THREE.OneMinusSrcAlphaFactor);
      expect(m.depthTest).toBe(false);
      expect(m.depthWrite).toBe(false);
    }
  });

  it('draws the underlay fill, then its lines, then all model content', () => {
    const transparent = (o = 1) => new THREE.MeshBasicMaterial({ transparent: true, opacity: o, depthWrite: false });
    const order = drawOrder([
      { name: 'model line', renderOrder: 0, z: 0.1, material: new THREE.LineBasicMaterial() },
      { name: 'model face', renderOrder: -1, z: 0, material: new THREE.MeshBasicMaterial() },
      { name: 'model fill', renderOrder: -2, z: -0.5, material: transparent(0.6) },
      { name: 'shadow', renderOrder: -2.2, z: -0.6, material: transparent(0.4) },
      { name: 'underlay line', renderOrder: UNDERLAY_LINE_RENDER_ORDER, z: -1, material: applyUnderlayBlend(new THREE.LineBasicMaterial()) },
      { name: 'underlay fill', renderOrder: UNDERLAY_FILL_RENDER_ORDER, z: -1.01, material: applyUnderlayBlend(new THREE.MeshBasicMaterial({ opacity: 0.5 })) },
    ]);
    const at = (n: string) => order.indexOf(n);
    expect(at('underlay fill')).toBeLessThan(at('underlay line'));
    for (const model of ['model face', 'model line', 'model fill', 'shadow']) {
      expect(at('underlay line')).toBeLessThan(at(model));
      expect(at('underlay fill')).toBeLessThan(at(model));
    }
  });

  it('puts the fill after image references and before plan shadows by renderOrder', () => {
    expect(UNDERLAY_FILL_RENDER_ORDER).toBeGreaterThan(-3);
    expect(UNDERLAY_FILL_RENDER_ORDER).toBeLessThan(-2.2);
    expect(UNDERLAY_FILL_RENDER_ORDER).toBeLessThan(UNDERLAY_LINE_RENDER_ORDER);
  });
});
