/**
 * The planes of glass and water in a model, and which of them become mirrors.
 * Geometry and bookkeeping only: no renderer, no React.
 *
 * A pane is a flat see-through face. Faces of any number of elements that lie
 * in one plane and look the same way share one mirror, so a glazed front costs
 * one extra drawing of the scene however many panes it has.
 */
import * as THREE from 'three';

/** Faces nearer than this to one plane share it (mm). */
export const PLANE_TOL = 5;
/** Cosine of the largest angle between the normals of faces in one plane (0.2 degrees). */
export const PLANE_COS = Math.cos((0.2 * Math.PI) / 180);
/** A closed pane or see-through wall is at most this thick (mm); further apart, two faces are two sheets. */
export const MAX_THICKNESS = 500;
/** Panes this near to a mirror plane, looking the same way, show its image (mm): a door leaf beside fixed glass. */
export const PLANE_REACH = 150;
/** Glass smaller than this in one plane is no mirror (mm2). */
export const MIN_GLASS_AREA = 0.25e6;
/** Water smaller than this in one plane is no mirror (mm2). */
export const MIN_WATER_AREA = 4e6;
/** Planes kept per mesh and per scene, largest first: curved glass has a plane per facet. */
const MAX_PLANES = 256;

export type PlaneKind = 'glass' | 'water';

/** Flat faces in one plane, looking the same way. */
export interface FacePlane {
  kind: PlaneKind;
  /** Unit normal, out of the body. */
  normal: THREE.Vector3;
  /** normal . point of the plane. */
  d: number;
  /** Area of the faces (mm2). */
  area: number;
  /** Convex outline round the faces, anticlockwise about the normal. */
  corners: THREE.Vector3[];
}

/** A plane that can be a mirror, with an id that survives model edits. */
export interface MirrorPlane extends FacePlane {
  id: number;
}

/** Axes in the plane: along the ground, and up the pane. */
const axesOf = (n: THREE.Vector3): [THREE.Vector3, THREE.Vector3] => {
  const u = Math.abs(n.z) > 0.999 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(-n.y, n.x, 0).normalize();
  return [u, new THREE.Vector3().crossVectors(n, u).normalize()];
};

type P2 = [number, number];

/** Convex hull, anticlockwise (A. M. Andrew's monotone chain). */
export const convexHull = (points: P2[]): P2[] => {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (from: P2[]): P2[] => {
    const out: P2[] = [];
    for (const c of from) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 1e-3) break;
        out.pop();
      }
      out.push(c);
    }
    return out.slice(0, -1);
  };
  return p.length < 3 ? p : [...half(p), ...half(p.reverse())];
};

/** Points collected before they are reduced to their hull. */
const HULL_BATCH = 600;

class PlaneBuilder {
  readonly u: THREE.Vector3;
  readonly v: THREE.Vector3;
  area = 0;
  private points: P2[] = [];

  constructor(
    readonly kind: PlaneKind,
    readonly normal: THREE.Vector3,
    readonly d: number,
  ) {
    [this.u, this.v] = axesOf(normal);
  }

  holds(kind: PlaneKind, n: THREE.Vector3, points: readonly THREE.Vector3[]): boolean {
    if (kind !== this.kind || n.dot(this.normal) < PLANE_COS) return false;
    for (const p of points) if (Math.abs(this.normal.dot(p) - this.d) > PLANE_TOL) return false;
    return true;
  }

  add(points: readonly THREE.Vector3[], area: number): void {
    this.area += area;
    for (const p of points) this.points.push([this.u.dot(p), this.v.dot(p)]);
    if (this.points.length > HULL_BATCH) this.points = convexHull(this.points);
  }

  build(): FacePlane {
    const at = ([a, b]: P2) => new THREE.Vector3().copy(this.normal).multiplyScalar(this.d).addScaledVector(this.u, a).addScaledVector(this.v, b);
    return {
      kind: this.kind,
      normal: this.normal,
      d: this.d,
      area: this.area,
      corners: convexHull(this.points).map(at),
    };
  }
}

