/**
 * Section scene assembly (Sections stages 2-3). Given a
 * {@link SectionLine}, builds everything the section canvas (and later the
 * sheet renderers) draws:
 *
 * - **Cut regions**: every solid sliced at the plane (`meshSectionCut`),
 *   loops classified into outer + holes, filled as poché in the solid's
 *   material colour and outlined heavy. Open chains (terrain TIN surfaces)
 *   contribute the outline without a fill.
 * - **Beyond bodies**: each solid clipped to the viewing slab
 *   (`clipMeshToSectionSlab`), in section-frame (h, v, w). Two consumers:
 *   rendered opaque (with a depth-mapped z) so nearer bodies occlude farther
 *   ones on screen, AND fed — via {@link sectionBeyondHlrMeshes} — to the
 *   vendored hidden-line-removal engine (render/projection/hlr.ts, reused
 *   UNCHANGED) for the true vector beyond linework. That caching/scheduling
 *   is a React concern (rAF-sliced, stale-while-recompute) and lives in the
 *   render layer (SectionView2D.tsx), not here.
 *
 * Solid coverage mirrors the 3D scene: extrusions (incl. tilt), revolves,
 * sweeps, lofts, walls, terrains, plus grouped/placed members with their
 * instance transform baked in (the plan renderers transform at draw time;
 * here everything must live in ONE world frame before slicing). Layer
 * visibility is honoured, and so is the view's renovation filter (v86: a
 * hidden status drops the solid, an override recolours its cut and its beyond
 * lines, see `sectionRenoStyles`). A Solid
 * Element Operation target contributes its cached cut body (the one 3D
 * draws), or its plain body while the engine loads or when the cut failed;
 * this one gather feeds the plan cut, sections and sheet sections alike.
 * Its operators are left out (G23): 3D draws them as ghosts, and the target's
 * cut body already holds the void. Imported models join as world-frame jobs,
 * and each cut carries its material's hatch (`sectionHatch.ts`).
 *
 * Pure module — no three.js, no React. Perf: one full rebuild per model
 * change (meshes are rebuilt by the 3D scene at the same cadence); the
 * expensive HLR step is cached separately, keyed by content hash.
 */
import { type SceneModel, type SectionLine, type Id, type OpeningLinesMode, type RenovationStatus, type WallOpening, type Railing, type RevolveSolid, LEVEL_0_ID, DEFAULT_TERRAIN_BAND_DEPTH, isFreeOpening } from '../types';
import { type RenoContext, isRenoHidden, renoStyle, statusOf } from '../renovation';
import { type Vec2 } from '../geometry/vec2';
import {
  type SectionPlane,
  type SectionCrop,
  type CutRegion,
  type SectionBody,
  meshSectionCut,
  classifyCutLoops,
  clipMeshToSectionSlab,
  cropRing,
  cropPolyline,
  cropSectionBody,
  cropSegment,
} from '../geometry/meshSection';
import { naturalGroundSampler } from './ground';
import { heightPlaneStyleOf, sampleGroundAlong, sectionEnvelopeOverlay, type SectionEnvelope } from './sectionEnvelope';
import { type MeshData, type SlabLayerMesh } from '../mesh/extrude';
import { buildExtrusionMesh, buildSlabLayerMeshes } from '../mesh/extrude';
import { slabTypeOf } from '../slabs';
import { revolveSectionMeshes } from '../mesh/revolve';
import { buildSweepMesh } from '../mesh/sweep';
import { buildLoftMesh } from '../mesh/loft';
import { freeformMeshes } from '../mesh/freeform';
import { plantBodies } from '../planting/plan';
import { buildWallMesh } from '../wall/mesh';
import { sharedElementMeshes } from '../mesh/sharedElementMeshes';
import { freezeShared } from '../derived/cacheCare';
import { resolveStair } from '../stairs/resolve';
import { roofElementMeshes } from '../roofs/parts';
import { buildStructuralMesh, structuralMembersOf } from '../structural';
import { railingParts, RAILING_GLASS_COLOR, RAILING_GLASS_OPACITY, type RailingPartMesh } from '../railings';
import { RecordedMemo } from '../deps/recordedMemo';
import { isSealedTable } from '../deps/depsIndex';
import { placeOpeningMeshCached, resolveOpeningObject, type OpeningPart } from '../openingObjects/resolve';
import { terrainMesh } from '../terrain/triangulate';
import { importedProjectionMesh } from '../mesh/imported';
import { sectionDir } from './sectionLine';
import { isLayerHidden } from '../model';
import { defMemberIds, instanceLift, isGroupHidden } from '../group';
import { applyTransform, type Transform } from '../geometry/transform';
import { memberArrayOffsets } from '../objectMembers';
import { booleanTargetIds, slabCutBodyLayers, solidCutBody, terrainCutMesh2d } from '../boolean/display2d';
import type { ElevationOpeningLines } from './project';
import { sectionOpeningLines } from './sectionOpeningLines';
import { sectionPlants, type SectionPlantLines } from './sectionPlants';
import { framedJobs, jobOwner, meshBox } from './siteJobs';
import { sectionWallSkins, sectionSkinPaint, type SectionSkins } from '../wall/skins';
import { showsWallSkins } from '../wall/wallTypes';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { GLASS_LINE, glassLines, isSeeThrough, sectionGlass, throughGlassInk, type SectionGlass } from './seeThrough';
import type { MultiPoly } from '../geometry/polyTypes';
import { aboveGround, regionAboveGround, sectionEarth, type SectionEarth } from './underGround';
import { cutPenLines, type CutPenLines } from './cutPen';
import { aboveElevationGround, earthOfElevation, elevationEarth, type ElevationEarth } from './elevationEarth';

/**
 * The drawing frame of a section line. Horizontal axis `h` is the viewer's
 * right — `u·side`, NOT `u` — so the drawing reads correctly from wherever
 * the viewer stands (flipping the side mirrors the drawing, like real CAD).
 */
export const sectionPlaneOf = (line: SectionLine): SectionPlane | null => {
  const u = sectionDir(line);
  if (!u) return null;
  return {
    origin: line.a,
    h: [u[0] * line.side, u[1] * line.side],
    n: [-u[1] * line.side, u[0] * line.side],
    ...(line.depth && line.depth > 0 ? { depth: line.depth } : {}),
  };
};

/**
 * The stored drawing crop of an elevation marker (v84): the segment `a→b` across
 * (`h` from 0 at `a` to the line's length, signed by the side) and, for an
 * interior elevation, its `vCrop`. Null for a plain section (uncropped). An
 * exterior elevation is drawn through {@link sectionDrawnCrop}, which reaches
 * past the segment to what was built there later.
 */
export const sectionCropOf = (line: SectionLine): SectionCrop | null => {
  if (!line.marker) return null;
  const len = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]);
  const h: [number, number] = line.side === 1 ? [0, len] : [-len, 0];
  const v = line.vCrop ? ([Math.min(...line.vCrop), Math.max(...line.vCrop)] as [number, number]) : undefined;
  return { h, ...(v ? { v } : {}) };
};

/** An elevation's ground line (v84): from the terrain when it covers the face, else flat at the lowest storey. */
export interface SectionGround {
  segments: [Vec2, Vec2][];
  /** True when read from the terrain (natural ground), false for the flat fallback. */
  natural: boolean;
  /** Leader lines of the notes on the drawing: the printed caption keeps clear of them. */
  keepClear?: [Vec2, Vec2][];
}

/** The leader lines of the notes written on the views of a section line. */
const noteLeaders = (m: SceneModel, line: SectionLine): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  for (const a of Object.values(m.annotations ?? {}))
    if (a.kind === 'text' && a.hostViewId && m.views[a.hostViewId]?.sectionLineId === line.id)
      for (const l of a.leaders ?? []) for (let i = 0; i + 1 < l.points.length; i++) out.push([l.points[i], l.points[i + 1]]);
  return out;
};

const GROUND_SAMPLES = 160;

/** Ground line ink and paper weight (mm), as the legacy elevation printed it (v69). */
export const ELEVATION_GROUND_INK = '#7c5c2e';
export const ELEVATION_GROUND_WEIGHT = 0.5;
/** Caption at a natural ground line's right end. */
export const NATURAL_GROUND_LABEL = 'NATURAL GROUND LINE';

/** The right end of a ground line, where its caption sits. */
export const groundCaptionPoint = (g: SectionGround): Vec2 => {
  let p = g.segments[0][0];
  for (const [a, b] of g.segments) {
    if (a[0] > p[0]) p = a;
    if (b[0] > p[0]) p = b;
  }
  return p;
};

/**
 * The ground line of an elevation marker across its crop: the terrain sampled
 * on the vertical plane `line.groundAt` in front of the line (the building
 * face), joined where consecutive samples are covered. With no terrain there,
 * a flat line at the lowest storey shown in sections (any storey when all are
 * hidden), so every elevation stands on a ground line.
 */
