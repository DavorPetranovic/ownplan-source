/**
 * CLI: upload one zip to the model library (File > Model Library in the app).
 *
 *   AGENT_TOKEN=... npm run library:upload -- --name "<name>" --category "<category>" [--host <url>] <model.zip>
 *
 * The zip holds one model file (.fbx/.glb/.obj/.3ds/.stl) plus its textures.
 * The token is the Worker's AGENT_TOKEN secret, read from the environment only.
 * Prints the new entry's id. Model content never enters the repository: it is
 * stored by the Worker. --host defaults to a local `wrangler dev` (port 8787).
 */
import fs from 'node:fs';
import path from 'node:path';
import { workerHost } from '../workerHost';

interface Args {
  host: string;
  name: string;
  category: string;
  file: string;
}

const usage = 'usage: library:upload -- --name <name> --category <category> [--host <url>] <model.zip>';

export const parseUploadArgs = (argv: string[]): Args | string => {
  const out: Partial<Args> = { host: 'http://localhost:8787' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue;
    if (a === '--host' || a === '--name' || a === '--category') {
      const v = argv[++i];
      if (v === undefined) return `${a} needs a value`;
      out[a.slice(2) as 'host' | 'name' | 'category'] = v;
    } else if (a.startsWith('--')) return `unknown option ${a}`;
    else if (out.file) return 'one zip per upload';
    else out.file = a;
  }
  if (!out.name || !out.category || !out.file) return usage;
  const origin = workerHost(out.host);
  return typeof origin === 'string' ? origin : { name: out.name, category: out.category, file: out.file, ...origin };
};

const main = async (): Promise<number> => {
  const args = parseUploadArgs(process.argv.slice(2));
  if (typeof args === 'string') {
    console.error(args);
    return 2;
  }
  const token = process.env.AGENT_TOKEN;
  if (!token) {
    console.error('set AGENT_TOKEN in the environment');
    return 2;
  }
  if (!args.file.toLowerCase().endsWith('.zip')) {
    console.error('upload a .zip (the model file plus its textures)');
    return 2;
  }
  const bytes = fs.readFileSync(args.file);
  const started = Date.now();
  console.log(`uploading ${path.basename(args.file)} (${(bytes.length / 1e6).toFixed(1)} MB) to ${args.host} ...`);
  const q = new URLSearchParams({ name: args.name, category: args.category });
  const res = await fetch(`${args.host.replace(/\/+$/, '')}/api/library?${q}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' },
    body: bytes,
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`upload failed (${res.status}): ${text}`);
    return 1;
  }
  const { id } = JSON.parse(text) as { id: string };
  console.log(`done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  console.log(id);
  return 0;
};

if (!process.env.VITEST) main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(2);
  });
