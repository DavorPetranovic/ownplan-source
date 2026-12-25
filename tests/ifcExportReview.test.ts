/**
 * IFC export review fixes (PR #89): GUIDs keyed on the element id alone, door
 * handedness in the opening's own frame, renovation Status, cut terrain, and
 * STEP escapes for characters above U+FFFF.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  createWall,
  createOpening,
  createPolygonProfile,
  createSolidOp,
  createStructuralMember,
  setBooleanEngine,
  clearBooleanCache,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { exportIfcModel, ifcGuid, stepString } from '../src/core/export/ifc';
import { openingHostFrame, hostFramePoint } from '../src/core/openingObjects/hostFrame';
import { squareTerrain, addBlock, rect as blockRect } from './terrainSolid.helpers';

const T = new Date('2026-11-21T00:00:00Z');

/** Entity records of a STEP file as raw argument strings. */
const records = (text: string): Map<number, { type: string; body: string }> => {
  const out = new Map<number, { type: string; body: string }>();
  for (const line of text.split('\n')) {
    const m = /^#(\d+)=([A-Z0-9_]+)\((.*)\);$/.exec(line);
    if (m) out.set(Number(m[1]), { type: m[2], body: m[3] });
  }
  return out;
};

/** Top-level comma split of a STEP argument list (ignores nested parens and strings). */
const args = (body: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let inStr = false;
  let cur = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inStr) {
      cur += c;
      if (c === "'") {
        if (body[i + 1] === "'") cur += body[++i];
        else inStr = false;
      }
      continue;
    }
    if (c === "'") inStr = true;
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
};
const num = (r: string): number => Number(r.slice(1));
const nums = (s: string): number[] => s.replace(/[()]/g, '').split(',').map(Number);
const solid = (m: SceneModel, id: string, pts: [number, number][]): Id => {
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, pts, id), holeProfileIds: [], height: 800, levelId: LEVEL_0_ID };
  return id;
};
const sq = (x: number, y: number, s: number): [number, number][] => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
];

describe('IFC export review: GUIDs', () => {
  it('keeps the GlobalId when an element is reclassified (proxy to slab)', () => {
    const m = emptyModel();
    const id = solid(m, 'ex-a', sq(0, 0, 1000));
    const guidOf = (model: SceneModel): { cls: string; guid: string } => {
      const r = exportIfcModel(model, { timestamp: T, projectName: 'P' });
      const e = records(r.text).get(r.elements[id].entity)!;
      return { cls: e.type, guid: args(e.body)[0] };
    };
    const a = guidOf(m);
    expect(a.cls).toBe('IFCBUILDINGELEMENTPROXY');
    const m2 = structuredClone(m);
    m2.extrusions[id] = { ...m2.extrusions[id], roofPlan: true } as typeof m2.extrusions[string];
    const b = guidOf(m2);
    expect(b.cls).toBe('IFCSLAB');
    expect(b.guid).toBe(a.guid);
    expect(a.guid).toBe(`'${ifcGuid(`el:${id}`)}'`);
  });
});

