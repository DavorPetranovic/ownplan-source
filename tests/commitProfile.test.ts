// @vitest-environment jsdom
/**
 * Commit phase profiler (incremental scale, stage 0 baseline; src/state/commitProfile.ts).
 *
 * - With no profiler installed there is no profile to report to (and asking reads no clock), and a
 *   commit made then never shows up in a later session.
 * - Installed, it records one entry per commit with the pipeline's phases in order; a no-op
 *   stops after shareUnchanged and reports `unchanged`, a real edit runs to `set`.
 * - Measuring never changes what a commit computes: the same edits with and without the
 *   profiler give data-equal models.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore, sameModelData } from '@state/store';
import { serializeModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import {
  COMMIT_PHASES,
  activeCommitProfile,
  commitProfileRecords,
  startCommitProfile,
  stopCommitProfile,
} from '@state/commitProfile';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  stopCommitProfile();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const medium = serializeModel(generateStressProject('medium', 1));

/** A plain parameter, a wall and a group Width variable of the loaded medium project. */
const targets = () => {
  const m = s().model;
  const pid = Object.keys(m.parameters).find((id) => !m.parameters[id].expr)!;
  const wallId = Object.keys(m.walls)[0];
  const gid = Object.keys(m.groups).find((id) => Object.values(m.groups[id].variables ?? {}).some((v) => v.name === 'Width' && !v.expr))!;
  const vid = Object.values(m.groups[gid].variables!).find((v) => v.name === 'Width')!.id;
  return { pid, wallId, gid, vid };
};

const edits = () => {
  const { pid, wallId, gid, vid } = targets();
  s().setParameterValue(pid, s().model.parameters[pid].value + 10);
  s().startSelectionMove({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] } as never);
  s().setMoveBase([0, 0]);
  s().setMoveDelta('x', 500);
  s().commitMove();
  s().setVariableValue({ kind: 'group', id: gid } as never, vid, s().model.groups[gid].variables![vid].value + 20);
};

describe('commit profiler', () => {
  it('has no profile to report to when none is installed, and asking reads no clock', () => {
    const now = vi.spyOn(performance, 'now');
    try {
      expect(activeCommitProfile()).toBeNull();
      expect(now).not.toHaveBeenCalled();
      startCommitProfile();
      expect(activeCommitProfile()).not.toBeNull();
      stopCommitProfile();
      expect(activeCommitProfile()).toBeNull();
    } finally {
      now.mockRestore();
    }
  });

  it('never records a commit made while no profiler is installed', () => {
    s().loadJson(medium);
    const { pid } = targets();
    const v = () => s().model.parameters[pid].value;

    startCommitProfile({ keepModels: true });
    s().setParameterValue(pid, v() + 10); // A: profiled
    expect(stopCommitProfile()).toHaveLength(1);

    s().setParameterValue(pid, v() + 10); // B: nobody measures
    const afterB = s().model;
    startCommitProfile({ keepModels: true });
    expect(commitProfileRecords()).toEqual([]);
    s().setParameterValue(pid, v() + 10); // C: profiled
    const recs = stopCommitProfile();

    // Only C: B left no record behind for the next session to pick up.
    expect(recs).toHaveLength(1);
    expect(recs[0].before).toBe(afterB);
    expect(recs[0].after).toBe(s().model);
  });

  it('records the phases of a no-op and of a real edit, in pipeline order', () => {
    s().loadJson(medium);
    const { pid } = targets();
    const before = s().model;
    startCommitProfile({ keepModels: true });
    s().setParameterValue(pid, s().model.parameters[pid].value); // same value: a no-op
    s().setParameterValue(pid, s().model.parameters[pid].value + 10);
    const [noop, edit] = stopCommitProfile();

    expect(noop.unchanged).toBe(true);
    expect(noop.refused).toBe(false);
    expect(noop.before).toBe(before);
    expect(noop.after).toBe(before);
    const noopPhases = Object.keys(noop.phases);
    expect(noopPhases).toEqual(COMMIT_PHASES.slice(0, COMMIT_PHASES.indexOf('shareUnchanged') + 1));

    expect(edit.unchanged).toBe(false);
    expect(edit.after).toBe(s().model);
    expect(Object.keys(edit.phases)).toEqual(COMMIT_PHASES.slice(0, COMMIT_PHASES.indexOf('set') + 1));
    const sum = Object.values(edit.phases).reduce((a, x) => a + (x ?? 0), 0);
    expect(edit.totalMs).toBeGreaterThanOrEqual(sum - 1e-6);
  });

  it('drops the models unless asked to keep them', () => {
    s().loadJson(medium);
    const { pid } = targets();
    startCommitProfile();
    s().setParameterValue(pid, s().model.parameters[pid].value + 10);
    const [rec] = stopCommitProfile();
    expect(rec.before).toBeNull();
    expect(rec.after).toBeNull();
  });

  it('does not change what a commit computes', () => {
    s().loadJson(medium);
    edits();
    const plain = s().model;
    const plainPast = s().history.past.length;

    s().loadJson(medium);
    startCommitProfile();
    edits();
    const recs = stopCommitProfile();

    expect(recs.length).toBe(3);
    expect(s().history.past.length).toBe(plainPast);
    expect(sameModelData(s().model, plain)).toBe(true);
  });
});
