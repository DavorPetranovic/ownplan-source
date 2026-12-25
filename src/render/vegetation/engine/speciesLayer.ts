/** All GPU objects of one species: a draw per voxel level, a draw per mesh level and material, and its shadow casters. */
import * as THREE from 'three';
import { bindFrom, bindStream, setupCaster, setupColorObject } from './gpu/draw';
import { InstanceStream } from './gpu/instanceStream';
import { createTexture } from './gpu/textures';
import {
  createMeshDepthMaterial,
  createMeshMaterial,
  createVoxelDepthMaterial,
  createVoxelMaterial,
  type VoxelLevelUniforms,
} from './materials/plantMaterial';
import type { SharedUniforms } from './materials/shared';
import { leafCards, measureGaps } from './mesh/crownGaps';
import { createMeshBuffers, createMeshGeometry } from './mesh/meshGeometry';
import { LEVEL_MESH1, LEVEL_VOXEL0, type PackVoxelLevel, type PlantAsset } from './types';
import { createVoxelBuffer, createVoxelGeometry, setVoxelRange } from './voxel/voxelGeometry';

type PlantObject = THREE.Mesh<THREE.InstancedBufferGeometry> | THREE.Points<THREE.InstancedBufferGeometry>;

/** What the geometries of every viewer have in common: the plant itself. */
const SHARED_ATTRIBUTES = ['aVertexA', 'aVertexB', 'aCard', 'aVoxel'];

/** What one viewer sees of a level: its instances, and a geometry per object that draws them. */
interface LevelView {
  stream: InstanceStream;
  geometries: THREE.InstancedBufferGeometry[];
}

interface LevelDraw {
  objects: PlantObject[];
  /** By view: 0 the eye, then the mirrors, made when first needed. */
  views: (LevelView | undefined)[];
}

/** The voxels of one level that cast into one map, or of any level into the map over everything. */
interface VoxelCaster {
  object: THREE.Points<THREE.InstancedBufferGeometry>;
  uniforms: VoxelLevelUniforms;
  count: number;
}

export class SpeciesLayer {
  readonly objects: THREE.Object3D[] = [];
  /** Objects of the shadow passes. */
  readonly casters: THREE.Object3D[] = [];
  /** Draws by level code; empty where the pack has no such level. */
  private draws: (LevelDraw | undefined)[] = [];
  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private textures: THREE.Texture[];
  /** Who casts into the near map, by level code: the leaf meshes, then the voxels from finest. */
  private nearStream: InstanceStream;
  /** Everybody, for the map over everything. */
  private farStream: InstanceStream;
  private meshCasters: THREE.Mesh[] = [];
  private meshCount = 0;
  /** By voxel level. */
  private nearCasters: VoxelCaster[] = [];
  private farCaster: VoxelCaster;
  /** The shadow camera of the near map, when another map covers everything; null = one map alone, and it is the near one. */
  private nearCamera: THREE.Camera | null = null;
  private texelMm = 0;
  private readonly levels: PackVoxelLevel[];

