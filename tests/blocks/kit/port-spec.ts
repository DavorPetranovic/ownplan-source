/**
 * The harness contract (design section 5.9). A PortSpec says how to decode,
 * call, measure and check one port; a Runner is one adapter under test,
 * in-process (strict mode, debugging) or a lab worker host (measure mode).
 *
 * The lab implements Runner over its worker_threads host (lab/host/runners.ts):
 * `call` posts the decoded input, arms `deadlineMs`, and on expiry terminates
 * the worker and resolves `{ timedOut: true }`; a dead worker resolves
 * `{ threw }`. `opts.replica = 1` asks for a second, fresh host (the
 * `deterministic` probe: two fresh hosts, identical hashes); a runner without
 * one may serve it from the same host.
 */
import type { AnyAdapter, Fail, Result } from '@core/blocks/port';
import type { FixtureJson } from './fixture';
import type { InputMeasures, Tolerance } from './tolerance';
import type { Transform2D } from './geom/transform';

export interface CallRecord<Out> {
  result?: Result<Out, string>;
  threw?: string;
  timedOut?: boolean;
  ms: number;
}

export interface CallOptions {
  /** 0 = the runner's main host; 1 = a second fresh host where the runner has one. */
  replica?: number;
}

/** One adapter under test: in-process (strict, debugging) or a lab worker host (measure). */
export interface Runner<In, Out> {
  readonly id: string;
  readonly caps: object;
  call(input: In, deadlineMs: number, opts?: CallOptions): Promise<CallRecord<Out>>;
  close(): Promise<void>;
}

/** Runner ids are needed when tests are collected (synchronously); the runners themselves are created in beforeAll. */
export interface RunnerSource<In, Out> {
  readonly ids: readonly string[];
  create(): Promise<Runner<In, Out>[]>;
}

export interface InvariantResult {
  name: string;
  /** must: always applies; contract: only when the matching cap claims it; report: measured, never fails. */
  level: 'must' | 'contract' | 'report';
  ok: boolean;
  measured?: number | string;
  limit?: number | string;
  detail?: string;
}

/**
 * A capability probe (design section 5.8):
 * - `fixtures`: the covered fixtures must pass when the adapter claims the flag; any other outcome is `wrong`;
 * - `repeat`: when claimed, every expect-ok fixture runs twice (replica 1) and the output hashes must match;
 * - `contract`: enforced by `spec.check` through the caps on every ok result (listed for coverage).
 *
 * `refusable` (fixtures probes whose fixtures ASK for the flag instead of `requires`-ing it, so every adapter
 * runs them): an adapter that does not claim the flag may answer ok:false 'unsupported', an honest refusal,
 * classed `skipped-cap` (not counted, like a `requires` skip); an ok answer is judged like any other, so an
 * adapter that silently ignores what it was asked for (an HLR mode) fails the checks.
 */
export interface ProbeSet {
  readonly flag: string;
  readonly kind: 'fixtures' | 'repeat' | 'contract';
  readonly covers: (fx: FixtureJson) => boolean;
  /** `fx`: for a claim that depends on what the fixture asks for (the HLR mode it names). */
  readonly claimed: (caps: object, m: InputMeasures, fx: FixtureJson) => boolean;
  readonly refusable?: boolean;
}

export interface CheckContext {
  fixture: FixtureJson;
  /** Membership samples in the joint bbox (256 strict, 4,096 lab). */
  samples: number;
  /** At most this many pieces per MultiPoly get stratified samples (Infinity in the lab). */
  pieceSampleCap: number;
}

export interface PortSpec<A extends AnyAdapter, In, Out> {
  block: string;
  port: A['port'];
  float32: boolean;
  decode(fx: FixtureJson): In;
  /** The port call (generators run to the end); the same function lives in specs/*.run.ts for lab hosts. */
  run(adapter: A, input: In): Result<Out, string>;
  measure(input: In): InputMeasures;
  check(input: In, out: Out, tol: Tolerance, caps: object, ctx: CheckContext): InvariantResult[];
  /** `input` (optional) lets a port whose outputs are not geometry by themselves (triangle indices) measure them. */
  compare(a: Out, b: Out, tol: Tolerance, input?: In): { distanceMm: number };
  hash(out: Out): string;
  probes: readonly ProbeSet[];
  /**
   * A port whose call bundles several operations (polygon-boolean-2d runs all four ops) returns ok with the
   * per-operation results inside `Out`; this names the first failed operation, so the pair is classed as the
   * worst of its parts (a wrong part beats a refused one).
   */
  failureOf?(out: Out): Fail<string> | null;
  /** Metamorphic support: transform an input; relate a base output to its transformed copy's output. */
  metamorphic?: {
    input(input: In, t: Transform2D): In;
    relate(base: Out, copy: Out, t: Transform2D, tolBase: Tolerance, tolCopy: Tolerance): InvariantResult[];
  };
  migrateFixture?(fx: FixtureJson): FixtureJson; // @1 -> @2
}

export const inProcess = <A extends AnyAdapter, In, Out>(spec: PortSpec<A, In, Out>, adapter: A): Runner<In, Out> => ({
  id: adapter.id,
  caps: adapter.caps,
  async call(input) {
    const t0 = performance.now();
    try {
      return { result: spec.run(adapter, input), ms: performance.now() - t0 };
    } catch (err) {
      return { threw: String((err as Error)?.stack ?? err), ms: performance.now() - t0 };
    }
  },
  async close() {
    adapter.dispose?.();
  },
});

/** In-process runners for adapters known at collection time (the strict suite). */
export const inProcessSource = <A extends AnyAdapter, In, Out>(spec: PortSpec<A, In, Out>, adapters: readonly A[]): RunnerSource<In, Out> => ({
  ids: adapters.map((a) => a.id),
  create: async () => adapters.map((a) => inProcess(spec, a)),
});
