/**
 * Drawing that does not wait for the graphics card's compiler. No React.
 *
 * A browser that has never shown a realistic view compiles some hundred shader
 * programs for it, the larger ones a second or more each. three asks for each
 * program at its first draw and the page stands still until it is there, so
 * they come one after another. The browser can compile them side by side and
 * say when each is ready (KHR_parallel_shader_compile): inside `run`, a draw
 * whose program is not ready only asks for it and is left out, and the page
 * goes on. What was drawn then is incomplete, so nothing of it goes to the
 * screen (`hold`), and whoever keeps a result draws it again.
 *
 * Outside `run`, and in a browser that cannot say when a program is ready,
 * three draws and waits as it always did.
 */
import type * as THREE from 'three';

/** What of three's WebGLProgram is used here. */
interface Program {
  isReady(): boolean;
  getUniforms(): unknown;
  usedTimes: number;
}

/** Thrown by a program that is not ready, before three has touched anything for the draw. */
const WAIT = Symbol('program not ready');
/** How often the programs under way are asked for, ms. */
const POLL_MS = 30;
/** When none has said it is ready for so long (a driver that never does), a program is taken as it is: three waits for it. They may stand in line (linkQueue.ts). */
const LONGEST_MS = 60_000;

const gates = new WeakMap<THREE.WebGLRenderer, ProgramGate>();

export class ProgramGate {
  /** Draws left out in the last `run`. */
  left = 0;
  /** Whether the last frame lacked nothing (firstFrames.ts). What is drawn from a frame, or with it, waits for that. */
  whole = false;
  /** Whether this canvas has shown a complete picture in realistic light: the programs of the next one are there. */
  lit = false;
  /** What a frame is made of and could not be drawn yet, by whoever draws it. */
  readonly owed = new Set<object>();
  private framed = false;
  private readonly onWhole = new Set<() => void>();
  private readonly onFinished = new Set<() => void>();
  /** Told, while someone waits for programs, how many of those asked for are ready. */
  onCount: ((ready: number, all: number) => void) | null = null;
  private all = 0;
  private open = false;
  private hold = false;
  /** Programs under way, and since when. */
  private readonly pending = new Map<Program, number>();
  /** When one was last found ready. */
  private heardAt = 0;
  private timer = 0;
  private waiting = new Set<() => void>();

  constructor(private readonly gl: THREE.WebGLRenderer) {
    const draw = gl.renderBufferDirect;
    gl.renderBufferDirect = (...args) => {
      if (this.hold && this.left > 0 && gl.getRenderTarget() === null) return;
      try {
        draw.apply(gl, args);
      } catch (e) {
        if (e !== WAIT) throw e;
        this.left++;
      }
    };
    // A browser shows the last picture on until the next drawing to the screen; a clear counts as one.
    const clear = gl.clear;
    gl.clear = (...args) => {
      if (this.hold && gl.getRenderTarget() === null) return;
      clear.apply(gl, args);
    };
    this.watch();
    // three has new lists by then: its own listener is the older one.
    gl.domElement.addEventListener('webglcontextrestored', () => {
      this.pending.clear();
      this.lit = false;
      this.watch();
    });
  }

  /** Programs that are still being compiled. */
  get busy(): boolean {
    const now = performance.now();
    for (const [p, since] of this.pending) {
      const ready = p.isReady();
      if (ready) this.heardAt = now;
      if (ready || now - Math.max(since, this.heardAt) > LONGEST_MS) this.pending.delete(p);
    }
    return this.pending.size > 0;
  }

  /** The picture being drawn lacks something already: it will be drawn again. */
  get lacks(): boolean {
    return this.open && this.left > 0;
  }

  /**
   * Draws without waiting for programs; true when nothing was left out.
   * `hold`: from the first draw left out on, the screen keeps what it shows.
   * `lacking`: something else is missing already.
   */
  run(draw: () => void, { hold = false, lacking = false } = {}): boolean {
    // Within another run: part of that one.
    if (this.open) {
      const before = this.left;
      draw();
      return this.left === before;
    }
    this.left = lacking ? 1 : 0;
    this.open = true;
    this.hold = hold;
    try {
      draw();
    } finally {
      this.open = false;
      this.hold = false;
    }
    return this.left === 0;
  }

