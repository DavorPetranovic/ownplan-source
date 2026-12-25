/**
 * The hidden frame pictures of 3D views are taken in, and how the page in it
 * knows what it is for. The frame is the app's own page with `?picture`; its
 * `main.tsx` finds {@link pictureHost} and starts the picture stage instead of
 * the app.
 */
import { workLimit } from '@state/workTime';
import type { PictureStage } from './pictureStage';

const PARAM = 'picture';
/** A frame that has not answered after this much work never will, ms: a slow computer takes over a minute when nothing is in its cache. */
const START_MS = 180_000;

interface PictureHost {
  ready: (stage: PictureStage) => void;
  failed: (why: string) => void;
}
type HostFrame = HTMLIFrameElement & { pictureHost?: PictureHost };

/** The job waiting for this page's picture stage, or null: this page is the app. */
export const pictureHost = (): PictureHost | null => {
  try {
    if (window.parent === window || !new URLSearchParams(window.location.search).has(PARAM)) return null;
    return (window.frameElement as HostFrame | null)?.pictureHost ?? null;
  } catch {
    return null;
  }
};

/** Open the frame and start its stage. `close` takes the frame and all its memory away. */
export const openPictureFrame = (): Promise<{ stage: PictureStage; close: () => void }> =>
  new Promise((done, fail) => {
    const frame = document.createElement('iframe') as HostFrame;
    frame.title = 'Pictures';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    // Drawn but unseen: a frame the page hides altogether is not laid out.
    frame.style.cssText = 'position:fixed;left:0;top:0;width:64px;height:64px;border:0;opacity:0;pointer-events:none;z-index:-1';
    const remove = (): void => frame.remove();
    const limit = workLimit(START_MS, () => {
      remove();
      fail(new Error('The picture could not be started'));
    });
    frame.pictureHost = {
      ready: (stage) => {
        limit.stop();
        done({
          stage,
          close: () => {
            stage.close();
            remove();
          },
        });
      },
      failed: (why) => {
        limit.stop();
        remove();
        fail(new Error(why));
      },
    };
    frame.src = `${import.meta.env.BASE_URL}?${PARAM}`;
    document.body.append(frame);
  });
