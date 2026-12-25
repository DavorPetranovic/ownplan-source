/**
 * The texture store of imported models (lane T): one reference-counted,
 * budgeted store of THREE textures shared by every 3D tile, keyed on the
 * embedded image content.
 *
 * Before this module a 32-entry LRU held the textures and disposed the oldest
 * when a 33rd arrived, even while a placement still drew it (the part went
 * blank, then decoded again, then evicted another: flicker past 32 textures).
 * A project furnished from a large imported model library carries hundreds of textures, so the store has no
 * count cap. Instead:
 *
 * - **References.** Each layer of a 3D tile that draws textures holds a
 *   {@link TextureLease} (`useTextureLease`: imported models, and the layers
 *   drawing material textures); the leases of one tile share its tile number
 *   ({@link TextureStore.tileOf}), so an image two layers draw counts as the
 *   one GPU copy it is. A render pass calls `begin`, `get` once per
 *   textured part it draws (one "user": a full-detail placement part, or a
 *   part of an instanced LOD class), then `end`. A texture stays alive while
 *   any lease holds it; an unreferenced texture is disposed after a grace
 *   period ({@link TEXTURE_GRACE_MS}), so a re-render or a tile remount does
 *   not upload it again.
 * - **Resolution levels.** Each content has up to three levels: full (as
 *   stored, at most 2048 px), half and quarter, made lazily from the stored
 *   bytes by `createImageBitmap` in halves (the browser decodes off the main
 *   thread; each pixel is the mean of the four it covers). LOD classes (the simplified level) always draw the
 *   quarter level.
 * - **Budget.** GPU bytes are w x h x 4 x 4/3 (mipmaps) per level and per tile
 *   that draws it (each tile is its own WebGL context and uploads its own
 *   copy). While the plan's bytes fit the budget ({@link DEFAULT_TEXTURE_BUDGET},
 *   `?texBudget=<MB>`) every full-detail placement draws its full level. Past
 *   it, {@link planTextureLevels} steps contents down, farthest first: every
 *   one to half before any goes to quarter; the nearest keep full the longest,
 *   and a content the selected placement draws always stays full.
 * - **Never blank.** A user whose planned level is still being made gets the
 *   closest level that exists (higher resolution first) and holds it until the
 *   planned one arrives. Only a content with no level made yet draws untextured.
 *
 * The plan and the store are pure TypeScript (no React, no WebGL): the maker
 * that turns bytes into textures is injected, so tests drive the store with a
 * fake maker and a manual clock. `window.__caddTextures` exposes the shared
 * store (`stats()`) in development.
 */
import * as THREE from 'three';
import { decodeBinary, type EmbeddedTexture } from '@core/index';
import { drawScaled } from '@state/import3d/shrinkImage';
import { PHONE } from '@state/phone';

/** 0 = full (as stored), 1 = half, 2 = quarter. */
export type TexLevel = 0 | 1 | 2;
export const TEX_LEVEL_NAMES = ['full', 'half', 'quarter'] as const;

/** Default shared budget: 1024 MB of texture memory across all 3D tiles, 192 MB on a phone (`?texBudget=<MB>` overrides). */
export const DEFAULT_TEXTURE_BUDGET = (PHONE ? 192 : 1024) * 1024 * 1024;
/** An unreferenced texture lives this long before it is disposed (ms). */
export const TEXTURE_GRACE_MS = 2000;
/** Levels made at once (each decode holds a full image in memory). */
export const TEXTURE_LOADS_AT_ONCE = 4;

/** Pixel size of a level (halved per level, rounded, at least 1). */
export const levelSize = (w: number, h: number, level: TexLevel): [number, number] => {
  const d = 2 ** level;
  return [Math.max(1, Math.round(w / d)), Math.max(1, Math.round(h / d))];
};

/** GPU bytes of one copy of a level: RGBA8 plus a third for the mipmap chain. */
export const textureBytes = (w: number, h: number, level: TexLevel): number => {
  const [a, b] = levelSize(w, h, level);
  return Math.ceil((a * b * 4 * 4) / 3);
};

