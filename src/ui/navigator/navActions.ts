/**
 * What the Navigator's rows do (S4, UI-17 / UI-22 / UI-23). The row model
 * (navModel.ts) only names a row's target; these functions turn a gesture on
 * it into store actions: open (one click on a documentation row, idempotent),
 * select (one click on a model row), enter (double-click, Enter or ▸ on a
 * model row), rename, duplicate, place on the open sheet, delete with its
 * cascade preview.
 *
 * Every data change goes through a store action that is one `commit()` (one
 * undo step); opening and selecting change only what is shown.
 */
import {
  PAPER_SIZES_MM,
  dropRectAt,
  effectiveLayerPresetId,
  effectiveSheetSize,
  workingSettings,
  itemNaturalPaperSize,
  viewNaturalPaperSize,
  hostSpaceIdOf,
  itemKindOfSpace,
  type Id,
  type SceneModel,
  type Sheet,
  type Viewport,
  scheduleTablePaperSize,
  projectScheduleData,
  drawingFrameRect,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { NO_FREE_SPOT_NOTICE, modelViewOf, rectOffPaper } from '@core/layout/drawings';
import { useDisplayPrefs } from '@state/displayPrefs';
import type { NavDragPayload } from './NavRowDoc';
import type { RailItem } from '@state/slices/doc';
import { captureCamera, captureCamera3d } from '@render/cameraBridge';
import { requestFit } from '@render/fitRequest';
import { useStore, hostModel, isHostActive, type AppState, type SelectedKind, type SelectedRef } from '@state/store';
import { clearedSelection } from '@state/slices/clearTransient';
import { selectedUnits, unitEntry } from '@state/selectionTable';
import { ALREADY_ON_SHEET_NOTICE, sheetShowsView, staleDrawingPalette } from '@state/slices/sheets';
import { hasDrift } from '@state/workingCopy';
import { shared2dItem, tileViewpoint } from '@state/slices/tiles';
import { unlinkLeftView } from '@state/slices/levels';
import { canvasOf, planTile, primaryTile } from '@state/tileLayout';
import { placeReferenceFiles, REFERENCE_ACCEPT } from '@state/referenceImport';
import { issueDocChoices, issueEntryOf, type ElementRef, type NavNode, type NavTarget } from './navModel';

const st = () => useStore.getState();

/**
 * The plan must show (K-20 routing): the tile showing the plan, else the one
 * that last did, else the focused tile takes it and focus. A sheet tile keeps
 * its sheet unless it is the one picked.
 */
const showPlan = (): void => {
  st().routeOpen(shared2dItem(st()));
};
/** A 3D view (null = the plain model) must show, routed like the plan. */
const show3d = (viewId: Id | null = st().activeView3dId): void => {
  st().routeOpen({ kind: '3d', refId: viewId });
};

/** Leave a group or terrain context and bring the plan to a tile, on the model. */
const toModelPlan = (): void => {
  st().ensureHostActive();
  const s = st();
  if (s.activeGroupId) s.exitGroup();
  if (st().activeTerrainId) st().exitTerrain();
  showPlan();
};

/**
 * Open a 2D drawing or sheet template. The first time one opens there is no
 * parked camera for it, so frame its contents once the canvas has drawn (two
 * frames: the pane re-lays out before it can frame).
 */
const openFlat = (kind: 'drawing-2d' | 'sheet-template', id: Id): boolean => {
  const s = st();
  const first = !s.workingCopies[id] && id !== s.activeSpaceId;
  const ok = s.openItem({ kind, id });
  if (ok && first) requestAnimationFrame(() => requestAnimationFrame(() => requestFit('2d')));
  return ok;
};

/** Run `fn` with the 2D drawing `itemId` open (its underlays live in its own model); false when it would not open. */
const onDrawing = (itemId: Id, fn: () => void): boolean => {
  if (st().activeSpaceId !== itemId) openFlat('drawing-2d', itemId);
  if (st().activeSpaceId !== itemId) return false;
  fn();
  return true;
};

/**
 * The 2D drawing row's Place PDF, image or DXF (Dev Note 29b1670f): open the
 * drawing, pick the files, place each as an underlay (a PDF asks for its page
 * and whether it goes in as lines or a picture), select the last and fit the
 * drawing to show it.
 */
export const placeFileInDrawing = (itemId: Id): void => {
  if (!onDrawing(itemId, () => {})) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = REFERENCE_ACCEPT;
  input.multiple = true;
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    if (!files.length || st().activeSpaceId !== itemId) return;
    void placeReferenceFiles(files)
      .then((ids) => {
        if (ids.length) requestFit('2d');
      })
      .catch(() => st().setNotice("Couldn't place the picked files."));
  };
  input.click();
};

