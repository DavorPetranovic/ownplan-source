/**
 * Site plan content (v104, gap G38): the print primitives of site marks
 * (driveway gradient arrows, stormwater pits, downpipes, pipe lines, grid
 * lines), site wall labels (fences, retaining walls), terrain contours and
 * spot levels on a plan, and grid lines in sections and elevations.
 *
 * Everything is flattened into the neutral {@link AnnoPrintSet} (lines,
 * texts, fills) that annoPrint.ts hands both sheet emitters, and that the
 * canvas draws through the same functions (SiteMarks2D, SectionGrids2D), so
 * screen, SVG and PDF draw the same marks. Geometry is model mm; weights and
 * text heights are paper mm. Dashed lines are split into dash segments here,
 * so the emitters need no dash support.
 */
import type { Id, SceneModel, SiteMarkAnno, View, Wall, Terrain } from '../types';
import { LEVEL_0_ID } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { AnnoPrintSet } from '../export/annoPrint';
import { terrainElevationSampler } from '../view/ground';
import { formatRL, rlText } from '../annotation/levels';
import { baseZOfWall, wallHeight, wallThickness, buildLevelIndex, isShownOnLevel, levelHeight } from '../model';
import { sectionPlaneOf, sectionDrawnCrop } from '../view/sectionScene';
import { hiddenLayerMap, resolveViewSettings } from '../doc/viewSettings';
import { renoContext } from '../renovation';

/** Site mark ink (paper). */
export const SITE_INK = '#1e293b';
/** Stormwater ink: pits, downpipes and pipe lines. */
export const STORMWATER_INK = '#1d4ed8';
/** Contour and spot level ink. */
export const SITE_LEVEL_INK = '#8b5e34';
/** Grid line ink. */
export const GRID_INK = '#475569';

/** A new fence's thickness and height, and a retaining wall's height away from terrain (mm). */
export const FENCE_THICKNESS = 50;
export const FENCE_HEIGHT = 1800;
export const RETAINING_HEIGHT = 1000;

/** A storey's elevation (absent or unknown = 0). */
export const levelElevationOf = (m: SceneModel, levelId: Id | null | undefined): number => m.levels[levelId ?? LEVEL_0_ID]?.elevation ?? 0;

/** Default sizes (mm). */
export const PIT_SIZE = 450;
export const DOWNPIPE_SIZE = 90;
export const PIPE_SIZE = 100;
export const PIPE_GRADE = 1;

/** Grid bubble radius and label height (paper mm). */
export const GRID_BUBBLE_MM = 4;
const GRID_TEXT_MM = 3.5;
/** Mark label heights (paper mm). */
const LABEL_MM = 2.2;

/** The point a marquee tests a site mark against: the middle of its points. */
export const siteMarkAnchor = (a: SiteMarkAnno): Vec2 => {
  if (a.points.length === 1) return [a.points[0][0], a.points[0][1]];
  const p = a.points[0];
  const q = a.points[a.points.length - 1];
  return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
};

/** Whether a site mark shows on a plan of storey `levelId`: a grid line on every storey, the rest on their own (absent = every storey). */
export const siteMarkOnLevel = (a: SiteMarkAnno, levelId: Id): boolean =>
  a.mark === 'grid' || !a.levelId || a.levelId === levelId;

const len = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** The length of a polyline (mm). */
export const pathLength = (pts: readonly Vec2[]): number => {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += len(pts[i - 1], pts[i]);
  return s;
};

/** A driveway gradient as measured: the RLs at both ends, the length and the fall. */
export interface GradientReading {
  /** RL at the first and last point (mm). */
  start: number;
  end: number;
  /** Path length in plan (mm). */
  length: number;
  /** Fall over the length in percent, always positive. */
  percent: number;
  /** True when the path falls from the first point to the last (the arrow points at the last point). */
  fallsToEnd: boolean;
}

/**
 * A gradient mark's reading: each end's RL from `levels`, else from the
 * terrain under it. Null when an end has no height or the path has no length.
 */
