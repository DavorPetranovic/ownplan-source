/**
 * Parts saves (incremental scale, stage 14; src/core/persistence/saveParts.ts).
 *
 * The oracle: a save cut into parts, framed, compressed, decoded and
 * assembled again is the same object, key order included: its compact JSON
 * equals JSON.stringify of what was saved, byte for byte. Through the store,
 * loading the assembled object gives the same workspace as loading the JSON
 * save (load(save(M)) == M on the generated medium project; large and a 10x
 * project with STRESS_LARGE=1). Old saves (the v70 and v81 fixtures) load
 * through the object path exactly as through JSON.
 */
import './ui/indexedDBStub'; // must load before @state/store
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assembleFrame,
  base64Decode,
  base64Encode,
  BIN_MARK,
  BIN_MIN_CHARS,
  CHUNK_TARGET,
  decodeEntries,
  emptySplitCache,
  encodeSaveFrame,
  FrameReader,
  frameOf,
  gzip,
  headRefs,
  keyHash,
  loadFrameStream,
  readFrame,
  splitSave,
} from '@core/persistence/saveParts';
import { serializeModel, withIdSource } from '@core/index';
import { seededIdSource } from '@core/stress/generate';
import { generateStressProject } from '@state/stress/catalog';
import { useStore } from '@state/store';
import { MAX_SAVE_BYTES } from '../worker/logic';
import { projectOf, tenfold } from './helpers/tenfold';

/** A seeded PRNG (mulberry32). */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Split, frame, decode and assemble: the whole trip a save makes. */
const roundTrip = async (root: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const split = await splitSave(root);
  const frame = await encodeSaveFrame(split);
  return assembleFrame(await decodeEntries(readFrame(frame), true));
};

const randomBytes = (n: number, seed: number): Uint8Array => {
  const r = rng(seed);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor(r() * 256);
  return out;
};

describe('base64', () => {
  it('encodes and decodes like Buffer at every length, and refuses what is not canonical', () => {
    for (let n = 0; n < 70; n++) {
      const bytes = randomBytes(n, n + 1);
      const s = base64Encode(bytes);
      expect(s).toBe(Buffer.from(bytes).toString('base64'));
      expect([...(base64Decode(s) ?? [])]).toEqual([...bytes]);
    }
    const big = randomBytes(100_003, 9);
    expect(base64Encode(big)).toBe(Buffer.from(big).toString('base64'));
    for (const bad of ['abc', 'ab=c', 'a===', 'QQ==QQ==', 'QR==', 'QUJ=', 'ab c', 'é123']) expect(base64Decode(bad), bad).toBeNull();
  });
});

