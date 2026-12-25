/**
 * KHR_materials_pbrSpecularGlossiness, the older way a glTF file describes a
 * material, for a material that says nothing else: three's loader does not read
 * it and draws a white metal. Its diffuse colour and image become the base
 * colour, and roughness is what gloss leaves. It is no metal, except where a
 * black diffuse stands under a bright reflection, which is how the extension
 * writes one. The gloss image is not read: a material with one takes the
 * roughness of a new material.
 */
import { LinearSRGBColorSpace, SRGBColorSpace, type Color } from 'three';
import type { GLTFLoaderPlugin, GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { START_ROUGHNESS } from '@core/index';

const NAME = 'KHR_materials_pbrSpecularGlossiness';

/** The extension as a file holds it, unchecked. */
interface SpecularGlossiness {
  diffuseFactor?: unknown;
  diffuseTexture?: { index: number };
  specularFactor?: unknown;
  glossinessFactor?: unknown;
  specularGlossinessTexture?: { index: number };
}

/** The parts of a material of the file read here. */
export interface GlossMaterialDef {
  pbrMetallicRoughness?: { metallicFactor?: number; roughnessFactor?: number };
  extensions?: Record<string, unknown>;
}

const PBR_FIELDS = ['baseColorFactor', 'baseColorTexture', 'metallicFactor', 'roughnessFactor', 'metallicRoughnessTexture'];

/** The extension of a material that has no other description, else undefined. An empty one says nothing. */
export const glossOnly = (def: GlossMaterialDef | undefined): SpecularGlossiness | undefined => {
  const pbr = def?.pbrMetallicRoughness as Record<string, unknown> | null | undefined;
  return pbr && PBR_FIELDS.some((k) => pbr[k] !== undefined) ? undefined : (def?.extensions?.[NAME] as SpecularGlossiness | undefined);
};

/** A number in 0..1; `unread` for anything else. */
const unit = (v: unknown, unread: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : unread);
const rgb = (v: unknown, unread: number): [number, number, number] => {
  const a: unknown[] = Array.isArray(v) ? v : [];
  return [unit(a[0], unread), unit(a[1], unread), unit(a[2], unread)];
};

/** Linear: a diffuse this dark with a reflection this bright is a metal. */
const BLACK = 0.04;
const BRIGHT = 0.25;

/** The loader plugin. */
export const specularGlossiness = (parser: GLTFParser): GLTFLoaderPlugin => ({
  name: NAME,
  extendMaterialParams: async (index, params) => {
    const gloss = glossOnly((parser.json as { materials: GlossMaterialDef[] }).materials[index]);
    if (!gloss) return;
    const diffuse = rgb(gloss.diffuseFactor, 1);
    const specular = rgb(gloss.specularFactor, 0);
    const metal = !gloss.diffuseTexture && !gloss.specularGlossinessTexture && Math.max(...diffuse) <= BLACK && Math.max(...specular) >= BRIGHT;
    (params.color as Color).setRGB(...(metal ? specular : diffuse), LinearSRGBColorSpace);
    params.opacity = unit(Array.isArray(gloss.diffuseFactor) ? gloss.diffuseFactor[3] : undefined, 1);
    params.metalness = metal ? 1 : 0;
    params.roughness = gloss.specularGlossinessTexture ? START_ROUGHNESS : 1 - unit(gloss.glossinessFactor, 1);
    if (gloss.diffuseTexture) await parser.assignTexture(params, 'map', gloss.diffuseTexture, SRGBColorSpace);
  },
});
