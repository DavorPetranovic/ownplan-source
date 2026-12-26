/**
 * 3D preview panel. Perspective camera with orbit controls, showing the
 * extruded volumes regenerated live from the 2D model. +Z is treated as up to
 * stay consistent with the model's plan convention.
 *
 * Mouse model (consistent with the 2D plan): the middle button pans, the right
 * button is reserved for a future context menu, and the left button is reserved
 * for selection. Orbiting is **Shift + middle drag**.
 *
 * OrbitControls maps PAN to ROTATE while Shift/Ctrl/Meta is held, but only reads
 * the modifier at button-press time — so the modifier state is latched for the
 * whole drag. `MiddleDragModifier` removes that limitation: when Shift is toggled
 * mid-drag it re-issues a synthetic middle up+down at the current cursor, making
 * OrbitControls re-pick pan vs rotate without a jump (its drag start resets to the
 * current position). So you can grab with middle, then press Shift to orbit.
 */

import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Canvas, useFrame, useThree, type RootState } from '@react-three/fiber';
import { TileAlive } from './TileAlive';
import { OrbitControls, GizmoHelper, GizmoViewport } from '@react-three/drei';
import * as THREE from 'three';
import { PHONE, PHONE_DPR_3D } from '@state/phone';
import { forgetCanvas, setSeen, usePreparing } from '@state/preparing';
import { useStore } from '@state/store';
import { Extrusions3D } from './scene3d/Extrusions3D';
import { RevolvedRegions3D } from './scene3d/RevolvedRegions3D';
import { Walls3D } from './scene3d/Walls3D';
import { Stairs3D } from './scene3d/Stairs3D';
import { Roofs3D } from './scene3d/Roofs3D';
import { Structural3D } from './scene3d/Structural3D';
import { Railings3D } from './scene3d/Railings3D';
import { OpeningObjects3D } from './scene3d/OpeningObjects3D';
import { OpeningHostGhost3D } from './scene3d/OpeningHostGhost3D';
import { Revolves3D } from './scene3d/Revolves3D';
import { ImportedModels3D } from './scene3d/ImportedModels3D';
import { Sweeps3D } from './scene3d/Sweeps3D';
import { Lofts3D } from './scene3d/Lofts3D';
import { BooleanSolids3D } from './scene3d/BooleanSolids3D';
import { Freeforms3D } from './scene3d/Freeforms3D';
import { Plants3D } from './scene3d/Plants3D';
import { Lamps3D } from './scene3d/Lamps3D';
import { FreeformToolOverlay3D } from './scene3d/FreeformToolOverlay3D';
import { FreeformEdgeMoveOverlay3D } from './scene3d/FreeformEdgeMoveOverlay3D';
import { FreeformSplitOverlay3D } from './scene3d/FreeformSplitOverlay3D';
import { GhostOthersProvider } from './scene3d/GhostOthersProvider';
import { Terrain3D } from './scene3d/Terrain3D';
import { Planting3D } from './scene3d/Planting3D';
import { emptyClick3d } from './scene3d/emptyClick3d';
import { ReferencePlanes3D } from './scene3d/ReferencePlanes3D';
import { CameraSync3D } from './scene3d/CameraSync3D';
import { ZoomExtents3D } from './scene3d/ZoomExtents3D';
import { WheelZoom3D } from './scene3d/WheelZoom3D';
import { Light3D, useLight3d } from './scene3d/Light3D';
import { SolidBatchProvider, type PickCommit } from './scene3d/SolidBatchLayer';
import { MaterialMapsProvider } from './scene3d/materialMaps';
import { BodyWarmup } from './scene3d/BodyWarmup';
import { Debug3D } from './scene3d/Debug3D';
import { PostEffects3D } from './scene3d/PostEffects3D';
import { openProgramGate } from './scene3d/programGate';
import { spareSmallComputers } from './scene3d/linkQueue';
import { InTurn } from './scene3d/InTurn';
import { GlassMirrors3D } from './scene3d/GlassMirrors3D';
import { MIRROR_SKIP } from './scene3d/mirrorHooks';
import { canvasEvents } from './canvasEvents';
import { InvalidateOnStore, PLAN_TRANSIENT_KEYS } from './InvalidateOnStore';
import { Style3dProvider, type ResolvedStyle3D } from './useStyle3d';
import { WarmCanvas3D, type WarmCanvas } from './scene3d/warm';
import { COLORS } from './edgeStyle';
import { TileIdContext } from './tileContext';

// The orbit target's starting point, a module constant so a re-render of the
// viewport never writes it into the controls again (r3f re-applies an array
// prop whose identity changed, which would snap the orbit back here).
const START_TARGET: [number, number, number] = [4000, 3000, 1500];

