/**
 * The Navigator's row model (S4, D17 B / UI-10..25). Pure: it reads the host
 * model and a few store fields and returns rows, so the Tabs style and the
 * Tree style (S4b) render the same data, and tests/navigatorModel.test.ts
 * checks every rule without a DOM.
 *
 * Two steps:
 * 1. `projectNodes` / `viewsNodes` / `sheetsNodes` / `issuesNodes` build each
 *    lens as a tree of {@link NavNode}s (what is listed, in which order, with
 *    which datum, marks and filter facts).
 * 2. `flattenNav` turns a tree into the rows on screen: expansion, the open
 *    item (bold + accent bar, a dot on a collapsed row that holds it), the
 *    Placed / Issued chips and the search (ancestors of a match stay, the open
 *    item stays muted when a filter would hide it), options blocks, and the
 *    inheritance branch lines.
 *
 * Row keys are stable strings ('view:<id>', 'folder:<id>', ...): expansion,
 * the open item, the selection and the options blocks are all sets of keys.
 */
import {
  childFolders,
  drawingNumberOf,
  drawingScaleOf,
  drawingTitle,
  exceptionOf,
  folderOf,
  plantName, lampName,
  inheritedPresetOf,
  resolveViewSettings,
  documentSheetIds,
  sheetNumberOf,
  sheetsInBookOrder,
  isElevationView,
  type Id,
  type IssueEntry,
  type ProjectItemKind,
  type ProjectItems,
  type SceneModel,
  type SectionLine,
  type Sheet,
  type SheetGroup,
  type View,
  type ViewFolder,
  datumOffsetOf,
  rlText,
  schedulesOf,
} from '@core/index';
import type { InheritanceMarks, NavTab } from '@state/displayPrefs';

// --- nodes -------------------------------------------------------------------

/** Row icons, drawn in house (navIcons.tsx). */
export type NavIconName =
  | 'storey'
  | 'section'
  | 'elevation'
  | 'cube'
  | 'drafting'
  | 'folder'
  | 'plan'
  | 'sheet'
  | 'template'
  | 'set'
  | 'issue'
  | 'doc'
  | 'group'
  | 'terrain'
  | 'solid'
  | 'object'
  | 'viewpreset'
  | 'layerpreset'
  | 'model'
  | 'wall'
  | 'opening'
  | 'stair'
  | 'structure'
  | 'room'
  | 'roof'
  | 'railing'
  | 'plant'
  | 'plantingArea'
  | 'lamp'
  | 'line'
  | 'region'
  | 'text'
  | 'underlay'
  | 'filter'
  | 'schedule';

/**
 * The element kinds the Model lenses list (S4b; K-34 A: the kinds Ownplan
 * stores). An id is unique across kinds; the kind picks the select, rename
 * and delete action.
 */
export type ElementKind =
  | 'wall'
  | 'opening'
  | 'stair'
  | 'structural'
  | 'room'
  | 'roof'
  | 'railing'
  | 'plant'
  | 'plantingArea'
  | 'lamp'
  | 'extrusion'
  | 'revolve'
  | 'sweep'
  | 'loft'
  | 'importedModel'
  | 'object'
  | 'group'
  | 'terrain'
  | 'filledRegion'
  | 'line'
  | 'annotation'
  | 'underlay';
export interface ElementRef {
  kind: ElementKind;
  id: Id;
}

/**
 * What a row stands for. The Navigator's actions (navActions.ts) switch on
 * `t`; the row model never calls the store.
 */
export type NavTarget =
  | { t: 'none' }
  | { t: 'storey'; id: Id }
  | { t: 'section'; id: Id }
  | { t: 'view'; id: Id }
  | { t: '3d' }
  | { t: 'drawing2d'; id: Id }
  // An underlay (PDF page, image, DXF) in a 2D drawing: selects it, opening the drawing first.
  | { t: 'underlay'; itemId: Id; id: Id }
  | { t: 'template'; id: Id }
  | { t: 'definition'; id: Id }
  | { t: 'otherModel'; id: Id }
  | { t: 'group'; id: Id }
  | { t: 'terrain'; id: Id }
  | { t: 'revolve'; id: Id }
  | { t: 'sweep'; id: Id }
  | { t: 'loft'; id: Id }
  | { t: 'folder'; id: Id }
  | { t: 'sheetGroup'; id: Id }
  | { t: 'sheet'; id: Id }
  | { t: 'drawing'; sheetId: Id; viewportId: Id }
  | { t: 'issueSet'; id: Id }
  | { t: 'schedule'; id: Id }
  | { t: 'issueDoc'; setId: Id; docId: Id }
  | { t: 'issue'; id: Id }
  | { t: 'viewPreset'; id: Id }
  | { t: 'layerPreset'; id: Id }
  | { t: 'element'; ref: ElementRef }
  | { t: 'elements'; refs: ElementRef[] };

/**
 * What one click does (OQ-19 A): documentation rows open, model rows select
 * (double-click, Enter or the ▸ chip enters them), containers fold.
 */
export type NavAction = 'open' | 'select' | 'toggle';

/** What a row can be dragged as: a view or folder (into folders), a 2D drawing or a placed drawing (onto sheets). */
export type NavDragKind = 'view' | 'folder' | 'item2d' | 'drawing' | 'schedule';

export interface NavNode {
  key: string;
  label: string;
  /** What the rename field starts from, where the label says more than the name (a mark or a number before it). */
  name?: string;
  icon?: NavIconName;
  /** Number column (sheet and drawing numbers). */
  no?: string;
  /** The one muted datum on the right (RL, scale, paper size, prefix). */
  datum?: string;
  title?: string;
  action: NavAction;
  target: NavTarget;
  /** A section heading (small caps line) rather than a row. */
  heading?: boolean;
  /** Expanded unless the user folded it (containers only). */
  defaultOpen?: boolean;
  children?: NavNode[];
  /** Shown under an open heading or container that has no children. */
  empty?: string;
  /** Which chips judge this row (views and sheets). */
  filter?: 'view' | 'sheet';
  placed?: boolean;
  issued?: boolean;
  /** Model rows that open an editing context show the ▸ chip. */
  enter?: boolean;
  /** Which options block the row's options button opens; a view preset's opens the preset dialog. */
  options?: 'view' | 'folder' | 'preset';
  /** The item carries options (the button stays visible, muted). */
  optionsSet?: boolean;
  /** Exception tone: a view in a folder with a view preset that does not follow it. */
  exception?: boolean;
  /** A folder that carries or inherits a view preset starts a branch line. */
  line?: boolean;
  /** The key of the folder line this row branches off (it inherits from it). */
  branchOf?: string;
  /** Drop target for a dragged view or folder: a folder id, or null for "no folder". */
  dropFolder?: Id | null;
  draggable?: NavDragKind;
  /** Drop target on a sheet row: views and 2D drawings place on it, drawings move to it (4.2.5). */
  dropSheet?: Id;
  /** Drop target on a sheet group row: a view dropped here gets a new sheet in the group (4.2.5). */
  dropGroup?: Id;
  /** Extra words search matches (an id the user types, a source name). */
  searchExtra?: string;
  /** A Tree-style root (bold, the strongest level; K-34 refinement). */
  root?: boolean;
  /** The row carries a Purge tick (Unused lens); the value is its default state. */
  tick?: boolean;
  /** Elements the row's eye shows and hides (Model lenses); absent = no eye. */
  els?: ElementRef[];
  /** On a locked layer: listed, but not selected, renamed or deleted from here (UI-97). */
  locked?: boolean;
  /** A definition row for a profile editor (Dev Note 0994667d): no Duplicate or Place into. */
  profileEditor?: boolean;
  /** A container whose menu starts a new item of this kind (the Objects box: object and revolve editors). */
  creates?: 'definition';
  /** The Storeys box: its menu opens Storey settings (as every storey row's does). */
  storeys?: boolean;
}

