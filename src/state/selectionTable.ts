/**
 * The selection table (gap G35): one row per element kind that can be selected
 * as a whole unit, and one record, `AppState.selection = { kind, id }`, naming
 * the unit selected now.
 *
 * Before this table every kind owned a hand-wired `selected*Id` field, and
 * every new kind had to be threaded through the clear list, the Properties
 * panel, the palette dispatcher, Delete, the Selection counts and the
 * Navigator by hand. The table holds what those places need to know about a
 * kind, so they iterate it instead of naming kinds one by one.
 *
 * Compatibility: the old `selected*Id` fields stay, as mirrors of the record.
 * `syncSelectionPatch` runs inside every store `set` (see `withSelectionSync`
 * in store.ts) and keeps the two in step both ways:
 *  - writing the record (`select(kind, id)`, or `set({ selection })`) sets the
 *    kind's mirror and clears the others;
 *  - writing a mirror field the old way (`set({ ...clearedSelection(),
 *    selectedWallId: id })`, a test's `setState`) re-derives the record.
 * A write can still leave two single slots filled at once (a revolve and an
 * imported model); the record then names the first in table order and both
 * mirrors stay as written, so behaviour is unchanged.
 *
 * Edges (`selectedEdgeIds`), a picked vertex (`selectedVertex`), a placed
 * drawing (`selectedDrawing`) and the marquee set (`multiSelection`) are not
 * single `{ kind, id }` units and keep their own fields.
 *
 * React-free (the panels and palettes register per kind in
 * `src/ui/selection/kindPanels.ts`).
 */
import type { Id, PickCandidate, SceneModel } from '@core/index';
import type { AppState, PaletteTarget, SelectedKind } from './store';

/** Every element kind that selects as a single unit. */
export type UnitKind =
  | 'link'
  | 'group'
  | 'extrusion'
  | 'terrain'
  | 'wall'
  | 'revolve'
  | 'importedModel'
  | 'sweep'
  | 'loft'
  | 'solidOp'
  | 'annotation'
  | 'filledRegion'
  | 'plane'
  | 'sectionLine'
  | 'planRegion'
  | 'opening'
  | 'stair'
  | 'structural'
  | 'room'
  | 'roof'
  | 'railing'
  | 'freeform'
  | 'plant'
  | 'plantingArea'
  | 'lamp'
  | 'reference';

/** The single-unit selection: which kind, which element. */
export interface SelectionRecord {
  kind: UnitKind;
  id: Id;
}

/** The legacy per-kind fields the record mirrors into (kept for old call sites). */
export type UnitField =
  | 'selectedLinkId'
  | 'selectedGroupId'
  | 'selectedExtrusionId'
  | 'selectedTerrainId'
  | 'selectedWallId'
  | 'selectedRevolveId'
  | 'selectedImportedModelId'
  | 'selectedSweepId'
  | 'selectedLoftId'
  | 'selectedSolidOpId'
  | 'selectedAnnotationId'
  | 'selectedFilledRegionId'
  | 'selectedPlaneId'
  | 'selectedSectionLineId'
  | 'selectedPlanRegionId'
  | 'selectedOpeningId'
  | 'selectedStairId'
  | 'selectedStructuralId'
  | 'selectedRoomId'
  | 'selectedRoofId';

