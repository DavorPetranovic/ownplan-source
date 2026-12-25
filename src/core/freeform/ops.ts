/**
 * Free form editing operations. Every function returns a NEW geometry and
 * never mutates its input; untouched vertex tuples and face objects are reused
 * by identity. An edit that cannot be made is a refusal with a reason a user
 * can read.
 */
import { type Vec2 } from '../geometry/vec2';
import { type Vec3 } from '../geometry/vec3';
import {
  add,
  cross,
  distance,
  distancePointSegment2,
  distanceToPlane,
  dot,
  faceNormal,
  facePlane,
  faceVertexIndices,
  length,
  newellNormal,
  planeBasis,
  pointInPolygon2d,
  projectToPlane,
  scale,
  segmentsTouch2d,
  signedArea2,
  sub,
  toPlane2d,
} from './math3';
import { SWEEP_END, SWEEP_TOUCH, sweepReaches } from './sweep';
import { type FreeformFace, type FreeformGeometry, type Plane3 } from './types';

/** A drawn loop may leave its plane by this much (mm) and is then flattened onto it. */
export const FREEFORM_PLANAR_TOLERANCE = 0.5;
/** New points closer than this (mm) to an existing vertex reuse that vertex. */
export const FREEFORM_WELD_TOLERANCE = 0.01;
/** A push/pull shorter than this (mm) is no edit. */
export const FREEFORM_MIN_DISTANCE = 1e-6;
/** Two unit normals are perpendicular when their dot product is within this. */
const PERPENDICULAR_EPS = 1e-6;

export interface FreeformRefusal {
  ok: false;
  reason: string;
}
export interface FreeformEdit {
  ok: true;
  geometry: FreeformGeometry;
  /** Index, in `geometry.faces`, of the face the edit made or moved. */
  face: number;
}
export type FreeformResult = FreeformEdit | FreeformRefusal;

const refuse = (reason: string): FreeformRefusal => ({ ok: false, reason });

const reversed = (loop: readonly number[]): number[] => [...loop].reverse();


const faceLoops = (face: FreeformFace): number[][] => (face.holes?.length ? [face.loop, ...face.holes] : [face.loop]);

// --- loops drawn by the user ---

interface PreparedLoop {
  points: Vec3[];
  plane: Plane3;
  /** The points in `plane`'s basis. */
  flat: Vec2[];
}

/**
 * Clean and check a drawn loop: consecutive duplicates dropped, at least
 * three points, planar within tolerance (then flattened onto the plane), not
 * self-crossing. `onPlane` forces the plane (a host face); otherwise the
 * loop's own best plane is used.
 */
const prepareLoop = (raw: readonly Vec3[], onPlane?: Plane3): PreparedLoop | FreeformRefusal => {
  const clean: Vec3[] = [];
  for (const p of raw) {
    if (!p || !p.every(Number.isFinite)) return refuse('A point of the face is not a valid position.');
    if (clean.length && distance(clean[clean.length - 1], p) <= FREEFORM_WELD_TOLERANCE) continue;
    clean.push(p);
  }
  while (clean.length > 1 && distance(clean[0], clean[clean.length - 1]) <= FREEFORM_WELD_TOLERANCE) clean.pop();
  if (clean.length < 3) return refuse('A face needs at least three points.');

  let plane = onPlane;
  if (!plane) {
    const normal = newellNormal(clean);
    if (length(normal) === 0) {
      // No net area: either every point is on one line, or the loop folds over itself.
      const along = clean.map((p) => sub(p, clean[0])).find((d) => length(d) > 0) as Vec3;
      const collinear = clean.every((p) => length(cross(sub(p, clean[0]), along)) <= 1e-6 * length(along));
      return refuse(collinear ? 'The points lie on one line, so they enclose no area.' : 'Shape crosses itself.');
    }
    const origin: Vec3 = [0, 0, 0];
    for (const p of clean) for (let k = 0; k < 3; k++) origin[k] += p[k] / clean.length;
    plane = { origin, normal };
  }
  for (const p of clean) {
    if (Math.abs(distanceToPlane(plane, p)) > FREEFORM_PLANAR_TOLERANCE) {
      return refuse('The points are not in one plane.');
    }
  }
  const flatPlane = plane;
  const points = clean.map((p) => (distanceToPlane(flatPlane, p) === 0 ? p : projectToPlane(flatPlane, p)));
  const basis = planeBasis(plane);
  const flat = points.map((p) => toPlane2d(flatPlane, p, basis));
  if (Math.abs(signedArea2(flat)) < 1e-9) return refuse('The points lie on one line, so they enclose no area.');
  if (loopSelfCrosses(flat)) return refuse('Shape crosses itself.');
  return { points, plane, flat };
};

