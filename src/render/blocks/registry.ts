/**
 * Every slot by block id (design section 4.1): the core slots plus the render
 * slots. The production adapter of each block is the static import in that
 * block's index.ts; lab code (capture, harvest, the overlay, CADD_BLOCKS)
 * reaches any slot through `slotById`.
 */
import type { AnyAdapter } from '@core/blocks/port';
import { coreSlots } from '@core/blocks/registry';
import { hiddenLineProjection } from './hidden-line-projection';

export const slots = { ...coreSlots, 'hidden-line-projection': hiddenLineProjection } as const;
export type SlotId = keyof typeof slots;

/** Uniform view for lab and kit code; install() still checks the port id at run time. */
export interface AnySlot {
  readonly block: string;
  readonly port: string;
  peek(): AnyAdapter | null;
  key(): string;
  install(a: AnyAdapter): void;
  onChange(cb: (a: AnyAdapter) => void): () => void;
}

export const slotById = (id: SlotId): AnySlot => slots[id] as unknown as AnySlot;

export const activeAdapterIds = (): Record<SlotId, string | null> =>
  Object.fromEntries((Object.keys(slots) as SlotId[]).map((k) => [k, slotById(k).peek()?.id ?? null])) as Record<SlotId, string | null>;
