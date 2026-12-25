/**
 * The relations of the shared deps index (incremental scale, stage 5): each
 * names a source table and the keys one of its records points at. Every
 * `keys` function mirrors, exactly, the predicate of the table scan it
 * replaces (cited per relation), so a lookup through the index answers what
 * the scan answered. Keys read the record only, never the model, which is what
 * lets a relation be a pure function of its table (depsIndex.ts).
 *
 * Annotation relations (anchors, tag targets, tag templates, dimension and
 * text styles) have no table-scan consumer yet; they serve
 * {@link derivedDirty} (derivedDirty.ts) and the annotation runtime of stage
 * 15.
 */
import type {
  Annotation,
  ComponentDef,
  DimStyle,
  Extrusion,
  FilledRegion,
  Group,
  Link,
  Profile,
  RevolveSolid,
  SolidOp,
  Terrain,
  Wall,
  WallOpening,
} from '../types';
import type { RelationSpec } from './depsIndex';

const spec = <R>(name: string, table: RelationSpec['table'], keys: (rec: R) => Iterable<string>): RelationSpec => ({
  name,
  table,
  keys: keys as RelationSpec['keys'],
});

/** Profile -> extrusion owning it as outer or hole (appearance/resolve.ts, renovation.ts, group.ts, model.ts, variables.ts). */
export const EXTRUSIONS_BY_PROFILE = spec<Extrusion>('extrusionsByProfile', 'extrusions', (ex) => [ex.outerProfileId, ...ex.holeProfileIds]);

/** Profile -> filled region owning it as outer or hole (renovation.ts, group.ts, model.ts). */
export const FILLED_REGIONS_BY_PROFILE = spec<FilledRegion>('filledRegionsByProfile', 'filledRegions', (fr) => [fr.outerProfileId, ...fr.holeProfileIds]);

/** Profile -> terrain whose region outlines it (model.ts terrainRegionForProfile, renovation.ts). */
export const TERRAINS_BY_OUTLINE = spec<Terrain>('terrainsByOutline', 'terrains', function* (t) {
  for (const r of Object.values(t.regions ?? {})) if (r.outlineProfileId !== undefined) yield r.outlineProfileId;
});

/** Profile -> revolve with a section on it (variables.ts ownerOfProfile). */
export const REVOLVES_BY_SECTION_PROFILE = spec<RevolveSolid>('revolvesBySectionProfile', 'revolves', (r) => r.sections.map((s) => s.profileId));

/** Edge -> profiles listing it (the 2D derived runtime, stage 8: an edge edit dirties its profile's owners). */
export const PROFILES_BY_EDGE = spec<Profile>('profilesByEdge', 'profiles', (p) => p.edgeIds);

/** Member id -> component defs listing it (group.ts groupOfMember, slabs.ts group members). Keys are componentDefs table keys. */
export const DEFS_BY_MEMBER = spec<ComponentDef>('defsByMember', 'componentDefs', (d) => d.memberIds);

/** Def id -> groups placing it (group.ts instancesOfDef, groupOfMember). */
export const GROUPS_BY_DEF = spec<Group>('groupsByDef', 'groups', (g) => [g.defId]);

/** Wall -> openings hosted on it (wall/openings.ts openingsOfWall). A free opening (v118) names no wall. */
export const OPENINGS_BY_WALL = spec<WallOpening>('openingsByWall', 'openings', (o) => (o.wallId !== undefined ? [o.wallId] : []));

/** Opening type -> openings placing it. */
export const OPENINGS_BY_TYPE = spec<WallOpening>('openingsByType', 'openings', (o) => (o.typeId !== undefined ? [o.typeId] : []));

/** Wall type -> walls of it. */
export const WALLS_BY_TYPE = spec<Wall>('wallsByType', 'walls', (w) => (w.wallTypeId !== undefined ? [w.wallTypeId] : []));

/** Slab type -> extrusions of it. */
export const EXTRUSIONS_BY_SLAB_TYPE = spec<Extrusion>('extrusionsBySlabType', 'extrusions', (ex) => (ex.slabTypeId !== undefined ? [ex.slabTypeId] : []));

/** Solid -> solid ops targeting it (model.ts solidOpsForTarget, isBooleanTarget). */
export const SOLID_OPS_BY_TARGET = spec<SolidOp>('solidOpsByTarget', 'solidOps', (op) => [op.targetId]);

/** Solid -> solid ops using it as an operator (model.ts isOperator). */
export const SOLID_OPS_BY_OPERATOR = spec<SolidOp>('solidOpsByOperator', 'solidOps', (op) => op.operatorIds);

/** Edge -> links referencing it (model.ts linksReferencing). */
export const LINKS_BY_REFERENCE = spec<Link>('linksByReference', 'links', (l) => [l.referenceEdgeId]);

/** Edge -> links driving it, any type (model.ts isDependentEdge filters the type). */
export const LINKS_BY_DEPENDENT = spec<Link>('linksByDependent', 'links', (l) => [l.dependentEdgeId]);

