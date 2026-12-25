// @vitest-environment jsdom
/**
 * The shared deps index (incremental scale, stage 5; core/deps/depsIndex.ts):
 *
 * - lookups through the index answer exactly what the table scans they
 *   replace answer, order included, on a fixture with duplicate owners and on
 *   every key of the medium stress project;
 * - only sealed tables (published by the store, or frozen) are served, so a
 *   table edited in place is always scanned;
 * - delta maintenance: after every step of a seeded edit fuzz through the
 *   store (commits, direct model sets, undo, redo, load), every relation of
 *   the new model equals a fresh build, and the delta path really ran;
 * - DerivedDirty: every annotation whose derived output (dimension ends and
 *   value, styles, tag text, point and storey, area labels) changed in a step
 *   is named, so nothing that reads through the index goes stale;
 * - the stair cutter query: stairwell rings through the cached cutters equal
 *   the per-call resolve on every solid, and follow stair and level edits.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { hosted, hostedOpenings } from './helpers/hostedOpening';
import { runCommitTransform, useStore } from '@state/store';
import { serializeModel, type Annotation, type DimensionAnno, type Id, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import {
  buildRelation,
  depsStats,
  firstInTableOrder,
  hasRelation,
  inTableOrder,
  isSealedTable,
  noteModelStep,
  relationIds,
  relationOf,
  relationSnapshot,
  sealModel,
} from '@core/deps/depsIndex';
import { ALL_RELATIONS, EXTRUSIONS_BY_PROFILE, OPENINGS_BY_WALL } from '@core/deps/relations';
import * as L from '@core/deps/lookups';
import { derivedDirty } from '@core/deps/derivedDirty';
import { identityChangeSet } from '@core/changeSet';
import { dimensionEndpoints, dimensionValue, extrusionAreaMm2, extrusionCentroid, resolveDimStyle, resolveDimTextStyle, resolveTextStyle, tagText } from '@core/annotation/measure';
import { elementTagText, tagTargetLevelId, tagTargetPoint } from '@core/annotation/annoKit';
import { stairwellRings } from '@core/slabs';
import { openingSpanPoints } from '@core/wall/openings';
import { sheetToSvg } from '@core/export/svg';
import { resolveHeight } from '@core/mesh/height';
import { changeLogEntries } from '@state/changeLog';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const mediumModel = generateStressProject('medium', 1);
const medium = serializeModel(mediumModel);

/** The same records in new, unsealed, unfrozen tables: every lookup scans. */
const unsealedCopy = (m: SceneModel): SceneModel => {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) o[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as object) } : v;
  return o as unknown as SceneModel;
};

/** A sealed copy with new table identities (the index builds fresh). */
const sealedCopy = (m: SceneModel): SceneModel => {
  const c = unsealedCopy(m);
  sealModel(c);
  return c;
};

const ids = (xs: readonly { id: Id }[] | undefined): Id[] | undefined => xs?.map((x) => x.id);

