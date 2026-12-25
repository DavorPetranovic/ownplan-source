/**
 * The Tree style's lenses (S4b; D17 B, D20 B, K-34 A, UI-26 / UI-96..99). Pure,
 * like navModel.ts: each lens is a tree of the same {@link NavNode}s the Tabs
 * style renders, flattened by the same `flattenNav`, so expansion, the open
 * item, the selection, the chips and the search behave the same in both
 * styles, and a row keeps its key across the switch.
 *
 * - Documentation: the four tabs' rows as one tree under bold roots (Sheets,
 *   Views, Sources, Presets, Contents, Issue sets, then Issues folded).
 * - Model by type: Ownplan's own element kinds (K-34 A), then storeys, then
 *   elements; Solids splits into Extrusions, Revolves, Sweeps, Lofts and
 *   Imported models. Repeated names fold under a counted row.
 * - Model by storey: storeys top first, then the same kinds, then elements.
 * - Unused: views on no sheet and presets nothing uses, each with a Purge tick.
 *
 * The Model lenses are read-only (D20 B): rows select, the eye hides the
 * element itself (never its layer), and rename and delete run the element's
 * ordinary commands. Nothing here moves an element between groups, storeys or
 * layers.
 */
import {
  docOps,
  drawsAsVector,
  LEVEL_0_ID,
  plantName, lampName,
  railingHomeLevel,
  type Annotation,
  type Id,
  type SceneModel,
  datumOffsetOf,
  isFreeOpening,
} from '@core/index';
import { openingLayerId, openingLevelId } from '@core/wall/openings';
import type { NavLens } from '@state/displayPrefs';
import {
  box,
  issuesNodes,
  projectNodes,
  RL,
  sheetsNodes,
  viewIcon,
  viewsNodes,
  VIEWS_PRESETS_KEY,
  type ElementKind,
  type ElementRef,
  type NavIconName,
  type NavInput,
  type NavNode,
} from './navModel';

/** The lens menu (label and icon of each lens). */
export const LENS_INFO: Record<NavLens, { label: string; icon: NavIconName }> = {
  doc: { label: 'Documentation', icon: 'sheet' },
  type: { label: 'Model by type', icon: 'cube' },
  storey: { label: 'Model by storey', icon: 'storey' },
  unused: { label: 'Unused', icon: 'filter' },
};

// --- Documentation -----------------------------------------------------------

const asRoot = (n: NavNode | undefined, icon: NavIconName, label?: string): NavNode[] =>
  n ? [{ ...n, heading: false, root: true, icon, label: label ?? n.label }] : [];

/** What an empty Sheets or Views collection says, in the Documentation lens and the tabs alike. */
export const EMPTY_TEXT = { sheets: 'No sheets yet', views: 'No saved views yet' } as const;

/** The four tabs' rows under bold roots; every row keeps its Tabs-style key. */
export const docLensNodes = (input: NavInput): NavNode[] => {
  const issues = issuesNodes(input);
  const project = projectNodes(input);
  const byKey = (list: NavNode[], key: string) => list.find((n) => n.key === key);
  // Legacy axis elevations are views: the Views root lists them already, and the
  // Sheets root lists the sheet templates. A row key must appear once in a tree
  // (the open mark, selection and reveal follow it).
  const src = byKey(project, 'p:src');
  // Elevation markers (v84) stay under Sources; only their legacy view rows go.
  const sources = src && {
    ...src,
    children: src.children
      ?.filter((n) => n.key !== 'pk:templates')
      .map((n) => (n.key === 'pk:elevations' ? { ...n, children: n.children?.filter((c) => !c.key.startsWith('view:')) } : n))
      .filter((n) => n.key !== 'pk:elevations' || (n.children?.length ?? 0) > 0),
  };
  // The day-to-day collections lead; the issue ledger comes last and starts
  // folded, so a long history never pushes Sheets and Views out of sight.
  const history = byKey(issues, 'i:history');
  // The view presets are listed once, under the Presets root.
  const views = viewsNodes(input).filter((n) => n.key !== VIEWS_PRESETS_KEY);
  return [
    box('R:sheets', 'Sheets', 'sheet', sheetsNodes(input), { root: true, empty: EMPTY_TEXT.sheets }),
    box('R:views', 'Views', 'plan', views, { root: true, empty: EMPTY_TEXT.views }),
    ...asRoot(sources, 'storey'),
    ...asRoot(byKey(project, 'p:presets'), 'viewpreset'),
    ...asRoot(byKey(project, 'p:contents'), 'model'),
    ...asRoot(byKey(issues, 'i:sets'), 'set'),
    ...asRoot(history && { ...history, defaultOpen: false }, 'issue', 'Issues'),
  ];
};

