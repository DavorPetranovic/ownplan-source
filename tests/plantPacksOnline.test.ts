/**
 * Plant packs online, with made-up packs: the small form reads back as what it
 * was made from, the upload sends only what the server lacks, and the Worker
 * hands a visitor the packs of the published demo and no others.
 */
import './ui/indexedDBStub'; // must load before @state/store
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeSaveFrame, PARTS_MIME, splitSave } from '@core/persistence/saveParts';
import { FIRST_BUNDLE, FULL_BUNDLE, readBundle, writeBundle } from '@core/planting/packBundle';
import { compactPack } from '../scripts/vegetation/compactPack';
import { parsePlantsArgs, uploadPacks, type UploadArgs } from '../scripts/vegetation/packsUpload';
import { decodeMesh } from '../src/render/vegetation/meshCoding';
import { DEMO_SPECIES_HEADER } from '../worker/demoHeaders';
import { AGENT, localWorker, type Call } from './kit/localWorker';
import { writePack } from './kit/madeUpPack';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));

const PLANTS: string = '../worker/plants';
let root = '';
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'made-up-packs-'));
  for (const [i, id] of ['aa', 'bb', 'cc'].entries()) writePack(path.join(root, id), 10 * (i + 1));
  serve({ 'made-up-fern': ['aa', 'bb'], 'made-up-moss/young': ['cc'] });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const serve = (species: Record<string, string[]>) =>
  fs.writeFileSync(path.join(root, 'served.json'), JSON.stringify({ packs: ['aa', 'bb', 'cc'], species }));

const buffer = (b: Uint8Array): ArrayBuffer => new Uint8Array(b).buffer;
const ARGS: UploadArgs = { host: 'https://ownplan.test', keep: false, dry: false, deleteAll: false };

describe('the small form of a pack', () => {
  const read = (id: string) => (f: string) => fs.readFileSync(path.join(root, id, f));

  it('reads back as the meshes it was made from, the full one through the light one', async () => {
    const p = await compactPack(read('aa'), 4);
    expect(p.files.map((f) => f.name)).toEqual([FIRST_BUNDLE, FULL_BUNDLE]);
    const [first, rest] = p.files.map((f) => readBundle(buffer(brotliDecompressSync(f.bytes))));
    expect([...rest.keys()]).toEqual(['mesh0.vgm']);
    const file = (name: string) => (first.get(name) ?? rest.get(name))!;
    const m = JSON.parse(new TextDecoder().decode(file('manifest.json')));
    const none = () => Promise.reject(new Error('unused'));
    const light = await decodeMesh(file('mesh1.vgm'), none, 0);
    expect(Buffer.from(light).equals(read('aa')('mesh1.bin'))).toBe(true);
    const full = await decodeMesh(file('mesh0.vgm'), async () => light, m.meshes[1].vertexCount);
    expect(Buffer.from(full).equals(read('aa')('mesh0.bin'))).toBe(true);
    expect(m.id).toBe(p.id);
    // Two equal pictures are one file.
    expect(m.textures.map((t: { file: string }) => t.file)).toEqual(['tex0.webp', 'tex0.webp']);
    expect([...first.keys()]).toEqual(['manifest.json', 'mesh1.vgm', 'tex0.webp', 'voxels.bin']);
    expect(Buffer.from(file('tex0.webp')).equals(read('aa')('tex0.webp'))).toBe(true);
  });

  it('has the id of its contents, and refuses a mesh that was cut short', async () => {
    const a = await compactPack(read('aa'), 4);
    expect((await compactPack(read('aa'), 4)).id).toBe(a.id);
    expect((await compactPack(read('bb'), 4)).id).not.toBe(a.id);
    const whole = buffer(brotliDecompressSync(a.files[0].bytes));
    const coded = readBundle(whole).get('mesh1.vgm')!;
    await expect(decodeMesh(coded.slice(0, coded.byteLength - 5), async () => coded, 0)).rejects.toThrow('cut short');
    expect(() => readBundle(whole.slice(0, whole.byteLength - 1))).toThrow('cut short');
    expect(() => readBundle(whole.slice(0, 20))).toThrow('cut short');
    expect(() => readBundle(new ArrayBuffer(40))).toThrow('not a plant bundle');
    expect([...readBundle(buffer(writeBundle([{ name: 'é', bytes: new Uint8Array([7]) }])))].map(([n, b]) => [n, ...new Uint8Array(b)])).toEqual([['é', 7]]);
  });
});