/** Open a row's item (a documentation row's one click, Enter). */
export const openTarget = (t: NavTarget): void => {
  const s = st();
  switch (t.t) {
    case 'storey':
      // Route the storey plan itself before the shared view changes: the
      // shared item may be a cut (the live 2D tile shows a section), and
      // routing that would hand the storey to the section tile. The plan goes
      // to a plan tile showing it, else the plan tile used last (K-20).
      st().ensureHostActive();
      if (st().activeGroupId) st().exitGroup();
      if (st().activeTerrainId) st().exitTerrain();
      {
        // Leaving a view here unlinks its settings when no tile shows it any
        // more, as the status bar storey choice does. Read before routing:
        // the tile change already leaves the view.
        const before = st();
        const left = before.activeViewId;
        st().routeOpen({ kind: 'plan', refId: null, levelId: t.id });
        if (st().activeViewId) st().setActiveView(null);
        st().setActiveLevel(t.id);
        if (left) unlinkLeftView(left, before);
      }
      return;
    case 'section': {
      const line = hostModel(s).sectionLines[t.id];
      if (!line) return;
      toModelPlan();
      st().setActiveView(line.viewId);
      return;
    }
    case 'view': {
      const v = hostModel(s).views[t.id];
      if (!v) return;
      // A 2D drawing's view (v115) opens its drawing, then itself.
      if (v.itemId) {
        st().openView(t.id);
        return;
      }
      if (v.kind === '3d') {
        st().ensureHostActive();
        show3d(t.id);
        st().openView(t.id);
        return;
      }
      toModelPlan();
      st().openView(t.id);
      return;
    }
    case '3d':
      st().ensureHostActive();
      show3d(null);
      st().setActiveView3d(null);
      return;
    case 'drawing2d':
      if (s.activeViewId && s.activeSpaceId === t.id) s.setActiveView(null);
      openFlat('drawing-2d', t.id);
      return;
    case 'template':
      openFlat('sheet-template', t.id);
      return;
    case 'definition':
      s.openItem({ kind: 'definition', id: t.id });
      return;
    case 'otherModel':
      s.openItem({ kind: 'model', id: t.id });
      return;
    case 'sheet':
      s.openSheet(t.id);
      return;
    case 'drawing':
      s.openSheet(t.sheetId);
      if (st().activeSheetId === t.sheetId) st().selectDrawing({ sheetId: t.sheetId, viewportId: t.viewportId });
      return;
    case 'group':
    case 'terrain':
      enterTarget(t);
      return;
    case 'issueSet':
      s.ensureHostActive();
      st().routeOpen({ kind: 'issueSet', refId: t.id });
      return;
    case 'schedule':
      s.ensureHostActive();
      st().routeOpen({ kind: 'schedule', refId: t.id });
      return;
    case 'issueDoc':
      s.ensureHostActive();
      st().focusIssueDocument(t.setId, t.docId);
      st().routeOpen({ kind: 'issueSet', refId: t.setId });
      return;
    case 'issue':
      s.ensureHostActive();
      st().routeOpen({ kind: 'issue', refId: t.id });
      return;
    default:
      return;
  }
};

/**
 * Select a model row's element (one click, OQ-19 A). Rows with nothing to
 * select only take the Navigator selection. Selecting never switches the
 * storey, so an element on another storey is selected without showing in the
 * plan; switching here would also drop the eye's hides (`openSignature`).
 */
export const selectTarget = (t: NavTarget): void => {
  const s = st();
  if (!isHostActive(s) && (t.t === 'group' || t.t === 'revolve' || t.t === 'sweep' || t.t === 'loft')) s.ensureHostActive();
  switch (t.t) {
    case 'group':
      st().selectGroup(t.id);
      return;
    case 'revolve':
      st().selectRevolve(t.id);
      return;
    case 'sweep':
      st().selectSweep(t.id);
      return;
    case 'loft':
      st().selectLoft(t.id);
      return;
    case 'element':
      selectElements([t.ref]);
      return;
    case 'elements':
      selectElements(t.refs);
      return;
    case 'underlay':
      onDrawing(t.itemId, () => st().selectReference(t.id));
      return;
    default:
      return;
  }
};

/** The multi-selection kind of an element kind (absent: it selects some other way). */
const MULTI: Partial<Record<ElementRef['kind'], SelectedKind>> = {
  wall: 'wall',
  extrusion: 'extrusion',
  object: 'group',
  group: 'group',
  plant: 'plant',
  plantingArea: 'plantingArea',
  lamp: 'lamp',
  terrain: 'terrain',
  filledRegion: 'filledRegion',
  annotation: 'annotation',
};

/**
 * Select Model lens elements on the canvas (OQ-19 A, UI-96): one element
 * through its own select action, several as one multi-selection (walls,
 * solids, groups, terrains, regions, annotations, and lines as their edges).
 * Openings and stairs have no canvas selection of their own;
 * revolves, sweeps, lofts and imported models select one at a time.
 */
export const selectElements = (refs: ElementRef[]): void => {
  if (!refs.length) return;
  st().ensureHostActive();
  const s = st();
  if (refs.length === 1) {
    const { kind, id } = refs[0];
    switch (kind) {
      case 'wall':
        s.selectWall(id);
        return;
      case 'object':
      case 'group':
        s.selectGroup(id);
        return;
      case 'revolve':
        s.selectRevolve(id);
        return;
      case 'sweep':
        s.selectSweep(id);
        return;
      case 'loft':
        s.selectLoft(id);
        return;
      case 'importedModel':
        s.selectImportedModel(id);
        return;
      case 'structural':
        s.selectStructural(id);
        return;
      case 'room':
        s.selectRoom(id);
        return;
      case 'roof':
        s.selectRoof(id);
        return;
      case 'railing':
        s.selectRailing(id);
        return;
      case 'plant':
      case 'plantingArea':
      case 'lamp':
        useStore.setState({ ...clearedSelection(), selection: { kind, id }, palette: null });
        return;
      case 'underlay':
        s.selectReference(id);
        return;
      case 'annotation':
        s.selectAnnotation(id);
        return;
      case 'extrusion':
        useStore.setState({ ...clearedSelection(), selectedExtrusionId: id, palette: null });
        return;
      case 'terrain':
        useStore.setState({ ...clearedSelection(), selectedTerrainId: id, palette: null });
        return;
      case 'filledRegion':
        useStore.setState({ ...clearedSelection(), selectedFilledRegionId: id, palette: null });
        return;
      default:
        break;
    }
  }
  const objects: SelectedRef[] = [];
  const edgeIds: Id[] = [];
  for (const r of refs) {
    const kind = MULTI[r.kind];
    if (kind) objects.push({ kind, id: r.id });
    else if (r.kind === 'line') edgeIds.push(...(s.model.profiles[r.id]?.edgeIds ?? []));
  }
  if (!objects.length && !edgeIds.length) return;
  useStore.setState({ ...clearedSelection(), selectedEdgeIds: edgeIds, multiSelection: objects, palette: null });
};

/** The element ids the canvas has selected, for the Model lens rows (selection syncs both ways, UI-96). */
export const selectedElementIds = (s: AppState): Set<Id> => {
  const out = new Set<Id>(s.multiSelection.map((r) => r.id));
  // The unit kinds whose Navigator rows follow a canvas selection (selection table).
  for (const u of selectedUnits(s)) if (unitEntry(u.kind).navHighlight) out.add(u.id);
  if (s.selectedEdgeIds.length) {
    const edges = new Set(s.selectedEdgeIds);
    for (const p of Object.values(hostModel(s).profiles))
      if (p.type === 'openPath' && p.edgeIds.length && p.edgeIds.every((e) => edges.has(e))) out.add(p.id);
  }
  return out;
};

