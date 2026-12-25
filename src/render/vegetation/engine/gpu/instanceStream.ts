/** One dynamic instance buffer: filled by the planner, read by one or more draws. */
import * as THREE from 'three';
import { INSTANCE_STRIDE } from '../types';

export class InstanceStream {
  readonly array: Float32Array;
  readonly place: THREE.InterleavedBufferAttribute;
  readonly trait: THREE.InterleavedBufferAttribute;
  readonly shape: THREE.InterleavedBufferAttribute;
  count = 0;
  private buffer: THREE.InstancedInterleavedBuffer;
  /** The one range of every upload, kept so that a commit makes no object. */
  private readonly range = { start: 0, count: 0 };

  constructor(readonly capacity: number) {
    this.array = new Float32Array(capacity * INSTANCE_STRIDE);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.array, INSTANCE_STRIDE, 1);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    this.place = new THREE.InterleavedBufferAttribute(this.buffer, 4, 0);
    this.trait = new THREE.InterleavedBufferAttribute(this.buffer, 4, 4);
    this.shape = new THREE.InterleavedBufferAttribute(this.buffer, 4, 8);
  }

  /** The same attributes from instance `start` on, for a draw of one part of the buffer. */
  from(start: number): { place: THREE.InterleavedBufferAttribute; trait: THREE.InterleavedBufferAttribute; shape: THREE.InterleavedBufferAttribute } {
    const o = start * INSTANCE_STRIDE;
    const part = (at: number): THREE.InterleavedBufferAttribute => new THREE.InterleavedBufferAttribute(this.buffer, 4, o + at);
    return { place: part(0), trait: part(4), shape: part(8) };
  }

  /** Upload the first `count` instances. */
  commit(count: number): void {
    this.count = count;
    if (count === 0) return;
    this.range.count = count * INSTANCE_STRIDE;
    this.buffer.updateRanges[0] = this.range;
    this.buffer.updateRanges.length = 1;
    this.buffer.needsUpdate = true;
  }
}
