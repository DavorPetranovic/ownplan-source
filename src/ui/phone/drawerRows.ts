/**
 * What the drawer of a phone lists: the views and the sheets of the
 * Navigator, from its own row builders (navigator/navModel.ts), without what
 * only a computer needs. A model without saved views lists its storeys,
 * sections and the 3D view.
 */
import { openItemOf } from '@core/index';
import { nothingIn3d } from '@state/demoView';
import type { AppState } from '@state/store';
import type { Tile } from '@state/tileLayout';
import { flattenNav, projectNodes, sheetsNodes, VIEWS_PRESETS_KEY, viewsNodes, type FlatRow, type NavInput, type NavNode } from '../navigator/navModel';

export interface DrawerSection {
  label: string;
  rows: FlatRow[];
}

const SOURCES = { plan: ['pk:storeys'], cut: ['pk:sections', 'pk:elevations'], '3d': ['3d'] } as const;

/** Only what opens, under the headings that hold any of it. Drawings on a sheet are seen on the sheet. */
const openable = (nodes: readonly NavNode[]): NavNode[] =>
  nodes.flatMap((n): NavNode[] => {
    if (n.action === 'open') return [{ ...n, children: undefined }];
    const children = openable(n.children ?? []);
    return children.length ? [{ ...n, children }] : [];
  });

const viewNodes = (input: NavInput): NavNode[] => {
  const saved = openable(viewsNodes(input).filter((n) => n.key !== VIEWS_PRESETS_KEY));
  const has = { plan: false, cut: false, '3d': false };
  for (const v of Object.values(input.host.views)) has[v.kind === 'plan' ? 'plan' : v.kind === '3d' ? '3d' : 'cut'] = true;
  const sources = new Map(projectNodes(input).flatMap((n) => n.children ?? []).map((n) => [n.key, n]));
  const own = (kind: keyof typeof SOURCES): NavNode[] => (has[kind] ? [] : openable(SOURCES[kind].flatMap((k) => sources.get(k) ?? [])));
  return [...saved, ...own('plan'), ...own('cut'), ...(nothingIn3d(input.host) ? [] : own('3d'))];
};
const sheetNodes = (input: NavInput): NavNode[] => openable(sheetsNodes(input).filter((n) => n.key !== 'sk:templates'));

const rowsOf = (nodes: NavNode[], openKeys: ReadonlySet<string>): FlatRow[] =>
  flattenNav(nodes, { isOpen: () => true, filterClosed: new Set(), openKeys, optionsOpen: new Set(), query: '', chips: null, marks: 'off' }).flatMap((it) =>
    it.type === 'row' ? [it] : [],
  );

export const drawerSections = (input: NavInput, openKeys: ReadonlySet<string>): DrawerSection[] =>
  [
    { label: 'Views', rows: rowsOf(viewNodes(input), openKeys) },
    { label: 'Sheets', rows: rowsOf(sheetNodes(input), openKeys) },
  ].filter((s) => s.rows.length);

const leaves = (nodes: NavNode[]): NavNode[] => nodes.flatMap((n) => (n.children ? leaves(n.children) : [n]));

/** Where a phone opens that cannot show what is open: the first sheet, else the first plan. */
export const firstToShow = (input: NavInput): NavNode | null => {
  const { views } = input.host;
  const flat = leaves(viewNodes(input)).filter(({ target: t }) => t.t === 'storey' || (t.t === 'view' && views[t.id]?.kind === 'plan'));
  return leaves(sheetNodes(input))[0] ?? flat[0] ?? null;
};

const TO_LOOK_AT: ReadonlySet<Tile['item']['kind']> = new Set(['plan', 'cut', '3d', 'sheet', 'drawing2d']);

/** Whether what is open is a picture: not an editor, a table or a list of issues, which a project may have been saved with. */
export const isPicture = (s: Pick<AppState, 'spaces' | 'spaceOrder' | 'activeSpaceId'>, tile: Tile): boolean => {
  const item = openItemOf(s);
  return TO_LOOK_AT.has(tile.item.kind) && (!item || item.kind === 'drawing-2d');
};