/**
 * The eye on a Model lens row (UI-97 / K-30a A): hide the elements, or show
 * them again when all are hidden. Temporary and in every pane; the next item
 * that opens clears it.
 */
export const toggleElementsHidden = (refs: ElementRef[]): void => {
  if (!refs.length) return;
  st().ensureHostActive();
  const hidden = st().hiddenElementIds;
  const allHidden = refs.every((r) => hidden[r.id]);
  st().setElementsHidden(
    refs.map((r) => r.id),
    !allHidden,
  );
};

/** Enter a model row's editing context (double-click, Enter, ▸); a view preset opens its dialog. */
export const enterTarget = (t: NavTarget): void => {
  switch (t.t) {
    case 'group':
      st().ensureHostActive();
      showPlan();
      st().enterGroup(t.id);
      return;
    case 'terrain':
      st().ensureHostActive();
      showPlan();
      st().enterTerrain(t.id);
      return;
    case 'definition':
      st().openItem({ kind: 'definition', id: t.id });
      return;
    case 'otherModel':
      st().openItem({ kind: 'model', id: t.id });
      return;
    case 'viewPreset':
      st().openPresetEditor(t.id);
      return;
    case 'element':
      if (t.ref.kind === 'group' || t.ref.kind === 'object') enterTarget({ t: 'group', id: t.ref.id });
      else if (t.ref.kind === 'terrain') enterTarget({ t: 'terrain', id: t.ref.id });
      else selectTarget(t);
      return;
    default:
      selectTarget(t);
  }
};

/**
 * Whether the focused tile is the one showing an open row's item. The open
 * marks cover every tile, so an open row can sit in a tile without focus; the
 * flat items (a 2D drawing, a template, a definition, another model) have no
 * tile of their own and count as shown here.
 */
const inFocusedTile = (t: NavTarget): boolean => {
  const s = st();
  const l = s.tiles;
  const f = l.tiles[l.focusedTileId];
  if (!f) return true;
  const { kind, refId } = f.item;
  // What the focused plan or cut tile draws: its own storey and view, or the
  // shared ones when it is the live tile. Any 2D tile is not enough: a plan
  // tile does not show the section another tile shows.
  const drawn2d = () => (kind === 'plan' || kind === 'cut' ? tileViewpoint(s, l.focusedTileId) : null);
  switch (t.t) {
    case 'sheet':
      return kind === 'sheet' && refId === t.id;
    case 'drawing':
      return kind === 'sheet' && refId === t.sheetId;
    case 'issueSet':
      return kind === 'issueSet' && refId === t.id;
    case 'schedule':
      return kind === 'schedule' && refId === t.id;
    case 'issue':
      return kind === 'issue' && refId === t.id;
    case '3d':
      return kind === '3d' && refId === null;
    case 'view': {
      const v = hostModel(s).views[t.id];
      if (v?.itemId) return kind === 'drawing2d' && s.activeSpaceId === v.itemId && s.activeViewId === t.id;
      if (v?.kind === '3d') return kind === '3d' && refId === t.id;
      return drawn2d()?.viewId === t.id;
    }
    case 'section': {
      const viewId = hostModel(s).sectionLines[t.id]?.viewId;
      return !!viewId && drawn2d()?.viewId === viewId;
    }
    case 'storey': {
      const vp = drawn2d();
      if (!vp || vp.viewId || vp.levelId !== t.id) return false;
      // The live tile inside a group or terrain draws that context, not the storey.
      return !vp.live || (!s.activeGroupId && !s.activeTerrainId);
    }
    case 'group':
    case 'terrain':
      return canvasOf(kind) === '2d';
    default:
      return true;
  }
};

/**
 * Whether opening `t` would change anything. Opening the item the focused
 * tile already shows does nothing (UI-18), except a view that is on screen
 * while the shared view settings follow another view: opening it links its
 * settings again (K-20). An item open in another tile opens there, and that
 * tile takes focus.
 */
export const opensSomething = (t: NavTarget, on: boolean): boolean =>
  !on || !inFocusedTile(t) || (t.t === 'view' && st().settingsViewId !== t.id);

/** The row's one-click action. Opening the open item again does nothing (UI-18). */
export const clickNode = (n: NavNode, on: boolean): void => {
  if (n.action === 'open') {
    if (opensSomething(n.target, on)) openTarget(n.target);
  } else if (n.action === 'select') selectTarget(n.target);
};

/** The row's double-click / Enter action. */
export const enterNode = (n: NavNode, on: boolean): void => {
  if (n.action === 'open') {
    if (opensSomething(n.target, on)) openTarget(n.target);
  } else if (n.action === 'select') enterTarget(n.target);
};

/** The name a rename starts from. */
export const currentName = (n: NavNode): string => n.label;

/**
 * Whether a row's documentation edit can run with a 2D drawing open (v115):
 * views and folders are the model's, and the edit lands on its parked copy.
 */
const inDrawingDoc = (t: NavTarget): boolean => {
  const s = st();
  if (isHostActive(s) || itemKindOfSpace(s.spaces[s.activeSpaceId]) !== 'drawing-2d') return false;
  return t.t === 'view' || t.t === 'folder';
};

