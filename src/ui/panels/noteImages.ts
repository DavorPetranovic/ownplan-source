/**
 * Pasting images into Dev Notes (Dev Note 2026-11-10). An image from the
 * clipboard is uploaded under its sha256 (`PUT /api/note-images/<sha>`, see
 * worker/logic.ts "note images"); the message then lists the hash. A paste
 * over the size limit is scaled down and re-encoded as JPEG first.
 */
import { noteImageUrl } from './devNotesModel';

/** Matches MAX_NOTE_IMAGE_BYTES in worker/logic.ts (kept under it with margin). */
const MAX_BYTES = 4_500_000;
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
/** Longest side of a scaled-down paste (px). */
const MAX_SIDE = 2400;
/** Matches MAX_NOTE_IMAGES_PER_MESSAGE in worker/logic.ts. */
export const MAX_IMAGES_PER_MESSAGE = 8;

/** The image files on a paste event, if any. */
export const pastedImages = (data: DataTransfer | null): File[] =>
  // A paste that carries text (cells, a web or Office selection) pastes the
  // text; the image those apps add alongside is not what was meant.
  data && data.getData('text/plain').trim() === ''
    ? [...data.items]
        .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
        .map((i) => i.getAsFile())
        .filter((f): f is File => f !== null)
    : [];

const sha256Hex = async (bytes: ArrayBuffer): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** A blob the server accepts: as pasted when allowed and small enough, else scaled to JPEG. */
const fitImage = async (file: Blob): Promise<Blob> => {
  if (ALLOWED.includes(file.type) && file.size <= MAX_BYTES) return file;
  // Re-encoding would freeze an animation into one JPEG frame.
  if (file.type === 'image/gif') throw new Error('A GIF must be under 4.5 MB.');
  const bmp = await createImageBitmap(file);
  let scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  for (let attempt = 0; attempt < 4; attempt++) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) break;
    ctx.fillStyle = '#fff'; // JPEG has no alpha: transparent areas read white
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const out = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
    if (out && out.size <= MAX_BYTES) return out;
    scale *= 0.7;
  }
  throw new Error('That image is too large to attach.');
};

/** Upload one pasted image; resolves to its sha256 (the message's reference). */
export const uploadNoteImage = async (file: Blob): Promise<string> => {
  const blob = await fitImage(file);
  const bytes = await blob.arrayBuffer();
  const sha = await sha256Hex(bytes);
  const res = await fetch(noteImageUrl(sha), {
    method: 'PUT',
    headers: { 'Content-Type': blob.type },
    body: bytes,
  });
  let error: string | undefined;
  try {
    error = ((await res.json()) as { ok?: boolean; error?: string }).error;
  } catch {
    error = undefined;
  }
  if (!res.ok) throw new Error(error ?? `HTTP ${res.status}`);
  return sha;
};
