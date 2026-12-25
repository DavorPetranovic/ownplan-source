/**
 * What counts as a phone, and the one place that says so. On a phone the app
 * is there to look at: the picture, and a drawer of views and sheets
 * (ui/phone/PhoneApp.tsx).
 */

/** The short side of the screen of the largest phones is well under this, of the smallest tablets over it, px. */
const PHONE_SHORT_SIDE = 600;

/** A finger as the main pointer, and a small screen: not a narrow window on a computer, and whichever way it is held. */
export const isPhone = (coarse: boolean, width: number, height: number): boolean => coarse && Math.min(width, height) < PHONE_SHORT_SIDE;

/** Settled when the page loads: a phone stays one when it is turned. */
export const PHONE: boolean =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && isPhone(window.matchMedia('(pointer: coarse)').matches, window.screen.width, window.screen.height);

/** Pixels per point a 3D view is drawn with on a phone, least and most. */
export const PHONE_DPR_3D: [number, number] = [1, 1.5];