/** Rename a row's item; an empty name is refused by the store actions. */
export const renameTarget = (t: NavTarget, name: string): void => {
  const s = st();
  const n = name.trim();
  if (!n) return;
  const onModel = (fn: () => void) => {
    // A view, folder or preset renames from inside a 2D drawing too (v115: the
    // edit lands on the model's documentation); anything else opens the model.
    if (!inDrawingDoc(t)) s.ensureHostActive();
    // A rename to the name it already has is a no-op: no undo step.
    if (currentNameOf(t, hostModel(st())) === n) return;
    fn();
  };
  switch (t.t) {
    case 'view':
      onModel(() => st().renameView(t.id, n));
      return;
    case 'storey':
      onModel(() => st().renameLevel(t.id, n));
      return;
    case 'section':
      onModel(() => st().renameSectionLine(t.id, n));
      return;
    case 'folder':
      onModel(() => st().renameFolder(t.id, n));
      return;
    case 'sheet':
      onModel(() => st().renameSheet(t.id, n));
      return;
    case 'sheetGroup':
      onModel(() => st().updateSheetGroup(t.id, { name: n }));
      return;
    case 'issueSet':
      onModel(() => st().updateIssueSet(t.id, { name: n }));
      return;
    case 'schedule':
      onModel(() => st().renameProjectSchedule(t.id, n));
      return;
    case 'viewPreset':
      onModel(() => st().updateViewPreset(t.id, { name: n }));
      return;
    case 'layerPreset':
      onModel(() => st().renameLayerPreset(t.id, n));
      return;
    case 'drawing2d':
    case 'template':
    case 'definition':
    case 'otherModel':
      s.renameSpace(t.id, n);
      return;
    case 'element':
      onModel(() => renameElement(t.ref, n));
      return;
    case 'underlay':
      onDrawing(t.itemId, () => {
        if (st().model.references[t.id]?.name !== n) st().renameReference(t.id, n);
      });
      return;
    default:
      return;
  }
};

/** The model name a renamable Navigator target carries now (undefined when unknown). */
const currentNameOf = (t: NavTarget, m: AppState['model']): string | undefined => {
  switch (t.t) {
    case 'view':
      return m.views[t.id]?.name;
    case 'storey':
      return m.levels[t.id]?.name;
    case 'section':
      return m.sectionLines[t.id]?.name;
    case 'folder':
      return m.viewFolders[t.id]?.name;
    case 'sheet':
      return m.sheets[t.id]?.name;
    case 'sheetGroup':
      return m.sheetGroups[t.id]?.name;
    case 'issueSet':
      return m.issueSets[t.id]?.name;
    case 'schedule':
      return m.schedules?.[t.id]?.name;
    case 'viewPreset':
      return m.viewPresets[t.id]?.name;
    case 'layerPreset':
      return m.layerPresets[t.id]?.name;
    default:
      return undefined;
  }
};

/** An element's ordinary rename command (D20 B). */
const renameElement = ({ kind, id }: ElementRef, name: string): void => {
  const s = st();
  switch (kind) {
    case 'wall':
      s.renameWall(id, name);
      return;
    case 'stair':
      s.updateStair(id, { name });
      return;
    case 'structural':
      s.updateStructural(id, { name });
      return;
    case 'room':
      s.updateRoom(id, { name });
      return;
    case 'roof':
      s.updateRoof(id, { name });
      return;
    case 'railing':
      s.updateRailing(id, { name });
      return;
    case 'plant':
      s.updatePlants([id], { name });
      return;
    case 'plantingArea':
      s.updatePlantingAreas([id], { name });
      return;
    case 'lamp':
      s.updateLamps([id], { name });
      return;
    case 'revolve':
      s.renameRevolve(id, name);
      return;
    case 'sweep':
      s.renameSweep(id, name);
      return;
    case 'loft':
      s.renameLoft(id, name);
      return;
    case 'importedModel':
      s.renameImportedModel(id, name);
      return;
    case 'object':
    case 'group':
      s.renameGroup(id, name);
      return;
    case 'terrain':
      s.renameTerrain(id, name);
      return;
    case 'filledRegion':
      s.renameFilledRegion(id, name);
      return;
    case 'underlay':
      s.renameReference(id, name);
      return;
    default:
      return;
  }
};

/**
 * An element's ordinary delete command (D20 B): the canvas Delete on it
 * selected, or the kind's own delete where Delete does not reach it.
 */
const deleteElement = (ref: ElementRef): void => {
  const s = st();
  switch (ref.kind) {
    case 'opening':
      s.deleteOpening(ref.id);
      return;
    case 'stair':
      s.deleteStair(ref.id);
      return;
    case 'structural':
      s.deleteStructural(ref.id);
      return;
    case 'room':
      s.deleteRoom(ref.id);
      return;
    case 'roof':
      s.deleteRoof(ref.id);
      return;
    case 'railing':
      s.deleteRailing(ref.id);
      return;
    case 'plant':
      s.deletePlant(ref.id);
      return;
    case 'plantingArea':
      s.deletePlantingArea(ref.id);
      return;
    case 'lamp':
      s.deleteLamp(ref.id);
      return;
    case 'sweep':
      s.deleteSweep(ref.id);
      return;
    case 'loft':
      s.deleteLoft(ref.id);
      return;
    case 'underlay':
      s.deleteReference(ref.id);
      return;
    default:
      selectElements([ref]);
      st().deleteSelection();
  }
};

/**
 * Duplicate a view or a sheet next to it; returns the new row's key. The copy
 * is the last thing picked, so the Properties rail moves to it (UI-40).
 */
export const duplicateTarget = (t: NavTarget): string | null => {
  if (t.t === 'definition') {
    // A definition copies where it stands: nothing opens, the open item stays.
    const id = st().duplicateSpace(t.id);
    return id ? `def:${id}` : null;
  }
  if (t.t !== 'view' && t.t !== 'sheet') return null;
  st().ensureHostActive();
  const id = t.t === 'sheet' ? st().duplicateSheet(t.id) : st().duplicateView(t.id);
  if (!id) return null;
  const key = t.t === 'sheet' ? `sheet:${id}` : `view:${id}`;
  railFollowsKey(key);
  return key;
};

/**
 * Add to issue set (UI-23): append a sheet or sheet group row's entry to an
 * issue set document, one store action (one undo step). Nothing happens when
 * the document already holds it or is gone. Returns whether it was added.
 */
export const addToIssueDocument = (t: NavTarget, setId: Id, docId: Id): boolean => {
  const entry = issueEntryOf(t);
  if (!entry) return false;
  st().ensureHostActive();
  const m = hostModel(st());
  const doc = m.issueSets[setId]?.documents.find((d) => d.id === docId);
  const choice = issueDocChoices(m, entry).find((c) => c.setId === setId && c.docId === docId);
  if (!doc || !choice || choice.has) return false;
  st().updateIssueDocument(setId, docId, { entries: [...doc.entries, entry] });
  return true;
};