// --- Image header sizes (PNG and JPEG, no decode) ---------------------------

/** Width and height read from a PNG or JPEG header, or null. */
export const imageSize = (b: Uint8Array): { w: number; h: number } | null => {
  // PNG: signature, then the IHDR chunk (width and height big-endian at 16 and 20).
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
    const h = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    return w > 0 && h > 0 ? { w, h } : null;
  }
  // JPEG: walk the marker segments to the first start-of-frame.
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = (b[i + 2] << 8) | b[i + 3];
      const sof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
      if (sof) {
        const h = (b[i + 5] << 8) | b[i + 6];
        const w = (b[i + 7] << 8) | b[i + 8];
        return w > 0 && h > 0 ? { w, h } : null;
      }
      i += 2 + len;
    }
  }
  return null;
};

/** The pixel size of an embedded image from its header (a prefix of the base64 first). */
export const embeddedImageSize = (t: EmbeddedTexture): { w: number; h: number } | null => {
  try {
    const head = t.data.length > 65536 ? imageSize(decodeBinary(t.data.slice(0, 65536))) : null;
    return head ?? imageSize(decodeBinary(t.data));
  } catch {
    return null;
  }
};

// --- The level plan (pure) --------------------------------------------------

/** One user of a content: where it is from its tile's camera, and what it draws. */
export interface TexDemand {
  /** The tile the user draws in (the leases of one tile share it). */
  tile: number;
  /** Distance from that tile's camera (mm). */
  dist: number;
  /** Always full (a part of the selected placement). */
  force?: boolean;
  /** Fixed at the quarter level (a simplified LOD class). */
  quarter?: boolean;
}

export interface TexContentDemand {
  key: string;
  w: number;
  h: number;
  demands: readonly TexDemand[];
}

export interface TexPlan {
  /** The level of every content that has full-detail users. */
  levels: Map<string, TexLevel>;
  /** GPU bytes of the plan, one copy per tile drawing a level. */
  bytes: number;
  /** GPU bytes with every full-detail user at full. */
  wanted: number;
  /** Contents stepped down to half and to quarter. */
  half: number;
  quarter: number;
}

interface Costed {
  c: TexContentDemand;
  full: number;
  qTiles: Set<number>;
  fTiles: Set<number>;
  dist: number;
  force: boolean;
}

/** GPU bytes of a content drawn at `level` by its full-detail users (plus its quarter users). */
const costAt = (x: Costed, level: TexLevel): number => {
  let n = textureBytes(x.c.w, x.c.h, level) * x.fTiles.size;
  const q = textureBytes(x.c.w, x.c.h, 2);
  for (const t of x.qTiles) if (level !== 2 || !x.fTiles.has(t)) n += q;
  return n;
};

/**
 * The level of every content: all full while the plan fits the budget; else
 * the non-forced contents step down to half, farthest first (by their nearest
 * user), until it fits; then, if it still does not fit, to quarter, farthest
 * first. Ties break on the key, so the plan is deterministic.
 */
export const planTextureLevels = (contents: readonly TexContentDemand[], budget: number): TexPlan => {
  const levels = new Map<string, TexLevel>();
  const costed: Costed[] = [];
  let total = 0;
  for (const c of contents) {
    const x: Costed = { c, full: 0, qTiles: new Set(), fTiles: new Set(), dist: Infinity, force: false };
    for (const d of c.demands) {
      if (d.quarter) x.qTiles.add(d.tile);
      else {
        x.fTiles.add(d.tile);
        if (d.dist < x.dist) x.dist = d.dist;
        if (d.force) x.force = true;
      }
    }
    x.full = costAt(x, 0);
    total += x.full;
    if (x.fTiles.size > 0) {
      levels.set(c.key, 0);
      costed.push(x);
    }
  }
  const wanted = total;
  let half = 0;
  let quarter = 0;
  if (total > budget) {
    const order = costed.filter((x) => !x.force).sort((a, b) => b.dist - a.dist || (a.c.key < b.c.key ? -1 : a.c.key > b.c.key ? 1 : 0));
    for (const target of [1, 2] as const) {
      for (const x of order) {
        if (total <= budget) break;
        const from = levels.get(x.c.key)!;
        total += costAt(x, target) - costAt(x, from);
        levels.set(x.c.key, target);
        if (target === 1) half++;
        else {
          half--;
          quarter++;
        }
      }
    }
  }
  return { levels, bytes: total, wanted, half, quarter };
};

