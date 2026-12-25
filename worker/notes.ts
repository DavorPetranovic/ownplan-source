/**
 * Requests (internally "Dev Notes"): the stored thread form and the rules of a
 * write. Pure: the Worker, the dev middleware, the Requests window and the
 * agent's script (scripts/requests) all use this one copy.
 *
 * A note is a conversation thread: the request is the first message, replies
 * follow. Statuses drive the async cadence:
 *   open      waiting on the agent (new thread, or the requester replied)
 *   answered  the agent replied; waiting on the requester
 *   done      closed (the checkbox)
 * Legacy flat notes ({ text, done }) are migrated on read.
 *
 * Several people and the agent write the same list, so a write names the
 * version it was made from (NOTES_VERSION_HEADER on GET, X-Base-Version on
 * PUT) and lands only while that is still the stored one; the writer then
 * reads again and re-applies its one change. Whatever is stored is in the
 * canonical form below, so a list read back and sent again compares equal
 * whoever wrote it.
 */

export type NoteKind = 'bug' | 'feature' | 'note';
export type NoteStatus = 'open' | 'answered' | 'done';
export type NoteAuthor = 'user' | 'agent';

export interface NoteMessage {
  author: NoteAuthor;
  text: string;
  at: string; // ISO timestamp
  /** Pasted images by sha256, each served at `/api/note-images/<sha>`. Absent = none. */
  images?: string[];
  /** The username of the signed-in account that wrote it. Absent on older messages and on the agent's. */
  by?: string;
}

export interface DevNote {
  id: string;
  kind: NoteKind;
  status: NoteStatus;
  messages: NoteMessage[];
  createdAt: string; // ISO timestamp
}

/** The stored list's version, on a GET and on every PUT answer. An opaque string. */
export const NOTES_VERSION_HEADER = 'X-Notes-Version';
/** Owner usernames, sent to the agent token only: whose messages are instructions. */
export const NOTES_OWNERS_HEADER = 'X-Notes-Owners';
/** The version a PUT was made from (the same header a project save uses). */
export const NOTES_BASE_HEADER = 'X-Base-Version';

/** Longest username kept on a message. */
const BY_MAX = 64;
const SHA = /^[0-9a-f]{64}$/;
// An id and a timestamp are printed in the agent's list beside the trust label of each message, so
// neither may carry a line break or a space run that could draw a label of its own.
const ID = /^[\x21-\x7e]{1,100}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const EPOCH = new Date(0).toISOString();
const KINDS: readonly NoteKind[] = ['bug', 'feature', 'note'];
const STATUSES: readonly NoteStatus[] = ['open', 'answered', 'done'];

/** Migrate one stored note (legacy flat or thread form) to a DevNote; null if unusable. */
export const normalizeNote = (raw: unknown): DevNote | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const n = raw as Record<string, unknown>;
  if (typeof n.id !== 'string' || !ID.test(n.id)) return null;
  const kind = KINDS.includes(n.kind as NoteKind) ? (n.kind as NoteKind) : 'note';
  const createdAt = typeof n.createdAt === 'string' && ISO.test(n.createdAt) ? n.createdAt : EPOCH;

  let messages: NoteMessage[] = [];
  if (Array.isArray(n.messages)) {
    messages = n.messages.flatMap((m): NoteMessage[] => {
      if (typeof m !== 'object' || m === null) return [];
      const msg = m as Record<string, unknown>;
      const images = Array.isArray(msg.images)
        ? msg.images.filter((i): i is string => typeof i === 'string' && SHA.test(i))
        : [];
      const text = typeof msg.text === 'string' ? msg.text : '';
      // A message is text, images, or both.
      if (text === '' && images.length === 0) return [];
      return [
        {
          author: msg.author === 'agent' ? 'agent' : 'user',
          text,
          at: typeof msg.at === 'string' && ISO.test(msg.at) ? msg.at : createdAt,
          ...(images.length ? { images } : {}),
          ...(typeof msg.by === 'string' && msg.by !== '' ? { by: msg.by.slice(0, BY_MAX) } : {}),
        },
      ];
    });
  } else if (typeof n.text === 'string' && n.text !== '') {
    messages = [{ author: 'user', text: n.text, at: createdAt }];
  }
  if (messages.length === 0) return null;

  let status: NoteStatus;
  if (STATUSES.includes(n.status as NoteStatus)) status = n.status as NoteStatus;
  else if (n.done === true) status = 'done';
  else status = messages[messages.length - 1].author === 'agent' ? 'answered' : 'open';

  return { id: n.id, kind, status, messages, createdAt };
};

