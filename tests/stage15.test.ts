/**
 * Incremental scale stage 15 guards (design section 6: schedules by delta,
 * annotations as per-record nodes, plan cut by storey).
 *
 * - **Schedules**: along the stage 8 store fuzz plus terrain edits, the cached
 *   extrusion area equals `extrusionAreaMm2` for every extrusion and the
 *   site surface memo equals its full computation, every step; the memo hits
 *   on steps that leave the site alone and recomputes on those that change it.
 * - **Annotation gate**: along the same fuzz plus annotation edits (tag
 *   templates, pens, line types, dim and text styles, keynotes, project info,
 *   dimension offsets, anchored edges, wall names), every gated view input
 *   (dimension geometry, value, styles, the pens and line types it draws with;
 *   a text note's style, autotext and text box outline; a kit annotation's
 *   print set) that differs between a view's gated model and the current
 *   model is a failure.
 * - **Read recorder**: the area compute reads only its declared tables.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  annotationModelGate,
  annoGateStats,
  createTextBoxProfile,
  textBoxRing,
  annoGatePairStats,
  extrusionAreaCached,
  extrusionAreas,
  isGatedAnnotation,
  kitAnnoPrintSet,
  isKitAnno,
  serializeModel,
  stairwellRings,
  type Annotation,
  type DimensionAnno,
  type Id,
  type SceneModel,
  type TextAnno,
} from '@core/index';
import {
  dimensionGeometry,
  dimensionValue,
  extrusionAreaMm2,
  resolveDimStyle,
  resolveDimTextStyle,
  resolveTextStyle,
} from '@core/annotation/measure';
import { resolveAutotext } from '@core/annotation/autotext';
import { siteSurfaceAreas, siteSurfaceAreasFull, siteSurfaceAreasSequential, surfaceMemoStats } from '@core/schedule/surfaces';
import { emptyReadSet, readsMissingFrom, recordReads } from '@core/deps/readRecorder';
import { TAG_TEXT_READS } from '@core/derived/annoGate';
import { useStore } from '@state/store';
import {
  planCutJobs,
  planCutJobsFull,
  planCutPieces,
  planCutPieceCut,
  planCutStoreyFilter,
  planCutGatherStats,
  type PlanCutJobBase,
} from '@core/view/planCutJobs';
import {
  planRangeAreas,
  cutAndBelowMeshes,
  seamSpansAtCut,
  clipMeshToViewRange,
  overheadMeshes,
  flightMeshes,
  type PlanRangeArea,
} from '@core/view/planCut';
import { sameValue } from '@core/sameValue';
import { buildSectionScene, sectionCaches, sectionSliceStats } from '@core/view/sectionScene';
import { fuzzEdits, model2d } from './helpers/fuzz2d';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const lcg = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

/** A direct model set (an identity-diffed step, as a load or a Space switch make). */
const put = (patch: (m: SceneModel) => Partial<SceneModel>) => useStore.setState({ model: { ...s().model, ...patch(s().model) } });

/** Terrain edits: a region outline nudged, a region's class flipped, the site boundary grown. */
const terrainEdits = (rnd: () => number): [string, () => boolean][] => {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  return [
    ['terrain region', () => {
      const t = Object.values(s().model.terrains)[0];
      const regs = Object.values(t?.regions ?? {});
      if (!t || !regs.length) return false;
      const r = pick(regs);
      const dx = pick([-400, 300]);
      const cls = rnd() < 0.3 ? (r.surfaceClass === 'deepSoil' ? 'impervious' : 'deepSoil') : r.surfaceClass;
      put((m) => ({
        terrains: { ...m.terrains, [t.id]: { ...t, regions: { ...t.regions, [r.id]: { ...r, surfaceClass: cls, outline: r.outline.map((p) => [p[0] + dx, p[1]] as [number, number]) } } } },
      }));
      return true;
    }],
    ['site boundary', () => {
      const t = Object.values(s().model.terrains)[0];
      if (!t) return false;
      const k = pick([1.01, 1 / 1.01]);
      put((m) => ({ terrains: { ...m.terrains, [t.id]: { ...t, boundary: t.boundary.map((p) => [p[0] * k, p[1] * k, p[2]] as typeof p) } } }));
      return true;
    }],
  ];
};