// --- the model's elements ----------------------------------------------------

/** One element as the Model lenses list it. */
export interface ElementInfo {
  ref: ElementRef;
  label: string;
  /** Its own name, where the label puts a mark or a number before it: what a rename starts from. */
  name?: string;
  /** Home storey, or null for kinds with none (dimensions, underlays, ...). */
  storeyId: Id | null;
  locked: boolean;
  /** Drawn with its wall (a hosted door or window): the eye cannot hide it on its own. */
  withWall?: true;
}

/** Whether the eye can hide an element on its own: a hosted opening draws with its wall, a free one (v118) by itself. */
export const hideable = (e: Pick<ElementInfo, 'withWall'>): boolean => !e.withWall;

const annoLabel = (a: Annotation): string => {
  switch (a.kind) {
    case 'text': {
      const line = a.text.split('\n')[0].trim();
      return line.length > 40 ? `${line.slice(0, 39)}…` : line || 'Text';
    }
    case 'dimension':
      return 'Dimension';
    case 'area':
      return a.name?.trim() || 'Area';
    case 'tag':
      return 'Tag';
    case 'schedule':
      return a.title?.trim() || 'Schedule';
    case 'keynote':
      return 'Keynote';
    case 'legend':
      return a.title?.trim() || 'Legend';
    case 'revisionCloud':
      return a.revision ? `Revision cloud ${a.revision}` : 'Revision cloud';
    case 'elementTag':
      return 'Tag';
    case 'levelMarker':
      return 'Level marker';
    case 'spotLevel':
      return 'Spot level';
    case 'angleDim':
      return 'Angular dimension';
    case 'levelDim':
      return 'Level dimension';
    default:
      return 'Annotation';
  }
};

/**
 * Every top-level element of the host model, in the model's own order. Group
 * members live inside their group (they are not listed on their own), and
 * annotations that belong to a view stay with that view.
 */
