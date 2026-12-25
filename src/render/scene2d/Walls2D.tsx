/**
 * Wall bodies in the 2D plan. A wall is a first-class object whose body is
 * **derived** (`wallOutline`) — so, like Terrain, it has its own render
 * component rather than living in the edge/face collections.
 *
 * Each wall draws a translucent fill (its band) behind the linework, the band
 * outline as the wall's plan linework, and its baseline as a faint dashed
 * reference. At top level a wall is one pickable unit (claims the press →
 * `commitPick`, which selects the `wall` candidate from `pick.ts`); when a group
 * or terrain context is open every wall renders dimmed + inert, mirroring faces.
 */

import { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import {
  type Wall,
  type WallOpening,
  type RenoContext,
  resolveWallBands,
  resolveWallAppearance,
  isRenoHidden,
  isLayerHidden,
  renoStyle,
  statusOf,
  isShownOnLevel,
  buildLevelIndex,
  openingsOfWall,
  openingQuad,
  openingPlanSymbol,
  subtractOpeningsFromStrokes,
  showsWallSkins,
  wallSkinPlanLines,
} from '@core/index';
import { pointInPolygon } from '@core/geometry/pointInPolygon';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useDisplayPrefs } from '@state/displayPrefs';
import { useStable } from '../useStable';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { trueWeightLine } from './BatchedEdges';
import { usePlanZoom } from './usePlanZoom';
import { useOverlayScale } from './useOverlayScale';
import { usePreselectedWall, usePreselectedWallNode, usePreselectedWallSegment } from './usePreselect';
import { usePlanCutOn } from './PlanCut2D';
import { BatchLine, PlanBatch2D } from './PlanBatch2D';

const ZFILL = -0.5; // behind edges/vertices, in front of the marquee back-plane
const ZLINE = 0.02; // outline + baseline: just above the grid
const ZRUN = 0.05; // active baseline-run highlight: above the linework, below handles
const ZHANDLE = 0.06; // baseline node handles: above the linework
const NODE_PX = 9; // baseline node handle size (screen px)

/**
 * One baseline run of a wall, highlighted while it is the hover-pick
 * pre-selection (Tab drill-down) or its palette / push-pull is active. The run
 * is the centerline of `baseline[segIndex]→[segIndex+1]`; with left/right
 * justification it coincides with a face, so the emphasis reads off the body.
 */
const BaselineRun = ({
  wallId,
  segIndex,
  a,
  b,
}: {
  wallId: string;
  segIndex: number;
  a: [number, number];
  b: [number, number];
}) => {
  const pre = usePreselectedWallSegment(wallId, segIndex);
  const active = useStore(
    (s) =>
      (s.palette?.target.kind === 'wallSegment' &&
        s.palette.target.wallId === wallId &&
        s.palette.target.segIndex === segIndex) ||
      (s.pushpull?.target.kind === 'wallSegment' &&
        s.pushpull.target.wallId === wallId &&
        s.pushpull.target.segIndex === segIndex),
  );
  if (!pre && !active) return null;
  return (
    <Line
      points={[
        [a[0], a[1], ZRUN],
        [b[0], b[1], ZRUN],
      ]}
      color={active ? COLORS.selected : COLORS.preselect}
      lineWidth={4}
    />
  );
};

type Role = 'active' | 'dimmed';

/**
 * One baseline node of the selected wall: a square handle that opens the
 * wall-vertex palette (Move / Add / Delete). A direct gizmo on the selected
 * object — it claims the press itself rather than going through the hover-pick.
 */
const BaselineHandle = ({ wallId, index, p }: { wallId: string; index: number; p: [number, number] }) => {
  const openPalette = useStore((s) => s.openPalette);
  const { px } = useOverlayScale();
  const active = useStore(
    (s) =>
      s.palette?.target.kind === 'wallVertex' &&
      s.palette.target.wallId === wallId &&
      s.palette.target.index === index,
  );
  const node = px(NODE_PX);
  return (
    <mesh
      position={[p[0], p[1], ZHANDLE]}
      onPointerDown={(e: ThreeEvent<PointerEvent>) => e.stopPropagation()}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        openPalette({ kind: 'wallVertex', wallId, index }, e.nativeEvent.clientX, e.nativeEvent.clientY);
      }}
    >
      <planeGeometry args={[node, node]} />
      <meshBasicMaterial color={active ? COLORS.selected : COLORS.hovered} />
    </mesh>
  );
};