describe('splitSave / assembleSave', () => {
  it('round-trips key order, odd keys, dropped undefined values and small inline tables', async () => {
    const table: Record<string, unknown> = {};
    for (let i = 0; i < 500; i++) table[`r_${i}`] = { id: `r_${i}`, v: i, skip: undefined, nested: { a: [1, 'x', null] } };
    table['10'] = { integerLike: true }; // integer-like keys order first, as in JSON.parse
    Object.defineProperty(table, '__proto__', { value: { own: 'key' }, enumerable: true, writable: true, configurable: true });
    table['gone'] = undefined;
    const model = { version: 105, edges: table, small: { a: 1, b: 2 }, list: [1, 2, 3], flag: true };
    const root = projectOf(model);
    const back = await roundTrip(root);
    expect(JSON.stringify(back)).toBe(JSON.stringify(root));
    const edges = (back.models as Record<string, Record<string, unknown>>).s1.edges as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(edges, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(edges)).toBe(Object.prototype);
  });

  it('keeps a bare model save (no project wrapper) as it was', async () => {
    const edges: Record<string, unknown> = {};
    for (let i = 0; i < 300; i++) edges[`e${i}`] = { id: `e${i}`, start: [i, 0], end: [i, 1] };
    const model = { version: 60, edges, profiles: {} };
    const back = await roundTrip(model);
    expect(JSON.stringify(back)).toBe(JSON.stringify(model));
  });

  it('chunk boundaries follow the keys: one inserted or edited record changes one chunk', async () => {
    const table: Record<string, unknown> = {};
    for (let i = 0; i < 5000; i++) table[`edge_${i.toString(36)}`] = { id: i, start: [i, i], end: [i + 1, i] };
    const before = await splitSave(projectOf({ edges: table }));
    const chunks = before.head.tables[0].p.length;
    // Average chunk size is about CHUNK_TARGET entries.
    expect(chunks).toBeGreaterThan(5000 / CHUNK_TARGET / 2);
    expect(chunks).toBeLessThan((5000 / CHUNK_TARGET) * 2);
    const had = new Set(before.parts.map((p) => p.hash));
    const edited = { ...table, edge_2s: { id: -1, start: [0, 0], end: [9, 9] } };
    const after = await splitSave(projectOf({ edges: edited }));
    expect(after.parts.filter((p) => !had.has(p.hash))).toHaveLength(1);
    // An insertion in the middle (rebuilt in order) changes only its own chunk.
    const inserted: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(table)) {
      inserted[k] = v;
      if (k === `edge_${(1000).toString(36)}`) inserted.edge_new = { id: 'new' };
    }
    const ins = await splitSave(projectOf({ edges: inserted }));
    const fresh = ins.parts.filter((p) => !had.has(p.hash));
    // The new key may itself end a chunk, which splits one chunk into two.
    expect(fresh.length).toBeGreaterThanOrEqual(1);
    expect(fresh.length).toBeLessThanOrEqual(2);
    expect(keyHash('edge_new')).toBeTypeOf('number');
  });

  it('a hash cache gives the same parts as a cold split', async () => {
    const table: Record<string, unknown> = {};
    for (let i = 0; i < 1000; i++) table[`k${i}`] = { i };
    const root = projectOf({ edges: table });
    const cold = await splitSave(root);
    const cache = emptySplitCache();
    await splitSave(root, cache);
    const warm = await splitSave(root, cache);
    expect(warm.headHash).toBe(cold.headHash);
    expect(warm.parts.map((p) => p.hash)).toEqual(cold.parts.map((p) => p.hash));
  });

  it('lifts base64 payloads of imported models and image references out as binary parts', async () => {
    const mesh = base64Encode(randomBytes(30_000, 3));
    const tex = base64Encode(randomBytes(9_000, 4));
    const notB64 = 'x'.repeat(BIN_MIN_CHARS + 10); // long, but not base64: stays inline
    const odd = `${base64Encode(randomBytes(3000, 5)).slice(0, -4)}QR==`; // not canonical: stays inline
    const defs = {
      d1: { id: 'd1', parts: [{ mesh: { positions: mesh, indices: tex } }], textures: [{ mime: 'image/png', data: tex }], rev: 'r' },
      d2: { id: 'd2', parts: [{ mesh: { positions: mesh, indices: notB64 } }], note: odd },
    };
    const refs = { ref1: { id: 'ref1', kind: 'image', image: { mime: 'image/jpeg', data: tex, width: 2, height: 2 } } };
    const root = projectOf({ importedModelDefs: defs, references: refs, edges: {} });
    const split = await splitSave(root);
    const bins = split.parts.filter((p) => p.kind === 'bin');
    expect(bins).toHaveLength(2); // mesh and tex, each once
    expect(split.head.bins).toHaveLength(2);
    const chunkText = new TextDecoder().decode(split.parts.find((p) => p.kind === 'json')!.raw);
    expect(chunkText).toContain(JSON.stringify(BIN_MARK).slice(1, -1));
    expect(chunkText).not.toContain(mesh);
    expect(chunkText).toContain(notB64);
    expect(chunkText).toContain(odd);
    const back = await roundTrip(root);
    expect(JSON.stringify(back)).toBe(JSON.stringify(root));
    // The model handed in is never changed by the split.
    expect(defs.d1.parts[0].mesh.positions).toBe(mesh);
  });

  it('a saved string that starts with the marker, or with NUL, round-trips beside lifted payloads (review fix)', async () => {
    const tex = base64Encode(randomBytes(3000, 7));
    const odd = [BIN_MARK + 'notes', '\u0000', '\u0000\u0000x', '\u0000bin:', BIN_MARK + 'a'.repeat(32), '\u0000' + tex];
    const refs: Record<string, unknown> = {
      r1: { id: 'r1', name: odd[0], image: { mime: 'image/png', data: tex } },
      r2: { id: 'r2', names: odd, fileName: '\u0000\u0000\u0000' },
    };
    const defs = { d1: { id: 'd1', parts: [{ name: odd[4], mesh: { positions: tex } }] } };
    const root = projectOf({ references: refs, importedModelDefs: defs, edges: {} });
    const split = await splitSave(root);
    expect(split.head.v).toBe(2);
    expect(JSON.stringify(await roundTrip(root))).toBe(JSON.stringify(root));
    // Also when no payload is lifted at all (a binary table with only odd names).
    const plain = projectOf({ references: { r: { id: 'r', name: odd[0] } }, edges: {} });
    expect(JSON.stringify(await roundTrip(plain))).toBe(JSON.stringify(plain));
    // A v1 head (written before the escape) still reads as it did.
    const v1 = await splitSave(projectOf({ references: { r: { id: 'r', name: '\u0000\u0000x', image: { data: tex } } }, edges: {} }));
    const f1 = await decodeEntries(readFrame(await encodeSaveFrame(v1)));
    const back1 = assembleFrame({ ...f1, head: { ...f1.head, v: 1 } }) as { models: { s1: { references: { r: { name: string } } } } };
    expect(back1.models.s1.references.r.name).toBe('\u0000\u0000\u0000x');
  });

  it('a load refuses a part whose bytes do not match its hash, and names it (review fix)', async () => {
    const table: Record<string, unknown> = {};
    for (let i = 0; i < 200; i++) table[`k${i}`] = { i };
    const split = await splitSave(projectOf({ edges: table }));
    const entries = readFrame(await encodeSaveFrame(split));
    const poison = await gzip(new TextEncoder().encode('[["poison",{"x":1}]]'));
    const tampered = entries.map((e, i) => (i === entries.length - 1 ? { ...e, gz: poison } : e));
    const bytes = frameOf(tampered);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    });
    await expect(loadFrameStream(stream)).rejects.toThrow(`part ${entries[entries.length - 1].hash} does not match its hash`);
  });

  it('refuses a corrupt part and a head from a newer format', async () => {
    const table: Record<string, unknown> = {};
    for (let i = 0; i < 200; i++) table[`k${i}`] = { i };
    const split = await splitSave(projectOf({ edges: table }));
    const frame = await encodeSaveFrame(split);
    const entries = readFrame(frame);
    const bad = entries.map((e, i) => (i === 1 ? { ...e, gz: e.gz.slice(0, e.gz.length - 3) } : e));
    await expect(decodeEntries(bad)).rejects.toThrow();
    const newer = { ...split.head, v: 99 };
    expect(() => assembleFrame({ head: newer, headHash: split.headHash, json: new Map(), bin: new Map() })).toThrow(/newer/);
  });
});

