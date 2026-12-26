/**
 * Draws the mirrors of one 3D canvas. No React.
 *
 * It hangs on the scene's own `onBeforeRender`, so a frame gets its mirrors
 * whoever draws it: R3F, the gizmo's Hud, the effects composer or a picture
 * taken by a script. In the first drawing of a frame it
 *   1. walks the drawn scene for see-through standard materials and gives them
 *      their reflection (`mirrorMaterial.ts`);
 *   2. collects the planes of their flat faces (cached per mesh, so an orbit
 *      reads no geometry) and picks the ones worth a mirror (`mirrorPlanes.ts`);
 *   3. draws the scene once per picked plane into its own half-float picture,
 *      only the pixels the panes cover (`mirrorCamera.ts`).
 * Later drawings of the same frame (the composer's other passes) find it done.
 *
 * Everything read is what the canvas draws: hidden layers and storeys are not
 * in the scene, hidden and ghosted solids are skipped by their palette flag.
 */
import * as THREE from 'three';
import { afterMirror, beforeMirror, mirrorGone, type MirrorRole } from './mirrorHooks';
import {
  FAINT,
  PLANE_TOL,
  emptySlot,
  liesFlat,
  mergePlanes,
  mirrorCandidates,
  planesOfTriangles,
  stepSlots,
  waterPlanes,
  type Candidate,
  type FacePlane,
  type MirrorPlane,
  type MirrorSlot,
} from './mirrorPlanes';
import { markSheets } from './mirrorSheets';
import { WaterSight } from './waterSight';
import { cropProjection, mirrorPixels, standBehind } from './mirrorCamera';
import { MAX_MIRRORS, MirrorMaterials, WATER_OPACITY } from './mirrorMaterial';
import { drawnRoughness, isCloth, type Finish } from './realGloss';
import { drawnSize, renderScaleOf, underPressure } from './renderScale';

export interface MirrorQuality {
  /** Planes of glass mirrored at once (water has one of its own). */
  glass: 1 | 2;
  /** Size of a mirror image beside the picture, for glass and for water. */
  glassScale: number;
  waterScale: number;
  samples: number;
}

/** Pixels of the picture from which High draws its mirrors at three quarters. */
const FULL_PIXELS = 2.4e6;

export const MIRROR_QUALITY: Record<'high' | 'laptop', MirrorQuality> = {
  high: { glass: 2, glassScale: 1, waterScale: 0.75, samples: 4 },
  laptop: { glass: 1, glassScale: 0.35, waterScale: 0.35, samples: 4 },
};

/** Roughest glass that still mirrors. */
const SMOOTH = 0.35;
/** Nothing nearer to a mirror plane than this is drawn in it (mm): its own panes. */
const SKIN = 6;
/** Slot of the water plane; glass has the ones before it. */
const WATER_SLOT = MAX_MIRRORS - 1;
/** The longest time one frame moves a fade (ms). */
const MAX_STEP_MS = 40;

/** What a batched mesh tells about its slots (`solidBatch.ts`). */
interface BucketLike {
  palette?: THREE.DataTexture;
  look?: { roughness: number; metalness: number; opacity?: number };
}

interface MeshPlanes {
  key: string;
  planes: FacePlane[];
  flat: boolean;
}

interface Found {
  skip: THREE.Object3D[];
  lines: Set<{ resolution: THREE.Vector2 }>;
  planes: FacePlane[][];
  water: { mesh: THREE.Mesh; planes: readonly FacePlane[] }[];
}

const roleOf = (o: THREE.Object3D): MirrorRole | undefined => o.userData.mirror as MirrorRole | undefined;

/** Objects that are drawn over the model rather than in it. One that states another role is part of the model, whatever editing flags it has. */
export const isHelper = (o: THREE.Object3D): boolean =>
  roleOf(o) === 'skip' || o.userData.batch === 'ghost' || (o.userData.freeformOverlay === true && roleOf(o) === undefined) || (o as THREE.GridHelper).type === 'GridHelper';

const numbers = (a: ArrayLike<number>): string => Array.prototype.join.call(a, ',');

const isIdentity = (m: THREE.Matrix4): boolean => m.equals(IDENTITY);
const IDENTITY = new THREE.Matrix4();

const bucketOf = (mesh: THREE.Mesh): BucketLike | undefined => mesh.userData.bucketOut as BucketLike | undefined;

