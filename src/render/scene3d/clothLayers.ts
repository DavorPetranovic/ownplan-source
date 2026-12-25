/**
 * Draws see-through cloth in its place among the other see-through things of a
 * view: what is behind a curtain before it, what is in front after it. No React.
 *
 * Cloth writes its depth, so that only its nearest fold blends over what is
 * behind it, while glass, its tint and water write none and come later in the
 * order. Behind a curtain they would fail the depth test and be gone. An order
 * of whole meshes cannot help: a batch holds every pane of a view, and a pool
 * runs from behind a curtain to in front of it. So it is settled per pixel.
 *
 * The first cloth three comes to draws all of them, the farthest first. Before
 * each one, its depth goes into a picture of its own, and the see-through
 * things around it draw only where they lie behind that picture (`patchBehind`
 * in realGloss.ts). The depth test keeps them in front of the cloths already
 * drawn, and three's own turn, later, adds what is in front of every cloth:
 * each face lands once. A view without cloth does none of this.
 */
import * as THREE from 'three';
import { GLOSS_UNIFORMS, isCloth, type Finish } from './realGloss';

/** Whether cloth throws a shadow: a thin net would throw the shadow of a wall. */
export const clothShades = (opacity: number): boolean => opacity >= 0.5;

/** Draw order of cloth: after the opaque faces, before every other see-through one. */
export const CLOTH_ORDER = 0.8;
/** Draw order of faces whose image is see-through: after the cloth, before glass and its tint. */
export const BLEND_ORDER = 0.85;

const depthOnly = (): THREE.MeshBasicMaterial => new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, polygonOffset: true });
/** One for the view itself and one for the picture: each keeps the program of its target. */
const depthMaterial = depthOnly();
const pictureMaterial = depthOnly();
const noScene = null as unknown as THREE.Scene;
const noGroup = null as unknown as THREE.Group;

/** The depth of a cloth alone, a hair behind its faces, which stand back from their drawn edges and must pass it. */
export const drawDepth = (renderer: THREE.WebGLRenderer, camera: THREE.Camera, mesh: THREE.Mesh, material: THREE.Material, depth = depthMaterial): void => {
  mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
  depth.clippingPlanes = material.clippingPlanes;
  depth.polygonOffsetFactor = material.polygonOffset ? material.polygonOffsetFactor : 0;
  depth.polygonOffsetUnits = (material.polygonOffset ? material.polygonOffsetUnits : 0) + 4;
  renderer.renderBufferDirect(camera, noScene, mesh.geometry, depth, mesh, noGroup);
};

type FaceMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>;

/** A see-through mesh of a view and the ball around it, its centre in view space. */
interface Layer {
  mesh: FaceMesh;
  centre: THREE.Vector3;
  radius: number;
}

const finishOf = (m: THREE.Material): Finish | undefined => m.userData.finish as Finish | undefined;

/** View space looks along -z. */
const farFirst = (a: Layer, b: Layer): number => a.mesh.renderOrder - b.mesh.renderOrder || a.centre.z - b.centre.z || a.mesh.id - b.mesh.id;

/** The cloths of a view and what else is see-through there, in the order they draw. */
export const clothLayers = (scene: THREE.Object3D, camera: THREE.Camera): { cloths: Layer[]; others: Layer[] } => {
  const cloths: Layer[] = [];
  const others: Layer[] = [];
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const ball = new THREE.Sphere();
  scene.traverseVisible((o) => {
    const mesh = o as FaceMesh & { boundingSphere?: THREE.Sphere | null };
    const m = mesh.material;
    if (!mesh.isMesh || Array.isArray(m) || !m.transparent || !m.visible || !mesh.layers.test(camera.layers)) return;
    const cloth = mesh.onBeforeRender === clothFirst;
    // Helpers and ghosts are no part of the model: they keep their own place in the order.
    if (!cloth && (mesh.renderOrder <= CLOTH_ORDER || (!finishOf(m) && mesh.userData.batch !== 'tint'))) return;
    if (mesh.frustumCulled && !frustum.intersectsObject(mesh)) return;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    // An instanced mesh has a ball around all its instances.
    ball.copy(mesh.boundingSphere ?? mesh.geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld);
    (cloth ? cloths : others).push({ mesh, centre: ball.center.clone().applyMatrix4(camera.matrixWorldInverse), radius: ball.radius });
  });
  return { cloths: cloths.sort(farFirst), others: others.sort(farFirst) };
};

type Ball = Pick<Layer, 'centre' | 'radius'>;

/** Whether `o` may lie behind `cloth` somewhere on the screen. Told from the balls around them, so never a wrong no. */
export const mayBeBehind = (o: Ball, cloth: Ball, perspective: boolean): boolean => {
  const reach = o.radius + cloth.radius;
  if (o.centre.z - cloth.centre.z > reach) return false;
  if (!perspective) return Math.hypot(o.centre.x - cloth.centre.x, o.centre.y - cloth.centre.y) <= reach;
  const a = o.centre.length();
  const b = cloth.centre.length();
  if (a <= o.radius || b <= cloth.radius) return true;
  return o.centre.angleTo(cloth.centre) <= Math.asin(o.radius / a) + Math.asin(cloth.radius / b);
};

