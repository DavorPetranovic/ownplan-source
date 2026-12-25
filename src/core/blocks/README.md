# Blocks

A **block** is one swappable capability (2D booleans, triangulation, CDT, mesh booleans, hidden-line projection).

Each block has a **port** (`<block-id>/port.ts`, a small typed interface in Ownplan's own types), a **slot** that holds the one active adapter (`slot.ts`), and the **incumbent library wrapped as the slot's production adapter**. Candidates live only in `lab/`; nothing in `src/` imports `lab/` (`tests/blocks/blocks.guard.test.ts`, and the `vite build` guard in `scripts/blocks/guard.ts`).

## Rules (design section 3.1)

1. **Shape.** A port is one interface that extends `AdapterMeta<'<block-id>@<major>', Caps>`, plus one to three methods. No classes, and no inheritance between ports.
2. **Version.** The major version is in the port id. `@1` is the incumbent's observable behaviour, quirks included. A tightened guarantee is first recorded as a capability value, then tightened in a later port version. An optional method or capability value does not bump the major; a changed signature or guarantee does, and `@2` ships with `spec.migrateFixture`. Every fixture records its port.
3. **Capabilities** are claims: a behavioural guarantee or a numeric model (`quantumMm`, `maxAbsCoordMm`). A capability every adapter must have is a literal type (`supportsHoles: true`). The kit probes every testable claim, and a failed claim is `wrong`.
4. **Calls are sync in @1.** Only creation may be async (`Factory.create(env)`), where WASM is fetched and compiled. Worker offload, if it comes, is a `@2` with Promise methods.
5. **Lifecycle.** Sync adapters are stateless objects. `dispose()` is optional and idempotent; the slot calls it on replacement.
6. **Errors.** No port method throws: a library throw becomes `{ ok: false, reason: 'engine-error' }` through `guard()`. Reasons are a closed union per port. App-level gesture reasons (`noop`, `empty`, `disjoint`, `tilted`) stay above the port. The convenience wrapper each call site uses keeps that call site's current failure behaviour (null, `[]`, skip or rethrow); tightening a failure path is a separate, later commit. Wiring errors (wrong port id) throw.
7. **Units.** Model millimetres, Z up, radians. 2D numbers are float64; `MeshData` stays `Float32Array`/`Uint32Array`. Each port documents its preconditions; each adapter declares its numeric model.
8. **Placement.** A slot lives in the lowest layer that can import its production adapter: booleans, triangulation and CDT are core sync slots; mesh boolean is a core installed slot; HLR is a render sync slot with its port types in core.

## Imports

`src/core` uses relative imports only. Each third-party engine has exactly one owner file (the adapter); the ownership map and the temporary `PENDING` list are in `tests/blocks/blocks.guard.test.ts`.
