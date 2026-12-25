/**
 * Whether a phone gets through its 3D views. A phone that runs out of memory
 * drops the whole page without a word, so a mark is left before a 3D view is
 * built and taken away after its first complete picture. A page that finds the
 * mark opens on a sheet or a plan; 3D views stay a choice in the drawer.
 */
import { create } from 'zustand';

export const MARK_KEY = 'cadd.phone3d';

const read = (): string | null => {
  try {
    return localStorage.getItem(MARK_KEY);
  } catch {
    return null;
  }
};
const write = (mark: 'opening' | 'lost' | null): void => {
  try {
    if (mark) localStorage.setItem(MARK_KEY, mark);
    else localStorage.removeItem(MARK_KEY);
  } catch {
    /* storage blocked: every visit tries 3D */
  }
};

let drawable: boolean | null = null;
/** Whether this browser draws plans and 3D views at all; sheets need nothing. */
export const canDraw = (): boolean => {
  if (drawable !== null) return drawable;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    drawable = gl !== null;
  } catch {
    drawable = false;
  }
  return drawable;
};

interface Phone3d {
  /** An earlier 3D view did not come to its end. */
  lost: boolean;
  /** One was picked here all the same. */
  asked: boolean;
  /** The view that stopped drawing while it was open, as `stop3d` was told. */
  stopped: string | null;
}

/** What the last visit left: a view it never finished is one it was lost in. */
export const fromMark = (mark: string | null): Phone3d => ({ lost: mark !== null, asked: false, stopped: null });

export const usePhone3d = create<Phone3d>(() => fromMark(read()));

/** Whether a 3D view may open by itself. */
export const opens3d = ({ lost, asked }: Phone3d): boolean => asked || !lost;

/** Somebody picked a 3D view. */
export const ask3d = (): void => usePhone3d.setState({ asked: true, stopped: null });

/** The open 3D view has stopped drawing. `blame` it: not where the phone took its memory for something else. */
export const stop3d = (blame: boolean, view: string): void => {
  if (blame) write('lost');
  usePhone3d.setState({ stopped: view, asked: false, ...(blame ? { lost: true } : {}) });
};

/**
 * A 3D view is about to be built. Returns what to call after its first
 * complete picture, and when it is left before that. A page that goes away or
 * to the back in between was not lost.
 */
export const begin3d = (): { done: () => void; leave: () => void } => {
  const { lost } = usePhone3d.getState();
  const before = lost ? 'lost' : null;
  let building = true;
  const mark = (): void => void (building && write(document.visibilityState === 'hidden' ? before : 'opening'));
  const away = (): void => void (building && write(before));
  const end = (left: 'lost' | null): void => {
    if (!building) return;
    building = false;
    write(left);
    document.removeEventListener('visibilitychange', mark);
    window.removeEventListener('pagehide', away);
  };
  document.addEventListener('visibilitychange', mark);
  window.addEventListener('pagehide', away);
  mark();
  return {
    done: () => {
      if (!building) return;
      end(null);
      usePhone3d.setState({ lost: false });
    },
    leave: () => end(usePhone3d.getState().lost ? 'lost' : null),
  };
};
