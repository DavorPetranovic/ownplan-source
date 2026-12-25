/**
 * Gets the programs of the first realistic 3D view compiled while the plan is
 * still open, so that the view opens with them.
 *
 * Once a project is open and the page has had nothing to do for a moment, the
 * model is drawn in a small hidden 3D canvas with the realistic style its
 * views use, a part at a time, without waiting for any program
 * (`scene3d/programGate.ts`). The browser keeps what it compiled, and the real
 * canvas asks for the same. The hidden one goes as soon as its picture is
 * complete, and at once when a 3D view opens. It leaves out the pictures of
 * the plants, which are fetched for a view that is looked at.
 *
 * It works only while nothing else is asked of the page: the first press, key
 * or wheel turn takes it away, and it may come back after a pause. Where the
 * model is heavy for the computer, so that a press would still have to wait
 * long for the piece in hand, it does not start, or does not come back.
 */
import { useEffect, useRef, useState } from 'react';
import { resolveViewSettings, type SceneModel, type ViewCamera3D } from '@core/index';
import { useStore } from '@state/store';
import { useLight3dPrefs } from '@state/realLight';
import { useDisplayPrefs } from '@state/displayPrefs';
import { useOpening } from '@state/opening';
import { resolveStyle3d, type ResolvedStyle3D } from './style3d';
import { Viewport3D } from './Viewport3D';

/** Without a press, a key or a wheel turn for this long the visitor is reading, ms. */
const QUIET_MS = 1500;
/** Whatever is not complete by then is left to the view itself, ms. */
const LIMIT_MS = 60_000;
/** It comes back so often at most: each time builds the model for it anew. */
const STARTS = 3;
/** The model is heavy for the computer when opening or preparing it holds the page for this long in one go, ms. */
const HEAVY_MS = 1200;
const TICK_MS = 50;

/** Calls `then` once, when the page has been held for `HEAVY_MS` while it was looked at. Returns what calls it off. */
export const onHeld = (then: () => void): (() => void) => {
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const held = now - last;
    // A page in the background is given few turns.
    last = document.visibilityState === 'visible' ? now : Infinity;
    if (held < HEAVY_MS) return;
    clearInterval(timer);
    then();
  }, TICK_MS);
  return () => clearInterval(timer);
};

export interface WarmView {
  style: ResolvedStyle3D;
  camera: ViewCamera3D;
}

/** The first 3D view of the model that is drawn in realistic light, as it will be drawn. */
export const warmViewOf = (model: SceneModel): WarmView | null => {
  const d = useDisplayPrefs.getState();
  const prefs: ResolvedStyle3D = {
    faceStyle: d.faceStyle3d,
    edges: d.edges3d,
    edgeWidth: d.edgeWidth3d,
    smoothAngle: d.smoothAngle3d,
    shadows: d.shadows3d,
    light: useLight3dPrefs.getState().light,
  };
  for (const v of Object.values(model.views)) {
    if (v.kind !== '3d' || !v.camera3d) continue;
    const id = resolveViewSettings(v, model).style3dId;
    const style = resolveStyle3d(id ? model.styles3d[id] : undefined, prefs);
    if (style.light?.on) return { style: { ...style, edges: false }, camera: v.camera3d };
  }
  return null;
};

export const WarmView3D = () => {
  const opening = useOpening((s) => s.what !== null);
  const epoch = useStore((s) => s.modelEpoch);
  const in3d = useStore((s) => Object.values(s.tiles.tiles).some((t) => t.item.kind === '3d'));
  const [warm, setWarm] = useState<WarmView | null>(null);
  // Once for as long as the page is open: programs are kept, and other models ask for much the same.
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (in3d) setDone(true);
  }, [in3d]);
  // There is a view to prepare: the plan's own first pictures, drawn in the pause before, tell of the computer too.
  const [wanted, setWanted] = useState(false);
  const watched = !done && (opening || wanted);
  useEffect(() => (watched ? onHeld(() => setDone(true)) : undefined), [watched]);
  const starts = useRef(0);
  useEffect(() => {
    if (opening || done) return;
    const view = warmViewOf(useStore.getState().model);
    if (!view) return;
    setWanted(true);
    let timer = 0;
    const wait = (): void => {
      window.clearTimeout(timer);
      setWarm(null);
      if (starts.current >= STARTS) return setDone(true);
      timer = window.setTimeout(() => {
        if (document.visibilityState !== 'visible') return wait();
        starts.current++;
        setWarm(view);
      }, QUIET_MS);
    };
    wait();
    const events = ['pointerdown', 'wheel', 'keydown'] as const;
    for (const e of events) window.addEventListener(e, wait, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, wait, { capture: true });
      setWarm(null);
      setWanted(false);
    };
  }, [opening, epoch, done]);
  useEffect(() => {
    if (!warm || done) return;
    const timer = window.setTimeout(() => setDone(true), LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [warm, done]);
  if (!warm || done || in3d) return null;
  return (
    <div className="warm-view" aria-hidden>
      <Viewport3D warm={{ ...warm, onDone: () => setDone(true) }} />
    </div>
  );
};
