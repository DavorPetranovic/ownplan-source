// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * The edge of the free form in edit at the cursor of a 3D view, and what the
 * view hands a running edge move for one pointer position. A real camera, no canvas.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { constrainEdgeMove, freeformMesh, freeformRayHit, moveEdge, vec3, type FreeformGeometry, type Ray3 } from '@core/freeform';
import { freeformRecordMesh, type Freeform } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { freeformEdgeMoveDelta } from '@state/slices/freeformEdge';
import { FREEFORM_AXIS_PX, mmPerPixel, screenPoint } from '../src/render/scene3d/FreeformToolOverlay3D';
import { FREEFORM_EDGE_PX, freeformEdgeAt, freeformEdgeCapture, freeformEdgeHoverAt, freeformEditTarget, rayCursor } from '../src/render/scene3d/freeformEdgePick';
import {
  EDGE_PREVIEW_BUDGET_MS,
  edgeMoveClick,
  edgeMovePreview,
  edgePreviewWaits,
  freeformEdgeClickBase,
  freeformEdgeMoveInput,
  freeformEdgeMoveSnapPoint,
} from '../src/render/scene3d/FreeformEdgeMoveOverlay3D';
import { emptyClick3d } from '../src/render/scene3d/emptyClick3d';
import { lazyPick3d } from '../src/render/scene3d/usePick3d';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A 1 x 1 x 1 m box at the origin, faces counter-clockwise seen from outside; face 1 is the top. */
const box: Freeform = {
  id: 'ff',
  vertices: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0], [0, 0, 1000], [1000, 0, 1000], [1000, 1000, 1000], [0, 1000, 1000]],
  faces: [{ loop: [3, 2, 1, 0] }, { loop: [4, 5, 6, 7] }, { loop: [0, 1, 5, 4] }, { loop: [1, 2, 6, 5] }, { loop: [2, 3, 7, 6] }, { loop: [3, 0, 4, 7] }],
};
const boxMesh = freeformRecordMesh(box)!;

interface View {
  camera: THREE.Camera;
  width: number;
  height: number;
}

/** A camera 10 m above (500, 500), looking straight down, in an 800 x 600 canvas: +X is right, +Y is up the screen. */
const view = (height = 10000): View => {
  const camera = new THREE.PerspectiveCamera(45, 800 / 600, 10, 100000);
  camera.position.set(500, 500, height);
  camera.up.set(0, 1, 0);
  camera.lookAt(500, 500, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { camera, width: 800, height: 600 };
};

/** A camera off to the south-east and above, looking at the middle of the box, Z up. */
const oblique = (): View => {
  const camera = new THREE.PerspectiveCamera(45, 800 / 600, 10, 100000);
  camera.position.set(3000, -4000, 5000);
  camera.up.set(0, 0, 1);
  camera.lookAt(500, 500, 500);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { camera, width: 800, height: 600 };
};

/** The ray through a canvas pixel. */
const rayAt = (v: View, px: [number, number]): Ray3 => {
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new THREE.Vector2((px[0] / v.width) * 2 - 1, 1 - (px[1] / v.height) * 2), v.camera);
  const { origin: o, direction: d } = rc.ray;
  return { origin: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] };
};

const edgeAt = (ff: FreeformGeometry, mesh: ReturnType<typeof freeformMesh> | null, v: View, px: [number, number]) =>
  freeformEdgeAt(ff, mesh as never, rayAt(v, px), px, v);

/** The free form in the model and in edit. */
const edit = (ff: Freeform) => {
  useStore.setState((st) => ({ model: { ...st.model, freeforms: { [ff.id]: ff } }, freeformEditId: ff.id }));
};