/** Parameter -> links using it for their distance (model.ts linksUsingParameter). */
export const LINKS_BY_DISTANCE_PARAMETER = spec<Link>('linksByDistanceParameter', 'links', (l) => (l.distanceParameterId !== undefined ? [l.distanceParameterId] : []));

/** Edge -> dimensions anchored to one of its endpoints (types.ts DimensionAnno a/b). */
export const ANNOTATIONS_BY_ANCHOR_EDGE = spec<Annotation>('annotationsByAnchorEdge', 'annotations', (a) => {
  if (a.kind !== 'dimension') return [];
  const out: string[] = [];
  if (a.a?.edgeId !== undefined) out.push(a.a.edgeId);
  if (a.b?.edgeId !== undefined) out.push(a.b.edgeId);
  return out;
});

/** The key of a tag target in {@link ANNOTATIONS_BY_TARGET}. */
export const targetKey = (kind: string, id: string): string => `${kind}:${id}`;

/**
 * Element -> annotations that read it: element tags (`kind:id` of their
 * target), area labels and slab tags (`extrusion:id`).
 */
export const ANNOTATIONS_BY_TARGET = spec<Annotation>('annotationsByTarget', 'annotations', (a) => {
  if (a.kind === 'elementTag') return a.target ? [targetKey(a.target.kind, a.target.id)] : [];
  if ((a.kind === 'area' || a.kind === 'tag') && typeof (a as { extrusionId?: unknown }).extrusionId === 'string')
    return [targetKey('extrusion', (a as { extrusionId: string }).extrusionId)];
  return [];
});

/** Tag target kind -> element tags of it (they read `SceneModel.tagTemplates[kind]`). */
export const ANNOTATIONS_BY_TAG_KIND = spec<Annotation>('annotationsByTagKind', 'annotations', (a) =>
  a.kind === 'elementTag' && a.target ? [a.target.kind] : [],
);

/** The key of a style in {@link ANNOTATIONS_BY_STYLE}: `dim:<id>` or `text:<id>`; an empty id is the default style. */
export const styleKey = (kind: 'dim' | 'text', id: string | undefined): string => `${kind}:${id ?? ''}`;

/** Style -> annotations drawn with it: dimensions (dim style, number text style), text notes (text style, and the styles of their runs). */
export const ANNOTATIONS_BY_STYLE = spec<Annotation>('annotationsByStyle', 'annotations', (a) => {
  if (a.kind === 'dimension') return a.textStyleId !== undefined ? [styleKey('dim', a.styleId), styleKey('text', a.textStyleId)] : [styleKey('dim', a.styleId)];
  // One key per style (a run on the note's own style adds none). The runs are read here, not
  // through richText's runStyleIds: importing it closes an import cycle (measure -> lookups).
  if (a.kind === 'text') return new Set([styleKey('text', a.styleId), ...(a.runs ?? []).flatMap((r) => (r.styleId ? [styleKey('text', r.styleId)] : []))]);
  return [];
});

/** Profile -> text notes whose box it outlines (v112; model.ts textOwningProfile, renovation.ts, derivedDirty.ts). */
export const ANNOTATIONS_BY_BOX_PROFILE = spec<Annotation>('annotationsByBoxProfile', 'annotations', (a) =>
  a.kind === 'text' && a.boxProfileId !== undefined ? [a.boxProfileId] : [],
);

/** Text style -> dimension styles numbering with it (a dimension reads its dim style's text style). */
export const DIM_STYLES_BY_TEXT_STYLE = spec<DimStyle>('dimStylesByTextStyle', 'dimStyles', (d) => (d.textStyleId !== undefined ? [d.textStyleId] : []));

/** Every relation of the index (the delta == fresh guard walks them all). */
export const ALL_RELATIONS: readonly RelationSpec[] = [
  EXTRUSIONS_BY_PROFILE,
  FILLED_REGIONS_BY_PROFILE,
  TERRAINS_BY_OUTLINE,
  REVOLVES_BY_SECTION_PROFILE,
  PROFILES_BY_EDGE,
  DEFS_BY_MEMBER,
  GROUPS_BY_DEF,
  OPENINGS_BY_WALL,
  OPENINGS_BY_TYPE,
  WALLS_BY_TYPE,
  EXTRUSIONS_BY_SLAB_TYPE,
  SOLID_OPS_BY_TARGET,
  SOLID_OPS_BY_OPERATOR,
  LINKS_BY_REFERENCE,
  LINKS_BY_DEPENDENT,
  LINKS_BY_DISTANCE_PARAMETER,
  ANNOTATIONS_BY_ANCHOR_EDGE,
  ANNOTATIONS_BY_TARGET,
  ANNOTATIONS_BY_TAG_KIND,
  ANNOTATIONS_BY_STYLE,
  ANNOTATIONS_BY_BOX_PROFILE,
  DIM_STYLES_BY_TEXT_STYLE,
];