/** Everything the lens builders read. */
export interface NavInput {
  /** The host model (A1): the model's lists, even while an item is open. */
  host: SceneModel;
  items: ProjectItems;
  /** A project item's model (active or parked), for a 2D drawing's own views. */
  itemModel: (id: Id) => SceneModel | null;
  /** Paper size of each sheet template, by item id. */
  templateSizes: Record<Id, string>;
  /** Sheets that went out in an Issue record (S9 feeds the ledger; empty until then). */
  issuedSheetIds: ReadonlySet<Id>;
  /** Issue records, newest first (from the S9 ledger). */
  /** History rows; `setName` is the issue set as published (two sets can share a purpose). */
  /** `seq` (the issue number) and `publishedAt` (ISO time) tell apart issues that share set, purpose and date. */
  issues: { id: Id; seq?: number; rev: string; purpose: string; date?: string; publishedAt?: string; setName?: string }[];
  /** Each issued sheet's current revision (from the ledger); absent = the title block's. */
  revisions?: Readonly<Record<Id, string>>;
  /** Saved views a view tile shows right now (the Unused lens never pre-ticks them for Purge). */
  tileViewIds?: ReadonlySet<Id>;
}

/**
 * An Issue History row's label: "Set: purpose", or the purpose alone when there is
 * no set name or the purpose repeats it (a purpose that defaults to the set name).
 */
export const issueLabel = (setName: string | undefined, purpose: string): string => {
  const name = setName?.trim() ?? '';
  if (!name || name.toLowerCase() === purpose.trim().toLowerCase()) return purpose;
  return `${name}: ${purpose}`;
};

/** A storey's datum: its RL in metres, under the project datum offset (v94). */
export const RL = (elevationMm: number, datumOffset = 0): string => rlText(elevationMm + datumOffset);

/** A view's icon; with the model, a view driven by an elevation marker shows the elevation icon (v84). */
export const viewIcon = (v: View, m?: SceneModel): NavIconName =>
  v.kind === '3d' ? 'cube' : m && isElevationView(m, v) ? 'elevation' : v.kind === 'section' ? 'section' : v.kind === 'elevation' ? 'elevation' : 'plan';

/**
 * A view's source name ("GROUND FLOOR", "S-01", a 2D drawing's name), or ''
 * when it names none. `drawingNames` names the 2D drawings (v115).
 */
export const viewSourceName = (m: SceneModel, v: View, drawingNames?: Readonly<Record<Id, string>>): string => {
  if (v.itemId) return drawingNames?.[v.itemId] ?? '';
  if (v.sectionLineId) return m.sectionLines[v.sectionLineId]?.name ?? '';
  if (v.kind === 'plan' && v.levelId) return m.levels[v.levelId]?.name ?? '';
  return '';
};

/** What a view row shows beyond its view: placed, issued (UI-25), its 2D drawing's name. */
type ViewFacts = { placed: Set<Id>; issued: Set<Id>; drawingNames: Record<Id, string> };

/** Views placed on a sheet, and placed on an issued sheet (UI-25). */
const placementsOf = (input: NavInput): ViewFacts => {
  const placed = new Set<Id>();
  const issued = new Set<Id>();
  for (const sh of Object.values(input.host.sheets)) {
    for (const vp of Object.values(sh.viewports)) {
      placed.add(vp.viewId);
      if (input.issuedSheetIds.has(sh.id)) issued.add(vp.viewId);
    }
  }
  const drawingNames = Object.fromEntries(input.items.drawings2d.map((it) => [it.id, it.name]));
  return { placed, issued, drawingNames };
};

// --- Project lens ------------------------------------------------------------

export const box = (
  key: string,
  label: string,
  icon: NavIconName,
  children: NavNode[],
  extra: Partial<NavNode> = {},
): NavNode => ({ key, label, icon, action: 'toggle', target: { t: 'none' }, defaultOpen: true, children, ...extra });

const heading = (key: string, label: string, children: NavNode[], extra: Partial<NavNode> = {}): NavNode => ({
  key,
  label,
  heading: true,
  action: 'toggle',
  target: { t: 'none' },
  defaultOpen: true,
  children,
  ...extra,
});

/** The sheet template rows (Sheets tab, and the Project tab's project items). */
const templateNodes = (input: NavInput): NavNode[] =>
  input.items.sheetTemplates.map<NavNode>((it) => ({
    key: `tpl:${it.id}`,
    label: it.name,
    icon: 'template',
    datum: input.templateSizes[it.id],
    action: 'open',
    target: { t: 'template', id: it.id },
  }));

/**
 * Project (UI-11 / UI-14): Sources (storeys top first with RL, sections,
 * legacy elevations, the one 3D row, 2D drawings with their own views, sheet
 * templates), the
 * model's Contents (collapsed: groups, terrains, solids, object definitions),
 * and the Presets (view and layer presets).
 */
