// @vitest-environment jsdom
/**
 * Slider coalescing and live preview (incremental scale, stage 11).
 *
 * Guards named by the roadmap:
 * - a 60-tick drag is one undo step and runs the pipeline at most once per
 *   frame (the end reuses the last frame's run when it already ran the newest
 *   value);
 * - undo and redo round-trip the drag (undo hands back the base model object);
 * - a preview never reaches save (exportJson, the unsaved-changes check).
 *
 * Oracle: every committed gesture equals one ordinary commit of its final
 * value from the same base (model data and link warnings), and every preview
 * frame equals that commit for the frame's value. The change log entries the
 * frames write equal the identity diff of their step.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hosted } from './helpers/hostedOpening';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { committedModel, gesturePreviewActive, sameModelData, useStore } from '@state/store';
import { endGesture, gestureStats, inGesture, resetGestureStats, setGestureClock, setPreviewScheduler, COALESCE_WINDOW_MS } from '@state/gesture';
import { hasUnsavedChanges, markClean } from '@state/projects';
import { _resetChangeLogForTests, subscribeChanges, type ChangeLogEntry } from '@state/changeLog';
import { identityChangeSet, type ChangeSet } from '@core/changeSet';
import { serializeModel, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { FillsWindow } from '@ui/panels/FillsWindow';
import { catalogSource } from '@state/slices/openingCatalog/slice';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const medium = serializeModel(generateStressProject('medium', 1));

/** A frame scheduler driven by the test: `frame()` runs what is queued. */
let queued: (() => void)[] = [];
const frame = () => {
  const run = queued;
  queued = [];
  for (const f of run) f();
};
let clockNow = 0;

beforeEach(() => {
  _resetChangeLogForTests();
  resetGestureStats();
  queued = [];
  setPreviewScheduler((run) => {
    queued.push(run);
    return () => {
      queued = queued.filter((f) => f !== run);
    };
  });
  clockNow = 0;
  setGestureClock(() => clockNow);
});
afterEach(() => {
  cleanup();
  endGesture(null, { cancel: true, close: true });
  setPreviewScheduler(null);
  setGestureClock(null);
  useStore.setState(INITIAL_STATE, true);
});

const plainParameter = (m: SceneModel) => Object.values(m.parameters).filter((p) => !p.expr).sort((a, b) => a.id.localeCompare(b.id))[0];

const asSorted = (c: ChangeSet) => ({ tables: Object.fromEntries([...c.tables].filter(([, v]) => v.size > 0).map(([t, v]) => [t, [...v].sort()]).sort()), top: [...c.top].sort() });

/** One ordinary commit of `act` from `base` (store reset to it), returning the model and warnings; the store is put back. */
const referenceCommit = (base: SceneModel, act: () => void): { model: SceneModel; warnings: unknown } => {
  const saved = useStore.getState();
  useStore.setState({ model: base, history: { past: [], future: [] } });
  act();
  const out = { model: s().model, warnings: s().linkWarnings };
  useStore.setState(saved, true);
  return out;
};