const largestFirst = (a: { area: number }, b: { area: number }) => b.area - a.area;

/**
 * Groups triangles by plane. `corner(i, out)` writes corner `i` (three per
 * triangle) in world space; `keep` says whether triangle `t` is drawn.
 */
export const planesOfTriangles = (
  triangles: number,
  corner: (i: number, out: THREE.Vector3) => void,
  keep: (t: number) => boolean = () => true,
): FacePlane[] => {
  const kind: PlaneKind = 'glass';
  const groups: PlaneBuilder[] = [];
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const n = new THREE.Vector3();
  let last = null as PlaneBuilder | null;
  for (let t = 0; t < triangles; t++) {
    if (!keep(t)) continue;
    corner(t * 3, p[0]);
    corner(t * 3 + 1, p[1]);
    corner(t * 3 + 2, p[2]);
    n.crossVectors(e1.subVectors(p[1], p[0]), e2.subVectors(p[2], p[0]));
    const twice = n.length();
    if (!(twice > 1)) continue;
    n.divideScalar(twice);
    let g = last?.holds(kind, n, p) ? last : groups.find((x) => x.holds(kind, n, p));
    if (!g) {
      if (groups.length >= MAX_PLANES) continue;
      groups.push((g = new PlaneBuilder(kind, n.clone(), n.dot(p[0]))));
    }
    g.add(p, twice / 2);
    last = g;
  }
  return groups.map((g) => g.build());
};

/** The level faces looking up, as water. */
export const waterPlanes = (planes: readonly FacePlane[]): FacePlane[] =>
  planes.filter((p) => p.normal.z >= PLANE_COS).map((p) => ({ ...p, kind: 'water' }));

/** Whether a body is a sheet of water by its shape: mostly one large level face (and its underside). */
export const liesFlat = (planes: readonly FacePlane[]): boolean => {
  let all = 0;
  let up = 0;
  for (const p of planes) {
    all += p.area;
    if (p.normal.z >= PLANE_COS) up += p.area;
  }
  return up >= MIN_WATER_AREA && up >= all * 0.4;
};

const overlap = (a: FacePlane, b: FacePlane): boolean => {
  const [u, v] = axesOf(a.normal);
  for (const axis of [u, v]) {
    const span = (f: FacePlane) => {
      const s = f.corners.map((c) => axis.dot(c));
      return [Math.min(...s), Math.max(...s)];
    };
    const [a0, a1] = span(a);
    const [b0, b1] = span(b);
    if (Math.min(a1, b1) - Math.max(a0, b0) < Math.min(a1 - a0, b1 - b0) / 2) return false;
  }
  return true;
};

/** The other side of a pane one face thick: the same plane seen from behind. */
const flipped = (f: FacePlane): FacePlane => ({ ...f, normal: f.normal.clone().negate(), d: -f.d, corners: [...f.corners].reverse() });

/** True when `f` is one face of a closed body: another face looks the opposite way just behind it. */
const hasBack = (f: FacePlane, all: readonly FacePlane[]): boolean =>
  all.some((g) => {
    if (g === f || g.kind !== 'glass' || g.normal.dot(f.normal) > -PLANE_COS) return false;
    const thickness = f.d + g.d;
    return thickness > 0.5 && thickness < MAX_THICKNESS && overlap(f, g);
  });

/**
 * One list of mirror planes from the planes of every mesh: merged across
 * meshes, small ones dropped, sheets given their second side. A plane that was
 * in `before` keeps its id.
 */
