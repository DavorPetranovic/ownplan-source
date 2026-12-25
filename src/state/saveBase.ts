/**
 * The save version this tab's canvas is based on (G36 optimistic concurrency).
 * Opening a project records the version it loaded (0 for a project never
 * saved); a successful save records the version it wrote. Every save sends it
 * as `X-Base-Version`, and the server refuses with 409 when a newer save landed
 * meanwhile (worker/logic.ts parseBaseVersion), so a stale tab never
 * overwrites newer work silently.
 *
 * The base is tied to the project it was read from: a save into any other
 * project (or the demo, or a canvas with no known base) sends no header and
 * stays unchecked, as scripts' saves are.
 */
import type { CurrentProject } from './projects';

export const BASE_VERSION_HEADER = 'X-Base-Version';

/** Which save target a base belongs to: a project by id, or the dev / unscoped save. */
export const keyOf = (p: CurrentProject | null | undefined): string =>
  p?.kind === 'project' ? `project:${p.id}` : p?.kind === 'demo' ? 'demo' : 'unscoped';

/** True when `a` and `b` name the same save target (a project by id, not by object or name). */
export const sameSaveTarget = (a: CurrentProject | null | undefined, b: CurrentProject | null | undefined): boolean =>
  keyOf(a) === keyOf(b);

let base: { key: string; version: number } | null = null;

/** Record the version the canvas now matches for `p`; null forgets it (no check). */
export const setSaveBase = (p: CurrentProject | null | undefined, version: number | null): void => {
  base = version === null || !Number.isInteger(version) || version < 0 ? null : { key: keyOf(p), version };
};

/** The version recorded for `p`, or null when there is none. */
export const saveBaseFor = (p: CurrentProject | null | undefined): number | null =>
  base && base.key === keyOf(p) ? base.version : null;

/** The header for a save into `p`: present only when its base is known. */
export const baseHeaders = (p: CurrentProject | null | undefined): Record<string, string> => {
  const v = saveBaseFor(p);
  return v === null ? {} : { [BASE_VERSION_HEADER]: String(v) };
};

/** The version a load-latest response carries (`X-Save-Version`), or null. */
export const versionOfResponse = (res: Response): number | null => {
  const v = Number(res.headers.get('X-Save-Version'));
  return res.headers.has('X-Save-Version') && Number.isInteger(v) && v >= 0 ? v : null;
};