/** Changes whenever the faces `mesh` draws may have. */
const meshKey = (mesh: THREE.Mesh): string => {
  const g = mesh.geometry;
  const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined;
  const inst = mesh as THREE.InstancedMesh;
  return [
    g.id,
    pos?.version ?? 0,
    g.index?.version ?? 0,
    g.drawRange.start,
    g.drawRange.count,
    bucketOf(mesh)?.palette?.version ?? 0,
    inst.isInstancedMesh ? `${inst.count}:${inst.instanceMatrix.version}` : '',
    numbers(mesh.matrixWorld.elements),
  ].join('|');
};

/** The planes of the faces `mesh` draws, in world space. */
export const planesOfMesh = (mesh: THREE.Mesh): FacePlane[] => {
  const g = mesh.geometry;
  const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return [];
  const index = g.index;
  const total = index ? index.count : pos.count;
  const start = g.drawRange.start;
  const corners = Math.min(total - start, g.drawRange.count);
  const triangles = Math.floor(corners / 3);
  const vertex = (i: number) => (index ? index.getX(start + i) : start + i);
  const palette = bucketOf(mesh)?.palette?.image.data as ArrayLike<number> | undefined;
  const slots = g.getAttribute('batchSlot') as THREE.BufferAttribute | undefined;
  // A palette slot's flag is 0 while it is shown (solidBatch.ts FLAG_SHOWN).
  const shown = (slotAt: number) => !palette || !slots || palette[slots.getX(slotAt) * 4 + 3] === 0;
  const inst = mesh as THREE.InstancedMesh;
  if (!inst.isInstancedMesh) {
    const world = isIdentity(mesh.matrixWorld) ? null : mesh.matrixWorld;
    return planesOfTriangles(
      triangles,
      (i, out) => {
        out.fromBufferAttribute(pos, vertex(i));
        if (world) out.applyMatrix4(world);
      },
      (t) => shown(vertex(t * 3)),
    );
  }
  const all: FacePlane[] = [];
  const m = new THREE.Matrix4();
  for (let k = 0; k < inst.count; k++) {
    if (!shown(k)) continue;
    inst.getMatrixAt(k, m);
    m.premultiply(mesh.matrixWorld);
    all.push(...planesOfTriangles(triangles, (i, out) => void out.fromBufferAttribute(pos, vertex(i)).applyMatrix4(m)));
  }
  return all;
};

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export interface MirrorStats {
  /** Planes of glass and water in the scene. */
  planes: number;
  /** Mirrors drawn in the last frame: plane, share of the picture's pixels, fade. */
  drawn: { id: number; kind: string; normal: number[]; d: number; pixels: number; fade: number }[];
  /** CPU time of the last frame's mirrors (ms). */
  ms: number;
}

export class MirrorStage {
  readonly materials: MirrorMaterials;
  readonly stats: MirrorStats = { planes: 0, drawn: [], ms: 0 };
  quality: MirrorQuality;
  private readonly glass: MirrorSlot[] = [emptySlot(), emptySlot()];
  private readonly water: MirrorSlot[] = [emptySlot()];
  /** Per mirror, for a picture at rest and for one with fewer pixels while the camera moves: to size them anew stalls a small machine. */
  private readonly targets: (THREE.WebGLRenderTarget | null)[] = Array.from({ length: 2 * MAX_MIRRORS }, () => null);
  private readonly eyes = Array.from({ length: MAX_MIRRORS }, () => new THREE.PerspectiveCamera());
  private meshPlanes = new WeakMap<THREE.Mesh, MeshPlanes>();
  private lists: FacePlane[][] = [];
  private planes: MirrorPlane[] = [];
  private ids = 0;
  private drawing = false;
  private fresh = true;
  private lastDraw = -Infinity;
  private readonly lastView = new THREE.Matrix4();
  private readonly lastProjection = new THREE.Matrix4();
  private readonly size = new THREE.Vector2();
  private heldShadows: THREE.WebGLRenderer | null = null;
  private readonly sight: WaterSight;
  private readonly detach: () => void;