describe('freeformEdgeAt', () => {
  // The middle of the top edge along y = 1000 (vertices 6 and 7), which runs across the screen.
  const mid = (v: View) => screenPoint([500, 1000, 1000], v)!;

  it('finds an edge within 6 px of the cursor and none at 7', () => {
    const v = view();
    const [x, y] = mid(v);
    expect(FREEFORM_EDGE_PX).toBe(6);
    // Outside the silhouette (above the edge on screen) and inside it (over the top face).
    for (const dy of [-6, -3, 0, 3, 6]) expect(edgeAt(box, boxMesh, v, [x, y + dy]), `dy ${dy}`).toMatchObject({ a: 6, b: 7 });
    expect(edgeAt(box, boxMesh, v, [x, y - 7])).toBeNull();
    expect(edgeAt(box, boxMesh, v, [x, y + 7])).toBeNull();
  });

  it('gives the point of the edge at the cursor, on the segment', () => {
    const v = view();
    const [x, y] = screenPoint([300, 1000, 1000], v)!;
    const hit = edgeAt(box, boxMesh, v, [x, y - 4])!;
    // The point nearest the cursor's ray: within a mm of the point drawn under it.
    expect(Math.abs(hit.at[0] - 300)).toBeLessThan(1);
    expect(hit.at[1]).toBeCloseTo(1000, 6);
    expect(hit.at[2]).toBeCloseTo(1000, 6);
    // Past the end of the edge the point stays on it: the end itself.
    const [cx, cy] = screenPoint([1000, 1000, 1000], v)!;
    const corner = edgeAt(box, boxMesh, v, [cx + 3, cy - 3])!;
    expect(corner.at).toEqual([1000, 1000, 1000]);
  });

  it('does not find an edge the body hides', () => {
    // From 3 m up the bottom edge along y = 1000 shows well inside the top one, through the top face.
    const v = view(3000);
    const [x, y] = screenPoint([500, 1000, 0], v)!;
    expect(Math.abs(y - mid(v)[1])).toBeGreaterThan(FREEFORM_EDGE_PX + 1);
    expect(freeformRayHit(boxMesh, rayAt(v, [x, y]))!.face).toBe(1);
    expect(edgeAt(box, boxMesh, v, [x, y])).toBeNull();
    // Read without the body it is there.
    expect(edgeAt(box, null, v, [x, y])).toMatchObject({ a: 2, b: 3 });
    // From 10 m up the two are 4 px apart: at the hidden one the seen one is taken.
    const far = view();
    const under = screenPoint([500, 1000, 0], far)!;
    expect(edgeAt(box, null, far, under)).toMatchObject({ a: 2, b: 3 });
    expect(edgeAt(box, boxMesh, far, under)).toMatchObject({ a: 6, b: 7 });
  });

  it('of two seen edges at one place on screen the one nearer the camera wins', () => {
    // Two lone faces: one on the floor, one half a metre up whose near edge shows a third of a pixel beside the floor face's.
    const two: FreeformGeometry = {
      vertices: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0], [980, 0, 500], [2000, 0, 500], [2000, 1000, 500], [980, 1000, 500]],
      faces: [{ loop: [0, 1, 2, 3] }, { loop: [4, 5, 6, 7] }],
    };
    const mesh = freeformMesh(two);
    const v = view();
    const low = screenPoint([1000, 500, 0], v)!;
    const high = screenPoint([980, 500, 500], v)!;
    expect(Math.abs(high[0] - low[0])).toBeLessThan(0.5);
    expect(high[0]).toBeGreaterThan(low[0]);
    // The cursor sits exactly on the low edge, and the high one still wins.
    expect(edgeAt(two, mesh, v, low)).toMatchObject({ a: 4, b: 7 });
    // Clearly nearer the low edge on screen, the low one is picked: nearness on screen comes first.
    const left = screenPoint([0, 500, 0], v)!;
    expect(edgeAt(two, mesh, v, left)).toMatchObject({ a: 0, b: 3 });
  });

  it('cuts an edge that runs behind the eye at the near plane', () => {
    const v = view();
    const long: FreeformGeometry = { vertices: [[500, 500, 0], [500, 500, 20000], [600, 500, 0]], faces: [{ loop: [0, 1, 2] }] };
    // The edge from under the eye to behind it shows as a point at the centre of the view.
    expect(freeformEdgeAt(long, null, rayAt(v, [400, 300]), [400, 300], v)).toMatchObject({ a: 0, b: 1 });
  });

  it('reads through an orthographic camera too', () => {
    const camera = new THREE.OrthographicCamera(-2000, 2000, 1500, -1500, 10, 100000);
    camera.position.set(500, 500, 10000);
    camera.up.set(0, 1, 0);
    camera.lookAt(500, 500, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    const v = { camera, width: 800, height: 600 };
    // 5 mm a pixel: the top and the bottom edge share a pixel row, and the top one is the one seen.
    const px = screenPoint([500, 1000, 1000], v)!;
    expect(edgeAt(box, boxMesh, v, [px[0], px[1] - 5])).toMatchObject({ a: 6, b: 7 });
    expect(edgeAt(box, boxMesh, v, [px[0], px[1] - 8])).toBeNull();
  });
});

