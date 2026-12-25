// @vitest-environment jsdom
/**
 * P1 trajectory log: commit() records one ActionEvent per model edit — but
 * ONLY once enabled (App.tsx startup / explicit test opt-in), so the rest of
 * the suite and un-instrumented sessions pay nothing. Covers the capture
 * gate, event contents (touched ids from the content diff, actor/project
 * config), the buffer cap, and the batched flush with its re-queue-on-failure
 * path.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@state/store';
import {
  _resetActionLogForTests,
  configureActionLog,
  droppedActionEvents,
  enableActionLog,
  flushActionEvents,
  pendingActionEvents,
  recordActionEvent,
} from '@state/actionLog';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  _resetActionLogForTests();
  vi.unstubAllGlobals();
});

const s = () => useStore.getState();

describe('capture gate', () => {
  it('records nothing while disabled (the default)', () => {
    s().addLayer('Quiet');
    expect(pendingActionEvents()).toEqual([]);
  });

  it('records one event per commit once enabled, with touched ids from the diff', () => {
    enableActionLog();
    s().addLayer('Loud');
    const events = pendingActionEvents();
    expect(events.length).toBe(1);
    const evt = events[0];
    expect(evt.label).toBe('unlabeled'); // addLayer has not adopted a label yet
    expect(evt.actor).toBe('anonymous');
    expect(evt.schema).toBe(s().model.version);
    expect(evt.touched.layers?.length).toBe(1);
    const [layerId] = evt.touched.layers!;
    expect(s().model.layers[layerId]?.name).toBe('Loud');
  });

  it('carries the configured actor and project id', () => {
    enableActionLog();
    configureActionLog({ actor: 'alex', projectId: 'repro-001' });
    s().addLayer('Attributed');
    const [evt] = pendingActionEvents();
    expect(evt.actor).toBe('alex');
    expect(evt.projectId).toBe('repro-001');
  });

  it('caps the buffer and counts drops instead of growing unbounded', () => {
    enableActionLog();
    for (let i = 0; i < 1005; i++) {
      recordActionEvent({ label: 'stress', spaceId: null, schema: 1, touched: {} });
    }
    expect(pendingActionEvents().length).toBe(1000);
    expect(droppedActionEvents()).toBe(5);
  });
});

describe('flush', () => {
  it('POSTs a batch with the project header and drains the buffer', async () => {
    enableActionLog();
    configureActionLog({ projectId: 'repro-001' });
    recordActionEvent({ label: 'a', spaceId: null, schema: 1, touched: {} });
    recordActionEvent({ label: 'b', spaceId: null, schema: 1, touched: {} });
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await flushActionEvents()).toBe(true);
    expect(pendingActionEvents()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/events');
    expect((init.headers as Record<string, string>)['X-Project-Id']).toBe('repro-001');
    const sent = JSON.parse(String(init.body)) as { label: string }[];
    expect(sent.map((e) => e.label)).toEqual(['a', 'b']);
  });

  it('re-queues the batch in order when the POST fails', async () => {
    enableActionLog();
    recordActionEvent({ label: 'a', spaceId: null, schema: 1, touched: {} });
    recordActionEvent({ label: 'b', spaceId: null, schema: 1, touched: {} });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );

    expect(await flushActionEvents()).toBe(false);
    expect(pendingActionEvents().map((e) => e.label)).toEqual(['a', 'b']);
  });

  it('is a no-op with an empty buffer', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await flushActionEvents()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