describe('stage 15: schedules by delta', () => {
  it('cached areas and the site surface memo equal their full computation along 140 seeded edits', () => {
    // A solid's area reads its height only through its stairwells (a stair cuts the slabs its
    // z range meets). Solids whose stairwells change with their height take it from the storey
    // wall height parameter (half) or a slab type (the other half); eight more plain ones take
    // the parameter too.
    const fx = JSON.parse(serializeModel(model2d())) as SceneModel;
    const pid = Object.values(fx.parameters).find((p) => p.name === 'Storey wall height')!.id;
    const free = Object.values(fx.extrusions).filter((ex) => !ex.slabTypeId && !ex.heightParameterId && !ex.variables);
    const sensitive = free.filter((ex) => [ex.height, ex.height + 900, ex.height + 3000, 20].some((h) => stairwellRings(fx, ex, h).length !== stairwellRings(fx, ex, ex.height).length));
    expect(sensitive.length).toBeGreaterThanOrEqual(2);
    const typeId = Object.keys(fx.slabTypes ?? {})[0];
    sensitive.forEach((ex, i) => {
      if (i % 2 === 0) ex.heightParameterId = pid;
      else ex.slabTypeId = typeId;
    });
    free.filter((ex) => !sensitive.includes(ex)).slice(0, 8).forEach((ex) => (ex.heightParameterId = pid));
    s().loadJson(serializeModel(fx));
    const t0 = Object.values(s().model.terrains)[0];
    // The fixture has a site with regions, level-0 slabs that paint it, typed slabs and parameter-driven heights.
    expect(t0 && Object.keys(t0.regions ?? {}).length).toBeGreaterThan(0);
    expect(siteSurfaceAreasFull(s().model).siteM2).toBeGreaterThan(0);
    expect(Object.values(s().model.extrusions).filter((ex) => ex.slabTypeId).length).toBeGreaterThan(0);
    expect(Object.values(s().model.extrusions).filter((ex) => ex.heightParameterId === pid).length).toBeGreaterThan(8);
    const rnd = lcg(41);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const scheduleEdits: [string, () => boolean][] = [
      ['height parameter', () => (s().setParameterValue(pid, s().model.parameters[pid].value + pick([-900, 700, 2500])), true)],
      ['slab type', () => {
        const t = pick(Object.values(s().model.slabTypes ?? {}));
        if (!t) return false;
        s().updateSlabType(t.id, { layers: t.layers.map((l, i) => (i === 0 ? { ...l, thickness: l.thickness === 20 ? 900 : 20 } : l)) });
        return true;
      }],
    ];
    const edits = [...fuzzEdits(rnd), ...terrainEdits(rnd), ...terrainEdits(rnd), ...scheduleEdits, ...scheduleEdits];
    const st0 = { ...extrusionAreas.stats };
    const mem0 = { ...surfaceMemoStats };
    const kinds = new Set<string>();
    let steps = 0;
    for (let i = 0; i < 140; i++) {
      const [kind, run] = pick(edits);
      const before = s().model;
      if (!run() || s().model === before) continue;
      kinds.add(kind);
      steps++;
      const m = s().model;
      const bad = Object.keys(m.extrusions).filter((id) => extrusionAreaCached(m, id) !== extrusionAreaMm2(m, id));
      expect(bad, `step ${i} ${kind}`).toEqual([]);
      expect(siteSurfaceAreas(m), `step ${i} ${kind}`).toEqual(siteSurfaceAreasFull(m));
      // Stage 17: the run painting against the per-piece loop it replaced (equal up to rounding).
      const seq = siteSurfaceAreasSequential(m);
      const got = siteSurfaceAreas(m);
      for (const k of Object.keys(seq.byClassM2) as (keyof typeof seq.byClassM2)[]) expect(got.byClassM2[k], `step ${i} ${kind} ${k}`).toBeCloseTo(seq.byClassM2[k], 6);
      expect(got.openM2, `step ${i} ${kind}`).toBeCloseTo(seq.openM2, 6);
    }
    expect(steps).toBeGreaterThan(110);
    for (const k of ['terrain region', 'site boundary', 'solid move', 'height parameter', 'slab type', 'stair move']) expect(kinds.has(k), k).toBe(true);
    const st = extrusionAreas.stats;
    // Most reads were served without a recompute; the memo both hit and recomputed.
    expect(st.trusted - st0.trusted).toBeGreaterThan(st.computes - st0.computes);
    expect(surfaceMemoStats.hits - mem0.hits).toBeGreaterThan(10);
    expect(surfaceMemoStats.computes - mem0.computes).toBeGreaterThan(10);
  }, 300_000);

  it('a step that changes only a height parameter or a slab type recomputes the areas whose stairwells it moves', () => {
    // A solid's area reads its height only through its stairwells: find solids whose wells
    // differ between two heights, bind one to a parameter and one to a slab type.
    const fx = JSON.parse(serializeModel(model2d())) as SceneModel;
    const pid = Object.values(fx.parameters).find((p) => p.name === 'Storey wall height')!.id;
    const HS = [20, 100, 300, 600, 1000, 2000, 2700, 3500, 5000, 8000];
    const typeId = Object.keys(fx.slabTypes ?? {})[0];
    const layer0 = fx.slabTypes![typeId].layers[0];
    // The area of `id` with its height bound to the parameter (or typed), at height h.
    const areaAt = (id: Id, h: number, typed: boolean): number => {
      const m = { ...fx, extrusions: { ...fx.extrusions }, parameters: { ...fx.parameters }, slabTypes: { ...fx.slabTypes } } as SceneModel;
      if (typed) {
        m.slabTypes![typeId] = { ...m.slabTypes![typeId], layers: [{ ...layer0, thickness: h }] };
        m.extrusions[id] = { ...m.extrusions[id], slabTypeId: typeId };
      } else {
        m.parameters[pid] = { ...m.parameters[pid], value: h };
        m.extrusions[id] = { ...m.extrusions[id], heightParameterId: pid };
      }
      return extrusionAreaMm2(m, id);
    };
    const find = (typed: boolean, not?: Id): { id: Id; lo: number; hi: number } | null => {
      for (const ex of Object.values(fx.extrusions)) {
        if (ex.id === not || ex.slabTypeId || ex.heightParameterId || ex.variables) continue;
        if (!HS.some((h) => stairwellRings(fx, ex, h).length > 0)) continue;
        const a = HS.map((h) => areaAt(ex.id, h, typed));
        const k = a.findIndex((x) => x !== a[0]);
        if (k > 0) return { id: ex.id, lo: HS[0], hi: HS[k] };
      }
      return null;
    };
    const byParam = find(false)!;
    const byType = find(true, byParam?.id)!;
    expect(byParam && byType).toBeTruthy();
    fx.extrusions[byParam.id].heightParameterId = pid;
    fx.parameters[pid] = { ...fx.parameters[pid], value: byParam.lo };
    fx.slabTypes![typeId] = { ...fx.slabTypes![typeId], layers: [{ ...layer0, thickness: byType.lo }] };
    fx.extrusions[byType.id].slabTypeId = typeId;
    s().loadJson(serializeModel(fx));
    const all = (m: SceneModel) => Object.keys(m.extrusions).forEach((id) => extrusionAreaCached(m, id));
    all(s().model);
    const a0 = extrusionAreaCached(s().model, byParam.id);
    const c0 = extrusionAreas.stats.checks;
    // The parameter alone (no extrusion record changes).
    s().setParameterValue(pid, byParam.hi);
    const m1 = s().model;
    expect(m1.extrusions[byParam.id]).toBe(s().history.past[s().history.past.length - 1].extrusions[byParam.id]);
    expect(extrusionAreaCached(m1, byParam.id)).toBe(extrusionAreaMm2(m1, byParam.id));
    expect(extrusionAreaMm2(m1, byParam.id)).not.toBe(a0);
    all(m1);
    // Only the solids whose height reads a parameter were checked, not all of them.
    const readsParam = Object.values(m1.extrusions).filter((ex) => ex.heightParameterId !== undefined || Object.values(ex.variables ?? {}).some((v) => v.name === 'height')).length;
    expect(extrusionAreas.stats.checks - c0).toBeLessThanOrEqual(readsParam);
    // The slab type alone, as a direct table write (the store's own edit also rewrites the slab's height).
    const b0 = extrusionAreaCached(s().model, byType.id);
    const t = s().model.slabTypes![typeId];
    useStore.setState({ model: { ...s().model, slabTypes: { ...s().model.slabTypes, [typeId]: { ...t, layers: [{ ...t.layers[0], thickness: byType.hi }] } } } });
    const m2 = s().model;
    expect(m2.extrusions).toBe(m1.extrusions);
    expect(extrusionAreaCached(m2, byType.id)).toBe(extrusionAreaMm2(m2, byType.id));
    expect(extrusionAreaMm2(m2, byType.id)).not.toBe(b0);
  });

  it('the area compute reads only its declared tables', () => {
    const m = model2d();
    const r = recordReads(m, (mm) => Object.keys(mm.extrusions).map((id) => extrusionAreaMm2(mm, id)));
    const declared = emptyReadSet();
    for (const t of extrusionAreas.spec.tables) {
      declared.fields.add(t);
      declared.enumerated.add(t);
    }
    expect(readsMissingFrom(r.reads, declared)).toEqual([]);
    expect([...r.reads.fields]).toEqual(expect.arrayContaining(['extrusions', 'profiles', 'edges', 'stairs']));
  });
});

