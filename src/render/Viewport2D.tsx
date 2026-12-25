/**
 * 2D plan workspace. Uses an orthographic camera looking straight down the
 * -Z axis so the XY modelling plane reads as a flat top-down plan. Pan + zoom
 * are provided by OrbitControls with rotation disabled.
 */

import { Suspense, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { TileAlive } from './TileAlive';
import { MapControls, Stats } from '@react-three/drei';
import { PLAN_CONTROLS } from './cameraBridge';
import * as THREE from 'three';
import { Grid2D } from './scene2d/Grid2D';
import { RevolveAxis2D } from './scene2d/RevolveAxis2D';
import { MasterPage2D } from './scene2d/MasterPage2D';
import { References2D } from './scene2d/References2D';
import { TraceReference2D } from './scene2d/TraceReference2D';
import { Faces2D } from './scene2d/Faces2D';
import { Revolves2D } from './scene2d/Revolves2D';
import { ImportedModels2D } from './scene2d/ImportedModels2D';
import { SweepsLofts2D } from './scene2d/SweepsLofts2D';
import { Freeforms2D } from './scene2d/Freeforms2D';
import { Projections2D } from './scene2d/Projections2D';
import { PlanCut2D, usePlanCutOn } from './scene2d/PlanCut2D';
import { Walls2D } from './scene2d/Walls2D';
import { FreeOpenings2D } from './scene2d/FreeOpenings2D';
import { Stairs2D } from './scene2d/Stairs2D';
import { Roofs2D, FloorPlanOnly } from './scene2d/Roofs2D';
import { Structural2D } from './scene2d/Structural2D';
import { Parts2D } from './scene2d/Parts2D';
import { Railings2D } from './scene2d/Railings2D';
import { Rooms2D } from './scene2d/Rooms2D';
import { RoomToolOverlay } from './scene2d/RoomToolOverlay';
import { Hatch2D } from './scene2d/Hatch2D';
import { Fills2D } from './scene2d/Fills2D';
import { Shadow2D } from './scene2d/Shadow2D';
import { Terrain2D } from './scene2d/Terrain2D';
import { FilledRegions2D } from './scene2d/FilledRegions2D';
import { Edges2D } from './scene2d/Edges2D';
import { Groups2D } from './scene2d/Groups2D';
import { PlanSymbols2D } from './scene2d/PlanSymbols2D';
import { Planting2D } from './scene2d/Planting2D';
import { Lamps2D } from './scene2d/Lamps2D';
import { PlantingAreas2D } from './scene2d/PlantingAreas2D';
import { PlantToolOverlay } from './scene2d/PlantToolOverlay';
import { LampToolOverlay } from './scene2d/LampToolOverlay';
import { Vertices2D } from './scene2d/Vertices2D';
import { LinkMarkers2D } from './scene2d/LinkMarkers2D';
import { Annotations2D } from './scene2d/Annotations2D';
import { SectionLines2D } from './scene2d/SectionLines2D';
import { SectionOverlay } from './scene2d/SectionOverlay';
import { SectionView2D, useActiveSectionLine } from './scene2d/SectionView2D';
import { ObjectElevation2D } from './scene2d/ObjectElevation2D';
import { DatumToolOverlay, ObjectDatumsTop2D } from './scene2d/DatumToolOverlay';
import { DimensionOverlay } from './scene2d/DimensionOverlay';
import { AlignDimOverlay } from './scene2d/AlignDimOverlay';
import { TextOverlay } from './scene2d/TextOverlay';
import { SectionAnnoToolOverlay } from './scene2d/SectionAnnoToolOverlay';
import { AnnoKitOverlay } from './scene2d/KitAnnotations2D';
import { SpotLevelOverlay } from './scene2d/SpotLevelOverlay';
import { tileViewpoint } from '@state/slices/tiles';
import { MarqueeOverlay } from './scene2d/MarqueeOverlay';
import { PickOverlay } from './scene2d/PickOverlay';
import { MoveOverlay } from './scene2d/MoveOverlay';
import { RotateOverlay } from './scene2d/RotateOverlay';
import { MirrorOverlay } from './scene2d/MirrorOverlay';
import { ObjectTiltOverlay } from './scene2d/ObjectTiltOverlay';
import { CopyArrayOverlay } from './scene2d/CopyArrayOverlay';
import { OffsetOverlay } from './scene2d/OffsetOverlay';
import { SplitOverlay } from './scene2d/SplitOverlay';
import { PushPullOverlay } from './scene2d/PushPullOverlay';
import { MoveDimOverlay } from './scene2d/MoveDimOverlay';
import { DrawOverlay } from './scene2d/DrawOverlay';
import { MeasureOverlay } from './scene2d/MeasureOverlay';
import { ContourOverlay } from './scene2d/ContourOverlay';
import { SpotOverlay } from './scene2d/SpotOverlay';
import { OpeningToolOverlay } from './scene2d/OpeningToolOverlay';
import { StairToolOverlay } from './scene2d/StairToolOverlay';
import { StructuralToolOverlay } from './scene2d/StructuralToolOverlay';
import { SiteToolOverlay } from './scene2d/SiteToolOverlay';
import { SiteMarks2D, SectionGrids2D } from './scene2d/SiteMarks2D';
import { RoofToolOverlay, RoofGableOverlay } from './scene2d/RoofToolOverlay';
import { RegionOverlay } from './scene2d/RegionOverlay';
import { CropOverlay } from './scene2d/CropOverlay';
import { PlanRegions2D } from './scene2d/PlanRegions2D';
import { SetOriginOverlay } from './scene2d/SetOriginOverlay';
import { RotateRefOverlay } from './scene2d/RotateRefOverlay';
import { ReviewMarks2D } from './scene2d/ReviewMarks2D';
import { canvasEvents } from './canvasEvents';
import { InvalidateOnStore } from './InvalidateOnStore';
import { PerfRecorder } from './perf/PerfRecorder';
import { CameraSync, initialPlanCamera, START_PLAN_CAMERA } from './scene2d/CameraSync';
import { ZoomTracker } from './scene2d/ZoomTracker';
import { ZoomExtents2D } from './scene2d/ZoomExtents2D';
import { COLORS } from './edgeStyle';
import { PHONE } from '@state/phone';
import { useStore } from '@state/store';
import { tileSketchPlane } from '@state/slices/tiles';
import { PlanInputOnly } from './scene2d/PlanInputOnly';
import { TileIdContext } from './tileContext';
import { PlanZoomContext, createPlanZoomStore } from './scene2d/usePlanZoom';

// Mouse model: left is free for marquee selection (handled by MarqueeOverlay),
// the middle button pans, and the right button is reserved for a future context
// menu (so it never pans/rotates here).
// The plan camera's height above the XY plane and its clip range.
const CAMERA_Z = 100;
const NEAR = 0.1;
const FAR = 1000;

/**
 * The canvas's own orthographic camera, built at mount where the plan starts
 * (see `initialPlanCamera`). Handing r3f a camera instance means the canvas
 * never has a default perspective camera, and drei's MapControls are built
 * once, for this camera. r3f still sizes its frustum to the canvas.
 */
const makePlanCamera = (x: number, y: number, zoom: number): THREE.OrthographicCamera => {
  const cam = new THREE.OrthographicCamera(0, 0, 0, 0, NEAR, FAR);
  cam.up.set(0, 1, 0);
  cam.position.set(x, y, CAMERA_Z);
  cam.zoom = zoom;
  cam.updateProjectionMatrix();
  return cam;
};

const MOUSE_BUTTONS_2D = {
  LEFT: undefined,
  MIDDLE: THREE.MOUSE.PAN,
  RIGHT: undefined,
};

// Dev perf panel (P1-T7): append `?stats` to the URL to show r3f's FPS monitor,
// so the frameloop="demand" 0-fps-idle + batched-render fps can be verified.
const SHOW_STATS =
  import.meta.env.DEV && typeof location !== 'undefined' && new URLSearchParams(location.search).has('stats');

export const Viewport2D = ({ tileId = null }: { tileId?: string | null } = {}) => {
  // Each plan canvas has its own zoom (S5 view tiles): a store per canvas,
  // provided inside the Canvas with the tile id (r3f does not bridge context).
  const [zoomStore] = useState(createPlanZoomStore);
  // Where this canvas starts, read once at mount: the camera and the controls'
  // target stand there from the first frame (an array prop is re-applied when
  // its identity changes, so the target is kept in state, never rebuilt).
  const [initial] = useState(() => initialPlanCamera(useStore.getState(), tileId));
  const [camera] = useState(() =>
    makePlanCamera(initial.x, initial.y, initial.zoom ?? START_PLAN_CAMERA.zoom),
  );
  const [target] = useState<[number, number, number]>(() => [initial.x, initial.y, 0]);
  // Object editor's elevation mode (v57): the pane shows a Front/Side projection
  // of the object instead of the plan. Hide the top-down model linework and draw
  // the elevation overlay; the grid + interaction overlays stay.
  // Each tile looks along its own plane (an object editor opens on Top, Front,
  // Left and 3D at once).
  const elevation = useStore((s) => tileSketchPlane(s, tileId) !== 'top');
  // Section display (stage 2): the active view is a section — the pane shows
  // the live cut instead of the plan. Read-only: the pick/marquee overlays are
  // gated off too, so clicks can't select (or Delete) plan geometry that is
  // invisible while the section shows.
  const section = !!useActiveSectionLine(tileId);
  // The view a section tile shows: its hosted annotations draw there (v86).
  const sectionViewId = useStore((s) => (section ? tileViewpoint(s, tileId).viewId : null));
  // Plan cut (v73): the real cut + below-cut projection replaces the
  // whole-body HLR projections; the symbolic layers stay as the pick surface.
  const planCut = usePlanCutOn();
  return (
    <Canvas
      events={canvasEvents}
      orthographic
      camera={camera}
      style={{ background: COLORS.background }}
      // Render on demand (P1-T4): an idle plan draws 0fps; store changes + control
      // events invalidate to repaint. drei controls invalidate on pan/zoom.
      frameloop="demand"
      // Right-click is reserved for a future context menu — suppress the browser
      // menu. Empty-space clears / group-exit are handled by MarqueeOverlay.
      onContextMenu={(e) => e.preventDefault()}
    >
      <TileIdContext.Provider value={tileId}>
        <TileAlive tileId={tileId}>
        <PlanZoomContext.Provider value={zoomStore}>
          <InvalidateOnStore />
          <PerfRecorder />
          <CameraSync initial={initial} />
          <ZoomTracker />
          <ZoomExtents2D />
          {/* Top-down pan/zoom; rotation disabled. Middle-drag pans; left is free for
              marquee selection; right is reserved (see MOUSE_BUTTONS_2D). The
              wheel zooms about the cursor (PLAN_CONTROLS). */}
          <MapControls
            {...PLAN_CONTROLS}
            target={target}
            makeDefault
            mouseButtons={MOUSE_BUTTONS_2D}
          />
          <ambientLight intensity={1} />
          {!PHONE && <Grid2D />}
          {/* Plan (top-down) model linework — hidden while an object editor shows an
              elevation or a section view shows the live cut. */}
          {!elevation && !section && (
            <>
              <RevolveAxis2D />
              <MasterPage2D />
              <References2D />
              <TraceReference2D />
              <Faces2D />
              <Revolves2D />
              <ImportedModels2D />
              <SweepsLofts2D />
              <Freeforms2D />
              {/* A roof plan (v87) looks down on the roofs: no cut, and Roofs2D
                  draws the storey's walls dashed in place of Walls2D. */}
              <FloorPlanOnly fallback={<Projections2D />}>
                {/* Elements set to Projection (v105) stay out of the cut and draw whole beside it. */}
                {planCut ? (
                  <>
                    <PlanCut2D />
                    <Projections2D only="projection" />
                  </>
                ) : (
                  <Projections2D />
                )}
                <Walls2D />
                <FreeOpenings2D />
                <Stairs2D />
              </FloorPlanOnly>
              <Roofs2D />
              {/* Building parts (v99): ramp arrows, or a parts plan's ceilings or
                  footings. A roof plan is never a parts plan, so it draws none. */}
              <FloorPlanOnly>
                <Parts2D />
              </FloorPlanOnly>
              <FloorPlanOnly>
                <Structural2D />
                <Railings2D />
                <Rooms2D />
              </FloorPlanOnly>
              {/* Material hatches stand down under the plan cut (Hatch2D gates
                  itself, so a roof plan, which has no cut, still hatches). */}
              <Hatch2D />
              <Fills2D />
              <Shadow2D />
              <Terrain2D />
              <PlantingAreas2D />
              <FilledRegions2D />
              <Groups2D />
              <PlanSymbols2D />
              <Planting2D />
              <Lamps2D />
              <Edges2D />
              <Vertices2D />
              <LinkMarkers2D />
              {/* Own boundary: drei text suspends on a font load, and that must
                  not hold the camera sync (and its capture getter) unmounted. */}
              <Suspense fallback={null}>
                <Annotations2D />
              </Suspense>
              {/* Site marks, site wall labels, contours and spot levels (v104). */}
              <Suspense fallback={null}>
                <SiteMarks2D />
              </Suspense>
              <SectionLines2D />
              <PlanRegions2D />
            </>
          )}
          <ObjectElevation2D />
          <ObjectDatumsTop2D />
          <SectionView2D />
          {section && sectionViewId && (
            <Suspense fallback={null}>
              <Annotations2D hostViewId={sectionViewId} />
              <SectionGrids2D viewId={sectionViewId} />
            </Suspense>
          )}
          {!section && (
            <>
              <MarqueeOverlay />
              <PickOverlay />
            </>
          )}
          {/* Elevation-native: the tilt gesture runs in an object editor's
              Front / Side / Left tiles. */}
          <ObjectTiltOverlay />
          <DatumToolOverlay />
          {/* Plan input (draw / place tools, plan-XY transforms) only in a
              plan tile: an object editor's elevation tiles take none. */}
          <PlanInputOnly>
          <MoveOverlay />
          <RotateOverlay />
          <MirrorOverlay />
          <CopyArrayOverlay />
          <OffsetOverlay />
          <SplitOverlay />
          <PushPullOverlay />
          <MoveDimOverlay />
          <DrawOverlay />
          <MeasureOverlay />
          <ContourOverlay />
          <SpotOverlay />
          <OpeningToolOverlay />
          <StairToolOverlay />
          <StructuralToolOverlay />
          <PlantToolOverlay />
          <LampToolOverlay />
          <SiteToolOverlay />
          <RoomToolOverlay />
          <RoofToolOverlay />
          <RoofGableOverlay />
          <RegionOverlay />
          <CropOverlay />
          <SetOriginOverlay />
          <RotateRefOverlay />
          {/* Reviewer correction markers and the marker tool (G37). */}
          <ReviewMarks2D />
          {/* In a section or elevation tile the Dimension and Text tools place
              annotations hosted on that view (v86). */}
          {section ? (
            <Suspense fallback={null}>
              <SectionAnnoToolOverlay />
            </Suspense>
          ) : (
            <>
              <DimensionOverlay />
              <SpotLevelOverlay />
            </>
          )}
          <SectionOverlay />
          <AlignDimOverlay />
          {!section && (
            <Suspense fallback={null}>
              <TextOverlay />
            </Suspense>
          )}
          {/* The annotation kit tool (v97); a section tile takes it in SectionAnnoToolOverlay. */}
          {!section && <AnnoKitOverlay />}
          </PlanInputOnly>
          {SHOW_STATS && <Stats />}
        </PlanZoomContext.Provider>
        </TileAlive>
      </TileIdContext.Provider>
    </Canvas>
  );
};
