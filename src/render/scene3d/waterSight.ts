/**
 * Whether any of a sheet of water can be seen. No React.
 *
 * Water keeps its mirror however narrow the strip that shows, so without this a
 * river behind a wall costs a whole drawing of the scene. The graphics card
 * counts whether a pixel of the water passed the depth test when the picture
 * was drawn; the answer comes a frame or two later. Water is taken for seen
 * until two pictures in a row showed none of it, and seen again with the first
 * that does, or when the view jumps.
 *
 * Where several waters want the one mirror, how much of each shows decides. The
 * card tells that too: small invisible tiles drawn at places spread over the
 * water say one by one whether something stands in front. What it said last
 * holds until it says something else, with a word whether it was asked from
 * about where the eye is now: a guess in between would make the mirror pulse.
 *
 * A picture that lacks a draw whose program is still being compiled
 * (programGate.ts) says nothing: the water itself may be what it lacks.
 */
import * as THREE from 'three';
import { isMirrored } from './mirrorHooks';
import { programGateOf } from './programGate';

/** Pictures without a pixel of the water after which it counts as hidden. */
const SURE = 2;
/** A step longer than this (mm), and than this share of the way to the water, or a turn wider than this (cosine) is another view: what was hidden may not be. */
const JUMP = 2000;
const JUMP_SHARE = 0.15;
const TURN = Math.cos(Math.PI / 6);
/** Looks for an answer this often while no frame is drawn, and at most this many times (ms). */
const ASK_MS = 40;
const ASK_MOST = 25;

/** Side of a tile, of the height of the picture. */
const TILE = 0.003;
/** How far a tile stands before the water, of its distance, so that the water's own plane does not hide it. */
const LIFT = 0.001;
/** A share that changed by less than this needs no new picture. */
const SAME = 0.02;
/** Last answers remembered beyond those of the waters in the picture, the newest of them. */
const KEPT = 32;

/** Where a picture is taken from. */
interface View {
  at: THREE.Vector3;
  ahead: THREE.Vector3;
}

/** Whether what stands before water `far` away is about the same from both. */
const alike = (a: View, b: View, far: number): boolean => a.at.distanceTo(b.at) <= Math.max(JUMP, JUMP_SHARE * far) && a.ahead.dot(b.ahead) >= TURN;

/** What the card said of a water: how much shows, asked from where, and how far off the nearest of it is. */
interface Known {
  share: number;
  view: View;
  far: number;
}

