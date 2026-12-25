/**
 * G37 corrections (src/core/review/corrections.ts): records read back as
 * threads (resolve, reopen and comment replies), the panel filters, which
 * surface draws a marker, and the marker geometry.
 */
import { describe, expect, it } from 'vitest';
import {
  cloudOutline,
  correctionThreads,
  DEFAULT_CORRECTION_FILTER,
  filterCorrectionThreads,
  markPolylines,
  newCorrection,
  newCorrectionReply,
  onSurface,
} from '../src/core/review/corrections';
import { normalizeCorrection, normalizeMark, type CorrectionRecord } from '../src/core/review/types';

const reviewer = { name: 'mira', role: 'reviewer' as const };
const agent = { name: 'claude', role: 'agent' as const };

const root = (id: string, over: Partial<CorrectionRecord> = {}): CorrectionRecord => ({
  ...newCorrection({
    author: reviewer,
    projectId: 'project:1',
    anchor: { sheetId: 'sh1', mark: { shape: 'point', pts: [[10, 20]] } },
    category: 'drafting',
    content: `comment ${id}`,
    at: `2026-11-21T0${id.length}:00:00Z`,
  }),
  id,
  ...over,
});

describe('correction threads', () => {
  it('a resolution reply closes its correction; a reopen opens it again; a comment leaves it', () => {
    const c1 = root('c1', { at: '2026-11-21T01:00:00Z' });
    const r1 = { ...newCorrectionReply({ author: agent, projectId: 'project:1', to: 'c1', action: 'resolve', content: 'moved the door', at: '2026-11-21T02:00:00Z' }), id: 'r1' };
    let t = correctionThreads([c1, r1]);
    expect(t).toHaveLength(1);
    expect(t[0].status).toBe('resolved');
    expect(t[0].replies.map((r) => [r.record.id, r.action])).toEqual([['r1', 'resolve']]);

    const r2 = { ...newCorrectionReply({ author: reviewer, projectId: 'project:1', to: 'c1', action: 'reopen', content: 'still wrong', at: '2026-11-21T03:00:00Z' }), id: 'r2' };
    const r3 = { ...newCorrectionReply({ author: reviewer, projectId: 'project:1', to: 'c1', action: 'comment', content: 'see grid B', at: '2026-11-21T04:00:00Z' }), id: 'r3' };
    // Newest-first ledger order (the GET) reads the same as oldest-first.
    t = correctionThreads([r3, r2, r1, c1]);
    expect(t[0].status).toBe('open');
    expect(t[0].replies.map((r) => r.action)).toEqual(['resolve', 'reopen', 'comment']);
  });

  it('a repeated row is read once, and newest corrections come first', () => {
    const a = root('a', { at: '2026-11-20T00:00:00Z' });
    const b = root('b', { at: '2026-11-21T00:00:00Z' });
    expect(correctionThreads([a, b, a]).map((t) => t.root.id)).toEqual(['b', 'a']);
  });

  it('a reply round-trips through normalizeCorrection with its link', () => {
    const r = newCorrectionReply({ author: agent, projectId: 'p', to: 'c1', action: 'reopen', content: 'x' });
    expect(normalizeCorrection(JSON.parse(JSON.stringify(r)))?.reopens).toEqual(['c1']);
    const c = normalizeCorrection(JSON.parse(JSON.stringify(root('c9'))));
    expect(c?.category).toBe('drafting');
    expect(c?.anchor.mark).toEqual({ shape: 'point', pts: [[10, 20]] });
  });
});

