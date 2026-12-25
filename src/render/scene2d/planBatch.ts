/**
 * Plan 2D chunks (incremental scale stage 15; design section 6, "2D
 * batching"): display-only plan lines and flat fills of one layer draw as a
 * few objects per look (colour, width, dash, opacity, draw order) in place of
 * one drei `<Line>` or mesh per piece. React-free, so the chunking and the
 * geometry it hands the GPU are unit-tested against the per-piece path
 * (tests/planBatch.test.ts).
 *
 * - A **member** is one piece a view draws (a wall's outline, a dimension's
 *   tick, an object's symbol fill). It carries its look and its geometry in
 *   the batch's frame.
 * - Members of one look fill **chunks** of at most {@link CHUNK_MEMBERS}
 *   members; a chunk is ONE draw (`LineSegments2` or `Mesh`). A member whose
 *   geometry or look changed marks its chunk (and, on a look change, the chunk
 *   it joins) dirty; `flush()` rebuilds only dirty chunks, so an edit uploads
 *   the chunks of the touched pieces and leaves the rest of the plan's buffers
 *   alone. An unchanged member (equal values) marks nothing.
 * - The batch is per plan tile, so a chunk holds one storey's pieces: the
 *   (level, look) chunk of the design.
 *
 * Lines are built exactly as drei's `<Line>` builds them (LineGeometry's
 * polyline-to-segment pairs, LineSegments2's per-line cumulative dash
 * distances), so a batched line draws the same fragments as the per-piece
 * line it replaces.
 */
import * as THREE from 'three';
import { LineMaterial, LineSegments2, LineSegmentsGeometry } from 'three-stdlib';

export type P3 = [number, number, number];

/** Most members in one chunk: a touched member rebuilds at most this many members' geometry. */
export const CHUNK_MEMBERS = 128;

/** Batch counters since load (the stress driver and the tests read them). */
export const planBatchStats = { chunkBuilds: 0, memberSyncs: 0, memberSkips: 0 };

// ------------------------------------------------------------------ line geometry (drei parity)

/**
 * A line's segment pairs as drei `<Line>` hands them to the GPU: `segments`
 * keeps the point list as pairs (an odd last point is dropped, as the
 * interleaved stride of 6 drops it); a polyline becomes the pairs (p0,p1),
 * (p1,p2), ... as LineGeometry.setPositions builds them.
 */
export const lineSegmentArray = (points: readonly (readonly number[])[], segments: boolean): Float32Array => {
  if (segments) {
    const n = Math.floor(points.length / 2) * 2;
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const p = points[i];
      out[i * 3] = p[0];
      out[i * 3 + 1] = p[1];
      out[i * 3 + 2] = p[2] ?? 0;
    }
    return out;
  }
  const segs = Math.max(0, points.length - 1);
  const out = new Float32Array(segs * 6);
  for (let i = 0; i < segs; i++) {
    const a = points[i];
    const b = points[i + 1];
    out[i * 6] = a[0];
    out[i * 6 + 1] = a[1];
    out[i * 6 + 2] = a[2] ?? 0;
    out[i * 6 + 3] = b[0];
    out[i * 6 + 4] = b[1];
    out[i * 6 + 5] = b[2] ?? 0;
  }
  return out;
};

/**
 * Cumulative dash distances of one line's segments, as LineSegments2.computeLineDistances
 * computes them for that line alone (float32, starting at 0, carried across its segments).
 */