/** A square without corners of its own: three uploads those only for what hangs in the scene. */
const newTile = (): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> => {
  const geometry = new THREE.BufferGeometry();
  geometry.setDrawRange(0, 6);
  const material = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
void main() {
	int i = gl_VertexID < 3 ? gl_VertexID : gl_VertexID - 2;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( float( i & 1 ) - 0.5, float( i >> 1 ) - 0.5, 0.0, 1.0 );
}`,
    fragmentShader: 'void main() { gl_FragColor = vec4( 0.0 ); }',
    side: THREE.DoubleSide,
    colorWrite: false,
    depthWrite: false,
    toneMapped: false,
  });
  return new THREE.Mesh(geometry, material);
};

/** The places of one water. */
interface Places {
  id: number;
  places: readonly THREE.Vector3[];
  worth: readonly number[];
  far: number;
}

interface Watched {
  mesh: THREE.Mesh;
  /** Counts of the frame being drawn, and those the card has not answered yet, oldest first. */
  now: WebGLQuery[];
  asked: WebGLQuery[][];
  empty: number;
  release: () => void;
}

export class WaterSight {
  private readonly watched = new Map<THREE.Mesh, Watched>();
  private gl: WebGL2RenderingContext | null = null;
  /** The camera whose picture is counted. */
  private eye: THREE.Camera | null = null;
  /** The view of the frame being drawn. */
  private view: View = { at: new THREE.Vector3(Infinity, 0, 0), ahead: new THREE.Vector3() };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private tries = 0;
  /** Places to look at in the frame being drawn, those the card has not answered yet, and what came of the others. */
  private wanted: Places[] = [];
  private placed: (Omit<Places, 'places'> & { view: View; queries: WebGLQuery[] })[] = [];
  private readonly known = new Map<number, Known>();
  /** The waters this frame asks about. Their answers stay, however many: one forgotten would be asked for anew with every picture, for ever. */
  private readonly asking = new Set<number>();
  private tile: ReturnType<typeof newTile> | null = null;

  /** `more`: asks for a frame, when water came into sight or left it. */
  constructor(private readonly more: () => void) {}

  /** A frame begins: `meshes` are the waters in it, `far` tells how far off one is. Reads the answers that have arrived. */
  watch(meshes: readonly THREE.Mesh[], eye: THREE.Camera, far: (mesh: THREE.Mesh) => number = () => 0): void {
    const before = this.view;
    this.view = { at: new THREE.Vector3().setFromMatrixPosition(eye.matrixWorld), ahead: new THREE.Vector3(0, 0, -1).transformDirection(eye.matrixWorld) };
    for (const w of this.watched.values()) {
      if (w.now.length) w.asked.push(w.now);
      w.now = [];
      if (alike(before, this.view, far(w.mesh))) continue;
      this.forget(w);
      w.empty = 0;
    }
    this.read();
    this.wanted = [];
    this.asking.clear();
    for (const [mesh, w] of this.watched) if (!meshes.includes(mesh)) this.drop(w);
    for (const mesh of meshes) if (!this.watched.has(mesh)) this.add(mesh);
  }

  /** The mirrors of the frame are drawn: what `eye` draws now is the picture. */
  count(renderer: THREE.WebGLRenderer, eye: THREE.Camera): void {
    const gl = renderer.getContext?.() as WebGL2RenderingContext | undefined;
    this.gl = gl && 'createQuery' in gl ? gl : null;
    this.eye = this.gl ? eye : null;
  }

  hidden(mesh: THREE.Mesh): boolean {
    return (this.watched.get(mesh)?.empty ?? 0) >= SURE;
  }

  /**
   * The mean worth of the places of water `id` that show, as the card said last, and whether that is `sure`: asked from
   * about here. This frame looks at `places` anew.
   */
  share(id: number, places: readonly THREE.Vector3[], worth: readonly number[]): { share: number; sure: boolean } | undefined {
    const { at } = this.view;
    this.asking.add(id);
    if (places.length) this.wanted.push({ id, places, worth, far: Math.min(...places.map((p) => p.distanceTo(at))) });
    const known = this.known.get(id);
    if (!known) return undefined;
    // The one asked about last is forgotten last.
    this.known.delete(id);
    this.known.set(id, known);
    return { share: known.share, sure: alike(known.view, this.view, known.far) };
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const p of this.placed) for (const q of p.queries) this.gl?.deleteQuery(q);
    this.placed = [];
    this.known.clear();
    this.tile?.geometry.dispose();
    this.tile?.material.dispose();
    this.tile = null;
    for (const w of [...this.watched.values()]) this.drop(w);
    this.eye = null;
  }

  private add(mesh: THREE.Mesh): void {
    const { onBeforeRender, onAfterRender } = mesh;
    const own = { before: Object.prototype.hasOwnProperty.call(mesh, 'onBeforeRender'), after: Object.prototype.hasOwnProperty.call(mesh, 'onAfterRender') };
    let open = false;
    const before: typeof mesh.onBeforeRender = (...args) => {
      onBeforeRender.apply(mesh, args);
      const [, , camera, , material] = args;
      // Other passes draw it in another dress, and some of them without what stands in front.
      if (!this.gl || camera !== this.eye || !isMirrored(material)) return;
      const q = this.gl.createQuery();
      if (!q) return;
      this.gl.beginQuery(this.gl.ANY_SAMPLES_PASSED, q);
      w.now.push(q);
      open = true;
    };
    const after: typeof mesh.onAfterRender = (...args) => {
      if (open) {
        this.gl?.endQuery(this.gl.ANY_SAMPLES_PASSED);
        open = false;
        if (programGateOf(args[0])?.lacks) this.gl?.deleteQuery(w.now.pop()!);
        else {
          this.lookAtPlaces(args[0], args[2]);
          this.ask();
        }
      }
      onAfterRender.apply(mesh, args);
    };
    const w: Watched = {
      mesh,
      now: [],
      asked: [],
      empty: 0,
      release: () => {
        if (mesh.onBeforeRender === before) {
          if (own.before) mesh.onBeforeRender = onBeforeRender;
          else delete (mesh as Partial<THREE.Mesh>).onBeforeRender;
        }
        if (mesh.onAfterRender === after) {
          if (own.after) mesh.onAfterRender = onAfterRender;
          else delete (mesh as Partial<THREE.Mesh>).onAfterRender;
        }
      },
    };
    mesh.onBeforeRender = before;
    mesh.onAfterRender = after;
    this.watched.set(mesh, w);
  }

  private drop(w: Watched): void {
    w.release();
    this.forget(w);
    this.watched.delete(w.mesh);
  }

  /** Everything that hides water is drawn by now: tries a tile at every place. */
  private lookAtPlaces(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const { gl, wanted } = this;
    this.wanted = [];
    if (!gl || !wanted.length) return;
    const tile = (this.tile ??= newTile());
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    tile.quaternion.setFromRotationMatrix(camera.matrixWorld);
    for (const { id, places, worth, far } of wanted) {
      const queries: WebGLQuery[] = [];
      for (const p of places) {
        const q = gl.createQuery();
        if (!q) break;
        tile.position.copy(p).lerp(at, LIFT);
        tile.scale.setScalar((TILE * 2 * p.distanceTo(at)) / camera.projectionMatrix.elements[5]);
        tile.updateMatrixWorld();
        tile.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, tile.matrixWorld);
        tile.normalMatrix.getNormalMatrix(tile.modelViewMatrix);
        gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
        renderer.renderBufferDirect(camera, null as never, tile.geometry, tile.material, tile, null as never);
        gl.endQuery(gl.ANY_SAMPLES_PASSED);
        queries.push(q);
      }
      if (programGateOf(renderer)?.lacks) for (const q of queries) gl.deleteQuery(q);
      else this.placed.push({ id, worth, far, view: this.view, queries });
    }
  }

  /** Forgets the oldest answers for waters that are not in the picture. */
  private tidy(): void {
    let spare = this.known.size - this.asking.size - KEPT;
    for (const id of this.known.keys()) {
      if (spare <= 0) return;
      if (this.asking.has(id)) continue;
      this.known.delete(id);
      spare--;
    }
  }

  private forget(w: Watched): void {
    for (const q of [...w.asked.flat(), ...w.now]) this.gl?.deleteQuery(q);
    w.asked = [];
    w.now = [];
  }

  /** Answers that arrive while the view rests are read without a frame. */
  private ask(): void {
    this.tries = 0;
    this.timer ??= setTimeout(this.look, ASK_MS);
  }

  private readonly look = (): void => {
    this.timer = undefined;
    for (const w of this.watched.values()) {
      if (w.now.length) w.asked.push(w.now);
      w.now = [];
    }
    if (this.read()) this.more();
    if (++this.tries < ASK_MOST && (this.placed.length || [...this.watched.values()].some((w) => w.asked.length))) this.timer = setTimeout(this.look, ASK_MS);
  };

  /** True when another frame would draw something else, or is needed to be sure. */
  private read(): boolean {
    const { gl } = this;
    if (!gl) return false;
    let change = false;
    for (const w of this.watched.values()) {
      while (w.asked.length && w.asked[0].every((q) => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE))) {
        const counts = w.asked.shift()!;
        const seen = counts.some((q) => gl.getQueryParameter(q, gl.QUERY_RESULT));
        counts.forEach((q) => gl.deleteQuery(q));
        if (seen ? w.empty >= SURE : w.empty < SURE) change = true;
        w.empty = seen ? 0 : w.empty + 1;
      }
    }
    while (this.placed.length && this.placed[0].queries.every((q) => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE))) {
      const { id, worth, far, view, queries } = this.placed.shift()!;
      const share = queries.reduce<number>((sum, q, i) => sum + (gl.getQueryParameter(q, gl.QUERY_RESULT) ? worth[i] : 0), 0) / Math.max(1, queries.length);
      queries.forEach((q) => gl.deleteQuery(q));
      const was = this.known.get(id);
      // Asked from elsewhere, the old answer could hand no mirror on, and this one can.
      if (!was || Math.abs(share - was.share) > SAME || !alike(was.view, this.view, was.far)) change = true;
      this.known.set(id, { share, view, far });
    }
    this.tidy();
    return change;
  }
}