describe('edge against face', () => {
  it('inside the reach the edge wins over the face under the cursor', () => {
    edit(box);
    const v = view();
    const [x, y] = screenPoint([500, 1000, 1000], v)!;
    // 4 px inside the silhouette the ray meets the top face.
    const px: [number, number] = [x, y + 4];
    const face = freeformRayHit(boxMesh, rayAt(v, px))!.face;
    expect(face).toBe(1);
    const edge = freeformEdgeHoverAt(s(), rayAt(v, px), px, v);
    expect(edge).toMatchObject({ a: 6, b: 7 });
    const target = freeformEditTarget('ff', face, edge)!;
    expect(lazyPick3d(target)()).toEqual({ kind: 'freeformEdge', id: 'ff', a: 6, b: 7 });
    // Well inside the face no edge is near: the face picks.
    const inner: [number, number] = [x, y + 40];
    expect(freeformEdgeHoverAt(s(), rayAt(v, inner), inner, v)).toBeNull();
    expect(lazyPick3d(freeformEditTarget('ff', 1, null)!)()).toEqual({ kind: 'freeformFace', id: 'ff', face: 1 });
  });

  it('while the Move Edge tool is armed a face picks nothing', () => {
    expect(freeformEditTarget('ff', 1, null, true)).toBeNull();
    expect(freeformEditTarget('ff', undefined, null)).toBeNull();
    expect(freeformEditTarget('ff', 1, { a: 6, b: 7 }, true)).toEqual({ kind: 'freeform', id: 'ff', edge: [6, 7] });
  });

  it('no edge hovers while another gesture runs or outside edit mode', () => {
    const v = view();
    const px = screenPoint([500, 1000, 1000], v)!;
    expect(freeformEdgeHoverAt(s(), rayAt(v, px), px, v)).toBeNull();
    edit(box);
    expect(freeformEdgeHoverAt(s(), rayAt(v, px), px, v)).not.toBeNull();
    s().startFreeformPushPull();
    expect(freeformEdgeHoverAt(s(), rayAt(v, px), px, v)).toBeNull();
    s().cancelFreeformPushPull();
    s().startMoveFreeformEdge('ff', 6, 7);
    expect(freeformEdgeHoverAt(s(), rayAt(v, px), px, v)).toBeNull();
  });

  /** What the canvas raycast gets from the edge pick surface for the ray through a pixel. */
  const captured = (v: View, px: [number, number]): THREE.Intersection[] => {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2((px[0] / v.width) * 2 - 1, 1 - (px[1] / v.height) * 2), v.camera);
    const hits: THREE.Intersection[] = [];
    const surface = new THREE.Object3D();
    freeformEdgeCapture(s, () => v).call(surface, rc, hits);
    hits.forEach((h) => expect(h.object).toBe(surface));
    // The pixel is read back from the ray itself.
    const back = rayCursor(rc.ray, v);
    expect(back[0]).toBeCloseTo(px[0], 4);
    expect(back[1]).toBeCloseTo(px[1], 4);
    return hits;
  };

  it('the edge pick surface answers a ray at the eye where an edge is at its pixel, on the body and beside it, and nowhere else', () => {
    const v = view();
    const [x, y] = screenPoint([500, 1000, 1000], v)!;
    // Outside edit mode it answers nothing.
    expect(captured(v, [x, y])).toHaveLength(0);
    edit(box);
    // Beside the silhouette (a terrain behind the cursor is farther than the eye), on the edge, and over the top face.
    for (const dy of [-5, 0, 5]) {
      const hits = captured(v, [x, y + dy]);
      expect(hits, `dy ${dy}`).toHaveLength(1);
      expect(hits[0].distance).toBe(0);
    }
    // Away from every edge the face, the terrain or the empty click takes the click.
    expect(captured(v, [x, y + 40])).toHaveLength(0);
    expect(captured(v, [x, y - 40])).toHaveLength(0);
    // The camera moved with no pointer move since: the ray is read, not the hover of before.
    s().setFreeformHoverEdge({ a: 6, b: 7, at: [500, 1000, 1000] });
    const far = view(40000);
    expect(captured(far, [x, y])).toHaveLength(0);
    // A running move owns the pointer.
    s().startMoveFreeformEdge('ff', 6, 7);
    expect(captured(v, [x, y])).toHaveLength(0);
  });

  it('an empty click never picks the edge the cursor hovered before: it deselects, then leaves edit mode', () => {
    edit(box);
    s().pickFreeformEdge('ff', 6, 7, 40, 50);
    expect(s().palette?.target.kind).toBe('freeformEdge');
    s().setFreeformHoverEdge({ a: 4, b: 5, at: [500, 0, 1000] });
    emptyClick3d();
    expect(s().palette).toBeNull();
    expect(s().freeformEditId).toBe('ff');
    emptyClick3d();
    expect(s().freeformEditId).toBeNull();
  });

  it('with the tool armed an empty click starts no move, also with an edge hovered before', () => {
    edit(box);
    s().startFreeformEdgeMove();
    s().setFreeformHoverEdge({ a: 6, b: 7, at: [300, 1000, 1000] });
    emptyClick3d();
    expect(s().move).toBeNull();
    expect(s().palette).toBeNull();
    expect(s().freeformEdgeMoveArmed).toBe(true);
    expect(s().freeformEditId).toBe('ff');
  });
});

