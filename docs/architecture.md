# How an edit becomes a drawing

[main.tsx](../src/main.tsx) registers geometry engines and mounts [App](../src/App.tsx). React renders the interface, Zustand owns editor state and React Three Fiber connects the 3D viewport to Three.js. The core model uses millimetres. A sheet viewport maps model coordinates to a frame measured in paper millimetres.

## Trace one edit

1. **Start a command.** Find its ID in [appCommands.ts](../src/ui/commands/appCommands.ts). The UI invokes actions from the [store](../src/state/store.ts) and its [slices](../src/state/slices). Tool previews and selections can change without changing the saved model.
2. **Change the model.** A model edit runs on a copy-on-write draft in [commitDraft.ts](../src/state/commitDraft.ts). The [commit pipeline](../src/core/commitPipeline.ts) resolves dependent geometry and parameters. Unchanged records retain their identity, which lets undo history and derived geometry share data. Use the store’s commit path for persistent edits.
3. **Draw the result.** The [2D viewport](../src/render/Viewport2D.tsx) and [3D viewport](../src/render/Viewport3D.tsx) consume the model. Check [view calculations](../src/core/view) when sections or elevations differ from the model. Check [export](../src/core/export) when a viewport looks right but a PDF or SVG differs.
4. **Save and reopen.** [Serialization](../src/core/persistence/serialize.ts) handles whole projects, individual models and older formats. [saveProject.ts](../src/state/saveProject.ts) submits the project with its base version. A conflict returns HTTP 409 so the user can reload or save a copy.

To follow a real case, run `npm test -- tests/docRoundTrip.test.ts`. The [example house](../examples/demo.json) deliberately uses an older format so loading it exercises migrations. [Its generator](../scripts/examples/demo.mjs) records where the geometry came from.

## Where to work

| If you are changing | Start here | Check |
| --- | --- | --- |
| Solid operations or mesh algorithms | [Geometry blocks](../src/core/blocks/README.md) and [registration](../src/render/blocks/install.ts) | [Block tests](../tests/blocks) |
| Model properties or file versions | [SceneModel](../src/core/types.ts) and [persistence](../src/core/persistence) | [Schema checks](../tests/schemaBumpCheck.test.ts) |
| PDF underlays | [PDF import](../src/state/pdfReference.ts), [paths](../src/state/pdfVector.ts) and [pictures](../src/state/pdfPictures.ts) | [Generated PDF tests](../tests/pdfPictures.test.ts) |
| Accounts, projects or conflicts | [Project selection](../src/state/projects.ts), [Worker](../worker/index.ts) and [permissions](../worker/logic.ts) | [Save safety](../tests/workerSaveSafety.test.ts) |

Keep geometry and persistence independent of React, the DOM and network access. The [architecture test](../tests/architecture.test.ts) tracks imports and cycles. Run `node scripts/health/arch-health.mjs layers` for the dependency report.

## Two ways to run

In development, [Vite middleware](../vite.config.ts) stores versions under `dev-saves/`. This mode needs no accounts. With the [Worker](hosting.md), static files come from `dist/` and SQLite-backed Durable Objects store project versions. The default object holds accounts and the shared demo. Account projects are selected using the signed-in user and project header. The Worker checks permissions independently of UI controls.
