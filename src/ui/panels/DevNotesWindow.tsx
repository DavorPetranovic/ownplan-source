/**
 * Requests: the async conversation channel between the people using the app
 * and the coding agent, a floating window opened from the menu bar. Each note
 * is a thread: the request is the first message; the agent (a Claude Code
 * session running scripts/requests) appends replies through the same
 * /api/notes contract and flips the thread to "answered". Email cadence, not
 * live chat: the window refreshes on demand and polls lazily while open.
 *
 * Several people write the one list, so every save names the version it was
 * made from (worker/notes.ts). When someone else saved first, the window reads
 * the list again, re-applies its one change and saves again; when a save is
 * refused for good, the list goes back to the server's and the typed text
 * returns to its field with the reason shown.
 *
 * Requests live outside the model: the Worker keeps them in the default
 * Durable Object, and the dev server mirrors the contract into
 * dev-saves/notes.json (vite.config.ts). Where neither exists (`vite
 * preview`), the window renders disabled.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FloatingPalette } from '../FloatingPalette';
import {
  DevNote,
  NoteKind,
  NotesChange,
  addReply,
  addThread,
  newThread,
  noteImageUrl,
  messageByline,
  noteMatches,
  normalizeNotes,
  onThread,
  setDone,
} from './devNotesModel';
import { NOTES_BASE_HEADER, NOTES_VERSION_HEADER } from '../../../worker/notes';
import { useStore } from '@state/store';
import { MAX_IMAGES_PER_MESSAGE, pastedImages, uploadNoteImage } from './noteImages';

type SyncState = 'loading' | 'ready' | 'saving' | 'unavailable';

const POLL_MS = 60_000;

/** The list as the server has it, with the version a save must name. */
type ServerNotes = { notes: DevNote[]; version: string };
type PutResult = { ok: true; version: string } | { ok: false; status: number; error: string };
/** How often one change is re-applied to a newer list before giving up. */
const SAVE_ATTEMPTS = 4;
/** A request that has not answered by then counts as failed, so the save queue never hangs. */
const NET_TIMEOUT_MS = 20_000;

const getNotes = async (): Promise<ServerNotes | null> => {
  try {
    const res = await fetch('/api/notes', { signal: AbortSignal.timeout(NET_TIMEOUT_MS) });
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return { notes: normalizeNotes(await res.json()), version: res.headers.get(NOTES_VERSION_HEADER) ?? '0' };
  } catch {
    return null;
  }
};

