// @vitest-environment jsdom
/**
 * Doors and windows as object types (v81), stage 4: typed openings in sections.
 * gatherSectionJobs gives one job per part of the closed object body under
 * `wall/opening#i`, coloured from the part material; the plan cut asks for
 * none (`openingBodies: false`) and keeps drawing exactly what it drew before.
 * A section across a window cuts its parts inside the wall hole; a section in
 * front of a door sees its leaf beyond.
 */
import './ui/indexedDBStub';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  buildSectionScene,
  clearOpeningTypeCache,
  createOpening,
  createSolidOp,
  createWall,
  emptyModel,
  evaluateOpeningType,
  gatherSectionJobs,
  resolveOpeningObject,
  type Id,
  type MeshData,
  type OpeningObjectType,
  type SceneModel,
  type SectionLine,
} from '@core/index';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';
import { closedFaults, volume } from './helpers/closedMesh';

const INITIAL_STATE = useStore.getState();
let fx: OpeningTypeFixture;
let windowType: OpeningObjectType;
let glassKey: string;
const GLASS = '#9fc6d8';

beforeAll(() => {
  fx = buildOpeningTypeFixture();
  useStore.setState(INITIAL_STATE, true);
  // A window type from the same object: its leaf (40 mm deep) becomes glass.
  windowType = structuredClone(fx.type);
  windowType.id = `${fx.type.id}-window`;
  windowType.kind = 'window';
  windowType.rev = `${fx.type.rev}-window`;
  const local = evaluateOpeningType(windowType, { width: 1200, height: 1200, thickness: 200 }, undefined, {}, { closed: true });
  const leaf = local.find((p) => {
    const ys = yRange(p.mesh);
    return Math.abs(ys.max - ys.min - 40) < 1e-6;
  });
  if (!leaf) throw new Error('fixture leaf not found');
  glassKey = leaf.key;
  windowType.def.materials['mat-glass'] = { id: 'mat-glass', name: 'Glass', color: GLASS, roughness: 0.1, metalness: 0, opacity: 0.3 };
  windowType.def.extrusions[glassKey].materialId = 'mat-glass';
  clearOpeningTypeCache();
});
afterEach(() => clearOpeningTypeCache());

const yRange = (mesh: MeshData): { min: number; max: number } => {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 1; i < mesh.positions.length; i += 3) {
    min = Math.min(min, mesh.positions[i]);
    max = Math.max(max, mesh.positions[i]);
  }
  return { min, max };
};

/** A 6 m wall along +X, 200 thick and 2700 high: a typed window and a typed door. */
const host = () => {
  const m: SceneModel = emptyModel();
  const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  m.walls[wallId].height = 2700;
  const win = createOpening(m, { wallId, segIndex: 0, distance: 2000, width: 1200, kind: 'window', sillHeight: 900, headHeight: 2100 })!;
  const door = createOpening(m, { wallId, segIndex: 0, distance: 4000, width: 920, kind: 'door', headHeight: 2040 })!;
  m.openings![win].typeId = windowType.id;
  m.openings![door].typeId = fx.type.id;
  m.openingTypes = { [windowType.id]: windowType, [fx.type.id]: fx.type };
  return { m, wallId, win, door };
};

const openingJobs = (m: SceneModel, opts: Parameters<typeof gatherSectionJobs>[2] = {}, hidden: Record<Id, boolean> = {}) =>
  gatherSectionJobs(m, hidden, opts).filter((j) => j.solidId.includes('/'));

const line = (a: [number, number], b: [number, number]): SectionLine => ({ id: 'sl', name: 'S-01', a, b, side: 1, viewId: 'v' });