const loopSelfCrosses = (flat: readonly Vec2[]): boolean => {
  const n = flat.length;
  const tol = 1e-6;
  for (let i = 0; i < n; i++) {
    const a = flat[i];
    const b = flat[(i + 1) % n];
    // The next edge may only meet this one at their shared point.
    const c = flat[(i + 2) % n];
    if (distancePointSegment2(c, a, b) <= tol || distancePointSegment2(a, b, c) <= tol) return true;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent across the closing point
      if (segmentsTouch2d(a, b, flat[j], flat[(j + 1) % n], tol)) return true;
    }
  }
  return false;
};

/** Index of each point in `vertices`, welding to an existing vertex within tolerance; new points are appended. */
const weld = (vertices: Vec3[], points: readonly Vec3[]): number[] =>
  points.map((p) => {
    for (let i = 0; i < vertices.length; i++) if (distance(vertices[i], p) <= FREEFORM_WELD_TOLERANCE) return i;
    vertices.push(p);
    return vertices.length - 1;
  });

/** A geometry of one face through `points`. A face drawn flat on a horizontal plane looks up. */
export const newFaceGeometry = (points: readonly Vec3[]): FreeformResult =>
  addFace({ vertices: [], faces: [] }, points);

/**
 * Add a face through `points`. With a `hostFace` whose plane holds every
 * point: a loop strictly inside the host (and outside its holes) also cuts a
 * hole in the host and takes the host's normal direction, so the two faces
 * tile the host; a loop that crosses or touches the host's outline or a hole
 * is refused. Without a host (or off its plane) the face stands alone, looking
 * up when it is not vertical.
 */
export const addFace = (geom: FreeformGeometry, points: readonly Vec3[], hostFace?: number): FreeformResult => {
  const host = hostFace === undefined ? undefined : geom.faces[hostFace];
  let hostPlane: Plane3 | undefined;
  if (host && hostFace !== undefined) {
    const plane = facePlane(geom, hostFace);
    const onHost =
      length(plane.normal) > 0 &&
      points.every((p) => p && Math.abs(distanceToPlane(plane, p)) <= FREEFORM_PLANAR_TOLERANCE);
    if (onHost) hostPlane = plane;
  }

  const prepared = prepareLoop(points, hostPlane);
  if ('ok' in prepared) return prepared;
  let loopPts = prepared.points;
  let flat = prepared.flat;

  let cutsHost = false;
  if (host && hostPlane) {
    const plane = hostPlane;
    const basis = planeBasis(plane);
    const project = (loop: readonly number[]): Vec2[] => loop.map((i) => toPlane2d(plane, geom.vertices[i], basis));
    const outer = project(host.loop);
    const holes = (host.holes ?? []).map(project);
    const tol = FREEFORM_WELD_TOLERANCE;
    const touches = (ring: readonly Vec2[]): boolean =>
      flat.some((a, i) =>
        ring.some((c, j) => segmentsTouch2d(a, flat[(i + 1) % flat.length], c, ring[(j + 1) % ring.length], tol)),
      );

    if (touches(outer)) {
      return refuse('The new face crosses or touches the outline of the face it is drawn on. Draw it fully inside.');
    }
    if (holes.some(touches)) {
      return refuse('The new face crosses or touches an opening in the face it is drawn on.');
    }
    // No boundary contact: the loop is wholly in one region, so one point decides.
    const inOuter = pointInPolygon2d(flat[0], outer);
    const inHole = holes.some((h) => pointInPolygon2d(flat[0], h));
    if (inOuter && !inHole) {
      if (holes.some((h) => pointInPolygon2d(h[0], flat))) {
        return refuse('The new face surrounds an opening in the face it is drawn on.');
      }
      cutsHost = true;
    } else if (!inOuter && pointInPolygon2d(outer[0], flat)) {
      return refuse('The new face surrounds the face it is drawn on.');
    }
    // Same direction as the host: counter-clockwise about the host normal.
    if (signedArea2(flat) < 0) {
      loopPts = [...loopPts].reverse();
      flat = [...flat].reverse();
    }
  } else if (prepared.plane.normal[2] < -1e-9) {
    loopPts = [...loopPts].reverse();
  }

  const vertices = [...geom.vertices];
  const loop = weld(vertices, loopPts);
  if (new Set(loop).size !== loop.length) return refuse('Two points of the face fall on the same spot.');

  const faces = geom.faces.map((f, i) =>
    cutsHost && i === hostFace ? { ...f, holes: [...(f.holes ?? []), reversed(loop)] } : f,
  );
  faces.push({ loop });
  return { ok: true, geometry: { vertices, faces }, face: faces.length - 1 };
};

