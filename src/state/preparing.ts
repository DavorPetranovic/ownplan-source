/**
 * What a 3D canvas is still waiting for, for the display over it
 * (ui/tiles/ViewLoading.tsx): something to see, its first complete picture,
 * and the pictures of its plants. No React, no three.
 */
import { create } from 'zustand';
import { EMPTY_BAR, moveBar, nextWaves, NO_WAVES, partOfPlants, partOfView, type Bar, type Count, type Waves } from './loadingBar';
import { coverSpeaks, useOpening } from './opening';

/** Anything that names the canvas: its renderer or the canvas element itself. */
type Canvas = HTMLCanvasElement | { domElement: HTMLCanvasElement };

export interface ViewState {
  /** The model, or all there is of it, has been on the screen. */
  seen: boolean;
  /** Without a complete picture yet. */
  lacking: boolean;
  programs: Count | null;
  waves: Waves;
  /** Plants on their way. */
  plants: boolean;
  packs: Count | null;
  /** How much of the planting has been built, 0 to 1. */
  built: number;
  bar: Bar;
  /** The cover of an opening project was speaking when this view took over: there is no pause between them. */
  goesOn: boolean;
  /** When it last had nothing to wait for. */
  rested: number;
}
const NEW: ViewState = { seen: false, lacking: false, programs: null, waves: NO_WAVES, plants: false, packs: null, built: 0, bar: EMPTY_BAR, goesOn: false, rested: 0 };
const FRESH = { programs: null, waves: NO_WAVES, packs: null, built: 0, bar: EMPTY_BAR, goesOn: false } as const;
/** One part hands over to the next within this; waiting that begins later is another wait, ms. */
const PAUSE_MS = 1000;

export const usePreparing = create<{ views: ReadonlyMap<HTMLCanvasElement, ViewState> }>(() => ({ views: new Map() }));

const elementOf = (canvas: Canvas): HTMLCanvasElement => ('domElement' in canvas ? canvas.domElement : canvas);
const waits = (v: ViewState): boolean => v.lacking || v.plants;

const put = (canvas: Canvas, change: Partial<ViewState>): void => {
  const el = elementOf(canvas);
  const { views } = usePreparing.getState();
  const was = views.get(el) ?? NEW;
  if ((Object.keys(change) as (keyof ViewState)[]).every((k) => was[k] === change[k])) return;
  const anew = !waits(was) && performance.now() - was.rested > PAUSE_MS;
  const now: ViewState = { ...was, ...(anew ? FRESH : {}), ...change };
  // What was asked for until then belongs to the picture before: the plants have programs of their own.
  if ((was.lacking && !now.lacking) || (change.packs && change.packs.ready === change.packs.all)) now.waves = { ...NO_WAVES, base: now.programs?.all ?? 0 };
  if (now.lacking) now.bar = moveBar(now.bar, 'view', partOfView(now.seen, now.waves));
  else if (now.plants) now.bar = moveBar(now.bar, 'plants', partOfPlants(now.packs, now.built, now.waves));
  else if (waits(was)) now.rested = performance.now();
  const next = new Map(views);
  if (now.seen || waits(now)) next.set(el, now);
  else next.delete(el);
  usePreparing.setState({ views: next });
};

/** The canvas shows the model. Where a project is being opened, its bar goes on from here. */
export const setSeen = (canvas: Canvas): void => {
  const was = usePreparing.getState().views.get(elementOf(canvas)) ?? NEW;
  if (was.seen) return;
  const opening = useOpening.getState();
  const ahead = opening.what !== null && opening.bar.at > was.bar.at;
  put(canvas, { seen: true, goesOn: coverSpeaks(), ...(ahead ? { bar: opening.bar } : {}) });
};

export const setPreparing = (canvas: Canvas, lacking: boolean): void => put(canvas, { lacking });

export const setPrograms = (canvas: Canvas, ready: number, all: number): void => {
  const was = usePreparing.getState().views.get(elementOf(canvas)) ?? NEW;
  if (!waits(was) || (was.programs?.ready === ready && was.programs.all === all)) return;
  const programs = { ready, all };
  put(canvas, { programs, waves: nextWaves(was.waves, programs) });
};

export const setPlantsComing = (canvas: Canvas, plants: boolean): void => put(canvas, { plants });

/** How many packs of its plants are here. What comes after the wait for them is nobody's news. */
export const setPacks = (canvas: Canvas, packs: Count): void => {
  if (usePreparing.getState().views.get(elementOf(canvas))?.plants) put(canvas, { packs });
};

/** How much of its planting has been built, 0 to 1. Of no interest but in such a wait, either. */
export const setBuilt = (canvas: Canvas, built: number): void => {
  const was = usePreparing.getState().views.get(elementOf(canvas));
  if (was?.plants && built > was.built) put(canvas, { built });
};

/** The canvas has gone. */
export const forgetCanvas = (canvas: Canvas): void => put(canvas, { ...NEW });
