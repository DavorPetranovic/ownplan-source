/** The look-only demo on the server: how it is marked, who gets it as JSON, and the saves it refuses. */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it, vi } from 'vitest';
import { emptyModel } from '@core/index';
import { encodeSaveFrame, PARTS_MIME, splitSave } from '@core/persistence/saveParts';
import { useStore } from '@state/store';
import { LOOK_ONLY_HEADER } from '../worker/demoHeaders';
import { AGENT, localWorker } from './kit/localWorker';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));

const root = (n: number, tag = 'a'): Record<string, unknown> => {
  const walls: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) walls[`wall_${i}`] = { id: `wall_${i}`, start: [i, 0], end: [i, 1], tag };
  return {
    format: 'cad-d-project',
    version: 105,
    activeSpaceId: 's1',
    spaceOrder: ['s1'],
    spaces: { s1: { id: 's1', name: 'Model', kind: '2d3d' } },
    models: { s1: { version: 105, walls } },
  };
};

describe('the server', () => {
  const setUp = async () => {
    const w = await localWorker();
    const who = await w.signUp();
    const save = async (model: Record<string, unknown>, to: string, cookie: string) =>
      w.call(to, { method: 'POST', cookie, headers: { 'Content-Type': PARTS_MIME }, body: (await encodeSaveFrame(await splitSave(model))) as Uint8Array<ArrayBuffer> });
    const load = (init: RequestInit & { cookie?: string } = {}) => w.call('/api/load-latest?source=demo', init);
    return { ...w, ...who, save, load };
  };
  const PARTS = { Accept: PARTS_MIME };
  const DEMO = '/api/save?target=demo';

  it('marks a look-only demo, and gives it as JSON to the owner and the agent token alone', async () => {
    const { save, load, owner, member } = await setUp();
    expect((await save(root(50), `${DEMO}&look=only`, owner)).status).toBe(200);
    const seen = await load({ headers: PARTS });
    expect(seen.status).toBe(200);
    expect(seen.headers.get(LOOK_ONLY_HEADER)).toBe('1');
    expect(seen.headers.get('Content-Type')).toContain(PARTS_MIME);
    expect((await load()).status).toBe(403);
    expect((await load({ cookie: member })).status).toBe(403);
    expect((await load({ cookie: owner })).headers.get('Content-Type')).toContain('application/json');
    expect((await load({ headers: { Authorization: `Bearer ${AGENT}` } })).status).toBe(200);
    expect((await load({ headers: { Authorization: 'Bearer wrong' } })).status).toBe(403);
    // Published again without it, the demo is open again.
    expect((await save(root(50), DEMO, owner)).status).toBe(200);
    const open = await load();
    expect(open.status).toBe(200);
    expect(open.headers.get(LOOK_ONLY_HEADER)).toBeNull();
  });

  it('is not sent again to a browser that has it, until it is published again, as another model or under another rule', async () => {
    const { save, load, call, owner, member } = await setUp();
    const ask = (tag: string, init: RequestInit & { cookie?: string } = {}) => load({ headers: { ...PARTS, 'If-None-Match': tag }, ...init });
    expect((await load({ headers: PARTS })).headers.get('Cache-Control')).toContain('no-store');
    await save(root(50), `${DEMO}&look=only`, owner);
    const first = await load({ headers: PARTS });
    expect(first.headers.get('Cache-Control')).toBe('private, no-cache');
    const tag = first.headers.get('ETag')!;
    for (const t of [tag, `W/${tag}`]) {
      const again = await ask(t);
      expect(again.status).toBe(304);
      expect(again.headers.get(LOOK_ONLY_HEADER)).toBe('1');
      expect(again.headers.get('ETag')).toBe(tag);
      expect(again.body).toBeNull();
    }
    // The tag opens nothing: JSON stays refused, and is never kept.
    expect((await load({ headers: { 'If-None-Match': tag } })).status).toBe(403);
    const json = await load({ cookie: owner, headers: { 'If-None-Match': tag } });
    expect([json.status, json.headers.get('Cache-Control'), json.headers.get('ETag')]).toEqual([200, 'private, no-store', null]);
    // The same model, open now: sent whole, without the mark.
    await save(root(50), DEMO, owner);
    const open = await ask(tag);
    expect([open.status, open.headers.get(LOOK_ONLY_HEADER)]).toEqual([200, null]);
    const openTag = open.headers.get('ETag')!;
    expect((await ask(openTag)).headers.get(LOOK_ONLY_HEADER)).toBeNull();
    await save(root(51), `${DEMO}&look=only`, owner);
    expect((await ask(openTag)).headers.get(LOOK_ONLY_HEADER)).toBe('1');
    expect((await ask(openTag)).status).toBe(200);
    // Someone's own project at the same address: whole, and not kept.
    expect((await save(root(3), '/api/save', member)).status).toBe(200);
    const own = await call('/api/load-latest', { cookie: member, headers: { ...PARTS, 'If-None-Match': openTag } });
    expect([own.status, own.headers.get('Cache-Control'), own.headers.get(LOOK_ONLY_HEADER)]).toEqual([200, 'private, no-store', null]);
  });

  it('refuses a broken frame, and publishes nothing then', async () => {
    const { save, load, call, owner } = await setUp();
    await save(root(50), `${DEMO}&look=only`, owner);
    const tag = (await load({ headers: PARTS })).headers.get('ETag');
    const frame = await encodeSaveFrame(await splitSave(root(60)));
    frame[frame.length - 40] ^= 0xff;
    for (const body of [frame, frame.slice(0, 90)]) {
      const res = await call(`${DEMO}&look=only`, { method: 'POST', cookie: owner, headers: { 'Content-Type': PARTS_MIME }, body: body as Uint8Array<ArrayBuffer> });
      expect(res.status).toBe(400);
    }
    expect((await load({ headers: PARTS })).headers.get('ETag')).toBe(tag);
  });

  it('refuses a save that brings its records, also one with changes, and takes the owner and other work', async () => {
    const { save, owner, member } = await setUp();
    await save(root(900), `${DEMO}&look=only`, owner);
    const res = await save(root(900), '/api/save', member);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain('look at only');
    const changed = root(900);
    (changed.models as { s1: { walls: Record<string, unknown> } }).s1.walls.mine = { id: 'mine' };
    expect((await save(changed, '/api/save', member)).status).toBe(403);
    expect((await save(root(900, 'other'), '/api/save', member)).status).toBe(200);
    expect((await save(root(900), '/api/save', owner)).status).toBe(200);
  });

  it('does not refuse what an earlier, open demo gave away', async () => {
    const { save, owner, member } = await setUp();
    await save(root(50), DEMO, owner);
    await save(root(50), `${DEMO}&look=only`, owner);
    expect((await save(root(50), '/api/save', member)).status).toBe(200);
  });

  it('lets only the owner publish, and look only from the app alone', async () => {
    const { call, save, owner, member } = await setUp();
    expect((await save(root(5), `${DEMO}&look=only`, member)).status).toBe(403);
    const json = await call(`${DEMO}&look=only`, { method: 'POST', cookie: owner, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(root(5)) });
    expect(json.status).toBe(415);
  });

  it('a new, empty project holds nothing that could be taken for the demo', async () => {
    const { save, owner, member } = await setUp();
    useStore.setState({ currentProject: null });
    const empty = useStore.getState().exportSaveObject();
    await save(empty, `${DEMO}&look=only`, owner);
    const blank = { ...root(0), models: { s1: emptyModel() } } as unknown as Record<string, unknown>;
    expect((await save(blank, '/api/save', member)).status).toBe(200);
  });
});
