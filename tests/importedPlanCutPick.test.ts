// @vitest-environment jsdom
/**
 * Dev Note 9f6660f6: an imported tree (Eucalyptus) drawn on a storey plan by
 * the plan cut was neither highlighted on hover nor listed on Tab. The tree
 * belongs to the ground storey and stands on the terrain, high enough to sit
 * in the next storey's view range: the plan cut draws it there (it draws what
 * stands in the range, whichever storey it belongs to), but the hover only
 * offered elements of the active storey. What the plan cut draws, a footprint
 * pick offers, as the snaps already do (snapVisibility `drawnIds`).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  encodeMesh,
  importedContentRev,
  pickCandidatesAt,
  LEVEL_0_ID,
  type ImportedModel,
  type MeshData,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';

const INITIAL_STATE = useStore.getState();
const INITIAL_PLAN_CUT = useDisplayPrefs.getState().planCut;
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState({ planCut: INITIAL_PLAN_CUT });
});
const s = () => useStore.getState();

const GARAGE = 'garage';
const TREE = 'tree';
const AT: [number, number] = [500, 500];

/** A box `w` x `w` x `h` mm with its base corner at the origin (a trunk). */
const boxMesh = (w: number, h: number): MeshData => {
  const p: number[] = [];
  for (const z of [0, h]) for (const y of [0, w]) for (const x of [0, w]) p.push(x, y, z);
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  const idx: number[] = [];
  for (const [a, b, c, d] of quads) idx.push(a, b, c, a, c, d);
  return { positions: new Float32Array(p), indices: new Uint32Array(idx) };
};

/**
 * Ground storey at 0, a garage storey at 20 m. The tree is placed on the
 * ground storey (no `levelId`) and raised onto the terrain by its base
 * offset, so its 4 m trunk crosses the garage's cut (20 m + 1.2 m).
 */
const site = (over: Partial<ImportedModel> = {}): SceneModel => {
  const m = emptyModel();
  m.levels[GARAGE] = { id: GARAGE, name: 'GARAGE', elevation: 20000 } as never;
  m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Trees' };
  const parts = [{ mesh: encodeMesh(boxMesh(1000, 4000)) }];
  m.importedModelDefs.def = { id: 'def', fileName: 'Eucalyptus.glb', format: 'glb', parts, rev: importedContentRev(parts) };
  m.importedModels[TREE] = {
    id: TREE,
    name: 'Eucalyptus',
    defId: 'def',
    position: [0, 0],
    rotation: 0,
    baseOffset: 19500,
    layerId: 'L',
    ...over,
  };
  return m;
};

const load = (m: SceneModel, levelId = GARAGE, planCut = true) => {
  useStore.setState({ model: m, activeLevelId: levelId, hiddenLayerIds: {} });
  useDisplayPrefs.setState({ planCut });
};
const hoverKinds = (p: [number, number] = AT): string[] => {
  s().updateHoverAt(p, 50, [0, 0]);
  return s().hover?.candidates.map((c) => c.kind) ?? [];
};

describe('an imported model the plan cut draws is picked on that plan', () => {
  it('a tree of the ground storey, cut on the garage plan, is offered, highlighted and selected', () => {
    load(site());
    expect(hoverKinds()).toContain('importedModel');
    // Tab reaches it: cycle until it is the highlighted candidate.
    const n = s().hover!.candidates.length;
    for (let i = 0; i < n && s().hover!.candidates[s().hover!.index].kind !== 'importedModel'; i++) s().cycleHover();
    expect(s().hover!.candidates[s().hover!.index]).toEqual({ kind: 'importedModel', id: TREE });
    // The click commits through commitPick and selects the tree.
    s().commitPick(false, 0, 0);
    expect(s().selectedImportedModelId).toBe(TREE);
  });

  it('on its own storey it is offered as before', () => {
    load(site(), LEVEL_0_ID);
    expect(hoverKinds()).toContain('importedModel');
  });

  it('with the plan cut off, the garage plan does not draw it and does not offer it', () => {
    load(site(), GARAGE, false);
    expect(hoverKinds()).not.toContain('importedModel');
  });

  it('a tree wholly outside the garage range is not offered there', () => {
    load(site({ baseOffset: 0 }));
    expect(hoverKinds()).not.toContain('importedModel');
  });

  it('a tree on a hidden or locked layer is not offered', () => {
    load(site());
    useStore.setState({ hiddenLayerIds: { L: true } });
    expect(hoverKinds()).not.toContain('importedModel');
  });

  it('outside its footprint nothing is offered', () => {
    load(site());
    expect(hoverKinds([5000, 5000])).not.toContain('importedModel');
  });

  it('pickCandidatesAt takes the drawn set: without it the storey rule stands', () => {
    const m = site();
    const kinds = (drawnIds?: ReadonlySet<string>) =>
      pickCandidatesAt(m, AT, 50, null, null, GARAGE, { drawnIds }).map((r) => r.candidate.kind);
    expect(kinds()).not.toContain('importedModel');
    expect(kinds(new Set([TREE]))).toContain('importedModel');
  });
});
