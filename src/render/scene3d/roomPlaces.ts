/**
 * Where the light of rooms is gathered (`roomLight.ts`). Pure, no renderer calls.
 *
 * The space round the buildings is looked at from a stack of level cuts: at
 * every cut, how far it is up and down to the next face. A place with air round
 * it and something over it lies in a room, under a roof, a deck or a stair,
 * and gets its share of the places; a few more stand in the open close by,
 * where a wall meets a lit terrace. The same model always gives the same places;
 * a small change to it leaves them where they are.
 */
import * as THREE from 'three';

/** A place light could be gathered at. */
export interface RoomSpot {
  at: THREE.Vector3;
  /** Free height over and under it, mm; `Infinity` where nothing stands there. */
  up: number;
  down: number;
}

/** Nearer than this to a face, a place sees little but that face, mm. */
const CLEAR = 280;
/** Lower than this, a gap is a hollow in a floor or a wall, mm. */
const GAP = 900;
/** Places over open ground stand this close to something built, mm, and not higher than this over the ground. */
const BESIDE = 3500;
const HEAD_HEIGHT = 2600;
/** Share of the places kept for rooms and roofs when there is more to cover than there are places. */
const COVERED_SHARE = 0.8;
/** Two storeys' places count as this much farther apart than two in one room. */
const UPRIGHT = 1.5;

const free = (s: RoomSpot): boolean => s.up > CLEAR && s.down > CLEAR && s.up + s.down > GAP;
const covered = (s: RoomSpot): boolean => Number.isFinite(s.up);
const room = (s: RoomSpot): number => Math.min(s.up, s.down, 2000);

const gap2 = (a: THREE.Vector3, b: THREE.Vector3): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (UPRIGHT * (a.z - b.z)) ** 2;

/** The spots in order, each kept only when no kept one is nearer than `r`. */
const apart = (spots: readonly RoomSpot[], r: number, most: number, kept: readonly RoomSpot[] = []): RoomSpot[] => {
  const out: RoomSpot[] = [];
  const near = (s: RoomSpot) => (k: RoomSpot): boolean => gap2(k.at, s.at) < r * r;
  for (const s of spots) {
    if (kept.some(near(s)) || out.some(near(s))) continue;
    out.push(s);
    if (out.length > most) break;
  }
  return out;
};

/** As close together as `most` places allow, from `least` mm on. */
const spread = (spots: readonly RoomSpot[], most: number, least: number, kept: readonly RoomSpot[] = []): RoomSpot[] => {
  if (!spots.length || most < 1) return [];
  let r = least;
  let out = apart(spots, r, most, kept);
  while (out.length > most) out = apart(spots, (r *= 1.12), most, kept);
  return out;
};

/** The middle of a room first, so the first places of a storey stand at eye height and not against its floor. */
const byRoom = (a: RoomSpot, b: RoomSpot): number => room(b) - room(a) || a.at.z - b.at.z || a.at.y - b.at.y || a.at.x - b.at.x;

/**
 * The places of before that still have air round them, and more where some is
 * left without: after a small change the light elsewhere stays as it was. Null
 * when the model has changed so much that all of them are better chosen anew.
 */
const keepPlaces = (spots: readonly RoomSpot[], under: readonly RoomSpot[], most: number, before: readonly RoomSpot[]): RoomSpot[] | null => {
  const now = (b: RoomSpot): RoomSpot => spots.reduce((a, s) => (gap2(s.at, b.at) < gap2(a.at, b.at) ? s : a));
  const still = before.filter((b) => ((s) => free(s) && covered(s) === covered(b))(now(b)));
  const inside = still.filter(covered);
  if (inside.length < 2 || still.length < 0.8 * before.length) return null;
  const others = inside.flatMap((a, i) => inside.slice(i + 1).map((b) => gap2(a.at, b.at)));
  const step = Math.sqrt(others.reduce((a, b) => Math.min(a, b), Infinity));
  // Corners a little farther off than the places stand apart were there before too.
  const more = apart(under, 1.25 * step, most, still);
  return still.length + more.length > most ? null : [...inside, ...more, ...still.filter((s) => !covered(s))];
};

/** The places to gather light at, at most `most`, the ones under cover first. `before`: those of the model as it was. */
export const placeRooms = (spots: readonly RoomSpot[], built: THREE.Box3, most: number, before: readonly RoomSpot[] = []): RoomSpot[] => {
  const air = spots.filter(free).sort(byRoom);
  const under = air.filter(covered);
  if (!under.length) return [];
  const kept = before.length ? keepPlaces(spots, under, most, before) : null;
  if (kept) return kept;
  const reach = built.clone().expandByVector(new THREE.Vector3(BESIDE, BESIDE, 0));
  const beside = air.filter((s) => !covered(s) && s.down < HEAD_HEIGHT && reach.containsPoint(s.at));
  const inside = spread(under, Math.ceil(most * (beside.length ? COVERED_SHARE : 1)), 1500);
  return [...inside, ...spread(beside, most - inside.length, 2600, inside)];
};

/** Which of the places also keep a picture for what mirrors: far apart, under cover, with room round them. Indices into `places`. */
export const placeMirrors = (places: readonly RoomSpot[], most: number): number[] => {
  const fit = places.flatMap((s, i) => (covered(s) && room(s) > 550 ? [i] : []));
  if (!fit.length || most < 1) return [];
  const out = [fit[0]];
  const near = fit.map((i) => gap2(places[i].at, places[fit[0]].at));
  while (out.length < Math.min(most, fit.length)) {
    const best = near.reduce((b, d, i) => (d > near[b] ? i : b), 0);
    // Closer than this, one picture does for both.
    if (near[best] < 1500 ** 2) break;
    out.push(fit[best]);
    fit.forEach((i, k) => (near[k] = Math.min(near[k], gap2(places[i].at, places[fit[best]].at))));
  }
  return out;
};

/** Heights of the level cuts through the buildings, mm: two or three to a storey, fewer through a tower. */
export const cutHeights = (low: number, high: number, most: number): number[] => {
  const tall = Math.max(high - low, 600);
  const n = Math.min(most, Math.max(2, Math.round(tall / 600)));
  return Array.from({ length: n }, (_, i) => low + ((i + 0.5) / n) * tall);
};