describe('panel filters', () => {
  const sheetOpen = root('s1', { content: 'Door tag missing', category: 'drafting' });
  const viewOpen = root('v1', { anchor: { viewId: 'view1', mark: { shape: 'cloud', pts: [[0, 0], [10, 10]] } }, category: 'compliance', content: 'Setback' });
  const other = root('o1', { projectId: 'project:2' });
  const res = { ...newCorrectionReply({ author: agent, projectId: 'project:1', to: 'v1', action: 'resolve', content: 'fixed in 4f2a' }), id: 'x1' };
  const threads = correctionThreads([sheetOpen, viewOpen, other, res]);

  it('status, category, where, project and text', () => {
    const ids = (f: Partial<typeof DEFAULT_CORRECTION_FILTER>) =>
      filterCorrectionThreads(threads, { ...DEFAULT_CORRECTION_FILTER, projectId: 'project:1', ...f }).map((t) => t.root.id).sort();
    expect(ids({})).toEqual(['s1']);
    expect(ids({ status: 'resolved' })).toEqual(['v1']);
    expect(ids({ status: 'all' })).toEqual(['s1', 'v1']);
    expect(ids({ status: 'all', category: 'compliance' })).toEqual(['v1']);
    expect(ids({ status: 'all', where: 'sheet' })).toEqual(['s1']);
    expect(ids({ status: 'all', where: 'view' })).toEqual(['v1']);
    // Text matches the comment and the replies.
    expect(ids({ status: 'all', text: 'door TAG' })).toEqual(['s1']);
    expect(ids({ status: 'all', text: '4f2a' })).toEqual(['v1']);
    expect(filterCorrectionThreads(threads, { ...DEFAULT_CORRECTION_FILTER, status: 'all' }).length).toBe(3);
  });
});

describe('markers', () => {
  it('a marker draws on its own sheet or view only', () => {
    const m = { shape: 'point' as const, pts: [[0, 0]] as [number, number][] };
    expect(onSurface({ sheetId: 'a', mark: m }, { sheetId: 'a' })).toBe(true);
    expect(onSurface({ sheetId: 'a', mark: m }, { sheetId: 'b' })).toBe(false);
    expect(onSurface({ sheetId: 'a', mark: m }, { viewId: 'v' })).toBe(false);
    expect(onSurface({ viewId: 'v', mark: m }, { viewId: 'v', spaceId: 's' })).toBe(true);
    expect(onSurface({ spaceId: 's', mark: m }, { spaceId: 's' })).toBe(true);
    expect(onSurface({ spaceId: 's', mark: m }, { viewId: 'v', spaceId: 's' })).toBe(false);
    expect(onSurface({ sheetId: 'a' }, { sheetId: 'a' })).toBe(false);
  });

  it('a malformed marker is dropped on read', () => {
    expect(normalizeMark({ shape: 'cloud', pts: [[0, 0]] })).toBeUndefined();
    expect(normalizeMark({ shape: 'star', pts: [[0, 0]] })).toBeUndefined();
    expect(normalizeMark({ shape: 'arrow', pts: [[0, 0], [1, 'x']] })).toBeUndefined();
    expect(normalizeMark({ shape: 'arrow', pts: [[0, 0], [1, 2]] })).toEqual({ shape: 'arrow', pts: [[0, 0], [1, 2]] });
  });

  it('a cloud closes round its rectangle and bulges outward', () => {
    const pts = cloudOutline([0, 0], [100, 50], 10);
    expect(pts[0]).toEqual(pts[pts.length - 1]);
    const ys = pts.map((p) => p[1]);
    const xs = pts.map((p) => p[0]);
    expect(Math.min(...ys)).toBeLessThan(0);
    expect(Math.max(...ys)).toBeGreaterThan(50);
    expect(Math.min(...xs)).toBeLessThan(0);
    expect(Math.max(...xs)).toBeGreaterThan(100);
  });

  it('an arrow is a shaft and a head ending at its head point', () => {
    const lines = markPolylines({ shape: 'arrow', pts: [[0, 0], [100, 0]] }, 10);
    expect(lines).toHaveLength(2);
    expect(lines[1][1]).toEqual([100, 0]);
    expect(lines[1][0][0]).toBeCloseTo(90);
  });
});
