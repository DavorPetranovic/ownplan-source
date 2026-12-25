/**
 * A memo whose inputs are what the computation read (incremental scale stage
 * 15, sections). The first run of a key goes through the read recorder
 * (readRecorder.ts); the entry keeps every model field, record and listed
 * table the run read, as it read them. A later model hits while each of those
 * is the same object or an equal value, so the memo is a pure function of
 * the reads: an undo, a redo or a revisited value finds the right result or
 * recomputes, never a stale one.
 *
 * The reads are recorded at record granularity, as the ChangeSet counts
 * changes: a computation that reads one field of a wall depends on the whole
 * wall record. A listed table (`Object.values(model.levels)`) depends on every
 * record in it. Fields that are not plain records (arrays, primitives, class
 * instances) compare by identity, then by value.
 *
 * A computation that hides reads behind its own cache keyed on a record (a
 * WeakMap that answers without reading the model) would make the memo stale
 * when the hidden read changes; each consumer has an oracle test against the
 * direct computation (tests/stage15.test.ts, sections).
 */
import type { SceneModel } from '../types';
import { isPlainRecord } from '../changeSet';
import { sameValue } from '../sameValue';
import { recordReads } from './readRecorder';

interface Entry<T> {
  result: T;
  /** Top-level fields read that are not plain records, with the value read. */
  fields: [string, unknown][];
  /** Plain-record fields read, with whether each existed as a record. */
  tables: [string, boolean][];
  /** Records read by id: table, id, the record (or undefined when absent). */
  records: [string, string, unknown][];
  /** Tables listed, with the table object then. */
  listed: [string, Record<string, unknown>][];
}

const valueOf = (model: SceneModel, field: string): unknown => (model as unknown as Record<string, unknown>)[field];

const sameTable = (a: Record<string, unknown>, b: unknown): boolean => {
  if (a === b) return true;
  if (!isPlainRecord(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    const x = a[k];
    const y = b[k];
    if (x !== y && !sameValue(x, y)) return false;
  }
  return true;
};

const stillValid = <T,>(e: Entry<T>, model: SceneModel): boolean => {
  for (const [f, v] of e.fields) {
    const cur = valueOf(model, f);
    if (cur !== v && !sameValue(cur, v)) return false;
  }
  for (const [f, wasRecord] of e.tables) if (isPlainRecord(valueOf(model, f)) !== wasRecord) return false;
  for (const [t, id, v] of e.records) {
    const tbl = valueOf(model, t);
    const cur = isPlainRecord(tbl) ? tbl[id] : undefined;
    if (cur !== v && !sameValue(cur, v)) return false;
  }
  for (const [t, tbl] of e.listed) if (!sameTable(tbl, valueOf(model, t))) return false;
  return true;
};

export class RecordedMemo<T> {
  private entries = new Map<string, Entry<T>>();
  stats = { hits: 0, misses: 0 };

  constructor(private readonly cap = 4096) {}

  /** `fn(model)` for `key`, reused while every read it made is unchanged. */
  get(key: string, model: SceneModel, fn: (m: SceneModel) => T): T {
    const hit = this.entries.get(key);
    if (hit && stillValid(hit, model)) {
      this.stats.hits++;
      return hit.result;
    }
    this.stats.misses++;
    const { result, reads } = recordReads(model, fn);
    const e: Entry<T> = { result, fields: [], tables: [], records: [], listed: [] };
    for (const f of reads.fields) {
      const v = valueOf(model, f);
      if (isPlainRecord(v) || reads.records.has(f) || reads.enumerated.has(f)) e.tables.push([f, isPlainRecord(v)]);
      else e.fields.push([f, v]);
    }
    for (const [t, ids] of reads.records) {
      const tbl = valueOf(model, t);
      for (const id of ids) e.records.push([t, id, isPlainRecord(tbl) ? tbl[id] : undefined]);
    }
    for (const t of reads.enumerated) {
      const tbl = valueOf(model, t);
      if (isPlainRecord(tbl)) e.listed.push([t, tbl]);
    }
    this.entries.delete(key);
    this.entries.set(key, e);
    if (this.entries.size > this.cap) this.entries.delete(this.entries.keys().next().value as string);
    return result;
  }

  clear(): void {
    this.entries.clear();
  }
}