/**
 * The hover-pick pre-selection of a wall node (Tab near a wall end, or the
 * cursor right on it): a node square in the pre-select colour, drawn whether
 * or not its walls are selected. Display only: the click goes through the
 * hover-pick (`commitPick`), which opens the node's palette.
 */
const HoveredWallNode = () => {
  const at = usePreselectedWallNode();
  const { px } = useOverlayScale();
  if (!at) return null;
  const [x, y] = at.split(',').map(Number);
  const node = px(NODE_PX) * 1.4;
  return (
    <mesh position={[x, y, ZHANDLE + 0.01]} raycast={() => null}>
      <planeGeometry args={[node, node]} />
      <meshBasicMaterial color={COLORS.preselect} />
    </mesh>
  );
};

/** Triangulated fill for a wall's band outline (flat at z=0; mesh sits at
 *  ZFILL). `holes` (v66 openings) punch through the poché via earcut holes. */
type Ring2 = [number, number][];

/**
 * Triangulate a wall's resolved body pieces (each outer + holes) into one fill
 * geometry. `cutouts` (opening quads) join, as extra holes, the piece their
 * centroid lies in.
 */
const buildFill = (
  pieces: { outer: Ring2; holes: Ring2[] }[],
  cutouts: Ring2[] = [],
): THREE.BufferGeometry | null => {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const piece of pieces) {
    if (piece.outer.length < 3) continue;
    const own = cutouts.filter((c) => {
      const cx = c.reduce((s, p) => s + p[0], 0) / c.length;
      const cy = c.reduce((s, p) => s + p[1], 0) / c.length;
      return pointInPolygon([cx, cy], piece.outer);
    });
    const flat: number[] = [];
    for (const p of piece.outer) flat.push(p[0], p[1]);
    const holeIndices: number[] = [];
    let vertCount = piece.outer.length;
    for (const hole of [...piece.holes, ...own]) {
      if (hole.length < 3) continue;
      holeIndices.push(vertCount);
      for (const p of hole) flat.push(p[0], p[1]);
      vertCount += hole.length;
    }
    const tris = triangulateFlat(flat, holeIndices);
    if (tris.length === 0) continue;
    const base = positions.length / 3;
    for (let i = 0; i < vertCount; i++) positions.push(flat[i * 2], flat[i * 2 + 1], 0);
    for (let t = 0; t < tris.length; t++) indices.push(tris[t] + base);
  }
  if (indices.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
  return geom;
};

/**
 * Plan symbology for one opening (v66 stage 2): jamb lines across the band,
 * then a door leaf + quarter swing arc, or a window's glazing centreline with
 * thin face lines re-closing the band. Geometry from `openingQuad` (nominal
 * band cross-section) — the band strokes and fill already carry the gap.
 */
/** The jamb lines and the plan symbol's solid and dashed polylines, at the plan's line height. */
const openingSymbolLines = (
  quad: ReturnType<typeof openingQuad>,
  sym: ReturnType<typeof openingPlanSymbol>,
): { lines: [number, number, number][][]; dashed: [number, number, number][][] } => {
  if (!quad) return { lines: [], dashed: [] };
  const [j0, j1] = quad.jambs;
  const lines: [number, number, number][][] = [
    [
      [j0[0][0], j0[0][1], ZLINE],
      [j0[1][0], j0[1][1], ZLINE],
    ],
    [
      [j1[0][0], j1[0][1], ZLINE],
      [j1[1][0], j1[1][1], ZLINE],
    ],
  ];
  // Window glazing and faces, door leaves, swing arcs and panels: the same
  // `openingPlanSymbol` the SVG and PDF exports draw and the hover-pick tests.
  const lift = (pl: [number, number][]): [number, number, number][] => pl.map((p) => [p[0], p[1], ZLINE]);
  for (const pl of sym?.solid ?? []) lines.push(lift(pl));
  return { lines, dashed: (sym?.dashed ?? []).map(lift) };
};