describe('a 60-tick drag', () => {
  it('is one undo step, one pipeline per frame at most, and equals one commit of the final value', () => {
    s().loadJson(medium);
    const base = s().model;
    const past0 = s().history.past.length;
    const p = plainParameter(base);
    const log: ChangeLogEntry[] = [];
    const prevModels: SceneModel[] = [];
    const unsub = subscribeChanges((e) => log.push(e));
    const unsubModel = useStore.subscribe((st, prev) => {
      if (st.model !== prev.model) prevModels.push(prev.model, st.model);
    });
    let frames = 0;
    let maxPerFrame = 0;
    const shownFrames: { model: SceneModel; value: number }[] = [];
    for (let i = 1; i <= 60; i++) {
      act(() => inGesture('param-drag', () => s().setParameterValue(p.id, p.value + i * 5)));
      // Ticks arrive faster than frames: one frame every 4 ticks.
      if (i % 4 === 0) {
        const before = gestureStats.previewPipelines;
        frame();
        frames++;
        maxPerFrame = Math.max(maxPerFrame, gestureStats.previewPipelines - before);
        shownFrames.push({ model: s().model, value: p.value + i * 5 });
        expect(s().history.past.length).toBe(past0);
        expect(gesturePreviewActive()).toBe(true);
      }
    }
    expect(gestureStats.ticks).toBe(60);
    expect(maxPerFrame).toBe(1);
    expect(gestureStats.previewPipelines).toBe(frames);
    const shown = s().model;
    act(() => endGesture('param-drag', { close: true }));
    // The last tick (60) had its frame: the end reused that run, no extra pipeline.
    expect(gestureStats.endReused).toBe(1);
    expect(gestureStats.endPipelines).toBe(0);
    expect(s().history.past.length).toBe(past0 + 1);
    expect(s().history.past[s().history.past.length - 1]).toBe(base);
    // Releasing changes nothing the views see: the preview's records keep their identity.
    expect(s().model).toBe(shown);
    unsub();
    unsubModel();
    const ref = referenceCommit(base, () => s().setParameterValue(p.id, p.value + 300));
    expect(sameModelData(s().model, ref.model)).toBe(true);
    expect(s().linkWarnings).toEqual(ref.warnings);
    // The change log: every frame logged once, each entry the exact identity diff of its step.
    expect(log.length).toBe(prevModels.length / 2);
    log.forEach((e, k) => expect(asSorted(e.changes)).toEqual(asSorted(identityChangeSet(prevModels[2 * k], prevModels[2 * k + 1]))));
    expect(log.every((e) => !e.changes.opaque)).toBe(true);
    // Each frame showed exactly the commit of its newest value from the base.
    expect(shownFrames.length).toBe(15);
    for (const f of shownFrames) {
      const r = referenceCommit(base, () => s().setParameterValue(p.id, f.value));
      expect(sameModelData(f.model, r.model)).toBe(true);
    }
  });

  it('runs one pipeline at the end when the newest value had no frame yet', () => {
    s().loadJson(medium);
    const base = s().model;
    const p = plainParameter(base);
    for (let i = 1; i <= 60; i++) {
      inGesture('param-drag', () => s().setParameterValue(p.id, p.value + i));
      if (i % 7 === 0) frame();
    }
    endGesture('param-drag');
    expect(queued.length).toBe(0); // the pending frame was cancelled
    expect(gestureStats.previewPipelines).toBe(8);
    expect(gestureStats.endPipelines).toBe(1);
    expect(s().history.past.length).toBe(1);
    const ref = referenceCommit(base, () => s().setParameterValue(p.id, p.value + 60));
    expect(sameModelData(s().model, ref.model)).toBe(true);
  });

  it('round-trips through undo and redo', () => {
    s().loadJson(medium);
    const base = s().model;
    const p = plainParameter(base);
    for (let i = 1; i <= 60; i++) {
      inGesture('param-drag', () => s().setParameterValue(p.id, p.value + i * 3));
      if (i % 3 === 0) frame();
    }
    endGesture('param-drag', { close: true });
    const after = s().model;
    s().undo();
    expect(s().model).toBe(base);
    expect(s().history.future[0]).toBe(after);
    s().redo();
    expect(s().model).toBe(after);
    expect(s().model.parameters[p.id].value).toBe(p.value + 180);
    s().undo();
    expect(s().model).toBe(base);
  });

  it('that ends where it started leaves no undo step', () => {
    s().loadJson(medium);
    const base = s().model;
    const p = plainParameter(base);
    inGesture('param-drag', () => s().setParameterValue(p.id, p.value + 40));
    frame();
    expect(s().model).not.toBe(base);
    inGesture('param-drag', () => s().setParameterValue(p.id, p.value));
    frame();
    expect(s().model).toBe(base);
    endGesture('param-drag');
    expect(s().model).toBe(base);
    expect(s().history.past.length).toBe(0);
  });
});

describe('early cutoff between frames', () => {
  it('a record equal to what the last frame showed keeps its identity', () => {
    s().loadJson(medium);
    const base = s().model;
    const [a, b] = Object.values(base.parameters).filter((x) => !x.expr);
    const seen: SceneModel[] = [];
    for (let i = 1; i <= 4; i++) {
      // Every tick sets b to the same new value and moves a.
      inGesture('two', () => {
        s().setParameterValue(a.id, a.value + i);
        s().setParameterValue(b.id, b.value + 100);
      });
      frame();
      seen.push(s().model);
    }
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].parameters[b.id]).toBe(seen[0].parameters[b.id]);
      expect(seen[i].parameters[a.id]).not.toBe(seen[i - 1].parameters[a.id]);
    }
    endGesture('two');
    expect(s().model.parameters[b.id]).toBe(seen[0].parameters[b.id]);
  });
});

