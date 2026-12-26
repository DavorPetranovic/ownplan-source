/** Development only. Run on a loaded, single 3D view with ?bench=orbit.
 * No model or project writes. GPU readback serialises each measured frame.
 */
import * as THREE from 'three';
import type { RootState } from '@react-three/fiber';
import { quality3dOf, useLight3dPrefs } from '@state/realLight';
import { renderScaleOf } from '../../src/render/scene3d/renderScale';
import { markSheets, SHEET_ATTRIBUTE } from '../../src/render/scene3d/mirrorSheets';
import { viewLoading } from '../../src/render/picture/stillFrame';

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const report = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const pct = (fraction: number) => Number(sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(2));
  return { n: values.length, medianMs: pct(0.5), p95Ms: pct(0.95) };
};

// Exercise the actual glass classifier on a detached copy. One batch slot
// moves 10 mm on each sample. An unbatched mesh is one element.
const edits = (scene: THREE.Scene) => {
  const meshes: THREE.Mesh[] = [];
  scene.traverseVisible((item) => {
    const m = item as THREE.Mesh;
    if (m.isMesh && m.geometry.hasAttribute(SHEET_ATTRIBUTE) && m.geometry.hasAttribute('position')) meshes.push(m);
  });
  const count = (m: THREE.Mesh) => m.geometry.getAttribute('position').count;
  const source = meshes.sort((a, b) => count(b) - count(a))[0];
  if (!source) return null;
  const g = source.geometry.clone();
  const copy = new THREE.Mesh(g, source.material);
  copy.matrixWorld.copy(source.matrixWorld);
  try {
    const p = g.getAttribute('position');
    const slots = g.getAttribute('batchSlot');
    const slot = slots?.getX(0);
    const ids = [];
    for (let i = 0; i < p.count; i++) if (!slots || slots.getX(i) === slot) ids.push(i);
    const samples: number[] = [];
    markSheets(copy);
    for (let i = 0; i < 35; i++) {
      for (const id of ids) p.setZ(id, p.getZ(id) + 10);
      p.needsUpdate = true;
      const t = performance.now();
      markSheets(copy);
      if (i >= 5) samples.push(performance.now() - t);
    }
    return { meshes: meshes.length, vertices: p.count, moved: ids.length, ...report(samples) };
  } finally {
    g.dispose();
  }
};

async function run(get: () => RootState, status: (label: string) => void, cancelled: () => boolean) {
  const { gl, camera, scene, advance, frameloop, setFrameloop, invalidate, controls } = get();
  const orbit = controls as unknown as { target: THREE.Vector3; update(): void };
  if (!orbit?.target || !gl.domElement.isConnected || viewLoading()) throw new Error('Let the 3D view finish loading first.');
  const p = camera.position.clone();
  const target = orbit.target.clone();
  const up = camera.up.clone().normalize();
  const offset = p.clone().sub(target);
  const ctx = gl.getContext();
  const pixel = new Uint8Array(4);
  const prefs = useLight3dPrefs.getState();
  const width = ctx.drawingBufferWidth, height = ctx.drawingBufferHeight;
  const times: number[] = [], cadence: number[] = [], scales: Record<string, number> = {};
  let previous = 0;
  const draw = async (angle: number) => {
    const tick = await frame();
    if (cancelled() || ctx.isContextLost() || document.hidden || get().camera !== camera ||
      width !== ctx.drawingBufferWidth || height !== ctx.drawingBufferHeight) throw new Error('Benchmark interrupted. Keep this view visible and unchanged.');
    const start = performance.now();
    camera.position.copy(offset).applyAxisAngle(up, angle).add(target);
    orbit.update();
    advance(tick / 1000, false);
    ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, pixel);
    const elapsed = performance.now() - start;
    const interval = tick - previous;
    previous = tick;
    return { elapsed, interval, scale: renderScaleOf(gl) };
  };
  try {
    setFrameloop('never');
    status('Warming up…');
    const path = (i: number, n: number) => 0.24 * Math.sin(2 * Math.PI * i / n);
    for (let i = 1; i <= 24; i++) await draw(path(i, 24));
    status('Measuring 90 frames…');
    for (let i = 1; i <= 90; i++) {
      const { elapsed, interval, scale } = await draw(path(i, 90));
      times.push(elapsed);
      cadence.push(interval);
      scales[scale] = (scales[scale] ?? 0) + 1;
    }
    status('Checking settled view…');
    const end = performance.now();
    let still = await draw(0);
    while ((performance.now() - end < 500 || still.scale < 1 || viewLoading()) && performance.now() - end < 15000) still = await draw(0);
    if (still.scale !== 1 || viewLoading()) throw new Error('The view did not settle at full resolution.');
    const settled: number[] = [];
    for (let i = 0; i < 10; i++) settled.push((await draw(0)).elapsed);
    return { width, height, gpu: prefs.gpu, setting: prefs.quality, profile: quality3dOf(prefs), scales,
      orbit: report(times), interval: report(cadence), fps: Number((1000 * cadence.length / cadence.reduce((a, b) => a + b, 0)).toFixed(1)),
      rest: { scale: still.scale, ...report(settled) }, glassEdit: edits(scene) };
  } finally {
    camera.position.copy(p);
    orbit.target.copy(target);
    orbit.update();
    setFrameloop(frameloop);
    invalidate();
  }
}

export const attachBenchmark = (get: () => RootState) => {
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;inset:auto 12px 24px auto;z-index:100000;background:#192224;color:#fff;padding:10px;border-radius:8px;max-width:min(420px,90vw);font:13px/1.5 monospace';
  const button = document.createElement('button');
  const text = document.createElement('div');
  button.textContent = 'Benchmark 3D view';
  button.style.cssText = 'background:#defe97;color:#151718;padding:6px 14px;border-radius:6px';
  text.setAttribute('role', 'status');
  const status = (label: string) => { text.textContent = label; };
  let closed = false;
  button.onclick = async () => {
    button.disabled = true;
    try {
      const result = await run(get, status, () => closed);
      status(JSON.stringify(result));
    } catch (e) {
      status(String(e));
    } finally {
      button.disabled = false;
    }
  };
  panel.append(button, text);
  document.body.append(panel);
  return () => { closed = true; panel.remove(); };
};
