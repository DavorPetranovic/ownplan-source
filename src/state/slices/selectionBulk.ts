/**
 * Multi-object (marquee) selection editing.
 *
 * The single-object property panel edits one element through the per-kind
 * actions (`assignPenToSelection`, `setExtrusionMaterial`, …). A marquee can
 * select many elements of many kinds at once (`multiSelection` + `selectedEdgeIds`),
 * and the grouped properties panel needs to push one attribute across the whole
 * set — or one kind of it — in a **single** undo step. These bulk setters do
 * exactly that: read the current selection, optionally narrow to one kind, and
 * write every matching record inside one `commit()`.
 *
 * Walls/terrains/groups have no dedicated per-attribute setter (their bodies are
 * derived), so we write the record fields directly here; edges and solids mirror
 * what the single-selection actions do.
 */
import type { Id, SceneModel } from '@core/index';
import type { AppState, SelectableKind } from '../store';
import type { StoreSlice } from './types';

type SelectionBulkSlice = Pick<
  AppState,
  | 'assignSelectionPen'
  | 'assignSelectionLineType'
  | 'assignSelectionMaterial'
  | 'assignSelectionFill'
  | 'assignSelectionLevel'
  | 'assignSelectionLayer'
  | 'assignSelectionTextStyle'
  | 'assignSelectionTextSpace'
>;

/** Whether a kind is in scope given an optional single-kind filter. */
const want = (only: SelectableKind | undefined, kind: SelectableKind): boolean => !only || only === kind;

