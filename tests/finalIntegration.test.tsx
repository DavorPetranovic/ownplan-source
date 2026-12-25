// @vitest-environment jsdom
/**
 * Final integration review of stream/scale (incremental scale, after stage 17).
 *
 * Every stage has its own oracle; this fuzz runs the stages against each other
 * on one store. A seeded sequence on medium (with the recorder inputs and the
 * hole slabs) mixes ordinary commits (walls, solids, parameters, levels,
 * stairs, groups, hole edges), slider gestures that land or are undone mid
 * drag (stage 11), Freeze and Bake (stage 13), undo and redo runs, Space
 * switches (stage 12 fix 5), JSON reloads and parts-save reloads (stage 14).
 * Every derived cache is kept warm across the whole sequence, as the app keeps
 * it. After every step:
 *
 * - the 3D draw list from the warm stage 7 derive equals one from a cold
 *   derive on an unsealed copy of the model (walls and extrusions);
 * - every 2D consumer (stage 8: plan regions, bands with their key order,
 *   layers, skins, rooms) equals its full recompute;
 * - the idle verify (stage 13) finds no difference between the scoped and the
 *   full passes, and the warnings on screen equal a full measure;
 * - the top-level edge id list and the grouped edge set (stage 17) equal
 *   their uncached builds.
 *
 * At the end, and after every reload, save then reload gives the same save.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from '@testing-library/react';
import {
  extrusionPlanRegion,
  extrusionRegion,
  resolveWallBands,
  resolveWallLayers,
  serializeModel,
  type Id,
  type SceneModel,
} from '@core/index';
import { computeResolvedBandsFull, computeWallLayersFull } from '@core/wall/junctions';
import { wallSkinGeometry, wallSkinGeometryFresh } from '@core/wall/skins';
import { computeRoomBoundary, resolveRoomBoundary } from '@core/rooms';
import { buildStoreyUnion, type RoomWallPhase } from '@core/wall/enclosure';
import { sameValue } from '@core/sameValue';
import { verifyPassesOn } from '@core/linkVerify';
import { linkViolations as fullLinkViolations, glueViolations as fullGlueViolations } from '@core/index';
import { contextEdgeIds, contextEdgeIdsFull, groupedEdgeIdSet, groupedEdgeIdSetFull } from '@core/group';
import {
  assembleFrame,
  decodeEntries,
  encodeSaveFrame,
  readFrame,
  splitSave,
} from '@core/persistence/saveParts';
import { endGesture, inGesture, resetGestureStats, setGestureClock, setPreviewScheduler } from '@state/gesture';
import { idleVerifyStats, resetIdleVerifyStats, sameModelData, useStore } from '@state/store';
import { fuzzEdits, model2d } from './helpers/fuzz2d';
import { drawListDiff, newDerive, newDrawList } from './helpers/drawList3d';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const m = (): SceneModel => s().model;

let queued: (() => void)[] = [];
const frame = () => {
  const run = queued;
  queued = [];
  for (const f of run) f();
};
beforeEach(() => {
  resetGestureStats();
  queued = [];
  setPreviewScheduler((run) => {
    queued.push(run);
    return () => {
      queued = queued.filter((f) => f !== run);
    };
  });
  let now = 0;
  setGestureClock(() => (now += 50));
});
afterEach(() => {
  endGesture(null, { cancel: true, close: true });
  setPreviewScheduler(null);
  setGestureClock(null);
  useStore.setState(INITIAL_STATE, true);
});

/** Split, frame, compress, decode and assemble: the trip a parts save makes. */
const partsTrip = async (root: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const split = await splitSave(root);
  const frameBytes = await encodeSaveFrame(split);
  return assembleFrame(await decodeEntries(readFrame(frameBytes), true));
};

/** The first paths where two JSON values differ (key order included), or [] when equal. */
const stripOrigin = (root: { models?: Record<string, { parameters?: Record<string, Record<string, unknown>> }> }) => {
  for (const mdl of Object.values(root.models ?? {})) for (const p of Object.values(mdl.parameters ?? {})) delete p.originSpaceId;
  return root;
};
const jsonDiff = (a: unknown, b: unknown, at = '', out: string[] = [], max = 12, order = true): string[] => {
  if (out.length >= max) return out;
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || (a === null) !== (b === null)) {
    out.push(`${at}: ${JSON.stringify(a)?.slice(0, 160)} != ${JSON.stringify(b)?.slice(0, 160)}`);
    return out;
  }
  if (a && typeof a === 'object') {
    const ka = Object.keys(a as object);
    const kb = Object.keys(b as object);
    if (ka.join() !== kb.join()) {
      const missing = ka.filter((k) => !kb.includes(k));
      const extra = kb.filter((k) => !ka.includes(k));
      if (missing.length || extra.length) out.push(`${at}: keys missing ${missing.slice(0, 8)} extra ${extra.slice(0, 8)}`);
      else if (order && !Array.isArray(a)) out.push(`${at}: key order ${ka} != ${kb}`);
    }
    for (const k of ka) if (kb.includes(k)) jsonDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}/${k}`, out, max, order);
    return out;
  }
  if (a !== b) out.push(`${at}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  return out;
};

