/**
 * The model in plain daylight, for the moments in which the programs of a
 * realistic view are still being compiled (`programGate.ts`): its own faces,
 * colours and images under an even sky, without shadows, plants' leaves or
 * reflections. Its one small program in a few variants is ready at once. No
 * React.
 *
 * It draws stand-ins that share the geometry, the palettes and the images of
 * the meshes in the scene, so the scene itself is only read.
 */
import * as THREE from 'three';
import { setSeen } from '@state/preparing';
import { isHelper } from './mirrorStage';
import { PALETTE_WIDTH } from './solidBatch';

const VERTEX = /* glsl */ `
varying vec3 vPlace;
varying vec3 vNormal;
varying vec3 vColour;
#ifdef EARLY_MAP
  uniform mat3 uMapMatrix;
  varying vec2 vUvAt;
#endif
#ifdef EARLY_PALETTE
  attribute float batchSlot;
  uniform highp sampler2D uPalette;
#endif
#ifdef EARLY_COLOURS
  attribute vec3 color;
#endif
void main() {
  vec4 p = vec4( position, 1.0 );
  #ifdef EARLY_FLAT
    vec3 n = vec3( 0.0 );
  #else
    vec3 n = normal;
  #endif
  #ifdef USE_INSTANCING
    mat3 turn = mat3( instanceMatrix );
    n = turn * ( n / vec3( dot( turn[ 0 ], turn[ 0 ] ), dot( turn[ 1 ], turn[ 1 ] ), dot( turn[ 2 ], turn[ 2 ] ) ) );
    p = instanceMatrix * p;
  #endif
  p = modelViewMatrix * p;
  vPlace = p.xyz;
  vNormal = normalMatrix * n;
  vColour = vec3( 1.0 );
  #ifdef EARLY_COLOURS
    vColour = color;
  #endif
  #ifdef EARLY_MAP
    vUvAt = ( uMapMatrix * vec3( uv, 1.0 ) ).xy;
  #endif
  gl_Position = projectionMatrix * p;
  #ifdef EARLY_PALETTE
    int slot = int( batchSlot + 0.5 );
    vec4 entry = texelFetch( uPalette, ivec2( slot % ${PALETTE_WIDTH}, slot / ${PALETTE_WIDTH} ), 0 );
    vColour = entry.rgb;
    // Only solids that are shown (solidBatch.ts FLAG_SHOWN).
    if ( abs( entry.a ) > 0.5 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
  #endif
}`;

const FRAGMENT = /* glsl */ `
varying vec3 vPlace;
varying vec3 vNormal;
varying vec3 vColour;
uniform vec3 uColour;
uniform float uOpacity;
uniform vec3 uToSun;
uniform vec3 uUp;
uniform vec3 uSunLight;
uniform vec3 uSkyLight;
uniform vec3 uAir;
#ifdef EARLY_MAP
  uniform sampler2D uMap;
  varying vec2 vUvAt;
#endif
void main() {
  #ifdef EARLY_FLAT
    vec3 n = normalize( cross( dFdx( vPlace ), dFdy( vPlace ) ) );
  #else
    vec3 n = normalize( vNormal ) * ( gl_FrontFacing ? 1.0 : - 1.0 );
  #endif
  vec3 c = uColour * vColour;
  #ifdef EARLY_MAP
    c *= texture2D( uMap, vUvAt ).rgb;
  #endif
  c *= uSkyLight * ( 0.72 + 0.28 * dot( n, uUp ) ) + uSunLight * max( dot( n, uToSun ), 0.0 );
  c = mix( uAir, c, exp( - ${(1 / 900000).toExponential()} * length( vPlace ) ) );
  gl_FragColor = vec4( c, uOpacity );
  #include <colorspace_fragment>
}`;

/** The ground of the plant engine, whose own material paints it blade by blade. */
const GROUND: Record<string, string> = { 'ground-lawn': '#7d9a58', 'ground-meadow': '#97a064', 'ground-plants': '#8b7a5e' };

const WHITE = new THREE.Color(1, 1, 1);

type Source = THREE.MeshStandardMaterial;
interface StandIn {
  material: THREE.ShaderMaterial;
  from: Source;
  colour: THREE.Color | null;
}

/** Whether `o` is a face of the model or its ground. */
const isFace = (o: THREE.Object3D): o is THREE.Mesh<THREE.BufferGeometry, Source> => {
  const mesh = o as THREE.Mesh & { isLineSegments2?: boolean };
  if (!mesh.isMesh || mesh.isLineSegments2 || Array.isArray(mesh.material) || !mesh.geometry.getAttribute('position')?.count) return false;
  if (mesh.userData.vegetation) return mesh.name in GROUND;
  const m = mesh.material as Source;
  // One that only fills the depth counts where a pale shape needs it before itself (ComingPlants3D.tsx).
  return m.visible && (m.colorWrite || m.userData.before === true) && m.blending === THREE.NormalBlending && (m as { isShaderMaterial?: boolean }).isShaderMaterial !== true;
};

/** The faces of the model that `scene` shows, in the order they stand there. */
export const facesOf = (scene: THREE.Object3D): THREE.Mesh<THREE.BufferGeometry, Source>[] => {
  const out: THREE.Mesh<THREE.BufferGeometry, Source>[] = [];
  const walk = (o: THREE.Object3D): void => {
    if (!o.visible || o.name === 'sky') return;
    if (!o.userData.vegetation && isHelper(o)) return;
    if (isFace(o)) out.push(o);
    for (const c of o.children) walk(c);
  };
  walk(scene);
  return out;
};

