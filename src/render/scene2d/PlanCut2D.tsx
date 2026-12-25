/**
 * **Plan cut** display (v73, View ▸ Plan Cut): the storey plan drawn as a real
 * horizontal cut plus a top-down projection of what lies below it and a dashed
 * outline of what hangs above it, the way Revit draws a floor plan. Core
 * logic: core/view/planCut.ts.
 *
 * Per solid and per view-range area (the storey's own range, and each plan
 * region's):
 * - **cut**: the solid sliced at the area's cut height, filled as poché in its
 *   material colour and outlined heavy. Cheap, so it is recomputed with the
 *   meshes on a model change.
 * - **below**: the part between the area's bottom and its cut, projected from
 *   above with hidden lines removed, each visible segment keeping its height
 *   (HLR mode `h3`). Cached under `<solid>~cut~<area>`, keyed by the clipped
 *   mesh's content.
 * - **overhead**: a solid of this storey lying wholly between the cut and the
 *   top, projected from below (HLR mode `h3below`) and drawn dashed. Cached
 *   under `<solid>~over~<area>`.
 * - **stairs** draw no poché: the whole flight is projected from above once
 *   (all parts as one body, so the treads hide the concrete steps under them)
 *   and split at the break line. The stair's style says whether there is a
 *   break, which side shows, and the pen colour and line type of each side
 *   (default: solid on the lower side, dashed beyond it); the break line takes
 *   its pen's weight too. Projected lines stay 1 px. On the storey a stair
 *   arrives at, the plan symbol draws it (Stairs2D), so its job is left out.
 *   What is projected is the stair's plan body (`ResolvedStair.planMeshes`):
 *   the flight without a slab piece past its arrival edge or a set-down under
 *   its foot, so the cut shows the plan the symbol and print show. The break
 *   line ends at the stair's outline, as on the symbol.
 *
 * **Occlusion between solids** is resolved by the GPU at no CPU cost: the
 * whole band sits behind the symbolic plan layers (so selection, hover,
 * annotations and handles always draw over it), ordered by true height
 * (`planDepthZ`). Each solid's below body is drawn as an invisible
 * depth-only occluder, so a table top hides the chair legs under it; the cut
 * poché writes depth at the cut plane, so it hides everything below it and
 * the overhead lines where they cross a cut wall.
 *
 * Results of a solid that straddles a plan-region edge are clipped to each
 * area in 2D (occluders too, so a solid never hides lines in the other area).
 * Imported models are cut in their local frame (range shifted by their base
 * height, area rings mapped in), so moving or plan-rotating one recomputes
 * nothing.
 *
 * The symbolic plan stands down in plan-cut mode (no at-rest solid linework or
 * washes; see Edges2D, Faces2D, Walls2D, ...) but stays mounted as the pick
 * and edit surface. This layer takes no pointer events and shows selection by
 * colour. Terrain keeps its own renderer.
 */
import { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import {
  type Id,
  type MeshData,
  type PlanRangeArea,
  type PlanCutJobBase,
  planCutJobs,
  planCutPieces,
  planCutPieceCut,
  planRangeAreas,
  clipMeshToViewRange,
  clipSegmentsToArea,
  rangeKey,
  overheadKey,
  overheadMeshes,
  cutAndBelowMeshes,
  OVERHEAD_EPS,
  resolveStair,
  stairBreakSegments,
  type StairPlanBreak,
  occluderMesh,
  planDepthZ,
  isElementOnStorey,
  buildLevelIndex,
  heightSegsMinusSpans,
  seamSpansAtCut,
  seamSpansBelowCut,
  flightMeshes,
  mergePlanSegments,
  modelDashPattern,
  resolveStairStroke,
  resolveStairStyle,
  stairSideLines,
  showsWallSkins,
  planCutWallSkins,
  type ResolvedAppearance,
  type StairLine,
  type StairSideLines,
  isRoofPlanView,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';
import { useStore, type AppState } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { planCutDrawnIds } from '@state/snapVisibility';
import { useTileLevelId, useTileReveal, useTileView } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useHlrPlanSegments, pruneHlrCache, hlrLiveIds } from '../projection/hlrCache';
import { hlrKey } from '../projection/hlr';
import { dashSoup } from '../projection/dashSoup';
import { useBooleanEngineTick } from '../useBooleanEngineTick';
import { trueWeightLine } from './BatchedEdges';
import { usePlanZoom } from './usePlanZoom';
import { dashedStairSegments, stairCutOnStorey, stairCutParts } from './stairPlan2d';

/** Heavy cut outlines: in front of the whole depth band, behind the symbolic layers (>= -1). */
const Z_CUTLINE = -1.9;
/** Plan-region boundary dashes, just in front of the cut outlines. */
const Z_REGION = -1.85;
/** Below-cut lines and occluders sit this far behind their height's depth (behind a poché at the same height). */
const BELOW_BIAS = 0.0005;
/** Overhead lines: just behind the poché of their area, in front of everything below the cut. */
const OVER_BIAS = 0.0002;
/** Last clipped occluder per (job, area) piece, keyed by content (see CutPiece). */
const occluderCache = new Map<string, { sig: string; meshes: (MeshData | null)[] }>();

/** Transparent-pass order of the band: after ground/underlays (<= -2), before washes (-1). */
const RO_OCCLUDER = -1.9;
const RO_POCHE = -1.8;
const RO_LINES = -1.7;
const RO_OUTLINE = -1.6;
const DEFAULT_POCHE = '#aab6c4'; // matches the section view's poché
const CUT_WIDTH = 2.2;
/** Overhead dash pattern in PAPER mm (scaled by the plan scale to model mm). */
const OVERHEAD_DASH_PAPER = [1.5, 1];

/** One solid to cut (core `PlanCutJobBase`) with its storey scope and, for a stair, its style helpers. */
interface PlanCutJob extends PlanCutJobBase {
  /** Whether the element belongs to the tile's storey (overhead scope). */
  onStorey: boolean;
  /**
   * Stairs only: the break line where the flight meets a cut height (null =
   * the cut misses it). A job with it draws as a flight: no poché, treads
   * solid up to the break and dashed beyond it.
   */
  stairBreak?: (cutZ: number) => StairPlanBreak | null;
  /** Stairs only: the break line as drawn, kept inside the stair's outline (as the plan symbol draws it). */
  stairBreakLine?: (brk: StairPlanBreak) => [Vec2, Vec2][];
  /** Stairs only: the strokes the stair's style gives its flight on its own storey. */
  stairSides?: StairSideLines;
  /** Stairs only: a style stroke resolved to its pen colour, weight and line type. */
  stairStroke?: (line: StairLine) => ResolvedAppearance;
}

/** Flat `[x,y, x,y, ...]` segment pairs as drei `segments` points at one z. */
const outlinePoints = (pairs: Float32Array, z: number): [number, number, number][] => {
  const pts: [number, number, number][] = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) pts.push([pairs[i], pairs[i + 1], z]);
  return pts;
};

/** Every selected element id (single + multi), as a sorted string for a stable selector. */
const selectedKey = (s: AppState): string => {
  const ids = [
    s.selectedExtrusionId,
    s.selectedRevolveId,
    s.selectedWallId,
    s.selectedSweepId,
    s.selectedLoftId,
    s.selectedGroupId,
    s.selectedImportedModelId,
    // A beam or column's job id is its plain id (gatherSectionJobs), so it tints as itself.
    s.selectedStructuralId,
    // A railing's jobs select as the railing (planCutSelectIdOf drops the part index).
    s.selection?.kind === 'railing' ? s.selection.id : null,
    ...s.multiSelection.map((r) => r.id),
  ].filter((x): x is Id => !!x);
  return ids.sort().join('|');
};

const loopPoints = (loop: Vec2[], z: number): [number, number, number][] => [
  ...loop.map((p): [number, number, number] => [p[0], p[1], z]),
  [loop[0][0], loop[0][1], z],
];

/** Blend two colours (opaque stand-in for transparency, which would break depth writes). */
const mix = (a: string, b: string, t: number): string => new THREE.Color(a).lerp(new THREE.Color(b), t).getStyle();

