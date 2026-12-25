// @vitest-environment jsdom
/**
 * Browser-test round 26, review pass:
 * 1. A publish run ended with Stop says it stopped (the button reads Stop,
 *    so the message under it uses the same word).
 * 2. The plain 2D drawing line in Place view states what it does.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyModel, newIssueDocument, type IssueRunInput, type SceneModel } from '../src/core/index';
import { useStore } from '@state/store';
import { renderIssue } from '@state/issuePublish';
import { PLACE_ON_ITS_OWN_TITLE } from '@ui/navigator/placeMenu';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  vi.unstubAllGlobals();
});

const host = (): SceneModel => {
  const m = emptyModel();
  m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA-' };
  m.sheets.s1 = { id: 's1', name: 'Site plan', number: 'DA-101', size: 'A3', viewports: {}, groupId: 'da' };
  m.sheets.s2 = { id: 's2', name: 'Ground floor plan', number: 'DA-201', size: 'A3', viewports: {}, groupId: 'da' };
  m.sheetOrder = ['s1', 's2'];
  m.issueSets.set = { id: 'set', name: 'DA', documents: [newIssueDocument('d1', 'Architectural', [{ kind: 'group', groupId: 'da' }])] };
  return m;
};

const runInput = (): IssueRunInput => ({
  purpose: 'DA lodgement',
  date: '2026-11-01',
  revision: 'A',
  revised: new Set(['s1', 's2']),
  current: {},
});

describe('1. a stopped publish run', () => {
  it('reports Stopped, matching the Stop button', async () => {
    useStore.setState({ model: host(), history: { past: [], future: [] } });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true, version: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const r = await renderIssue('set', runInput(), { onProgress: () => {}, cancelled: () => true });
    expect(r).toMatchObject({ ok: false, cancelled: true });
    expect(!r.ok && r.error).toBe('Stopped: nothing was recorded.');
  });
});

describe('2. Place view tooltip', () => {
  it('states where the drawing goes', () => {
    expect(PLACE_ON_ITS_OWN_TITLE).toBe('Placed as a drawing of its own, where you click');
    expect(PLACE_ON_ITS_OWN_TITLE).not.toMatch(/\bnot\b/);
  });
});
