/**
 * The shapes of blades, seed heads and flowers: thousands of them in rank order,
 * up to 23 MB in all. Every grass of one owner draws with the same ones, and
 * only the owner frees them, whatever is shown or hidden at that time.
 */
import * as THREE from 'three';
import { ENGINE_FLAGS } from '../gpu/draw';
import { headShape } from './headShader';

export interface Template {
  position: THREE.BufferAttribute;
  head?: THREE.BufferAttribute;
  index: THREE.BufferAttribute;
  /** Indices per blade. */
  perBlade: number;
}

/** Draws nothing: what has it is set up by the renderer and left out of the picture. */
const UNSEEN = new THREE.MeshBasicMaterial({ visible: false });

export class BladeShapes {
  /**
   * Must be in the scene with what draws the shapes. It has a geometry per shape
   * that holds the shape alone: the renderer frees the buffers of a geometry it
   * has met, and a batch of blades cannot say whether it is the last one.
   */
  readonly keeper = new THREE.Group();
  private readonly shapes = new Map<string, Template>();

  constructor() {
    this.keeper.name = 'blade-shapes';
  }

  get size(): number {
    return this.shapes.size;
  }

  /** The shape of that name, made when first asked for. */
  take(name: string, make: () => Template): Template {
    let t = this.shapes.get(name);
    if (!t) {
      this.shapes.set(name, (t = make()));
      const g = new THREE.BufferGeometry();
      g.setIndex(t.index);
      g.setAttribute('position', t.position);
      if (t.head) g.setAttribute('aHead', t.head);
      const m = new THREE.Mesh(g, UNSEEN);
      m.frustumCulled = false;
      m.matrixAutoUpdate = false;
      m.raycast = () => {};
      Object.assign(m.userData, ENGINE_FLAGS);
      this.keeper.add(m);
    }
    return t;
  }

  /** Frees every shape. Whatever drew with them must be gone. */
  dispose(): void {
    for (const m of this.keeper.children) (m as THREE.Mesh).geometry.dispose();
    this.keeper.clear();
    this.keeper.removeFromParent();
    this.shapes.clear();
  }
}

/** Strips of blades in rank order; position = (height share, side, index). */
export function bladeTemplate(segs: number, count: number): Template {
  const verts = 2 * segs + 1;
  const tris = 2 * segs - 1;
  const pos = new Float32Array(count * verts * 3);
  const idx = new Uint32Array(count * tris * 3);
  let p = 0;
  let q = 0;
  for (let b = 0; b < count; b++) {
    const base = b * verts;
    for (let s = 0; s < segs; s++) {
      pos.set([s / segs, -1, b, s / segs, 1, b], p);
      p += 6;
      const a = base + 2 * s;
      if (s < segs - 1) {
        idx.set([a, a + 1, a + 3, a, a + 3, a + 2], q);
        q += 6;
      } else {
        idx.set([a, a + 1, a + 2], q);
        q += 3;
      }
    }
    pos.set([1, 0, b], p);
    p += 3;
  }
  return { position: new THREE.BufferAttribute(pos, 3), index: new THREE.BufferAttribute(idx, 1), perBlade: tris * 3 };
}

/** A stem with a head; `simple` is the same size in few triangles. */
export function headTemplate(layer: 'seed' | 'flower', count: number, simple: boolean): Template {
  const { position: pos, head, index: idx } = headShape(layer, simple);
  const verts = pos.length / 2;
  const position = new Float32Array(count * verts * 3);
  const heads = new Float32Array(count * verts * 4);
  const index = new Uint32Array(count * idx.length);
  for (let b = 0; b < count; b++) {
    for (let v = 0; v < verts; v++) position.set([pos[2 * v], pos[2 * v + 1], b], (b * verts + v) * 3);
    heads.set(head, b * verts * 4);
    for (let i = 0; i < idx.length; i++) index[b * idx.length + i] = idx[i] + b * verts;
  }
  return {
    position: new THREE.BufferAttribute(position, 3),
    head: new THREE.BufferAttribute(heads, 4),
    index: new THREE.BufferAttribute(index, 1),
    perBlade: idx.length,
  };
}
