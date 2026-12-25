import { describe, expect, it } from 'vitest';
import { emptyModel, type GroundReader, type PlantingArea, type SceneModel } from '../src/core/index';
import { areaBody } from '../src/render/vegetation/bodies';
import { bakeContactShade, type ShadePlant } from '../src/render/vegetation/engine/ground/contactShade';
import { bakeGrassField } from '../src/render/vegetation/engine/ground/field';

const tree = (x: number, y: number, crownRadiusMm = 3000): ShadePlant => ({ x, y, crownRadiusMm, trunkRadiusMm: 200, density: 0.7 });
const corners = [tree(0, 0), tree(40000, 0), tree(0, 40000), tree(40000, 40000)];
const bytes = (t: { texture: { image: unknown } }) => (t.texture.image as { data: Uint8Array | Uint16Array }).data;

/** A moved tree updates what is baked around it; the result is that of a new bake. */
describe('moving one tree', () => {
  it('shades the ground as a new bake would', () => {
    const shade = bakeContactShade([...corners, tree(12000, 12000)]);
    const before = bytes(shade).slice();
    const next = [...corners, tree(25000, 18000)];
    const version = shade.texture.version;
    expect(shade.update(next)).toBe(true);
    expect(shade.texture.version).toBeGreaterThan(version);
    const fresh = bytes(bakeContactShade(next));
    const now = bytes(shade);
    expect(now).not.toEqual(before);
    let worst = 0;
    for (let i = 0; i < fresh.length; i++) worst = Math.max(worst, Math.abs(fresh[i] - now[i]));
    expect(worst).toBeLessThanOrEqual(1);
  });

  it('counts plants that stand on the same spot', () => {
    const twice = [...corners, tree(20000, 20000), tree(20000, 20000)];
    const shade = bakeContactShade(twice);
    expect(shade.update(twice.slice(0, -1))).toBe(true);
    const fresh = bytes(bakeContactShade(twice.slice(0, -1)));
    expect(bytes(shade).every((v, i) => Math.abs(v - fresh[i]) <= 1)).toBe(true);
  });

  it('asks for a new bake outside the shaded ground, and after many changes', () => {
    const shade = bakeContactShade(corners);
    expect(shade.update([...corners, tree(90000, 0)])).toBe(false);
    expect(shade.update([...corners, ...Array.from({ length: 300 }, (_, i) => tree(1000 + i * 100, 9000))])).toBe(false);
  });

  it('covers the grass as a new field would', () => {
    const areas = [[[0, 0], [30000, 0], [30000, 30000], [0, 30000]]] as [number, number][][];
    const field = bakeGrassField({ areas, trees: [tree(8000, 8000), tree(20000, 20000)] });
    const next = [tree(14000, 9000), tree(20000, 20000)];
    field.setTrees(next);
    expect(bytes(field)).toEqual(bytes(bakeGrassField({ areas, trees: next })));
    expect(field.at(14000, 9000).trees).toBeGreaterThan(0.5);
    expect(field.at(8000, 8000).trees).toBe(0);
  });

  it('keeps the cut ground of an area until its outline, height or ground changes', () => {
    const reader = (z: number): GroundReader => Object.assign(() => z, { parts: [] as object[] }) as unknown as GroundReader;
    const area = { id: 'a', kind: 'lawn', boundary: [[0, 0], [5000, 0], [5000, 5000], [0, 5000]] } as unknown as PlantingArea;
    const ground = reader(0);
    const model = emptyModel();
    const raised = { ...model, levels: Object.fromEntries(Object.entries(model.levels).map(([id, l]) => [id, { ...l, elevation: 300 }])) } as SceneModel;
    const mesh = areaBody(model, area, ground);
    expect(mesh.indices.length).toBeGreaterThan(0);
    expect(areaBody(model, { ...area, cover: 0.5 }, ground)).toBe(mesh);
    expect(areaBody(raised, area, ground)).not.toBe(mesh);
    // A terrain of which a cut left nothing: another ground all the same.
    const other: GroundReader = Object.assign(() => null, { parts: [[]] });
    const again = areaBody(model, area, ground);
    expect(areaBody(model, area, other)).not.toBe(again);
    expect(areaBody(model, { ...area, boundary: [...area.boundary] }, other)).not.toBe(areaBody(model, area, other));
  });
});