// --- The store --------------------------------------------------------------

/** Turns embedded bytes into textures (the browser maker, or a fake in tests). */
export interface TextureMaker {
  size(tex: EmbeddedTexture): { w: number; h: number } | null;
  /** The texture of `level`, `w` x `h` pixels (the level's own size). */
  make(tex: EmbeddedTexture, level: TexLevel, w: number, h: number): Promise<THREE.Texture>;
}

interface Slot {
  content: Content;
  level: TexLevel;
  state: 'queued' | 'loading' | 'ready' | 'failed';
  texture: THREE.Texture | null;
  bytes: number;
  refs: number;
  /** When the last reference went (null: referenced, or never handed out). */
  idleSince: number | null;
}

interface Content {
  key: string;
  tex: EmbeddedTexture;
  w: number;
  h: number;
  slots: [Slot | null, Slot | null, Slot | null];
  /** The plan's level for its full-detail users (null: none). */
  planned: TexLevel | null;
  /** Levels the plan wants made and kept. */
  wanted: Set<TexLevel>;
  /** Nearest user (load priority). */
  dist: number;
  /** Forgotten (no level, no user): a fresh entry replaces it. */
  dropped?: boolean;
}

export interface TexUse {
  /** World position of the user (the placement's origin). */
  pos: readonly [number, number, number];
  force?: boolean;
  quarter?: boolean;
}

export interface TextureStoreOptions {
  budget?: number;
  graceMs?: number;
  loadsAtOnce?: number;
  now?: () => number;
  /** Runs `fn` soon (flush after a pass). Default: a zero timeout. */
  defer?: (fn: () => void) => void;
  /** Runs `fn` after `ms` (the grace sweep). Default: setTimeout. */
  timer?: (fn: () => void, ms: number) => void;
}

export interface TextureStats {
  budget: number;
  /** Textures alive (made) per level. */
  alive: { full: number; half: number; quarter: number };
  /** Levels being made or queued. */
  loading: number;
  /** Bytes of the alive textures, one copy each. */
  bytes: number;
  /** Bytes the tiles draw: each tile's distinct textures, summed over tiles (GPU copies). */
  drawnBytes: number;
  /** The plan's bytes and what everything at full would take. */
  plannedBytes: number;
  wantedBytes: number;
  contents: number;
  /** References held by leases (one per drawn part or LOD class). */
  references: number;
  tiles: number;
  /** Contents stepped down by the budget, now. */
  stepDowns: { half: number; quarter: number };
  /** Totals since the page opened. */
  disposals: number;
  loads: number;
  plans: number;
  failed: number;
}

const LEVEL_FALLBACK: Record<TexLevel, TexLevel[]> = { 0: [0, 1, 2], 1: [1, 0, 2], 2: [2, 1, 0] };

export class TextureStore {
  budget: number;
  readonly graceMs: number;
  private readonly loadsAtOnce: number;
  private readonly now: () => number;
  private readonly defer: (fn: () => void) => void;
  private readonly timer: (fn: () => void, ms: number) => void;
  private byData = new Map<string, Map<string, Content>>();
  private byObject = new WeakMap<EmbeddedTexture, Content>();
  private leases = new Set<TextureLease>();
  private queue: Slot[] = [];
  private inFlight = 0;
  private listeners = new Set<() => void>();
  private flushPending = false;
  private sweepAt = Infinity;
  private loadedSinceNotify = false;
  private nextTile = 1;
  private tiles = new WeakMap<object, number>();
  private nextKey = 0;
  private last: TexPlan = { levels: new Map(), bytes: 0, wanted: 0, half: 0, quarter: 0 };
  private counters = { disposals: 0, loads: 0, plans: 0, failed: 0 };

