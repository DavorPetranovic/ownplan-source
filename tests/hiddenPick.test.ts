// @vitest-environment jsdom
/**
 * What is not drawn is not picked (2026-11-21 review, action 5): an element on a
 * hidden layer, or of a status the renovation filter hides, is not offered by
 * the hover, not box-selected, and so not deleted. Every selectable kind is
 * enumerated from the selection table, so a new kind must state its case here.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  entitiesInRect,
  isRenoHidden,
  renoContext,
  renoHiddenCandidate,
  LEVEL_0_ID,
  type Annotation,
  type PickCandidate,
  type RenoContext,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { SELECTION_TABLE, type UnitKind } from '@state/selectionTable';
import { setTextNoteBox, textNoteBoxes } from '@state/textNoteBoxes';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  textNoteBoxes.clear();
});
const s = () => useStore.getState();
const kindsAt = (p: [number, number]) => {
  s().updateHoverAt(p, 50, [0, 0]);
  return s().hover?.candidates.map((c) => c.kind) ?? [];
};

const base = (): SceneModel => {
  const m = emptyModel();
  m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Off' };
  return m;
};
const wall = (id: string, extra: object = {}) => ({
  id, name: id, baseline: [[0, 0], [4000, 0]], justification: 'center', thickness: 200, levelId: LEVEL_0_ID, ...extra,
});
const load = (m: SceneModel, patch: object = {}) =>
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: { L: true }, ...patch });

describe('hover skips what a hidden layer hides', () => {
  it('a text note on a hidden layer leaves the click to the wall below it', () => {
    const m = base();
    m.walls.w = wall('w') as never;
    m.annotations.t = { id: 't', kind: 'text', position: [2000, 0], text: 'x', layerId: 'L' } as never;
    load(m);
    setTextNoteBox('t', 1200, 300);
    const kinds = kindsAt([2000, 0]);
    expect(kinds).not.toContain('text');
    expect(kinds).toContain('wall');
    // Layer on again: the note is the pick.
    useStore.setState({ hiddenLayerIds: {} });
    expect(kindsAt([2000, 0])[0]).toBe('text');
  });

  it('a wall on a hidden layer offers neither its body nor its baseline run', () => {
    const m = base();
    m.walls.w = wall('w', { layerId: 'L' }) as never;
    load(m);
    expect(kindsAt([2000, 0])).toEqual([]);
  });

  it('the corner of a line on a hidden layer is not offered, a shared corner still is', () => {
    const m = base();
    m.edges.a = { id: 'a', start: [0, 0], end: [1000, 0], profileId: 'pa' } as never;
    m.profiles.pa = { id: 'pa', type: 'openPath', edgeIds: ['a'], levelId: LEVEL_0_ID, layerId: 'L' } as never;
    load(m);
    expect(kindsAt([1000, 0])).toEqual([]);
    const m2 = structuredClone(m);
    m2.edges.b = { id: 'b', start: [1000, 0], end: [1000, 1000], profileId: 'pb' } as never;
    m2.profiles.pb = { id: 'pb', type: 'openPath', edgeIds: ['b'], levelId: LEVEL_0_ID } as never;
    load(m2);
    expect(kindsAt([1000, 0])).toContain('vertex');
  });

  it('a spot level, site mark and dimension on a hidden layer are not offered', () => {
    const m = base();
    m.annotations.s = { id: 's', kind: 'spotLevel', position: [0, 0], layerId: 'L', levelId: LEVEL_0_ID } as never;
    m.annotations.p = { id: 'p', kind: 'siteMark', mark: 'pit', points: [[0, 0]], layerId: 'L', levelId: LEVEL_0_ID } as never;
    load(m);
    expect(kindsAt([0, 0])).toEqual([]);
    useStore.setState({ hiddenLayerIds: {} });
    expect(kindsAt([0, 0])).toEqual(expect.arrayContaining(['dimension', 'siteMark']));
  });
});

describe('a box selection skips what is hidden', () => {
  const annos: Record<string, object> = {
    text: { kind: 'text', text: 'x' },
    keynote: { kind: 'keynote', noteId: 'k' },
    legend: { kind: 'legend', entries: [] },
    revisionCloud: { kind: 'revisionCloud', outline: [[0, 0], [100, 0], [100, 100]] },
    elementTag: { kind: 'elementTag', target: { kind: 'wall', id: 'w' } },
    spotLevel: { kind: 'spotLevel' },
    siteMark: { kind: 'siteMark', mark: 'pit', points: [[0, 0]] },
  };
  const boxed = (a: object, hidden: Record<string, boolean>) => {
    const m = base();
    m.annotations.a = { id: 'a', position: [0, 0], levelId: LEVEL_0_ID, ...a } as unknown as Annotation;
    return entitiesInRect(m, [-500, -500], [500, 500], 'crossing', null, LEVEL_0_ID, hidden).annotationIds;
  };
  for (const [kind, a] of Object.entries(annos)) {
    it(`${kind}: not on a hidden layer, not on another storey`, () => {
      expect(boxed(a, {})).toEqual(['a']);
      expect(boxed({ ...a, layerId: 'L' }, { L: true })).toEqual([]);
      expect(boxed({ ...a, levelId: 'level-9' }, {})).toEqual([]);
    });
  }
});

describe('renoHiddenCandidate knows every selectable kind', () => {
  type Case = { put: (m: SceneModel, el: object) => void; candidates: PickCandidate[] } | 'no status';
  const anno = (kind: string) => (m: SceneModel, el: object) => {
    (m.annotations as Record<string, unknown>)[kind] = { ...el, id: kind, kind };
  };
  const into = (table: keyof SceneModel, id = 'x') => (m: SceneModel, el: object) => {
    const rec = ((m as unknown as Record<string, Record<string, unknown>>)[table as string] ??= {});
    rec[id] = { ...el, id };
  };
  const CASES: Record<UnitKind, Case> = {
    link: 'no status',
    solidOp: 'no status',
    plane: 'no status',
    sectionLine: 'no status',
    planRegion: 'no status',
    // An underlay carries no renovation status (it is a picture to trace over).
    reference: 'no status',
    group: { put: into('groups'), candidates: [{ kind: 'group', id: 'x' }] },
    extrusion: { put: into('extrusions'), candidates: [{ kind: 'face', id: 'x' }] },
    terrain: {
      put: (m, el) => into('terrains')(m, { ...el, boundary: [], regions: {}, points: {}, contours: {} }),
      candidates: [{ kind: 'terrain', id: 'x' }, { kind: 'spot', terrainId: 'x', id: 'p' }, { kind: 'region', terrainId: 'x', id: 'r' }],
    },
    wall: {
      put: into('walls'),
      candidates: [
        { kind: 'wall', id: 'x' },
        { kind: 'wallSegment', wallId: 'x', segIndex: 0 },
        { kind: 'wallVertex', wallId: 'x', index: 0, wallIds: ['x'] },
      ],
    },
    revolve: { put: into('revolves'), candidates: [{ kind: 'revolve', id: 'x' }] },
    importedModel: { put: into('importedModels'), candidates: [{ kind: 'importedModel', id: 'x' }] },
    sweep: { put: into('sweeps'), candidates: [{ kind: 'sweep', id: 'x' }] },
    loft: { put: into('lofts'), candidates: [{ kind: 'loft', id: 'x' }] },
    freeform: { put: into('freeforms'), candidates: [{ kind: 'freeform', id: 'x' }, { kind: 'freeformFace', id: 'x', face: 0 }, { kind: 'freeformEdge', id: 'x', a: 0, b: 1 }] },
    plant: { put: into('plants'), candidates: [{ kind: 'plant', id: 'x' }] },
    lamp: { put: into('lamps'), candidates: [{ kind: 'lamp', id: 'x' }] },
    plantingArea: { put: into('plantingAreas'), candidates: [{ kind: 'plantingArea', id: 'x' }] },
    annotation: {
      put: (m, el) => (['dimension', 'siteMark', 'text'] as const).forEach((k) => anno(k)(m, el)),
      candidates: [{ kind: 'dimension', id: 'dimension' }, { kind: 'siteMark', id: 'siteMark' }, { kind: 'text', id: 'text' }],
    },
    filledRegion: { put: into('filledRegions'), candidates: [{ kind: 'filledRegion', id: 'x' }] },
    // A door or window has no status of its own: it goes with its wall.
    opening: {
      put: (m, el) => {
        into('walls', 'host')(m, el);
        into('openings')(m, { wallId: 'host' });
      },
      candidates: [{ kind: 'opening', id: 'x' }],
    },
    stair: { put: into('stairs'), candidates: [{ kind: 'stair', id: 'x' }] },
    structural: { put: into('structuralMembers'), candidates: [{ kind: 'structural', id: 'x' }] },
    room: { put: into('rooms'), candidates: [{ kind: 'room', id: 'x' }] },
    roof: { put: into('roofs'), candidates: [{ kind: 'roof', id: 'x' }] },
    railing: { put: into('railings'), candidates: [{ kind: 'railing', id: 'x' }] },
  };
  const noDemolition = (m: SceneModel): RenoContext => {
    m.renovationFilters.f = { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' } };
    return renoContext(m, 'f')!;
  };

  for (const { kind } of SELECTION_TABLE) {
    it(kind, () => {
      const c = CASES[kind];
      expect(c, `no case for selection kind "${kind}"`).toBeDefined();
      if (c === 'no status') return;
      const gone = emptyModel();
      c.put(gone, { renovation: 'demolition' });
      const kept = emptyModel();
      c.put(kept, {});
      for (const cand of c.candidates) {
        expect(renoHiddenCandidate(gone, noDemolition(gone), cand), `${cand.kind} demolished`).toBe(true);
        expect(renoHiddenCandidate(kept, noDemolition(kept), cand), `${cand.kind} existing`).toBe(false);
      }
    });
  }

  it('a demolished stair is not picked in the Proposed view', () => {
    const m = base();
    const ctx = noDemolition(m);
    load(m, { hiddenLayerIds: {}, activeRenovationFilterId: 'f' });
    const id = s().addStair({ position: [0, 0] });
    const m2 = structuredClone(s().model);
    m2.stairs![id].renovation = 'demolition';
    const at: [number, number] = [0, 0];
    const under = () => [0, 300, 600, 900].flatMap((d) => [[at[0] + d, at[1] + 300], [at[0] + 300, at[1] + d]]).flatMap((p) => kindsAt(p as [number, number]));
    expect(under()).toContain('stair');
    useStore.setState({ model: m2 });
    expect(isRenoHidden(m2.stairs![id], ctx)).toBe(true);
    expect(under()).not.toContain('stair');
  });
});
