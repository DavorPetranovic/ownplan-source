/**
 * Sorts the first n of an array of keys without making a new view each time.
 * The views have power of two lengths and are made once; the rest of a view is
 * filled with Infinity, which sorts to its end.
 */
export class PrefixSorter {
  readonly keys: Float64Array;
  private views: Float64Array[] = [];

  constructor(capacity: number) {
    let length = 1;
    while (length < capacity) length *= 2;
    this.keys = new Float64Array(length);
    for (let l = 1; l <= length; l *= 2) this.views.push(this.keys.subarray(0, l));
  }

  sort(n: number): void {
    if (n < 2) return;
    const view = this.views[32 - Math.clz32(n - 1)];
    view.fill(Infinity, n);
    view.sort();
  }
}
