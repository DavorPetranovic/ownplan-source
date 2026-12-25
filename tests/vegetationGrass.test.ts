import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createGrass } from '../src/render/vegetation/engine/grass/grass';
import { bladesNeeded, coverOf, densityAt, evenRoot, growthOf } from '../src/render/vegetation/engine/grass/placement';
import { GrassTiles, REF_X, REF_Y, TILE_EDGE, TILE_IN, TILE_OUT, clipPoint } from '../src/render/vegetation/engine/grass/tiles';
import { drawCarpet, seeded, type GroundKind } from '../src/render/vegetation/engine/ground/carpet';
import { bakeContactShade } from '../src/render/vegetation/engine/ground/contactShade';
import { createGround } from '../src/render/vegetation/engine/ground/ground';
import { insideRegion, toPolygon, toPolygons, type Polygon, type Pt } from '../src/render/vegetation/engine/ground/polygon';

const ring = (cx: number, cy: number, r: number, n: number): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const k = r * (1 + 0.25 * Math.sin(3 * a));
    return [cx + k * Math.cos(a), cy + k * Math.sin(a)] as Pt;
  });

describe('blade placement', () => {
  it('is fixed by tile, index and seed', () => {
    expect(evenRoot(-12, 7, 345, 3)).toEqual(evenRoot(-12, 7, 345, 3));
    expect(evenRoot(-12, 7, 345, 3)).not.toEqual(evenRoot(-11, 7, 345, 3));
    expect(evenRoot(-12, 7, 345, 3)).not.toEqual(evenRoot(-12, 7, 345, 4));
  });

  it('spreads any prefix of a tile evenly', () => {
    for (const n of [64, 400, 4000]) {
      const cells = new Array(16).fill(0);
      for (let i = 0; i < n; i++) {
        const [x, y] = evenRoot(5, -9, i, 1);
        expect(x >= 0 && x < 1 && y >= 0 && y < 1).toBe(true);
        cells[Math.floor(x * 4) + 4 * Math.floor(y * 4)]++;
      }
      expect(Math.max(...cells)).toBeLessThan((n / 16) * 1.9);
      expect(Math.min(...cells)).toBeGreaterThan((n / 16) * 0.4);
    }
  });
});

describe('density curve', () => {
  it('falls without steps and never draws too few blades', () => {
    let last = densityAt(2200, 0.9, 0);
    for (let d = 0; d < 20000; d += 10) {
      const now = densityAt(2200, 0.9, d);
      expect(now).toBeLessThanOrEqual(last);
      expect(last - now).toBeLessThan(0.006);
      last = now;
      const need = bladesNeeded(5000, now);
      if (need < 5000) expect(growthOf((need + 0.5) / 5000, now)).toBe(0);
    }
  });

  it('cover is the mean growth, so width over cover conserves area', () => {
    for (const dens of [0.02, 0.3, 0.77, 0.8, 0.95, 1]) {
      let sum = 0;
      for (let i = 0; i < 20000; i++) sum += growthOf((i + 0.5) / 20000, dens);
      expect(coverOf(dens)).toBeCloseTo(sum / 20000, 3);
    }
  });
});