export const OpeningSymbol = ({
  opening,
  color,
  interactive,
}: {
  opening: WallOpening;
  color: string;
  interactive: boolean;
}) => {
  const model = useStore((s) => s.model);
  const paletteActive = useStore((s) => s.selectedOpeningId === opening.id || isMultiSelected(s.multiSelection, 'opening', opening.id));
  // The hover-pick pre-highlight (also what Tab has stepped to).
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return interactive && c?.kind === 'opening' && c.id === opening.id;
  });
  const quad = useMemo(() => openingQuad(model, opening), [model, opening]);
  const sym = useMemo(() => openingPlanSymbol(model, opening), [model, opening]);
  // Stage 8: equal line sets keep their old arrays, so the drei Lines keep their geometry across commits.
  const { lines, dashed } = useStable(useMemo(() => openingSymbolLines(quad, sym), [quad, sym]));
  if (!quad) return null;
  // Selection is the plan's hover-pick (`pick.ts` kind 'opening'): the rectangle
  // in the band pre-highlights, shows in the Tab list, and a click opens the palette.
  const stroke = paletteActive ? COLORS.selected : pre ? COLORS.preselect : color;
  const lit = paletteActive || pre;
  return (
    <>
      {lines.map((pts, i) => (
        <BatchLine key={i} points={pts} color={stroke} lineWidth={lit ? 2.5 : i < 2 ? 1.5 : 1} />
      ))}
      {dashed.map((pts, i) => (
        <BatchLine key={`d${i}`} points={pts} color={stroke} lineWidth={1} dashed dashSize={80} gapSize={60} />
      ))}
    </>
  );
};

/** Skin line segments lifted to the plan's line height, as one segment list. */
const skinPts = (segs: [number, number][][]): [number, number, number][] =>
  segs.flatMap(([a, b]) => [
    [a[0], a[1], ZLINE] as [number, number, number],
    [b[0], b[1], ZLINE] as [number, number, number],
  ]);