  constructor(
    private readonly scene: THREE.Scene,
    /** The camera the canvas looks through. */
    private readonly eyeOf: () => THREE.Camera,
    /** Asks for one more frame (a fade runs). */
    private readonly more: () => void,
    quality: MirrorQuality,
  ) {
    this.quality = quality;
    this.materials = new MirrorMaterials(scene);
    this.sight = new WaterSight(more);
    const before = scene.onBeforeRender;
    const own = Object.prototype.hasOwnProperty.call(scene, 'onBeforeRender');
    const hook: typeof scene.onBeforeRender = (...args) => {
      before.apply(scene, args);
      this.render(args[0], args[2]);
    };
    scene.onBeforeRender = hook;
    const after = scene.onAfterRender;
    const ownAfter = Object.prototype.hasOwnProperty.call(scene, 'onAfterRender');
    const afterHook: typeof scene.onAfterRender = (...args) => {
      after.apply(scene, args);
      if (!this.drawing) this.releaseShadows();
    };
    scene.onAfterRender = afterHook;
    this.detach = () => {
      if (scene.onBeforeRender === hook) {
        if (own) scene.onBeforeRender = before;
        else delete (scene as Partial<THREE.Scene>).onBeforeRender;
      }
      if (scene.onAfterRender === afterHook) {
        if (ownAfter) scene.onAfterRender = after;
        else delete (scene as Partial<THREE.Scene>).onAfterRender;
      }
    };
  }

  /** A new frame begins: its first drawing gets new mirrors. */
  nextFrame(): void {
    this.fresh = true;
    this.releaseShadows();
  }

  dispose(): void {
    this.detach();
    this.releaseShadows();
    this.sight.dispose();
    this.materials.release();
    this.targets.forEach((t) => t?.dispose());
    this.targets.fill(null);
    for (const eye of this.eyes) mirrorGone(eye, this.scene);
  }

  private releaseShadows(): void {
    if (this.heldShadows) this.heldShadows.shadowMap.autoUpdate = true;
    this.heldShadows = null;
  }

  private render(gl: THREE.WebGLRenderer, camera: THREE.Camera): void {
    if (this.drawing) return;
    const eye = camera as THREE.PerspectiveCamera;
    if (camera !== this.eyeOf() || !eye.isPerspectiveCamera) {
      // Another view of the same scene (a probe, a thumbnail): these mirrors are not for it.
      this.materials.uniforms.mirFade.value.set(0, 0, 0);
      this.fresh = true;
      return;
    }
    if (!this.fresh && this.lastView.equals(eye.matrixWorld) && this.lastProjection.equals(eye.projectionMatrix)) return;
    this.fresh = false;
    this.lastView.copy(eye.matrixWorld);
    this.lastProjection.copy(eye.projectionMatrix);
    const t0 = performance.now();
    this.drawing = true;
    try {
      this.draw(gl, eye);
    } finally {
      this.drawing = false;
      this.sight.count(gl, eye);
      this.stats.ms = performance.now() - t0;
    }
  }

  private draw(gl: THREE.WebGLRenderer, eye: THREE.PerspectiveCamera): void {
    const u = this.materials.uniforms;
    u.mirFade.value.set(0, 0, 0);
    this.stats.drawn = [];
    const found = this.look();
    this.materials.complete(gl);
    if (!sameList(found.planes, this.lists)) {
      this.lists = found.planes;
      this.planes = mergePlanes(found.planes, this.planes, () => ++this.ids);
      this.stats.planes = this.planes.length;
    }

    const now = performance.now();
    // The first frame after a rest counts as a short one, or a fade would be over at once.
    const dt = Math.min(MAX_STEP_MS, now - this.lastDraw);
    this.lastDraw = now;
    const position = new THREE.Vector3().setFromMatrixPosition(eye.matrixWorld);
    const viewProjection = new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse);
    // Water behind a wall needs no mirror; only drawing it tells.
    const far = (mesh: THREE.Mesh): number => {
      const planes = found.water.find((w) => w.mesh === mesh)?.planes ?? [];
      return planes.length ? Math.min(...planes.map((p) => new THREE.Box3().setFromPoints(p.corners).distanceToPoint(position))) : 0;
    };
    this.sight.watch(found.water.map((w) => w.mesh), eye, far);
    const unseen = (p: MirrorPlane): boolean => {
      const own = p.kind === 'water' ? found.water.filter((w) => w.planes.some((f) => Math.abs(f.d - p.d) < PLANE_TOL)) : [];
      return own.length > 0 && own.every((w) => this.sight.hidden(w.mesh));
    };
    const shown = this.planes.filter((p) => !unseen(p));
    // Only where two waters want the one mirror does it count how much of each shows.
    const rivals = shown.filter((p) => p.kind === 'water').length > 1;
    const candidates = shown.length ? mirrorCandidates(shown, position, viewProjection, rivals ? (p, places, worth) => this.sight.share(p.id, places, worth) : undefined) : [];
    const limit = underPressure(gl) ? Math.min(1, this.quality.glass) : this.quality.glass;
    const glass = this.glass.slice(0, limit);
    if (limit < 2) Object.assign(this.glass[1], emptySlot());
    const glassBusy = stepSlots(glass, candidates.filter((c) => c.plane.kind === 'glass'), dt);
    const waters = candidates.filter((c) => c.plane.kind === 'water');
    // Water that went behind a wall keeps its mirror, undrawn, until another wants it: it comes out again as it went in.
    const behind = !waters.length && this.planes.some((p) => p.id === this.water[0].id && unseen(p));
    const waterBusy = !behind && stepSlots(this.water, waters, dt);
    if (glassBusy || waterBusy) this.more();

