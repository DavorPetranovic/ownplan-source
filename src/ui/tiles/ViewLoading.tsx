/** Over a 3D view whose first picture, or whose plants, take a moment (state/preparing.ts). */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EMPTY_BAR } from '@state/loadingBar';
import { awaitPicture, coverSpeaks, useOpening } from '@state/opening';
import { usePreparing } from '@state/preparing';
import { useStore } from '@state/store';
import { Loading, useToTheEnd, viewSays, type LoadingProps } from '../Loading';

/** What is there within this is not worth a word, ms. */
const AFTER_MS = 700;

export const ViewLoading = () => {
  const ref = useRef<HTMLDivElement>(null);
  const views = usePreparing((s) => s.views);
  const opening = useOpening((s) => s.what !== null);
  const [late, setLate] = useState(false);
  // Put up by a project whose cover said so already: this one takes over without a pause.
  const [before] = useState(() => ({ said: coverSpeaks() }));
  const here = [...views].find(([c]) => ref.current?.parentElement?.contains(c))?.[1];
  const seen = here?.seen === true;
  // A plan or a sheet beside it is there at once, and is not to wait.
  const alone = useStore((s) => Object.values(s.tiles.tiles).every((t) => t.item.kind === '3d'));
  // The cover of a project that opens on this view stays until then; a tile without any room will show nothing.
  useLayoutEffect(() => (seen || !alone || !ref.current?.clientWidth ? undefined : awaitPicture()), [seen, alone]);
  const says: LoadingProps | null = (here && viewSays(here)) ?? (seen ? null : { says: 'Preparing the 3D view', count: null, bar: here?.bar ?? EMPTY_BAR });
  const on = says !== null && !opening;
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLate(true), AFTER_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
      before.said = false;
    };
  }, [on, before]);
  const shows = useToTheEnd(on && (late || before.said || here?.goesOn) ? says : null);
  return (
    <div ref={ref} className={`vt-loading${seen ? ' over' : ''}`}>
      {shows && !opening && <Loading {...shows} />}
    </div>
  );
};
