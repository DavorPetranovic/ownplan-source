/**
 * Elevations as named views on the section engine (v84, decision D3, gap
 * G14). An elevation is a {@link SectionLine} with `marker: 'elevation'`
 * placed outside the building and looking at it: the section engine draws it
 * with no cut, cropped to the marker segment and to whatever building stands
 * past it (sectionScene.ts drawnCrop), on a ground line read at the
 * building face (`SectionLine.groundAt`). An interior elevation
 * (`marker: 'interior'`) stands inside a room and looks at one wall, cropped
 * to the room's width and storey height.
 *
 * This module holds the pure parts: the building box the four elevations are
 * placed around, the four-elevation command's records, the interior
 * elevation's room probe, the load migration of legacy flat elevation views,
 * and the plan marker glyph that the canvas and both print emitters draw.
 */
import { type SceneModel, type SectionLine, type View, type Id, LEVEL_0_ID } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { gatherSectionJobs } from './sectionScene';
import { framedJobs, meshBox, siteWorkJobs } from './siteJobs';
import { sectionDir, sectionNormal } from './sectionLine';
import { modelPlanBounds } from './extents';
import { textHalfExtents } from '../annotation/textBackground';

/** A plan box (model mm). */
export interface PlanBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * The plan box of the building: every solid the section engine draws except
 * what is site (siteJobs.ts, the rule an elevation's width follows); with no
 * building, its fences, retaining walls and landscape objects. Falls back
 * to the plan extents of the model's linework when there are no solids; null
 * for an empty model.
 */
export const buildingPlanBox = (m: SceneModel): PlanBox | null => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const jobs = gatherSectionJobs(m, {}, { terrains: false, openingBodies: false, slabLayers: false, plants: false });
  const building = framedJobs(m, jobs);
  for (const job of building.length ? building : siteWorkJobs(m, jobs))
    for (const mesh of job.meshes) {
      const b = meshBox(mesh);
      minX = Math.min(minX, b[0]);
      minY = Math.min(minY, b[1]);
      maxX = Math.max(maxX, b[2]);
      maxY = Math.max(maxY, b[3]);
    }
  if (Number.isFinite(minX) && maxX - minX + (maxY - minY) > 1e-6) return { minX, minY, maxX, maxY };
  const b = modelPlanBounds(m);
  return b && b.maxX - b.minX + (b.maxY - b.minY) > 1e-6 ? b : null;
};

/** The four exterior elevations, named for the face each one looks at (plan +Y is north). */
export type ElevationFace = 'north' | 'east' | 'south' | 'west';
export const ELEVATION_FACES: ElevationFace[] = ['north', 'east', 'south', 'west'];
const FACE_NAMES: Record<ElevationFace, string> = {
  north: 'North Elevation',
  east: 'East Elevation',
  south: 'South Elevation',
  west: 'West Elevation',
};

/** The marker-line geometry of one exterior elevation around `box`. */
export const elevationLineGeometry = (
  box: PlanBox,
  face: ElevationFace,
): Pick<SectionLine, 'a' | 'b' | 'side' | 'depth' | 'groundAt'> => {
  const w = box.maxX - box.minX;
  const d = box.maxY - box.minY;
  // The viewer stands clear of the building; the line runs past both corners
  // so the drawing frames the whole face with a margin.
  const off = Math.max(2000, 0.15 * Math.max(w, d));
  const ext = off / 2;
  const depth = (across: number) => off + across + 1000;
  switch (face) {
    case 'north':
      return { a: [box.minX - ext, box.maxY + off], b: [box.maxX + ext, box.maxY + off], side: -1, depth: depth(d), groundAt: off };
    case 'south':
      return { a: [box.minX - ext, box.minY - off], b: [box.maxX + ext, box.minY - off], side: 1, depth: depth(d), groundAt: off };
    case 'east':
      return { a: [box.maxX + off, box.minY - ext], b: [box.maxX + off, box.maxY + ext], side: 1, depth: depth(w), groundAt: off };
    case 'west':
      return { a: [box.minX - off, box.minY - ext], b: [box.minX - off, box.maxY + ext], side: -1, depth: depth(w), groundAt: off };
  }
};