describe('gatherSectionJobs: typed openings', () => {
  it('gives one closed job per part, keyed wall/opening#i, coloured from the part material', () => {
    const { m, wallId, win, door } = host();
    const jobs = openingJobs(m);
    const winParts = resolveOpeningObject(m, m.openings![win], { closed: true })!;
    const doorParts = resolveOpeningObject(m, m.openings![door], { closed: true })!;
    expect(jobs.map((j) => j.solidId).sort()).toEqual(
      [...winParts.map((_, i) => `${wallId}/${win}#${i}`), ...doorParts.map((_, i) => `${wallId}/${door}#${i}`)].sort(),
    );
    for (const j of jobs) {
      expect(j.meshes).toHaveLength(1);
      expect(closedFaults(j.meshes[0], true)).toEqual([]);
      expect(volume(j.meshes[0])).toBeGreaterThan(0);
    }
    const glassIndex = winParts.findIndex((p) => p.key === glassKey);
    expect(jobs.find((j) => j.solidId === `${wallId}/${win}#${glassIndex}`)?.color).toBe(GLASS);
    // A part with no material of its own takes the default poche colour.
    expect(jobs.find((j) => j.solidId === `${wallId}/${door}#0`)?.color).toBeUndefined();
  });

  it('draws the body closed whatever the instance open angle', () => {
    const { m, door } = host();
    const closed = openingJobs(m).filter((j) => j.solidId.includes(door));
    m.openings![door].values = { [fx.vars.openAngle]: 60 };
    const ajar = openingJobs(m).filter((j) => j.solidId.includes(door));
    expect(ajar.map((j) => Array.from(j.meshes[0].positions))).toEqual(closed.map((j) => Array.from(j.meshes[0].positions)));
    for (const j of ajar) {
      const ys = yRange(j.meshes[0]);
      expect(ys.min).toBeGreaterThanOrEqual(-100 - 1e-6);
      expect(ys.max).toBeLessThanOrEqual(100 + 1e-6);
    }
  });

  it('leaves out untyped openings, missing types and openings on a hidden wall', () => {
    const { m, win, door } = host();
    delete m.openings![win].typeId;
    m.openings![door].typeId = 'no-such-type';
    expect(openingJobs(m)).toEqual([]);

    const h = host();
    h.m.walls[h.wallId].layerId = 'L1';
    expect(openingJobs(h.m, {}, { L1: true })).toEqual([]);
    expect(openingJobs(h.m, {}, { L1: false }).length).toBeGreaterThan(0);
  });

  it('leaves out the openings of a wall used as a Subtract operator (G23)', () => {
    const { m, wallId } = host();
    expect(openingJobs(m).length).toBeGreaterThan(0);
    const target = createWall(m, [[0, -500], [6000, -500]], 'T', { thickness: 1200 });
    expect(createSolidOp(m, 'subtract', target, [wallId])).not.toBeNull();
    const jobs = gatherSectionJobs(m, {}, {});
    expect(jobs.some((j) => j.solidId === wallId || j.solidId.startsWith(`${wallId}/`))).toBe(false);
  });

  it('gives the plan cut exactly the jobs it had before the types', () => {
    const typed = host().m;
    const untyped = structuredClone(typed);
    for (const o of Object.values(untyped.openings!)) delete o.typeId;
    delete untyped.openingTypes;
    const planOpts = { terrains: false, stairParts: false, openingBodies: false };
    const snap = (m: SceneModel) =>
      gatherSectionJobs(m, {}, planOpts).map((j) => ({ id: j.solidId, color: j.color, meshes: j.meshes.map((x) => Array.from(x.positions)) }));
    expect(snap(typed)).toEqual(snap(untyped));
    expect(gatherSectionJobs(typed, {}, { terrains: false, stairParts: false }).length).toBeGreaterThan(snap(typed).length);
  });
});

describe('buildSectionScene: typed openings', () => {
  it('cuts the window frame and glass inside the wall hole', () => {
    const { m, wallId, win } = host();
    // Across the wall through the middle of the window (x = 2600).
    const scene = buildSectionScene(m, line([2600, -1000], [2600, 1000]));
    const winCuts = scene.cuts.filter((c) => c.solidId.startsWith(`${wallId}/${win}#`));
    expect(winCuts.length).toBe(2);
    expect(winCuts.some((c) => c.color === GLASS)).toBe(true);
    for (const c of winCuts) {
      expect(c.regions.length).toBeGreaterThan(0);
      for (const r of c.regions)
        for (const [h, v] of r.outer) {
          // h runs from the line start at y = -1000: the wall band is 900..1100.
          expect(h).toBeGreaterThanOrEqual(900 - 1e-3);
          expect(h).toBeLessThanOrEqual(1100 + 1e-3);
          expect(v).toBeGreaterThanOrEqual(900 - 1e-3);
          expect(v).toBeLessThanOrEqual(2100 + 1e-3);
        }
    }
    // The wall itself is cut below the sill and above the head only: the hole.
    const wallCut = scene.cuts.find((c) => c.solidId === wallId)!;
    expect(wallCut.regions.length).toBe(2);
    for (const r of wallCut.regions) {
      const vs = r.outer.map((p) => p[1]);
      const inHole = Math.min(...vs) < 2100 - 1e-3 && Math.max(...vs) > 900 + 1e-3;
      expect(inHole).toBe(false);
    }
  });

  it('sees the door leaf beyond a line in front of the wall', () => {
    const { m, wallId, door } = host();
    // Parallel to the wall at y = -1000, looking toward +y: nothing is cut.
    const scene = buildSectionScene(m, line([0, -1000], [6000, -1000]));
    expect(scene.cuts).toEqual([]);
    const parts = resolveOpeningObject(m, m.openings![door], { closed: true })!;
    const leafIndex = parts.findIndex((p) => {
      const ys = yRange(p.mesh);
      return Math.abs(ys.max - ys.min - 40) < 1e-6;
    });
    expect(leafIndex).toBeGreaterThanOrEqual(0);
    const leaf = scene.bodies.find((b) => b.solidId === `${wallId}/${door}#${leafIndex}`);
    expect(leaf).toBeDefined();
    // The leaf reads inside the door's span (h = world x here) and below its head.
    for (let i = 0; i < leaf!.body.positions.length; i += 3) {
      expect(leaf!.body.positions[i]).toBeGreaterThanOrEqual(4000 - 1e-3);
      expect(leaf!.body.positions[i]).toBeLessThanOrEqual(4920 + 1e-3);
      expect(leaf!.body.positions[i + 1]).toBeLessThanOrEqual(2040 + 1e-3);
    }
  });
});
