/**
 * HLR worker (incremental scale stage 17): runs one hidden-line projection per
 * message with the vendored engine, the production adapter of the
 * `hidden-line-projection` slot, and sends the segments back as a
 * transferable. The unit is one solid's (or one content's) meshes; the model
 * never comes here. The pool (hlrPool.ts) only routes work here while that
 * adapter is the active one, so the result is the one the main thread would
 * have computed.
 */
import type { MeshData } from '@core/index';
import { runToEnd } from '@core/blocks/hidden-line-projection/port';
import type { HlrMode } from '@core/blocks/hidden-line-projection/port';
import { threeEdgeProjectionVendored } from '../blocks/hidden-line-projection/threeEdgeProjection';

interface Job {
  id: number;
  meshes: MeshData[];
  mode: HlrMode;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Job>) => void) | null;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = (e) => {
  const { id, meshes, mode } = e.data;
  const r = runToEnd(threeEdgeProjectionVendored.task({ meshes, mode, sliceMs: Infinity }));
  if (r.ok) scope.postMessage({ id, ok: true, visible: r.value.visible }, [r.value.visible.buffer]);
  else scope.postMessage({ id, ok: false, reason: r.reason });
};