export const gradientReading = (
  m: SceneModel,
  a: SiteMarkAnno,
  sample: (p: Vec2) => number | null = terrainElevationSampler(m),
): GradientReading | null => {
  if (a.points.length < 2) return null;
  const p0 = a.points[0];
  const p1 = a.points[a.points.length - 1];
  const start = a.levels?.[0] ?? sample(p0);
  const end = a.levels?.[1] ?? sample(p1);
  const length = pathLength(a.points);
  if (start === null || end === null || length < 1) return null;
  return { start, end, length, percent: (Math.abs(start - end) / length) * 100, fallsToEnd: end <= start };
};

/** "12.5% (1:8)", or "Level" for a flat path. */
export const siteGradientLabel = (r: GradientReading): string => {
  if (r.percent < 0.05) return 'Level';
  const ratio = 100 / r.percent;
  const one = ratio >= 10 ? String(Math.round(ratio)) : String(Math.round(ratio * 10) / 10);
  return `${r.percent.toFixed(1)}% (1:${one})`;
};


/** A pipe's label: "DN100 SW @ 1.0%" (ASCII, so the PDF prints it). */
export const pipeLabel = (a: SiteMarkAnno): string => `DN${Math.round(a.size ?? PIPE_SIZE)} SW @ ${(a.grade ?? PIPE_GRADE).toFixed(1)}%`;

/** The fall of a pipe over its length (mm) at its grade. */
export const pipeFall = (a: SiteMarkAnno): number => (pathLength(a.points) * (a.grade ?? PIPE_GRADE)) / 100;

/** A text angle along a→b, turned to read left to right. */
const readableAngle = (a: Vec2, b: Vec2): number => {
  let t = Math.atan2(b[1] - a[1], b[0] - a[0]);
  if (t > Math.PI / 2) t -= Math.PI;
  else if (t < -Math.PI / 2) t += Math.PI;
  return t;
};

/** Push a circle as chords. */
const pushCircle = (out: AnnoPrintSet, c: Vec2, r: number, color: string, weight: number, steps = 24): void => {
  for (let i = 0; i < steps; i++) {
    const t0 = (2 * Math.PI * i) / steps;
    const t1 = (2 * Math.PI * (i + 1)) / steps;
    out.lines.push({ a: [c[0] + r * Math.cos(t0), c[1] + r * Math.sin(t0)], b: [c[0] + r * Math.cos(t1), c[1] + r * Math.sin(t1)], color, weight });
  }
};

/** Push a→b as dashes of `pattern` (paper mm, on/off pairs) at `scale`. */
const pushDashed = (out: AnnoPrintSet, a: Vec2, b: Vec2, pattern: number[], scale: number, color: string, weight: number): void => {
  const L = len(a, b);
  if (L < 1e-6) return;
  const ux = (b[0] - a[0]) / L;
  const uy = (b[1] - a[1]) / L;
  const steps = pattern.map((p) => p * scale);
  const period = steps.reduce((s, x) => s + x, 0);
  if (period <= 0) {
    out.lines.push({ a, b, color, weight });
    return;
  }
  let t = 0;
  let i = 0;
  while (t < L) {
    const d = steps[i % steps.length];
    const t1 = Math.min(L, t + d);
    if (i % 2 === 0 && t1 > t) out.lines.push({ a: [a[0] + ux * t, a[1] + uy * t], b: [a[0] + ux * t1, a[1] + uy * t1], color, weight });
    t = t1;
    i++;
  }
};

/** Push a filled arrowhead at `tip` pointing along (dx, dy), `size` model mm long. */
const pushArrowHead = (out: AnnoPrintSet, tip: Vec2, dx: number, dy: number, size: number, color: string): void => {
  const L = Math.hypot(dx, dy);
  if (L < 1e-9) return;
  const ux = dx / L;
  const uy = dy / L;
  const w = size * 0.35;
  out.fills.push({
    ring: [
      tip,
      [tip[0] - ux * size - uy * w, tip[1] - uy * size + ux * w],
      [tip[0] - ux * size + uy * w, tip[1] - uy * size - ux * w],
    ],
    color,
  });
};

/** The middle of a polyline by length, with the direction of the segment there. */
const midAlong = (pts: readonly Vec2[]): { at: Vec2; a: Vec2; b: Vec2 } => {
  const half = pathLength(pts) / 2;
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = len(pts[i - 1], pts[i]);
    if (s + d >= half && d > 0) {
      const t = (half - s) / d;
      const a = pts[i - 1];
      const b = pts[i];
      return { at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], a, b };
    }
    s += d;
  }
  return { at: pts[0], a: pts[0], b: pts[pts.length - 1] };
};