// ---------------------------------------------------------------- annotation gate

/** Everything a gated view draws from (Annotations2D.tsx dimension and text views, KitAnnotations2D.tsx). */
const viewInputs = (m: SceneModel, a: Annotation): string => {
  if (a.kind === 'dimension') {
    const st = resolveDimStyle(m, a);
    const pens = [st.linePenId, st.witnessPenId, st.tickPenId].map((id) => (id ? m.pens[id] ?? null : null));
    const lts = [st.lineTypeId, st.witnessTypeId].map((id) => (id ? m.lineTypes[id] ?? null : null));
    return JSON.stringify([dimensionGeometry(m, a), dimensionValue(m, a), st, resolveDimTextStyle(m, a), pens, lts]);
  }
  // A text box (v112) wraps in its outline: an edit of one of its edges re-lays the note.
  if (a.kind === 'text') return JSON.stringify([resolveTextStyle(m, a), resolveAutotext(m, a.text), textBoxRing(m, a) ?? null]);
  if (isKitAnno(a)) return JSON.stringify([kitAnnoPrintSet(m, a, 100), kitAnnoPrintSet(m, a, 50, '#ff0000')]);
  return '';
};

/** model2d with anchored dimensions on slab edges, styled dims, text notes (one with autotext, one a text box), keynote tags and a cloud. */
const annoFixture = (): void => {
  const base = model2d();
  const m = JSON.parse(serializeModel(base)) as SceneModel;
  m.dimStyles = { ...m.dimStyles, 'dim-default': { ...m.dimStyles['dim-default'], linePenId: 'pen-medium', lineTypeId: 'line-dashed', witnessPenId: 'pen-fine' } };
  m.dimStyles['dim-b'] = { ...m.dimStyles['dim-default'], id: 'dim-b', name: 'B', tickPenId: 'pen-heavy', witnessTypeId: 'line-dotted' };
  const exs = Object.values(m.extrusions).slice(0, 24);
  exs.forEach((ex, i) => {
    const p = m.profiles[ex.outerProfileId];
    if (!p || p.edgeIds.length < 2) return;
    const d: DimensionAnno = {
      id: `dim_fx${i}`,
      kind: 'dimension',
      dimType: i % 5 === 4 ? 'aligned' : 'linear',
      a: { edgeId: p.edgeIds[0], end: 'start' },
      b: i % 2 ? { edgeId: p.edgeIds[1], end: 'end' } : { point: [0, 0] },
      offset: 600,
      ...(i % 3 === 0 ? { styleId: 'dim-b' } : {}),
    };
    (m.annotations as Record<Id, Annotation>)[d.id] = d;
  });
  const notes: TextAnno[] = [
    { id: 'txt_fx0', kind: 'text', position: [1000, 1000], text: 'Plain note' },
    { id: 'txt_fx1', kind: 'text', position: [2000, 1000], text: 'Job {{Project Name}}' },
    // A text box (v112): its outline is a profile of real plan edges.
    { id: 'txt_fx2', kind: 'text', position: [6000, 1000], text: 'Words that wrap in the box', boxProfileId: createTextBoxProfile(m, [[5000, 0], [7000, 0], [7000, 2000], [5000, 2000]]) },
  ];
  for (const n of notes) (m.annotations as Record<Id, Annotation>)[n.id] = n;
  s().loadJson(serializeModel(m));
  const k = s().addKeynote('K1', 'Keynote one');
  s().addKeynoteTag(k, [3000, 3000]);
  s().addKeynoteTag(k, [3500, 3000]);
  s().addRevisionCloud([[0, 0], [2000, 0], [2000, 1500]], 'A');
};