export const sectionGroundLine = (
  model: SceneModel,
  line: SectionLine,
  crop: SectionCrop | null = sectionCropOf(line),
): SectionGround | null => {
  const plane = sectionPlaneOf(line);
  if (!plane || !crop?.h) return null;
  const [h0, h1] = crop.h;
  // v93: the natural line reads the existing ground only (a terrain marked
  // finished draws its own line, sectionEnvelope.ts).
  const segments = sampleGroundAlong(naturalGroundSampler(model), plane, line.groundAt ?? 0, h0, h1, 0, GROUND_SAMPLES);
  if (segments.length > 0) return { segments, natural: true };
  const all = Object.values(model.levels), shown = all.filter((l) => l.showInSections !== false); // v110
  const levels = shown.length ? shown : all; // a storey hidden in sections sets neither ground nor frame
  const z = levels.length ? Math.min(...levels.map((l) => l.elevation)) : 0;
  return { segments: [[[h0, z], [h1, z]]], natural: false };
};

/** One solid's cut: fillable regions + unfillable open outlines. */
export interface SectionCut {
  solidId: Id;
  regions: CutRegion[];
  chains: Vec2[][];
  /** Poché colour (the solid's material), or undefined for the default. */
  color?: string;
  /** The material's hatch pattern (built-in or custom id), drawn over the poché (`sectionCutHatches`). */
  hatchId?: Id;
  /** Open chains are outlines only (an imported mesh): no ground poché under them. */
  open?: boolean;
  /**
   * A terrain's ground fill as a band this deep (mm) below each chain, with no
   * bottom line; absent = down to the drawing's ground baseline. See {@link groundPocheRings}.
   */
  groundBand?: number;
  /** A terrain's cut where the drawing hides what lies below the ground: the earth under its line hides what stands beyond the plane (underGround.ts). */
  earth?: boolean;
  /**
   * Space this ground's poché leaves out (the ground as built): above the slabs
   * and ramps in the drawing and, for an existing ground, at and above a finished
   * ground's fill bottom. Every shape is open upward. Absent = the whole fill.
   */
  groundClip?: MultiPoly;
  /** Outline ink of a renovation override (v86); absent = the cut ink. */
  ink?: string;
  /** The ink colours the cut line only, not its hatch (a terrain's own section pen). */
  inkLinesOnly?: boolean;
  /** Outline line type of a renovation override (v86); absent = solid. */
  lineTypeId?: Id;
  /** A typed wall's cut split into skins (v96); painted by {@link sectionCutPaint}. */
  skins?: SectionSkins;
}

/** One section cut as painted at scale 1:`scale`: fills, skin hatches and skin lines. */
export interface SectionCutPaint {
  fills: { region: CutRegion; color?: string }[];
  hatch: { segments: [Vec2, Vec2][]; color: string }[];
  lines: [Vec2, Vec2][];
  coreLines: [Vec2, Vec2][];
}

/**
 * What a cut fills and strokes inside its outline: a typed wall's skins at
 * 1:100 and larger (v96), else its regions in the cut colour. Every section
 * consumer (canvas, sheet, SVG, PDF) paints through this.
 */
export const sectionCutPaint = (cut: SectionCut, scale: number): SectionCutPaint => {
  if (cut.skins && showsWallSkins(scale)) {
    const p = sectionSkinPaint(cut.skins, scale);
    return {
      fills: p.fills.flatMap((f) => f.polys.map((region) => ({ region, color: f.color }))),
      hatch: p.hatch,
      lines: p.lines,
      coreLines: p.coreLines,
    };
  }
  return { fills: cut.regions.map((region) => ({ region, color: cut.color })), hatch: [], lines: [], coreLines: [] };
};

/** The pen lines of each cut of a drawing: its outline heavy, the lines it shares with another cut thin (cutPen.ts). */
export const sectionCutPens = (cuts: readonly SectionCut[], scale: number): CutPenLines[] => {
  const lines = cutPenLines(cuts.flatMap((c) => c.regions), scale);
  let n = 0;
  return cuts.map((c) => {
    const own = lines.slice(n, (n += c.regions.length));
    return { outer: own.flatMap((l) => l.outer), joints: own.flatMap((l) => l.joints) };
  });
};

export interface SectionScene {
  cuts: SectionCut[];
  /**
   * Slab-clipped solid bodies in section-frame (h, v, w) — rendered as opaque
   * surfaces so nearer geometry occludes farther (solids read as SOLID), and
   * the source mesh for the HLR beyond linework (`sectionBeyondHlrMeshes`).
   */
  bodies: {
    solidId: Id;
    body: SectionBody;
    status?: RenovationStatus;
    /** The body's material is see-through (glass), with its colour: what stands behind it can show (seeThrough.ts). */
    clear?: boolean;
    color?: string;
  }[];
  /** Extent of everything drawn; null for an empty section. */
  bounds: { hMin: number; hMax: number; vMin: number; vMax: number } | null;
  /**
   * Renovation overrides in force (v86), by status: the beyond lines of a
   * solid with that status draw in this look (`splitBeyondByStatus`).
   */
  renoStyles?: Partial<Record<RenovationStatus, { color?: string; lineTypeId?: Id }>>;
  /** The elevation marker's drawing crop (v84); absent for a plain section. */
  crop?: SectionCrop;
  /** An elevation's ground line (v84); absent for sections and interior elevations. */
  ground?: SectionGround;
  /** What an elevation hides below its ground line (elevationEarth.ts); absent = nothing. */
  below?: ElevationEarth;
  /** The planning envelope overlay (v93): height plane, breach, finished ground; absent = none. */
  envelope?: SectionEnvelope;
  /** Plants and planting areas as light outlines (sectionPlants.ts), never bodies; absent = none in view. */
  plants?: SectionPlantLines[];
}

/** A gathered solid: world-frame meshes + its poché colour. */
interface SectionJob {
  solidId: Id;
  meshes: MeshData[];
  color?: string;
  /** The material the poché comes from: its hatch fills the cut. */
  materialId?: Id;
  /** See-through: its material (or a part of its own) lets light through (seeThrough.ts isSeeThrough). */
  clear?: boolean;
  /** The owning element's renovation status (v86); absent = existing. */
  status?: RenovationStatus;
  /** Open chains of this job are outlines only (an imported mesh), never ground poché. */
  open?: boolean;
  /** A terrain's band of ground fill (mm), carried onto its cut ({@link SectionCut.groundBand}). */
  groundBand?: number;
  /** Cut only: the job gives no body, so nothing of it is drawn beyond the cut plane. */
  cutOnly?: boolean;
  /** A terrain's own cut line ink and line type (its section display); a renovation override wins. */
  ink?: string;
  lineTypeId?: Id;
  /** A terrain's ground: existing (the default) or finished, for the fill rule in {@link groundPocheRings}. */
  ground?: 'existing' | 'finished';
}

/** Far beyond any drawing (mm): the open side of a clip shape. */
const GROUND_CLIP_FAR = 1e7;

/**
 * The space a floor clears of earth in section: the floor's cut region swept
 * straight up (the region plus, for each edge, the strip above it to far up).
 * Exact for steps, recesses and slopes in the floor's top.
 */
const sweptUp = (ring: Vec2[]): MultiPoly => {
  const quads: MultiPoly = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    if (p[0] === q[0]) continue;
    quads.push({ outer: [p, q, [q[0], GROUND_CLIP_FAR], [p[0], GROUND_CLIP_FAR]], holes: [] });
  }
  const r = polyBool('union', [{ outer: ring, holes: [] }], quads);
  return r.ok ? r.value : [];
};

/** The space at and above a finished ground's fill bottom over its chain: what an existing ground under it gives up. */
const aboveFillBottom = (chain: Vec2[], band: number | undefined): MultiPoly => {
  const hs = chain.map((p) => p[0]);
  const [a, b] = [Math.min(...hs), Math.max(...hs)];
  if (!(b > a)) return [];
  if (band === undefined) return [{ outer: [[a, -GROUND_CLIP_FAR], [b, -GROUND_CLIP_FAR], [b, GROUND_CLIP_FAR], [a, GROUND_CLIP_FAR]], holes: [] }];
  const bottom = chain.map(([h, v]) => [h, v - band] as Vec2);
  const first = bottom[0];
  const last = bottom[bottom.length - 1];
  return [{ outer: [...bottom, [last[0], GROUND_CLIP_FAR], [first[0], GROUND_CLIP_FAR]], holes: [] }];
};

const pocheCache = new WeakMap<SectionCut, { baseline: number; rings: Vec2[][] }>();

/**
 * The ground poché rings under a terrain cut, in section (h, v): each open chain
 * closed down to the drawing's ground baseline, or, for a `band` terrain, to the
 * same chain moved down by the band depth (its bottom edge is never stroked),
 * less the cut's {@link SectionCut.groundClip} (the ground as built). Empty for an
 * open cut. Every section consumer (canvas, SVG, PDF, DXF, hatch) fills these.
 */
