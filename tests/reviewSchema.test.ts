/**
 * P1 review schema (core/review): the content-based touched-id diff that
 * feeds ActionEvents (reference-diffing is useless — commit() clones the
 * whole model, so every record is a fresh object each commit), and the
 * correction-record normalizer that ledger readers use to skip bad rows
 * without dying.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel } from '@core/index';
import { diffModelIds } from '../src/core/review/diff';
import { isReviewTriage, newReviewId, normalizeCorrection } from '../src/core/review/types';

describe('diffModelIds', () => {
  it('reports nothing across a pure clone (content-equal despite new identities)', () => {
    const m = emptyModel();
    expect(diffModelIds(structuredClone(m), structuredClone(m))).toEqual({});
  });

  it('reports added, edited, and removed record ids per table', () => {
    const base = emptyModel();
    base.layers['keep'] = { id: 'keep', name: 'Keep' };
    base.layers['gone'] = { id: 'gone', name: 'Gone' };

    const next = structuredClone(base);
    next.layers['new'] = { id: 'new', name: 'New' };
    next.layers['keep'] = { id: 'keep', name: 'Renamed' };
    delete next.layers['gone'];

    const diff = diffModelIds(base, next);
    expect(new Set(diff.layers)).toEqual(new Set(['new', 'keep', 'gone']));
    expect(Object.keys(diff)).toEqual(['layers']);
  });

  it('skips the scalar version field but diffs every keyed table, projectInfo included', () => {
    const base = emptyModel();
    const next = structuredClone(base);
    (next as { version: number }).version = 999;
    next.projectInfo['pi_1'] = { id: 'pi_1', name: 'Client', value: 'Example Pty Ltd' };
    const diff = diffModelIds(base, next);
    expect(diff.version).toBeUndefined();
    expect(diff.projectInfo).toEqual(['pi_1']);
  });
});

describe('review record helpers', () => {
  it('newReviewId is prefixed and unique within a session', () => {
    const a = newReviewId('evt');
    const b = newReviewId('evt');
    expect(a.startsWith('evt_')).toBe(true);
    expect(a).not.toBe(b);
  });

  it('isReviewTriage accepts exactly the v2 closed taxonomy', () => {
    expect(isReviewTriage('platform')).toBe(true);
    expect(isReviewTriage('harness')).toBe(true);
    expect(isReviewTriage('model')).toBe(true);
    expect(isReviewTriage('source')).toBe(true);
    expect(isReviewTriage('pipeline')).toBe(false); // legacy — read-normalized only
    expect(isReviewTriage('vibes')).toBe(false);
    expect(isReviewTriage(undefined)).toBe(false);
  });

  it('normalizeCorrection maps the legacy pipeline triage to harness', () => {
    const r = normalizeCorrection({ id: 'cor_x', content: 'old row', triage: 'pipeline' });
    expect(r!.triage).toBe('harness');
  });

  it('normalizeCorrection fills defaults and keeps valid fields', () => {
    const r = normalizeCorrection({
      id: 'cor_1',
      content: 'no door openings exist',
      kind: 'deficiency',
      triage: 'platform',
      author: { name: 'evaluator-1', role: 'evaluator' },
      projectId: 'repro-001',
      anchor: { spaceId: 'space_1', elementIds: ['wall_1'] },
      provenance: { pipeline: 'route-a', version: '0' },
      resolves: ['cor_0', 42],
    });
    expect(r).not.toBeNull();
    expect(r!.triage).toBe('platform');
    expect(r!.author.role).toBe('evaluator');
    expect(r!.anchor.elementIds).toEqual(['wall_1']);
    expect(r!.resolves).toEqual(['cor_0']); // non-strings dropped
  });

  it('normalizeCorrection returns null on structurally unusable rows and defaults junk fields', () => {
    expect(normalizeCorrection(null)).toBeNull();
    expect(normalizeCorrection('text')).toBeNull();
    expect(normalizeCorrection({ id: 'x' })).toBeNull(); // no content
    const junk = normalizeCorrection({ id: 'x', content: 'y', kind: 'sketch', triage: 'vibes', author: 7 });
    expect(junk!.kind).toBe('text');
    expect(junk!.triage).toBeUndefined();
    expect(junk!.author).toEqual({ name: 'unknown', role: 'user' });
  });
});
