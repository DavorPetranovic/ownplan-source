/** What a schedule reads of a lamp, beside the fields every element has. */
import type { Lamp, LampKind } from '../types';
import { lampLength } from './light';
import { lampName } from './plan';

const KIND: Record<LampKind, string> = { point: 'Point', spot: 'Spot', line: 'Line' };

export const lampValues = (l: Lamp) => ({
  mark: l.mark?.trim() ?? '',
  name: lampName(l),
  type: KIND[l.kind],
  height: l.height,
  length: l.kind === 'line' ? lampLength(l) : undefined,
  output: l.output,
  temperature: l.temperature,
});

/** Lamps in schedule order: by mark, then by name. */
export const lampsInOrder = (lamps: Record<string, Lamp> | undefined): Lamp[] => {
  const natural = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  return Object.values(lamps ?? {}).sort((a, b) => natural(a.mark ?? '', b.mark ?? '') || natural(lampName(a), lampName(b)));
};