describe('deps index: sealing and order', () => {
  const fixture = (): SceneModel =>
    ({
      extrusions: {
        x2: { id: 'x2', outerProfileId: 'p9', holeProfileIds: ['p1'] },
        x1: { id: 'x1', outerProfileId: 'p1', holeProfileIds: [] },
        x3: { id: 'x3', outerProfileId: 'p3', holeProfileIds: ['p1', 'p1'] },
      },
      groups: { gB: { id: 'gB', defId: 'd1' }, gA: { id: 'gA', defId: 'd1' }, gC: { id: 'gC', defId: 'd2' } },
      componentDefs: { d2: { id: 'd2', memberIds: ['x1'] }, d1: { id: 'd1', memberIds: ['x1', 'x3'] } },
      openings: { o3: { id: 'o3', wallId: 'w1' }, o1: { id: 'o1', wallId: 'w2' }, o2: { id: 'o2', wallId: 'w1' } },
    }) as unknown as SceneModel;

  it('first match and filtered lists come back in table order, like the scans', () => {
    const m = fixture();
    const sealed = sealedCopy(m);
    for (const mm of [m, sealed]) {
      expect(L.extrusionOwningProfile(mm, 'p1')?.id).toBe('x2');
      expect(L.extrusionOwningProfile(mm, 'p3')?.id).toBe('x3');
      expect(L.extrusionOwningProfile(mm, 'nope')).toBeUndefined();
      expect(ids(L.groupsPlacingDef(mm, 'd1'))).toEqual(['gB', 'gA']);
      expect(L.firstGroupOfMember(mm, 'x1')?.id).toBe('gB');
      expect(L.firstGroupOfMember(mm, 'x3')?.id).toBe('gB');
      expect(L.firstGroupOfMember(mm, 'x2')).toBeUndefined();
      expect(ids(L.openingsOnWall(mm, 'w1'))).toEqual(['o3', 'o2']);
    }
    expect(relationIds(m, EXTRUSIONS_BY_PROFILE, 'p1')).toBeNull(); // unsealed: the caller scans
    expect([...(relationIds(sealed, EXTRUSIONS_BY_PROFILE, 'p1') ?? [])].sort()).toEqual(['x1', 'x2', 'x3']);
    expect(L.isGroupMemberIndexed(m, 'x1')).toBeNull();
    expect(L.isGroupMemberIndexed(sealed, 'x1')).toBe(true);
    expect(L.isGroupMemberIndexed(sealed, 'x2')).toBe(false);
    expect(firstInTableOrder(sealed.extrusions, ['x3', 'x1'])).toBe('x1');
    expect(inTableOrder(sealed.extrusions, ['x3', 'x1', 'x2'])).toEqual(['x2', 'x1', 'x3']);
  });

  it('serves frozen and store-published tables only; a table edited in place is scanned every time', () => {
    const m = fixture();
    expect(isSealedTable(m.extrusions)).toBe(false);
    // In place: a lookup, an edit, a lookup. Both scan, so the edit shows.
    expect(L.extrusionOwningProfile(m, 'p9')?.id).toBe('x2');
    (m.extrusions as Record<Id, { outerProfileId: Id }>).x2.outerProfileId = 'p8';
    expect(L.extrusionOwningProfile(m, 'p9')).toBeUndefined();
    expect(L.extrusionOwningProfile(m, 'p8')?.id).toBe('x2');
    Object.freeze(m.extrusions);
    expect(isSealedTable(m.extrusions)).toBe(true);
    expect(L.extrusionOwningProfile(m, 'p8')?.id).toBe('x2');
    expect(hasRelation(EXTRUSIONS_BY_PROFILE, m.extrusions)).toBe(true);
    // The store seals what it publishes.
    s().loadJson(medium);
    expect(isSealedTable(s().model.extrusions)).toBe(true);
    expect(isSealedTable(s().model.edges)).toBe(true);
  });

  it('a model published without a commit (setState, load, undo) is frozen at once: a write into it throws (review fix)', () => {
    // Before the fix the store sealed what it published but froze it only when
    // the next commit started, so an in-place write in that window threw
    // nowhere and left the index serving a stale relation.
    const m = fixture();
    useStore.setState({ model: m });
    const pub = s().model;
    expect(isSealedTable(pub.extrusions)).toBe(true);
    expect(Object.isFrozen(pub.extrusions)).toBe(true);
    expect(L.extrusionOwningProfile(pub, 'p9')?.id).toBe('x2');
    expect(() => {
      (pub.extrusions as Record<Id, unknown>).x9 = { id: 'x9', outerProfileId: 'p9' };
    }).toThrow(TypeError);
    expect(() => {
      (pub.extrusions as Record<Id, { outerProfileId: Id }>).x2.outerProfileId = 'p8';
    }).toThrow(TypeError);
    expect(L.extrusionOwningProfile(pub, 'p9')?.id).toBe('x2');
    // The same for a load and for the `{...model}` step a Space switch or undo publishes.
    s().loadJson(medium);
    expect(Object.isFrozen(s().model.walls)).toBe(true);
    useStore.setState({ model: { ...s().model, edges: { ...s().model.edges } } });
    expect(Object.isFrozen(s().model.edges)).toBe(true);
    expect(Object.isFrozen(s().model)).toBe(true);
  });

  it('a commit draft is never served by the index: a write inside the transform shows in the next lookup', () => {
    s().loadJson(medium);
    const base = s().model;
    const o = hosted(Object.values(base.openings ?? {})[0]);
    const before = L.openingsOnWall(base, o.wallId).map((x) => x.id);
    expect(before).toContain(o.id);
    let seen: { sealed: boolean; after: Id[]; elsewhere: Id[] } | null = null;
    runCommitTransform(base, (d) => {
      const sealed = isSealedTable(d.openings);
      hosted(d.openings![o.id]).wallId = 'w-elsewhere';
      seen = { sealed, after: L.openingsOnWall(d, o.wallId).map((x) => x.id), elsewhere: L.openingsOnWall(d, 'w-elsewhere').map((x) => x.id) };
      return d;
    }, []);
    expect(seen).toEqual({ sealed: false, after: before.filter((id) => id !== o.id), elsewhere: [o.id] });
    // The base is untouched and its relation still answers as before.
    expect(L.openingsOnWall(base, o.wallId).map((x) => x.id)).toEqual(before);
  });
});

