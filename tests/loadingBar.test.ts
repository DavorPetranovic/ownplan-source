/** One bar from the start to the finished picture: it never goes back and is never full too early. */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_BAR, moveBar, nextWaves, NO_WAVES, partOfPlants, partOfView, type Bar } from '@state/loadingBar';
import { answerOf, readSaveResponse, SILENT_MS } from '@state/saveParts';

describe('the bar', () => {
  it('only goes forward, through every stage and back to an earlier one', () => {
    let bar: Bar = EMPTY_BAR;
    const at: number[] = [];
    const to = (...a: [Parameters<typeof moveBar>[1], number]) => {
      bar = moveBar(bar, ...a);
      at.push(bar.at);
    };
    for (const part of [0, 0.4, 0.2, 1]) to('download', part);
    to('open', 0);
    for (const part of [0, 0.5, 0.3]) to('view', part);
    to('plants', 0.5);
    to('view', 0.1);
    to('plants', 0.9);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at.at(-1)).toBeLessThan(1);
  });

  it('does not go back when more programs are found, and leaves room for them', () => {
    let w = NO_WAVES;
    const parts = [[3, 10], [10, 10], [10, 30], [29, 30], [30, 30], [30, 31]].map(([ready, all]) => (w = nextWaves(w, { ready, all })).part);
    expect(parts).toEqual([...parts].sort((a, b) => a - b));
    expect(parts[1]).toBeGreaterThan(parts[0]);
    expect(parts.at(-1)).toBeLessThan(1);
    expect(partOfView(true, w)).toBeLessThan(1);
    expect(partOfPlants({ ready: 4, all: 4 }, 1, w)).toBeLessThan(1);
    expect(partOfPlants(null, 0, w)).toBe(0);
  });
});

describe('the bytes of a save', () => {
  afterEach(() => void (vi.useRealTimers(), vi.unstubAllGlobals()));
  const told = async (headers: Record<string, string>) => {
    const seen: [number, number | null][] = [];
    const here = vi.fn(async () => {});
    const res = new Response('{"a":1}', { headers: { 'Content-Type': 'application/json', ...headers } });
    expect(await readSaveResponse(res, 'k', { bytes: (got, all) => void seen.push([got, all]), here })).toEqual({ kind: 'json', text: '{"a":1}' });
    expect(here).toHaveBeenCalledTimes(1);
    return seen.at(-1);
  };
  it('have a total only where the length is that of what is read', async () => {
    expect(await told({ 'Content-Length': '7' })).toEqual([7, 7]);
    expect(await told({})).toEqual([7, null]);
    expect(await told({ 'Content-Length': '5', 'Content-Encoding': 'br' })).toEqual([7, null]);
  });

  it('are given up when none come any more, as is a server that does not answer', async () => {
    vi.useFakeTimers();
    const stuck = new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([123])) }), { headers: { 'Content-Type': 'application/json' } });
    const read = expect(readSaveResponse(stuck, 'k', { bytes: () => {}, here: async () => {} })).rejects.toThrow('stopped answering');
    await vi.advanceTimersByTimeAsync(SILENT_MS + 10);
    await read;
    vi.stubGlobal('fetch', (_: string, { signal }: RequestInit) => new Promise((_, no) => signal!.addEventListener('abort', () => no(signal!.reason))));
    const asked = expect(answerOf('/x')).rejects.toThrow('stopped answering');
    await vi.advanceTimersByTimeAsync(SILENT_MS + 10);
    await asked;
  });
});

describe('the page before the app is here', () => {
  const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
  const root = html.slice(html.indexOf('id="root"'));
  it('shows the display without any script, and moves only what moves while the page is held', () => {
    expect(root).toMatch(/class="loading"/);
    expect(root).toMatch(/role="status"/);
    const frames = [...html.matchAll(/@keyframes [\w-]+ \{([\s\S]*?\})\s*\}/g)].map((m) => m[1]);
    expect(frames.length).toBeGreaterThan(1);
    for (const f of frames) for (const [, prop] of f.matchAll(/([\w-]+):/g)) expect(['transform', 'opacity']).toContain(prop);
    expect(html).toContain('prefers-reduced-motion');
  });
});