describe('IFC export review: door handedness and frame', () => {
  // A wall running along +Y, so the run is not the world X axis.
  const doorModel = (flipHinge: boolean, flipSwing: boolean): { m: SceneModel; door: Id } => {
    const m = emptyModel();
    const wall = createWall(m, [[0, 0], [0, 6000]], 'W', { levelId: LEVEL_0_ID, thickness: 200 });
    const door = createOpening(m, { wallId: wall, segIndex: 0, distance: 1000, width: 900, kind: 'door', headHeight: 2100 })!;
    m.openings![door] = { ...m.openings![door], flipHinge, flipSwing };
    return { m, door };
  };

  const cases: [boolean, boolean, string][] = [
    [false, false, 'SINGLE_SWING_LEFT'],
    [true, false, 'SINGLE_SWING_RIGHT'],
    [false, true, 'SINGLE_SWING_RIGHT'],
    [true, true, 'SINGLE_SWING_LEFT'],
  ];
  for (const [flipHinge, flipSwing, op] of cases) {
    it(`flipHinge ${flipHinge}, flipSwing ${flipSwing}: ${op}, placed in the opening frame`, () => {
      const { m, door } = doorModel(flipHinge, flipSwing);
      const r = exportIfcModel(m, { timestamp: T, projectName: 'P' });
      const recs = records(r.text);
      const d = args(recs.get(r.elements[door].entity)!.body);
      expect(d[11]).toBe(`.${op}.`);

      // The door's placement axes: Z up, local +Y toward the swing side.
      const f = openingHostFrame(m, m.openings![door])!;
      const place = args(recs.get(num(d[5]))!.body);
      const axis = args(recs.get(num(place[1]))!.body);
      const origin = nums(args(recs.get(num(axis[0]))!.body)[0]);
      const z = nums(args(recs.get(num(axis[1]))!.body)[0]);
      const x = nums(args(recs.get(num(axis[2]))!.body)[0]);
      expect(z).toEqual([0, 0, 1]);
      const y = [-x[1], x[0]];
      const swing = hostFramePoint(f, 0, 1, 0);
      const toSwing = [swing[0] - f.origin[0], swing[1] - f.origin[1]];
      expect(y[0] * toSwing[0] + y[1] * toSwing[1]).toBeGreaterThan(0);
      expect(origin[0]).toBeCloseTo(f.origin[0], 3);
      expect(origin[1]).toBeCloseTo(f.origin[1], 3);
      expect(origin[2]).toBeCloseTo(f.sillZ, 3);

      // The opening's void profile, mapped through the frame, spans the two jambs.
      const opening = [...recs.entries()].find(([, e]) => e.type === 'IFCOPENINGELEMENT')!;
      const oa = args(opening[1].body);
      const shape = args(recs.get(num(oa[6]))!.body);
      const rep = args(recs.get(num(shape[2].replace(/[()]/g, '')))!.body);
      const ext = args(recs.get(num(rep[3].replace(/[()]/g, '')))!.body);
      const prof = args(recs.get(num(ext[0]))!.body);
      const poly = args(recs.get(num(prof[2]))!.body)[0].replace(/[()]/g, '').split(',');
      const xs = poly.map((p) => nums(args(recs.get(num(p))!.body)[0])[0]);
      const world = (lx: number): [number, number] => [origin[0] + x[0] * lx, origin[1] + x[1] * lx];
      const ends = [world(Math.min(...xs)), world(Math.max(...xs))];
      const hinge = hostFramePoint(f, 0, 0, 0);
      const far = hostFramePoint(f, 900, 0, 0);
      const near = (p: [number, number], q: [number, number, number]): boolean => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-3;
      expect(ends.some((e) => near(e, hinge))).toBe(true);
      expect(ends.some((e) => near(e, far))).toBe(true);
    });
  }
});

describe('IFC export review: renovation status', () => {
  const psetStatus = (text: string, entity: number): { pset: string; status: string } | null => {
    const recs = records(text);
    for (const [, e] of recs) {
      if (e.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
      const a = args(e.body);
      const els = a[4].replace(/[()]/g, '').split(',').map(num);
      if (!els.includes(entity)) continue;
      const set = args(recs.get(num(a[5]))!.body);
      const prop = args(recs.get(num(set[4].replace(/[()]/g, '')))!.body);
      return { pset: set[2], status: prop[2] };
    }
    return null;
  };

  it('writes Pset_WallCommon.Status per renovation status', () => {
    const m = emptyModel();
    const gone = createWall(m, [[0, 0], [5000, 0]], 'Gone', { levelId: LEVEL_0_ID });
    const kept = createWall(m, [[0, 3000], [5000, 3000]], 'Kept', { levelId: LEVEL_0_ID });
    const added = createWall(m, [[0, 6000], [5000, 6000]], 'Added', { levelId: LEVEL_0_ID });
    m.walls[gone] = { ...m.walls[gone], renovation: 'demolition' };
    m.walls[added] = { ...m.walls[added], renovation: 'proposed' };
    const r = exportIfcModel(m, { timestamp: T, projectName: 'P' });
    expect(psetStatus(r.text, r.elements[gone].entity)).toEqual({ pset: "'Pset_WallCommon'", status: "IFCLABEL('DEMOLISH')" });
    expect(psetStatus(r.text, r.elements[kept].entity)).toEqual({ pset: "'Pset_WallCommon'", status: "IFCLABEL('EXISTING')" });
    expect(psetStatus(r.text, r.elements[added].entity)).toEqual({ pset: "'Pset_WallCommon'", status: "IFCLABEL('NEW')" });
  });

  it('writes no Status when the model uses no renovation', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [5000, 0]], 'W', { levelId: LEVEL_0_ID });
    const r = exportIfcModel(m, { timestamp: T, projectName: 'P' });
    expect(r.text).not.toContain('IFCPROPERTYSET');
  });
});

