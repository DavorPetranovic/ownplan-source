/**
 * Things that are out of sight and may be asked for again: a layer is switched
 * off and on, an edit is undone. Kept for a while, then given to `dispose`.
 */

/** How long something stays, ms. */
const STAY_MS = 180_000;

export class PutAway<K, V> {
  private readonly held = new Map<K, { value: V; until: number }>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly dispose: (value: V) => void,
    private readonly stayMs = STAY_MS,
  ) {}

  put(key: K, value: V): void {
    const was = this.held.get(key);
    if (was) this.dispose(was.value);
    this.held.delete(key);
    this.held.set(key, { value, until: Date.now() + this.stayMs });
    this.wait();
  }

  /** Hands a thing back, to its taker alone. */
  take(key: K): V | undefined {
    const was = this.held.get(key);
    this.held.delete(key);
    return was?.value;
  }

  has(key: K): boolean {
    return this.held.has(key);
  }

  values(): V[] {
    return [...this.held.values()].map((h) => h.value);
  }

  clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const v of this.values()) this.dispose(v);
    this.held.clear();
  }

  private wait(): void {
    if (this.timer !== null || !this.held.size) return;
    const [first] = this.held.values();
    this.timer = setTimeout(() => {
      this.timer = null;
      const now = Date.now();
      for (const [key, { value, until }] of this.held) {
        if (until > now) break;
        this.held.delete(key);
        this.dispose(value);
      }
      this.wait();
    }, Math.max(0, first.until - Date.now()));
  }
}