describe('a preview never reaches save', () => {
  it('exportJson and the unsaved-changes check read the base while a preview is shown', () => {
    s().loadJson(medium);
    const base = s().model;
    const p = plainParameter(base);
    const saved = s().exportJson();
    markClean();
    inGesture('param-drag', () => s().setParameterValue(p.id, p.value + 25));
    frame();
    expect(s().model).not.toBe(base);
    expect(committedModel(s())).toBe(base);
    expect(s().exportJson()).toBe(saved);
    expect(hasUnsavedChanges()).toBe(false);
    endGesture('param-drag');
    expect(committedModel(s())).toBe(s().model);
    expect(s().exportJson()).not.toBe(saved);
    expect(JSON.parse(s().exportJson()).models[s().activeSpaceId].parameters[p.id].value).toBe(p.value + 25);
    expect(hasUnsavedChanges()).toBe(true);
  });
});

describe('other actions during a preview', () => {
  it('undo cancels the preview and nothing more', () => {
    s().loadJson(medium);
    const p = plainParameter(s().model);
    s().setParameterValue(p.id, p.value + 1); // an earlier step
    const base = s().model;
    const history = s().history;
    inGesture('param-drag', () => s().setParameterValue(p.id, p.value + 50));
    frame();
    s().undo();
    expect(s().model).toBe(base);
    expect(s().history).toBe(history);
    expect(gestureStats.cancels).toBe(1);
    expect(gesturePreviewActive()).toBe(false);
    s().undo(); // now the earlier step
    expect(s().model.parameters[p.id].value).toBe(p.value);
  });

  it('another commit lands the preview first, as its own step', () => {
    s().loadJson(medium);
    const ps = Object.values(s().model.parameters).filter((x) => !x.expr);
    const [a, b] = ps;
    inGesture('param-drag', () => s().setParameterValue(a.id, a.value + 50));
    s().setParameterValue(b.id, b.value + 7); // no frame ran yet
    expect(s().history.past.length).toBe(2);
    expect(s().model.parameters[a.id].value).toBe(a.value + 50);
    expect(s().model.parameters[b.id].value).toBe(b.value + 7);
    expect(queued.length).toBe(0);
    s().undo();
    expect(s().model.parameters[a.id].value).toBe(a.value + 50);
    expect(s().model.parameters[b.id].value).toBe(b.value);
  });

  it('a load during a preview drops it; a late frame changes nothing', () => {
    s().loadJson(medium);
    const p = plainParameter(s().model);
    inGesture('param-drag', () => s().setParameterValue(p.id, p.value + 50));
    s().loadJson(medium);
    const loaded = s().model;
    frame();
    expect(s().model).toBe(loaded);
    endGesture('param-drag');
    expect(s().model).toBe(loaded);
    expect(s().history.past.length).toBe(0);
  });

  it('a Space switch lands the preview first, in the Space it belongs to', () => {
    s().loadJson(medium);
    const host = s().activeSpaceId;
    const p = plainParameter(s().model);
    const other = s().addSpace('Other', '2d3d');
    s().switchSpace(host);
    const past0 = s().history.past.length;
    inGesture('param-drag', () => s().setParameterValue(p.id, p.value + 50));
    frame();
    s().switchSpace(other);
    expect(gesturePreviewActive()).toBe(false);
    s().switchSpace(host);
    expect(s().model.parameters[p.id].value).toBe(p.value + 50);
    expect(s().history.past.length).toBe(past0 + 1);
    s().undo();
    expect(s().model.parameters[p.id].value).toBe(p.value);
  });

  it('a gesture with another key ends the first one', () => {
    s().loadJson(medium);
    const [a, b] = Object.values(s().model.parameters).filter((x) => !x.expr);
    inGesture('drag-a', () => s().setParameterValue(a.id, a.value + 5));
    frame();
    inGesture('drag-b', () => s().setParameterValue(b.id, b.value + 5));
    frame();
    endGesture(null);
    expect(s().history.past.length).toBe(2);
    expect(s().model.parameters[a.id].value).toBe(a.value + 5);
    expect(s().model.parameters[b.id].value).toBe(b.value + 5);
  });

  it('commits in one tick compose into one transform', () => {
    s().loadJson(medium);
    const base = s().model;
    const [a, b] = Object.values(base.parameters).filter((x) => !x.expr);
    inGesture('two', () => {
      s().setParameterValue(a.id, a.value + 11);
      s().setParameterValue(b.id, b.value + 12);
    });
    frame();
    expect(s().model.parameters[a.id].value).toBe(a.value + 11);
    expect(s().model.parameters[b.id].value).toBe(b.value + 12);
    endGesture('two');
    expect(s().history.past.length).toBe(1);
    expect(s().history.past[0]).toBe(base);
  });
});