export const projectNodes = (input: NavInput): NavNode[] => {
  const m = input.host;
  const sources: NavNode[] = [];
  const storeys = Object.values(m.levels)
    .sort((a, b) => b.elevation - a.elevation)
    .map<NavNode>((l) => ({
      key: `storey:${l.id}`,
      label: l.name,
      icon: 'storey',
      datum: RL(l.elevation, datumOffsetOf(m)),
      action: 'open',
      target: { t: 'storey', id: l.id },
    }));
  if (storeys.length) sources.push(box('pk:storeys', 'Storeys', 'storey', storeys, { storeys: true }));
  const markerRow = (sl: SectionLine): NavNode => ({
    key: `section:${sl.id}`,
    label: sl.name,
    icon: sl.marker ? 'elevation' : 'section',
    action: 'open',
    target: { t: 'section', id: sl.id },
  });
  const lines = Object.values(m.sectionLines);
  const sections = lines.filter((sl) => !sl.marker).map(markerRow);
  if (sections.length) sources.push(box('pk:sections', 'Sections', 'section', sections));
  // Elevations (v84): the elevation and interior elevation markers, then any
  // legacy lineless view the load migration has not converted.
  const elevations = [
    ...lines.filter((sl) => sl.marker === 'elevation').map(markerRow),
    ...lines.filter((sl) => sl.marker === 'interior').map(markerRow),
    ...Object.values(m.views)
      .filter((v) => (v.kind === 'elevation' || v.kind === 'section') && !v.sectionLineId)
      .map<NavNode>((v) => ({
        key: `view:${v.id}`,
        label: v.name,
        icon: 'elevation',
        action: 'open',
        target: { t: 'view', id: v.id },
      })),
  ];
  if (elevations.length) sources.push(box('pk:elevations', 'Elevations', 'elevation', elevations));
  sources.push({ key: '3d', label: '3D', icon: 'cube', action: 'open', target: { t: '3d' } });
  const drawings = input.items.drawings2d.map<NavNode>((it) => {
    const im = input.itemModel(it.id);
    // Its underlays (Dev Note 29b1670f): placed from this row's menu, selected
    // from here or the canvas. Its views are in the Views tab, as the model's are (v115).
    const underlays = im ? Object.values(im.references) : [];
    const children: NavNode[] = [
      ...underlays.map<NavNode>((r) => ({
        key: `underlay:${it.id}:${r.id}`,
        label: r.name,
        icon: 'underlay',
        action: 'select',
        target: { t: 'underlay', itemId: it.id, id: r.id },
      })),
    ];
    return {
      key: `drawing:${it.id}`,
      label: it.name,
      icon: 'drafting',
      action: 'open',
      target: { t: 'drawing2d', id: it.id },
      draggable: 'item2d',
      defaultOpen: true,
      ...(children.length ? { children } : {}),
    };
  });
  if (drawings.length) sources.push(box('pk:drawings', '2D drawings', 'drafting', drawings));
  // Sheet templates are project items too (UI-14): listed here as well as in the Sheets tab.
  const templates = templateNodes(input);
  if (templates.length) sources.push(box('pk:templates', 'Sheet templates', 'template', templates));
  // Schedules (v111): live tables with their own spreadsheet view, placed on sheets.
  const schedules = schedulesOf(m).map<NavNode>((sc) => ({
    key: `sched:${sc.id}`,
    label: sc.name,
    icon: 'schedule',
    action: 'open',
    target: { t: 'schedule', id: sc.id },
    draggable: 'schedule',
  }));
  if (schedules.length) sources.push(box('pk:schedules', 'Schedules', 'schedule', schedules));

  const contents: NavNode[] = [];
  const groups = Object.values(m.groups).map<NavNode>((g) => ({
    key: `group:${g.id}`,
    label: g.name,
    icon: 'group',
    action: 'select',
    enter: true,
    target: { t: 'group', id: g.id },
  }));
  if (groups.length) contents.push(box('pk:groups', 'Groups', 'group', groups));
  const terrains = Object.values(m.terrains).map<NavNode>((t) => ({
    key: `terrain:${t.id}`,
    label: t.name,
    icon: 'terrain',
    action: 'select',
    enter: true,
    target: { t: 'terrain', id: t.id },
  }));
  if (terrains.length) contents.push(box('pk:terrains', 'Terrains', 'terrain', terrains));
  const solids: NavNode[] = [
    ...Object.values(m.revolves).map<NavNode>((r) => ({
      key: `revolve:${r.id}`,
      label: r.name,
      icon: 'solid',
      action: 'select',
      target: { t: 'revolve', id: r.id },
    })),
    ...Object.values(m.sweeps).map<NavNode>((s) => ({
      key: `sweep:${s.id}`,
      label: s.name,
      icon: 'solid',
      action: 'select',
      target: { t: 'sweep', id: s.id },
    })),
    ...Object.values(m.lofts).map<NavNode>((l) => ({
      key: `loft:${l.id}`,
      label: l.name,
      icon: 'solid',
      action: 'select',
      target: { t: 'loft', id: l.id },
    })),
  ];
  if (solids.length) contents.push(box('pk:solids', 'Solids', 'solid', solids));
  const roofs = Object.values(m.roofs ?? {}).map<NavNode>((r) => ({
    key: `roof:${r.id}`,
    label: r.name,
    icon: 'roof',
    action: 'select',
    target: { t: 'element', ref: { kind: 'roof', id: r.id } },
  }));
  if (roofs.length) contents.push(box('pk:roofs', 'Roofs', 'roof', roofs));
  const railings = Object.values(m.railings ?? {}).map<NavNode>((r) => ({
    key: `railing:${r.id}`,
    label: r.name,
    icon: 'railing',
    action: 'select',
    target: { t: 'element', ref: { kind: 'railing', id: r.id } },
  }));
  if (railings.length) contents.push(box('pk:railings', 'Railings', 'railing', railings));
  const plants = Object.values(m.plantingAreas ?? {}).map<NavNode>((a) => ({
    key: `plantingArea:${a.id}`,
    label: a.name,
    icon: 'plantingArea',
    action: 'select',
    target: { t: 'element', ref: { kind: 'plantingArea', id: a.id } },
  }));
  for (const p of Object.values(m.plants ?? {})) plants.push({
    key: `plant:${p.id}`,
    label: [p.mark, plantName(p)].filter(Boolean).join(' '),
    name: plantName(p),
    icon: 'plant',
    action: 'select',
    target: { t: 'element', ref: { kind: 'plant', id: p.id } },
  });
  if (plants.length) contents.push(box('pk:plants', 'Planting', 'plant', plants));
  const lamps = Object.values(m.lamps ?? {}).map<NavNode>((l) => ({
    key: `lamp:${l.id}`,
    label: [l.mark, lampName(l)].filter(Boolean).join(' '),
    icon: 'lamp',
    action: 'select',
    target: { t: 'element', ref: { kind: 'lamp', id: l.id } },
  }));
  if (lamps.length) contents.push(box('pk:lamps', 'Lamps', 'lamp', lamps));
  const defs = input.items.definitions.map<NavNode>((it) => ({
    key: `def:${it.id}`,
    label: it.name,
    icon: 'object',
    action: 'select',
    enter: true,
    target: { t: 'definition', id: it.id },
    ...(it.editor === 'profile' ? { profileEditor: true } : {}),
  }));
  // Always listed, empty or not, so a new object editor can be started from here (Dev Note).
  contents.push(box('pk:objects', 'Objects', 'object', defs, { empty: 'No objects yet', creates: 'definition' }));
  const others = input.items.otherModels.map<NavNode>((it) => ({
    key: `model:${it.id}`,
    label: it.name,
    icon: 'model',
    action: 'select',
    enter: true,
    target: { t: 'otherModel', id: it.id },
  }));
  if (others.length) contents.push(box('pk:models', 'Other models', 'model', others));

  const presets: NavNode[] = [];
  const vps = viewPresetRows(m);
  if (vps.length) presets.push(box('pk:vpresets', 'View presets', 'viewpreset', vps));
  const lps = Object.values(m.layerPresets)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map<NavNode>((p) => ({
      key: `lpreset:${p.id}`,
      label: p.name,
      icon: 'layerpreset',
      action: 'select',
      target: { t: 'layerPreset', id: p.id },
    }));
  if (lps.length) presets.push(box('pk:lpresets', 'Layer presets', 'layerpreset', lps));

  return [
    heading('p:src', 'Sources', sources),
    ...(contents.length ? [heading('p:contents', 'Contents', contents, { defaultOpen: false })] : []),
    ...(presets.length ? [heading('p:presets', 'Presets', presets, { defaultOpen: false })] : []),
  ];
};

// --- Views lens --------------------------------------------------------------

/** The view preset rows, by name (Project tab Presets and the Views tab's View presets box). */
export const viewPresetRows = (m: SceneModel): NavNode[] =>
  Object.values(m.viewPresets)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map<NavNode>((p) => ({
      key: `vpreset:${p.id}`,
      label: p.name,
      icon: 'viewpreset',
      action: 'select',
      target: { t: 'viewPreset', id: p.id },
      options: 'preset',
    }));

const sortedItems = (m: SceneModel, f: ViewFolder, drawingNames?: Readonly<Record<Id, string>>): View[] => {
  const views = f.items.map((id) => m.views[id]).filter((v): v is View => !!v);
  if (!f.sort) return views;
  const key = (v: View) => (f.sort === 'source' ? `${viewSourceName(m, v, drawingNames)} ` : '') + v.name;
  return [...views].sort((a, b) => key(a).localeCompare(key(b), undefined, { numeric: true }));
};

const viewNode = (
  m: SceneModel,
  v: View,
  facts: ViewFacts,
  line: string | null,
  inFolder: boolean,
): NavNode => {
  const resolved = resolveViewSettings(v, m);
  return {
    key: `view:${v.id}`,
    label: v.name,
    icon: viewIcon(v, m),
    datum: v.kind === '3d' ? undefined : `1:${resolved.scale}`,
    action: 'open',
    target: { t: 'view', id: v.id },
    filter: 'view',
    placed: facts.placed.has(v.id),
    issued: facts.issued.has(v.id),
    options: 'view',
    exception: inFolder && !!exceptionOf(m, v),
    ...(line && v.settingsMode === 'inherit' ? { branchOf: line } : {}),
    draggable: 'view',
    searchExtra: viewSourceName(m, v, facts.drawingNames),
  };
};

