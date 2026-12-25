/**
 * 3D views on sheets (G22): a 3D view prints its visible edges, seen from the
 * saved camera, through the hidden-line block. A box seen from above a corner
 * shows 9 of its 12 edges in both projections; the 3 edges at the far corner
 * stay hidden. The SVG and the PDF draw the same segments, and the old
 * "not printable" caption is gone.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  sheetToSvg,
  sheetsToPdf,
  view3dFrame,
  view3dImagePoint,
  view3dHlrMeshes,
  projectMeshesToView3d,
  viewNaturalPaperSize,
  view3dDrawing,
  viewScaleOf,
  placedImportedMesh,
  importedOrientedMesh,
  encodeMesh,
  importedContentRev,
  PAPER_SIZES_MM,
  type ImportedModel,
  type SceneModel,
  type Id,
  type View,
  type MeshData,
} from '../src/core/index';
import type { Vec3 } from '../src/core/geometry/vec3';
import { precomputeView3d, resetView3dCache, view3dSegments } from '../src/render/projection/view3dExport';

const MM2PT = 72 / 25.4;
const BOX = { x: 2000, y: 3000, z: 1500 };
const CAMERA = { position: [9000, -7000, 6000] as Vec3, target: [1000, 1500, 750] as Vec3 };

/** One 2000 x 3000 x 1500 box, a 3D view of it, and an A1 sheet showing that view. */
const boxModel = (projection3d?: View['projection3d']): { m: SceneModel; sheetId: Id; viewId: Id } => {
  const m = emptyModel();
  const pid = createPolygonProfile(m, [[0, 0], [BOX.x, 0], [BOX.x, BOX.y], [0, BOX.y]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'Box', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: BOX.z };
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Axo', kind: '3d', scale: 50, camera3d: CAMERA, ...(projection3d ? { projection3d } : {}) };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-901',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 40, y: 80, w: 400, h: 300 } } },
  };
  return { m, sheetId, viewId };
};

/** The box's 12 edges, each with the outward normals of its two faces. */
const boxEdges = (): { a: Vec3; b: Vec3; normals: [Vec3, Vec3] }[] => {
  const X = BOX.x;
  const Y = BOX.y;
  const Z = BOX.z;
  const out: { a: Vec3; b: Vec3; normals: [Vec3, Vec3] }[] = [];
  for (const y of [0, Y]) for (const z of [0, Z]) out.push({ a: [0, y, z], b: [X, y, z], normals: [[0, y ? 1 : -1, 0], [0, 0, z ? 1 : -1]] });
  for (const x of [0, X]) for (const z of [0, Z]) out.push({ a: [x, 0, z], b: [x, Y, z], normals: [[x ? 1 : -1, 0, 0], [0, 0, z ? 1 : -1]] });
  for (const x of [0, X]) for (const y of [0, Y]) out.push({ a: [x, y, 0], b: [x, y, Z], normals: [[x ? 1 : -1, 0, 0], [0, y ? 1 : -1, 0]] });
  return out;
};

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Whether a face with outward normal `n` through point `p` faces the camera. */
const facesCamera = (n: Vec3, p: Vec3, parallel: boolean): boolean => {
  const toEye: Vec3 = parallel
    ? [CAMERA.position[0] - CAMERA.target[0], CAMERA.position[1] - CAMERA.target[1], CAMERA.position[2] - CAMERA.target[2]]
    : [CAMERA.position[0] - p[0], CAMERA.position[1] - p[1], CAMERA.position[2] - p[2]];
  return dot(n, toEye) > 0;
};

/** Length of the printed segments lying along the projected edge a-b. */
const coveredLength = (segs: Float32Array, a: [number, number], b: [number, number]): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = Math.hypot(dx, dy);
  const off = (p: [number, number]) => Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L;
  const along = (p: [number, number]) => ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L;
  let sum = 0;
  for (let i = 0; i + 3 < segs.length; i += 4) {
    const p: [number, number] = [segs[i], segs[i + 1]];
    const q: [number, number] = [segs[i + 2], segs[i + 3]];
    if (off(p) > 1 || off(q) > 1) continue;
    const t0 = along(p);
    const t1 = along(q);
    if (Math.min(t0, t1) < -1 || Math.max(t0, t1) > L + 1) continue;
    sum += Math.abs(t1 - t0);
  }
  return sum;
};

const totalLength = (segs: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i + 3 < segs.length; i += 4) sum += Math.hypot(segs[i + 2] - segs[i], segs[i + 3] - segs[i + 1]);
  return sum;
};