describe('lookups through the index == the table scans (medium, every key)', () => {
  it('owners, groups, openings, solid ops and links', () => {
    const scan = unsealedCopy(mediumModel);
    const idx = sealedCopy(mediumModel);
    const profiles = Object.keys(mediumModel.profiles);
    const members = [...new Set(Object.values(mediumModel.componentDefs).flatMap((d) => d.memberIds)), 'nope'];
    let checks = 0;
    for (const p of profiles) {
      expect(L.extrusionOwningProfile(idx, p)).toBe(L.extrusionOwningProfile(scan, p));
      expect(L.filledRegionOwningProfile(idx, p)).toBe(L.filledRegionOwningProfile(scan, p));
      expect(L.terrainRegionOwningProfile(idx, p)).toEqual(L.terrainRegionOwningProfile(scan, p));
      expect(L.revolveOwningProfile(idx, p)).toBe(L.revolveOwningProfile(scan, p));
      checks += 4;
    }
    for (const id of members) {
      expect(L.firstGroupOfMember(idx, id)).toBe(L.firstGroupOfMember(scan, id));
      checks++;
    }
    for (const d of Object.keys(mediumModel.componentDefs)) {
      expect(L.groupsPlacingDef(idx, d)).toEqual(L.groupsPlacingDef(scan, d));
      checks++;
    }
    for (const w of Object.keys(mediumModel.walls)) {
      expect(L.openingsOnWall(idx, w)).toEqual(L.openingsOnWall(scan, w));
      checks++;
    }
    const solids = [...Object.keys(mediumModel.extrusions), ...Object.keys(mediumModel.walls), ...Object.keys(mediumModel.revolves)];
    for (const x of solids) {
      expect(L.solidOpsTargeting(idx, x)).toEqual(L.solidOpsTargeting(scan, x));
      expect(L.isSolidOpTarget(idx, x)).toBe(L.isSolidOpTarget(scan, x));
      expect(L.isSolidOpOperator(idx, x)).toBe(L.isSolidOpOperator(scan, x));
      checks += 3;
    }
    for (const e of Object.keys(mediumModel.edges)) {
      expect(L.linksWithReference(idx, e)).toEqual(L.linksWithReference(scan, e));
      expect(L.isEdgeLinkDependent(idx, e)).toBe(L.isEdgeLinkDependent(scan, e));
      checks += 2;
    }
    for (const p of Object.keys(mediumModel.parameters)) {
      expect(L.linksWithDistanceParameter(idx, p)).toEqual(L.linksWithDistanceParameter(scan, p));
      checks++;
    }
    expect(checks).toBeGreaterThan(3000);
    // The index answered (non-empty owners exist on medium).
    expect(profiles.some((p) => L.extrusionOwningProfile(idx, p))).toBe(true);
    expect(Object.keys(mediumModel.walls).some((w) => L.openingsOnWall(idx, w).length > 1)).toBe(true);
  });
});