/** Push a label above the line a→b at `at`, lifted `lift` paper mm to its left side as read. */
const pushLabelAlong = (out: AnnoPrintSet, at: Vec2, a: Vec2, b: Vec2, text: string, scale: number, color: string, lift = 1.2): void => {
  const ang = readableAngle(a, b);
  const nx = -Math.sin(ang);
  const ny = Math.cos(ang);
  out.texts.push({ at: [at[0] + nx * lift * scale, at[1] + ny * lift * scale], text, height: LABEL_MM, color, anchor: 'middle', rotation: ang });
};

/**
 * One site mark's print primitives on a plan at drawing scale `scale`.
 * `sample` reads the terrain (shared across marks by the caller).
 */
export const siteMarkPrint = (
  m: SceneModel,
  a: SiteMarkAnno,
  scale: number,
  out: AnnoPrintSet,
  sample?: (p: Vec2) => number | null,
  ink?: string,
): void => {
  const pts = a.points;
  if (a.mark === 'grid') {
    if (pts.length < 2) return;
    const [p, q] = [pts[0], pts[1]];
    const L = len(p, q);
    if (L < 1) return;
    const ux = (q[0] - p[0]) / L;
    const uy = (q[1] - p[1]) / L;
    const color = ink ?? GRID_INK;
    const r = GRID_BUBBLE_MM * scale;
    // Long dash, short dash (a centre line), between the bubbles.
    pushDashed(out, p, q, [8, 1.5, 1.5, 1.5], scale, color, 0.18);
    const label = a.label ?? '';
    for (const [end, s] of [[p, -1], [q, 1]] as const) {
      const c: Vec2 = [end[0] + ux * r * s, end[1] + uy * r * s];
      pushCircle(out, c, r, color, 0.25);
      if (label) out.texts.push({ at: [c[0], c[1] - GRID_TEXT_MM * 0.4 * scale], text: label, height: GRID_TEXT_MM, color, anchor: 'middle' });
    }
    return;
  }
  if (a.mark === 'gradient') {
    if (pts.length < 2) return;
    const color = ink ?? SITE_INK;
    const r = gradientReading(m, a, sample);
    // The arrow runs downhill; without a reading it runs first to last.
    const path = r && !r.fallsToEnd ? [...pts].reverse() : pts;
    for (let i = 1; i < path.length; i++) out.lines.push({ a: path[i - 1], b: path[i], color, weight: 0.25 });
    const tip = path[path.length - 1];
    const prev = path[path.length - 2];
    pushArrowHead(out, tip, tip[0] - prev[0], tip[1] - prev[1], 3 * scale, color);
    const mid = midAlong(path);
    pushLabelAlong(out, mid.at, mid.a, mid.b, r ? siteGradientLabel(r) : 'No ground', scale, color);
    if (r) {
      out.texts.push({ at: [pts[0][0], pts[0][1] - 3 * scale], text: formatRL(m, r.start), height: LABEL_MM * 0.9, color, anchor: 'middle' });
      const e = pts[pts.length - 1];
      out.texts.push({ at: [e[0], e[1] - 3 * scale], text: formatRL(m, r.end), height: LABEL_MM * 0.9, color, anchor: 'middle' });
    }
    return;
  }
  if (a.mark === 'pit') {
    const c = pts[0];
    const color = ink ?? STORMWATER_INK;
    const h = Math.max((a.size ?? PIT_SIZE) / 2, 1.5 * scale);
    const sq: Vec2[] = [[c[0] - h, c[1] - h], [c[0] + h, c[1] - h], [c[0] + h, c[1] + h], [c[0] - h, c[1] + h]];
    for (let i = 0; i < 4; i++) out.lines.push({ a: sq[i], b: sq[(i + 1) % 4], color, weight: 0.25 });
    out.lines.push({ a: sq[0], b: sq[2], color, weight: 0.13 }, { a: sq[1], b: sq[3], color, weight: 0.13 });
    out.texts.push({ at: [c[0] + h + 1 * scale, c[1] - LABEL_MM * 0.4 * scale], text: a.label?.trim() || 'SWP', height: LABEL_MM, color, anchor: 'start' });
    return;
  }
  if (a.mark === 'downpipe') {
    const c = pts[0];
    const color = ink ?? STORMWATER_INK;
    const rr = Math.max((a.size ?? DOWNPIPE_SIZE) / 2, 1 * scale);
    pushCircle(out, c, rr, color, 0.25, 16);
    out.fills.push({ ring: Array.from({ length: 12 }, (_, i): Vec2 => [c[0] + rr * 0.45 * Math.cos((i * Math.PI) / 6), c[1] + rr * 0.45 * Math.sin((i * Math.PI) / 6)]), color });
    out.texts.push({ at: [c[0] + rr + 1 * scale, c[1] - LABEL_MM * 0.4 * scale], text: a.label?.trim() || 'DP', height: LABEL_MM, color, anchor: 'start' });
    return;
  }
  // Pipe: dashed run, a flow arrow at the middle, the size and grade along it.
  if (pts.length < 2) return;
  const color = ink ?? STORMWATER_INK;
  for (let i = 1; i < pts.length; i++) pushDashed(out, pts[i - 1], pts[i], [4, 1.5], scale, color, 0.35);
  const mid = midAlong(pts);
  pushArrowHead(out, mid.at, mid.b[0] - mid.a[0], mid.b[1] - mid.a[1], 2.5 * scale, color);
  pushLabelAlong(out, mid.at, mid.a, mid.b, pipeLabel(a), scale, color, 1.6);
};