export const modelElements = (m: SceneModel): ElementInfo[] => {
  const members = new Set<Id>(Object.values(m.componentDefs).flatMap((d) => d.memberIds));
  const storeyOf = (levelId: Id | undefined): Id | null => {
    const id = levelId ?? LEVEL_0_ID;
    return m.levels[id] ? id : null;
  };
  const isLocked = (layerId: Id | undefined) => !!layerId && !!m.layers[layerId]?.locked;
  const out: ElementInfo[] = [];
  const push = (
    kind: ElementKind,
    id: Id,
    name: string | undefined,
    fallback: string,
    levelId: Id | undefined | null,
    layerId?: Id,
    withWall?: boolean,
    ownName?: string,
  ) => {
    if (members.has(id)) return;
    out.push({
      ref: { kind, id },
      label: name?.trim() || fallback,
      storeyId: levelId === null ? null : storeyOf(levelId),
      locked: isLocked(layerId),
      ...(withWall ? { withWall: true as const } : {}),
      ...(ownName !== undefined ? { name: ownName } : {}),
    });
  };
  for (const w of Object.values(m.walls)) push('wall', w.id, w.name, 'Wall', w.levelId, w.layerId);
  for (const o of Object.values(m.openings ?? {})) {
    // A free door or window (v118) is on its own storey and layer; a hosted one on its wall's.
    const free = isFreeOpening(o);
    push('opening', o.id, undefined, o.kind === 'door' ? 'Door' : 'Window', openingLevelId(m, o), openingLayerId(m, o), !free);
  }
  for (const st of Object.values(m.stairs ?? {})) push('stair', st.id, st.name, 'Stair', st.levelId, st.layerId);
  for (const x of Object.values(m.structuralMembers ?? {}))
    push('structural', x.id, x.name, x.kind === 'beam' ? 'Beam' : 'Column', x.levelId, x.layerId);
  for (const r of Object.values(m.rooms ?? {}))
    push('room', r.id, [r.number, r.name].filter(Boolean).join(' ') || undefined, 'Room', r.levelId ?? LEVEL_0_ID, r.layerId, false, r.name);
  for (const r of Object.values(m.roofs ?? {})) push('roof', r.id, r.name, 'Roof', r.levelId, r.layerId);
  for (const r of Object.values(m.railings ?? {})) push('railing', r.id, r.name, 'Railing', railingHomeLevel(m, r)?.id ?? LEVEL_0_ID, r.layerId);
  for (const p of Object.values(m.plants ?? {})) push('plant', p.id, [p.mark, plantName(p)].filter(Boolean).join(' '), 'Plant', p.levelId, p.layerId, false, plantName(p));
  for (const a of Object.values(m.plantingAreas ?? {})) push('plantingArea', a.id, a.name, 'Planting area', a.levelId, a.layerId);
  for (const l of Object.values(m.lamps ?? {})) push('lamp', l.id, [l.mark, lampName(l)].filter(Boolean).join(' '), 'Lamp', l.levelId, l.layerId);
  for (const ex of Object.values(m.extrusions)) push('extrusion', ex.id, ex.name, 'Extrusion', ex.levelId, ex.layerId);
  for (const r of Object.values(m.revolves)) push('revolve', r.id, r.name, 'Revolve', r.levelId, r.layerId);
  for (const sw of Object.values(m.sweeps)) push('sweep', sw.id, sw.name, 'Sweep', sw.levelId, sw.layerId);
  for (const l of Object.values(m.lofts)) push('loft', l.id, l.name, 'Loft', l.levelId, l.layerId);
  for (const im of Object.values(m.importedModels)) push('importedModel', im.id, im.name, 'Imported model', im.levelId, im.layerId);
  for (const g of Object.values(m.groups))
    push(g.source ? 'object' : 'group', g.id, g.name, g.source ? 'Object' : 'Group', g.levelId, g.layerId);
  for (const t of Object.values(m.terrains)) push('terrain', t.id, t.name, 'Terrain', t.levelId, t.layerId);
  for (const fr of Object.values(m.filledRegions)) push('filledRegion', fr.id, fr.name, 'Fill', fr.levelId, fr.layerId);
  for (const p of Object.values(m.profiles))
    if (p.type === 'openPath') push('line', p.id, p.name, 'Line', p.levelId, p.layerId);
  for (const a of Object.values(m.annotations)) {
    if ('viewId' in a && a.viewId) continue;
    const levelId = a.kind === 'text' || a.kind === 'spotLevel' ? a.levelId ?? null : null;
    const layerId = 'layerId' in a ? a.layerId : undefined;
    push('annotation', a.id, annoLabel(a), 'Annotation', levelId, layerId);
  }
  for (const r of Object.values(m.references))
    if (drawsAsVector(r) || r.kind === 'image') push('underlay', r.id, r.name, 'Underlay', null);
  return out;
};

/** A bucket of the Model lenses (K-34 A), with Solids split into its kinds. */
interface Bucket {
  id: string;
  label: string;
  icon: NavIconName;
  kinds: ElementKind[];
  subs?: Bucket[];
}

const SOLIDS: Bucket[] = [
  { id: 'extrusions', label: 'Extrusions', icon: 'solid', kinds: ['extrusion'] },
  { id: 'revolves', label: 'Revolves', icon: 'solid', kinds: ['revolve'] },
  { id: 'sweeps', label: 'Sweeps', icon: 'solid', kinds: ['sweep'] },
  { id: 'lofts', label: 'Lofts', icon: 'solid', kinds: ['loft'] },
  { id: 'imported', label: 'Imported models', icon: 'model', kinds: ['importedModel'] },
];