export const lineDistanceArray = (seg: Float32Array): Float32Array => {
  const n = seg.length / 6;
  const out = new Float32Array(2 * n);
  for (let i = 0, j = 0; i < n; i++, j += 2) {
    out[j] = j === 0 ? 0 : out[j - 1];
    const dx = seg[i * 6] - seg[i * 6 + 3];
    const dy = seg[i * 6 + 1] - seg[i * 6 + 4];
    const dz = seg[i * 6 + 2] - seg[i * 6 + 5];
    out[j + 1] = out[j] + Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  return out;
};

// ------------------------------------------------------------------ looks

/** What one batched line draws with: everything drei's `<Line>` hands its LineMaterial and object. */
export interface LineLook {
  color: string;
  lineWidth: number;
  dashed: boolean;
  dashSize: number;
  gapSize: number;
  transparent: boolean;
  opacity: number;
  renderOrder: number;
  /** Emphasis tier (0 plain, 1 preselected, 2 selected): a higher tier draws over a lower one at the same renderOrder. */
  tier?: number;
  /**
   * A caller key that stands for `lineWidth` (e.g. a pen weight at a plan scale): members with
   * the same key share a chunk while the zoom-driven pixel width changes, which then updates the
   * look's material in place instead of moving every member. Every member of a key must report
   * the same width in one commit.
   */
  widthKey?: string;
  /** False: the line writes no depth (a display-order unit behind the model, v106). Absent = true. */
  depthWrite?: boolean;
  /**
   * Draw at exactly `renderOrder` (v106 display order): no emphasis, kind or
   * look offset, so three orders the chunk by its z among the objects of the
   * same renderOrder, as the display order's units behind the model need.
   */
  exact?: boolean;
}

const lineLookKey = (l: LineLook): string =>
  `${l.color}|${l.widthKey !== undefined ? `k${l.widthKey}` : l.lineWidth}|${l.dashed ? `d${l.dashSize},${l.gapSize}` : ''}|${l.transparent ? 't' : ''}${l.opacity}|${l.renderOrder}|${l.tier ?? 0}${l.depthWrite === false ? '|nw' : ''}${l.exact ? '|x' : ''}`;

/** What one batched fill draws with (meshBasicMaterial, as the per-piece meshes). */
export interface FillLook {
  color: string;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
  renderOrder: number;
  /** The mesh's z (the per-piece meshes sat at `position={[0, 0, z]}` with z = 0 geometry). */
  z: number;
  /** Emphasis tier, as {@link LineLook.tier}. */
  tier?: number;
  /**
   * Painter layer inside the caller renderOrder (default 0): a fill of a higher layer draws over
   * one of a lower layer, ahead of the colour hash. A symbol gives each fill its index among the
   * symbol's fills, so its fills keep their item order (a tree's trunk dot over its canopy), as
   * the per-piece meshes (mount order) and the print path do. Layers from FILL_LAYERS - 1 on share
   * the top layer.
   */
  layer?: number;
  /** Draw at exactly `renderOrder` (v106 display order), as {@link LineLook.exact}. */
  exact?: boolean;
}

const fillLookKey = (l: FillLook): string =>
  `${l.color}|${l.opacity}|${l.transparent ? 't' : ''}${l.depthWrite ? 'w' : ''}|${l.renderOrder}|${l.z}|${l.tier ?? 0}|${l.layer ?? 0}${l.exact ? '|x' : ''}`;

// ------------------------------------------------------------------ draw order

/**
 * Spacing of the draw ranks inside one caller renderOrder. Callers use
 * renderOrders at least 0.1 apart (PlanCut2D's -1.9 ... -1.6 are the
 * closest), and a rank adds less than 6 steps, so a rank never reaches the
 * next caller value.
 */
export const DRAW_RANK_STEP = 1e-3;

/** FNV-1a of a look key, as a fraction in [0, 1). */
const keyFraction = (key: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
};

/**
 * The renderOrder a chunk object of a look draws with: the caller's
 * renderOrder, then the emphasis tier, then lines over fills, then (fills)
 * the painter layer, then a fixed order of looks (a hash of the look key). three sorts by renderOrder before
 * material and object ids (WebGLRenderLists painterSortStable,
 * reversePainterSortStable), so two different looks never fall through to
 * the ids, and the draw order of the looks depends on the looks alone: the
 * same after any edit history as after a fresh mount. Chunks of one look can
 * still tie, which draws the same pixels in either order.
 */
export const lookDrawRank = (renderOrder: number, tier: number, kind: 0 | 1, key: string, layer = 0): number =>
  renderOrder + (Math.min(2, Math.max(0, tier)) * 2 + kind + fillLayerFraction(layer, key)) * DRAW_RANK_STEP;

/** Painter layers a fill look can take inside one rank step (see {@link FillLook.layer}). */
export const FILL_LAYERS = 16;

/** The [0, 1) part of a rank: the layer first, then the look hash inside the layer's slot. */
const fillLayerFraction = (layer: number, key: string): number =>
  (Math.min(FILL_LAYERS - 1, Math.max(0, Math.floor(layer))) + keyFraction(key) * 0.999) / FILL_LAYERS;

// ------------------------------------------------------------------ chunked batch

interface Chunk<M> {
  members: Set<M>;
  obj: THREE.Object3D | null;
  dirty: boolean;
}

interface LookGroup<L, M> {
  key: string;
  look: L;
  material: THREE.Material;
  chunks: Chunk<M>[];
}

interface MemberBase<L> {
  lookKey: string | null;
  group: LookGroup<L, MemberBase<L>> | null;
  chunk: Chunk<MemberBase<L>> | null;
}

const sameArray = (a: ArrayLike<number> | null, b: ArrayLike<number> | null): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

abstract class ChunkedBatch<L, M extends MemberBase<L>> {
  /** Add this to the scene: every chunk object is its child, in the batch's frame. */
  readonly root = new THREE.Group();
  protected readonly groups = new Map<string, LookGroup<L, M>>();
  /** Called when a chunk turned dirty (the canvas asks for a frame). */
  onDirty: (() => void) | null = null;

  protected abstract keyOf(look: L): string;
  protected abstract makeMaterial(look: L): THREE.Material;
  /** Updates a look's material for a look with the same key (a width under a widthKey). */
  protected abstract refreshMaterial(group: LookGroup<L, M>, look: L): void;
  /** The merged geometry of a chunk's members (null = nothing to draw). */
  protected abstract buildGeometry(group: LookGroup<L, M>, members: M[]): THREE.BufferGeometry | null;
  /** A chunk's draw object around its first geometry; later rebuilds swap the geometry only. */
  protected abstract makeObject(group: LookGroup<L, M>, geometry: THREE.BufferGeometry): THREE.Object3D;

  private disposeObject(obj: THREE.Object3D): void {
    (obj as THREE.Mesh).geometry.dispose();
  }

  protected place(m: M, look: L, changed: boolean): void {
    const key = this.keyOf(look);
    if (m.lookKey === key && m.group) {
      this.refreshMaterial(m.group as unknown as LookGroup<L, M>, look);
      if (changed && m.chunk) this.markDirty(m.chunk as unknown as Chunk<M>);
      if (!changed) planBatchStats.memberSkips++;
      else planBatchStats.memberSyncs++;
      return;
    }
    planBatchStats.memberSyncs++;
    if (m.chunk) this.leave(m);
    let g = this.groups.get(key);
    if (!g) {
      g = { key, look, material: this.makeMaterial(look), chunks: [] };
      this.groups.set(key, g);
    } else this.refreshMaterial(g, look);
    let c = g.chunks.length ? g.chunks[g.chunks.length - 1] : null;
    if (!c || c.members.size >= CHUNK_MEMBERS) {
      c = { members: new Set(), obj: null, dirty: true };
      g.chunks.push(c);
    }
    c.members.add(m);
    m.lookKey = key;
    m.group = g as unknown as LookGroup<L, MemberBase<L>>;
    m.chunk = c as unknown as Chunk<MemberBase<L>>;
    this.markDirty(c);
  }

  private leave(m: M): void {
    const c = m.chunk as unknown as Chunk<M> | null;
    const g = m.group as unknown as LookGroup<L, M> | null;
    m.chunk = null;
    m.group = null;
    m.lookKey = null;
    if (!c || !g) return;
    c.members.delete(m);
    if (c.members.size > 0) {
      this.markDirty(c);
      return;
    }
    // An empty chunk leaves the scene now; an empty look drops its material.
    if (c.obj) {
      this.root.remove(c.obj);
      this.disposeObject(c.obj);
      c.obj = null;
    }
    g.chunks.splice(g.chunks.indexOf(c), 1);
    if (g.chunks.length === 0) {
      g.material.dispose();
      this.groups.delete(g.key);
    }
    this.onDirty?.();
  }

  private markDirty(c: Chunk<M>): void {
    if (!c.dirty) c.dirty = true;
    this.onDirty?.();
  }

  /** Removes a member (its view unmounted or stopped drawing it). */
  remove(m: M): void {
    if (m.chunk) this.leave(m);
  }

  /** Rebuilds every dirty chunk; returns how many were rebuilt. */
  flush(): number {
    let n = 0;
    for (const g of this.groups.values())
      for (const c of g.chunks) {
        if (!c.dirty) continue;
        c.dirty = false;
        n++;
        planBatchStats.chunkBuilds++;
        const geometry = this.buildGeometry(g, [...c.members]);
        if (!geometry) {
          if (c.obj) {
            this.root.remove(c.obj);
            this.disposeObject(c.obj);
            c.obj = null;
          }
        } else if (c.obj) {
          // Keep the object (its id and place in the scene); only its buffers change.
          const mesh = c.obj as THREE.Mesh;
          mesh.geometry.dispose();
          mesh.geometry = geometry;
        } else {
          c.obj = this.makeObject(g, geometry);
          this.root.add(c.obj);
        }
      }
    return n;
  }

  /** Chunks and members per look key (tests, dev). */
  census(): { looks: number; chunks: number; members: number } {
    let chunks = 0;
    let members = 0;
    for (const g of this.groups.values()) {
      chunks += g.chunks.length;
      for (const c of g.chunks) members += c.members.size;
    }
    return { looks: this.groups.size, chunks, members };
  }

  /** The look groups and their chunks' members, in draw-object order (tests). */
  chunksOf(): { key: string; members: M[]; obj: THREE.Object3D | null }[] {
    const out: { key: string; members: M[]; obj: THREE.Object3D | null }[] = [];
    for (const g of this.groups.values()) for (const c of g.chunks) out.push({ key: g.key, members: [...c.members], obj: c.obj });
    return out;
  }

  dispose(): void {
    for (const g of this.groups.values()) {
      for (const c of g.chunks) {
        if (c.obj) {
          this.root.remove(c.obj);
          this.disposeObject(c.obj);
        }
        for (const m of c.members) {
          m.chunk = null;
          m.group = null;
          m.lookKey = null;
        }
      }
      g.material.dispose();
    }
    this.groups.clear();
  }
}

// ------------------------------------------------------------------ lines

export interface LineMember extends MemberBase<LineLook> {
  seg: Float32Array | null;
  dist: Float32Array | null;
}

export const newLineMember = (): LineMember => ({ lookKey: null, group: null, chunk: null, seg: null, dist: null });

export class LineBatch extends ChunkedBatch<LineLook, LineMember> {
  protected keyOf(look: LineLook): string {
    return lineLookKey(look);
  }

  protected makeMaterial(look: LineLook): THREE.Material {
    const m = new LineMaterial();
    m.color.set(look.color);
    m.linewidth = look.lineWidth;
    if (look.dashed) {
      m.defines.USE_DASH = '';
      m.dashed = true;
      m.dashSize = look.dashSize;
      m.gapSize = look.gapSize;
    }
    m.transparent = look.transparent;
    m.opacity = look.opacity;
    if (look.depthWrite === false) m.depthWrite = false;
    m.needsUpdate = true;
    return m;
  }

  protected refreshMaterial(group: LookGroup<LineLook, LineMember>, look: LineLook): void {
    const m = group.material as LineMaterial;
    if (m.linewidth !== look.lineWidth) {
      m.linewidth = look.lineWidth;
      group.look = look;
      this.onDirty?.();
    }
  }

  protected buildGeometry(group: LookGroup<LineLook, LineMember>, members: LineMember[]): THREE.BufferGeometry | null {
    let n = 0;
    for (const m of members) n += m.seg ? m.seg.length : 0;
    if (n === 0) return null;
    const seg = new Float32Array(n);
    const dashed = group.look.dashed;
    const dist = dashed ? new Float32Array(n / 3) : null;
    let o = 0;
    let od = 0;
    for (const m of members) {
      if (!m.seg || m.seg.length === 0) continue;
      seg.set(m.seg, o);
      o += m.seg.length;
      if (dist && m.dist) {
        dist.set(m.dist, od);
        od += m.dist.length;
      }
    }
    const geom = new LineSegmentsGeometry();
    geom.setPositions(seg);
    if (dist) {
      const buf = new THREE.InstancedInterleavedBuffer(dist, 2, 1);
      geom.setAttribute('instanceDistanceStart', new THREE.InterleavedBufferAttribute(buf, 1, 0));
      geom.setAttribute('instanceDistanceEnd', new THREE.InterleavedBufferAttribute(buf, 1, 1));
    }
    return geom;
  }

  protected makeObject(group: LookGroup<LineLook, LineMember>, geometry: THREE.BufferGeometry): THREE.Object3D {
    const obj = new LineSegments2(geometry as LineSegmentsGeometry, group.material as LineMaterial);
    obj.renderOrder = group.look.exact ? group.look.renderOrder : lookDrawRank(group.look.renderOrder, group.look.tier ?? 0, 1, group.key);
    // Display only: picks go through the plan's hover pick, never these.
    obj.raycast = () => undefined;
    return obj;
  }

  /** Sets a member's line (points in the batch's frame, as drei `<Line>` takes them) and look. */
  setLine(m: LineMember, points: readonly (readonly number[])[], segments: boolean, look: LineLook): void {
    const seg = lineSegmentArray(points, segments);
    const changed = !sameArray(seg, m.seg) || (look.dashed && !m.dist);
    if (changed) {
      m.seg = seg;
      m.dist = look.dashed ? lineDistanceArray(seg) : null;
    }
    this.place(m, look, changed);
  }
}

// ------------------------------------------------------------------ fills

export interface FillMember extends MemberBase<FillLook> {
  pos: Float32Array | null;
  index: Uint32Array | null;
}

export const newFillMember = (): FillMember => ({ lookKey: null, group: null, chunk: null, pos: null, index: null });

export class FillBatch extends ChunkedBatch<FillLook, FillMember> {
  protected keyOf(look: FillLook): string {
    return fillLookKey(look);
  }

  protected makeMaterial(look: FillLook): THREE.Material {
    return new THREE.MeshBasicMaterial({ color: look.color, transparent: look.transparent, opacity: look.opacity, depthWrite: look.depthWrite });
  }

  protected refreshMaterial(): void {
    /* every fill look value is in its key */
  }

  protected buildGeometry(_group: LookGroup<FillLook, FillMember>, members: FillMember[]): THREE.BufferGeometry | null {
    let nv = 0;
    let ni = 0;
    for (const m of members) {
      if (!m.pos || !m.index) continue;
      nv += m.pos.length;
      ni += m.index.length;
    }
    if (ni === 0) return null;
    const pos = new Float32Array(nv);
    const index = new Uint32Array(ni);
    let ov = 0;
    let oi = 0;
    for (const m of members) {
      if (!m.pos || !m.index) continue;
      pos.set(m.pos, ov);
      const base = ov / 3;
      for (let i = 0; i < m.index.length; i++) index[oi + i] = m.index[i] + base;
      ov += m.pos.length;
      oi += m.index.length;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    return g;
  }

  protected makeObject(group: LookGroup<FillLook, FillMember>, geometry: THREE.BufferGeometry): THREE.Object3D {
    const mesh = new THREE.Mesh(geometry, group.material);
    mesh.position.z = group.look.z;
    mesh.renderOrder = group.look.exact
      ? group.look.renderOrder
      : lookDrawRank(group.look.renderOrder, group.look.tier ?? 0, 0, group.key, group.look.layer ?? 0);
    mesh.frustumCulled = false;
    mesh.raycast = () => undefined;
    return mesh;
  }

  /** Sets a member's triangles (positions in the batch's frame, local indices) and look. */
  setFill(m: FillMember, pos: Float32Array, index: Uint32Array, look: FillLook): void {
    const changed = !sameArray(pos, m.pos) || !sameArray(index, m.index);
    if (changed) {
      m.pos = pos;
      m.index = index;
    }
    this.place(m, look, changed);
  }
}