describe('the base point of a Move Edge click', () => {
  /** A 4 x 3 m sheet on the ground: its edges move freely, also along themselves. */
  const sheet: Freeform = { id: 'ff', vertices: [[0, 0, 0], [4000, 0, 0], [4000, 3000, 0], [0, 3000, 0]], faces: [{ loop: [0, 1, 2, 3] }] };

  it('a click near an end of the edge takes the end as base, so a second click on the spot moves nothing', () => {
    edit(sheet);
    s().startFreeformEdgeMove();
    const v = view();
    // 100 mm along the edge from its end at the origin: about 7 px, inside the snap reach.
    const px = screenPoint([100, 0, 0], v)!;
    const edge = freeformEdgeHoverAt(s(), rayAt(v, px), px, v)!;
    expect(edge).toMatchObject({ a: 0, b: 1 });
    expect(edge.at[0]).toBeCloseTo(100, 0);
    const base = freeformEdgeClickBase(sheet, edge, px, v);
    expect(base).toEqual([0, 0, 0]);
    s().setFreeformHoverEdge({ ...edge, at: base });
    s().pickFreeformEdge('ff', 0, 1, 40, 50);
    expect(s().move).toMatchObject({ target: { kind: 'freeformEdge', id: 'ff', a: 0, b: 1 }, base3: [0, 0, 0] });
    // The pointer frame after the click, and a second click, read the same snap point: no distance.
    const steps = s().history.past.length;
    s().moveCursor3d(freeformEdgeMoveInput(rayAt(v, px), px, v, s())!);
    expect(freeformEdgeMoveDelta(s().move!)).toEqual([0, 0, 0]);
    s().commitMove();
    expect(s().move).toBeNull();
    expect(s().model.freeforms!.ff).toBe(sheet);
    expect(s().history.past.length).toBe(steps);
  });

  it('away from every snap point the base is the point of the edge at the cursor', () => {
    const v = view();
    const px = screenPoint([700, 0, 0], v)!;
    const edge = freeformEdgeAt(sheet, null, rayAt(v, px), px, v)!;
    expect(freeformEdgeClickBase(sheet, edge, px, v)).toBe(edge.at);
    // A drawn vertex of the scene near the cursor counts, as for a base point click.
    expect(freeformEdgeClickBase(sheet, edge, px, v, [[720, 0, 0]])).toEqual([720, 0, 0]);
  });

  it('the second click of a double-click is no destination', () => {
    expect(edgeMoveClick(false, 1)).toBe('base');
    expect(edgeMoveClick(false, 2)).toBe('base');
    expect(edgeMoveClick(true, 1)).toBe('destination');
    expect(edgeMoveClick(true, 2)).toBe('ignore');
    expect(edgeMoveClick(true, 3)).toBe('ignore');
  });
});

