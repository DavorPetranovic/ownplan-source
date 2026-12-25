/**
 * The lamps of the model as the lights a picture is made with. Pure, no
 * renderer calls.
 *
 * A long line lamp becomes several shorter ones, each with its own shadow. The
 * strongest lights get a shadow of their own in the frame, up to a fixed
 * number; the rest go into the coarse grid of light (`lampLight.ts`). Which
 * lamp is which follows from the lamps alone, never from where the camera
 * stands, so nothing changes over while one walks.
 */
import * as THREE from 'three';
import { SPOT_EDGE, lampAim, lampAngle, lampCandela, lampColor, lampLength, lampRun, lampZ, type Lamp, type SceneModel } from '@core/index';

/** Lux on a surface that counts as light of strength 1 once the sun is down. */
export const LAMP_LUX = 4000;
/** The same beside the sun: what is true to it, so a lamp left on by day stays a lamp. */
const DAY_LUX = 25000;

/** How far lamps carry the picture, 0 to 1: all of it from the moment the sun has set, when they are what a camera opens up for. */
export const lampsCarry = (night: number): number => Math.min(1, Math.max(0, (night - 0.05) / 0.35));

/** Strength of the lamps from day (0) to night (1), as a share of what the entries say. */
export const lampLift = (night: number): number => LAMP_LUX / (DAY_LUX + (LAMP_LUX - DAY_LUX) * lampsCarry(night));

/** The farthest a lamp reaches, m. */
const FAR = 18;
export const LAMP_POINT = 0;
export const LAMP_SPOT = 1;
export const LAMP_LINE = 2;

export interface LampEntry {
  kind: typeof LAMP_POINT | typeof LAMP_SPOT | typeof LAMP_LINE;
  /** World mm. */
  at: THREE.Vector3;
  /** The way a spot points, the run of a line. */
  aim: THREE.Vector3;
  /** Spot: the cosine where its beam ends. Line: half its length, m. */
  cut: number;
  /** Light at 1 m square to it (a line: per metre of its length), in the scene's units. */
  light: [number, number, number];
  /** Metres after which it gives nothing. */
  range: number;
  /** Lumen, for the order. */
  output: number;
}

/** Every light the lamps give, the strongest first; the same lamps always give the same order. `piece`: the longest part of a line that keeps one shadow, mm; `dark`: the light in lux below which a lamp has ended. */
export const lampEntries = (m: Pick<SceneModel, 'levels'>, lamps: readonly Lamp[], { piece, dark }: { piece: number; dark: number }): LampEntry[] => {
  const out: { id: string; e: LampEntry }[] = [];
  for (const l of lamps) {
    if (l.off || !(l.output > 0)) continue;
    const length = l.kind === 'line' ? lampLength(l) : 0;
    const pieces = Math.max(1, Math.ceil(length / piece));
    const colour = lampColor(l.temperature);
    const strength = lampCandela(l) / LAMP_LUX;
    const aim = new THREE.Vector3(...(l.kind === 'line' ? lampRun(l) : lampAim(l)));
    const middle = new THREE.Vector3(l.position[0], l.position[1], lampZ(m, l));
    const reach = l.kind === 'line' ? (lampCandela(l) * length) / pieces / 1000 : lampCandela(l);
    for (let i = 0; i < pieces; i++) {
      out.push({
        id: `${l.id}:${i}`,
        e: {
          kind: l.kind === 'line' ? LAMP_LINE : l.kind === 'spot' ? LAMP_SPOT : LAMP_POINT,
          at: middle.clone().addScaledVector(aim, l.kind === 'line' ? ((i + 0.5) / pieces - 0.5) * length : 0),
          aim,
          cut: l.kind === 'line' ? length / pieces / 2000 : Math.cos(lampAngle(l) / 2),
          light: [colour[0] * strength, colour[1] * strength, colour[2] * strength],
          range: Math.min(FAR, Math.max(2, Math.sqrt(reach / dark))),
          output: l.output / pieces,
        },
      });
    }
  }
  return out.sort((a, b) => b.e.output - a.e.output || (a.id < b.id ? -1 : 1)).map((x) => x.e);
};

/** Changes when any of the lights does. */
export const lampKey = (entries: readonly LampEntry[]): string =>
  entries.map((e) => [e.kind, e.at.x, e.at.y, e.at.z, e.aim.x, e.aim.y, e.aim.z, e.cut, ...e.light].map((v) => +v.toPrecision(7)).join(',')).join(';');

/** The space the lamps light, held to a few metres round what is built. */
export const lampBox = (entries: readonly LampEntry[], built: THREE.Box3): THREE.Box3 => {
  const box = new THREE.Box3();
  const lit = new THREE.Box3();
  for (const e of entries) {
    const r = e.range * 1000;
    lit.union(new THREE.Box3(e.at.clone().subScalar(r), e.at.clone().addScalar(r)));
    box.union(new THREE.Box3(e.at.clone().subScalar(3000), e.at.clone().addScalar(3000)));
  }
  if (!built.isEmpty()) box.union(built.clone().expandByVector(new THREE.Vector3(9000, 9000, 1500)));
  return box.intersect(lit);
};

/** A part of the model that some lamps light and no other lamp reaches: with a grid of its own. */
export interface LampSpace {
  box: THREE.Box3;
  entries: LampEntry[];
}

