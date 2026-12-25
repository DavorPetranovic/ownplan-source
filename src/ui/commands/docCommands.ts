/**
 * Documentation commands (v71, UI-100..102 / DM-47). One `document.*` command
 * per documentation store action, with typed arguments: the Navigator, the
 * Properties rail and the sheet editor fill the arguments from their gesture,
 * and a dev session runs any of them by id through `window.__caddRun(id, args)`
 * (UI-106). Every command that changes data runs its slice action, which is
 * one `commit()`: one undo step, one ActionEvent.
 *
 * Commands that need arguments stay out of the command palette (see
 * `needsArgs`); their gestures are their surface.
 *
 * Section layout (A7): later slices APPEND to their own section at the end
 * rather than editing shared lines. S2 owns folders / presets / sheets / views;
 * S4 (Navigator), S8 (sheet editor) and S9 (issue sets) have stubs.
 */
import type {
  Id,
  IssueDocumentPatch,
  IssueEntry,
  LayerState,
  SheetGroup,
  ViewPreset,
  ViewSettingsMode,
} from '@core/index';
import type { ViewDeleteTarget, ViewPresetSettingsPatch } from '@state/slices/doc';
import { useStore, type AppState } from '@state/store';
import { INHERITANCE_MARKS, useDisplayPrefs, type InheritanceMarks } from '@state/displayPrefs';
import { registerCommands, type Command, type CommandArgs } from './registry';

/**
 * One documentation command. `params` documents the arguments (name -> what it
 * is; `name?` = optional); `run` receives them typed as `A`. The dev handle
 * is a trusted caller, so arguments are not validated beyond what the store
 * action itself refuses (a missing id is a quiet no-op there).
 */
const doc = <A extends CommandArgs>(
  id: string,
  label: string,
  description: string,
  params: Record<string, string>,
  run: (s: AppState, a: A) => unknown,
): Command => ({
  id: `document.${id}`,
  label,
  description,
  params,
  // Documentation lives in the model (one-model lens): an open 2D drawing or
  // definition closes first, so the action reaches the model's collections.
  // `s` is the snapshot from before the switch: data fields such as
  // `hiddenLayerIds` would still be the item's, so `run` gets fresh state.
  run: (s, args) => {
    s.ensureHostActive();
    return run(useStore.getState(), (args ?? {}) as A);
  },
});

/** Menu words for Options > Navigator > Inheritance marks. */
const MARK_WORDS: Record<InheritanceMarks, string> = {
  off: 'Off',
  tone: 'Exception tone',
  lines: 'Branch lines',
  both: 'Both',
};

