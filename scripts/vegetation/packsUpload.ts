/**
 * CLI: bring the plant packs of the server up to date with the folder on this machine.
 *
 *   AGENT_TOKEN=... npm run plants:upload -- [--host <url>] [--keep] [--dry]
 *   AGENT_TOKEN=... npm run plants:upload -- --delete-all [--host <url>]
 *
 * Reads the packs `served.json` names for a species (packsPlugin.ts; the folder
 * is CADD_VEG_PACKS or ~/.cadd/veg-packs), makes each small (compactPack.ts),
 * sends what the server lacks, sets the species list, then deletes the packs
 * no species names any more (--keep leaves them). --dry says what it would do.
 * A run that was cut off goes on where it stopped, and says at which pack that
 * was. --host defaults to
 * OWNPLAN_HOST, else a local `wrangler dev` (port 8787).
 *
 * The token is the Worker's AGENT_TOKEN secret, read from the environment only
 * and never printed. Packs are licensed files: nothing of them enters the
 * repository, and what is printed names them by number.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { workerHost } from '../workerHost';
import { FIRST_BUNDLE } from '../../src/core/planting/packBundle';
import { compactPack, type CompactPack } from './compactPack';
import { defaultPacksRoot, servedPacks } from './packsPlugin';

const ROUTE = '/api/plant-packs';
/** Remembers the id of each pack's small form, so packs that did not change are not made again. Beside the packs. */
const MEMORY = 'uploaded.json';
/** Goes up when compactPack writes something else for the same pack. */
const FORM = 2;
const TRIES = 6;
/** A request that takes longer hangs: the largest file is some 5 MB, which a line of 0.5 Mbit/s carries in that time. */
const REQUEST_MS = 120_000;

export interface UploadArgs {
  host: string;
  keep: boolean;
  dry: boolean;
  deleteAll: boolean;
}
const usage = 'usage: plants:upload -- [--host <url>] [--keep] [--dry] | --delete-all [--host <url>]';

export const parsePlantsArgs = (argv: string[], envHost?: string): UploadArgs | string => {
  const out: UploadArgs = { host: envHost || 'http://localhost:8787', keep: false, dry: false, deleteAll: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue;
    if (a === '--host') {
      const v = argv[++i];
      if (!v) return '--host needs a value';
      out.host = v;
    } else if (a === '--keep') out.keep = true;
    else if (a === '--dry') out.dry = true;
    else if (a === '--delete-all') out.deleteAll = true;
    else return usage;
  }
  const origin = workerHost(out.host);
  return typeof origin === 'string' ? origin : { ...out, ...origin };
};

const clock = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const mb = (n: number): string => `${(n / 1e6).toFixed(1)} MB`;

/** No answer, or a fault of the server that may pass: the same run later can succeed. */
class Broken extends Error {}

type Server = (method: string, at: string, body?: Uint8Array | string, headers?: Record<string, string>) => Promise<Response>;

const serverOf = (host: string, token: string, send: typeof fetch, wait: number): Server => async (method, at, body, headers = {}) => {
  for (let go = 1; ; go++) {
    try {
      const res = await send(`${host}${ROUTE}${at}`, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body: body as BodyInit | undefined, signal: AbortSignal.timeout(REQUEST_MS) });
      if (res.ok) return res;
      const text = (await res.text()).slice(0, 200);
      // What the server refuses it refuses again; a fault on its side may pass.
      if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(`the server answered ${res.status}: ${text}`), { final: true });
      if (go === TRIES) throw new Broken(`the server answered ${res.status}: ${text}`);
    } catch (e) {
      if ((e as { final?: boolean }).final || e instanceof Broken) throw e;
      if (go === TRIES) throw new Broken(e instanceof Error ? e.message : String(e));
    }
    await new Promise((r) => setTimeout(r, wait * 2 ** (go - 1)));
  }
};

/** Changes when a file of the pack does. */
const markOf = (dir: string): string =>
  createHash('sha256')
    .update(JSON.stringify([FORM, fs.readdirSync(dir).sort().map((f) => [f, fs.statSync(path.join(dir, f)).size, fs.statSync(path.join(dir, f)).mtimeMs])]))
    .digest('hex');

export interface Uploaded {
  packs: number;
  sent: number;
  bytesSent: number;
  deleted: number;
}

export const uploadPacks = async (
  root: string,
  args: UploadArgs,
  token: string,
  say: (line: string) => void,
  send: typeof fetch = fetch,
  /** Before the second try of a request, ms; doubled before each one after it. */
  wait = 1000,
): Promise<Uploaded> => {
  let at = 'before the first pack';
  try {
    return await upload(root, args, serverOf(args.host, token, send, wait), say, (where) => (at = where));
  } catch (e) {
    if (!(e instanceof Broken)) throw e;
    throw new Error(`The connection broke ${at} (${e.message}). Run the same command again: it goes on from here.`);
  }
};