const annoEdits = (rnd: () => number): [string, () => boolean][] => {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const annos = () => Object.values(s().model.annotations) as Annotation[];
  return [
    ['tag template', () => (s().setTagTemplate(pick(['wall', 'opening', 'room'] as const), rnd() < 0.5 ? null : `{name} ${Math.floor(rnd() * 9)}`), true)],
    ['pen', () => (s().updatePen(pick(['pen-fine', 'pen-medium', 'pen-heavy']), { weight: pick([0.18, 0.35, 0.5]), color: pick(['#111111', '#222222']) }), true)],
    ['line type', () => {
      const lt = s().model.lineTypes['line-dashed'];
      s().updateLineType('line-dashed', { round: lt.round > 0 ? 0 : 0.5 });
      return true;
    }],
    ['dim style', () => (s().updateDimStyle(pick(['dim-default', 'dim-b']), { tickLength: pick([5, 7, 9]) }), true)],
    ['text style', () => (s().updateTextStyle('text-default', { height: pick([2.5, 3.5]) } as never), true)],
    ['keynote', () => {
      const k = Object.values(s().model.keynotes ?? {})[0];
      if (!k) return false;
      s().updateKeynote(k.id, { code: k.code === 'K1' ? 'K2' : 'K1' });
      return true;
    }],
    ['project info', () => (s().updateProjectInfo('pi-name', { value: pick(['Alpha', 'Beta', '']) }), true)],
    ['dimension offset', () => {
      const ds = annos().filter((a) => a.kind === 'dimension');
      s().setDimensionOffset(pick(ds).id, pick([400, 800]));
      return true;
    }],
    ['anchored edge', () => {
      const ds = annos().filter((a): a is DimensionAnno => a.kind === 'dimension' && !!a.a.edgeId);
      const d = pick(ds);
      if (!s().model.edges[d.a.edgeId!]) return false;
      s().moveEdge(d.a.edgeId!, [pick([-50, 40]), pick([0, 30])]);
      return true;
    }],
    ['opening width', () => {
      // A width change renumbers the opening marks (openingMarks groups by size), so other openings' tags change.
      const ops = Object.values(s().model.openings ?? {});
      if (!ops.length) return false;
      const o = pick(ops);
      s().updateOpening(o.id, { width: o.width + pick([-100, 100, 37]) });
      return true;
    }],
    ['wall name', () => {
      const w = pick(Object.values(s().model.walls));
      s().renameWall(w.id, `${w.name ?? 'W'}x`);
      return true;
    }],
  ];
};

