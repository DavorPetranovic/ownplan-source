/**
 * The JSON a captured `/api/save` request body holds: a parts frame (stage
 * 14, src/core/persistence/saveParts.ts) is decoded and assembled, a JSON
 * body is returned as it is.
 */
import { assembleFrame, decodeEntries, isFrame, readFrame } from '@core/persistence/saveParts';

export const savedJson = async (body: unknown): Promise<string> => {
  if (body instanceof Uint8Array && isFrame(body)) return JSON.stringify(assembleFrame(await decodeEntries(readFrame(body))));
  return String(body ?? '');
};
