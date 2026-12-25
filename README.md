# Ownplan

Ownplan is a browser-based CAD and BIM editor. Draw a plan, build a 3D model, then place plans, sections, elevations and schedules on sheets. You can start with plain geometry and link edges later using named distances and variables.

**Ownplan is source-available.** Personal use is free. For business or organisational use, the whole group must have **less than USD 10 million in revenue and fewer than 100 staff** to qualify for free use. Reaching either limit requires a paid licence. [Read the terms](LICENSE) before using or distributing the software.

**Contact us for commercial pricing** at [hello@ownplan.org](mailto:hello@ownplan.org).

## Try the example house

Use Git, Node.js 22.16.0 (the version in [.node-version](.node-version)) and npm. From the repository root, run

```sh
npm ci
npm run dev
```

1. Open the local URL Vite prints, usually [localhost:5173](http://localhost:5173). Use a desktop browser with WebGL 2 for 3D.
2. Click **Load** in the toolbar and select [examples/demo.json](examples/demo.json). The example contains a fictional two-storey house and survey. A fresh checkout starts empty.
3. Open the **Model** and **Reference** spaces to compare the building and survey. Make an edit, click **Save**, then reload the page to check that it persists.

Local saves go into `dev-saves/`. The dev server restores the newest version and keeps earlier saves. Keep the server on your own machine. Its local file and save APIs have no account checks. You can work locally without a cloud account, API keys or a plant library.

## What you can do

- Draft with lines, arcs, polylines, text, dimensions and hatches. Trace over DXF, PDF or image references.
- Model walls, slabs, doors, windows, roofs and stairs. Create solids with extrusions, revolves, sweeps and booleans, or import GLB, OBJ and STL geometry.
- Prepare drawings with hidden-line removal, title blocks and schedules. Export to PDF or SVG.
- Review drawings with markups, corrections and issue records. The optional Cloudflare Worker adds accounts and online projects.

## Develop

| Command | Purpose |
| --- | --- |
| `npm run dev:stable` | Run the editor without hot reload during manual testing. |
| `npm test -- tests/docRoundTrip.test.ts` | Run one set of save and reload tests. |
| `npm test` | Run the complete Vitest suite. Use `npm test -- --maxWorkers=4` on a smaller machine. |
| `npm run typecheck` | Check the editor, tests and Worker. |
| `npm run build` | Write the production frontend to `dist/`. |
| `npm run notices:check` | Compare third-party notices with a fresh production bundle. |
| `npm run leaks:check` | Check the Git index for local files and common secret formats. |

See the [architecture guide](docs/architecture.md) to trace an edit from a command to a drawing. The [contributing guide](CONTRIBUTING.md) covers bug reports, testing and pull requests. Please follow the [code of conduct](CODE_OF_CONDUCT.md) and [report security issues privately](SECURITY.md).

For online storage, read [Running the Worker](docs/hosting.md). To automate 3D images on sheets, see [Taking sheet pictures](docs/sheet-pictures.md).

## Licence

The [Ownplan Source Available Licence 1.0](LICENSE) counts worldwide group revenue over the preceding twelve months and current staff headcount, including part-time employees and regular individual contractors. A 20-person firm with USD 10 million in revenue needs a paid licence. So does a firm with USD 2 million in revenue and 100 staff.

Qualifying users can modify and redistribute Ownplan with corresponding source, change notices and the same licence, including both limits. Your drawings, models and exports remain yours.

Bundled dependencies retain their own licences, listed in [third-party notices](THIRD-PARTY-NOTICES.md). Hosted projects, user uploads and separately licensed plant packs are outside this repository.