export const mergePlanes = (lists: readonly (readonly FacePlane[])[], before: readonly MirrorPlane[], nextId: () => number): MirrorPlane[] => {
  const groups: PlaneBuilder[] = [];
  for (const f of lists.flat().sort(largestFirst)) {
    let g = groups.find((x) => x.holds(f.kind, f.normal, f.corners));
    if (!g) {
      if (groups.length >= MAX_PLANES) continue;
      groups.push((g = new PlaneBuilder(f.kind, f.normal, f.d)));
    }
    g.add(f.corners, f.area);
  }
  const faces = groups.map((g) => g.build());
  const planes: FacePlane[] = [];
  for (const f of faces) {
    if (f.area < (f.kind === 'water' ? MIN_WATER_AREA : MIN_GLASS_AREA)) continue;
    planes.push(f);
    if (f.kind === 'glass' && !hasBack(f, faces)) planes.push(flipped(f));
  }
  const taken = new Set<number>();
  return planes.map((f) => {
    const old = before.find((b) => !taken.has(b.id) && b.kind === f.kind && b.normal.dot(f.normal) > PLANE_COS && Math.abs(b.d - f.d) < PLANE_TOL);
    const id = old?.id ?? nextId();
    taken.add(id);
    return { ...f, id };
  });
};

/** Part of the picture, 0..1 from the bottom left. */
export interface ScreenRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The part of a flat polygon inside the picture of `viewProjection`, its corners in the picture's own measure, or null when it is out of view. */
const inPicture = (corners: readonly THREE.Vector3[], viewProjection: THREE.Matrix4): P2[] | null => {
  let poly = corners.map((c) => new THREE.Vector4(c.x, c.y, c.z, 1).applyMatrix4(viewProjection));
  const sides: ((p: THREE.Vector4) => number)[] = [(p) => p.w - 1e-3, (p) => p.w + p.x, (p) => p.w - p.x, (p) => p.w + p.y, (p) => p.w - p.y];
  for (const side of sides) {
    const next: THREE.Vector4[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const da = side(a);
      const db = side(b);
      if (da >= 0) next.push(a);
      if (da >= 0 !== db >= 0) next.push(a.clone().lerp(b, da / (da - db)));
    }
    poly = next;
    if (poly.length < 3) return null;
  }
  return poly.map((p) => [p.x / p.w / 2 + 0.5, p.y / p.w / 2 + 0.5]);
};

/**
 * Where a flat polygon shows in the picture of `viewProjection`: its box and
 * the share of the picture it covers, or null when it is out of view.
 */
export const polygonOnScreen = (corners: readonly THREE.Vector3[], viewProjection: THREE.Matrix4): { box: ScreenRect; cover: number } | null => {
  const poly = inPicture(corners, viewProjection);
  if (!poly) return null;
  const box = { x0: 1, y0: 1, x1: 0, y1: 0 };
  let twice = 0;
  poly.forEach(([x, y], i) => {
    const [x2, y2] = poly[(i + 1) % poly.length];
    twice += x * y2 - x2 * y;
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x);
    box.y1 = Math.max(box.y1, y);
  });
  const cover = Math.abs(twice) / 2;
  return cover > 0 ? { box, cover } : null;
};

/** The eye must stand this far in front of a plane to see a mirror in it (mm). */
export const MIN_EYE_DISTANCE = 20;
/** What a mirror seen through other glass is worth beside one in plain view. */
const THROUGH_GLASS = 0.06;
/**
 * Water counts as outside the window only for an eye behind that window: in full where the line of sight meets the
 * glass this near (mm), not at all from the second on. A glass screen far off in a garden takes nothing from a lake.
 */
const WINDOW_NEAR = 15000;
const WINDOW_FAR = 30000;
/**
 * What water is worth beside glass, through a window as much as outdoors. It takes no pane's place (it has a
 * mirror of its own), and without one, or with half of one, its far bank is only guessed at, however narrow the
 * strip of water is. Which of two waters gets the one mirror is another question: there a window counts
 * (`claim`), or a lake outside would take the mirror of the pool one stands beside.
 */
const WATER_WORTH = 4;