describe('the input of a running edge move', () => {
  const start = () => {
    edit(box);
    s().startMoveFreeformEdge('ff', 6, 7, undefined, [500, 1000, 1000]);
  };

  it('is nothing when no edge move runs', () => {
    const v = view();
    expect(freeformEdgeMoveInput(rayAt(v, [400, 300]), [400, 300], v, s())).toBeNull();
  });

  it('carries the ray, the direction the camera looks along and the axis reach in mm', () => {
    start();
    const v = view();
    const input = freeformEdgeMoveInput(rayAt(v, [400, 100]), [400, 100], v, s(), [], true)!;
    expect(input.viewDir![2]).toBeCloseTo(-1, 9);
    expect(input.axisTolerance).toBeCloseTo(FREEFORM_AXIS_PX * mmPerPixel([500, 1000, 1000], v), 9);
    expect(input.shift).toBe(true);
    expect(input.snapPoint).toBeUndefined();
  });

  it('snaps to the moved edge own ends where they stand, to a scene vertex, and to a midpoint after the vertices', () => {
    start();
    const v = view();
    for (const end of [box.vertices[6], box.vertices[7]]) {
      const px = screenPoint(end, v)!;
      const at: [number, number] = [px[0] + 3, px[1] - 3];
      expect(freeformEdgeMoveInput(rayAt(v, at), at, v, s())!.snapPoint).toEqual({ point: end, kind: 'vertex' });
    }
    // A vertex of another solid near the cursor, as the scene probe lists it.
    const other: Vec3 = [1500, 1400, 0];
    const px = screenPoint(other, v)!;
    expect(freeformEdgeMoveSnapPoint(box, px, v, [other])).toEqual({ point: other, kind: 'vertex' });
    expect(freeformEdgeMoveSnapPoint(box, px, v)).toBeNull();
    // The midpoint of the edge itself.
    const mid = screenPoint([500, 1000, 1000], v)!;
    expect(freeformEdgeMoveSnapPoint(box, mid, v)).toEqual({ point: [500, 1000, 1000], kind: 'midpoint' });
  });

  it('drives the move: the top edge follows the cursor in its allowed plane, and a snap is laid into it', () => {
    start();
    const v = oblique();
    // The edge along X at the top back may move in Y and Z: the cursor over a point of that plane puts it there.
    const px = screenPoint([500, 1400, 1000], v)!;
    s().moveCursor3d(freeformEdgeMoveInput(rayAt(v, px), px, v, s())!);
    expect(freeformEdgeMoveDelta(s().move!)).toEqual([0, 400, 0]);
    expect(vec3.length(freeformEdgeMoveDelta(s().move!))).toBe(400);
    // A vertex of another solid off to the side: the move keeps no part along the edge.
    const other: Vec3 = [1500, 1400, 0];
    const at = screenPoint(other, v)!;
    s().moveCursor3d(freeformEdgeMoveInput(rayAt(v, at), at, v, s(), [other])!);
    expect(s().move!.snap3).toMatchObject({ kind: 'vertex', point: other });
    expect(freeformEdgeMoveDelta(s().move!)).toEqual([0, 400, -1000]);
  });
});

