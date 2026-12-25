/**
 * The plant engine in one 3D canvas. Loaded on first need (Planting3D.tsx);
 * nothing else may import this module or the engine, or both would land in the
 * main bundle (tests/vegetationBoundaries.test.ts).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { SCATTER_STRIDE, speciesOr, type PlantForm } from '@core/index';
import type { Count } from '@state/loadingBar';
import { setBuilt, setPacks } from '@state/preparing';
import { useStore } from '@state/store';
import { useVegetation3d } from '@state/vegetation3d';
import { COLORS } from '../edgeStyle';
import { inSlices } from '../slices';
import type { LightState } from '../vegetation/engine';
import type { GrassQuality } from '../vegetation/engine/grass/grass';
import type { SpeciesPictures } from '../vegetation/instances';
import { streamPictures, type PictureStream } from '../vegetation/packSource';
import { PlantingScene, type PlantingInput } from '../vegetation/plantingScene';
import { plantingFault, plantingUnderway, type Standing } from '../vegetation/pictured';
import { scatterOf, type ShownPlanting } from '../vegetation/usePlanting';
import { useStyle3d } from '../useStyle3d';
import { lightOf } from './plantLight';
import { useLight3d } from './Light3D';
import { useWarm } from './warm';
import { addMirrorHook } from './mirrorHooks';
import { programGateOf } from './programGate';
import { addSunHook } from './sunHooks';

/**
 * The pictures of every species in `wanted` ("id|form") and of those wanted
 * before, as they come; `nearest` sorts the new ones before they are asked
 * for. The same map while nothing new is wanted: a layer that comes back on
 * waits for nothing. Packs that got no answer are asked for again when another
 * view or project is shown. `onPacks`: how many of the packs asked for are here.
 */
const usePictures = (wanted: string | null, nearest: (ids: string[]) => string[], onPacks: (packs: Count) => void): SpeciesPictures | null => {
  const [pictures, setPictures] = useState<SpeciesPictures | null>(null);
  const sort = useRef(nearest);
  sort.current = nearest;
  const tell = useRef(onPacks);
  tell.current = onPacks;
  const streams = useRef({ asked: new Set<string>(), going: [] as PictureStream[] });
  useEffect(() => {
    if (wanted === null) return;
    const { asked, going } = streams.current;
    const form = new Map(wanted ? wanted.split(',').map((w) => w.split('|') as [string, PlantForm]) : []);
    const list = sort.current([...form.keys()].filter((id) => !asked.has(id))).map((id) => ({ id, form: form.get(id)! }));
    if (!list.length && going.length) return;
    for (const { id } of list) asked.add(id);
    const fail = useVegetation3d.getState().still ? (why: string) => void (plantingFault.why = why) : undefined;
    going.push(streamPictures(list, (now) => setPictures((was) => new Map([...(was ?? []), ...now])), fail, (packs) => tell.current(packs)));
  }, [wanted]);
  const view = useStore((s) => s.activeView3dId);
  const epoch = useStore((s) => s.modelEpoch);
  useEffect(() => {
    for (const s of streams.current.going) s.again();
  }, [view, epoch]);
  useEffect(() => {
    const held = streams.current;
    return () => {
      for (const s of held.going) s.stop();
      held.going = [];
      held.asked.clear();
    };
  }, []);
  return pictures;
};

const NO_PICTURES: SpeciesPictures = new Map();

/** Species by the distance of their nearest plant from `eye`. */
const byNearness = (ids: string[], shown: ShownPlanting, scattered: ReturnType<typeof scatterOf>, eye: THREE.Vector3): string[] => {
  const d = new Map<string, number>();
  const see = (id: string, x: number, y: number, z: number): void => {
    const q = (x - eye.x) ** 2 + (y - eye.y) ** 2 + (z - eye.z) ** 2;
    if (q < (d.get(id) ?? Infinity)) d.set(id, q);
  };
  for (const { plant: p, z } of shown.plants) see(p.speciesId, p.position[0], p.position[1], z);
  for (const s of scattered) {
    for (let o = 0; o < s.count * SCATTER_STRIDE; o += SCATTER_STRIDE) see(s.species[s.data[o + 7]], s.data[o], s.data[o + 1], s.data[o + 2]);
  }
  return ids.sort((a, b) => (d.get(a) ?? Infinity) - (d.get(b) ?? Infinity));
};

