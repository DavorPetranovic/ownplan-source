/**
 * IFC export (gap G29, src/core/export/ifc.ts). A small STEP tokenizer parses
 * the output back so the tests check the file as a reader would: every record
 * is well formed, every #reference resolves, each element kind is written with
 * its IFC class, storey containment follows the levels, and GUIDs are stable.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  deserializeProject,
  sampleModel,
  emptyModel,
  createWall,
  createPolygonProfile,
  createGroup,
  createRoof,
  createRoom,
  createStructuralMember,
  createOpening,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { insertSlabDemo } from '../src/core/slabDemo';
import { exportIfc, exportIfcModel, ifcGuid, stepReal, stepString } from '../src/core/export/ifc';

// ── A minimal ISO 10303-21 reader ──────────────────────────────────────────

type StepValue = string | number | null | StepValue[] | { ref: number } | { enum: string } | { str: string } | { typed: string; args: StepValue[] };

interface StepEntity {
  id: number;
  type: string;
  args: StepValue[];
}

const parseArgs = (s: string, at: { i: number }): StepValue[] => {
  const out: StepValue[] = [];
  if (s[at.i] !== '(') throw new Error(`expected ( at ${at.i}`);
  at.i++;
  const skip = (): void => {
    while (s[at.i] === ' ') at.i++;
  };
  skip();
  if (s[at.i] === ')') {
    at.i++;
    return out;
  }
  for (;;) {
    skip();
    out.push(parseValue(s, at));
    skip();
    if (s[at.i] === ',') {
      at.i++;
      continue;
    }
    if (s[at.i] === ')') {
      at.i++;
      return out;
    }
    throw new Error(`unexpected ${s[at.i]} at ${at.i} in ${s}`);
  }
};

const parseValue = (s: string, at: { i: number }): StepValue => {
  const c = s[at.i];
  if (c === '$' || c === '*') {
    at.i++;
    return null;
  }
  if (c === '(') return parseArgs(s, at);
  if (c === "'") {
    let v = '';
    at.i++;
    for (;;) {
      if (at.i >= s.length) throw new Error('unterminated string');
      if (s[at.i] === "'") {
        if (s[at.i + 1] === "'") {
          v += "'";
          at.i += 2;
          continue;
        }
        at.i++;
        return { str: v };
      }
      v += s[at.i++];
    }
  }
  if (c === '#') {
    const m = /^#(\d+)/.exec(s.slice(at.i))!;
    at.i += m[0].length;
    return { ref: Number(m[1]) };
  }
  if (c === '.') {
    const m = /^\.([A-Z0-9_]+)\./.exec(s.slice(at.i));
    if (!m) throw new Error(`bad enum at ${at.i}`);
    at.i += m[0].length;
    return { enum: m[1] };
  }
  const num = /^-?\d+(\.\d*)?(E[+-]?\d+)?/.exec(s.slice(at.i));
  if (num) {
    at.i += num[0].length;
    return Number(num[0]);
  }
  const typed = /^([A-Z0-9_]+)\(/.exec(s.slice(at.i));
  if (typed) {
    at.i += typed[1].length;
    return { typed: typed[1], args: parseArgs(s, at) };
  }
  throw new Error(`bad value at ${at.i}: ${s.slice(at.i, at.i + 20)}`);
};

interface StepFile {
  schema: string;
  entities: Map<number, StepEntity>;
}

const parseStep = (text: string): StepFile => {
  const lines = text.split('\n');
  expect(lines[0]).toBe('ISO-10303-21;');
  expect(text.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);
  const schema = /FILE_SCHEMA\(\('([A-Z0-9]+)'\)\);/.exec(text)?.[1] ?? '';
  const dataAt = lines.indexOf('DATA;');
  expect(dataAt).toBeGreaterThan(0);
  const entities = new Map<number, StepEntity>();
  for (const line of lines.slice(dataAt + 1)) {
    if (line === 'ENDSEC;') break;
    const m = /^#(\d+)=([A-Z0-9_]+)(\(.*\));$/.exec(line);
    if (!m) throw new Error(`bad record: ${line.slice(0, 80)}`);
    const at = { i: 0 };
    const args = parseArgs(m[3], at);
    expect(at.i).toBe(m[3].length);
    const id = Number(m[1]);
    expect(entities.has(id)).toBe(false);
    entities.set(id, { id, type: m[2], args });
  }
  return { schema, entities };
};

const refsIn = (v: StepValue, out: number[] = []): number[] => {
  if (v && typeof v === 'object') {
    if (Array.isArray(v)) v.forEach((x) => refsIn(x, out));
    else if ('ref' in v) out.push(v.ref);
    else if ('typed' in v) v.args.forEach((x) => refsIn(x, out));
  }
  return out;
};

const ofType = (f: StepFile, type: string): StepEntity[] => [...f.entities.values()].filter((e) => e.type === type);
const str = (v: StepValue): string => (v && typeof v === 'object' && 'str' in v ? v.str : '');
const refList = (v: StepValue): number[] => (Array.isArray(v) ? v.map((x) => (x as { ref: number }).ref) : []);
const refOf = (v: StepValue): number => (v as { ref: number }).ref;

// ── A model with every exported element kind ────────────────────────────────

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

const buildModel = (): { m: SceneModel; ids: Record<string, Id> } => {
  const m = emptyModel();
  // Slabs (typed, layered), a stair and a first floor at 3000.
  const slab = insertSlabDemo(m);
  const upper = Object.values(m.levels).find((l) => l.elevation === 3000)!;
  const wall = createWall(m, [[0, 0], [6000, 0]], 'South wall', { levelId: LEVEL_0_ID, thickness: 200 });
  const upperWall = createWall(m, [[0, 6000], [6000, 6000]], 'Upper wall', { levelId: upper.id, thickness: 200 });
  const door = createOpening(m, { wallId: wall, segIndex: 0, distance: 500, width: 900, kind: 'door', headHeight: 2100 });
  const window = createOpening(m, { wallId: wall, segIndex: 0, distance: 3000, width: 1200, kind: 'window', sillHeight: 900, headHeight: 2100 });
  const roof = createRoof(m, { footprint: rect(0, 0, 6000, 6000), levelId: upper.id, baseOffset: 2700 });
  const room = createRoom(m, { boundary: rect(200, 200, 5800, 5800), name: 'Living', number: 'G.01', levelId: LEVEL_0_ID });
  const column = createStructuralMember(m, { kind: 'column', position: [1000, 1000], levelId: LEVEL_0_ID });
  const beam = createStructuralMember(m, { kind: 'beam', start: [0, 3000], end: [6000, 3000], startZ: 2700, endZ: 2700, levelId: LEVEL_0_ID });
  // A free solid (proxy) and a plain group around another solid.
  const solid = (name: string, pts: [number, number][]): Id => {
    const id = `ex-${name}`;
    m.extrusions[id] = { id, name, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, pts, name), holeProfileIds: [], height: 800, levelId: LEVEL_0_ID };
    return id;
  };
  const proxy = solid('plinth', rect(8000, 0, 9000, 1000));
  const member = solid('bench', rect(10000, 0, 11000, 500));
  const group = createGroup(m, [member], 'Bench group');
  return {
    m,
    ids: { wall, upperWall, door: door!, window: window!, roof, room, column, beam, proxy, group, groundSlab: slab.groundId, floorSlab: slab.floorId, stair: slab.stairId, upper: upper.id },
  };
};

const T = new Date('2026-11-21T00:00:00Z');

describe('IFC export: STEP primitives', () => {
  it('writes reals with a decimal point and escapes strings', () => {
    expect(stepReal(3)).toBe('3.');
    expect(stepReal(-0)).toBe('0.');
    expect(stepReal(0.25)).toBe('0.25');
    expect(stepReal(1e21)).toBe('1.E+21');
    expect(stepString("O'Brien")).toBe("'O''Brien'");
    expect(stepString('a\\b')).toBe("'a\\\\b'");
    expect(stepString('m²')).toBe("'m\\X2\\00B2\\X0\\'");
  });

  it('makes 22-character GUIDs in the IFC alphabet, stable per key', () => {
    const g = ifcGuid('wall-1');
    expect(g).toMatch(/^[0-3][0-9A-Za-z_$]{21}$/);
    expect(ifcGuid('wall-1')).toBe(g);
    expect(ifcGuid('wall-2')).not.toBe(g);
  });
});

describe('IFC export: the file', () => {
  const { m, ids } = buildModel();
  const res = exportIfcModel(m, { timestamp: T, projectName: 'Test house' });
  const f = parseStep(res.text);

  it('parses as IFC4 and every reference resolves', () => {
    expect(f.schema).toBe('IFC4');
    expect(f.entities.size).toBeGreaterThan(100);
    for (const e of f.entities.values()) for (const r of refsIn(e.args)) expect(f.entities.has(r), `${e.type} #${e.id} -> #${r}`).toBe(true);
  });

  it('writes the spatial structure with one storey per level at its elevation', () => {
    expect(ofType(f, 'IFCPROJECT')).toHaveLength(1);
    expect(ofType(f, 'IFCSITE')).toHaveLength(1);
    expect(ofType(f, 'IFCBUILDING')).toHaveLength(1);
    const storeys = ofType(f, 'IFCBUILDINGSTOREY');
    expect(storeys.map((s) => [str(s.args[2]), s.args[9]]).sort()).toEqual(
      Object.values(m.levels)
        .map((l) => [l.name, l.elevation])
        .sort(),
    );
    const units = ofType(f, 'IFCSIUNIT').map((u) => u.args.map((a) => (a && typeof a === 'object' && 'enum' in a ? a.enum : a)));
    expect(units).toContainEqual([null, 'LENGTHUNIT', 'MILLI', 'METRE']);
  });

  it('writes each element kind with its IFC class', () => {
    const cls = (id: Id): string => res.elements[id]?.ifcClass;
    expect(cls(ids.wall)).toBe('IFCWALL');
    expect(cls(ids.door)).toBe('IFCDOOR');
    expect(cls(ids.window)).toBe('IFCWINDOW');
    expect(cls(ids.groundSlab)).toBe('IFCSLAB');
    expect(cls(ids.floorSlab)).toBe('IFCSLAB');
    expect(cls(ids.roof)).toBe('IFCROOF');
    expect(cls(ids.stair)).toBe('IFCSTAIR');
    expect(cls(ids.column)).toBe('IFCCOLUMN');
    expect(cls(ids.beam)).toBe('IFCBEAM');
    expect(cls(ids.room)).toBe('IFCSPACE');
    expect(cls(ids.proxy)).toBe('IFCBUILDINGELEMENTPROXY');
    expect(cls(ids.group)).toBe('IFCBUILDINGELEMENTPROXY');
    for (const [id, { ifcClass, entity }] of Object.entries(res.elements)) {
      expect(f.entities.get(entity)?.type).toBe(ifcClass);
      // The element id is the Tag (IfcSpace: LongName is the name instead).
      if (ifcClass !== 'IFCSPACE') expect(str(f.entities.get(entity)!.args[7])).toBe(id);
    }
  });

  it('gives every product a body: walls and slabs extruded, stairs tessellated, members along a profile', () => {
    const solidKind = (entityId: number): string[] => {
      const shape = f.entities.get(refOf(f.entities.get(entityId)!.args[6]))!;
      return refList(shape.args[2]).map((r) => str(f.entities.get(r)!.args[2]));
    };
    expect(solidKind(res.elements[ids.wall].entity)).toEqual(['SweptSolid']);
    expect(solidKind(res.elements[ids.groundSlab].entity)).toEqual(['SweptSolid']);
    expect(solidKind(res.elements[ids.stair].entity)).toEqual(['Tessellation']);
    expect(solidKind(res.elements[ids.column].entity)).toEqual(['SweptSolid']);
    expect(solidKind(res.elements[ids.beam].entity)).toEqual(['SweptSolid']);
    for (const fs of ofType(f, 'IFCTRIANGULATEDFACESET')) {
      const n = (f.entities.get(refOf(fs.args[0]))!.args[0] as StepValue[]).length;
      for (const tri of fs.args[3] as number[][]) for (const i of tri) expect(i >= 1 && i <= n).toBe(true);
    }
  });

  it('voids the wall with an opening per door and window, filled by the door or window with its size', () => {
    const voids = ofType(f, 'IFCRELVOIDSELEMENT');
    const fills = ofType(f, 'IFCRELFILLSELEMENT');
    expect(voids).toHaveLength(2);
    expect(fills).toHaveLength(2);
    for (const v of voids) {
      expect(refOf(v.args[4])).toBe(res.elements[ids.wall].entity);
      expect(f.entities.get(refOf(v.args[5]))!.type).toBe('IFCOPENINGELEMENT');
    }
    const filled = fills.map((x) => refOf(x.args[5]));
    expect(filled.sort()).toEqual([res.elements[ids.door].entity, res.elements[ids.window].entity].sort());
    const door = f.entities.get(res.elements[ids.door].entity)!;
    expect(door.args[8]).toBe(2100);
    expect(door.args[9]).toBe(900);
    const win = f.entities.get(res.elements[ids.window].entity)!;
    expect(win.args[8]).toBe(1200);
    expect(win.args[9]).toBe(1200);
  });

  it('contains each element in its own storey and aggregates roof parts and spaces', () => {
    const storeyOfEntity = new Map<number, string>();
    for (const s of ofType(f, 'IFCBUILDINGSTOREY')) storeyOfEntity.set(s.id, str(s.args[2]));
    const containedIn = new Map<number, string>();
    for (const rel of ofType(f, 'IFCRELCONTAINEDINSPATIALSTRUCTURE')) {
      const where = storeyOfEntity.get(refOf(rel.args[5]));
      for (const el of refList(rel.args[4])) {
        expect(containedIn.has(el)).toBe(false);
        if (where) containedIn.set(el, where);
      }
    }
    const nameOf = (levelId: Id): string => m.levels[levelId].name;
    expect(containedIn.get(res.elements[ids.wall].entity)).toBe(nameOf(LEVEL_0_ID));
    expect(containedIn.get(res.elements[ids.upperWall].entity)).toBe(nameOf(ids.upper));
    expect(containedIn.get(res.elements[ids.roof].entity)).toBe(nameOf(ids.upper));
    expect(containedIn.get(res.elements[ids.floorSlab].entity)).toBe(nameOf(ids.upper));
    expect(containedIn.get(res.elements[ids.door].entity)).toBe(nameOf(LEVEL_0_ID));
    // Roof: aggregated slab parts, never contained on their own.
    const roofAgg = ofType(f, 'IFCRELAGGREGATES').find((a) => refOf(a.args[4]) === res.elements[ids.roof].entity)!;
    const parts = refList(roofAgg.args[5]);
    expect(parts.length).toBeGreaterThan(0);
    for (const p of parts) {
      expect(f.entities.get(p)!.type).toBe('IFCSLAB');
      expect(containedIn.has(p)).toBe(false);
    }
    // Spaces decompose their storey.
    const spaceAgg = ofType(f, 'IFCRELAGGREGATES').find((a) => refList(a.args[5]).includes(res.elements[ids.room].entity))!;
    expect(storeyOfEntity.get(refOf(spaceAgg.args[4]))).toBe(nameOf(LEVEL_0_ID));
    const space = f.entities.get(res.elements[ids.room].entity)!;
    expect(str(space.args[2])).toBe('G.01');
    expect(str(space.args[7])).toBe('Living');
  });

  it('writes slab type layers as a material layer set', () => {
    const sets = ofType(f, 'IFCMATERIALLAYERSET');
    expect(sets.length).toBe(Object.keys(m.slabTypes ?? {}).length);
    const names = new Set(ofType(f, 'IFCMATERIALLAYER').map((l) => str(l.args[3])));
    for (const t of Object.values(m.slabTypes ?? {})) for (const l of t.layers) expect(names.has(l.name)).toBe(true);
    const assoc = ofType(f, 'IFCRELASSOCIATESMATERIAL').find((a) => refList(a.args[4]).includes(res.elements[ids.groundSlab].entity))!;
    expect(f.entities.get(refOf(assoc.args[5]))!.type).toBe('IFCMATERIALLAYERSET');
  });

  it('keeps GUIDs stable across exports and unique within one', () => {
    const guids = (text: string): Map<string, string> => {
      const pf = parseStep(text);
      const out = new Map<string, string>();
      for (const e of pf.entities.values()) {
        if (!e.type.startsWith('IFC') || typeof e.args[0] !== 'object' || !e.args[0] || !('str' in e.args[0])) continue;
        const g = e.args[0].str;
        if (!/^[0-3][0-9A-Za-z_$]{21}$/.test(g)) continue;
        const key = `${e.type}:${str(e.args[7] ?? null) || str(e.args[2] ?? null)}`;
        out.set(g, key);
      }
      return out;
    };
    const a = guids(res.text);
    expect(a.size).toBeGreaterThan(20);
    const all = [...parseStep(res.text).entities.values()].map((e) => e.args[0]).filter((v) => v && typeof v === 'object' && 'str' in v && /^[0-3][0-9A-Za-z_$]{21}$/.test(v.str));
    expect(new Set(all.map((v) => (v as { str: string }).str)).size).toBe(all.length);
    // A second export, after an unrelated edit, keeps every element's GUID.
    const m2 = structuredClone(m);
    m2.walls[ids.wall] = { ...m2.walls[ids.wall], name: 'Renamed' };
    createWall(m2, [[0, 9000], [3000, 9000]], 'New wall', { levelId: LEVEL_0_ID });
    const res2 = exportIfcModel(m2, { timestamp: new Date('2027-01-01T00:00:00Z'), projectName: 'Test house' });
    const guidOf = (r: typeof res, id: Id): string => {
      const pf = parseStep(r.text);
      return str(pf.entities.get(r.elements[id].entity)!.args[0]);
    };
    for (const id of Object.keys(res.elements)) expect(guidOf(res2, id)).toBe(guidOf(res, id));
  });

  it('is deterministic for the same model and timestamp', () => {
    expect(exportIfc(m, { timestamp: T, projectName: 'Test house' })).toBe(res.text);
  });
});

describe('IFC export: bundled models', () => {
  it('exports the sample model and every model of the bundled demo as a file whose references resolve', () => {
    const project = deserializeProject(readFileSync(join(__dirname, '..', 'examples', 'demo.json'), 'utf8'))!;
    for (const model of [sampleModel(), ...Object.values(project.models)]) {
      const r = exportIfcModel(model, { timestamp: T });
      const f = parseStep(r.text);
      for (const e of f.entities.values()) for (const x of refsIn(e.args)) expect(f.entities.has(x)).toBe(true);
      expect(ofType(f, 'IFCBUILDINGSTOREY').length).toBe(Object.keys(model.levels).length);
      expect(Object.keys(r.elements).length).toBeGreaterThanOrEqual(Object.keys(model.walls).length);
    }
  });
});