export const groundPocheRings = (cut: SectionCut, groundBaseline: number): Vec2[][] => {
  if (cut.open) return [];
  const hit = pocheCache.get(cut);
  if (hit && hit.baseline === groundBaseline) return hit.rings;
  let out: Vec2[][] = [];
  for (const chain of cut.chains) {
    if (chain.length < 2) continue;
    if (cut.groundBand !== undefined) {
      const d = cut.groundBand;
      out.push([...chain, ...chain.map(([h, v]) => [h, v - d] as Vec2).reverse()]);
    } else out.push([...chain, [chain[chain.length - 1][0], groundBaseline], [chain[0][0], groundBaseline]]);
  }
  if (cut.groundClip?.length && out.length) {
    const r = polyBool('difference', out.map((outer) => ({ outer, holes: [] })), cut.groundClip);
    // Every clip shape is open upward, so the pieces have no holes; a failed boolean keeps the plain fill.
    if (r.ok) out = r.value.map((p) => p.outer.map((q) => [q[0], q[1]] as Vec2));
  }
  pocheCache.set(cut, { baseline: groundBaseline, rings: out });
  return out;
};

/** Bake a plan rigid transform into a copy of `mesh` (Z untouched). */
const transformMesh = (mesh: MeshData, t: Transform): MeshData => {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const [x, y] = applyTransform(t, [mesh.positions[i], mesh.positions[i + 1]]);
    positions[i] = x;
    positions[i + 1] = y;
    positions[i + 2] = mesh.positions[i + 2];
  }
  return { positions, indices: mesh.indices };
};

/** Shift a copy of `mesh` by a member array offset (v81). */
export const translateMesh = (mesh: MeshData, [dx, dy, dz]: [number, number, number]): MeshData => {
  if (dx === 0 && dy === 0 && dz === 0) return mesh;
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    positions[i] = mesh.positions[i] + dx;
    positions[i + 1] = mesh.positions[i + 1] + dy;
    positions[i + 2] = mesh.positions[i + 2] + dz;
  }
  return { positions, indices: mesh.indices };
};

/** A typed slab's structural layer (the thickest) material, the colour of its one-body cut. */
const slabStructuralMaterialId = (model: SceneModel, ex: { slabTypeId?: Id }): Id | undefined => {
  const t = ex.slabTypeId ? slabTypeOf(model, ex) : null;
  if (!t || t.layers.length === 0) return undefined;
  return t.layers.reduce((a, l) => (l.thickness > a.thickness ? l : a)).materialId;
};

/** The job id of array copy `i` (v81): copy 0 keeps the plain id. */
export const copyId = (id: string, i: number): string => (i === 0 ? id : `${id}#c${i}`);

/**
 * Where a gather takes wall and extrusion bodies and a placed member's
 * world-frame copy from (incremental scale stage 15). The default builds each
 * one; the plan cut passes a source backed by the shared per-element mesh
 * cache (view/planCutJobs.ts), whose meshes equal the built ones and keep
 * their identity while the element's inputs are unchanged. A source never
 * changes what is gathered, only where a mesh comes from.
 */
export interface SectionMeshSource {
  extrusion(model: SceneModel, id: Id): MeshData | null;
  wall(model: SceneModel, id: Id): MeshData | null;
  /** `mesh` shifted by a member array offset, then placed by an instance transform. */
  placed(mesh: MeshData, offset: [number, number, number], t: Transform): MeshData;
  /** A typed opening's closed object body, one mesh per part, placed in its wall. */
  opening(model: SceneModel, o: WallOpening): OpeningPart[] | null;
  /** A railing's part meshes (frame, balusters, glass panels or the solid wall). */
  railing(model: SceneModel, r: Railing): RailingPartMesh[];
  /** A revolve's body per material section. */
  revolve(model: SceneModel, r: RevolveSolid): { materialId?: Id; mesh: MeshData }[];
}

/** A member body shifted by its array offset, then placed by its instance transform (a new mesh). */
export const placeMemberMesh = (mesh: MeshData, offset: [number, number, number], t: Transform): MeshData =>
  transformMesh(translateMesh(mesh, offset), t);

const buildSource: SectionMeshSource = {
  extrusion: (model, id) => buildExtrusionMesh(model, model.extrusions[id]),
  wall: (model, id) => buildWallMesh(model, id),
  placed: placeMemberMesh,
  opening: (model, o) => resolveOpeningObject(model, o, { closed: true }),
  railing: (model, r) => railingParts(model, r),
  revolve: (model, r) => revolveSectionMeshes(model, r),
};
/**
 * Railing parts and revolve sections kept per element while every model read
 * their build made is unchanged (stage 15 continuation, recordedMemo.ts): the
 * same mesh objects on the next model, so their slices hit instead of every
 * scene re-slicing bodies that did not move.
 */
const railingMemo = new RecordedMemo<RailingPartMesh[]>(1024);
const revolveMemo = new RecordedMemo<{ materialId?: Id; mesh: MeshData }[]>(2048);
/** Railing and revolve builds run and reused (tests, probes). */
export const sectionBodyMemoStats = { railings: railingMemo.stats, revolves: revolveMemo.stats };
/**
 * Wall and extrusion bodies from the session's shared
 * per-element mesh cache (equal to the built ones, same object while the
 * element's inputs are), and a placed member's world copy is kept per body,
 * transform and array offset. So an unchanged element hands the cut pieces
 * the same mesh on every model, and the plan cut's per-piece memos hold.
 * The plan cut (view/planCutJobs.ts) and the section scene gather with it.
 */
const placedCopies = new WeakMap<MeshData, Map<string, MeshData>>();
export const cachedSectionMeshes: SectionMeshSource = {
  extrusion: (m, id) => sharedElementMeshes.extrusionMesh(m, id),
  wall: (m, id) => sharedElementMeshes.wallMesh(m, id),
  opening: (m, o) => resolveOpeningObject(m, o, { closed: true }, placeOpeningMeshCached),
  // Read through the recorded model, so the memo's inputs include the element's own record.
  railing: (m, r) => railingMemo.get(r.id, m, (mm) => {
    const rec = mm.railings?.[r.id];
    return freezeShared(rec ? railingParts(mm, rec) : []);
  }),
  revolve: (m, r) => revolveMemo.get(r.id, m, (mm) => {
    const rec = mm.revolves[r.id];
    return freezeShared(rec ? revolveSectionMeshes(mm, rec) : []);
  }),
  placed: (mesh, offset, t) => {
    let byKey = placedCopies.get(mesh);
    if (!byKey) placedCopies.set(mesh, (byKey = new Map()));
    const key = `${t.position[0]},${t.position[1]},${t.rotation}|${offset[0]},${offset[1]},${offset[2]}`;
    let out = byKey.get(key);
    if (!out) {
      out = placeMemberMesh(mesh, offset, t);
      byKey.set(key, out);
      // A body placed under many transforms over a session (a dragged instance) keeps the recent ones.
      if (byKey.size > 16) byKey.delete(byKey.keys().next().value as string);
    }
    return out;
  },
};



/**
 * Every sectionable solid as world-frame meshes, honouring layer visibility.
 * Grouped members get the instance transform baked (the def-local convention
 * — see Projections2D, which instead transforms at render time). A caller
 * that draws terrain its own way (the plan cut) passes `terrains: false`, so
 * a cut terrain's chain is not keyed and sliced only to be thrown away.
 *
 * A stair gives one job per part (concrete, treads, risers), `id#i` when more
 * than one part is on: a section fills each part from its own cut loops. The
 * plan cut projects the flight as one body and passes `stairParts: false` for
 * one job per stair under its plain id, holding the stair's plan body
 * (`ResolvedStair.planMeshes`: no slab piece past the arrival edge, no set-down).
 *
 * A typed opening (v81) gives one job per part of its object body, drawn
 * closed. The plan cut passes `openingBodies: false`: in plan the opening's
 * own symbol stands for it.
 */
export const gatherSectionJobs = (
  model: SceneModel,
  hiddenLayerIds: Record<Id, boolean> = {},
  opts: {
    terrains?: boolean;
    stairParts?: boolean;
    openingBodies?: boolean;
    slabLayers?: boolean;
    imported?: boolean;
    /** Plants (v124): left out by plans and sections, which draw their symbols, and by what reads the building alone. */
    plants?: boolean;
    reno?: RenoContext | null;
    meshes?: SectionMeshSource;
  } = {},
): SectionJob[] => {
  const jobs: SectionJob[] = [];
  const all = gatherAllJobs(model, hiddenLayerIds, opts, jobs);
  return opts.reno ? applyRenoToJobs(model, all, opts.reno) : all;
};

/** Drop the jobs the filter (or the eye) hides; tag the rest with their owner's status ('existing' when none). */
const applyRenoToJobs = (m: SceneModel, jobs: SectionJob[], reno: RenoContext): SectionJob[] => {
  const out: SectionJob[] = [];
  for (const job of jobs) {
    const owner = jobOwner(m, job.solidId);
    if (owner && isRenoHidden(owner, reno)) continue;
    // Every job carries its status, 'existing' included, so an override of
    // existing work reaches the cut and the beyond lines too.
    out.push({ ...job, status: statusOf(owner) });
  }
  return out;
};