/** K-34 A: Walls, Openings, Stairs, Beams and columns, Solids, Objects, Groups, Terrain, Filled regions, Lines, Annotations, Underlays. */
export const BUCKETS: Bucket[] = [
  { id: 'walls', label: 'Walls', icon: 'wall', kinds: ['wall'] },
  { id: 'openings', label: 'Openings', icon: 'opening', kinds: ['opening'] },
  { id: 'stairs', label: 'Stairs', icon: 'stair', kinds: ['stair'] },
  // Beams and columns (v82). The row icon borrows the solid's until the
  // Navigator icon set draws one of its own.
  { id: 'structure', label: 'Beams and columns', icon: 'structure', kinds: ['structural'] },
  { id: 'rooms', label: 'Rooms', icon: 'room', kinds: ['room'] },
  { id: 'roofs', label: 'Roofs', icon: 'roof', kinds: ['roof'] },
  { id: 'railings', label: 'Railings', icon: 'railing', kinds: ['railing'] },
  { id: 'plants', label: 'Plants', icon: 'plant', kinds: ['plant', 'plantingArea'] },
  { id: 'lamps', label: 'Lamps', icon: 'lamp', kinds: ['lamp'] },
  { id: 'solids', label: 'Solids', icon: 'solid', kinds: SOLIDS.flatMap((b) => b.kinds), subs: SOLIDS },
  { id: 'objects', label: 'Objects', icon: 'object', kinds: ['object'] },
  { id: 'groups', label: 'Groups', icon: 'group', kinds: ['group'] },
  { id: 'terrain', label: 'Terrain', icon: 'terrain', kinds: ['terrain'] },
  { id: 'regions', label: 'Fills', icon: 'region', kinds: ['filledRegion'] },
  { id: 'lines', label: 'Lines', icon: 'line', kinds: ['line'] },
  { id: 'annotations', label: 'Annotations', icon: 'text', kinds: ['annotation'] },
  { id: 'underlays', label: 'Underlays', icon: 'underlay', kinds: ['underlay'] },
];

/** Elements a row stands for (the eye, a container's select). */
const refsOf = (list: ElementInfo[]) => list.map((e) => e.ref);
const eyeRefs = (list: ElementInfo[]) => {
  const refs = list.filter(hideable).map((e) => e.ref);
  return refs.length ? refs : undefined;
};

/** A container row: selects the elements under it, carries their count and their eye. */
const container = (
  key: string,
  label: string,
  icon: NavIconName,
  list: ElementInfo[],
  children: NavNode[],
  extra: Partial<NavNode> = {},
): NavNode => ({
  key,
  label,
  icon,
  datum: String(list.length),
  action: 'select',
  target: { t: 'elements', refs: refsOf(list).filter((_, i) => !list[i].locked) },
  defaultOpen: false,
  children,
  els: eyeRefs(list),
  ...extra,
});

const elementNode = (e: ElementInfo, label = e.label): NavNode => ({
  key: `el:${e.ref.id}`,
  label,
  ...(e.name !== undefined ? { name: e.name } : {}),
  action: 'select',
  target: { t: 'element', ref: e.ref },
  els: hideable(e) ? [e.ref] : undefined,
  // Groups and terrains are entered (double-click, Enter or the chip), as in the Project tab.
  enter: !e.locked && (e.ref.kind === 'group' || e.ref.kind === 'object' || e.ref.kind === 'terrain'),
  ...(hideable(e) ? {} : { title: `${e.label} (shows with its wall)` }),
  ...(e.locked ? { locked: true, title: `${e.label} (on a locked layer)` } : {}),
});

/**
 * Elements under one container. Repeated names fold under a counted row (the
 * prototype's build-up rows), unless every name repeats the same or none does.
 */
const elementChildren = (list: ElementInfo[], keyBase: string, icon: NavIconName): NavNode[] => {
  const by = new Map<string, ElementInfo[]>();
  for (const e of list) by.set(e.label, [...(by.get(e.label) ?? []), e]);
  if (by.size < 2 || by.size === list.length) return list.map((e) => elementNode(e));
  return [...by.entries()].map(([name, same]) =>
    same.length === 1
      ? elementNode(same[0])
      : container(`${keyBase}/n:${name}`, name, icon, same, same.map((e, i) => elementNode(e, `${name} ${i + 1}`))),
  );
};

/** Storeys top first. */
const storeysTopFirst = (m: SceneModel) => Object.values(m.levels).sort((a, b) => b.elevation - a.elevation);

