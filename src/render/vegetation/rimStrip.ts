/** The part of a plain face that the frayed rim of a neighbour runs over. */
import { areaRings, type MeshData, type PlantingArea } from '@core/index';
import { cutAway, doubleArea, meshOf, trianglesOf, type Point, type Tri } from './cutMesh';
import { boxesTouch, ringBox } from './groundMesh';

type Vec2 = PlantingArea['boundary'][number];

/** A row of corners that stays this close to a straight line is taken as one, mm. */
const STRAIGHT = 100;

/** The edges of a ring, short ones that run on in a line taken together. */
const stretches = (ring: readonly Vec2[]): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  const off = ([ax, ay]: Vec2, [bx, by]: Vec2, [x, y]: Vec2): number => {
    const [dx, dy] = [bx - ax, by - ay];
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  };
  const at = (i: number): Vec2 => ring[i % ring.length];
  for (let i = 0; i < ring.length; ) {
    let end = i + 1;
    const fits = (to: number): boolean => {
      for (let k = i + 1; k < to; k++) if (off(at(i), at(to), at(k)) > STRAIGHT) return false;
      return true;
    };
    while (end < ring.length && fits(end + 1)) end++;
    out.push([at(i), at(end)]);
    i = end;
  }
  return out;
};

/** Corners of a convex piece of plan, counterclockwise. */
type Convex = Vec2[];

/** The most one piece turns round a corner: its tip then lies at most 1.42 times as far out as its sides. */
const TURN = Math.PI / 2;

/**
 * All that lies within `reach` of a ring, as convex pieces: one along each
 * stretch, and at each corner what the two stretches there leave open. They lie
 * over one another only on the inside of a bend.
 */
const band = (ring: readonly Vec2[], reach: number): Convex[] => {
  const runs = stretches(ring).filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 0);
  if (!runs.length) return ring.slice(0, 1).map(([x, y]) => [[x - reach, y - reach], [x + reach, y - reach], [x + reach, y + reach], [x - reach, y + reach]]);
  const heading = runs.map(([a, b]) => Math.atan2(b[1] - a[1], b[0] - a[0]));
  return runs.flatMap(([a, b], i) => {
    const from = heading[i];
    const [nx, ny] = [-Math.sin(from) * reach, Math.cos(from) * reach];
    const out: Convex[] = [[[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]]];
    let turn = heading[(i + 1) % runs.length] - from;
    turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
    // The open side: the right of the way in a turn to the left.
    const open = from + (turn > 0 ? -Math.PI / 2 : Math.PI / 2);
    const parts = Math.ceil(Math.abs(turn) / TURN - 1e-9);
    const step = turn / parts;
    const at = (angle: number, far: number): Vec2 => [b[0] + Math.cos(angle) * far, b[1] + Math.sin(angle) * far];
    for (let k = 0; k < parts; k++) {
      const start = open + k * step;
      const piece: Convex = [b, at(start, reach), at(start + step / 2, reach / Math.cos(step / 2)), at(start + step, reach)];
      out.push(turn > 0 ? piece : piece.reverse());
    }
    return out;
  });
};

/** What is left of a convex face within a convex piece of plan. */
const within = (face: readonly Point[], piece: Convex): readonly Point[] => {
  let left = face;
  for (let e = 0; e < piece.length && left.length; e++) {
    const [a, b] = [piece[e], piece[(e + 1) % piece.length]];
    const side = (p: Point): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const next: Point[] = [];
    left.forEach((p, i) => {
      const q = left[(i + 1) % left.length];
      const [s, t] = [side(p), side(q)];
      if (s >= 0) next.push(p);
      if (s >= 0 !== t >= 0) {
        const k = s / (s - t);
        next.push([p[0] + k * (q[0] - p[0]), p[1] + k * (q[1] - p[1]), p[2] + k * (q[2] - p[2])]);
      }
    });
    left = next;
  }
  return left;
};

const build = (ground: MeshData, pieces: readonly Convex[], cover: readonly PlantingArea[]): MeshData => {
  const around = ringBox(pieces.flat());
  const near = trianglesOf(ground)
    .map((face) => ({ face, box: ringBox(face as unknown as Vec2[]) }))
    .filter(({ box }) => boxesTouch(box, around));
  const out: Tri[] = [];
  for (const piece of near.length ? pieces : []) {
    const box = ringBox(piece);
    for (const t of near) {
      if (!boxesTouch(box, t.box)) continue;
      const left = within(t.face, piece);
      for (let k = 2; k < left.length; k++) {
        const tri: Tri = [left[0], left[k - 1], left[k]];
        // A face that only touches the piece leaves a line of it.
        if (doubleArea(tri) > 2) out.push(tri);
      }
    }
  }
  return meshOf(cutAway(out, cover));
};

interface Strip {
  width: number;
  /** The outlines that cut it. */
  cuts: readonly unknown[];
  mesh: MeshData;
}
const kept = new WeakMap<MeshData, WeakMap<PlantingArea, Strip>>();

/**
 * `ground`, the whole of what an area covers, within `width` mm of the outline
 * of `neighbour` on both sides of it, less the areas of `above`. Kept while the
 * ground, the neighbour and the outlines near it stay: an edit of one bed on a
 * lawn builds the strips of that bed and of those beside it.
 */
export const rimStrip = (ground: MeshData, neighbour: PlantingArea, width: number, above: readonly PlantingArea[] = []): MeshData => {
  let of = kept.get(ground);
  if (!of) kept.set(ground, (of = new WeakMap()));
  const reach = width + STRAIGHT;
  const around = ringBox(neighbour.boundary, Math.SQRT2 * reach);
  const cover = above.filter((a) => boxesTouch(ringBox(a.boundary), around));
  const cuts = cover.flatMap((a) => [a.boundary, a.holes]);
  const was = of.get(neighbour);
  if (was && was.width === width && was.cuts.length === cuts.length && was.cuts.every((c, i) => c === cuts[i])) return was.mesh;
  const mesh = build(ground, areaRings(neighbour).flatMap((ring) => band(ring, reach)), cover);
  of.set(neighbour, { width, cuts, mesh });
  return mesh;
};