/** Migrate a whole stored payload, dropping anything unusable; of two notes with one id the first stays. */
export const normalizeNotes = (raw: unknown): DevNote[] => {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : []).flatMap((item) => {
    const n = normalizeNote(item);
    if (!n || seen.has(n.id)) return [];
    seen.add(n.id);
    return [n];
  });
};

const sameMessage = (a: NoteMessage, b: NoteMessage | undefined): boolean =>
  !!b &&
  a.author === b.author &&
  a.text === b.text &&
  a.at === b.at &&
  (a.by ?? '') === (b.by ?? '') &&
  (a.images ?? []).join() === (b.images ?? []).join();

/**
 * A member's PUT (the window sends the whole list back) may only add: every
 * existing thread stays, its messages unchanged as a prefix; new messages and
 * new threads are the user's, signed with the member's own username when one
 * is given. Status may change (the done tick). Both lists are compared in
 * canonical form, so key order, extra fields or a missing `at` in what is
 * stored never read as a change. Returns why not, or null for an addition.
 */
export const memberNotesChangeError = (before: unknown[], after: unknown[], username?: string): string | null => {
  const NOT_YOURS = 'a message carries its author: your own username (reload the app)';
  const addedError = (added: NoteMessage[]): string | null => {
    if (added.some((m) => m.author !== 'user')) return 'a member writes as the user only';
    if (username !== undefined && added.some((m) => m.by !== username)) return NOT_YOURS;
    return null;
  };
  const was = normalizeNotes(before);
  const now = new Map(normalizeNotes(after).map((n) => [n.id, n]));
  for (const old of was) {
    const cur = now.get(old.id);
    if (!cur) return 'a member cannot remove a note';
    if (cur.messages.length < old.messages.length || old.messages.some((m, i) => !sameMessage(m, cur.messages[i]))) {
      return 'a member cannot change earlier messages';
    }
    const why = addedError(cur.messages.slice(old.messages.length));
    if (why) return why;
    now.delete(old.id);
  }
  for (const fresh of now.values()) {
    const why = addedError(fresh.messages);
    if (why) return why;
  }
  return null;
};

export type NotesPut = { ok: true; body: string } | { ok: false; status: number; error: string };

/**
 * Decide one PUT of the whole list: `items` replaces `stored` only when `base`
 * names the stored version. `member` is the username of a writer held to the
 * add-only rule; leave it out for the owner and the agent. On success `body`
 * is the canonical list to store.
 */
export const notesPut = (stored: string, storedVersion: string, base: string | null, items: unknown[], member?: string): NotesPut => {
  if (base === null || base.trim() === '') {
    return { ok: false, status: 428, error: `send ${NOTES_BASE_HEADER}: the ${NOTES_VERSION_HEADER} of the list you changed (reload the app)` };
  }
  if (base.trim() !== storedVersion) {
    return { ok: false, status: 409, error: 'the requests changed since you loaded them' };
  }
  const next = normalizeNotes(items);
  if (member !== undefined) {
    let before: unknown[] = [];
    try {
      const parsed: unknown = JSON.parse(stored);
      before = Array.isArray(parsed) ? parsed : [];
    } catch {
      before = [];
    }
    const why = memberNotesChangeError(before, next, member);
    if (why) return { ok: false, status: 403, error: why };
  }
  return { ok: true, body: JSON.stringify(next) };
};
