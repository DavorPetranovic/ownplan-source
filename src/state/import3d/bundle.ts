/**
 * File-bundle layer for the 3D model importers. Formats like OBJ (+.mtl +
 * images), FBX / 3DS (external texture references), and SketchUp-style folder
 * exports reference companion files by relative path — a single-file import
 * can't resolve them. A bundle carries every file the user picked (multi-select
 * in the file dialog, or one .zip of the export folder, expanded here via
 * fflate — already bundled inside three) and resolves the loaders' URL
 * requests into it:
 *
 * - Companion bytes are exposed as object-URLs; a `LoadingManager` with a URL
 *   modifier redirects any requested path to the matching bundle entry **by
 *   case-insensitive basename** (paths in model files rarely survive export
 *   intact; basenames do).
 * - `settled()` awaits everything the manager started (texture image decodes
 *   are async even though the loaders parse synchronously), so a loader can
 *   embed texture pixels afterwards. Errored/missing loads count as settled —
 *   a lost texture degrades that part to untextured, never fails the import.
 * - `dispose()` revokes the object-URLs once the import finished with them.
 */

import { LoadingManager } from 'three';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';

/** One file in the bundle (a picked File or a zip entry). */
export interface BundleEntry {
  /** Full name as picked/zipped (may contain folders for zip entries). */
  name: string;
  bytes: Uint8Array;
}

/** How long to wait for straggling texture loads before degrading (ms). */
const SETTLE_TIMEOUT_MS = 10_000;

const basename = (path: string): string => {
  const clean = path.split(/[?#]/)[0];
  const parts = clean.split(/[\\/]/);
  return decodeURIComponent(parts[parts.length - 1] ?? '').toLowerCase();
};

export const fileExtension = (name: string): string => {
  const base = basename(name);
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1) : '';
};

/** Read every picked file, expanding .zip archives into their entries. */
export const expandFiles = async (files: File[]): Promise<BundleEntry[]> => {
  const out: BundleEntry[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (fileExtension(file.name) === 'zip') {
      let entries: Record<string, Uint8Array>;
      try {
        entries = unzipSync(bytes);
      } catch {
        throw new Error(`Could not read zip archive "${file.name}".`);
      }
      for (const [name, data] of Object.entries(entries)) {
        if (data.length === 0) continue; // directory entries
        out.push({ name, bytes: data });
      }
    } else {
      out.push({ name: file.name, bytes });
    }
  }
  return out;
};

export interface FileBundle {
  /** Redirects loader URL requests into the bundle; hand to every three loader. */
  manager: LoadingManager;
  /** A companion file's bytes by case-insensitive basename, or null. */
  companion: (name: string) => Uint8Array | null;
  /** Resolves once everything the manager started has loaded (or errored /
   *  timed out) — await before reading texture pixels. */
  settled: () => Promise<void>;
  /** Revoke the bundle's object-URLs (call after the import is done). */
  dispose: () => void;
}

/** MIME hint so image decodes work from object-URLs. */
const mimeOf = (name: string): string => {
  const ext = fileExtension(name);
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'bmp') return 'image/bmp';
  if (ext === 'webp') return 'image/webp';
  return 'application/octet-stream';
};

export const createBundle = (entries: BundleEntry[]): FileBundle => {
  const byBasename = new Map<string, BundleEntry>();
  for (const e of entries) {
    const key = basename(e.name);
    if (!byBasename.has(key)) byBasename.set(key, e); // first wins on collisions
  }
  const urls = new Map<string, string>();
  const urlFor = (key: string): string | null => {
    const entry = byBasename.get(key);
    if (!entry) return null;
    let url = urls.get(key);
    if (!url) {
      url = URL.createObjectURL(
        new Blob([entry.bytes as unknown as BlobPart], { type: mimeOf(entry.name) }),
      );
      urls.set(key, url);
    }
    return url;
  };

  const manager = new LoadingManager();
  let started = 0;
  let finished = 0;
  let notify: (() => void) | null = null;
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    return urlFor(basename(url)) ?? url;
  });
  manager.itemStart = () => {
    started++;
  };
  const itemDone = () => {
    finished++;
    if (finished >= started) notify?.();
  };
  manager.itemEnd = itemDone;
  manager.itemError = () => undefined; // itemEnd follows every itemError in three's loaders

  return {
    manager,
    companion: (name) => byBasename.get(basename(name))?.bytes ?? null,
    settled: () =>
      new Promise<void>((resolve) => {
        // Loaders parse synchronously, so by the time a caller awaits, every
        // itemStart has fired; only the async decodes remain.
        if (finished >= started) {
          resolve();
          return;
        }
        const timer = setTimeout(() => resolve(), SETTLE_TIMEOUT_MS);
        notify = () => {
          clearTimeout(timer);
          resolve();
        };
      }),
    dispose: () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
};