describe('frames', () => {
  it('stream in any slicing and give the same object', async () => {
    const table: Record<string, unknown> = {};
    for (let i = 0; i < 2000; i++) table[`k${i}`] = { i, s: 'abc'.repeat(i % 7) };
    const root = projectOf({ edges: table });
    const split = await splitSave(root);
    const frame = await encodeSaveFrame(split);
    const r = rng(7);
    for (let trial = 0; trial < 5; trial++) {
      const pieces: Uint8Array[] = [];
      for (let at = 0; at < frame.length; ) {
        const n = 1 + Math.floor(r() * (trial === 0 ? 3 : 5000));
        pieces.push(frame.subarray(at, at + n));
        at += n;
      }
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const p of pieces) c.enqueue(p);
          c.close();
        },
      });
      const { root: back, parts } = await loadFrameStream(stream);
      expect(JSON.stringify(back)).toBe(JSON.stringify(root));
      expect([...parts].sort()).toEqual(headRefs(split.head).sort());
    }
  });

  it('refuse a truncated frame and a foreign one', () => {
    const r = new FrameReader();
    expect(() => r.push(new Uint8Array([1, 2, 3, 4, 5]))).toThrow(/not a parts frame/);
    const t = new FrameReader();
    t.push(new Uint8Array([0x50, 0x52, 0x4d, 0x31, 0, 1, 2]));
    expect(() => t.end()).toThrow(/truncated/);
  });

  it('reads a frame cut at any byte the same as whole (oracle), and copies each byte once', { retry: 3 }, () => {
    let x = 7;
    const rnd = () => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 2 ** 32;
    const entries = [0, 1, 5000, 21, 70000].map((n, i) => {
      const gz = new Uint8Array(n);
      for (let j = 0; j < n; j++) gz[j] = (rnd() * 256) | 0;
      return { kind: (i === 0 ? 'head' : i % 2 ? 'json' : 'bin') as 'head' | 'json' | 'bin', hash: (i + 1).toString(16).padStart(32, '0'), gz };
    });
    const frame = frameOf(entries);
    const want = readFrame(frame);
    for (const max of [1, 3, 22, 4096]) {
      const r = new FrameReader();
      const got: ReturnType<typeof readFrame> = [];
      for (let at = 0; at < frame.length; ) {
        const n = 1 + Math.floor(rnd() * max);
        got.push(...r.push(frame.subarray(at, at + n)));
        at += n;
      }
      r.end();
      expect(got.length).toBe(want.length);
      got.forEach((e, i) => {
        expect(e.kind).toBe(want[i].kind);
        expect(e.hash).toBe(want[i].hash);
        expect(e.gz).toEqual(want[i].gz);
        expect(e.gz.buffer).not.toBe(frame.buffer); // no shared memory
      });
    }
    // Review fix (stage 14): one 24 MB part in 64 KB reads used to re-copy
    // the pending entry on every read (3.6 s, quadratic); now a few ms.
    const big = frameOf([{ kind: 'bin', hash: '0'.repeat(32), gz: new Uint8Array(24_000_000) }]);
    const r = new FrameReader();
    const t0 = performance.now();
    let n = 0;
    for (let at = 0; at < big.length; at += 65536) n += r.push(big.subarray(at, at + 65536)).length;
    r.end();
    expect(n).toBe(1);
    expect(performance.now() - t0).toBeLessThan(400);
  });

  it('a missing part fails assembly', async () => {
    const table: Record<string, unknown> = {};
    for (let i = 0; i < 200; i++) table[`k${i}`] = { i };
    const split = await splitSave(projectOf({ edges: table }));
    const frame = await encodeSaveFrame(split, (h) => h !== split.parts[0].hash);
    const decoded = await decodeEntries(readFrame(frame));
    expect(() => assembleFrame(decoded)).toThrow(/missing/);
  });
});