/** A deep copy whose tables are new objects: no cache keyed on a sealed table serves it. */
const unsealed = (x: SceneModel): SceneModel => structuredClone(x);

/** Every 2D consumer against its full recompute (the stage 8 oracle). */
const check2d = (x: SceneModel): string[] => {
  const bad: string[] = [];
  for (const ex of Object.values(x.extrusions))
    if (!sameValue(extrusionPlanRegion(x, ex), extrusionRegion(x, ex))) bad.push(`region ${ex.id}`);
  const bands = resolveWallBands(x);
  const full = computeResolvedBandsFull(x);
  if ([...bands.keys()].join() !== [...full.keys()].join()) bad.push('band key order');
  for (const [id, b] of full) if (!sameValue(bands.get(id), b)) bad.push(`band ${id}`);
  const layers = resolveWallLayers(x);
  const fullLayers = computeWallLayersFull(x);
  if ([...layers.keys()].join() !== [...fullLayers.keys()].join()) bad.push('layer key order');
  for (const [id, l] of fullLayers) if (!sameValue(layers.get(id), l)) bad.push(`layers ${id}`);
  for (const id of Object.keys(x.walls)) if (!sameValue(wallSkinGeometry(x, id), wallSkinGeometryFresh(x, id))) bad.push(`skins ${id}`);
  const unions = new Map<string, ReturnType<typeof buildStoreyUnion>>();
  const unionOf = (mm: SceneModel, levelId: Id, phase: RoomWallPhase) => {
    const k = `${levelId}|${phase}`;
    if (!unions.has(k)) unions.set(k, buildStoreyUnion(mm, levelId, phase));
    return unions.get(k)!;
  };
  for (const r of Object.values(x.rooms ?? {})) if (!sameValue(resolveRoomBoundary(x, r), computeRoomBoundary(x, r, unionOf))) bad.push(`room ${r.id}`);
  return bad;
};

/** The stage 17 caches keyed on sealed tables against their uncached builds. */
const checkSealedCaches = (x: SceneModel): string[] => {
  const bad: string[] = [];
  if ([...contextEdgeIds(x, null)].join() !== contextEdgeIdsFull(x).join()) bad.push('top-level edge ids');
  if ([...groupedEdgeIdSet(x)].sort().join() !== [...groupedEdgeIdSetFull(x)].sort().join()) bad.push('grouped edge set');
  return bad;
};

