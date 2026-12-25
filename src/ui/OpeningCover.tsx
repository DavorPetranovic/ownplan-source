/** Covers the work area while a project is on its way (state/opening.ts). */
import { useEffect, useState } from 'react';
import { coverSpeaks, useOpening, WORD_AFTER_MS } from '@state/opening';
import { useNoDemo, useTriedAgain } from './DemoUnread';
import { Loading, openingSays } from './Loading';

export const OpeningCover = () => {
  const opening = useOpening();
  const { what } = opening;
  const noDemo = useNoDemo();
  const again = useTriedAgain();
  const on = what !== null;
  // What opens in a moment is shown without a word.
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLate(true), WORD_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [on]);
  // Where the demo could not be loaded, that panel says so (DemoUnread.tsx), until it is asked to try again: that is answered at once.
  if (!what || (noDemo && !again)) return null;
  return <div className="opening-cover">{(late || again || coverSpeaks()) && <Loading {...openingSays(what, opening)} />}</div>;
};
