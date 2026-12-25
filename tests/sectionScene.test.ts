/**
 * Sections stages 2-3 — the section scene: mesh∩plane cut slicing (loops for
 * watertight solids, chains for open surfaces, hole classification), the
 * right-reading drawing frame (flipping the viewing side mirrors the
 * drawing), beyond-body slab clipping (half-space + depth clipping), and
 * world placement (group transforms baked, level Z honoured, hidden layers
 * out). The HLR pass itself (feeding beyond bodies to the vendored engine)
 * is covered separately in tests/sectionHlr.test.ts.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  meshSectionCut,
  classifyCutLoops,
  clipMeshToSectionSlab,
  loopArea,
  sectionPlaneOf,
  buildSectionScene,
  buildExtrusionMesh,
  type SceneModel,
  type SectionLine,
  type SectionPlane,
  type Id,
  type MeshData,
} from '../src/core/index';

/** A box extrusion `w×d×h` at plan offset (x, y); returns its id. */
const box = (
  m: SceneModel,
  x: number,
  y: number,
  w: number,
  d: number,
  h: number,
  opts: { layerId?: Id; materialId?: Id } = {},
): Id => {
  const profileId = createPolygonProfile(m, [[x, y], [x + w, y], [x + w, y + d], [x, y + d]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId,
    name: 'S',
    type: 'extrudeRegion',
    outerProfileId: profileId,
    holeProfileIds: [],
    height: h,
    ...opts,
  };
  return exId;
};

/** A west→east section line at `y`, viewing side per `side`. */
const lineAt = (y: number, side: 1 | -1 = 1, depth?: number): SectionLine => ({
  id: 'sl',
  name: 'S-01',
  a: [0, y],
  b: [10000, y],
  side,
  viewId: 'v',
  ...(depth ? { depth } : {}),
});

const bboxOfLoop = (loop: [number, number][]) => {
  let hMin = Infinity, hMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const [h, v] of loop) {
    hMin = Math.min(hMin, h); hMax = Math.max(hMax, h);
    vMin = Math.min(vMin, v); vMax = Math.max(vMax, v);
  }
  return { hMin, hMax, vMin, vMax };
};

