/**
 * The edge of the free form in edit at the cursor of a 3D view.
 *
 * An edge is a line, so the canvas raycast never meets it: it is found on
 * screen. Every edge is laid onto the canvas (cut at the near plane), the
 * ones within a few pixels of the cursor are kept, and of those the ones the
 * eye sees count: a ray from the eye to the point of the edge at the cursor
 * may meet the free form's own body no nearer than that point. Of the seen
 * edges about as near the cursor, the one nearest the camera wins.
 *
 * Inside that reach the edge wins over the face under the cursor, and over
 * anything else the canvas draws there: {@link freeformEdgeCapture} answers
 * the canvas raycast first wherever an edge is at the ray's pixel, so one click
 * handler takes every click on an edge (on the body, beside its silhouette,
 * over a terrain). Plain three and core, no React (tested headless,
 * tests/freeformEdgePick.test.ts).
 */
import * as THREE from 'three';
import { closestOnLineToRay, freeformEdges, freeformRayHit, vec3, type FreeformGeometry, type Ray3 } from '@core/freeform';
import { freeformRecordMesh, type FreeformMeshData, type Id, type Solid3dTarget } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import type { AppState } from '@state/store';
import type { FreeformHoverEdge } from '@state/slices/freeformEdge';
import { mmPerPixel, SNAP_TIE_PX } from './FreeformToolOverlay3D';

/** How near (screen px) the cursor must be to an edge of the free form in edit to hover and pick it. */
export const FREEFORM_EDGE_PX = 6;
/** The body hides an edge when it meets the ray this many pixels (as mm at the edge) nearer than the edge. */
const HIDDEN_SLACK_PX = 2;
/** The least of that slack, in mm. */
const HIDDEN_SLACK_MM = 1;

interface View {
  camera: THREE.Camera;
  width: number;
  height: number;
}

/** The edges of a geometry, listed once while it is the same object. */
const edgeLists = new WeakMap<FreeformGeometry, [number, number][]>();
const edgesOf = (ff: FreeformGeometry): [number, number][] => {
  let list = edgeLists.get(ff);
  if (!list) edgeLists.set(ff, (list = freeformEdges(ff)));
  return list;
};

const va = new THREE.Vector3();
const vb = new THREE.Vector3();

/** How far (px) `cursor` is from the segment p-q as the canvas shows it; Infinity when the segment is behind the eye. */
const screenGap = (p: Vec3, q: Vec3, cursor: [number, number], view: View): number => {
  const cam = view.camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
  va.set(p[0], p[1], p[2]).applyMatrix4(cam.matrixWorldInverse);
  vb.set(q[0], q[1], q[2]).applyMatrix4(cam.matrixWorldInverse);
  // The camera looks down its own -Z: the part of the segment before the near plane is cut off.
  const near = -Math.max(cam.near ?? 0, 1e-3);
  if (!cam.isOrthographicCamera) {
    if (va.z > near && vb.z > near) return Infinity;
    if (va.z > near) va.lerp(vb, (va.z - near) / (va.z - vb.z));
    else if (vb.z > near) vb.lerp(va, (vb.z - near) / (vb.z - va.z));
  }
  va.applyMatrix4(cam.projectionMatrix);
  vb.applyMatrix4(cam.projectionMatrix);
  const ax = ((va.x + 1) / 2) * view.width;
  const ay = ((1 - va.y) / 2) * view.height;
  const bx = ((vb.x + 1) / 2) * view.width;
  const by = ((1 - vb.y) / 2) * view.height;
  const ex = bx - ax;
  const ey = by - ay;
  const len2 = ex * ex + ey * ey;
  const t = len2 > 1e-12 ? Math.min(1, Math.max(0, ((cursor[0] - ax) * ex + (cursor[1] - ay) * ey) / len2)) : 0;
  return Math.hypot(cursor[0] - (ax + ex * t), cursor[1] - (ay + ey * t));
};

/** The point of the segment p-q nearest the ray. */
const nearestOnSegment = (p: Vec3, q: Vec3, ray: Ray3): Vec3 => {
  const len = vec3.distance(p, q);
  if (len < 1e-9) return p;
  const dir = vec3.scale(vec3.sub(q, p), 1 / len);
  const t = closestOnLineToRay(p, dir, ray);
  // A ray along the edge names no point of it: its middle.
  const along = t === null || !Number.isFinite(t) ? len / 2 : Math.min(len, Math.max(0, t));
  return vec3.add(p, vec3.scale(dir, along));
};

/** Whether the eye sees `at`: the body meets the sight line no nearer than the point, less the slack. */
const seen = (mesh: FreeformMeshData, ray: Ray3, at: Vec3, view: View): boolean => {
  const dir = vec3.normalize(ray.dir);
  const ortho = (view.camera as THREE.OrthographicCamera).isOrthographicCamera;
  // A perspective eye is one point; an orthographic one looks along one direction from everywhere.
  const depth = ortho ? vec3.dot(vec3.sub(at, ray.origin), dir) : vec3.distance(at, ray.origin);
  if (!(depth > 0)) return false;
  const sight: Ray3 = ortho
    ? { origin: vec3.sub(at, vec3.scale(dir, depth)), dir }
    : { origin: ray.origin, dir: vec3.scale(vec3.sub(at, ray.origin), 1 / depth) };
  const hit = freeformRayHit(mesh, sight);
  if (!hit) return true;
  return hit.distance >= depth - Math.max(HIDDEN_SLACK_MM, HIDDEN_SLACK_PX * mmPerPixel(at, view));
};

