/** On a computer with few cores the shader programs are compiled a few at a time, and one that is needed does not wait. */
import { describe, expect, it, vi } from 'vitest';
import { COMPLETION_STATUS, queueLinks, spareSmallComputers } from '../src/render/scene3d/linkQueue';

const LINK_STATUS = 0x8b82;
const context = (parallel = true) => {
  const linked: string[] = [];
  const ready = new Set<string>();
  const canvas = new EventTarget();
  const gl = {
    canvas,
    getExtension: () => (parallel ? {} : null),
    linkProgram: (p: string) => void linked.push(p),
    // Of one that was never linked the browser says that it is ready.
    getProgramParameter: (p: string, what: number) => (what === COMPLETION_STATUS ? !linked.includes(p) || ready.has(p) : true),
    useProgram: vi.fn(),
    getProgramInfoLog: () => '',
    getUniformLocation: () => null,
    getAttribLocation: () => 0,
  };
  const real = gl as unknown as WebGL2RenderingContext;
  return { gl: real, linked, ready, canvas, isReady: (p: string) => real.getProgramParameter(p as WebGLProgram, COMPLETION_STATUS), link: (...ps: string[]) => ps.forEach((p) => real.linkProgram(p as WebGLProgram)) };
};

describe('programs on a small computer', () => {
  it('are compiled two at a time, and a waiting one is not ready', () => {
    const { gl, linked, ready, isReady, link } = context();
    queueLinks(gl, 2);
    link('a', 'b', 'c', 'd');
    expect(linked).toEqual(['a', 'b']);
    expect(['a', 'c'].map(isReady)).toEqual([false, false]);
    ready.add('b');
    expect(isReady('d')).toBe(false);
    expect(linked).toEqual(['a', 'b', 'c']);
    for (const p of ['a', 'b', 'c', 'd']) ready.add(p);
    expect(['a', 'b', 'c', 'd'].map(isReady)).toEqual([true, true, true, true]);
    expect(linked).toEqual(['a', 'b', 'c', 'd']);
  });

  it('do not wait when one is needed at once', () => {
    const { gl, linked, link } = context();
    queueLinks(gl, 1);
    link('a', 'b', 'c', 'd');
    gl.useProgram('c' as WebGLProgram);
    expect(linked).toEqual(['a', 'c']);
    expect(gl.getProgramParameter('d' as WebGLProgram, LINK_STATUS)).toBe(true);
    expect(linked).toEqual(['a', 'c', 'd']);
  });

  it('are forgotten with the context they were made for', () => {
    const { gl, linked, link, canvas } = context();
    queueLinks(gl, 1);
    link('a', 'b');
    canvas.dispatchEvent(new Event('webglcontextlost'));
    link('c');
    expect(linked).toEqual(['a', 'c']);
  });

  it('are all asked for at once with more cores, or where the browser cannot say when one is ready', () => {
    for (const [cores, parallel, at] of [[2, true, 2], [4, true, 2], [8, true, 4], [2, false, 4]] as const) {
      const { gl, linked, link } = context(parallel);
      spareSmallComputers(gl, cores);
      link('a', 'b', 'c', 'd');
      expect(linked).toHaveLength(at);
    }
  });
});