export const createSelectionBulkSlice: StoreSlice<SelectionBulkSlice> = (_set, get, commit) => {
  /** Ids of one object kind in the current multi-selection. */
  const idsOf = (kind: Exclude<SelectableKind, 'edge'>): Id[] =>
    get().multiSelection.filter((r) => r.kind === kind).map((r) => r.id);

  /** Set or clear an optional id attribute on a record (null clears → inherit). */
  const put = <T, K extends keyof T>(rec: T | undefined, key: K, value: Id | null): void => {
    if (!rec) return;
    const r = rec as unknown as Partial<Record<K, Id>>;
    if (value) r[key] = value;
    else delete r[key];
  };

  /**
   * The held lathe solids, imported models, stairs, beams and columns, rooms,
   * roofs and railings (each carries a home storey and a layer), narrowed to
   * one kind when `only` names one. Live records of `m`.
   */
  const placedOf = (m: SceneModel, only: SelectableKind | undefined): { levelId?: Id; layerId?: Id }[] => {
    const tables: [Exclude<SelectableKind, 'edge'>, Record<Id, { levelId?: Id; layerId?: Id }> | undefined][] = [
      ['revolve', m.revolves],
      ['importedModel', m.importedModels],
      ['stair', m.stairs],
      ['structural', m.structuralMembers],
      ['room', m.rooms],
      ['roof', m.roofs],
      ['railing', m.railings],
      ['freeform', m.freeforms],
      ['plant', m.plants],
      ['plantingArea', m.plantingAreas],
      ['lamp', m.lamps],
    ];
    const out: { levelId?: Id; layerId?: Id }[] = [];
    for (const [kind, table] of tables) {
      if (!want(only, kind)) continue;
      for (const id of idsOf(kind)) if (table?.[id]) out.push(table[id]);
    }
    return out;
  };

  return {
    assignSelectionPen: (penId, only) =>
      commit((m) => {
        if (want(only, 'edge')) for (const id of get().selectedEdgeIds) put(m.edges[id], 'penId', penId);
        if (want(only, 'extrusion')) for (const id of idsOf('extrusion')) put(m.extrusions[id], 'penId', penId);
        if (want(only, 'wall')) for (const id of idsOf('wall')) put(m.walls[id], 'penId', penId);
        if (want(only, 'terrain')) for (const id of idsOf('terrain')) put(m.terrains[id], 'penId', penId);
        return m;
      }),

    assignSelectionLineType: (lineTypeId, only) =>
      commit((m) => {
        if (want(only, 'edge')) for (const id of get().selectedEdgeIds) put(m.edges[id], 'lineTypeId', lineTypeId);
        if (want(only, 'extrusion')) for (const id of idsOf('extrusion')) put(m.extrusions[id], 'lineTypeId', lineTypeId);
        if (want(only, 'wall')) for (const id of idsOf('wall')) put(m.walls[id], 'lineTypeId', lineTypeId);
        if (want(only, 'terrain')) for (const id of idsOf('terrain')) put(m.terrains[id], 'lineTypeId', lineTypeId);
        return m;
      }),

    assignSelectionMaterial: (materialId, only) =>
      commit((m) => {
        if (want(only, 'extrusion')) for (const id of idsOf('extrusion')) put(m.extrusions[id], 'materialId', materialId);
        if (want(only, 'wall')) for (const id of idsOf('wall')) put(m.walls[id], 'materialId', materialId);
        if (want(only, 'terrain')) for (const id of idsOf('terrain')) put(m.terrains[id], 'materialId', materialId);
        return m;
      }),

    assignSelectionFill: (fillId, only) =>
      commit((m) => {
        if (want(only, 'extrusion')) for (const id of idsOf('extrusion')) put(m.extrusions[id], 'fillId', fillId);
        if (want(only, 'wall')) for (const id of idsOf('wall')) put(m.walls[id], 'fillId', fillId);
        if (want(only, 'terrain')) for (const id of idsOf('terrain')) put(m.terrains[id], 'fillId', fillId);
        if (want(only, 'filledRegion')) for (const id of idsOf('filledRegion')) put(m.filledRegions[id], 'fillId', fillId);
        return m;
      }),

    assignSelectionLevel: (levelId, only) => {
      if (!get().model.levels[levelId]) return;
      commit((m) => {
        if (want(only, 'extrusion')) for (const id of idsOf('extrusion')) { const ex = m.extrusions[id]; if (ex) ex.levelId = levelId; }
        if (want(only, 'wall')) for (const id of idsOf('wall')) { const w = m.walls[id]; if (w) w.levelId = levelId; }
        if (want(only, 'terrain')) for (const id of idsOf('terrain')) { const t = m.terrains[id]; if (t) t.levelId = levelId; }
        if (want(only, 'group')) for (const id of idsOf('group')) { const g = m.groups[id]; if (g) g.levelId = levelId; }
        if (want(only, 'filledRegion')) for (const id of idsOf('filledRegion')) { const f = m.filledRegions[id]; if (f) f.levelId = levelId; }
        for (const el of placedOf(m, only)) el.levelId = levelId;
        return m;
      });
    },

    assignSelectionLayer: (layerId, only) =>
      commit((m) => {
        if (want(only, 'extrusion')) for (const id of idsOf('extrusion')) put(m.extrusions[id], 'layerId', layerId);
        if (want(only, 'wall')) for (const id of idsOf('wall')) put(m.walls[id], 'layerId', layerId);
        if (want(only, 'group')) for (const id of idsOf('group')) put(m.groups[id], 'layerId', layerId);
        if (want(only, 'terrain')) for (const id of idsOf('terrain')) put(m.terrains[id], 'layerId', layerId);
        if (want(only, 'filledRegion')) for (const id of idsOf('filledRegion')) put(m.filledRegions[id], 'layerId', layerId);
        for (const el of placedOf(m, only)) put(el, 'layerId', layerId);
        return m;
      }),

    assignSelectionTextStyle: (styleId) =>
      commit((m) => {
        for (const id of idsOf('annotation')) {
          const a = m.annotations[id];
          if (a && a.kind === 'text') a.styleId = styleId;
        }
        return m;
      }),

    assignSelectionTextSpace: (space) =>
      commit((m) => {
        for (const id of idsOf('annotation')) {
          const a = m.annotations[id];
          if (a && a.kind === 'text') a.space = space;
        }
        return m;
      }),
  };
};
