# Ownplan · Alpha 1

Ownplan is a browser-based CAD and BIM editor. Draw a plan, change a dimension and see the model update. Place plans, sections, elevations and schedules on sheets for printing.

**Early alpha · v0.1.0-alpha.1** · [Watch a 22-second roof edit](docs/media/roof-pitch.mp4) · [Release notes](CHANGELOG.md) · [Report a bug](https://github.com/DavorPetranovic/ownplan-source/issues/new/choose)

![A roof plan with pitch labels above the same L-shaped building in 3D](docs/media/roof-plan.jpg)

Start with the examples or a copy of a project. Keep backups and check dimensions, drawings and exports independently. File formats and tools can change during the alpha.

**Ownplan is source-available.** Personal use is free. For business or organisational use, the whole group must have **less than USD 10 million in revenue and fewer than 100 staff** to qualify for free use. Reaching either limit requires a paid licence. [Read the terms](LICENSE) before using or distributing the software.

**Contact us for commercial pricing** at [hello@ownplan.org](mailto:hello@ownplan.org).

## Run locally

Use Node.js 22.16.0 (see [.node-version](.node-version)), npm and a desktop browser with WebGL 2. Extract the source ZIP and open a terminal in the directory containing `package.json`. If you prefer Git, clone this repository and use its root directory.

```sh
npm ci
npm run dev
```

Keep the terminal open and use the URL Vite prints, usually [localhost:5173](http://localhost:5173/). Close the welcome panel if it appears. A fresh checkout starts empty. The editor works locally without an account, API keys or a plant library.

### Change a roof in under a minute

1. Append `?demo=roofplan` to the local URL, or [open the roof example on port 5173](http://localhost:5173/?demo=roofplan).
2. Click the roof in the lower 3D view. In the left panel, change **Pitch** from **25°** to **45°** and press **Enter**.
3. Check the new pitch labels in the plan and the higher ridge below. Try **Undo**, then **Redo**.

Use `?demo=stairs` for four stair layouts or `?demo=sheets` for a drawing sheet. These links create fresh examples whenever you reload. Remove the query string to reopen your latest local save.

![Four stair configurations drawn in plan and shown in 3D](docs/media/stairs.jpg)

## Try the example house

Open the local URL without a query string. Click **Load** and select [examples/demo.json](examples/demo.json). Open the **Model** and **Reference** spaces to compare the fictional house and survey. Make an edit, click **Save**, then reload the page to check that it persists.

Local saves go into `dev-saves/`. The dev server restores the newest version and keeps earlier saves. Keep the server on your own machine. Its local file and save APIs have no account checks. Press **Ctrl+C** in the terminal to stop it.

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

If you offer Ownplan as a service, both you and each customer organisation must qualify independently or have a separate licence. An infrastructure provider supplying only compute, storage or delivery on a customer's behalf is exempt for that activity. Davor Petranovic offers commercial licences through [hello@ownplan.org](mailto:hello@ownplan.org).

Bundled dependencies retain their own licences, listed in [third-party notices](THIRD-PARTY-NOTICES.md). Hosted projects, user uploads and separately licensed plant packs are outside this repository.
