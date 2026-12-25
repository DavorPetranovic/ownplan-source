/**
 * Section-line helpers (v64, stage 1 of the Sections plan). A {@link SectionLine} is the plan marker for a vertical cut
 * plane: the segment `a→b` plus a viewing side. These helpers derive its
 * frame (direction / normal), pick a sensible default side, name new lines,
 * and answer plan-hit-testing for the marker glyph. The section *scene*
 * (cut polygons + projected beyond geometry) is stage 2 and lives elsewhere.
 */
import { type SceneModel, type SectionLine, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';

/** Unit direction along the line `a→b`; null for a degenerate (zero) line. */
export const sectionDir = (line: Pick<SectionLine, 'a' | 'b'>): Vec2 | null => {
  const dx = line.b[0] - line.a[0];
  const dy = line.b[1] - line.a[1];
  const len = Math.hypot(dx, dy);
  return len < 1e-9 ? null : [dx / len, dy / len];
};

/**
 * Unit viewing normal — the direction the viewer looks along. `rot90(dir)`
 * (counter-clockwise) for `side = 1`, its negation for `side = -1`.
 */
export const sectionNormal = (line: Pick<SectionLine, 'a' | 'b' | 'side'>): Vec2 | null => {
  const d = sectionDir(line);
  return d ? [-d[1] * line.side, d[0] * line.side] : null;
};

/**
 * The default viewing side for a freshly placed line: the one whose normal
 * points toward the bulk of the model (you usually cut past the building and
 * look back at it). Measured against the centroid of all edge endpoints; an
 * empty model (or a centroid on the line) defaults to side 1.
 */
export const defaultSectionSide = (m: SceneModel, a: Vec2, b: Vec2): 1 | -1 => {
  let cx = 0;
  let cy = 0;
  let n = 0;
  for (const e of Object.values(m.edges)) {
    cx += e.start[0] + e.end[0];
    cy += e.start[1] + e.end[1];
    n += 2;
  }
  if (n === 0) return 1;
  const d = sectionDir({ a, b });
  if (!d) return 1;
  // Signed distance of the centroid from the line along rot90(dir).
  const w = -d[1] * (cx / n - a[0]) + d[0] * (cy / n - a[1]);
  return w >= 0 ? 1 : -1;
};

/** The next free "S-NN" marker name (S-01, S-02, … skipping taken names). */
export const nextSectionName = (m: SceneModel): string => {
  const taken = new Set(Object.values(m.sectionLines).map((s) => s.name));
  for (let i = 1; i < 100; i++) {
    const name = `S-${String(i).padStart(2, '0')}`;
    if (!taken.has(name)) return name;
  }
  return `S-${Object.keys(m.sectionLines).length + 1}`;
};

/** Distance from plan point `p` to the line's segment (marker hit-testing). */
export const distToSectionLine = (line: Pick<SectionLine, 'a' | 'b'>, p: Vec2): number => {
  const [ax, ay] = line.a;
  const [bx, by] = line.b;
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - ax) * vx + (p[1] - ay) * vy) / len2));
  return Math.hypot(p[0] - (ax + t * vx), p[1] - (ay + t * vy));
};

/** The section line whose marker is nearest `p` within `radius`, or null. */
export const nearestSectionLine = (m: SceneModel, p: Vec2, radius: number): Id | null => {
  let best: Id | null = null;
  let bestDist = radius;
  for (const s of Object.values(m.sectionLines)) {
    const d = distToSectionLine(s, p);
    if (d <= bestDist) {
      best = s.id;
      bestDist = d;
    }
  }
  return best;
};
