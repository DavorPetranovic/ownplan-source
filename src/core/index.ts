/**
 * Public surface of the geometry core. The rest of the app should import from
 * here (or `@core`) rather than reaching into internal modules.
 */

export * from './types';
export * from './model';
export * from './edgeSplit';
export * from './profiles';
export * from './structural';
export * from './structuralReshape';
export * from './railings';
export { insertRailingsDemo } from './railingsDemo';
export * from './rooms';
export { insertRoomsDemo, ROOMS_DEMO_FREE_POINT } from './roomsDemo';
export { insertWallTypesDemo } from './wallTypesDemo';
export * from './group';
export * from './slabs';
export * from './parts';
export { insertSlabDemo } from './slabDemo';
export { insertSectionQualityDemo } from './sectionQualityDemo';
export { insertPartsDemo } from './partsDemo';
export {
  transformSelection,
  reflectPoint,
  scaleTransformOp,
  arrayAdditionalOps,
  selectionWorldPoints,
  selectionBounds,
  selectionSegments,
  selectionTextAnchors,
  allSnapCandidates,
  activeSnapCandidates,
  emptySelectionRefs,
  isEmptySelection,
  type SelectionRefs,
  type SnapVisibility,
  type TransformOp,
} from './transformSelection';
export { UNIT_REF_KEYS, type UnitRefs } from './transformUnits';
export * from './selection';
export * from './clipboard';
export {
  snapPointWithAlignment,
  resolveSnap,
  type AlignGuide,
  type AlignSnap,
  type SnapConstraint,
  type SnapOptions,
  type SnapHit,
} from './align';
export * from './sampleModel';
export * from './pick';
export * from './pick3d';
export * from './renovation';
export * from './variables';
export * from './objectMembers';
export { pointInPolygon } from './geometry/pointInPolygon';
export {
  signedPolygonArea,
  polygonArea,
  polygonPerimeter,
  pathLength,
  polygonCentroid,
  formatArea,
  formatLength,
} from './geometry/polygon';
export {
  type ClipRegion,
  pointInRegion,
  clipSegmentToRegion,
  clipPolylineToRegion,
} from './geometry/clipPolygon';
export {
  type Ring,
  type PolyWithHoles,
  type MultiPoly,
  type BooleanResult,
  type BooleanFailure,
  regionArea,
  unionRegion,
  subtractRegion,
} from './geometry/regionBoolean';
export {
  CROSSING_TOL_MM,
  ringCrossesItself,
  editCrossesItself,
  ringsCross,
  regionCrossesItself,
} from './geometry/ringCrossing';
export {
  type RegionBooleanOp,
  type RegionBooleanOutcome,
  type RegionTarget,
  regionTargetNoun,
} from './region/types';
export { applyRegionBoolean } from './region/dispatch';
export { applyExtrusionBoolean } from './region/extrusionBoolean';
export { applyFilledRegionBoolean, writeFilledRegionPieces } from './region/filledRegionBoolean';
export { writeExtrusionPieces } from './region/extrusionBoolean';
export {
  combineRegions,
  combineRegionGeometry,
  combineRefusal,
  type RegionCombineOp,
  type RegionCombineKind,
  type RegionCombineResult,
} from './region/combineRegions';
export { offsetTargetPath, offsetForTarget, applyOffset, type OffsetTarget, type OffsetTargetKind } from './region/offsetElement';
export { offsetPath, pathSignedArea, type PlanPath } from './geometry/offsetPath';
export {
  refWorldFromLocal,
  refLocalFromWorld,
  rotatePlacementAround,
  rotationDegrees,
  drawsAsVector,
  underlayRings,
  referenceBytesKey,
  pdfFallbackImage,
  pdfPicturesImage,
} from './geometry/placement';
export * as vec2 from './geometry/vec2';
export { DistinctPoints } from './geometry/distinctPoints';
export { type Vec3, xy, lift } from './geometry/vec3';
export {
  type Transform,
  identity as identityTransform,
  applyTransform,
  invertTransform,
} from './geometry/transform';
export { lineFromPoints, lineIntersection } from './geometry/line';
export {
  type ArcGeometry,
  type ArcEdgeLike,
  MIN_SWEEP,
  ARC_TOL_MM,
  PAPER_ARC_TOL_MM,
  printArcTolerance,
  tessellateEdgePoints,
  isArc,
  arcFromChord,
  arcRadius,
  sweepForRadius,
  arcSagitta,
  sweepFromBulge,
  bulgeFromSweep,
  arcPointAt,
  arcTangentAt,
  arcMidpoint,
  arcLength,
  sweepThroughPoint,
  tangentArcSweep,
  polylineTrailingTangent,
  lineCircleIntersections,
  circleCircleIntersections,
  sweepOnCircle,
  arcClosestPoint,
  arcParamOfAngle,
  arcSegmentArea,
  arcBounds,
  tessellateArc,
} from './geometry/arc';
export { axisRectCorners, rotatedRectCorners } from './geometry/rect';
export { offsetEdge, rigidOffsetEdge, offsetVertexPoint, detectOffset, signedOffset, type Segment } from './geometry/offset';
export { filletArc, refilletArc, type FilletArc, type FilletFailure } from './geometry/fillet';
export {
  parseExpr,
  evalExpr,
  exprRefs,
  remapExprRefs,
  displayExpr,
  compileExpr,
  FUNCTIONS,
  type ExprNode,
} from './expr';
export {
  evaluateParameters,
  recomputeCalculatedParameters,
  wouldParameterCycle,
  parameterInUse,
} from './parameters';
export { healCornersForEdge } from './geometry/cornerHealing';
export {
  buildGrid,
  boundsOfSegment,
  boundsOfPoints,
  boundsIntersect,
  expandBounds,
  type Bounds,
  type Grid,
  type SpatialItem,
} from './spatial/grid';
export {
  hatchLines,
  hatchLinesForFace,
  customHatchLines,
  customHatchLinesForFace,
  hatchModelSpacing,
  isBuiltinHatch,
  blendHexColors,
  BUILTIN_HATCH_PATTERNS,
  type HatchPatternId,
  type HatchLine,
  type HatchFamily,
} from './appearance/hatch';
export * from './appearance/fillRegions';
export {
  resolveAppearance,
  resolveWallAppearance,
  resolveTerrainAppearance,
  resolveStairStroke,
  resolveMaterial,
  entityPenId,
  entityLineTypeId,
  type ResolvedAppearance,
  type ResolvedLine,
  type AttrDelta,
  type AppearanceView,
} from './appearance/resolve';
export {
  resolveLook,
  resolveOwnLook,
  lookOf,
  lookMaterial,
  LOOK_BASE,
  type ResolvedLook,
  type ResolvedTexture,
  type LookBase,
} from './appearance/look';
export * from './appearance/surface';
export * from './appearance/finish';
export { insertFinishDemo } from './appearance/finishDemo';
export * from './appearance/textureMaps';
export {
  dashPattern,
  isSolid,
  lineCap,
  paperDashArray,
  modelDash,
  modelDashPattern,
  dashSegmentsAlong,
  dashSegmentsAlongChain,
  DEFAULT_PLOT_SCALE,
  type DashLike,
} from './appearance/lineType';
export {
  PX_PER_MM_96DPI,
  modelMmToPaperMm,
  paperMmToModelMm,
  paperMmToPx,
  modelMmToPx,
  placeModelPointOnPaper,
  scaleLabel,
  type PaperRect,
} from './paper/scale';
export {
  anchorPoint,
  nearestAnchor,
  dimensionEndpoints,
  dimensionLineSegment,
  dimensionGeometry,
  type DimensionGeometry,
  DIMENSION_DEFAULT_OFFSET,
  dimensionValue, dimensionText,
  nearestArcEdge,
  extrusionAreaMm2,
  extrusionCentroid,
  tagText,
  resolveTextStyle,
  resolveDimStyle,
  resolveDimTextStyle,
} from './annotation/measure';
export { resolveAutotext, hasAutotext } from './annotation/autotext';
export * from './annotation/viewHost';
export * from './annotation/annoKit';
export { insertAnnoKitDemo } from './annotation/annoKitDemo';
export * from './annotation/levels';
export { insertLevelsDemo, LEVELS_DEMO_DATUM, levelsDemoSiteZ } from './annotation/levelsDemo';
export {
  projectExtrusionElevation,
  projectModelElevation,
  elevationSegmentsExtent,
  elevationDrawingExtent,
  elevationGroundLine,
  type ElevationExtent,
  type ProjectedSegment,
} from './view/project';
export {
  sectionDir,
  sectionNormal,
  defaultSectionSide,
  nextSectionName,
  distToSectionLine,
  nearestSectionLine,
} from './view/sectionLine';
export {
  type SectionPlane,
  type SectionCutResult,
  type CutRegion,
  type SectionBody,
  meshSectionCut,
  classifyCutLoops,
  clipMeshToSectionSlab,
  cropRing,
  cropSectionBody,
  cropSegment,
  cropPolyline,
  type SectionCrop,
  loopArea,
  planeH,
  planeW,
} from './geometry/meshSection';
export { beamUnderStairs, stairCovers, projectionUnderStairs, edgesUnderStairs, hatchesUnderStairs, type StairCover } from './view/stairCover';
export { sectionGlass, glassKey, type SectionGlass } from './view/seeThrough';
export { PLANT_REMOVED_DASH, type SectionPlantLines } from './view/sectionPlants';
export {
  type SectionCut,
  type SectionScene,
  type SectionDrawingContent,
  sectionPlaneOf,
  gatherSectionJobs,
  groundPocheRings,
  sectionBeyondHlrMeshes,
  sectionGlassDrawing,
  shownSectionPlants,
  type SectionGlassDrawing,
  buildSectionScene,
  assembleSectionDrawing,
  buildSectionDrawingContent,
  sectionCropOf,
  sectionGroundLine,
  cropSectionSegments,
  sectionSegmentsShown,
  groundCaptionPoint,
  ELEVATION_GROUND_INK,
  ELEVATION_GROUND_WEIGHT,
  NATURAL_GROUND_LABEL,
  type SectionGround,
  type StyledSegments,
  splitBeyondByStatus,
  sectionRenoStyles,
  sectionCutPaint,
  sectionCutPens,
  type SectionCutPaint,
} from './view/sectionScene';
export { noGroundReason, sectionBodiesShown } from './view/groundBodies';
export {
  type PlanBox,
  type ElevationFace,
  type ElevationMarkerGlyph,
  type NewMarkerOpts,
  ELEVATION_FACES,
  ELEVATION_MARKER_MM,
  buildingPlanBox,
  elevatedFaces,
  elevationFaceOf,
  elevationLineGeometry,
  freeMarkerName,
  addFourElevations,
  interiorElevationGeometry,
  nextInteriorElevationName,
  addInteriorElevation,
  isElevationView,
  migrateLegacyElevations,
  elevationMarkerGlyph,
  elevationMarkerOnLevel,
  retargetInteriorMarkers,
  sectionMarkerGlyph,
  SECTION_MARKER_MM,
  type SectionMarkerGlyph,
} from './view/elevations';
export { sectionOpeningLines } from './view/sectionOpeningLines';
export {
  type SectionHatch,
  sectionCutHatches,
  sectionHatchSpacing,
  SECTION_HATCH_INK,
  SECTION_HATCH_WEIGHT,
} from './view/sectionHatch';
export {
  type PlanViewRange,
  type PlanRangeArea,
  type PlanCutResult,
  rangeKey,
  overheadKey,
  clipMeshToSlab,
  overheadMeshes,
  cutAndBelowMeshes,
  overheadWireMeshes,
  wireEdgeSegments,
  flightMeshes,
  mergePlanSegments,
  stairPlanBreak,
  type StairPlanBreak,
  OVERHEAD_EPS,
  isElementOnStorey,
  PLAN_DEPTH_TOP,
  PLAN_DEPTH_K,
  PLAN_DEPTH_FLOOR,
  planDepthZ,
  occluderMesh,
  solidProfileEdgeIds,
  levelViewRange,
  planCutHeight,
  regionViewRange,
  planRegionsOf,
  planRangeAreas,
  meshZRange,
  meshPlanBounds,
  planCutMesh,
  cutOutlineMinusSpans,
  heightSegsMinusSpans,
  seamSpansAtCut,
  seamSpansBelowCut,
  wallSeamSpans,
  type SeamSpan,
  clipMeshToViewRange,
  isAboveCut,
  clipCutRegionsToArea,
  clipSegmentsToArea,
  chainsToSegments,
  bboxNeedsClip,
  areaReachesBbox,
} from './view/planCut';
export * from './view/planCutJobs';
export * from './view/planProjection';
export * from './view/planDisplay';
export * from './view/view3dDrawing';
export {
  elevationTiltSpec,
  ELEVATION_AXIS_DIR,
  type ElevationPlane,
} from './view/objectTilt';
export {
  buildElevationScene,
  elevationPickCandidates,
  snapElevationPoint,
  datumFromLine,
  datumExtents,
  datumViewOf,
  topDatumPickCandidates,
  snapDatumPoint,
  type DatumExtents,
  type DatumView,
  type DatumRect,
  elevationFrame,
  elevationWorldH,
  projectMemberElevation,
  type SketchPlane,
  type DatumLine,
  type MemberElevationBox,
  type ElevationScene,
} from './view/objectElevation';
export { modelPlanBounds, planFitBounds } from './view/extents';
export { sheetToSvg } from './export/svg';
export { sheetsToPdf, pdfPageOf, assemblePdf, type PdfPage, type PdfInfo } from './export/pdf';
export { pdfWinAnsi, unprintableChars, pdfTextString } from './export/pdfText';
export { exportIfc, exportIfcModel, ifcFileName, ifcLeftOutNotice, ifcGuid, type IfcExportOptions, type IfcExportResult } from './export/ifc';
export * from './export/planPrint';
export {
  viewToDxf,
  sheetToDxf,
  writeDxf,
  dxfFileName,
  dxfEncodeText,
  dxfAci,
  aciRgb,
  dxfLineweight,
  dxfSymbolName,
  clipPolyline,
  DXF_FALLBACK_LAYERS,
  type DxfContent,
  type ViewDxfOptions,
  type SheetDxfOptions,
} from './export/dxf';
export { viewDrawingPrims, type DrawingPrims } from './export/dxfPrims';
export { chainSegments } from './geometry/chains';
export * from './issue';
export {
  emitMasterSvg,
  emitMasterPdf,
  layoutAutotextTokens,
  sheetMaster,
  effectiveSheetSize,
  layoutResolver,
  type MasterRef,
} from './layout/masterContent';
export { planContentBounds, planPlacementOrigin } from './layout/contentBounds';
export {
  storedOrigin,
  drawingOrigin,
  drawingCenter,
  drawingTakesCrop,
  drawingFrameRect,
  frameEditOf,
  movedPictureRing,
  ringFrame,
  type FrameEdit,
} from './layout/drawingPlacement';
export { fitDrawing, fitItemDrawing, viewNaturalPaperSize, itemNaturalPaperSize, type DrawingFit } from './layout/drawingFit';
export {
  PICTURE_DPI,
  PICTURE_MAX_PX,
  PICTURE_MAX_BYTES,
  pictureViewOf,
  drawingPicture,
  pictureSize,
  pictureFit,
  pictureBytes,
  pictureStamp,
  pictureState,
  setDrawingPictures,
  clearDrawingPicture,
  type TakenPicture,
} from './doc/pictures';
export {
  DEFAULT_MASTER_MARGIN,
  clampMasterMargins,
  masterMargins,
  marginsUniform,
  uniformMarginLimit,
  masterPageRects,
  masterPageSnapEdges,
  masterPageMidpoints,
  type PageRect,
} from './layout/masterMargins';
export {
  dropRectAt,
  drawingNumber,
  viewportBoundaryModelRing,
  drawingPaperToModel,
  drawingModelToPaper,
  viewportBoundaryPaperRings,
  ringsPaperBounds,
  offsetBoundaryEdge,
  offsetBoundaryEdgeOutward,
  offsetBoundaryVertex,
  boundaryEdgeOutwardNormal,
  insertBoundaryVertex,
  removeBoundaryVertex,
  sheetPickCandidatesAt,
  isItemDrawing,
  itemLevelId,
  itemPrintView,
  itemContentBounds,
  itemDrawingPlacement,
  alignHostOf,
  releaseAligned,
  resolveDrawing,
  resolveDrawingView,
  drawingItemIdOf,
  modelViewOf,
  drawingScaleOf,
  drawingTitle,
  drawingTitleLine,
  titleLineIndex,
  drawingStack,
  freeDrawingRect,
  TITLE_LINE_STEP,
  type UnderlayPrint,
  type ItemDrawingSource,
  type ImageUnderlayPrint,
  type PdfImageData,
  type ItemDrawings,
  type DrawingPlacement,
  type ResolvedDrawing,
  type SheetRenderOptions,
} from './layout/drawings';
export {
  BUILT_IN_TEXT_FIELDS,
  PROJECT_FIELD_ALIASES,
  isBuiltInToken,
  tokensIn,
  templateFieldTokens,
  formatIssueDate,
  sheetTextTokens,
  sheetTextResolver,
  type IssueTextContext,
  type BuiltInTextField,
  type DrawingTextContext,
} from './layout/sheetText';
export { drawingSvgChunks, paperMarksSvg } from './export/svg';
export { preparePdfImage, pdfImageDataSync, imagePaperFrame, imageVisibleRings, imageReferencePrint, planImagePrints } from './export/imagePrint';
export * from './layout/drawingMarks';
export * from './layout/drawingRefs';
export { insertSheetPrintDemo, SHEET_DEMO_PLAN_SHEET, SHEET_DEMO_SECTION_SHEET } from './layout/sheetPrintDemo';
export * from './doc/trueNorth';
export {
  createOpening,
  validateOpening,
  isOpeningDrawable,
  openingHeightsProblem,
  openingsOfWall,
  openingsOnSegment,
  openingSpanPoints,
  openingQuad,
  openingJambSegments,
  subtractOpeningsFromStrokes,
  pruneOpenings,
  reprojectOpenings,
  wallSegmentLength,
  type OpeningSpec,
  openingPlacementAt,
  doorHandingAt,
  doorSwingSymbol,
  doorSwings,
  doorStyleOf,
  openingPlanSymbol,
  type DoorSwing,
  type OpeningPlanSymbol,
  type OpeningPlacement,
} from './wall/openings';
export * from './openingObjects';
export * from './objectTypes';
export {
  gfaScheduleRows,
  totalGfaM2,
  siteAreaM2,
  footprintM2,
  siteCoveragePct,
  landscapedAreaM2,
  daScheduleRows,
  areaByClassM2,
  extrusionAreaClass,
  gfaByBuildingM2,
  UNASSIGNED_BUILDING,
  maxBuiltRLMm,
  type ScheduleRow,
} from './schedule/area';
export {
  SURFACE_CLASS_LABELS,
  LANDSCAPED_CLASSES,
  IMPERVIOUS_CLASSES,
  siteTerrain,
  extrusionFootprint,
  extrusionSiteClass,
  regionSiteClass,
  siteSurfaceAreas,
  roofCatchment,
  cutFillMm3,
  cutFillRows,
  type SiteSurfaceAreas,
  type RoofCatchment,
  type RoofCatchmentRow,
  type CutFillRow,
} from './schedule/surfaces';
export {
  siteScheduleTable,
  SITE_TABLE_TITLES,
  type SiteTable,
  type TableColumn,
  type ScheduleTableData,
} from './schedule/tables';
export { insertSurfacesDemo, SURFACES_DEMO_SITE } from './schedule/demo';
export {
  DOC_TABLES,
  DOC_COLUMNS,
  DEFAULT_DOC_COLUMNS,
  DOC_TABLE_TITLES,
  isDocTable,
  scheduleColumnKeys,
  toggleScheduleColumn,
  scheduleTrueNorth,
  compassPoint,
  openingFacing,
  patchOpeningSpec,
  type OpeningSpecPatch,
  openingDocRows,
  docScheduleTable,
  scheduleAnnoTable,
  type DocTable,
  type DocColumn,
  type OpeningDocRow,
} from './schedule/docTables';
export {
  SCHEDULE_TABLE_LABELS,
  SCHEDULE_PRINT,
  isScheduleTable,
  scheduleTableData,
  projectScheduleData,
  scheduleTablePaperSize,
  schedulesOf,
  scheduleDrawingRect,
  scheduleDrawingSize,
  SCHEDULE_REPORT_LABELS,
} from './schedule/project';
export {
  SCHEDULE_FIELDS,
  SCHEDULE_SOURCE_LABELS,
  SCHEDULE_OP_LABELS,
  scheduleField,
  fieldsForSources,
  opsForField,
  opTakesValue,
  isConditionGroup,
  meetsCondition,
  meetsConditions,
  scheduleRows,
  definitionTableData,
  definitionColumns,
  fieldValueChoices,
  defaultColumns,
  newScheduleDefinition,
  cleanScheduleDefinition,
  SCHEDULE_ELEMENT_LABELS,
  SCHEDULE_MODEL_SOURCES,
  SCHEDULE_RECORD_SOURCES,
  SCHEDULE_SOURCE_SHORT_LABELS,
  SCHEDULE_SOURCE_NOUNS,
  fieldPickLabel,
  fieldForSources,
  scheduleSourceCounts,
  openingKindCounts,
  parseScheduleNumber,
  defaultItemize,
  kindDefaults,
  type ScheduleField,
} from './schedule/builder';
export { definitionForTable } from './schedule/fixedTables';
export { retargetDefinition } from './schedule/retarget';
export { SCHEDULE_PRESETS, schedulePresetCounts, type SchedulePreset } from './schedule/presets';
export { effectiveOpeningSpec, openingMarks } from './schedule/openingMarks';
export { insertSchedulesDemo } from './schedule/docDemo';
export { insertSweepOffsetDemo } from './sweepOffsetDemo';
export { insertWallHeightsDemo } from './wall/heightsDemo';
export { buildStairMesh, stairRiseMm } from './mesh/stair';
export { projectWallElevation, projectOpeningsElevation, projectOpeningBodiesElevation, projectOpeningLinesElevation, ELEVATION_OPENING_DASH, ELEVATION_OPENING_WEIGHT, type ElevationOpeningLines } from './view/project';
export { groundProfileElevation, groundProfileAtElevation, terrainElevationAt, terrainElevationSampler, maxHeightAboveGroundMm, naturalGroundSampler, finishedGroundSampler, hasFinishedGround, hasNaturalGround, isFinishedGround } from './view/ground';
export {
  sectionEnvelopeOverlay,
  breachRegions,
  sampleGroundAlong,
  metresLabel,
  HEIGHT_PLANE_INK,
  HEIGHT_PLANE_WEIGHT,
  HEIGHT_PLANE_DASH,
  BREACH_FILL,
  BREACH_WEIGHT,
  FINISHED_GROUND_INK,
  FINISHED_GROUND_WEIGHT,
  FINISHED_GROUND_LABEL,
  OVERLAY_TEXT_HEIGHT,
  type SectionEnvelope,
  type SectionOverlayLine,
  type SectionOverlayText,
  type SectionOverlayFill,
} from './view/sectionEnvelope';
export {
  setbackLines,
  setbackLabel,
  envelopeBreaches,
  siteMaxHeight,
  normalizeSiteEnvelope,
  normalizeTerrainEnvelope,
  envelopeAfterVertexInsert,
  envelopeAfterVertexDelete,
  envelopeAfterBoundaryRewrite,
  buildingFaceDistance,
  setEdgeSetback,
  setSiteMaxHeight,
  SETBACK_INK,
  SETBACK_WEIGHT,
  SETBACK_DASH,
  SETBACK_TEXT_HEIGHT,
  SETBACK_ROLES,
  type SetbackLine,
  type EnvelopeBreach,
} from './site/envelope';
export { insertEnvelopeDemo, ENVELOPE_DEMO_LOT, ENVELOPE_DEMO_MAX_HEIGHT, envelopeDemoGround } from './site/envelopeDemo';
export {
  createStair,
  stairPlanGeometry,
  stairRunLength,
  stairsOf,
  stairRotationAt,
  stairSnapSegments,
  stairAnchorPoint,
  stairLocalPoint,
  stairPositionTurnedTo,
  DEFAULT_STAIR,
  type StairSpec,
  type StairPlanGeometry,
} from './stair';
// Stair builder registry (v78): a stair stores its seed (builder + params);
// `resolveStair` derives everything drawn. `StairPlanBreak` is exported above.
export {
  resolveStair,
  resolveStairIn,
  stairSite,
  stairTopLevel,
  readStairSeed,
  setStairParams,
  setStairBuilder,
  carryStairSeed,
  patchStairSeed,
  newStairSeed,
  fitStairsToSites,
  basicAutoRisers,
  BASIC_MAX_RISER,
  BASIC_MIN_RISER,
  BASIC_TARGET_STEP,
  type StairHeightFields,
  stairBuilder,
  stairBuilders,
  DEFAULT_STAIR_BUILDER,
  basicStairBuilder,
  basicStairLimits,
  basicStairEndLimits,
  basicStairProfile,
  BASIC_BOTTOM_TYPES,
  BASIC_TOP_TYPES,
  BASIC_CONNECTION_LABELS,
  stairWithDraft,
  stairEditor,
  basicStairEditor,
  type StairEditor,
  type StairEditScene,
  type StairEditDim,
  type StairEditHandle,
  type StairEditView,
  type StairEditBox,
  type StairEditEnd,
  type StairSeed,
  type ResolvedStair,
  type StairBuilder,
  type StairLocal,
  type StairLocalMesh,
  type StairPart,
  type StairPartMesh,
  type StairPlan,
  type StairSite,
  type StairMetrics,
  type StairDiagnostic,
  type StairSeedRead,
  type StairPatch,
  type BasicStairParams,
  type BasicStairLimits,
  type BasicStairEndLimits,
  type BasicBottomType,
  type BasicTopType,
  type BasicProfile,
  halfStairBuilder,
  quarterStairBuilder,
  stringerCountText,
  stringerRiserLimits,
  stringerStairBuilder,
  stringerStairEditor,
  stringerStairFlight,
  stringerStairLimits,
  stringerStairProfile,
  stairRiserHeights,
  cleanStairMaterials,
  stairPartsOf,
  STAIR_PART_LABELS,
  STAIR_PARTS,
  STRINGER_COUNTS,
  STRINGER_STAIR_DEFAULTS,
  type StringerProfile,
  type StringerRiserLimits,
  type StringerStairLimits,
  type StringerStairParams,
  turnLayoutOf,
  turnStairInfo,
  turnStairSplit,
  winderMeasureOffsets,
  HALF_STAIR_DEFAULTS,
  QUARTER_STAIR_DEFAULTS,
  QUARTER_TURN_TYPES,
  TURN_DIRECTIONS,
  WINDERS_MAX,
  WINDERS_MIN,
  WINDER_2RG_MAX,
  WINDER_2RG_MIN,
  WINDER_GOING_MAX,
  WINDER_GOING_MIN,
  halfStairEditor,
  quarterStairEditor,
  type HalfStairParams,
  type QuarterStairParams,
  type QuarterTurnType,
  type TurnDirection,
  type TurnStairInfo,
  type TurnStairParams,
} from './stairs';
// Stair styles: the plan look of a stair as a shared resource, and the pure
// plan symbol every plan surface draws (plan, style preview, print). The style
// types themselves (`StairStyle`, `StairLine`, ...) come from './types' above.
export { stairArrivalLevelId, stairHomeLevel } from './stairs/resolve';
// Roofs, stage 1: the schema-free solver (footprint + pitch + gables -> planes,
// lines, prism parts).
export {
  solveRoof,
  ROOF_SOLVER_ID,
  ROOF_SOLVER_IDS,
  solveRoofSkeleton,
  ROOF_SKELETON_SOLVER_ID,
  roofEdgesWithPitch,
  resolveRoof,
  roofHomeLevel,
  roofPlateZ,
  roofPitch,
  roofPartMeshes,
  createRoof,
  patchRoof,
  DEFAULT_ROOF_PITCH,
  DEFAULT_ROOF_OVERHANG,
  DEFAULT_ROOF_THICKNESS,
  insertRoofDemo,
  insertRoofSkeletonDemo,
  ROOF_DEMO_FOOTPRINT,
  ROOF_DEMO_GABLE_EDGE,
  ROOF_DEMO_WALL_HEIGHT,
  ROOF_ORTHO_ANGLE,
  roofRectFootprint,
  isRoofDiagonal,
  roofOrthoPoint,
  closeRoofOutline,
  roofPlanRing,
  roofsOnLevel,
  roofHit,
  roofMovedBy,
  nearestRoofEdge,
  roofEdgesWithGableToggled,
  roofUnsolvedLine,
  roofOverheadOutlines,
  roofsForRoofPlan,
  roofPlanSymbol,
  roofPlanSymbols,
  roofPlanWallStrokes,
  roofPlanPrint,
  roofDownpipesOnPlan,
  roofPartsSegments,
  isRoofPlanView,
  fallArrow,
  faceAnchor,
  pitchLabel,
  ROOF_PRINT_WEIGHTS,
  ROOF_PRINT_DASH,
  FALL_ARROW_PAPER,
  ROOF_PITCH_TEXT_PAPER,
  ROOF_RL_TEXT_PAPER,
  roofEaveRuns,
  roofGutterLength,
  placeDownpipes,
  roofDownpipeCatchment,
  gutterSection,
  gutterDepth,
  gutterTopAt,
  roofAccessoryParts,
  roofElementMeshes,
  roofPartsPlan,
  circleRing,
  DEFAULT_FASCIA,
  DEFAULT_GUTTER,
  DEFAULT_GUTTER_FALL,
  DEFAULT_SOFFIT,
  DEFAULT_DOWNPIPE_DIAMETER,
  GUTTER_PROFILES,
  GUTTER_DROP,
  ROOF_TRIM_COLOR,
  ROOF_SOFFIT_COLOR,
  cutRoofOpenings,
  facePlane,
  faceAtPoint,
  placeRoofOpeningMesh,
  roofOpeningTypeParts,
  roofOpeningTypeIds,
  roofOpeningLocalParts,
  cleanRoofParts,
  cleanRoofOpening,
} from './roofs';
export type { RoofEaveRun, RoofEaveChain, PlacedDownpipe, RoofDownpipeCatchment, RoofAccessoryPart, RoofPartsModel, RoofPartsPlan, PlacedRoofOpening, RoofOpeningFrame } from './roofs';
export type { RoofPlanOutline, RoofPlanFilter, RoofPlanLine, RoofFallArrow, RoofPlanText, RoofPlanSymbol, RoofPlanDownpipe } from './roofs';
export type { ResolvedRoof, SolvedRoofElement, UnsolvedRoof, RoofSpec, RoofPatch } from './roofs';
export type { RoofSolveInput, RoofReason, RoofLineKind, RoofLine, RoofFace, RoofPart, SolvedRoof } from './roofs';
export {
  defaultStairStyle,
  FALLBACK_STAIR_STYLE,
  STAIR_HEAD_SIZE_MIN,
  STAIR_HEAD_SIZE_MAX,
  normalizeStairStyle,
  resolveStairStyle,
  stairStoreyRole,
  forEachStairStyleLine,
  stairSideLines,
  type StairSideLines,
} from './stairs/style';
export {
  stairPlanSymbol,
  stairBreakSegments,
  splitSegmentsByRing,
  STAIR_HEAD_WIDTH_SHARE,
  type StairSymbol,
  type StairSymbolFill,
  type StairSymbolOptions,
  type StairSymbolRole,
  type StairSymbolStroke,
} from './stairs/planSymbol';
export { stairBreakCutZ } from './view/stairPlan';
// Stair editor context: the model around a stair cut along its centre line
// (the grey ghost in the editor's section) and the snap of a handle to it.
export { stairGhostWithin, stairSectionGhost, type StairGhost, type StairGhostBox } from './view/stairContext';
export { snapStairHandle, type StairGhostSnap } from './view/stairGhostSnap';
export {
  solarPosition,
  solarNoonHour,
  equinoxTimes,
  type SolarInput,
  type SolarPosition,
  type GeoDate,
} from './solar/position';
export {
  sunPlanDirection,
  shadowCasters,
  shadowGroundZ,
  shadowGroundLevel,
  clearShadowCache,
  projectMeshShadow,
  unionShadowPieces,
  castShadow,
  groundShadows,
  sunAt,
  shadowsAt,
  MIN_SHADOW_ALTITUDE,
  type SunDir,
  type ShadowCaster,
  type ShadowOptions,
  type GroundShadows,
} from './solar/shadow';
export * from './solar/site';
export * from './solar/light3d';
export * from './solar/daylight';
export * from './doc/trueNorth';
export {
  shadowPlanPrint,
  shadowLayer,
  viewShadows,
  viewShadowOptions,
  SHADOW_BASE_FILL,
  SHADOW_BASE_INK,
  SHADOW_ADDED_FILL,
  SHADOW_ADDED_INK,
  SHADOW_HATCH_SPACING,
  SHADOW_HATCH_WEIGHT,
} from './export/shadowPrint';
export { resolveModel, linkViolations, wouldCreateCycle, linkAffectedEdges, type LinkViolation } from './solver/resolve';
export { glueViolations, glueError, type GlueViolation } from './solver/glueViolations';
export {
  resolveGlue,
  createGlue,
  gluesReferencingEdge,
  gluesReferencingWall,
} from './solver/glue';
export {
  anchorKey,
  anchorLine,
  anchorMidpoint,
  anchorPos,
  anchorIsPoint,
  anchorChanged,
  writeAnchorLine,
  writeAnchorPoint,
  nearestWallSegmentIndex,
} from './anchor';
export {
  pushPullEdge,
  pushPullWallSegment,
  pushPullTerrainBoundary,
  closeProfileGaps,
  type JogConnector,
  type PushPullResult,
} from './solver/pushpull';
export { resolveHeight, resolveTiltAngle } from './mesh/height';
export {
  MATERIAL_TEXTURE_MAX_PX,
  MATERIAL_DATA_MAP_MAX_PX,
  DEFAULT_TEXTURE_WIDTH_MM,
  textureContentRev,
  defaultTextureSize,
  addTextureAsset,
  materialTextureAsset,
  materialMapAsset,
  materialAssets,
  pruneTextureAssets,
  setMaterialTexture,
  setMaterialMap,
  updateMaterialTexture,
  removeMaterial,
  adoptMaterialTextures,
  normalizeTextures,
  type TextureSource,
} from './textures';
export { buildExtrusionMesh, buildExtrusionMeshFrom, extrusionMeshInputs, type ExtrusionMeshInputs, buildSlabLayerMeshes, mergeMeshes, extrudeOutline, extrudeTaperedOutline, extrusionMeshes, tiltMeshInPlace, rotateAboutHinge, type MeshData, type SlabLayerMesh } from './mesh/extrude';
export { revolveOutline, revolveUprightOutline, buildRevolveMesh, revolveMeshes, revolveSectionMeshes, revolveFootprint, resolveRevolveSweep } from './mesh/revolve';
export { sweepOutline, railPolyline, railNormals, buildSweepMesh, sweepMeshes } from './mesh/sweep';
export { sweepFootprint, loftFootprint } from './mesh/sweepFootprint';
export { freeformRecordMesh, freeformMeshes, freeformFootprint, freeformPlanTriangles, freeformPlanHit, type FreeformMeshData } from './mesh/freeform';
export * from './freeform';
export * from './planting';
export * from './lamp';
export { loftOutline, resampleRing, buildLoftMesh, loftMeshes } from './mesh/loft';
export { encodeMesh, decodeMesh, decodeUvs, decodePartUvs, encodeBinary, decodeBinary, weldMeshes, importedContentRev, seeThroughKey, seeThroughMaterials, clothFromNames, importedDef, importedParts, importedBaseMesh, importedOrientedMesh, importedOrientedParts, importedPartTexture, importedPartAlpha, importedOutlineMesh, embeddedPngHasAlpha, encodeImportedPart, partLook, isTranslucentPart, importedPartColor, importedFootprint, pruneImportedModelDefs, importedProjectionMesh, isHeavyProjectionMesh, setProjectionSimplifier, projectionSimplifierReady, onProjectionSimplifier, PROJECTION_MAX_TRIS, type MeshSimplifier, type DecodedPart, type OrientedPart } from './mesh/imported';
export {
  setBooleanEngine,
  isBooleanEngineReady,
  onBooleanEngineReady,
} from './boolean/engine';
export { booleanTargetIds, solidCutBody, terrainCutMesh2d } from './boolean/display2d';
export {
  booleanMeshes,
  booleanMesh,
  booleanStatus,
  terrainCapZ,
  terrainBooleanResult,
  retrySnapGrid,
  snapMesh as snapBooleanMesh,
  solidOperandMesh,
  booleanCombineCount,
  clearBooleanCache,
  type BooleanStatus,
  type BooleanFailReason,
} from './boolean/evaluate';
export { closeTinToZ } from './boolean/sweep';
// Block system (design section 2), by name: every name of ./blocks except its adapter `Layer`
// ('core' | 'render'), which would clash with the model's `Layer` from ./types (TS2308 under
// `export *`); import that one from './blocks/port'.
export {
  coreSlots,
  polygonBoolean2D,
  polyBool,
  POLYGON_BOOLEAN_2D_PORT,
  BOOL_OPS,
  factoryOf,
  ok,
  fail,
  guard,
  createSyncSlot,
  createInstalledSlot,
  type BoolOp,
  type PolygonBoolean2D,
  type PolygonBoolean2DCaps,
  polygonTriangulation2D,
  triangulateFlat,
  POLYGON_TRIANGULATION_2D_PORT,
  type PolygonTriangulation2D,
  type Triangulation2DCaps,
  terrainTinCdt,
  triangulateCdt,
  TERRAIN_TIN_CDT_PORT,
  EXTERIOR_MODES,
  type Cdt2DCaps,
  type Cdt2DInput,
  type Cdt2DOutput,
  type CdtReason,
  type ConstrainedDelaunay2D,
  meshBoolean3D,
  manifoldMeshBoolean,
  manifoldFactory,
  MANIFOLD_VERSION,
  MESH_BOOLEAN_3D_PORT,
  type ManifoldModule,
  type MeshBoolean3D,
  type MeshBoolean3DCaps,
  type MeshBoolean3DFactory,
  type MeshBooleanReason,
  type MeshCombineInput,
  type MeshCombineOutput,
  roofSkeleton2D,
  straightSkeleton,
  ROOF_SKELETON_2D_PORT,
  type RoofSkeleton2D,
  type SkeletonCaps,
  type SkeletonFace,
  type SkeletonInput,
  type SkeletonOutput,
  type SkeletonReason,
  type Ok,
  type Fail,
  type Result,
  type CommonReason,
  type Loading,
  type AdapterMeta,
  type AnyAdapter,
  type AdapterEnv,
  type Factory,
  type SyncSlot,
  type InstalledSlot,
} from './blocks';
export { offsetPolyline, wallOffsets, wallOutline, wallBaselinePolyline } from './wall/outline';
export {
  WALL_SKIN_FUNCTIONS,
  WALL_SKIN_FUNCTION_LABELS,
  WALL_SKIN_FUNCTION_COLORS,
  WALL_SKIN_MAX_SCALE,
  WALL_TYPE_PRESETS,
  WALL_TYPE_SCHEDULE_COLUMNS,
  WALL_TYPE_SCHEDULE_WIDTH,
  showsWallSkins,
  wallTypeThickness,
  wallTypeOf,
  wallTypesOf,
  wallSkinColor,
  normalizeWallType,
  normalizeWallTypes,
  wallTypeProblem,
  patchedWallType,
  nextWallTypeMark,
  wallTypeFromPreset,
  wallTypeUsage,
  wallTypeSkinsText,
  wallTypeScheduleRows,
  orderedWallSkins,
  movedSkin,
  removedSkin,
  toggledCore,
  type WallTypePreset,
  type WallTypeScheduleRow,
} from './wall/wallTypes';
export {
  wallSkinGeometry,
  wallSkinPlanLines,
  planCutWallSkins,
  sectionWallSkins,
  sectionSkinPaint,
  clipSegmentsToPolys,
  SKIN_LINE_WEIGHT,
  SKIN_CORE_LINE_WEIGHT,
  type WallSkinBand,
  type WallSkinGeometry,
  type SkinPaint,
  type SectionSkins,
} from './wall/skins';
export {
  resolveWallBands,
  resolvedWallRing,
  resolvedWallPolys,
  resolveWallLayers,
  pointInPolys,
  spanGaps,
  subtractSpans,
  NODE_TOL as WALL_NODE_TOL,
  type ResolvedBand,
  type WallLayer,
} from './wall/junctions';
export {
  enclosedRegionAt,
  storeyWallUnion,
  storeyWalls,
  roomWallPhase,
  type RoomWallPhase,
  ENCLOSURE_REASON_TEXT,
  type EnclosureReason,
  type EnclosureResult,
} from './wall/enclosure';
export {
  splitWallRuns,
  splitMultiRunWalls,
  isMultiRunWall,
  runWallId,
  wallNodeEnds,
  wallNodeDragSet,
  wallNodeScope,
  moveWallNode,
  setWallNode,
  connectedWallIds,
  splitWallAt,
  openingAcrossSplit,
  deleteWallNode,
  wallNodeMergeBend,
  type WallRunSplit,
  type WallEndRef,
} from './wall/segments';
export { buildWallMesh, buildWallMeshFrom, wallMeshInputs, wallMeshes, type WallMeshInputs } from './wall/mesh';
export {
  wallRoofTop,
  wallTrimActive,
  wallsUnderRoof,
  wallsTrimmedTo,
  trimWallsToRoof,
  releaseWallsFromRoof,
  pruneWallRoofLinks,
  evalTopPlane,
  type WallRoofTop,
  type TopPlane,
} from './wall/roofTop';
export {
  wallSeams3d,
  dropSeamEdges3d,
  wallOpeningGaps3d,
  type WallSeam3d,
  type OpeningGap3d,
} from './wall/seamEdges3d';
export { wallSnapCandidates } from './wall/snap';
export { wallLoopAt, wallLoopInUnion, wallLoopOuterBoundary, wallUnionOnLevel, cleanRing, type WallLoop } from './wall/loop';
export { terrainSnapCandidates } from './terrain/snap';
export {
  terrainMesh,
  terrainMeshes,
  terrainSurfaces,
  sampleTerrainElevation, terrainSampler,
  terrainBaseMesh,
  terrainBaseTriangles,
  clipTrianglesToRegions,
  tinGrid,
  clearTerrainTinCache,
  type TerrainSurface,
  type TerrainTin,
  type TinGrid,
} from './terrain/triangulate';
export {
  terrainCutSurfaces,
  classifyCutTriangle,
  GROUND_POCHE,
  type TerrainCutSurface,
  type TerrainCutClass,
} from './terrain/cutSurfaces';
export { openEdgeLoops, terrainPreflight, meshIsClosed, TERRAIN_FAR_LIMIT, type TerrainPreflightReason, type OpenEdgeLoops } from './terrain/solid';
export { fnv1a, meshKey, terrainKey, type Fnv } from './hash';
export {
  resolveViewSettings,
  projectOpeningLines,
  viewScaleOf,
  ownViewSettings,
  layerPresetStates,
  effectiveHiddenLayers,
  folderOf,
  folderChain,
  inheritedPresetOf,
  exceptionOf,
  hiddenLayerMap,
  lockedLayerIds,
  clearViewSettingRefs,
  clearTraceRefs,
  sweepDanglingTraces,
  selectionBlockedLayers,
  workingBlockedLayers,
  type ResolvedViewSettings,
} from './doc/viewSettings';
export {
  sheetsInBookOrder,
  sheetNumberOf,
  drawingNumberOf,
  nextSheetNumber,
  nextDrawingNumber,
  stampDocNumbers,
} from './doc/numbering';
export {
  viewSourceOf,
  viewIdsOfSource,
  cascadeOf,
  removeViews,
  removeViewsOfSource,
  type ViewSource,
  type ViewCascade,
} from './doc/cascade';
export {
  hostSpaceIdOf,
  isHostActiveOf,
  hostModelOf,
  itemKindOfSpace,
  itemHas3D,
  projectItemsOf,
  openItemOf,
  ITEM_KIND_LABELS,
  type ProjectItemKind,
  type ProjectItem,
  type ProjectItems,
  type LensState,
} from './doc/items';
export {
  viewOf,
  isDrawingView,
  viewsOfDrawing,
  viewContentModelOf,
  viewResolveModel,
  viewResolveModelOf,
  migrateDrawingViews,
  viewListOf,
  type PartialLens,
} from './doc/drawingViews';
export * as docOps from './doc/ops';
export * as scheduleOps from './schedule/ops';
export {
  childFolders,
  folderDescendants,
  viewsGovernedByFolder,
  folderPresetPreview,
  sheetsWithNumber,
  folderPath,
} from './doc/ops';
export {
  workingSettings,
  workingFromView,
  effectiveLayerPresetId,
  viewDrift,
  writeWorkingToView,
  layersWord,
  worksWord,
  style3dWord,
  sameTrace,
  traceWord,
  DRIFT_LABELS,
  type WorkingSettings,
  type WorkingSource,
  type DriftField,
  type DriftItem,
  type UpdateViewHow,
} from './doc/drift';
export {
  serializeModel,
  deserializeModel,
  serializeProject,
  deserializeProject,
  deserializeSaveFile,
  deserializeSaveObject,
  projectSaveRoot,
  PROJECT_FORMAT,
  type LoadedProject,
} from './persistence/serialize';
export { sectionAnnotationPrintSet, sectionGridsPrint, annotationPrintSet, withAnnotationBounds, scheduleTitle, scheduleTableOf, dimensionPrintSet, textNotePrintSet, type AnnoPrintSet } from './export/annoPrint';
export * from './view/annoStack';
export * from './annotation/textBackground';
export * from './text/fonts';
export * from './text/richText';
export * from './text/textBox';
export * from './site/siteMarks';
export * from './site/demo';
// Incremental scale stage 8: the 2D derived runtime (per-element caches fed by dirty ids, DEV shadow).
export { extrusionPlanRegion, extrusionPlanRegions } from './derived/planRegion';
export { extrusionAreaCached, extrusionAreas } from './derived/extrusionArea';
export { annotationModelGate, annotationViewChanged, isGatedAnnotation, annoGateStats, annoGatePairStats } from './derived/annoGate';
export { DerivedTable, derivedConfig, type DerivedSpec, type DerivedStats } from './derived/derivedTable';
export { runDerivedShadow, runAllDerivedShadows, shadowStats, shadowNames } from './derived/shadow';
export { pruneDerived, pruneNames } from './derived/cacheCare';
import './derived/consumers2d';
