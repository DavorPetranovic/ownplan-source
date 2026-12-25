/** Geometry of one mesh level: the 24 byte vertices go to the GPU as they are, read as whole words. */
import * as THREE from 'three';
import { MESH_VERTEX_STRIDE, type PlantAsset } from '../types';

const WORDS = MESH_VERTEX_STRIDE / 4;

export interface MeshBuffers {
  a: THREE.InterleavedBufferAttribute;
  b: THREE.InterleavedBufferAttribute;
  index: THREE.BufferAttribute;
  /** The face of each leaf card (crownGaps.ts), where its material asks for it. */
  card: THREE.BufferAttribute | null;
}

export function createMeshBuffers(mesh: PlantAsset['meshes'][number], faces: Uint32Array | null = null): MeshBuffers {
  const words = new Uint32Array(mesh.vertices, 0, mesh.info.vertexCount * WORDS);
  const buffer = new THREE.InterleavedBuffer(words, WORDS);
  return {
    a: new THREE.InterleavedBufferAttribute(buffer, 4, 0),
    b: new THREE.InterleavedBufferAttribute(buffer, 2, 4),
    index: new THREE.BufferAttribute(mesh.indices, 1),
    card: faces && new THREE.BufferAttribute(faces, 2),
  };
}

/** One material group. Groups share the buffers and differ in draw range only. */
export function createMeshGeometry(
  buffers: MeshBuffers,
  indexStart: number,
  indexCount: number,
): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('aVertexA', buffers.a);
  g.setAttribute('aVertexB', buffers.b);
  if (buffers.card) g.setAttribute('aCard', buffers.card);
  g.setIndex(buffers.index);
  g.setDrawRange(indexStart, indexCount);
  return g;
}