/** Every site mark a plan of `levelId` prints, layers and the renovation filter applied by the caller's predicate. */
export const siteMarksPrint = (
  m: SceneModel,
  levelId: Id,
  scale: number,
  keep: (a: SiteMarkAnno) => boolean,
  out: AnnoPrintSet,
  inkOf: (a: SiteMarkAnno) => string | undefined = () => undefined,
): void => {
  let sample: ((p: Vec2) => number | null) | undefined;
  for (const a of Object.values(m.annotations)) {
    if (a.kind !== 'siteMark' || !siteMarkOnLevel(a, levelId) || !keep(a)) continue;
    if (a.mark === 'gradient') sample ??= terrainElevationSampler(m);
    siteMarkPrint(m, a, scale, out, sample, inkOf(a));
  }
};

// --- Site walls ----------------------------------------------------------------

/** What a retaining wall retains: its top RL and the ground RL on its low side. */
export interface RetainingLevels {
  top: number;
  bottom: number;
}

/** The ground either side of a wall at its middle: [left, right] (null where no terrain). */
export const groundBesideWall = (
  m: SceneModel,
  w: Wall,
  sample: (p: Vec2) => number | null = terrainElevationSampler(m),
): [number | null, number | null] => {
  const [a, b] = [w.baseline[0], w.baseline[w.baseline.length - 1]];
  const L = len(a, b);
  if (L < 1) return [null, null];
  const nx = -(b[1] - a[1]) / L;
  const ny = (b[0] - a[0]) / L;
  const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const off = wallThickness(m, w) + 300;
  return [sample([mid[0] + nx * off, mid[1] + ny * off]), sample([mid[0] - nx * off, mid[1] - ny * off])];
};

/**
 * A retaining wall's top RL (the wall's top) and bottom RL (the ground on its
 * low side, read from the terrain; the wall's base where no terrain is).
 */
export const retainingLevels = (m: SceneModel, w: Wall, sample?: (p: Vec2) => number | null): RetainingLevels => {
  const base = baseZOfWall(m, w.id);
  const top = base + wallHeight(m, w);
  const [l, r] = groundBesideWall(m, w, sample);
  const ground = [l, r].filter((z): z is number => z !== null);
  return { top, bottom: ground.length ? Math.min(...ground) : base };
};

/**
 * The base and height a retaining wall takes from the terrain beside it: the
 * base at the low side's ground, the top at the high side's. Null when the
 * terrain does not cover both sides or they are within 50 mm.
 */
export const retainingFromTerrain = (m: SceneModel, w: Wall, sample?: (p: Vec2) => number | null): { base: number; height: number } | null => {
  const [l, r] = groundBesideWall(m, w, sample);
  if (l === null || r === null || Math.abs(l - r) < 50) return null;
  return { base: Math.min(l, r), height: Math.abs(l - r) };
};