/**
 * Write the live camera into a saved view (the old Navigator's refresh
 * action): the plan pane's pan and zoom for plan, section and elevation
 * views, the 3D pane's orbit for 3D views. Only on the model with no sheet
 * open; the pane the view belongs to must show.
 */
export const updateViewCamera = (viewId: Id): boolean => {
  const s = st();
  const v = hostModel(s).views[viewId];
  if (!v || !isHostActive(s)) return false;
  // The camera of the tile that speaks for the view's canvas (S5).
  if (v.kind === '3d') {
    const cam = primaryTile(s.tiles, '3d') ? captureCamera3d() : null;
    if (cam) s.updateView(viewId, { camera3d: cam });
    else s.setNotice('Show a 3D tile to update a 3D view.');
    return !!cam;
  }
  // A plan view takes the plan tile's camera, a section or elevation the camera
  // of a tile showing that cut: never the camera of a tile in another
  // coordinate space (a focused cut while updating a plan, or the reverse).
  const l = s.tiles;
  const f = l.tiles[l.focusedTileId];
  const showsCut = (t: { item: { kind: string; refId: string | null } } | undefined) =>
    !!t && t.item.kind === 'cut' && t.item.refId === viewId;
  const cutTile = showsCut(f)
    ? f.id
    : (Object.values(l.tiles).filter(showsCut).sort((a, b) => b.at - a.at)[0]?.id ?? null);
  const tileId = v.kind === 'plan' ? planTile(l) : cutTile;
  const cam = tileId ? captureCamera(tileId) : null;
  if (cam) s.updateView(viewId, { camera: cam });
  else s.setNotice(v.kind === 'plan' ? 'Show a plan tile to update this view.' : 'Show this view in a tile to update it.');
  return !!cam;
};

/** The view a source or view row places: a storey's first plan view, made when it has none. */
const placeableViewOf = (t: NavTarget): Id | null => {
  const m = hostModel(st());
  if (t.t === 'view') return m.views[t.id] ? t.id : null;
  if (t.t === 'section') return m.sectionLines[t.id]?.viewId ?? null;
  if (t.t === 'storey') {
    const level = m.levels[t.id];
    if (!level) return null;
    const existing = Object.values(m.views).find((v) => v.kind === 'plan' && v.levelId === t.id);
    if (existing) return existing.id;
    st().ensureHostActive();
    return st().addView('plan', level.name, { levelId: t.id });
  }
  return null;
};

/**
 * After a drawing was placed without a drop point: a full page put it beside
 * the paper (never stacked, UI-61), so tell the user. The caller selects it,
 * so it can be moved at once.
 */
const noticeIfBesidePaper = (sheetId: Id, viewportId: Id | null): void => {
  if (!viewportId) return;
  const s = st();
  const sheet = s.model.sheets[sheetId];
  const vp = sheet?.viewports[viewportId];
  const r = vp ? drawingFrameRect(s.model, vp) : undefined;
  if (!sheet || !r) return;
  if (rectOffPaper(r, PAPER_SIZES_MM[effectiveSheetSize(sheet, s.mastersForRender())])) s.setNotice(NO_FREE_SPOT_NOTICE);
};

/** Place a source or view on the open sheet as a new drawing (UI-23). */
export const placeOnOpenSheet = (t: NavTarget): boolean => {
  const sheetId = st().activeSheetId;
  if (!sheetId) return false;
  if (t.t === 'drawing2d') return dropOnSheet(sheetId, { kind: 'item2d', id: t.id });
  if (t.t === 'schedule') return dropOnSheet(sheetId, { kind: 'schedule', id: t.id });
  // A view the open sheet already shows is refused before anything is made
  // (a storey with no plan view yet never gets one just to be refused).
  const known = t.t === 'view' ? t.id : t.t === 'section' ? hostModel(st()).sectionLines[t.id]?.viewId : undefined;
  if (known && sheetShowsView(hostModel(st()).sheets[sheetId], known)) {
    st().setNotice(ALREADY_ON_SHEET_NOTICE);
    return false;
  }
  const viewId = placeableViewOf(t);
  if (!viewId) return false;
  const id = st().addDrawing(sheetId, viewId);
  // The new drawing is selected, as the sheet's Place menu and a drop do.
  if (id && st().activeSheetId === sheetId) st().selectDrawing({ sheetId, viewportId: id });
  noticeIfBesidePaper(sheetId, id);
  return id !== null;
};

/** The Properties rail item a Navigator row stands for (UI-40), or null when the rail has no editor for it. */
export const railItemOf = (t: NavTarget): RailItem | null => {
  switch (t.t) {
    case 'view':
      return { kind: 'view', id: t.id };
    case 'sheet':
      return { kind: 'sheet', id: t.id };
    case 'sheetGroup':
      return { kind: 'sheetGroup', id: t.id };
    case 'drawing':
      return { kind: 'drawing', sheetId: t.sheetId, viewportId: t.viewportId };
    case 'template':
      return { kind: 'template', id: t.id };
    case 'folder':
      return { kind: 'folder', id: t.id };
    case 'schedule':
      return { kind: 'schedule', id: t.id };
    default:
      return null;
  }
};

/**
 * Rows that stand for model content: a click selects it on the canvas, which
 * owns Properties. A container row (target 'none': a kind group such as Plans,
 * a heading) stands for nothing the rail can edit, so it empties the rail.
 */
const MODEL_ROW_TARGETS: ReadonlySet<NavTarget['t']> = new Set(['group', 'terrain', 'revolve', 'sweep', 'loft', 'element', 'elements', 'underlay']);

/**
 * Point the Properties rail at the Navigator row just picked (UI-40: the rail
 * shows the last thing selected). A row with an editor takes the rail (an
 * earlier model selection lets go; the sheet drawing the row may just have
 * selected stays); a view folder has one (name, View preset, view count).
 * A documentation row with no editor (a preset, an issue) empties the rail, so it never keeps describing the previous
 * record. Model rows leave it to the canvas selection they make.
 */
