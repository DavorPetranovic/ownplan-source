// @vitest-environment jsdom
/** Drawing that does not wait for the graphics card's compiler: render/scene3d/programGate.ts and firstFrames.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { openProgramGate, programGateOf } from '../src/render/scene3d/programGate';
import { FirstFrames } from '../src/render/scene3d/firstFrames';
import { usePreparing } from '@state/preparing';

class FakeProgram {
  ready = false;
  usedTimes = 1;
  isReady = () => this.ready;
  getUniforms = () => 'uniforms';
}

/** What the gate uses of a renderer; a draw asks its program for the uniforms first, as three does. */
const fakeGl = () => {
  const programs: FakeProgram[] = [];
  const log: string[] = [];
  let target: object | null = null;
  const gl = {
    domElement: document.createElement('canvas'),
    info: { programs },
    autoClear: true,
    shadowMap: { autoUpdate: true },
    getRenderTarget: () => target,
    setRenderTarget: (t: object | null) => void (target = t),
    clear: () => void log.push(target ? 'clear picture' : 'clear screen'),
    compile: () => void log.push('compile'),
    render: () => void log.push('early'),
    renderBufferDirect: (p: FakeProgram) => {
      p.getUniforms();
      log.push(target ? 'into picture' : 'on screen');
    },
  };
  const program = (ready = false): FakeProgram => {
    const p = new FakeProgram();
    p.ready = ready;
    programs.push(p);
    return p;
  };
  const draw = (p: FakeProgram) => (gl.renderBufferDirect as (q: unknown) => void)(p);
  return { gl: gl as unknown as THREE.WebGLRenderer, raw: gl, program, draw, log };
};

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] }));
afterEach(() => void vi.useRealTimers());