/** `base`, or `base 2`, `base 3`, ... when a marker or view already carries the name. */
export const freeMarkerName = (m: SceneModel, base: string): string => {
  const taken = new Set([...Object.values(m.sectionLines).map((s) => s.name), ...Object.values(m.views).map((v) => v.name)]);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
};

/** Ids and fields the store supplies for each new marker (ids, Space, layer, renovation). */
export interface NewMarkerOpts {
  makeId: (prefix: string) => Id;
  spaceId?: Id | null;
  extra?: Partial<Pick<SectionLine, 'layerId' | 'renovation'>>;
}

/** Add a marker line and its driving section view to `m`; returns the line id. */
const addMarker = (m: SceneModel, fields: Omit<SectionLine, 'id' | 'viewId'>, opts: NewMarkerOpts): Id => {
  const lineId = opts.makeId('secline');
  const viewId = opts.makeId('view');
  m.views[viewId] = {
    id: viewId,
    name: fields.name,
    kind: 'section',
    scale: 100,
    ...(opts.spaceId ? { spaceId: opts.spaceId } : {}),
    sectionLineId: lineId,
    seeThroughGlass: true,
  };
  m.sectionLines[lineId] = { id: lineId, viewId, ...fields, ...(opts.extra ?? {}) };
  return lineId;
};

/**
 * The face an exterior elevation marker looks at, read from its viewing
 * direction (within about 25 degrees of a plan axis), or null. A north
 * elevation stands north of the building and looks south.
 */
export const elevationFaceOf = (line: SectionLine): ElevationFace | null => {
  if (line.marker !== 'elevation') return null;
  const n = sectionNormal(line);
  if (!n) return null;
  const COS = 0.9;
  if (n[1] <= -COS) return 'north';
  if (n[1] >= COS) return 'south';
  if (n[0] <= -COS) return 'east';
  if (n[0] >= COS) return 'west';
  return null;
};

/** The faces that already have an exterior elevation in `m`. */
export const elevatedFaces = (m: SceneModel): Set<ElevationFace> => {
  const out = new Set<ElevationFace>();
  for (const line of Object.values(m.sectionLines)) {
    const face = elevationFaceOf(line);
    if (face) out.add(face);
  }
  return out;
};

/**
 * The Elevations command: the named exterior elevations (North, East, South,
 * West) around the building in one step, each a section-engine view with its
 * marker. A direction that already has an elevation is left alone, so the
 * command only fills in the missing ones. Returns the new line ids in N, E,
 * S, W order; empty for an empty model or when all four exist.
 */
export const addFourElevations = (m: SceneModel, opts: NewMarkerOpts): Id[] => {
  const box = buildingPlanBox(m);
  if (!box) return [];
  const have = elevatedFaces(m);
  return ELEVATION_FACES.filter((face) => !have.has(face)).map((face) =>
    addMarker(m, { name: freeMarkerName(m, FACE_NAMES[face]), marker: 'elevation', ...elevationLineGeometry(box, face), belowGround: 'hidden' }, opts),
  );
};

/**
 * Probe heights above the storey (mm): below sills, at sill height, below a
 * door head, above a standard door head (2100), and just under the storey
 * above. Heights at or above the storey height `H` are left out.
 */
const probeHeights = (H: number): number[] =>
  [...new Set([300, 1200, 2000, 2350, Math.round(H - 150)])].filter((h) => h > 0 && h < H - 50).sort((a, b) => a - b);
const FALLBACK_HALF_WIDTH = 2000;
const FALLBACK_DEPTH = 3000;
const INTO_WALL = 100;
/** Ahead rays run across the room at these fractions of each half width (0 = through the viewer). */
const AHEAD_OFFSETS = [-0.45, -0.25, 0, 0.25, 0.45];
/** Side rays start at these distances ahead of the viewer (mm), capped inside the room. */
const SIDE_STEPS = [0, 400, 800, 1200];

/** A plan segment of a horizontal slice, tagged with the solid it came from. */
interface SliceSeg {
  a: Vec2;
  b: Vec2;
  id: Id;
}