/**
 * Load `json` through the store, then the same save through parts; both
 * workspaces must match. A load mints fresh ids (tiles, migrated records), so
 * each load runs on the same seeded id source.
 */
const storeParity = async (json: string): Promise<{ legacy: string; parts: string }> => {
  const split = await splitSave(JSON.parse(json) as Record<string, unknown>);
  const back = assembleFrame(await decodeEntries(readFrame(await encodeSaveFrame(split))));
  expect(JSON.stringify(back)).toBe(JSON.stringify(JSON.parse(json)));
  const s = useStore.getState();
  const legacy = withIdSource(seededIdSource(), () => {
    s.loadJson(json);
    return useStore.getState().exportJson();
  });
  const parts = withIdSource(seededIdSource(), () => {
    useStore.getState().loadSaveObject(back);
    return useStore.getState().exportJson();
  });
  return { legacy, parts };
};

describe('through the store', () => {
  it('old saves (v70, v81 fixtures) load through parts exactly as through JSON', async () => {
    for (const f of ['save-v70.json', 'save-v81.json']) {
      const json = fs.readFileSync(path.join('tests', 'fixtures', f), 'utf8');
      const { legacy, parts } = await storeParity(json);
      expect(parts, f).toBe(legacy);
    }
  });

  it('load(save(M)) == M on the generated medium project', async () => {
    const m = generateStressProject('medium', 1);
    useStore.getState().loadJson(serializeModel(m));
    const saved = useStore.getState().exportSaveObject();
    const before = JSON.stringify(saved);
    const back = await roundTrip(saved);
    expect(JSON.stringify(back)).toBe(before);
    // and the workspace loaded from it saves the same again
    const s = useStore.getState();
    const legacy = withIdSource(seededIdSource(), () => {
      s.loadJson(before);
      return useStore.getState().exportJson();
    });
    const viaParts = withIdSource(seededIdSource(), () => {
      useStore.getState().loadSaveObject(back);
      return useStore.getState().exportJson();
    });
    expect(viaParts).toBe(legacy);
  }, 120_000);
});

describe.runIf(process.env.STRESS_LARGE === '1')('large and 10x (STRESS_LARGE=1)', () => {
  it('load(save(M)) == M on large and on a 10x project; a full save fits the online cap', async () => {
    const large = generateStressProject('large', 1);
    for (const [label, root] of [
      ['large', projectOf(JSON.parse(serializeModel(large)))],
      ['10x', tenfold(large)],
    ] as const) {
      const before = JSON.stringify(root);
      const split = await splitSave(root);
      const frame = await encodeSaveFrame(split);
      const back = assembleFrame(await decodeEntries(readFrame(frame), true));
      expect(JSON.stringify(back) === before, label).toBe(true);
      // The whole save, every part sent, under the Worker's cap; no string built near the save's size.
      expect(frame.length, label).toBeLessThan(MAX_SAVE_BYTES);
      const longest = Math.max(split.headRaw.length, ...split.parts.filter((p) => p.kind === 'json').map((p) => p.raw.length));
      expect(longest, label).toBeLessThan(before.length / 20);
      console.log(`${label}: compact JSON ${before.length} chars; full frame ${frame.length} bytes in ${split.parts.length} parts; longest part ${longest}`);
    }
  }, 600_000);
});
