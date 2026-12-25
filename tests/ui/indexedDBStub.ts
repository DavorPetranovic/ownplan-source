// @vitest-environment jsdom
/**
 * Minimal in-memory `indexedDB` stub for the jsdom test environment.
 *
 * Importing `@state/store` (needed to render `ContextPalette` against the real
 * store) triggers a module-level side effect, `seedExampleDxf()`
 * (`src/state/store.ts`, bottom of file), which fire-and-forgets
 * `putReferenceBytes` (`src/state/dxf/referenceBytes.ts`) — a real IndexedDB
 * write. jsdom does not implement IndexedDB, so without this stub that
 * `indexedDB.open(...)` throws `ReferenceError: indexedDB is not defined`,
 * surfacing as an unhandled promise rejection in every test run that imports
 * the store. This file must be the FIRST import in any such test file (ESM
 * executes imports in declaration order, depth-first) so the stub is in place
 * before `@state/store` (transitively imported by `@ui/ContextPalette`) runs.
 *
 * This is test infra only — it does not touch `src/`.
 */

type Handler = () => void;

class FakeRequest<T = unknown> {
  result: T | undefined;
  error: unknown = null;
  onsuccess: Handler | null = null;
  onerror: Handler | null = null;
  onupgradeneeded: Handler | null = null;

  succeed(result: T) {
    this.result = result;
    queueMicrotask(() => this.onsuccess?.());
  }
}

const backingStore = new Map<string, unknown>();

class FakeObjectStore {
  put(value: unknown, key: string) {
    const req = new FakeRequest<undefined>();
    backingStore.set(key, value);
    req.succeed(undefined);
    return req;
  }
  get(key: string) {
    const req = new FakeRequest<unknown>();
    req.succeed(backingStore.get(key));
    return req;
  }
  delete(key: string) {
    const req = new FakeRequest<undefined>();
    backingStore.delete(key);
    req.succeed(undefined);
    return req;
  }
}

class FakeTransaction {
  objectStore() {
    return new FakeObjectStore();
  }
}

class FakeDb {
  objectStoreNames = { contains: () => true };
  createObjectStore() {
    /* no-op — FakeObjectStore is created lazily per transaction */
  }
  transaction() {
    return new FakeTransaction();
  }
}

if (!('indexedDB' in globalThis)) {
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
    open() {
      const req = new FakeRequest<FakeDb>();
      req.succeed(new FakeDb());
      return req;
    },
  };
}