const WallView = ({ wall, role, reno = null }: { wall: Wall; role: Role; reno?: RenoContext | null }) => {
  const commitPick = useStore((s) => s.commitPick);
  const selectConnectedWalls = useStore((s) => s.selectConnectedWalls);
  const model = useStore((s) => s.model);
  const selected = useStore(
    (s) => s.selectedWallId === wall.id || isMultiSelected(s.multiSelection, 'wall', wall.id),
  );
  const pre = usePreselectedWall(wall.id);
  // The wall's resolved pen (colour + plotted weight), renovation folded in —
  // same resolution the SVG/PDF emitter uses, so the plan outline matches print.
  // Scale-aware width mirrors edges/terrain.
  const appearance = useMemo(() => resolveWallAppearance(model, wall, reno), [model, wall, reno]);
  const planScale = useDisplayPrefs((s) => s.planScale);
  const lineWeightMode = useDisplayPrefs((s) => s.lineWeightMode);
  const zoom = usePlanZoom((s) => s.zoom);

  // Re-derive the junction-resolved band only when the model changes (not on
  // hover). `resolveWallBands` is memoized per model, so this is one shared
  // computation across all walls. `ring` is the cleaned-up outline (for the
  // fill); `strokes` are the visible linework with covered spans removed.
  const band = useMemo(() => resolveWallBands(model).get(wall.id), [model, wall.id]);
  const pieces = useMemo(
    () =>
      (band?.polys ?? []).map((p) => ({
        outer: p.outer.map((q) => [q[0], q[1]] as [number, number]),
        holes: p.holes.map((h) => h.map((q) => [q[0], q[1]] as [number, number])),
      })),
    [band],
  );
  // v66 openings: quads punch holes in the poché; spans are cut from the
  // band strokes; symbology renders below.
  const openings = useMemo(() => openingsOfWall(model, wall.id), [model, wall.id]);
  // Stage 8: equal rings keep the old array (useStable), so an unrelated commit
  // does not re-triangulate this wall's fill.
  const holeRings = useStable(
    useMemo(
      () =>
        openings
          .map((o) => openingQuad(model, o, 1)?.corners)
          .filter((c): c is NonNullable<typeof c> => c !== undefined && c !== null)
          .map((c) => c.map((p) => [p[0], p[1]] as [number, number])),
      [openings, model],
    ),
  );
  const fill = useMemo(() => buildFill(pieces, holeRings), [pieces, holeRings]);
  useEffect(() => () => fill?.dispose(), [fill]);

  const dimmed = role === 'dimmed';
  // Plan cut (v73): the band's resting fill, outline and baseline stand down
  // (the cut draws the wall); selection / hover tints, opening symbols and
  // handles stay, and the fill mesh stays the pick target.
  const planCut = usePlanCutOn();
  // A renovation override tints the band fill too (the plan poché reads the
  // status at a glance); selection/hover emphasis still wins below.
  const renoFill = renoStyle(statusOf(wall), reno)?.fillColor;
  let lineColor: string = appearance.color;
  let fillColor: string = renoFill ?? COLORS.plain;
  let fillOpacity = renoFill ? 0.3 : 0.14;
  if (dimmed) {
    lineColor = COLORS.gridMajor;
    fillColor = COLORS.gridMajor;
    fillOpacity = 0.1;
  } else if (selected) {
    lineColor = COLORS.selected;
    fillColor = COLORS.selected;
    fillOpacity = 0.18;
  } else if (pre) {
    lineColor = COLORS.preselect;
    fillColor = COLORS.preselect;
    fillOpacity = 0.22;
  }
  // A renovation override keeps the symbolic outline: the cut layer does not
  // carry renovation colours yet, so it is the only status cue.
  const restQuiet = planCut && !selected && !pre && !renoStyle(statusOf(wall), reno);
  if (restQuiet) fillOpacity = 0;

  // At rest the outline strokes at the wall pen's TRUE plotted weight, scaled by
  // the drawing scale like edges/terrain; "Thin" mode flattens to a 1px hairline.
  // Selected keeps a constant-px emphasis; dimmed stays a faint fixed hairline.
  const weightProps =
    selected
      ? { lineWidth: 2.5 }
      : dimmed
        ? { lineWidth: 1.75 }
        : lineWeightMode === 'thin'
          ? { lineWidth: 1 }
          : { ...trueWeightLine(appearance.weight, planScale, zoom), widthKey: `${appearance.weight}@${planScale}` };

  // Outline as the junction-resolved *visible* spans (covered faces dropped),
  // minus the opening spans (v66), as disjoint segments — a flat [a,b, a,b, …]
  // list drawn in drei `segments` mode.
  const cutStrokes = useStable(
    useMemo(
      () =>
        openings.length > 0
          ? subtractOpeningsFromStrokes(model, wall.id, (band?.strokes ?? []) as [[number, number], [number, number]][])
          : (band?.strokes ?? []),
      [openings, model, wall.id, band],
    ),
  );
  const outline = useMemo(
    (): [number, number, number][] =>
      cutStrokes.flatMap(([a, b]) => [
        [a[0], a[1], ZLINE] as [number, number, number],
        [b[0], b[1], ZLINE] as [number, number, number],
      ]),
    [cutStrokes],
  );
  const baseline = useMemo((): [number, number, number][] => wall.baseline.map((p) => [p[0], p[1], ZLINE]), [wall.baseline]);
  // A typed wall's skin lines (v96) at 1:100 and larger; under the plan cut the cut draws them.
  const showSkins = !planCut && showsWallSkins(planScale);
  const skins = useStable(useMemo(() => (showSkins ? wallSkinPlanLines(model, wall.id) : null), [showSkins, model, wall.id]));
  const skinLines = useMemo(() => (skins ? skinPts(skins.lines) : []), [skins]);
  const skinCoreLines = useMemo(() => (skins ? skinPts(skins.coreLines) : []), [skins]);

  // Interactive walls claim the press so a click commits the hover pick (rather
  // than starting a marquee); dimmed walls are inert.
  const handlers = dimmed
    ? {}
    : {
        onPointerDown: (e: ThreeEvent<PointerEvent>) => e.stopPropagation(),
        onClick: (e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
        },
        // Right-click selects the walls joined end to end with this one (the
        // chain or room it was drawn with; v77 stores each run as a wall).
        onContextMenu: (e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          e.nativeEvent.preventDefault();
          selectConnectedWalls(wall.id);
        },
      };

  return (
    <>
      {fill && (
        <mesh geometry={fill} position={[0, 0, ZFILL]} renderOrder={-1} frustumCulled={false} visible={fillOpacity > 0} {...handlers}>
          <meshBasicMaterial color={fillColor} transparent opacity={fillOpacity} depthWrite={false} />
        </mesh>
      )}
      {outline.length >= 2 && !restQuiet && (
        <BatchLine points={outline} segments color={lineColor} {...weightProps} />
      )}
      {skins && skins.lines.length > 0 && <BatchLine points={skinLines} segments color={lineColor} lineWidth={1} />}
      {skins && skins.coreLines.length > 0 && <BatchLine points={skinCoreLines} segments color={lineColor} lineWidth={1.5} />}
      {!dimmed && baseline.length >= 2 && (!planCut || selected) && (
        <BatchLine points={baseline} color={COLORS.reference} lineWidth={1} dashed dashSize={150} gapSize={100} />
      )}
      {/* v66 openings: jambs + door swing / window glazing symbology. */}
      {openings.map((o) => (
        <OpeningSymbol key={o.id} opening={o} color={lineColor} interactive={!dimmed} />
      ))}
      {/* Per-run highlight: shows the Tab-picked / palette-active baseline run on
          the body, even before the wall is selected. */}
      {!dimmed &&
        wall.baseline.slice(0, -1).map((_, i) => (
          <BaselineRun
            key={`run-${i}`}
            wallId={wall.id}
            segIndex={i}
            a={[wall.baseline[i][0], wall.baseline[i][1]]}
            b={[wall.baseline[i + 1][0], wall.baseline[i + 1][1]]}
          />
        ))}
      {/* Selected wall: baseline nodes become editable handles (move / add / delete). */}
      {selected &&
        wall.baseline.map((p, index) => (
          <BaselineHandle key={index} wallId={wall.id} index={index} p={[p[0], p[1]]} />
        ))}
    </>
  );
};

