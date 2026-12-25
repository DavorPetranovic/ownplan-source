/**
 * The dev server's parts saves (scripts/devSaveParts.ts, stage 14): the
 * Worker's contract on disk. A full save, then a delta; 422 for parts the
 * folder lacks; 409 for a stale base; each version also written as the
 * assembled save-NNNN.json the scripts read; a load frame per version.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assembleFrame, decodeEntries, encodeSaveFrame, readFrame, splitSave } from '@core/persistence/saveParts';
import { devForgetFrame, devLoadFrame, devSaveParts } from '../scripts/devSaveParts';

const root = (tag: string, edit?: number): Record<string, unknown> => {
  const edges: Record<string, unknown> = {};
  for (let i = 0; i < 800; i++) edges[`edge_${i}`] = { id: `edge_${i}`, start: [i, 0], end: [i, i === edit ? 99 : 1], tag };
  return { format: 'cad-d-project', version: 105, activeSpaceId: 's', spaceOrder: ['s'], spaces: { s: { id: 's' } }, models: { s: { edges } } };
};

let dir = '';
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe('devSaveParts', () => {
  it('saves full then delta, writes the JSON beside, and loads each version as a frame', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-parts-'));
    const a = root('a');
    const sa = await splitSave(a);
    expect(await devSaveParts(dir, await encodeSaveFrame(sa), 0, 0)).toMatchObject({ status: 200, version: 1 });
    const had = new Set(sa.parts.map((p) => p.hash));
    const b = root('a', 5);
    const sb = await splitSave(b);
    const delta = await encodeSaveFrame(sb, (h) => !had.has(h));
    expect(await devSaveParts(dir, delta, 1, 0)).toMatchObject({ status: 409, current: 1 });
    expect(await devSaveParts(dir, delta, 1, 1)).toMatchObject({ status: 200, version: 2 });
    expect(fs.readFileSync(path.join(dir, 'save-0002.json'), 'utf8')).toBe(JSON.stringify(b, null, 2));
    for (const [v, want] of [[1, a], [2, b]] as const) {
      const frame = await devLoadFrame(dir, v);
      expect(JSON.stringify(assembleFrame(await decodeEntries(readFrame(frame as Uint8Array), true)))).toBe(JSON.stringify(want));
    }
    const c = await splitSave(root('c'));
    const r = await devSaveParts(dir, await encodeSaveFrame(c, () => false), 2, null);
    expect(r.status).toBe(422);
    expect(fs.existsSync(path.join(dir, 'save-0003.json'))).toBe(false);
    // A version written as JSON has no frame.
    fs.writeFileSync(path.join(dir, 'save-0003.json'), '{}');
    expect(await devLoadFrame(dir, 3)).toBeNull();
  });

  it('a JSON written later under a parts version wins over the stale .head (review fix)', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-parts-'));
    expect(await devSaveParts(dir, await encodeSaveFrame(await splitSave(root('old'))), 0, 0)).toMatchObject({ status: 200, version: 1 });
    expect(await devLoadFrame(dir, 1)).not.toBeNull();
    // A checkout, a script or an agent replaces save-0001.json; the ignored .head stays.
    fs.writeFileSync(path.join(dir, 'save-0001.json'), JSON.stringify(root('new'), null, 2));
    expect(fs.existsSync(path.join(dir, 'save-0001.head'))).toBe(true);
    expect(await devLoadFrame(dir, 1)).toBeNull();
    // The same bytes again (a checkout of the saved file) serve the frame again.
    const s2 = await devSaveParts(dir, await encodeSaveFrame(await splitSave(root('two'))), 1, 1);
    expect(s2).toMatchObject({ status: 200, version: 2 });
    const saved = fs.readFileSync(path.join(dir, 'save-0002.json'));
    fs.writeFileSync(path.join(dir, 'save-0002.json'), '{}');
    expect(await devLoadFrame(dir, 2)).toBeNull();
    fs.writeFileSync(path.join(dir, 'save-0002.json'), saved);
    expect(await devLoadFrame(dir, 2)).not.toBeNull();
    // A .head from before the review fix (head hash only) is not trusted.
    fs.writeFileSync(path.join(dir, 'save-0002.head'), fs.readFileSync(path.join(dir, 'save-0002.head'), 'utf8').split('\n')[0]);
    expect(await devLoadFrame(dir, 2)).toBeNull();
    devForgetFrame(dir, 2);
    expect(fs.existsSync(path.join(dir, 'save-0002.head'))).toBe(false);
  });

  it('two overlapping saves never both pass the base check or share a number (review fix)', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-parts-'));
    // The newest version on disk, read when asked (vite.config.ts latestSave).
    const latest = () =>
      Math.max(0, ...fs.readdirSync(dir).map((n) => /^save-(\d{4})\.json$/.exec(n)).filter((m) => m !== null).map((m) => Number(m![1])));
    const [fa, fb] = await Promise.all([encodeSaveFrame(await splitSave(root('a'))), encodeSaveFrame(await splitSave(root('b')))]);
    // Both from base 0, started together: one lands as 1, the other is stale.
    const rs = await Promise.all([devSaveParts(dir, fa, latest, 0), devSaveParts(dir, fb, latest, 0)]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(rs.find((r) => r.status === 409)).toMatchObject({ current: 1 });
    // Unchecked (no base), they take the next two numbers.
    const us = await Promise.all([devSaveParts(dir, fa, latest, null), devSaveParts(dir, fb, latest, null)]);
    expect(us.map((r) => (r.status === 200 ? r.version : 0)).sort()).toEqual([2, 3]);
  });

  it('with a ceiling, refuses a delta whose whole save passes it (413), as the Worker does', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-parts-'));
    const sa = await splitSave(root('a'));
    const full = await encodeSaveFrame(sa);
    expect(await devSaveParts(dir, full, 0, null, full.length)).toMatchObject({ status: 200 });
    const had = new Set(sa.parts.map((p) => p.hash));
    const sb = await splitSave(root('a', 5));
    const delta = await encodeSaveFrame(sb, (h) => !had.has(h));
    const whole = (await encodeSaveFrame(sb)).length;
    expect(delta.length).toBeLessThan(whole);
    expect(await devSaveParts(dir, delta, 1, null, whole - 1)).toMatchObject({ status: 413 });
    expect(fs.existsSync(path.join(dir, 'save-0002.json'))).toBe(false);
    expect(await devSaveParts(dir, delta, 1, null, whole)).toMatchObject({ status: 200, version: 2 });
  });
});