// --- push / pull ---

const REASON_REACHES =
  'That distance would push the face into or through another part of this Free form. Stop short of it.';
const REASON_FLUSH =
  'That distance would bring the face flush with, or past, the face next to it. Faces are not merged in this version: stop short of flush, or undo the recess or boss.';
const REASON_EDGE = 'That distance would carry the face past the edge of a face it touches. Stop short of it.';
const REASON_NO_DEPTH = 'There is nothing behind this face to push into. Pull it the other way.';

const loopEdges = (loop: readonly number[]): [number, number][] =>
  loop.map((a, i) => [a, loop[(i + 1) % loop.length]]);

/** True when the swept prism of `footprint`, from where it stands to `dist` along `normal`, is entered by a face of `others`. */
const sweepBlocked = (
  geom: FreeformGeometry,
  footprint: FreeformFace,
  normal: Vec3,
  dist: number,
  others: ReadonlySet<number>,
): boolean =>
  dist > 0
    ? sweepReaches(geom, footprint, normal, 0, dist + SWEEP_END, others)
    : sweepReaches(geom, footprint, normal, dist - SWEEP_END, 0, others);

/** True when another face lies back to back on `face` (same plane, opposite normal, overlapping): nothing to push into. */
const backedByFace = (geom: FreeformGeometry, face: number, normal: Vec3, others: ReadonlySet<number>): boolean => {
  const plane = facePlane(geom, face);
  const backing = new Set<number>();
  for (const g of others) {
    if (dot(faceNormal(geom, g), normal) > -1 + 1e-9) continue;
    if (Math.abs(distanceToPlane(plane, geom.vertices[geom.faces[g].loop[0]])) > SWEEP_TOUCH) continue;
    backing.add(g);
  }
  return sweepReaches(geom, geom.faces[face], normal, -SWEEP_END, SWEEP_END, backing);
};

/**
 * True when the loops of a face are a valid outline: the outer loop
 * counter-clockwise about `normal`, holes clockwise, no loop crossing itself
 * or touching another, every hole inside the outer loop and outside the others.
 */
const faceOutlineValid = (geom: FreeformGeometry, face: number, normal: Vec3): boolean => {
  const plane = facePlane(geom, face);
  if (dot(plane.normal, normal) <= 0) return false;
  const basis = planeBasis(plane);
  const rings = faceLoops(geom.faces[face]).map((loop) => loop.map((i) => toPlane2d(plane, geom.vertices[i], basis)));
  const tol = FREEFORM_WELD_TOLERANCE;
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    if (signedArea2(ring) > 0 !== (i === 0) || loopSelfCrosses(ring)) return false;
    for (let j = i + 1; j < rings.length; j++) {
      const other = rings[j];
      const touch = ring.some((a, k) =>
        other.some((c, m) => segmentsTouch2d(a, ring[(k + 1) % ring.length], c, other[(m + 1) % other.length], tol)),
      );
      if (touch) return false;
      if (i > 0 && (pointInPolygon2d(ring[0], other) || pointInPolygon2d(other[0], ring))) return false;
    }
    if (i > 0 && !pointInPolygon2d(ring[0], rings[0])) return false;
  }
  return true;
};

/**
 * Push or pull a face along its normal (positive = outward).
 *
 * SLIDE: when every edge of the face is shared with another face and every
 * other face at its vertices runs parallel to the push direction, the face's
 * vertices move and the side faces stretch; no face is added.
 *
 * EXTRUDE otherwise: the face moves onto new vertices and one quad per
 * boundary edge joins it to where it was. A loop edge is bounded when another
 * face runs along it the other way and has no partner there yet. A face whose
 * outline is not bounded all round by the faces of a shell (a lone face, a
 * face beside others in its own plane, the ring around a face drawn on it) is
 * a sheet: it keeps a cap where it stood, on its own vertices, so the result
 * is a closed prism, and pulled backwards it is turned over so the prism still
 * looks outward. An opening of a sheet that another face fills stays filled:
 * pulled forwards that face becomes the floor of a pocket and the cap runs
 * under it, pulled backwards it stays in the top and the far side is whole.
 *
 * Either way the move is refused when the volume the face sweeps reaches
 * other faces of the geometry, and a slide is refused when it would flatten
 * or turn over a face beside it.
 */
