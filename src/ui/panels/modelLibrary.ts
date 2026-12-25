/**
 * Model library client (File ▸ Model Library…): free 3D models stored by the
 * Worker (`/api/library`, worker/logic.ts "model library"). Each entry is one
 * zip that goes through the same import path as File ▸ Import 3D Model, so a
 * placed library model hangs on the cursor like any import. The content lives
 * only in Worker storage; nothing here names a model.
 */
import { zipSync } from 'three/examples/jsm/libs/fflate.module.js';

export interface LibraryItem {
  id: string;
  name: string;
  category: string;
  bytes: number;
  addedAt: string;
}

const errorOf = async (res: Response, what: string): Promise<Error> => {
  let msg = `${what} failed (${res.status})`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string') msg = `${what} failed: ${body.error}`;
  } catch {
    // not JSON: keep the status line
  }
  return new Error(msg);
};

/** The library listing, sorted by category then name (the Worker sorts it). */
export const fetchLibrary = async (): Promise<LibraryItem[]> => {
  const res = await fetch('/api/library');
  if (!res.ok) throw await errorOf(res, 'Loading the model library');
  const body = (await res.json()) as { items?: LibraryItem[] };
  return Array.isArray(body.items) ? body.items : [];
};

/** One entry's zip, as a File the 3D import path reads (`<name>.zip`). */
export const fetchLibraryModel = async (item: Pick<LibraryItem, 'id' | 'name'>): Promise<File> => {
  const res = await fetch(`/api/library/${encodeURIComponent(item.id)}`);
  if (!res.ok) throw await errorOf(res, `Downloading "${item.name}"`);
  return new File([await res.arrayBuffer()], `${item.name}.zip`, { type: 'application/zip' });
};

/** Upload one zip under a name and category (owner only); returns the new id. */
export const uploadLibraryModel = async (zip: Blob, name: string, category: string): Promise<string> => {
  const q = new URLSearchParams({ name, category });
  const res = await fetch(`/api/library?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip });
  if (!res.ok) throw await errorOf(res, 'Adding the model');
  return ((await res.json()) as { id: string }).id;
};

/** Remove one entry (owner only). */
export const deleteLibraryModel = async (id: string): Promise<void> => {
  const res = await fetch(`/api/library/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw await errorOf(res, 'Deleting the model');
};

/**
 * The picked files as one zip: a single picked .zip passes through as it is;
 * a model file plus its textures are zipped flat (the importer resolves
 * companions by basename).
 */
export const zipForLibrary = async (files: File[]): Promise<Blob> => {
  if (files.length === 1 && files[0].name.toLowerCase().endsWith('.zip')) return files[0];
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) entries[f.name] = new Uint8Array(await f.arrayBuffer());
  const zipped = zipSync(entries, { level: 6 });
  return new Blob([zipped as BlobPart], { type: 'application/zip' });
};

/** A name for the picked files: the first model file's base name. */
export const suggestedName = (files: File[]): string => {
  const f = files.find((x) => !/\.(png|jpe?g|webp|bmp|tga|gif|tiff?|mtl|bin)$/i.test(x.name)) ?? files[0];
  return f ? f.name.replace(/\.[^.]+$/, '') : '';
};

/** Entries grouped by category, in listing order. */
export const groupByCategory = (items: LibraryItem[]): [string, LibraryItem[]][] => {
  const groups = new Map<string, LibraryItem[]>();
  for (const it of items) {
    const g = groups.get(it.category);
    if (g) g.push(it);
    else groups.set(it.category, [it]);
  }
  return [...groups];
};

/** A size for the row: KB below 1 MB, MB above. */
export const formatSize = (bytes: number): string =>
  bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