const folderNode = (
  m: SceneModel,
  f: ViewFolder,
  facts: ViewFacts,
  parentLine: string | null,
): NavNode => {
  const key = `folder:${f.id}`;
  const inherited = inheritedPresetOf(m, f.id);
  const line = inherited ? key : null;
  return {
    key,
    label: f.name,
    icon: 'folder',
    action: 'toggle',
    target: { t: 'folder', id: f.id },
    defaultOpen: true,
    children: [
      ...childFolders(m, f.id).map((c) => folderNode(m, c, facts, line)),
      ...sortedItems(m, f, facts.drawingNames).map((v) => viewNode(m, v, facts, line, true)),
    ],
    options: 'folder',
    optionsSet: !!(f.viewPresetId && m.viewPresets[f.viewPresetId]) || !!f.sort,
    line: !!inherited,
    // A subfolder that sets no preset of its own inherits its parent's and
    // branches off the parent's line.
    ...(parentLine && inherited && inherited.folderId !== f.id ? { branchOf: parentLine } : {}),
    dropFolder: f.id,
    draggable: 'folder',
  };
};

/** The kind headings loose views sit under (UI-12). */
const VIEW_KINDS: { key: string; label: string; icon: NavIconName; test: (v: View, m: SceneModel) => boolean }[] = [
  { key: 'vk:plans', label: 'Plans', icon: 'plan', test: (v) => v.kind === 'plan' },
  { key: 'vk:sections', label: 'Sections', icon: 'section', test: (v, m) => v.kind === 'section' && !isElevationView(m, v) },
  // Elevations (v84): views driven by elevation markers, and any legacy flat one.
  { key: 'vk:elevations', label: 'Elevations', icon: 'elevation', test: (v, m) => isElevationView(m, v) },
  { key: 'vk:3d', label: '3D', icon: 'cube', test: (v) => v.kind === '3d' },
];

/** The Views tab's box of view presets (shown only when presets exist). */
export const VIEWS_PRESETS_KEY = 'vk:vpresets';

/** Views (UI-12): user folders in order, then views in no folder under kind headings, then the view presets. */
export const viewsNodes = (input: NavInput): NavNode[] => {
  const m = input.host;
  const facts = placementsOf(input);
  const folders = childFolders(m, undefined).map((f) => folderNode(m, f, facts, null));
  const loose = Object.values(m.views).filter((v) => !folderOf(m, v.id));
  const kinds = VIEW_KINDS.map((k) => {
    const views = loose.filter((v) => k.test(v, m)).map((v) => viewNode(m, v, facts, null, false));
    return views.length ? box(k.key, k.label, k.icon, views, { dropFolder: null }) : null;
  }).filter((n): n is NavNode => !!n);
  const presets = viewPresetRows(m);
  return [...folders, ...kinds, ...(presets.length ? [box(VIEWS_PRESETS_KEY, 'View presets', 'viewpreset', presets)] : [])];
};

// --- Sheets lens -------------------------------------------------------------

const sheetNode = (
  m: SceneModel,
  sh: Sheet,
  issued: ReadonlySet<Id>,
  items: ProjectItems,
  revisions?: Readonly<Record<Id, string>>,
): NavNode => {
  const drawings = Object.values(sh.viewports)
    .map((vp) => ({ vp, no: drawingNumberOf(sh, vp.id) }))
    .sort((a, b) => a.no.localeCompare(b.no, undefined, { numeric: true }));
  // The revision is derived from the issues (DM-38); a pre-S9 title block value stands in.
  const rev = revisions?.[sh.id] ?? sh.titleBlock?.revision?.trim();
  const itemNames = Object.fromEntries(items.drawings2d.map((it) => [it.id, it]));
  return {
    key: `sheet:${sh.id}`,
    label: sh.name,
    icon: 'sheet',
    no: sheetNumberOf(m, sh),
    datum: rev ? `Rev ${rev}` : undefined,
    action: 'open',
    target: { t: 'sheet', id: sh.id },
    filter: 'sheet',
    // UI-6 A: a sheet with at least one drawing is placed.
    placed: drawings.length > 0,
    issued: issued.has(sh.id),
    defaultOpen: false,
    dropSheet: sh.id,
    ...(drawings.length
      ? {
          children: drawings.map<NavNode>(({ vp, no }) => {
            const view = vp.itemId ? undefined : m.views[vp.viewId];
            const scale = drawingScaleOf(m, sh, vp);
            return {
              key: `dw:${sh.id}:${vp.id}`,
              label: drawingTitle(m, vp, itemNames),
              icon: vp.scheduleId ? 'schedule' : vp.itemId ? 'drafting' : view ? viewIcon(view, m) : 'plan',
              no,
              datum: vp.itemId
                ? scale
                  ? `1:${scale}`
                  : undefined
                : view
                  ? `1:${resolveViewSettings(view, m).scale}`
                  : undefined,
              action: 'open',
              target: { t: 'drawing', sheetId: sh.id, viewportId: vp.id },
              draggable: 'drawing',
            };
          }),
        }
      : {}),
  };
};

/** A sheet group's number prefix as shown before its name: none when empty or when it only repeats the name. */
export const groupPrefixShown = (prefix: string | undefined, name: string): string | undefined => {
  const key = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return prefix?.trim() && key(prefix) !== key(name) ? prefix.trim() : undefined;
};

/** The sheet groups directly under `parentId` (undefined = top level), in Navigator order. */
const sheetGroupsUnder = (m: SceneModel, parentId: Id | undefined): SheetGroup[] =>
  Object.values(m.sheetGroups)
    .filter((g) => (g.parentId && m.sheetGroups[g.parentId] ? g.parentId : undefined) === parentId)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

/**
 * Every sheet in the order the Navigator's Sheets lens lists it: each group's
 * subgroups then its own sheets (book order), then the sheets in no group.
 * Sheet pickers outside the Navigator use it so their lists read the same.
 */
export const sheetsInNavigatorOrder = (m: SceneModel): Sheet[] => {
  const book = sheetsInBookOrder(m);
  const out: Sheet[] = [];
  const seen = new Set<Id>();
  const walk = (gid: Id) => {
    seen.add(gid);
    for (const c of sheetGroupsUnder(m, gid)) if (!seen.has(c.id)) walk(c.id);
    out.push(...book.filter((sh) => sh.groupId === gid));
  };
  for (const g of sheetGroupsUnder(m, undefined)) walk(g.id);
  out.push(...book.filter((sh) => !sh.groupId || !m.sheetGroups[sh.groupId]));
  // A sheet whose group chain never reaches the top (a parent loop) still
  // lists, last, so no picker loses a sheet.
  const listed = new Set(out.map((sh) => sh.id));
  out.push(...book.filter((sh) => !listed.has(sh.id)));
  return out;
};

/**
 * Sheets (UI-13): sheet templates (collapsed), then sheet groups with their
 * sheets in book order, then the sheets in no group; each sheet expands to
 * its drawings.
 */
export const sheetsNodes = (input: NavInput): NavNode[] => {
  const m = input.host;
  const book = sheetsInBookOrder(m);
  const out: NavNode[] = [];
  const templates = templateNodes(input);
  if (templates.length) out.push(box('sk:templates', 'Sheet templates', 'template', templates, { defaultOpen: false }));
  const groupsUnder = (parentId: Id | undefined) => sheetGroupsUnder(m, parentId);
  const groupNode = (gid: Id, seen: Set<Id>): NavNode => {
    const g = m.sheetGroups[gid];
    seen.add(gid);
    return {
      key: `sgroup:${g.id}`,
      label: g.name,
      // The row reads "prefix name" with no datum (spec 4, Sheet group row);
      // a prefix that only repeats the name ("DA" or "DA-" on group DA) is
      // left out. Rename still edits the name alone.
      no: groupPrefixShown(g.numberPrefix, g.name),
      icon: 'set',
      action: 'toggle',
      target: { t: 'sheetGroup', id: g.id },
      dropGroup: g.id,
      defaultOpen: true,
      children: [
        ...groupsUnder(g.id)
          .filter((c) => !seen.has(c.id))
          .map((c) => groupNode(c.id, seen)),
        ...book.filter((sh) => sh.groupId === g.id).map((sh) => sheetNode(m, sh, input.issuedSheetIds, input.items, input.revisions)),
      ],
    };
  };
  const seen = new Set<Id>();
  out.push(...groupsUnder(undefined).map((g) => groupNode(g.id, seen)));
  out.push(
    ...book
      .filter((sh) => !sh.groupId || !m.sheetGroups[sh.groupId])
      .map((sh) => sheetNode(m, sh, input.issuedSheetIds, input.items, input.revisions)),
  );
  return out;
};

