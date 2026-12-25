/**
 * Railings and balustrades (v95; gap G07, decision D7): a coded path element.
 * A railing stores a plan path, a height and a type; everything it draws is
 * derived on read:
 *
 *  - **Path and walking surface** (`resolveRailingPath`): a free railing runs
 *    on its own path at its storey (+ base offset). A stair-hosted railing runs
 *    along one side of the flight, inset from the edge, its walking surface the
 *    pitch line (the line through the nosings). A slab-hosted railing runs
 *    around the slab outline, inset, on the slab top.
 *  - **Layout** (`railingLayout`): posts at every corner and end plus enough
 *    in between that no bay is longer than the post spacing; balusters in each
 *    bay at their centres spacing, the row centred so both end gaps come out
 *    at most the regular gap; the largest clear gap, for the 125 mm check the
 *    Australian NCC sets for balustrades.
 *  - **Bodies** (`railingParts`): posts, a top rail (and a bottom rail for
 *    balusters), balusters, glass panels or a solid low wall, as closed boxes
 *    with outward winding. The section engine, 3D and elevations draw these.
 *  - **Plan** (`railingPlan`): the rail (or wall) outline and the posts.
 *
 * Heights are plumb. On a stair the height is measured above the pitch line:
 * 865 mm is the stair figure the NCC uses, 1000 mm the default elsewhere.
 *
 * Pure core: no React, no three.js.
 */
import { makeId, baseZOfExtrusion, levelOfExtrusion, profileRing } from './model';
import {
  LEVEL_0_ID,
  RAILING_TYPES,
  RENOVATION_STATUSES,
  type Id,
  type Level,
  type Railing,
  type RailingHost,
  type RailingType,
  type SceneModel,
} from './types';
import type { Vec2 } from './geometry/vec2';
import type { MeshData } from './mesh/extrude';
import { signedPolygonArea } from './geometry/polygon';
import { offsetPolyline } from './wall/outline';
import { resolveStair, stairHomeLevel } from './stairs/resolve';
import { resolveHeight } from './mesh/height';
import { RecordedMemo } from './deps/recordedMemo';
import type { Writes } from './modelWriter';

/** Default height above a floor or slab (mm). */
export const RAILING_DEFAULT_HEIGHT = 1000;
/** Default height above a stair's pitch line (mm), the NCC figure for stairs. */
export const RAILING_STAIR_HEIGHT = 865;
/** Largest clear gap between balusters (mm), the NCC limit for balustrades. */
export const RAILING_MAX_GAP = 125;
/** Default baluster centres (mm): a 20 mm baluster leaves a 90 mm gap. */
export const RAILING_DEFAULT_BALUSTER_SPACING = 110;
/** Default largest distance between post centres (mm). */
export const RAILING_DEFAULT_POST_SPACING = 1500;
/** Default distance of a hosted railing inside the host's edge (mm). */
export const RAILING_DEFAULT_INSET = 50;

/** Part sizes (mm). */
export const RAILING_POST_SIZE = 50;
export const RAILING_RAIL_WIDTH = 50;
export const RAILING_RAIL_DEPTH = 40;
export const RAILING_BALUSTER_SIZE = 20;
/** Bottom rail: from 60 to 100 above the walking surface, so the gap under it is 60. */
export const RAILING_BOTTOM_RAIL_Z = 60;
export const RAILING_BOTTOM_RAIL_DEPTH = 40;
export const RAILING_PANEL_THICKNESS = 12;
export const RAILING_PANEL_BOTTOM = 100;
/** Clear gap between a glass panel and the posts either side (mm). */
export const RAILING_PANEL_GAP = 10;
export const RAILING_SOLID_THICKNESS = 100;

/** Smallest height (mm) and post spacing a patch accepts. */
const MIN_HEIGHT = 200;
const MIN_POST_SPACING = 200;

/** Clear glass when the railing names no panel material. */
export const RAILING_GLASS_COLOR = '#a9cfe0';
export const RAILING_GLASS_OPACITY = 0.35;

export const RAILING_TYPE_LABELS: Record<RailingType, string> = {
  balusters: 'Balusters',
  glass: 'Glass panels',
  solid: 'Solid',
};

export const railingsOf = (m: Pick<SceneModel, 'railings'>): Railing[] => Object.values(m.railings ?? {});