  constructor(
    private readonly maker: TextureMaker,
    opts: TextureStoreOptions = {},
  ) {
    this.budget = opts.budget ?? DEFAULT_TEXTURE_BUDGET;
    this.graceMs = opts.graceMs ?? TEXTURE_GRACE_MS;
    this.loadsAtOnce = opts.loadsAtOnce ?? TEXTURE_LOADS_AT_ONCE;
    this.now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.defer = opts.defer ?? ((fn) => void setTimeout(fn, 0));
    this.timer = opts.timer ?? ((fn, ms) => void setTimeout(fn, ms));
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /**
   * A new lease. `tile` is the number of the 3D tile it draws in
   * ({@link tileOf}); without one the lease is a tile of its own.
   */
  lease(tile?: number): TextureLease {
    return new TextureLease(this, tile ?? this.nextTile++);
  }

  /**
   * The tile number of `owner` (a tile's WebGL renderer): the same number for
   * every layer of that tile, so the plan and the statistics count one GPU
   * copy per tile of an image several of its layers draw.
   */
  tileOf(owner: object): number {
    let n = this.tiles.get(owner);
    if (n === undefined) this.tiles.set(owner, (n = this.nextTile++));
    return n;
  }

  setBudget(bytes: number): void {
    this.budget = bytes;
    this.markDirty();
  }

  /** Whether the last plan had to step contents down (camera moves then re-plan). */
  get pressured(): boolean {
    return this.last.wanted > this.budget;
  }

  /** The last plan's level of a content (tests). */
  plannedLevel(tex: EmbeddedTexture): TexLevel | null {
    return this.find(tex)?.planned ?? null;
  }

  // --- internal API for leases ---

  /** @internal */ leaseOpened(l: TextureLease): void {
    this.leases.add(l);
  }
  /** @internal */ leaseClosed(l: TextureLease): void {
    this.leases.delete(l);
    this.markDirty();
  }

  /** @internal The content of an embedded texture (made on first sight). */
  content(tex: EmbeddedTexture): Content {
    const hit = this.find(tex);
    if (hit) return hit;
    const wrap = tex.wrap ?? 'repeat';
    let inner = this.byData.get(tex.data);
    if (!inner) this.byData.set(tex.data, (inner = new Map()));
    // The same image could be referenced with different sampler wraps by two defs.
    const size = this.maker.size(tex);
    const c: Content = {
      key: `t${this.nextKey++}`,
      tex,
      w: size?.w ?? 1024,
      h: size?.h ?? 1024,
      slots: [null, null, null],
      planned: null,
      wanted: new Set(),
      dist: Infinity,
    };
    inner.set(wrap, c);
    this.byObject.set(tex, c);
    return c;
  }

  private find(tex: EmbeddedTexture): Content | undefined {
    const hit = this.byObject.get(tex);
    if (hit && !hit.dropped) return hit;
    const c = this.byData.get(tex.data)?.get(tex.wrap ?? 'repeat');
    if (c) this.byObject.set(tex, c);
    return c;
  }

  /** @internal The ready slot to draw for a user wanting `level` (closest level that exists). */
  pick(c: Content, level: TexLevel): Slot | null {
    for (const l of LEVEL_FALLBACK[level]) {
      const s = c.slots[l];
      if (s && s.state === 'ready') return s;
    }
    return null;
  }

  /** @internal */ retain(s: Slot, n: number): boolean {
    if (s.state !== 'ready' || !s.texture) return false;
    s.refs += n;
    s.idleSince = null;
    return true;
  }

  /** @internal */ release(s: Slot, n: number): void {
    s.refs -= n;
    if (s.refs > 0) return;
    s.refs = 0;
    s.idleSince = this.now();
    this.armSweep(s.idleSince + this.graceMs);
  }

  /** @internal A lease finished a pass or moved its camera: plan again soon. */
  markDirty(): void {
    if (this.flushPending) return;
    this.flushPending = true;
    this.defer(() => this.flush());
  }

  /**
   * Plan the levels from every lease's last pass, queue the levels the plan
   * wants, drop queued ones it no longer wants, and tell the tiles when what
   * they should draw changed (a level planned differently or newly made).
   */
  flush(): void {
    this.flushPending = false;
    const demands = new Map<Content, TexDemand[]>();
    for (const l of this.leases)
      for (const [c, list] of l.demandsOf())
        for (const d of list) {
          let arr = demands.get(c);
          if (!arr) demands.set(c, (arr = []));
          arr.push(d);
        }
    const plan = planTextureLevels(
      [...demands].map(([c, ds]) => ({ key: c.key, w: c.w, h: c.h, demands: ds })),
      this.budget,
    );
    this.counters.plans++;
    let changed = this.loadedSinceNotify;
    this.loadedSinceNotify = false;
    for (const c of this.allContents()) {
      const ds = demands.get(c);
      const planned = ds ? plan.levels.get(c.key) ?? null : null;
      if (planned !== c.planned) changed = true;
      c.planned = planned;
      c.wanted = new Set();
      c.dist = Infinity;
      if (planned !== null) c.wanted.add(planned);
      if (ds)
        for (const d of ds) {
          if (d.quarter) c.wanted.add(2);
          else if (d.force) c.dist = -Infinity;
          else if (d.dist < c.dist) c.dist = d.dist;
        }
      for (const l of c.wanted) {
        if (c.slots[l]) continue;
        const s: Slot = { content: c, level: l, state: 'queued', texture: null, bytes: textureBytes(c.w, c.h, l), refs: 0, idleSince: null };
        c.slots[l] = s;
        this.queue.push(s);
      }
    }
    this.last = plan;
    this.pump();
    this.sweep();
    if (changed) for (const fn of [...this.listeners]) fn();
  }

  private *allContents(): Iterable<Content> {
    for (const inner of this.byData.values()) yield* inner.values();
  }

  /** Start queued levels, nearest content first, a few at a time. */
  private pump(): void {
    // Queued levels nobody wants any more are dropped before they start.
    this.queue = this.queue.filter((s) => {
      if (s.content.wanted.has(s.level)) return true;
      s.content.slots[s.level] = null;
      this.forget(s.content);
      return false;
    });
    if (this.inFlight >= this.loadsAtOnce || this.queue.length === 0) return;
    this.queue.sort((a, b) => a.content.dist - b.content.dist || b.level - a.level);
    while (this.inFlight < this.loadsAtOnce && this.queue.length > 0) {
      const s = this.queue.shift()!;
      s.state = 'loading';
      this.inFlight++;
      const c = s.content;
      const [w, h] = levelSize(c.w, c.h, s.level);
      let p: Promise<THREE.Texture>;
      try {
        p = this.maker.make(c.tex, s.level, w, h);
      } catch (e) {
        p = Promise.reject(e);
      }
      p.then(
        (t) => this.loaded(s, t),
        () => this.loaded(s, null),
      );
    }
  }

  private loaded(s: Slot, t: THREE.Texture | null): void {
    this.inFlight--;
    this.counters.loads++;
    if (!t) {
      // Not tried again while wanted (no retry loop); swept like an idle level once unwanted.
      s.state = 'failed';
      s.idleSince = this.now();
      this.counters.failed++;
    } else {
      s.state = 'ready';
      s.texture = t;
      // An image whose header could not be read: its real size now.
      const img = t.image as { width?: number; height?: number } | null;
      if (s.level === 0 && img?.width && img.height && (img.width !== s.content.w || img.height !== s.content.h)) {
        s.content.w = img.width;
        s.content.h = img.height;
        s.bytes = textureBytes(img.width, img.height, 0);
      }
      s.idleSince = this.now();
      this.armSweep(s.idleSince + this.graceMs);
      if (s.content.wanted.has(s.level)) this.loadedSinceNotify = true;
    }
    this.markDirty();
  }

  private armSweep(at: number): void {
    if (at >= this.sweepAt) return;
    this.sweepAt = at;
    this.timer(() => {
      this.sweepAt = Infinity;
      this.sweep();
    }, Math.max(0, at - this.now()));
  }

  /** Dispose every level nobody references or wants whose grace period is over. */
  sweep(): void {
    const now = this.now();
    let next = Infinity;
    for (const c of [...this.allContents()]) {
      for (const s of c.slots) {
        if (!s || s.refs > 0 || s.idleSince === null || c.wanted.has(s.level)) continue;
        if (s.state !== 'ready' && s.state !== 'failed') continue;
        const due = s.idleSince + this.graceMs;
        if (due > now) {
          next = Math.min(next, due);
          continue;
        }
        s.texture?.dispose();
        if (s.texture) this.counters.disposals++;
        s.texture = null;
        c.slots[s.level] = null;
      }
      this.forget(c);
    }
    if (next < Infinity) this.armSweep(next);
  }

  /** Drop a content with no level and no users. */
  private forget(c: Content): void {
    if (c.slots.some((s) => s) || c.wanted.size > 0) return;
    for (const l of this.leases) if (l.uses(c)) return;
    const inner = this.byData.get(c.tex.data);
    inner?.delete(c.tex.wrap ?? 'repeat');
    if (inner && inner.size === 0) this.byData.delete(c.tex.data);
    this.byObject.delete(c.tex);
    // Other objects of equal content may still point at it in the WeakMap.
    c.dropped = true;
  }

  /** @internal Every made texture with its level and bytes (tests). */
  aliveTextures(): { texture: THREE.Texture; level: TexLevel; bytes: number; refs: number; key: string; wanted: boolean }[] {
    const out = [];
    for (const c of this.allContents())
      for (const s of c.slots)
        if (s && s.state === 'ready' && s.texture)
          out.push({ texture: s.texture, level: s.level, bytes: s.bytes, refs: s.refs, key: c.key, wanted: c.wanted.has(s.level) });
    return out;
  }

  /** @internal The last plan (tests). */
  lastPlan(): TexPlan {
    return this.last;
  }

  /** @internal A content's key (tests). */
  keyOf(tex: EmbeddedTexture): string | null {
    return this.find(tex)?.key ?? null;
  }

  stats(): TextureStats {
    const alive = { full: 0, half: 0, quarter: 0 };
    let bytes = 0;
    let loading = 0;
    let references = 0;
    let contents = 0;
    for (const c of this.allContents()) {
      contents++;
      for (const s of c.slots) {
        if (!s) continue;
        if (s.state === 'queued' || s.state === 'loading') loading++;
        if (s.state !== 'ready' || !s.texture) continue;
        alive[TEX_LEVEL_NAMES[s.level]]++;
        bytes += s.bytes;
        references += s.refs;
      }
    }
    // One GPU copy per tile of each level its leases hold.
    const perTile = new Map<number, Set<Slot>>();
    for (const l of this.leases) {
      let set = perTile.get(l.tile);
      if (!set) perTile.set(l.tile, (set = new Set()));
      for (const s of l.heldSlots()) set.add(s);
    }
    let drawnBytes = 0;
    for (const set of perTile.values()) for (const s of set) drawnBytes += s.bytes;
    return {
      budget: this.budget,
      alive,
      loading,
      bytes,
      drawnBytes,
      plannedBytes: this.last.bytes,
      wantedBytes: this.last.wanted,
      contents,
      references,
      tiles: perTile.size,
      stepDowns: { half: this.last.half, quarter: this.last.quarter },
      ...this.counters,
    };
  }
}

/**
 * One layer's hold on the store, in one tile (`useTextureLease`). Each pass
 * (`begin`, `get` per textured part, `end`) replaces the textures the tile
 * holds and the users it reports to the plan; the previous pass's textures
 * are released only at `end`, so nothing the tile drew goes while it renders.
 */
export class TextureLease {
  private held = new Map<Slot, number>();
  private next: Map<Slot, number> | null = null;
  private demands = new Map<Content, TexUse[]>();
  private nextDemands: Map<Content, TexUse[]> | null = null;
  private open = false;
  private parked: Map<Slot, number> | null = null;
  private eye: [number, number, number] = [0, 0, 0];

