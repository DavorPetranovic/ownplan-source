/**
 * Batched edge renderer (P1-T5 + P3-T4). Draws sets of edges as **one
 * `LineSegments2` per appearance bucket** (drei `<Line segments>`): edges are
 * grouped by their resolved pen (colour + weight + line type), so a view with a
 * handful of pen weights draws in a handful of calls — at **true plotted weight**
 * (shader quad-expansion, not the 1px `THREE.LineSegments` cap). This is the
 * WYSIWYG screen path and the shape the P4 sheet renderer + P8 SVG emitter reuse
 * (one `<g>` per pen bucket). Buckets memoize on `[edges, model, view]`.
 *
 * `BatchedDimmedEdges` is the de-emphasised variant for geometry outside the open
 * editing context (deliberately faint + single-colour, not WYSIWYG).
 */
import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import {
  type Edge,
  type SceneModel,
  type AppearanceView,
  type RenoContext,
  resolveAppearance,
  modelDashPattern,
  dashSegmentsAlongChain,
  tessellateEdgePoints,
} from '@core/index';
import { COLORS } from '../edgeStyle';
import { useStable } from '../useStable';

const Z = 0;

/** Map a plotted weight (mm) to an on-screen pixel width (true paper scale = P4). */
export const weightToPx = (weightMm: number): number => Math.max(1, weightMm * 10);

/**
 * Nominal model plot scale (1:100) used to show plotted pen weights + line-type
 * dashes on the scale-less model canvas. Mirrors `DEFAULT_PLOT_SCALE` for dashes.
 */
export const MODEL_PLOT_SCALE = 100;

/**
 * Minimum on-screen stroke (px) for a true-weight line. At true paper scale the
 * width shrinks with zoom (`paper-mm × scale × zoom`); zoomed far enough out a thin
 * pen falls below a pixel and the line vanishes. This hairline floor keeps every
 * line visible (a standard CAD "minimum line weight" — AutoCAD/Archicad do the same).
 */
export const MIN_TRUE_WEIGHT_PX = 1;

/**
 * drei `<Line>` props for the on-screen **true line weight** — the pen's plotted
 * weight (paper-mm) at true **paper size**, expressed as a stable screen-pixel
 * width (paper-mm × drawing scale × camera zoom) rather than a `worldUnits` line.
 * A 0.1 mm pen on a 1:100 plan is 0.1 × 100 = 10 mm in the model; at the current
 * zoom (px per model-mm) that lands as `10 × zoom` px. Same result as a world-
 * units line — it scales with zoom and reads identically inside or outside a
 * group — but in the pixel path, so it dodges LineMaterial's `worldUnits` artifact
 * (stroke width drifting with screen position as you pan). Pass the live plan
 * `zoom` (see `usePlanZoom`); it defaults to 1 (the world-unit-equivalent width).
 * Floored at {@link MIN_TRUE_WEIGHT_PX} so a thin pen never thins to nothing when
 * zoomed out.
 */
export const trueWeightLine = (
  weightMm: number,
  planScale: number = MODEL_PLOT_SCALE,
  zoom = 1,
): { lineWidth: number } => ({
  lineWidth: Math.max(MIN_TRUE_WEIGHT_PX, Math.max(weightMm, 0.05) * planScale * zoom),
});

interface Bucket {
  color: string;
  weight: number;
  /** Full line-type pattern (model-mm); `[]` = solid. */
  pattern: number[];
  points: [number, number, number][];
}

/**
 * One batched `<Line segments>` per resolved-appearance bucket (P3-T4). Dashed
 * line types are tessellated on the CPU into their real solid dash sub-segments
 * (`dashSegmentsAlong`) so multi-segment patterns (dash-dot, …) render at full
 * fidelity on screen — not the single-dash approximation drei `<Line>` allows.
 */
