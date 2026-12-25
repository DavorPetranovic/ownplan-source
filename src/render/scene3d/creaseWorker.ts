/**
 * Crease worker (incremental scale stage 16): creases one element's mesh per
 * message and sends the arrays back as transferables. The unit is one
 * element's mesh data; the model never comes here.
 */
import { creaseArrays, type CreaseInput } from './crease';

interface Job {
  id: number;
  data: CreaseInput;
  angle: number;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Job[]>) => void) | null;
  postMessage: (msg: unknown, transfer: Transferable[]) => void;
};

scope.onmessage = (e) => {
  const out: { id: number; position: Float32Array; normal: Float32Array; edges: Float32Array }[] = [];
  const transfer: Transferable[] = [];
  for (const job of e.data) {
    const a = creaseArrays(job.data, job.angle);
    out.push({ id: job.id, ...a });
    transfer.push(a.position.buffer, a.normal.buffer, a.edges.buffer);
  }
  scope.postMessage(out, transfer);
};