export interface Candidate {
  id: number;
  plane: MirrorPlane;
  box: ScreenRect;
  /** How much the picture gains from this mirror: how strongly it shows. */
  score: number;
  /** What it weighs against the others when there are more planes than mirrors. */
  claim: number;
  /** Of waters that want one mirror: false while `claim` is a guess or an answer from another view. */
  sure?: boolean;
}

/** Area of a flat convex outline. */
const outlineArea = (corners: readonly THREE.Vector3[]): number => {
  const sum = new THREE.Vector3();
  for (let i = 1; i + 1 < corners.length; i++) sum.add(corners[i].clone().sub(corners[0]).cross(corners[i + 1].clone().sub(corners[0])));
  return sum.length() / 2;
};

/** How far from `eye` the line to `p` passes through the outline of `f`; Infinity where it does not. */
const crossing = (f: FacePlane, eye: THREE.Vector3, p: THREE.Vector3): number => {
  const a = f.normal.dot(eye) - f.d;
  const b = f.normal.dot(p) - f.d;
  if (a <= MIN_EYE_DISTANCE || b >= -MIN_EYE_DISTANCE) return Infinity;
  const at = eye.clone().lerp(p, a / (a - b));
  const inside = f.corners.every((c, i) => {
    const next = f.corners[(i + 1) % f.corners.length];
    return next.clone().sub(c).cross(at.clone().sub(c)).dot(f.normal) >= 0;
  });
  return inside ? at.distanceTo(eye) : Infinity;
};

const around = (a: ScreenRect, b: ScreenRect): ScreenRect => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

/** Places of one water looked at for how much of it shows. */
export const SIGHT_PLACES = 24;

/** Places spread evenly over the part of the picture that a flat face covers, as points of its plane. */
export const placesInPicture = (plane: FacePlane, eye: THREE.Vector3, viewProjection: THREE.Matrix4): THREE.Vector3[] => {
  const poly = inPicture(plane.corners, viewProjection);
  if (!poly) return [];
  const [a, ...rest] = poly;
  const fan = rest.slice(1).map((c, i) => {
    const b = rest[i];
    return { b, c, area: Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) };
  });
  const all = fan.reduce((sum, t) => sum + t.area, 0);
  if (!(all > 0)) return [];
  const back = viewProjection.clone().invert();
  const out: THREE.Vector3[] = [];
  let t = 0;
  let before = 0;
  for (let i = 0; i < SIGHT_PLACES; i++) {
    const at = ((i + 0.5) / SIGHT_PLACES) * all;
    while (t < fan.length - 1 && before + fan[t].area < at) before += fan[t++].area;
    const { b, c, area } = fan[t];
    // Along the triangle by its area, across it in steps of the golden ratio: no two places in a row.
    const s = Math.sqrt(1 - Math.min(1, Math.max(0, (at - before) / area)));
    const w = ((i + 1) * 0.6180339887) % 1;
    const [x, y] = [0, 1].map((k) => a[k] * (1 - s) + (b[k] * (1 - w) + c[k] * w) * s);
    const way = new THREE.Vector3(2 * x - 1, 2 * y - 1, 0).applyMatrix4(back).sub(eye);
    const far = (plane.d - plane.normal.dot(eye)) / plane.normal.dot(way);
    if (far > 0 && Number.isFinite(far)) out.push(way.multiplyScalar(far).add(eye));
  }
  return out;
};

/**
 * Says how much of a water truly shows: the mean over its places of what each is worth (0 to 1), nothing for one
 * that something hides; `sure` when that is so from where the eye is now. Undefined while nobody knows.
 */
export type WaterShare = (water: MirrorPlane, places: readonly THREE.Vector3[], worth: readonly number[]) => { share: number; sure: boolean } | undefined;

