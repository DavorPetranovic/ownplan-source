/**
 * Planting areas in the 3D view, and the pictures of plants. Both come from
 * the plant engine, which loads on first need (Vegetation3D.tsx). Until it
 * stands, plants are pale shapes (ComingPlants3D.tsx) and areas a plain skin on
 * the ground. Views that ask for plain solids have that skin as well, and the
 * simple bodies of plants (Plants3D.tsx); so has a view whose pictures take too
 * long.
 */
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { isMultiSelected, useStore } from '@state/store';
import { setPlantsComing } from '@state/preparing';
import { useQuality3d } from '@state/realLight';
import { useVegetation3d } from '@state/vegetation3d';
import { COLORS } from '../edgeStyle';
import { inSlices } from '../slices';
import { useStyle3d } from '../useStyle3d';
import { areaClicks, areaLines, areaPieces, mergeBodies, plantPieces, prepareAreas, raycastAreas, type Merged } from '../vegetation/bodies';
import { overAreas } from '../vegetation/groundMesh';
import { useLiveTile } from '../vegetation/liveTiles';
import { plantingUnderway, setPictured, type Standing } from '../vegetation/pictured';
import { scatterBodies, scatterOf, usePlanting, type ShownPlanting } from '../vegetation/usePlanting';
import { useGhostOthers } from './ghostOthers';
import { ChunkBoundary } from './ChunkBoundary';
import { ComingPlants3D } from './ComingPlants3D';
import { useLight3d } from './Light3D';
import { solidClick3d } from './solidClick3d';
import { lazyPick3d } from './usePick3d';

const loadVegetation = () => import('./Vegetation3D');
const Vegetation3D = lazy(loadVegetation);

/** Ground and plants frame a view only when nothing else stands in it. */
const BODY_DATA = { ssr: 'matte', noExtents: true, shadowLoose: true };

const noRaycast = (): void => {};

const pickArea = (id: string) => lazyPick3d({ kind: 'plantingArea', id })();

/** Areas as unseen ground that takes their clicks, and hides nothing from a click behind it. */
const Clicks = ({ body }: { body: Merged }) => {
  const scene = useThree((s) => s.scene);
  useEffect(() => () => body.geometry.dispose(), [body]);
  const onClick = (e: ThreeEvent<MouseEvent>): void => {
    const candidate = pickArea(body.owner(e.faceIndex ?? 0));
    // Nothing to select here: the terrain below takes the click.
    if (!candidate) return;
    solidClick3d(e, () => scene, (shiftKey, x, y) => useStore.getState().commitPick3d(candidate, shiftKey, x, y));
  };
  if (!body.geometry.getAttribute('position').count) return null;
  return <mesh geometry={body.geometry} visible={false} raycast={raycastAreas} onClick={onClick} userData={BODY_DATA} />;
};

/** Areas (`ground`, over those of the engine) or scattered plants as one mesh. Neither takes a click: that of an area is {@link Clicks}, a scattered plant is no element. */
const Bodies = ({ body, ground = false }: { body: Merged; ground?: boolean }) => {
  const { faceStyle, shadows } = useStyle3d();
  const { on, effects } = useLight3d();
  useEffect(() => () => body.geometry.dispose(), [body]);
  const plain = faceStyle === 'white' || faceStyle === 'transparent';
  const transparent = faceStyle === 'transparent';
  if (!body.geometry.getAttribute('position').count) return null;
  return (
    <mesh
      geometry={body.geometry}
      {...(ground ? { raycast: noRaycast } : {})}
      castShadow={shadows && !ground}
      receiveShadow={shadows}
      userData={BODY_DATA}
    >
      <meshStandardMaterial
        key={`${plain}`}
        {...(ground ? overAreas : {})}
        vertexColors={!plain}
        color="#ffffff"
        roughness={0.95}
        metalness={0}
        flatShading
        transparent={transparent}
        opacity={transparent ? 0.35 : 1}
        depthWrite={!transparent}
        polygonOffset={ground}
        // Not by its slope under effects: a sliver seen edge on lands on the eye then, and the shade worked out from depth turns the whole picture black.
        polygonOffsetFactor={on || effects !== 'off' ? 0 : -1}
        polygonOffsetUnits={-4}
      />
    </mesh>
  );
};

const Lines = ({ points }: { points: Float32Array }) => {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(points, 3));
    return g;
  }, [points]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <lineSegments geometry={geometry} raycast={noRaycast}>
      <lineBasicMaterial color={COLORS.selected} toneMapped={false} />
    </lineSegments>
  );
};

/** Pale shapes wait no longer than this for the pictures; from then on the simple bodies stand until they come, s. */
const PALE_S = 10;

/** Whether `waiting` has gone on for longer than {@link PALE_S}. A stretch in which the page stands still counts as one second. */
const useTooLong = (waiting: boolean): boolean => {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    let seconds = 0;
    const timer = setInterval(() => {
      if (++seconds < PALE_S) return;
      clearInterval(timer);
      setLate(true);
    }, 1000);
    return () => {
      clearInterval(timer);
      setLate(false);
    };
  }, [waiting]);
  return waiting && late;
};

