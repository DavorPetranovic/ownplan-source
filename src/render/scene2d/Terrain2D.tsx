/**
 * Terrain (site mesh) display for the 2D plan, rendered **per editing context**
 * like groups:
 *
 * - **unit** (top level): the terrain is one pickable object — a faint earthy
 *   fill + outline. Click selects it (palette), double-click **enters** it. Its
 *   internals are not drawn, so top-level hover stays cheap.
 * - **active** (entered, `activeTerrainId`): the boundary is a non-interactive
 *   backdrop; its boundary vertices, contours, and spot heights render as
 *   editable, labelled handles. Empty-space clicks fall through to the marquee
 *   back-plane (which exits the context).
 * - **dimmed**: another context is open → faint + inert.
 *
 * Pre-highlight uses the primitive `usePreselected*` hooks, so a handle
 * re-renders only when its own highlight flips — not on every pointer move.
 */

import { Suspense, useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import { Text as DreiText } from './SdfText';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { type Terrain, type TerrainContour, type TerrainPoint, type TerrainRegion, type RenoContext, modelDashPattern, dashSegmentsAlong, resolveTerrainAppearance, isRenoHidden, renoStyle, statusOf, isShownOnLevel, buildLevelIndex } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useDisplayPrefs } from '@state/displayPrefs';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { useStable } from '../useStable';
import { StableLine } from './PlanBatch2D';
import { trueWeightLine } from './BatchedEdges';
import { usePlanZoom } from './usePlanZoom';
import { useOverlayScale } from './useOverlayScale';
import { SiteSetbacks2D } from './SiteSetbacks2D';
import {
  usePreselectedBoundaryEdge,
  usePreselectedTerrain,
  usePreselectedBoundaryPoint,
  usePreselectedContour,
  usePreselectedContourVertex,
  usePreselectedSpot,
  usePreselectedRegion,
} from './usePreselect';

const ZFILL = -0.7; // terrain surface fill: behind the model faces + marquee plane front
const ZREGION = -0.6; // material-region fill: just in front of the terrain surface fill
const ZLINE = 0.05; // boundary / contour lines + spot markers: just above the grid
const SPOT_PX = 11; // size of a spot-height marker (screen px)
const BPT_PX = 9; // size of a boundary-vertex marker (screen px)
const CPT_PX = 8; // size of a contour-vertex marker (screen px)
const LABEL = 260; // elevation label text height (mm)

type Pt = [number, number];
type Role = 'unit' | 'active' | 'dimmed';

/**
 * An in-scene elevation label. Uses `drei/Text` (WebGL, projected with the
 * camera) rather than `Html` — so it tracks its point across pan/zoom and is
 * never clipped by the DOM overlay. A light halo keeps it legible over geometry.
 * `Suspense` covers the async default-font load (mirrors the DXF text labels).
 */
const ElevationLabel = ({
  at,
  text,
  align = 'left',
}: {
  at: [number, number, number];
  text: string;
  align?: 'left' | 'center';
}) => (
  <Suspense fallback={null}>
    <DreiText
      position={at}
      fontSize={LABEL}
      color={COLORS.hovered}
      anchorX={align}
      anchorY="middle"
      outlineWidth={LABEL * 0.08}
      outlineColor={COLORS.background}
    >
      {text}
    </DreiText>
  </Suspense>
);