  constructor(
    private readonly store: TextureStore,
    readonly tile: number,
  ) {}

  /** The tile's camera position; with `replan`, a move re-plans while the budget is under pressure. */
  setEye(x: number, y: number, z: number, replan = true): void {
    if (this.eye[0] === x && this.eye[1] === y && this.eye[2] === z) return;
    this.eye = [x, y, z];
    if (replan && this.open && this.store.pressured) this.store.markDirty();
  }

  begin(): void {
    this.parked = null;
    if (!this.open) {
      this.open = true;
      this.store.leaseOpened(this);
    }
    if (this.next) for (const [s, n] of this.next) this.store.release(s, n);
    this.next = new Map();
    this.nextDemands = new Map();
  }

  /** The texture to draw for one user now (null: no level of it made yet). */
  get(tex: EmbeddedTexture, use: TexUse): THREE.Texture | null {
    if (!this.next || !this.nextDemands) throw new Error('TextureLease.get outside begin/end');
    const c = this.store.content(tex);
    let list = this.nextDemands.get(c);
    if (!list) this.nextDemands.set(c, (list = []));
    list.push(use);
    const level: TexLevel = use.quarter ? 2 : c.planned ?? 0;
    const s = this.store.pick(c, level);
    if (!s || !this.store.retain(s, 1)) return null;
    this.next.set(s, (this.next.get(s) ?? 0) + 1);
    return s.texture;
  }