export const BatchedAppearanceEdges = ({
  edges,
  model,
  view = null,
  planScale = MODEL_PLOT_SCALE,
  reno = null,
  zoom,
  thin = false,
  colorOverride,
  renderOrder,
}: {
  edges: Edge[];
  model: SceneModel;
  view?: AppearanceView | null;
  /** Drawing scale used to make `paper` line-type dashes paper-true (P7-T25). */
  planScale?: number;
  /** Active renovation filter context (hides / recolours by status). */
  reno?: RenoContext | null;
  /** Live plan zoom: widths render via {@link trueWeightLine} (the on-screen
   *  WYSIWYG path, matching per-edge `ActiveEdge`). Omitted = legacy fixed px. */
  zoom?: number;
  /** "Thin" display mode: every bucket draws as a 1px hairline. */
  thin?: boolean;
  /** Force one colour for the whole set (a closed group's unit colour /
   *  renovation override) while keeping true per-edge weights + line types. */
  colorOverride?: string;
  /**
   * A display-order slot (v106): the lines draw transparent at this
   * renderOrder and write no depth, so three orders them with the other
   * stacked pieces. Absent = the plain opaque linework.
   */
  renderOrder?: number;
}) => {
  // Bucket geometry deliberately ignores zoom / thin / colour — those are
  // material-only, so pan, zoom, hover and selection never re-tessellate.
  const buckets = useMemo(() => {
    const map = new Map<string, Bucket>();
    for (const e of edges) {
      const a = resolveAppearance(model, e.id, view, reno);
      if (a.hidden) continue;
      const key = `${a.color}|${a.weight}|${a.lineType.id}`;
      let b = map.get(key);
      if (!b) {
        b = { color: a.color, weight: a.weight, pattern: modelDashPattern(a.lineType, planScale), points: [] };
        map.set(key, b);
      }
      // Arc edges tessellate into the same segment stream (dash phase runs
      // continuously along the chain), so curved linework batches identically.
      for (const [from, to] of dashSegmentsAlongChain(tessellateEdgePoints(e), b.pattern)) {
        b.points.push([from[0], from[1], Z], [to[0], to[1], Z]);
      }
    }
    return [...map.values()];
  }, [edges, model, view, planScale, reno]);

  const widthFor = (weightMm: number): number =>
    thin ? 1 : zoom != null ? trueWeightLine(weightMm, planScale, zoom).lineWidth : weightToPx(weightMm);

  // Every bucket draws solid now — the dash rhythm is baked into the geometry.
  return (
    <>
      {buckets.map((b, i) => (
        <BucketLine
          key={`${b.color}-${b.weight}-${i}`}
          points={b.points}
          color={colorOverride ?? b.color}
          lineWidth={widthFor(b.weight)}
          renderOrder={renderOrder}
        />
      ))}
    </>
  );
};

/** One pen bucket; an equal point list keeps its array, so a commit that leaves the bucket alone keeps its geometry (stage 15). */
const BucketLine = ({ points, color, lineWidth, renderOrder }: { points: [number, number, number][]; color: string; lineWidth: number; renderOrder?: number }) => {
  const stable = useStable(points);
  if (renderOrder !== undefined)
    return <Line points={stable} segments color={color} lineWidth={lineWidth} transparent depthWrite={false} renderOrder={renderOrder} />;
  return <Line points={stable} segments color={color} lineWidth={lineWidth} />;
};

export const BatchedDimmedEdges = ({ edges }: { edges: Edge[] }) => {
  const points = useMemo(() => {
    const pts: [number, number, number][] = [];
    for (const e of edges) {
      const chain = tessellateEdgePoints(e);
      for (let i = 0; i + 1 < chain.length; i++) {
        pts.push([chain[i][0], chain[i][1], Z]);
        pts.push([chain[i + 1][0], chain[i + 1][1], Z]);
      }
    }
    return pts;
  }, [edges]);

  if (points.length === 0) return null;
  return (
    <Line
      points={points}
      segments
      color={COLORS.gridMajor}
      lineWidth={1.5}
      transparent
      opacity={0.45}
    />
  );
};
