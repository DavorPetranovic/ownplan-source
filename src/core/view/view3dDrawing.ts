/**
 * 3D views on sheets (gap G22): a 3D view prints as a vector hidden-line
 * drawing seen from its saved camera.
 *
 * Core builds the HLR input (every solid the view shows, mapped into the
 * camera's image frame) and the printable linework; the render layer runs the
 * `hidden-line-projection` block over that input (core stays three-free) and
 * hands the visible segments back, keyed by view id, as it does for section
 * beyond lines. The screen, the SVG and the PDF all draw {@link view3dDrawing}.
 *
 * The image frame: x to the camera's right, y up the picture, model mm at the
 * orbit target's distance, so a drawing scale reads true at the target. The
 * third coordinate grows toward the camera, the HLR block's "nearer wins"
 * convention (the plan's height above ground).
 * - parallel: an orthographic view along the camera's line of sight;
 * - perspective: the projective map (x, y, d) -> (D x / d, D y / d, D (D / d - 1)),
 *   which keeps straight lines straight and planes flat, so the projection
 *   stays exact; geometry closer than a near plane is clipped away.
 */
import type { SceneModel, View, ViewCamera3D } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import type { MeshData } from '../mesh/extrude';
import { gatherSectionJobs } from './sectionScene';
import { DEFAULT_FOV_3D } from '../solar/light3d';
import { hiddenLayerMap, resolveViewSettings, viewScaleOf } from '../doc/viewSettings';
import { isRenoHidden, renoContext } from '../renovation';
import type { PaperRect } from '../paper/scale';
import { importedProjectionMesh } from '../mesh/imported';
import { isLayerHidden } from '../model';
import type { ImportedModel } from '../types';

/** How a 3D view projects on a sheet. Absent on a view = perspective, as the 3D pane shows it. */
export type Projection3d = 'perspective' | 'parallel';

/** The camera a 3D view without a saved one prints from: the 3D pane's opening camera. */
export const DEFAULT_CAMERA_3D: ViewCamera3D = { position: [12000, -12000, 9000], target: [0, 0, 0] };

/** Ink and pen of a printed 3D view's visible edges (the elevation linework's). */
export const VIEW3D_LINE_COLOR = '#1e293b';
export const VIEW3D_LINE_WEIGHT = 0.25;

/** The near plane as a fraction of the eye-target distance (perspective only). */
const NEAR_FRACTION = 0.05;
/** The near plane's floor, mm. */
const NEAR_MIN = 50;

/**
 * The picture cone a perspective view frames by default: its camera's vertical
 * field of view (45 degrees unless it has a lens) and a landscape width. Geometry beyond
 * it (a site slab running under the camera) still draws but never sizes the frame.
 */
const CONE_ASPECT = 1.6;