  constructor(readonly asset: PlantAsset, capacity: number, bounds: THREE.Box3, shared: SharedUniforms) {
    const { manifest } = asset;
    this.levels = manifest.voxels.levels;
    this.textures = asset.textures.map((t) => createTexture(t.levels));
    this.nearStream = new InstanceStream(capacity);
    this.farStream = new InstanceStream(capacity);

    for (const mesh of asset.meshes) {
      const { cardMm, faces } = leafCards(mesh, manifest);
      const buffers = createMeshBuffers(mesh, faces);
      const stream = new InstanceStream(capacity);
      const objects: PlantObject[] = [];
      for (const group of mesh.info.groups) {
        if (group.indexCount === 0) continue;
        const pack = manifest.materials[group.material];
        const material = createMeshMaterial(shared, manifest, pack, this.textures[pack.texture] ?? null, cardMm);
        const object = new THREE.Mesh(createMeshGeometry(buffers, group.indexStart, group.indexCount), material);
        setupColorObject(object, stream, bounds, shared);
        this.keep(object);
        objects.push(object);

        // The light mesh casts when the shadow map is finer than the finest voxels.
        const lightest = !asset.meshes.some((m) => m.lod > mesh.lod);
        if (lightest) {
          const depth = createMeshDepthMaterial(shared, manifest);
          const caster = new THREE.Mesh(createMeshGeometry(buffers, group.indexStart, group.indexCount), material);
          setupCaster(caster, this.nearStream, bounds, depth.material, shared, (camera) => {
            depth.push.value = this.texelMm * 1.5;
            return this.isNear(camera) ? this.meshCount : 0;
          });
          this.keep(caster, depth.material, this.casters);
          this.meshCasters.push(caster);
        }
      }
      this.draws[mesh.lod] = { objects, views: [{ stream, geometries: objects.map((o) => o.geometry) }] };
    }

    const voxels = createVoxelBuffer(asset.voxels);
    this.levels.forEach((level, i) => {
      const stream = new InstanceStream(capacity);
      const object = new THREE.Points(
        createVoxelGeometry(voxels, level),
        createVoxelMaterial(shared, manifest, level, asset.voxels),
      );
      setupColorObject(object, stream, bounds, shared);
      this.keep(object);
      this.draws[LEVEL_VOXEL0 + i] = { objects: [object], views: [{ stream, geometries: [object.geometry] }] };
    });

    const gaps = measureGaps(asset.voxels, this.levels[0], manifest);
    const caster = (stream: InstanceStream, level: PackVoxelLevel, near: boolean): VoxelCaster => {
      const depth = createVoxelDepthMaterial(shared, manifest, level, gaps);
      const finest = this.draws[LEVEL_VOXEL0]!.objects[0] as THREE.Points;
      const object = new THREE.Points(createVoxelGeometry(voxels, level), finest.material);
      const made: VoxelCaster = { object, uniforms: depth.level, count: 0 };
      setupCaster(object, stream, bounds, depth.material, shared, (camera) => (this.isNear(camera) === near ? made.count : 0));
      this.keep(object, depth.material, this.casters);
      return made;
    };
    this.nearCasters = this.levels.map((level) => caster(this.nearStream, level, true));
    this.farCaster = caster(this.farStream, this.levels[0], false);
  }

  private keep(object: THREE.Mesh | THREE.Points, extra?: THREE.Material, into = this.objects): void {
    object.visible = false;
    into.push(object);
    this.geometries.push(object.geometry);
    this.materials.push(object.material as THREE.Material);
    if (extra) this.materials.push(extra);
  }

  setBounds(bounds: THREE.Box3): void {
    for (const g of this.geometries) {
      g.boundingBox!.copy(bounds);
      bounds.getBoundingSphere(g.boundingSphere!);
    }
  }

  get capacity(): number {
    return this.nearStream.capacity;
  }

  get nearArray(): Float32Array {
    return this.nearStream.array;
  }

  get farArray(): Float32Array {
    return this.farStream.array;
  }

  /** A level as `view` sees it: the eye's geometry again, with instances of its own. */
  private viewOf(draw: LevelDraw, view: number): LevelView {
    let v = draw.views[view];
    if (!v) {
      const eye = draw.views[0]!;
      const stream = new InstanceStream(this.capacity);
      const geometries = eye.geometries.map((g) => {
        const copy = new THREE.InstancedBufferGeometry();
        for (const name of SHARED_ATTRIBUTES) if (g.hasAttribute(name)) copy.setAttribute(name, g.getAttribute(name));
        copy.setIndex(g.index);
        copy.setDrawRange(g.drawRange.start, g.drawRange.count);
        bindStream(copy, stream, g.boundingBox!);
        this.geometries.push(copy);
        return copy;
      });
      v = draw.views[view] = { stream, geometries };
    }
    return v;
  }

