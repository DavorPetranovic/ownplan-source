// @vitest-environment jsdom
/**
 * useBooleanEngineTick: a 2D drawing re-derives once the CSG engine is ready.
 * The engine can arrive between the render that drew the plain bodies and the
 * effect that subscribes; the hook must still bump, or the drawing stays uncut
 * until the next model edit.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { render } from '@testing-library/react';
import Module from 'manifold-3d';
import { setBooleanEngine, isBooleanEngineReady } from '../src/core/index';
import { useBooleanEngineTick } from '../src/render/useBooleanEngineTick';

type Wasm = Awaited<ReturnType<typeof Module>>;
let wasm: Wasm;

beforeAll(async () => {
  wasm = await Module();
  wasm.setup();
});

describe('useBooleanEngineTick', () => {
  it('bumps when the engine is installed after the render but before the effect', () => {
    expect(isBooleanEngineReady()).toBe(false);
    const seen: { tick: number; ready: boolean }[] = [];
    const Probe = () => {
      const tick = useBooleanEngineTick();
      seen.push({ tick, ready: isBooleanEngineReady() });
      // The WASM load completes right after this render read "pending".
      if (!isBooleanEngineReady()) setBooleanEngine(wasm);
      return null;
    };
    render(<Probe />);
    expect(seen[0]).toEqual({ tick: 0, ready: false });
    expect(seen[seen.length - 1].tick).toBe(1);
  });

  it('does not re-render on mount when the engine was already ready at render', () => {
    expect(isBooleanEngineReady()).toBe(true);
    const seen: number[] = [];
    const Probe = () => {
      seen.push(useBooleanEngineTick());
      return null;
    };
    render(<Probe />);
    expect(seen.every((t) => t === 0)).toBe(true);
  });
});