describe('what the Worker takes', () => {
  it('only a hashed pack id and one of the two files of a pack', async () => {
    const { plantPath, readSpeciesList } = (await import(/* @vite-ignore */ PLANTS)) as {
      plantPath: (p: string) => unknown;
      readSpeciesList: (v: unknown) => unknown;
    };
    const id = 'a'.repeat(32);
    for (const file of [FIRST_BUNDLE, FULL_BUNDLE]) expect(plantPath(`/api/plant-packs/${id}/${file}`)).toEqual({ id, file });
    expect(plantPath(`/api/plant-packs/${id}`)).toEqual({ id, file: null });
    for (const bad of ['/api/plant-packs/aa/first.vgb', `/api/plant-packs/${id}/../first.vgb`, `/api/plant-packs/${id}/a/first.vgb`, `/api/plant-packs/${id}/manifest.json`, `/api/plant-packs/${id}/`])
      expect(plantPath(bad)).toBeNull();
    expect(readSpeciesList({ species: { fern: ['aa'] } })).toContain('malformed');
    expect(readSpeciesList({ species: { fern: [id], moss: [] } })).toEqual({ fern: [id] });
  });
});

describe('the upload', () => {
  it('reads its arguments, and keeps the token off an open network', () => {
    expect(parsePlantsArgs([])).toEqual({ host: 'http://localhost:8787', keep: false, dry: false, deleteAll: false });
    expect(parsePlantsArgs(['--', '--host', 'https://x.test/', '--keep'])).toMatchObject({ host: 'https://x.test', keep: true });
    expect(parsePlantsArgs(['--host', 'http://x.test'])).toContain('https');
    expect(parsePlantsArgs(['packs'])).toContain('usage');
  });

  it('sends every pack once, then only what changed, says how far it is and never the token or a name', async () => {
    const { send, call } = await localWorker();
    const lines: string[] = [];
    const sentTo: string[] = [];
    const watch = ((u: string, init?: RequestInit) => {
      sentTo.push(`${init?.method} ${u}`);
      return send(u, init);
    }) as typeof fetch;
    const run = (over: Partial<UploadArgs> = {}) => uploadPacks(root, { ...ARGS, ...over }, AGENT, (l) => lines.push(l), watch);

    expect(await run({ dry: true })).toMatchObject({ packs: 3, sent: 3 });
    expect(sentTo.every((s) => s.startsWith('GET'))).toBe(true);
    expect(await run()).toMatchObject({ packs: 3, sent: 3, deleted: 0 });
    expect(lines.at(-1)).toMatch(/^3 \/ 3 packs \(100 %\), 0:\d\d, /);
    sentTo.length = 0;
    expect(await run()).toMatchObject({ packs: 3, sent: 0, bytesSent: 0, deleted: 0 });
    expect(sentTo.filter((s) => /PUT .*packs\/./.test(s))).toEqual([]);

    // One pack is another, one is named no more.
    writePack(path.join(root, 'aa'), 77);
    serve({ 'made-up-fern': ['aa', 'bb'] });
    expect(await run()).toMatchObject({ packs: 2, sent: 1, deleted: 2 });
    const stored = (await (await call('/api/plant-packs?stored=1', { headers: { Authorization: `Bearer ${AGENT}` } })).json()) as { packs: unknown[] };
    expect(stored.packs).toHaveLength(2);
    expect(lines.join('\n')).not.toMatch(/agent-token|made-up|\baa\b/);

    expect(await run({ deleteAll: true })).toMatchObject({ deleted: 2 });
  });

  it('goes on where it was cut off: a pack without its first file is sent again', async () => {
    const { send } = await localWorker();
    let left = 3;
    const breaks = (async (u: string, init?: RequestInit) => {
      if (init?.method === 'PUT' && left-- === 0) return new Response('no', { status: 400 });
      return send(u, init);
    }) as typeof fetch;
    await expect(uploadPacks(root, ARGS, AGENT, () => {}, breaks)).rejects.toThrow('400');
    expect(await uploadPacks(root, ARGS, AGENT, () => {}, send)).toMatchObject({ packs: 3, sent: 2 });
  });

  it('tries six times, then says at which pack the connection broke and that the next run goes on', async () => {
    const { send } = await localWorker();
    let puts = 0;
    const breaks = (async (u: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      if (init?.method === 'PUT' && ++puts > 2) throw new TypeError('fetch failed');
      return send(u, { ...init, signal: undefined });
    }) as typeof fetch;
    await expect(uploadPacks(root, ARGS, AGENT, () => {}, breaks, 0)).rejects.toThrow('The connection broke at pack 2 of 3 (fetch failed). Run the same command again: it goes on from here.');
    expect(puts).toBe(2 + 6);
    expect(await uploadPacks(root, ARGS, AGENT, () => {}, send)).toMatchObject({ packs: 3, sent: 2 });
  });
});

