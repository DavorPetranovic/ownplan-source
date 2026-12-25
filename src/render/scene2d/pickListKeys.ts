/**
 * Escape closes the hover-pick candidate list (opened by Tab) before anything
 * else reacts to it: the selection, an open group and the item stay as they
 * are, and the pre-highlight under the cursor stays too. Registered in the
 * capture phase by `PickOverlay`, so it runs ahead of the app-level Escape
 * handler (`ui/globalKeys.ts`) and stops it for that key press.
 */
import type { AppState } from '@state/store';

type Hover = AppState['hover'];

/**
 * The hover state with the list closed, or null when the key is not Escape
 * or no list is showing (then the key goes on to the other handlers).
 */
export const escapeClosesPickList = (hover: Hover, key: string): Hover | null =>
  key === 'Escape' && hover && hover.listVisible ? { ...hover, listVisible: false } : null;
