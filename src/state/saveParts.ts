/**
 * The app side of parts saves (incremental scale, stage 14; the format is
 * src/core/persistence/saveParts.ts). A save is posted as a frame of the parts
 * the server lacks; a load asks for a frame and assembles it part by part.
 * Neither ever builds one model-sized string.
 *
 * Delta base: for each save target (a project, the unscoped save, the demo)
 * this tab remembers which parts that store holds, from the last load or
 * save of it. A save sends only the parts outside that set; when the store
 * answers 422 (it pruned a part, or the base was wrong) the save is sent
 * again with the parts it named as missing added (every part when the answer
 * names none). So a wrong base costs one round trip, never data. The store
 * refuses (413) a save whose whole frame passes its ceiling, whatever the
 * delta weighs, so that retry always fits when the save does.
 *
 * Where the runtime lacks CompressionStream or crypto.subtle (an insecure
 * origin), saves fall back to the JSON body and loads to JSON.
 */
import { emptySplitCache, encodeSaveFrame, loadFrameStream, PARTS_MIME, splitSave } from '@core/persistence/saveParts';
import { useStore } from './store';

/** Whether this runtime can build and read parts frames. */
export const partsSupported = (): boolean =>
  typeof CompressionStream === 'function' &&
  typeof DecompressionStream === 'function' &&
  typeof crypto !== 'undefined' &&
  !!crypto.subtle;

/** The Accept header a load sends: parts first (when this runtime reads them), JSON for saves written as JSON. */
export const loadAccept = (): string => (partsSupported() ? `${PARTS_MIME}, application/json;q=0.9` : 'application/json');

let known: { key: string; parts: Set<string> } | null = null;
/**
 * The hashes of the last save's chunks and payloads, so the next save of the
 * same workspace hashes only what changed. It holds about a compact save's
 * worth of text, so it is dropped whenever another model is put on the canvas
 * (forgetSplitCache) and whenever a save goes to another store.
 */
let cache = emptySplitCache();
let cacheKey: string | null = null;

/** Drop the split cache (another model is on the canvas; its memory is released now, not at the next save). */
export const forgetSplitCache = (): void => {
  cache = emptySplitCache();
  cacheKey = null;
};

/** How many chunk texts the split cache holds (tests). */
export const splitCacheSize = (): number => cache.text.size;

/** Forget what any store is known to hold, and the split cache (tests; a sign-out). */
export const resetPartsBase = (): void => {
  known = null;
  forgetSplitCache();
};

/** The parts the store behind `key` is known to hold (empty when unknown). */
export const knownParts = (key: string): ReadonlySet<string> => (known && known.key === key ? known.parts : new Set());

/** Record that the store behind `key` holds `parts`. */
export const rememberParts = (key: string, parts: Set<string>): void => {
  known = { key, parts };
};

/** What one save sent, for the save status and the stress driver. */
export interface PartsSaveStats {
  parts: number;
  sentParts: number;
  bytes: number;
  /** Every part was sent (no delta base, or a retry that needed them all). */
  full: boolean;
  /** The store answered 422 to the delta and the save was sent again with the parts it lacked. */
  retried: boolean;
}
let lastStats: PartsSaveStats | null = null;
/** The last parts save's figures (null before the first). */
export const lastPartsSaveStats = (): PartsSaveStats | null => lastStats;

/**
 * POST the workspace as a parts frame to `url` with `headers`; `key` names the
 * store it lands in (its delta base). Answers the server's response; a 422
 * for missing parts is retried once with those parts added.
 */