export const railFollowsRow = (n: Pick<NavNode, 'action' | 'target'>): void => {
  const rail = railItemOf(n.target);
  const drawingId = rail?.kind === 'drawing' ? rail.viewportId : null;
  const palette = rail && staleDrawingPalette(st().palette, drawingId) ? { palette: null } : {};
  if (rail) {
    useStore.setState({ ...clearedSelection(), selectedDrawing: st().selectedDrawing, railItem: rail, ...palette });
    return;
  }
  // Only model rows keep the rail (their canvas selection owns it). A
  // documentation row with no editor empties it whatever its click action:
  // presets select rather than toggle.
  if (MODEL_ROW_TARGETS.has(n.target.t)) return;
  useStore.setState({ ...clearedSelection(), railItem: null, ...(staleDrawingPalette(st().palette, null) ? { palette: null } : {}) });
};

/** The model collection a created row's key names, for folding its first rename into the create step. */
const CREATED_COLLECTION: Partial<Record<string, keyof SceneModel>> = {
  view: 'views',
  folder: 'viewFolders',
  vpreset: 'viewPresets',
  lpreset: 'layerPresets',
  sheet: 'sheets',
  sgroup: 'sheetGroups',
  storey: 'levels',
  iset: 'issueSets',
  sched: 'schedules',
};

/** Where history stood just after a row was created: the model before and after the create. */
export interface CreateMark {
  key: string;
  before: SceneModel | undefined;
  created: SceneModel;
}

/** Note the create step a row key just made (call right after the create). */
export const markCreated = (key: string): CreateMark => {
  const s = st();
  return { key, before: s.history.past[s.history.past.length - 1], created: s.model };
};

/**
 * Fold the inline rename that follows a create into the create's undo step,
 * so one undo takes the new row away rather than leaving it under its default
 * name. Only when the rename is the very next step after the create, and the
 * create's own step really added the row (else nothing is folded).
 */
export const foldRenameIntoCreate = (mark: CreateMark): boolean => {
  const s = st();
  const past = s.history.past;
  const [kind, id] = mark.key.split(':');
  const coll = CREATED_COLLECTION[kind];
  if (!coll || !id || !mark.before || s.model === mark.created) return false;
  if (past.length < 2 || past[past.length - 1] !== mark.created || past[past.length - 2] !== mark.before) return false;
  const has = (m: SceneModel) => !!(m[coll] as Record<string, unknown> | undefined)?.[id];
  if (has(mark.before) || !has(mark.created)) return false;
  useStore.setState({ history: { ...s.history, past: past.slice(0, -1) } });
  return true;
};

/** A view preset just created from + New, whose name the preset dialog takes next. */
let presetCreated: CreateMark | null = null;

/** Note a view preset create (call right after it): the dialog's first rename joins its undo step. */
export const notePresetCreated = (id: Id): void => {
  presetCreated = markCreated(`vpreset:${id}`);
};

/** Whether the preset was just created from + New (its dialog starts in the name field). */
export const presetJustCreated = (id: Id): boolean => presetCreated?.key === `vpreset:${id}`;

/** Forget the create mark when its dialog closes, so a later reopen starts as an ordinary edit. */
export const clearPresetCreated = (id: Id): void => {
  if (presetCreated?.key === `vpreset:${id}`) presetCreated = null;
};

/** Fold the preset dialog's rename into the preset's create step, when it is the very next step. */
export const foldPresetRename = (id: Id): boolean => {
  const mark = presetCreated;
  presetCreated = null;
  return !!mark && mark.key === `vpreset:${id}` && foldRenameIntoCreate(mark);
};

/** The Properties rail item a row key names (a row just created), or null when the rail has no editor for it. */
export const railItemOfKey = (key: string): RailItem | null => {
  const [kind, a, b] = key.split(':');
  if (!a) return null;
  if (kind === 'view') return { kind: 'view', id: a };
  if (kind === 'sheet') return { kind: 'sheet', id: a };
  if (kind === 'sgroup') return { kind: 'sheetGroup', id: a };
  if (kind === 'tpl') return { kind: 'template', id: a };
  if (kind === 'folder') return { kind: 'folder', id: a };
  if (kind === 'sched') return { kind: 'schedule', id: a };
  if (kind === 'dw' && b) return { kind: 'drawing', sheetId: a, viewportId: b };
  return null;
};

/**
 * Point the Properties rail at a row just created (a new or duplicated
 * record): it is the last thing picked (UI-40). A row with no rail editor (a
 * preset) empties the rail, so it never keeps describing the source record.
 */
export const railFollowsKey = (key: string): void => {
  const rail = railItemOfKey(key);
  if (rail) useStore.setState({ ...clearedSelection(), selectedDrawing: st().selectedDrawing, railItem: rail });
  else useStore.setState({ ...clearedSelection(), railItem: null, ...(staleDrawingPalette(st().palette, null) ? { palette: null } : {}) });
};

/** The plan drawing a 2D drawing lines up with by default: the plan drawing under `at`, else the sheet's first. */
export const planDrawingFor = (m: SceneModel, sheet: Sheet, at?: Vec2): Id | undefined => {
  const plans = Object.values(sheet.viewports).filter((vp) => modelViewOf(m, vp)?.kind === 'plan');
  if (!at) return plans[0]?.id;
  const r = (vp: Viewport) => vp.sheetRect;
  return plans.find((vp) => at[0] >= r(vp).x && at[0] <= r(vp).x + r(vp).w && at[1] >= r(vp).y && at[1] <= r(vp).y + r(vp).h)?.id;
};

/**
 * A Navigator row dropped on a sheet (4.2.5): on its row (`at` absent) or on
 * the open sheet's canvas at `at` (paper mm, y-up). A view becomes a drawing
 * (centred at the drop point, else in the first free spot; a 3D view is
 * refused with its reason); a 2D drawing is lined up with the plan drawing it
 * lands on, or with the sheet's first plan drawing when dropped on the row
 * (follow-up 1 B), and stands alone otherwise; a placed drawing moves to this
 * sheet. Each is one store action, one undo step.
 */
