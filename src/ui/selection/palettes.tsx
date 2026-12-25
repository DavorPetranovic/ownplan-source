/**
 * The palette registry (gap G35): the action palette each palette target kind
 * opens. The mapped type makes a missing kind a type error and hands each
 * entry its own narrowed target.
 */
import type { ReactNode } from 'react';
import type { PaletteState, PaletteTarget } from '@state/store';
import { SelectionActions } from '@ui/palette/SelectionActions';
import { EdgeActions } from '@ui/palette/EdgeActions';
import { OpenPathActions } from '@ui/palette/OpenPathActions';
import { VertexActions } from '@ui/palette/VertexActions';
import { GroupActions } from '@ui/palette/GroupActions';
import { FaceActions } from '@ui/palette/FaceActions';
import { FilledRegionActions } from '@ui/palette/FilledRegionActions';
import { WallActions } from '@ui/palette/WallActions';
import { WallSegmentActions } from '@ui/palette/WallSegmentActions';
import { WallVertexActions } from '@ui/palette/WallVertexActions';
import { TerrainActions } from '@ui/palette/TerrainActions';
import { BoundaryPointActions } from '@ui/palette/BoundaryPointActions';
import { PlanRegionActions } from '@ui/palette/PlanRegionActions';
import { BoundaryEdgeActions } from '@ui/palette/BoundaryEdgeActions';
import { ContourActions } from '@ui/palette/ContourActions';
import { ContourVertexActions } from '@ui/palette/ContourVertexActions';
import { SpotActions } from '@ui/palette/SpotActions';
import { RegionActions } from '@ui/palette/RegionActions';
import { DatumActions } from '@ui/palette/DatumActions';
import { DrawingActions } from '@ui/palette/DrawingActions';
import { DrawingEdgeActions, DrawingVertexActions } from '@ui/palette/DrawingBoundaryActions';
import { SectionLineActions } from '@ui/palette/SectionLineActions';
import { OpeningActions } from '@ui/palette/OpeningActions';
import { StairActions } from '@ui/palette/StairActions';
import { StructuralActions } from '@ui/palette/StructuralActions';
import { RoomActions } from '@ui/palette/RoomActions';
import { RoofActions } from '@ui/palette/RoofActions';
import { BeamEndActions } from '@ui/palette/BeamEndActions';
import { RailingActions } from '@ui/palette/RailingActions';
import { FreeformActions } from '@ui/palette/FreeformActions';
import { PlantActions } from '@ui/palette/PlantActions';
import { LampActions } from '@ui/palette/LampActions';
import { PlantingAreaActions } from '@ui/palette/PlantingAreaActions';
import { FreeformFaceActions } from '@ui/palette/FreeformFaceActions';
import { FreeformEdgeActions } from '@ui/palette/FreeformEdgeActions';
import { LinkActions } from '@ui/palette/LinkActions';
import { SweepActions, LoftActions } from '@ui/palette/SweepLoftActions';
import { ReferenceActions } from '@ui/palette/ReferenceActions';

type PaletteRenderers = {
  [K in PaletteTarget['kind']]: (palette: PaletteState, target: Extract<PaletteTarget, { kind: K }>) => ReactNode;
};

export const PALETTES: PaletteRenderers = {
  selection: () => <SelectionActions />,
  edge: (p) => <EdgeActions palette={p} />,
  openPath: (p) => <OpenPathActions palette={p} />,
  vertex: (_p, t) => <VertexActions point={t.point} />,
  group: (p) => <GroupActions palette={p} />,
  face: (p) => <FaceActions palette={p} />,
  filledRegion: (p) => <FilledRegionActions palette={p} />,
  wall: (p) => <WallActions palette={p} />,
  wallSegment: (p) => <WallSegmentActions palette={p} />,
  wallVertex: (p) => <WallVertexActions palette={p} />,
  terrain: (p) => <TerrainActions palette={p} />,
  boundaryPoint: (p) => <BoundaryPointActions palette={p} />,
  boundaryEdge: (p) => <BoundaryEdgeActions palette={p} />,
  contour: (p) => <ContourActions palette={p} />,
  contourVertex: (p) => <ContourVertexActions palette={p} />,
  spot: (p) => <SpotActions palette={p} />,
  region: (p) => <RegionActions palette={p} />,
  datum: (_p, t) => <DatumActions planeId={t.id} />,
  drawing: (p) => <DrawingActions palette={p} />,
  drawingEdge: (p) => <DrawingEdgeActions palette={p} />,
  drawingVertex: (p) => <DrawingVertexActions palette={p} />,
  sectionLine: (_p, t) => <SectionLineActions lineId={t.id} />,
  opening: (_p, t) => <OpeningActions openingId={t.id} />,
  stair: (_p, t) => <StairActions stairId={t.id} />,
  structural: (_p, t) => <StructuralActions structuralId={t.id} />,
  beamEnd: (_p, t) => <BeamEndActions beamId={t.id} end={t.end} />,
  room: (_p, t) => <RoomActions roomId={t.id} />,
  roof: (_p, t) => <RoofActions roofId={t.id} />,
  sweep: (_p, t) => <SweepActions sweepId={t.id} />,
  loft: (_p, t) => <LoftActions loftId={t.id} />,
  railing: (_p, t) => <RailingActions railingId={t.id} />,
  freeform: (_p, t) => <FreeformActions freeformId={t.id} />,
  plant: (_p, t) => <PlantActions plantId={t.id} />,
  lamp: (_p, t) => <LampActions lampId={t.id} />,
  plantingArea: (_p, t) => <PlantingAreaActions areaId={t.id} ring={t.ring} edge={t.edge} vertex={t.vertex} />,
  freeformFace: (_p, t) => <FreeformFaceActions freeformId={t.id} face={t.face} />,
  freeformEdge: (_p, t) => <FreeformEdgeActions freeformId={t.id} a={t.a} b={t.b} />,
  planRegion: (_p, t) => <PlanRegionActions regionId={t.id} edge={t.edge} vertex={t.vertex} />,
  link: (p) => <LinkActions palette={p} />,
  reference: (_p, t) => <ReferenceActions referenceId={t.id} ring={t.ring} edge={t.edge} vertex={t.vertex} />,
};

/** The palette body for an open palette. */
export const renderPalette = (palette: PaletteState): ReactNode => {
  const render = PALETTES[palette.target.kind] as (p: PaletteState, t: PaletteTarget) => ReactNode;
  return render(palette, palette.target);
};
