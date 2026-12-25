/**
 * DerivedDirty (incremental scale stage 5, design section 2): the records a
 * model step wrote plus their read-time dependants, found through the shared
 * deps index instead of a re-diff or a whole-model rebuild.
 *
 * A read-time dependant is a record whose own data did not change but whose
 * derived output (what is drawn, measured or printed for it) reads a record
 * that did. The rules here cover what the index knows:
 *
 * - a dimension reads the edges its anchors name, its dim style and its
 *   number text style (with the default-style fallbacks of measure.ts);
 * - a text note reads its text style (or the default) and its box outline's
 *   profile and edges (v112: an edge edit re-wraps the words);
 * - an element tag reads its target, its kind's template, and the inputs its
 *   text and point read for that kind (annoKit.ts tagTokenValues,
 *   tagTargetPoint, tagTargetLevelId), declared below per kind as whole tables
 *   where the reads fan out (an opening's mark reads every opening);
 * - an area label or a slab tag reads its extrusion, whose area reads the
 *   extrusion's profiles and their edges, and the stairwell inputs;
 * - an opening reads its host wall (its frame and span sit on the wall).
 *
 * The oracle (tests/depsIndex.test.ts) recomputes every annotation's derived
 * output before and after each step of an edit fuzz and fails when one that
 * changed is missing here. Consumers that read beyond these rules (3D derive,
 * the 2D runtime) declare their own inputs in stages 7 and 8.
 *
 * React-free and store-free.
 */
import { emptyChangeSet, type ChangeSet } from '../changeSet';
import { DEFAULT_DIM_STYLE_ID, DEFAULT_TEXT_STYLE_ID, type SceneModel, type TagTargetKind } from '../types';
import { buildRelation, isSealedTable, relationOf, type Relation, type RelationSpec } from './depsIndex';
import {
  ANNOTATIONS_BY_ANCHOR_EDGE,
  ANNOTATIONS_BY_BOX_PROFILE,
  ANNOTATIONS_BY_STYLE,
  ANNOTATIONS_BY_TAG_KIND,
  ANNOTATIONS_BY_TARGET,
  DIM_STYLES_BY_TEXT_STYLE,
  EXTRUSIONS_BY_PROFILE,
  OPENINGS_BY_WALL,
  styleKey,
  targetKey,
} from './relations';

/** The relation of `spec` on `m`: the index's when the table is sealed, else a one-off build. */
const rel = (m: SceneModel, spec: RelationSpec): Relation => {
  const t = (m as unknown as Record<string, unknown>)[spec.table] as Record<string, unknown> | undefined;
  if (!t) return new Map();
  return isSealedTable(t) ? relationOf(spec, t) : buildRelation(spec, t);
};

/** Element table -> tag target kind (annoKit.ts tagTokenValues). */
const TARGET_KIND_OF_TABLE: Readonly<Record<string, TagTargetKind | 'extrusion'>> = {
  walls: 'wall',
  openings: 'opening',
  rooms: 'room',
  roofs: 'roof',
  stairs: 'stair',
  structuralMembers: 'structural',
  extrusions: 'extrusion',
};

/**
 * Tables an element tag of each kind reads as a whole (any change dirties
 * every tag of that kind): the fan-out reads of tagTokenValues,
 * tagTargetPoint and tagTargetLevelId beyond the target record itself.
 */
const TAG_KIND_READS: Readonly<Record<TagTargetKind, readonly string[]>> = {
  wall: ['levels', 'wallTypes', 'parameters', 'materials'],
  opening: ['openings', 'openingTypes', 'walls', 'levels', 'wallTypes', 'parameters'],
  room: ['walls', 'levels', 'wallTypes', 'parameters', 'rooms'],
  roof: ['walls', 'levels', 'wallTypes', 'parameters', 'roofs'],
  stair: ['levels'],
  structural: ['sectionProfiles', 'levels'],
};

/** Tables an area label or slab tag reads as a whole (level name, height, stairwell area). */
const EXTRUSION_LABEL_READS: readonly string[] = ['levels', 'stairs', 'parameters', 'slabTypes', 'groups', 'componentDefs'];

/** Record tables whose change set ids are style ids. */
const added = (prev: SceneModel, next: SceneModel, table: 'dimStyles' | 'textStyles', id: string): boolean =>
  !(prev[table] as Record<string, unknown> | undefined)?.[id] !== !(next[table] as Record<string, unknown> | undefined)?.[id];

/**
 * The records `prev -> next` wrote (`changes`, the step's ChangeSet) plus
 * their read-time dependants on `next`. Opaque in, opaque out.
 */
