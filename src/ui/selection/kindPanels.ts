/**
 * The UI half of the selection table (gap G35): each unit kind's Properties
 * panel. `Record<UnitKind, …>` makes a missing kind a type error; `null` says
 * on purpose that a kind has no Properties of its own.
 */
import type { UnitKind } from '@state/selectionTable';
import type { KindPanelEntry } from '@ui/panels/kinds/types';
import { revolvePanel } from '@ui/panels/kinds/RevolvePanel';
import { importedModelPanel } from '@ui/panels/kinds/ImportedModelPanel';
import { sweepPanel, loftPanel } from '@ui/panels/kinds/SweepLoftPanels';
import { groupPanel, terrainPanel } from '@ui/panels/kinds/GroupTerrainPanels';
import { extrusionPanel } from '@ui/panels/kinds/ExtrusionPanel';
import { linkPanel } from '@ui/panels/kinds/LinkPanel';
import { annotationPanel } from '@ui/panels/kinds/AnnotationPanel';
import { filledRegionPanel } from '@ui/panels/kinds/FilledRegionPanel';
import { sectionLinePanel } from '@ui/panels/kinds/SectionLinePanel';
import { referencePanel } from '@ui/panels/ReferenceProperties';
import { freeformPanel } from '@ui/panels/kinds/FreeformPanel';
import { plantPanel } from '@ui/panels/kinds/PlantPanel';
import { plantingAreaPanel } from '@ui/panels/kinds/PlantingAreaPanel';
import { lampPanel } from '@ui/panels/kinds/LampPanel';
import { wallPanel, planRegionPanel, openingPanel, stairPanel, structuralPanel, roomPanel, roofPanel, railingPanel } from '@ui/panels/kinds/ElementPanels';

export const KIND_PANELS: Record<UnitKind, KindPanelEntry | null> = {
  link: linkPanel,
  group: groupPanel,
  extrusion: extrusionPanel,
  terrain: terrainPanel,
  wall: wallPanel,
  revolve: revolvePanel,
  importedModel: importedModelPanel,
  sweep: sweepPanel,
  loft: loftPanel,
  // A solid operation is edited from its target's palette list; a reference
  // plane from its palette (offset, link to member).
  solidOp: null,
  annotation: annotationPanel,
  filledRegion: filledRegionPanel,
  plane: null,
  sectionLine: sectionLinePanel,
  planRegion: planRegionPanel,
  opening: openingPanel,
  stair: stairPanel,
  structural: structuralPanel,
  room: roomPanel,
  roof: roofPanel,
  railing: railingPanel,
  freeform: freeformPanel,
  plant: plantPanel,
  plantingArea: plantingAreaPanel,
  lamp: lampPanel,
  reference: referencePanel,
};

/** The order the kinds' cards draw in when more than one unit slot is filled (a paste). */
export const PANEL_ORDER: readonly UnitKind[] = [
  'planRegion',
  'opening',
  'stair',
  'structural',
  'room',
  'roof',
  'railing',
  'freeform',
  'plant',
  'plantingArea',
  'lamp',
  'sectionLine',
  'annotation',
  'revolve',
  'loft',
  'importedModel',
  'wall',
  'extrusion',
  'link',
  'group',
  'terrain',
  'sweep',
  'filledRegion',
  'solidOp',
  'plane',
  'reference',
];

/** Which kind's name field takes the header when more than one could. */
export const NAME_ORDER: readonly UnitKind[] = [
  'planRegion',
  'stair',
  'structural',
  'room',
  'roof',
  'railing',
  'wall',
  'filledRegion',
  'sectionLine',
  'group',
  'terrain',
  'revolve',
  'sweep',
  'loft',
  'freeform',
  'plant',
  'plantingArea',
  'lamp',
  'importedModel',
  'reference',
];

/** The order of the header summary pieces ("1 wall · 1 vertex"). */
export const SUMMARY_ORDER: readonly UnitKind[] = [
  'terrain',
  'wall',
  'group',
  'revolve',
  'importedModel',
  'sweep',
  'loft',
  'filledRegion',
  'link',
  'annotation',
  'sectionLine',
  'planRegion',
  'opening',
  'stair',
  'structural',
  'room',
  'roof',
  'railing',
  'freeform',
  'plant',
  'plantingArea',
  'lamp',
  'reference',
];
