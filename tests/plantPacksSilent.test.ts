/** Plant packs that are asked for and never answer: they hold no other plant back, count as missing after a while, and come after all when they do. Made-up packs. */
import './ui/indexedDBStub'; // must load before @state/store
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIRST_BUNDLE } from '@core/planting/packBundle';
import { compactPack } from '../scripts/vegetation/compactPack';
import { writePack } from './kit/madeUpPack';

const IDS = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
const files = new Map<string, Uint8Array<ArrayBuffer>>();
beforeAll(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'made-up-packs-'));
  for (const [i, id] of IDS.entries()) {
    writePack(path.join(root, id), 10 * (i + 1), 'tree');
    const { files: two } = await compactPack((f) => fs.readFileSync(path.join(root, id, f)), 4);
    for (const { name, bytes } of two) files.set(`${id}/${name}`, new Uint8Array(brotliDecompressSync(bytes)));
  }
  fs.rmSync(root, { recursive: true, force: true });
});
afterAll(() => files.clear());

/** Requests whose address this fits get no answer. */
let silent = /$^/;
/** Those that come a piece every ten seconds. */
let slow = /$^/;
/** Those that answer after a minute. */
let late = /$^/;
/** Those the server refuses, and with what. */
let refused = /$^/;
let status = 0;
/** One line that sends a file after the other, this many seconds each. */
let inLine = 0;
let line = Promise.resolve();
let asked: string[] = [];
/** On their way now, and the most there were. */
let open = 0;
let most = 0;
let cancelled: string[] = [];
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  asked = [];
  cancelled = [];
  open = most = inLine = 0;
  line = Promise.resolve();
  silent = slow = late = refused = /$^/;
  vi.stubGlobal('createImageBitmap', async (_: unknown, x?: unknown, _y?: number, width = 2, height = 3) => ({ width: typeof x === 'number' ? width : 2, height, close: () => {} }));
  vi.stubGlobal('fetch', async (u: string, init?: RequestInit) => {
    const name = u.split('/').slice(-2).join('/');
    asked.push(name);
    most = Math.max(most, ++open);
    if (silent.test(name)) return new Promise((_, fail) => init?.signal?.addEventListener('abort', () => (open--, cancelled.push(name), fail(new Error('stopped')))));
    if (late.test(name)) await new Promise((r) => setTimeout(r, 60_000));
    else if (inLine && files.has(name)) await (line = line.then(() => new Promise((r) => setTimeout(r, 1000 * inLine))));
    open--;
    if (refused.test(name)) return new Response('', { status });
    if (u.endsWith('plant-packs')) return Response.json({ species: Object.fromEntries(IDS.map((id) => [`made-up-${id}`, [id]])), bundled: true });
    const bytes = files.get(name)!;
    if (!slow.test(name)) return new Response(bytes);
    const step = Math.ceil(bytes.length / 5);
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(to) {
          for (let i = 0; i < bytes.length; i += step) {
            await new Promise((r) => setTimeout(r, 10_000));
            to.enqueue(bytes.slice(i, i + step));
          }
          to.close();
        },
      }),
    );
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Shown = Map<string, readonly { meshes: { lod: number }[]; manifest: { id: string } }[]>;
/** How many meshes stand for each species, 'built' for trees built in code. `still`: for a picture on a sheet. */
const view = async (still = false) => {
  const { streamPictures } = await import('../src/render/vegetation/packSource');
  const seen: Shown[] = [];
  const failed: string[] = [];
  const show = (p: unknown) => void seen.push(p as Shown);
  const wanted = IDS.map((id) => ({ id: `made-up-${id}`, form: 'tree' as const }));
  const stream = streamPictures(wanted, show, still ? (why) => failed.push(why) : undefined);
  return {
    ...stream,
    failed,
    looks: () => seen.length,
    stands: () => Object.fromEntries([...(seen.at(-1) ?? [])].map(([id, l]) => [id.slice(8), l[0].manifest.id.startsWith('tree-') ? 'built' : l[0].meshes.length])),
    pass: (s: number) => vi.advanceTimersByTimeAsync(1000 * s),
  };
};
const all = (n: number | string, ids = IDS) => Object.fromEntries(ids.map((id) => [id, n]));
const times = (name: string) => asked.filter((a) => a === name).length;