export const Walls2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);

  const walls = Object.values(model.walls);
  // Walls are interactive only at top level (no group/terrain context open) and,
  // there, only on the active storey — mirroring the face plan filter.
  const topLevel = activeGroupId === null && activeTerrainId === null && !revealHidden;
  // Renovation filter: top-level context only (suspended in open contexts, D3).
  // Must run before the early return below — a hook can't be skipped on some
  // renders (e.g. while `model.walls` is still empty) and called on others,
  // or React throws "rendered more hooks than during the previous render".
  const reno = useRenoContext(!topLevel);
  if (walls.length === 0) return null;

  const levelIndex = buildLevelIndex(model);

  return (
    // Stage 15: the walls' display lines are members of one set of plan chunks.
    <PlanBatch2D name="walls">
      {walls.map((w) => {
        if (isLayerHidden(w.layerId, hiddenLayerIds)) return null; // hidden layer
        if (topLevel && !isShownOnLevel(w, activeLevelId, levelIndex)) return null;
        if (isRenoHidden(w, reno)) return null; // hidden by the renovation filter
        return <WallView key={w.id} wall={w} role={topLevel ? 'active' : 'dimmed'} reno={reno} />;
      })}
      {topLevel && <HoveredWallNode />}
    </PlanBatch2D>
  );
};
