/**
 * "Fit in window" request channel. The `view.fit` command (Ctrl+') is a pure
 * store descriptor with no access to a pane's camera, so it raises a window
 * event naming the pane; the pane's zoom-extents component (ZoomExtents2D /
 * ZoomExtents3D, SheetView) subscribes and runs the same fit it already runs
 * on a middle-button double-click. Same pattern as the Help sheets'
 * `cadd:open-*` events.
 *
 * With view tiles (S5) a request may name one tile: only that tile's canvas
 * fits. A request without a tile fits every canvas of the pane kind.
 *
 * Nothing is imported here, so the store's own slices can ask for a fit without
 * an import cycle; the hook for components is in `render/fitRequest`.
 */
export type FitPane = '2d' | '3d';

const FIT_EVENT = 'cadd:fit';

interface FitDetail {
  pane: FitPane;
  tileId?: string;
}

/** Ask the given pane (one tile of it, when named) to frame its contents. */
export const requestFit = (pane: FitPane, tileId?: string): void => {
  window.dispatchEvent(new CustomEvent<FitDetail>(FIT_EVENT, { detail: { pane, ...(tileId ? { tileId } : {}) } }));
};

/** Subscribe to fit requests for one pane (in one tile, when given); returns the unsubscribe. */
export const onFitRequest = (pane: FitPane, cb: () => void, tileId?: string | null): (() => void) => {
  const handler = (e: Event) => {
    const d = (e as CustomEvent<FitDetail>).detail;
    if (d?.pane !== pane) return;
    if (d.tileId && tileId && d.tileId !== tileId) return;
    cb();
  };
  window.addEventListener(FIT_EVENT, handler);
  return () => window.removeEventListener(FIT_EVENT, handler);
};