const gatherAllJobs = (
  model: SceneModel,
  hiddenLayerIds: Record<Id, boolean>,
  opts: { terrains?: boolean; stairParts?: boolean; openingBodies?: boolean; slabLayers?: boolean; imported?: boolean; plants?: boolean; meshes?: SectionMeshSource },
  jobs: SectionJob[],
): SectionJob[] => {
  const src = opts.meshes ?? buildSource;
  // Solid Element Operations: a boolean target is drawn from the same cached
  // cut body the 3D view draws, falling back to its plain body while the CSG
  // engine loads or when the cut failed (core/boolean/display2d.ts).
  const targets = booleanTargetIds(model);
  const cutBody = (id: Id): MeshData | null => (targets.size > 0 ? solidCutBody(model, id, targets) : null);
  // The poché colour and the material (its hatch) of a job.
  const mat = (materialId?: Id): { color?: string; materialId?: Id; clear?: boolean } =>
    materialId && model.materials[materialId]
      ? { color: model.materials[materialId].color, materialId, ...(isSeeThrough(model.materials[materialId].opacity) ? { clear: true } : {}) }
      : {};
  // A solid op's operators draw as ghosts in 3D, never as solids: the target's
  // cut body carries what they do. An operator that is also a target stays.
  const ghosts = new Set<Id>();
  for (const op of Object.values(model.solidOps ?? {})) for (const o of op.operatorIds) if (!targets.has(o)) ghosts.add(o);

  // Members of any group render inside the instance transform — collect them
  // here so the top-level walks below skip them, then bake the transform.
  const memberOf = new Map<Id, Id>(); // memberId → groupId
  for (const g of Object.values(model.groups))
    for (const mid of defMemberIds(model, g)) memberOf.set(mid, g.id);

  for (const ex of Object.values(model.extrusions)) {
    if (memberOf.has(ex.id) || ghosts.has(ex.id) || isLayerHidden(ex.layerId, hiddenLayerIds)) continue;
    // A typed slab (v89): one job per layer, `id#i` when more than one, each in
    // its layer's material colour, so a section fills every layer on its own.
    // A boolean target splits its cut body into the layer bands; while the
    // engine loads it draws the plain layers. The plan cut asks for one body.
    const typed = !!ex.slabTypeId && opts.slabLayers !== false && !model.memberArrays?.[ex.id];
    let layers: SlabLayerMesh[] | null = null;
    if (typed) {
      const body = targets.has(ex.id) ? cutBody(ex.id) : null;
      layers = body ? slabCutBodyLayers(model, ex, body) : buildSlabLayerMeshes(model, ex);
    }
    if (layers && layers.length > 0) {
      layers.forEach((l) =>
        jobs.push({ solidId: layers.length > 1 ? `${ex.id}#${l.index}` : ex.id, meshes: [l.mesh], ...mat(l.materialId) }),
      );
      continue;
    }
    const mesh = cutBody(ex.id) ?? src.extrusion(model, ex.id);
    if (!mesh) continue;
    // An object editor's arrayed member (v81) gives one job per copy.
    const offsets = model.memberArrays?.[ex.id] ? memberArrayOffsets(model, ex.id, model.variables) : [[0, 0, 0] as [number, number, number]];
    // A typed slab drawn as one body takes its structural (thickest) layer's material.
    const materialId = ex.materialId ?? (typed ? slabStructuralMaterialId(model, ex) : undefined);
    offsets.forEach((d, i) => jobs.push({ solidId: copyId(ex.id, i), meshes: [translateMesh(mesh, d)], ...mat(materialId) }));
  }
  for (const r of Object.values(model.revolves)) {
    if (memberOf.has(r.id) || ghosts.has(r.id) || isLayerHidden(r.layerId, hiddenLayerIds)) continue;
    const cut = cutBody(r.id);
    if (cut) {
      // The cut body is one mesh: it takes the revolve's own material.
      jobs.push({ solidId: r.id, meshes: [cut], ...mat(r.materialId) });
      continue;
    }
    const sections = src.revolve(model, r);
    if (sections.length > 0) {
      // Multi-section revolves: one job per material section keeps poché per
      // material; ids stay unique via the section index suffix.
      sections.forEach((s, i) =>
        jobs.push({ solidId: sections.length > 1 ? `${r.id}#${i}` : r.id, meshes: [s.mesh], ...mat(s.materialId) }),
      );
    }
  }
  for (const sw of Object.values(model.sweeps)) {
    if (ghosts.has(sw.id) || isLayerHidden(sw.layerId, hiddenLayerIds)) continue;
    const mesh = cutBody(sw.id) ?? buildSweepMesh(model, sw);
    if (mesh) jobs.push({ solidId: sw.id, meshes: [mesh], ...mat(sw.materialId) });
  }
  for (const lf of Object.values(model.lofts)) {
    if (ghosts.has(lf.id) || isLayerHidden(lf.layerId, hiddenLayerIds)) continue;
    const mesh = cutBody(lf.id) ?? buildLoftMesh(model, lf);
    if (mesh) jobs.push({ solidId: lf.id, meshes: [mesh], ...mat(lf.materialId) });
  }
  // Free forms (v119): the polygon mesh as drawn, in world. A free form that
  // does not close a volume (a single face, an open box) cuts to open chains:
  // outlines only (`open`), never ground poché.
  for (const { freeform: ff, mesh } of freeformMeshes(model)) {
    if (isLayerHidden(ff.layerId, hiddenLayerIds)) continue;
    jobs.push({ solidId: ff.id, meshes: [mesh], ...mat(ff.materialId), ...(mesh.closed ? {} : { open: true }) });
  }
  // Plants (v124): the simple body standing on its ground, one job per part, so trunk and crown each fill from their own loops.
  if (opts.plants !== false)
    for (const { plant, parts } of plantBodies(model, (p) => isLayerHidden(p.layerId, hiddenLayerIds)))
      parts.forEach((b, i) => jobs.push({ solidId: `${plant.id}#${i}`, meshes: [b.mesh], color: b.color }));
  for (const w of Object.values(model.walls)) {
    if (ghosts.has(w.id) || isLayerHidden(w.layerId, hiddenLayerIds)) continue;
    const mesh = cutBody(w.id) ?? src.wall(model, w.id);
    if (mesh) jobs.push({ solidId: w.id, meshes: [mesh], ...mat(w.materialId) });
  }
  // Typed openings (v81): the object body drawn closed, one job per part so
  // frame, leaf and glass each fill from their own loops in their own material
  // colour. The id `wall/opening#i` lives as long as its wall (pruneHlrCache).
  // A free opening (v118) owns its jobs: `opening/opening#i`, on its own layer.
  if (opts.openingBodies !== false) {
    for (const o of Object.values(model.openings ?? {})) {
      if (!o.typeId) continue;
      let owner: Id;
      if (isFreeOpening(o)) {
        if (ghosts.has(o.id) || isLayerHidden(o.layerId, hiddenLayerIds)) continue;
        owner = o.id;
      } else {
        const w = model.walls[o.wallId];
        if (!w || ghosts.has(w.id) || isLayerHidden(w.layerId, hiddenLayerIds)) continue;
        owner = w.id;
      }
      src.opening(model, o)?.forEach((p, i) =>
        jobs.push({ solidId: `${owner}/${o.id}#${i}`, meshes: [p.mesh], ...(p.materialId ? { color: p.color, materialId: p.materialId } : {}), ...(isSeeThrough(p.opacity) ? { clear: true } : {}) }),
      );
    }
  }
  for (const t of opts.terrains === false ? [] : Object.values(model.terrains)) {
    if (isLayerHidden(t.layerId, hiddenLayerIds)) continue;
    // A cut terrain: its surviving top plus the exposed earth (an open
    // surface like the plain TIN, so the section still closes it to ground).
    const cut = targets.size > 0 ? terrainCutMesh2d(model, t.id, targets) : null;
    const mesh = cut ? cut.mesh : terrainMesh(t);
    // The terrain's section display: no fill (an open line), a band of fill, or fill to the baseline; cut only.
    const sd = t.sectionDisplay;
    if (mesh)
      jobs.push({
        solidId: t.id,
        meshes: [mesh],
        ...mat(t.materialId),
        ...(sd?.poche === 'none' ? { open: true } : {}),
        ...(sd?.poche === 'band' ? { groundBand: Math.max(1, sd.bandDepth ?? DEFAULT_TERRAIN_BAND_DEPTH) } : {}),
        ...(sd?.cutOnly ? { cutOnly: true } : {}),
        ...(sd?.penId && model.pens[sd.penId] ? { ink: model.pens[sd.penId].color } : {}),
        ...(sd?.lineTypeId && model.lineTypes[sd.lineTypeId] ? { lineTypeId: sd.lineTypeId } : {}),
        ground: t.ground === 'finished' ? 'finished' : 'existing',
      });
  }
  // Stairs (v67, section-representation stage): the stepped body cuts like
  // any solid, so a section through the flight shows the staircase steps.
  // One job per part (v79): abutting parts pooled into one job would share one
  // loop classification and one body key. Ids stay unique via the part index.
  // A part with a material (v121) fills and hatches in it.
  for (const st of Object.values(model.stairs ?? {})) {
    if (isLayerHidden(st.layerId, hiddenLayerIds)) continue;
    const resolved = resolveStair(model, st);
    if (opts.stairParts === false) {
      // Seen from above: the flight without the connections its plan symbol leaves out.
      const meshes = resolved.planMeshes();
      if (meshes.length) jobs.push({ solidId: st.id, meshes, color: undefined });
      continue;
    }
    const parts = resolved.parts();
    parts.forEach((p, i) =>
      jobs.push({
        solidId: parts.length > 1 ? `${st.id}#${i}` : st.id,
        meshes: [p.mesh],
        color: undefined,
        ...mat(p.part && st.materials?.[p.part]),
      }),
    );
  }
  // Roofs (v83): one job per plane piece, `id#i` when more than one, each in
  // the roof's material colour. The pieces tile the eave outline, so the cut
  // of a hip or a valley closes from the two abutting parts. v101: the parts
  // (fascia, gutter, lining, downpipes, skylight bodies) follow as
  // `id#<part key>` jobs in their own colour.
  for (const rf of Object.values(model.roofs ?? {})) {
    if (isLayerHidden(rf.layerId, hiddenLayerIds)) continue;
    const meshes = roofElementMeshes(model, rf);
    // A plane piece hatches in the roof's material; a part in its own colour
    // (fascia, gutter, skylight) fills plain.
    meshes.forEach((p) =>
      jobs.push({
        solidId: meshes.length > 1 ? `${rf.id}#${p.key}` : rf.id,
        meshes: [p.mesh],
        ...(p.color ? { color: p.color, ...(isSeeThrough(p.opacity) ? { clear: true } : {}) } : mat(rf.materialId)),
      }),
    );
  }
  // Structural members (v82): a beam or column is one straight prism, so one
  // job under its plain id serves every view (sections, sheet sections and the
  // plan cut, which keys selection and HLR caches on the same id). Members are
  // solid-op operands like walls: a target draws its cut body, an operator
  // that is not also a target is skipped (3D draws it as a ghost).
  for (const x of structuralMembersOf(model)) {
    if (ghosts.has(x.id) || isLayerHidden(x.layerId, hiddenLayerIds)) continue;
    const mesh = cutBody(x.id) ?? buildStructuralMesh(model, x);
    if (mesh) jobs.push({ solidId: x.id, meshes: [mesh], ...mat(x.materialId) });
  }
  // Imported models (GLB/OBJ/STL...): the oriented body placed in world, as 3D
  // places it. A model mesh is often not closed, so its open cut chains draw
  // as outlines only (`open`), never as ground poché. The plan cut adds them
  // in their own frame and passes `imported: false`.
  if (opts.imported !== false) {
    for (const im of Object.values(model.importedModels ?? {})) {
      if (isLayerHidden(im.layerId, hiddenLayerIds)) continue;
      const local = importedProjectionMesh(model, im);
      if (!local || local.indices.length === 0) continue;
      const baseZ = (model.levels[im.levelId ?? LEVEL_0_ID]?.elevation ?? 0) + (im.baseOffset ?? 0);
      const world = translateMesh(transformMesh(local, { position: im.position, rotation: im.rotation }), [0, 0, baseZ]);
      jobs.push({ solidId: im.id, meshes: [world], ...mat(im.materialId), open: true });
    }
  }
  // Railings (v95): one job per part (frame, balusters, glass panels or the
  // solid wall), `id#i` when more than one, each in its own material colour.
  for (const r of Object.values(model.railings ?? {})) {
    if (isLayerHidden(r.layerId, hiddenLayerIds)) continue;
    const parts = src.railing(model, r);
    parts.forEach((p, i) =>
      jobs.push({
        solidId: parts.length > 1 ? `${r.id}#${i}` : r.id,
        meshes: [p.mesh],
        ...(p.material === 'panel'
          ? { color: RAILING_GLASS_COLOR, ...(isSeeThrough(RAILING_GLASS_OPACITY) && !(r.panelMaterialId && model.materials[r.panelMaterialId]) ? { clear: true } : {}), ...mat(r.panelMaterialId) }
          : mat(r.materialId)),
      }),
    );
  }
  for (const g of Object.values(model.groups)) {
    if (isGroupHidden(g, hiddenLayerIds)) continue;
    for (const mid of defMemberIds(model, g)) {
      const ex = model.extrusions[mid];
      const rv = model.revolves[mid];
      // A member array (v81): one job per copy, the offset laid in the def frame
      // before the instance transform. No array = the one plain job. The offset
      // carries the rise to the instance's storey, as 3D places the member.
      const member = ex ?? rv;
      const lift = member ? instanceLift(model, g, member) : 0;
      const copies = model.memberArrays?.[mid] ? memberArrayOffsets(model, mid, g.variables) : [[0, 0, 0] as [number, number, number]];
      const offsets = copies.map(([x, y, z]): [number, number, number] => [x, y, z + lift]);
      if (ex && !isLayerHidden(ex.layerId, hiddenLayerIds)) {
        const mesh = src.extrusion(model, ex.id);
        if (mesh)
          offsets.forEach((d, c) =>
            jobs.push({
              solidId: copyId(`${g.id}/${mid}`, c),
              meshes: [src.placed(mesh, d, g.transform)],
              ...mat(ex.materialId),
            }),
          );
      } else if (rv && !isLayerHidden(rv.layerId, hiddenLayerIds)) {
        const sections = src.revolve(model, rv);
        offsets.forEach((d, c) =>
          sections.forEach((s, i) =>
            jobs.push({
              solidId: copyId(`${g.id}/${mid}#${i}`, c),
              meshes: [src.placed(s.mesh, d, g.transform)],
              ...mat(s.materialId),
            }),
          ),
        );
      }
    }
  }
  return jobs;
};