/** Height segments `[x,y,h,...]` as line positions at their screen depth. */
const depthLines = (segs: Float32Array | null, depthOf: (h: number) => number): THREE.BufferGeometry | null => {
  if (!segs || segs.length === 0) return null;
  const positions = new Float32Array(segs.length);
  for (let i = 0; i < segs.length; i += 3) {
    positions[i] = segs[i];
    positions[i + 1] = segs[i + 1];
    positions[i + 2] = depthOf(segs[i + 2]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return g;
};

/** Flat `[x,y,x,y,...]` pairs as line positions at one z. */
const flatLines = (pairs: ArrayLike<number> | null, z: number): THREE.BufferGeometry | null => {
  if (!pairs || pairs.length === 0) return null;
  const positions = new Float32Array((pairs.length / 2) * 3);
  for (let p = 0, s = 0; p < pairs.length; p += 2, s += 3) {
    positions[s] = pairs[p];
    positions[s + 1] = pairs[p + 1];
    positions[s + 2] = z;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return g;
};

/** Stride-6 height segments → stride-4 plan segments. */
const toPlan = (segs: Float32Array): Float32Array => {
  const out = new Float32Array((segs.length / 6) * 4);
  for (let i = 0, o = 0; i < segs.length; i += 6, o += 4) {
    out[o] = segs[i];
    out[o + 1] = segs[i + 1];
    out[o + 2] = segs[i + 3];
    out[o + 3] = segs[i + 4];
  }
  return out;
};

/** Stride-6 height segments, dashed by a model-mm `pattern` (empty = solid), as line positions at one z. */
const soupLines = (segs: Float32Array | null, pattern: number[], z: number): THREE.BufferGeometry | null => {
  if (!segs || segs.length === 0) return null;
  // dashSoup returns XYZ triplets (z = 0): lift them to the given depth.
  const positions = Float32Array.from(dashSoup(toPlan(segs), pattern));
  if (positions.length === 0) return null;
  for (let i = 2; i < positions.length; i += 3) positions[i] = z;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return g;
};

/** A stair's break line at its pen's plotted weight (1 px in Thin mode). */
const StairBreakLine = ({
  points,
  color,
  weight,
  planScale,
}: {
  points: [number, number, number][];
  color: string;
  weight: number;
  planScale: number;
}) => {
  const thin = useDisplayPrefs((s) => s.lineWeightMode) === 'thin';
  const zoom = usePlanZoom((s) => s.zoom);
  const lineWidth = thin ? 1 : trueWeightLine(weight, planScale, zoom).lineWidth;
  return (
    <Line
      points={points}
      segments
      color={color}
      lineWidth={lineWidth}
      renderOrder={RO_OUTLINE}
      transparent
      opacity={1}
      depthWrite
    />
  );
};

/** One solid in one view-range area: poché + heavy outline + below projection + occluder + overhead. */
const CutPiece = ({
  job,
  area,
  clip,
  refCutZ,
  dashPattern,
  planScale,
  selected,
  dimmed,
}: {
  job: PlanCutJob;
  area: PlanRangeArea;
  clip: boolean;
  refCutZ: number;
  dashPattern: number[];
  planScale: number;
  selected: boolean;
  dimmed: boolean;
}) => {
  const range = area.range;
  const rk = rangeKey(range);
  const ok = overheadKey(range);
  // Heights here are in the job's frame; the screen depth uses world heights.
  const zOff = job.place?.baseZ ?? 0;
  const depthOf = (h: number): number => planDepthZ(h + zOff, refCutZ);

  // The meshes that are cut / projected below (not those starting at the cut:
  // those are overhead only).
  const lower = useMemo(
    () => cutAndBelowMeshes(job.meshes, range),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [job.meshes, range.cutZ],
  );
  // Stairs: the break line at this cut, and the flight's lower side.
  const isStair = !!job.stairBreak;
  const brk = useMemo(() => job.stairBreak?.(range.cutZ) ?? null, [job, range.cutZ]);
  // A stair of this storey is projected whole, up to the view range's top: one
  // from-above projection gives the solid treads below the break and the
  // dashed ones beyond it, with the concrete steps hidden under the treads.
  const flight = isStair && job.onStorey && range.topZ > range.cutZ + OVERHEAD_EPS;
  // The wall's seam spans that hold at this cut: the neighbour is cut too
  // (outline), or its visible top is flush with this wall's (below the cut).
  const atCut = useMemo(() => (job.hidden ? seamSpansAtCut(job.hidden, range.cutZ) : []), [job.hidden, range.cutZ]);
  const belowSeams = useMemo(
    () => (job.hidden && job.top !== undefined ? seamSpansBelowCut(job.hidden, job.top, range.cutZ) : []),
    [job.hidden, job.top, range.cutZ],
  );
  // Recomputed with the meshes (model change) or a range change; cheap.
  const cut = useMemo(() => {
    // A plan draws a flight with a break line where it meets the cut and no
    // poché: the cut through the waist and the plates would cover the treads.
    if (isStair) return { regions: [], chains: new Float32Array(0), outline: null };
    return planCutPieceCut(lower, area, clip, atCut);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lower, rk, clip, area, atCut]);

  const below = useMemo(
    () => lower.map((m) => clipMeshToViewRange(m, range)).filter((m): m is MeshData => !!m),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lower, rk],
  );
  const over = useMemo(
    () => (job.onStorey && !isStair ? overheadMeshes(job.meshes, range) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [job.meshes, ok, job.onStorey, isStair],
  );
  // What the from-above projection sees: the body below the cut, or a stair's
  // whole flight. A flight inside the range goes in unclipped, so its
  // projection is not redone when the cut height changes.
  const projected = useMemo(
    () => (flight ? flightMeshes(job.meshes, range) : below),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flight, job.meshes, below, range.bottomZ, range.topZ],
  );
  const hlrBelow = useHlrPlanSegments(`${job.id}~cut~${area.id}`, projected, 'h3');
  const hlrOver = useHlrPlanSegments(`${job.id}~over~${area.id}`, over, 'h3below');
  // The projection reports the top and the bottom edge of every riser face, and
  // the edges of abutting parts, on one plan line: a stair keeps each stretch
  // once, so its dashes are not filled in by a second line under them.
  const rawBelow = useMemo(() => (isStair && hlrBelow ? mergePlanSegments(hlrBelow) : hlrBelow), [isStair, hlrBelow]);
  // A stair's treads draw solid up to its break line and dashed beyond it.
  const lowerSide = useMemo(() => (brk ? { id: 'stair', range, outside: [], inside: brk.lower } : null), [brk, range]);
  const upperSide = useMemo(() => (brk ? { id: 'stair', range, outside: [brk.lower] } : null), [brk, range]);
  // A flight the cut misses is wholly overhead when it starts at or above the cut.
  const flightOver = flight && !brk && lower.length === 0;
  const belowSegs = useMemo(() => {
    if (flightOver) return null;
    let s = rawBelow && clip ? clipSegmentsToArea(rawBelow, area, 6) : rawBelow;
    if (s && lowerSide) s = clipSegmentsToArea(s, lowerSide, 6);
    // A wall lower than the cut: its top face's miter edge is a quiet seam too.
    if (s && belowSeams.length) s = heightSegsMinusSpans(s, belowSeams);
    return s;
  }, [rawBelow, clip, area, lowerSide, belowSeams, flightOver]);
  const overSegs = useMemo(() => {
    // A flight: the same projection, beyond the break line.
    const raw = flight ? (brk || flightOver ? rawBelow : null) : hlrOver;
    let s = raw && clip ? clipSegmentsToArea(raw, area, 6) : raw;
    if (s && upperSide) s = clipSegmentsToArea(s, upperSide, 6);
    return s;
  }, [flight, brk, flightOver, rawBelow, hlrOver, clip, area, upperSide]);
  // A stair's style: which stroke the lower side, the far side and the break
  // line take (null = not drawn), each resolved to its pen and line type.
  const parts = useMemo(
    () => (job.stairSides ? stairCutParts(job.stairSides, !!brk, flightOver) : null),
    [job.stairSides, brk, flightOver],
  );
  const belowLook = useMemo(() => (parts?.below && job.stairStroke ? job.stairStroke(parts.below) : null), [parts, job]);
  const overLook = useMemo(() => (parts?.over && job.stairStroke ? job.stairStroke(parts.over) : null), [parts, job]);
  const brkLook = useMemo(() => (parts?.brk && job.stairStroke ? job.stairStroke(parts.brk) : null), [parts, job]);
  const belowDash = useMemo(() => (belowLook ? modelDashPattern(belowLook.lineType, planScale) : []), [belowLook, planScale]);
  const overDash = useMemo(() => (overLook ? modelDashPattern(overLook.lineType, planScale) : []), [overLook, planScale]);
  const breakPoints = useMemo((): [number, number, number][] | null => {
    if (!brk || !brkLook) return null;
    // The diagonal ends at the stair's outline, as on the plan symbol.
    const drawn = job.stairBreakLine ? job.stairBreakLine(brk) : [brk.line];
    const raw = Float32Array.from(drawn.flatMap(([a, b]) => [a[0], a[1], b[0], b[1]]));
    const flat = clip ? clipSegmentsToArea(raw, area) : raw;
    const segs: [Vec2, Vec2][] = [];
    for (let i = 0; i + 3 < flat.length; i += 4) segs.push([[flat[i], flat[i + 1]], [flat[i + 2], flat[i + 3]]]);
    const pts = dashedStairSegments(segs, modelDashPattern(brkLook.lineType, planScale)).flatMap(
      ([p, q]): [number, number, number][] => [
        [p[0], p[1], Z_CUTLINE],
        [q[0], q[1], Z_CUTLINE],
      ],
    );
    return pts.length >= 2 ? pts : null;
  }, [job, brk, brkLook, clip, area, planScale]);

  // A typed wall (v96) fills skin by skin at 1:100 and larger, with its skin
  // lines and material hatches over the fills (same core helper as print).
  const model = useStore((s) => s.model);
  const skins = useMemo(
    () => (!isStair && showsWallSkins(planScale) && model.walls[job.id] ? planCutWallSkins(model, job.id, cut.regions, planScale) : null),
    [isStair, planScale, model, job.id, cut],
  );
  // Poché at the cut plane's depth (opaque, writes depth: hides what is under it).
  const pocheZ = depthOf(range.cutZ);
  const fills = useMemo(() => {
    const geom = (r: { outer: Vec2[]; holes: Vec2[][] }) => {
      const shape = new THREE.Shape(r.outer.map(([x, y]) => new THREE.Vector2(x, y)));
      for (const h of r.holes) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
      return new THREE.ShapeGeometry(shape);
    };
    if (skins) return skins.fills.flatMap((f) => f.polys.map((p) => ({ geometry: geom(p), color: f.color as string | null })));
    return cut.regions.map((r) => ({ geometry: geom(r), color: null as string | null }));
  }, [cut, skins]);
  const skinGeom = useMemo(() => {
    if (!skins) return null;
    const segs = (list: [Vec2, Vec2][]) => flatLines(Float32Array.from(list.flatMap(([a, b]) => [a[0], a[1], b[0], b[1]])), Z_CUTLINE);
    return {
      hatch: skins.hatch.map((h) => ({ geometry: segs(h.segments), color: h.color })),
      lines: segs([...skins.lines, ...skins.coreLines]),
      core: skins.coreLines.length
        ? skins.coreLines.flatMap(([a, b]): [number, number, number][] => [
            [a[0], a[1], Z_CUTLINE],
            [b[0], b[1], Z_CUTLINE],
          ])
        : null,
    };
  }, [skins]);
  useEffect(
    () => () => {
      skinGeom?.lines?.dispose();
      for (const h of skinGeom?.hatch ?? []) h.geometry?.dispose();
    },
    [skinGeom],
  );
  // Depth-only occluder: the below body's non-vertical faces at their depth.
  const occluder = useMemo(() => {
    const positions: number[] = [];
    const indices: number[] = [];
    // Clipped occluders (solids on a plan-region edge) cost a polygon boolean
    // per crossing face: keep the last result per piece and reuse it while the
    // body and the area are unchanged (an edit elsewhere rebuilds the meshes,
    // so object identity cannot be the key).
    const sig = clip ? `${hlrKey(below)}|${rangeKey(range)}|${JSON.stringify([area.inside, area.outside])}` : '';
    const pieceKey = `${job.id}@${area.id}`;
    const cached = clip ? occluderCache.get(pieceKey) : undefined;
    const clipped =
      cached && cached.sig === sig
        ? cached.meshes
        : below.map((m) => occluderMesh(m, clip ? area : undefined));
    if (clip) occluderCache.set(pieceKey, { sig, meshes: clipped });
    for (const o of clipped) {
      if (!o) continue;
      const base = positions.length / 3;
      for (let i = 0; i < o.positions.length; i += 3)
        positions.push(o.positions[i], o.positions[i + 1], planDepthZ(o.positions[i + 2] + zOff, refCutZ) - BELOW_BIAS);
      for (const k of o.indices) indices.push(base + k);
    }
    if (indices.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from(indices), 1));
    return g;
  }, [below, clip, area, zOff, refCutZ]);
  // Dashed sets sit at the overhead depth: just behind the poché of their area.
  const overZ = planDepthZ(range.cutZ + zOff, refCutZ) - OVER_BIAS;
  const belowGeom = useMemo(() => {
    // A stair's lower side: hidden by its style, or dashed by its line type.
    if (isStair && !belowLook) return null;
    if (belowDash.length >= 2) return soupLines(belowSegs, belowDash, overZ);
    return depthLines(belowSegs, (h) => planDepthZ(h + zOff, refCutZ) - BELOW_BIAS);
  }, [belowSegs, zOff, refCutZ, isStair, belowLook, belowDash, overZ]);
  const overGeom = useMemo(() => {
    // A stair's far side takes its style's line type (a solid one draws undashed).
    if (isStair) return overLook ? soupLines(overSegs, overDash, overZ) : null;
    return soupLines(overSegs, dashPattern, overZ);
  }, [overSegs, dashPattern, isStair, overLook, overDash, overZ]);
  const chainGeom = useMemo(() => flatLines(cut.chains, Z_CUTLINE), [cut]);
  useEffect(
    () => () => {
      for (const f of fills) f.geometry.dispose();
      occluder?.dispose();
      belowGeom?.dispose();
      overGeom?.dispose();
      chainGeom?.dispose();
    },
    [fills, occluder, belowGeom, overGeom, chainGeom],
  );

  // Opaque colours only: transparency would stop the poché writing depth.
  const ink = dimmed ? mix(COLORS.plain, COLORS.background, 0.6) : selected ? COLORS.selected : COLORS.plain;
  // A stair's strokes take their pen's colour (no renovation here, as before).
  const stairInk = (look: ResolvedAppearance | null): string =>
    !look ? ink : dimmed ? mix(look.color, COLORS.background, 0.6) : selected ? COLORS.selected : look.color;
  const baseFill = job.color ?? DEFAULT_POCHE;
  const poche = dimmed
    ? mix(baseFill, COLORS.background, 0.7)
    : selected
      ? mix(baseFill, COLORS.selected, 0.55)
      : baseFill;
  const tint = (c: string): string => (dimmed ? mix(c, COLORS.background, 0.7) : selected ? mix(c, COLORS.selected, 0.55) : c);
  // Every band object renders in three's TRANSPARENT pass (opacity 1, depth
  // writes on): the opaque pass always runs before the transparent one,
  // whatever the renderOrder, so an opaque band would sit UNDER the
  // transparent ground and underlay layers (terrain -2, shadows -2, images -3,
  // DXF and trace lines -2..-4, all depthWrite off) instead of over them. In
  // the transparent pass the renderOrders below put the band after those and
  // before the symbolic washes (-1), with depth still resolved inside it.
  const band = { transparent: true, opacity: 1, depthWrite: true } as const;
  const body = (
    <>
      {occluder && (
        <mesh geometry={occluder} renderOrder={RO_OCCLUDER} frustumCulled={false}>
          <meshBasicMaterial
            {...band}
            colorWrite={false}
            side={THREE.DoubleSide}
            polygonOffset
            polygonOffsetFactor={1}
            polygonOffsetUnits={1}
          />
        </mesh>
      )}
      {fills.map((f, i) => (
        <mesh key={i} geometry={f.geometry} position={[0, 0, pocheZ]} renderOrder={RO_POCHE} frustumCulled={false}>
          <meshBasicMaterial {...band} color={f.color ? tint(f.color) : poche} side={THREE.DoubleSide} />
        </mesh>
      ))}
      {skinGeom?.hatch.map(
        (h, i) =>
          h.geometry && (
            <lineSegments key={`h${i}`} geometry={h.geometry} renderOrder={RO_LINES} frustumCulled={false}>
              <lineBasicMaterial {...band} color={tint(h.color)} />
            </lineSegments>
          ),
      )}
      {skinGeom?.lines && (
        <lineSegments geometry={skinGeom.lines} renderOrder={RO_OUTLINE} frustumCulled={false}>
          <lineBasicMaterial {...band} color={ink} />
        </lineSegments>
      )}
      {skinGeom?.core && (
        <Line points={skinGeom.core} segments color={ink} lineWidth={CUT_WIDTH * 0.6} renderOrder={RO_OUTLINE} {...band} />
      )}
      {belowGeom && (
        <lineSegments geometry={belowGeom} renderOrder={RO_LINES} frustumCulled={false}>
          <lineBasicMaterial {...band} color={stairInk(belowLook)} />
        </lineSegments>
      )}
      {overGeom && (
        <lineSegments geometry={overGeom} renderOrder={RO_LINES} frustumCulled={false}>
          <lineBasicMaterial {...band} color={stairInk(overLook)} />
        </lineSegments>
      )}
      {cut.outline && cut.outline.length >= 4 && (
        <Line
          points={outlinePoints(cut.outline, Z_CUTLINE)}
          segments
          color={ink}
          lineWidth={CUT_WIDTH}
          renderOrder={RO_OUTLINE}
          {...band}
        />
      )}
      {!cut.outline && cut.regions.map((r, i) => (
        <group key={`o${i}`}>
          <Line points={loopPoints(r.outer, Z_CUTLINE)} color={ink} lineWidth={CUT_WIDTH} renderOrder={RO_OUTLINE} {...band} />
          {r.holes.map((h, j) => (
            <Line key={j} points={loopPoints(h, Z_CUTLINE)} color={ink} lineWidth={CUT_WIDTH} renderOrder={RO_OUTLINE} {...band} />
          ))}
        </group>
      ))}
      {breakPoints && brkLook && (
        <StairBreakLine points={breakPoints} color={stairInk(brkLook)} weight={brkLook.weight} planScale={planScale} />
      )}
      {chainGeom && (
        <lineSegments geometry={chainGeom} renderOrder={RO_OUTLINE} frustumCulled={false}>
          <lineBasicMaterial {...band} color={ink} />
        </lineSegments>
      )}
    </>
  );
  if (!job.place) return body;
  return (
    <group position={[job.place.position[0], job.place.position[1], 0]} rotation={[0, 0, job.place.rotation]}>
      {body}
    </group>
  );
};

export const PlanCut2D = () => {
  const on = useDisplayPrefs((s) => s.planCut);
  const planScale = useDisplayPrefs((s) => s.planScale);
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const levelId = useTileLevelId();
  const selected = useStore(selectedKey);
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden;

  // A saved plan view may carry its own cut height; a plain storey plan uses the storey's.
  const viewCut = useTileView()?.cutHeight;
  const areas = useMemo(() => planRangeAreas(model, levelId, viewCut), [model, levelId, viewCut]);
  // One height scale for the whole storey (all areas), so depth order is true height order.
  const refCutZ = useMemo(() => Math.max(...areas.map((a) => a.range.cutZ)), [areas]);
  const dashPattern = useMemo(() => OVERHEAD_DASH_PAPER.map((v) => v * planScale), [planScale]);

  // A boolean target draws from its cut body once the CSG engine is ready.
  const engineTick = useBooleanEngineTick();
  // Every solid as cut jobs, rebuilt with the model (the 3D scene rebuilds its
  // meshes at the same cadence). A boolean target's mesh is its cached cut
  // body (gatherSectionJobs), never re-evaluated here. Terrain keeps its own
  // plan renderer.
  const jobs = useMemo((): PlanCutJob[] => {
    if (!on) return [];
    const index = buildLevelIndex(model);
    // Shared with the sheet emitters (core planCutJobs): a stair comes as one
    // job holding all its parts, a typed opening's body stays out, terrain
    // keeps its own renderer, and walls carry their seam spans.
    const out: PlanCutJob[] = planCutJobs(model, hiddenLayerIds, levelId).map((j) => {
      const st = j.stairId ? model.stairs?.[j.stairId] : undefined;
      // A stair draws by its style's home-storey strokes; a style with the
      // break off has no break line and draws the flight whole.
      const stairSides = st ? stairSideLines(resolveStairStyle(model, st), 'home') : null;
      const stairPlan = st ? resolveStair(model, st) : null;
      const shown = isElementOnStorey(model, j.selectId, levelId, index);
      return {
        ...j,
        onStorey: st ? stairCutOnStorey(model, st, levelId, shown) : shown,
        ...(st && stairSides && stairPlan
          ? {
              stairSides,
              stairBreak: (z: number) => (stairSides.split ? stairPlan.planBreak(z) : null),
              stairBreakLine: (brk: StairPlanBreak) => stairBreakSegments(stairPlan.plan, brk),
              stairStroke: (line: StairLine) => resolveStairStroke(model, line),
            }
          : {}),
      };
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, model, hiddenLayerIds, levelId, engineTick]);

  // (job, area) pieces, stable while the model and the ranges are: a
  // selection change re-renders this list without recutting anything.
  const pieces = useMemo(() => planCutPieces(jobs, areas), [jobs, areas]);

  useEffect(() => {
    if (on) pruneHlrCache(hlrLiveIds(model));
  }, [on, model]);
  // Drop clipped-occluder entries of pieces that no longer exist (the cache
  // is module-level; one plan per tile shares it, so prune only when this
  // tile's pieces are the whole set it could hold: keep any live key).
  useEffect(() => {
    if (!on || occluderCache.size <= pieces.length * 4) return;
    const live = new Set(pieces.map((p) => p.key));
    for (const k of occluderCache.keys()) if (!live.has(k)) occluderCache.delete(k);
  }, [on, pieces]);

  if (!on) return null;
  const selectedIds = new Set(selected ? selected.split('|') : []);

  return (
    <>
      {/* Plan region boundaries: a thin dashed line, so you can see where the
          cut height changes (screen only). */}
      {areas
        .filter((a) => a.inside)
        .map((a) => (
          <Line
            key={`region-${a.id}`}
            points={loopPoints(a.inside!, Z_REGION)}
            color={COLORS.gridMajor}
            lineWidth={1}
            dashed
            dashSize={300}
            gapSize={200}
            renderOrder={RO_OUTLINE}
            transparent
          />
        ))}
      {pieces.map((p) => (
        <CutPiece
          key={p.key}
          job={p.job}
          area={p.area}
          clip={p.clip}
          refCutZ={refCutZ}
          dashPattern={dashPattern}
          planScale={planScale}
          selected={selectedIds.has(p.job.selectId)}
          dimmed={!modelActive}
        />
      ))}
    </>
  );
};

/** Whether the plan cut display is on (the symbolic plan stands down). */
export const usePlanCutOn = (): boolean => useDisplayPrefs((s) => s.planCut);

/**
 * The ids the plan cut draws on this tile's storey (snapVisibility
 * `planCutDrawnIds`, the set the hover pick and the snaps read), or null when
 * the cut is off, in a roof plan, or `active` is false (a group or terrain
 * open, reveal mode). A placed solid's footprint renderer (lathe solid,
 * imported model, sweep, loft) also draws a solid of another storey that the
 * cut draws here, so its hover highlight and selection follow the pick
 * (Dev Note 9f6660f6).
 */
export const usePlanCutDrawnIds = (active: boolean): ReadonlySet<Id> | null => {
  const on = usePlanCutOn();
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const levelId = useTileLevelId();
  const view = useTileView();
  const use = active && on && !isRoofPlanView(view);
  const cut = view?.cutHeight;
  return useMemo(
    () => (use ? planCutDrawnIds(model, levelId, cut, hiddenLayerIds) : null),
    [use, model, levelId, cut, hiddenLayerIds],
  );
};
