/**
 * The component side of the "Fit in window" channel (`state/fitEvent`): a hook
 * that runs a pane's fit when its tile is asked to.
 */
import { useEffect, useRef } from 'react';
import { onFitRequest, type FitPane } from '@state/fitEvent';
import { useTileId } from './tileContext';

export { onFitRequest, requestFit, type FitPane } from '@state/fitEvent';

/**
 * React hook form: run `cb` whenever this pane (in this component's tile) is
 * asked to fit. The callback is kept in a ref so a changing closure never
 * re-subscribes.
 */
export const useFitRequest = (pane: FitPane, cb: () => void): void => {
  const ref = useRef(cb);
  ref.current = cb;
  const tileId = useTileId();
  useEffect(() => onFitRequest(pane, () => ref.current(), tileId), [pane, tileId]);
};
