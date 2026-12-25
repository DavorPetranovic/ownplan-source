/**
 * Stage 17 guard: shadows switch off on budget (decision 8) and the toggle wins.
 * - The monitor judges the median of a window of frames: one slow frame never
 *   trips it, a sustained cost over either limit (CPU ms or triangles) does.
 * - The meter times three's shadow pass and counts the triangles it adds.
 * - displayPrefs: a suspension turns the effective shadows off without
 *   touching the saved preference; any toggle ends it and disarms the
 *   automatic switch for the session.
 */
import './ui/indexedDBStub';
import { beforeEach, describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { DEFAULT_SHADOW_BUDGET, ShadowBudgetMonitor, meterShadowPass } from '../src/render/scene3d/shadowBudget';
import { useDisplayPrefs } from '@state/displayPrefs';

describe('shadow budget (stage 17)', () => {
  beforeEach(() => useDisplayPrefs.setState({ shadowsAutoOff: false, shadowsAutoOffArmed: true }));

  it('judges the median of a full window', () => {
    const m = new ShadowBudgetMonitor({ ms: 8, triangles: 1000, frames: 5 });
    // Not full yet, then one spike in a cheap window: under budget.
    for (let i = 0; i < 4; i++) expect(m.push({ ms: 1, triangles: 10 })).toBeNull();
    expect(m.push({ ms: 500, triangles: 1e9 })).toBeNull();
    // Sustained CPU cost over budget.
    for (let i = 0; i < 2; i++) m.push({ ms: 20, triangles: 10 });
    expect(m.push({ ms: 20, triangles: 10 })).toEqual({ ms: 20, triangles: 10 });
    // Triangles alone trip it too.
    m.reset();
    for (let i = 0; i < 4; i++) expect(m.push({ ms: 1, triangles: 5000 })).toBeNull();
    expect(m.push({ ms: 1, triangles: 5000 })).toEqual({ ms: 1, triangles: 5000 });
    expect(DEFAULT_SHADOW_BUDGET.frames).toBeGreaterThan(1);
  });

  it('meters the shadow pass once per renderer', () => {
    const info = { render: { triangles: 0 } };
    const gl = {
      info,
      shadowMap: {
        render() {
          info.render.triangles += 1234;
        },
      },
    } as unknown as THREE.WebGLRenderer;
    const meter = meterShadowPass(gl);
    expect(meterShadowPass(gl)).toBe(meter);
    gl.shadowMap.render({} as never, {} as never, {} as never);
    gl.shadowMap.render({} as never, {} as never, {} as never);
    expect(meter.passes).toBe(2);
    expect(meter.last.triangles).toBe(1234);
    expect(meter.last.ms).toBeGreaterThanOrEqual(0);
    // A second render in the same frame with no shadow-casting light (an overlay
    // scene) leaves the real pass's sample alone (seen in the browser, stage 17).
    gl.shadowMap.render([] as never, {} as never, {} as never);
    expect(meter.passes).toBe(2);
    expect(meter.last.triangles).toBe(1234);
    (gl.shadowMap as unknown as { enabled: boolean }).enabled = false;
    gl.shadowMap.render([{}] as never, {} as never, {} as never);
    expect(meter.passes).toBe(2);
  });

  it('a suspension keeps the saved preference, and any toggle ends it for the session', () => {
    const p = () => useDisplayPrefs.getState();
    p().setShadows3d(true);
    expect(p().suspendShadows()).toBe(true);
    expect(p().shadowsAutoOff).toBe(true);
    expect(p().shadows3d).toBe(true);
    // Twice in a row is one suspension.
    expect(p().suspendShadows()).toBe(false);
    // The user turns shadows on again: the suspension ends and never fires again.
    p().setShadows3d(true);
    expect(p().shadowsAutoOff).toBe(false);
    expect(p().suspendShadows()).toBe(false);
    expect(p().shadowsAutoOff).toBe(false);
  });

  it('a toggle before any suspension keeps the switch armed', () => {
    const p = () => useDisplayPrefs.getState();
    p().setShadows3d(false);
    p().setShadows3d(true);
    expect(p().shadowsAutoOffArmed).toBe(true);
    expect(p().suspendShadows()).toBe(true);
  });
});
