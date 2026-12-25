/**
 * Performance captures of a signed-out visitor stay in memory: the live site
 * answers 401 to an anonymous POST /api/perf, and the browser logs each refusal
 * as a console error whatever the code does with it (review 261121).
 */
import './ui/indexedDBStub';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@state/store';
import { usePerf, type PerfSample } from '@render/perf/perfStore';

const sample: PerfSample = {
  at: 1, ms: 80, calls: 1, lines: 0, triangles: 0, geometries: 0, textures: 0, programs: 0, objects: 0,
  space: 'a', trace: false, underlays: [], zoom: 1, href: '', reason: 'auto',
};
const posted = vi.fn((_url: string, _init?: { body?: string }) => Promise.resolve(new Response('{"ok":true}')));
const capture = () => {
  usePerf.getState().add(sample);
  vi.advanceTimersByTime(10_000);
};
const auth = (accountServer: boolean, loggedIn: boolean) => useStore.setState({ accountServer, loggedIn });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', posted);
  posted.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  auth(false, false);
});

describe('perf capture flush', () => {
  it('does not post for a visitor the account server reports signed out, and sends the kept captures after signing in', () => {
    auth(true, false);
    capture();
    capture();
    expect(posted).not.toHaveBeenCalled();
    expect(usePerf.getState().worst).toHaveLength(2);
    auth(true, true);
    capture();
    expect(posted).toHaveBeenCalledTimes(1);
    expect(JSON.parse(posted.mock.calls[0][1]!.body!)).toHaveLength(3);
  });

  it('posts when signed in, and in dev where there is no account server', () => {
    auth(true, true);
    capture();
    auth(false, false);
    capture();
    expect(posted.mock.calls.map((c) => c[0])).toEqual(['/api/perf', '/api/perf']);
  });
});
