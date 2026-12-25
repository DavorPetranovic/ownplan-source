/**
 * Write recorder (incremental scale, stage 2 guard): wraps a model in Proxies
 * that only record. Every property set or delete reached through the wrapped
 * model is logged against the record it lands in (`<table>/<id>`, or
 * `top:<field>` for a top-level field), and marked equal when the written value
 * is data-equal to what was there. The write still happens on the underlying
 * object, so wrap a copy.
 *
 * Under the copy-on-write commit (roadmap stage 4) every record a pass writes
 * is copied, so a pass that writes an equal value costs a copy and, without the
 * finish compare, a false change. The guard test runs the commit's passes with
 * a no-op transform through this recorder and expects no writes at all.
 *
 * A Proxy only sees writes made through it. A pass that returns a new object
 * (the link solver: `{ ...model, edges: cloneEdges(...) }`) hands the later
 * passes objects the recorder never wrapped, so two more checks close that
 * gap: `track` wraps a pass result in the same log (runCommitPasses'
 * `observeSolved` seam), and `copiedRecords` compares the final result with
 * the input by identity, listing every record that is a new object.
 *
 * Values written through the proxy are unwrapped (deeply, through plain
 * objects and arrays), so the underlying model never holds a Proxy.
 */
import { sameModelData } from '@core/changeSet';
import type { SceneModel } from '@core/index';

export interface WriteLog {
  /** Record keys written at least once, with how many writes and how many were equal-value. */
  records: Map<string, { writes: number; equal: number; paths: Set<string> }>;
}

const isWrappable = (v: unknown): v is object =>
  !!v && typeof v === 'object' && !ArrayBuffer.isView(v) && !(v instanceof Map) && !(v instanceof Set);

export interface WriteRecorder {
  model: SceneModel;
  log: WriteLog;
  track: (m: SceneModel) => SceneModel;
  copiedRecords: (result: SceneModel) => Map<string, { dataEqual: boolean }>;
}

export const recordWrites = (model: SceneModel): WriteRecorder => {
  const log: WriteLog = { records: new Map() };
  const proxyOf = new WeakMap<object, object>();
  const targetOf = new WeakMap<object, object>();

  const unwrap = (v: unknown, seen = new Set<unknown>()): unknown => {
    if (!isWrappable(v)) return v;
    const t = targetOf.get(v);
    if (t) return t;
    if (seen.has(v)) return v;
    seen.add(v);
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const u = unwrap(v[i], seen);
        if (u !== v[i]) v[i] = u;
      }
      return v;
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      const u = unwrap(o[k], seen);
      if (u !== o[k]) o[k] = u;
    }
    return v;
  };

  const note = (path: readonly string[], prop: string, equal: boolean): void => {
    const key = path.length === 0 ? `top:${prop}` : path.length === 1 ? `${path[0]}/${prop}` : `${path[0]}/${path[1]}`;
    let r = log.records.get(key);
    if (!r) log.records.set(key, (r = { writes: 0, equal: 0, paths: new Set() }));
    r.writes++;
    if (equal) r.equal++;
    r.paths.add([...path, prop].join('.'));
  };

  const wrap = <T extends object>(target: T, path: readonly string[]): T => {
    const hit = proxyOf.get(target);
    if (hit) return hit as T;
    const p = new Proxy(target, {
      get(t, prop, recv) {
        const v = Reflect.get(t, prop, recv);
        if (typeof prop !== 'string' || !isWrappable(v)) return v;
        return wrap(v as object, [...path, prop]);
      },
      set(t, prop, value) {
        const raw = unwrap(value);
        if (typeof prop === 'string') note(path, prop, sameModelData((t as Record<string, unknown>)[prop], raw));
        return Reflect.set(t, prop, raw);
      },
      deleteProperty(t, prop) {
        if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(t, prop)) note(path, prop, false);
        return Reflect.deleteProperty(t, prop);
      },
    });
    proxyOf.set(target, p);
    targetOf.set(p, target);
    return p;
  };

  const rawOf = (v: unknown): unknown => (isWrappable(v) ? (targetOf.get(v) ?? v) : v);
  const isTable = (v: unknown): v is Record<string, unknown> =>
    isWrappable(v) && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

  /**
   * The identity oracle: every record of `result` that is not the input's own
   * record object (a copy, an addition or a removal), per `<table>/<id>`, and
   * every top-level field that is not the input's own value (`top:<field>`),
   * each marked data-equal or not. It sees what the Proxy cannot: records a
   * pass re-created rather than wrote in place.
   */
  const copiedRecords = (result: SceneModel): Map<string, { dataEqual: boolean }> => {
    const out = new Map<string, { dataEqual: boolean }>();
    const res = rawOf(result) as Record<string, unknown>;
    const inp = model as unknown as Record<string, unknown>;
    for (const k of new Set([...Object.keys(inp), ...Object.keys(res)])) {
      const a = inp[k];
      const b = rawOf(res[k]);
      if (a === b) continue;
      if (isTable(a) && isTable(b)) {
        for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
          const ai = a[id];
          const bi = rawOf(b[id]);
          if (ai === bi) continue;
          out.set(`${k}/${id}`, { dataEqual: id in a && id in b && sameModelData(ai, bi) });
        }
      } else if (!Object.is(a, b)) {
        out.set(`top:${k}`, { dataEqual: k in inp && k in res && sameModelData(a, b) });
      }
    }
    return out;
  };

  return {
    model: wrap(model, []),
    log,
    /** Wrap a pass's result in the same recorder (writes on it land in `log`). */
    track: (m: SceneModel): SceneModel => wrap(m, []),
    copiedRecords,
  };
};

/** The written record keys, sorted (for readable test failures). */
export const writtenKeys = (log: WriteLog): string[] => [...log.records.keys()].sort();