describe('clipping to outlines', () => {
  const area = toPolygon({ min: [-9000, -7000], max: [11000, 8000] });
  // Round numbers on tile lines, a curved bed, and a path that leaves the area.
  const holes = [
    toPolygon({ min: [1000, 2000], max: [4000, 3000] }),
    ring(-4000, 1000, 1700, 48),
    ring(1500, 3200, 900, 30).reverse(), // overlaps the rectangle, other winding
    [[-12000, -3000], [12000, -1000], [12000, 200], [-12000, -1800]] as Pt[],
  ];

  const cut = (areas: readonly Polygon[], cuts: readonly Polygon[], tile: number, margin = 150, side = 64) => {
    const tiles = new GrassTiles(tile, margin, side);
    tiles.setOutlines(areas, cuts);
    return tiles;
  };
  /** Asks the tile (i, j) about a world point, which may lie outside that tile. */
  const ask = (tiles: GrassTiles, i: number, j: number, x: number, y: number) =>
    clipPoint(tiles, tiles.at(i, j), x - i * tiles.tile + REF_X, y - j * tiles.tile + REF_Y);

  it.each([1000, 3000])('matches the plain polygon test for tiles of %i mm', (tile) => {
    const tiles = cut([area], holes, tile);
    const rnd = seeded(11);
    const seen = new Set<number>();
    for (let n = 0; n < 40000; n++) {
      const x = -11000 + 24000 * rnd();
      const y = -9000 + 19000 * rnd();
      const i = Math.floor(x / tile);
      const j = Math.floor(y / tile);
      const got = ask(tiles, i, j, x, y);
      seen.add(tiles.state[tiles.at(i, j)]);
      if (got.edgeMm > 0.05) expect(got.inside).toBe(insideRegion(area, holes, x, y));
    }
    expect([...seen].sort()).toEqual([TILE_OUT, TILE_IN, TILE_EDGE]);
  });

  it('is right for tufted blades that stand up to 120 mm outside their tile', () => {
    const tile = 3000;
    const tiles = cut([area], holes, tile, 1000);
    const rnd = seeded(5);
    let outside = 0;
    for (let n = 0; n < 60000; n++) {
      const i = Math.floor(-4 + 8 * rnd());
      const j = Math.floor(-4 + 8 * rnd());
      const x = i * tile - 120 + (tile + 240) * rnd();
      const y = j * tile - 120 + (tile + 240) * rnd();
      if (Math.floor(x / tile) !== i || Math.floor(y / tile) !== j) outside++;
      const got = ask(tiles, i, j, x, y);
      if (got.edgeMm > 0.05) expect(got.inside).toBe(insideRegion(area, holes, x, y));
    }
    expect(outside).toBeGreaterThan(5000);
  });

  it('finds an outline just west and south of the tile line', () => {
    const tiles = cut([toPolygon({ min: [-60, -60], max: [9000, 9000] })], [], 3000, 1000);
    for (const out of [70, 90, 110]) {
      expect(ask(tiles, 0, 0, -out, 1500).inside).toBe(false);
      expect(ask(tiles, 0, 0, 1500, -out).inside).toBe(false);
    }
    expect(ask(tiles, 0, 0, -50, 1500).inside).toBe(true);
    expect(ask(tiles, 0, 0, 1500, -50).inside).toBe(true);
  });

  it('gives a tile the outlines just outside it, to hold back leaning blades', () => {
    const tiles = cut([area], holes, 1000);
    // This tile touches the rectangle's side from outside.
    expect(tiles.state[tiles.at(0, 2)]).toBe(TILE_EDGE);
    expect(ask(tiles, 0, 2, 960, 2500).edgeMm).toBeCloseTo(40, 1);
  });

  it('stays exact far from the origin', () => {
    const tiles = cut([area.map(([x, y]) => [x + 2e6, y - 3e6] as Pt)], [], 1000);
    expect(tiles.state[tiles.at(2011, -3000)]).toBe(TILE_EDGE);
    expect(ask(tiles, 2010, -3000, 2010999, -2999500).inside).toBe(true);
    expect(ask(tiles, 2011, -3000, 2011001, -2999500).inside).toBe(false);
  });

  it('counts overlapping areas once, and lets a hole win over all of them', () => {
    const areas = toPolygons([{ min: [0, 0], max: [4000, 4000] }, { min: [2000, 2000], max: [7000, 7000] }]);
    const gap = [toPolygon({ min: [2500, 2500], max: [3500, 3500] })];
    const tiles = cut(areas, gap, 1000);
    const at = (x: number, y: number) => ask(tiles, Math.floor(x / 1000), Math.floor(y / 1000), x, y).inside;
    expect([at(1000, 1000), at(2200, 2200), at(3700, 3700), at(6000, 6000)]).toEqual([true, true, true, true]);
    expect([at(3000, 3000), at(6000, 1000)]).toEqual([false, false]);
  });

  it('gives the same answers after a long walk, and reuses its room for edges', () => {
    // Beds every 5 m over 2 km; the table holds 64 x 64 tiles.
    const beds: Polygon[] = [];
    for (let k = -200; k < 200; k++) beds.push(ring(k * 5000, 0, 1500, 12));
    const field = toPolygon({ min: [-1e6, -20000], max: [1e6, 20000] });
    const tiles = cut([field], beds, 1000);
    const visit = (x: number) => {
      for (let j = -24; j < 24; j++) for (let i = -24; i < 24; i++) tiles.at(Math.floor(x / 1000) + i, j);
    };
    visit(-900000);
    const room = tiles.edges.length;
    for (let x = -900000; x <= 900000; x += 700) visit(x);
    expect(tiles.edges.length).toBeLessThanOrEqual(2 * room);
    const rnd = seeded(3);
    for (let n = 0; n < 5000; n++) {
      const x = 880000 + 40000 * rnd();
      const y = -22000 + 44000 * rnd();
      const got = ask(tiles, Math.floor(x / 1000), Math.floor(y / 1000), x, y);
      if (got.edgeMm > 0.05) expect(got.inside).toBe(insideRegion(field, beds, x, y));
    }
  });
});

