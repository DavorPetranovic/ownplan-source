/**
 * A stair plan symbol as SVG, in paper mm. Each stroke is resolved with the
 * resolver the plan uses (`resolveStairStroke`): stroke width is the pen's
 * plotted weight, dashes come from `paperDashArray`, so the picture is the
 * plotted result, magnified by however large the SVG is laid out.
 */
import {
  lineCap,
  paperDashArray,
  resolveStairStroke,
  type SceneModel,
  type StairSymbol,
  type StairSymbolRole,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import type { PlanBounds } from './stairStylePreview';

/** Paper margin around the symbol (mm). */
const MARGIN_MM = 3;

const boundsOf = (symbol: StairSymbol): PlanBounds => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = ([x, y]: Vec2): void => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const s of symbol.strokes) for (const [a, b] of s.segments) (add(a), add(b));
  for (const f of symbol.fills) f.ring.forEach(add);
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : [0, 0, 1, 1];
};

/** Paper size (mm) of the tile that frames `bounds` at `planScale`. */
export const stairSymbolPaperSize = (bounds: PlanBounds, planScale: number): { w: number; h: number } => ({
  w: (bounds[2] - bounds[0]) / planScale + 2 * MARGIN_MM,
  h: (bounds[3] - bounds[1]) / planScale + 2 * MARGIN_MM,
});

const num = (n: number): string => String(Number(n.toFixed(3)));

export const StairSymbolSvg = ({
  symbol,
  model,
  planScale,
  highlight,
  bounds,
}: {
  symbol: StairSymbol;
  model: SceneModel;
  planScale: number;
  /** Roles drawn in the accent colour. */
  highlight?: StairSymbolRole[];
  /** Model-mm extent to frame; default = the symbol's own extent. */
  bounds?: PlanBounds;
}) => {
  const b = bounds ?? boundsOf(symbol);
  const { w, h } = stairSymbolPaperSize(b, planScale);
  // Model mm to paper mm, y up to y down.
  const px = (p: Vec2): string => `${num((p[0] - b[0]) / planScale + MARGIN_MM)} ${num((b[3] - p[1]) / planScale + MARGIN_MM)}`;
  const lit = (role: StairSymbolRole): boolean => !!highlight && highlight.includes(role);
  return (
    <svg className="stair-symbol-svg" viewBox={`0 0 ${num(w)} ${num(h)}`} preserveAspectRatio="xMidYMid meet">
      {symbol.strokes.map((s, i) => {
        const a = resolveStairStroke(model, s.line);
        if (a.hidden) return null;
        const dash = s.role === 'head' ? null : paperDashArray(a.lineType, planScale);
        return (
          <path
            key={`s${i}`}
            data-role={s.role}
            className={lit(s.role) ? 'stair-symbol-lit' : undefined}
            d={s.segments.map(([p, q]) => `M${px(p)}L${px(q)}`).join('')}
            fill="none"
            stroke={a.color}
            strokeWidth={a.weight}
            strokeLinecap={s.role === 'head' ? 'butt' : lineCap(a.lineType)}
            strokeDasharray={dash ? dash.join(' ') : undefined}
          />
        );
      })}
      {symbol.fills.map((f, i) => {
        const a = resolveStairStroke(model, f.line);
        if (a.hidden) return null;
        return (
          <path
            key={`f${i}`}
            data-role={f.role}
            data-fill=""
            className={lit(f.role) ? 'stair-symbol-lit-fill' : undefined}
            d={`M${f.ring.map(px).join('L')}Z`}
            fill={a.color}
            stroke="none"
          />
        );
      })}
    </svg>
  );
};