/** A 3D view's camera, resolved: an orthonormal frame at the eye. */
export interface View3dFrame {
  eye: Vec3;
  /** Right, up and forward (toward the target) unit vectors. */
  right: Vec3;
  up: Vec3;
  fwd: Vec3;
  /** Eye to target distance, mm (at least 1). */
  dist: number;
  projection: Projection3d;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = len(a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The view's camera frame: its saved camera (else the pane's opening one) and its projection. */
export const view3dFrame = (view: Pick<View, 'camera3d' | 'projection3d'>): View3dFrame => {
  let cam = view.camera3d ?? DEFAULT_CAMERA_3D;
  if (len(sub(cam.target, cam.position)) < 1e-6) cam = DEFAULT_CAMERA_3D;
  const toTarget = sub(cam.target, cam.position);
  const fwd = unit(toTarget);
  // World Z is up; looking straight down or up, the picture's right is +X.
  const r = cross(fwd, [0, 0, 1]);
  const right: Vec3 = len(r) < 1e-9 ? [1, 0, 0] : unit(r);
  const up = cross(right, fwd);
  return { eye: cam.position, right, up, fwd, dist: Math.max(1, len(toTarget)), projection: view.projection3d ?? 'perspective' };
};

/** A model point in the view's image frame [x, y, nearness]; null when a perspective view clips it. */
export const view3dImagePoint = (p: Vec3, frame: View3dFrame): Vec3 | null => {
  const q = sub(p, frame.eye);
  const x = dot(q, frame.right);
  const y = dot(q, frame.up);
  const d = dot(q, frame.fwd);
  const D = frame.dist;
  if (frame.projection === 'parallel') return [x, y, D - d];
  if (d < Math.max(NEAR_MIN, D * NEAR_FRACTION)) return null;
  return [(x * D) / d, (y * D) / d, D * (D / d - 1)];
};

/**
 * `meshes` in the view's image frame (see the module note), ready for the HLR
 * block. Indices stay shared so creases and smooth faces read as they do in
 * the model; a perspective view clips each triangle at the near plane, and
 * the clip points along a shared edge are shared too.
 */
export const projectMeshesToView3d = (meshes: readonly MeshData[], frame: View3dFrame): MeshData[] => {
  const { eye, right, up, fwd, dist: D, projection } = frame;
  const persp = projection === 'perspective';
  const near = persp ? Math.max(NEAR_MIN, D * NEAR_FRACTION) : -Infinity;
  const out: MeshData[] = [];
  for (const m of meshes) {
    const n = m.positions.length / 3;
    const cam = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const q: Vec3 = [m.positions[i * 3] - eye[0], m.positions[i * 3 + 1] - eye[1], m.positions[i * 3 + 2] - eye[2]];
      cam[i * 3] = dot(q, right);
      cam[i * 3 + 1] = dot(q, up);
      cam[i * 3 + 2] = dot(q, fwd);
    }
    const pos: number[] = [];
    const idx: number[] = [];
    const remap = new Map<number | string, number>();
    const emit = (x: number, y: number, d: number): number => {
      if (persp) pos.push((x * D) / d, (y * D) / d, D * (D / d - 1));
      else pos.push(x, y, D - d);
      return pos.length / 3 - 1;
    };
    const vert = (i: number): number => {
      let k = remap.get(i);
      if (k === undefined) {
        k = emit(cam[i * 3], cam[i * 3 + 1], cam[i * 3 + 2]);
        remap.set(i, k);
      }
      return k;
    };
    // The near-plane crossing on edge a-b, one vertex per edge.
    const crossing = (a: number, b: number): number => {
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      let k = remap.get(key);
      if (k === undefined) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const t = (near - cam[lo * 3 + 2]) / (cam[hi * 3 + 2] - cam[lo * 3 + 2]);
        k = emit(
          cam[lo * 3] + t * (cam[hi * 3] - cam[lo * 3]),
          cam[lo * 3 + 1] + t * (cam[hi * 3 + 1] - cam[lo * 3 + 1]),
          near,
        );
        remap.set(key, k);
      }
      return k;
    };
    for (let t = 0; t + 2 < m.indices.length; t += 3) {
      const tri = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
      const inside = tri.map((i) => cam[i * 3 + 2] >= near);
      if (inside.every(Boolean)) {
        idx.push(vert(tri[0]), vert(tri[1]), vert(tri[2]));
        continue;
      }
      if (!inside.some(Boolean)) continue;
      // Sutherland-Hodgman against the near plane, winding kept.
      const poly: number[] = [];
      for (let j = 0; j < 3; j++) {
        const a = tri[j];
        const b = tri[(j + 1) % 3];
        if (inside[j]) poly.push(vert(a));
        if (inside[j] !== inside[(j + 1) % 3]) poly.push(crossing(a, b));
      }
      for (let j = 1; j + 1 < poly.length; j++) idx.push(poly[0], poly[j], poly[j + 1]);
    }
    if (idx.length) out.push({ positions: new Float32Array(pos), indices: new Uint32Array(idx) });
  }
  return out;
};

/**
 * An imported model's oriented mesh placed in the world: plan rotation about
 * Z, then its plan position, lifted to its storey elevation plus base offset
 * (the placement the 3D pane and the plan cut use).
 */
export const placedImportedMesh = (m: SceneModel, im: ImportedModel): MeshData => {
  const local = importedProjectionMesh(m, im);
  const level = m.levels[im.levelId ?? ''] ?? Object.values(m.levels)[0];
  const baseZ = (level?.elevation ?? 0) + (im.baseOffset ?? 0);
  const c = Math.cos(im.rotation);
  const s = Math.sin(im.rotation);
  const p = local.positions;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    out[i] = p[i] * c - p[i + 1] * s + im.position[0];
    out[i + 1] = p[i] * s + p[i + 1] * c + im.position[1];
    out[i + 2] = p[i + 2] + baseZ;
  }
  return { positions: out, indices: local.indices };
};

/**
 * The HLR input of a 3D view: every solid it shows (its layers and works
 * filter, as sections gather them) and its imported models, in the view's
 * image frame.
 */
export const view3dHlrMeshes = (m: SceneModel, view: View): MeshData[] => {
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  // Imported models are added below, placed as 3D places them; the section
  // gather (G23) would add them a second time.
  const jobs = gatherSectionJobs(m, hidden, { reno, imported: false });
  const meshes = jobs.flatMap((j) => j.meshes);
  for (const im of Object.values(m.importedModels ?? {})) {
    if (isLayerHidden(im.layerId, hidden) || isRenoHidden(im, reno)) continue;
    meshes.push(placedImportedMesh(m, im));
  }
  return projectMeshesToView3d(meshes, view3dFrame(view));
};

