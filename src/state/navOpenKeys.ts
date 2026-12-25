/**
 * Which remembered Navigator open/closed keys (`cadd.nav.open`) still name a
 * row of the current project. A key that names a record (`folder:<id>`,
 * `sheet:<id>`, `dw:<sheet>:<drawing>`, ...) is live while that record
 * exists; a heading or kind group key (`pk:storeys`, `vk:plans`, ...) names
 * no record and always stays. Keys whose records load later or are too many
 * to look up (`issue:` from the issue ledger, `el:` model elements) stay
 * too: the size cap bounds them.
 */
import type { Id, SceneModel } from '@core/index';

/** At most this many remembered open/closed rows; the oldest go first. */
export const NAV_OPEN_MAX = 300;

type Check = (m: SceneModel, a: string, b: string | undefined, spaceIds: ReadonlySet<Id>) => boolean;

const inColl =
  (coll: keyof SceneModel): Check =>
  (m, a) =>
    !!(m[coll] as Record<string, unknown> | undefined)?.[a];

const RECORD_KEYS: Record<string, Check> = {
  storey: inColl('levels'),
  section: inColl('sectionLines'),
  view: inColl('views'),
  folder: inColl('viewFolders'),
  sgroup: inColl('sheetGroups'),
  sheet: inColl('sheets'),
  dw: (m, a, b) => !!b && !!m.sheets[a]?.viewports[b],
  iset: inColl('issueSets'),
  sched: inColl('schedules'),
  idoc: (m, a, b) => !!b && !!m.issueSets[a]?.documents.some((d) => d.id === b),
  vpreset: inColl('viewPresets'),
  lpreset: inColl('layerPresets'),
  group: inColl('groups'),
  terrain: inColl('terrains'),
  revolve: inColl('revolves'),
  sweep: inColl('sweeps'),
  loft: inColl('lofts'),
  tpl: (_m, a, _b, spaces) => spaces.has(a),
  def: (_m, a, _b, spaces) => spaces.has(a),
  model: (_m, a, _b, spaces) => spaces.has(a),
  drawing: (_m, a, _b, spaces) => spaces.has(a),
};

/** Whether a remembered key still names something in the project (headings always do). */
export const navKeyLive = (key: string, host: SceneModel, spaceIds: ReadonlySet<Id>): boolean => {
  const [kind, a, b] = key.split(':');
  const check = RECORD_KEYS[kind];
  if (!check || !a) return true;
  return check(host, a, b, spaceIds);
};

/** The newest `max` entries of an open/closed map (insertion order is age). */
export const capNavOpen = (map: Record<string, boolean>, max = NAV_OPEN_MAX): Record<string, boolean> => {
  const entries = Object.entries(map);
  return entries.length <= max ? map : Object.fromEntries(entries.slice(entries.length - max));
};
