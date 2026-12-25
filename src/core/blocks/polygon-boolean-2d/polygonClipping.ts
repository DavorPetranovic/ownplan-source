/**
 * Production adapter of `polygon-boolean-2d@1`: polygon-clipping, wrapped with
 * no behaviour change (design section 3.4). The ONLY polygon-clipping importer
 * once regionBoolean.ts and wall/mesh.ts are routed (commits 3 and 4); it holds
 * the single remaining copy of the default-export shim.
 */
import * as PolygonClipping from 'polygon-clipping';
import { guard } from '../port';
import { PORT, type PolygonBoolean2D } from './port';
import type { MultiPoly, Ring } from '../../geometry/polyTypes';
import type { Vec2 } from '../../geometry/vec2';

/** Must equal node_modules/polygon-clipping/package.json (and, from commit 11, the exact root spec): blocks.guard.test.ts. */
export const POLYGON_CLIPPING_VERSION = '0.15.7';

// polygon-clipping 0.15's ESM build exposes only a *default* export, but its
// bundled .d.ts declares named exports, so a named/namespace call is
// `undefined` at runtime under Vite and vite-node. Resolve the callable object
// defensively (default ?? ns). Moved from regionBoolean.ts and wall/mesh.ts.
type PcRing = [number, number][];
type PcMulti = PcRing[][];
interface PcApi {
  union(a: PcMulti, ...b: PcMulti[]): PcMulti;
  intersection(a: PcMulti, ...b: PcMulti[]): PcMulti;
  difference(a: PcMulti, ...b: PcMulti[]): PcMulti;
  xor(a: PcMulti, ...b: PcMulti[]): PcMulti;
}
const pc = (((PolygonClipping as unknown as { default?: PcApi }).default ?? PolygonClipping) as unknown) as PcApi;

/** Close an open ring for polygon-clipping (append the first vertex). Verbatim from regionBoolean.ts. */
const closeRing = (r: Ring): PcRing => [...r.map((p) => [p[0], p[1]] as [number, number]), [r[0][0], r[0][1]]];

/** Drop a ring's duplicated closing vertex, back to the open-loop convention. Verbatim from regionBoolean.ts. */
const openRing = (r: PcRing): Ring => {
  const n = r.length;
  const last = r[n - 1];
  const first = r[0];
  const end = last && first && last[0] === first[0] && last[1] === first[1] ? n - 1 : n;
  return r.slice(0, end).map((p) => [p[0], p[1]] as Vec2);
};

const toPc = (m: MultiPoly): PcMulti => m.map((p) => [closeRing(p.outer), ...p.holes.map(closeRing)]);
const fromPc = (m: PcMulti): MultiPoly => m.map((p) => ({ outer: openRing(p[0]), holes: p.slice(1).map(openRing) }));

export const polygonClipping: PolygonBoolean2D = {
  port: PORT,
  id: `polygon-clipping@${POLYGON_CLIPPING_VERSION}`,
  licence: 'MIT',
  loading: 'bundled',
  layer: 'core',
  // Claims corrected from the strict run and its probes, never from belief:
  // orientation was 'library' until the first run found every ok result outer CCW, holes CW
  // (4,410 outers, 2,776 holes over 140 fixtures); the kit now checks it as a contract on every result.
  caps: {
    supportsHoles: true,
    deterministic: true,
    acceptsOverlappingPieces: true,
    holesTouchingOuter: true,
    orientation: 'normalized',
    quantumMm: 0,
    maxAbsCoordMm: Infinity,
  },
  apply: (op, subject, clip) => guard(() => fromPc(pc[op](toPc(subject), toPc(clip)))),
};
