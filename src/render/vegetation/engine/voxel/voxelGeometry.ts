/** Geometry of one voxel level: all levels share one buffer of 12 byte records and differ in draw range. */
import * as THREE from 'three';
import { VOXEL_STRIDE, type PackVoxelLevel } from '../types';

const WORDS = VOXEL_STRIDE / 4;

export function createVoxelBuffer(voxels: ArrayBuffer): THREE.BufferAttribute {
  return new THREE.BufferAttribute(new Uint32Array(voxels, 0, Math.floor(voxels.byteLength / VOXEL_STRIDE) * WORDS), WORDS);
}

export function setVoxelRange(g: THREE.BufferGeometry, level: PackVoxelLevel): void {
  g.setDrawRange(level.byteOffset / VOXEL_STRIDE, level.count);
}

export function createVoxelGeometry(voxels: THREE.BufferAttribute, level: PackVoxelLevel): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('aVoxel', voxels);
  setVoxelRange(g, level);
  return g;
}
