/** Textures from a decoded plant: every mip level comes from the pack, none is generated. */
import * as THREE from 'three';
import type { PlantAsset } from '../types';

const ANISOTROPY = 4;

export function createTexture(levels: PlantAsset['textures'][number]['levels']): THREE.Texture {
  const first = levels[0];
  const raw = 'data' in first;
  const texture = raw
    ? new THREE.DataTexture(first.data as Uint8ClampedArray<ArrayBuffer>, first.width, first.height)
    : new THREE.Texture(first);
  // three reads the levels from here; their type in its typings covers one kind only.
  (texture as { mipmaps: unknown[] }).mipmaps = levels;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = levels.length > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.anisotropy = ANISOTROPY;
  // Stored top row first; the vertex shader turns v around.
  texture.flipY = false;
  texture.premultiplyAlpha = false;
  texture.unpackAlignment = 4;
  texture.needsUpdate = true;
  return texture;
}