const boundaryFill = (ring: Pt[], holes: Pt[][] = []): THREE.ShapeGeometry | null => {
  if (ring.length < 3) return null;
  const shape = new THREE.Shape();
  shape.moveTo(ring[0][0], ring[0][1]);
  for (let i = 1; i < ring.length; i++) shape.lineTo(ring[i][0], ring[i][1]);
  shape.closePath();
  // Mesh voids: excluded from the fill, so a hole is empty (and un-clickable).
  for (const h of holes) {
    if (h.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(h[0][0], h[0][1]);
    for (let i = 1; i < h.length; i++) path.lineTo(h[i][0], h[i][1]);
    path.closePath();
    shape.holes.push(path);
  }
  return new THREE.ShapeGeometry(shape);
};

/** Shared "commit the current hover pick" click handler for terrain handles. */
const useCommitClick = () => {
  const commitPick = useStore((s) => s.commitPick);
  return {
    onPointerDown: (e: ThreeEvent<PointerEvent>) => e.stopPropagation(),
    onClick: (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation();
      commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
    },
  };
};

/** One boundary vertex: square handle + elevation label (entered terrain only). */
const BoundaryMarker = ({ terrainId, index, p }: { terrainId: string; index: number; p: [number, number, number] }) => {
  const sel = useStore(
    (s) => s.palette?.target.kind === 'boundaryPoint' && s.palette.target.terrainId === terrainId && s.palette.target.index === index,
  );
  const pre = usePreselectedBoundaryPoint(terrainId, index);
  const color = sel ? COLORS.selected : pre ? COLORS.preselect : COLORS.terrain;
  const handlers = useCommitClick();
  const { px } = useOverlayScale();
  const s = px(BPT_PX);
  return (
    <group>
      <mesh position={[p[0], p[1], ZLINE]} {...handlers}>
        <planeGeometry args={[s, s]} />
        <meshBasicMaterial color={color} />
      </mesh>
      <ElevationLabel at={[p[0] + s, p[1] + s, ZLINE]} text={`${Math.round(p[2])}`} />
    </group>
  );
};

/** One vertex handle of a contour: small square, selectable (Move / Delete). */
const ContourVertexHandle = ({
  terrainId,
  contourId,
  index,
  p,
}: {
  terrainId: string;
  contourId: string;
  index: number;
  p: [number, number, number];
}) => {
  const sel = useStore(
    (s) =>
      s.palette?.target.kind === 'contourVertex' &&
      s.palette.target.contourId === contourId &&
      s.palette.target.index === index,
  );
  const pre = usePreselectedContourVertex(terrainId, contourId, index);
  const color = sel ? COLORS.selected : pre ? COLORS.preselect : COLORS.contour;
  const handlers = useCommitClick();
  const { px } = useOverlayScale();
  const s = px(CPT_PX);
  // No per-vertex label: a contour is iso-elevation, so one label per contour
  // (on the line, below) is enough — every vertex would just repeat it.
  return (
    <mesh position={[p[0], p[1], ZLINE]} {...handlers}>
      <planeGeometry args={[s, s]} />
      <meshBasicMaterial color={color} />
    </mesh>
  );
};

/** One contour polyline + elevation label + selectable vertex handles (entered terrain only). */
const ContourLine = ({ terrainId, contour }: { terrainId: string; contour: TerrainContour }) => {
  const sel = useStore((s) => s.palette?.target.kind === 'contour' && s.palette.target.id === contour.id);
  const pre = usePreselectedContour(terrainId, contour.id);
  const pts: [number, number, number][] = contour.points.map((p) => [p[0], p[1], ZLINE]);
  const line = contour.closed && pts.length >= 2 ? [...pts, pts[0]] : pts;
  if (line.length < 2) return null;
  const color = sel ? COLORS.selected : pre ? COLORS.preselect : COLORS.contour;
  const z = contour.points[0]?.[2] ?? 0;
  const mid = contour.points[Math.floor(contour.points.length / 2)] ?? contour.points[0];
  return (
    <group>
      <Line points={line} color={color} lineWidth={sel ? 2.5 : 1.5} />
      {contour.points.map((p, index) => (
        <ContourVertexHandle key={index} terrainId={terrainId} contourId={contour.id} index={index} p={p} />
      ))}
      {mid && <ElevationLabel at={[mid[0], mid[1], ZLINE]} text={`${Math.round(z)}`} align="center" />}
    </group>
  );
};

/** One spot height: diamond handle + elevation label (entered terrain only). */
const SpotMarker = ({ terrainId, spot }: { terrainId: string; spot: TerrainPoint }) => {
  const sel = useStore((s) => s.palette?.target.kind === 'spot' && s.palette.target.id === spot.id);
  const pre = usePreselectedSpot(terrainId, spot.id);
  const [x, y, z] = spot.position;
  const color = sel ? COLORS.selected : pre ? COLORS.preselect : COLORS.contour;
  const handlers = useCommitClick();
  const { px } = useOverlayScale();
  const s = px(SPOT_PX);
  return (
    <group>
      <mesh position={[x, y, ZLINE]} rotation={[0, 0, Math.PI / 4]} {...handlers}>
        <planeGeometry args={[s, s]} />
        <meshBasicMaterial color={color} />
      </mesh>
      <ElevationLabel at={[x + s, y + s, ZLINE]} text={`${Math.round(z)}`} />
    </group>
  );
};

/**
 * One material region: a translucent fill in its material colour + a closed
 * outline. The fill is **inert** (no press claim) so empty-surface clicks still
 * exit the terrain; the outline is picked through the shared PickOverlay (a
 * `region` candidate), highlighted here when pre-/selected. Entered terrain only.
 */
const RegionShape = ({ terrainId, region }: { terrainId: string; region: TerrainRegion }) => {
  const sel = useStore(
    (s) => s.palette?.target.kind === 'region' && s.palette.target.id === region.id,
  );
  const pre = usePreselectedRegion(terrainId, region.id);
  const material = useStore((s) => s.model.materials[region.materialId]);

  const fill = useMemo(() => {
    if (region.outline.length < 3) return null;
    const shape = new THREE.Shape();
    shape.moveTo(region.outline[0][0], region.outline[0][1]);
    for (let i = 1; i < region.outline.length; i++) shape.lineTo(region.outline[i][0], region.outline[i][1]);
    shape.closePath();
    return new THREE.ShapeGeometry(shape);
  }, [region.outline]);
  useEffect(() => () => fill?.dispose(), [fill]);

  if (region.outline.length < 3) return null;
  const fillColor = material?.color ?? COLORS.region;
  const outlineColor = sel ? COLORS.selected : pre ? COLORS.preselect : COLORS.region;
  const ring: [number, number, number][] = [...region.outline, region.outline[0]].map((p) => [p[0], p[1], ZLINE]);

  return (
    <group>
      {fill && (
        <mesh geometry={fill} position={[0, 0, ZREGION]} renderOrder={-1} frustumCulled={false}>
          <meshBasicMaterial color={fillColor} transparent opacity={sel ? 0.5 : pre ? 0.42 : 0.34} depthWrite={false} />
        </mesh>
      )}
      <Line points={ring} color={outlineColor} lineWidth={sel ? 2.5 : 1.5} />
    </group>
  );
};

// Material-region outlines while the terrain is a CLOSED unit are no longer
// drawn here: since v30 a region's outline is a closed Profile of real edges,
// so the generic linework (Edges2D) renders it with resolved pens / line
// types, per-view hidden edges, and renovation recolour — exactly like other
// forms' outlines (dev note). The open terrain's regions still draw via the
// interactive RegionShape above (their edges are excluded from Edges2D).

const TerrainView = ({ terrain, role, reno = null }: { terrain: Terrain; role: Role; reno?: RenoContext | null }) => {
  const commitPick = useStore((s) => s.commitPick);
  const enterTerrain = useStore((s) => s.enterTerrain);
  const selected = useStore(
    (s) => s.selectedTerrainId === terrain.id || isMultiSelected(s.multiSelection, 'terrain', terrain.id),
  );
  const pre = usePreselectedTerrain(terrain.id);
  // Inside the open terrain the boundary itself is pickable (pen / line type /
  // vertex ops); hovering or targeting any of its segments tints the whole loop.
  const bndPre = usePreselectedBoundaryEdge(terrain.id);
  const bndSel = useStore(
    (s) => s.palette?.target.kind === 'boundaryEdge' && s.palette.target.terrainId === terrain.id,
  );
  // The terrain's boundary line type + pen (both optional). Stable store
  // references so they only recompute when the assignment changes.
  const lineType = useStore((s) => (terrain.lineTypeId ? s.model.lineTypes[terrain.lineTypeId] : undefined));
  const model = useStore((s) => s.model);
  // Resolved pen (colour + plotted weight), renovation folded in — the same
  // helper the SVG/PDF emitter uses, so the boundary matches print like a wall.
  const appearance = useMemo(() => resolveTerrainAppearance(model, terrain, reno), [model, terrain, reno]);
  const planScale = useDisplayPrefs((s) => s.planScale);
  // Dash lengths are paper-mm → model-mm by the drawing scale (P7-T25), matching
  // the pen weight and the SVG/PDF emitter's paperDashArray.
  const pattern = useMemo(() => (lineType ? modelDashPattern(lineType, planScale) : []), [lineType, planScale]);
  const lineWeightMode = useDisplayPrefs((s) => s.lineWeightMode);
  const zoom = usePlanZoom((s) => s.zoom);

  const fill = useMemo(
    () =>
      boundaryFill(
        terrain.boundary.map((p) => [p[0], p[1]]),
        (terrain.holes ?? []).map((h) => h.map((p) => [p[0], p[1]] as Pt)),
      ),
    [terrain.boundary, terrain.holes],
  );
  useEffect(() => () => fill?.dispose(), [fill]);

  const dimmed = role === 'dimmed';
  const activeCtx = role === 'active';

  // A renovation override tints the surface fill (selection emphasis still wins).
  const renoFill = renoStyle(statusOf(terrain), reno)?.fillColor;
  // No assigned fill → no resting shade (dev note: "terrain with no fill still
  // shows shaded"). The mesh stays mounted at opacity 0 because it is also the
  // unit's pick target; role feedback (active/selected/preselect) and a
  // renovation override fill still paint.
  const hasFill = Boolean(terrain.fillId);
  let fillColor: string = renoFill ?? COLORS.terrain;
  let fillOpacity = renoFill ? 0.3 : hasFill ? 0.14 : 0;
  if (dimmed) {
    fillColor = COLORS.gridMajor;
    fillOpacity = hasFill || renoFill ? 0.08 : 0;
  } else if (activeCtx) {
    fillOpacity = 0.1; // faint backdrop while editing internals
  } else if (selected) {
    fillColor = COLORS.selected;
    fillOpacity = 0.18;
  } else if (pre) {
    fillColor = COLORS.preselect;
    fillOpacity = 0.22;
  }

  // Only the top-level unit claims presses (select / enter). When entered, the
  // fill is inert so empty-space clicks reach the marquee plane and exit.
  const unitHandlers =
    role === 'unit'
      ? {
          onPointerDown: (e: ThreeEvent<PointerEvent>) => e.stopPropagation(),
          onClick: (e: ThreeEvent<MouseEvent>) => {
            e.stopPropagation();
            commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
          },
          onDoubleClick: (e: ThreeEvent<MouseEvent>) => {
            e.stopPropagation();
            enterTerrain(terrain.id);
          },
        }
      : {};

  const ring = terrain.boundary;
  // Stage 15: an equal outline keeps its array, so a commit that leaves the boundary alone keeps the line.
  const outline: [number, number, number][] = useStable(
    ring.length >= 2 ? [...ring, ring[0]].map((p) => [p[0], p[1], ZLINE] as [number, number, number]) : [],
  );
  // At rest the boundary draws in its assigned pen (colour + weight); roles
  // (active/selected/preselect) override the colour as before (P7-T24).
  // A dimmed terrain (another group/terrain context open) washes out entirely —
  // outline included (it kept its full authored pen colour, reading as if it
  // belonged to the open group — dev-note bug).
  const outlineColor = dimmed
    ? COLORS.gridMajor
    : activeCtx
    ? bndSel
      ? COLORS.selected
      : bndPre
        ? COLORS.preselect
        : COLORS.terrain
    : selected
      ? COLORS.selected
      : pre
        ? COLORS.preselect
        : appearance.color;
  // At rest the boundary draws at its pen's TRUE plotted weight, scaled by the
  // drawing scale exactly like edges/walls (so a 1:50 plan strokes it thinner, a
  // 1:200 thicker). Active / selected emphasis stays a constant screen-px width so
  // the role reads clearly; "Thin" mode flattens to a 1px hairline; a dimmed
  // (inert) context stays a faint fixed hairline.
  const weightProps =
    activeCtx || selected
      ? { lineWidth: 2.5 }
      : dimmed
        ? { lineWidth: 1.5 }
        : lineWeightMode === 'thin'
          ? { lineWidth: 1 }
          : trueWeightLine(appearance.weight, planScale, zoom);

  // Apply the boundary line type (except while dimmed, which stays a faint solid)
  // by tessellating each ring segment into its dash sub-segments (P7-T9).
  const dashOutline = useMemo<[number, number, number][]>(() => {
    if (dimmed || pattern.length < 2 || outline.length < 2) return [];
    const pts: [number, number, number][] = [];
    for (let i = 0; i + 1 < outline.length; i++) {
      const a = outline[i];
      const b = outline[i + 1];
      for (const [f, t] of dashSegmentsAlong([a[0], a[1]], [b[0], b[1]], pattern)) {
        pts.push([f[0], f[1], ZLINE], [t[0], t[1], ZLINE]);
      }
    }
    return pts;
  }, [dimmed, pattern, outline]);
  const dashed = dashOutline.length >= 2;

  return (
    <>
      {fill && (
        <mesh geometry={fill} position={[0, 0, ZFILL]} renderOrder={-2} frustumCulled={false} {...unitHandlers}>
          <meshBasicMaterial color={fillColor} transparent opacity={fillOpacity} depthWrite={false} />
        </mesh>
      )}
      {outline.length >= 2 && (
        <Line
          points={dashed ? dashOutline : outline}
          segments={dashed}
          color={outlineColor}
          {...weightProps}
          {...unitHandlers}
        />
      )}
      {/* Hole rims: drawn like the boundary (one outline style for the loop). */}
      {(terrain.holes ?? []).map((h, hi) =>
        h.length >= 2 ? (
          <StableLine
            key={`hole${hi}`}
            points={[...h, h[0]].map((p) => [p[0], p[1], ZLINE] as [number, number, number])}
            color={outlineColor}
            {...weightProps}
            {...unitHandlers}
          />
        ) : null,
      )}

      {/* Setback lines of the site's planning envelope (v93). */}
      {!dimmed && terrain.envelope?.edges && <SiteSetbacks2D terrain={terrain} />}

      {/* Internals (regions, boundary points, contours, spots) only when entered.
          A closed unit's region outlines render generically via Edges2D (real
          edges since v30 — pens / line types / per-view hiding, like other forms). */}
      {activeCtx && (
        <>
          {Object.values(terrain.regions).map((r) => (
            <RegionShape key={r.id} terrainId={terrain.id} region={r} />
          ))}
          {terrain.boundary.map((p, index) => (
            <BoundaryMarker key={`b${index}`} terrainId={terrain.id} index={index} p={p} />
          ))}
          {Object.values(terrain.contours).map((c) => (
            <ContourLine key={c.id} terrainId={terrain.id} contour={c} />
          ))}
          {Object.values(terrain.points).map((sp) => (
            <SpotMarker key={sp.id} terrainId={terrain.id} spot={sp} />
          ))}
        </>
      )}
    </>
  );
};

export const Terrain2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);

  const terrains = Object.values(model.terrains);

  // At top level only show terrains on the active storey (their home / all /
  // selective scope) — mirrors Faces2D/Walls2D and the pick filter, so a terrain
  // hidden on a storey is neither drawn nor pickable there. An open terrain or a
  // dimmed context (another group/terrain entered) bypasses the filter.
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden;
  // Renovation filter: top-level context only (suspended in open contexts, D3).
  // Must run before the length guard below — a hook can't be skipped on some
  // renders (e.g. while there are no terrains yet) and called on others, or
  // React throws "rendered more hooks than during the previous render".
  const reno = useRenoContext(!modelActive);
  if (terrains.length === 0) return null;

  const levelIndex = buildLevelIndex(model);

  return (
    <>
      {terrains.map((t) => {
        if (t.layerId && hiddenLayerIds[t.layerId]) return null;
        if (modelActive && !isShownOnLevel(t, activeLevelId, levelIndex)) return null;
        if (isRenoHidden(t, reno)) return null; // hidden by the renovation filter
        const role: Role = activeTerrainId === t.id ? 'active' : modelActive ? 'unit' : 'dimmed';
        return <TerrainView key={t.id} terrain={t} role={role} reno={reno} />;
      })}
    </>
  );
};
