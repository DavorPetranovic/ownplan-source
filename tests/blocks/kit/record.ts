/**
 * Recording decorator (design section 5.2: capture, harvest, record mode).
 * Wraps an adapter with the same port, id and caps; every method call is
 * delegated unchanged and reported as (method, input, output, call site).
 * The slot key does not change, so content-hash caches are unaffected.
 *
 * Inputs are snapshotted before the call (structuredClone) so a later
 * mutation by the caller cannot rewrite the record; outputs are recorded as
 * returned. The call site is the first stack frame outside src/core/blocks/,
 * src/render/blocks/, tests/blocks/kit/ and node_modules.
 */
import type { AnyAdapter } from '@core/blocks/port';
/**
 * Repo root with a trailing '/' (this file is tests/blocks/kit/record.ts), from import.meta.url rather than
 * load.ts, so the overlay's record and shadow modes can load this file in a browser (no node:path / node:url).
 * Outside a file: URL (the browser) no frame starts with it, and sites fall back to the first repo folder.
 */
const ROOT_PREFIX = ((): string => {
  const u = new URL('../../../', import.meta.url);
  return u.protocol === 'file:' ? decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, '$1') : '\u0000none/';
})();

export interface RecordedCall {
  port: string;
  adapter: string;
  method: string;
  args: unknown[];
  result?: unknown;
  threw?: string;
  site: string;
  /**
   * `src/core/wall/mesh.ts#intersectRings`: the site's file and calling function. Stable across edits,
   * unlike the line, which under vite-node is the line of the transformed module (no source map applied).
   */
  fn?: string;
  ms: number;
}

const SKIP_FRAME = /[\\/](src[\\/]core[\\/]blocks|src[\\/]render[\\/]blocks|tests[\\/]blocks[\\/]kit|node_modules)[\\/]|[\\/]src[\\/]render[\\/]projection[\\/]hlr\.ts$/; // hlr.ts: the HLR block's facade
const NOT_RECORDED = new Set(['dispose', 'memoryBytes']);

/** The first frame outside the block plumbing: `src/core/wall/mesh.ts:57` and its function name (if any). */
export const callFrame = (stack = new Error().stack ?? ''): { site: string; fn?: string } => {
  for (const line of stack.split('\n').slice(1)) {
    const m = /\(?((?:[A-Za-z]:)?[^():]+):(\d+):\d+\)?\s*$/.exec(line.trim());
    if (!m) continue;
    const file = m[1].replace(/^file:\/\/\/?/, '');
    if (SKIP_FRAME.test(file)) continue;
    const name = /^at\s+(?:async\s+)?([\w$.<>]+)\s+\(/.exec(line.trim())?.[1]?.replace(/^(Module|Object)\./, '');
    const norm = file.replace(/\\/g, '/');
    // Outside this checkout (another worktree, a synthetic stack): from the first top-level repo folder.
    const at = norm.search(/\/(src|tests|scripts|lab)\//);
    const rel = norm.toLowerCase().startsWith(ROOT_PREFIX.toLowerCase()) ? norm.slice(ROOT_PREFIX.length) : at >= 0 ? norm.slice(at + 1) : norm;
    return { site: `${rel}:${m[2]}`, ...(name && name !== '<anonymous>' ? { fn: `${rel}#${name}` } : {}) };
  }
  return { site: 'unknown' };
};

/** `src/core/wall/mesh.ts:57` style site of the first frame outside the block plumbing. */
export const callSite = (stack = new Error().stack ?? ''): string => callFrame(stack).site;

export const recordAdapter = <A extends AnyAdapter>(adapter: A, sink: (call: RecordedCall) => void): A => {
  const wrapped: Record<string, unknown> = {};
  for (const key of Object.keys(adapter)) {
    const v = (adapter as unknown as Record<string, unknown>)[key];
    if (typeof v !== 'function' || NOT_RECORDED.has(key)) {
      wrapped[key] = v;
      continue;
    }
    wrapped[key] = (...args: unknown[]) => {
      const { site, fn } = callFrame();
      const snap = structuredClone(args);
      const t0 = performance.now();
      try {
        const result = (v as (...a: unknown[]) => unknown).apply(adapter, args);
        sink({ port: adapter.port, adapter: adapter.id, method: key, args: snap, result, site, ...(fn ? { fn } : {}), ms: performance.now() - t0 });
        return result;
      } catch (err) {
        sink({ port: adapter.port, adapter: adapter.id, method: key, args: snap, threw: String(err), site, ...(fn ? { fn } : {}), ms: performance.now() - t0 });
        throw err;
      }
    };
  }
  if (adapter.dispose) wrapped.dispose = () => adapter.dispose?.();
  if (adapter.memoryBytes) wrapped.memoryBytes = () => adapter.memoryBytes?.() ?? 0;
  return wrapped as unknown as A;
};