const upload = async (root: string, args: UploadArgs, server: Server, say: (line: string) => void, reached: (where: string) => void): Promise<Uploaded> => {
  const stored = async () => ((await (await server('GET', '?stored=1')).json()) as { packs: { id: string; bytes: number; files: string[] }[] }).packs;
  const there = new Map((await stored()).map((p) => [p.id, p]));
  const out: Uploaded = { packs: 0, sent: 0, bytesSent: 0, deleted: 0 };
  const drop = async (ids: string[]): Promise<void> => {
    for (const id of ids) {
      if (!args.dry) await server('DELETE', `/${id}`);
      out.deleted++;
    }
    if (ids.length) say(`${args.dry ? 'would delete' : 'deleted'} ${ids.length} packs`);
  };
  if (args.deleteAll) {
    if (!args.dry) await server('PUT', '', JSON.stringify({ species: {} }));
    await drop([...there.keys()]);
    return out;
  }

  const { species } = servedPacks(root);
  const packs = [...new Set(Object.values(species).flat())];
  if (!packs.length) throw new Error(`no pack in ${root} is named for a species`);
  out.packs = packs.length;
  const memoryFile = path.join(root, MEMORY);
  let memory: Record<string, { mark: string; id: string }> = {};
  try {
    memory = JSON.parse(fs.readFileSync(memoryFile, 'utf8')) as typeof memory;
  } catch {
    // none yet: every pack is made once
  }
  const started = Date.now();
  const idOf = new Map<string, string>();
  for (const [i, pack] of packs.entries()) {
    reached(`at pack ${i + 1} of ${packs.length}`);
    const dir = path.join(root, pack);
    const mark = markOf(dir);
    const known = memory[pack]?.mark === mark ? memory[pack].id : null;
    let did = 'there already';
    // A pack is whole when its first file is there: that is sent last.
    if (known && there.get(known)?.files.includes(FIRST_BUNDLE)) idOf.set(pack, known);
    else {
      const small: CompactPack = await compactPack((f) => fs.readFileSync(path.join(dir, path.basename(f))));
      idOf.set(pack, small.id);
      const have = there.get(small.id)?.files ?? [];
      const files = small.files.filter((f) => !have.includes(f.name)).sort((a, b) => Number(a.name === FIRST_BUNDLE) - Number(b.name === FIRST_BUNDLE));
      const bytes = files.reduce((n, f) => n + f.bytes.length, 0);
      if (!args.dry) {
        for (const f of files) {
          await server('PUT', `/${small.id}/${f.name}`, f.bytes, {
            'Content-Type': 'application/octet-stream',
            'X-Pack-Coding': f.encoding,
            'X-Pack-Sha256': createHash('sha256').update(f.bytes).digest('hex'),
          });
        }
        memory[pack] = { mark, id: small.id };
        fs.writeFileSync(memoryFile, JSON.stringify(memory));
      }
      if (files.length) {
        out.sent++;
        out.bytesSent += bytes;
        did = `${args.dry ? 'would send' : 'sent'} ${mb(bytes)}`;
      }
    }
    say(`${i + 1} / ${packs.length} packs (${Math.round(((i + 1) / packs.length) * 100)} %), ${clock(Date.now() - started)}, ${mb(out.bytesSent)} in all: pack ${i + 1} ${did}`);
  }
  reached('after the last pack');
  const list = Object.fromEntries(Object.entries(species).map(([id, of]) => [id, of.map((p) => idOf.get(p)!)]));
  if (!args.dry) await server('PUT', '', JSON.stringify({ species: list }), { 'Content-Type': 'application/json' });
  const wanted = new Set(idOf.values());
  if (!args.keep) await drop([...there.keys()].filter((id) => !wanted.has(id)));
  return out;
};

const main = async (): Promise<number> => {
  const args = parsePlantsArgs(process.argv.slice(2), process.env.OWNPLAN_HOST);
  if (typeof args === 'string') {
    console.error(args);
    return 2;
  }
  const token = process.env.AGENT_TOKEN;
  if (!token) {
    console.error('set AGENT_TOKEN in the environment');
    return 2;
  }
  console.log(`plant packs to ${args.host}`);
  const r = await uploadPacks(defaultPacksRoot(), args, token, (line) => console.log(line));
  console.log(`done: ${r.packs} packs, ${r.sent} ${args.dry ? 'to send' : 'sent'} (${mb(r.bytesSent)}), ${r.deleted} ${args.dry ? 'to delete' : 'deleted'}`);
  return 0;
};

// Run as a command only: tests import the parts above.
if (!process.env.VITEST) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
