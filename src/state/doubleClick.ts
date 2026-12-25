/**
 * Double-click geometry shared by the canvases and the action palette: the 3D
 * view counts a double-click itself (a second click on the same free form),
 * since both presses reach the canvas as plain clicks.
 */

/** The browser's usual double-click interval (Windows default). */
export const DOUBLE_CLICK_MS = 500;
/** How far the second press may land from the first (screen px). */
export const DOUBLE_CLICK_SLOP_PX = 6;