const publish = async (call: Call, owner: string, species: string) => {
  const frame = await encodeSaveFrame(await splitSave({ format: 'cad-d-project', version: 1, activeSpaceId: 's', spaceOrder: ['s'], spaces: { s: { id: 's' } }, models: { s: { version: 1, plants: { p1: { id: 'p1' } } } } }));
  const res = await call('/api/save?target=demo&look=only', {
    method: 'POST',
    cookie: owner,
    headers: { 'Content-Type': PARTS_MIME, [DEMO_SPECIES_HEADER]: species },
    body: frame as Uint8Array<ArrayBuffer>,
  });
  expect(res.status).toBe(200);
};
const speciesOf = async (call: Call, cookie?: string) =>
  ((await (await call('/api/plant-packs', { cookie })).json()) as { species: Record<string, string[]> }).species;

describe('who reads which packs', () => {
  it('the owner all, a visitor those of the demo; every other pack is as if it were not there', async () => {
    const { call, send, signUp } = await localWorker();
    const { owner, member } = await signUp();
    await uploadPacks(root, ARGS, AGENT, () => {}, send);
    const all = await speciesOf(call, owner);
    expect(Object.keys(all)).toEqual(['made-up-fern', 'made-up-moss/young']);
    const fern = `/api/plant-packs/${all['made-up-fern'][0]}/first.vgb`;
    const moss = `/api/plant-packs/${all['made-up-moss/young'][0]}/first.vgb`;

    // Nothing is published: nothing is open.
    expect(await speciesOf(call)).toEqual({});
    expect((await call(fern)).status).toBe(404);

    await publish(call, owner, 'made-up-fern|plant');
    vi.useFakeTimers({ now: Date.now() + 3000, toFake: ['Date'] });
    try {
      expect(await speciesOf(call)).toEqual({ 'made-up-fern': all['made-up-fern'] });
      expect(await speciesOf(call, member)).toEqual({ 'made-up-fern': all['made-up-fern'] });
      const res = await call(fern);
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');
      expect(res.headers.get('Content-Encoding')).toBe('br');
      const tag = res.headers.get('ETag')!;
      expect((await call(fern, { headers: { 'If-None-Match': tag } })).status).toBe(304);
      expect((await call(fern, { headers: { 'If-None-Match': `W/${tag}` } })).status).toBe(304);
      expect((await call(fern, { headers: { 'If-None-Match': '"other"' } })).status).toBe(200);
      for (const cookie of [undefined, member]) {
        const no = await call(moss, { cookie });
        expect(no.status).toBe(404);
        expect(await no.text()).toBe(await (await call(`/api/plant-packs/${'0'.repeat(32)}/first.vgb`)).text());
      }
      expect((await call(moss, { cookie: owner })).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('only the owner lists, stores and deletes; a broken file is refused', async () => {
    const { call, send, signUp } = await localWorker();
    const { owner, member } = await signUp();
    await uploadPacks(root, ARGS, AGENT, () => {}, send);
    const id = (await speciesOf(call, owner))['made-up-moss/young'][0];
    for (const cookie of [undefined, member]) {
      expect((await call('/api/plant-packs?stored=1', { cookie })).status).toBe(403);
      expect((await call(`/api/plant-packs/${id}/first.vgb`, { method: 'PUT', cookie, body: 'x' })).status).toBe(403);
      expect((await call(`/api/plant-packs/${id}`, { method: 'DELETE', cookie })).status).toBe(403);
      expect((await call('/api/plant-packs', { method: 'PUT', cookie, body: '{"species":{}}' })).status).toBe(403);
    }
    expect((await call(`/api/plant-packs/${id}/first.vgb`, { method: 'PUT', cookie: owner, headers: { 'X-Pack-Sha256': 'f'.repeat(64) }, body: 'x' })).status).toBe(400);
    // A pack a species names stays; a list may not name what is not there.
    expect((await call(`/api/plant-packs/${id}`, { method: 'DELETE', cookie: owner })).status).toBe(409);
    expect((await call('/api/plant-packs', { method: 'PUT', cookie: owner, body: JSON.stringify({ species: { fern: ['0'.repeat(32)] } }) })).status).toBe(400);
  });
});

describe('the packs in the app', () => {
  it('come with their light meshes in the order asked for, then with the full ones; a missing pack leaves the trees built in code, and no picture for a sheet', async () => {
    const { call, send, signUp } = await localWorker();
    const { owner } = await signUp();
    writePack(path.join(root, 'cc'), 30, 'tree');
    await uploadPacks(root, ARGS, AGENT, () => {}, send);
    const moss = (await speciesOf(call, owner))['made-up-moss/young'][0];
    const asked: string[] = [];
    let without = '';
    vi.stubGlobal('fetch', async (u: string) => {
      asked.push(u.split('/').slice(-2).join('/'));
      if (without && u.includes(without)) return new Response('', { status: 404 });
      const res = await call(u, { cookie: owner });
      // The browser unpacks; the test does it here.
      return res.headers.get('Content-Encoding') === 'br' ? new Response(brotliDecompressSync(new Uint8Array(await res.arrayBuffer()))) : res;
    });
    vi.stubGlobal('createImageBitmap', async (_: unknown, x?: unknown, _y?: number, width = 2, height = 3) => ({ width: typeof x === 'number' ? width : 2, height, close: () => {} }));
    try {
      const { streamPictures } = await import('../src/render/vegetation/packSource');
      const wanted = [{ id: 'made-up-moss/young', form: 'tree' as const }, { id: 'made-up-fern', form: 'plant' as const }];
      const seen: Map<string, readonly { meshes: { lod: number }[]; manifest: { id: string } }[]>[] = [];
      const until = (n: number) => vi.waitFor(() => expect(seen.length).toBe(n), { timeout: 5000 });
      streamPictures(wanted, (p) => seen.push(p));
      await until(2);
      const lods = (i: number) => [...seen[i].values()].map((l) => l.map((a) => a.meshes.map((m) => m.lod)));
      expect(lods(0)).toEqual([[[1]], [[1], [1]]]);
      expect(lods(1)).toEqual([[[0, 1]], [[0, 1], [0, 1]]]);
      expect(asked[1]).toBe(`${moss}/first.vgb`);
      // The list, then two files a pack, once each, and no full mesh before the last first file is asked for.
      expect(asked).toHaveLength(1 + 2 * 3);
      expect(new Set(asked).size).toBe(asked.length);
      expect(asked.findIndex((a) => a.endsWith(FULL_BUNDLE))).toBeGreaterThan(asked.map((a) => a.endsWith(FIRST_BUNDLE)).lastIndexOf(true));
      // A second view has all of it at once.
      streamPictures(wanted, (p) => seen.push(p));
      await until(3);
      expect(lods(2)).toEqual(lods(1));

      vi.resetModules();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      without = moss;
      const again = await import('../src/render/vegetation/packSource');
      const failed: string[] = [];
      again.streamPictures(wanted, (p) => seen.push(p), (why) => failed.push(why));
      await vi.waitFor(() => expect(failed).toEqual(['A plant did not load']), { timeout: 5000 });
      expect(seen).toHaveLength(3);
      seen.length = 0;
      again.streamPictures(wanted, (p) => seen.push(p));
      await vi.waitFor(() => expect(seen.at(-1)?.size).toBe(2), { timeout: 5000 });
      await vi.waitFor(() => expect([...seen.at(-1)!.values()][1].map((a) => a.meshes.length)).toEqual([2, 2]), { timeout: 5000 });
      expect(seen.at(-1)!.get('made-up-moss/young')!.map((a) => a.manifest.id)).toEqual(['tree-3', 'tree-11']);

      // A phone has the light meshes and never asks for the full ones.
      vi.resetModules();
      vi.doMock('../src/state/phone', () => ({ PHONE: true }));
      without = 'none';
      asked.length = 0;
      seen.length = 0;
      const onPhone = await import('../src/render/vegetation/packSource');
      onPhone.streamPictures(wanted, (p) => seen.push(p));
      await vi.waitFor(() => expect(seen.at(-1)?.size).toBe(2), { timeout: 5000 });
      await new Promise((r) => setTimeout(r, 200));
      expect([...seen.at(-1)!.values()].map((l) => l.map((a) => a.meshes.map((m) => m.lod)))).toEqual([[[1]], [[1], [1]]]);
      expect(asked.some((a) => a.endsWith(FULL_BUNDLE))).toBe(false);
    } finally {
      vi.doUnmock('../src/state/phone');
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  }, 30_000);
});

describe('packs asked for ahead', () => {
  it('are the nearest to where the first 3D view stands, and the view does not ask for them again', async () => {
    const { call, send, signUp } = await localWorker();
    const { owner } = await signUp();
    await uploadPacks(root, ARGS, AGENT, () => {}, send);
    const all = await speciesOf(call, owner);
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      asked.push(u.split('/').slice(-2).join('/'));
      const res = await call(u, { cookie: owner });
      return res.headers.get('Content-Encoding') === 'br' ? new Response(brotliDecompressSync(new Uint8Array(await res.arrayBuffer()))) : res;
    });
    try {
      vi.resetModules();
      const { askPacksAhead, packBundle, speciesNearest } = await import('../src/state/plantPacks');
      const { useStore } = await import('../src/state/store');
      const plant = (id: string, speciesId: string, x: number) => ({ id, speciesId, form: 'plant', position: [x, 0] });
      const model = {
        ...useStore.getState().model,
        views: { v: { id: 'v', kind: '3d', camera3d: { position: [9000, 0, 0], target: [0, 0, 0] } } },
        plants: { a: plant('a', 'made-up-fern', 0), b: plant('b', 'made-up-moss/young', 8000) },
        plantingAreas: {},
      } as never;
      expect(speciesNearest(model, [0, 0]).map((s) => s.id)).toEqual(['made-up-fern', 'made-up-moss/young']);
      useStore.setState({ model });
      await askPacksAhead();
      const want = [...all['made-up-moss/young'], ...all['made-up-fern']];
      expect(asked).toEqual(['api/plant-packs', ...want.map((id) => `${id}/${FIRST_BUNDLE}`)]);
      expect((await packBundle(want[0], FIRST_BUNDLE)).has('manifest.json')).toBe(true);
      expect(asked).toHaveLength(4);
      // Signed in as the owner, the list is another: it is asked for again.
      useStore.setState({ loggedIn: true, role: 'owner' });
      await askPacksAhead();
      expect(asked.filter((a) => a === 'api/plant-packs')).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('are all asked for at once, and none for another project or without the list', async () => {
    const packs = Array.from({ length: 12 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      asked.push(u.split('/')[3] ?? 'list');
      return u.endsWith('plant-packs') ? Response.json({ species: { 'made-up-fern': packs }, bundled: true }) : new Response('', { status: 404 });
    });
    try {
      for (const stays of [true, false]) {
        asked.length = 0;
        vi.resetModules();
        const { askPacksAhead } = await import('../src/state/plantPacks');
        const { useStore } = await import('../src/state/store');
        const p = { id: 'a', speciesId: 'made-up-fern', form: 'plant', position: [0, 0] };
        useStore.setState({ model: { ...useStore.getState().model, plants: { a: p } } as never, currentProject: { kind: 'demo' } });
        const ahead = askPacksAhead();
        if (!stays) useStore.getState().setCurrentProject({ kind: 'project', id: 1, name: 'Mine' });
        await ahead;
        await vi.waitFor(() => expect(asked).toEqual(stays ? ['list', ...packs] : ['list']));
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