/** Plan segments where every solid crosses the horizontal plane `z` (terrain left out). */
const planSliceSegments = (m: SceneModel, z: number): SliceSeg[] => {
  const out: SliceSeg[] = [];
  for (const job of gatherSectionJobs(m, {}, { terrains: false, slabLayers: false, imported: false, plants: false })) {
    for (const { positions: p, indices: ix } of job.meshes) {
      for (let t = 0; t < ix.length; t += 3) {
        const v = [ix[t], ix[t + 1], ix[t + 2]].map((i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
        const pts: Vec2[] = [];
        for (let e = 0; e < 3; e++) {
          const a = v[e];
          const b = v[(e + 1) % 3];
          if (a[2] > z === b[2] > z) continue;
          const s = (z - a[2]) / (b[2] - a[2]);
          pts.push([a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])]);
        }
        if (pts.length === 2) out.push({ a: pts[0], b: pts[1], id: job.solidId });
      }
    }
  }
  return out;
};

interface RayHit {
  t: number;
  id: Id;
  /** Index of the ray origin the hit came from. */
  origin: number;
}

/** Distance along the unit ray `p + t·d` to the nearest segment and its solid, or null. */
const rayHit = (segs: SliceSeg[], p: Vec2, d: Vec2): { t: number; id: Id } | null => {
  let best: { t: number; id: Id } | null = null;
  for (const { a, b, id } of segs) {
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const qx = a[0] - p[0];
    const qy = a[1] - p[1];
    const t = (qx * ey - qy * ex) / den;
    const s = (qx * d[1] - qy * d[0]) / den;
    if (t > 1e-6 && s >= -1e-9 && s <= 1 + 1e-9 && (best === null || t < best.t)) best = { t, id };
  }
  return best;
};

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

/**
 * The wall a bundle of rays (every origin, every probe height, direction
 * `dir`) runs into: the solid hit by the most rays, ties going to the nearer
 * one. A door or window lets a few rays through and a bench or an island
 * stops a few short, but the wall takes the rest. Null when no ray hits.
 */
const wallHits = (slices: SliceSeg[][], origins: Vec2[], dir: Vec2): RayHit[] | null => {
  const byId = new Map<Id, RayHit[]>();
  origins.forEach((o, origin) => {
    for (const s of slices) {
      const h = rayHit(s, o, dir);
      if (!h) continue;
      const list = byId.get(h.id) ?? [];
      list.push({ ...h, origin });
      byId.set(h.id, list);
    }
  });
  let best: RayHit[] | null = null;
  for (const hits of byId.values()) {
    if (
      !best ||
      hits.length > best.length ||
      (hits.length === best.length && median(hits.map((h) => h.t)) < median(best.map((h) => h.t)))
    )
      best = hits;
  }
  return best;
};

/**
 * An interior elevation from a point `p` inside a room, looking toward
 * `toward`. The room is probed by bundles of rays at several heights above
 * the storey (one above a standard door head) and from several origins, and
 * the wall in each direction is the solid most of them hit, so an opening in
 * the wall or a low object in the room does not change which wall is found.
 * The marker line runs across the room through `p` (from side wall to side
 * wall), the depth stops just inside the wall looked at, and the drawing is
 * cropped to the storey height. Fallback sizes apply where no ray finds a wall.
 */
