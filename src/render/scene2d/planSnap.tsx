/**
 * Shared cursor-snapping for the 2D plan's pointer-driven commands (draw,
 * measure). Resolves a raw world cursor to the nearest snap target — the project
 * origin (0,0), a DXF underlay end/mid/on-line point, and (opt-in) the model's
 * own vertices / edges — returned in the active editing frame, and renders the
 * matching indicators (origin diamond + snap glyph). Centralising it keeps every
 * plan tool snapping identically and looking the same.
 */

import { useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import { type Reference, type SnapEdge, drawsAsVector, type SnapVisibility, type AlignSnap, DEFAULT_PLACEMENT, contextEdgeIds, hiddenLayerEdgeIds, hiddenTextBoxEdgeIds, isGroupHidden, isRenoHidden, masterPageMidpoints, masterPageSnapEdges, renoHiddenProfileIds, snapAmong, snapPoint, terrainSnapCandidates, visibleWorldEdges, wallSnapCandidates, worldEdges } from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { dxfSnapAt, dxfSnapCandidates, type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { lazyOnce } from '../lazyOnce';
import { activeTraceModelOf } from '@state/workingCopy';
import { snapVisibilityOf } from '@state/snapVisibility';
import { useTileId } from '../tileContext';
import { useTextBoxFocus } from './useTextBoxFocus';
import { axisLockAnchorOf, lockToAxis } from '@state/axisLock';

type Pt = [number, number];

/** What this tile draws, read when a command snaps (`snapVisibilityOf`). */
export const useSnapVisibility = (): (() => SnapVisibility) => {
  const tileId = useTileId();
  return () => snapVisibilityOf(useStore.getState(), tileId);
};

/** Options for {@link usePlanSnap}. */
export interface PlanSnapOptions {
  /**
   * Also snap to the active context's own vertices (square glyph) and edges (✕
   * on-line), via the core `snapPoint`. Off by default so a caller can stay free
   * to place points anywhere; the draw + measure tools opt in. Inside a group
   * this snaps to that frame's own edges, so drawing in-group still snaps.
   */
  modelGeometry?: boolean;
  /**
   * Extra vertex snap targets already expressed in the **active frame** — e.g.
   * the in-progress draw's own placed points. The cursor snaps back onto them
   * (endpoint glyph), letting a polyline / polygon close precisely on an earlier
   * vertex (notably its first). Pass an empty array to disable.
   */
  activeVertices?: [number, number][];
}

/** Z of the snap indicators (above edges, with the other overlay previews). */
export const SNAP_Z = 0.3;

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * The open sheet template's page outline and margin rectangle as snap
 * candidates (world coordinates, each side split at its midpoint); empty when
 * the active Space is not a template. Fed to every 2D snap path beside the
 * trace-reference edges: `usePlanSnap`, `useReferenceSnapCandidates` (Move,
 * Push/Pull, Split) and the Rotate / Mirror point picks.
 */
export const usePageSnapEdges = (): SnapEdge[] => {
  const master = useStore((s) => s.spaces[s.activeSpaceId]?.master ?? null);
  return useMemo(() => masterPageSnapEdges(master), [master]);
};

/** The page and margin edge midpoints of the open template (shown with the midpoint glyph). */
const usePageMidpoints = (): Pt[] => {
  const master = useStore((s) => s.spaces[s.activeSpaceId]?.master ?? null);
  return useMemo(() => masterPageMidpoints(master) as Pt[], [master]);
};

export interface PlanSnap {
  /** Snap radius in world units (the screen-px setting ÷ camera zoom). */
  snapR: number;
  /** Camera zoom (world→px), exposed so callers can size screen-stable glyphs. */
  zoom: number;
  /** Project origin (0,0) in the active frame — always a snap target. */
  origin: Pt;
  /**
   * Resolve a raw world point to the nearest snap target, returned in the active
   * frame. Explicit points (origin, DXF/model vertices) beat on-line snaps (DXF /
   * model edges), which beat the free cursor. `snapped` is true when a target was
   * actually hit.
   */
  resolve: (world: Pt) => { active: Pt; kind: DxfSnapKind | null; snapped: boolean };
}

export const usePlanSnap = ({ modelGeometry = false, activeVertices = [] }: PlanSnapOptions = {}): PlanSnap => {
  const snapTolerance = useStore((s) => s.snapTolerance);
  const worldToActive = useStore((s) => s.worldToActive);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const model = useStore((s) => s.model);
  const references = model.references;
  const dxfEntries = useDxfDrawings((s) => s.entries);
  const hiddenDxfLayers = useDxfDrawings((s) => s.hiddenDxfLayers);
  // Active Space's enabled trace reference: its visible geometry is also a snap
  // source (shared origin → world coords, so it snaps directly against the cursor).
  const traceRefModel = useStore(activeTraceModelOf);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const pageEdges = usePageSnapEdges();
  const pageMids = usePageMidpoints();

  // Visible reference edges (world coords); rebuilt only when the model/visibility
  // changes, not per pointer move.
  const refCandidates = useMemo(
    () => (traceRefModel ? visibleWorldEdges(traceRefModel, hiddenLayerIds) : null),
    [traceRefModel, hiddenLayerIds],
  );

  // Active renovation filter: hidden elements are not drawn, so the cursor must
  // not lock onto them. Suspended inside an open group (D3 — everything renders
  // there, dimmed, so everything stays snappable).
  const reno = useRenoContext(activeGroupId !== null);
  const textBoxFocus = useTextBoxFocus();

  // Groups whose layer is currently off — excluded from snap candidates so the
  // cursor never locks onto geometry that isn't drawn (matches `isGroupHidden`,
  // the same rule the renderer uses). Groups the renovation filter hides are
  // excluded for the same reason. Rebuilt only when the model/visibility change.
  const hiddenGroupIds = useMemo(
    () =>
      Object.values(model.groups)
        .filter((g) => isGroupHidden(g, hiddenLayerIds) || isRenoHidden(g, reno))
        .map((g) => g.id),
    [model.groups, hiddenLayerIds, reno],
  );

  // Top-level snap candidates (world coords): ungrouped edges + walls + origin
  // (wallSnapCandidates), plus grouped geometry baked through each group's
  // transform (worldEdges — so you snap into components/groups) and terrain
  // boundaries / contours / spots / regions. Rebuilt only on model/visibility
  // change, not per pointer move. Hidden groups/terrains are dropped, as are
  // elements the renovation filter hides. Built on the first snap that needs
  // them, not at render: some twenty plan overlays call this hook and most never
  // snap, so building the list in each of them on every model change cost about
  // a quarter of a second per plan render on a large model.
  const topLevelCandidates = useMemo(
    () =>
      lazyOnce<SnapEdge[]>(() => {
        const renoHiddenProfiles = renoHiddenProfileIds(model, reno);
        // Layer-hidden owners (solids, polylines, filled regions, terrain regions)
        // drop their edges from snapping too — invisible geometry must never be a
        // snap target (the ghost-snap contract).
        const layerHiddenEdges = hiddenLayerEdgeIds(model, hiddenLayerIds);
        const unframed = hiddenTextBoxEdgeIds(model, textBoxFocus); // an unframed text box outline (v112) draws only in hand
        return [
          ...wallSnapCandidates(model, reno, hiddenLayerIds),
          ...worldEdges(model, hiddenGroupIds).filter(
            (we) =>
              !layerHiddenEdges.has(we.id) &&
              !unframed.has(we.id) &&
              !renoHiddenProfiles?.has(model.edges[we.id]?.profileId ?? ''),
          ),
          ...terrainSnapCandidates(model, hiddenLayerIds, reno),
        ];
      }),
    [model, hiddenGroupIds, hiddenLayerIds, reno, textBoxFocus],
  );

  const snapR = snapTolerance / zoom;
  const origin = worldToActive([0, 0]);

  /**
   * Best DXF snap (world) under the world cursor, or null. Top level only. Scans
   * both the active Space's underlays and any trace-referenced Space's underlays —
   * the latter through the same placement/hidden-layer path, so their transforms
   * snap exactly as they render (DXF prepared data + hidden layers are global by id).
   */
  const dxfSnap = (worldPt: Pt): { point: Pt; kind: DxfSnapKind } | null => {
    if (activeGroupId !== null || snapR <= 0) return null;
    type Best = { point: Pt; kind: DxfSnapKind; priority: number; d: number } | null;
    const scan = (refs: Reference[], best: Best): Best => {
      for (const ref of refs) {
        if (!drawsAsVector(ref)) continue;
        const entry = dxfEntries[ref.id];
        if (entry?.status !== 'ready' || !entry.prepared) continue;
        const hidden = new Set(hiddenDxfLayers[ref.id] ?? []);
        const snap = dxfSnapAt(entry.prepared, ref.placement ?? DEFAULT_PLACEMENT, worldPt, snapR, hidden);
        if (!snap) continue;
        const priority = snap.kind === 'line' ? 1 : 0; // endpoint/midpoint beat on-line
        const d = dist(snap.world as Pt, worldPt);
        if (!best || priority < best.priority || (priority === best.priority && d < best.d)) {
          best = { point: snap.world as Pt, kind: snap.kind, priority, d };
        }
      }
      return best;
    };
    let best = scan(Object.values(references), null);
    if (traceRefModel) best = scan(Object.values(traceRefModel.references), best);
    return best ? { point: best.point, kind: best.kind } : null;
  };

  const resolve = (world: Pt) => {
    const raw = worldToActive(world);
    let snapped = raw;
    let kind: DxfSnapKind | null = null;
    let bestPriority = Infinity;
    let bestDist = Infinity;
    const consider = (ptActive: Pt, k: DxfSnapKind | null, priority: number) => {
      const d = dist(raw, ptActive);
      if (d > snapR || priority > bestPriority || (priority === bestPriority && d >= bestDist)) return;
      bestPriority = priority;
      bestDist = d;
      snapped = ptActive;
      kind = k;
    };
    if (snapR > 0) consider(origin, null, 0); // origin is an explicit point (no glyph)
    const snap = dxfSnap(world);
    if (snap) consider(worldToActive(snap.point), snap.kind, snap.kind === 'line' ? 1 : 0);
    // Active-Space geometry: vertices snap like endpoints (square), on-edge like a
    // DXF on-line (✕). `raw` is already in the active frame, matching the candidates.
    // Opt-in for measure; also forced on whenever a trace reference is active, so
    // you snap to *both* spaces while tracing (the draw tool otherwise opts out).
    if ((modelGeometry || refCandidates) && snapR > 0) {
      if (activeGroupId === null) {
        // At top level, snap to ungrouped edges + walls + origin + grouped geometry
        // (baked to world) + terrain — all in world coords, prebuilt above.
        const ms = snapAmong(topLevelCandidates(), raw, snapR);
        if (ms) consider(ms.point as Pt, ms.kind === 'vertex' ? 'end' : 'line', ms.kind === 'vertex' ? 0 : 1);
      } else {
        // Inside a group, snap to two sources:
        //  1) the group's OWN edges, in its local frame (exact — `raw` is local).
        const own = snapPoint(model, raw, snapR, [], contextEdgeIds(model, activeGroupId));
        if (own) consider(own.point as Pt, own.kind === 'vertex' ? 'end' : 'line', own.kind === 'vertex' ? 0 : 1);
        //  2) everything OUTSIDE the group — top-level edges, other *visible*
        //     groups (baked to world), and walls — snapped against the raw WORLD
        //     cursor, then folded back into the active frame so in-group geometry
        //     can align to the building around it. `worldEdges` excludes this
        //     group's own edges and any group on a hidden layer (so snapping never
        //     locks onto geometry the renderer isn't drawing).
        const outside = snapAmong(
          [
            ...worldEdges(model, [activeGroupId, ...hiddenGroupIds]),
            ...wallSnapCandidates(model, null, hiddenLayerIds),
            ...terrainSnapCandidates(model, hiddenLayerIds),
          ],
          world,
          snapR,
        );
        if (outside)
          consider(
            worldToActive(outside.point as Pt),
            outside.kind === 'vertex' ? 'end' : 'line',
            outside.kind === 'vertex' ? 0 : 1,
          );
      }
    }
    // Trace-reference geometry (another Space, shared origin) is a snap source too.
    // Top level only, mirroring DXF snapping — the reference lives in world coords.
    if (refCandidates && activeGroupId === null && snapR > 0) {
      const rs = snapAmong(refCandidates, world, snapR);
      if (rs) consider(worldToActive(rs.point as Pt), rs.kind === 'vertex' ? 'end' : 'line', rs.kind === 'vertex' ? 0 : 1);
    }
    // A sheet template's page outline and margin: corners, edge midpoints and
    // any point on a side. Top level only, as the trace reference.
    if (pageEdges.length && activeGroupId === null && snapR > 0) {
      const ps = snapAmong(pageEdges, world, snapR);
      if (ps) {
        const p = ps.point as Pt;
        const k: DxfSnapKind = ps.kind !== 'vertex' ? 'line' : pageMids.some((m) => dist(m, p) < 1e-9) ? 'mid' : 'end';
        consider(worldToActive(p), k, k === 'line' ? 1 : 0);
      }
    }
    // The in-progress path's own vertices (already in the active frame): snap onto
    // them as endpoints so a polyline / polygon can close exactly on an earlier
    // point — chiefly its first, for a closed loop.
    if (snapR > 0) for (const v of activeVertices) consider(v, 'end', 0);
    // The arrow-key axis lock (state/axisLock.ts): hold the point to the locked
    // axis through the command's last point. A snap still sets the free axis.
    const st = useStore.getState();
    if (st.axisLock) {
      const locked = lockToAxis(snapped, axisLockAnchorOf(st), st.axisLock);
      if (locked !== snapped) return { active: locked, kind, snapped: true };
    }
    return { active: snapped, kind, snapped: snapped !== raw };
  };

  return { snapR, zoom, origin, resolve };
};

/**
 * Reference geometry (trace references + DXF underlays, and a sheet template's
 * page and margin) as snap candidates for the
 * Move command, returned in the **active frame** — so a dragged point can land on,
 * extend, or align with references just like model geometry. Top level only (where
 * references live); inside a group it returns nothing. Trace-reference edges (all of
 * them, world coords) are memoized; DXF segments are gathered **around the cursor**
 * via the spatial index (never the whole drawing), so the search stays local.
 * Returns a `gather(world)` closure the overlay calls per pointer move.
 */
export const useReferenceSnapCandidates = (): ((world: [number, number]) => SnapEdge[]) => {
  const snapTolerance = useStore((s) => s.snapTolerance);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const references = useStore((s) => s.model.references);
  const dxfEntries = useDxfDrawings((s) => s.entries);
  const hiddenDxfLayers = useDxfDrawings((s) => s.hiddenDxfLayers);
  const traceRefModel = useStore(activeTraceModelOf);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const snapR = snapTolerance / zoom;
  const pageEdges = usePageSnapEdges();

  // Trace-reference edges (world coords) aren't cursor-dependent — memoize them.
  const traceEdges = useMemo<SnapEdge[]>(
    () => (traceRefModel ? visibleWorldEdges(traceRefModel, hiddenLayerIds).map((e) => ({ start: e.start, end: e.end })) : []),
    [traceRefModel, hiddenLayerIds],
  );

  return (world) => {
    if (activeGroupId !== null || snapR <= 0) return []; // references live at top level
    const out: SnapEdge[] = [...traceEdges, ...pageEdges];
    const scanDxf = (refs: Reference[]) => {
      for (const ref of refs) {
        if (!drawsAsVector(ref)) continue;
        const entry = dxfEntries[ref.id];
        if (entry?.status !== 'ready' || !entry.prepared) continue;
        const hidden = new Set(hiddenDxfLayers[ref.id] ?? []);
        out.push(...dxfSnapCandidates(entry.prepared, ref.placement ?? DEFAULT_PLACEMENT, world, snapR, hidden));
      }
    };
    scanDxf(Object.values(references));
    if (traceRefModel) scanDxf(Object.values(traceRefModel.references));
    return out;
  };
};

/**
 * The shared snap indicator for the **transform tools** (move / push-pull / split):
 * renders the same `SnapMarker` glyph the free-point tools use (□ vertex, ✕ on
 * edge/alignment) at the lock point, plus any dashed alignment guides. Driven by the
 * `AlignSnap` the store stashed, so every tool's snap looks identical. Drawn inside
 * the overlay's `ActiveContextGroup` (the lock is in the active frame).
 */
export const SnapView = ({ snap, zoom }: { snap: AlignSnap | null | undefined; zoom: number }) => {
  if (!snap) return null;
  const kind: DxfSnapKind = snap.kind === 'vertex' ? 'end' : 'line';
  return (
    <>
      {snap.guides.map((g, i) => (
        <Line
          key={`guide-${i}`}
          points={[
            [g.from[0], g.from[1], SNAP_Z],
            [g.to[0], g.to[1], SNAP_Z],
          ]}
          color={COLORS.hovered}
          lineWidth={1}
          dashed
          dashSize={120}
          gapSize={80}
        />
      ))}
      <SnapMarker p={snap.point} kind={kind} zoom={zoom} />
    </>
  );
};

/** Snap glyph at the cursor: square = endpoint, triangle = midpoint, ✕ = on-line. */
export const SnapMarker = ({ p, kind, zoom }: { p: Pt; kind: DxfSnapKind; zoom: number }) => {
  const scale = useDisplayPrefs((s) => s.overlayScale);
  const z = SNAP_Z;
  const h = (9 * scale) / zoom; // half-size in world units (screen-stable, × user overlay scale)
  if (kind === 'line') {
    return (
      <>
        <Line points={[[p[0] - h, p[1] - h, z], [p[0] + h, p[1] + h, z]]} color={COLORS.selected} lineWidth={2} />
        <Line points={[[p[0] - h, p[1] + h, z], [p[0] + h, p[1] - h, z]]} color={COLORS.selected} lineWidth={2} />
      </>
    );
  }
  if (kind === 'mid') {
    return (
      <Line
        points={[[p[0], p[1] + h, z], [p[0] - h, p[1] - h, z], [p[0] + h, p[1] - h, z], [p[0], p[1] + h, z]]}
        color={COLORS.selected}
        lineWidth={2}
      />
    );
  }
  return (
    <Line
      points={[
        [p[0] - h, p[1] - h, z], [p[0] + h, p[1] - h, z],
        [p[0] + h, p[1] + h, z], [p[0] - h, p[1] + h, z], [p[0] - h, p[1] - h, z],
      ]}
      color={COLORS.selected}
      lineWidth={2}
    />
  );
};

/**
 * Project-origin (0,0) snap target: a faint diamond, brightened when the cursor
 * is locked onto it. `cursor`/`origin` are in the active frame.
 */
export const OriginMarker = ({ origin, cursor, zoom }: { origin: Pt; cursor: Pt | null; zoom: number }) => {
  const scale = useDisplayPrefs((s) => s.overlayScale);
  const atOrigin = !!cursor && dist(cursor, origin) < 1e-6;
  const oMark = (9 * scale) / zoom; // half-size in world units (screen-stable, × user overlay scale)
  const size = oMark * (atOrigin ? 1.8 : 1);
  return (
    <mesh position={[origin[0], origin[1], SNAP_Z]} rotation={[0, 0, Math.PI / 4]}>
      <planeGeometry args={[size, size]} />
      <meshBasicMaterial
        color={atOrigin ? COLORS.selected : COLORS.gridMajor}
        transparent
        opacity={atOrigin ? 1 : 0.5}
      />
    </mesh>
  );
};
