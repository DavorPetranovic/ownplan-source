/**
 * The requests for plant packs and for their list: a few at a time, and one
 * that gets no answer is given up, so that nobody waits for it. Given up is
 * not over: its answer still counts when it comes late, and who wants the pack
 * next asks for it again. Either way the promise of the first asking holds.
 */
import { workLimit } from './workTime';

export interface Answer {
  status: number;
  type: string;
  bytes: ArrayBuffer;
}

/** Under way at once, silent ones too: more than that a browser keeps back itself on an HTTP/1.1 line, and the Worker holds each file whole until it is sent. */
const MOST = 6;
/** One that is under way and brings nothing for this long is given up, ms. */
const SILENT_MS = 30_000;
/** One given up is still listened to for this long, ms, and no more than so many of them: a connection stays free for the rest of the app. */
const LATE_MS = 180_000;
const LATE_MOST = 5;

interface Request {
  pack: string;
  url: string;
  /** Nobody waits for it yet. */
  ahead: boolean;
  /** When something last came of it, or of one that was sent before it. */
  heardAt: number;
  limit: ReturnType<typeof workLimit> | null;
  /** Null while nothing listens for an answer. */
  stop: AbortController | null;
  done: (a: Answer) => void;
}
const waiting: Request[] = [];
/** In the order they were sent. */
const underWay: Request[] = [];
/** In the order they were given up. */
const givenUp: Request[] = [];
const listeners = new Set<() => void>();

const drop = (list: Request[], r: Request): void => {
  const i = list.indexOf(r);
  if (i >= 0) list.splice(i, 1);
};
const hangUp = (r: Request): void => {
  r.limit?.stop();
  r.stop?.abort();
  r.limit = r.stop = null;
};

/**
 * Something came of `r`. A slow line may send one file after another, so those
 * sent after it have had no chance to be heard: their time starts again.
 */
const heard = (r: Request): void => {
  r.limit?.again();
  for (const q of underWay.slice(Math.max(0, underWay.indexOf(r)))) {
    q.heardAt = performance.now();
    q.limit?.again();
  }
};

const giveUp = (r: Request, listen: boolean): void => {
  drop(underWay, r);
  if (!givenUp.includes(r)) givenUp.push(r);
  if (listen) {
    r.limit = workLimit(LATE_MS, () => hangUp(r));
    const open = givenUp.filter((q) => q.stop);
    if (open.length > LATE_MOST) hangUp(open[0]);
  } else hangUp(r);
  for (const l of [...listeners]) l();
  sendNext();
};

const read = async (url: string, signal: AbortSignal, sign: () => void): Promise<Answer> => {
  const r = await fetch(url, { signal });
  sign();
  const body = r.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform: (part, to) => (sign(), to.enqueue(part)) }));
  return { status: r.status, type: r.headers.get('content-type') ?? '', bytes: await new Response(body).arrayBuffer() };
};

/** A server in trouble says nothing about the pack. */
const noAnswer = (status: number): boolean => status >= 500 || status === 429 || status === 408;

const send = (r: Request): void => {
  const stop = new AbortController();
  underWay.push(r);
  r.stop = stop;
  r.heardAt = performance.now();
  r.limit = workLimit(SILENT_MS, () => giveUp(r, true));
  /** Nobody has hung up since, or asked again. */
  const mine = (): boolean => r.stop === stop;
  void read(r.url, stop.signal, () => mine() && heard(r)).then(
    (a) => {
      if (!mine()) return;
      if (noAnswer(a.status)) return giveUp(r, false);
      hangUp(r);
      drop(underWay, r);
      drop(givenUp, r);
      r.done(a);
      sendNext();
    },
    () => mine() && giveUp(r, false),
  );
};

function sendNext(): void {
  while (underWay.length < MOST && waiting.length) send(waiting.splice(Math.max(0, waiting.findIndex((r) => !r.ahead)), 1)[0]);
}

/** Asks for a file of `pack`. Waits for as long as there is no answer: {@link orGivenUp} says when to go on without. */
export const askFile = (pack: string, url: string, ahead = false): Promise<Answer> =>
  new Promise((done) => {
    waiting.push({ pack, url, ahead, heardAt: 0, limit: null, stop: null, done });
    sendNext();
  });

/** Somebody wants `pack` now: what of it was asked for ahead goes first, and what was given up is asked for again. */
export const wantPack = (pack: string): void => {
  for (const r of waiting) if (r.pack === pack) r.ahead = false;
  for (const r of givenUp.filter((q) => q.pack === pack)) {
    hangUp(r);
    drop(givenUp, r);
    waiting.push({ ...r, ahead: false });
  }
  sendNext();
};

/** Whether a request for `pack` has been given up, and not asked for again. */
export const packLacks = (pack: string): boolean => givenUp.some((r) => r.pack === pack);

/** Whether a request for `pack` is under way and has brought nothing for `ms`. */
export const packQuiet = (pack: string, ms: number): boolean => underWay.some((r) => r.pack === pack && performance.now() - r.heardAt >= ms);

/** Waits for `coming`, which is made of requests for `pack`: true when it has ended, false when one of them is given up first. */
export const orGivenUp = (pack: string, coming: Promise<unknown>): Promise<boolean> =>
  new Promise((done) => {
    const end = (came: boolean): void => {
      listeners.delete(look);
      done(came);
    };
    const look = (): void => {
      if (packLacks(pack)) end(false);
    };
    listeners.add(look);
    const ended = (): void => end(true);
    coming.then(ended, ended);
    look();
  });