/**
 * Whether the plants and grounds of the areas have been worked out: a piece at
 * a time when a canvas first shows a model, and at once for a picture.
 * From then on, what an edit changes is worked out where it is asked for.
 */
const usePrepared = ({ areas, ground }: ShownPlanting): boolean => {
  const [ready, setReady] = useState(false);
  const still = useVegetation3d((s) => s.still);
  useEffect(() => {
    if (still || ready) return;
    return inSlices(prepareAreas(useStore.getState().model, areas, ground), () => setReady(true));
  }, [areas, ground, ready, still]);
  return still || ready;
};

const Planting = () => {
  const canvas = useThree((s) => s.gl.domElement);
  const scene = useThree((s) => s.scene);
  const all = usePlanting();
  const ready = usePrepared(all);
  // Until the areas are worked out, the plants that stand alone.
  const shown = useMemo((): ShownPlanting => (ready ? all : { ...all, areas: [] }), [all, ready]);
  const { faceStyle } = useStyle3d();
  const detailed = useVegetation3d((s) => s.detailed);
  const level = useQuality3d();
  const live = useLiveTile(canvas);
  const ghost = useGhostOthers();
  const quality = live && !ghost && detailed && faceStyle === 'by-material' ? level : null;
  useEffect(() => {
    // Asked for now, not only when the areas are ready. A failure is told where it is drawn.
    if (quality) loadVegetation().catch(() => {});
  }, [quality]);
  // Whether the engine has anything standing here; until then, and without it, areas show plain.
  const [standing, setStanding] = useState<Standing | null>(null);
  const [failed, setFailed] = useState(false);
  const onFail = useCallback(() => setFailed(true), []);
  const full = quality !== null && standing !== null;
  const waiting = quality !== null && !failed && (standing === null || standing.awaited.size > 0);
  const late = useTooLong(waiting);
  const pale = waiting && !late;
  // Nothing stands, and every plant is a pale shape.
  const coming = pale && standing === null;
  /** The species that need no simple body here. */
  const elsewhere = useMemo(() => standing && (pale ? new Set([...standing.drawn, ...standing.awaited]) : standing.drawn), [standing, pale]);
  // Before the picture is drawn, so plants never show twice or not at all.
  useLayoutEffect(() => setPictured(scene, coming ? 'coming' : elsewhere), [scene, coming, elsewhere]);
  useLayoutEffect(() => () => setPictured(scene, null), [scene]);
  useLayoutEffect(() => {
    if (!waiting) return;
    plantingUnderway.add(scene);
    return () => void plantingUnderway.delete(scene);
  }, [scene, waiting]);
  // Areas that are still being worked out may hold plants.
  const plants = useMemo(() => shown.plants.length > 0 || scatterOf(shown).length > 0 || (!ready && all.areas.length > 0), [shown, ready, all]);
  useEffect(() => setPlantsComing(canvas, waiting && plants), [canvas, waiting, plants]);
  useEffect(() => () => setPlantsComing(canvas, false), [canvas]);

  const { ground } = shown;
  const bodies = useMemo(() => {
    const { model } = useStore.getState();
    return {
      scattered: mergeBodies(coming ? [] : plantPieces(scatterBodies(scatterOf(shown), full ? elsewhere : null))),
      plain: mergeBodies(areaPieces(model, shown.areas, ground, (a) => !full || a.tint !== undefined)),
    };
  }, [shown, ground, full, coming, elsewhere]);
  const clicks = useMemo(() => mergeBodies(areaClicks(useStore.getState().model, shown.areas, ground)), [shown, ground]);

  const multi = useStore((s) => s.multiSelection);
  const single = useStore((s) => (s.selection?.kind === 'plantingArea' ? s.selection.id : null));
  const lines = useMemo(() => {
    const chosen = shown.areas.filter((a) => a.area.id === single || isMultiSelected(multi, 'plantingArea', a.area.id));
    return Float32Array.from(areaLines(chosen, ground));
  }, [multi, single, shown, ground]);

  if (ghost) return null;
  return (
    <>
      {quality && ready && (
        <ChunkBoundary what="Plant pictures" onFail={onFail}>
          <Suspense fallback={null}>
            <Vegetation3D shown={shown} quality={quality} onPictured={setStanding} />
          </Suspense>
        </ChunkBoundary>
      )}
      {pale && <ComingPlants3D shown={shown} only={standing && standing.awaited} />}
      <Bodies body={bodies.scattered} />
      <Bodies body={bodies.plain} ground />
      <Clicks body={clicks} />
      {lines.length > 0 && <Lines points={lines} />}
    </>
  );
};

/** Mounts nothing, and loads nothing, in a model without planting. */
export const Planting3D = () => {
  const some = useStore((s) => Object.keys(s.model.plants ?? {}).length > 0 || Object.keys(s.model.plantingAreas ?? {}).length > 0);
  return some ? <Planting /> : null;
};