  /** Free the buffers of a mirror's view. What it shares with the eye's stays. */
  releaseView(view: number): void {
    const gone = new Set<THREE.BufferGeometry>();
    for (const draw of this.draws) {
      const v = view > 0 ? draw?.views[view] : undefined;
      if (!draw || !v) continue;
      draw.views[view] = undefined;
      v.geometries.forEach((g, i) => {
        if (draw.objects[i].geometry === g) {
          draw.objects[i].geometry = draw.views[0]!.geometries[i];
          draw.objects[i].visible = draw.views[0]!.stream.count > 0;
        }
        g.setIndex(null);
        for (const name of SHARED_ATTRIBUTES) g.deleteAttribute(name);
        g.dispose();
        gone.add(g);
      });
    }
    this.geometries = this.geometries.filter((g) => !gone.has(g));
  }

  levelArray(level: number, view = 0): Float32Array | null {
    const draw = this.draws[level];
    return draw ? this.viewOf(draw, view).stream.array : null;
  }

  /** Let `view` hold the first `count` instances of a level. Returns the number of draws. */
  setLevelCount(level: number, count: number, view = 0): number {
    const draw = this.draws[level];
    const v = draw?.views[view];
    if (!draw || !v) return 0;
    if (count > 0 || v.stream.count > 0) v.stream.commit(count);
    return count > 0 ? draw.objects.length : 0;
  }

  /** Draw what `view` holds. */
  show(view: number): void {
    for (const draw of this.draws) {
      if (!draw) continue;
      const v = draw.views[view];
      const some = v !== undefined && v.stream.count > 0;
      draw.objects.forEach((o, i) => {
        o.visible = some;
        if (some) o.geometry = v.geometries[i];
      });
    }
  }

  private isNear(camera: THREE.Camera): boolean {
    return this.nearCamera === null || camera === this.nearCamera;
  }

  private aimVoxels(caster: VoxelCaster, index: number, scale: number, texelMm: number): void {
    const level = this.levels[index];
    setVoxelRange(caster.object.geometry, level);
    caster.uniforms.uVegCell.value = level.cellMm;
    caster.uniforms.uVegPoint.value = level.sizeScale;
    // A voxel is a flat square at the cell's middle: move it behind the cell so
    // the leaves of its own cell stay lit.
    caster.uniforms.uVegPush.value = level.cellMm * scale * 0.8 + texelMm;
  }

  /**
   * Who casts into the near map: `nearArray` holds them by level code, `counts`
   * how many of each. `nearCamera`: see the field.
   */
  setNearCasters(counts: ArrayLike<number>, at: number, scale: number, texelMm: number, nearCamera: THREE.Camera | null): void {
    this.nearCamera = nearCamera;
    this.texelMm = texelMm;
    this.meshCount = counts[at + LEVEL_MESH1];
    for (const c of this.meshCasters) c.visible = this.meshCount > 0;
    let start = this.meshCount;
    this.nearCasters.forEach((c, i) => {
      c.count = counts[at + LEVEL_VOXEL0 + i];
      c.object.visible = c.count > 0;
      if (c.count > 0) {
        bindFrom(c.object.geometry, this.nearStream, start);
        this.aimVoxels(c, i, scale, texelMm);
      }
      start += c.count;
    });
    if (start > 0 || this.nearStream.count > 0) this.nearStream.commit(start);
  }

  /** How the first `count` of `farArray` cast into the map over everything; `fresh` when that array was written. */
  setFarCasters(count: number, level: number, scale: number, texelMm: number, fresh: boolean): void {
    this.farCaster.count = count;
    this.farCaster.object.visible = count > 0;
    if (fresh) this.farStream.commit(count);
    if (count > 0) this.aimVoxels(this.farCaster, level, scale, texelMm);
  }

  dispose(): void {
    // Geometries of one species share buffers, so they always go together.
    for (const g of this.geometries) g.dispose();
    for (const m of new Set(this.materials)) m.dispose();
    for (const t of this.textures) t.dispose();
    this.objects.length = this.casters.length = 0;
  }
}