/** A site wall's plan label: "FENCE 1800 H" or "RETAINING WALL  TW RL 23.450  BW RL 22.100". */
export const siteWallLabel = (m: SceneModel, w: Wall, sample?: (p: Vec2) => number | null): string | null => {
  if (w.siteKind === 'fence') return `FENCE ${Math.round(wallHeight(m, w))} H`;
  if (w.siteKind === 'retaining') {
    const r = retainingLevels(m, w, sample);
    return `RETAINING WALL  TW ${formatRL(m, r.top)}  BW ${formatRL(m, r.bottom)}`;
  }
  return null;
};

/** The labels of the site walls on a plan of `levelId`, along each wall on its left side. */
export const siteWallsPrint = (
  m: SceneModel,
  walls: readonly Wall[],
  scale: number,
  out: AnnoPrintSet,
  inkOf: (w: Wall) => string | undefined = () => undefined,
): void => {
  let sample: ((p: Vec2) => number | null) | undefined;
  for (const w of walls) {
    if (!w.siteKind) continue;
    if (w.siteKind === 'retaining') sample ??= terrainElevationSampler(m);
    const text = siteWallLabel(m, w, sample);
    const [a, b] = [w.baseline[0], w.baseline[w.baseline.length - 1]];
    if (!text || len(a, b) < 1) continue;
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const lift = wallThickness(m, w) / 2 / scale + 1.4;
    pushLabelAlong(out, mid, a, b, text, scale, inkOf(w) ?? SITE_INK, lift);
  }
};

// --- Contours and spot levels ------------------------------------------------------

/** Whether a plan view shows its terrains' contours and spot levels (v104). */
export const siteLevelsOn = (view: View | null | undefined): boolean => !!view && view.kind === 'plan' && view.siteLevels === true;

/** The contours (with an RL label each) and spot levels (a cross and its RL) of `terrains`, under the project datum (mm). */
export const siteLevelsPrint = (terrains: readonly Terrain[], scale: number, out: AnnoPrintSet, datum = 0): void => {
  const color = SITE_LEVEL_INK;
  for (const t of terrains) {
    for (const c of Object.values(t.contours)) {
      const pts = c.points.map((p): Vec2 => [p[0], p[1]]);
      if (pts.length < 2) continue;
      const ring = c.closed ? [...pts, pts[0]] : pts;
      for (let i = 1; i < ring.length; i++) out.lines.push({ a: ring[i - 1], b: ring[i], color, weight: 0.13 });
      const mid = midAlong(ring);
      out.texts.push({ at: mid.at, text: (((c.points[0]?.[2] ?? 0) + datum) / 1000).toFixed(2), height: 1.8, color, anchor: 'middle', rotation: readableAngle(mid.a, mid.b) });
    }
    for (const sp of Object.values(t.points)) {
      const [x, y, z] = sp.position;
      const k = 0.8 * scale;
      out.lines.push({ a: [x - k, y - k], b: [x + k, y + k], color, weight: 0.18 }, { a: [x - k, y + k], b: [x + k, y - k], color, weight: 0.18 });
      out.texts.push({ at: [x + 1.2 * scale, y + 0.6 * scale], text: rlText(z + datum), height: 1.8, color, anchor: 'start' });
    }
  }
};

/** Terrains drawn on a plan of `levelId` (home, span or all storeys), not on a hidden layer. */
export const terrainsOnPlan = (m: SceneModel, levelId: Id, hidden: Record<Id, boolean>): Terrain[] => {
  const levelIndex = buildLevelIndex(m);
  return Object.values(m.terrains).filter((t) => isShownOnLevel(t, levelId, levelIndex) && !(t.layerId && hidden[t.layerId]));
};

// --- Grid lines in sections and elevations ---------------------------------------

/** Where one grid line crosses a section or elevation: its h in the drawing and its label. */
export interface SectionGridCrossing {
  h: number;
  label: string;
  id: Id;
}

/** Grid lines closer than this to parallel with the cut (degrees) are left out. */
const GRID_MIN_ANGLE = 20;

/**
 * The grid lines a section or elevation view crosses: each grid line taken as
 * an infinite line, met with the view's cut line, kept inside the view's crop.
 */