describe('a refused value', () => {
  it('keeps the last accepted frame on screen and commits it at the end', () => {
    s().loadJson(medium);
    const base = s().model;
    const o = hosted(Object.values(base.openings ?? {})[0]);
    expect(o).toBeTruthy();
    // Tick 1 is accepted (a rename); tick 2 bends the segment that holds an
    // opening, which the reprojection refuses (commitEquivalence uses the same edit).
    inGesture('g', () => s().renameWall(o.wallId, 'Gesture'));
    frame();
    const accepted = s().model;
    expect(accepted).not.toBe(base);
    expect(accepted.walls[o.wallId].name).toBe('Gesture');
    inGesture('g', () => s().setWallSegmentSweep(o.wallId, o.segIndex, 0.4));
    frame();
    // The refused frame keeps the accepted one on screen, with the notice.
    expect(s().model).toBe(accepted);
    expect(s().notice).toBeTruthy();
    endGesture('g');
    // The end commit is refused too, so the last accepted value lands as the step.
    const result = s().model;
    expect(s().history.past.length).toBe(1);
    expect(s().history.past[0]).toBe(base);
    expect(result.walls[o.wallId].name).toBe('Gesture');
    const bend = referenceCommit(base, () => s().setWallSegmentSweep(o.wallId, o.segIndex, 0.4));
    expect(bend.model).toBe(base); // the ordinary commit refuses the bend
    const ref = referenceCommit(base, () => s().renameWall(o.wallId, 'Gesture'));
    expect(sameModelData(result, ref.model)).toBe(true);
  });

  it('with no accepted value, the base comes back and no step is made', () => {
    s().loadJson(medium);
    const base = s().model;
    const o = hosted(Object.values(base.openings ?? {})[0]);
    inGesture('g', () => s().setWallSegmentSweep(o.wallId, o.segIndex, 0.4));
    frame();
    expect(s().model).toBe(base);
    endGesture('g');
    expect(s().model).toBe(base);
    expect(s().history.past.length).toBe(0);
  });
});

describe('coalesceKey', () => {
  it('merges commits with the same key into one step, within the window', () => {
    s().loadJson(medium);
    const base = s().model;
    const p = plainParameter(base);
    for (let i = 1; i <= 5; i++) {
      clockNow += 200;
      inGesture('kbd', () => s().setParameterValue(p.id, p.value + i));
      endGesture('kbd'); // a keyboard step: ends the preview, coalescing stays open
    }
    expect(s().history.past.length).toBe(1);
    expect(s().history.past[0]).toBe(base);
    expect(gestureStats.coalesced).toBe(4);
    expect(s().model.parameters[p.id].value).toBe(p.value + 5);
    // Past the window: a new step.
    clockNow += COALESCE_WINDOW_MS + 1;
    inGesture('kbd', () => s().setParameterValue(p.id, p.value + 6));
    endGesture('kbd');
    expect(s().history.past.length).toBe(2);
    // Closed (blur): a new step.
    endGesture('kbd', { close: true });
    clockNow += 10;
    inGesture('kbd', () => s().setParameterValue(p.id, p.value + 7));
    endGesture('kbd');
    expect(s().history.past.length).toBe(3);
    // Another commit in between breaks the merge.
    const q = Object.values(s().model.parameters).filter((x) => !x.expr && x.id !== p.id)[0];
    clockNow += 10;
    s().setParameterValue(q.id, q.value + 1);
    clockNow += 10;
    inGesture('kbd', () => s().setParameterValue(p.id, p.value + 8));
    endGesture('kbd');
    expect(s().history.past.length).toBe(5);
    // Undo walks the steps back to the base.
    for (let i = 0; i < 5; i++) s().undo();
    expect(s().model).toBe(base);
  });

  it('a merged step that lands back where it started is dropped', () => {
    s().loadJson(medium);
    const base = s().model;
    const p = plainParameter(base);
    inGesture('kbd', () => s().setParameterValue(p.id, p.value + 1));
    endGesture('kbd');
    clockNow += 100;
    inGesture('kbd', () => s().setParameterValue(p.id, p.value));
    endGesture('kbd');
    expect(s().model).toBe(base);
    expect(s().history.past.length).toBe(0);
  });

  it('a different key or an undo starts a new step', () => {
    s().loadJson(medium);
    const p = plainParameter(s().model);
    inGesture('k1', () => s().setParameterValue(p.id, p.value + 1));
    endGesture('k1');
    inGesture('k2', () => s().setParameterValue(p.id, p.value + 2));
    endGesture('k2');
    expect(s().history.past.length).toBe(2);
    s().undo();
    inGesture('k1', () => s().setParameterValue(p.id, p.value + 3));
    endGesture('k1');
    expect(s().history.past.length).toBe(2);
    expect(s().history.future.length).toBe(0);
  });
});

