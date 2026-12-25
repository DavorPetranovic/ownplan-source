/**
 * IFC export of the element kinds added after the writer (G29): railings,
 * walls trimmed to a roof, walls meeting at unequal heights, and the building
 * parts (footings, ceilings, ramps). Every solid the 3D view draws is in the
 * file, and what is not written is named.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  createOpening,
  createStair,
  createRailing,
  createCeiling,
  createRamp,
  createStructuralMember,
  createGroup,
  syncFootings,
  trimWallsToRoof,
  buildWallMesh,
  buildExtrusionMesh,
  gatherSectionJobs,
  insertPartsDemo,
  insertRailingsDemo,
  insertRoofDemo,
  insertWallTypesDemo,
  insertEnvelopeDemo,
  insertSweepOffsetDemo,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { exportIfcModel, ifcLeftOutNotice } from '../src/core/export/ifc';

const T = new Date('2026-12-02T00:00:00Z');
const run = (m: SceneModel) => {
  const res = exportIfcModel(m, { timestamp: T, projectName: 'P' });
  const recs = new Map<number, { type: string; body: string }>();
  for (const line of res.text.split('\n')) {
    const x = /^#([0-9]+)=([A-Z0-9_]+)[(](.*)[)];$/.exec(line);
    if (x) recs.set(Number(x[1]), { type: x[2], body: x[3] });
  }
  return { res, recs };
};
type Recs = ReturnType<typeof run>['recs'];

/** Top-level argument strings of a record. */
const args = (body: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = '';
  for (const c of body) {
    if (c === "'") quoted = !quoted;
    if (!quoted && c === '(') depth++;
    if (!quoted && c === ')') depth--;
    if (!quoted && depth === 0 && c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  return [...out, cur];
};
const refs = (s: string): number[] => [...s.matchAll(/#([0-9]+)/g)].map((x) => Number(x[1]));
const argsOf = (recs: Recs, id: number): string[] => args(recs.get(id)!.body);

/** The body items of a product. */
const items = (recs: Recs, entity: number): number[] => {
  const shape = argsOf(recs, entity)[6];
  if (shape === '$') return [];
  return refs(argsOf(recs, refs(shape)[0])[2]).flatMap((r) => refs(argsOf(recs, r)[3]));
};
/** Every point (storey frame = world on level 0) of a tessellated body. */
const points = (recs: Recs, entity: number): [number, number, number][] =>
  items(recs, entity).flatMap((i) => {
    expect(recs.get(i)!.type).toBe('IFCTRIANGULATEDFACESET');
    const list = argsOf(recs, refs(argsOf(recs, i)[0])[0])[0];
    return [...list.matchAll(/[(]([-0-9.E]+),([-0-9.E]+),([-0-9.E]+)[)]/g)].map((x): [number, number, number] => [Number(x[1]), Number(x[2]), Number(x[3])]);
  });
const top = (pts: ArrayLike<number>): number => {
  let t = -Infinity;
  for (let i = 2; i < pts.length; i += 3) t = Math.max(t, pts[i]);
  return t;
};

describe('lamps', () => {
  it('write an IfcLightFixture of their type, on their storey and at their height', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'First', elevation: 3000 };
    m.lamps = {
      a: { id: 'a', kind: 'point', position: [2000, 3000], height: 2100, output: 800, temperature: 2700, levelId: 'up', mark: 'L1' },
      b: { id: 'b', kind: 'spot', position: [0, 0], height: 2400, output: 800, temperature: 2700, levelId: LEVEL_0_ID },
      c: { id: 'c', kind: 'line', position: [0, 0], height: 2400, length: 2000, output: 800, temperature: 2700, levelId: LEVEL_0_ID },
    };
    const { res, recs } = run(m);
    expect(res.elements.a.ifcClass).toBe('IFCLIGHTFIXTURE');
    expect(res.elements.a.storeyLevelId).toBe('up');
    const args = (id: string) => argsOf(recs, res.elements[id].entity);
    expect(args('a')).toHaveLength(9);
    expect(args('a')[2]).toBe("'L1 Point lamp'");
    expect(['a', 'b', 'c'].map((id) => args(id)[8])).toEqual(['.POINTSOURCE.', '.DIRECTIONSOURCE.', '.USERDEFINED.']);
    expect(args('c')[4]).toBe("'Line'");
    const xs = points(recs, res.elements.c.entity).map((p) => p[0]);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-1000, 1000]);
  });
});