/** The planes that face the eye and show in the picture, with what each is worth. Without `share`, nothing but the picture's edge hides water. */
export const mirrorCandidates = (planes: readonly MirrorPlane[], eye: THREE.Vector3, viewProjection: THREE.Matrix4, share?: WaterShare): Candidate[] => {
  const facing = planes.filter((p) => p.normal.dot(eye) - p.d > MIN_EYE_DISTANCE);
  const leads = mirrorLeads(facing);
  const out = new Map<number, Candidate>();
  const mid = new THREE.Vector3();
  for (const plane of facing) {
    const shown = polygonOnScreen(plane.corners, viewProjection);
    if (!shown) continue;
    mid.set(0, 0, 0);
    for (const c of plane.corners) mid.addScaledVector(c, 1 / plane.corners.length);
    const size = outlineArea(plane.corners);
    const fill = size > 0 ? Math.min(1, plane.area / size) : 0;
    const cos = (plane.normal.dot(eye) - plane.d) / Math.max(1, eye.distanceTo(mid));
    const reflects = 0.3 + 0.7 * Math.pow(1 - Math.min(1, cos), 2);
    const through = (p: THREE.Vector3): number => {
      let near = Infinity;
      for (const f of facing) if (f !== plane && f.kind === 'glass') near = Math.min(near, crossing(f, eye, p));
      if (plane.kind === 'glass') return near < Infinity ? THROUGH_GLASS : 1;
      return THREE.MathUtils.lerp(THROUGH_GLASS, 1, THREE.MathUtils.smoothstep(near, WINDOW_NEAR, WINDOW_FAR));
    };
    const gain = shown.cover * fill * reflects;
    let score = gain * WATER_WORTH;
    let claim: number;
    let sure: boolean | undefined;
    if (plane.kind === 'water') {
      // One line to the middle of a lake says nothing of the part that shows in a window.
      const places = placesInPicture(plane, eye, viewProjection);
      const worth = places.map(through);
      const known = share?.(plane, places, worth);
      claim = gain * (known?.share ?? (places.length ? worth.reduce((sum, w) => sum + w, 0) / places.length : 1));
      if (share) sure = known?.sure ?? false;
    } else score = claim = gain * through(mid);
    const lead = leads.get(plane)!;
    const known = out.get(lead.id);
    if (known) Object.assign(known, { score: known.score + score, claim: known.claim + claim, box: around(known.box, shown.box) });
    else out.set(lead.id, { id: lead.id, plane: lead, box: shown.box, score, claim, sure });
  }
  return [...out.values()];
};

/**
 * For each plane the one whose mirror it shows: the largest of the panes a hand
 * apart that look the same way. Read from the model alone, not from the
 * picture, so a mirror does not change hands while the view turns.
 */
export const mirrorLeads = (planes: readonly MirrorPlane[]): Map<MirrorPlane, MirrorPlane> => {
  const leads: MirrorPlane[] = [];
  const of = new Map<MirrorPlane, MirrorPlane>();
  for (const p of [...planes].sort((a, b) => b.area - a.area || a.id - b.id)) {
    const lead = p.kind === 'glass' ? leads.find((l) => l.kind === 'glass' && l.normal.dot(p.normal) > PLANE_COS && Math.abs(l.d - p.d) < PLANE_REACH) : undefined;
    if (!lead) leads.push(p);
    of.set(p, lead ?? p);
  }
  return of;
};

/** One mirror in use: which plane it shows and how far it is faded in. */
export interface MirrorSlot {
  id: number | null;
  /** 0: only the sky shows in the glass; 1: the mirror does. */
  fade: number;
  /** Fading out to make room for a better plane. */
  leaving: boolean;
}

export const emptySlot = (): MirrorSlot => ({ id: null, fade: 0, leaving: false });