describe('programGate', () => {
  it('leaves out a draw whose program is not ready, and draws it once it is', () => {
    const { gl, program, draw, log } = fakeGl();
    const gate = openProgramGate(gl);
    expect(programGateOf(gl)).toBe(gate);
    const p = program();
    expect(gate.run(() => draw(p))).toBe(false);
    expect([gate.left, gate.busy, log]).toEqual([1, true, []]);
    p.ready = true;
    expect(gate.busy).toBe(false);
    expect(gate.run(() => draw(p))).toBe(true);
    expect(log).toEqual(['on screen']);
  });

  it('waits as three does outside a run', () => {
    const { gl, program, draw, log } = fakeGl();
    openProgramGate(gl);
    draw(program());
    expect(log).toEqual(['on screen']);
  });

  it('keeps what the screen shows when something is missing, and still draws into pictures', () => {
    const { gl, raw, program, draw, log } = fakeGl();
    const gate = openProgramGate(gl);
    const [late, there] = [program(), program(true)];
    const frame = () => {
      raw.setRenderTarget({});
      draw(late);
      draw(there);
      raw.setRenderTarget(null);
      raw.clear();
      draw(there);
    };
    gate.run(frame, { hold: true });
    expect(log).toEqual(['into picture']);
  });

  it('passes other errors on and is shut after them', () => {
    const { gl, program, draw } = fakeGl();
    const gate = openProgramGate(gl);
    expect(() => gate.run(() => { throw new Error('broken'); })).toThrow('broken');
    const p = program();
    expect(() => draw(p)).not.toThrow();
  });

  it('takes a program that never says it is ready as it is after a minute', () => {
    const { gl, program, draw, log } = fakeGl();
    const gate = openProgramGate(gl);
    const p = program();
    expect(gate.busy).toBe(true);
    vi.advanceTimersByTime(61_000);
    expect(gate.busy).toBe(false);
    expect(gate.run(() => draw(p))).toBe(true);
    expect(log).toEqual(['on screen']);
  });

  it('tells what waits for a finished picture once, without holding a frame back or leaving a timer', () => {
    const { gl, program } = fakeGl();
    const gate = openProgramGate(gl);
    const p = program();
    const then = vi.fn();
    gate.whenFinished(then);
    expect([gate.awaited, vi.getTimerCount()]).toEqual([false, 0]);
    gate.frameDrawn(false);
    expect(vi.getTimerCount()).toBe(0);
    gate.frameDrawn(true);
    vi.advanceTimersByTime(300);
    expect(then).not.toHaveBeenCalled();
    p.ready = true;
    vi.advanceTimersByTime(300);
    expect(then).toHaveBeenCalledTimes(1);
    // The frame is complete already and only programs are under way.
    const q = program();
    gate.whenFinished(then);
    gate.whenFinished(vi.fn())();
    vi.advanceTimersByTime(300);
    q.ready = true;
    vi.advanceTimersByTime(300);
    expect(then).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('tells when the programs are there and leaves no timer behind', () => {
    const { gl, program } = fakeGl();
    const gate = openProgramGate(gl);
    const p = program();
    const then = vi.fn();
    gate.whenReady(then);
    gate.whenReady(vi.fn())();
    vi.advanceTimersByTime(300);
    expect(then).not.toHaveBeenCalled();
    p.ready = true;
    vi.advanceTimersByTime(300);
    expect(then).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a canvas that goes while programs are under way', () => {
  it('gives its memory back when they are there', () => {
    const { gl, raw, program } = fakeGl();
    const lose = vi.fn();
    Object.assign(raw, { forceContextLoss: lose });
    const gate = openProgramGate(gl);
    const p = program();
    gate.leaveWhenReady();
    gl.forceContextLoss();
    vi.advanceTimersByTime(500);
    expect(lose).not.toHaveBeenCalled();
    p.ready = true;
    vi.advanceTimersByTime(100);
    expect(lose).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the first frames of a canvas', () => {
  const setUp = () => {
    const f = fakeGl();
    const gate = openProgramGate(f.gl);
    const invalidate = vi.fn();
    /** The scenes drawn in place of the picture. */
    const drawn: THREE.Scene[] = [];
    const { render } = f.raw;
    Object.assign(f.raw, { render: (s: THREE.Scene) => (drawn.push(s), render()) });
    const frames = new FirstFrames(f.gl, gate, invalidate);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const frame = (p: FakeProgram, light: 'none' | 'part' | 'whole' = 'whole', daylight = true, by = frames) => {
      f.log.length = 0;
      drawn.length = 0;
      by.draw({ scene, camera, target: null, light, daylight, draw: () => f.draw(p) });
      return [...f.log];
    };
    const turn = () => {
      camera.position.x += 100;
      camera.updateMatrixWorld();
    };
    return { ...f, gate, invalidate, frames, frame, turn, scene, drawn };
  };
  const preparing = (gl: THREE.WebGLRenderer) => usePreparing.getState().views.get(gl.domElement)?.lacking === true;

  it('shows the plain model until a frame lacks nothing, then that frame, and rests', () => {
    const { gl, gate, program, frame, invalidate, frames } = setUp();
    expect(preparing(gl)).toBe(true);
    const p = program();
    expect(frame(p, 'none')).toEqual(['early']);
    expect(frame(p)).toEqual(['early']);
    expect(gate.whole).toBe(false);
    p.ready = true;
    vi.advanceTimersByTime(100);
    expect(invalidate).toHaveBeenCalledTimes(1);
    // What stands outside the view is asked for after it.
    expect(frame(p)).toEqual(['on screen', 'compile']);
    expect([gate.whole, preparing(gl), vi.getTimerCount()]).toEqual([true, false, 0]);
    frames.dispose();
  });

  it('shows a plain style as it is without the effects, on its own background', () => {
    const { gate, program, frame, frames, scene, drawn } = setUp();
    const p = program();
    expect(frame(p, 'whole', false)).toEqual(['early']);
    expect(drawn).toEqual([scene]);
    p.ready = true;
    expect(frame(p, 'whole', false)).toEqual(['on screen', 'compile']);
    // That picture had no realistic light: its first one still takes the early picture.
    expect(gate.lit).toBe(false);
    frames.dispose();
  });

  it('keeps the screen when realistic light is switched on again', () => {
    const { gl, gate, program, frame, turn, frames, invalidate, drawn, scene } = setUp();
    const p = program(true);
    frame(p);
    frames.dispose();
    const again = new FirstFrames(gl, gate, invalidate);
    expect(frame(p, 'none', true, again)).toEqual([]);
    expect(frame(p, 'part', true, again)).toEqual([]);
    expect(frame(p, 'whole', true, again)).toEqual(['on screen', 'compile']);
    again.dispose();
    // Turned meanwhile, with programs that are new: the early picture follows the mouse.
    const other = new FirstFrames(gl, gate, invalidate);
    const late = program();
    expect(frame(late, 'part', true, other)).toEqual([]);
    turn();
    expect(frame(late, 'part', true, other)).toEqual(['early']);
    expect(drawn[0]).not.toBe(scene);
    other.dispose();
    // New graphics memory has no programs.
    gl.domElement.dispatchEvent(new Event('webglcontextrestored'));
    expect(gate.lit).toBe(false);
  });

  it('waits for light that is not complete', () => {
    const { program, frame, frames, gl } = setUp();
    expect(frame(program(true), 'part')).toEqual(['early']);
    expect(preparing(gl)).toBe(true);
    frames.dispose();
    expect(preparing(gl)).toBe(false);
  });

  it('keeps a resting view when a new program is missing, and draws a turning one without it', () => {
    const { program, frame, turn, frames } = setUp();
    frame(program(true));
    const late = program();
    expect(frame(late)).toEqual([]);
    turn();
    expect(frame(late)).toEqual([]);
    expect(frame(program(true))).toEqual(['on screen']);
    frames.dispose();
  });

  it('does not show the complete frame after which the scene changes', () => {
    const { gate, program, frame, frames } = setUp();
    const p = program(true);
    frame(p);
    const change = vi.fn();
    gate.afterWhole(change);
    expect(frame(p)).toEqual([]);
    expect(change).toHaveBeenCalledTimes(1);
    expect(frame(p)).toEqual(['on screen']);
    frames.dispose();
  });

  it('lets go of whoever waits when the canvas goes', () => {
    const { gate, frames } = setUp();
    const then = vi.fn();
    gate.afterWhole(then);
    frames.dispose();
    expect(then).toHaveBeenCalledTimes(1);
    expect(gate.tells).toBe(false);
  });
});
