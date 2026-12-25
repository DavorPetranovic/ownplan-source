/**
 * Shadow pass budget (incremental scale stage 17, decision 8): shadows switch
 * off by themselves when the shadow pass costs more than its share of a
 * frame; the Shadows toggle stays, and turning it back on wins for the rest
 * of the session (displayPrefs `shadowsAutoOff`).
 *
 * The cost of a frame's shadow pass is measured where it is spent:
 * - CPU: the time three's `shadowMap.render` takes (draw submission of every
 *   castShadow mesh into the depth map) plus the sun's walk over the scene's
 *   meshes to fit its frustum (ShadowSun);
 * - GPU load: the triangles the shadow pass draws (`info.render.triangles`
 *   over that call), a proxy for the depth-map fill the browser does not time.
 *
 * {@link ShadowBudgetMonitor} keeps the last few shadowed frames and reports
 * over budget when their median passes either limit, so one slow frame (a
 * load, a GC) never switches shadows off.
 */
import type * as THREE from 'three';

export interface ShadowBudget {
  /** CPU ms per frame the shadow pass may take. */
  ms: number;
  /** Triangles per frame the shadow pass may draw. */
  triangles: number;
  /** Frames whose median is judged. */
  frames: number;
}

/** Half of a 60 Hz frame for the shadow pass on the CPU; 8M triangles into the depth map. */
export const DEFAULT_SHADOW_BUDGET: ShadowBudget = { ms: 8, triangles: 8_000_000, frames: 12 };

export interface ShadowSample {
  ms: number;
  triangles: number;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

export class ShadowBudgetMonitor {
  private samples: ShadowSample[] = [];
  constructor(readonly budget: ShadowBudget = DEFAULT_SHADOW_BUDGET) {}

  /** Forget every sample (shadows toggled, a new model). */
  reset(): void {
    this.samples = [];
  }

  /** Add one shadowed frame; returns the medians when the window is full and over budget, else null. */
  push(s: ShadowSample): ShadowSample | null {
    this.samples.push(s);
    if (this.samples.length > this.budget.frames) this.samples.shift();
    if (this.samples.length < this.budget.frames) return null;
    const ms = median(this.samples.map((x) => x.ms));
    const triangles = median(this.samples.map((x) => x.triangles));
    return ms > this.budget.ms || triangles > this.budget.triangles ? { ms, triangles } : null;
  }
}

/** What the wrapped shadow pass measured in the renderer's last frame. */
export interface ShadowPassMeter {
  /** Shadow passes run since the meter was installed. */
  passes: number;
  /** The last pass: CPU ms and triangles. */
  last: ShadowSample;
}

const meters = new WeakMap<THREE.WebGLRenderer, ShadowPassMeter>();

/**
 * Times `gl.shadowMap.render` (once per renderer): CPU ms and the triangles
 * it adds to `info.render`. Returns the renderer's meter.
 */
export const meterShadowPass = (gl: THREE.WebGLRenderer): ShadowPassMeter => {
  let m = meters.get(gl);
  if (m) return m;
  const meter: ShadowPassMeter = { passes: 0, last: { ms: 0, triangles: 0 } };
  m = meter;
  meters.set(gl, meter);
  const sm = gl.shadowMap as THREE.WebGLShadowMap & { render: (...a: unknown[]) => void };
  const orig = sm.render;
  if (typeof orig !== 'function') return meter;
  sm.render = function (this: unknown, ...a: unknown[]) {
    // A render call that draws no shadow map (a scene without a shadow-casting
    // light, such as an overlay or gizmo render in the same frame, or shadows
    // off) returns at once; it must not replace the frame's real pass. Before
    // this check the browser run on a heavily furnished project read 0 triangles every
    // frame (the later empty pass overwrote the real one).
    const lights = a[0];
    const s = sm as unknown as { enabled?: boolean; autoUpdate?: boolean; needsUpdate?: boolean };
    if ((Array.isArray(lights) && lights.length === 0) || s.enabled === false || (s.autoUpdate === false && s.needsUpdate === false)) return orig.apply(this, a);
    const t0 = performance.now();
    const tri0 = gl.info?.render?.triangles ?? 0;
    try {
      return orig.apply(this, a);
    } finally {
      meter.passes++;
      meter.last = { ms: performance.now() - t0, triangles: (gl.info?.render?.triangles ?? 0) - tri0 };
    }
  };
  return meter;
};