/** The work that goes before `input` is shown, in steps; none where little is new. */
function* building(planting: PlantingScene, input: PlantingInput, camera: THREE.Camera, light: LightState, first: boolean): Generator<void, void> {
  if (first) yield;
  yield* planting.prepare(input, camera, light);
  if (first) yield* planting.syncing(input);
}

export default function Vegetation3D({
  shown,
  quality,
  onPictured,
}: {
  shown: ShownPlanting;
  quality: GrassQuality;
  /** Told what stands now; null when this canvas stops drawing any. */
  onPictured: (standing: Standing | null) => void;
}) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const get = useThree((s) => s.get);
  const wind = useVegetation3d((s) => s.wind);
  const { shadows } = useStyle3d();
  const shaded = useRef(shadows);
  shaded.current = shadows;
  const [planting, setPlanting] = useState<PlantingScene | null>(null);
  /** Nothing has been shown yet. */
  const first = useRef(true);
  /** What was last told of. */
  const told = useRef<{ pictures: SpeciesPictures; wanted: string } | null>(null);
  const callOff = useRef(() => {});
  /** Asks for the programs of the first plants, once a frame has made their materials. */
  const ask = useRef<(() => void) | null>(null);
  const held = useRef(false);

  useEffect(() => {
    const p = new PlantingScene(gl, quality);
    p.still = useVegetation3d.getState().still;
    first.current = true;
    held.current = false;
    scene.add(p.root);
    setPlanting(p);
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__caddPlanting = p;
    return () => {
      callOff.current();
      ask.current = told.current = null;
      p.dispose();
      onPictured(null);
      invalidate();
    };
    // `quality` changes in place below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, scene, invalidate, onPictured]);

  const scattered = useMemo(() => scatterOf(shown), [shown]);
  const wanted = useMemo(() => {
    const keys = new Set(shown.plants.map(({ plant }) => `${plant.speciesId}|${plant.form}`));
    for (const s of scattered) for (const id of s.species) keys.add(`${id}|${speciesOr(id, 'plant').form}`);
    return [...keys].sort().join(',');
  }, [shown, scattered]);
  const camera = useThree((s) => s.camera);
  // The hidden canvas that has programs compiled draws the grounds alone: it fetches nothing.
  const warm = useWarm();
  const loaded = usePictures(warm ? null : wanted, (ids) => byNearness(ids, shown, scattered, camera.position), (packs) => setPacks(gl, packs));
  const pictures = warm ? NO_PICTURES : loaded;

  useLayoutEffect(() => {
    if (!planting || !pictures) return;
    const input: PlantingInput = {
      model: useStore.getState().model,
      plants: shown.plants.filter((p) => p.tint === undefined),
      areas: shown.areas.filter((a) => a.tint === undefined).map((a) => a.area),
      covers: shown.areas.filter((a) => a.tint !== undefined).map((a) => a.area),
      scattered,
      pictures,
      ground: shown.ground,
      levelZ: (area) => shown.areas.find((a) => a.area.id === area.id)?.z ?? 0,
    };
    const light = (): LightState => lightOf(scene, get().camera, gl, shaded.current);
    /** What stood in for the plants goes with this: no frame that is seen shows both or neither. */
    const tell = (): void => {
      told.current = { pictures, wanted };
      const asked = wanted ? wanted.split(',').map((w) => w.split('|')[0]) : [];
      onPictured({
        drawn: new Set([...pictures].flatMap(([id, list]) => (list.length ? [id] : []))),
        awaited: new Set(asked.filter((id) => !pictures.has(id))),
      });
    };
    /** `later`: the page has gone on since the change. */
    const show = (later: boolean): void => {
      planting.sync(input);
      // Whoever draws the kept shadow maps looks for changes before this component has its turn in a frame:
      // told now, the first picture has the shadows of what it shows.
      planting.aimCasters(light());
      invalidate();
      const was = told.current;
      const begins = first.current;
      first.current = false;
      if (was?.pictures === pictures && was.wanted === wanted) return;
      callOff.current();
      callOff.current = () => {};
      const gate = was?.pictures === pictures ? null : programGateOf(gl);
      if (gate?.tells) {
        // After a frame that had all their programs, and before the next.
        planting.hold((held.current = false));
        callOff.current = gate.afterWhole(() => flushSync(tell));
      } else if (gate && (begins || held.current)) {
        // A canvas without effects draws straight to the screen: the first plants come once all their programs are there.
        planting.hold((held.current = true));
        ask.current = () => {
          gate.askFor(scene, get().camera, null);
          callOff.current = gate.whenReady(() => {
            planting.hold((held.current = false));
            flushSync(tell);
            invalidate();
          });
        };
      } else if (later) flushSync(tell);
      else tell();
    };
    // Many new areas, and all of it the first time, take a while: the last picture stays until everything is there, and the page goes on.
    // Nobody waits at the page that takes pictures for sheets: there they are built at once.
    const steps = planting.still ? null : building(planting, input, get().camera, light(), first.current);
    if (!steps || steps.next().done) return show(false);
    plantingUnderway.add(planting);
    let built = 0;
    const all = input.areas.length * (first.current ? 2 : 1) + 1;
    const counted = function* (): Generator<void, void> {
      while (!steps.next().done) {
        setBuilt(gl, ++built / all);
        yield;
      }
    };
    const stop = inSlices(counted(), () => {
      plantingUnderway.delete(planting);
      show(true);
    });
    return () => {
      stop();
      plantingUnderway.delete(planting);
    };
  }, [planting, pictures, wanted, shown, scattered, scene, get, gl, onPictured, invalidate]);

  useEffect(() => {
    planting?.setQuality(quality);
    planting?.setWind(wind);
    invalidate();
  }, [planting, quality, wind, invalidate]);

  // The canvas lets the page show through where nothing is drawn, and the soft
  // rims of leaves and flowers would too, so the page's colour is drawn. A sky
  // does not do it: it is drawn last, behind the samples that a rim has taken.
  const { on, effects } = useLight3d();
  const bare = on || effects === 'off';
  useEffect(() => {
    if (!planting || !bare || scene.background) return;
    const background = new THREE.Color(COLORS.background);
    scene.background = background;
    invalidate();
    return () => {
      if (scene.background === background) scene.background = null;
    };
  }, [planting, bare, scene, invalidate]);

  // A mirror shows what stands behind the viewer: planned for each one, for this canvas only.
  useEffect(() => {
    if (!planting) return;
    return addMirrorHook({
      beforeMirror: (camera, of) => {
        if (of === scene) planting.showMirror(camera as THREE.PerspectiveCamera);
      },
      afterMirror: (camera, of) => {
        if (of === scene) planting.showEye(camera as THREE.PerspectiveCamera);
      },
      mirrorGone: (camera, of) => {
        if (of === scene) planting.forgetMirror(camera);
      },
    });
  }, [planting, scene]);

  // Realistic light moves its maps in a callback of its own, before or after the one below.
  useEffect(() => {
    if (!planting) return;
    return addSunHook((of) => {
      if (of === scene && planting.aimCasters(lightOf(scene, get().camera, gl, shadows))) invalidate();
    });
  }, [planting, scene, gl, get, shadows, invalidate]);

  useFrame(({ camera, clock }) => {
    if (!planting || !(camera as THREE.PerspectiveCamera).isPerspectiveCamera) return;
    const recast = planting.update(camera as THREE.PerspectiveCamera, lightOf(scene, camera, gl, shadows), wind > 0 ? clock.elapsedTime : 0, on);
    ask.current?.();
    ask.current = null;
    if (recast || (wind > 0 && document.visibilityState === 'visible')) invalidate();
  });
  return null;
}