type HomeModel = Pick<SceneModel, 'levels' | 'stairs' | 'extrusions'>;

/**
 * The storey a railing belongs to. A hosted railing whose host exists takes
 * the host's storey (so it follows a stair or slab moved to another storey);
 * a free railing, or one whose host is gone, takes its own, else the ground
 * storey. Null = none of these exists.
 */
export const railingHomeLevel = (m: HomeModel, r: Pick<Railing, 'levelId' | 'host'>): Level | null => {
  const host = r.host;
  if (host?.kind === 'stair') {
    const st = m.stairs?.[host.stairId];
    if (st) return stairHomeLevel(m, st);
  } else if (host?.kind === 'slab') {
    const ex = m.extrusions?.[host.extrusionId];
    if (ex) return m.levels[ex.levelId ?? LEVEL_0_ID] ?? m.levels[LEVEL_0_ID] ?? null;
  }
  return m.levels[r.levelId ?? LEVEL_0_ID] ?? m.levels[LEVEL_0_ID] ?? null;
};

/** Is the railing drawn on the plan of `levelId`? On its home storey only. */
export const railingOnStorey = (m: HomeModel, r: Railing, levelId: Id): boolean =>
  railingHomeLevel(m, r)?.id === levelId;

export const railingBalusterSpacing = (r: Pick<Railing, 'balusterSpacing'>): number =>
  typeof r.balusterSpacing === 'number' && r.balusterSpacing > RAILING_BALUSTER_SIZE ? r.balusterSpacing : RAILING_DEFAULT_BALUSTER_SPACING;
export const railingPostSpacing = (r: Pick<Railing, 'postSpacing'>): number =>
  typeof r.postSpacing === 'number' && r.postSpacing >= MIN_POST_SPACING ? r.postSpacing : RAILING_DEFAULT_POST_SPACING;
export const railingInset = (r: Pick<Railing, 'inset'>): number =>
  typeof r.inset === 'number' && Number.isFinite(r.inset) ? r.inset : RAILING_DEFAULT_INSET;

// ── Path and walking surface ─────────────────────────────────────────────────

/** A railing's resolved plan path and the absolute Z of the walking surface under each point. */
export interface RailingPath {
  path: Vec2[];
  /** Absolute Z (mm) of the walking surface at each path point; linear between them. */
  floor: number[];
  closed: boolean;
  /** Where the path came from: the host, or the stored path (free, or a host that is gone). */
  source: 'stair' | 'slab' | 'stored';
  /**
   * Absolute Z (mm) a post stands on at distance `d` along the path, when it
   * differs from the walking surface: a stair's tread under the pitch line.
   */
  footAt?: (d: number) => number;
}

const finitePt = (p: unknown): p is Vec2 => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** Stair frame data a stair railing reads: placement, width, run and the pitch line. Null when the stair draws nothing. */
const stairRun = (m: Pick<SceneModel, 'levels' | 'stairs'>, stairId: Id) => {
  const s = m.stairs?.[stairId];
  if (!s) return null;
  const resolved = resolveStair(m, s);
  const { runLength: run, riserHeight: rh, rise, baseZ, risers, pitch } = resolved.metrics;
  if (resolved.source !== 'seed' || !(run > 0) || !(rh > 0)) return null;
  const width = typeof s.params.width === 'number' && s.params.width > 0 ? s.params.width : 900;
  const cos = Math.cos(s.rotation);
  const sin = Math.sin(s.rotation);
  const [px, py] = s.position;
  const place = (x: number, y: number): Vec2 => [px + x * cos - y * sin, py + x * sin + y * cos];
  // The pitch line runs through the nosings: the first at (0, rh), the arrival edge at (run, rise).
  // A flight whose risers or goings differ gives that line itself, with a bend at its top tread.
  const nosings: Vec2[] = pitch?.nosings ?? [[0, rh], [run, rise]];
  const pitchZ = (x: number): number => {
    if (!pitch) return baseZ + rh + (x / run) * (rise - rh);
    const k = Math.max(1, nosings.findIndex((q, i) => i > 0 && x <= q[0] + 1e-6));
    const [a, b] = [nosings[k - 1], nosings[k]];
    return baseZ + a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
  };
  // Riser faces stand at i x going, tread tops at (i + 1) x riser height: the
  // tread under x. A nosing (x on a riser face) counts the tread above it.
  const going = risers > 1 ? run / (risers - 1) : run;
  const treadZ = (x: number): number => {
    if (pitch) return x >= run - 1e-6 ? baseZ + rise : baseZ + nosings[0][1] + rh * Math.min(Math.max(0, Math.floor(x / pitch.going + 1e-6)), pitch.treads - 1);
    if (!(going > 0)) return pitchZ(x);
    const i = Math.min(Math.max(0, Math.floor(x / going + 1e-6)), Math.max(0, risers - 1));
    return baseZ + rh * (i + 1);
  };
  return { stair: s, width, run, place, pitchZ, treadZ, bends: nosings.map((q) => q[0]) };
};