  end(): void {
    if (!this.next || !this.nextDemands) return;
    const prev = this.held;
    this.held = this.next;
    this.next = null;
    this.demands = this.nextDemands;
    this.nextDemands = null;
    for (const [s, n] of prev) this.store.release(s, n);
    this.store.markDirty();
  }

  dispose(): void {
    if (this.next) for (const [s, n] of this.next) this.store.release(s, n);
    this.next = null;
    this.nextDemands = null;
    for (const [s, n] of this.held) this.store.release(s, n);
    // Kept for `attach`: a remount without a new render draws these again.
    this.parked = this.held;
    this.held = new Map();
    if (this.open) {
      this.open = false;
      this.store.leaseClosed(this);
    }
  }

  /** Mount effect: after a `dispose` without a new render (StrictMode), take back what was drawn. */
  attach(): void {
    const parked = this.parked;
    this.parked = null;
    if (!parked || this.open) return;
    this.open = true;
    this.store.leaseOpened(this);
    for (const [s, n] of parked) if (this.store.retain(s, n)) this.held.set(s, (this.held.get(s) ?? 0) + n);
    // A content nobody used while the tile was closed was dropped: look each one up again.
    const demands = new Map<Content, TexUse[]>();
    for (const [c, uses] of this.demands) {
      const now = this.store.content(c.tex);
      demands.set(now, [...(demands.get(now) ?? []), ...uses]);
    }
    this.demands = demands;
    this.store.markDirty();
  }

