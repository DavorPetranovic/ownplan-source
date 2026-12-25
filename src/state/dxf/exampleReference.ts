/**
 * A built-in example DXF, wired in as a persistent reference so a fresh
 * workspace always has something to show in the References panel and 2D plan.
 *
 * A synthetic detail and level survey of an invented site (`SURVEY.dxf`,
 * ~55 KB, written by scripts/example-survey.mjs), kept in-repo as the default
 * test reference. It exercises the harder DXF paths: text-only block INSERTs,
 * POINT markers, dimensions, bulged polylines and per-layer pen colours.
 * Inlined via `?raw`; tests/demoSurvey.test.ts guards it.
 *
 * Seeding mirrors a user import exactly: the bytes are written to IndexedDB and
 * the parsed underlay is primed into the cache. So every flow (switch space,
 * reload, delete + undo) behaves the same as any imported DXF.
 */

import { type Reference, DEFAULT_PLACEMENT } from '@core/index';
import exampleDxf from './example/SURVEY.dxf?raw';
import { primeDxf } from './dxfDrawings';
import { putReferenceBytes } from './referenceBytes';

export const EXAMPLE_SPACE_ID = 'space_reference';
export const EXAMPLE_REFERENCE_ID = 'ref_example_plan';

/** The example reference record placed in the example Space's model. */
export const exampleReference = (): Reference => ({
  id: EXAMPLE_REFERENCE_ID,
  name: 'Survey',
  kind: 'dxf',
  fileName: 'SURVEY.dxf',
  size: exampleDxf.length,
  addedAt: 0,
  placement: { ...DEFAULT_PLACEMENT },
});

let seeded = false;

/** Prime the parse cache and persist the bytes (idempotent, runs once per load). */
export const seedExampleDxf = (): void => {
  if (seeded) return;
  seeded = true;
  primeDxf(EXAMPLE_REFERENCE_ID, exampleDxf);
  void putReferenceBytes(EXAMPLE_REFERENCE_ID, new TextEncoder().encode(exampleDxf).buffer as ArrayBuffer);
};