export const dropOnSheet = (sheetId: Id, p: NavDragPayload, at?: Vec2): boolean => {
  st().ensureHostActive();
  const s = st();
  const m = s.model;
  const sheet = m.sheets[sheetId];
  if (!sheet) return false;
  const page = PAPER_SIZES_MM[effectiveSheetSize(sheet, s.mastersForRender())];
  if (p.kind === 'view') {
    const v = m.views[p.id];
    if (!v) return false;
    // A view of a 2D drawing (v115) is sized from the drawing's content.
    const items = at && v.itemId ? s.itemsForRender() : undefined;
    const rect = at ? dropRectAt(at, viewNaturalPaperSize(m, v, page, items), page) : undefined;
    const id = s.addDrawing(sheetId, p.id, rect);
    if (id && s.activeSheetId === sheetId) st().selectDrawing({ sheetId, viewportId: id });
    if (!rect) noticeIfBesidePaper(sheetId, id);
    return !!id;
  }
  if (p.kind === 'item2d') {
    const src = s.itemsForRender()[p.id];
    if (!src) return false;
    const alignWith = planDrawingFor(m, sheet, at);
    const rect = at && !alignWith ? dropRectAt(at, itemNaturalPaperSize(src, 100, page), page) : undefined;
    const id = s.placeItemDrawing(sheetId, p.id, { rect, alignWith });
    if (id && s.activeSheetId === sheetId) st().selectDrawing({ sheetId, viewportId: id });
    if (!rect) noticeIfBesidePaper(sheetId, id);
    return !!id;
  }
  if (p.kind === 'schedule') {
    const sc = m.schedules?.[p.id];
    if (!sc) return false;
    const rect = at ? dropRectAt(at, scheduleTablePaperSize(projectScheduleData(m, sc)), page) : undefined;
    const id = s.placeScheduleDrawing(sheetId, p.id, rect);
    if (id && s.activeSheetId === sheetId) st().selectDrawing({ sheetId, viewportId: id });
    if (!rect) noticeIfBesidePaper(sheetId, id);
    return !!id;
  }
  if (p.kind === 'drawing' && p.sheetId && p.sheetId !== sheetId) return s.moveDrawingToSheet(p.sheetId, p.id, sheetId);
  return false;
};

/**
 * The model a definition row's Place into drops a copy in: the open model, or
 * the host model while an item (a definition, a 2D drawing) is open.
 */
export const placeTargetId = (s: AppState): Id =>
  itemKindOfSpace(s.spaces[s.activeSpaceId]) === 'model' ? s.activeSpaceId : hostSpaceIdOf(s);

/**
 * Place into (Navigator, Dev Note 8100cef5): one copy of an object or revolve
 * definition at the target model's origin, selected; an open item closes first.
 * The store's own refusals (an empty definition) say why in a notice.
 */
export const placeDefinition = (defId: Id): Id | null => {
  const sp = st().spaces[defId];
  if (!sp?.object && !sp?.revolve) return null;
  const target = placeTargetId(st());
  const from = st().activeSpaceId;
  if (from !== target) st().switchSpace(target);
  if (st().activeSpaceId !== target) return null;
  const placed = sp.object ? st().placeObject(defId) : st().placeRevolve(defId);
  // Refused (an empty definition): the notice says why; go back to the item that was open.
  if (!placed && from !== target && st().spaces[from]) st().switchSpace(from);
  return placed;
};

/** What a delete takes with it, said in one line for the confirm (UI-22); null = nothing beyond the row. */
export const deleteConsequence = (t: NavTarget): string | null => {
  const s = st();
  const m = hostModel(s);
  const sheetsWord = (ids: Id[]) => {
    const names = ids.map((id) => m.sheets[id]?.name).filter(Boolean);
    return names.length === 1 ? `sheet ${names[0]}` : `${names.length} sheets`;
  };
  const viewsLine = (c: { viewIds: Id[]; drawings: unknown[]; sheetIds: Id[] }, own: number) => {
    const parts: string[] = [];
    const extraViews = c.viewIds.length - own;
    if (extraViews > 0) parts.push(`${extraViews} view${extraViews === 1 ? '' : 's'}`);
    if (c.drawings.length) parts.push(`${c.drawings.length} drawing${c.drawings.length === 1 ? '' : 's'} on ${sheetsWord(c.sheetIds)}`);
    return parts.length ? `Also removes ${parts.join(' and ')}.` : null;
  };
  switch (t.t) {
    case 'view':
      return viewsLine(s.viewDeletePreview({ kind: 'views', viewIds: [t.id] }), 1);
    case 'storey':
      if (Object.keys(m.levels).length <= 1) return 'The last storey cannot be deleted.';
      return viewsLine(s.viewDeletePreview({ kind: 'storey', levelId: t.id }), 0);
    case 'section':
      return viewsLine(s.viewDeletePreview({ kind: 'section', sectionLineId: t.id }), 0);
    case 'sheet': {
      const sets = Object.values(m.issueSets).filter((set) =>
        set.documents.some((d) => d.entries.some((e) => e.kind === 'sheet' && e.sheetId === t.id)),
      );
      return sets.length ? `It is listed in issue set ${sets.map((x) => x.name).join(', ')}.` : null;
    }
    case 'drawing2d': {
      // Its views go with it (v115), and their drawings on sheets.
      const own = Object.values(m.views).filter((v) => v.itemId === t.id).map((v) => v.id);
      const also = own.length ? viewsLine(s.viewDeletePreview({ kind: 'views', viewIds: own }), 0) : null;
      return `${also ? `${also} ` : ''}A 2D drawing delete cannot be undone.`;
    }
    case 'schedule': {
      const sheetIds = Object.values(m.sheets)
        .filter((sh) => Object.values(sh.viewports).some((vp) => vp.scheduleId === t.id))
        .map((sh) => sh.id);
      const n = Object.values(m.sheets).reduce((a, sh) => a + Object.values(sh.viewports).filter((vp) => vp.scheduleId === t.id).length, 0);
      return n ? `Also removes ${n} drawing${n === 1 ? '' : 's'} on ${sheetsWord(sheetIds)}.` : null;
    }
    case 'definition':
      if (s.spaces[t.id]?.profile) return 'The profile keeps its outline. An outline editor delete cannot be undone.';
      return 'Placed copies stay. An object delete cannot be undone.';
    case 'template': {
      const users = Object.values(m.sheets).filter((sh) => sh.masterId === t.id).length;
      return `${users ? `${users} sheet${users === 1 ? '' : 's'} use it and go back to the plain page. ` : ''}A sheet template delete cannot be undone.`;
    }
    default:
      return null;
  }
};