export const pushPullFace = (geom: FreeformGeometry, face: number, dist: number): FreeformResult => {
  const target = geom.faces[face];
  if (!target) return refuse('That face no longer exists.');
  if (!Number.isFinite(dist) || Math.abs(dist) < FREEFORM_MIN_DISTANCE) return refuse('Enter a distance other than zero.');
  let normal = faceNormal(geom, face);
  if (length(normal) === 0) return refuse('That face has no area to push or pull.');

  const moved = new Set(faceVertexIndices(target));
  /** Directed edge "a>b" to the other faces that run along it that way. */
  const users = new Map<string, number[]>();
  const others = new Set<number>();
  const otherVertices = new Set<number>();
  const attached: number[] = [];
  let parallelSides = true;
  for (let g = 0; g < geom.faces.length; g++) {
    if (g === face) continue;
    others.add(g);
    const other = geom.faces[g];
    for (const loop of faceLoops(other)) {
      for (const [a, b] of loopEdges(loop)) {
        const key = `${a}>${b}`;
        const list = users.get(key);
        if (list) list.push(g);
        else users.set(key, [g]);
        otherVertices.add(a);
      }
    }
    if (faceVertexIndices(other).some((v) => moved.has(v))) {
      attached.push(g);
      if (Math.abs(dot(faceNormal(geom, g), normal)) > PERPENDICULAR_EPS) parallelSides = false;
    }
  }
  const along = (a: number, b: number): number[] => users.get(`${a}>${b}`) ?? [];
  const bounded = ([a, b]: [number, number]): boolean => along(b, a).length - along(a, b).length === 1;
  const targetEdges = faceLoops(target).flatMap(loopEdges);
  const allShared = targetEdges.every(([a, b]) => along(a, b).length + along(b, a).length > 0);

  if (parallelSides && allShared) {
    // SLIDE.
    if (dist < 0 && backedByFace(geom, face, normal, others)) return refuse(REASON_NO_DEPTH);
    if (sweepBlocked(geom, target, normal, dist, others)) return refuse(REASON_REACHES);
    // A side face keeps its extent along the normal: the far end of an edge
    // that stretches may not be reached or passed.
    for (const g of attached) {
      for (const loop of faceLoops(geom.faces[g])) {
        for (const [a, b] of loopEdges(loop)) {
          if (moved.has(a) === moved.has(b)) continue;
          const h = dot(sub(geom.vertices[moved.has(a) ? b : a], geom.vertices[moved.has(a) ? a : b]), normal);
          if (Math.abs(h) <= FREEFORM_WELD_TOLERANCE) continue;
          const after = h - dist;
          if (Math.abs(after) <= FREEFORM_WELD_TOLERANCE || after > 0 !== h > 0) return refuse(REASON_FLUSH);
        }
      }
    }
    const offset = scale(normal, dist);
    const slid: FreeformGeometry = {
      vertices: geom.vertices.map((v, i) => (moved.has(i) ? add(v, offset) : v)),
      faces: [...geom.faces],
    };
    // The faces it slides along keep a valid outline (a boss wall may not leave the face the boss stands on).
    for (const g of attached) {
      const was = faceNormal(geom, g);
      if (faceOutlineValid(geom, g, was) && !faceOutlineValid(slid, g, was)) return refuse(REASON_EDGE);
    }
    return { ok: true, geometry: compactGeometry(slid), face };
  }

  // EXTRUDE.
  const outerEdges = loopEdges(target.loop);
  const boundedOuter = outerEdges.filter(bounded);
  const sheet =
    boundedOuter.length < outerEdges.length &&
    boundedOuter.every(([a, b]) => along(b, a).every((g) => Math.abs(dot(faceNormal(geom, g), normal)) > 1 - 1e-9));
  const holes = target.holes ?? [];
  const { holes: _holes, ...rest } = target;
  const vertices = [...geom.vertices];
  const faces: FreeformFace[] = [...geom.faces];

  if (!sheet) {
    // A face of a shell: the quads take its place along every edge, no cap.
    if (dist < 0 && backedByFace(geom, face, normal, others)) return refuse(REASON_NO_DEPTH);
    if (sweepBlocked(geom, target, normal, dist, others)) return refuse(REASON_REACHES);
    const offset = scale(normal, dist);
    const lifted = new Map<number, number>();
    for (const v of faceVertexIndices(target)) {
      if (lifted.has(v)) continue;
      lifted.set(v, vertices.length);
      vertices.push(add(geom.vertices[v], offset));
    }
    const lift = (loop: readonly number[]): number[] => loop.map((v) => lifted.get(v) as number);
    faces[face] = { ...rest, loop: lift(target.loop), ...(holes.length ? { holes: holes.map(lift) } : {}) };
    // Material lies to the left of every loop edge, so [a, b, b', a'] looks away
    // from it for a positive distance and into the pocket for a negative one.
    for (const [a, b] of targetEdges) faces.push({ loop: [a, b, lifted.get(b) as number, lifted.get(a) as number] });
    return { ok: true, geometry: compactGeometry({ vertices, faces }), face };
  }

  // A sheet. Pulled backwards the moving face looks the way it travels.
  const back = dist < 0;
  if (back) {
    normal = scale(normal, -1);
    dist = -dist;
  }
  const turn = (loop: number[]): number[] => (back ? reversed(loop) : loop);
  /** An opening another face fills (that face runs the other way along every edge of it). */
  const filled = holes.map((hole) => loopEdges(hole).every(bounded));
  const movingHoles = holes.filter((_, i) => !(back && filled[i])).map(turn);
  const moving: FreeformFace = { loop: turn(target.loop), ...(movingHoles.length ? { holes: movingHoles } : {}) };
  if (sweepBlocked(geom, moving, normal, dist, others)) return refuse(REASON_REACHES);

  // The prism stands on its own vertices where other faces use the sheet's.
  const own = new Map<number, number>();
  const detach = (loop: readonly number[]): void => {
    for (const v of loop) {
      if (!otherVertices.has(v) || own.has(v)) continue;
      own.set(v, vertices.length);
      vertices.push(geom.vertices[v]);
    }
  };
  detach(target.loop);
  holes.forEach((hole, i) => {
    if (!filled[i]) detach(hole);
  });
  const baseOf = (v: number): number => own.get(v) ?? v;
  const offset = scale(normal, dist);
  const lifted = new Map<number, number>();
  for (const v of faceVertexIndices(moving)) {
    if (lifted.has(v)) continue;
    lifted.set(v, vertices.length);
    vertices.push(add(geom.vertices[v], offset));
  }
  const lift = (loop: readonly number[]): number[] => loop.map((v) => lifted.get(v) as number);
  faces[face] = { ...rest, loop: lift(moving.loop), ...(movingHoles.length ? { holes: movingHoles.map(lift) } : {}) };
  for (const [a, b] of faceLoops(moving).flatMap(loopEdges)) {
    faces.push({ loop: [baseOf(a), baseOf(b), lifted.get(b) as number, lifted.get(a) as number] });
  }
  // The cap. Forwards it runs under a filled opening; backwards it is the sheet as it was.
  const capHoles = back
    ? holes.map((hole, i) => (filled[i] ? hole : hole.map(baseOf)))
    : holes.filter((_, i) => !filled[i]).map((hole) => reversed(hole).map(baseOf));
  faces.push({ loop: reversed(moving.loop).map(baseOf), ...(capHoles.length ? { holes: capHoles } : {}) });
  return { ok: true, geometry: compactGeometry({ vertices, faces }), face };
};