/**
 * The slab-clipped beyond bodies as HLR input meshes: same (h, v), with `w`
 * (depth in front of the plane) NEGATED. `render/projection/hlr.ts`'s axis
 * swap treats a mesh's third position component as the generator's
 * projection axis, where LARGER = closer to the camera = occluding — for a
 * section, nearer-to-viewer means SMALLER `w`, so negating it makes "nearer"
 * read as "larger" in that convention, matching the plan case's "higher z is
 * closer to the top-down viewer, and wins occlusion". Combining every solid's
 * body into ONE mesh array (as done here) resolves occlusion ACROSS solids in
 * one BVH — a near wall genuinely hides a farther one — not just each body's
 * own self-occlusion.
 */
export const sectionBeyondHlrMeshes = (bodies: SectionScene['bodies']): MeshData[] =>
  bodies.map(({ body }) => {
    const positions = new Float32Array(body.positions.length);
    for (let i = 0; i < body.positions.length; i += 3) {
      positions[i] = body.positions[i];
      positions[i + 1] = body.positions[i + 1];
      positions[i + 2] = -body.positions[i + 2];
    }
    return { positions, indices: body.indices };
  });

/**
 * A section rendered as placement-ready content — the shared description
 * behind all three consumers (SheetView screen, SVG export, PDF export),
 * mirroring the `layout/masterContent.ts` "one emitter, three consumers"
 * pattern (Sections stage 4). Everything is in section-frame (h, v),
 * ready for the same `placeModelPointOnPaper(point, origin, scale, rect)`
 * the legacy elevation branch already uses (`origin = [bounds.hMin,
 * bounds.vMin]`).
 */
export interface SectionDrawingContent {
  cuts: SectionCut[];
  /**
   * HLR-resolved beyond linework, as (h, v) segment pairs — supplied by the
   * CALLER (`beyondSegments`, below), never computed here: hidden-line
   * removal needs the vendored render-layer engine
   * (render/projection/hlr.ts, which depends on three.js), and this module
   * stays three.js-free. Empty when the caller passes nothing (e.g. the
   * first HLR result hasn't landed yet, or the caller doesn't support it).
   */
  beyond: [Vec2, Vec2][];
  /**
   * Beyond lines of solids under a renovation override (v86), one group per
   * look; `beyond` then holds only the rest.
   */
  beyondStyled: StyledSegments[];
  /**
   * Opening lines of the doors and windows beyond (v81; sectionOpeningLines.ts):
   * solid where a panel opens toward the viewer, dashed where it opens away.
   * Empty when the caller passes none.
   */
  openingLines: ElevationOpeningLines;
  /** Baseline (world v) for closing a terrain chain into a ground poché. */
  groundBaseline: number;
  /** Storey datum lines to draw across the section. */
  levels: { at: number; name: string }[];
  bounds: { hMin: number; hMax: number; vMin: number; vMax: number };
  /** An elevation's ground line (v84), drawn heavy in the ground colour. */
  ground?: SectionGround;
  /** The planning envelope overlay (v93; sectionEnvelope.ts). */
  envelope?: SectionEnvelope;
  /** What the drawing shows through glass (v128); absent = the view draws glass solid, or has none. */
  glass?: SectionGlassDrawing;
  /** Plants and planting areas (sectionPlants.ts), light lines under the beyond lines; absent = none. */
  plants?: SectionPlantLines[];
}

const NO_PLANTS: SectionPlantLines[] = [];
/** The plant lines a drawing shows (the same list for the same lines): those behind glass only when it looks through glass. */
export const shownSectionPlants = (scene: Pick<SectionScene, 'plants'>, seeThrough: boolean): SectionPlantLines[] =>
  seeThrough || !scene.plants?.some((p) => p.behindGlass) ? scene.plants ?? NO_PLANTS : scene.plants.filter((p) => !p.behindGlass);

