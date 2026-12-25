/**
 * Ownplan on a phone, to look at: a bar with the name of what is open, the
 * picture, and a drawer of views and sheets. No tool, menu or panel is here,
 * touches stop at the plane over the picture (TouchPlane.tsx) and keys at the
 * window, so nothing can be picked or changed.
 */
import { useEffect, useState } from 'react';
import { useOpening } from '@state/opening';
import { useStore } from '@state/store';
import { DemoUnread } from '../DemoUnread';
import { OpeningCover } from '../OpeningCover';
import { LoginWindow } from '../panels/LoginWindow';
import { tileTitle } from '../tiles/tileModel';
import { PhoneDrawer } from './PhoneDrawer';
import { PhoneProjects } from './PhoneProjects';
import { PhoneTile } from './PhoneTile';
import { PhoneWelcome } from './PhoneWelcome';
import '../tiles/tiles.css';
import './phone.css';

const isField = (t: EventTarget | null): boolean => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
/** Keys are for fields here: a keyboard joined to a phone has no shortcuts. */
const stopKey = (e: KeyboardEvent): void => {
  if (!isField(e.target)) e.stopImmediatePropagation();
};
const prevent = (e: Event): void => e.preventDefault();

/** Keeps the page still: the picture is zoomed and moved, not what is around it. */
const useStillPage = (): void => {
  useEffect(() => {
    document.documentElement.classList.add('on-phone');
    document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover');
    window.addEventListener('keydown', stopKey, true);
    // Safari's own pinch.
    document.addEventListener('gesturestart', prevent);
    return () => {
      document.documentElement.classList.remove('on-phone');
      window.removeEventListener('keydown', stopKey, true);
      document.removeEventListener('gesturestart', prevent);
    };
  }, []);
};

export const PhoneApp = () => {
  useStillPage();
  const [drawer, setDrawer] = useState(false);
  const name = useStore((s) => {
    const tile = s.tiles.tiles[s.tiles.focusedTileId];
    return tile ? tileTitle(s, tile).name : '';
  });
  const opening = useOpening((s) => s.what !== null);
  const showLoginWindow = useStore((s) => s.showLoginWindow);
  const toggleLoginWindow = useStore((s) => s.toggleLoginWindow);
  const username = useStore((s) => s.username);
  return (
    <div className="phone" onContextMenu={(e) => e.preventDefault()}>
      <header className="ph-bar">
        <button type="button" className="ph-open" aria-label="Views and sheets" aria-expanded={drawer} disabled={opening} onClick={() => setDrawer(true)}>
          <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M3 6h16M3 11h16M3 16h16" />
          </svg>
        </button>
        <span className="ph-title">{opening ? 'Ownplan' : name}</span>
      </header>
      <main className="ph-work">
        <PhoneTile />
        <DemoUnread />
        <OpeningCover />
      </main>
      {drawer && <PhoneDrawer onClose={() => setDrawer(false)} />}
      <PhoneProjects key={username ?? ''} />
      {showLoginWindow && <LoginWindow onClose={toggleLoginWindow} />}
      <PhoneWelcome />
    </div>
  );
};