/**
 * Every annotation's derived output (null for kinds the oracle does not cover)
 * and every opening's span on its wall, keyed `table/id`.
 */
const annoOutputs = (m: SceneModel): Map<string, string | null> => {
  const out = new Map<string, string | null>();
  for (const o of Object.values(m.openings ?? {})) out.set(`openings/${o.id}`, JSON.stringify(openingSpanPoints(m, o)));
  for (const a of Object.values(m.annotations) as Annotation[]) {
    let v: unknown = null;
    if (a.kind === 'dimension') v = [dimensionEndpoints(m, a), dimensionValue(m, a), resolveDimStyle(m, a), resolveDimTextStyle(m, a)];
    else if (a.kind === 'text') v = resolveTextStyle(m, a);
    else if (a.kind === 'elementTag') v = [elementTagText(m, a.target), tagTargetPoint(m, a.target), tagTargetLevelId(m, a.target)];
    else if (a.kind === 'area') v = [extrusionAreaMm2(m, a.extrusionId), extrusionCentroid(m, a.extrusionId)];
    else if (a.kind === 'tag') v = [tagText(m, a.extrusionId, a.field), extrusionCentroid(m, a.extrusionId)];
    out.set(`annotations/${a.id}`, v === null ? null : JSON.stringify(v));
  }
  return out;
};