export const interiorElevationGeometry = (
  m: SceneModel,
  p: Vec2,
  toward: Vec2,
  levelId: Id,
): Pick<SectionLine, 'a' | 'b' | 'side' | 'depth' | 'vCrop' | 'levelId'> | null => {
  const dx = toward[0] - p[0];
  const dy = toward[1] - p[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  const d: Vec2 = [dx / len, dy / len];
  // Line direction u = rot-90(d), so side 1 looks along d and the viewer's right is u.
  const u: Vec2 = [d[1], -d[0]];
  const level = m.levels[levelId] ?? m.levels[LEVEL_0_ID];
  const z0 = level?.elevation ?? 0;
  const above = Object.values(m.levels)
    .map((l) => l.elevation)
    .filter((e) => e > z0 + 1)
    .sort((a, b) => a - b)[0];
  const top = above ?? z0 + 2700;
  const slices = probeHeights(top - z0).map((h) => planSliceSegments(m, z0 + h));
  const at = (o: Vec2, along: Vec2, s: number): Vec2 => [o[0] + along[0] * s, o[1] + along[1] * s];
  // 1. A first depth from the viewer's own ray, to keep the side rays inside the room.
  const rough = wallHits(slices, [p], d);
  const roughAhead = rough ? median(rough.map((h) => h.t)) : FALLBACK_DEPTH;
  // 2. Side walls, from rays starting at a few points ahead of the viewer.
  const sideOrigins = SIDE_STEPS.filter((s) => s === 0 || s < 0.8 * roughAhead).map((s) => at(p, d, s));
  const side = (dir: Vec2): number => {
    const hits = wallHits(slices, sideOrigins, dir);
    if (!hits) return FALLBACK_HALF_WIDTH;
    const own = hits.filter((h) => h.origin === 0).map((h) => h.t);
    return own.length > 0 ? Math.min(...own) : median(hits.map((h) => h.t));
  };
  const left = side([-u[0], -u[1]]);
  const right = side(u);
  // 3. The wall looked at, from rays spread across the room; the depth reaches its farthest hit.
  const aheadOrigins = AHEAD_OFFSETS.map((f) => at(p, u, f < 0 ? f * left : f * right));
  const front = wallHits(slices, aheadOrigins, d);
  const ahead = front ? Math.max(...front.map((h) => h.t)) : FALLBACK_DEPTH;
  return {
    a: [p[0] - u[0] * left, p[1] - u[1] * left],
    b: [p[0] + u[0] * right, p[1] + u[1] * right],
    side: 1,
    depth: ahead + INTO_WALL,
    vCrop: [z0 - 300, top + 300],
    levelId: level?.id ?? levelId,
  };
};

/** The next free interior elevation name ("IE-01", "IE-02", ...). */
export const nextInteriorElevationName = (m: SceneModel): string => {
  for (let i = 1; ; i++) {
    const name = `IE-${String(i).padStart(2, '0')}`;
    if (freeMarkerName(m, name) === name) return name;
  }
};

/** Add an interior elevation marker and its view; null when `p` and `toward` coincide. */
export const addInteriorElevation = (m: SceneModel, p: Vec2, toward: Vec2, levelId: Id, opts: NewMarkerOpts): Id | null => {
  const g = interiorElevationGeometry(m, p, toward, levelId);
  if (!g) return null;
  return addMarker(m, { name: nextInteriorElevationName(m), marker: 'interior', ...g, belowGround: 'hidden' }, opts);
};

/** True for a view that reads as an elevation: driven by an elevation marker, or a legacy flat one. */
export const isElevationView = (m: SceneModel, v: View): boolean =>
  v.kind === 'elevation' || (!!v.sectionLineId && !!m.sectionLines[v.sectionLineId]?.marker);

/** Legacy lineless elevation and section views (the flat `elevationAxis` projection). */
const isLegacyFlatView = (v: View): boolean => (v.kind === 'elevation' || v.kind === 'section') && !v.sectionLineId;

/** A stand-in box for a model with nothing built yet: old views still migrate. */
const EMPTY_BOX: PlanBox = { minX: 0, minY: 0, maxX: 10000, maxY: 10000 };

/**
 * Load migration (v84): every legacy flat elevation or section view becomes a
 * section-engine view driven by an elevation marker around the building. The
 * projection axis keeps its reading direction (axis 'x' draws +X to the
 * right, a south elevation; 'y' draws +Y to the right, an east elevation),
 * and a legacy `groundAt` (the cross-axis coordinate of the ground plane, the
 * face the view measured) places the marker in front of that plane, so the
 * drawing starts at that face; without one the marker stands outside the
 * building box. The view keeps its id, name
 * and settings, so sheets placing it keep their drawings. Idempotent.
 */
export const migrateLegacyElevations = (m: SceneModel): void => {
  const legacy = Object.values(m.views).filter(isLegacyFlatView);
  if (legacy.length === 0) return;
  const box = buildingPlanBox(m) ?? EMPTY_BOX;
  for (const v of legacy) {
    const face: ElevationFace = (v.elevationAxis ?? 'x') === 'y' ? 'east' : 'south';
    let g = elevationLineGeometry(box, face);
    if (typeof v.groundAt === 'number' && Number.isFinite(v.groundAt)) {
      // The legacy ground plane named the face the view measured: the marker
      // stands `off` in front of that plane, so the drawing shows that face
      // on the ground line read there. South looks +Y, east looks -X.
      const off = g.groundAt!;
      const ga = v.groundAt;
      g =
        face === 'south'
          ? { ...g, a: [g.a[0], ga - off], b: [g.b[0], ga - off], depth: off + Math.max(0, box.maxY - ga) + 1000, groundAt: off }
          : { ...g, a: [ga + off, g.a[1]], b: [ga + off, g.b[1]], depth: off + Math.max(0, ga - box.minX) + 1000, groundAt: off };
    }
    let lineId = `${v.id}-elev`;
    while (m.sectionLines[lineId]) lineId += '_';
    m.sectionLines[lineId] = { id: lineId, name: v.name, viewId: v.id, marker: 'elevation', ...g };
    v.kind = 'section';
    v.sectionLineId = lineId;
    delete v.elevationAxis;
    delete v.groundAt;
  }
};

/** The plan marker glyph's sizes in paper mm (drawn at the view's scale). */
export const ELEVATION_MARKER_MM = { radius: 4, tip: 7.5, text: 2.5, weight: 0.25, extentWeight: 0.13 };
/** Paper mm from a marker name to its sheet reference behind it (G19). */
const REF_STEP_MM = 3;
/** Glyph height of a sheet reference, and the longest common one, which the place beside a marker is kept for. */
const REF_TEXT_MM = 2;
const REF_SAMPLE = '12/A-201';
/** Paper mm between a marker's circle and the texts beside it. */
const SIDE_GAP_MM = 1;
const CIRCLE_SEGMENTS = 32;

/**
 * Where a marker's name and sheet reference stand (their middles, model mm):
 * behind the circle, `back` paper mm from its centre, the reference one step
 * further. A marker looking more east or west than north or south has no room
 * for two upright texts in a row there: the name stands above the reference,
 * both beside the circle, clear of it whatever the name's length.
 */
const markerTexts = (c: Vec2, n: Vec2, r: number, back: number, name: string, textMm: number, k: number): { name: Vec2; ref: Vec2 } => {
  if (Math.abs(n[0]) <= Math.abs(n[1]) + 1e-6)
    return {
      name: [c[0] - n[0] * back * k, c[1] - n[1] * back * k],
      ref: [c[0] - n[0] * (back + REF_STEP_MM) * k, c[1] - n[1] * (back + REF_STEP_MM) * k],
    };
  const half = Math.max(textHalfExtents(name, textMm)[0], textHalfExtents(REF_SAMPLE, REF_TEXT_MM)[0]);
  const x = c[0] - Math.sign(n[0]) * (r + SIDE_GAP_MM + half) * k;
  const y = c[1] - n[1] * back * k;
  return { name: [x, y + (REF_STEP_MM / 2) * k], ref: [x, y - (REF_STEP_MM / 2) * k] };
};

/**
 * An elevation marker as drawn in plan (model mm), one description for the
 * canvas and both print emitters: a circle at the middle of the marker line,
 * a filled pointer across it toward the face looked at, the name behind it
 * (beside it when the marker looks east or west), and, for an interior elevation, the cropped width as a thin line.
 */
export interface ElevationMarkerGlyph {
  center: Vec2;
  /** Closed ring (first point not repeated). */
  circle: Vec2[];
  /** Filled triangle: the two diameter ends and the tip. */
  pointer: Vec2[];
  label: { at: Vec2; text: string; height: number };
  /** Where the name stood before v129, behind the circle whichever way it looks: drawings placed by their content then are still placed by it. */
  labelWas: Vec2;
  /** Where the sheet reference prints: behind the name, or under it when the marker looks east or west (G19). */
  refAt: Vec2;
  /** Interior elevations: the marker line (the drawing's width). */
  extent?: [Vec2, Vec2];
}

/** The plan glyph of an elevation marker at drawing scale 1:`scale`; null for a section or a degenerate line. */
export const elevationMarkerGlyph = (line: SectionLine, scale: number): ElevationMarkerGlyph | null => {
  if (!line.marker) return null;
  const u = sectionDir(line);
  const n = sectionNormal(line);
  if (!u || !n) return null;
  const k = Math.max(1, scale);
  const r = ELEVATION_MARKER_MM.radius * k;
  const c: Vec2 = [(line.a[0] + line.b[0]) / 2, (line.a[1] + line.b[1]) / 2];
  const circle: Vec2[] = [];
  for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
    const t = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
    circle.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
  }
  const tip = ELEVATION_MARKER_MM.tip * k;
  const pointer: Vec2[] = [
    [c[0] - u[0] * r, c[1] - u[1] * r],
    [c[0] + u[0] * r, c[1] + u[1] * r],
    [c[0] + n[0] * tip, c[1] + n[1] * tip],
  ];
  const back = ELEVATION_MARKER_MM.radius + ELEVATION_MARKER_MM.text * 1.6;
  const texts = markerTexts(c, n, ELEVATION_MARKER_MM.radius, back, line.name, ELEVATION_MARKER_MM.text, k);
  return {
    center: c,
    circle,
    pointer,
    label: { at: texts.name, text: line.name, height: ELEVATION_MARKER_MM.text },
    labelWas: [c[0] - n[0] * back * k, c[1] - n[1] * back * k],
    refAt: texts.ref,
    ...(line.marker === 'interior' ? { extent: [line.a, line.b] as [Vec2, Vec2] } : {}),
  };
};

