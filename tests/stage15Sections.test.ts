/**
 * Stage 15 continuation, sections (src/core/view/sectionScene.ts,
 * src/core/deps/recordedMemo.ts): railing parts and revolve sections are kept
 * per element while every model read of their build is unchanged, member
 * revolves are placed through the cached placement, and one gather serves
 * every section of a published model. Oracles on the generated medium project
 * (3 railings on a stair, 3 link-driven revolves, 5 section and elevation
 * lines, 2 storeys) along 60 seeded edits that reach those inputs (railing
 * height and type, the host stair, revolve variables, storey elevation,
 * parameters, wall moves, undo and redo):
 *
 * - the cached railing and revolve meshes equal a direct build;
 * - every section and elevation scene equals its uncached build;
 * - every storey's plan cut jobs equal the full build (the plan cut shares the mesh source);
 * - the memo hit on unchanged elements and rebuilt on changed ones; the gather was shared.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { serializeModel, type Id } from '@core/index';
import { useStore } from '@state/store';
import { generateStressProject } from '@state/stress/catalog';
import { sameValue } from '@core/sameValue';
import { railingParts } from '@core/railings';
import { revolveSectionMeshes } from '@core/mesh/revolve';
import { buildSectionScene, cachedSectionMeshes, sectionBodyMemoStats, sectionCaches, sectionGatherStats } from '@core/view/sectionScene';
import { planCutJobs, planCutJobsFull } from '@core/view/planCutJobs';
import { RecordedMemo } from '@core/deps/recordedMemo';

const s = () => useStore.getState();
const lcg = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

describe('stage 15: railing and revolve bodies kept by their reads', () => {
  it('sections, plan cut and the cached bodies equal their direct builds along 60 seeded edits', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    const m0 = s().model;
    const railings = Object.keys(m0.railings ?? {});
    const revolves = Object.keys(m0.revolves);
    const lines = () => Object.values(s().model.sectionLines);
    expect(railings.length).toBeGreaterThanOrEqual(3);
    expect(revolves.length).toBeGreaterThanOrEqual(3);
    expect(lines().length).toBeGreaterThanOrEqual(5);
    const rnd = lcg(41);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const stairId = Object.keys(m0.stairs ?? {})[0];
    const wallIds = Object.keys(m0.walls);
    const edits: [string, () => void][] = [
      ['railing height', () => {
        const id = pick(railings);
        s().updateRailing(id, { height: (s().model.railings?.[id]?.height ?? 900) + (rnd() < 0.5 ? 40 : -40) });
      }],
      ['railing type', () => s().updateRailing(pick(railings), { type: pick(['balusters', 'glass', 'solid'] as const) })],
      ['stair move', () => {
        const st = s().model.stairs?.[stairId];
        if (st) s().updateStair(stairId, { position: [st.position[0] + (rnd() < 0.5 ? 100 : -100), st.position[1]] });
      }],
      ['revolve variable', () => {
        const id = pick(revolves);
        const v = Object.values(s().model.revolves[id]?.variables ?? {})[0];
        if (v) s().setVariableValue({ kind: 'revolve', id }, v.id, v.value + (rnd() < 0.5 ? 5 : -5));
      }],
      ['level elevation', () => {
        const lv = pick(Object.values(s().model.levels).sort((a, b) => a.elevation - b.elevation));
        s().setLevelElevation(lv.id, lv.elevation + (rnd() < 0.5 ? 150 : -150));
      }],
      ['parameter', () => {
        const ps = Object.values(s().model.parameters).filter((p) => !p.expr);
        const p = pick(ps);
        if (p) s().setParameterValue(p.id, p.value + 10);
      }],
      ['wall move', () => {
        s().startSelectionMove({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [pick(wallIds)], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] } as never);
        s().setMoveBase([0, 0]);
        s().setMoveDelta('x', rnd() < 0.5 ? 300 : -300);
        s().commitMove();
      }],
      ['undo', () => s().undo()],
      ['redo', () => s().redo()],
    ];
    const check = (label: string) => {
      const m = s().model;
      for (const id of Object.keys(m.railings ?? {})) {
        const r = m.railings![id];
        expect(sameValue(cachedSectionMeshes.railing(m, r), railingParts(m, r)), `${label} railing ${id}`).toBe(true);
      }
      for (const id of Object.keys(m.revolves)) {
        const r = m.revolves[id];
        expect(sameValue(cachedSectionMeshes.revolve(m, r), revolveSectionMeshes(m, r)), `${label} revolve ${id}`).toBe(true);
      }
      for (const line of lines()) {
        const got = buildSectionScene(m, line);
        sectionCaches.on = false;
        const want = buildSectionScene(m, line);
        sectionCaches.on = true;
        expect(sameValue(got, want), `${label} section ${line.id}`).toBe(true);
      }
      for (const levelId of Object.keys(m.levels)) {
        const jobs = planCutJobs(m, {}, levelId);
        const full = planCutJobsFull(m, {}, levelId);
        expect(jobs.map((j) => j.id), `${label} ${levelId} plan cut ids`).toEqual(full.map((j) => j.id));
        for (let i = 0; i < jobs.length; i++) expect(sameValue(jobs[i], full[i]), `${label} ${levelId} plan cut ${jobs[i].id}`).toBe(true);
      }
    };
    check('start');
    const memo0 = { r: { ...sectionBodyMemoStats.railings }, v: { ...sectionBodyMemoStats.revolves } };
    const g0 = { ...sectionGatherStats };
    const kinds = new Set<string>();
    let steps = 0;
    for (let i = 0; i < 60; i++) {
      const [kind, run] = pick(edits);
      const before = s().model;
      run();
      if (s().model === before) continue;
      kinds.add(kind);
      steps++;
      check(`step ${i} ${kind}`);
    }
    expect(steps).toBeGreaterThan(40);
    for (const k of ['railing height', 'railing type', 'stair move', 'revolve variable', 'level elevation', 'wall move', 'undo']) expect(kinds.has(k), k).toBe(true);
    const rHits = sectionBodyMemoStats.railings.hits - memo0.r.hits;
    const rMiss = sectionBodyMemoStats.railings.misses - memo0.r.misses;
    const vHits = sectionBodyMemoStats.revolves.hits - memo0.v.hits;
    const vMiss = sectionBodyMemoStats.revolves.misses - memo0.v.misses;
    // Kept on most models, rebuilt when an edit reached them.
    expect(rHits).toBeGreaterThan(rMiss);
    expect(vHits).toBeGreaterThan(vMiss);
    expect(rMiss).toBeGreaterThan(5);
    expect(vMiss).toBeGreaterThan(5);
    // One gather per published model, shared by its five scenes.
    expect(sectionGatherStats.reused - g0.reused).toBeGreaterThanOrEqual(3 * (sectionGatherStats.runs - g0.runs));
  }, 300_000);
});

describe('RecordedMemo', () => {
  it('hits while every read is unchanged; misses on a changed record, a listed table and a plain field', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    const m = s().model;
    const memo = new RecordedMemo<number>();
    const wallId = Object.keys(m.walls)[0] as Id;
    const fn = (mm: typeof m) => (mm.walls[wallId]?.height ?? 0) + Object.keys(mm.levels).length + (mm.docSettings ? 1 : 0);
    const a = memo.get('k', m, fn);
    expect(memo.get('k', m, fn)).toBe(a);
    // A new model object with the same records: still a hit.
    expect(memo.get('k', { ...m }, fn)).toBe(a);
    expect(memo.stats).toEqual({ hits: 2, misses: 1 });
    // An equal record re-created: a hit (by value).
    expect(memo.get('k', { ...m, walls: { ...m.walls, [wallId]: { ...m.walls[wallId] } } }, fn)).toBe(a);
    expect(memo.stats.hits).toBe(3);
    // The read record changed: a miss with the new value.
    const w = m.walls[wallId];
    expect(memo.get('k', { ...m, walls: { ...m.walls, [wallId]: { ...w, height: (w.height ?? 0) + 7 } } }, fn)).toBe(a + 7);
    // Another wall changed: not read, a hit on the current entry.
    const other = Object.keys(m.walls)[1];
    const m2 = { ...m, walls: { ...m.walls, [wallId]: { ...w, height: (w.height ?? 0) + 7 }, [other]: { ...m.walls[other], name: 'x' } } };
    const misses = memo.stats.misses;
    expect(memo.get('k', m2, fn)).toBe(a + 7);
    expect(memo.stats.misses).toBe(misses);
    // A listed table gained a record: a miss.
    const lv = Object.values(m.levels)[0];
    expect(memo.get('k', { ...m2, levels: { ...m2.levels, extra: { ...lv, id: 'extra' } } }, fn)).toBe(a + 8);
  });
});
