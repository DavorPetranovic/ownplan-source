// @vitest-environment jsdom
/**
 * The trace is a view setting (v72, 2026-11-08): a view and a view
 * preset carry it, the working canvas applies it, Update view writes it back,
 * 2D drawings keep theirs in the session, older files move their per-Space
 * trace onto the canvas, deleting a drawing drops every trace of it, and
 * sheets never print it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  resolveViewSettings,
  sameTrace,
  sheetToSvg,
  traceWord,
  viewDrift,
  workingFromView,
  writeWorkingToView,
  type SceneModel,
  type Space,
  type SpaceTraceRef,
  type View,
} from '@core/index';
import { migrateTraceRefs } from '@core/persistence/serialize';
import { useStore, hostModel } from '@state/store';
import { activeTraceOf } from '@state/workingCopy';
import { changeLogEntries, currentChangeSeq } from '@state/changeLog';
import { withCommitEquivalence } from './helpers/commitEquivalence';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const T = (spaceId: string, enabled = true, color = '#e08a3c'): SpaceTraceRef => ({ spaceId, color, enabled });
const plan = (id: string, extra: Partial<View> = {}): View =>
  ({ id, name: id, kind: 'plan', levelId: Object.keys(emptyModel().levels)[0], scale: 100, ...extra }) as View;
const modelWith = (views: View[], presets: SceneModel['viewPresets'] = {}): SceneModel => {
  const m = emptyModel();
  for (const v of views) m.views[v.id] = v;
  m.viewPresets = presets;
  return m;
};

describe('resolving a view\'s trace', () => {
  it('a manual view shows its own; a 3D view never has one', () => {
    const m = modelWith([plan('a', { trace: T('d1') }), { ...plan('b', { trace: T('d1') }), kind: '3d' } as View]);
    expect(resolveViewSettings(m.views.a, m).trace).toEqual(T('d1'));
    expect(resolveViewSettings(m.views.b, m).trace).toBeNull();
  });

  it('a preset that sets a trace wins; one that leaves it keeps each view\'s own', () => {
    const m = modelWith(
      [
        plan('on', { settingsMode: 'preset', viewPresetId: 'p1', trace: T('mine') }),
        plan('left', { settingsMode: 'preset', viewPresetId: 'p2', trace: T('mine') }),
      ],
      { p1: { id: 'p1', name: 'Sets', settings: { trace: T('d2', false) } }, p2: { id: 'p2', name: 'Leaves', settings: {} } },
    );
    expect(resolveViewSettings(m.views.on, m).trace).toEqual(T('d2', false));
    expect(resolveViewSettings(m.views.left, m).trace).toEqual(T('mine'));
  });
});

describe('drift and Update view', () => {
  it('a different working trace is a change; two traces both off are the same', () => {
    const m = modelWith([plan('a', { trace: T('d1') })]);
    const w = { ...workingFromView(m.views.a, m), trace: T('d2') };
    expect(viewDrift(w, m.views.a, m, { d1: 'Survey', d2: 'Aerial' }).find((d) => d.field === 'trace')).toEqual({
      field: 'trace',
      was: 'Survey',
      now: 'Aerial',
    });
    expect(sameTrace(T('x', false), null)).toBe(true);
    expect(viewDrift(workingFromView(m.views.a, m), m.views.a, m)).toEqual([]);
  });

  it('words: a switched-off trace reads as off, a colour-only change says which colour', () => {
    const names = { d1: 'Survey' };
    expect(traceWord(T('d1', false), names)).toBe('Survey, off');
    expect(traceWord({ spaceId: '', color: '#000', enabled: false }, names)).toBe('Off');
    expect(traceWord(T('gone'), names)).toBe('None');
    const m = modelWith([plan('a', { trace: T('d1', true, '#111111') })]);
    const w = { ...workingFromView(m.views.a, m), trace: T('d1', true, '#222222') };
    const d = viewDrift(w, m.views.a, m, names).find((x) => x.field === 'trace')!;
    expect([d.was, d.now]).toEqual(['Survey, #111111', 'Survey, #222222']);
  });

  it('Update view writes the trace into a manual view, and clears it', () => {
    const m = modelWith([plan('a')]);
    writeWorkingToView(m, 'a', { ...workingFromView(m.views.a, m), trace: T('d1') }, 'view');
    expect(m.views.a.trace).toEqual(T('d1'));
    writeWorkingToView(m, 'a', { ...workingFromView(m.views.a, m), trace: null }, 'view');
    expect(m.views.a.trace).toBeUndefined();
  });

  it('Update preset writes into a preset that sets the trace, and into the view when the preset leaves it', () => {
    const m = modelWith(
      [
        plan('a', { settingsMode: 'preset', viewPresetId: 'p1' }),
        plan('b', { settingsMode: 'preset', viewPresetId: 'p2' }),
      ],
      { p1: { id: 'p1', name: 'Sets', settings: { trace: T('d1') } }, p2: { id: 'p2', name: 'Leaves', settings: {} } },
    );
    writeWorkingToView(m, 'a', { ...workingFromView(m.views.a, m), trace: T('d2') }, 'preset');
    expect(m.viewPresets.p1.settings.trace).toEqual(T('d2'));
    writeWorkingToView(m, 'a', { ...workingFromView(m.views.a, m), trace: null }, 'preset');
    expect(m.viewPresets.p1.settings.trace).toEqual(T('d2', false));
    writeWorkingToView(m, 'b', { ...workingFromView(m.views.b, m), trace: T('d3') }, 'preset');
    expect(m.viewPresets.p2.settings.trace).toBeUndefined();
    expect(m.views.b.trace).toEqual(T('d3'));
  });
});

describe('older files', () => {
  const spaces = (): Record<string, Space> => ({
    host: { id: 'host', name: 'Model', kind: '2d3d', traceRef: T('d1') } as Space,
    d1: { id: 'd1', name: 'Survey', kind: '2d', traceRef: T('host') } as Space,
    d2: { id: 'd2', name: 'Bad', kind: '2d', traceRef: T('gone') } as Space,
  });

  it('move each Space\'s trace onto its canvas and drop the legacy field', () => {
    const sp = spaces();
    const session = migrateTraceRefs(sp, ['host', 'd1', 'd2'], 'host', undefined);
    expect(session?.trace).toEqual(T('d1'));
    expect(session?.itemTraces).toEqual({ d1: T('host') });
    expect(Object.values(sp).some((x) => x.traceRef)).toBe(false);
  });

  it('give every 2D view of the model the trace it showed, so opening one keeps it', () => {
    const sp = spaces();
    const host = modelWith([plan('a'), plan('own', { trace: T('d9') }), { ...plan('axo'), kind: '3d' } as View]);
    migrateTraceRefs(sp, ['host', 'd1', 'd2'], 'host', undefined, { host });
    expect(host.views.a.trace).toEqual(T('d1'));
    expect(host.views.own.trace).toEqual(T('d9'));
    expect(host.views.axo.trace).toBeUndefined();
  });

  it('keep what the session already holds, and run once', () => {
    const sp = spaces();
    const session = migrateTraceRefs(sp, ['host', 'd1', 'd2'], 'host', { trace: null });
    expect(session?.trace).toBeNull();
    expect(migrateTraceRefs(sp, ['host', 'd1', 'd2'], 'host', session)).toBe(session);
  });
});

describe('the canvas in the app', () => {
  const setup = () => {
    const hostId = s().activeSpaceId;
    const d = s().addSpace('Survey', '2d'); // opens the drawing
    s().switchSpace(hostId);
    return { hostId, d };
  };

  it('opening a 2D view applies its trace; a 3D view leaves it; a plain storey keeps it', () => {
    const { d } = setup();
    const a = s().addView('plan', 'A');
    s().setViewTrace(a, T(d));
    s().setActiveView(a);
    expect(activeTraceOf(s())).toEqual(T(d));
    const v3 = s().addView('3d', 'Axo');
    s().setActiveView(v3);
    expect(s().workingTrace).toEqual(T(d));
    s().setActiveLevel(Object.keys(s().model.levels)[0]);
    expect(s().workingTrace).toEqual(T(d));
  });

  it('refuses a view trace of the model itself or of a missing drawing', () => {
    const { hostId } = setup();
    const a = s().addView('plan', 'A');
    s().setViewTrace(a, T(hostId));
    s().setViewTrace(a, T('nope'));
    expect(hostModel(s()).views[a].trace).toBeUndefined();
  });

  it('a drawing keeps its own trace across leaving it and a save and reload', () => {
    const { hostId, d } = setup();
    s().switchSpace(d);
    s().setTraceRefSpace(hostId);
    s().switchSpace(hostId);
    expect(s().itemTraces[d]).toEqual(T(hostId));
    const saved = s().exportJson();
    s().loadJson(saved);
    s().switchSpace(d);
    expect(activeTraceOf(s())).toEqual(T(hostId));
  });

  it('deleting a drawing drops every trace of it', () => {
    const { d } = setup();
    const a = s().addView('plan', 'A');
    s().setViewTrace(a, T(d));
    s().setTraceRefSpace(d);
    s().deleteSpace(d);
    expect(s().workingTrace).toBeNull();
    expect(hostModel(s()).views[a].trace).toBeUndefined();
  });

  it('Save view records the trace on screen, so the new view shows no change', () => {
    const { d } = setup();
    s().setTraceRefSpace(d);
    const id = s().saveCurrentView(null);
    expect(hostModel(s()).views[id].trace).toEqual(T(d));
    expect(viewDrift({ ...workingFromView(hostModel(s()).views[id], hostModel(s())), trace: s().workingTrace }, hostModel(s()).views[id], hostModel(s()))).toEqual([]);
  });

  it('deleting a drawing adds no undo step, and a preset that set its trace keeps control as Off', () => {
    const { d } = setup();
    const a = s().addView('plan', 'A');
    s().setViewTrace(a, T(d));
    s().addViewPreset?.('P');
    const pid = Object.keys(hostModel(s()).viewPresets)[0];
    s().updateViewPreset(pid, { settings: { trace: T(d) } });
    const steps = s().history.past.length;
    s().deleteSpace(d);
    expect(s().history.past.length).toBe(steps);
    expect(hostModel(s()).viewPresets[pid].settings.trace).toEqual({ spaceId: '', color: '#e08a3c', enabled: false });
  });

  it('stage 4: the trace cleanup is a history-less commit: precise ChangeSet, undo list and warnings kept, checked against the reference', () => {
    const { d } = setup();
    const a = s().addView('plan', 'A');
    s().setViewTrace(a, T(d));
    const before = s().model;
    const history = s().history;
    const seq = currentChangeSeq();
    const r = withCommitEquivalence(() => s().deleteSpace(d));
    expect(r.mismatches).toEqual([]);
    expect(r.commits).toBe(1);
    expect(s().history).toBe(history);
    expect(s().model.views[a].trace).toBeUndefined();
    // Only the view changed: the other tables are the model's own objects.
    const entries = changeLogEntries().filter((e) => e.seq > seq);
    expect(entries).toHaveLength(1);
    expect(entries[0].changes.opaque).toBe(false);
    expect([...entries[0].changes.tables.keys()]).toEqual(['views']);
    expect(s().model.walls).toBe(before.walls);
  });

  it('an Off trace with no drawing cannot be switched on', () => {
    useStore.setState({ workingTrace: { spaceId: '', color: '#e08a3c', enabled: false } });
    s().setTraceRefEnabled(true);
    expect(s().workingTrace?.enabled).toBe(false);
  });

  it('an older file saved with a drawing open keeps its trace', () => {
    const { hostId, d } = setup();
    const file = JSON.parse(s().exportJson());
    file.version = 71;
    file.activeSpaceId = d;
    file.spaces[hostId].traceRef = T(d);
    delete file.session;
    s().loadJson(JSON.stringify(file));
    expect(activeTraceOf(s())).toEqual(T(d));
  });

  it('a trace to a Space the file no longer has is swept on load', () => {
    const { hostId } = setup();
    const file = JSON.parse(s().exportJson());
    const a = Object.keys(file.models[hostId].views)[0] ?? 'v1';
    file.models[hostId].views[a] = { ...(file.models[hostId].views[a] ?? plan(a)), id: a, kind: 'plan', trace: T('gone') };
    s().loadJson(JSON.stringify(file));
    expect(hostModel(s()).views[a]?.trace).toBeUndefined();
  });

  it('a sheet never prints the trace', () => {
    const { d } = setup();
    const a = s().addView('plan', 'A');
    const sheet = s().addSheet('A3', 'S');
    s().addDrawing(sheet, a);
    const before = sheetToSvg(hostModel(s()), sheet);
    s().setViewTrace(a, T(d));
    expect(sheetToSvg(hostModel(s()), sheet)).toBe(before);
  });
});