describe('IFC export review: cut terrain', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  const lowestTerrainZ = (m: SceneModel): number => {
    const r = exportIfcModel(m, { timestamp: T, projectName: 'P' });
    const recs = records(r.text);
    const g = args(recs.get(r.elements['t'].entity)!.body);
    const shape = args(recs.get(num(g[6]))!.body);
    const rep = args(recs.get(num(shape[2].replace(/[()]/g, '')))!.body);
    const fs = args(recs.get(num(rep[3].replace(/[()]/g, '').split(',')[0]))!.body);
    const list = recs.get(num(fs[0]))!.body;
    const zs = [...list.matchAll(/\(([-\d.E+]+),([-\d.E+]+),([-\d.E+]+)\)/g)].map((x) => Number(x[3]));
    return Math.min(...zs);
  };

  it('exports the cut surface when a solid operation cuts the terrain', () => {
    clearBooleanCache();
    const m = emptyModel();
    m.terrains['t'] = squareTerrain('t', 20000, () => 0);
    expect(lowestTerrainZ(m)).toBeCloseTo(0, 3);
    const box = addBlock(m, blockRect(4000, 4000, 8000, 8000), 3000, -2000);
    createSolidOp(m, 'subtract', 't', [box]);
    expect(lowestTerrainZ(m)).toBeCloseTo(-2000, 0);
  });
});

describe('IFC export review: cut beams and columns', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  /** A member's IFC class, body representation type and the z values of its tessellated points. */
  const memberBody = (m: SceneModel, id: Id): { ifcClass: string; repType: string; zs: number[] } => {
    const r = exportIfcModel(m, { timestamp: T, projectName: 'P' });
    const recs = records(r.text);
    const el = r.elements[id];
    const g = args(recs.get(el.entity)!.body);
    const shape = args(recs.get(num(g[6]))!.body);
    const rep = args(recs.get(num(shape[2].replace(/[()]/g, '')))!.body);
    const zs: number[] = [];
    for (const item of rep[3].replace(/[()]/g, '').split(',')) {
      const rec = recs.get(num(item))!;
      if (rec.type !== 'IFCTRIANGULATEDFACESET') continue;
      const list = recs.get(num(args(rec.body)[0]))!.body;
      for (const x of list.matchAll(/\(([-\d.E+]+),([-\d.E+]+),([-\d.E+]+)\)/g)) zs.push(Number(x[3]));
    }
    return { ifcClass: el.ifcClass, repType: rep[2], zs };
  };

  /** A 300 x 300 column, 3 m high, at (2000, 1000). */
  const withColumn = (): { m: SceneModel; column: Id } => {
    const m = emptyModel();
    m.sectionProfiles['sp-col'] = { id: 'sp-col', name: 'Col', shape: 'rectangle', dims: { b: 300, d: 300 } };
    const column = createStructuralMember(m, { kind: 'column', position: [2000, 1000], sectionProfileId: 'sp-col' });
    return { m, column };
  };

  it('a column cut by a block exports as an IfcColumn with a tessellated body', () => {
    clearBooleanCache();
    const { m, column } = withColumn();
    expect(memberBody(m, column).repType).toBe("'SweptSolid'");
    // The block takes the column's top above z 2000.
    const block = addBlock(m, blockRect(1000, 1000, 1500, 500), 2000, 2000);
    createSolidOp(m, 'subtract', column, [block]);
    const b = memberBody(m, column);
    expect(b.ifcClass).toBe('IFCCOLUMN');
    expect(b.repType).toBe("'Tessellation'");
    expect(b.zs.length).toBeGreaterThan(0);
    expect(Math.min(...b.zs)).toBeCloseTo(0, 0);
    expect(Math.max(...b.zs)).toBeCloseTo(2000, 0);
  });

  it('a column that cuts a slab still exports as an extruded IfcColumn', () => {
    clearBooleanCache();
    const { m, column } = withColumn();
    const slab = addBlock(m, blockRect(4000, 2000), 200, 1000);
    createSolidOp(m, 'subtract', slab, [column]);
    const b = memberBody(m, column);
    expect(b.ifcClass).toBe('IFCCOLUMN');
    expect(b.repType).toBe("'SweptSolid'");
  });
});

describe('IFC export review: STEP strings', () => {
  it('writes characters above U+FFFF as \\X4\\ and BMP runs as \\X2\\', () => {
    expect(stepString('a\u{1F600}b')).toBe("'a\\X4\\0001F600\\X0\\b'");
    expect(stepString('²\u{1F600}')).toBe("'\\X2\\00B2\\X0\\\\X4\\0001F600\\X0\\'");
    expect(stepString('m²')).toBe("'m\\X2\\00B2\\X0\\'");
  });
});