/** Move an edge of the fixture's text box outline (v112), drawing from its own `rnd` so the main fuzz sequence stays as it was. */
const boxEdgeEdit = (rnd: () => number) => (): boolean => {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const a = s().model.annotations.txt_fx2;
  const pid = a?.kind === 'text' ? a.boxProfileId : undefined;
  const ids = (pid && s().model.profiles[pid]?.edgeIds) || [];
  if (!ids.length) return false;
  s().moveEdge(pick(ids), [pick([-50, 40]), pick([0, 30])]);
  return true;
};

describe('stage 15: per-annotation view gate', () => {
  it('a gated view never keeps a model whose inputs differ from the current one (180 seeded edits)', () => {
    annoFixture();
    const m0 = s().model;
    const all0 = Object.values(m0.annotations) as Annotation[];
    // The fixture covers every gated kind.
    for (const kind of ['dimension', 'text', 'elementTag', 'keynote', 'revisionCloud']) expect(all0.some((a) => a.kind === kind), kind).toBe(true);
    expect(all0.filter((a) => a.kind === 'dimension' && a.a.edgeId).length).toBeGreaterThan(15);
    const rnd = lcg(7);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const edits = [...fuzzEdits(rnd), ...annoEdits(rnd), ...annoEdits(rnd)];
    const gates = new Map<Id, ReturnType<typeof annotationModelGate>>();
    const misses: string[] = [];
    let kept = 0;
    let opened = 0;
    const kinds = new Set<string>();
    const g0 = { ...annoGateStats };
    const check = (label: string) => {
      const m = s().model;
      for (const a of Object.values(m.annotations) as Annotation[]) {
        if (!isGatedAnnotation(a)) continue;
        let g = gates.get(a.id);
        if (!g) gates.set(a.id, (g = annotationModelGate()));
        const gm = g(m, a);
        if (gm === m) {
          opened++;
          continue;
        }
        kept++;
        if (viewInputs(gm, a) !== viewInputs(m, a)) misses.push(`${label}: ${a.kind} ${a.id}`);
      }
    };
    check('start');
    const boxEdge = boxEdgeEdit(lcg(11));
    for (let i = 0; i < 180; i++) {
      // Every tenth step also moves a text box edge: the note must re-lay in its outline.
      if (i % 10 === 5) {
        const was = s().model;
        if (boxEdge() && s().model !== was) {
          kinds.add('box edge');
          check(`step ${i} box edge`);
        }
      }
      const [kind, run] = pick(edits);
      const before = s().model;
      if (!run() || s().model === before) continue;
      kinds.add(kind);
      // Read after every step for the first 100, then after every third (the gate walks several steps).
      if (i < 100 || i % 3 === 0) check(`step ${i} ${kind}`);
    }
    expect(misses).toEqual([]);
    for (const k of ['tag template', 'pen', 'line type', 'dim style', 'text style', 'keynote', 'project info', 'anchored edge', 'opening width', 'wall name', 'box edge', 'wall move', 'undo']) expect(kinds.has(k), k).toBe(true);
    // The gate did keep most views (the point of it), and opened some (non-vacuous).
    expect(kept).toBeGreaterThan(3 * opened);
    expect(opened).toBeGreaterThan(100);
    expect(annoGateStats.kept - g0.kept).toBeGreaterThan(0);
  }, 300_000);

  it('a wall move opens only the tags that read the wall, not the 100-odd others', () => {
    annoFixture();
    const m0 = s().model;
    const gated = (Object.values(m0.annotations) as Annotation[]).filter(isGatedAnnotation);
    const gates = new Map(gated.map((a) => [a.id, annotationModelGate()] as const));
    for (const a of gated) gates.get(a.id)!(m0, a);
    const w = Object.values(m0.walls)[3];
    s().renameWall(w.id, 'Renamed');
    const m1 = s().model;
    const open = gated.filter((a) => gates.get(a.id)!(m1, m1.annotations[a.id] as Annotation) === m1).map((a) => a.id);
    // Only the tags of that wall open, and roof tags (a roof's pitch reads the walls).
    const tagsOfWall = gated.filter((a) => a.kind === 'elementTag' && a.target.kind === 'wall' && a.target.id === w.id).map((a) => a.id);
    const roofTags = gated.filter((a) => a.kind === 'elementTag' && a.target.kind === 'roof').map((a) => a.id);
    expect(tagsOfWall.length).toBeGreaterThan(0);
    expect(open).toEqual(expect.arrayContaining(tagsOfWall));
    expect(open.filter((id) => !tagsOfWall.includes(id) && !roofTags.includes(id))).toEqual([]);
    expect(gated.length).toBeGreaterThan(100);
  });

  it('each tag kind\'s text reads only its target table, its template and the tables the gate lists', () => {
    const m = model2d();
    const kinds = new Set<string>();
    for (const a of Object.values(m.annotations) as Annotation[]) {
      if (a.kind !== 'elementTag') continue;
      kinds.add(a.target.kind);
      const r = recordReads(m, (mm) => kitAnnoPrintSet(mm, a, 100));
      const declared = emptyReadSet();
      const allow = [TARGET_TABLES[a.target.kind], 'tagTemplates', ...TAG_TEXT_READS[a.target.kind]];
      for (const t of allow) {
        declared.fields.add(t);
        declared.enumerated.add(t);
      }
      // The target table: only the target record by id.
      declared.enumerated.delete(TARGET_TABLES[a.target.kind]);
      if (TAG_TEXT_READS[a.target.kind].includes(TARGET_TABLES[a.target.kind])) declared.enumerated.add(TARGET_TABLES[a.target.kind]);
      declared.records.set(TARGET_TABLES[a.target.kind], new Set([a.target.id]));
      expect(readsMissingFrom(r.reads, declared), `${a.target.kind} ${a.id}`).toEqual([]);
    }
    expect([...kinds].sort()).toEqual(['opening', 'roof', 'room', 'stair', 'wall']);
  });
});

