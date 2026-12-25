/**
 * The active renovation filter as a {@link RenoContext}, for renderers. Narrow
 * selectors keep re-renders scoped: components re-run only when the active
 * filter id, the filter record, or the style table actually change. Returns
 * null when no filter is active (= draw everything as authored).
 *
 * Per the renovation plan (D3), the filter applies only in the **top-level**
 * model context — pass `suspend: true` (e.g. while a group/terrain is open for
 * editing) to force null without unsubscribing. The Navigator eye's element
 * hides (UI-97) are folded in, so a context can be non-null with no filter.
 */
import { useMemo } from 'react';
import { type RenoContext, withElementHides } from '@core/index';
import { useStore } from '@state/store';

export const useRenoContext = (suspend = false): RenoContext | null => {
  const filter = useStore((s) =>
    s.activeRenovationFilterId ? s.model.renovationFilters[s.activeRenovationFilterId] : undefined,
  );
  const styles = useStore((s) => s.model.renovationStyles);
  // The Navigator eye's element hides ride the same context (UI-97).
  const hidden = useStore((s) => s.hiddenElementIds);
  return useMemo(
    () => (suspend ? null : withElementHides(filter ? { filter, styles } : null, styles, hidden)),
    [suspend, filter, styles, hidden],
  );
};