/**
 * The edge of `ff` at the cursor: within `px` of it on screen and seen by the
 * eye (not behind the free form's own body, whose triangles are `mesh`). `ray`
 * is the cursor's ray, `cursor` its canvas pixel. `at` is the point of the
 * edge nearest the ray. Of the seen edges within `SNAP_TIE_PX` of the nearest
 * one, the one nearest the camera wins; of those at one depth, the first listed.
 */
export const freeformEdgeAt = (
  ff: FreeformGeometry,
  mesh: FreeformMeshData | null,
  ray: Ray3,
  cursor: [number, number],
  view: View,
  px = FREEFORM_EDGE_PX,
): FreeformHoverEdge | null => {
  const near: { a: number; b: number; gap: number }[] = [];
  for (const [a, b] of edgesOf(ff)) {
    const p = ff.vertices[a];
    const q = ff.vertices[b];
    if (!p || !q) continue;
    const gap = screenGap(p, q, cursor, view);
    if (gap <= px) near.push({ a, b, gap });
  }
  if (near.length === 0) return null;
  near.sort((m, n) => m.gap - n.gap);
  const dir = vec3.normalize(ray.dir);
  let best: (FreeformHoverEdge & { depth: number }) | null = null;
  let least = Infinity;
  for (const n of near) {
    // The list is in screen order: past the tie band of the nearest seen edge nothing can win.
    if (n.gap > least + SNAP_TIE_PX) break;
    const at = nearestOnSegment(ff.vertices[n.a], ff.vertices[n.b], ray);
    if (mesh && !seen(mesh, ray, at, view)) continue;
    if (least === Infinity) least = n.gap;
    const depth = vec3.dot(vec3.sub(at, ray.origin), dir);
    if (!best || depth < best.depth - 1e-6) best = { a: n.a, b: n.b, at, depth };
  }
  return best ? { a: best.a, b: best.b, at: best.at } : null;
};

/** Whether another gesture owns the pointer, so no edge of the free form in edit hovers. */
export const freeformEdgeHoverBlocked = (s: Pick<AppState, 'freeformTool' | 'pushpull' | 'move' | 'split' | 'freeformPushPullArmed'>): boolean =>
  !!(s.freeformTool || s.pushpull || s.move || s.split || s.freeformPushPullArmed);

/** The edge of the free form in edit at the cursor, as the store holds it; null outside edit mode and while another gesture runs. */
export const freeformEdgeHoverAt = (
  s: Pick<AppState, 'model' | 'freeformEditId' | 'freeformTool' | 'pushpull' | 'move' | 'split' | 'freeformPushPullArmed'>,
  ray: Ray3,
  cursor: [number, number],
  view: View,
): FreeformHoverEdge | null => {
  const ff = s.freeformEditId ? s.model.freeforms?.[s.freeformEditId] : undefined;
  if (!ff || freeformEdgeHoverBlocked(s)) return null;
  return freeformEdgeAt(ff, freeformRecordMesh(ff), ray, cursor, view);
};

const vc = new THREE.Vector3();

/** The canvas pixel a ray of the view's camera passes through. */
export const rayCursor = (ray: THREE.Ray, view: View): [number, number] => {
  vc.copy(ray.direction).add(ray.origin).project(view.camera);
  return [((vc.x + 1) / 2) * view.width, ((1 - vc.y) / 2) * view.height];
};

/**
 * The raycast of the edge pick surface of the free form in edit: it answers a
 * ray at the eye, before every drawn solid, when an edge of the free form is at
 * the ray's pixel, and not at all otherwise. The edge is read from the ray
 * itself, so a click never depends on the hover of an earlier pointer move.
 */
export const freeformEdgeCapture = (state: () => Parameters<typeof freeformEdgeHoverAt>[0], view: () => View) =>
  function (this: THREE.Object3D, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const v = view();
    const { origin: o, direction: d } = raycaster.ray;
    const edge = freeformEdgeHoverAt(state(), { origin: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] }, rayCursor(raycaster.ray, v), v);
    if (edge) hits.push({ distance: 0, point: o.clone(), object: this });
  };

/**
 * What a click on the free form in edit picks: the edge at the cursor, which
 * wins over the face under it; else that face. While the Move Edge tool is
 * armed a face picks nothing.
 */
export const freeformEditTarget = (
  id: Id,
  face: number | undefined,
  edge: { a: number; b: number } | null,
  edgeToolArmed = false,
): Extract<Solid3dTarget, { kind: 'freeform' }> | null => {
  if (edge) return { kind: 'freeform', id, edge: [edge.a, edge.b] };
  if (face === undefined || edgeToolArmed) return null;
  return { kind: 'freeform', id, face };
};
