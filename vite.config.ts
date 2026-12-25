import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { acceptsParts, checkSignOffBody, isPartsBody, isStaleBase, missingPartsBody, parseBaseVersion, PARTS_MIME, staleSaveBody } from './worker/logic';
import { notesPut, NOTES_BASE_HEADER, NOTES_VERSION_HEADER } from './worker/notes';
import { devForgetFrame, devLoadFrame, devSaveParts } from './scripts/devSaveParts';
import { plantPacksPlugin } from './scripts/vegetation/packsPlugin';

/**
 * Build identity baked into the bundle (Help ▸ About This Build…). Because the
 * bundle IS the deploy, whatever the running app reports is exactly what's
 * live — so after a hard reload the About sheet answers "did my push land?"
 * without guessing from behaviour. Cloudflare Workers Builds exposes the commit
 * via WORKERS_CI_COMMIT_SHA/BRANCH; anywhere else we ask the local git checkout.
 * The recent-commit list is best-effort (CI shallow clones may only have HEAD).
 */
// Run git against THIS config's repo (not the vite process cwd — a worktree's
// server started from elsewhere would otherwise report the wrong checkout).
const REPO_ROOT = fileURLToPath(new URL('.', import.meta.url));
const git = (args: string): string => {
  // An extracted source ZIP may sit inside another repository. Do not bundle that project's history.
  if (!fs.existsSync(path.join(REPO_ROOT, '.git'))) return '';
  try {
    return execSync(`git ${args}`, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};

const buildInfo = (mode: string) => {
  const envSha = process.env.WORKERS_CI_COMMIT_SHA ?? process.env.CF_PAGES_COMMIT_SHA ?? '';
  const sha = (envSha || git('rev-parse HEAD') || 'unknown').slice(0, 7);
  const branch =
    process.env.WORKERS_CI_BRANCH ?? process.env.CF_PAGES_BRANCH ?? git('branch --show-current');
  return {
    version: JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version as string,
    sha,
    branch: branch || 'unknown',
    subject: git('log -1 --format="%s"'),
    buildTime: new Date().toISOString(),
    mode,
    // "hash|iso-date|subject" per line, newest first; empty on shallow clones.
    // Format is quoted — unquoted, the shell eats the `|` separators as pipes.
    recent: git('log -8 --format="%h|%aI|%s"')
      .split('\n')
      .filter(Boolean),
  };
};

/**
 * Dev-only project persistence to the repo working tree. The Save button POSTs
 * the active model JSON to `/api/save`, which writes an incrementing
 * `dev-saves/save-NNNN.json` (so every save is kept as history and is visible in
 * the repo). On startup the app GETs `/api/load-latest` to restore the newest
 * save. This is a stopgap for local development — no auth, no production build
 * (the plugin only runs under `vite` serve). We'll replace it with real storage.
 */
const SAVE_DIR = fileURLToPath(new URL('./dev-saves', import.meta.url));
const SAVE_RE = /^save-(\d+)\.json$/;

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });

const readBytes = (req: IncomingMessage): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on('data', (chunk: Buffer) => parts.push(chunk));
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(parts))));
    req.on('error', reject);
  });

const latestSave = (): { version: number; file: string } | null => {
  if (!fs.existsSync(SAVE_DIR)) return null;
  const versions = fs
    .readdirSync(SAVE_DIR)
    .map((name) => SAVE_RE.exec(name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]));
  if (versions.length === 0) return null;
  const version = Math.max(...versions);
  return { version, file: path.join(SAVE_DIR, `save-${String(version).padStart(4, '0')}.json`) };
};