/** See-through glass as drawn: the tint of each pane, and the lines behind it by look (lighter inks). */
export interface SectionGlassDrawing {
  fills: SectionGlass['fills'];
  lines: { color: string; lineTypeId?: Id; segments: [Vec2, Vec2][] }[];
}

/**
 * See-through glass of a scene, from the hidden lines of `sectionGlass(scene.bodies).meshes`
 * (absent while they compute: the tint alone). Null when the scene has no glass in view.
 */
export const sectionGlassDrawing = (scene: SectionScene, behind?: Float32Array | null): SectionGlassDrawing | null => {
  const glass = sectionGlass(scene.bodies);
  if (glass.fills.length === 0) return null;
  const earth = earthOf(scene);
  const split = splitBeyondByStatus(scene, overGround(glassLines(behind ?? undefined, glass), scene));
  return {
    fills: earth ? glass.fills.map((f) => ({ ...f, region: regionAboveGround(f.region, earth) })).filter((f) => f.region.length > 0) : glass.fills,
    lines: [
      ...(split.plain.length ? [{ color: GLASS_LINE, segments: split.plain }] : []),
      ...split.styled.map((g) => ({ color: g.color ? throughGlassInk(g.color) : GLASS_LINE, ...(g.lineTypeId ? { lineTypeId: g.lineTypeId } : {}), segments: g.segments })),
    ],
  };
};

/** Segments cropped to an elevation marker's crop (v84); unchanged without one. */
export const cropSectionSegments = (segs: [Vec2, Vec2][], crop: SectionCrop | undefined): [Vec2, Vec2][] => {
  if (!crop) return segs;
  const out: [Vec2, Vec2][] = [];
  for (const [a, b] of segs) {
    const s = cropSegment(a, b, crop);
    if (s) out.push(s);
  }
  return out;
};

/** The earth that hides what a drawing shows beyond its plane: under the ground a section cuts, or under an elevation's ground line. */
const earthOf = (scene: Pick<SectionScene, 'cuts' | 'below'>): SectionEarth | null => (scene.below ? earthOfElevation(scene.below) : sectionEarth(scene.cuts));
const overGround = (segs: [Vec2, Vec2][], scene: Pick<SectionScene, 'cuts' | 'below'>): [Vec2, Vec2][] =>
  scene.below ? aboveElevationGround(segs, scene.below) : aboveGround(segs, sectionEarth(scene.cuts));

/** Lines beyond the plane as a section or elevation draws them: cropped, and stopped at the ground (underGround.ts, elevationEarth.ts). */
export const sectionSegmentsShown = (segs: [Vec2, Vec2][], scene: Pick<SectionScene, 'cuts' | 'crop' | 'below'>): [Vec2, Vec2][] =>
  overGround(cropSectionSegments(segs, scene.crop), scene);

/**
 * Assemble a `SectionDrawingContent` from an ALREADY-BUILT `scene` (the
 * low-level half of the split — callers that already have a `scene` handy,
 * e.g. because they also need it to derive `sectionBeyondHlrMeshes` input,
 * use this directly instead of paying for a second `buildSectionScene` pass;
 * see `buildSectionDrawingContent` for the one-call convenience form). Null
 * for an empty section (nothing crosses/lies beyond the plane).
 * `beyondSegments` is the caller-supplied HLR output (flat
 * [h0,v0,h1,v1,...] quadruples, the `PlanSegments` shape
 * `hlrPlanSegments`/`useHlrPlanSegments` return) — omit to skip the beyond
 * pass entirely (cuts/bodies still resolve; only the thin beyond linework
 * is skipped).
 */
export const assembleSectionDrawing = (
  scene: SectionScene,
  model: SceneModel,
  beyondSegments?: Float32Array,
  openingLines: ElevationOpeningLines = { solid: [], dashed: [] },
  seeThrough?: SeeThroughInput | null,
): SectionDrawingContent | null => {
  if (!scene.bounds) return null;
  const beyond: [Vec2, Vec2][] = [];
  if (beyondSegments) {
    for (let i = 0; i < beyondSegments.length; i += 4) {
      beyond.push([
        [beyondSegments[i], beyondSegments[i + 1]],
        [beyondSegments[i + 2], beyondSegments[i + 3]],
      ]);
    }
  }
  const levels = Object.values(model.levels).filter((l) => l.showInSections !== false).map((l) => ({ at: l.elevation, name: l.name })); // v110: shown storeys
  const split = splitBeyondByStatus(scene, sectionSegmentsShown(beyond, scene));
  const glass = seeThrough ? sectionGlassDrawing(scene, seeThrough.behind) : null;
  const plants = shownSectionPlants(scene, !!seeThrough);
  return {
    cuts: scene.cuts,
    beyond: split.plain,
    beyondStyled: split.styled,
    openingLines: { solid: sectionSegmentsShown(openingLines.solid, scene), dashed: sectionSegmentsShown(openingLines.dashed, scene) },
    groundBaseline: scene.bounds.vMin - 2000,
    levels,
    bounds: scene.bounds,
    ...(scene.ground ? { ground: scene.ground } : {}),
    ...(scene.envelope ? { envelope: scene.envelope } : {}),
    ...(glass ? { glass } : {}),
    ...(plants.length ? { plants } : {}),
  };
};

/** The see-through option of a drawing call: present = on, with the hidden lines behind the glass when computed. */
export interface SeeThroughInput {
  behind?: Float32Array;
}

/**
 * One-call convenience form of `assembleSectionDrawing`: builds the scene
 * internally too. Fine for callers that need nothing else from `scene`
 * (the SVG/PDF exporters) — SheetView.tsx, which also needs `scene.bodies`
 * for the HLR input, calls `buildSectionScene` + `assembleSectionDrawing`
 * directly instead, to avoid computing the scene twice.
 */
export const buildSectionDrawingContent = (
  model: SceneModel,
  line: SectionLine,
  hiddenLayerIds: Record<Id, boolean> = {},
  beyondSegments?: Float32Array,
  openingLines: OpeningLinesMode = 'off',
  reno: RenoContext | null = null,
  seeThrough: SeeThroughInput | null = null,
): SectionDrawingContent | null => {
  const scene = buildSectionScene(model, line, hiddenLayerIds, reno);
  const lines = openingLines === 'off' ? undefined : sectionOpeningLines(model, line, openingLines, scene, hiddenLayerIds, reno);
  const content = assembleSectionDrawing(scene, model, beyondSegments, lines, seeThrough);
  const keepClear = content?.ground?.natural ? noteLeaders(model, line) : [];
  return content?.ground && keepClear.length ? { ...content, ground: { ...content.ground, keepClear } } : content;
};

/** One mesh sliced for one section line: its cut loops and chains (cropped) and its beyond body. */
interface SectionSlice {
  loops: Vec2[][];
  chains: Vec2[][];
  body: MeshData | null;
  /** The body's [hMin, vMin, hMax, vMax] (null when it has no points). */
  extent: [number, number, number, number] | null;
}

/**
 * Slices kept per mesh object and line geometry (stage 15): a section redrawn
 * after an edit re-slices only the bodies that changed (a new mesh object);
 * the cut and beyond work of the solids the edit did not touch is reused. A
 * slice is a pure function of the mesh and the key (plane, crop, cutting),
 * and the meshes here are never written in place. A few keys per mesh (one
 * per open section line or elevation marker).
 */
const slices = new WeakMap<MeshData, Map<string, SectionSlice>>();
const bodyExtent = (body: MeshData): [number, number, number, number] | null => {
  const p = body.positions;
  if (p.length < 3) return null;
  let h0 = Infinity;
  let v0 = Infinity;
  let h1 = -Infinity;
  let v1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < h0) h0 = p[i];
    if (p[i] > h1) h1 = p[i];
    if (p[i + 1] < v0) v0 = p[i + 1];
    if (p[i + 1] > v1) v1 = p[i + 1];
  }
  // No finite point (the walk would grow nothing): no extent.
  return h0 <= h1 && v0 <= v1 ? [h0, v0, h1, v1] : null;
};
/** Slices computed and reused (tests, probes). */
export const sectionSliceStats = { computed: 0, reused: 0 };
/** The section scene's stage 15 caches (cached bodies, per-mesh slices); tests switch them off for the oracle. */
export const sectionCaches = { on: true };
/**
 * The section gather once per published model, layer set and renovation
 * context (stage 15 continuation): every section and elevation of a model
 * shares it, as every storey of a plan shares the plan cut's. Not kept while
 * solid operations exist (a boolean body depends on whether the CSG engine
 * has loaded, which the model does not say), nor for a model the store has not
 * published (it may still change in place). Keyed by what the context holds,
 * the filter and style table (the published model's own objects) and the
 * eye's hides, never by the context object, which renoContext folds afresh on
 * every call.
 */