const volume = (b: THREE.Box3): number => {
  const s = b.getSize(new THREE.Vector3());
  return s.x * s.y * s.z;
};

/** The lamps in spaces that do not touch, at most `most` (the closest are joined past that), in the order of their strongest lamp (pure). */
export const lampSpaces = (entries: readonly LampEntry[], built: THREE.Box3, most: number): LampSpace[] => {
  let spaces: LampSpace[] = entries.map((e) => ({ box: lampBox([e], built), entries: [e] })).filter((s) => !s.box.isEmpty());
  const join = (i: number, j: number): void => {
    const all = [...spaces[i].entries, ...spaces[j].entries];
    spaces[i] = { box: lampBox(all, built), entries: all };
    spaces = spaces.filter((_, k) => k !== j);
  };
  for (;;) {
    let pair: [number, number] | null = null;
    let least = Infinity;
    for (let i = 0; i < spaces.length && !pair; i++) for (let j = i + 1; j < spaces.length; j++) if (spaces[i].box.intersectsBox(spaces[j].box)) pair = [i, j];
    if (!pair && spaces.length > most)
      for (let i = 0; i < spaces.length; i++)
        for (let j = i + 1; j < spaces.length; j++) {
          const grown = volume(spaces[i].box.clone().union(spaces[j].box)) - volume(spaces[i].box) - volume(spaces[j].box);
          if (grown < least) [least, pair] = [grown, [i, j]];
        }
    if (!pair) return spaces;
    join(pair[0], pair[1]);
  }
};

export interface LampSample {
  at: THREE.Vector3;
  normal: THREE.Vector3;
  light: [number, number, number];
}

/** A patch of wall, floor or ceiling that gives on the light it got. */
export interface LampPatch extends LampSample {
  /** Square of its size, m2: what keeps a point close to it from glaring. */
  spread: number;
}

const strengthOf = (l: readonly number[]): number => l[0] + l[1] + l[2];

/** Light a lamp sends towards `d` (unit), as a share of its middle. */
export const beamShare = (e: LampEntry, d: THREE.Vector3): number => {
  if (e.kind !== LAMP_SPOT) return 1;
  return THREE.MathUtils.smoothstep(d.dot(e.aim), e.cut, e.cut + (1 - e.cut) * SPOT_EDGE);
};

/**
 * Gathers samples of lit surfaces into at most `n` patches: spread over the
 * surfaces by how much light falls where, each on surfaces that face one way
 * and at a place the lamps do reach (a mere middle could lie inside a wall).
 * The same samples always give the same patches.
 */
export const lampPatches = (samples: readonly LampSample[], n: number): LampPatch[] => {
  const lit = samples.filter((s) => strengthOf(s.light) > 0);
  if (!lit.length) return [];
  // Surfaces that face apart count as metres apart.
  const gap = (a: LampSample, b: LampSample): number => a.at.distanceToSquared(b.at) / 1e6 + 12 * (1 - a.normal.dot(b.normal));
  let seeds: LampSample[] = [lit.reduce((a, b) => (strengthOf(b.light) > strengthOf(a.light) ? b : a))];
  const near = lit.map((s) => gap(s, seeds[0]));
  while (seeds.length < Math.min(n, lit.length)) {
    let best = -1;
    let score = 1e-9;
    lit.forEach((s, i) => {
      const v = near[i] * strengthOf(s.light);
      if (v > score) [score, best] = [v, i];
    });
    if (best < 0) break;
    const seed = lit[best];
    seeds.push(seed);
    lit.forEach((s, i) => (near[i] = Math.min(near[i], gap(s, seed))));
  }
  let out: LampPatch[] = [];
  for (let pass = 0; pass < 4; pass++) {
    const members: LampSample[][] = seeds.map(() => []);
    const sums = seeds.map(() => ({ at: new THREE.Vector3(), normal: new THREE.Vector3(), light: [0, 0, 0] as [number, number, number], w: 0, sq: 0 }));
    for (const s of lit) {
      let k = 0;
      for (let i = 1, d = gap(s, seeds[0]); i < seeds.length; i++) {
        const e = gap(s, seeds[i]);
        if (e < d) [d, k] = [e, i];
      }
      const w = strengthOf(s.light);
      const t = sums[k];
      members[k].push(s);
      t.at.addScaledVector(s.at, w);
      t.normal.addScaledVector(s.normal, w);
      t.sq += w * s.at.lengthSq();
      t.w += w;
      s.light.forEach((v, i) => (t.light[i] += v));
    }
    out = sums.flatMap((t, i) => {
      if (!(t.w > 0) || !t.normal.lengthSq()) return [];
      const middle = t.at.divideScalar(t.w);
      const normal = t.normal.normalize();
      const off = (s: LampSample): number => s.at.distanceToSquared(middle);
      const facing = members[i].filter((s) => s.normal.dot(normal) > 0.9);
      const own = (facing.length ? facing : members[i]).reduce((a, b) => (off(b) < off(a) ? b : a));
      return [{ at: own.at, normal, light: t.light, spread: Math.max(0.05, (t.sq / t.w - middle.lengthSq()) / 1e6) }];
    });
    seeds = out;
  }
  return out;
};