const MOUSE_BUTTONS_3D = {
  LEFT: undefined, // reserved for selection
  MIDDLE: THREE.MOUSE.PAN, // OrbitControls auto-switches this to ROTATE while Shift is held
  RIGHT: undefined, // reserved for context menu
};

/**
 * Lets Shift switch pan<->orbit *during* a middle-button drag, not just before
 * it. We track the live cursor and whether the middle button is down (from real,
 * `isTrusted` pointer events only), and on a Shift edge re-dispatch a middle
 * up+down so OrbitControls re-evaluates the modifier. Synthetic events are
 * ignored by our own trackers via `isTrusted`, but still drive OrbitControls.
 */
function MiddleDragModifier() {
  const dom = useThree((s) => s.gl.domElement);

  useEffect(() => {
    let middleDown = false;
    let shift = false;
    let pointerId = -1;
    let x = 0;
    let y = 0;

    const onDown = (e: PointerEvent) => {
      if (!e.isTrusted || e.button !== 1) return;
      middleDown = true;
      pointerId = e.pointerId;
      x = e.clientX;
      y = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      if (!e.isTrusted) return;
      x = e.clientX;
      y = e.clientY;
    };
    const onUp = (e: PointerEvent) => {
      if (!e.isTrusted || e.button !== 1) return;
      middleDown = false;
      pointerId = -1;
    };

    // End the current middle drag and immediately restart it, so OrbitControls
    // re-reads `shiftKey` and re-picks pan vs rotate from the cursor's position.
    const reissue = () => {
      if (!middleDown) return;
      const base = {
        pointerId,
        pointerType: 'mouse',
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
        view: window,
      };
      dom.dispatchEvent(new PointerEvent('pointerup', { ...base, button: 1, buttons: 0 }));
      dom.dispatchEvent(
        new PointerEvent('pointerdown', { ...base, button: 1, buttons: 4, shiftKey: shift }),
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift' && !shift) {
        shift = true;
        reissue();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift' && shift) {
        shift = false;
        reissue();
      }
    };

    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      dom.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [dom]);

  return null;
}

/** A 3D click on a batched solid commits through the store (decision 6). */
const commitPick3d: PickCommit = (candidate, shiftKey, clientX, clientY) =>
  useStore.getState().commitPick3d(candidate, shiftKey, clientX, clientY);

/**
 * A click that hit no handled object: an empty left click deselects, like the
 * plan's. R3F fires this for click-type events only (an orbit drag is none),
 * and for right and double clicks too, so only the left button counts.
 */
export const onPointerMissed3d = (e: MouseEvent): void => {
  if (e.button !== 0) return;
  emptyClick3d();
};

/** The axis gizmo; a realistic view goes without. */
const Gizmo3D = ({ composerLive }: { composerLive: boolean }) =>
  useLight3d().on ? null : (
    <GizmoHelper alignment="bottom-right" margin={[60, 60]} renderPriority={composerLive ? 2 : 1}>
      <GizmoViewport axisColors={['#ef4444', '#16a34a', '#3b82f6']} labelColor="#1e293b" />
    </GizmoHelper>
  );

/** A canvas that takes a picture of a view (render/picture): what it shows without the app's own marks, drawn on request. */
export interface PictureCanvas {
  dpr: number;
  onState: (get: () => RootState) => void;
}

const PictureState = ({ onState }: PictureCanvas) => {
  const get = useThree((s) => s.get);
  useEffect(() => onState(get), [get, onState]);
  return null;
};

/** Lets this canvas draw without waiting for programs (programGate.ts). Before everything that draws. */
const ProgramGate3D = () => {
  const gl = useThree((s) => s.gl);
  useMemo(() => {
    spareSmallComputers(gl.getContext());
    openProgramGate(gl);
  }, [gl]);
  // Also what the hidden canvas has told of itself (firstFrames.ts).
  useEffect(() => () => forgetCanvas(gl), [gl]);
  return null;
};

/** The last part of the model: the next frame shows all that there is, also where that is nothing. */
const Arrived3D = () => {
  const gl = useThree((s) => s.gl);
  const told = useRef(false);
  const { on } = useLight3d();
  useFrame(() => {
    // Realistic light says itself when it first shows the model (earlyPicture.ts); an empty one it never does.
    if (told.current || (on && usePreparing.getState().views.get(gl.domElement)?.lacking)) return;
    told.current = true;
    setSeen(gl);
  });
  return null;
};

const Within = ({ warm, children }: { warm?: WarmCanvas; children: ReactNode }) => (warm ? <WarmCanvas3D {...warm}>{children}</WarmCanvas3D> : <>{children}</>);

/** What a canvas that is seen has beside the model: its camera, the axes, what tools draw. */
const Seen3D = () => (
  <>
    {/* drei turns damping on by default: orbit and pan kept gliding after the
        mouse stopped (Dev Note). Off, like the plan's MapControls. */}
    <OrbitControls target={START_TARGET} makeDefault enableDamping={false} mouseButtons={MOUSE_BUTTONS_3D} />
    <MiddleDragModifier />
    <WheelZoom3D />
    <CameraSync3D />
    <ZoomExtents3D />
    <Debug3D />
  </>
);

export const Viewport3D = ({ tileId = null, picture, warm }: { tileId?: string | null; picture?: PictureCanvas; /** Hidden, to get its programs compiled (WarmView3D.tsx). */ warm?: WarmCanvas & { style: ResolvedStyle3D } } = {}) => {
  const seen = !picture && !warm;
  // In a revolve Space, drawn regions render as upright solids of revolution
  // (around the vertical axis at x = 0) instead of extruded prisms.
  const isRevolveSpace = useStore((s) => !!s.spaces[s.activeSpaceId]?.revolve);
  return (
    <Canvas
      events={canvasEvents}
      style={{ background: COLORS.background }}
      // Render on demand (P1-T4): idle preview draws 0fps; orbit/pan + store
      // changes invalidate to repaint.
      frameloop={picture ? 'never' : 'demand'}
      {...(picture ? { dpr: picture.dpr } : warm ? { dpr: 1 } : PHONE ? { dpr: PHONE_DPR_3D } : {})}
      // Shadow map stays enabled; the actual shadow pass only runs while the
      // key light casts (the `shadows3d` display pref), so off costs nothing.
      shadows
      camera={{ position: [12000, -12000, 9000], up: [0, 0, 1], near: 10, far: 100000, fov: 45 }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerMissed={onPointerMissed3d}
    >
      <TileIdContext.Provider value={tileId}>
        <TileAlive tileId={tileId}>
        <Within warm={warm}>
        <Style3dProvider style={warm?.style}>
        <InvalidateOnStore ignoreKeys={PLAN_TRANSIENT_KEYS} />
        {picture ? <PictureState {...picture} /> : <ProgramGate3D />}
        <Light3D grid={!picture} />
        <GlassMirrors3D />
        {/* Every styled solid at the scene root draws through palette buckets
            (stage 9: one draw call per material class and 32 m cell, colour in
            a palette texture), not one mesh, material and fat line per solid.
            Selected, textured and pickable faces still draw themselves. */}
        <GhostOthersProvider>
        <MaterialMapsProvider>
        <InTurn now={!!picture}>
        <SolidBatchProvider commitPick={commitPick3d}>
          {/* Stage 16: a cold load creases its bodies in workers before the layers mount. */}
          <BodyWarmup>
          <InTurn now={!!picture}>
          <>
          {isRevolveSpace ? <RevolvedRegions3D /> : <Extrusions3D />}
          <Walls3D />
          <OpeningObjects3D />
          </>
          <>
          <Stairs3D />
          <Roofs3D />
          <Structural3D />
          <Railings3D />
          </>
          <>
          <Revolves3D />
          <ImportedModels3D />
          <Sweeps3D />
          <Lofts3D />
          <BooleanSolids3D />
          </>
          <Freeforms3D />
          <Plants3D />
          {seen && <Arrived3D />}
          </InTurn>
          </BodyWarmup>
        </SolidBatchProvider>
        <OpeningHostGhost3D />
        <Terrain3D />
        <Planting3D />
        <Lamps3D />
        </InTurn>
        </MaterialMapsProvider>
        {seen && <ReferencePlanes3D />}
        </GhostOthersProvider>
        {seen && (
          <group userData={MIRROR_SKIP}>
            <FreeformToolOverlay3D />
            <FreeformEdgeMoveOverlay3D />
            <FreeformSplitOverlay3D />
          </group>
        )}
        {!warm && <Seen3D />}
        {/* Screen effects (off by default). While their composer draws the frame
            at priority 1, the gizmo's Hud draws after it at 2; at 1 the Hud
            renders the scene itself. */}
        <PostEffects3D liveView={seen}>{(composerLive) => seen && <Gizmo3D composerLive={composerLive} />}</PostEffects3D>
        </Style3dProvider>
        </Within>
        </TileAlive>
      </TileIdContext.Provider>
    </Canvas>
  );
};