    const byId = new Map(candidates.map((c) => [c.id, c]));
    const jobs: { slot: MirrorSlot; at: number; c: Candidate }[] = [];
    const want = (slot: MirrorSlot, at: number) => {
      const c = slot.id === null ? undefined : byId.get(slot.id);
      if (c && slot.fade > FAINT) jobs.push({ slot, at, c });
    };
    glass.forEach(want);
    want(this.water[0], WATER_SLOT);
    if (jobs.length) this.drawMirrors(gl, eye, jobs, found);
  }

  /** Walks what the canvas draws: patches see-through materials, collects planes, helpers and lines. */
  private look(): Found {
    const found: Found = { skip: [], lines: new Set(), planes: [], water: [] };
    const walk = (o: THREE.Object3D): void => {
      if (!o.visible) return;
      if (isHelper(o)) {
        found.skip.push(o);
        return;
      }
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !Array.isArray(mesh.material)) this.lookAt(mesh, mesh.material, found);
      for (const c of o.children) walk(c);
    };
    walk(this.scene);
    return found;
  }

  private lookAt(mesh: THREE.Mesh, material: THREE.Material, found: Found): void {
    const line = material as THREE.Material & { resolution?: THREE.Vector2; linewidth?: number };
    if (line.resolution instanceof THREE.Vector2 && line.linewidth !== undefined) {
      found.lines.add(line as { resolution: THREE.Vector2 });
      return;
    }
    const m = material as THREE.MeshStandardMaterial;
    if (!m.isMeshStandardMaterial) return;
    const role = roleOf(mesh) ?? (m.userData.mirror as MirrorRole | undefined);
    if (role === 'none') return;
    if (role !== 'water' && !(m.transparent && m.opacity < 1)) return;
    const { roughness, metalness } = bucketOf(mesh)?.look ?? m;
    const finish: Finish = { ...(m.userData.finish as Finish | undefined), roughness, metalness, opacity: m.opacity };
    // A roughness map says itself where the glass is dull.
    const smooth = !isCloth(finish) && (m.roughnessMap ? roughness : drawnRoughness(finish)) <= SMOOTH;
    if (role !== 'water' && !smooth) return;

    const key = meshKey(mesh);
    let known = this.meshPlanes.get(mesh);
    if (known?.key !== key) {
      const planes = planesOfMesh(mesh);
      known = { key, planes, flat: liesFlat(planes) };
      this.meshPlanes.set(mesh, known);
    }
    const water = role === 'water' || (smooth && m.opacity >= WATER_OPACITY && known.flat);
    markSheets(mesh);
    this.materials.patch(m, water);
    const planes = water ? this.waterOf(known) : known.planes;
    if (water) found.water.push({ mesh, planes });
    if (planes.length) found.planes.push(planes);
  }

  private readonly asWater = new WeakMap<MeshPlanes, FacePlane[]>();
  private waterOf(known: MeshPlanes): FacePlane[] {
    let w = this.asWater.get(known);
    if (!w) this.asWater.set(known, (w = waterPlanes(known.planes)));
    return w;
  }

  private target(at: number, w: number, h: number, samples: number): THREE.WebGLRenderTarget {
    let t = this.targets[at];
    if (t && t.samples !== samples) {
      t.dispose();
      t = null;
    }
    t ??= new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples });
    if (t.width !== w || t.height !== h) t.setSize(w, h);
    this.targets[at] = t;
    return t;
  }

  private drawMirrors(gl: THREE.WebGLRenderer, eye: THREE.PerspectiveCamera, jobs: { slot: MirrorSlot; at: number; c: Candidate }[], found: Found): void {
    const u = this.materials.uniforms;
    const full = drawnSize(gl, this.size);
    const save = {
      target: gl.getRenderTarget(),
      face: gl.getActiveCubeFace(),
      level: gl.getActiveMipmapLevel(),
      autoClear: gl.autoClear,
      color: gl.getClearColor(new THREE.Color()),
      alpha: gl.getClearAlpha(),
      placed: this.scene.matrixWorldAutoUpdate,
    };
    const lines = [...found.lines].map((l) => ({ l, was: l.resolution.clone() }));
    u.mirTex0.value = u.mirTex1.value = u.mirTex2.value = u.blank;
    for (const o of found.skip) o.visible = false;
    // The picture itself has just placed everything.
    this.scene.matrixWorldAutoUpdate = false;
    gl.autoClear = true;
    gl.setClearColor(0x000000, 0);
    const drawn: { at: number; target: THREE.WebGLRenderTarget; part: ReturnType<typeof mirrorPixels> }[] = [];
    try {
      for (const { at, c } of jobs) {
        const big = full.x * full.y > FULL_PIXELS ? 0.75 : 1;
        const scale = at === WATER_SLOT ? this.quality.waterScale : Math.min(big, this.quality.glassScale);
        const w = Math.max(1, Math.round(full.x * scale));
        const h = Math.max(1, Math.round(full.y * scale));
        const moving = renderScaleOf(gl) < 1;
        const target = this.target(moving ? at + MAX_MIRRORS : at, w, h, moving ? 0 : this.quality.samples);
        // Ripples look a little past the edge of the water.
        const part = mirrorPixels(c.box, w, h, at === WATER_SLOT ? Math.ceil(h / 16) : 2);
        const camera = this.eyes[at];
        standBehind(camera, eye, c.plane.normal, c.plane.d, SKIN);
        cropProjection(camera.projectionMatrix, part, w, h);
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
        target.viewport.set(part.x, part.y, part.w, part.h);
        target.scissor.set(part.x, part.y, part.w, part.h);
        target.scissorTest = true;
        // Fat lines measure their width against the whole picture.
        for (const { l, was } of lines) l.resolution.set((was.x * part.w) / w, (was.y * part.h) / h);
        gl.setRenderTarget(target);
        beforeMirror(camera, this.scene);
        try {
          gl.render(this.scene, camera);
        } finally {
          afterMirror(eye, this.scene);
        }
        // The first drawing made this frame's shadow map, which does not depend
        // on the camera; the other mirrors and the picture itself reuse it.
        if (gl.shadowMap.enabled && gl.shadowMap.autoUpdate) {
          gl.shadowMap.autoUpdate = false;
          this.heldShadows = gl;
        }
        drawn.push({ at, target, part });
      }
    } finally {
      for (const o of found.skip) o.visible = true;
      for (const { l, was } of lines) l.resolution.copy(was);
      this.scene.matrixWorldAutoUpdate = save.placed;
      gl.autoClear = save.autoClear;
      gl.setClearColor(save.color, save.alpha);
      gl.setRenderTarget(save.target, save.face, save.level);
    }

    const textures = [u.mirTex0, u.mirTex1, u.mirTex2];
    const plane = new THREE.Plane();
    drawn.forEach(({ at, target, part }, i) => {
      const { slot, c } = jobs[i];
      textures[at].value = target.texture;
      plane.set(c.plane.normal, -c.plane.d).applyMatrix4(eye.matrixWorldInverse);
      u.mirPlane.value[at].set(plane.normal.x, plane.normal.y, plane.normal.z, -plane.constant);
      u.mirPart.value[at].set((part.x + 0.5) / target.width, (part.y + 0.5) / target.height, (part.x + part.w - 0.5) / target.width, (part.y + part.h - 0.5) / target.height);
      u.mirFade.value.setComponent(at, slot.fade);
      this.stats.drawn.push({ id: c.id, kind: c.plane.kind, normal: c.plane.normal.toArray(), d: c.plane.d, pixels: (part.w * part.h) / (target.width * target.height), fade: slot.fade });
    });
  }
}
