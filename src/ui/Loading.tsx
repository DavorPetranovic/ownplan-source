/**
 * The loading display: what is happening, how much of it where that is known,
 * and one bar. Its look is in index.html, where the same stands before the
 * app is here.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Bar } from '@state/loadingBar';
import { useOpening, type Bytes, type Opening } from '@state/opening';
import { usePreparing, type ViewState } from '@state/preparing';

export interface LoadingProps {
  says: string;
  /** Of something that is counted; null where nothing is known. */
  count: string | null;
  bar: Bar;
  /** All of it is there: the display goes by itself. */
  done?: boolean;
}

const DOWNLOADS: Record<Opening, string> = { start: 'Loading', demo: 'Loading the demo', project: 'Loading the project' };

const megabytes = ({ got, all }: Bytes): string | null => (all === null ? null : `${(got / 1e6).toFixed(1)} of ${(all / 1e6).toFixed(1)} MB`);
/** The number beside the bar is what the bar shows: how many programs or plants there will be is not known before they are here. */
const percent = (bar: Bar): string => `${Math.round(bar.at * 100)} %`;

/** What the cover of an opening project says. */
export const openingSays = (what: Opening, { stage, bytes, bar }: { stage: Bar['stage']; bytes: Bytes | null; bar: Bar }): LoadingProps => {
  if (stage === 'open') return { says: 'Opening the model', count: percent(bar), bar };
  if (stage === 'view') return { says: 'Preparing the 3D view', count: percent(bar), bar };
  return { says: DOWNLOADS[what], count: bytes && megabytes(bytes), bar };
};

/** What a 3D view says; null when it waits for nothing. */
export const viewSays = ({ lacking, plants, packs, bar }: ViewState): LoadingProps | null => {
  const count = percent(bar);
  if (lacking) return { says: 'Preparing the 3D view', count, bar };
  if (!plants) return null;
  return { says: packs && packs.ready === packs.all ? 'Preparing the plants' : 'Loading the plants', count, bar };
};

/** What the page is loading now: the project on its way, else a 3D view. */
export const useLoading = (): LoadingProps | null => {
  const opening = useOpening();
  const views = usePreparing((s) => s.views);
  if (opening.what) return openingSays(opening.what, opening);
  for (const v of views.values()) {
    const says = v.seen && viewSays(v);
    if (says) return says;
  }
  return null;
};

const FULL: Bar = { stage: null, at: 1, from: 1, to: 1 };
/** The full bar is seen and fades (.loading.done in index.html) within this, ms. */
const FULL_MS = 700;
/** Frames that follow one another within `CALM_MS` show what was asked for: so many of them, or `LOOKS` slower ones where none is faster. */
const CALM_MS = 120;
const CALM_FRAMES = 3;
const LOOKS = 20;

/** Calls `then` once the page draws freely again. Returns what calls it off. */
const whenCalm = (then: () => void): (() => void) => {
  let last = performance.now();
  let calm = 0;
  let looks = 0;
  const look = (): void => {
    const now = performance.now();
    calm = now - last < CALM_MS ? calm + 1 : 0;
    last = now;
    if (calm >= CALM_FRAMES || ++looks >= LOOKS) return then();
    frame = requestAnimationFrame(look);
  };
  let frame = requestAnimationFrame(look);
  return () => cancelAnimationFrame(frame);
};

/**
 * What is shown: `now`, and after its end the same until the finished picture
 * is on the screen, which may hold the page for seconds; then a full bar for a
 * moment.
 */
export const useToTheEnd = (now: LoadingProps | null): LoadingProps | null => {
  const last = useRef<LoadingProps | null>(null);
  if (now) last.current = now;
  const [end, setEnd] = useState<'none' | 'held' | 'full'>('none');
  const on = now !== null;
  useEffect(() => {
    if (on) return setEnd('held');
    if (!last.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = whenCalm(() => {
      setEnd('full');
      timer = setTimeout(() => {
        last.current = null;
        setEnd('none');
      }, FULL_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [on]);
  if (now) return now;
  if (!last.current || end === 'none') return null;
  return end === 'held' ? last.current : { says: last.current.says, count: percent(FULL), bar: FULL, done: true };
};

/** When the run over the bar of index.html began: every later one goes on from there. */
const began = typeof document === 'undefined' ? null : (document.querySelector('.boot .loading-run')?.getAnimations?.()[0]?.startTime ?? null);

export const Loading = ({ says, count, bar, done }: LoadingProps) => {
  const run = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const [a] = run.current?.getAnimations?.() ?? [];
    if (a && began !== null) a.startTime = began;
  }, []);
  return (
    <div className={done ? 'loading done' : 'loading'}>
      <div className="loading-line">
        {/* Read out when the stage changes, not at every number. */}
        <span role="status">{says}</span>
        {count && <span className="loading-count" aria-hidden>{count}</span>}
      </div>
      <div className="loading-bar" role="progressbar" aria-label={says} aria-valuenow={Math.round(bar.at * 10) * 10}>
        <div className="loading-fill" style={{ transform: `scaleX(${bar.at.toFixed(3)})` }} />
        <div className="loading-run" ref={run} />
      </div>
    </div>
  );
};
