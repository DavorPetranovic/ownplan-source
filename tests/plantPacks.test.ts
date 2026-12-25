/**
 * The dev server that hands out plant packs (scripts/vegetation/packsPlugin.ts)
 * stays inside its folder, and no model or picture file sits in the vegetation folders.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { execFileSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isLoopback, listPacks, packsMiddleware, plantPacksPlugin, resolvePackFile, servedPacks } from '../scripts/vegetation/packsPlugin';

const REPO = path.resolve(__dirname, '..');
const P = '/api/plant-packs';
let base = '';
let root = '';

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'plant-packs-'));
  root = path.join(base, 'packs');
  fs.mkdirSync(path.join(root, 'a1b2'), { recursive: true });
  fs.mkdirSync(path.join(root, 'c3d4'));
  fs.mkdirSync(path.join(root, 'empty'));
  fs.writeFileSync(path.join(root, 'a1b2', 'manifest.json'), '{"id":"a1b2"}');
  fs.writeFileSync(path.join(root, 'c3d4', 'manifest.json'), '{"id":"c3d4"}');
  fs.writeFileSync(path.join(root, 'a1b2', 'notes.txt'), 'no');
  fs.writeFileSync(path.join(root, 'sources.json'), '{"private":1}');
  fs.writeFileSync(path.join(base, 'secret.json'), '{}');
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

interface Answer {
  status: number;
  body: string;
  passed: boolean;
}

const get = (url: string, over: Partial<{ method: string; remote: string; host: string; root: string }> = {}): Promise<Answer> =>
  new Promise((resolve) => {
    const out = new PassThrough();
    const chunks: Buffer[] = [];
    const res = Object.assign(out, { statusCode: 200, setHeader: () => {} }) as unknown as ServerResponse;
    out.on('data', (c: Buffer) => chunks.push(c));
    out.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), passed: false }));
    const req = {
      url,
      method: over.method ?? 'GET',
      headers: { host: over.host ?? 'localhost:5192' },
      socket: { remoteAddress: over.remote ?? '127.0.0.1' },
    } as unknown as IncomingMessage;
    packsMiddleware(over.root ?? root)(req, res, () => resolve({ status: 0, body: '', passed: true }));
  });

describe('plant packs under the dev server', () => {
  it('runs in the dev server only', () => {
    expect(plantPacksPlugin(root).apply).toBe('serve');
  });

  it('serves a file of a pack and lists the packs that hold a manifest', async () => {
    expect((await get(`${P}/a1b2/manifest.json`)).body).toBe('{"id":"a1b2"}');
    expect(listPacks(root)).toEqual(['a1b2', 'c3d4']);
    expect(JSON.parse((await get(P)).body)).toEqual({ packs: ['a1b2', 'c3d4'], species: {} });
  });

  it('hands out only what served.json names', async () => {
    const file = path.join(root, 'served.json');
    fs.writeFileSync(file, JSON.stringify({ packs: ['a1b2', 'gone'], species: { oak: ['c3d4', 'a1b2'], elm: ['c3d4'] } }));
    try {
      expect(servedPacks(root)).toEqual({ packs: ['a1b2'], species: { oak: ['a1b2'] } });
      expect((await get(`${P}/a1b2/manifest.json`)).status).toBe(200);
      expect((await get(`${P}/c3d4/manifest.json`)).status).toBe(404);
      fs.writeFileSync(file, 'not json');
      expect(servedPacks(root)).toEqual({ packs: [], species: {} });
    } finally {
      fs.rmSync(file);
    }
  });

  it('leaves every other address to the next handler', async () => {
    expect((await get('/src/main.tsx')).passed).toBe(true);
    expect((await get('/api/plant-packs-other')).passed).toBe(true);
  });

  it.each([
    '/../secret.json',
    '/a1b2/../../secret.json',
    '/%2e%2e/secret.json',
    '/..%2fsecret.json',
    '/a1b2/..%5c..%5csecret.json',
    '//etc/passwd.json',
    '/C:/secret.json',
    '/a1b2/manifest.json%00.png',
    '/%zz/manifest.json',
    '/sources.json',
    '/served.json',
    '/a1b2/notes.txt',
    '/a1b2/deep/manifest.json',
    '/',
  ])('refuses %s', async (tail) => {
    expect(resolvePackFile(root, P + tail)).toBeNull();
    expect((await get(P + tail)).status).toBe(404);
  });

  it('does not follow a link out of the folder', async () => {
    fs.mkdirSync(path.join(base, 'outside'), { recursive: true });
    fs.writeFileSync(path.join(base, 'outside', 'manifest.json'), '{"out":1}');
    fs.symlinkSync(path.join(base, 'outside'), path.join(root, 'linked'), 'junction');
    try {
      expect((await get(`${P}/linked/manifest.json`)).status).toBe(404);
    } finally {
      fs.unlinkSync(path.join(root, 'linked'));
    }
  });

  it('answers 404 for a missing file and an empty list for a missing folder', async () => {
    expect((await get(`${P}/a1b2/mesh0.bin`)).status).toBe(404);
    expect(JSON.parse((await get(P, { root: path.join(base, 'absent') })).body)).toEqual({ packs: [], species: {} });
  });

  it('answers this machine only', async () => {
    expect(isLoopback('::1', '[::1]:5192')).toBe(true);
    expect((await get(`${P}/a1b2/manifest.json`, { remote: '192.168.1.9' })).status).toBe(403);
    expect((await get(`${P}/a1b2/manifest.json`, { host: 'evil.example' })).status).toBe(403);
    expect((await get(`${P}/a1b2/manifest.json`, { method: 'POST' })).status).toBe(405);
  });
});

describe('vegetation folders', () => {
  const DIRS = ['src/render/vegetation', 'scripts/vegetation'];
  const ASSET = /[.](fbx|obj|3ds|skp|glb|gltf|bin|ktx2|png|jpe?g|webp|tiff?)$/i;

  it('hold no model or picture file, on disk or in git', () => {
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (ASSET.test(e.name)) found.push(path.relative(REPO, p));
      }
    };
    for (const d of DIRS) walk(path.join(REPO, d));
    const tracked = execFileSync('git', ['ls-files', '--', ...DIRS], { cwd: REPO, encoding: 'utf8' });
    found.push(...tracked.split('\n').filter((f) => ASSET.test(f)));
    expect(found).toEqual([]);
  });
});