export const sectionGridCrossings = (m: SceneModel, view: View, keep: (a: SiteMarkAnno) => boolean = () => true): SectionGridCrossing[] => {
  const line = view.sectionLineId ? m.sectionLines[view.sectionLineId] : undefined;
  if (!line) return [];
  const plane = sectionPlaneOf(line);
  if (!plane) return [];
  // The drawn crop gathers the model's solids: only with grid lines to crop.
  if (!Object.values(m.annotations).some((a) => a.kind === 'siteMark' && a.mark === 'grid')) return [];
  const settings = resolveViewSettings(view, m);
  const crop = sectionDrawnCrop(m, line, hiddenLayerMap(settings), renoContext(m, resolveViewSettings(view, m).renovationFilterId))?.h;
  const out: SectionGridCrossing[] = [];
  const sinMin = Math.sin((GRID_MIN_ANGLE * Math.PI) / 180);
  for (const a of Object.values(m.annotations)) {
    if (a.kind !== 'siteMark' || a.mark !== 'grid' || a.points.length < 2 || !keep(a)) continue;
    const [p, q] = a.points;
    const L = len(p, q);
    if (L < 1) continue;
    const d: Vec2 = [(q[0] - p[0]) / L, (q[1] - p[1]) / L];
    // Solve origin + h * plane.h = p + t * d.
    const den = plane.h[0] * -d[1] - plane.h[1] * -d[0];
    if (Math.abs(den) < sinMin) continue;
    const rx = p[0] - plane.origin[0];
    const ry = p[1] - plane.origin[1];
    const h = (rx * -d[1] - ry * -d[0]) / den;
    if (crop && (h < Math.min(...crop) - 1 || h > Math.max(...crop) + 1)) continue;
    out.push({ h, label: a.label ?? '', id: a.id });
  }
  return out.sort((x, y) => x.h - y.h);
};

/** The vertical reach of grid lines in a section: from below the lowest storey to above the highest storey's top. */
export const sectionGridRange = (m: SceneModel): [number, number] => {
  const levels = Object.values(m.levels);
  if (!levels.length) return [-500, 3500];
  const lo = Math.min(...levels.map((l) => l.elevation));
  const top = Math.max(...levels.map((l) => l.elevation + levelHeight(m, l.id)));
  return [lo - 500, top + 1000];
};

/** The grid lines of a section or elevation view as print primitives in its drawing plane (h, v). */
export const sectionGridPrint = (m: SceneModel, view: View, scale: number, out: AnnoPrintSet, keep?: (a: SiteMarkAnno) => boolean): void => {
  const crossings = sectionGridCrossings(m, view, keep);
  if (!crossings.length) return;
  const [v0, v1] = sectionGridRange(m);
  const r = GRID_BUBBLE_MM * scale;
  for (const c of crossings) {
    pushDashed(out, [c.h, v0], [c.h, v1], [8, 1.5, 1.5, 1.5], scale, GRID_INK, 0.18);
    const centre: Vec2 = [c.h, v1 + r];
    pushCircle(out, centre, r, GRID_INK, 0.25);
    if (c.label) out.texts.push({ at: [centre[0], centre[1] - GRID_TEXT_MM * 0.4 * scale], text: c.label, height: GRID_TEXT_MM, color: GRID_INK, anchor: 'middle' });
  }
};

/** The storey a new site mark is stamped with (grid lines get none). */
export const siteMarkLevel = (mark: SiteMarkAnno['mark'], activeLevelId: Id | null | undefined): Id | undefined =>
  mark === 'grid' ? undefined : (activeLevelId ?? LEVEL_0_ID);

/** The next grid label after the existing ones of the same family: letters after letters, numbers after numbers. */
export const nextGridLabel = (m: SceneModel, family: 'letter' | 'number'): string => {
  const used = Object.values(m.annotations)
    .filter((a): a is SiteMarkAnno => a.kind === 'siteMark' && a.mark === 'grid')
    .map((a) => (a.label ?? '').trim().toUpperCase());
  if (family === 'number') {
    const nums = used.map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0);
    return String(nums.length ? Math.max(...nums) + 1 : 1);
  }
  // Letters skip I and O (they read as 1 and 0).
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (const ch of letters) if (!used.includes(ch)) return ch;
  return 'A1';
};