/** The stair-hosted path: one side of the flight, `inset` inside its edge, along the pitch line. */
const stairPath = (m: Pick<SceneModel, 'levels' | 'stairs'>, host: Extract<RailingHost, { kind: 'stair' }>, inset: number): RailingPath | null => {
  const run = stairRun(m, host.stairId);
  if (!run) return null;
  const half = Math.max(0, run.width / 2 - inset);
  const y = host.side === 'left' ? half : -half;
  return {
    path: run.bends.map((x) => run.place(x, y)),
    floor: run.bends.map(run.pitchZ),
    closed: false,
    source: 'stair',
    footAt: (d) => Math.min(run.treadZ(d), run.pitchZ(d)),
  };
};

/** The slab-hosted path: around the slab outline, `inset` inside it, on the slab top. */
const slabPath = (m: SceneModel, extrusionId: Id, inset: number): RailingPath | null => {
  const ex = m.extrusions[extrusionId];
  if (!ex) return null;
  let ring = profileRing(m, ex.outerProfileId);
  if (ring.length < 3) return null;
  if (signedPolygonArea(ring) < 0) ring = [...ring].reverse();
  // Counter-clockwise: the left of each edge is inside, so a positive offset insets.
  const loop = offsetPolyline([...ring, ring[0]], inset);
  const path = loop.slice(0, -1);
  const top = baseZOfExtrusion(m, extrusionId) + resolveHeight(m, ex);
  return { path, floor: path.map(() => top), closed: true, source: 'slab' };
};

/**
 * The path a railing draws along and the walking surface under it. A host
 * that is gone or draws nothing gives the stored path, flat at the home
 * storey + base offset.
 */
export const resolveRailingPath = (m: SceneModel, r: Railing): RailingPath | null => {
  const inset = railingInset(r);
  if (r.host?.kind === 'stair') {
    const p = stairPath(m, r.host, inset);
    if (p) return p;
  } else if (r.host?.kind === 'slab') {
    const p = slabPath(m, r.host.extrusionId, inset);
    if (p) return p;
  }
  const path = (Array.isArray(r.path) ? r.path : []).filter(finitePt).map((p): Vec2 => [p[0], p[1]]);
  if (path.length < 2) return null;
  const z = (railingHomeLevel(m, r)?.elevation ?? 0) + (r.baseOffset ?? 0);
  const closed = !!r.closed && path.length >= 3;
  return { path, floor: path.map(() => z), closed, source: 'stored' };
};

/**
 * The commit's pass: a railing on a slab edge goes with the slab this edit
 * deleted (`before` is the model it started from), in the same undo step, as a
 * stair takes its railings (state/slices/stairs.ts). Every way a slab goes is
 * covered: Delete, its group, a union that consumes it, a script.
 */
export const dropSlabRailingsW = (before: SceneModel, w: Writes): void => {
  for (const r of Object.values(w.model.railings ?? {}))
    if (r.host?.kind === 'slab' && !w.model.extrusions[r.host.extrusionId] && before.extrusions[r.host.extrusionId]) w.remove('railings', r.id);
};

// ── Layout ───────────────────────────────────────────────────────────────────

/** A post or baluster: its plan centre, the walking surface under it and the run direction. */
export interface RailingStation {
  at: Vec2;
  z: number;
  dir: Vec2;
  /** Posts: the Z its foot stands on (a stair tread below the pitch line); absent = `z`. */
  foot?: number;
}

/** The stretch between two posts. */
export interface RailingBay {
  a: Vec2;
  b: Vec2;
  za: number;
  zb: number;
  dir: Vec2;
  /** Clear length between the post faces (mm). */
  clear: number;
  /** Balusters in this bay. */
  balusters: number;
  /** Largest clear gap in this bay (balusters: between them or to a post; glass and solid: 0). */
  gap: number;
}

