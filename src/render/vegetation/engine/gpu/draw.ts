/**
 * Common parts of every object the engine adds to the scene: no picking, fixed
 * bounds, and an instance count that depends on the pass being drawn.
 *
 * What the objects hold is not world geometry (instances and codes), so passes
 * that read or swap every mesh of a scene must know them: `ENGINE_FLAGS`.
 */
import * as THREE from 'three';
import type { SharedUniforms } from '../materials/shared';
import type { InstanceStream } from './instanceStream';

const viewport = new THREE.Vector4();
const canvasSamples = new WeakMap<object, number>();

/** 1 when the current target has several samples per pixel, else 0. */
export function targetSamples(renderer: THREE.WebGLRenderer): number {
  const target = renderer.getRenderTarget();
  if (target) return target.samples > 0 ? 1 : 0;
  let samples = canvasSamples.get(renderer);
  if (samples === undefined) {
    samples = renderer.getContext().getContextAttributes()?.antialias ? 1 : 0;
    canvasSamples.set(renderer, samples);
  }
  return samples;
}

/** Tell the shaders how tall the current target is and whether it has several samples. */
function readTarget(renderer: THREE.WebGLRenderer, shared: SharedUniforms): void {
  renderer.getCurrentViewport(viewport);
  shared.uVegTargetPx.value = viewport.w;
  shared.uVegSamples.value = targetSamples(renderer);
}

/**
 * userData of every engine object. `freeformOverlay`: no face to pick a plane
 * on. `ssr: 'skip'`: a pass that swaps materials leaves it out. `mirror: 'none'`:
 * no mirror itself, but shown in every one. `noExtents`: its
 * vertices say nothing about where it stands.
 */
export const ENGINE_FLAGS = { vegetation: true, freeformOverlay: true, ssr: 'skip', mirror: 'none', noExtents: true } as const;

type PlantObject = THREE.Mesh<THREE.InstancedBufferGeometry> | THREE.Points<THREE.InstancedBufferGeometry>;

/** Let a geometry read its instances from `start` on. */
export function bindFrom(g: THREE.InstancedBufferGeometry, stream: InstanceStream, start: number): void {
  if (g.userData.start === start && g.userData.stream === stream) return;
  const { place, trait, shape } = start === 0 ? stream : stream.from(start);
  // New attribute objects: the renderer keeps what it knows of one, its offset included.
  g.setAttribute('aPlace', place);
  g.setAttribute('aTrait', trait);
  g.setAttribute('aShape', shape);
  g.userData.start = start;
}

/** Let a geometry draw the instances of `stream`. */
export function bindStream(g: THREE.InstancedBufferGeometry, stream: InstanceStream, bounds: THREE.Box3): void {
  bindFrom(g, stream, 0);
  g.instanceCount = 0;
  g.userData.stream = stream;
  g.boundingBox = bounds.clone();
  g.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere());
}

function prepare(object: PlantObject, stream: InstanceStream, bounds: THREE.Box3): void {
  bindStream(object.geometry, stream, bounds);
  // The planner culls; and casters outside the picture still throw shadows into it.
  object.frustumCulled = false;
  object.matrixAutoUpdate = false;
  object.raycast = () => {};
  Object.assign(object.userData, ENGINE_FLAGS);
}

/** An object of the colour pass. It never casts: casters are separate and do not follow the viewer. */
export function setupColorObject(
  object: PlantObject,
  stream: InstanceStream,
  bounds: THREE.Box3,
  shared: SharedUniforms,
): void {
  prepare(object, stream, bounds);
  object.castShadow = false;
  object.receiveShadow = true;
  // The geometry changes with the view being drawn (speciesLayer.ts), and brings its own instances.
  object.onBeforeRender = (renderer) => {
    readTarget(renderer, shared);
    object.geometry.instanceCount = (object.geometry.userData.stream as InstanceStream).count;
  };
  // Variance shadow maps also draw receivers.
  object.onBeforeShadow = () => {
    object.geometry.instanceCount = 0;
  };
}

/** An object that draws in the sun's shadow passes only. `ready` sets it up for the map of one shadow camera and returns how many cast there. */
export function setupCaster(
  object: PlantObject,
  stream: InstanceStream,
  bounds: THREE.Box3,
  depth: THREE.Material,
  shared: SharedUniforms,
  ready: (shadowCamera: THREE.Camera) => number,
): void {
  prepare(object, stream, bounds);
  const g = object.geometry;
  object.castShadow = true;
  object.receiveShadow = false;
  object.customDepthMaterial = depth;
  object.onBeforeRender = () => {
    g.instanceCount = 0;
  };
  object.onBeforeShadow = (renderer, _object, _camera, shadowCamera, _geometry, depthMaterial) => {
    // Point lights bring their own distance material, which cannot place a plant.
    g.instanceCount = depthMaterial === depth ? ready(shadowCamera) : 0;
    const target = renderer.getRenderTarget();
    if (target) shared.uVegTargetPx.value = target.height;
  };
}

/**
 * The casters as one child of the engine's group, shown in shadow passes alone:
 * every other picture would set up each of them to draw nothing. Between two
 * objects without a vertex, that the renderer meets just before and just after.
 */
export function createCasterRoom(): { casters: THREE.Group; parts: THREE.Object3D[] } {
  const casters = new THREE.Group();
  casters.name = 'vegetation-casters';
  casters.visible = false;
  casters.matrixAutoUpdate = false;
  Object.assign(casters.userData, ENGINE_FLAGS);
  const gate = (open: boolean): THREE.Mesh => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    geometry.boundingBox = new THREE.Box3();
    geometry.boundingSphere = new THREE.Sphere();
    const g = new THREE.Mesh(geometry, GATE_MATERIAL);
    g.frustumCulled = false;
    g.castShadow = true;
    g.raycast = () => {};
    Object.assign(g.userData, ENGINE_FLAGS, { shadowLoose: true });
    g.onBeforeShadow = () => {
      casters.visible = open;
    };
    return g;
  };
  return { casters, parts: [gate(true), casters, gate(false)] };
}
const GATE_MATERIAL = new THREE.MeshBasicMaterial();
