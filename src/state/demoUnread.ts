/**
 * The demo a visitor came for could not be loaded: said in place of the canvas
 * (ui/DemoUnread.tsx), with a way to try again. An empty project would pass
 * for the demo. Trying again runs the start of the app anew (App.tsx).
 */
import { create } from 'zustand';
import type { SceneModel } from '@core/index';
import { openDemo } from './projects';
import { useStore } from './store';

interface DemoUnread {
  /** What stood on the canvas then; null when all is well. Any other model there is one the user opened. */
  on: SceneModel | null;
  /** Counts the starts asked for; the app starts again when it goes up. */
  tries: number;
  busy: boolean;
}
export const useDemoUnread = create<DemoUnread>(() => ({ on: null, tries: 0, busy: false }));

export const sayDemoUnread = (): void => useDemoUnread.setState({ on: useStore.getState().model, busy: false });

export const tryDemoAgain = (): void => useDemoUnread.setState((s) => ({ tries: s.tries + 1, busy: true }));

/** The start has ended: if it did not say otherwise, the demo is there. */
export const demoStarted = (): void => {
  if (useDemoUnread.getState().busy) useDemoUnread.setState({ on: null, busy: false });
};

/** Open the demo where nothing else is to be shown: a failure is said in its place. */
export const openDemoOrSay = (): Promise<void> => openDemo().catch(sayDemoUnread);
