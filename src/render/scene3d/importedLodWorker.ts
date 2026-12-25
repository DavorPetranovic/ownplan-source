/**
 * Imported-model LOD worker (incremental scale stage 17): simplifies one part
 * per message with meshoptimizer and sends the arrays back as transferables.
 * The model never comes here, only one part's arrays.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { simplifyPart } from './importedLod';

interface Job {
  id: number;
  positions: Float32Array;
  indices: Uint32Array;
  uvs: Float32Array | null;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Job>) => void) | null;
  postMessage: (msg: unknown, transfer: Transferable[]) => void;
};

scope.onmessage = async (e) => {
  await MeshoptSimplifier.ready;
  const t0 = performance.now();
  const part = simplifyPart(e.data.positions, e.data.indices, e.data.uvs);
  const transfer: Transferable[] = [part.positions.buffer, part.indices.buffer];
  if (part.uvs) transfer.push(part.uvs.buffer);
  scope.postMessage({ id: e.data.id, part, ms: performance.now() - t0 }, transfer);
};