describe('plant packs that do not answer', () => {
  it('hold no other plant back, be it its first picture or its full mesh, and are missing after half a minute', async () => {
    silent = /^p[0-3]\/first/;
    const { stands, pass } = await view();
    await pass(20);
    expect(stands()).toEqual(all(2, ['p4', 'p5', 'p6']));
    await pass(20);
    expect(stands()).toEqual({ ...all('built', ['p0', 'p1', 'p2', 'p3']), ...all(2, ['p4', 'p5', 'p6']) });
    // Listened to for a while longer, then the requests are given up, too.
    expect(cancelled).toEqual([]);
    await pass(200);
    expect(cancelled.sort()).toEqual(['p0', 'p1', 'p2', 'p3'].map((id) => `${id}/${FIRST_BUNDLE}`));
  });

  it('leave a plant its light mesh, and the others get their full ones', async () => {
    silent = /^p[0-4]\/full/;
    const { stands, pass } = await view();
    await pass(20);
    expect(stands()).toEqual({ ...all(1, ['p0', 'p1', 'p2', 'p3', 'p4']), ...all(2, ['p5', 'p6']) });
  });

  it('are six at most on their way, and the others come once those are given up', async () => {
    silent = /^p[0-5]\/first/;
    const { stands, pass } = await view();
    await pass(29);
    expect([most, stands()]).toEqual([6, {}]);
    await pass(20);
    expect(stands()).toEqual({ ...all('built', IDS.slice(0, 6)), p6: 2 });
    // One connection stays free.
    expect(open).toBe(5);
  });

  it('are asked for again by the next view or project, and by it alone', async () => {
    silent = /^p[01]\/first/;
    const { stands, pass, again } = await view();
    again();
    await pass(40);
    expect(times(`p0/${FIRST_BUNDLE}`)).toBe(1);
    silent = /$^/;
    await pass(10);
    expect([times(`p0/${FIRST_BUNDLE}`), stands().p0]).toEqual([1, 'built']);
    again();
    await pass(10);
    expect([times(`p0/${FIRST_BUNDLE}`), stands()]).toEqual([2, all(2)]);
    again();
    await pass(10);
    expect(times(`p0/${FIRST_BUNDLE}`)).toBe(2);
  });

  it('are asked for again by a view that opens, which gives the first one its plants as well', async () => {
    silent = /^p0\/first/;
    const one = await view();
    await one.pass(40);
    silent = /$^/;
    const two = await view();
    await two.pass(10);
    expect([one.stands(), two.stands()]).toEqual([all(2), all(2)]);
  });

  it('are shown when they answer after all', async () => {
    late = /^p[0-4]\/first/;
    const { stands, pass } = await view();
    await pass(45);
    expect(stands().p0).toBe('built');
    await pass(40);
    expect(stands()).toEqual(all(2));
    expect(times(`p0/${FIRST_BUNDLE}`)).toBe(1);
  });

  it('are not those that come slowly', async () => {
    slow = /^p0\/first/;
    const { stands, pass } = await view();
    await pass(45);
    expect(stands()).toEqual(all(2, IDS.slice(1)));
    await pass(30);
    expect(stands()).toEqual(all(2));
  });

  it('nor those that wait behind others on a slow line', async () => {
    inLine = 12;
    const { stands, pass } = await view();
    await pass(14 * 12 + 10);
    expect(stands()).toEqual(all(2));
    expect([asked.length, most, cancelled]).toEqual([15, 6, []]);
  });

  it('are missing for good when the server does not have them, and asked for again when it is in trouble', async () => {
    refused = /^p0\/first/;
    for (const [code, then] of [[404, 'built'], [503, 2]] as const) {
      vi.resetModules();
      status = code;
      refused = /^p0\/first/;
      const { stands, pass, again } = await view();
      await pass(10);
      expect(stands()).toEqual({ ...all(2), p0: 'built' });
      refused = /$^/;
      again();
      await pass(10);
      expect(stands().p0).toBe(then);
    }
  });

  it('nor does a list that never comes leave the trees out; the next view has their pictures', async () => {
    silent = /plant-packs$/;
    const { stands, pass, again } = await view();
    await pass(40);
    expect(stands()).toEqual(all('built'));
    silent = /$^/;
    again();
    await pass(10);
    expect(stands()).toEqual(all(2));
  });
}, 30_000);

describe('a picture for a sheet', () => {
  it.each([
    ['a pack', /^p4\/first/, 'A plant did not load'],
    ['a full mesh', /^p4\/full/, 'A plant did not load'],
    ['the list', /plant-packs$/, 'The plants did not load'],
  ])('is not taken without %s that does not answer, and says so', async (_, what, why) => {
    silent = what;
    const { looks, failed, pass } = await view(true);
    await pass(25);
    expect([looks(), failed]).toEqual([0, []]);
    await pass(15);
    expect([looks(), failed]).toEqual([0, [why]]);
    await pass(300);
    expect([looks(), failed]).toEqual([0, [why]]);
  });

  it('is taken once when all are here, and with a tree built in code for a species that has no pack', async () => {
    const own = IDS.pop()!;
    try {
      slow = /^p0\/first/;
      const { looks, stands, failed, pass } = await view(true);
      await pass(40);
      expect(looks()).toBe(0);
      await pass(40);
      expect([looks(), stands(), failed]).toEqual([1, all(2), []]);
      IDS.push(own);
      const unlisted = await import('../src/render/vegetation/packSource');
      const seen: Shown[] = [];
      unlisted.streamPictures([{ id: 'no-such-tree', form: 'tree' }], (p) => seen.push(p as Shown), (why) => failed.push(why));
      await pass(5);
      expect([seen[0].get('no-such-tree')![0].manifest.id, failed]).toEqual(['tree-3', []]);
    } finally {
      if (!IDS.includes(own)) IDS.push(own);
    }
  });
}, 30_000);