export interface RailingLayout {
  type: RailingType;
  height: number;
  path: RailingPath;
  posts: RailingStation[];
  balusters: RailingStation[];
  bays: RailingBay[];
  /** Baluster centres used (mm). */
  spacing: number;
  /** Largest clear gap along the railing (balusters only; null for glass and solid). */
  maxGap: number | null;
}

const EPS = 1e-9;

/** The path's segments (a closed path returns to its first point). */
const segmentsOf = (p: RailingPath): { a: Vec2; b: Vec2; za: number; zb: number }[] => {
  const out: { a: Vec2; b: Vec2; za: number; zb: number }[] = [];
  const n = p.path.length;
  const count = p.closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % n;
    out.push({ a: p.path[i], b: p.path[j], za: p.floor[i], zb: p.floor[j] });
  }
  return out;
};

const lerp2 = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/**
 * How many balusters a bay of clear length `clear` takes at centres `s`: the
 * fewest whose centred row leaves end gaps no wider than the regular gap
 * (`s - size`). Returns the count and the bay's largest clear gap.
 */
export const balustersInBay = (clear: number, s: number, size = RAILING_BALUSTER_SIZE): { count: number; gap: number } => {
  if (!(clear > 0) || !(s > size)) return { count: 0, gap: Math.max(0, clear) };
  const count = Math.max(0, Math.ceil((clear + size) / s - 1 - EPS));
  if (count === 0) return { count: 0, gap: clear };
  const end = (clear - (count - 1) * s - size) / 2;
  const gap = count >= 2 ? Math.max(s - size, end) : end;
  return { count, gap };
};

/** Posts, bays and balusters of a railing. Null when it has no path. */
export const railingLayout = (m: SceneModel, r: Railing): RailingLayout | null => {
  const path = resolveRailingPath(m, r);
  if (!path) return null;
  const type: RailingType = RAILING_TYPES.includes(r.type) ? r.type : 'balusters';
  const height = r.height > 0 ? r.height : RAILING_DEFAULT_HEIGHT;
  const spacing = railingBalusterSpacing(r);
  const postSpacing = railingPostSpacing(r);
  const posts: RailingStation[] = [];
  const balusters: RailingStation[] = [];
  const bays: RailingBay[] = [];
  const segs = segmentsOf(path);
  let start = 0;
  segs.forEach((sg, si) => {
    const len = Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]);
    if (len < 1e-6) return;
    const segStart = start;
    start += len;
    const dir: Vec2 = [(sg.b[0] - sg.a[0]) / len, (sg.b[1] - sg.a[1]) / len];
    const k = Math.max(1, Math.ceil(len / postSpacing - EPS));
    const zAt = (t: number): number => sg.za + (sg.zb - sg.za) * t;
    const postAt = (at: Vec2, t: number): RailingStation => {
      const z = zAt(t);
      const foot = path.footAt ? Math.min(z, path.footAt(segStart + len * t)) : z;
      return foot < z - 1e-9 ? { at, z, dir, foot } : { at, z, dir };
    };
    if (type !== 'solid') {
      for (let j = 0; j < k; j++) posts.push(postAt(lerp2(sg.a, sg.b, j / k), j / k));
      // An open path's last segment ends on a post of its own.
      if (!path.closed && si === segs.length - 1) posts.push(postAt([sg.b[0], sg.b[1]], 1));
    }
    for (let j = 0; j < k; j++) {
      const t0 = j / k;
      const t1 = (j + 1) / k;
      const a = lerp2(sg.a, sg.b, t0);
      const b = lerp2(sg.a, sg.b, t1);
      const bayLen = len / k;
      const clear = type === 'solid' ? bayLen : bayLen - RAILING_POST_SIZE;
      let count = 0;
      let gap = 0;
      if (type === 'balusters') {
        ({ count, gap } = balustersInBay(clear, spacing));
        for (let i = 0; i < count; i++) {
          const off = (i - (count - 1) / 2) * spacing;
          const t = t0 + (bayLen / 2 + off) / len;
          balusters.push({ at: lerp2(sg.a, sg.b, t), z: zAt(t), dir });
        }
      }
      bays.push({ a, b, za: zAt(t0), zb: zAt(t1), dir, clear, balusters: count, gap });
    }
  });
  const maxGap = type === 'balusters' && bays.length > 0 ? Math.max(...bays.map((b) => b.gap)) : null;
  return { type, height, path, posts, balusters, bays, spacing, maxGap };
};