export interface UnitKindEntry {
  kind: UnitKind;
  /**
   * The compatibility mirror. A kind added after G35 may leave it out: the
   * record alone then holds its selection (read it with `selectedIdOf`).
   */
  field?: UnitField;
  /** Singular noun for summaries ("1 wall"). */
  label: string;
  /** The Selection panel row the kind counts under (null: not counted there). */
  countGroup: string | null;
  /** The Navigator "Model by type" bucket its rows sit in (null: none). */
  navBucket: string | null;
  /** True when a canvas selection of the kind highlights its Navigator row. */
  navHighlight: boolean;
  /** The `multiSelection` kind a Shift-click or marquee folds it into (null: single only). */
  multiKind: SelectedKind | null;
  /** The palette a pick of the kind opens (null: it has none). */
  paletteKind: PaletteTarget['kind'] | null;
  /** The element exists in the model (a selection of a deleted element reads as stale). */
  exists: (m: SceneModel, id: Id) => boolean;
  /**
   * How Delete removes a selected element of this kind:
   *  - `own`: through `remove`, the kind's own undoable action (a new kind uses this);
   *  - `sweep`: through the shared model sweep in `deleteSelection`, which names
   *    these kinds' mirror fields one by one (only the kinds that predate the table);
   *  - `none`: Delete leaves it in place.
   * `tests/selectionTable.test.ts` checks that `own` rows carry `remove` and that
   * the `sweep` rows are exactly the kinds the sweep handles.
   */
  deleteBy: 'own' | 'sweep' | 'none';
  /** The kind's own undoable delete; required when `deleteBy` is `own`. */
  remove?: (s: AppState, id: Id) => void;
}

const has = (rec: Record<Id, unknown> | undefined, id: Id): boolean => !!rec && id in rec;

/**
 * The table. Order matters in one place only: when two single slots are filled
 * at once (a paste), the record names the earlier row.
 */
