/**
 * A small computer is not given all shader programs at once. No React, no three.
 *
 * The browser compiles on every core it finds. Where there are few, nothing is
 * left for the part of the browser that puts the page on the screen: the whole
 * page stands still for seconds, the loading display included. Here a few
 * programs are under way at a time, and the others wait for their turn. One
 * that is needed at once does not wait.
 */

/** KHR_parallel_shader_compile: whether a program is ready. */
export const COMPLETION_STATUS = 0x91b1;
/** With so many cores or fewer only `AT_ONCE` programs are compiled side by side. With more, it takes longer and shows no better. */
const FEW_CORES = 4;
const AT_ONCE = 2;

type Context = WebGL2RenderingContext | WebGLRenderingContext;

/** Lets no more than `most` programs of this context be linked at a time. The next one starts when somebody asks whether one is ready. */
export const queueLinks = (gl: Context, most: number): void => {
  const waiting: WebGLProgram[] = [];
  const underWay = new Set<WebGLProgram>();
  const link = gl.linkProgram.bind(gl);
  const ask = gl.getProgramParameter.bind(gl);
  const start = (p: WebGLProgram): void => {
    underWay.add(p);
    link(p);
  };
  const next = (): void => {
    if (!waiting.length) return;
    // Anything but a plain no: a program that has gone holds no place.
    for (const p of underWay) if (ask(p, COMPLETION_STATUS) !== false) underWay.delete(p);
    while (waiting.length && underWay.size < most) start(waiting.shift()!);
  };
  /** Whoever wants to know more than that of a program, or draws with it, needs it now. */
  const need = (p: WebGLProgram | null): void => {
    const i = p ? waiting.indexOf(p) : -1;
    if (i >= 0) start(waiting.splice(i, 1)[0]);
  };
  gl.linkProgram = (p) => {
    waiting.push(p);
    next();
  };
  gl.getProgramParameter = (p, what) => {
    if (what !== COMPLETION_STATUS) need(p);
    else {
      next();
      if (waiting.includes(p)) return false;
    }
    return ask(p, what);
  };
  for (const name of ['useProgram', 'getProgramInfoLog', 'getUniformLocation', 'getAttribLocation'] as const) {
    const own = gl[name] as (p: WebGLProgram, ...rest: unknown[]) => unknown;
    (gl as unknown as Record<string, unknown>)[name] = (p: WebGLProgram, ...rest: unknown[]) => {
      need(p);
      return own.call(gl, p, ...rest);
    };
  }
  gl.canvas.addEventListener('webglcontextlost', () => {
    waiting.length = 0;
    underWay.clear();
  });
};

/** {@link queueLinks} where the computer is small and the browser can say when a program is ready. */
export const spareSmallComputers = (gl: Context, cores = navigator.hardwareConcurrency): void => {
  if (cores <= FEW_CORES && gl.getExtension('KHR_parallel_shader_compile')) queueLinks(gl, AT_ONCE);
};