describe('delta maintenance and DerivedDirty over a seeded edit fuzz (medium)', () => {
  it('every relation equals a fresh build after every step; every changed annotation output is named', () => {
    s().loadJson(medium);
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const m = (): SceneModel => s().model;
    let n = 0;
    const nid = (p: string) => `${p}_fz${n++}`;
    /** A direct model set (an identity-diffed step, as undo, load or a Space switch make). */
    const put = (patch: (mm: SceneModel) => Partial<SceneModel>) => useStore.setState({ model: { ...m(), ...patch(m()) } });
    const sel = (patch: Partial<Record<string, Id[]>>) =>
      ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
    const move = (patch: Partial<Record<string, Id[]>>, dx: number, dy: number) => {
      s().startSelectionMove(sel(patch));
      s().setMoveBase([0, 0]);
      s().setMoveDelta('x', dx);
      s().setMoveDelta('y', dy);
      s().commitMove();
    };
    const anchoredDims = () => (Object.values(m().annotations) as Annotation[]).filter((a): a is DimensionAnno => a.kind === 'dimension' && !!a.a.edgeId);
    const edits: Array<() => void> = [
      () => {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value + Math.round(rnd() * 60 - 30));
      },
      () => move({ wallIds: [pick(Object.keys(m().walls))] }, Math.round(rnd() * 400 - 200), Math.round(rnd() * 400 - 200)),
      () => {
        const d = anchoredDims();
        const e = d.length && rnd() < 0.7 ? pick(d).a.edgeId! : pick(Object.keys(m().edges));
        move({ edgeIds: [e] }, Math.round(rnd() * 200 - 100), Math.round(rnd() * 200 - 100));
      },
      () => move({ groupIds: [pick(Object.keys(m().groups))] }, 0, Math.round(rnd() * 300 - 150)),
      () => s().setWallHeight(pick(Object.keys(m().walls)), 2400 + Math.round(rnd() * 600)),
      () => s().renameWall(pick(Object.keys(m().walls)), `W${Math.floor(rnd() * 100)}`),
      () => s().setTagTemplate(pick(['wall', 'opening', 'room'] as const), rnd() < 0.3 ? null : `{name} ${Math.floor(rnd() * 9)}`),
      () => {
        const o = Object.values(m().openings ?? {});
        if (o.length > 3) s().deleteOpening(pick(o).id);
      },
      () => {
        const o = Object.values(m().openings ?? {});
        if (o.length) s().updateOpening(pick(o).id, { width: 700 + Math.round(rnd() * 300) });
      },
      () => s().setLevelElevation(pick(Object.keys(m().levels)), Math.round(rnd() * 9000)),
      () => {
        const st = Object.values(m().stairs ?? {});
        if (st.length) s().updateStair(pick(st).id, { baseOffset: Math.round(rnd() * 200), cutsSlabs: rnd() < 0.7 });
      },
      // Direct sets: an anchored dimension, a styled text note, styles, a rehosted opening,
      // a hole moved between solids, a member regrouped, a solid op, a deleted annotation.
      () => {
        const es = Object.values(m().edges);
        const e1 = pick(es);
        const e2 = pick(es);
        const id = nid('dim');
        const dimStyles = Object.keys(m().dimStyles ?? {});
        const textStyles = Object.keys(m().textStyles ?? {});
        const dim = {
          id,
          kind: 'dimension',
          dimType: pick(['linear', 'aligned'] as const),
          a: { edgeId: e1.id, end: 'start' },
          b: { edgeId: e2.id, end: 'end' },
          ...(rnd() < 0.6 && dimStyles.length ? { styleId: pick([...dimStyles, 'dangling']) } : {}),
          ...(rnd() < 0.4 && textStyles.length ? { textStyleId: pick(textStyles) } : {}),
        } as DimensionAnno;
        put((mm) => ({ annotations: { ...mm.annotations, [id]: dim } }));
      },
      () => {
        const id = nid('txt');
        const textStyles = Object.keys(m().textStyles ?? {});
        const styleId = textStyles.length && rnd() < 0.7 ? pick([...textStyles, 'dangling']) : undefined;
        put((mm) => ({ annotations: { ...mm.annotations, [id]: { id, kind: 'text', position: [0, 0], text: 'n', ...(styleId ? { styleId } : {}) } as Annotation } }));
      },
      () => {
        const id = nid('ts');
        put((mm) => ({ textStyles: { ...mm.textStyles, [id]: { id, name: id, height: 200 + Math.round(rnd() * 200), color: '#123456' } } }));
      },
      () => {
        const ts = Object.values(m().textStyles);
        const t = pick(ts);
        put((mm) => ({ textStyles: { ...mm.textStyles, [t.id]: { ...t, height: t.height + 10 } } }));
      },
      () => {
        const id = nid('ds');
        const base = Object.values(m().dimStyles ?? {})[0];
        const textStyles = Object.keys(m().textStyles);
        put((mm) => ({ dimStyles: { ...mm.dimStyles, [id]: { ...base, id, name: id, ...(textStyles.length ? { textStyleId: pick(textStyles) } : {}) } } }));
      },
      () => {
        const ds = Object.values(m().dimStyles ?? {});
        const d = pick(ds);
        const textStyles = Object.keys(m().textStyles);
        put((mm) => ({ dimStyles: { ...mm.dimStyles, [d.id]: { ...d, lineWidth: d.lineWidth + 0.1, ...(textStyles.length && rnd() < 0.5 ? { textStyleId: pick(textStyles) } : {}) } } }));
      },
      () => {
        const os = hostedOpenings(m());
        const walls = Object.keys(m().walls);
        if (!os.length) return;
        const o = pick(os);
        put((mm) => ({ openings: { ...mm.openings, [o.id]: { ...o, wallId: pick(walls) } } }));
      },
      () => {
        const xs = Object.values(m().extrusions).filter((x) => x.holeProfileIds.length === 0);
        const a = pick(xs);
        const b = pick(xs);
        if (a.id === b.id) return;
        // b's outline also listed as a hole of a: a profile with two owners (order decides).
        put((mm) => ({ extrusions: { ...mm.extrusions, [a.id]: { ...a, holeProfileIds: [b.outerProfileId] } } }));
      },
      () => {
        const defs = Object.values(m().componentDefs).filter((d) => d.memberIds.length > 1);
        if (!defs.length) return;
        const d = pick(defs);
        const to = pick(Object.values(m().componentDefs));
        const member = d.memberIds[0];
        put((mm) => ({
          componentDefs: {
            ...mm.componentDefs,
            [d.id]: { ...d, memberIds: d.memberIds.slice(1) },
            [to.id]: { ...(to.id === d.id ? { ...d, memberIds: d.memberIds.slice(1) } : to), memberIds: [...(to.id === d.id ? d.memberIds.slice(1) : to.memberIds), member] },
          },
        }));
      },
      () => {
        const gs = Object.values(m().groups);
        const g = pick(gs);
        put((mm) => ({ groups: { ...mm.groups, [g.id]: { ...g, defId: pick(Object.keys(mm.componentDefs)) } } }));
      },
      () => {
        const id = nid('op');
        const xs = Object.keys(m().extrusions);
        put((mm) => ({ solidOps: { ...mm.solidOps, [id]: { id, operation: 'subtract', targetId: pick(xs), operatorIds: [pick(xs), pick(xs)] } as never } }));
      },
      () => {
        // An area label or a slab tag on a solid (they read its outline edges and stairwells).
        const x = pick(Object.keys(m().extrusions));
        const id = nid('area');
        const a = rnd() < 0.5 ? { id, kind: 'area', extrusionId: x } : { id, kind: 'tag', extrusionId: x, position: [0, 0], field: pick(['level', 'height', 'area'] as const) };
        put((mm) => ({ annotations: { ...mm.annotations, [id]: a as Annotation } }));
      },
      () => {
        // Move an edge of a solid that carries a label.
        const labelled = (Object.values(m().annotations) as Annotation[]).filter((a): a is Annotation & { extrusionId: Id } => a.kind === 'area' || a.kind === 'tag');
        if (!labelled.length) return;
        const ex = m().extrusions[pick(labelled).extrusionId];
        const p = ex && m().profiles[ex.outerProfileId];
        if (p) move({ edgeIds: [pick(p.edgeIds)] }, Math.round(rnd() * 200 - 100), Math.round(rnd() * 200 - 100));
      },
      () => {
        const as = Object.keys(m().annotations);
        const id = pick(as);
        put((mm) => {
          const next = { ...mm.annotations };
          delete next[id];
          return { annotations: next };
        });
      },
    ];

    const fresh0 = { ...depsStats };
    let steps = 0;
    let checkedSteps = 0;
    let dirtyHits = 0;
    const misses: string[] = [];
    let prev = m();
    let prevOut = annoOutputs(prev);
    // Build every relation on the start model, so later steps derive by delta.
    for (const spec of ALL_RELATIONS) relationOf(spec, (prev as unknown as Record<string, Record<string, unknown>>)[spec.table] ?? {});
    const check = (label: string, lookups: boolean) => {
      const next = m();
      if (next === prev) return;
      steps++;
      const entry = changeLogEntries()[changeLogEntries().length - 1];
      const changes = entry?.changes ?? identityChangeSet(prev, next);
      // DerivedDirty oracle: an unchanged annotation whose output changed must be named.
      const dirty = derivedDirty(prev, next, changes).tables;
      const nextOut = annoOutputs(next);
      for (const [key, out] of nextOut) {
        if (out === null || !prevOut.has(key) || prevOut.get(key) === out) continue;
        const [table, id] = key.split('/');
        if (dirty.get(table)?.has(id)) dirtyHits++;
        else misses.push(`${label}: ${key} (${table === 'annotations' ? (next.annotations[id] as Annotation).kind : 'opening'}) changed but is not in DerivedDirty`);
      }
      // Delta == fresh, on every relation (skipped on some steps, so pending chains collapse).
      if (lookups) {
        checkedSteps++;
        for (const spec of ALL_RELATIONS) {
          const t = (next as unknown as Record<string, Record<string, unknown> | undefined>)[spec.table];
          if (!t) continue;
          expect(isSealedTable(t)).toBe(true);
          const got = relationSnapshot(relationOf(spec, t));
          const want = relationSnapshot(buildRelation(spec, t));
          if (JSON.stringify(got) !== JSON.stringify(want)) misses.push(`${label}: relation ${spec.name} differs from a fresh build`);
        }
      }
      prev = next;
      prevOut = nextOut;
    };
    for (let i = 0; i < 160; i++) {
      const e = pick(edits);
      const label = `step ${i} (edit ${edits.indexOf(e)})`;
      e();
      check(label, i % 4 !== 3);
      if (i % 20 === 19) {
        s().undo();
        check(`${label} undo`, true);
        s().undo();
        check(`${label} undo 2`, true);
        s().redo();
        check(`${label} redo`, true);
      }
    }
    // A load is opaque: everything rebuilds fresh and still agrees.
    s().loadJson(s().exportJson());
    check('reload', true);
    expect(misses).toEqual([]);
    expect(steps).toBeGreaterThan(120);
    expect(checkedSteps).toBeGreaterThan(90);
    expect(dirtyHits).toBeGreaterThan(20);
    // The delta path did the work: most relations after the first step were derived, not rebuilt.
    expect(depsStats.delta - fresh0.delta).toBeGreaterThan(200);
    expect(depsStats.delta - fresh0.delta).toBeGreaterThan(depsStats.fresh - fresh0.fresh);
  });

  it('noteModelStep ignores an opaque step and a step whose predecessor built nothing', () => {
    const a = sealedCopy(mediumModel);
    relationOf(OPENINGS_BY_WALL, a.openings!);
    const o = Object.values(a.openings!)[0];
    const b = { ...a, openings: { ...a.openings, [o.id]: { ...o, wallId: 'elsewhere' } } } as SceneModel;
    const before = { ...depsStats };
    noteModelStep(a, b, { tables: new Map([['openings', new Set([o.id])]]), top: new Set(['openings']), opaque: true });
    relationOf(OPENINGS_BY_WALL, b.openings!);
    expect(depsStats.fresh - before.fresh).toBe(1);
    const c = { ...b, openings: { ...b.openings, [o.id]: { ...o, wallId: 'again' } } } as SceneModel;
    noteModelStep(b, c, identityChangeSet(b, c));
    relationOf(OPENINGS_BY_WALL, c.openings!);
    expect(depsStats.delta - before.delta).toBe(1);
    expect(relationIds(c, OPENINGS_BY_WALL, 'again')).toEqual([o.id]);
    expect(relationIds(c, OPENINGS_BY_WALL, 'elsewhere')).toEqual([]);
  });

  it('steps with no lookup in between chain onto the last built relation (one delta, equal to a fresh build)', () => {
    const a = sealedCopy(mediumModel);
    relationOf(OPENINGS_BY_WALL, a.openings!);
    const [o1, o2] = Object.values(a.openings!);
    const step = (from: SceneModel, patch: Record<Id, unknown>): SceneModel => {
      const to = { ...from, openings: { ...from.openings, ...patch } } as SceneModel;
      for (const [id, v] of Object.entries(patch)) if (v === undefined) delete (to.openings as Record<Id, unknown>)[id];
      noteModelStep(from, to, identityChangeSet(from, to));
      return to;
    };
    const b = step(a, { [o1.id]: { ...o1, wallId: 'wB' } });
    const c = step(b, { [o1.id]: { ...o1, wallId: 'wC' }, [o2.id]: undefined, added: { ...o2, id: 'added', wallId: o1.wallId } });
    const d = step(c, { [o2.id]: { ...o2, wallId: 'wD' } });
    expect(hasRelation(OPENINGS_BY_WALL, b.openings!)).toBe(false);
    expect(hasRelation(OPENINGS_BY_WALL, c.openings!)).toBe(false);
    const before = { ...depsStats };
    const got = relationSnapshot(relationOf(OPENINGS_BY_WALL, d.openings!));
    expect(depsStats.delta - before.delta).toBe(1);
    expect(depsStats.fresh - before.fresh).toBe(0);
    expect(got).toEqual(relationSnapshot(buildRelation(OPENINGS_BY_WALL, d.openings!)));
    expect(got.wC).toEqual([o1.id]);
    expect(got.wB).toBeUndefined();
    expect(got.wD).toEqual([o2.id]);
  });

  it('the delta guard can fail: a ChangeSet that misses a changed record gives a relation unlike a fresh build', () => {
    const a = sealedCopy(mediumModel);
    relationOf(OPENINGS_BY_WALL, a.openings!);
    const o = Object.values(a.openings!)[0];
    const b = { ...a, openings: { ...a.openings, [o.id]: { ...o, wallId: 'moved' } } } as SceneModel;
    // The lying ChangeSet lists the table but not the record.
    noteModelStep(a, b, { tables: new Map([['openings', new Set(['other'])]]), top: new Set(['openings']), opaque: false });
    const got = relationSnapshot(relationOf(OPENINGS_BY_WALL, b.openings!));
    const want = relationSnapshot(buildRelation(OPENINGS_BY_WALL, b.openings!));
    expect(got).not.toEqual(want);
  });
});