// --- Issues lens -------------------------------------------------------------

/** A History row's datum: the issue date and the local time it was published (HH:MM). */
export const issueStamp = (date?: string, publishedAt?: string): string | undefined => {
  const t = publishedAt ? new Date(publishedAt) : null;
  if (!t || Number.isNaN(t.getTime())) return date;
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  return date ? `${date} ${hm}` : hm;
};

/** A History row's datum: the issue date, else the local day it was published (YYYY-MM-DD). */
export const issueDay = (date?: string, publishedAt?: string): string | undefined => {
  if (date) return date;
  const t = publishedAt ? new Date(publishedAt) : null;
  if (!t || Number.isNaN(t.getTime())) return undefined;
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

/** Issues: issue sets with their documents, then History, newest first. */
export const issuesNodes = (input: NavInput): NavNode[] => {
  const sets = Object.values(input.host.issueSets)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map<NavNode>((set) => ({
      key: `iset:${set.id}`,
      label: set.name,
      icon: 'set',
      action: 'open',
      target: { t: 'issueSet', id: set.id },
      defaultOpen: false,
      children: set.documents.map<NavNode>((d) => ({
        key: `idoc:${set.id}:${d.id}`,
        label: d.name,
        icon: 'doc',
        datum: d.format.toUpperCase(),
        action: 'open',
        target: { t: 'issueDoc', setId: set.id, docId: d.id },
      })),
    }));
  const history = input.issues.map<NavNode>((iss) => {
    const label = issueLabel(iss.setName, iss.purpose);
    const no = iss.seq !== undefined ? `#${iss.seq} ${iss.rev}` : iss.rev;
    const stamp = issueStamp(iss.date, iss.publishedAt);
    return {
      key: `issue:${iss.id}`,
      label,
      no,
      icon: 'issue',
      // The row shows the day only, so the set name keeps its room; the
      // tooltip carries the publish time as well.
      datum: issueDay(iss.date, iss.publishedAt),
      title: stamp ? `${no} ${label}, ${stamp}` : `${no} ${label}`,
      action: 'open',
      target: { t: 'issue', id: iss.id },
    };
  });
  return [
    heading('i:sets', 'Issue sets', sets, { empty: 'No issue sets yet' }),
    heading('i:history', 'History', history, { empty: 'Nothing issued yet' }),
  ];
};

/** Every lens's nodes (the tab dot needs to know which tabs hold the open item). */
export const lensNodes = (input: NavInput): Record<NavTab, NavNode[]> => ({
  project: projectNodes(input),
  views: viewsNodes(input),
  sheets: sheetsNodes(input),
  issues: issuesNodes(input),
});

// --- the open item -----------------------------------------------------------

/** The store fields that say what is open. */
export interface OpenState {
  host: SceneModel;
  /** The open project item, or null while the model is (openItemOf). */
  openItem: { kind: ProjectItemKind; id: Id } | null;
  activeSheetId: Id | null;
  activeViewId: Id | null;
  activeView3dId: Id | null;
  activeLevelId: Id;
  activeGroupId: Id | null;
  activeTerrainId: Id | null;
  layout: '2d' | '3d' | 'split-h' | 'split-v';
  /**
   * What the view tiles show (S5): whether a plan tile and a 3D tile are on
   * screen and which sheets the sheet tiles hold. When given it replaces
   * `layout` and the focus-following `activeSheetId`: every tile's item is
   * open at once.
   */
  tiles?: { has2d: boolean; has3d: boolean; sheetIds: Id[]; issueSetIds?: Id[]; issueIds?: Id[]; shown?: ShownTile[] };
}

/**
 * One tile as the Navigator marks it (S6): its item, and for a plan or cut
 * tile that is not live, the storey and view it draws (`tileViewpoint`). The
 * live 2D and 3D tiles draw the shared view state, so they mark from it.
 */
export interface ShownTile {
  kind: 'plan' | 'cut' | '3d' | 'drawing2d' | 'sheet' | 'issueSet' | 'issue' | 'schedule';
  refId: Id | null;
  /** The storey a plan tile that is not live draws. */
  levelId?: Id | null;
  live: boolean;
  focused: boolean;
}

/** The section row that marks with a view: its driving cut view's line. */
const addView = (out: Set<string>, host: SceneModel, viewId: Id) => {
  out.add(`view:${viewId}`);
  const line = host.views[viewId].sectionLineId;
  if (line && host.sectionLines[line]?.viewId === viewId) out.add(`section:${line}`);
};

/** The rows one tile marks. */
const shownTileKeys = (s: OpenState, t: ShownTile, out: Set<string>) => {
  const h = s.host;
  if (t.kind === 'sheet') {
    if (t.refId && h.sheets[t.refId]) out.add(`sheet:${t.refId}`);
  } else if (t.kind === 'issueSet') {
    if (t.refId && h.issueSets[t.refId]) out.add(`iset:${t.refId}`);
  } else if (t.kind === 'schedule') {
    if (t.refId && h.schedules?.[t.refId]) out.add(`sched:${t.refId}`);
  } else if (t.kind === 'issue') {
    if (t.refId) out.add(`issue:${t.refId}`);
  } else if (t.kind === '3d') {
    const id = t.live ? s.activeView3dId : t.refId;
    out.add(id && h.views[id]?.kind === '3d' ? `view:${id}` : '3d');
  } else if (t.kind === 'plan' || t.kind === 'cut') {
    if (t.live) live2dKeys(s, out);
    else if (t.refId && h.views[t.refId]) addView(out, h, t.refId);
    else out.add(`storey:${t.levelId ?? s.activeLevelId}`);
  }
};

/** The rows the live 2D tile marks: the open group or terrain, else the active view, else the storey. */
const live2dKeys = (s: OpenState, out: Set<string>) => {
  if (s.activeGroupId) {
    out.add(`group:${s.activeGroupId}`);
    out.add(`el:${s.activeGroupId}`);
  } else if (s.activeTerrainId) {
    out.add(`terrain:${s.activeTerrainId}`);
    out.add(`el:${s.activeTerrainId}`);
  } else if (s.activeViewId && s.host.views[s.activeViewId]) addView(out, s.host, s.activeViewId);
  else out.add(`storey:${s.activeLevelId}`);
};

/**
 * The keys of the rows that are open ("you are here", UI-19). One item in a
 * single pane; a split shows the plan pane's and the 3D pane's; with the
 * view tiles (`tiles.shown`), every tile's item. A section source and its
 * driving view are the same open thing, so both rows mark.
 */
export const openKeysOf = (s: OpenState): Set<string> => {
  const out = new Set<string>();
  if (s.openItem) {
    const { kind, id } = s.openItem;
    // A drawing's view and its drawing are the same open thing (as a section and its marker).
    if (kind === 'drawing-2d') {
      if (s.activeViewId) out.add(`view:${s.activeViewId}`);
      out.add(`drawing:${id}`);
    }
    else if (kind === 'sheet-template') out.add(`tpl:${id}`);
    else if (kind === 'definition') out.add(`def:${id}`);
    else out.add(`model:${id}`);
    return out;
  }
  if (s.tiles?.shown) {
    // Every tile's item marks (S6), the focused tile's first (the row the rail
    // falls back to and a style switch reveals).
    const order = [...s.tiles.shown.filter((t) => t.focused), ...s.tiles.shown.filter((t) => !t.focused)];
    for (const t of order) shownTileKeys(s, t, out);
    return out;
  }
  if (s.tiles) {
    for (const id of s.tiles.sheetIds) if (s.host.sheets[id]) out.add(`sheet:${id}`);
    for (const id of s.tiles.issueSetIds ?? []) if (s.host.issueSets[id]) out.add(`iset:${id}`);
    for (const id of s.tiles.issueIds ?? []) out.add(`issue:${id}`);
  } else if (s.activeSheetId && s.host.sheets[s.activeSheetId]) {
    out.add(`sheet:${s.activeSheetId}`);
    return out;
  }
  const show2d = s.tiles ? s.tiles.has2d : s.layout !== '3d';
  const show3d = s.tiles ? s.tiles.has3d : s.layout !== '2d';
  if (show2d) live2dKeys(s, out);
  if (show3d) {
    out.add(s.activeView3dId && s.host.views[s.activeView3dId] ? `view:${s.activeView3dId}` : '3d');
  }
  return out;
};

const holdsOpen = (nodes: NavNode[], open: ReadonlySet<string>): boolean =>
  nodes.some((n) => open.has(n.key) || (!!n.children && holdsOpen(n.children, open)));

/**
 * The tabs that carry the tab dot (UI-19, Tabs style): those holding the open
 * item while the showing tab does not.
 */
export const dotTabs = (lenses: Record<NavTab, NavNode[]>, open: ReadonlySet<string>, showing: NavTab): Set<NavTab> => {
  const out = new Set<NavTab>();
  if (holdsOpen(lenses[showing], open)) return out;
  for (const tab of Object.keys(lenses) as NavTab[]) if (tab !== showing && holdsOpen(lenses[tab], open)) out.add(tab);
  return out;
};

// --- filters -----------------------------------------------------------------

/** One chip's state: 0 = all, 1 = yes, 2 = no. */
export type ChipState = 0 | 1 | 2;
export interface Chips {
  placed: ChipState;
  issued: ChipState;
}
export const NO_CHIPS: Chips = { placed: 0, issued: 0 };
export const CHIP_WORDS: Record<keyof Chips, [string, string, string]> = {
  placed: ['Placed: all', 'Placed', 'Not placed'],
  issued: ['Issued: all', 'Issued', 'Not issued'],
};
export const chipsActive = (c: Chips | null | undefined): boolean => !!c && (c.placed !== 0 || c.issued !== 0);
/** The next state of a chip: all, yes, no, all. */
export const cycleChip = (v: ChipState): ChipState => ((v + 1) % 3) as ChipState;

/** Whether a view or sheet row passes the chips. */
export const passesChips = (n: NavNode, c: Chips): boolean => {
  if (!n.filter) return true;
  if (c.placed && (c.placed === 1) !== !!n.placed) return false;
  if (c.issued && (c.issued === 1) !== !!n.issued) return false;
  return true;
};

/** Search text of a row: number, name, and the extra words it carries. */
const hit = (n: NavNode, q: string): boolean =>
  [n.no, n.label, n.searchExtra].filter(Boolean).join(' ').toLowerCase().includes(q);

/** Rows the chips hide (the open item, kept muted, does not count). */
export const hiddenCount = (nodes: NavNode[], chips: Chips | null, open: ReadonlySet<string>): number => {
  if (!chips || !chipsActive(chips)) return 0;
  let n = 0;
  const walk = (list: NavNode[]) => {
    for (const node of list) {
      if (node.filter && !passesChips(node, chips) && !open.has(node.key)) n += 1;
      if (node.children) walk(node.children);
    }
  };
  walk(nodes);
  return n;
};

// --- flatten -----------------------------------------------------------------

/** One mark of a branch line in a row's indent area (absolutely placed). */
export interface LineMark {
  /** lns: starts under a folder icon; lnv: straight through; lne: elbow into an inheriting row. */
  cls: 'lns' | 'lnv' | 'lne';
  x: number;
  w?: number;
}

export interface FlatRow {
  type: 'row';
  node: NavNode;
  depth: number;
  /** Left padding in px: 4 + depth * 14 + inset (14 under a heading). */
  pad: number;
  inset: number;
  hasChildren: boolean;
  open: boolean;
  /** The open item (bold, accent bar). */
  on: boolean;
  /** The open item kept in the list although the filter would hide it (muted italic). */
  outside: boolean;
  /** A collapsed row with the open item inside (accent dot). */
  holdsOpen: boolean;
  /** Opened by a filter: folding lasts only as long as that filter. */
  forced: boolean;
  marks: LineMark[];
}
export interface FlatOptions {
  type: 'options';
  node: NavNode;
  depth: number;
  pad: number;
  marks: LineMark[];
}
export interface FlatEmpty {
  type: 'empty';
  key: string;
  text: string;
  pad: number;
}
export type FlatItem = FlatRow | FlatOptions | FlatEmpty;

export interface FlattenCtx {
  /** User expansion state: stored choice, else the node's default. */
  isOpen: (key: string, defaultOpen: boolean) => boolean;
  /** Rows folded while the current filter is on. */
  filterClosed: ReadonlySet<string>;
  openKeys: ReadonlySet<string>;
  /** Rows whose options block is open. */
  optionsOpen: ReadonlySet<string>;
  query: string;
  chips: Chips | null;
  marks: InheritanceMarks;
}

export const PAD_BASE = 4;
export const PAD_STEP = 14;
export const HEADING_INSET = 14;
const padOf = (depth: number, inset: number) => PAD_BASE + depth * PAD_STEP + inset;
/** Where a folder's line runs: under its icon (icon box at 22 + 14 * depth). */
export const lineX = (depth: number, inset: number): number => 31 + depth * PAD_STEP + inset;

interface Pruned {
  node: NavNode;
  /** Kept whole: the row itself matched, everything under it stays. */
  whole?: boolean;
  kids?: Pruned[];
  outside?: boolean;
}

const prune = (nodes: NavNode[], q: string, chips: Chips | null, open: ReadonlySet<string>): Pruned[] => {
  const out: Pruned[] = [];
  for (const n of nodes) {
    const chipsOn = !!chips && chipsActive(chips);
    const pass = !chipsOn || passesChips(n, chips!);
    if (!pass && !open.has(n.key)) continue;
    const selfHit = !q || hit(n, q);
    if (n.filter) {
      // Views and sheets are judged by themselves (and keep their own
      // expansion); a sheet whose name misses stays, opened, for a matching drawing.
      if (selfHit) out.push({ node: n, outside: !pass });
      else if (n.children) {
        const kids = prune(n.children, q, null, open);
        if (kids.length) out.push({ node: n, kids, outside: !pass });
      }
      continue;
    }
    if (n.children || n.heading || n.action === 'toggle') {
      if (q && selfHit && !chipsOn) {
        out.push({ node: n, whole: true });
        continue;
      }
      const kids = prune(n.children ?? [], q, chips, open);
      if (kids.length) out.push({ node: n, kids });
      continue;
    }
    if (selfHit) out.push({ node: n });
  }
  return out;
};

const containsOpen = (n: NavNode, open: ReadonlySet<string>): boolean =>
  !!n.children && n.children.some((c) => open.has(c.key) || containsOpen(c, open));

interface Rec {
  item: FlatItem;
  depth: number;
  inset: number;
  br?: string;
  ln?: string;
}

/**
 * The rows on screen for one lens. With no query and no active chips every
 * row follows its stored expansion; with a filter, matching rows and their
 * ancestors show, opened unless folded under this filter.
 */
export const flattenNav = (nodes: NavNode[], ctx: FlattenCtx): FlatItem[] => {
  const q = ctx.query.trim().toLowerCase();
  const chips = ctx.chips && chipsActive(ctx.chips) ? ctx.chips : null;
  const recs: Rec[] = [];

  const pushRow = (n: NavNode, depth: number, inset: number, open: boolean, forced: boolean, outside: boolean) => {
    const hasChildren = !!n.children?.length || n.action === 'toggle';
    const row: FlatRow = {
      type: 'row',
      node: n,
      depth,
      inset,
      pad: padOf(depth, inset),
      hasChildren,
      open: hasChildren && open,
      on: ctx.openKeys.has(n.key),
      outside,
      holdsOpen: hasChildren && !open && containsOpen(n, ctx.openKeys),
      forced,
      marks: [],
    };
    recs.push({ item: row, depth, inset, br: n.branchOf, ln: open && n.line ? n.key : undefined });
    if (n.options && n.options !== 'preset' && ctx.optionsOpen.has(n.key)) {
      recs.push({ item: { type: 'options', node: n, depth: depth + 1, pad: padOf(depth + 1, inset), marks: [] }, depth: depth + 1, inset });
    }
    return row;
  };
  const childPlace = (n: NavNode, depth: number, inset: number) =>
    n.heading ? { depth: 0, inset: HEADING_INSET } : { depth: depth + 1, inset };
  const pushEmpty = (n: NavNode, depth: number, inset: number) => {
    if (!n.empty) return;
    const c = childPlace(n, depth, inset);
    recs.push({ item: { type: 'empty', key: `${n.key}:empty`, text: n.empty, pad: padOf(c.depth, c.inset) + 18 }, depth: c.depth, inset: c.inset });
  };

  const emit = (n: NavNode, depth: number, inset: number, forced: boolean, outside = false) => {
    const open = forced ? !ctx.filterClosed.has(n.key) : ctx.isOpen(n.key, n.defaultOpen ?? false);
    const row = pushRow(n, depth, inset, open, forced, outside);
    if (!row.open) return;
    const c = childPlace(n, depth, inset);
    if (!n.children?.length) pushEmpty(n, depth, inset);
    for (const k of n.children ?? []) emit(k, c.depth, c.inset, false);
  };
  const emitPruned = (items: Pruned[], depth: number, inset: number) => {
    for (const it of items) {
      if (it.whole || !it.kids) {
        emit(it.node, depth, inset, !!it.whole && !!(it.node.children?.length || it.node.heading), !!it.outside);
        continue;
      }
      const open = !ctx.filterClosed.has(it.node.key);
      pushRow(it.node, depth, inset, open, true, !!it.outside);
      if (!open) continue;
      const c = childPlace(it.node, depth, inset);
      emitPruned(it.kids, c.depth, c.inset);
    }
  };

  if (q || chips) emitPruned(prune(nodes, q, chips, ctx.openKeys), 0, 0);
  else for (const n of nodes) emit(n, 0, 0, false);

  if (ctx.marks === 'lines' || ctx.marks === 'both') drawLines(recs);
  return recs.map((r) => r.item);
};

/**
 * Branch lines (Options > Navigator > Inheritance marks): a thin line runs
 * down the indent area under the icon of an open folder that carries or
 * inherits a view preset, to its last row that inherits; each inheriting row
 * branches off with a rounded elbow into its icon. Rows between (exceptions,
 * options blocks, nested folders) are passed by.
 */
const drawLines = (recs: Rec[]): void => {
  const start: Record<string, number> = {};
  const end: Record<string, number> = {};
  recs.forEach((r, i) => {
    if (r.ln) start[r.ln] = i;
    if (r.br && start[r.br] !== undefined) end[r.br] = i;
  });
  const spans = Object.keys(end).map((k) => ({ k, a: start[k], b: end[k], x: lineX(recs[start[k]].depth, recs[start[k]].inset) }));
  for (const s of spans) {
    for (let i = s.a; i <= s.b; i++) {
      const r = recs[i];
      if (r.item.type === 'empty') continue;
      const marks = r.item.marks;
      if (i === s.a) marks.push({ cls: 'lns', x: s.x });
      else if (r.br === s.k) {
        marks.push({ cls: 'lne', x: s.x, w: 21 + PAD_STEP * r.depth + r.inset - s.x });
        if (i < s.b) marks.push({ cls: 'lnv', x: s.x });
      } else marks.push({ cls: 'lnv', x: s.x });
    }
  }
};

/** The exception tone shows for a row (Options > Navigator > Inheritance marks). */
export const showsTone = (marks: InheritanceMarks): boolean => marks === 'tone' || marks === 'both';

// --- context menu ------------------------------------------------------------

export type NavMenuId =
  | 'open'
  | 'rename'
  | 'duplicate'
  | 'place'
  | 'moveToFolder'
  | 'newSubfolder'
  | 'newObject'
  | 'newRevolve'
  | 'placeInto'
  | 'storeySettings'
  | 'openView'
  | 'updateCamera'
  | 'publish'
  | 'editPreset'
  | 'addToIssueSet'
  | 'placeFile'
  | 'delete';

/** The 2D drawing row's menu item that places a file in it as an underlay. */
export const PLACE_FILE_LABEL = 'Place PDF, image or DXF…';

export interface NavMenuItem {
  id: NavMenuId;
  label: string;
  danger?: boolean;
  /** Listed but not runnable; `reason` says why (shown beside the label, `reasonTitle` as its tooltip). */
  disabled?: boolean;
  reason?: string;
  reasonTitle?: string;
}

/** The reason a source or view the open sheet already shows cannot be placed again (same words as the Place view picker). */
export const MENU_ON_THIS_SHEET = 'On this sheet';
export const MENU_ON_THIS_SHEET_TITLE = 'Already placed on this sheet';
/** The reason Add to issue set is unavailable. */
export const MENU_NO_ISSUE_SETS = 'No issue sets';
export const MENU_NO_ISSUE_SETS_TITLE = 'Make an issue set in the Issues tab first';

/** One issue set document a sheet or sheet group can be added to. */
export interface IssueDocChoice {
  setId: Id;
  docId: Id;
  /** The set name, with the document name when the set has more than one. */
  label: string;
  /** The document already holds the sheet (or names the group). */
  has: boolean;
}

/** The issue entry a sheet or sheet group row adds, or null for any other row. */
export const issueEntryOf = (t: NavTarget): IssueEntry | null =>
  t.t === 'sheet' ? { kind: 'sheet', sheetId: t.id } : t.t === 'sheetGroup' ? { kind: 'group', groupId: t.id } : null;

/**
 * Where Add to issue set can put an entry: every document of every issue set,
 * sets by name. A sheet counts as held when a document lists it or a group it
 * is in; a group when the document names that group.
 */
export const issueDocChoices = (m: SceneModel, entry: IssueEntry): IssueDocChoice[] =>
  Object.values(m.issueSets)
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((set) =>
      set.documents.map<IssueDocChoice>((doc) => ({
        setId: set.id,
        docId: doc.id,
        label: set.documents.length > 1 ? `${set.name}: ${doc.name}` : set.name,
        has:
          entry.kind === 'sheet'
            ? documentSheetIds(m, doc).includes(entry.sheetId)
            : doc.entries.some((e) => e.kind === 'group' && e.groupId === entry.groupId),
      })),
    );

/**
 * The row context menu (UI-23): Open, Rename, Duplicate, Delete, plus Place
 * on open sheet for sources and views while a sheet is open, Add to issue set
 * for sheets and sheet groups, and Update camera for views while the work
 * area shows the model (`onModel`, no sheet open): it writes the live plan or
 * 3D camera into the saved view. Only what applies to the row is listed. A
 * view the open sheet (`openSheetId`) already shows lists Place on open sheet
 * disabled with the reason, as the sheet's Place view picker does. Copy link
 * waits for deep links (4.9), which the app does not have yet.
 */
export const menuFor = (
  n: NavNode,
  ctx: {
    sheetOpen: boolean;
    host: SceneModel;
    onModel?: boolean;
    openSheetId?: Id | null;
    /** The model a definition row's Place into drops a copy in (its name). */
    placeInto?: string;
  },
): NavMenuItem[] => {
  const items: NavMenuItem[] = [];
  const add = (id: NavMenuId, label: string, danger = false) => items.push({ id, label, ...(danger ? { danger } : {}) });
  const t = n.target;
  const openSheet = ctx.openSheetId ? ctx.host.sheets[ctx.openSheetId] : undefined;
  const onOpenSheet = (viewId: Id | undefined): boolean =>
    !!viewId && !!openSheet && Object.values(openSheet.viewports).some((vp) => !vp.itemId && vp.viewId === viewId);
  /** Place on open sheet, disabled with the reason when the open sheet already shows the view. */
  const addPlace = (viewId: Id | undefined) =>
    items.push(
      onOpenSheet(viewId)
        ? { id: 'place', label: 'Place on open sheet', disabled: true, reason: MENU_ON_THIS_SHEET, reasonTitle: MENU_ON_THIS_SHEET_TITLE }
        : { id: 'place', label: 'Place on open sheet' },
    );
  const addIssueSet = () =>
    items.push(
      Object.keys(ctx.host.issueSets ?? {}).length
        ? { id: 'addToIssueSet', label: 'Add to issue set' }
        : { id: 'addToIssueSet', label: 'Add to issue set', disabled: true, reason: MENU_NO_ISSUE_SETS, reasonTitle: MENU_NO_ISSUE_SETS_TITLE },
    );
  // Storey settings (Dev Note 2026-11-10): right-click the Storeys box or any
  // storey. Storeys belong to the model, so it waits while an item is open.
  const addStoreySettings = () =>
    items.push(
      ctx.onModel === false
        ? {
            id: 'storeySettings',
            label: 'Storey settings…',
            disabled: true,
            reason: 'Item open',
            reasonTitle: 'Storeys belong to the model: close the open item first',
          }
        : { id: 'storeySettings', label: 'Storey settings…' },
    );
  if (n.storeys) {
    addStoreySettings();
    return items;
  }
  if (n.creates === 'definition') {
    add('newObject', 'New object');
    add('newRevolve', 'New revolve object');
    return items;
  }
  switch (t.t) {
    case 'view': {
      const v = ctx.host.views[t.id];
      add('open', 'Open');
      add('rename', 'Rename');
      add('duplicate', 'Duplicate');
      if (ctx.onModel && !ctx.sheetOpen && v) add('updateCamera', 'Update camera');
      if (ctx.sheetOpen && v) addPlace(t.id);
      if (Object.keys(ctx.host.viewFolders).length) add('moveToFolder', 'Move to folder');
      add('delete', 'Delete', true);
      break;
    }
    case 'storey':
    case 'section': {
      // The view a storey or section places: the section's own, a storey's first plan view.
      const placed =
        t.t === 'section'
          ? ctx.host.sectionLines[t.id]?.viewId
          : Object.values(ctx.host.views).find((v) => v.kind === 'plan' && v.levelId === t.id)?.id;
      add('open', 'Open');
      add('rename', 'Rename');
      if (ctx.sheetOpen) addPlace(placed);
      if (t.t === 'storey') addStoreySettings();
      add('delete', 'Delete', true);
      break;
    }
    case 'folder':
      add('rename', 'Rename');
      add('newSubfolder', 'New subfolder');
      add('delete', 'Delete', true);
      break;
    case 'sheet':
      add('open', 'Open');
      add('rename', 'Rename');
      add('duplicate', 'Duplicate');
      addIssueSet();
      add('delete', 'Delete', true);
      break;
    case 'drawing2d':
      add('open', 'Open');
      add('rename', 'Rename');
      // A 2D drawing prints as its own drawing, lined up with the plan (follow-up 1 B).
      if (ctx.sheetOpen) add('place', 'Place on open sheet');
      // A PDF page, an image or a DXF drawing to trace over (Dev Note 29b1670f).
      add('placeFile', PLACE_FILE_LABEL);
      add('delete', 'Delete', true);
      break;
    case 'underlay':
      add('rename', 'Rename');
      add('delete', 'Delete', true);
      break;
    case 'template':
      add('open', 'Open');
      add('rename', 'Rename');
      add('delete', 'Delete', true);
      break;
    case 'sheetGroup':
      add('rename', 'Rename');
      addIssueSet();
      add('delete', 'Delete', true);
      break;
    case 'viewPreset':
      add('editPreset', 'Edit preset…');
      add('rename', 'Rename');
      add('delete', 'Delete', true);
      break;
    case 'layerPreset':
      add('rename', 'Rename');
      add('delete', 'Delete', true);
      break;
    case 'drawing':
      add('open', 'Open sheet');
      add('openView', 'Open view');
      break;
    case 'issueSet':
      add('open', 'Open');
      add('rename', 'Rename');
      add('publish', 'Publish…');
      add('delete', 'Delete', true);
      break;
    case 'schedule':
      add('open', 'Open');
      add('rename', 'Rename');
      if (ctx.sheetOpen) add('place', 'Place on open sheet');
      add('delete', 'Delete', true);
      break;
    case 'issueDoc':
    case 'issue':
      add('open', 'Open');
      break;
    case 'definition':
      // Place and Delete live here, not in the editor panel (Dev Note 8100cef5).
      add('open', 'Open');
      add('rename', 'Rename');
      // A profile editor writes back into its profile: nothing to copy or place.
      if (!n.profileEditor) {
        add('duplicate', 'Duplicate');
        add('placeInto', `Place into ${ctx.placeInto ?? 'model'}`);
      }
      add('delete', 'Delete', true);
      break;
    case 'otherModel':
      add('open', 'Open');
      add('rename', 'Rename');
      break;
    case '3d':
    case 'group':
    case 'terrain':
      add('open', 'Open');
      break;
    case 'element':
      // D20 B: the Model lenses never restructure; rename and delete run the
      // element's ordinary commands, and a locked layer's elements take neither.
      if (n.locked) break;
      if (RENAMEABLE.has(t.ref.kind)) add('rename', 'Rename');
      add('delete', 'Delete', true);
      break;
    default:
      break;
  }
  return items;
};

/** Element kinds with a rename command (the others are named by what they are). */
const RENAMEABLE: ReadonlySet<ElementKind> = new Set<ElementKind>([
  'wall',
  'stair',
  'structural',
  'room',
  'roof',
  'railing',
  'plant',
  'plantingArea',
  'lamp',
  'revolve',
  'sweep',
  'loft',
  'importedModel',
  'object',
  'group',
  'terrain',
  'filledRegion',
  'underlay',
]);

/** Rows the keyboard Delete and the menu can rename (UI-22 / UI-23). */
export const canRename = (n: NavNode): boolean => menuFor(n, { sheetOpen: false, host: EMPTY_HOST }).some((i) => i.id === 'rename');
export const canDelete = (n: NavNode): boolean => menuFor(n, { sheetOpen: false, host: EMPTY_HOST }).some((i) => i.id === 'delete');

// A model with nothing in it, for the capability probes above (they never read
// the model for the items they ask about).
const EMPTY_HOST = { views: {}, viewFolders: {} } as unknown as SceneModel;