export const postPartsSave = async (url: string, headers: Record<string, string>, key: string): Promise<Response> => {
  const root = useStore.getState().exportSaveObject();
  if (cacheKey !== key) forgetSplitCache();
  cacheKey = key;
  const split = await splitSave(root, cache);
  const base = knownParts(key);
  const send = async (include: (h: string) => boolean, retried: boolean): Promise<Response> => {
    const frame = await encodeSaveFrame(split, include);
    const sentParts = split.parts.filter((p) => include(p.hash)).length;
    lastStats = { parts: split.parts.length, sentParts, bytes: frame.length, full: sentParts === split.parts.length, retried };
    return fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': PARTS_MIME },
      body: frame as Uint8Array<ArrayBuffer>,
    });
  };
  const delta = (h: string) => !base.has(h);
  let res = await send(delta, false);
  if (res.status === 422 && base.size > 0) {
    const named = await res
      .json()
      .then((b: { missingParts?: unknown }) => (Array.isArray(b.missingParts) ? new Set(b.missingParts.map(String)) : null))
      .catch(() => null);
    res = await send(named && named.size ? (h) => delta(h) || named.has(h) : () => true, true);
  }
  if (res.ok) rememberParts(key, new Set([split.headHash, ...split.parts.map((p) => p.hash)]));
  return res;
};

/** A load response, read: a parts frame assembled to the saved object, or JSON text. */
export type LoadedSave = { kind: 'object'; root: Record<string, unknown> } | { kind: 'json'; text: string };

/** What a reader of a save is told on the way. */
export interface ReadSteps {
  /** Bytes that have come; `all` is null when the answer does not give it. */
  bytes: (got: number, all: number | null) => void;
  /** Every byte is here. What comes next holds the page: it waits for this. */
  here: () => Promise<void>;
}

/** A server that says nothing for this long has gone, ms. */
export const SILENT_MS = 60_000;
const gone = (): Error => new Error('the server stopped answering');

/** GET `url`; a server that does not begin to answer is given up. */
export const answerOf = async (url: string, headers: Record<string, string> = {}): Promise<Response> => {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(gone()), SILENT_MS);
  try {
    return await fetch(url, { headers, signal: stop.signal });
  } finally {
    clearTimeout(timer);
  }
};

/** `body` as it comes, counted; given up when nothing comes for a while. */
const counted = (res: Response, body: ReadableStream<Uint8Array>, tell: ReadSteps['bytes']): ReadableStream<Uint8Array> => {
  // The length of a compressed answer is that of the packed bytes, and the bytes read are not.
  const length = res.headers.get('content-encoding') ? 0 : Number(res.headers.get('content-length'));
  const all = length > 0 ? length : null;
  const reader = body.getReader();
  let got = 0;
  return new ReadableStream<Uint8Array>({
    pull: async (out) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silence = new Promise<never>((_, no) => (timer = setTimeout(() => no(gone()), SILENT_MS)));
      try {
        const { value, done } = await Promise.race([reader.read(), silence]);
        if (done) return out.close();
        got += value.length;
        tell(got, all);
        out.enqueue(value);
      } catch (e) {
        void reader.cancel().catch(() => undefined);
        throw e;
      } finally {
        clearTimeout(timer);
      }
    },
    cancel: (why) => reader.cancel(why),
  });
};

/**
 * Read a load-latest response: a parts frame (assembled part by part as it
 * streams in, and remembered as `key`'s delta base) or a JSON save. Null when
 * it is neither (no save endpoint here).
 */
export const readSaveResponse = async (res: Response, key: string, steps?: ReadSteps): Promise<LoadedSave | null> => {
  const type = res.headers.get('content-type') ?? '';
  const inParts = type.includes(PARTS_MIME);
  if (!res.body || (!inParts && !type.includes('application/json'))) return null;
  const body = steps ? counted(res, res.body, steps.bytes) : res.body;
  if (inParts) {
    const { root, parts } = await loadFrameStream(body, undefined, steps?.here);
    // Put together; what is done with it next holds the page again.
    if (steps) await new Promise((next) => setTimeout(next));
    rememberParts(key, parts);
    return { kind: 'object', root };
  }
  const text = await new Response(body).text();
  await steps?.here();
  return { kind: 'json', text };
};

/** Put a read save on the canvas. */
export const loadReadSave = (save: LoadedSave): void => {
  forgetSplitCache();
  const s = useStore.getState();
  if (save.kind === 'object') s.loadSaveObject(save.root);
  else s.loadJson(save.text);
};