const sectionGathers = new WeakMap<SceneModel, Map<object | null, Map<object | null, Map<string, SectionJob[]>>>>();
/** Section gathers run and reused (tests, probes). */
export const sectionGatherStats = { runs: 0, reused: 0 };
const sectionGather = (model: SceneModel, hiddenLayerIds: Record<Id, boolean>, reno: RenoContext | null): SectionJob[] => {
  if (!sectionCaches.on) return gatherSectionJobs(model, hiddenLayerIds, { reno, plants: false });
  const published =
    isSealedTable(model.extrusions) && isSealedTable(model.walls) && isSealedTable(model.groups) && Object.keys(model.solidOps ?? {}).length === 0;
  const filter = reno?.filter ?? null;
  const styles = reno?.styles ?? null;
  const key = `${Object.keys(hiddenLayerIds).filter((k) => hiddenLayerIds[k]).sort().join('|')}#${[...(reno?.hiddenIds ?? [])].sort().join('|')}`;
  const hit = published ? sectionGathers.get(model)?.get(filter)?.get(styles)?.get(key) : undefined;
  if (hit) {
    sectionGatherStats.reused++;
    return hit;
  }
  sectionGatherStats.runs++;
  const jobs = gatherSectionJobs(model, hiddenLayerIds, { reno, plants: false, meshes: cachedSectionMeshes });
  if (published) {
    let byFilter = sectionGathers.get(model);
    if (!byFilter) sectionGathers.set(model, (byFilter = new Map()));
    let byStyles = byFilter.get(filter);
    if (!byStyles) byFilter.set(filter, (byStyles = new Map()));
    let byKey = byStyles.get(styles);
    if (!byKey) byStyles.set(styles, (byKey = new Map()));
    byKey.set(key, jobs);
  }
  return jobs;
};

const sliceForSection = (mesh: MeshData, key: string, make: () => SectionSlice): SectionSlice => {
  let byKey = slices.get(mesh);
  if (!byKey) slices.set(mesh, (byKey = new Map()));
  const hit = sectionCaches.on ? byKey.get(key) : undefined;
  if (hit) {
    sectionSliceStats.reused++;
    return hit;
  }
  if (sectionCaches.on) sectionSliceStats.computed++;
  // Shared by every later scene of this line: frozen in dev builds and tests, so a write into one throws.
  const out = freezeShared(make());
  if (sectionCaches.on) byKey.set(key, out);
  if (byKey.size > 8) byKey.delete(byKey.keys().next().value as string);
  return out;
};

/** Clear of the building on each side of an elevation (mm): the least a new marker runs past its corners. */
const ELEVATION_MARGIN = 1000;

/**
 * The crop a marker's drawing is cut to. An exterior elevation follows the
 * building: where a drawn solid (between the marker and its depth) now comes
 * within the margin of the stored segment's end or past it, the drawing
 * reaches to that solid plus the margin. Never narrower than the segment, and
 * h stays measured from `line.a`, so hosted annotations keep their points.
 */
const drawnCrop = (model: SceneModel, line: SectionLine, jobs: SectionJob[]): SectionCrop | null => {
  const crop = sectionCropOf(line);
  const plane = sectionPlaneOf(line);
  if (line.marker !== 'elevation' || !crop?.h || !plane) return crop;
  let [h0, h1] = crop.h;
  const [ox, oy] = plane.origin;
  for (const job of framedJobs(model, jobs)) {
    for (const mesh of job.meshes) {
      const [x0, y0, x1, y1] = meshBox(mesh);
      if (!(x0 <= x1)) continue;
      let lo = Infinity;
      let hi = -Infinity;
      let near = Infinity;
      let far = -Infinity;
      for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        const h = (x - ox) * plane.h[0] + (y - oy) * plane.h[1];
        const w = (x - ox) * plane.n[0] + (y - oy) * plane.n[1];
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
        near = Math.min(near, w);
        far = Math.max(far, w);
      }
      if (far <= 0 || (plane.depth !== undefined && near >= plane.depth)) continue;
      h0 = Math.min(h0, lo - ELEVATION_MARGIN);
      h1 = Math.max(h1, hi + ELEVATION_MARGIN);
    }
  }
  // Float dust on an unchanged building keeps the stored ends.
  return { ...crop, h: [crop.h[0] - h0 > 1e-3 ? h0 : crop.h[0], h1 - crop.h[1] > 1e-3 ? h1 : crop.h[1]] };
};

/** {@link drawnCrop} for a view's hidden layers and renovation filter: the crop its drawing has. */
export const sectionDrawnCrop = (
  model: SceneModel,
  line: SectionLine,
  hiddenLayerIds: Record<Id, boolean> = {},
  reno: RenoContext | null = null,
): SectionCrop | null =>
  line.marker === 'elevation' ? drawnCrop(model, line, sectionGather(model, hiddenLayerIds, reno)) : sectionCropOf(line);