const devSavePlugin = (): Plugin => ({
  name: 'ownplan-dev-save',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/api/save', async (req: IncomingMessage, res: ServerResponse, next) => {
      if (req.method !== 'POST') return next();
      try {
        // A parts save (stage 14): scripts/devSaveParts.ts, the Worker's contract.
        if (isPartsBody(req.headers['content-type'])) {
          const base = parseBaseVersion(req.headers['x-base-version'] as string | undefined);
          // Read the newest version when writing, after every await (devSaveParts), not before the body arrives.
          const current = () => latestSave()?.version ?? 0;
          const r = base === 'bad' ? { status: 400 as const, error: 'X-Base-Version must be a save version' } : await devSaveParts(SAVE_DIR, await readBytes(req), current, base);
          res.statusCode = r.status;
          res.setHeader('Content-Type', 'application/json');
          if (r.status === 409) res.setHeader('X-Save-Version', String(r.current));
          res.end(
            JSON.stringify(
              r.status === 200
                ? { ok: true, version: r.version, file: r.file }
                : r.status === 409
                  ? staleSaveBody(base as number, r.current)
                  : r.status === 422
                    ? missingPartsBody(r.missing)
                    : { ok: false, error: r.error },
            ),
          );
          return;
        }
        const body = await readBody(req);
        JSON.parse(body); // reject malformed payloads before touching disk
        fs.mkdirSync(SAVE_DIR, { recursive: true });
        // The Worker's base-version check (worker/logic.ts parseBaseVersion):
        // a stale tab gets 409; no header saves unchecked, as scripts do.
        const current = latestSave()?.version ?? 0;
        const base = parseBaseVersion(req.headers['x-base-version'] as string | undefined);
        if (base === 'bad' || isStaleBase(base, current)) {
          res.statusCode = base === 'bad' ? 400 : 409;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('X-Save-Version', String(current));
          res.end(JSON.stringify(base === 'bad' ? { ok: false, error: 'X-Base-Version must be a save version' } : staleSaveBody(base as number, current)));
          return;
        }
        const version = current + 1;
        const file = `save-${String(version).padStart(4, '0')}.json`;
        fs.writeFileSync(path.join(SAVE_DIR, file), body, 'utf8');
        devForgetFrame(SAVE_DIR, version);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, version, file }));
      } catch (err) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      }
    });

    server.middlewares.use('/api/load-latest', async (req: IncomingMessage, res: ServerResponse, next) => {
      if (req.method !== 'GET') return next();
      const latest = latestSave();
      if (!latest) {
        res.statusCode = 204; // no save yet
        res.end();
        return;
      }
      // A version saved as parts goes out as its frame to a client that asks.
      const frame = acceptsParts(req.headers.accept) ? await devLoadFrame(SAVE_DIR, latest.version) : null;
      if (frame) {
        res.statusCode = 200;
        res.setHeader('Content-Type', PARTS_MIME);
        res.setHeader('X-Save-Version', String(latest.version));
        res.end(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-Save-Version', String(latest.version));
      res.end(fs.readFileSync(latest.file, 'utf8'));
    });

    // Dev/bug/feature notes (DevNotesPanel): same GET/PUT contract as the
    // deployed Worker (worker/index.ts), stored as dev-saves/notes.json here.
    const notesFile = path.join(SAVE_DIR, 'notes.json');
    server.middlewares.use('/api/notes', async (req: IncomingMessage, res: ServerResponse, next) => {
      // The version is a hash of the file: a save names the one it was made from (worker/notes.ts).
      const readStored = () => {
        const stored = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : '[]';
        return { stored, version: createHash('sha1').update(stored).digest('hex').slice(0, 12) };
      };
      if (req.method === 'GET') {
        const { stored, version } = readStored();
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader(NOTES_VERSION_HEADER, version);
        res.end(stored);
        return;
      }
      if (req.method !== 'PUT') return next();
      try {
        const items: unknown = JSON.parse(await readBody(req));
        if (!Array.isArray(items)) throw new Error('notes payload must be a JSON array');
        // Read after the body arrived: from here to the write nothing awaits.
        const { stored, version } = readStored();
        const base = req.headers[NOTES_BASE_HEADER.toLowerCase()];
        const put = notesPut(stored, version, typeof base === 'string' ? base : null, items);
        if (put.ok) {
          fs.mkdirSync(SAVE_DIR, { recursive: true });
          fs.writeFileSync(notesFile, put.body, 'utf8');
        }
        const now = put.ok ? createHash('sha1').update(put.body).digest('hex').slice(0, 12) : version;
        res.statusCode = put.ok ? 200 : put.status;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader(NOTES_VERSION_HEADER, now);
        res.end(JSON.stringify(put.ok ? { ok: true, version: now } : { ok: false, error: put.error, version: now }));
      } catch (err) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      }
    });

    // Images pasted into Dev Notes: same GET/PUT contract as the deployed Worker
    // (/api/note-images/<sha256>), stored as dev-saves/note-images/<sha>.<ext>.
    const imageDir = path.join(SAVE_DIR, 'note-images');
    const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
    server.middlewares.use('/api/note-images', async (req: IncomingMessage, res: ServerResponse, next) => {
      const sha = /^\/([0-9a-f]{64})$/.exec((req.url ?? '').split('?')[0])?.[1];
      if (!sha || (req.method !== 'GET' && req.method !== 'PUT')) return next();
      const fail = (status: number, error: string) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error }));
      };
      if (req.method === 'GET') {
        const hit = Object.entries(IMAGE_EXT).find(([, ext]) => fs.existsSync(path.join(imageDir, `${sha}.${ext}`)));
        if (!hit) return fail(404, 'no such image');
        res.statusCode = 200;
        res.setHeader('Content-Type', hit[0]);
        res.end(fs.readFileSync(path.join(imageDir, `${sha}.${hit[1]}`)));
        return;
      }
      const mime = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (!IMAGE_EXT[mime]) return fail(415, 'not an allowed image type');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const bytes = Buffer.concat(chunks);
      if (bytes.length === 0 || bytes.length > 5_000_000) return fail(400, 'an image must be 1 byte to 5 MB');
      if (createHash('sha256').update(bytes).digest('hex') !== sha) return fail(400, 'the bytes do not match their hash');
      fs.mkdirSync(imageDir, { recursive: true });
      fs.writeFileSync(path.join(imageDir, `${sha}.${IMAGE_EXT[mime]}`), bytes);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, sha, bytes: bytes.length }));
    });

    // Performance captures (PerfRecorder): same GET/POST/DELETE contract as the
    // deployed Worker (worker/index.ts), stored as dev-saves/perf.json here. POST
    // appends a batch and keeps the newest 200; DELETE resets between sessions.
    const perfFile = path.join(SAVE_DIR, 'perf.json');
    const readPerf = (): unknown[] => {
      if (!fs.existsSync(perfFile)) return [];
      try {
        const parsed = JSON.parse(fs.readFileSync(perfFile, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };
    server.middlewares.use('/api/perf', async (req: IncomingMessage, res: ServerResponse, next) => {
      if (req.method === 'GET') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(readPerf()));
        return;
      }
      if (req.method === 'DELETE') {
        fs.mkdirSync(SAVE_DIR, { recursive: true });
        fs.writeFileSync(perfFile, '[]', 'utf8');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method !== 'POST') return next();
      try {
        const body = await readBody(req);
        const arr = JSON.parse(body);
        if (!Array.isArray(arr)) throw new Error('perf payload must be a JSON array');
        // Newest last; keep the most recent 200 across appends.
        const merged = [...readPerf(), ...arr].slice(-200);
        fs.mkdirSync(SAVE_DIR, { recursive: true });
        fs.writeFileSync(perfFile, JSON.stringify(merged), 'utf8');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, stored: arr.length }));
      } catch (err) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      }
    });

    // P1 flywheel ledgers (state/actionLog.ts, core/review/types.ts): same
    // append-only GET/POST contract as the deployed Worker, stored as
    // dev-saves/events.json / corrections.json here. Dev keeps everything —
    // no auth, no retention cap (the files are gitignored with dev-saves).
    const ledger = (name: string) => {
      const file = path.join(SAVE_DIR, `${name}.json`);
      const read = (): unknown[] => {
        if (!fs.existsSync(file)) return [];
        try {
          const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      };
      return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        if (req.method === 'GET') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          // Newest first, like the Worker's LEDGER_PAGE reads.
          res.end(JSON.stringify(read().slice(-500).reverse()));
          return;
        }
        if (req.method !== 'POST') return next();
        try {
          const arr = JSON.parse(await readBody(req));
          if (!Array.isArray(arr)) throw new Error(`${name} payload must be a JSON array`);
          const merged = [...read(), ...arr];
          fs.mkdirSync(SAVE_DIR, { recursive: true });
          fs.writeFileSync(file, JSON.stringify(merged), 'utf8');
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, stored: arr.length, total: merged.length }));
        } catch (err) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      };
    };
    server.middlewares.use('/api/events', ledger('events'));
    server.middlewares.use('/api/corrections', ledger('corrections'));

    // Issue ledger (S9; D8 B, DM-51 / DM-53, OQ-27 A): the add-only record of
    // every Issue, outside the project save, under dev-saves/issues/.
    //   GET  /api/issues                 every record, oldest first
    //   POST /api/issues                 append one record; a duplicate id, a
    //                                    seq gap or a file it names that is not
    //                                    stored yet is refused (409 / 400)
    //   PUT  /api/issues/files/<sha256>  store bytes (an issued file or a
    //                                    snapshot) under their own hash; the
    //                                    hash is checked, nothing is replaced
    //   GET  /api/issues/files/<sha256>  the stored bytes
    // Nothing here edits or deletes: a correction is a new issue.
    const ISSUE_DIR = path.join(SAVE_DIR, 'issues');
    const ISSUE_FILES = path.join(ISSUE_DIR, 'files');
    const ledgerFile = path.join(ISSUE_DIR, 'ledger.json');
    const signOffFile = path.join(ISSUE_DIR, 'signoffs.json');
    const readIssues = (): { id?: string; seq?: number; files?: { blobId?: string }[]; snapshot?: { blobId?: string } }[] => {
      if (!fs.existsSync(ledgerFile)) return [];
      try {
        const parsed = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };
    const readBytes = (req: IncomingMessage): Promise<Buffer> =>
      new Promise((resolve, reject) => {
        const parts: Buffer[] = [];
        req.on('data', (c: Buffer) => parts.push(c));
        req.on('end', () => resolve(Buffer.concat(parts)));
        req.on('error', reject);
      });
    const sendJson = (res: ServerResponse, status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body));
    };
    server.middlewares.use('/api/issues', async (req: IncomingMessage, res: ServerResponse, next) => {
      const sub = (req.url ?? '/').split('?')[0];
      const blob = /^\/files\/([0-9a-f]{64})$/.exec(sub);
      try {
        if (blob) {
          const file = path.join(ISSUE_FILES, blob[1]);
          if (req.method === 'GET') {
            if (!fs.existsSync(file)) return sendJson(res, 404, { ok: false, error: 'no such file' });
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/octet-stream');
            res.end(fs.readFileSync(file));
            return;
          }
          if (req.method !== 'PUT') return next();
          const bytes = await readBytes(req);
          const sha = createHash('sha256').update(bytes).digest('hex');
          if (sha !== blob[1]) return sendJson(res, 400, { ok: false, error: 'the bytes do not match their hash' });
          fs.mkdirSync(ISSUE_FILES, { recursive: true });
          // Insert-only: the same hash is the same bytes, so an existing file stays.
          if (!fs.existsSync(file)) fs.writeFileSync(file, bytes);
          return sendJson(res, 200, { ok: true, blobId: sha, bytes: bytes.length });
        }
        if (sub === '/signoffs') {
          // Sign-offs (G37), the Worker's contract; dev has no accounts, so the signer is not checked.
          const readSignOffs = (): { id?: string }[] => {
            if (!fs.existsSync(signOffFile)) return [];
            try {
              const parsed = JSON.parse(fs.readFileSync(signOffFile, 'utf8'));
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          };
          if (req.method === 'GET') return sendJson(res, 200, readSignOffs());
          if (req.method !== 'POST') return next();
          const body = await readBody(req);
          const all = readSignOffs();
          const check = checkSignOffBody(
            body,
            {
              issueBody: (id) => {
                const rec = readIssues().find((r) => r.id === id);
                return rec ? JSON.stringify(rec) : null;
              },
              hasId: (id) => all.some((r) => r.id === id),
            },
            undefined,
          );
          if (!check.ok) return sendJson(res, check.status, { ok: false, error: check.error });
          fs.mkdirSync(ISSUE_DIR, { recursive: true });
          fs.writeFileSync(signOffFile, JSON.stringify([...all, JSON.parse(body)]), 'utf8');
          return sendJson(res, 200, { ok: true, id: check.id });
        }
        if (sub !== '/' && sub !== '') return next();
        if (req.method === 'GET') return sendJson(res, 200, readIssues());
        if (req.method !== 'POST') return next();
        const rec = JSON.parse(await readBody(req)) as {
          id?: unknown;
          seq?: unknown;
          files?: { blobId?: unknown }[];
          snapshot?: { blobId?: unknown };
        };
        if (typeof rec?.id !== 'string' || typeof rec.seq !== 'number') throw new Error('an issue needs an id and a seq');
        const all = readIssues();
        if (all.some((r) => r.id === rec.id)) return sendJson(res, 409, { ok: false, error: `issue ${rec.id} is already recorded` });
        const last = all.reduce((m, r) => Math.max(m, typeof r.seq === 'number' ? r.seq : 0), 0);
        if (rec.seq !== last + 1) return sendJson(res, 409, { ok: false, error: `the next issue is number ${last + 1}`, expected: last + 1 });
        const blobs = [...(rec.files ?? []).map((f) => f.blobId), rec.snapshot?.blobId];
        const missing = blobs.filter((b) => typeof b !== 'string' || !fs.existsSync(path.join(ISSUE_FILES, b)));
        if (missing.length) return sendJson(res, 400, { ok: false, error: 'a file the issue names is not stored', missing });
        fs.mkdirSync(ISSUE_DIR, { recursive: true });
        fs.writeFileSync(ledgerFile, JSON.stringify([...all, rec]), 'utf8');
        return sendJson(res, 200, { ok: true, seq: rec.seq });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: String(err) });
      }
    });
  },
});

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), devSavePlugin(), plantPacksPlugin()],
  // Compile-time constant (see buildInfo above); declared in src/vite-env.d.ts.
  define: { __BUILD_INFO__: JSON.stringify(buildInfo(mode)) },
  // `npm run dev:stable` (mode "stable") turns OFF hot-module replacement, so an
  // open browser tab never auto-updates while edits land in the background. You
  // pull changes in with a manual full reload (Ctrl-R) on your own schedule.
  // Plain `npm run dev` keeps HMR on as usual.
  // Honour a PORT env var (tooling-assigned preview ports); unset keeps Vite's
  // default 5173, and an explicit `--port` CLI flag still wins over both.
  server: { hmr: mode === 'stable' ? false : undefined, port: Number(process.env.PORT) || undefined },
  build: {
    rollupOptions: {
      output: {
        // Split heavy vendor libs into separate chunks so no single asset
        // exceeds Cloudflare's 25 MiB per-file limit (the monolithic bundle was
        // 26.5 MiB and was rejected on deploy). Also improves browser caching
        // and lets chunks download in parallel.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('node_modules/@react-three/drei')) return 'drei';
          if (id.includes('node_modules/@react-three/fiber')) return 'r3f';
          if (id.includes('node_modules/manifold-3d')) return 'manifold';
          if (id.includes('node_modules/three/')) return 'three';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react';
          // pdf.js loads only when a PDF is placed (src/state/pdfReference.ts): its own lazy chunk, never the startup vendor chunk.
          if (id.includes('node_modules/pdfjs-dist')) return undefined;
          // The 3D effects (postprocessing, N8AO) load only when Effects are switched on (scene3d/PostEffects3D.tsx).
          if (id.includes('node_modules/postprocessing') || id.includes('node_modules/n8ao')) return 'effects3d';
          return 'vendor';
        },
      },
    },
  },
  resolve: {
    alias: {
      '@core': fileURLToPath(new URL('./src/core', import.meta.url)),
      '@state': fileURLToPath(new URL('./src/state', import.meta.url)),
      '@render': fileURLToPath(new URL('./src/render', import.meta.url)),
      '@ui': fileURLToPath(new URL('./src/ui', import.meta.url)),
    },
  },
}));