const TARGET_TABLES: Record<string, string> = { wall: 'walls', opening: 'openings', room: 'rooms', roof: 'roofs', stair: 'stairs', structural: 'structuralMembers' };

// ---------------------------------------------------------------- plan cut by storey

/** Everything a piece draws, without the HLR projection (PlanCut2D CutPiece, planPrint planCutPrint). */
const pieceProducts = (piece: { job: PlanCutJobBase; area: PlanRangeArea; clip: boolean }) => {
  const { job, area, clip } = piece;
  const lower = cutAndBelowMeshes(job.meshes, area.range);
  const atCut = job.hidden ? seamSpansAtCut(job.hidden, area.range.cutZ) : [];
  const cut = planCutPieceCut(lower, area, clip, atCut);
  return {
    regions: cut.regions.length,
    chains: cut.chains.length,
    outline: cut.outline?.length ?? 0,
    below: lower.map((m) => clipMeshToViewRange(m, area.range)).filter((m) => !!m).length,
    over: overheadMeshes(job.meshes, area.range).length,
    flight: flightMeshes(job.meshes, area.range).length,
  };
};
const isEmptyPiece = (p: ReturnType<typeof pieceProducts>): boolean => Object.values(p).every((v) => v === 0);

/** The plan cut of every storey: cached jobs == built jobs; pieces with the filter == without, less pieces that draw nothing. */
const planCutCheck = (m: SceneModel, label: string, hidden: Record<Id, boolean> = {}): { kept: number; dropped: number } => {
  let kept = 0;
  let dropped = 0;
  for (const levelId of Object.keys(m.levels)) {
    const jobs = planCutJobs(m, hidden, levelId);
    const full = planCutJobsFull(m, hidden, levelId);
    expect(jobs.map((j) => j.id), `${label} ${levelId} ids`).toEqual(full.map((j) => j.id));
    for (let i = 0; i < jobs.length; i++) expect(sameValue(jobs[i], full[i]), `${label} ${levelId} job ${jobs[i].id}`).toBe(true);
    const areas = planRangeAreas(m, levelId);
    planCutStoreyFilter.on = false;
    const all = planCutPieces(full, areas);
    planCutStoreyFilter.on = true;
    const filtered = planCutPieces(jobs, areas);
    const keys = new Set(filtered.map((p) => p.key));
    for (const p of all) {
      if (keys.has(p.key)) {
        kept++;
        continue;
      }
      dropped++;
      expect(isEmptyPiece(pieceProducts(p)), `${label} ${levelId} dropped piece ${p.key} draws something`).toBe(true);
    }
    expect(filtered.every((p) => all.some((q) => q.key === p.key && q.clip === p.clip)), `${label} ${levelId}`).toBe(true);
  }
  return { kept, dropped };
};