export const derivedDirty = (prev: SceneModel, next: SceneModel, changes: ChangeSet): ChangeSet => {
  const out = emptyChangeSet();
  out.opaque = changes.opaque;
  for (const f of changes.top) out.top.add(f);
  for (const [t, ids] of changes.tables) out.tables.set(t, new Set(ids));
  if (changes.opaque) return out;
  const mark = (table: string, ids: Iterable<string> | undefined): void => {
    if (!ids) return;
    let s = out.tables.get(table);
    for (const id of ids) {
      if (!s) out.tables.set(table, (s = new Set()));
      s.add(id);
    }
    if (s) out.top.add(table);
  };
  const changed = (table: string): ReadonlySet<string> => changes.tables.get(table) ?? new Set();
  const touched = (table: string): boolean => changes.top.has(table);

  // An opening reads its host wall.
  const openingsOfWalls = rel(next, OPENINGS_BY_WALL);
  for (const w of changed('walls')) mark('openings', openingsOfWalls.get(w));

  // Edges -> their profiles' owning extrusions (area labels read the outline).
  const ownerOf = rel(next, EXTRUSIONS_BY_PROFILE);
  const dirtyExtrusions = new Set<string>(changed('extrusions'));
  const profilesOfEdges = new Set<string>(changed('profiles'));
  for (const e of changed('edges')) {
    const pe = (prev.edges as Record<string, { profileId?: string } | undefined>)[e]?.profileId;
    const ne = next.edges[e]?.profileId;
    if (pe) profilesOfEdges.add(pe);
    if (ne) profilesOfEdges.add(ne);
  }
  for (const p of profilesOfEdges) for (const x of ownerOf.get(p) ?? []) dirtyExtrusions.add(x);

  const annos = 'annotations';
  // Dimensions anchored to a changed edge.
  const byAnchor = rel(next, ANNOTATIONS_BY_ANCHOR_EDGE);
  for (const e of changed('edges')) mark(annos, byAnchor.get(e));
  // Text notes whose box outline (v112) a changed edge or profile belongs to.
  const byBox = rel(next, ANNOTATIONS_BY_BOX_PROFILE);
  for (const p of profilesOfEdges) mark(annos, byBox.get(p));

  // Annotations naming a changed element (tags, area labels, slab tags).
  const byTarget = rel(next, ANNOTATIONS_BY_TARGET);
  for (const [table, kind] of Object.entries(TARGET_KIND_OF_TABLE)) {
    const ids = table === 'extrusions' ? dirtyExtrusions : table === 'openings' ? out.tables.get('openings') ?? new Set<string>() : changed(table);
    for (const id of ids) mark(annos, byTarget.get(targetKey(kind, id)));
  }

  // Element tags whose kind template changed, or whose kind reads a changed table whole.
  const byKind = rel(next, ANNOTATIONS_BY_TAG_KIND);
  const templateKinds = touched('tagTemplates') ? changes.tables.get('tagTemplates') ?? null : new Set<string>();
  for (const kind of Object.keys(TAG_KIND_READS) as TagTargetKind[]) {
    const all = templateKinds === null || templateKinds.has(kind) || TAG_KIND_READS[kind].some(touched);
    if (all) mark(annos, byKind.get(kind));
  }
  // Area labels and slab tags whose stairwell, level or height inputs changed.
  if (EXTRUSION_LABEL_READS.some(touched))
    for (const [key, ids] of byTarget) if (key.startsWith('extrusion:')) mark(annos, ids);

  // Styles.
  const byStyle = rel(next, ANNOTATIONS_BY_STYLE);
  const allOf = (prefix: 'dim:' | 'text:'): void => {
    for (const [key, ids] of byStyle) if (key.startsWith(prefix)) mark(annos, ids);
  };
  const dimIds = changed('dimStyles');
  const textIds = changed('textStyles');
  // A default style, or a style appearing or going (a dangling id falls back to the default), moves every user.
  const allDims =
    (touched('dimStyles') && !changes.tables.has('dimStyles')) ||
    dimIds.has(DEFAULT_DIM_STYLE_ID) ||
    [...dimIds].some((id) => added(prev, next, 'dimStyles', id));
  const allText =
    (touched('textStyles') && !changes.tables.has('textStyles')) ||
    textIds.has(DEFAULT_TEXT_STYLE_ID) ||
    [...textIds].some((id) => added(prev, next, 'textStyles', id));
  if (allDims || allText) allOf('dim:');
  if (allText) allOf('text:');
  if (!allDims) for (const d of dimIds) mark(annos, byStyle.get(styleKey('dim', d)));
  if (!allText) {
    const dimsByText = rel(next, DIM_STYLES_BY_TEXT_STYLE);
    for (const t of textIds) {
      mark(annos, byStyle.get(styleKey('text', t)));
      for (const d of dimsByText.get(t) ?? []) {
        mark(annos, byStyle.get(styleKey('dim', d)));
        // Dimensions on the default dim style: no style, or a dangling one (measure.ts falls back).
        if (d === DEFAULT_DIM_STYLE_ID)
          for (const [key, ids] of byStyle)
            if (key.startsWith('dim:') && !next.dimStyles?.[key.slice(4)]) mark(annos, ids);
      }
    }
  }
  return out;
};
