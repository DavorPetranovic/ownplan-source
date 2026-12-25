/**
 * Slots (design section 3.3): each block holds its one active adapter in a
 * slot. A sync slot has a static production default; an installed slot is
 * filled later by the render layer (async WASM creation).
 *
 * What a call costs in production: one `get()`, plus one `report()` on
 * failure. There is no observer, framing or validation layer on the hot path.
 */
import type { AnyAdapter, Fail } from './port';

const base = <A extends AnyAdapter>(block: string, port: A['port'], initial: A | null) => {
  let active: A | null = initial;
  const changed = new Set<(a: A) => void>();
  const failed = new Set<(f: Fail<string>, adapterId: string) => void>();
  return {
    block,
    port,
    peek: (): A | null => active,
    /** Cache-key prefix for content-hash caches over this block's output. */
    key: (): string => active?.id ?? 'none',
    install(next: A): void {
      if (next.port !== port) throw new Error(`[blocks] ${block}: ${next.id} implements ${next.port}, slot is ${port}`);
      if (active === next) return;
      active?.dispose?.();
      active = next;
      for (const cb of [...changed]) cb(next);
    },
    /** Fires now if an adapter is active, then on every install. */
    onChange(cb: (a: A) => void): () => void {
      if (active) cb(active);
      changed.add(cb);
      return () => void changed.delete(cb);
    },
    /** DEV diagnostics: render subscribes in DEV and logs once per (block, reason). */
    onFailure(cb: (f: Fail<string>, adapterId: string) => void): () => void {
      failed.add(cb);
      return () => void failed.delete(cb);
    },
    report(f: Fail<string>): void {
      if (active) for (const cb of [...failed]) cb(f, active.id);
    },
  };
};

/** Production adapter statically imported: always present; losers are never referenced from src. */
export const createSyncSlot = <A extends AnyAdapter>(block: string, port: A['port'], production: A) => {
  const s = base<A>(block, port, production);
  return { ...s, get: (): A => s.peek() ?? production };
};

/** Engine created later by the render layer (bundler-specific WASM URL). */
export const createInstalledSlot = <A extends AnyAdapter>(block: string, port: A['port']) => {
  const s = base<A>(block, port, null);
  return { ...s, current: (): A | null => s.peek() };
};

export type SyncSlot<A extends AnyAdapter> = ReturnType<typeof createSyncSlot<A>>;
export type InstalledSlot<A extends AnyAdapter> = ReturnType<typeof createInstalledSlot<A>>;
