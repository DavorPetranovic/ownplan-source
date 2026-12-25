/**
 * Pure scene-composition accounting for the perf monitor — deliberately free of
 * any store / three / React import so it can be unit-tested without pulling in
 * the app's module-load side effects (the store seeds the example DXF into
 * IndexedDB on import, which doesn't exist under vitest).
 *
 * The numbers here are what explained the survey lag: how many DXF text meshes
 * (one troika `<Text>` each) and line segments are mounted, split by whether they
 * come from the active Space's own references or from a *trace underlay* pulling
 * another Space's DXF into this view — the reason "light" model space can lag as
 * much as the Space the DXF lives in.
 */

import { drawsAsVector } from '@core/geometry/placement';

/** Structural view of the store state this reads — kept minimal on purpose. */
export interface UnderlayStoreView {
  activeSpaceId: string;
  model: { references?: Record<string, { id: string; kind: string; page?: number }> };
  spaces: Record<string, unknown>;
  /** The working canvas's trace (a view setting since v72). */
  workingTrace?: { spaceId: string; enabled?: boolean } | null;
  inactiveSpaceData: Record<
    string,
    { model: { references?: Record<string, { id: string; kind: string; page?: number }> } } | undefined
  >;
}

/** Structural view of the DXF-underlay cache this reads. */
export interface UnderlayDxfView {
  entries: Record<
    string,
    { prepared?: { polylines: ArrayLike<unknown>[]; textLabels: ArrayLike<unknown> } } | undefined
  >;
}

export interface UnderlayStat {
  id: string;
  source: 'active' | 'trace';
  texts: number;
  segments: number;
}

/**
 * DXF underlays currently mounted for the active view, with the per-underlay text
 * + segment counts that drive their render cost. Mirrors what `References2D`
 * (active Space) and `TraceReference2D` (trace underlay) actually put on screen:
 * only references whose bytes are parsed (`prepared`) render.
 */
export const underlayStats = (
  s: UnderlayStoreView,
  dxf: UnderlayDxfView,
): { trace: boolean; underlays: UnderlayStat[] } => {
  const underlays: UnderlayStat[] = [];
  const collect = (
    refs: Record<string, { id: string; kind: string; page?: number }> | undefined,
    source: 'active' | 'trace',
  ) => {
    for (const r of Object.values(refs ?? {})) {
      if (!drawsAsVector(r)) continue;
      const prepared = dxf.entries[r.id]?.prepared;
      if (!prepared) continue; // not parsed → not on screen → no cost
      let segments = 0;
      for (const p of prepared.polylines) if (p.length > 1) segments += p.length - 1;
      underlays.push({ id: r.id, source, texts: prepared.textLabels.length, segments });
    }
  };

  collect(s.model.references, 'active');

  // Trace underlay: another Space's DXF drawn beneath this one (same logic as
  // TraceReference2D). An enabled trace pays the referenced Space's underlay cost
  // *in this Space*.
  const trace = s.workingTrace;
  const traceEnabled = !!trace?.enabled && !!s.spaces[trace.spaceId] && trace.spaceId !== s.activeSpaceId;
  const traceModel = traceEnabled ? s.inactiveSpaceData[trace!.spaceId]?.model ?? null : null;
  if (traceModel) collect(traceModel.references, 'trace');

  return { trace: traceEnabled, underlays };
};