  /** Asks for the programs of everything in `scene`, also what the camera does not see now, as drawn into `target`. */
  askFor(scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null): void {
    const before = this.gl.getRenderTarget();
    this.gl.setRenderTarget(target);
    try {
      this.gl.compile(scene, camera);
    } finally {
      this.gl.setRenderTarget(before);
    }
  }

  /** Calls `then` after the next frame with nothing left out, in a canvas that {@link tells}. Returns what calls it off. */
  afterWhole(then: () => void): () => void {
    this.onWhole.add(then);
    return () => void this.onWhole.delete(then);
  }

  /** Whether someone waits for a complete frame. */
  get awaited(): boolean {
    return this.onWhole.size > 0;
  }

  /** Whether this canvas tells of its frames. */
  get tells(): boolean {
    return this.framed;
  }

  /** Frames are told of from now on. */
  framesBegin(): void {
    this.framed = true;
  }

  /** The frame that was just drawn: complete or not. */
  frameDrawn(whole: boolean): void {
    this.whole = whole;
    if (!whole) return;
    this.finish();
    const now = [...this.onWhole];
    this.onWhole.clear();
    for (const then of now) then();
  }

  /** No more frames are told of. */
  framesEnd(): void {
    this.whole = this.framed = false;
    const now = [...this.onWhole];
    this.onWhole.clear();
    for (const then of now) then();
  }

  /**
   * Calls `then` once, when a frame has been complete and no program is under way: for what is drawn after the
   * picture and asks for a frame itself. It holds back no frame, and no timer runs before that frame.
   * Returns what calls it off.
   */
  whenFinished(then: () => void): () => void {
    this.onFinished.add(then);
    if (this.whole) this.finish();
    return () => void this.onFinished.delete(then);
  }

  private finish(): void {
    if (!this.onFinished.size) return;
    this.whenReady(() => {
      const now = [...this.onFinished];
      this.onFinished.clear();
      for (const then of now) then();
    });
  }

  /** Calls `then` once, when a frame has been complete, no program is under way and `and` holds. Returns what calls it off. */
  afterSettled(then: () => void, and: () => boolean): () => void {
    const timer = setInterval(() => {
      if (!this.whole || this.busy || this.awaited || !and()) return;
      clearInterval(timer);
      then();
    }, 200);
    return () => clearInterval(timer);
  }

  /**
   * The canvas gives its graphics memory back only when no program is under way: the browser would hold the page
   * until they are all compiled.
   */
  leaveWhenReady(): void {
    const { gl } = this;
    const lose = gl.forceContextLoss;
    gl.forceContextLoss = () => void this.whenReady(() => lose.call(gl));
  }

  /** Calls `then` once, as soon as no program is under way. Returns what calls it off. */
  whenReady(then: () => void): () => void {
    this.waiting.add(then);
    if (!this.timer) this.timer = window.setTimeout(this.poll, POLL_MS);
    return () => void this.waiting.delete(then);
  }

  private readonly poll = (): void => {
    this.timer = 0;
    if (!this.waiting.size) return;
    const { busy } = this;
    this.onCount?.(this.all - this.pending.size, this.all);
    if (busy) {
      this.timer = window.setTimeout(this.poll, POLL_MS);
      return;
    }
    const now = [...this.waiting];
    this.waiting.clear();
    for (const then of now) then();
  };

  /** Follows the programs three makes, from its own list of them. */
  private watch(): void {
    const list = this.gl.info.programs as unknown as Program[] | null;
    if (!list) return;
    list.push = (...programs: Program[]): number => {
      for (const p of programs) this.take(p);
      return Array.prototype.push.apply(list, programs);
    };
  }

  private take(p: Program): void {
    // Kept for as long as the canvas lives: what is drawn anew with the same source finds it compiled.
    p.usedTimes++;
    this.all++;
    if (p.isReady()) return;
    this.pending.set(p, performance.now());
    const own = p.getUniforms;
    p.getUniforms = () => {
      if (this.open && this.pending.has(p) && !p.isReady()) throw WAIT;
      p.getUniforms = own;
      return own.call(p);
    };
  }
}

/** The gate of a canvas, put in at the first call. */
export const openProgramGate = (gl: THREE.WebGLRenderer): ProgramGate => {
  let g = gates.get(gl);
  if (!g) gates.set(gl, (g = new ProgramGate(gl)));
  return g;
};

/** The gate of a canvas that has one: a picture for a sheet is drawn without, and waits. */
export const programGateOf = (gl: THREE.WebGLRenderer): ProgramGate | null => gates.get(gl) ?? null;
