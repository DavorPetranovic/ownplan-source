/**
 * Draws imported DXF references (and vector PDF pages, v109) as underlays
 * beneath the model, so the user can trace or coordinate against them.
 * Polylines are grouped by DXF layer so each layer renders with its own pen
 * colour. Text labels (TEXT / MTEXT, PDF text) draw as one batched text mesh
 * per underlay (TextBatch2D), baseline on the insertion point as the sheet
 * exports print it. A PDF page's fills draw as one mesh under the lines, and its
 * pen widths follow View > True Line Weight (geometry in underlayFills.ts).
 * Hidden DXF layers are filtered out. A vector PDF page whose
 * bytes are not on this device draws the picture saved with it.
 *
 * Bytes live out-of-band in IndexedDB; `ensure()` lazily loads + parses them on
 * mount (a freshly picked file is already primed by the panel). Only `dxf`
 * references render here; other kinds remain metadata-only.
 */

import { useEffect, useLayoutEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { LineMaterial, LineSegments2, LineSegmentsGeometry } from 'three-stdlib';
import { BatchText, TextBatch2D } from './TextBatch2D';
import {
  type Reference,
  clipPolylineToRegion,
  drawsAsVector,
  pdfFallbackImage,
  pdfPicturesImage,
  pointInRegion,
  referenceBytesKey,
} from '@core/index';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { ImageUnderlay } from './Images2D';
import type { PreparedDxf } from '@state/dxf/prepareDxf';
import { COLORS } from '../edgeStyle';
import { usePreselectedReferenceLine } from './usePreselect';
import { useUnderlayPlacement } from './underlayPlacement';
import { UnderlayHighlights2D } from './UnderlayHighlight2D';
import { useDisplayPrefs } from '@state/displayPrefs';
import { usePlanZoom } from './usePlanZoom';
import { MIN_TRUE_WEIGHT_PX } from './BatchedEdges';
import {
  UNDERLAY_BLEND,
  UNDERLAY_FILL_RENDER_ORDER,
  UNDERLAY_LINE_RENDER_ORDER,
  UNDERLAY_PICTURES_RENDER_ORDER,
  applyUnderlayBlend,
  buildUnderlayFillArrays,
  buildUnderlayLineArrays,
  resolveUnderlayColor,
  type UnderlayWideBucket,
} from './underlayFills';

const Z = -0.8; // behind faces (z=-0.5) and edges (z=0), above the marquee back-plane (z=-1)
const DEG2RAD = Math.PI / 180;
const EMPTY_STRINGS: string[] = []; // stable reference — avoids Zustand selector churn
const EMPTY_BUCKETS: UnderlayWideBucket[] = [];
// DXF text height (group 40) is the capital-letter height, but troika `fontSize`
// is the full em size — capitals are only ~0.71 of it. Divide so caps render at
// the DXF height instead of ~71% of it (which reads as "too small" vs the CAD).
const DXF_TEXT_CAP_RATIO = 0.71;

/** Resolve the render colour for a polyline/fill/text entry: entity colour, layer colour, underlay ink (a PDF draws 0 black). */
const resolveRenderColor = (prepared: PreparedDxf, layer: string, entityColor: number | null): string =>
  resolveUnderlayColor(prepared, layer, entityColor);

/** A plain THREE geometry over segment pairs (shares the array, no copy). */
const segmentGeometry = (positions: Float32Array): THREE.BufferGeometry => {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geom;
};

/** A new LineMaterial for one width bucket; its uniforms are set every render. */
const makeWideMaterial = (vertexColors: boolean): LineMaterial => {
  const m = new LineMaterial();
  m.vertexColors = vertexColors;
  // Opaque list, still blended (UNDERLAY_BLEND): draws before the model's line work.
  applyUnderlayBlend(m);
  m.dashed = false;
  return m;
};

/**
 * Pen-weighted lines in True Line Weight mode: one LineSegments2 per width
 * bucket. Width in px = pen (drawing units) x placement scale x plan zoom, floored
 * at MIN_TRUE_WEIGHT_PX. Zoom, opacity, colour and canvas size only touch uniforms.
 */
const WideUnderlayLines = ({
  buckets,
  scale,
  opacity,
  colorOverride,
}: {
  buckets: UnderlayWideBucket[];
  scale: number;
  opacity: number;
  colorOverride?: string;
}) => {
  const size = useThree((s) => s.size);
  const zoom = usePlanZoom((s) => s.zoom);
  const vertexColors = !colorOverride;
  const lines = useMemo(
    () =>
      buckets.map((b) => {
        const geom = new LineSegmentsGeometry();
        geom.setPositions(b.positions);
        geom.setColors(b.colors);
        const line = new LineSegments2(geom, makeWideMaterial(vertexColors));
        line.renderOrder = UNDERLAY_LINE_RENDER_ORDER;
        line.frustumCulled = false;
        return { width: b.width, line };
      }),
    [buckets, vertexColors],
  );
  useEffect(
    () => () =>
      lines.forEach(({ line }) => {
        line.geometry.dispose();
        line.material.dispose();
      }),
    [lines],
  );
  useLayoutEffect(() => {
    for (const { width, line } of lines) {
      const m = line.material;
      m.resolution.set(size.width, size.height);
      m.linewidth = Math.max(MIN_TRUE_WEIGHT_PX, width * scale * zoom);
      m.opacity = opacity;
      if (colorOverride) m.color.set(colorOverride);
      else m.color.set('#ffffff');
    }
  }, [lines, size.width, size.height, scale, zoom, opacity, colorOverride]);
  return (
    <>
      {lines.map(({ width, line }) => (
        <primitive key={width} object={line} />
      ))}
    </>
  );
};

/**
 * Renders one DXF reference as a placed underlay. Reused in two modes:
 *  - standalone (default): the active Space's own underlay — per-layer pen colours,
 *    hover highlight, and live rotate-tool preview.
 *  - trace (`colorOverride` + `interactive={false}`): the *same* drawing shown as a
 *    trace reference from inside another Space, forced to one colour and inert. All
 *    placement / rotation / scale / crop / hidden-layer transforms reproduce because
 *    they're read from the reference + global DXF store exactly as in standalone.
 */
export const DxfUnderlay = ({
  reference,
  colorOverride,
  z = Z,
  interactive = true,
  dim = false,
}: {
  reference: Reference;
  colorOverride?: string;
  z?: number;
  interactive?: boolean;
  /** Fade the underlay while a group/terrain context is open (it is not part
   *  of the active context, so it grays out like every other outside element). */
  dim?: boolean;
}) => {
  const entry = useDxfDrawings((s) => s.entries[reference.id]);
  const ensure = useDxfDrawings((s) => s.ensure);
  const hiddenLayers = useDxfDrawings((s) => s.hiddenDxfLayers[reference.id] ?? EMPTY_STRINGS);
  // A running Move / Rotate of this underlay previews here (render time only).
  // Only the interactive (active-Space) instance previews; a trace underlay is inert.
  const p = useUnderlayPlacement(reference, interactive);

  const bytesKey = referenceBytesKey(reference);
  useEffect(() => {
    ensure(reference.id, reference.page, bytesKey);
  }, [reference.id, reference.page, bytesKey, ensure]);

  const prepared = entry?.status === 'ready' ? entry.prepared : undefined;
  const hiddenSet = useMemo(() => new Set(hiddenLayers), [hiddenLayers]);
  // Optional crop/mask (local coords): only geometry inside it is rendered.
  const clip = reference.clip;

  // The hovered DXF polyline (if this reference owns the active hover candidate),
  // drawn as extra highlighted line work over the merged underlay. Clipped to the
  // crop too, so a hover never redraws cropped-away geometry. The underlay's own
  // boundary and body highlight are UnderlayHighlight2D's.
  const highlightIndex = usePreselectedReferenceLine(reference.id);
  const highlightPoly =
    interactive && highlightIndex !== null && prepared
      ? prepared.polylines[highlightIndex]
      : undefined;
  const highlightChains = useMemo(() => {
    if (!highlightPoly || highlightPoly.length < 2) return [];
    return clip ? clipPolylineToRegion(highlightPoly, clip) : [highlightPoly];
  }, [highlightPoly, clip]);

  // Line work, built once per drawing / hidden set / crop. A fill's outline never
  // draws. The Thin / True Line Weight switch only picks which arrays are wrapped.
  const lineArrays = useMemo(
    () =>
      prepared
        ? buildUnderlayLineArrays(prepared, hiddenSet, clip, (layer, color) => resolveRenderColor(prepared, layer, color))
        : null,
    [prepared, hiddenSet, clip],
  );
  const thinWeights = useDisplayPrefs((s) => s.lineWeightMode) === 'thin';
  // 1px lines per layer: the plain polylines always, the pen-weighted ones in Thin mode.
  const layerGeometries = useMemo(() => {
    const out: Array<{ key: string; color: string; geom: THREE.BufferGeometry }> = [];
    for (const l of lineArrays?.layers ?? []) {
      if (l.plain.length > 0) out.push({ key: l.layer, color: l.color, geom: segmentGeometry(l.plain) });
      if (thinWeights && l.weighted.length > 0) out.push({ key: `${l.layer}\u0000w`, color: l.color, geom: segmentGeometry(l.weighted) });
    }
    return out;
  }, [lineArrays, thinWeights]);
  useEffect(() => () => layerGeometries.forEach(({ geom }) => geom.dispose()), [layerGeometries]);
  const wideBuckets = !thinWeights && lineArrays ? lineArrays.wide : EMPTY_BUCKETS;

  // Fills, one mesh in paint order, under the line work.
  const fillGeometry = useMemo(() => {
    if (!prepared) return null;
    const a = buildUnderlayFillArrays(prepared, hiddenSet, clip, (layer, color) => resolveRenderColor(prepared, layer, color));
    if (!a) return null;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(a.positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(a.colors, 4));
    geom.setIndex(new THREE.BufferAttribute(a.index, 1));
    return geom;
  }, [prepared, hiddenSet, clip]);
  useEffect(() => () => fillGeometry?.dispose(), [fillGeometry]);

  const visibleTexts = useMemo(
    () =>
      (prepared?.textLabels ?? [])
        .filter((t) => !hiddenSet.has(t.layer))
        .filter((t) => !clip || pointInRegion([t.x, t.y], clip)),
    [prepared, hiddenSet, clip],
  );

  // A vector PDF page whose bytes are not on this device: the picture saved with it.
  const fallback = entry?.status === 'error' ? pdfFallbackImage(reference) : null;
  if (fallback) return <ImageUnderlay reference={fallback} dim={dim} />;
  // A PDF page's pictures (an aerial photo, logos) under its fills and lines. Not
  // in trace (one colour); hidden layers leave them alone; the crop cuts them.
  const pictures = !colorOverride && prepared?.pictures ? pdfPicturesImage(reference, prepared.pictures) : null;
  if (layerGeometries.length === 0 && wideBuckets.length === 0 && !fillGeometry && visibleTexts.length === 0 && !pictures) return null;
  const opacity = dim ? 0.18 : 0.9;
  // Traced (one colour): fills only tint, so the traced line work stays readable.
  const fillOpacity = colorOverride ? opacity * 0.25 : opacity;

  return (
    <>
      {pictures && (
        // Its own placed group, from the page's placement: it keeps the page's id, so
        // ImageUnderlay previews the same running Move / Rotate as the group below.
        <ImageUnderlay reference={pictures} dim={dim} z={z - 0.015} renderOrder={UNDERLAY_PICTURES_RENDER_ORDER} opacity={0.9} />
      )}
    <group position={[p.x, p.y, z]} rotation={[0, 0, p.rotation * DEG2RAD]} scale={[p.scale, p.scale, 1]}>
      {fillGeometry && (
        // Opaque list, still blended (UNDERLAY_BLEND); renderOrder -2.3 puts it after image
        // and trace references (-3), before plan shadows (-2.2) and the underlay's lines (-2),
        // and before all model content (opaque at -1 / 0, or transparent).
        <mesh geometry={fillGeometry} renderOrder={UNDERLAY_FILL_RENDER_ORDER} frustumCulled={false} position={[0, 0, -0.01]}>
          <meshBasicMaterial
            key={colorOverride ? 'trace' : 'ink'}
            vertexColors={!colorOverride}
            color={colorOverride ?? '#ffffff'}
            opacity={fillOpacity}
            {...UNDERLAY_BLEND}
          />
        </mesh>
      )}
      {layerGeometries.map(({ key, color, geom }) => (
        <lineSegments key={key} geometry={geom} renderOrder={UNDERLAY_LINE_RENDER_ORDER} frustumCulled={false}>
          <lineBasicMaterial color={colorOverride ?? color} opacity={opacity} {...UNDERLAY_BLEND} />
        </lineSegments>
      ))}
      {wideBuckets.length > 0 && (
        <WideUnderlayLines buckets={wideBuckets} scale={p.scale} opacity={opacity} colorOverride={colorOverride} />
      )}
      {highlightChains.map((chain, i) => (
        <Line
          key={i}
          points={chain.map(([x, y]) => [x, y, 0.02] as [number, number, number])}
          color={COLORS.preselect}
          lineWidth={3}
          renderOrder={-1}
          frustumCulled={false}
        />
      ))}
      {prepared && visibleTexts.length > 0 && (
        <TextBatch2D>
          {visibleTexts.map((t, i) => (
            <BatchText
              key={i}
              position={[t.x, t.y, 0.01]}
              rotation={[0, 0, t.rotation * DEG2RAD]}
              fontSize={t.height / DXF_TEXT_CAP_RATIO}
              color={colorOverride ?? resolveRenderColor(prepared, t.layer, t.color)}
              anchorX={t.anchorX}
              // The insertion point is the baseline (TEXT, MTEXT bottom, PDF text), as the sheet exports print it.
              anchorY={t.anchorY === 'bottom' ? 'bottom-baseline' : t.anchorY}
              textAlign={t.anchorX}
              maxWidth={t.width && t.width > 0 ? t.width : undefined}
              fillOpacity={dim ? 0.18 : 0.9}
            >
              {t.text}
            </BatchText>
          ))}
        </TextBatch2D>
      )}
    </group>
    </>
  );
};

export const References2D = () => {
  const references = useStore((s) => s.model.references);
  // While a group/terrain context is open the underlay is outside the active
  // context, so it fades with the rest of the model (dev-note: terrain edit
  // mode "gray out the rest" - one shared rule for both context kinds).
  const inContext = useStore((s) => s.activeGroupId !== null || s.activeTerrainId !== null);
  // The Navigator eye hides an underlay until another item opens (UI-97).
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  return (
    <>
      {Object.values(references)
        .filter((r) => drawsAsVector(r) && !hiddenElementIds[r.id])
        .map((r) => (
          <DxfUnderlay key={r.id} reference={r} dim={inContext} />
        ))}
      {Object.values(references)
        .filter((r) => r.kind === 'image' && r.image && !hiddenElementIds[r.id])
        .map((r) => (
          <ImageUnderlay key={r.id} reference={r} dim={inContext} />
        ))}
      {/* The picked underlay's body tint, boundary edge and corner (a small separate layer). */}
      {!inContext && <UnderlayHighlights2D />}
    </>
  );
};