registerCommands([
  // --- S2: folders (Views tab) ---
  doc<{ name: string; parentId?: Id }>(
    'addViewFolder',
    'New folder',
    'Add a folder to the Views tab. Returns its id.',
    { name: 'folder name', 'parentId?': 'parent folder id (absent = top level)' },
    (s, a) => s.addViewFolder(a.name, a.parentId),
  ),
  doc<{ folderId: Id; name: string }>(
    'renameFolder',
    'Rename folder',
    'Rename a Views folder.',
    { folderId: 'folder id', name: 'new name' },
    (s, a) => s.renameFolder(a.folderId, a.name),
  ),
  doc<{ folderId: Id; parentId?: Id | null; index?: number }>(
    'moveFolder',
    'Move folder',
    'Move a folder under another folder (null = top level) at a position among its siblings.',
    { folderId: 'folder id', 'parentId?': 'new parent folder id, null for top level', 'index?': 'position among siblings' },
    (s, a) => s.moveFolder(a.folderId, a.parentId ?? null, a.index),
  ),
  doc<{ folderId: Id; mode?: 'keepContents' | 'deleteViews' }>(
    'deleteFolder',
    'Delete folder',
    'Delete a folder. Its views and subfolders move up, or with mode deleteViews its views go too, with their drawings.',
    { folderId: 'folder id', 'mode?': 'keepContents (default) or deleteViews' },
    (s, a) => s.deleteFolder(a.folderId, a.mode),
  ),
  doc<{ viewId: Id; folderId?: Id | null; index?: number }>(
    'moveViewToFolder',
    'Move view to folder',
    'Move a view into a folder (null = no folder) at a position.',
    { viewId: 'view id', 'folderId?': 'target folder id, null for none', 'index?': 'position in the folder' },
    (s, a) => s.moveViewToFolder(a.viewId, a.folderId ?? null, a.index),
  ),
  doc<{ folderId: Id; presetId?: Id | null; policy?: 'apply' | 'keepManual' }>(
    'setFolderPreset',
    'Set folder view preset',
    'Give a folder a view preset (null clears). Returns the manual views that would change; apply makes them follow the folder, keepManual leaves them.',
    { folderId: 'folder id', 'presetId?': 'view preset id, null clears', 'policy?': 'keepManual (default) or apply' },
    (s, a) => s.setFolderPreset(a.folderId, a.presetId ?? null, a.policy),
  ),

  // --- S2: view settings ---
  doc<{ name: string; settings?: ViewPreset['settings']; fromViewId?: Id }>(
    'addViewPreset',
    'New view preset',
    'Add a view preset from settings, or from what a view shows now. Returns its id.',
    { name: 'preset name', 'settings?': 'preset settings', 'fromViewId?': 'capture this view\'s settings' },
    (s, a) => s.addViewPreset(a.name, a.settings, a.fromViewId),
  ),
  doc<{ presetId: Id; name?: string; settings?: ViewPresetSettingsPatch }>(
    'updateViewPreset',
    'Edit view preset',
    'Rename a view preset or change its settings (a setting set to null is cleared).',
    { presetId: 'view preset id', 'name?': 'new name', 'settings?': 'settings patch' },
    (s, a) => s.updateViewPreset(a.presetId, { name: a.name, settings: a.settings }),
  ),
  doc<{ presetId: Id }>(
    'deleteViewPreset',
    'Delete view preset',
    'Delete a view preset. The views it styled keep what they show, as manual settings.',
    { presetId: 'view preset id' },
    (s, a) => s.deleteViewPreset(a.presetId),
  ),
  doc<{ viewId: Id; mode: ViewSettingsMode; presetId?: Id }>(
    'setViewSettingsMode',
    'Set view settings mode',
    'Switch a view between inherit, preset and manual. Manual keeps what the view shows now.',
    { viewId: 'view id', mode: 'inherit, preset or manual', 'presetId?': 'view preset id (preset mode)' },
    (s, a) => s.setViewSettingsMode(a.viewId, a.mode, a.presetId),
  ),
  doc<{ viewId: Id; presetId: Id }>(
    'setViewPreset',
    'Use view preset',
    'Put a view on a view preset.',
    { viewId: 'view id', presetId: 'view preset id' },
    (s, a) => s.setViewPreset(a.viewId, a.presetId),
  ),
  doc<{ viewId: Id }>(
    'detachFromFolder',
    'Stop following folder',
    'The view keeps what it shows now as manual settings and stops following its folder.',
    { viewId: 'view id' },
    (s, a) => s.detachFromFolder(a.viewId),
  ),

  // --- S2: layer presets ---
  doc<{ name: string; hiddenLayerIds?: Id[]; fromCurrent?: boolean }>(
    'addLayerPreset',
    'New layer preset',
    'Add a layer preset from a hidden-layer list, or from the layers shown now. Returns its id.',
    { name: 'preset name', 'hiddenLayerIds?': 'layers off', 'fromCurrent?': 'capture the layers shown now' },
    (s, a) =>
      s.addLayerPreset(
        a.name,
        a.hiddenLayerIds ?? (a.fromCurrent ? Object.keys(s.hiddenLayerIds).filter((id) => s.hiddenLayerIds[id]) : []),
      ),
  ),
  doc<{ presetId: Id; layerId?: Id | null; state: LayerState | 'locked' | 'unlocked' }>(
    'setLayerPresetState',
    'Set layer state in preset',
    'Set one layer\'s state in a layer preset (layerId null = every layer it does not name, including later ones).',
    { presetId: 'layer preset id', 'layerId?': 'layer id, null for other layers', state: 'visible, grey, hidden, locked or unlocked' },
    (s, a) => s.setLayerPresetState(a.presetId, a.layerId ?? null, a.state),
  ),
  doc<{ presetId: Id; name: string }>(
    'renameLayerPreset',
    'Rename layer preset',
    'Rename a layer preset.',
    { presetId: 'layer preset id', name: 'new name' },
    (s, a) => s.renameLayerPreset(a.presetId, a.name),
  ),
  doc<{ presetId: Id }>(
    'deleteLayerPreset',
    'Delete layer preset',
    'Delete a layer preset. Views that used it keep the layers it hid.',
    { presetId: 'layer preset id' },
    (s, a) => s.deleteLayerPreset(a.presetId),
  ),

  // --- S2: sheets (document.addSheet is the Document menu's New Sheet, in appCommands) ---
  doc<{ name: string; parentId?: Id; numberPrefix?: string; numbering?: SheetGroup['numbering'] }>(
    'addSheetGroup',
    'New sheet group',
    'Add a sheet group (a numbering scope). Returns its id.',
    { name: 'group name', 'parentId?': 'parent group id', 'numberPrefix?': 'number prefix, e.g. DA-', 'numbering?': 'own numbering' },
    (s, a) => s.addSheetGroup(a.name, { parentId: a.parentId, numberPrefix: a.numberPrefix, numbering: a.numbering }),
  ),
  doc<{ groupId: Id; name?: string; numberPrefix?: string | null; numbering?: SheetGroup['numbering'] | null }>(
    'updateSheetGroup',
    'Edit sheet group',
    'Rename a sheet group or change its prefix or numbering (null clears).',
    { groupId: 'sheet group id', 'name?': 'new name', 'numberPrefix?': 'prefix, null clears', 'numbering?': 'numbering, null clears' },
    (s, a) => s.updateSheetGroup(a.groupId, { name: a.name, numberPrefix: a.numberPrefix, numbering: a.numbering }),
  ),
  doc<{ groupId: Id }>(
    'deleteSheetGroup',
    'Delete sheet group',
    'Delete a sheet group. Its sheets move to the parent group, numbers unchanged.',
    { groupId: 'sheet group id' },
    (s, a) => s.deleteSheetGroup(a.groupId),
  ),
  doc<{ sheetId: Id; groupId?: Id | null }>(
    'setSheetGroup',
    'Move sheet to group',
    'Put a sheet in a sheet group (null = none). Its number does not change.',
    { sheetId: 'sheet id', 'groupId?': 'sheet group id, null for none' },
    (s, a) => s.setSheetGroup(a.sheetId, a.groupId ?? null),
  ),
  doc<{ sheetId: Id; number: string }>(
    'setSheetNumber',
    'Set sheet number',
    'Set a sheet\'s number. Refused when another sheet uses it.',
    { sheetId: 'sheet id', number: 'sheet number' },
    (s, a) => s.setSheetNumber(a.sheetId, a.number),
  ),
  doc<{ order: Id[] }>(
    'reorderSheets',
    'Reorder sheets',
    'Set the sheet order: the listed sheets first, then the rest as they were.',
    { order: 'sheet ids in the new order' },
    (s, a) => s.reorderSheets(a.order),
  ),
  doc<{ sheetId: Id }>(
    'duplicateSheet',
    'Duplicate sheet',
    'Duplicate a sheet with its drawings, right after it, with the next free number. Returns the new id.',
    { sheetId: 'sheet id' },
    (s, a) => s.duplicateSheet(a.sheetId),
  ),
  doc<{ sheetId: Id; viewId: Id; rect?: { x: number; y: number; w: number; h: number } }>(
    'addDrawing',
    'Place view on sheet',
    'Place a view on a sheet as a drawing with the next free number. Returns its id.',
    { sheetId: 'sheet id', viewId: 'view id', 'rect?': 'frame on the page in mm' },
    (s, a) => s.addDrawing(a.sheetId, a.viewId, a.rect),
  ),

  // --- S2: views ---
  doc<{ viewId: Id; name?: string }>(
    'duplicateView',
    'Duplicate view',
    'Duplicate a view (same source and settings) next to it in its folder. Returns the new id.',
    { viewId: 'view id', 'name?': 'name for the new view' },
    (s, a) => s.duplicateView(a.viewId, a.name),
  ),
  doc<{ target: ViewDeleteTarget }>(
    'viewDeletePreview',
    'What a delete removes',
    'List the views, drawings and sheets a delete would take with it.',
    { target: '{kind: views, viewIds} | {kind: storey, levelId} | {kind: section, sectionLineId}' },
    (s, a) => s.viewDeletePreview(a.target),
  ),
  doc<{ target: ViewDeleteTarget }>(
    'deleteViewCascade',
    'Delete view',
    'Delete views, or a storey or section line with all its views, together with their drawings, as one undo step.',
    { target: '{kind: views, viewIds} | {kind: storey, levelId} | {kind: section, sectionLineId}' },
    (s, a) => s.deleteViewCascade(a.target),
  ),

  // --- S4 Navigator ---
  doc<{ folderId: Id; sort?: 'name' | 'source' | null }>(
    'setFolderSort',
    'Sort folder',
    'Order a folder\'s views in the Navigator: by name, by source, or as placed (null).',
    { folderId: 'folder id', 'sort?': 'name, source, or null for as placed' },
    (s, a) => s.setFolderSort(a.folderId, a.sort ?? null),
  ),
  doc<{ viewId: Id; scale: number }>(
    'setViewScale',
    'Set view scale',
    'Set a view\'s own scale (the one it shows unless its view preset sets a scale).',
    { viewId: 'view id', scale: 'scale denominator, e.g. 100 for 1:100' },
    (s, a) => s.setViewScale(a.viewId, a.scale),
  ),
  doc<{ viewId: Id; presetId?: Id | null }>(
    'setViewLayerPreset',
    'Set view layer preset',
    'Show a manual view\'s layers through a layer preset, or (null) through its own layers again.',
    { viewId: 'view id', 'presetId?': 'layer preset id, null for the view\'s own layers' },
    (s, a) => s.setViewLayerPreset(a.viewId, a.presetId ?? null),
  ),
  // --- S4b Navigator: the Unused lens ---
  doc<{ viewIds?: Id[]; viewPresetIds?: Id[]; layerPresetIds?: Id[]; folderIds?: Id[] }>(
    'purgeUnused',
    'Purge unused',
    'Remove views on no sheet, presets nothing uses and folders with no views, as one undo step. Items in use are kept.',
    {
      'viewIds?': 'view ids',
      'viewPresetIds?': 'view preset ids',
      'layerPresetIds?': 'layer preset ids',
      'folderIds?': 'view folder ids with no view in them',
    },
    (s, a) => s.purgeUnused(a),
  ),
  {
    id: 'document.sheetSettings',
    label: 'Sheets…',
    menu: 'document',
    group: 'Views & Sheets',
    order: 31,
    description: 'Paper size, title block, drawings and export of the model\'s sheets.',
    active: (s) => s.resourceWindows.sheetSettings,
    // Opening the window opens no sheet and leaves the open item where it is
    // (a sheet template stays in its tile); a row's open button opens a sheet.
    run: () => useStore.getState().toggleResourceWindow('sheetSettings'),
  },
  {
    id: 'document.viewSettings',
    label: 'View settings…',
    menu: 'document',
    group: 'Views & Sheets',
    order: 32,
    description: 'The settings every tile draws through: scale, layer preset, works status, 3D style.',
    active: (s) => s.viewSettingsCardTileId !== null,
    // The card at the focused tile's link badge (a second run closes it).
    run: (s) => s.openViewSettingsCard(),
  },
  // Options > Navigator > Inheritance marks (UI-2 A / UI-37: default Both).
  ...INHERITANCE_MARKS.map<Command>((marks, i) => ({
    id: `navigator.inheritanceMarks.${marks}`,
    label: `Inheritance marks: ${MARK_WORDS[marks]}`,
    menu: 'options',
    group: 'Navigator',
    order: 90 + i,
    description: 'How the Navigator shows which views follow their folder\'s view preset.',
    active: () => useDisplayPrefs.getState().inheritanceMarks === marks,
    run: () => useDisplayPrefs.getState().setInheritanceMarks(marks),
  })),
  // --- S7 working copy: the settings every tile draws through (K-23 A10) ---
  doc<{ presetId?: Id | null }>(
    'setWorkingLayerPreset',
    'Show layers through a layer preset',
    'Every tile shows its layers through a layer preset, or (null) keeps them as they are. Not saved to the view until Update view.',
    { 'presetId?': 'layer preset id, null for the layers as they are' },
    (s, a) => s.setWorkingLayerPreset(a.presetId ?? null),
  ),
  doc<{ scale: number }>(
    'setWorkingScale',
    'Set working scale',
    'The scale the 2D tiles draw at. Not saved to the view until Update view.',
    { scale: 'scale denominator, e.g. 100 for 1:100' },
    (s, a) => s.setWorkingScale(a.scale),
  ),
  doc<{ how?: 'preset' | 'manual' }>(
    'updateView',
    'Update view',
    'Save the tiles\' settings into the open view, as one undo step. A view on a view preset needs how: preset or manual.',
    { 'how?': '"preset" updates its view preset, "manual" makes the view manual first' },
    (s, a) => s.updateViewFromWorking(a.how),
  ),
  doc<Record<string, never>>(
    'restoreView',
    'Restore view settings',
    'Put the open view\'s saved settings back on every tile.',
    {},
    (s) => s.restoreView(),
  ),
  // --- S8 sheet editor (UI-60..77, A4) ---
  doc<{ sheetId: Id; viewportId: Id; title?: string | null }>(
    'setDrawingTitle',
    'Set drawing title',
    'Give a drawing its own title, or (null) let it follow its view\'s name.',
    { sheetId: 'sheet id', viewportId: 'drawing id', 'title?': 'title, null follows the view' },
    (s, a) => s.setDrawingTitle(a.sheetId, a.viewportId, a.title ?? null),
  ),
  doc<{ sheetId: Id; viewportId: Id; hidden: boolean }>(
    'setDrawingTitleHidden',
    'Show or hide drawing title',
    'Show or hide the title line under a drawing.',
    { sheetId: 'sheet id', viewportId: 'drawing id', hidden: 'true hides the title' },
    (s, a) => s.setDrawingTitleHidden(a.sheetId, a.viewportId, !!a.hidden),
  ),
  doc<{ sheetId: Id; viewportId: Id; number: string }>(
    'setDrawingNumber',
    'Set drawing number',
    'Set a drawing\'s number. Refused when the sheet already prints it.',
    { sheetId: 'sheet id', viewportId: 'drawing id', number: 'drawing number' },
    (s, a) => s.setDrawingNumber(a.sheetId, a.viewportId, a.number),
  ),
  doc<{ sheetId: Id; viewportId: Id; dx: number; dy: number }>(
    'moveDrawing',
    'Move drawing',
    'Move a drawing on its sheet by dx, dy mm (the drawings lined up with it move along).',
    { sheetId: 'sheet id', viewportId: 'drawing id', dx: 'mm to the right', dy: 'mm up' },
    (s, a) => s.nudgeDrawing(a.sheetId, a.viewportId, a.dx, a.dy),
  ),
  doc<{ sheetId: Id; viewportId: Id; toSheetId: Id }>(
    'moveDrawingToSheet',
    'Move drawing to sheet',
    'Move a drawing to another sheet, keeping its position on the page.',
    { sheetId: 'sheet id', viewportId: 'drawing id', toSheetId: 'target sheet id' },
    (s, a) => s.moveDrawingToSheet(a.sheetId, a.viewportId, a.toSheetId),
  ),
  doc<{ sheetId: Id; itemId: Id; alignWith?: Id; scale?: number; rect?: { x: number; y: number; w: number; h: number } }>(
    'placeDrawing2d',
    'Place 2D drawing on sheet',
    'Place a whole 2D drawing on a sheet, optionally lined up with a plan drawing by shared coordinates. Returns its id.',
    {
      sheetId: 'sheet id',
      itemId: '2D drawing id',
      'alignWith?': 'plan drawing id to line up with',
      'scale?': 'scale denominator when standing alone',
      'rect?': 'frame on the page in mm',
    },
    (s, a) => s.placeItemDrawing(a.sheetId, a.itemId, { alignWith: a.alignWith, scale: a.scale, rect: a.rect }),
  ),
  doc<{ sheetId: Id; viewportId: Id; alignWith?: Id | null }>(
    'setDrawingAlign',
    'Line up 2D drawing',
    'Line a 2D drawing up with a plan drawing on its sheet, or (null) let it stand alone.',
    { sheetId: 'sheet id', viewportId: 'drawing id', 'alignWith?': 'plan drawing id, null stands alone' },
    (s, a) => s.setDrawingAlign(a.sheetId, a.viewportId, a.alignWith ?? null),
  ),
  doc<{ sheetId: Id; viewportId: Id; scale: number }>(
    'setDrawingScale',
    'Set 2D drawing scale',
    'The scale of a 2D drawing that stands alone (a view drawing takes its view\'s scale), or the size of a schedule drawing: 0.5 prints its table twice as large.',
    { sheetId: 'sheet id', viewportId: 'drawing id', scale: 'scale denominator' },
    (s, a) => s.setItemDrawingScale(a.sheetId, a.viewportId, a.scale),
  ),
  doc<{ sheetId: Id; token: string; value?: string | null }>(
    'setSheetField',
    'Set sheet text field',
    'A sheet\'s own value for a text field its template shows (null clears it).',
    { sheetId: 'sheet id', token: 'field name inside the double braces', 'value?': 'value, null clears' },
    (s, a) => s.setSheetField(a.sheetId, a.token, a.value ?? null),
  ),
  doc<{ groupId: Id; token: string; value?: string | null }>(
    'setSheetGroupField',
    'Set sheet group text field',
    'A sheet group\'s value for a text field; its sheets inherit it (null clears it).',
    { groupId: 'sheet group id', token: 'field name inside the double braces', 'value?': 'value, null clears' },
    (s, a) => s.setSheetGroupField(a.groupId, a.token, a.value ?? null),
  ),
  doc<{ templateId?: Id | null }>(
    'setDefaultTemplate',
    'Set default sheet template',
    'The sheet template new sheets use (null: the first one).',
    { 'templateId?': 'sheet template id, null for the first one' },
    (s, a) => s.setDefaultTemplate(a.templateId ?? null),
  ),
  doc<{ sheetId: Id; on: boolean }>(
    'setSheetPageBorder',
    'Set sheet page border',
    'Print the 0.4 mm page edge of a sheet, or not.',
    { sheetId: 'sheet id', on: 'true prints the edge' },
    (s, a) => s.setSheetPageBorder(a.sheetId, a.on),
  ),
  doc<{ format: 'name-rl' | 'rl-name' }>(
    'setDatumLabel',
    'Set datum label format',
    'How storey datums read in sections and elevations: "FIRST FLOOR RL 13.000" or "RL 13,000 / FIRST FLOOR".',
    { format: "'name-rl' or 'rl-name'" },
    (s, a) => s.setDatumLabel(a.format === 'rl-name' ? 'rl-name' : 'name-rl'),
  ),
  doc<{ viewId: Id; groupId?: Id | null }>(
    'placeViewOnNewSheet',
    'Place view on a new sheet',
    'Create a sheet in a sheet group with the default template, holding the view. Returns the sheet id.',
    { viewId: 'view id', 'groupId?': 'sheet group id, null for none' },
    (s, a) => s.placeViewOnNewSheet(a.viewId, a.groupId ?? null),
  ),
  // --- S9 issue sets: appended by S9 ---
  doc<{ name: string }>(
    'addIssueSet',
    'New issue set',
    'Add an issue set with one PDF document listing the top sheet groups and loose sheets. Returns its id.',
    { name: 'issue set name' },
    (s, a) => s.addIssueSet(a.name),
  ),
  doc<{ setId: Id; name?: string; purposeDefault?: string | null }>(
    'updateIssueSet',
    'Edit issue set',
    'Rename an issue set or set its default purpose (null clears it).',
    { setId: 'issue set id', 'name?': 'new name', 'purposeDefault?': 'default purpose, null clears' },
    (s, a) => s.updateIssueSet(a.setId, { name: a.name, purposeDefault: a.purposeDefault }),
  ),
  doc<{ setId: Id }>(
    'deleteIssueSet',
    'Delete issue set',
    'Delete an issue set. Issues already recorded from it stay in the record.',
    { setId: 'issue set id' },
    (s, a) => s.deleteIssueSet(a.setId),
  ),
  doc<{ setId: Id; name: string; entries?: IssueEntry[] }>(
    'addIssueDocument',
    'Add issue document',
    'Add a document (one file, or one family of split files) to an issue set. Returns its id.',
    { setId: 'issue set id', name: 'document name', 'entries?': 'what it lists: {kind: group, groupId} or {kind: sheet, sheetId}' },
    (s, a) => s.addIssueDocument(a.setId, a.name, a.entries),
  ),
  doc<{ setId: Id; docId: Id; patch: IssueDocumentPatch }>(
    'updateIssueDocument',
    'Edit issue document',
    'Change a document: name, entries, fileNameTemplate, split (one-file, per-group, per-sheet) or format (pdf, svg).',
    { setId: 'issue set id', docId: 'document id', patch: 'fields to change' },
    (s, a) => s.updateIssueDocument(a.setId, a.docId, a.patch),
  ),
  doc<{ setId: Id; docId: Id }>(
    'removeIssueDocument',
    'Remove issue document',
    'Remove a document from an issue set (its last document stays).',
    { setId: 'issue set id', docId: 'document id' },
    (s, a) => s.removeIssueDocument(a.setId, a.docId),
  ),
  doc<{ setId: Id; docId: Id; index: number }>(
    'moveIssueDocument',
    'Move issue document',
    'Move a document to a position in its issue set.',
    { setId: 'issue set id', docId: 'document id', index: 'new position, from 0' },
    (s, a) => s.moveIssueDocument(a.setId, a.docId, a.index),
  ),
  doc<{ setId: Id }>(
    'publishIssue',
    'Publish issue set',
    'Open Publish for an issue set: review, render, check, then record the issue (the one step that cannot be undone).',
    { setId: 'issue set id' },
    (s, a) => (s.model.issueSets[a.setId] ? s.openPublish(a.setId) : undefined),
  ),
]);