describe.each([
  ['parallel (axonometric)', 'parallel' as const],
  ['perspective', undefined],
])('a box in %s', (_name, projection3d) => {
  it('prints its 9 visible edges and none of the 3 hidden back edges', () => {
    resetView3dCache();
    const { m, viewId } = boxModel(projection3d);
    const view = m.views[viewId];
    const frame = view3dFrame(view);
    const segs = view3dSegments(m, view);
    expect(segs.length).toBeGreaterThan(0);
    let visible = 0;
    let visibleLength = 0;
    for (const e of boxEdges()) {
      const mid: Vec3 = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
      const shown = e.normals.some((n) => facesCamera(n, mid, projection3d === 'parallel'));
      const pa = view3dImagePoint(e.a, frame)!;
      const pb = view3dImagePoint(e.b, frame)!;
      const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
      const covered = coveredLength(segs, [pa[0], pa[1]], [pb[0], pb[1]]);
      if (shown) {
        visible++;
        visibleLength += len;
        expect(covered).toBeGreaterThan(len * 0.99);
      } else {
        expect(covered).toBeLessThan(1);
      }
    }
    expect(visible).toBe(9);
    // Nothing else prints: no triangulation diagonals, no back edges.
    expect(totalLength(segs)).toBeLessThan(visibleLength * 1.01);
  });
});