/** A bucket's elements split by storey (only when the model has more than one), then the ones on none. */
const byStorey = (m: SceneModel, list: ElementInfo[], keyBase: string, icon: NavIconName): NavNode[] => {
  if (Object.keys(m.levels).length < 2) return elementChildren(list, keyBase, icon);
  const out: NavNode[] = [];
  for (const l of storeysTopFirst(m)) {
    const on = list.filter((e) => e.storeyId === l.id);
    if (!on.length) continue;
    const key = `${keyBase}/${l.id}`;
    out.push(container(key, l.name, 'storey', on, elementChildren(on, key, icon)));
  }
  const none = list.filter((e) => e.storeyId === null);
  return [...out, ...elementChildren(none, `${keyBase}/none`, icon)];
};

const inBucket = (b: Bucket, list: ElementInfo[]) => list.filter((e) => b.kinds.includes(e.ref.kind));

/** The buckets holding any of `list`, each with its children built by `inner`. */
const bucketNodes = (
  list: ElementInfo[],
  keyBase: string,
  inner: (items: ElementInfo[], key: string, icon: NavIconName) => NavNode[],
  root: boolean,
): NavNode[] =>
  BUCKETS.flatMap((b) => {
    const items = inBucket(b, list);
    if (!items.length) return [];
    const key = `${keyBase}${b.id}`;
    const children = b.subs
      ? b.subs.flatMap((sb) => {
          const sub = inBucket(sb, items);
          if (!sub.length) return [];
          const sk = `${key}/${sb.id}`;
          return [container(sk, sb.label, sb.icon, sub, inner(sub, sk, sb.icon))];
        })
      : inner(items, key, b.icon);
    return [container(key, b.label, b.icon, items, children, root ? { root: true } : {})];
  });

/** Model by type (K-34 A): kind, then storey, then elements. */
export const typeLensNodes = (m: SceneModel): NavNode[] =>
  bucketNodes(modelElements(m), 'mt:', (items, key, icon) => byStorey(m, items, key, icon), true);

/** Model by storey: storeys top first (with RL), then kinds, then elements; then what sits on no storey. */
export const storeyLensNodes = (m: SceneModel): NavNode[] => {
  const all = modelElements(m);
  const out: NavNode[] = [];
  for (const l of storeysTopFirst(m)) {
    const on = all.filter((e) => e.storeyId === l.id);
    if (!on.length) continue;
    const key = `ms:${l.id}`;
    out.push(
      container(key, l.name, 'storey', on, bucketNodes(on, `${key}/`, (items, k, icon) => elementChildren(items, k, icon), false), {
        root: true,
        datum: RL(l.elevation, datumOffsetOf(m)),
      }),
    );
  }
  const none = all.filter((e) => e.storeyId === null);
  if (none.length)
    out.push(
      container('ms:none', 'No storey', 'storey', none, bucketNodes(none, 'ms:none/', (items, k, icon) => elementChildren(items, k, icon), false), {
        root: true,
      }),
    );
  return out;
};

// --- Unused ------------------------------------------------------------------

/** A folder that holds work in progress: its views start out of Purge (prototype rule). */
const isWorkingFolder = (name: string) => /^working\b/i.test(name.trim());

/**
 * Unused (UI-26 / UI-99): views on no sheet (datum: their folder), presets
 * nothing uses and folders with no views, each with a Purge tick (3D views, Working folder views
 * and views open in a tile start unticked). Nothing is removed until Purge runs.
 */