describe('the Fills window blend slider', () => {
  it('a 60-tick drag previews live and commits one step on release', () => {
    s().loadJson(medium);
    const fill = Object.values(s().model.fills)[0];
    s().updateFill(fill.id, { pattern: 'percentBlend', blendPercent: 0 });
    const base = s().model;
    const past0 = s().history.past.length;
    const { container } = render(<FillsWindow onClose={() => {}} />);
    const range = container.querySelector('input[type="range"]') as HTMLInputElement;
    expect(range).toBeTruthy();
    fireEvent.pointerDown(range);
    for (let i = 1; i <= 60; i++) {
      const v = (i * 5) % 105;
      fireEvent.input(range, { target: { value: String(v) } });
      // The control shows the dragged value at once.
      expect(range.value).toBe(String(Math.min(100, v)));
      if (i % 2 === 0) act(() => frame());
    }
    expect(s().history.past.length).toBe(past0);
    expect(committedModel(s())).toBe(base);
    const last = (60 * 5) % 105;
    expect(s().model.fills[fill.id].blendPercent).toBe(last);
    act(() => {
      fireEvent.pointerUp(range);
    });
    expect(s().history.past.length).toBe(past0 + 1);
    expect(s().model.fills[fill.id].blendPercent).toBe(last);
    expect(gestureStats.previewPipelines).toBe(30);
    expect(gestureStats.endPipelines + gestureStats.endReused).toBe(1);
    act(() => s().undo());
    expect(s().model).toBe(base);
  });
});


describe('a Space-creating action during a preview (stage 11 review)', () => {
  // Each one parks or steps the model outside commit, so it lands the preview
  // first, as switchSpace does: the dragged value is its own undo step in the
  // Space it belongs to, never a parked preview with no step under it.
  const cases: [string, (host: string) => void][] = [
    ['addSpace', () => void s().addSpace('X', '2d')],
    ['addItem', () => void s().addItem('drawing-2d')],
    ['addMasterSpace', () => void s().addMasterSpace()],
    ['addObjectSpace', () => void s().addObjectSpace()],
    ['addRevolveSpace', () => void s().addRevolveSpace()],
    ['duplicateSpace', (host) => {
      const id = Object.values(s().spaces).find((sp) => sp.object && sp.id !== host)!.id;
      expect(s().duplicateSpace(id)).toBeTruthy();
    }],
    ['addCatalogType', () => void s().addCatalogType(catalogSource()[0].id)],
    ['adoptCatalogType', () => void s().adoptCatalogType(catalogSource()[0].id)],
  ];
  for (const [name, run] of cases) {
    it(`${name} lands the preview first`, () => {
      s().loadJson(medium);
      const host = s().activeSpaceId;
      if (name === 'duplicateSpace') {
        s().addObjectSpace();
        s().switchSpace(host);
      }
      const fill = Object.values(s().model.fills)[0];
      s().updateFill(fill.id, { pattern: 'percentBlend', blendPercent: 50 });
      const base = s().model;
      inGesture(`fill-blend:${fill.id}`, () => s().updateFill(fill.id, { blendPercent: 20 }));
      frame();
      expect(gesturePreviewActive()).toBe(true);
      run(host);
      expect(gesturePreviewActive()).toBe(false);
      endGesture(null, { close: true });
      if (s().activeSpaceId !== host) s().switchSpace(host);
      expect(s().model.fills[fill.id].blendPercent).toBe(20);
      expect(s().history.past).toContain(base);
    });
  }
});