// --- whole-geometry edits ---

/** Drop vertices no face uses and renumber the faces. Returns the input when nothing is unused. */
export const compactGeometry = (geom: FreeformGeometry): FreeformGeometry => {
  const used = new Array<boolean>(geom.vertices.length).fill(false);
  for (const f of geom.faces) for (const v of faceVertexIndices(f)) used[v] = true;
  if (used.every(Boolean)) return geom;
  const remap = new Array<number>(geom.vertices.length).fill(-1);
  const vertices: Vec3[] = [];
  geom.vertices.forEach((v, i) => {
    if (!used[i]) return;
    remap[i] = vertices.length;
    vertices.push(v);
  });
  const renumber = (loop: readonly number[]): number[] => loop.map((v) => remap[v]);
  const faces = geom.faces.map((f) => {
    if (faceVertexIndices(f).every((v) => remap[v] === v)) return f;
    return { ...f, loop: renumber(f.loop), ...(f.holes ? { holes: f.holes.map(renumber) } : {}) };
  });
  return { vertices, faces };
};

/** Move every vertex by `delta`. Faces are reused. */
export const translateGeometry = (geom: FreeformGeometry, delta: Vec3): FreeformGeometry => ({
  vertices: geom.vertices.map((v) => add(v, delta)),
  faces: [...geom.faces],
});