/** The printed section marker's sizes in paper mm (gap G19), drawn at the view's scale. */
export const SECTION_MARKER_MM = { radius: 3.5, tip: 6.5, text: 2.5, ref: 2, weight: 0.25, lineWeight: 0.13, stub: 6, stubWeight: 0.5 };

/** One end of a printed section marker: a head circle beyond the line end, its pointer and its name. */
export interface SectionMarkerHead {
  center: Vec2;
  circle: Vec2[];
  pointer: Vec2[];
  label: { at: Vec2; text: string; height: number };
  /** Where the sheet reference sits, behind the name or under it (model mm). */
  refAt: Vec2;
}

/**
 * A section marker as it prints on a plan (gap G19, model mm): the cut line
 * thin with heavy stubs at its ends, and at each end a head circle with a
 * filled pointer toward the viewing side, the name behind it, and a spot for
 * the sheet reference behind the name. Null for an elevation marker or a
 * degenerate line.
 */
export interface SectionMarkerGlyph {
  line: [Vec2, Vec2];
  stubs: [Vec2, Vec2][];
  heads: SectionMarkerHead[];
}

export const sectionMarkerGlyph = (line: SectionLine, scale: number): SectionMarkerGlyph | null => {
  if (line.marker) return null;
  const u = sectionDir(line);
  const n = sectionNormal(line);
  if (!u || !n) return null;
  const k = Math.max(1, scale);
  const S = SECTION_MARKER_MM;
  const r = S.radius * k;
  const len = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]);
  const stub = Math.min(S.stub * k, len / 2);
  const head = (end: Vec2, out: number): SectionMarkerHead => {
    const c: Vec2 = [end[0] + u[0] * r * out, end[1] + u[1] * r * out];
    const circle: Vec2[] = [];
    for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
      const t = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
      circle.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
    }
    const tip = S.tip * k;
    const texts = markerTexts(c, n, S.radius, S.radius + S.text * 1.4, line.name, S.text, k);
    return {
      center: c,
      circle,
      pointer: [
        [c[0] - u[0] * r, c[1] - u[1] * r],
        [c[0] + u[0] * r, c[1] + u[1] * r],
        [c[0] + n[0] * tip, c[1] + n[1] * tip],
      ],
      label: { at: texts.name, text: line.name, height: S.text },
      refAt: texts.ref,
    };
  };
  return {
    line: [line.a, line.b],
    stubs: [
      [line.a, [line.a[0] + u[0] * stub, line.a[1] + u[1] * stub]],
      [line.b, [line.b[0] - u[0] * stub, line.b[1] - u[1] * stub]],
    ],
    heads: [head(line.a, -1), head(line.b, 1)],
  };
};

/**
 * A storey is deleted: interior elevation markers placed on it move to
 * `fallbackId` (the storey its other elements move to), so they keep showing
 * on a plan. The drawing keeps its crop, since the room it looks at stays.
 */
export const retargetInteriorMarkers = (m: SceneModel, removedId: Id, fallbackId: Id): void => {
  for (const line of Object.values(m.sectionLines))
    if (line.marker === 'interior' && line.levelId === removedId) line.levelId = fallbackId;
};

/** Does an elevation marker show on the plan of `levelId`? Exterior: every storey; interior: its own. */
export const elevationMarkerOnLevel = (line: SectionLine, levelId: Id): boolean =>
  !!line.marker && (line.marker !== 'interior' || !line.levelId || line.levelId === levelId);
