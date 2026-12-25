/**
 * Lamps as a file holds them, cleaned on load (v126). A lamp with no place is
 * dropped; a value that does not read falls back or is dropped. A valid record
 * passes through unchanged.
 */
import { LAMP_KINDS, type Lamp, type RenovationStatus, type SceneModel } from '../types';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const positive = (v: unknown): v is number => num(v) && v > 0;
const STATUSES: readonly RenovationStatus[] = ['existing', 'demolition', 'proposed'];

/** What a lamp takes where a file holds no usable value, and what the Lamp tool starts with. */
export const LAMP_DEFAULTS = { kind: 'point', height: 2100, output: 800, temperature: 2700 } as const;

export const normalizeLamps = (raw: unknown, levels: SceneModel['levels']): Record<string, Lamp> => {
  const out: Record<string, Lamp> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, l] of Object.entries(raw as Record<string, Lamp>)) {
    if (!l || typeof l !== 'object' || !Array.isArray(l.position) || !num(l.position[0]) || !num(l.position[1])) continue;
    const rec: Lamp = {
      ...l,
      id: k,
      kind: LAMP_KINDS.includes(l.kind) ? l.kind : LAMP_DEFAULTS.kind,
      height: num(l.height) ? l.height : LAMP_DEFAULTS.height,
      output: positive(l.output) ? l.output : LAMP_DEFAULTS.output,
      temperature: positive(l.temperature) ? l.temperature : LAMP_DEFAULTS.temperature,
    };
    const r = rec as unknown as Record<string, unknown>;
    const keepIf = (key: keyof Lamp, ok: (v: unknown) => boolean): void => {
      if (r[key] !== undefined && !ok(r[key])) delete r[key];
    };
    for (const key of ['name', 'mark', 'layerId'] as const) keepIf(key, (v) => typeof v === 'string');
    for (const key of ['tilt', 'rotation'] as const) keepIf(key, num);
    for (const key of ['angle', 'length'] as const) keepIf(key, positive);
    keepIf('off', (v) => v === true);
    keepIf('renovation', (v) => STATUSES.includes(v as RenovationStatus));
    keepIf('levelId', (v) => typeof v === 'string' && !!levels[v]);
    out[k] = rec;
  }
  return out;
};