describe('ground textures', () => {
  it.each(['lawn', 'meadow', 'bed', 'gravel', 'paving'] as GroundKind[])('%s averages to its flat colour', (kind) => {
    const c = drawCarpet(kind, 128);
    let sum = 0;
    for (let i = 0; i < c.data.length; i += 4) sum += c.data[i] / 127.5;
    expect(sum / (128 * 128)).toBeCloseTo(1, 2);
  });
});

describe('contact shade', () => {
  const plant = { x: 0, y: 0, crownRadiusMm: 2500, trunkRadiusMm: 150, density: 0.8 };
  const at = (s: ReturnType<typeof bakeContactShade>, x: number, y: number) => {
    const { data, width } = s.texture.image;
    const i = Math.floor((x - s.rect.x) / s.texelMm) + width * Math.floor((y - s.rect.y) / s.texelMm);
    return [data[2 * i], data[2 * i + 1]];
  };

  it('is soft under the crown, tight at the trunk, open outside', () => {
    const s = bakeContactShade([plant]);
    expect(at(s, 0, 0)[1]).toBeLessThan(80);
    expect(at(s, 900, 0)[1]).toBeGreaterThan(245);
    expect(at(s, 900, 0)[0]).toBeLessThan(150);
    expect(at(s, 2900, 0)[0]).toBeGreaterThan(245);
  });

  it('keeps the same total shade when texels are coarser than the plant', () => {
    const shade = (texelMm: number) => {
      const s = bakeContactShade([{ ...plant, crownRadiusMm: 600, density: 0.2 }], { texelMm, bounds: { minX: -8000, minY: -8000, maxX: 8000, maxY: 8000 } });
      const { data } = s.texture.image;
      let sum = 0;
      for (let i = 0; i < data.length; i += 2) sum += -Math.log(Math.max(1, data[i]) / 255);
      return sum * texelMm * texelMm;
    };
    expect(shade(800) / shade(40)).toBeGreaterThan(0.6);
    expect(shade(800) / shade(40)).toBeLessThan(1.6);
  });
});