  /** @internal The users of the last pass, measured from the tile's camera now. */
  demandsOf(): Map<Content, TexDemand[]> {
    const out = new Map<Content, TexDemand[]>();
    if (!this.open) return out;
    const [ex, ey, ez] = this.eye;
    for (const [c, uses] of this.demands)
      out.set(
        c,
        uses.map((u) => {
          const dx = u.pos[0] - ex;
          const dy = u.pos[1] - ey;
          const dz = u.pos[2] - ez;
          return { tile: this.tile, dist: Math.sqrt(dx * dx + dy * dy + dz * dz), ...(u.force ? { force: true } : {}), ...(u.quarter ? { quarter: true } : {}) };
        }),
      );
    return out;
  }
  /** @internal */ uses(c: Content): boolean {
    return this.demands.has(c) || !!this.nextDemands?.has(c);
  }
  /** @internal The levels this lease holds. */
  heldSlots(): Iterable<Slot> {
    return this.held.keys();
  }
  /** @internal The textures this tile holds (tests). */
  heldTextures(): THREE.Texture[] {
    return [...this.held.keys()].map((s) => s.texture!).filter(Boolean);
  }
}

// --- The browser maker and the shared store ---------------------------------

const WRAPPING: Record<string, THREE.Wrapping> = {
  repeat: THREE.RepeatWrapping,
  clamp: THREE.ClampToEdgeWrapping,
  mirror: THREE.MirroredRepeatWrapping,
};

/**
 * A texture for an image source: top-origin UVs (flipY false, the glTF
 * convention; the decode flips FBX / OBJ / 3DS UVs to match, decodePartUvs),
 * sRGB, the sampler's wrap.
 */
const textureOf = (source: TexImageSource | ImageBitmap | HTMLCanvasElement, tex: EmbeddedTexture): THREE.Texture => {
  const t = new THREE.Texture(source as THREE.Texture['image']);
  t.flipY = false;
  t.colorSpace = THREE.SRGBColorSpace;
  // Floors and terrain are seen at a slant (three caps this at what the card does).
  t.anisotropy = 8;
  // Absent = repeat, the glTF DEFAULT sampler, not three's clamp default:
  // tiling UVs (bark and the like) run far outside [0,1] and rely on it.
  t.wrapS = WRAPPING[tex.wrap ?? 'repeat'];
  t.wrapT = WRAPPING[tex.wrap ?? 'repeat'];
  t.needsUpdate = true;
  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) t.addEventListener('dispose', () => source.close());
  return t;
};