/** A plane becomes a mirror from this score, and stops below the second. */
export const SCORE_ON = 0.004;
export const SCORE_OFF = 0.002;
/** A mirror faded in no further than this is not worth drawing: nobody sees it, and it costs as much as a strong one. */
export const FAINT = 0.06;
/** A plane takes over a mirror only when it is worth this much more. */
export const TAKE_OVER = 1.35;
/** Time of a full fade (ms). */
export const FADE_MS = 160;

/** How far a mirror of this worth is faded in: a plane turning away goes gently, however fast the orbit. */
const strengthOf = (score: number): number => {
  const t = Math.min(1, Math.max(0, (score - SCORE_OFF) / (2 * SCORE_ON - SCORE_OFF)));
  return t * t * (3 - 2 * t);
};

/**
 * Moves the slots one frame on: keeps planes that are still worth drawing,
 * fades out one that a clearly better plane replaces, fades the new one in.
 * `dt` is the time since the last frame, so after a rest everything settles at
 * once. While nobody is sure which of two waters is worth more, what was
 * decided stands. Returns true while a fade runs (another frame is needed).
 */
export const stepSlots = (slots: MirrorSlot[], candidates: readonly Candidate[], dt: number): boolean => {
  const score = new Map(candidates.map((c) => [c.id, c.score]));
  const claim = new Map(candidates.map((c) => [c.id, c.claim]));
  const scoreOf = (s: MirrorSlot): number => (s.id === null ? 0 : score.get(s.id) ?? 0);
  const claimOf = (s: MirrorSlot): number => (s.id === null ? 0 : claim.get(s.id) ?? 0);
  const unsure = new Set(candidates.filter((c) => c.sure === false).map((c) => c.id));
  const free = (s: MirrorSlot) => Object.assign(s, emptySlot());
  // Out of view or seen from behind: nothing left to fade.
  for (const s of slots) if (s.id !== null && !score.has(s.id)) free(s);
  const targetOf = (s: MirrorSlot): number => (s.leaving ? 0 : strengthOf(scoreOf(s)));
  let time = dt;
  // Two passes: one plane can fade out and the next one in within a long pause.
  for (let pass = 0; pass < 2; pass++) {
    const waiting = candidates.filter((c) => c.score >= SCORE_ON && !slots.some((s) => s.id === c.id)).sort((a, b) => b.claim - a.claim);
    const held = slots.filter((s) => s.id !== null).sort((a, b) => claimOf(a) - claimOf(b));
    const going = held.filter((s) => s.leaving);
    for (const s of held) s.leaving = scoreOf(s) < SCORE_OFF;
    for (const s of slots) if (s.id === null && waiting.length) Object.assign(s, { id: waiting.shift()!.id, fade: 0, leaving: false });
    const better = waiting.filter((c) => c.sure !== false);
    for (const s of held) {
      const next = better[0];
      const goes = going.includes(s);
      // A water that has begun to go goes, unless it is worth more again: answers of the card waver a little.
      const takes = next && !unsure.has(s.id!) ? next.claim > claimOf(s) * (goes && next.sure ? 1 : TAKE_OVER) : goes && unsure.size > 0 && waiting.length > 0;
      if (!takes) break;
      s.leaving = true;
      better.shift();
    }
    const gone = slots.filter((s) => s.leaving && s.fade * FADE_MS <= time + 1e-3);
    const spent = gone.length && pass === 0 ? Math.min(time, Math.max(...gone.map((s) => s.fade * FADE_MS))) : time;
    for (const s of slots) {
      if (s.id === null) continue;
      const by = targetOf(s) - s.fade;
      s.fade += Math.sign(by) * Math.min(Math.abs(by), spent / FADE_MS);
    }
    time -= spent;
    gone.forEach(free);
    if (!gone.length) break;
  }
  const open = slots.some((s) => s.id === null) && candidates.some((c) => c.score >= SCORE_ON && !slots.some((s) => s.id === c.id));
  return open || slots.some((s) => s.id !== null && (s.leaving || Math.abs(targetOf(s) - s.fade) > 1e-3));
};
