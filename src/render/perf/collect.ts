/**
 * Builds a {@link PerfSample} from the live renderer + stores at the moment a
 * frame is captured. The scene-composition accounting lives in the store-free
 * {@link underlayStats} module (so it stays unit-testable); this file just wires
 * the live stores + renderer into it.
 */

import * as THREE from 'three';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { usePlanZoom } from '../scene2d/usePlanZoom';
import type { PerfSample } from './perfStore';
import { underlayStats, type UnderlayStoreView, type UnderlayDxfView } from './underlayStats';

/** Snapshot the current frame's timing, renderer counters, and scene composition. */
export const collectSample = (
  gl: THREE.WebGLRenderer,
  scene: THREE.Scene,
  ms: number,
  reason: PerfSample['reason'],
  renderMs?: number,
): PerfSample => {
  const s = useStore.getState();
  const dxf = useDxfDrawings.getState();
  const info = gl.info;
  let objects = 0;
  scene.traverse(() => {
    objects++;
  });
  const { trace, underlays } = underlayStats(
    s as unknown as UnderlayStoreView,
    dxf as unknown as UnderlayDxfView,
  );
  return {
    at: Date.now(),
    ms: Math.round(ms * 10) / 10,
    renderMs: renderMs != null ? Math.round(renderMs * 10) / 10 : undefined,
    calls: info.render.calls,
    lines: info.render.lines,
    triangles: info.render.triangles,
    geometries: info.memory.geometries,
    textures: info.memory.textures,
    programs: info.programs?.length ?? 0,
    objects,
    space: s.activeSpaceId,
    trace,
    underlays,
    zoom: usePlanZoom.getState().zoom,
    href: typeof location !== 'undefined' ? location.href : '',
    reason,
  };
};