/** A railing's layout and the key its 3D bodies are memoised on (the path, type, height, spacing and post count). */
export interface RailingLayoutEntry {
  layout: RailingLayout;
  key: string;
}

const layoutMemo = new RecordedMemo<RailingLayoutEntry | null>(1 << 16);

/**
 * Stage 17: {@link railingLayout} of railing `id` with its 3D body key,
 * memoised on what it read (RecordedMemo: the railing, its host stair or slab
 * outline, the storeys). An edit elsewhere returns the same entry, so the 3D
 * view re-derives only the railings whose inputs changed. Null when the
 * railing is gone or has no path.
 */
export const railingLayoutEntry = (m: SceneModel, id: Id): RailingLayoutEntry | null =>
  layoutMemo.get(id, m, (mm) => {
    const r = mm.railings?.[id];
    if (!r) return null;
    const layout = railingLayout(mm, r);
    if (!layout) return null;
    return { layout, key: JSON.stringify([layout.type, layout.height, layout.spacing, layout.path, layout.posts.length]) };
  });

/** Counters for tests: memo hits and misses of {@link railingLayoutEntry}. */
export const railingLayoutStats = layoutMemo.stats;

/** The gap check: the largest clear gap and whether it passes 125 mm. Null when the type has no gaps. */
export const railingGapCheck = (layout: RailingLayout | null): { maxGap: number; ok: boolean } | null => {
  if (!layout || layout.maxGap === null) return null;
  return { maxGap: layout.maxGap, ok: layout.maxGap <= RAILING_MAX_GAP + 1e-6 };
};

/** One line for a failed gap check ('' when it passes or does not apply). */
export const railingGapWarning = (layout: RailingLayout | null): string => {
  const c = railingGapCheck(layout);
  if (!c || c.ok) return '';
  return `Gap ${Math.round(c.maxGap)} mm is over ${RAILING_MAX_GAP} mm`;
};

// ── Bodies ───────────────────────────────────────────────────────────────────

/** Triangle mesh in plain doubles, converted to MeshData at the end. */
class MeshAcc {
  positions: number[] = [];
  indices: number[] = [];
  /**
   * A closed box from its plan quad (counter-clockwise from above: right
   * start, right end, left end, left start) with a bottom and top Z per corner.
   */
  box(q: Vec2[], zb: number[], zt: number[]): void {
    const o = this.positions.length / 3;
    for (let i = 0; i < 4; i++) this.positions.push(q[i][0], q[i][1], zb[i]);
    for (let i = 0; i < 4; i++) this.positions.push(q[i][0], q[i][1], zt[i]);
    // Bottom (facing down), top (facing up), then the four sides (outward).
    this.indices.push(o, o + 2, o + 1, o, o + 3, o + 2);
    this.indices.push(o + 4, o + 5, o + 6, o + 4, o + 6, o + 7);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.indices.push(o + i, o + j, o + j + 4, o + i, o + j + 4, o + i + 4);
    }
  }
  /** A box from `a` to `b` in plan, `width` across, bottom and top Z at each end (plumb sides). */
  bar(a: Vec2, b: Vec2, width: number, za0: number, za1: number, zb0: number, zb1: number): void {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) return;
    const nx = (-(b[1] - a[1]) / len) * (width / 2);
    const ny = ((b[0] - a[0]) / len) * (width / 2);
    this.box(
      [
        [a[0] - nx, a[1] - ny],
        [b[0] - nx, b[1] - ny],
        [b[0] + nx, b[1] + ny],
        [a[0] + nx, a[1] + ny],
      ],
      [za0, zb0, zb0, za0],
      [za1, zb1, zb1, za1],
    );
  }
  /** A square post of side `size` centred on `at`, turned to `dir`, from `z0` to `z1`. */
  post(at: Vec2, dir: Vec2, size: number, z0: number, z1: number): void {
    const h = size / 2;
    this.bar([at[0] - dir[0] * h, at[1] - dir[1] * h], [at[0] + dir[0] * h, at[1] + dir[1] * h], size, z0, z1, z0, z1);
  }
  mesh(): MeshData | null {
    if (this.indices.length === 0) return null;
    return { positions: new Float32Array(this.positions), indices: new Uint32Array(this.indices) };
  }
}