describe('stage 15: plan cut by storey', () => {
  it('cached plan cut jobs equal built ones, and the storey filter leaves out only pieces that draw nothing (medium fuzz)', () => {
    // A third storey and a plan region give out-of-range pieces on every storey.
    const fx = JSON.parse(serializeModel(model2d())) as SceneModel;
    const top = Object.values(fx.levels).sort((a, b) => b.elevation - a.elevation)[0];
    fx.levels['level-fx3'] = { ...top, id: 'level-fx3', name: 'Level 3', elevation: top.elevation + 6000 };
    // Half the placed objects lose their plan symbol, so their members are cut (placed member bodies);
    // a layer holds every third solid and wall, so a hidden layer changes the gather.
    Object.values(fx.groups).forEach((g, i) => {
      if (i % 2) delete g.planSymbol;
    });
    fx.layers = { ...fx.layers, 'layer-fx': { id: 'layer-fx', name: 'FX' } };
    Object.values(fx.extrusions).forEach((ex, i) => {
      if (i % 3 === 0) ex.layerId = 'layer-fx';
    });
    Object.values(fx.walls).forEach((w, i) => {
      if (i % 3 === 0) w.layerId = 'layer-fx';
    });
    s().loadJson(serializeModel(fx));
    const rnd = lcg(13);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const edits = fuzzEdits(rnd);
    let kept = 0;
    let dropped = 0;
    let checks = 0;
    const r0 = { ...planCutGatherStats };
    const kinds = new Set<string>();
    // Half the reads hide a layer that holds solids (the gather is kept per layer set).
    const layerId = 'layer-fx';
    expect(planCutJobs(s().model, {}, Object.keys(s().model.levels)[0]).some((j) => j.id.includes('/'))).toBe(true);
    for (let i = 0; i < 80; i++) {
      const [kind, run] = pick(edits);
      const before = s().model;
      if (!run() || s().model === before) continue;
      kinds.add(kind);
      if (i >= 40 && i % 2) continue;
      const hidden: Record<Id, boolean> = i % 3 === 0 && layerId ? { [layerId]: true } : {};
      if (i % 3 === 0) planCutCheck(s().model, `step ${i} ${kind} (all layers)`);
      const c = planCutCheck(s().model, `step ${i} ${kind}`, hidden);
      kept += c.kept;
      dropped += c.dropped;
      checks++;
    }
    expect(checks).toBeGreaterThan(30);
    for (const k of ['group move', 'wall move', 'solid move', 'stair move', 'level elevation', 'undo']) expect(kinds.has(k), k).toBe(true);
    expect(kept).toBeGreaterThan(0);
    expect(dropped).toBeGreaterThan(0);
    // Each published model was gathered once and reused for its other storeys.
    expect(planCutGatherStats.reused - r0.reused).toBeGreaterThan(planCutGatherStats.runs - r0.runs);
  }, 300_000);

  it('an unchanged wall or slab hands the cut the same mesh object on the next model', () => {
    s().loadJson(serializeModel(model2d()));
    const lv = Object.keys(s().model.levels)[0];
    const a = new Map(planCutJobs(s().model, {}, lv).map((j) => [j.id, j.meshes] as const));
    const w = Object.values(s().model.walls)[0];
    s().renameWall(w.id, 'renamed');
    const m = s().model;
    const b = planCutJobs(m, {}, lv);
    // Walls, slabs and placed member slabs come from the shared cache (revolves, stairs, roofs and railings are built).
    const cached = b.filter((j) => {
      const own = j.id.split('#')[0].split('/');
      return !!(m.walls[own[0]] || m.extrusions[own[0]] || (own[1] && m.extrusions[own[1]]));
    });
    expect(cached.length).toBeGreaterThan(40);
    // The renamed wall's record changed, so its body is rebuilt (the signature holds the record); the rest are kept.
    for (const j of cached) if (j.id !== w.id) expect(a.get(j.id)?.[0], j.id).toBe(j.meshes[0]);
  });
});