/** Build the full section scene for a line (empty scene for a degenerate one). */
export const buildSectionScene = (
  model: SceneModel,
  line: SectionLine,
  hiddenLayerIds: Record<Id, boolean> = {},
  reno: RenoContext | null = null,
): SectionScene => {
  const plane = sectionPlaneOf(line);
  if (!plane) return { cuts: [], bodies: [], bounds: null };

  // Stage 15: wall and slab bodies from the shared per-element cache, so an unchanged body is the same
  // object as on the last model and its cut and slab clip below come from the per-mesh memo.
  const jobs = sectionGather(model, hiddenLayerIds, reno);
  // Elevation markers (v84): cropped to the marker segment, an exterior one to
  // the building as it now is; an exterior elevation cuts nothing (it looks at
  // the building) and stands on a ground line.
  const crop = drawnCrop(model, line, jobs) ?? undefined;
  const sliceKey = JSON.stringify([plane, crop ?? null, line.marker === 'elevation']);
  const renoStyles = sectionRenoStyles(reno);
  const cutting = line.marker !== 'elevation';
  // The material's hatch (the plan pattern); a solid pattern adds no lines.
  const hatchOf = (materialId?: Id): Id | undefined => {
    const h = materialId ? model.materials[materialId]?.hatchId : undefined;
    return h && h !== 'solid' && h !== 'percentBlend' ? h : undefined;
  };
  const cuts: SectionCut[] = [];
  // Terrain cuts by the ground they stand for (the finished-over-existing fill rule below).
  const terrainGround = new Map<SectionCut, 'existing' | 'finished'>();
  const bodies: SectionScene['bodies'] = [];

  let hMin = Infinity;
  let hMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  const grow = (h: number, v: number): void => {
    if (h < hMin) hMin = h;
    if (h > hMax) hMax = h;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  };

  for (const job of jobs) {
    const loops: Vec2[][] = [];
    const chains: Vec2[][] = [];
    for (const mesh of job.meshes) {
      const sliced = sliceForSection(mesh, sliceKey, () => {
        const mLoops: Vec2[][] = [];
        const mChains: Vec2[][] = [];
        if (cutting) {
          const cut = meshSectionCut(mesh, plane);
          if (crop) {
            for (const l of cut.loops) {
              const r = cropRing(l, crop);
              if (r.length) mLoops.push(r);
            }
            for (const c of cut.chains) mChains.push(...cropPolyline(c, crop));
          } else {
            mLoops.push(...cut.loops);
            mChains.push(...cut.chains);
          }
        }
        // Opaque beyond body: the slab-clipped surface, occluding what's behind
        // (both for the raster fill AND as the HLR beyond-linework input).
        const slab = clipMeshToSectionSlab(mesh, plane);
        const body = slab && crop ? cropSectionBody(slab, crop) : slab;
        return { loops: mLoops, chains: mChains, body, extent: body ? bodyExtent(body) : null };
      });
      loops.push(...sliced.loops);
      chains.push(...sliced.chains);
      const body = sliced.body;
      // A cut-only job (a terrain shown as its cut) gives no body in a section: nothing of it draws beyond. An
      // elevation's plane lies outside the site, so there the terrain is seen as usual.
      if (body && !(job.cutOnly && line.marker !== 'elevation')) {
        bodies.push({ solidId: job.solidId, body, ...(job.status ? { status: job.status } : {}), ...(job.clear ? { clear: true, ...(job.color ? { color: job.color } : {}) } : {}) });
        // The body's (h, v) extent, kept with the slice: the same min and max as walking its points.
        if (sliced.extent) {
          grow(sliced.extent[0], sliced.extent[1]);
          grow(sliced.extent[2], sliced.extent[3]);
        }
      }
    }
    if (loops.length > 0 || chains.length > 0) {
      for (const l of loops) for (const p of l) grow(p[0], p[1]);
      for (const c of chains) for (const p of c) grow(p[0], p[1]);
      // A ground band hangs below its chains: the drawing extends to its bottom.
      if (job.groundBand !== undefined && !job.open) for (const c of chains) for (const p of c) grow(p[0], p[1] - job.groundBand);
      // A renovation override (v86): the status fill and ink replace the material's.
      const rs = job.status ? renoStyle(job.status, reno) : null;
      const regions = classifyCutLoops(loops);
      // A typed wall (v96) splits into its skins; a renovation override fills it whole.
      const skins = model.walls[job.solidId] && !rs ? sectionWallSkins(model, job.solidId, plane, regions) : null;
      cuts.push({
        solidId: job.solidId,
        regions,
        ...(skins ? { skins } : {}),
        chains,
        color: rs ? rs.fillColor ?? rs.materialColor ?? job.color : job.color,
        ...(hatchOf(job.materialId) ? { hatchId: hatchOf(job.materialId) } : {}),
        ...(job.open ? { open: true } : {}),
        ...(job.groundBand !== undefined ? { groundBand: job.groundBand } : {}),
        ...(job.ground && line.belowGround === 'hidden' ? { earth: true } : {}),
        ...(rs?.color ? { ink: rs.color } : job.ink ? { ink: job.ink, inkLinesOnly: true } : {}),
        ...(rs?.lineTypeId ? { lineTypeId: rs.lineTypeId } : job.lineTypeId ? { lineTypeId: job.lineTypeId } : {}),
      });
      if (job.ground) terrainGround.set(cuts[cuts.length - 1], job.ground);
    }
  }
  // The ground as built. Earth is never drawn above a slab or ramp (a basement or garage dug into the ground,
  // footings and ceilings aside), and an existing ground gives up everything at and above a finished ground's
  // fill bottom (a finished ground drawn as a line only takes nothing). The cut lines still draw everywhere.
  const ownerExtrusion = (solidId: string) => {
    const parts = solidId.split('#')[0].split('/');
    return model.extrusions[parts[parts.length - 1]] ?? model.extrusions[parts[0]];
  };
  const floorClip: MultiPoly = cuts
    .filter((c) => {
      if (terrainGround.has(c)) return false;
      const ex = ownerExtrusion(c.solidId);
      return !!ex && ex.part !== 'footing' && ex.part !== 'ceiling';
    })
    .flatMap((c) => c.regions.flatMap((r) => sweptUp(r.outer)));
  const finishedClip: MultiPoly = [...terrainGround]
    .filter(([cut, g]) => g === 'finished' && !cut.open)
    .flatMap(([cut]) => cut.chains.filter((ch) => ch.length >= 2).flatMap((ch) => aboveFillBottom(ch, cut.groundBand)));
  for (const [cut, g] of terrainGround) {
    if (cut.open) continue;
    const clip = g === 'existing' ? [...floorClip, ...finishedClip] : floorClip;
    if (clip.length) cut.groundClip = clip;
  }

  // What an elevation hides below its ground line. The frame stays as it was, so a placed drawing keeps its place.
  const below =
    line.marker === 'elevation' && line.belowGround === 'hidden' && crop?.h && Number.isFinite(hMin)
      ? elevationEarth(model, plane, line.groundAt ?? 0, crop.h, GROUND_SAMPLES, bodies)
      : null;

  // Plants last: what stands in front of them is all gathered. They draw as outlines, so they hide nothing but each other.
  const poche = () => sectionEarth(cuts)?.rings ?? [...terrainGround.keys()].flatMap((cut) => groundPocheRings(cut, vMin - 2000));
  const plants = sectionPlants(model, plane, { cuts, bodies, jobs }, poche, { hidden: hiddenLayerIds, reno, elevation: line.marker === 'elevation', crop, fresh: !sectionCaches.on, ...(below ? { earth: { rings: earthOfElevation(below)?.rings ?? [], w: below.w } } : {}) });
  for (const p of plants)
    for (const [a, b] of p.segments) {
      grow(a[0], a[1]);
      grow(b[0], b[1]);
    }

  // The ground line belongs to an elevation with something to stand on it.
  const ground = line.marker === 'elevation' && Number.isFinite(hMin) ? sectionGroundLine(model, line, crop) : null;
  for (const [a, b] of ground?.segments ?? []) {
    grow(a[0], a[1]);
    grow(b[0], b[1]);
  }
  // The planning envelope (v93): height plane, breach and finished ground,
  // read on the same ground plane as the natural line, across the drawing.
  const envelope =
    Number.isFinite(hMin) && line.marker !== 'interior'
      ? sectionEnvelopeOverlay(model, plane, bodies, line.groundAt ?? 0, crop?.h ?? [hMin, hMax], line.marker === 'elevation', heightPlaneStyleOf(model, line.viewId))
      : null;
  for (const l of envelope?.lines ?? [])
    for (const [a, b] of l.segments) {
      grow(a[0], a[1]);
      grow(b[0], b[1]);
    }

  return {
    cuts,
    bodies,
    bounds: Number.isFinite(hMin) ? { hMin, hMax, vMin, vMax } : null,
    ...(renoStyles ? { renoStyles } : {}),
    ...(crop ? { crop } : {}),
    ...(ground ? { ground } : {}),
    ...(below ? { below } : {}),
    ...(envelope ? { envelope } : {}),
    ...(plants.length ? { plants } : {}),
  };
};

/** A group of beyond lines drawn in one renovation look (v86). */
export interface StyledSegments {
  status: RenovationStatus;
  color?: string;
  lineTypeId?: Id;
  segments: [Vec2, Vec2][];
}

/** The override looks a renovation context puts in force, by status; null when none. */
export const sectionRenoStyles = (reno: RenoContext | null): SectionScene['renoStyles'] | null => {
  if (!reno) return null;
  const out: NonNullable<SectionScene['renoStyles']> = {};
  for (const status of ['existing', 'demolition', 'proposed'] as RenovationStatus[]) {
    const st = renoStyle(status, reno);
    if (st && (st.color || st.lineTypeId)) out[status] = { ...(st.color ? { color: st.color } : {}), ...(st.lineTypeId ? { lineTypeId: st.lineTypeId } : {}) };
  }
  return Object.keys(out).length ? out : null;
};

const ATTRIB_CELL = 250; // mm, grid cell for the beyond line attribution
const ATTRIB_TOL = 1; // mm, how close a line's midpoint must lie to a body edge

/**
 * Split HLR beyond lines by the renovation look of the solid they belong to
 * (v86). The hidden-line pass runs on every body at once, so occlusion holds
 * across solids, and gives plain segments back; a segment belongs to a body
 * when its midpoint lies on one of that body's projected mesh edges. Only
 * bodies under an override are indexed, so a view with no override costs
 * nothing.
 */
export const splitBeyondByStatus = (
  scene: Pick<SectionScene, 'bodies' | 'renoStyles'>,
  segments: [Vec2, Vec2][],
): { plain: [Vec2, Vec2][]; styled: StyledSegments[] } => {
  const looks = scene.renoStyles;
  if (!looks || segments.length === 0) return { plain: segments, styled: [] };
  const grid = new Map<string, { a: Vec2; b: Vec2; status: RenovationStatus }[]>();
  const key = (i: number, j: number) => `${i},${j}`;
  for (const { body, status } of scene.bodies) {
    if (!status || !looks[status]) continue;
    const p = body.positions;
    const ix = body.indices;
    for (let t = 0; t < ix.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const i0 = ix[t + e] * 3;
        const i1 = ix[t + ((e + 1) % 3)] * 3;
        const a: Vec2 = [p[i0], p[i0 + 1]];
        const b: Vec2 = [p[i1], p[i1 + 1]];
        const x0 = Math.floor((Math.min(a[0], b[0]) - ATTRIB_TOL) / ATTRIB_CELL);
        const x1 = Math.floor((Math.max(a[0], b[0]) + ATTRIB_TOL) / ATTRIB_CELL);
        const y0 = Math.floor((Math.min(a[1], b[1]) - ATTRIB_TOL) / ATTRIB_CELL);
        const y1 = Math.floor((Math.max(a[1], b[1]) + ATTRIB_TOL) / ATTRIB_CELL);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) continue; // a degenerate sliver spanning the world
        for (let i = x0; i <= x1; i++)
          for (let j = y0; j <= y1; j++) {
            const k = key(i, j);
            const list = grid.get(k);
            if (list) list.push({ a, b, status });
            else grid.set(k, [{ a, b, status }]);
          }
      }
    }
  }
  const onEdge = (m: Vec2, a: Vec2, b: Vec2): boolean => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-9) return false;
    const t = ((m[0] - a[0]) * dx + (m[1] - a[1]) * dy) / len2;
    if (t < -1e-6 || t > 1 + 1e-6) return false;
    const ex = a[0] + t * dx - m[0];
    const ey = a[1] + t * dy - m[1];
    return ex * ex + ey * ey <= ATTRIB_TOL * ATTRIB_TOL;
  };
  const plain: [Vec2, Vec2][] = [];
  const byStatus = new Map<RenovationStatus, [Vec2, Vec2][]>();
  for (const s of segments) {
    const mid: Vec2 = [(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2];
    const cell = grid.get(key(Math.floor(mid[0] / ATTRIB_CELL), Math.floor(mid[1] / ATTRIB_CELL)));
    const hit = cell?.find((e) => onEdge(mid, e.a, e.b));
    if (!hit) {
      plain.push(s);
      continue;
    }
    const list = byStatus.get(hit.status);
    if (list) list.push(s);
    else byStatus.set(hit.status, [s]);
  }
  const styled: StyledSegments[] = [...byStatus].map(([status, segs]) => ({ status, ...looks[status], segments: segs }));
  return { plain, styled };
};
