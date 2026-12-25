/**
 * When a 3D view is complete enough for its picture: nothing left to load
 * ({@link viewLoading}) and the frame the same for a while ({@link stillFrame}).
 */
import { isBooleanEngineReady } from '@core/index';
import { warmupStats } from '../scene3d/BodyWarmup';
import { sharedImportedLod } from '../scene3d/importedLod';
import { lightUnderway } from '../scene3d/lightUnderway';
import { sharedTextureStore } from '../scene3d/textureStore';
import { plantingUnderway } from '../vegetation/pictured';

/** A complete frame is one that has stayed the same this long, ms. */
const STILL_MS = 1500;
/** Light and reflections settle to within this much of a colour channel (of 255) and go on flickering there. */
const SAME = 3;

/** Whether a channel of `a` is further than {@link SAME} from `b`. */
const differs = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > SAME) return true;
  return false;
};

/**
 * Follows the frames of a view: `seen` says whether they have stood still long
 * enough. Each is held against the first of the still ones, not the one
 * before, so a slow change counts as one.
 */
export const stillFrame = () => {
  let first: ArrayLike<number> | null = null;
  let since = 0;
  return {
    seen: (now: number, look: ArrayLike<number>): boolean => {
      if (!first || differs(look, first)) {
        first = look;
        since = now;
        return false;
      }
      return now - since >= STILL_MS;
    },
    restart: (): void => {
      first = null;
    },
  };
};

/** Whether something the view shows is still on its way: bodies, textures, planting, the light of rooms, and large imported models, boxes until their simplified shape is made. */
export const viewLoading = (): boolean =>
  warmupStats.holding > 0 ||
  sharedTextureStore().stats().loading > 0 ||
  sharedImportedLod().busy ||
  lightUnderway.size > 0 ||
  plantingUnderway.size > 0 ||
  !isBooleanEngineReady();