// ---------------------------------------------------------------- sections

describe('stage 15: section scenes from cached bodies and slices', () => {
  it('every section and elevation scene equals its uncached build along 50 seeded edits; unchanged bodies are not re-sliced', () => {
    s().loadJson(serializeModel(model2d()));
    const lines = () => Object.values(s().model.sectionLines);
    expect(lines().length).toBeGreaterThanOrEqual(5);
    const rnd = lcg(29);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const edits = fuzzEdits(rnd);
    const check = (label: string) => {
      const m = s().model;
      for (const line of lines()) {
        const got = buildSectionScene(m, line);
        sectionCaches.on = false;
        const want = buildSectionScene(m, line);
        sectionCaches.on = true;
        expect(sameValue(got, want), `${label} ${line.id}`).toBe(true);
      }
    };
    check('start');
    const st0 = { ...sectionSliceStats };
    let steps = 0;
    for (let i = 0; i < 50; i++) {
      const [kind, run] = pick(edits);
      const before = s().model;
      if (!run() || s().model === before) continue;
      steps++;
      check(`step ${i} ${kind}`);
    }
    expect(steps).toBeGreaterThan(35);
    // Most slices were reused (the edits leave most bodies alone); some were recomputed.
    expect(sectionSliceStats.reused - st0.reused).toBeGreaterThan(sectionSliceStats.computed - st0.computed);
    expect(sectionSliceStats.computed - st0.computed).toBeGreaterThan(50);
  }, 300_000);
});

describe('stage 15: the gate after an undo', () => {
  it('an undo re-renders only the views the undone step changed, though the step log cannot walk back past it', () => {
    s().loadJson(serializeModel(model2d()));
    const gated = (Object.values(s().model.annotations) as Annotation[]).filter(isGatedAnnotation);
    const gates = new Map(gated.map((a) => [a.id, annotationModelGate()] as const));
    const shown = new Map<string, SceneModel>();
    /** Views whose model changed (they would re-render), checking each kept one against the current inputs. */
    const step = (): string[] => {
      const m = s().model;
      const out: string[] = [];
      for (const a of gated) {
        const g = gates.get(a.id)!(m, m.annotations[a.id] as Annotation);
        if (g !== m) expect(viewInputs(g, a), a.id).toBe(viewInputs(m, a));
        if (shown.get(a.id) !== g) out.push(a.id);
        shown.set(a.id, g);
      }
      return out;
    };
    step();
    const w = Object.keys(s().model.walls)[0];
    s().startSelectionMove({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [w], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] } as never);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 500);
    s().commitMove();
    step();
    const pid = Object.values(s().model.parameters).find((p) => p.name === 'Storey wall height')!.id;
    s().setParameterValue(pid, s().model.parameters[pid].value + 10);
    const byParam = step();
    const p0 = annoGatePairStats.diffs;
    s().undo();
    const byUndo = step();
    // The views kept since before the move find no path in the step log (the undo replaced the
    // move's entry), so the gate diffed the two models: one diff for all of them.
    expect(annoGatePairStats.diffs - p0).toBe(1);
    expect(byParam.length).toBeGreaterThan(0);
    expect(byParam.length).toBeLessThan(gated.length / 2);
    expect([...byUndo].sort()).toEqual([...byParam].sort());
  });
});
