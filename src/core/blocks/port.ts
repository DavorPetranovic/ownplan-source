/**
 * Shared types of the block system. Zero imports: every port, slot, adapter,
 * lab and kit file builds on this one module.
 *
 * A port method never throws. A library throw becomes
 * `{ ok: false, reason: 'engine-error' }` through {@link guard}; reasons form a
 * closed union per port. Wiring errors (a wrong port id) do throw, because
 * they are programmer errors.
 */
export type Ok<T> = { readonly ok: true; readonly value: T; readonly warnings?: readonly string[] };
export type Fail<R extends string> = { readonly ok: false; readonly reason: R; readonly detail?: string };
export type Result<T, R extends string> = Ok<T> | Fail<R>;

/** Reasons every port may return; each port adds its own. */
export type CommonReason =
  | 'invalid-input' // violates the port's documented preconditions
  | 'unsupported' // needs a capability this adapter does not declare
  | 'out-of-range' // coordinates beyond the adapter's representable range (integer clippers)
  | 'engine-error' // the library threw or reported an internal failure
  | 'not-ready'; // engine not created yet

export type Loading = 'bundled' | 'lazy-chunk' | 'separate-wasm';
export type Layer = 'core' | 'render';

export interface AdapterMeta<P extends string, C extends object> {
  readonly port: P; // '<block-id>@<major>'
  readonly id: string; // '<package>@<exact version>' | '<package>@<sha7>' | 'custom:<name>@<rev>'
  readonly licence: string; // SPDX as declared; the licence gate re-derives it from the import graph
  readonly loading: Loading;
  readonly layer: Layer; // core = no three, no DOM, runs in plain Node
  readonly caps: Readonly<C>; // claims; the kit probes every testable one
  dispose?(): void; // idempotent
  memoryBytes?(): number; // bench only, when the engine exposes its heap
}
export type AnyAdapter = AdapterMeta<string, object>;

export interface AdapterEnv {
  readonly platform: 'browser' | 'node';
  /** Packaged binary name -> URL (browser, Vite ?url) or path (Node). Absent: the package finds it itself. */
  readonly locateFile?: (name: string) => string;
}
export interface Factory<A extends AnyAdapter> {
  readonly id: string;
  create(env: AdapterEnv): Promise<A>;
}
/** Lab, boot and kit code deal only in factories; a stateless sync adapter is lifted with this. */
export const factoryOf = <A extends AnyAdapter>(adapter: A): Factory<A> => ({
  id: adapter.id,
  create: async () => adapter,
});

export const ok = <T>(value: T, warnings?: readonly string[]): Ok<T> =>
  warnings?.length ? { ok: true, value, warnings } : { ok: true, value };

export const fail = <R extends string>(reason: R, detail?: unknown): Fail<R> =>
  detail === undefined
    ? { ok: false, reason }
    : { ok: false, reason, detail: detail instanceof Error ? detail.message : String(detail) };

/** Run library code at the adapter boundary: any throw becomes 'engine-error'. */
export const guard = <T>(fn: () => T): Result<T, 'engine-error'> => {
  try {
    return ok(fn());
  } catch (err) {
    return fail('engine-error', err);
  }
};
