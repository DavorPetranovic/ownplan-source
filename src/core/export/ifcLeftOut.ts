/**
 * The IFC export's left-out report (ifc.ts): the kind name of every model
 * collection and the notice naming what a file does not hold.
 */
import type { Id, SceneModel } from '../types';

/**
 * Each model collection's name for the left-out notice when its elements have a
 * body, else null (data, drawing content, the project book). Every collection
 * is listed, so a new one has to be placed here before the code compiles.
 */
const KIND_NAMES: Record<keyof SceneModel, string | null> = {
  walls: 'walls',
  openings: 'doors and windows',
  extrusions: 'solids',
  revolves: 'revolves',
  sweeps: 'sweeps',
  lofts: 'lofts',
  roofs: 'roofs',
  stairs: 'stairs',
  railings: 'railings',
  freeforms: 'free forms',
  plants: 'plants',
  plantingAreas: 'planting areas',
  lamps: 'lamps',
  structuralMembers: 'beams and columns',
  rooms: 'rooms',
  groups: 'objects',
  importedModels: 'imported models',
  terrains: 'terrain',
  version: null,
  edges: null,
  profiles: null,
  parameters: null,
  variables: null,
  memberPlacements: null,
  referencePlanes: null,
  memberArrays: null,
  links: null,
  glues: null,
  filletLinks: null,
  solidOps: null,
  componentDefs: null,
  layers: null,
  levels: null,
  pens: null,
  lineTypes: null,
  materials: null,
  textures: null,
  pictures: null,
  fills: null,
  hatchPatterns: null,
  views: null,
  sectionLines: null,
  sheets: null,
  annotations: null,
  references: null,
  importedModelDefs: null,
  filledRegions: null,
  projectInfo: null,
  textStyles: null,
  dimStyles: null,
  stairStyles: null,
  renovationFilters: null,
  renovationStyles: null,
  styles3d: null,
  openingTypes: null,
  planRegions: null,
  wallTypes: null,
  sectionProfiles: null,
  slabTypes: null,
  keynotes: null,
  tagTemplates: null,
  viewFolders: null,
  viewPresets: null,
  layerPresets: null,
  sheetGroups: null,
  sheetOrder: null,
  issueSets: null,
  schedules: null,
  docSettings: null,
};

/** The kind name of the element `id` (see {@link KIND_NAMES}). */
export const kindNameOf = (m: SceneModel, id: Id): string => {
  for (const [key, name] of Object.entries(KIND_NAMES) as [keyof SceneModel, string | null][])
    if (name && (m[key] as Record<Id, unknown> | undefined)?.[id]) return name;
  return 'other elements';
};

/** The one-line notice of what an export left out, or null when nothing was. */
export const ifcLeftOutNotice = (leftOut: readonly string[]): string | null =>
  leftOut.length ? `IFC exported without: ${leftOut.join(', ')}` : null;