describe('final integration: the stages against each other on one store', () => {
  it('a seeded sequence of commits, gestures, Freeze and Bake, undo and redo, Space switches and reloads keeps every cache equal to a full recompute', async () => {
    act(() => s().loadJson(serializeModel(model2d())));
    resetIdleVerifyStats();
    const spaceA = s().activeSpaceId;
    const spaceB = s().addSpace('B', '2d3d');
    act(() => s().switchSpace(spaceA));
    let seed = 20261125;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const edits = fuzzEdits(rnd);
    const warm = newDerive();
    const counts: Record<string, number> = {};
    let saveChecks = 0;

    const reloadChecked = async (how: 'json' | 'parts') => {
      const before = s().exportSaveObject();
      const text = JSON.stringify(before);
      if (how === 'json') act(() => s().loadJson(text));
      else {
        const root = await partsTrip(JSON.parse(text));
        expect(JSON.stringify(root), 'a parts trip gives the same save, byte for byte').toBe(text);
        act(() => s().loadSaveObject(root));
      }
      // Save then reload gives the same data (the session fields included). A
      // load stamps the global parameters with their originSpaceId (v58,
      // older than this branch) and may write a model's keys in another
      // order, so the first trip is compared without those two; the second
      // trip must give the same save byte for byte.
      const once = JSON.stringify(s().exportSaveObject());
      expect(jsonDiff(stripOrigin(JSON.parse(text)), stripOrigin(JSON.parse(once)), '', [], 12, false), `${how} reload: the save after load holds the data before`).toEqual([]);
      if (how === 'json') act(() => s().loadJson(once));
      else act(() => s().loadSaveObject(JSON.parse(once)));
      expect(jsonDiff(JSON.parse(once), JSON.parse(JSON.stringify(s().exportSaveObject()))), `${how} reload: a second trip gives the same save`).toEqual([]);
      saveChecks++;
    };

    const ops: [string, () => Promise<boolean> | boolean][] = [
      ...edits.map(([name, fn]): [string, () => boolean] => [name, () => { let r = false; act(() => { r = fn(); }); return r; }]),
      ['gesture lands', () => {
        const ps = Object.values(m().parameters).filter((p) => !p.expr);
        if (!ps.length) return false;
        const p = pick(ps);
        const n = 2 + Math.floor(rnd() * 6);
        for (let i = 1; i <= n; i++) {
          act(() => inGesture('fuzz-drag', () => s().setParameterValue(p.id, p.value + i * 7)));
          if (rnd() < 0.6) act(frame);
        }
        act(() => endGesture('fuzz-drag', { close: true }));
        return true;
      }],
      ['gesture undone mid drag', () => {
        const ps = Object.values(m().parameters).filter((p) => !p.expr);
        if (!ps.length) return false;
        const p = pick(ps);
        const before = m();
        act(() => inGesture('fuzz-drag', () => s().setParameterValue(p.id, p.value - 11)));
        act(frame);
        act(() => s().undo());
        expect(m(), 'an undo mid drag drops the preview only').toBe(before);
        return true;
      }],
      ['freeze space', () => (act(() => s().freezeLinks('space', true)), true)],
      ['unfreeze space', () => (act(() => s().freezeLinks('space', false)), true)],
      ['bake one def', () => {
        const defs = Object.keys(m().componentDefs ?? {});
        if (!defs.length) return false;
        act(() => s().bakeLinks({ defId: pick(defs) }));
        return true;
      }],
      ['undo run', () => {
        const n = 1 + Math.floor(rnd() * 4);
        for (let i = 0; i < n; i++) act(() => s().undo());
        return true;
      }],
      ['redo run', () => {
        const n = 1 + Math.floor(rnd() * 3);
        for (let i = 0; i < n; i++) act(() => s().redo());
        return true;
      }],
      ['space switch', () => {
        act(() => s().switchSpace(spaceB));
        act(() => s().switchSpace(spaceA));
        return true;
      }],
      ['json reload', async () => (await reloadChecked('json'), true)],
      ['parts reload', async () => (await reloadChecked('parts'), true)],
    ];

    const STEPS = 140;
    for (let step = 0; step < STEPS; step++) {
      const [name, fn] = pick(ops);
      const ran = await fn();
      if (!ran) continue;
      counts[name] = (counts[name] ?? 0) + 1;
      const x = m();
      const at = `step ${step} (${name})`;
      expect(drawListDiff(newDrawList(x, warm), newDrawList(unsealed(x), newDerive())), `${at}: warm 3D draw list == cold`).toEqual([]);
      expect(check2d(x), `${at}: 2D consumers == full`).toEqual([]);
      expect(checkSealedCaches(x), `${at}: sealed caches == uncached`).toEqual([]);
      expect(verifyPassesOn(x).diffs, `${at}: scoped passes == full passes`).toEqual([]);
      const lw = fullLinkViolations(x);
      const gw = fullGlueViolations(x);
      expect(sameModelData(s().linkWarnings ?? [], lw), `${at}: link warnings == full measure`).toBe(true);
      expect(sameModelData(s().glueWarnings ?? [], gw), `${at}: glue warnings == full measure`).toBe(true);
      if (step % 5 === 4) {
        const before = m();
        act(() => s().settleLinks());
        expect(m(), `${at}: the idle verify changed nothing`).toBe(before);
      }
    }
    await reloadChecked('parts');
    expect(idleVerifyStats.diffs).toBe(0);
    expect(idleVerifyStats.settled).toBe(0);
    expect(idleVerifyStats.warningFixes).toBe(0);
    // The sequence must have exercised the cross-stage paths it claims to.
    for (const k of ['gesture lands', 'undo run', 'redo run', 'space switch', 'json reload', 'parts reload', 'freeze space'])
      expect(counts[k] ?? 0, `ran ${k}`).toBeGreaterThan(0);
    expect(saveChecks).toBeGreaterThan(2);
  }, 600_000);
});