describe('the preview of an edge move', () => {
  it('is the moved geometry, and nothing when the core refuses the move or the move is no distance', () => {
    expect(edgeMovePreview(box, 6, 7, [0, 0, 0])).toBeNull();
    expect(edgeMovePreview(undefined, 6, 7, [0, 100, 0])).toBeNull();
    const moved = edgeMovePreview(box, 6, 7, [0, 200, 0])!;
    expect(moved.vertices[6]).toEqual([1000, 1200, 1000]);
    expect(moved.vertices[7]).toEqual([0, 1200, 1000]);
    // Along the edge itself its side faces would bend.
    expect(edgeMovePreview(box, 6, 7, [300, 0, 0])).toBeNull();
  });

  it('a check over the budget marks the geometry: its preview then waits for the pointer to rest', () => {
    const quick: FreeformGeometry = { vertices: box.vertices, faces: box.faces };
    const slow: FreeformGeometry = { vertices: box.vertices, faces: box.faces };
    const clock = (step: number) => {
      let t = 0;
      return () => (t += step);
    };
    expect(edgeMovePreview(quick, 6, 7, [0, 200, 0], clock(EDGE_PREVIEW_BUDGET_MS))).not.toBeNull();
    expect(edgePreviewWaits(quick)).toBe(false);
    expect(edgeMovePreview(slow, 6, 7, [0, 200, 0], clock(EDGE_PREVIEW_BUDGET_MS + 1))).not.toBeNull();
    expect(edgePreviewWaits(slow)).toBe(true);
    expect(edgePreviewWaits(undefined)).toBe(false);
  });

  it('measures the check on flat sheets (the costliest case: every face lies in the plane of the moved ones)', { retry: 3 }, () => {
    /** A flat sheet of n x n square faces, 100 mm each. */
    const sheet = (n: number): FreeformGeometry => {
      const vertices: Vec3[] = [];
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) vertices.push([i * 100, j * 100, 0]);
      const faces = [];
      const at = (i: number, j: number) => j * (n + 1) + i;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) faces.push({ loop: [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)] });
      return { vertices, faces };
    };
    const time = (n: number): number => {
      const ff = sheet(n);
      const a = (n / 2) * (n + 1) + n / 2;
      let least = Infinity;
      for (let k = 0; k < 3; k++) {
        const t0 = performance.now();
        const r = moveEdge(ff, a, a + 1, [0, 30 + k, 0]);
        least = Math.min(least, performance.now() - t0);
        expect(r.ok, r.ok ? '' : r.reason).toBe(true);
      }
      return least;
    };
    const ms = [10, 20, 50].map((n) => `${n * n} faces ${time(n).toFixed(1)} ms`);
    // What the cursor of a running move costs on each frame: the allowed directions and one projection into them.
    const big = sheet(50);
    const mid = 25 * 51 + 25;
    const t0 = performance.now();
    for (let k = 0; k < 20; k++) constrainEdgeMove(big, mid, mid + 1, [5, 30 + k, 7]);
    const perFrame = (performance.now() - t0) / 20;
    // And the edge at the cursor of a hover, over the same sheet.
    const v = view(20000);
    const px = screenPoint([2550, 2500, 0], v)!;
    const mesh = freeformMesh(big);
    const t1 = performance.now();
    for (let k = 0; k < 20; k++) expect(edgeAt(big, mesh, v, [px[0], px[1] + (k % 5)])).not.toBeNull();
    const perHover = (performance.now() - t1) / 20;
    console.log(`moveEdge on a flat sheet: ${ms.join(', ')}; on 2500 faces constrainEdgeMove ${perFrame.toFixed(2)} ms, freeformEdgeAt ${perHover.toFixed(2)} ms`);
    expect(perFrame).toBeLessThan(50);
    expect(perHover).toBeLessThan(50);
    // The larger ones are over a frame's budget, which is why their preview waits; a commit still answers at once.
    expect(time(50)).toBeLessThan(2000);
  });
});