/**
 * Map every vertex through `fn` (rotate, mirror, any rigid or affine map).
 * `flipWinding` reverses every loop: pass true for a map that mirrors, so the
 * faces keep looking outward.
 */
export const transformGeometry = (
  geom: FreeformGeometry,
  fn: (p: Vec3) => Vec3,
  flipWinding: boolean,
): FreeformGeometry => ({
  vertices: geom.vertices.map((v) => fn(v)),
  faces: flipWinding
    ? geom.faces.map((f) => ({ ...f, loop: reversed(f.loop), ...(f.holes ? { holes: f.holes.map(reversed) } : {}) }))
    : [...geom.faces],
});

/**
 * Clean a geometry read from a file: vertices that are not three finite
 * numbers go, loop indices that point at no vertex go, a face left with fewer
 * than three distinct vertices goes, a hole with any bad index or fewer than
 * three distinct vertices goes, then unused vertices go. Returns the input
 * itself when it is already clean.
 */
export const validateGeometry = (geom: FreeformGeometry): FreeformGeometry => {
  const rawVertices: unknown[] = Array.isArray(geom?.vertices) ? geom.vertices : [];
  const rawFaces: unknown[] = Array.isArray(geom?.faces) ? geom.faces : [];
  let changed = rawVertices !== geom?.vertices || rawFaces !== geom?.faces;

  const valid = rawVertices.map(
    (v) => Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === 'number' && Number.isFinite(c)),
  );
  const inRange = (i: unknown): i is number => typeof i === 'number' && Number.isInteger(i) && valid[i] === true;
  /** Drop repeats that follow each other (also across the closing point). */
  const collapse = (loop: number[]): number[] =>
    loop.filter((v, i) => v !== loop[(i + loop.length - 1) % loop.length]);

  const faces: FreeformFace[] = [];
  for (const raw of rawFaces) {
    const f = raw as Partial<FreeformFace> | null;
    if (!f || !Array.isArray(f.loop)) {
      changed = true;
      continue;
    }
    const loop = collapse(f.loop.filter(inRange));
    if (new Set(loop).size < 3) {
      changed = true;
      continue;
    }
    const loopSame = loop.length === f.loop.length;
    let holes: number[][] | undefined;
    let holesSame = f.holes === undefined || Array.isArray(f.holes);
    if (Array.isArray(f.holes)) {
      holes = [];
      for (const h of f.holes) {
        const ok = Array.isArray(h) && h.every(inRange) && new Set(h).size >= 3 && collapse(h).length === h.length;
        if (ok) holes.push(h);
        else holesSame = false;
      }
    }
    if (loopSame && holesSame) {
      faces.push(f as FreeformFace);
      continue;
    }
    changed = true;
    const { holes: _dropped, ...rest } = f as FreeformFace;
    faces.push({ ...rest, loop, ...(holes?.length ? { holes } : {}) });
  }

  if (!changed && valid.every(Boolean)) return compactGeometry(geom);
  // No face uses an invalid vertex any more, so compaction drops them all.
  return compactGeometry({ vertices: rawVertices as Vec3[], faces });
};

/**
 * True when the faces bound a closed, consistently wound solid: every edge is
 * used by exactly two faces, once in each direction.
 */
export const isClosedSolid = (geom: FreeformGeometry): boolean => {
  if (geom.faces.length < 4) return false;
  const count = new Map<string, number>();
  for (const f of geom.faces) {
    for (const loop of faceLoops(f)) {
      for (let i = 0; i < loop.length; i++) {
        const key = `${loop[i]}>${loop[(i + 1) % loop.length]}`;
        count.set(key, (count.get(key) ?? 0) + 1);
      }
    }
  }
  for (const [key, n] of count) {
    if (n !== 1) return false;
    const [a, b] = key.split('>');
    if (count.get(`${b}>${a}`) !== 1) return false;
  }
  return true;
};