/** The path's left and right mitered edges at half `width` (one point per path point). */
const ribbon = (p: RailingPath, width: number): { left: Vec2[]; right: Vec2[] } => {
  const pts = p.closed ? [...p.path, p.path[0]] : p.path;
  const left = offsetPolyline(pts, width / 2);
  const right = offsetPolyline(pts, -width / 2);
  return p.closed ? { left: left.slice(0, -1), right: right.slice(0, -1) } : { left, right };
};

/**
 * Boxes along the path with mitered corners, one per segment, between
 * `bottom` and `top` above the walking surface.
 */
const ribbonBoxes = (acc: MeshAcc, p: RailingPath, width: number, bottom: number, top: number): void => {
  const { left, right } = ribbon(p, width);
  const n = p.path.length;
  const count = p.closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % n;
    acc.box([right[i], right[j], left[j], left[i]], [p.floor[i] + bottom, p.floor[j] + bottom, p.floor[j] + bottom, p.floor[i] + bottom], [
      p.floor[i] + top,
      p.floor[j] + top,
      p.floor[j] + top,
      p.floor[i] + top,
    ]);
  }
};

export type RailingPart = 'frame' | 'balusters' | 'panels' | 'wall';

/** One body of a railing and the material it takes. */
export interface RailingPartMesh {
  part: RailingPart;
  mesh: MeshData;
  /** 'panel' = the panel material (glass), 'frame' = the railing's own. */
  material: 'frame' | 'panel';
}

/** The railing's bodies, one per part kind present. */
export const railingPartsOf = (layout: RailingLayout): RailingPartMesh[] => {
  const out: RailingPartMesh[] = [];
  const { path, height: h } = layout;
  if (layout.type === 'solid') {
    const wall = new MeshAcc();
    ribbonBoxes(wall, path, RAILING_SOLID_THICKNESS, 0, h);
    const mesh = wall.mesh();
    if (mesh) out.push({ part: 'wall', mesh, material: 'frame' });
    return out;
  }
  const frame = new MeshAcc();
  const railBottom = h - RAILING_RAIL_DEPTH;
  // Each post stops at the bottom rail and starts again above it, so no cut
  // through a post finds the rail's loop inside the post's (a hole in the poché).
  const gapLo = RAILING_BOTTOM_RAIL_Z;
  const gapHi = RAILING_BOTTOM_RAIL_Z + RAILING_BOTTOM_RAIL_DEPTH;
  for (const p of layout.posts) {
    const foot = p.foot ?? p.z;
    if (layout.type === 'balusters' && railBottom > gapHi) {
      frame.post(p.at, p.dir, RAILING_POST_SIZE, foot, p.z + gapLo);
      frame.post(p.at, p.dir, RAILING_POST_SIZE, p.z + gapHi, p.z + railBottom);
    } else frame.post(p.at, p.dir, RAILING_POST_SIZE, foot, p.z + railBottom);
  }
  ribbonBoxes(frame, path, RAILING_RAIL_WIDTH, railBottom, h);
  if (layout.type === 'balusters') ribbonBoxes(frame, path, RAILING_RAIL_WIDTH, RAILING_BOTTOM_RAIL_Z, RAILING_BOTTOM_RAIL_Z + RAILING_BOTTOM_RAIL_DEPTH);
  const fm = frame.mesh();
  if (fm) out.push({ part: 'frame', mesh: fm, material: 'frame' });
  if (layout.type === 'balusters') {
    const bal = new MeshAcc();
    const z0 = RAILING_BOTTOM_RAIL_Z + RAILING_BOTTOM_RAIL_DEPTH;
    for (const b of layout.balusters) bal.post(b.at, b.dir, RAILING_BALUSTER_SIZE, b.z + z0, b.z + railBottom);
    const bm = bal.mesh();
    if (bm) out.push({ part: 'balusters', mesh: bm, material: 'frame' });
  } else {
    const glass = new MeshAcc();
    const back = RAILING_POST_SIZE / 2 + RAILING_PANEL_GAP;
    for (const bay of layout.bays) {
      const len = Math.hypot(bay.b[0] - bay.a[0], bay.b[1] - bay.a[1]);
      if (len <= 2 * back) continue;
      const t0 = back / len;
      const t1 = 1 - t0;
      const za = bay.za + (bay.zb - bay.za) * t0;
      const zb = bay.za + (bay.zb - bay.za) * t1;
      glass.bar(lerp2(bay.a, bay.b, t0), lerp2(bay.a, bay.b, t1), RAILING_PANEL_THICKNESS, za + RAILING_PANEL_BOTTOM, za + railBottom, zb + RAILING_PANEL_BOTTOM, zb + railBottom);
    }
    const gm = glass.mesh();
    if (gm) out.push({ part: 'panels', mesh: gm, material: 'panel' });
  }
  return out;
};