describe('printed sheets through the index == through the scans (the stage 5 golden guard)', () => {
  it('every medium sheet serialises to the same SVG bytes, with a slab cut by a stair', () => {
    s().loadJson(medium);
    const stairId = Object.keys(s().model.stairs ?? {})[0];
    s().updateStair(stairId, { cutsSlabs: true });
    const m = s().model;
    const sheets = Object.keys(m.sheets);
    expect(sheets.length).toBeGreaterThan(0);
    let bytes = 0;
    for (const id of sheets) {
      const fast = sheetToSvg(sealedCopy(m), id);
      const slow = sheetToSvg(unsealedCopy(m), id);
      expect(fast).toBe(slow);
      bytes += fast.length;
    }
    expect(bytes).toBeGreaterThan(10_000);
  });
});

describe('stair cutter query', () => {
  const ringsOf = (m: SceneModel) => Object.values(m.extrusions).map((ex) => stairwellRings(m, ex, resolveHeight(m, ex)));

  it('cached cutters give the same rings as the per-call resolve on every solid, and follow stair and level edits', () => {
    s().loadJson(medium);
    const stairId = Object.keys(s().model.stairs ?? {})[0];
    expect(stairId).toBeTruthy();
    // Make the stair cut slabs so medium has rings at all.
    s().updateStair(stairId, { cutsSlabs: true });
    const check = () => {
      const m = s().model;
      const fast = ringsOf(m);
      expect(fast).toEqual(ringsOf(unsealedCopy(m)));
      return fast.filter((r) => r.length > 0).length;
    };
    expect(check()).toBeGreaterThan(0);
    s().updateStair(stairId, { baseOffset: 150 });
    check();
    const lv = Object.values(s().model.levels).sort((a, b) => a.elevation - b.elevation)[1];
    s().setLevelElevation(lv.id, lv.elevation + 250);
    check();
    s().undo();
    check();
    s().updateStair(stairId, { cutsSlabs: false });
    check();
  });
});