export const unusedLensNodes = (m: SceneModel, tileViewIds: ReadonlySet<Id> = new Set()): NavNode[] => {
  const u = docOps.unusedOf(m);
  const folderOfView = (id: Id) => Object.values(m.viewFolders).find((f) => f.items.includes(id));
  const views = u.viewIds.map<NavNode>((id) => {
    const v = m.views[id];
    const folder = folderOfView(id);
    const inTile = tileViewIds.has(id);
    // The datum is always the view's folder; a view a tile shows adds a
    // status suffix, so every row reads the same way.
    const datum = [folder?.name, inTile ? 'in a tile' : undefined].filter(Boolean).join(' · ');
    return {
      key: `view:${id}`,
      label: v.name,
      icon: viewIcon(v, m),
      datum: datum || undefined,
      ...(inTile ? { title: `${v.name} (shown in a tile, left out of Purge)` } : {}),
      action: 'open',
      target: { t: 'view', id },
      // A 3D view also keeps a saved 3D camera, so "on no sheet" is a normal
      // state for it: listed, but out of Purge like a Working folder's views.
      // A view a tile shows is in use on screen: listed, never pre-ticked.
      tick: v.kind !== '3d' && !inTile && !(folder && isWorkingFolder(folder.name)),
    };
  });
  const presets: NavNode[] = [
    ...u.viewPresetIds.map<NavNode>((id) => ({
      key: `vpreset:${id}`,
      label: m.viewPresets[id].name,
      icon: 'viewpreset',
      datum: 'View preset',
      action: 'select',
      target: { t: 'viewPreset', id },
      tick: true,
    })),
    ...u.layerPresetIds.map<NavNode>((id) => ({
      key: `lpreset:${id}`,
      label: m.layerPresets[id].name,
      icon: 'layerpreset',
      datum: 'Layer preset',
      action: 'select',
      target: { t: 'layerPreset', id },
      tick: true,
    })),
  ];
  const folders = u.folderIds.map<NavNode>((id) => {
    const f = m.viewFolders[id];
    const parent = f.parentId ? m.viewFolders[f.parentId] : undefined;
    return {
      key: `folder:${id}`,
      label: f.name,
      icon: 'folder',
      datum: parent?.name,
      action: 'select',
      target: { t: 'folder', id },
      tick: true,
    };
  });
  // The empty text says why the box is empty: an empty collection is not "all in use".
  // A section line's own view is never a candidate (unusedOf), so "every view is on a
  // sheet" holds only when each view, candidate or not, is on one.
  const placed = new Set<Id>();
  for (const sh of Object.values(m.sheets)) for (const vp of Object.values(sh.viewports)) placed.add(vp.viewId);
  const viewIds = Object.keys(m.views);
  const viewsEmpty = !viewIds.length
    ? 'No views'
    : viewIds.every((id) => placed.has(id))
      ? 'Every view is on a sheet'
      : 'Section views stay with their section lines';
  const anyPreset = Object.keys(m.viewPresets).length + Object.keys(m.layerPresets ?? {}).length > 0;
  return [
    box('U:views', 'Views on no sheet', 'plan', views, { root: true, empty: viewsEmpty }),
    box('U:presets', 'Unused presets', 'viewpreset', presets, {
      root: true,
      empty: anyPreset ? 'Every preset is in use' : 'No presets',
    }),
    // Listed only when there is one: an empty box here would be noise.
    ...(folders.length ? [box('U:folders', 'Empty folders', 'folder', folders, { root: true })] : []),
  ];
};

/** What Purge would remove: the ticked rows of the Unused lens. */
export const purgePick = (
  nodes: NavNode[],
  ticked: (n: NavNode) => boolean,
): { viewIds: Id[]; viewPresetIds: Id[]; layerPresetIds: Id[]; folderIds: Id[] } => {
  const pick = { viewIds: [] as Id[], viewPresetIds: [] as Id[], layerPresetIds: [] as Id[], folderIds: [] as Id[] };
  const walk = (list: NavNode[]) => {
    for (const n of list) {
      if (n.tick !== undefined && ticked(n)) {
        const t = n.target;
        if (t.t === 'view') pick.viewIds.push(t.id);
        else if (t.t === 'viewPreset') pick.viewPresetIds.push(t.id);
        else if (t.t === 'layerPreset') pick.layerPresetIds.push(t.id);
        else if (t.t === 'folder') pick.folderIds.push(t.id);
      }
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return pick;
};

/** One lens's nodes. */
export const treeLensNodes = (lens: NavLens, input: NavInput): NavNode[] => {
  if (lens === 'doc') return docLensNodes(input);
  if (lens === 'type') return typeLensNodes(input.host);
  if (lens === 'storey') return storeyLensNodes(input.host);
  return unusedLensNodes(input.host, input.tileViewIds);
};

// --- switching styles keeps the selection and the open item (D17 B) ---------

/** The keys of the rows above `key` in a tree (outermost first), or null when it is not there. */
export const ancestorsOf = (nodes: NavNode[], key: string): string[] | null => {
  for (const n of nodes) {
    if (n.key === key) return [];
    if (n.children) {
      const below = ancestorsOf(n.children, key);
      if (below) return [n.key, ...below];
    }
  }
  return null;
};

/** Whether a tree lists a row with this key. */
export const holdsKey = (nodes: NavNode[], key: string): boolean => ancestorsOf(nodes, key) !== null;