/** The railing's bodies in world mm (empty when it has no path). */
export const railingParts = (m: SceneModel, r: Railing): RailingPartMesh[] => {
  const layout = railingLayout(m, r);
  return layout ? railingPartsOf(layout) : [];
};

// ── Plan ─────────────────────────────────────────────────────────────────────

export interface RailingPlan {
  /** The rail (or solid wall) outline seen from above: its two edges and the end caps of an open path. */
  lines: [Vec2, Vec2][];
  /** Post squares (closed rings). */
  posts: Vec2[][];
  /** The path itself (pick and snap). */
  path: Vec2[];
  closed: boolean;
}

/** The plan symbol of a laid-out railing. */
export const railingPlanOf = (layout: RailingLayout): RailingPlan => {
  const p = layout.path;
  const width = layout.type === 'solid' ? RAILING_SOLID_THICKNESS : RAILING_RAIL_WIDTH;
  const { left, right } = ribbon(p, width);
  const n = p.path.length;
  const count = p.closed ? n : n - 1;
  const lines: [Vec2, Vec2][] = [];
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % n;
    lines.push([left[i], left[j]], [right[i], right[j]]);
  }
  if (!p.closed) lines.push([left[0], right[0]], [left[n - 1], right[n - 1]]);
  const h = RAILING_POST_SIZE / 2;
  const posts = layout.posts.map(({ at, dir }): Vec2[] => {
    const ux = dir[0] * h;
    const uy = dir[1] * h;
    return [
      [at[0] - ux + uy, at[1] - uy - ux],
      [at[0] + ux + uy, at[1] + uy - ux],
      [at[0] + ux - uy, at[1] + uy + ux],
      [at[0] - ux - uy, at[1] - uy + ux],
    ];
  });
  return { lines, posts, path: p.path, closed: p.closed };
};

/** The plan symbol of a railing; null when it has no path. */
export const railingPlan = (m: SceneModel, r: Railing): RailingPlan | null => {
  const layout = railingLayout(m, r);
  return layout ? railingPlanOf(layout) : null;
};

const distToSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
};

/**
 * Distance from `point` to the railing in plan, counted from the edge of its
 * rail (0 on the rail); null when farther than `radius`.
 */
export const railingHitDistance = (m: SceneModel, r: Railing, point: Vec2, radius: number): number | null => {
  const path = resolveRailingPath(m, r);
  if (!path) return null;
  const half = (r.type === 'solid' ? RAILING_SOLID_THICKNESS : RAILING_RAIL_WIDTH) / 2;
  const n = path.path.length;
  const count = path.closed ? n : n - 1;
  let best: number | null = null;
  for (let i = 0; i < count; i++) {
    const d = Math.max(0, distToSeg(point, path.path[i], path.path[(i + 1) % n]) - half);
    if (d <= radius && (best === null || d < best)) best = d;
  }
  return best;
};

/** Snap segments: the path's segments. */
export const railingSnapSegments = (m: SceneModel, r: Railing): [Vec2, Vec2][] => {
  const path = resolveRailingPath(m, r);
  if (!path) return [];
  return segmentsOf(path).map(({ a, b }) => [a, b]);
};

// ── Records ──────────────────────────────────────────────────────────────────

export type RailingSpec = Partial<Omit<Railing, 'id'>> & { path: Vec2[] };