describe('plants', () => {
  it('write an IfcGeographicElement with trunk and crown, on their storey and at their ground', () => {
    const m = emptyModel();
    m.plants = { p: { id: 'p', speciesId: 'generic-tree', form: 'tree', position: [2000, 3000], height: 6000, spread: 4000, seed: 1, baseOffset: 250, levelId: LEVEL_0_ID, name: 'Oak' } };
    const { res, recs } = run(m);
    const e = res.elements.p;
    expect(e?.ifcClass).toBe('IFCGEOGRAPHICELEMENT');
    expect(e.storeyLevelId).toBe(LEVEL_0_ID);
    const a = argsOf(recs, e.entity);
    // 8 element attributes + PredefinedType (IfcGeographicElementTypeEnum), the kind in ObjectType.
    expect(a).toHaveLength(9);
    expect(a[2]).toBe("'Oak'");
    expect(a[4]).toBe("'Tree'");
    expect(a[8]).toBe('.USERDEFINED.');
    const pts = points(recs, e.entity);
    expect(Math.min(...pts.map((p) => p[2]))).toBeCloseTo(250, 1);
    expect(Math.max(...pts.map((p) => p[2]))).toBeCloseTo(6250, 1);
    expect(items(recs, e.entity)).toHaveLength(2);
  });

  it('a planting area writes its ground; one without is named as left out', () => {
    const m = emptyModel();
    const boundary: [number, number][] = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]];
    m.plantingAreas = {
      a: { id: 'a', name: 'Lawn 1', kind: 'lawn', boundary, seed: 1, ground: 'grass', levelId: LEVEL_0_ID },
      b: { id: 'b', name: 'Meadow 1', kind: 'meadow', boundary, seed: 1, ground: 'none', levelId: LEVEL_0_ID },
    };
    const { res, recs } = run(m);
    const e = res.elements.a;
    expect(e?.ifcClass).toBe('IFCGEOGRAPHICELEMENT');
    expect(argsOf(recs, e.entity)[2]).toBe("'Lawn 1'");
    expect(Math.max(...points(recs, e.entity).map((p) => p[0]))).toBeCloseTo(4000);
    expect(res.elements.b).toBeUndefined();
    expect(JSON.stringify(res.leftOut ?? res)).toContain('planting area');
  });
});

describe('railings', () => {
  it('write an IfcRailing with their 3D body, on their storey', () => {
    const m = emptyModel();
    const id = createRailing(m, { path: [[0, 0], [3000, 0]], levelId: LEVEL_0_ID, name: 'Balustrade' });
    const { res, recs } = run(m);
    const e = res.elements[id];
    expect(e?.ifcClass).toBe('IFCRAILING');
    expect(e.storeyLevelId).toBe(LEVEL_0_ID);
    const a = argsOf(recs, e.entity);
    // IfcRailing: 8 element attributes + PredefinedType (IfcRailingTypeEnum).
    expect(a).toHaveLength(9);
    expect(a[8]).toBe('.BALUSTRADE.');
    expect(Math.max(...points(recs, e.entity).map((p) => p[2]))).toBeCloseTo(m.railings![id].height, 1);
    expect([...recs.values()].some((r) => r.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' && refs(r.body).includes(e.entity))).toBe(true);
  });

  it('a stair railing is a guardrail, follows its host storey, and glass takes its own colour', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'First', elevation: 3000 };
    const stairId = createStair(m, { position: [0, 0], rotation: 0, width: 1000, going: 250, risers: 15, levelId: 'up' });
    m.materials.frame = { id: 'frame', name: 'Steel', color: '#202020', roughness: 1, metalness: 0 };
    m.materials.glass = { id: 'glass', name: 'Glass', color: '#aaccee', roughness: 1, metalness: 0, opacity: 0.4 } as SceneModel['materials'][string];
    const id = createRailing(m, { path: [[0, 0], [3000, 0]], type: 'glass', host: { kind: 'stair', stairId, side: 'left' }, materialId: 'frame', panelMaterialId: 'glass' });
    const { res, recs } = run(m);
    const e = res.elements[id];
    expect(argsOf(recs, e.entity)[8]).toBe('.GUARDRAIL.');
    expect(e.storeyLevelId).toBe('up');
    const styles = new Map<number, string>();
    for (const r of recs.values())
      if (r.type === 'IFCSTYLEDITEM') {
        const [item, style] = refs(r.body);
        styles.set(item, recs.get(style)!.body.split(',')[0]);
      }
    expect(items(recs, e.entity).map((i) => styles.get(i)).sort()).toEqual(["'Glass'", "'Steel'"]);
  });

  it('carry their renovation status', () => {
    const m = emptyModel();
    const id = createRailing(m, { path: [[0, 0], [3000, 0]] });
    m.railings![id].renovation = 'demolition';
    const { res } = run(m);
    expect(res.text).toContain("'Pset_RailingCommon'");
    expect(res.text).toContain("IFCLABEL('DEMOLISH')");
  });
});