export const SELECTION_TABLE: readonly UnitKindEntry[] = [
  {
    kind: 'link',
    field: 'selectedLinkId',
    label: 'link',
    countGroup: 'Links',
    navBucket: null,
    navHighlight: false,
    multiKind: null,
    paletteKind: 'link',
    exists: (m, id) => has(m.links, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'group',
    field: 'selectedGroupId',
    label: 'group',
    countGroup: 'Groups',
    navBucket: 'groups',
    navHighlight: true,
    multiKind: 'group',
    paletteKind: 'group',
    exists: (m, id) => has(m.groups, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'extrusion',
    field: 'selectedExtrusionId',
    label: 'solid',
    countGroup: 'Solids',
    navBucket: 'solids',
    navHighlight: true,
    multiKind: 'extrusion',
    paletteKind: 'face',
    exists: (m, id) => has(m.extrusions, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'terrain',
    field: 'selectedTerrainId',
    label: 'terrain',
    countGroup: 'Terrains',
    navBucket: 'terrain',
    navHighlight: true,
    multiKind: 'terrain',
    paletteKind: 'terrain',
    exists: (m, id) => has(m.terrains, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'wall',
    field: 'selectedWallId',
    label: 'wall',
    countGroup: 'Walls',
    navBucket: 'walls',
    navHighlight: true,
    multiKind: 'wall',
    paletteKind: 'wall',
    exists: (m, id) => has(m.walls, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'revolve',
    field: 'selectedRevolveId',
    label: 'revolve',
    countGroup: 'Solids',
    navBucket: 'solids',
    navHighlight: true,
    multiKind: 'revolve',
    paletteKind: null,
    exists: (m, id) => has(m.revolves, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'importedModel',
    field: 'selectedImportedModelId',
    label: 'imported model',
    countGroup: 'Imported models',
    navBucket: 'solids',
    navHighlight: true,
    multiKind: 'importedModel',
    paletteKind: null,
    exists: (m, id) => has(m.importedModels, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'sweep',
    field: 'selectedSweepId',
    label: 'sweep',
    countGroup: 'Solids',
    navBucket: 'solids',
    navHighlight: true,
    multiKind: null,
    paletteKind: 'sweep',
    exists: (m, id) => has(m.sweeps, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteSweep(id),
  },
  {
    kind: 'loft',
    field: 'selectedLoftId',
    label: 'loft',
    countGroup: 'Solids',
    navBucket: 'solids',
    navHighlight: true,
    multiKind: null,
    paletteKind: 'loft',
    exists: (m, id) => has(m.lofts, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteLoft(id),
  },
  {
    kind: 'solidOp',
    field: 'selectedSolidOpId',
    label: 'solid operation',
    countGroup: 'Solids',
    navBucket: null,
    navHighlight: false,
    multiKind: null,
    paletteKind: null,
    exists: (m, id) => has(m.solidOps, id),
    deleteBy: 'none',
  },
  {
    kind: 'annotation',
    field: 'selectedAnnotationId',
    label: 'annotation',
    countGroup: 'Annotations',
    navBucket: 'annotations',
    navHighlight: true,
    multiKind: 'annotation',
    paletteKind: null,
    exists: (m, id) => has(m.annotations, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'filledRegion',
    field: 'selectedFilledRegionId',
    label: 'fill',
    countGroup: 'Fills',
    navBucket: 'regions',
    navHighlight: true,
    multiKind: 'filledRegion',
    paletteKind: 'filledRegion',
    exists: (m, id) => has(m.filledRegions, id),
    deleteBy: 'sweep',
  },
  {
    kind: 'plane',
    field: 'selectedPlaneId',
    label: 'plane',
    countGroup: 'Planes',
    navBucket: null,
    navHighlight: false,
    multiKind: null,
    paletteKind: 'datum',
    exists: (m, id) => has(m.referencePlanes, id),
    deleteBy: 'none',
  },
  {
    kind: 'sectionLine',
    field: 'selectedSectionLineId',
    label: 'section line',
    countGroup: 'Section lines',
    navBucket: null,
    navHighlight: false,
    multiKind: null,
    paletteKind: 'sectionLine',
    exists: (m, id) => has(m.sectionLines, id),
    deleteBy: 'own',
    // A section marker deletes with its driving view (they live and die as one).
    remove: (s, id) => s.deleteSectionLine(id),
  },
  {
    kind: 'planRegion',
    field: 'selectedPlanRegionId',
    label: 'plan region',
    countGroup: 'Plan regions',
    navBucket: null,
    navHighlight: false,
    multiKind: null,
    paletteKind: 'planRegion',
    exists: (m, id) => has(m.planRegions, id),
    deleteBy: 'own',
    remove: (s, id) => s.updatePlanRegion(id, null),
  },
  {
    kind: 'opening',
    field: 'selectedOpeningId',
    label: 'opening',
    countGroup: 'Openings',
    navBucket: 'openings',
    navHighlight: false,
    multiKind: 'opening',
    paletteKind: 'opening',
    exists: (m, id) => has(m.openings, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteOpening(id),
  },
  {
    kind: 'stair',
    field: 'selectedStairId',
    label: 'stair',
    countGroup: 'Stairs',
    navBucket: 'stairs',
    navHighlight: false,
    multiKind: 'stair',
    paletteKind: 'stair',
    exists: (m, id) => has(m.stairs, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteStair(id),
  },
  {
    kind: 'structural',
    field: 'selectedStructuralId',
    label: 'beam or column',
    countGroup: 'Beams and columns',
    navBucket: 'structure',
    navHighlight: true,
    multiKind: 'structural',
    paletteKind: 'structural',
    exists: (m, id) => has(m.structuralMembers, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteStructural(id),
  },
  {
    kind: 'room',
    field: 'selectedRoomId',
    label: 'room',
    countGroup: 'Rooms',
    navBucket: 'rooms',
    navHighlight: true,
    multiKind: 'room',
    paletteKind: 'room',
    exists: (m, id) => has(m.rooms, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteRoom(id),
  },
  {
    kind: 'roof',
    field: 'selectedRoofId',
    label: 'roof',
    countGroup: 'Roofs',
    navBucket: 'roofs',
    navHighlight: true,
    multiKind: 'roof',
    paletteKind: 'roof',
    exists: (m, id) => has(m.roofs, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteRoof(id),
  },
  // Railings (v95): the record alone holds the selection (no mirror field).
  {
    kind: 'railing',
    label: 'railing',
    countGroup: 'Railings',
    navBucket: 'railings',
    navHighlight: true,
    multiKind: 'railing',
    paletteKind: 'railing',
    exists: (m, id) => has(m.railings, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteRailing(id),
  },
  // Free forms (v119): the record alone holds the selection (no mirror field).
  {
    kind: 'freeform',
    label: 'free form',
    countGroup: 'Free forms',
    navBucket: null,
    navHighlight: false,
    multiKind: 'freeform',
    paletteKind: 'freeform',
    exists: (m, id) => has(m.freeforms, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteFreeform(id),
  },
  // Plants (v124): the record alone holds the selection.
  {
    kind: 'plant',
    label: 'plant',
    countGroup: 'Plants',
    navBucket: 'plants',
    navHighlight: true,
    multiKind: 'plant',
    paletteKind: 'plant',
    exists: (m, id) => has(m.plants, id),
    deleteBy: 'own',
    remove: (s, id) => s.deletePlant(id),
  },
  // Planting areas (v124), the same way.
  {
    kind: 'plantingArea',
    label: 'planting area',
    countGroup: 'Planting areas',
    navBucket: 'plants',
    navHighlight: true,
    multiKind: 'plantingArea',
    paletteKind: 'plantingArea',
    exists: (m, id) => has(m.plantingAreas, id),
    deleteBy: 'own',
    remove: (s, id) => s.deletePlantingArea(id),
  },
  // Lamps (v126), the same way.
  {
    kind: 'lamp',
    label: 'lamp',
    countGroup: 'Lamps',
    navBucket: 'lamps',
    navHighlight: true,
    multiKind: 'lamp',
    paletteKind: 'lamp',
    exists: (m, id) => has(m.lamps, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteLamp(id),
  },
  // An underlay in a 2D drawing (a PDF page, an image, a DXF): the record alone
  // holds the selection. Its values show in Properties, its verbs in its palette.
  {
    kind: 'reference',
    label: 'underlay',
    countGroup: 'Underlays',
    navBucket: 'underlays',
    navHighlight: true,
    multiKind: null,
    paletteKind: 'reference',
    exists: (m, id) => has(m.references, id),
    deleteBy: 'own',
    remove: (s, id) => s.deleteReference(id),
  },
];

const BY_KIND = new Map<UnitKind, UnitKindEntry>(SELECTION_TABLE.map((e) => [e.kind, e]));

/** The table row of a kind. */
export const unitEntry = (kind: UnitKind): UnitKindEntry => {
  const e = BY_KIND.get(kind);
  if (!e) throw new Error(`selection table: no row for kind "${kind}"`);
  return e;
};

/** Every mirror field, in table order. */
export const UNIT_FIELDS: readonly UnitField[] = SELECTION_TABLE.flatMap((e) => (e.field ? [e.field] : []));

/** Every unit slot (record + mirrors) reset; spread by `clearedSelection`. */
export const clearedUnitSlots = (): Record<UnitField, null> & { selection: null } => {
  const out = { selection: null } as Record<UnitField, null> & { selection: null };
  for (const f of UNIT_FIELDS) out[f] = null;
  return out;
};

/** The record and its mirror for selecting one unit (spread over `clearedSelection()`). */
export const unitSlotPatch = (kind: UnitKind, id: Id): Partial<AppState> => {
  const e = unitEntry(kind);
  return { selection: { kind, id }, ...(e.field ? { [e.field]: id } : {}) } as Partial<AppState>;
};

/** The current single-unit selection record. */
export const selectionOf = (s: Pick<AppState, 'selection'>): SelectionRecord | null => s.selection;

/**
 * The selected id of one kind, or null. Reads the mirror when the kind has one
 * (two slots can be filled at once after a paste), else the record.
 */
export const selectedIdOf = (s: AppState, kind: UnitKind): Id | null => {
  const e = unitEntry(kind);
  if (e.field) return s[e.field];
  return s.selection?.kind === kind ? s.selection.id : null;
};

/** Every filled unit slot, as records, in table order (usually zero or one). */
export const selectedUnits = (s: AppState): SelectionRecord[] => {
  const out: SelectionRecord[] = [];
  for (const e of SELECTION_TABLE) {
    const id = e.field ? s[e.field] : s.selection?.kind === e.kind ? s.selection.id : null;
    if (id) out.push({ kind: e.kind, id });
  }
  return out;
};

/**
 * The single-unit slots a Shift-click or a marquee folds into the
 * multi-selection, as multi-selection refs, in table order: the kinds with a
 * `multiKind`, except filled regions, which a Shift-click does not carry yet.
 */
export const shiftCarriedRefs = (s: AppState): { kind: SelectedKind; id: Id }[] =>
  selectedUnits(s).flatMap((u) => {
    const e = unitEntry(u.kind);
    return e.multiKind && e.kind !== 'filledRegion' ? [{ kind: e.multiKind, id: u.id }] : [];
  });

/**
 * Keep the record and its mirrors in step for one store write (the patch a
 * `set` is about to merge into `prev`). Returns the patch, extended when the
 * write touched either side. Pure; see the file header for the rules.
 */
export const syncSelectionPatch = (prev: AppState, patch: Partial<AppState>): Partial<AppState> => {
  const p = patch as Record<string, unknown>;
  const before = prev as unknown as Record<string, unknown>;
  const changed: UnitField[] = [];
  for (const f of UNIT_FIELDS) if (f in p && p[f] !== before[f]) changed.push(f);
  const explicit = 'selection' in p && p.selection !== prev.selection;
  if (!changed.length && !explicit) return patch;

  // The record was written (and names a unit): it wins, one mirror filled.
  if (explicit && patch.selection) {
    const rec = patch.selection;
    const out: Record<string, unknown> = { ...p };
    for (const e of SELECTION_TABLE) if (e.field) out[e.field] = e.kind === rec.kind ? rec.id : null;
    return out as Partial<AppState>;
  }

  // The record was written to null and the same write names no mirror id (a
  // legacy `{ ...clearedSelection(), selectedWallId: id }` names one, even when
  // the id is unchanged): a clear, so every mirror goes too (re-deriving would
  // bring the unit back).
  if (explicit && patch.selection === null && !UNIT_FIELDS.some((f) => f in p && p[f] != null)) {
    return { ...patch, ...clearedUnitSlots() };
  }

  // Mirrors were written the old way: derive the record from them.
  const next = (f: UnitField): Id | null => (f in p ? (p[f] as Id | null) : (before[f] as Id | null));
  const pick = (only: (e: UnitKindEntry) => boolean): SelectionRecord | null => {
    for (const e of SELECTION_TABLE) {
      if (!e.field || !only(e)) continue;
      const id = next(e.field);
      if (id) return { kind: e.kind, id };
    }
    return null;
  };
  // A slot this write filled names the record before one left over.
  let rec = pick((e) => changed.includes(e.field!)) ?? pick(() => true);
  if (!rec) {
    const old = prev.selection;
    // A record-only kind (no mirror) survives a write that only cleared mirrors.
    rec = !explicit && old && !unitEntry(old.kind).field ? old : null;
  }
  if (rec && prev.selection && rec.kind === prev.selection.kind && rec.id === prev.selection.id) rec = prev.selection;
  if (rec === prev.selection && !('selection' in p)) return patch;
  return { ...patch, selection: rec };
};

/**
 * How a pick (src/core/pick.ts) or a palette target becomes a selection:
 *  - `unit`: it selects that unit kind;
 *  - `part`: a sub-element; the owning unit stays selected while its palette is up;
 *  - `own`: it has a selection of its own outside the table (edges, a vertex,
 *    a drawing, an underlay, the whole selection).
 * Every pick kind and every palette kind must have a row (a type error otherwise).
 */
export type TargetRoute =
  | { route: 'unit'; unit: UnitKind | readonly UnitKind[] }
  | { route: 'part'; unit: UnitKind }
  | { route: 'own'; slot: 'edges' | 'vertex' | 'drawing' | 'selection' };

export type TargetKind = PickCandidate['kind'] | PaletteTarget['kind'];

export const TARGET_ROUTES: Record<TargetKind, TargetRoute> = {
  vertex: { route: 'own', slot: 'vertex' },
  edge: { route: 'own', slot: 'edges' },
  openPath: { route: 'own', slot: 'edges' },
  link: { route: 'unit', unit: 'link' },
  face: { route: 'unit', unit: 'extrusion' },
  revolve: { route: 'unit', unit: 'revolve' },
  importedModel: { route: 'unit', unit: 'importedModel' },
  sweep: { route: 'unit', unit: 'sweep' },
  loft: { route: 'unit', unit: 'loft' },
  filledRegion: { route: 'unit', unit: 'filledRegion' },
  wall: { route: 'unit', unit: 'wall' },
  wallSegment: { route: 'part', unit: 'wall' },
  wallVertex: { route: 'part', unit: 'wall' },
  group: { route: 'unit', unit: 'group' },
  terrain: { route: 'unit', unit: 'terrain' },
  boundaryPoint: { route: 'part', unit: 'terrain' },
  boundaryEdge: { route: 'part', unit: 'terrain' },
  contour: { route: 'part', unit: 'terrain' },
  contourVertex: { route: 'part', unit: 'terrain' },
  spot: { route: 'part', unit: 'terrain' },
  region: { route: 'part', unit: 'terrain' },
  dimension: { route: 'unit', unit: 'annotation' },
  text: { route: 'unit', unit: 'annotation' },
  siteMark: { route: 'unit', unit: 'annotation' },
  planRegion: { route: 'unit', unit: 'planRegion' },
  stair: { route: 'unit', unit: 'stair' },
  structural: { route: 'unit', unit: 'structural' },
  beamEnd: { route: 'part', unit: 'structural' },
  opening: { route: 'unit', unit: 'opening' },
  roof: { route: 'unit', unit: 'roof' },
  room: { route: 'unit', unit: 'room' },
  railing: { route: 'unit', unit: 'railing' },
  freeform: { route: 'unit', unit: 'freeform' },
  plant: { route: 'unit', unit: 'plant' },
  plantingArea: { route: 'unit', unit: 'plantingArea' },
  lamp: { route: 'unit', unit: 'lamp' },
  // A face of the free form in edit: its owner stays the selected unit.
  freeformFace: { route: 'part', unit: 'freeform' },
  // An edge of the free form in edit, the same way.
  freeformEdge: { route: 'part', unit: 'freeform' },
  // A DXF line or an image picked on the canvas selects its whole underlay.
  reference: { route: 'unit', unit: 'reference' },
  elevMember: { route: 'unit', unit: ['extrusion', 'revolve'] },
  datum: { route: 'unit', unit: 'plane' },
  drawing: { route: 'own', slot: 'drawing' },
  drawingEdge: { route: 'own', slot: 'drawing' },
  drawingVertex: { route: 'own', slot: 'drawing' },
  sectionLine: { route: 'unit', unit: 'sectionLine' },
  selection: { route: 'own', slot: 'selection' },
};

/**
 * The unit a palette target selects, with its id: the unit itself, or the
 * owner of a sub-element. Null for targets with a selection of their own.
 */
export const unitOfTarget = (t: PaletteTarget): SelectionRecord | null => {
  const r = TARGET_ROUTES[t.kind];
  if (r.route === 'own' || Array.isArray(r.unit)) return null;
  const unit = r.unit as UnitKind;
  if ('terrainId' in t) return { kind: unit, id: t.terrainId };
  if ('wallId' in t) return { kind: unit, id: t.wallId };
  if ('id' in t) return { kind: unit, id: t.id };
  return null;
};