/** Create a railing in `m` and return its id. Throws on a path of fewer than two points. */
export const createRailing = (m: SceneModel, spec: RailingSpec): Id => {
  const path = spec.path.filter(finitePt).map((p): Vec2 => [p[0], p[1]]);
  if (path.length < 2) throw new Error('A railing needs a path of two points or more.');
  m.railings ??= {};
  const id = makeId('railing');
  const count = Object.keys(m.railings).length + 1;
  const type: RailingType = spec.type && RAILING_TYPES.includes(spec.type) ? spec.type : 'balusters';
  const height = typeof spec.height === 'number' && spec.height >= MIN_HEIGHT ? spec.height : RAILING_DEFAULT_HEIGHT;
  const rec: Railing = { ...spec, id, name: spec.name?.trim() || `Railing ${count}`, path, type, height };
  if (rec.closed && path.length < 3) delete rec.closed;
  m.railings[id] = rec;
  return id;
};

export type RailingPatch = Partial<Omit<Railing, 'id' | 'host'>> & { host?: RailingHost | null };

/** The railing with a patch applied, or null when the patch holds an invalid value. */
export const patchedRailing = (r: Railing, patch: RailingPatch): Railing | null => {
  const next: Railing = { ...r };
  for (const [k, v] of Object.entries(patch) as [keyof RailingPatch, unknown][]) {
    switch (k) {
      case 'height':
        if (typeof v !== 'number' || !(v >= MIN_HEIGHT) || !Number.isFinite(v)) return null;
        next.height = v;
        break;
      case 'balusterSpacing':
        if (typeof v !== 'number' || !(v > RAILING_BALUSTER_SIZE) || !Number.isFinite(v)) return null;
        next.balusterSpacing = v;
        break;
      case 'postSpacing':
        if (typeof v !== 'number' || !(v >= MIN_POST_SPACING) || !Number.isFinite(v)) return null;
        next.postSpacing = v;
        break;
      case 'inset':
      case 'baseOffset':
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        next[k] = v;
        break;
      case 'type':
        if (!RAILING_TYPES.includes(v as RailingType)) return null;
        next.type = v as RailingType;
        break;
      case 'name':
        if (typeof v !== 'string' || !v.trim()) return null;
        next.name = v.trim();
        break;
      case 'renovation':
        if (!RENOVATION_STATUSES.includes(v as never)) return null;
        next.renovation = v as Railing['renovation'];
        break;
      case 'host':
        if (v === null) delete next.host;
        else next.host = v as RailingHost;
        break;
      case 'path':
        if (!Array.isArray(v) || v.filter(finitePt).length < 2) return null;
        next.path = (v as Vec2[]).filter(finitePt).map((p): Vec2 => [p[0], p[1]]);
        break;
      case 'closed':
        if (v) next.closed = true;
        else delete next.closed;
        break;
      case 'materialId':
      case 'panelMaterialId':
      case 'levelId':
      case 'layerId':
        if (v === undefined || v === null || v === '') delete next[k];
        else if (typeof v === 'string') next[k] = v;
        else return null;
        break;
      default:
        break;
    }
  }
  return next;
};

/** A free railing moved by `d` in plan (a hosted railing follows its host and is returned unchanged). */
export const railingMovedBy = (r: Railing, d: Vec2): Railing =>
  r.host ? r : { ...r, path: r.path.map((p): Vec2 => [p[0] + d[0], p[1] + d[1]]) };

/** A railing spec on one side of a stair flight: hosted, at the stair height, on the stair's storey. Null when the stair draws no flight. */
export const railingOnStairSpec = (m: SceneModel, stairId: Id, side: 'left' | 'right'): RailingSpec | null => {
  const host: RailingHost = { kind: 'stair', stairId, side };
  const path = stairPath(m, host, RAILING_DEFAULT_INSET);
  const st = m.stairs?.[stairId];
  if (!path || !st) return null;
  const level = stairHomeLevel(m, st);
  return {
    path: path.path,
    host,
    height: RAILING_STAIR_HEIGHT,
    ...(level ? { levelId: level.id } : {}),
  };
};

/** A railing spec around a slab's edge: hosted, closed, on the slab's storey. Null when the slab has no outline. */
export const railingOnSlabSpec = (m: SceneModel, extrusionId: Id): RailingSpec | null => {
  const path = slabPath(m, extrusionId, RAILING_DEFAULT_INSET);
  const ex = m.extrusions[extrusionId];
  if (!path || !ex) return null;
  const level = levelOfExtrusion(m, extrusionId);
  return {
    path: path.path,
    closed: true,
    host: { kind: 'slab', extrusionId },
    height: RAILING_DEFAULT_HEIGHT,
    ...(level ? { levelId: level.id } : {}),
  };
};