/** A mesh as three draws a see-through one: its back faces, then its front ones. */
const drawMesh = (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, { mesh }: Layer): void => {
  const { geometry, material } = mesh;
  mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
  mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
  if (material.side !== THREE.DoubleSide || material.forceSinglePass) {
    renderer.renderBufferDirect(camera, scene, geometry, material, mesh, noGroup);
    return;
  }
  for (const side of [THREE.BackSide, THREE.FrontSide]) {
    material.side = side;
    material.needsUpdate = true;
    renderer.renderBufferDirect(camera, scene, geometry, material, mesh, noGroup);
  }
  material.side = THREE.DoubleSide;
};

interface Canvas {
  /** The renderer's count of the drawing whose cloths are done, and its camera. */
  frame: number;
  camera: THREE.Camera | null;
  drawn: Set<THREE.Object3D>;
  picture: THREE.WebGLRenderTarget | null;
}

const canvases = new WeakMap<THREE.WebGLRenderer, Canvas>();
const canvasOf = (renderer: THREE.WebGLRenderer): Canvas => {
  let c = canvases.get(renderer);
  if (!c) canvases.set(renderer, (c = { frame: -1, camera: null, drawn: new Set(), picture: null }));
  return c;
};

const viewport = new THREE.Vector4();
const size = new THREE.Vector2();

/** Draws the depth of one cloth into the canvas's picture, pixel on pixel with the target being drawn. */
const takePicture = (renderer: THREE.WebGLRenderer, camera: THREE.Camera, { mesh }: Layer): THREE.Texture => {
  const canvas = canvasOf(renderer);
  const target = renderer.getRenderTarget();
  if (target) size.set(target.width, target.height);
  else renderer.getDrawingBufferSize(size);
  renderer.getCurrentViewport(viewport);
  canvas.picture ??= new THREE.WebGLRenderTarget(size.x, size.y, {
    format: THREE.RedFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthTexture: new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType),
  });
  const { picture } = canvas;
  picture.setSize(size.x, size.y);
  picture.viewport.copy(viewport);
  const face = renderer.getActiveCubeFace();
  const level = renderer.getActiveMipmapLevel();
  renderer.setRenderTarget(picture);
  // See-through faces leave the depth locked, and a locked depth does not clear.
  renderer.state.buffers.depth.setMask(true);
  renderer.clear(false, true, false);
  drawDepth(renderer, camera, mesh, mesh.material, pictureMaterial);
  renderer.setRenderTarget(target, face, level);
  return picture.depthTexture!;
};

const drawCloths = (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, drawn: Set<THREE.Object3D>): void => {
  const { cloths, others } = clothLayers(scene, camera);
  const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
  const { surfBehind, surfClothDepth } = GLOSS_UNIFORMS;
  for (const cloth of cloths) {
    const behind = others.filter((o) => mayBeBehind(o, cloth, perspective));
    if (behind.length) {
      surfClothDepth.value = takePicture(renderer, camera, cloth);
      surfBehind.value = 1;
      for (const o of behind) drawMesh(renderer, scene, camera, o);
      surfBehind.value = 0;
      surfClothDepth.value = null;
    }
    drawDepth(renderer, camera, cloth.mesh, cloth.mesh.material);
    drawMesh(renderer, scene, camera, cloth);
    drawn.add(cloth.mesh);
  }
};

/** The part of its geometry a cloth draws, put aside during the turn it is passed over in. */
const ranges = new WeakMap<THREE.Object3D, { start: number; count: number }>();

/** `onBeforeRender` of a cloth: the first one draws them all, and three's own turn then draws nothing. */
const clothFirst: THREE.Object3D['onBeforeRender'] = function (this: unknown, renderer, scene, camera, geometry, material) {
  const mesh = this as THREE.Mesh;
  // The reflection effect draws the same meshes in materials of its own.
  if (!isCloth(finishOf(material) ?? {})) return;
  const canvas = canvasOf(renderer);
  const { frame } = renderer.info.render;
  if (canvas.frame !== frame || canvas.camera !== camera) {
    Object.assign(canvas, { frame, camera });
    canvas.drawn.clear();
    drawCloths(renderer, scene, camera, canvas.drawn);
  }
  if (!canvas.drawn.has(mesh)) {
    drawDepth(renderer, camera, mesh, material);
    return;
  }
  ranges.set(mesh, { start: geometry.drawRange.start, count: geometry.drawRange.count });
  geometry.setDrawRange(0, 0);
};

const clothLast: THREE.Object3D['onAfterRender'] = function (this: unknown, _renderer, _scene, _camera, geometry) {
  const range = ranges.get(this as THREE.Mesh);
  if (!range) return;
  ranges.delete(this as THREE.Mesh);
  geometry.setDrawRange(range.start, range.count);
};

const nothing = (): void => {};

/** Mesh props of a cloth. */
export const CLOTH_PROPS = { renderOrder: CLOTH_ORDER, onBeforeRender: clothFirst, onAfterRender: clothLast };
/** Mesh props of any other face. */
export const faceProps = (renderOrder: number): typeof CLOTH_PROPS => ({ renderOrder, onBeforeRender: nothing, onAfterRender: nothing });
