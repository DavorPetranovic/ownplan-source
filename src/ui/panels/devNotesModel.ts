/**
 * Requests thread helpers for the window and its tests. The thread form itself
 * (types, the migration of stored notes) is worker/notes.ts: the Worker stores
 * and compares that same form.
 */
import { normalizeNote, normalizeNotes } from '../../../worker/notes';
import type { DevNote, NoteAuthor, NoteKind, NoteMessage } from '../../../worker/notes';

export { normalizeNote, normalizeNotes };
export type { DevNote, NoteAuthor, NoteKind, NoteMessage };
export type { NoteStatus } from '../../../worker/notes';

/** Where a note image is served (the Worker, or the dev middleware). */
export const noteImageUrl = (sha: string): string => `/api/note-images/${sha}`;

/** One message, carrying `images` only when there are some. */
const message = (author: NoteAuthor, text: string, at: string, images: string[] = [], by?: string | null): NoteMessage => ({
  author,
  text,
  at,
  ...(images.length ? { images } : {}),
  ...(by ? { by } : {}),
});

export const newThread = (
  kind: NoteKind,
  text: string,
  at: string,
  id: string,
  images: string[] = [],
  by?: string | null,
): DevNote => ({
  id,
  kind,
  status: 'open',
  messages: [message('user', text, at, images, by)],
  createdAt: at,
});

/**
 * The name shown on a message to `reader` (the signed-in username, null when
 * nobody signs in): "you" for the reader's own messages, else the author's
 * username, else the role. An unsigned user message predates accounts, so it
 * is "you" only where there are no accounts (a dev build).
 */
export const messageByline = (m: NoteMessage, reader: string | null): string => {
  if (m.by) return m.by === reader ? 'you' : m.by;
  if (m.author === 'agent') return 'agent';
  return reader === null ? 'you' : 'user';
};

/**
 * Whether Requests is offered: to a signed-in account the owner granted it
 * (the owner always has it). A dev build has no account server, so it shows there.
 */
export const requestsVisible = (s: { loggedIn: boolean; canRequests: boolean; accountServer: boolean }, dev: boolean): boolean =>
  (s.loggedIn && s.canRequests) || (dev && !s.accountServer);

/** What any signed-in account gets (Corrections, the AI Assistant); shown in a dev build, which has no account server. */
export const signedInVisible = (s: { loggedIn: boolean; accountServer: boolean }, dev: boolean): boolean =>
  s.loggedIn || (dev && !s.accountServer);

/**
 * One change to the list (add a thread, a reply, a tick), written so it can be
 * applied again to a newer copy when someone else saved first. It throws when
 * the newer copy no longer has what it changes.
 */
export type NotesChange = (list: DevNote[]) => DevNote[];

/** Change one thread; the change fails when the thread is gone. */
export const onThread = (id: string, change: (n: DevNote) => DevNote): NotesChange => (list) => {
  if (!list.some((n) => n.id === id)) throw new Error('that request was removed');
  return list.map((n) => (n.id === id ? change(n) : n));
};

/** Add a thread on top; applying it twice adds it once. */
export const addThread = (thread: DevNote): NotesChange => (list) =>
  list.some((n) => n.id === thread.id) ? list : [thread, ...list];

/** Append a reply; a user reply hands the thread back to the agent, an agent reply back to the user. */
export const addReply = (
  note: DevNote,
  author: NoteAuthor,
  text: string,
  at: string,
  images: string[] = [],
  by?: string | null,
): DevNote => ({
  ...note,
  status: note.status === 'done' ? 'done' : author === 'agent' ? 'answered' : 'open',
  messages: [...note.messages, message(author, text, at, images, by)],
});

/** Checkbox semantics: done closes the thread; unchecking hands it back to whoever spoke last. */
export const setDone = (note: DevNote, done: boolean): DevNote => ({
  ...note,
  status: done ? 'done' : note.messages[note.messages.length - 1].author === 'agent' ? 'answered' : 'open',
});

export const noteMatches = (note: DevNote, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return note.kind.includes(q) || note.messages.some((m) => m.text.toLowerCase().includes(q));
};