describe('createGrass', () => {
  const camera = (x: number, y: number, z: number, look: [number, number, number]) => {
    const c = new THREE.PerspectiveCamera(45, 16 / 9, 10, 1e6);
    c.up.set(0, 0, 1);
    c.position.set(x, y, z);
    c.lookAt(...look);
    c.updateProjectionMatrix();
    return c;
  };
  const area = { min: [-200000, -200000] as Pt, max: [200000, 200000] as Pt };

  it('stays in its triangle budget at eye height', () => {
    for (const mode of ['lawn', 'meadow'] as const) {
      const high = createGrass({ mode, area });
      const laptop = createGrass({ mode, area, quality: 'laptop' });
      const c = camera(0, 0, 1600, [0, 10000, 0]);
      high.update(c, 1080, null, 0);
      laptop.update(c, 1080, null, 0);
      expect(high.stats.triangles).toBeGreaterThan(300_000);
      expect(high.stats.triangles).toBeLessThan(8_000_000);
      expect(laptop.stats.triangles).toBeLessThan(high.stats.triangles * 0.4);
      high.dispose();
      laptop.dispose();
    }
  });

  it('draws no lawn blades from 80 m, none at density 0, and switches the ground over', () => {
    const g = createGrass({ mode: 'lawn', area });
    g.update(camera(0, 0, 80000, [0, 1000, 0]), 1080, null, 0);
    expect(g.stats.blades).toBe(0);
    const c = camera(0, 0, 1600, [0, 10000, 0]);
    g.update(c, 1080, null, 0);
    expect(g.lod.uniforms.uVgBlades.value).toBe(1);
    g.setDensity(0);
    g.update(c, 1080, null, 0);
    expect(g.stats.blades).toBe(0);
    expect(g.lod.uniforms.uVgBlades.value).toBe(0);
    g.dispose();
  });

  it('walks over a large site without new work on tiles it knows, and swaps outlines on request', () => {
    let asked = 0;
    const g = createGrass({ mode: 'lawn', area, heightAt: () => (asked++, 0) });
    const walk = (x: number) => g.update(camera(x, 0, 1600, [x, 10000, 0]), 1080, null, 0);
    walk(0);
    const all = asked;
    asked = 0;
    walk(0);
    expect(asked).toBe(0);
    walk(700);
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThan(all * 0.06);
    const meshes = g.group.children.length;
    g.setArea({ min: [50000, 0], max: [60000, 10000] });
    walk(700);
    expect(g.stats.blades).toBe(0);
    g.setArea([area], [{ min: [0, 0], max: [1000, 1000] }]);
    walk(700);
    expect(g.stats.blades).toBeGreaterThan(0);
    expect(g.group.children.length).toBe(meshes);
    g.dispose();
  });

  it('grows blades for a mirror that looks the other way, and gives the viewer his back', () => {
    const g = createGrass({ mode: 'meadow', area: { min: [-60000, -60000] as Pt, max: [60000, -5000] as Pt } });
    const eye = camera(0, 40000, 1600, [0, 80000, 0]);
    const mirror = camera(0, 0, 1600, [0, -20000, 0]);
    mirror.updateMatrixWorld();
    g.update(eye, 1080, null, 0);
    const shown = () => {
      const views = g.group.children.filter((c) => c.name === 'view' && c.visible);
      expect(views).toHaveLength(1);
      return (views[0].children as THREE.Mesh<THREE.InstancedBufferGeometry>[]).reduce((n, o) => n + (o.visible ? o.geometry.instanceCount : 0), 0);
    };
    const px = g.lod.uniforms.uVgPx.value;
    expect(shown()).toBe(0);
    for (let i = 0; i < 2; i++) {
      g.showMirror(mirror, 400);
      expect(shown()).toBeGreaterThan(0);
      expect(g.lod.uniforms.uVgPx.value).toBeGreaterThan(px);
      g.showEye();
      expect(shown()).toBe(0);
      expect(g.lod.uniforms.uVgPx.value).toBe(px);
    }
    const before = g.group.children.length;
    let freed = 0;
    g.group.children.flatMap((c) => (c.visible ? [] : (c.children as THREE.Mesh[]))).forEach((m) => m.geometry.addEventListener('dispose', () => freed++));
    g.forgetMirror(mirror);
    expect(g.group.children.length).toBe(before - 1);
    expect(freed).toBeGreaterThan(0);
    g.dispose();
  });

  it('shares colour and distance uniforms with its ground', () => {
    const grass = createGrass({ mode: 'meadow', area, seed: 9 });
    const ground = createGround({ kind: 'meadow', area, grass });
    const shader = {
      uniforms: {} as Record<string, unknown>,
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    };
    ground.material.onBeforeCompile(shader as never, null as never);
    expect(shader.uniforms.uVgLod).toBe(grass.lod.uniforms.uVgLod);
    expect(shader.uniforms.uVgLush).toBe(grass.look.uniforms.uVgLush);
    ground.dispose();
    grass.dispose();
  });
});
