import { describe, expect, it } from 'vitest';
import {
  DevNote,
  addReply,
  newThread,
  noteMatches,
  normalizeNote,
  normalizeNotes,
  setDone,
} from '../src/ui/panels/devNotesModel';

const T0 = '2026-07-01T10:00:00.000Z';
const T1 = '2026-07-02T10:00:00.000Z';

describe('devNotes model', () => {
  it('migrates a legacy flat note into a single-message thread', () => {
    const legacy = { id: 'a', kind: 'bug', text: 'toolbar misaligned', done: false, createdAt: T0 };
    const note = normalizeNote(legacy)!;
    expect(note.status).toBe('open');
    expect(note.messages).toEqual([{ author: 'user', text: 'toolbar misaligned', at: T0 }]);
  });

  it('migrates a legacy done note to status done', () => {
    const legacy = { id: 'a', kind: 'feature', text: 'add snapping', done: true, createdAt: T0 };
    expect(normalizeNote(legacy)!.status).toBe('done');
  });

  it('passes thread-form notes through and repairs missing fields', () => {
    const raw = {
      id: 'b',
      kind: 'bug',
      createdAt: T0,
      messages: [
        { author: 'user', text: 'q', at: T0 },
        { author: 'agent', text: 'fixed in abc123', at: T1 },
      ],
    };
    const note = normalizeNote(raw)!;
    // No explicit status: derived from the last message's author.
    expect(note.status).toBe('answered');
    expect(note.messages).toHaveLength(2);
  });

  it('drops unusable entries and keeps the rest', () => {
    const notes = normalizeNotes([
      null,
      { id: '', text: 'no id' },
      { id: 'c', kind: 'note', text: 'keep me', done: false, createdAt: T0 },
      { id: 'd', messages: [] },
      'garbage',
    ]);
    expect(notes.map((n) => n.id)).toEqual(['c']);
  });

  it('normalizes unknown kinds and non-agent authors', () => {
    const note = normalizeNote({
      id: 'e',
      kind: 'urgent!!',
      createdAt: T0,
      messages: [{ author: 'assistant', text: 'hi' }],
    })!;
    expect(note.kind).toBe('note');
    expect(note.messages[0].author).toBe('user');
    expect(note.messages[0].at).toBe(T0);
  });

  it('newThread starts open with one user message', () => {
    const note = newThread('feature', 'export DXF', T0, 'id-1');
    expect(note.status).toBe('open');
    expect(note.messages[0]).toEqual({ author: 'user', text: 'export DXF', at: T0 });
  });

  it('agent reply flips to answered; user reply hands back to the agent', () => {
    let note = newThread('bug', 'crash on load', T0, 'id-2');
    note = addReply(note, 'agent', 'fixed in abc123 — verify after deploy', T1);
    expect(note.status).toBe('answered');
    note = addReply(note, 'user', 'still crashes on mobile', T1);
    expect(note.status).toBe('open');
    expect(note.messages).toHaveLength(3);
  });

  it('replies on a done thread keep it closed', () => {
    let note = setDone(newThread('note', 'thanks', T0, 'id-3'), true);
    note = addReply(note, 'user', 'follow-up remark', T1);
    expect(note.status).toBe('done');
  });

  it('unchecking done hands the thread back to whoever spoke last', () => {
    let note = newThread('bug', 'x', T0, 'id-4');
    note = addReply(note, 'agent', 'done', T1);
    note = setDone(note, true);
    expect(setDone(note, false).status).toBe('answered');
    const userLast = setDone(addReply(note, 'user', 'reopening', T1), false);
    expect(userLast.status).toBe('open');
  });

  it('noteMatches searches every message and the kind', () => {
    let note = newThread('bug', 'crash on load', T0, 'id-5');
    note = addReply(note, 'agent', 'fixed in commit abc123', T1);
    expect(noteMatches(note, 'ABC123')).toBe(true);
    expect(noteMatches(note, 'bug')).toBe(true);
    expect(noteMatches(note, 'unrelated')).toBe(false);
    expect(noteMatches(note, '  ')).toBe(true);
  });

  it('round-trips through JSON without loss', () => {
    const note: DevNote = addReply(newThread('bug', 'a', T0, 'id-6'), 'agent', 'b', T1);
    expect(normalizeNotes(JSON.parse(JSON.stringify([note])))).toEqual([note]);
  });
});