const putNotes = async (notes: DevNote[], base: string): Promise<PutResult> => {
  const res = await fetch('/api/notes', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', [NOTES_BASE_HEADER]: base },
    body: JSON.stringify(notes),
    signal: AbortSignal.timeout(NET_TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; version?: string };
  if (res.ok && data.ok) return { ok: true, version: data.version ?? res.headers.get(NOTES_VERSION_HEADER) ?? base };
  return { ok: false, status: res.status, error: data.error ?? `HTTP ${res.status}` };
};

/** Thumbnails of a message's images; each opens full size in a new tab. */
const ImageStrip = ({ shas, onRemove }: { shas: string[]; onRemove?: (sha: string) => void }) =>
  shas.length === 0 ? null : (
    <div className="devnote-imgs">
      {shas.map((sha) => (
        <span key={sha} className="devnote-img-wrap">
          <a href={noteImageUrl(sha)} target="_blank" rel="noreferrer" title="Open full size">
            <img className="devnote-img" src={noteImageUrl(sha)} alt="Pasted image" loading="lazy" />
          </a>
          {onRemove && (
            <button type="button" className="devnote-img-del" title="Remove image" onClick={() => onRemove(sha)}>
              ×
            </button>
          )}
        </span>
      ))}
    </div>
  );

const msgTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

/** localStorage key of the status filter (all / open / done). */
const SHOW_KEY = 'ownplan.requests.show';
const readShow = (): 'all' | 'open' | 'done' => {
  try {
    const v = localStorage.getItem(SHOW_KEY);
    return v === 'open' || v === 'done' ? v : 'all';
  } catch {
    return 'all';
  }
};

export const DevNotesWindow = ({ onClose }: { onClose: () => void }) => {
  const [notes, setNotes] = useState<DevNote[]>([]);
  // New messages carry the signed-in account's name.
  const username = useStore((s) => s.username);
  // Deleting a thread and editing a sent message are the owner's (and a dev build's, which has no accounts).
  const canRewrite = useStore((s) => s.role !== 'member');
  // Why the last change was not saved, until the next one.
  const [saveError, setSaveError] = useState<string | null>(null);
  const notesRef = useRef<DevNote[]>([]);
  notesRef.current = notes;
  // The server's list and version, the saves waiting their turn, and how many.
  const serverRef = useRef<ServerNotes>({ notes: [], version: '0' });
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRef = useRef(0);
  // Replies that failed to save while their thread was closed; each returns to its field when the thread opens.
  const unsentRef = useRef(new Map<string, { text: string; images: string[] }>());
  /** Failed text goes back in front of whatever was typed since. */
  const putBack = (now: string, failed: string) => (!failed || now.includes(failed) ? now : now ? `${failed} ${now}` : failed);
  const putBackImages = (now: string[], failed: string[]) => [...new Set([...failed, ...now])].slice(0, MAX_IMAGES_PER_MESSAGE);
  const [sync, setSync] = useState<SyncState>('loading');
  const [kind, setKind] = useState<NoteKind>('bug');
  const [draft, setDraft] = useState('');
  // Client-side filter: substring search (text + kind) + status. "Open" also
  // shows answered threads — anything not yet closed.
  const [query, setQuery] = useState('');
  // The status filter is remembered between sessions (this browser).
  const [show, setShowState] = useState<'all' | 'open' | 'done'>(readShow);
  const setShow = (v: 'all' | 'open' | 'done') => {
    setShowState(v);
    try {
      localStorage.setItem(SHOW_KEY, v);
    } catch {
      // storage blocked: the filter still works for this session
    }
  };
  // One thread expanded at a time; its reply draft lives here too.
  const [expanded, setExpanded] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  // Images pasted into the new-request field and the reply field, uploaded
  // already and waiting to be sent with the text (by sha256).
  const [draftImages, setDraftImages] = useState<string[]>([]);
  const [replyImages, setReplyImages] = useState<string[]>([]);
  // Uploads in flight, per field: each field waits only for its own.
  const [draftUploading, setDraftUploading] = useState(0);
  const [replyUploading, setReplyUploading] = useState(0);
  const [imageError, setImageError] = useState<string | null>(null);
  // The thread a reply upload belongs to: an upload that lands after the user
  // opened another thread is dropped, never attached to the wrong reply.
  const expandedRef = useRef<string | null>(null);
  expandedRef.current = expanded;
  // Double-click a user message inside an expanded thread to edit it.
  const [editing, setEditing] = useState<{ id: string; index: number; text: string } | null>(null);

  // The poll must see current state without re-arming its interval on every
  // keystroke, so the guard reads from a ref.
  const busyRef = useRef(false);
  busyRef.current =
    sync === 'saving' ||
    editing !== null ||
    reply.trim() !== '' ||
    replyImages.length > 0 ||
    draftUploading > 0 ||
    replyUploading > 0;

  /** Upload every image on a paste into the request or reply field; text pastes pass through. */
  const onPasteImages = (e: React.ClipboardEvent, field: 'draft' | 'reply') => {
    const files = pastedImages(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    const have = field === 'draft' ? draftImages.length : replyImages.length;
    const room = Math.max(0, MAX_IMAGES_PER_MESSAGE - have);
    setImageError(files.length > room ? `A message carries at most ${MAX_IMAGES_PER_MESSAGE} images.` : null);
    const thread = expandedRef.current;
    const setCount = field === 'draft' ? setDraftUploading : setReplyUploading;
    for (const f of files.slice(0, room)) {
      setCount((n) => n + 1);
      uploadNoteImage(f)
        .then((sha) => {
          if (field === 'draft') setDraftImages((l) => addUnique(l, sha).slice(0, MAX_IMAGES_PER_MESSAGE));
          else if (expandedRef.current === thread)
            setReplyImages((l) => addUnique(l, sha).slice(0, MAX_IMAGES_PER_MESSAGE));
        })
        .catch((err: unknown) => setImageError(err instanceof Error ? err.message : String(err)))
        .finally(() => setCount((n) => n - 1));
    }
  };
  const addUnique = (list: string[], sha: string) => (list.includes(sha) ? list : [...list, sha]);

  const refresh = useCallback(async (): Promise<boolean> => {
    const got = await getNotes();
    if (!got) return false;
    // A save began while this was on its way: the save's own reads settle the list.
    if (pendingRef.current > 0) return true;
    serverRef.current = got;
    setNotes(got.notes);
    setSync('ready');
    return true;
  }, []);

  useEffect(() => {
    let cancelled = false;
    refresh().then((ok) => {
      if (!cancelled && !ok) setSync('unavailable');
    });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  // Email-style background pull: pick up agent replies while the window sits
  // open, but never mid-save or while the user is typing a reply / edit.
  useEffect(() => {
    if (sync === 'unavailable' || sync === 'loading') return;
    const t = setInterval(() => {
      if (!busyRef.current) void refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [sync, refresh]);

  /**
   * Show one change at once and save it: applied to the server's list and
   * sent with that list's version. When someone saved first (409), or a
   * member's copy turns out to be behind (403 on a list that has moved), the
   * list is read again and the change re-applied. A change refused for good
   * leaves the server's list on screen, says why, and `restore` hands the
   * typed text back to its field.
   */
  const commit = (change: NotesChange, restore?: () => void) => {
    setSaveError(null);
    try {
      setNotes(change(notesRef.current));
    } catch {
      // the list on screen already lacks what this changes; the save says so
    }
    setSync('saving');
    pendingRef.current += 1;
    queueRef.current = queueRef.current.then(async () => {
      let failure = 'the server could not be reached';
      let saved = false;
      for (let attempt = 0; attempt < SAVE_ATTEMPTS && !saved; attempt++) {
        let next: DevNote[];
        let res: PutResult;
        try {
          next = change(serverRef.current.notes);
          res = await putNotes(next, serverRef.current.version);
        } catch (err) {
          if (err instanceof Error && err.message.startsWith('that request ')) failure = err.message;
          break;
        }
        if (res.ok) {
          serverRef.current = { notes: next, version: res.version };
          saved = true;
          break;
        }
        failure = res.error;
        if (res.status !== 409 && res.status !== 403) break;
        const got = await getNotes();
        if (!got) break;
        const moved = got.version !== serverRef.current.version;
        serverRef.current = got;
        if (res.status === 403 && !moved) break; // refused on the current list: not a stale copy
      }
      pendingRef.current -= 1;
      if (!saved) {
        setSaveError(failure);
        restore?.();
      }
      // The last save in the queue settles the list on screen.
      if (pendingRef.current === 0 || !saved) setNotes(serverRef.current.notes);
      if (pendingRef.current === 0) setSync('ready');
    });
  };

  const add = () => {
    const text = draft.trim();
    const images = draftImages;
    if ((!text && images.length === 0) || draftUploading > 0) return;
    setDraft('');
    setDraftImages([]);
    setImageError(null);
    commit(addThread(newThread(kind, text, new Date().toISOString(), crypto.randomUUID(), images, username)), () => {
      setDraft((d) => putBack(d, text));
      setDraftImages((l) => putBackImages(l, images));
    });
  };

  const sendReply = (id: string) => {
    const text = reply.trim();
    const images = replyImages;
    if ((!text && images.length === 0) || replyUploading > 0) return;
    setReply('');
    setReplyImages([]);
    setImageError(null);
    const at = new Date().toISOString();
    commit(
      onThread(id, (n) => addReply(n, 'user', text, at, images, username)),
      () => {
        if (expandedRef.current !== id) {
          const parked = unsentRef.current.get(id);
          unsentRef.current.set(id, { text: putBack(parked?.text ?? '', text), images: putBackImages(parked?.images ?? [], images) });
          return;
        }
        setReply((r) => putBack(r, text));
        setReplyImages((l) => putBackImages(l, images));
      },
    );
  };

  const toggleExpand = (id: string) => {
    const opening = expanded !== id;
    const parked = opening ? unsentRef.current.get(id) : undefined;
    if (parked) unsentRef.current.delete(id);
    setExpanded(opening ? id : null);
    setReply(parked?.text ?? '');
    setReplyImages(parked?.images ?? []);
    setImageError(null);
    setEditing(null);
  };

  const disabled = sync === 'unavailable' || sync === 'loading';
  const visible = notes.filter((n) => {
    if (show === 'open' && n.status === 'done') return false;
    if (show === 'done' && n.status !== 'done') return false;
    return noteMatches(n, query);
  });

  return (
    <FloatingPalette
      title="Requests"
      storageKey="cadd.devNotesWindow.rect"
      defaultRect={{ x: 360, y: 110, w: 480, h: 580 }}
      minW={340}
      minH={320}
      onClose={onClose}
    >
      <div className="devnote-window">
        <div className="devnote-add">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as NoteKind)}
            disabled={disabled}
            title="Request type"
          >
            <option value="bug">Bug</option>
            <option value="feature">Feature</option>
            <option value="note">Note</option>
          </select>
          <input
            value={draft}
            placeholder="Ask the agent… (paste images here)"
            disabled={disabled}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => onPasteImages(e, 'draft')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') add();
            }}
          />
          <button
            className="param-add-btn"
            onClick={add}
            disabled={disabled || draftUploading > 0 || (draft.trim() === '' && draftImages.length === 0)}
            title="Add request"
          >
            +
          </button>
        </div>
        <ImageStrip shas={draftImages} onRemove={(sha) => setDraftImages((l) => l.filter((x) => x !== sha))} />
        {notes.length > 0 && (
          <div className="devnote-filter">
            <input value={query} placeholder="Search requests…" onChange={(e) => setQuery(e.target.value)} />
            <div className="seg">
              {(['all', 'open', 'done'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`seg-btn${show === v ? ' active' : ''}`}
                  onClick={() => setShow(v)}
                >
                  {v[0].toUpperCase() + v.slice(1)}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="devnote-list">
          {visible.map((n) => {
            const open = expanded === n.id;
            return (
              <div key={n.id} className={`devnote-thread${n.status === 'done' ? ' done' : ''}`}>
                <div className="devnote-row">
                  <input
                    type="checkbox"
                    checked={n.status === 'done'}
                    title="Mark done / reopen"
                    onChange={() => {
                      const done = n.status !== 'done';
                      commit(onThread(n.id, (m) => setDone(m, done)));
                    }}
                  />
                  <span className={`devnote-kind ${n.kind}`}>{n.kind}</span>
                  <span
                    className="devnote-text"
                    title={open ? 'Collapse thread' : 'Expand thread'}
                    onClick={() => toggleExpand(n.id)}
                  >
                    {n.messages[0].text || 'Image'}
                  </span>
                  {n.status === 'answered' && <span className="devnote-replied">replied</span>}
                  {n.messages.length > 1 && <span className="devnote-count">{n.messages.length}</span>}
                  {canRewrite && (
                    <button
                      className="devnote-del"
                      title="Delete thread"
                      onClick={() => {
                        const seen = n.messages.length;
                        commit((list) => {
                          if ((list.find((m) => m.id === n.id)?.messages.length ?? 0) > seen) throw new Error('that request has a new reply');
                          return list.filter((m) => m.id !== n.id);
                        });
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
                {open && (
                  <div className="devnote-msgs">
                    {n.messages.map((m, i) => (
                      <div key={i} className={`devnote-msg ${m.author}`}>
                        <div className="devnote-msg-meta">
                          {messageByline(m, username)} · {msgTime(m.at)}
                        </div>
                        {editing && editing.id === n.id && editing.index === i ? (
                          <textarea
                            className="devnote-edit"
                            value={editing.text}
                            autoFocus
                            rows={2}
                            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setEditing(null);
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                const text = editing.text.trim();
                                setEditing(null);
                                if (text && text !== m.text)
                                  commit(
                                    onThread(n.id, (t) => ({
                                      ...t,
                                      messages: t.messages.map((mm, ii) => (ii === i ? { ...mm, text } : mm)),
                                    })),
                                  );
                              }
                            }}
                            onBlur={() => setEditing(null)}
                          />
                        ) : (
                          <div
                            className="devnote-msg-text"
                            title={canRewrite && m.author === 'user' ? 'Double-click to edit' : undefined}
                            onDoubleClick={
                              canRewrite && m.author === 'user'
                                ? () => setEditing({ id: n.id, index: i, text: m.text })
                                : undefined
                            }
                          >
                            {m.text}
                          </div>
                        )}
                        <ImageStrip shas={m.images ?? []} />
                      </div>
                    ))}
                    <div className="devnote-reply">
                      <input
                        value={reply}
                        placeholder={n.status === 'done' ? 'Reply (stays closed)…' : 'Reply to agent…'}
                        onChange={(e) => setReply(e.target.value)}
                        onPaste={(e) => onPasteImages(e, 'reply')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') sendReply(n.id);
                        }}
                      />
                      <button
                        className="param-add-btn"
                        disabled={replyUploading > 0 || (reply.trim() === '' && replyImages.length === 0)}
                        onClick={() => sendReply(n.id)}
                        title="Send reply"
                      >
                        ↩
                      </button>
                    </div>
                    <ImageStrip shas={replyImages} onRemove={(sha) => setReplyImages((l) => l.filter((x) => x !== sha))} />
                  </div>
                )}
              </div>
            );
          })}
          {notes.length === 0 && sync !== 'loading' && <div className="muted small">No requests yet.</div>}
          {notes.length > 0 && visible.length === 0 && (
            <div className="muted small">No requests match the filter.</div>
          )}
        </div>
        <div className="devnote-status">
          <span>
            {draftUploading + replyUploading > 0 && 'Uploading image… '}
            {imageError && `Image not attached: ${imageError} `}
            {sync === 'loading' && 'Loading…'}
            {sync === 'saving' && 'Saving…'}
            {saveError && `Not saved: ${saveError}`}
            {sync === 'unavailable' && 'Requests are not available here.'}
          </span>
          {!disabled && (
            <button
              type="button"
              className="devnote-refresh"
              title="Check for agent replies now"
              onClick={() => {
                if (!busyRef.current) void refresh();
              }}
            >
              ⟳ refresh
            </button>
          )}
        </div>
      </div>
    </FloatingPalette>
  );
};
