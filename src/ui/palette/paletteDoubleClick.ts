/**
 * Double-click geometry shared by the action palette.
 *
 * The palette has no click-away backdrop, so both presses of a double-click
 * on an element reach the canvas, which runs the element's own double-click
 * action (a section marker opens its section). The palette only has to stay
 * off the point the first click opened it from, so the second press lands on
 * the element and not on the palette (`placePalette`).
 */

export { DOUBLE_CLICK_MS, DOUBLE_CLICK_SLOP_PX } from '@state/doubleClick';
