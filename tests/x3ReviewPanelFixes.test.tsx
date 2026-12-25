// @vitest-environment jsdom
/**
 * PR #91 review fixes (G37 review panel):
 *  - the marker tool takes part in the tool exclusivity both ways;
 *  - a resolution whose `resolves` is one id string threads as a resolution;
 *  - the Views filter keeps markers placed on a plan with no saved view;
 *  - a jump to such a marker in another Space switches to that Space.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { getCommand } from '../src/ui/commands';
import { armReviewMarker, jumpToCorrection } from '../src/ui/review/CorrectionsWindow';
import {
  correctionThreads,
  DEFAULT_CORRECTION_FILTER,
  filterCorrectionThreads,
  newCorrection,
} from '../src/core/review/corrections';
import { normalizeCorrection, type CorrectionAnchor } from '../src/core/review/types';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const run = (id: string) => getCommand(id)!.run(s());

const reviewer = { name: 'mira', role: 'reviewer' as const };
const correction = (id: string, anchor: CorrectionAnchor) => ({
  ...newCorrection({ author: reviewer, projectId: 'p', anchor, category: 'drafting', content: id, at: '2026-11-21T01:00:00Z' }),
  id,
});

describe('marker tool exclusivity', () => {
  it('Select ends marker placement', () => {
    s().armReviewTool('cloud');
    run('select.arrow');
    expect(s().reviewTool).toBeNull();
  });

  it('starting the Wall tool stands the marker tool down', () => {
    s().armReviewTool('cloud');
    run('draw.wall');
    expect(s().draw?.mode).toBe('wall');
    expect(s().reviewTool).toBeNull();
  });

  it('arming a marker from the panel stands the Wall tool down', () => {
    run('draw.wall');
    expect(s().draw).not.toBeNull();
    armReviewMarker('point');
    expect(s().draw).toBeNull();
    expect(s().reviewTool?.shape).toBe('point');
  });
});

describe('older ledger rows', () => {
  it('a single-id resolves string threads as a resolution', () => {
    const rows = [
      { id: 'c1', at: '2026-11-21T01:00:00Z', author: reviewer, projectId: 'p', anchor: { sheetId: 'sh1' }, kind: 'comment', content: 'door' },
      { id: 'c2', at: '2026-11-21T02:00:00Z', author: { name: 'claude', role: 'agent' }, projectId: 'p', anchor: {}, kind: 'comment', content: 'fixed', resolves: 'c1' },
    ].map((r) => normalizeCorrection(r)!);
    expect(rows[1].resolves).toEqual(['c1']);
    const t = correctionThreads(rows);
    expect(t).toHaveLength(1);
    expect(t[0].root.id).toBe('c1');
    expect(t[0].status).toBe('resolved');
  });
});

describe('Where filter', () => {
  it('a marker on a viewless plan shows under Views, not under Sheets', () => {
    const t = correctionThreads([correction('c1', { spaceId: 'A', mark: { shape: 'point', pts: [[1, 2]] } })]);
    expect(filterCorrectionThreads(t, { ...DEFAULT_CORRECTION_FILTER, where: 'view' })).toHaveLength(1);
    expect(filterCorrectionThreads(t, { ...DEFAULT_CORRECTION_FILTER, where: 'sheet' })).toHaveLength(0);
  });
});

describe('jump to a correction', () => {
  it('switches to the Space of a viewless plan marker', () => {
    const home = s().activeSpaceId;
    const other = s().addSpace('Other', '2d3d');
    s().switchSpace(home);
    expect(s().activeSpaceId).toBe(home);
    jumpToCorrection(correction('c1', { spaceId: other, mark: { shape: 'point', pts: [[1, 2]] } }));
    expect(s().activeSpaceId).toBe(other);
  });
});