describe('meshSectionCut', () => {
  const plane: SectionPlane = { origin: [0, 1500], h: [1, 0], n: [0, 1] };

  it('slices a box into one closed rectangular loop', () => {
    const m = emptyModel();
    const exId = box(m, 0, 0, 4000, 3000, 2500);
    const mesh = buildExtrusionMesh(m, m.extrusions[exId])!;
    const cut = meshSectionCut(mesh, plane);
    expect(cut.chains).toHaveLength(0);
    expect(cut.loops).toHaveLength(1);
    const b = bboxOfLoop(cut.loops[0]);
    expect(b.hMin).toBeCloseTo(0, 3);
    expect(b.hMax).toBeCloseTo(4000, 3);
    expect(b.vMin).toBeCloseTo(0, 3);
    expect(b.vMax).toBeCloseTo(2500, 3);
    // Loop area = the cut face: 4000 × 2500.
    expect(Math.abs(loopArea(cut.loops[0]))).toBeCloseTo(4000 * 2500, 0);
  });

  it('misses a box the plane never crosses', () => {
    const m = emptyModel();
    const exId = box(m, 0, 5000, 1000, 1000, 1000); // north of y=1500
    const mesh = buildExtrusionMesh(m, m.extrusions[exId])!;
    const cut = meshSectionCut(mesh, plane);
    expect(cut.loops).toHaveLength(0);
    expect(cut.chains).toHaveLength(0);
  });

  it('a full-height void SPLITS the cut into two regions (no false holes)', () => {
    const m = emptyModel();
    const exId = box(m, 0, 0, 4000, 3000, 2500);
    // Extrusion holes are full-height prisms: sectioning through one yields
    // two disjoint solid areas (left + right of the void), not outer + hole.
    const holeId = createPolygonProfile(m, [[1500, 500], [2500, 500], [2500, 2500], [1500, 2500]], 'H');
    m.extrusions[exId].holeProfileIds = [holeId];
    const mesh = buildExtrusionMesh(m, m.extrusions[exId])!;
    const cut = meshSectionCut(mesh, plane);
    expect(cut.loops).toHaveLength(2);
    const regions = classifyCutLoops(cut.loops);
    expect(regions).toHaveLength(2);
    expect(regions.every((r) => r.holes.length === 0)).toBe(true);
    const spans = regions.map((r) => bboxOfLoop(r.outer)).sort((a, b) => a.hMin - b.hMin);
    expect(spans[0].hMin).toBeCloseTo(0, 3);
    expect(spans[0].hMax).toBeCloseTo(1500, 3);
    expect(spans[1].hMin).toBeCloseTo(2500, 3);
    expect(spans[1].hMax).toBeCloseTo(4000, 3);
  });

  it('classifyCutLoops nests a contained loop as a hole of its container', () => {
    const outer: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const inner: [number, number][] = [[2, 2], [8, 2], [8, 8], [2, 8]];
    const island: [number, number][] = [[4, 4], [6, 4], [6, 6], [4, 6]]; // solid inside the void
    const regions = classifyCutLoops([inner, outer, island]);
    expect(regions).toHaveLength(2); // outer (with hole) + the island
    const withHole = regions.find((r) => r.holes.length === 1)!;
    expect(withHole).toBeDefined();
    expect(bboxOfLoop(withHole.outer).hMax).toBe(10);
    expect(bboxOfLoop(withHole.holes[0]).hMax).toBe(8);
    const islandRegion = regions.find((r) => r.holes.length === 0)!;
    expect(bboxOfLoop(islandRegion.outer).hMax).toBe(6);
  });

  it('an open surface cuts to a chain, not a loop', () => {
    // A single quad ramp (two triangles), z rising with y — crossed at y=1500.
    const mesh: MeshData = {
      positions: new Float32Array([
        0, 0, 0, 3000, 0, 0, 3000, 3000, 1000, 0, 3000, 1000,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const cut = meshSectionCut(mesh, plane);
    expect(cut.loops).toHaveLength(0);
    expect(cut.chains).toHaveLength(1);
    const b = bboxOfLoop(cut.chains[0]);
    expect(b.hMin).toBeCloseTo(0, 3);
    expect(b.hMax).toBeCloseTo(3000, 3);
    expect(b.vMin).toBeCloseTo(500, 3); // ramp height at mid-depth
    expect(b.vMax).toBeCloseTo(500, 3);
  });
});

describe('clipMeshToSectionSlab', () => {
  it('clips a straddling box exactly at the plane, keeping the front half', () => {
    const m = emptyModel();
    const exId = box(m, 0, 0, 1000, 3000, 1000); // y 0..3000, plane at y=1500
    const mesh = buildExtrusionMesh(m, m.extrusions[exId])!;
    const body = clipMeshToSectionSlab(mesh, { origin: [0, 1500], h: [1, 0], n: [0, 1] })!;
    expect(body).not.toBeNull();
    let wMin = Infinity, wMax = -Infinity;
    for (let i = 2; i < body.positions.length; i += 3) {
      wMin = Math.min(wMin, body.positions[i]);
      wMax = Math.max(wMax, body.positions[i]);
    }
    expect(wMin).toBeCloseTo(0, 3); // sliced open exactly at the cut plane
    expect(wMax).toBeCloseTo(1500, 3); // back face of the box
    // Fully-behind mesh clips away entirely.
    const behind = clipMeshToSectionSlab(mesh, { origin: [0, 5000], h: [1, 0], n: [0, 1] });
    expect(behind).toBeNull();
  });
});

describe('section frame (right-reading)', () => {
  it('side −1 mirrors the horizontal axis so the drawing reads from the viewer', () => {
    const p1 = sectionPlaneOf(lineAt(1500, 1))!;
    const p2 = sectionPlaneOf(lineAt(1500, -1))!;
    expect(p1.h).toEqual([1, 0]); // viewer looks +y, right hand +x
    expect(p1.n).toEqual([-0, 1]);
    expect(p2.h).toEqual([-1, -0]); // viewer looks −y, right hand −x
    expect(p2.n).toEqual([0, -1]);
  });
});

describe('buildSectionScene', () => {
  it('cuts crossing solids, skips hidden layers, colours by material', () => {
    const m = emptyModel();
    m.materials['mat-red'] = { id: 'mat-red', name: 'Red', color: '#ff0000', roughness: 1, metalness: 0 };
    m.layers['off'] = { id: 'off', name: 'Off' };
    box(m, 0, 0, 4000, 3000, 2500, { materialId: 'mat-red' });
    box(m, 5000, 0, 1000, 3000, 1000, { layerId: 'off' }); // hidden below
    const scene = buildSectionScene(m, lineAt(1500), { off: true });
    expect(scene.cuts).toHaveLength(1);
    expect(scene.cuts[0].color).toBe('#ff0000');
    expect(scene.bounds).not.toBeNull();
  });

  it('gathers only geometry in front of the plane, up to depth, as beyond bodies', () => {
    const m = emptyModel();
    box(m, 0, 3000, 1000, 1000, 1000); // in front (y 3000..4000), not crossed
    box(m, 5000, -2000, 1000, 1000, 1000); // behind the viewer — clipped out
    const noDepth = buildSectionScene(m, lineAt(1500));
    expect(noDepth.cuts).toHaveLength(0);
    // The opaque body is the front box only — clipped to w ≥ 0, h inside
    // the front box's extent [0, 1000].
    expect(noDepth.bodies).toHaveLength(1);
    const pos = noDepth.bodies[0].body.positions;
    for (let i = 0; i < pos.length; i += 3) {
      expect(pos[i]).toBeGreaterThanOrEqual(-1);
      expect(pos[i]).toBeLessThanOrEqual(1001);
      expect(pos[i + 2]).toBeGreaterThanOrEqual(-1e-3);
    }
    // A 1000mm depth ends before the front box (starts 1500mm out) — empty.
    const shallow = buildSectionScene(m, lineAt(1500, 1, 1000));
    expect(shallow.bodies).toHaveLength(0);
  });

  it('flipping the side swaps which geometry is beyond and mirrors h', () => {
    const m = emptyModel();
    box(m, 2000, 3000, 1000, 1000, 1000); // north of the line
    const north = buildSectionScene(m, lineAt(1500, 1));
    const south = buildSectionScene(m, lineAt(1500, -1));
    expect(north.bodies.length).toBeGreaterThan(0);
    expect(south.bodies).toHaveLength(0); // viewer looks south — box is behind
    // Mirrored h: the box (x 2000..3000) reads negative when looking south…
    const flipped = buildSectionScene(m, { ...lineAt(1500, -1), a: [0, 4500], b: [10000, 4500] });
    // …from a line north of the box, looking south: h = −x.
    expect(flipped.bodies.length).toBeGreaterThan(0);
    let hMin = Infinity, hMax = -Infinity;
    for (const { body } of flipped.bodies) {
      for (let i = 0; i < body.positions.length; i += 3) {
        hMin = Math.min(hMin, body.positions[i]);
        hMax = Math.max(hMax, body.positions[i]);
      }
    }
    expect(hMin).toBeCloseTo(-3000, 0);
    expect(hMax).toBeCloseTo(-2000, 0);
  });

  it('bakes a group instance transform into member cuts', () => {
    const m = emptyModel();
    const exId = box(m, 0, 0, 1000, 1000, 1000);
    const defId = makeId('def');
    m.componentDefs[defId] = { id: defId, name: 'D', memberIds: [exId] };
    const gId = makeId('group');
    m.groups[gId] = { id: gId, name: 'G', defId, transform: { position: [4000, 1000], rotation: 0 } };
    // Members render inside the transform: the box effectively sits at
    // x 4000..5000, y 1000..2000 — crossed by the y=1500 line.
    const scene = buildSectionScene(m, lineAt(1500));
    const memberCut = scene.cuts.find((c) => c.solidId.startsWith(gId));
    expect(memberCut).toBeDefined();
    const b = bboxOfLoop(memberCut!.regions[0].outer);
    expect(b.hMin).toBeCloseTo(4000, 3);
    expect(b.hMax).toBeCloseTo(5000, 3);
  });

  it('level elevation carries into the cut’s vertical placement', () => {
    const m = emptyModel();
    const lvl = makeId('level');
    m.levels[lvl] = { id: lvl, name: 'L1', elevation: 3000 };
    const exId = box(m, 0, 0, 2000, 3000, 1000);
    m.extrusions[exId].levelId = lvl;
    const scene = buildSectionScene(m, lineAt(1500));
    const b = bboxOfLoop(scene.cuts[0].regions[0].outer);
    expect(b.vMin).toBeCloseTo(3000, 3);
    expect(b.vMax).toBeCloseTo(4000, 3);
  });
});