/**
 * Decode (and scale) an embedded image off the main thread with `createImageBitmap`; a canvas when resizing is not supported.
 * A colour tag in the file (PNG gamma, an ICC profile) is left alone: in a normal or roughness map it would change the
 * numbers. A colour image is stored without one, or with the tag of sRGB, which says what it is drawn as anyway (importImages.ts).
 */
export const browserTextureMaker: TextureMaker = {
  size: embeddedImageSize,
  async make(tex, level, w, h) {
    const blob = new Blob([decodeBinary(tex.data) as BlobPart], { type: tex.mime });
    const base: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'none' as ImageOrientation };
    if (level === 0) return textureOf(await createImageBitmap(blob, base), tex);
    // `low` reads between the two nearest pixels, which at an exact half is their mean; `high` sharpens instead and keeps
    // the noise. So the image first takes the size that halves exactly (a pixel or two off its own), then goes down.
    const at = (from: Blob | ImageBitmap, k: number): Promise<ImageBitmap> => createImageBitmap(from, { ...base, resizeWidth: w << k, resizeHeight: h << k, resizeQuality: 'low' });
    let image: ImageBitmap | null = null;
    try {
      image = await at(blob, level);
      for (let k = level - 1; k >= 0; k--) {
        const half: ImageBitmap = await at(image, k);
        image.close();
        image = half;
      }
      return textureOf(image, tex);
    } catch {
      image?.close();
      const full = await createImageBitmap(blob, base);
      const drawn = drawScaled(full, w, h);
      full.close();
      if (!drawn) throw new Error('no canvas to scale an image on');
      return textureOf(drawn.canvas, tex);
    }
  },
};

/** The page's budget: `?texBudget=<MB>` in the URL, else the default. */
export const pageTextureBudget = (): number => {
  if (typeof window === 'undefined') return DEFAULT_TEXTURE_BUDGET;
  const raw = new URLSearchParams(window.location.search).get('texBudget');
  const v = raw === null ? NaN : Number(raw);
  return Number.isFinite(v) && v >= 0 ? v * 1024 * 1024 : DEFAULT_TEXTURE_BUDGET;
};

let shared: TextureStore | null = null;
/** The texture store every 3D tile shares. */
export const sharedTextureStore = (): TextureStore => {
  if (!shared) {
    shared = new TextureStore(browserTextureMaker, { budget: pageTextureBudget() });
    if (import.meta.env?.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddTextures = shared;
  }
  return shared;
};