describe('3D view print', () => {
  it('SVG and PDF draw the same segments, and the placeholder caption is gone', () => {
    const { m, sheetId } = boxModel('parallel');
    const opts = { view3d: precomputeView3d(m, [sheetId]) };
    const svg = sheetToSvg(m, sheetId, undefined, undefined, opts);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, undefined, opts));
    expect(svg).not.toContain('not printable');
    expect(pdf).not.toContain('not printable');
    const num = '(-?[\\d.]+)';
    const svgSegs = [...svg.matchAll(new RegExp(`M${num} ${num}L${num} ${num}`, 'g'))].map((x) => x.slice(1, 5).map(Number));
    const pdfSegs = [...pdf.matchAll(new RegExp(`${num} ${num} m ${num} ${num} l`, 'g'))].map((x) => x.slice(1, 5).map(Number));
    expect(svgSegs.length).toBeGreaterThan(8);
    expect(pdfSegs.length).toBe(svgSegs.length);
    const pageH = PAPER_SIZES_MM.A1.height;
    svgSegs.forEach((s, i) => {
      const p = pdfSegs[i];
      expect(p[0] / MM2PT).toBeCloseTo(s[0], 1);
      expect(p[1] / MM2PT).toBeCloseTo(pageH - s[1], 1);
      expect(p[2] / MM2PT).toBeCloseTo(s[2], 1);
      expect(p[3] / MM2PT).toBeCloseTo(pageH - s[3], 1);
    });
    // The picture sits inside its frame (centred in it).
    for (const s of svgSegs) {
      expect(s[0]).toBeGreaterThan(40);
      expect(s[0]).toBeLessThan(440);
      expect(pageH - s[1]).toBeGreaterThan(80);
      expect(pageH - s[1]).toBeLessThan(380);
    }
  });

  it('caches on content: the same view is one run, a camera change a new one', () => {
    resetView3dCache();
    const { m, viewId } = boxModel();
    const a = view3dSegments(m, m.views[viewId]);
    expect(view3dSegments(m, m.views[viewId])).toBe(a);
    const moved: View = { ...m.views[viewId], camera3d: { ...CAMERA, position: [8000, -9000, 5000] } };
    expect(view3dSegments(m, moved)).not.toBe(a);
  });

  it('a dropped 3D view takes a frame sized to its picture at its scale', () => {
    const { m, viewId } = boxModel('parallel');
    const page = PAPER_SIZES_MM.A1;
    const size = viewNaturalPaperSize(m, m.views[viewId], page);
    expect(size.w).not.toBeCloseTo(page.width * 0.6, 0);
    // About 3.5 m across at 1:50, plus padding.
    expect(size.w).toBeGreaterThan(50);
    expect(size.w).toBeLessThan(120);
  });

  it('perspective clips geometry behind the near plane and keeps every vertex finite', () => {
    const { m, viewId } = boxModel();
    // The camera inside the box: every face crosses the near plane or lies behind it.
    const view: View = { ...m.views[viewId], camera3d: { position: [1000, 1500, 750], target: [1000, 2500, 750] } };
    const meshes = view3dHlrMeshes(m, view);
    expect(meshes.length).toBeGreaterThan(0);
    for (const mesh of meshes) for (const v of mesh.positions) expect(Number.isFinite(v)).toBe(true);
    // A triangle wholly behind the camera is dropped; one straddling the near plane is cut to the front part.
    const frame = view3dFrame(view);
    const tri = (pts: Vec3[]): MeshData => ({ positions: new Float32Array(pts.flat()), indices: new Uint32Array([0, 1, 2]) });
    expect(projectMeshesToView3d([tri([[0, 0, 0], [2000, 0, 0], [1000, 0, 1000]])], frame)).toEqual([]);
    const cut = projectMeshesToView3d([tri([[0, 0, 0], [2000, 3000, 0], [1000, 3000, 1000]])], frame);
    expect(cut).toHaveLength(1);
    expect(cut[0].indices.length).toBeGreaterThanOrEqual(3);
  });

  it('a ground slab running under and behind a perspective camera keeps the subject in the frame', () => {
    const { m, viewId } = boxModel();
    // A 100 x 100 m site slab under the box, reaching past the camera on every side.
    const gid = createPolygonProfile(m, [[-50000, -50000], [50000, -50000], [50000, 50000], [-50000, 50000]], 'Ground');
    const slabId = makeId('extrusion');
    m.extrusions[slabId] = { id: slabId, name: 'Ground', type: 'extrudeRegion', outerProfileId: gid, holeProfileIds: [], height: 100 };
    const page = PAPER_SIZES_MM.A1;
    for (const camera3d of [CAMERA, { position: [1000, -12000, 1600] as Vec3, target: [1000, 1500, 1600] as Vec3 }]) {
      const view: View = { ...m.views[viewId], camera3d };
      const meshes = view3dHlrMeshes(m, view);
      const rect = { w: 300, h: 200 };
      const d = view3dDrawing(m, view, rect, view3dSegments(m, view, meshes), meshes)!;
      const scale = viewScaleOf(view, m);
      const c = view3dImagePoint([BOX.x / 2, BOX.y / 2, BOX.z / 2], view3dFrame(view))!;
      const px = (c[0] - d.origin[0]) / scale;
      const py = (c[1] - d.origin[1]) / scale;
      expect(px).toBeGreaterThan(0);
      expect(px).toBeLessThan(rect.w);
      expect(py).toBeGreaterThan(0);
      expect(py).toBeLessThan(rect.h);
      // The dropped frame is sized from the pane's picture cone, not the blown-up clip points.
      const size = viewNaturalPaperSize(m, view, page);
      expect(size.w).toBeLessThan(page.width * 0.9);
      expect(size.h).toBeLessThan(page.height * 0.9);
    }
  });

  it('a shifted lens prints the picture it shows on screen', () => {
    const { m, viewId } = boxModel();
    // Close to a tall box: the picture is smaller than what stands in it.
    const eye = { position: [1000, -6000, 400] as Vec3, target: [1000, 0, 400] as Vec3 };
    const plain: View = { ...m.views[viewId], camera3d: eye };
    const shifted: View = { ...plain, camera3d: { ...eye, shift: 0.3 } };
    const rect = { w: 100, h: 80 };
    const meshes = view3dHlrMeshes(m, plain);
    const a = view3dDrawing(m, plain, rect, null, meshes)!.origin;
    const b = view3dDrawing(m, shifted, rect, null, meshes)!.origin;
    const height = 2 * view3dFrame(plain).dist * Math.tan(Math.PI / 8);
    expect(b[0]).toBeCloseTo(a[0], 9);
    expect(b[1] - a[1]).toBeCloseTo(0.3 * height, 6);
    // A parallel view has no lens.
    const flat = view3dDrawing(m, { ...shifted, projection3d: 'parallel' }, rect, null, meshes)!.origin;
    expect(flat[1]).toBeCloseTo(a[1], 9);
  });

  it('an imported model in a 3D view prints with its placement', () => {
    const { m, viewId } = boxModel('parallel');
    const cube: number[] = [];
    for (const z of [0, 1000]) for (const y of [0, 1000]) for (const x of [0, 1000]) cube.push(x, y, z);
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const idx: number[] = [];
    for (const [a, b, c, d] of quads) idx.push(a, b, c, a, c, d);
    const parts = [{ mesh: encodeMesh({ positions: new Float32Array(cube), indices: new Uint32Array(idx) }) }];
    m.importedModelDefs['imdef-1'] = { id: 'imdef-1', fileName: 'cube.glb', format: 'glb', parts, rev: importedContentRev(parts) };
    const im: ImportedModel = { id: 'imodel-1', name: 'Cube', defId: 'imdef-1', position: [-4000, 1000], rotation: Math.PI / 2 };
    m.importedModels[im.id] = im;
    const view = m.views[viewId];
    const before = view3dHlrMeshes({ ...m, importedModels: {} }, view);
    const meshes = view3dHlrMeshes(m, view);
    expect(meshes).toHaveLength(before.length + 1);
    // Placed in the world: rotated a quarter turn about Z, then moved to its position.
    const placed = placedImportedMesh(m, im);
    const local = importedOrientedMesh(m, im);
    for (let i = 0; i < local.positions.length; i += 3) {
      expect(placed.positions[i]).toBeCloseTo(-local.positions[i + 1] - 4000, 3);
      expect(placed.positions[i + 1]).toBeCloseTo(local.positions[i] + 1000, 3);
      expect(placed.positions[i + 2]).toBeCloseTo(local.positions[i + 2], 3);
    }
    resetView3dCache();
    expect(view3dSegments(m, view).length).toBeGreaterThan(view3dSegments({ ...m, importedModels: {} }, view).length);
    // A layer the view hides drops it.
    m.layers['lay-x'] = { id: 'lay-x', name: 'X' };
    m.importedModels[im.id] = { ...im, layerId: 'lay-x' };
    expect(view3dHlrMeshes(m, { ...view, hiddenLayers: ['lay-x'] })).toHaveLength(before.length);
  });
});
