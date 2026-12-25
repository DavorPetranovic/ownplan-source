/**
 * Serves baked plant packs to the app under the dev server, and only there
 * (`apply: 'serve'`). Packs are licensed files that live outside the repository,
 * in CADD_VEG_PACKS or ~/.cadd/veg-packs.
 *
 *   GET /api/plant-packs               { packs: [id], species: { speciesId: [id] } }
 *   GET /api/plant-packs/<id>/<file>   one file of one pack
 *
 * The answer to the first is `served.json` beside the packs; only packs it names
 * are handed out. Without that file every pack is, and no species is named.
 * Loopback callers only; anything else is 404.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

export const PACKS_PATH = '/api/plant-packs';

const MIME: Record<string, string> = {
  '.json': 'application/json',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export const defaultPacksRoot = (): string => process.env.CADD_VEG_PACKS || path.join(os.homedir(), '.cadd', 'veg-packs');

/** One path segment of a pack id or file name: no separators, no leading dot. */
const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

const isInside = (root: string, file: string): boolean => {
  const rel = path.relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** The file a request path names, or null when it is not one a pack may serve. */
export const resolvePackFile = (root: string, urlPath: string): { id: string; file: string } | null => {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (!rel.startsWith(`${PACKS_PATH}/`)) return null;
  const parts = rel.slice(PACKS_PATH.length + 1).split('/');
  if (parts.length !== 2 || !parts.every((p) => SEGMENT.test(p))) return null;
  if (!MIME[path.extname(parts[1]).toLowerCase()]) return null;
  const file = path.resolve(root, ...parts);
  return isInside(path.resolve(root), file) ? { id: parts[0], file } : null;
};

/** Resolves links and junctions, so one inside the folder cannot point out of it. */
const isFileInside = (root: string, file: string): boolean => {
  try {
    return isInside(fs.realpathSync(root), fs.realpathSync(file)) && fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** Pack ids: the sub-folders that hold a manifest. */
export const listPacks = (root: string): string[] => {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && SEGMENT.test(d.name) && !d.name.includes('.') && fs.existsSync(path.join(root, d.name, 'manifest.json')))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
};

export interface ServedPacks {
  packs: string[];
  /** Packs that show a species, best first. */
  species: Record<string, string[]>;
}

/** What may be handed out: `served.json`, less the packs that are not there. */
export const servedPacks = (root: string): ServedPacks => {
  const here = listPacks(root);
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, 'served.json'), 'utf8');
  } catch {
    return { packs: here, species: {} };
  }
  try {
    const v = JSON.parse(text) as Partial<ServedPacks>;
    const packs = here.filter((id) => Array.isArray(v.packs) && v.packs.includes(id));
    const species: Record<string, string[]> = {};
    for (const [key, ids] of Object.entries(v.species ?? {})) {
      const known = Array.isArray(ids) ? ids.filter((id) => packs.includes(id)) : [];
      if (known.length) species[key] = known;
    }
    return { packs, species };
  } catch {
    return { packs: [], species: {} };
  }
};

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** The caller is this machine, and addressed it by a local name (no DNS rebinding). */
export const isLoopback = (remote: string | undefined, host: string | undefined): boolean =>
  LOOPBACK.has(remote ?? '') && LOCAL_HOST.test(host ?? '');

export const packsMiddleware =
  (root: string) =>
  (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const url = req.url ?? '';
    const bare = url.split(/[?#]/)[0];
    if (bare !== PACKS_PATH && !bare.startsWith(`${PACKS_PATH}/`)) return next();
    const fail = (status: number): void => {
      res.statusCode = status;
      res.end();
    };
    if (!isLoopback(req.socket?.remoteAddress, req.headers.host)) return fail(403);
    if (req.method !== 'GET') return fail(405);
    res.setHeader('Cache-Control', 'no-cache');
    if (bare === PACKS_PATH) {
      res.setHeader('Content-Type', MIME['.json']);
      res.end(JSON.stringify(servedPacks(root)));
      return;
    }
    const hit = resolvePackFile(root, url);
    if (!hit || !isFileInside(root, hit.file) || !servedPacks(root).packs.includes(hit.id)) return fail(404);
    res.setHeader('Content-Type', MIME[path.extname(hit.file).toLowerCase()]);
    res.setHeader('Content-Length', fs.statSync(hit.file).size);
    // Closes the file too when the browser drops the request.
    pipeline(fs.createReadStream(hit.file), res, () => {});
  };

export const plantPacksPlugin = (root: string = defaultPacksRoot()): Plugin => ({
  name: 'plant-packs',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use(packsMiddleware(root));
  },
});
