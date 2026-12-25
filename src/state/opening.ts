/**
 * Which project is on its way to the canvas, and how far it has come. Until
 * it is there the work area is covered (ui/OpeningCover.tsx): what stands on
 * the canvas then is about to be replaced, and nothing should be drawn on it.
 * Where it opens on a 3D view the cover stays until the model can be seen.
 */
import { create } from 'zustand';
import type { SceneModel } from '@core/index';
import { EMPTY_BAR, moveBar, type Bar, type Stage } from './loadingBar';

/** 'start': the app has not found out yet what to open. */
export type Opening = 'start' | 'demo' | 'project';

/** Bytes that have come, and how many there are when the server says so. */
export interface Bytes {
  got: number;
  all: number | null;
}

interface OpeningState {
  what: Opening | null;
  /** Counts the openings: the last one uncovers the canvas. */
  n: number;
  /** When the work area was covered, on the clock of the page. */
  since: number;
  stage: Stage;
  bytes: Bytes | null;
  bar: Bar;
}
export const useOpening = create<OpeningState>(() => ({ what: null, n: 0, since: 0, stage: 'download', bytes: null, bar: EMPTY_BAR }));

/** What is open within this is shown without a word, ms. */
export const WORD_AFTER_MS = 300;
/** The model is put on the canvas in one go; its first picture comes a frame or two later, ms. */
const DRAWN_MS = 60;
/** A 3D view that shows nothing after so many looks is left to itself. A page that is held does not look. */
const LOOKS = 300;
const LOOK_MS = 100;

/** 3D views on screen that have shown nothing yet. */
const unseen = new Set<object>();
/** A 3D view that was just put up and shows nothing yet. Returns what says that it does, or has gone. */
export const awaitPicture = (): (() => void) => {
  const view = {};
  unseen.add(view);
  return () => void unseen.delete(view);
};

const FRESH = { stage: 'download', bytes: null, bar: EMPTY_BAR } as const;

/** Says what is being opened; returns what to call when that has ended, well or not. */
export const beginOpening = (what: Opening): (() => void) => {
  const was = useOpening.getState();
  const n = was.n + 1;
  // The page itself was the first sign of loading: what covers the canvas from the start has no pause before it.
  const since = was.what ? was.since : what === 'start' && !was.n ? -Infinity : performance.now();
  useOpening.setState({ what, n, since, ...(was.what === 'start' ? {} : FRESH) });
  const newest = (): boolean => useOpening.getState().n === n;
  return () => {
    let looks = 0;
    const look = (): void => {
      if (!newest()) return;
      if (!unseen.size || looks++ > LOOKS) return useOpening.setState({ what: null, ...FRESH });
      tellStage('view');
      setTimeout(look, LOOK_MS);
    };
    setTimeout(look, DRAWN_MS);
  };
};

/** Whether the cover says something by now. */
export const coverSpeaks = (): boolean => {
  const { what, since } = useOpening.getState();
  return what !== null && performance.now() - since >= WORD_AFTER_MS;
};

/** What the opening in hand has come to. */
export const tellStage = (stage: Stage): void => {
  const s = useOpening.getState();
  if (s.what && s.stage !== stage) useOpening.setState({ stage, bar: moveBar(s.bar, stage, 0) });
};

/** Bytes as they come, told by the tenth of a megabyte. */
export const tellBytes = (got: number, all: number | null): void => {
  const s = useOpening.getState();
  const bytes = { got: Math.floor(got / 1e5) * 1e5, all };
  if (!s.what || (s.bytes?.got === bytes.got && s.bytes.all === all)) return;
  useOpening.setState({ stage: 'download', bytes, bar: moveBar(s.bar, 'download', all ? got / all : 0) });
};

/** Lets the page show what was just told, before work that holds it. A page in the background draws nothing, and a test may have no page. */
export const shown = (): Promise<void> =>
  new Promise((done) => {
    const late = setTimeout(done, 100);
    globalThis.requestAnimationFrame?.(() =>
      setTimeout(() => {
        clearTimeout(late);
        done();
      }),
    );
  });

/** Whether a model holds nothing to look at yet. */
export const nothingDrawn = (m: SceneModel): boolean =>
  [m.edges, m.walls, m.extrusions, m.terrains, m.roofs, m.stairs, m.freeforms, m.importedModels, m.plants, m.plantingAreas].every((all) => !Object.keys(all ?? {}).length);

const during = async <T>(what: Opening, work: Promise<T>): Promise<T> => {
  const end = beginOpening(what);
  try {
    return await work;
  } finally {
    end();
  }
};

/** The same function, with the canvas covered while it runs. */
export const covered =
  <A extends unknown[], T>(what: Opening, open: (...args: A) => Promise<T>) =>
  (...args: A): Promise<T> =>
    during(what, open(...args));
