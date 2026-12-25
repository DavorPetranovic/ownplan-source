/**
 * Images pasted into Dev Notes (Dev Note 2026-11-10): messages carry
 * `images` (sha256 list), the Worker validates and prunes by reference.
 */
import { describe, expect, it } from 'vitest';
import { addReply, newThread, normalizeNote, noteImageUrl } from '../src/ui/panels/devNotesModel';
import {
  MAX_NOTE_IMAGES_PER_MESSAGE,
  memberNotesChangeError,
  noteImagePath,
  noteImageRefs,
  noteImagesError,
  noteImageType,
} from '../worker/logic';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('note images: model', () => {
  it('a thread and a reply carry images; none means no field', () => {
    const t = newThread('bug', 'see this', '2026-11-10T00:00:00Z', 'n1', [A]);
    expect(t.messages[0].images).toEqual([A]);
    const r = addReply(t, 'user', '', '2026-11-10T00:01:00Z', [B]);
    expect(r.messages[1]).toMatchObject({ text: '', images: [B] });
    expect(newThread('bug', 'plain', 'x', 'n2').messages[0]).not.toHaveProperty('images');
  });

  it('normalize keeps an image-only message, drops bad references and empty messages', () => {
    const n = normalizeNote({
      id: 'n1',
      kind: 'bug',
      status: 'open',
      createdAt: 'x',
      messages: [
        { author: 'user', text: '', images: [A, 'nope', 7] },
        { author: 'user', text: '', images: ['nope'] },
        { author: 'agent', text: 'ok' },
      ],
    })!;
    expect(n.messages).toHaveLength(2);
    expect(n.messages[0].images).toEqual([A]);
    expect(n.messages[1]).not.toHaveProperty('images');
  });

  it('serves from /api/note-images/<sha>', () => {
    expect(noteImageUrl(A)).toBe(`/api/note-images/${A}`);
    expect(noteImagePath(noteImageUrl(A))).toBe(A);
  });
});

describe('note images: worker helpers', () => {
  it('paths, types', () => {
    expect(noteImagePath(`/api/note-images/${A}`)).toBe(A);
    expect(noteImagePath(`/api/note-images/${A}/x`)).toBeNull();
    expect(noteImagePath('/api/note-images/ABC')).toBeNull();
    expect(noteImageType('image/png')).toBe('image/png');
    expect(noteImageType('IMAGE/JPEG; charset=x')).toBe('image/jpeg');
    expect(noteImageType('image/svg+xml')).toBeNull(); // scriptable: never served
    expect(noteImageType(null)).toBeNull();
  });

  it('collects every referenced image across threads', () => {
    const notes = [
      { id: '1', messages: [{ text: 'x', images: [A] }, { text: 'y' }] },
      { id: '2', messages: [{ text: 'z', images: [A, B] }] },
      { id: 'legacy', text: 'flat' },
    ];
    expect([...noteImageRefs(notes)].sort()).toEqual([A, B]);
  });

  it('rejects malformed image lists', () => {
    expect(noteImagesError([{ messages: [{ text: '', images: [A] }] }])).toBeNull();
    expect(noteImagesError([{ messages: [{ text: 'x' }] }])).toBeNull();
    // Shapes the panel never writes would read back changed and trip the member check.
    expect(noteImagesError([{ messages: [{ text: 'x', images: [] }] }])).toMatch(/leave images out/);
    expect(noteImagesError([{ messages: [{ images: [A] }] }])).toMatch(/text field/);
    expect(noteImagesError([{ messages: [{ text: '', images: 'x' }] }])).toMatch(/list/);
    expect(noteImagesError([{ messages: [{ text: '', images: ['../etc'] }] }])).toMatch(/sha256/);
    const many = Array.from({ length: MAX_NOTE_IMAGES_PER_MESSAGE + 1 }, (_, i) => i.toString(16).padStart(64, '0'));
    expect(noteImagesError([{ messages: [{ text: '', images: many }] }])).toMatch(/at most/);
  });

  it('a member may add a message with images but not attach images to an earlier one', () => {
    const before = [{ id: '1', messages: [{ author: 'user', text: 'x', at: 't' }] }];
    const added = [{ id: '1', messages: [...before[0].messages, { author: 'user', text: '', at: 'u', images: [A] }] }];
    expect(memberNotesChangeError(before, added)).toBeNull();
    const changed = [{ id: '1', messages: [{ author: 'user', text: 'x', at: 't', images: [A] }] }];
    expect(memberNotesChangeError(before, changed)).toMatch(/earlier messages/);
  });
});
