/**
 * The online save ceiling as the stress driver (scripts/stress/measure.ts) applies it: the
 * worker's own constant and its own test, so the driver's overOnlineLimit flag can never drift
 * from what production refuses. validateSavePayload (worker/logic.ts) compares the body's
 * string length (UTF-16 code units), so the driver passes exportJson().length, not the UTF-8 size.
 */
import { MAX_SAVE_BYTES } from '../../worker/logic';

export { MAX_SAVE_BYTES };

/** True when the worker would refuse a save body of this string length. */
export const overOnlineLimit = (bodyLength: number): boolean => bodyLength > MAX_SAVE_BYTES;