describe('wall tops', () => {
  const gable = () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m, LEVEL_0_ID);
    const trimmed = trimWallsToRoof(m, roofId);
    const wall = trimmed.find((id) => top(buildWallMesh(m, id)!.positions) > 3000)!;
    return { m, roofId, trimmed, wall };
  };

  it('a wall trimmed to a roof has the gable top of its 3D body', () => {
    const { m, wall, trimmed } = gable();
    const { res, recs } = run(m);
    const want = top(buildWallMesh(m, wall)!.positions);
    expect(Math.max(...points(recs, res.elements[wall].entity).map((p) => p[2]))).toBeCloseTo(want, 1);
    for (const id of trimmed) expect(res.elements[id].ifcClass).toBe('IFCWALL');
  });

  it('keeps the trimmed wall whole under its openings: the voids cut it', () => {
    const { m, wall } = gable();
    createOpening(m, { wallId: wall, segIndex: 0, distance: 2000, width: 1200, kind: 'window', sillHeight: 900, headHeight: 2100 });
    const { res, recs } = run(m);
    const whole = buildWallMesh(m, wall, { openings: false })!;
    expect(points(recs, res.elements[wall].entity)).toHaveLength(whole.positions.length / 3);
    expect([...recs.values()].filter((r) => r.type === 'IFCRELVOIDSELEMENT')).toHaveLength(1);
  });

  it('a wall meeting a shorter one at a corner takes the join only as high as the shorter wall', () => {
    const m = emptyModel();
    const tall = createWall(m, [[0, 0], [6000, 0]], 'Tall', { thickness: 200, levelId: LEVEL_0_ID });
    const low = createWall(m, [[6000, 0], [6000, 4000]], 'Low', { thickness: 200, levelId: LEVEL_0_ID });
    m.walls[tall].height = 2700;
    m.walls[low].height = 900;
    const { res, recs } = run(m);
    const depths = (id: Id) => items(recs, res.elements[id].entity).map((i) => Number(argsOf(recs, i)[3]));
    expect(depths(tall)).toEqual([900, 1800]);
    expect(depths(low)).toEqual([900]);
  });

  it('an untrimmed wall and a dormant link stay a swept solid at the wall height', () => {
    const { m, wall } = gable();
    delete m.walls[wall].topRoofId;
    const a = run(m);
    expect(items(a.recs, a.res.elements[wall].entity).map((i) => a.recs.get(i)!.type)).toEqual(['IFCEXTRUDEDAREASOLID']);
    m.walls[wall].topRoofId = 'gone';
    const b = run(m);
    expect(items(b.recs, b.res.elements[wall].entity).map((i) => b.recs.get(i)!.type)).toEqual(['IFCEXTRUDEDAREASOLID']);
  });
});