/** Image-frame bounds (model mm at the target) of HLR input meshes, or null when empty. */
export const view3dMeshBounds = (meshes: readonly MeshData[]): { min: Vec2; max: Vec2 } | null => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const m of meshes) {
    const p = m.positions;
    for (let i = 0; i < m.indices.length; i++) {
      const k = m.indices[i] * 3;
      if (p[k] < minX) minX = p[k];
      if (p[k] > maxX) maxX = p[k];
      if (p[k + 1] < minY) minY = p[k + 1];
      if (p[k + 1] > maxY) maxY = p[k + 1];
    }
  }
  return Number.isFinite(minX) ? { min: [minX, minY], max: [maxX, maxY] } : null;
};

/** What a 3D view prints: its visible edges in the image frame, and the model point at its frame corner. */
export interface View3dDrawing {
  origin: Vec2;
  segments: [Vec2, Vec2][];
}

/** Half the height of a perspective view's picture at its target, and the height its middle is shifted to (model mm). */
const pictureOf = (view: View, dist: number): { half: number; middle: number } => {
  const half = dist * Math.tan(((view.camera3d?.fov ?? DEFAULT_FOV_3D) * Math.PI) / 360);
  return { half, middle: 2 * half * (view.camera3d?.shift ?? 0) };
};

/**
 * The model point placed at the frame corner so the middle of the picture
 * lands at the frame's centre, as the 3D pane centres it (a resized frame
 * keeps it centred): the camera target, image (0, 0) in both projections, or
 * the height a perspective view's lens is shifted to. The content bounds would
 * follow near-plane clip points, which blow up in perspective.
 */
export const view3dPlacementOrigin = (view: View, scale: number, rect: Pick<PaperRect, 'w' | 'h'>): Vec2 => {
  const frame = view3dFrame(view);
  const middle = frame.projection === 'perspective' ? pictureOf(view, frame.dist).middle : 0;
  return [-(rect.w / 2) * scale, middle - (rect.h / 2) * scale];
};

/**
 * A 3D view drawn into `rect`: the visible segments the HLR block returned
 * for {@link view3dHlrMeshes} (stride 4, the image frame), placed so the
 * content is centred. `meshes` saves the caller a second gather when it has
 * them. Null when the view shows nothing; no segments yet (absent) draws an
 * empty frame.
 */
export const view3dDrawing = (
  m: SceneModel,
  view: View,
  rect: Pick<PaperRect, 'w' | 'h'>,
  segments?: Float32Array | null,
  meshes?: readonly MeshData[],
): View3dDrawing | null => {
  const b = view3dMeshBounds(meshes ?? view3dHlrMeshes(m, view));
  if (!b) return null;
  const origin = view3dPlacementOrigin(view, viewScaleOf(view, m), rect);
  const out: [Vec2, Vec2][] = [];
  if (segments)
    for (let i = 0; i + 3 < segments.length; i += 4) out.push([[segments[i], segments[i + 1]], [segments[i + 2], segments[i + 3]]]);
  return { origin, segments: out };
};

/** How far a parallel view's picture is taken from, as a multiple of half its height: the far side of a house is drawn under half a percent smaller. */
const PARALLEL_REACH = 300;
/** And at the least, mm, so that a small frame still stands clear of a large site. */
const PARALLEL_FROM = 2_000_000;

/**
 * The camera a parallel view's picture is taken with: a very long lens from far
 * off along its line of sight, which shows the model as the line drawing does,
 * at the view's scale and centred on its target. `height` is the height the
 * frame shows there, model mm. Null for a perspective view, which is taken
 * with its own camera.
 */
export const parallelPictureCamera = (view: View, height: number): ViewCamera3D | null => {
  if (view.projection3d !== 'parallel') return null;
  const { eye, fwd, dist } = view3dFrame(view);
  const half = height / 2;
  const from = Math.max(half * PARALLEL_REACH, PARALLEL_FROM);
  const at = (d: number): Vec3 => [eye[0] + fwd[0] * d, eye[1] + fwd[1] * d, eye[2] + fwd[2] * d];
  return { position: at(dist - from), target: at(dist), fov: (Math.atan(half / from) * 360) / Math.PI };
};

/**
 * The paper size (mm) a 3D view's picture takes at its scale, centred on the
 * middle of the picture, or null when it shows nothing. A perspective view caps
 * it at the pane's picture cone at the target distance.
 */
export const view3dPaperExtent = (m: SceneModel, view: View): { w: number; h: number } | null => {
  const b = view3dMeshBounds(view3dHlrMeshes(m, view));
  if (!b) return null;
  const scale = viewScaleOf(view, m);
  let hw = Math.max(Math.abs(b.min[0]), Math.abs(b.max[0]));
  let hh = Math.max(Math.abs(b.min[1]), Math.abs(b.max[1]));
  const frame = view3dFrame(view);
  if (frame.projection === 'perspective') {
    const { half, middle } = pictureOf(view, frame.dist);
    hw = Math.min(hw, half * CONE_ASPECT);
    hh = Math.min(Math.max(Math.abs(b.min[1] - middle), Math.abs(b.max[1] - middle)), half);
  }
  return { w: (2 * hw) / scale, h: (2 * hh) / scale };
};
