/** Covers the work area when the demo could not be loaded (state/demoUnread.ts). While it is tried again the cover of every opening does (OpeningCover.tsx). */
import { DEMO_UNREAD } from '@state/projects';
import { tryDemoAgain, useDemoUnread } from '@state/demoUnread';
import { useStore } from '@state/store';

/** Whether the canvas holds nothing but the place of a demo that did not load. */
export const useNoDemo = (): boolean => {
  const on = useDemoUnread((s) => s.on);
  const model = useStore((s) => s.model);
  return on !== null && on === model;
};

/** Whether the demo that did not load is being tried again. */
export const useTriedAgain = (): boolean => useDemoUnread((s) => s.busy);

export const DemoUnread = () => {
  const again = useTriedAgain();
  if (!useNoDemo() || again) return null;
  return (
    <div className="demo-unread" role="alert">
      <span>{DEMO_UNREAD}</span>
      <button type="button" onClick={tryDemoAgain}>
        Try again
      </button>
    </div>
  );
};