describe('building parts', () => {
  const model = (): { m: SceneModel; ceiling: Id; ramp: Id; strip: Id; pad: Id } => {
    const m = emptyModel();
    const wall = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200, levelId: LEVEL_0_ID });
    createStructuralMember(m, { kind: 'column', position: [3000, 3000], levelId: LEVEL_0_ID });
    syncFootings(m, LEVEL_0_ID);
    const footing = (host: 'wall' | 'column'): Id => Object.values(m.extrusions).find((e) => e.footing?.host === host)!.id;
    const ceiling = createCeiling(m, { outline: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]] })!;
    const ramp = createRamp(m, { outline: [[8000, 0], [9200, 0], [9200, 6000], [8000, 6000]], dir: [0, 1], from: -400, to: 0 })!;
    expect(wall).toBeTruthy();
    return { m, ceiling, ramp, strip: footing('wall'), pad: footing('column') };
  };

  it('are IfcFooting, IfcCovering and IfcRamp with their IFC4 type', () => {
    const { m, ceiling, ramp, strip, pad } = model();
    const { res, recs } = run(m);
    const got = (id: Id): [string, number, string] => {
      const a = argsOf(recs, res.elements[id].entity);
      return [res.elements[id].ifcClass, a.length, a[8]];
    };
    // Each: 8 element attributes + PredefinedType.
    expect(got(strip)).toEqual(['IFCFOOTING', 9, '.STRIP_FOOTING.']);
    expect(got(pad)).toEqual(['IFCFOOTING', 9, '.PAD_FOOTING.']);
    expect(got(ceiling)).toEqual(['IFCCOVERING', 9, '.CEILING.']);
    expect(got(ramp)).toEqual(['IFCRAMP', 9, '.STRAIGHT_RUN_RAMP.']);
  });

  it('a ramp keeps its slope', () => {
    const { m, ramp } = model();
    const { res, recs } = run(m);
    const z = points(recs, res.elements[ramp].entity).map((p) => p[2]);
    const p = buildExtrusionMesh(m, m.extrusions[ramp])!.positions;
    expect(Math.max(...z)).toBeCloseTo(top(p), 1);
    expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(400);
  });

  it('carry their renovation status in their own common property set', () => {
    const { m, ceiling, ramp, strip } = model();
    for (const id of [ceiling, ramp, strip]) m.extrusions[id].renovation = 'proposed';
    const { res } = run(m);
    for (const p of ['Pset_FootingCommon', 'Pset_CoveringCommon', 'Pset_RampCommon']) expect(res.text).toContain(`'${p}'`);
  });
});

describe('nothing is left out silently', () => {
  /** The elements whose bodies the 3D view and the sections draw. */
  const owners = (m: SceneModel): Set<string> => {
    const out = new Set<string>();
    for (const j of gatherSectionJobs(m)) {
      const [a, b] = j.solidId.split('/');
      const second = b?.split('#')[0];
      out.add(second && m.openings?.[second] ? second : a.split('#')[0]);
    }
    return out;
  };

  it('every solid of the demo models is an element of the file', () => {
    const m = emptyModel();
    insertPartsDemo(m);
    insertRailingsDemo(m);
    insertRoofDemo(m, LEVEL_0_ID);
    insertEnvelopeDemo(m);
    const { res } = run(m);
    const all = owners(m);
    expect(all.size).toBeGreaterThan(20);
    expect([...all].filter((id) => !res.elements[id])).toEqual([]);
  });

  it('names wall layers and the planning envelope, which the file does not hold', () => {
    const plain = emptyModel();
    createWall(plain, [[0, 0], [6000, 0]], 'W', { levelId: LEVEL_0_ID });
    expect(run(plain).res.leftOut).toEqual([]);
    expect(ifcLeftOutNotice([])).toBeNull();
    const m = emptyModel();
    insertWallTypesDemo(m);
    insertEnvelopeDemo(m);
    const { leftOut } = run(m).res;
    expect(leftOut).toEqual(['wall layers', 'planning envelope']);
    expect(ifcLeftOutNotice(leftOut)).toBe('IFC exported without: wall layers, planning envelope');
  });

  it('names a solid the writer has no entity for', () => {
    const m = emptyModel();
    insertSweepOffsetDemo(m);
    expect(run(m).res.leftOut).toEqual([]);
    // A sweep grouped into an object: the sections draw it, the object's body does not hold it.
    createGroup(m, [Object.keys(m.sweeps)[0]], 'Handrail');
    expect(run(m).res.leftOut).toEqual(['sweeps']);
  });
});