export interface Daytime {
  /** Toward the sun. */
  direction: readonly number[];
  /** 0 by day, 1 at night. */
  night: number;
}

export class EarlyPicture {
  private readonly stage = new THREE.Scene();
  private readonly made = new Map<string, StandIn>();
  private readonly shared = {
    uToSun: { value: new THREE.Vector3() },
    uUp: { value: new THREE.Vector3() },
    uSunLight: { value: new THREE.Vector3() },
    uSkyLight: { value: new THREE.Vector3() },
    uAir: { value: new THREE.Color() },
  };

  constructor() {
    this.stage.matrixWorldAutoUpdate = false;
    this.stage.background = this.shared.uAir.value;
  }

  /** Draws what `scene` shows onto the screen; its matrices are up to date. Until the camera stands where the view wants it (CameraSync3D), the air alone. */
  draw(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, { direction, night }: Daytime): void {
    const s = this.shared;
    const view = camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    s.uToSun.value.set(direction[0], direction[1], direction[2]).transformDirection(view);
    s.uUp.value.set(0, 0, 1).transformDirection(view);
    const day = 1 - 0.75 * night;
    s.uSunLight.value.set(0.5, 0.47, 0.42).multiplyScalar(day);
    s.uSkyLight.value.set(0.56, 0.6, 0.66).multiplyScalar(day);
    s.uAir.value.setRGB(0.5, 0.61, 0.74).multiplyScalar(day);
    this.stage.children = !camera.userData.placed ? [] : facesOf(scene).map((m) => this.standInFor(m));
    if (this.stage.children.length) setSeen(gl);
    const { autoClear } = gl;
    const updates = gl.shadowMap.autoUpdate;
    const target = gl.getRenderTarget();
    gl.autoClear = true;
    gl.shadowMap.autoUpdate = false;
    gl.setRenderTarget(null);
    try {
      gl.render(this.stage, camera);
    } finally {
      gl.autoClear = autoClear;
      gl.shadowMap.autoUpdate = updates;
      gl.setRenderTarget(target);
      this.stage.children = [];
    }
  }

  dispose(): void {
    for (const { material } of this.made.values()) material.dispose();
    this.made.clear();
  }

  private standInFor(mesh: THREE.Mesh<THREE.BufferGeometry, Source>): THREE.Mesh {
    const inst = mesh as unknown as THREE.InstancedMesh;
    const o = new THREE.Mesh(mesh.geometry, this.materialFor(mesh));
    o.matrixAutoUpdate = false;
    o.matrixWorldAutoUpdate = false;
    o.matrixWorld = mesh.matrixWorld;
    o.renderOrder = mesh.renderOrder;
    o.frustumCulled = mesh.frustumCulled && !inst.isInstancedMesh;
    if (inst.isInstancedMesh) Object.assign(o, { isInstancedMesh: true, instanceMatrix: inst.instanceMatrix, instanceColor: null, morphTexture: null, count: inst.count });
    return o;
  }

  private materialFor({ geometry, material: from, name }: THREE.Mesh<THREE.BufferGeometry, Source>): THREE.ShaderMaterial {
    const has = (attribute: string): boolean => !!geometry.getAttribute(attribute);
    const palette = has('batchSlot') ? (from.userData.batchPalette as THREE.Texture | undefined) : undefined;
    const map = from.map?.image && has('uv') ? from.map : null;
    const defines: Record<string, string> = {
      ...(palette ? { EARLY_PALETTE: '' } : {}),
      ...(from.vertexColors && has('color') ? { EARLY_COLOURS: '' } : {}),
      ...(map ? { EARLY_MAP: '' } : {}),
      ...(from.flatShading || !has('normal') ? { EARLY_FLAT: '' } : {}),
    };
    const key = `${from.id}|${Object.keys(defines).join()}`;
    let was = this.made.get(key);
    if (!was) {
      const material = new THREE.ShaderMaterial({
        uniforms: {
          ...this.shared,
          uColour: { value: new THREE.Color() },
          uOpacity: { value: 1 },
          uPalette: { value: null },
          uMap: { value: null },
          uMapMatrix: { value: new THREE.Matrix3() },
        },
        defines,
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        side: THREE.DoubleSide,
        // One turn for the two faces of a pane is enough here.
        forceSinglePass: true,
        toneMapped: false,
        fog: false,
      });
      material.name = 'early';
      const ground = GROUND[name];
      was = { material, from, colour: ground ? new THREE.Color(ground) : null };
      this.made.set(key, was);
    }
    const { material: m, colour } = was;
    const u = m.uniforms;
    (u.uColour.value as THREE.Color).copy(colour ?? (palette ? WHITE : (from.color ?? WHITE)));
    u.uOpacity.value = colour ? 1 : from.opacity;
    u.uPalette.value = palette ?? null;
    u.uMap.value = map;
    if (map) (u.uMapMatrix.value as THREE.Matrix3).copy(map.matrix);
    m.transparent = !colour && from.transparent;
    m.depthWrite = !!colour || from.depthWrite;
    m.colorWrite = from.colorWrite;
    m.polygonOffset = from.polygonOffset;
    m.polygonOffsetFactor = from.polygonOffsetFactor;
    m.polygonOffsetUnits = from.polygonOffsetUnits;
    return m;
  }
}
