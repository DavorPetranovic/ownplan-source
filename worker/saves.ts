/**
 * Saves on their way in and out. A parts frame is unpacked and checked inside
 * the Durable Object, which has seconds of CPU for a request where the Worker
 * has milliseconds; the Worker only passes the bytes on.
 */
import { readFrame, type FrameEntry } from '../src/core/persistence/saveParts';
import type { DemoHost, SaveAnswer, StoreStub } from './demo';
import { acceptsParts, checkPartsSave, jsonOfFrame, MAX_SAVE_BYTES, PARTS_MIME } from './logic';

export type LatestSave = { version: number; body: string } | { version: number; frame: Uint8Array };

// --- inside the Durable Object --------------------------------------------------

/** Check a posted parts frame and keep it as a version (DemoStore.saveParts). */
export const saveFrame = async (host: DemoHost, _storage: DurableObjectStorage, bytes: ArrayBuffer, base: number | null): Promise<SaveAnswer> => {
  const check = await checkPartsSave(new Uint8Array(bytes));
  return check.ok ? host.saveParts(check.entries, check.headHash, check.refs, base) : { ok: false, error: check.error };
};

// --- in the Worker --------------------------------------------------------------

/**
 * Hands a posted parts frame to the store. `mayNot` sees the parts under the
 * hashes the sender gives them and says why they may not be kept, or null; the
 * store refuses a part that is not what its hash says.
 */
export const postFrame = async (
  request: Request,
  into: StoreStub,
  base: number | null,
  mayNot: (entries: readonly FrameEntry[]) => Promise<string | null>,
): Promise<SaveAnswer & { forbidden?: string }> => {
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_SAVE_BYTES) return { ok: false, error: `save is ${bytes.byteLength} bytes; online limit is ${MAX_SAVE_BYTES}` };
  let entries: FrameEntry[];
  try {
    entries = readFrame(new Uint8Array(bytes));
  } catch (err) {
    return { ok: false, error: `save frame: ${(err as Error).message}` };
  }
  const forbidden = await mayNot(entries);
  if (forbidden) return { ok: false, forbidden };
  return (await into.extra('saveFrame', bytes, base)) as SaveAnswer;
};

/**
 * A loaded save as it goes out: a parts save as its frame to a client that asks
 * for one (the app); anyone else (scripts, older tabs) gets the JSON it holds.
 */
export const saveAnswer = async (latest: LatestSave, request: Request, source: string, more: Record<string, string> = {}): Promise<Response> => {
  const asFrame = 'frame' in latest && acceptsParts(request.headers.get('Accept'));
  // Per-user content: never let a cache share it between visitors.
  const headers = { 'X-Save-Version': String(latest.version), 'Cache-Control': 'private, no-store' };
  const body = !('frame' in latest) ? latest.body : asFrame ? (latest.frame as Uint8Array<ArrayBuffer>) : await jsonOfFrame(latest.frame);
  // Building the JSON of a save this large would not fit the Worker.
  if (body === null) return Response.json({ ok: false, error: `this save is too large to send as JSON; ask for ${PARTS_MIME}` }, { status: 413, headers });
  return new Response(body, {
    headers: { 'Content-Type': asFrame ? PARTS_MIME : 'application/json', Vary: 'Accept', 'X-Save-Source': source, ...headers, ...more },
  });
};