/** Whether a delete needs the confirm (it cascades, or cannot be undone). */
export const deleteNeedsConfirm = (t: NavTarget): boolean => deleteConsequence(t) !== null;

/** Delete a row's item, with its cascade, as one undo step where the store allows. */
export const deleteTarget = (t: NavTarget): void => {
  const s = st();
  const onModel = (fn: () => void) => {
    if (!inDrawingDoc(t)) s.ensureHostActive();
    fn();
  };
  switch (t.t) {
    case 'view':
      onModel(() => st().deleteViewCascade({ kind: 'views', viewIds: [t.id] }));
      return;
    case 'storey':
      onModel(() => st().deleteViewCascade({ kind: 'storey', levelId: t.id }));
      return;
    case 'section':
      onModel(() => st().deleteViewCascade({ kind: 'section', sectionLineId: t.id }));
      return;
    case 'folder':
      onModel(() => st().deleteFolder(t.id, 'keepContents'));
      return;
    case 'sheet':
      onModel(() => st().deleteSheet(t.id));
      return;
    case 'sheetGroup':
      onModel(() => st().deleteSheetGroup(t.id));
      return;
    case 'issueSet':
      onModel(() => st().deleteIssueSet(t.id));
      return;
    case 'schedule':
      onModel(() => st().deleteProjectSchedule(t.id));
      return;
    case 'viewPreset':
      onModel(() => st().deleteViewPreset(t.id));
      return;
    case 'layerPreset':
      onModel(() => st().deleteLayerPreset(t.id));
      return;
    case 'drawing2d':
    case 'template':
    case 'definition':
      if (s.activeSpaceId === t.id) s.closeItem();
      st().deleteSpace(t.id);
      return;
    case 'element':
      onModel(() => deleteElement(t.ref));
      return;
    case 'underlay':
      onDrawing(t.itemId, () => st().deleteReference(t.id));
      return;
    default:
      return;
  }
};

/**
 * The id of the view open in the focused tile: a 3D tile's applied view; a
 * plan tile's view, else the applied 3D view when a 3D tile shows too; none
 * on a sheet tile or with an item open.
 */
export const openViewId = (): Id | null => {
  const s = st();
  if (!isHostActive(s) || s.activeSheetId) return null;
  const f = s.tiles.tiles[s.tiles.focusedTileId];
  if (f && canvasOf(f.item.kind) === '3d') return s.activeView3dId;
  return s.activeViewId ?? (primaryTile(s.tiles, '3d') ? s.activeView3dId : null);
};

/**
 * + New > View preset (Project and Views tabs): from the open view while the
 * canvas shows its stored settings, otherwise from what the canvas shows now
 * (the working copy, unsaved changes included). Returns the new preset's id.
 */
export const newViewPresetFromScreen = (): Id | null => {
  const name = freshName('View preset', Object.values(hostModel(st()).viewPresets).map((p) => p.name));
  const from = openViewId();
  st().ensureHostActive();
  const s = st();
  if (from && from === s.settingsViewId && !hasDrift(s)) return s.addViewPreset(name, undefined, from);
  const hidden = Object.keys(s.hiddenLayerIds).filter((k) => s.hiddenLayerIds[k]);
  // The layer preset only while the canvas still shows it: a layer toggled
  // since leaves the working preset id set, and the preset must keep the toggle.
  const layerPresetId = effectiveLayerPresetId(s.model, workingSettings(s));
  // The drawing scale the canvas shows (the working scale, else on a plan or
  // cut the browser default a plain storey draws at, D9 A), so the preset
  // applies it (UI-3). A 3D tile shows no scale, so a preset taken there leaves
  // it to each view; a sheet or issue tile keeps only a working scale.
  const focused = s.tiles.tiles[s.tiles.focusedTileId];
  const canvas = focused ? canvasOf(focused.item.kind) : '2d';
  const scale =
    canvas === '3d' ? null : canvas === '2d' ? s.workingScale ?? useDisplayPrefs.getState().planScale : s.workingScale;
  return s.addViewPreset(name, {
    ...(layerPresetId ? { layerPresetId } : { hiddenLayers: hidden }),
    ...(s.activeRenovationFilterId ? { renovationFilterId: s.activeRenovationFilterId } : {}),
    ...(s.activeStyle3dId ? { style3dId: s.activeStyle3dId } : {}),
    ...(scale && scale > 0 ? { scale } : {}),
  });
};

/** A free name: `base 1`, `base 2`, ... */
export const freshName = (base: string, used: Iterable<string>): string => {
  const taken = new Set(used);
  let n = 1;
  while (taken.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
};

/**
 * The sheet group + New > Sheet puts the new sheet in: the selected group row,
 * else the group of the selected sheet (or of the sheet a selected drawing row
 * is on), else the group of the open sheet. Undefined = ungrouped.
 */
export const newSheetGroupFor = (host: SceneModel, selKey: string | null | undefined, activeSheetId: Id | null): Id | undefined => {
  const groupOf = (sheetId: Id | undefined) => {
    const g = sheetId ? host.sheets[sheetId]?.groupId : undefined;
    return g && host.sheetGroups[g] ? g : undefined;
  };
  if (selKey?.startsWith('sgroup:')) {
    const g = selKey.slice('sgroup:'.length);
    if (host.sheetGroups[g]) return g;
  }
  if (selKey?.startsWith('sheet:')) {
    const id = selKey.slice('sheet:'.length);
    if (host.sheets[id]) return groupOf(id);
  }
  if (selKey?.startsWith('dw:')) {
    const id = selKey.split(':')[1];
    if (host.sheets[id]) return groupOf(id);
  }
  return groupOf(activeSheetId ?? undefined);
};
