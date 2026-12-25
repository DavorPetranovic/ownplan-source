# Ownplan · Alpha 1

Ownplan is a browser-based CAD and BIM editor. Draw a plan, change a dimension and see the model update. Place plans, sections, elevations and schedules on sheets for printing.

**Early alpha · v0.1.0-alpha.1** · [Explore the demo house](https://app.ownplan.org/) · [Watch the 45-second walkthrough](docs/media/farnsworth-house.mp4) · [Release notes](CHANGELOG.md) · [Report a bug](https://github.com/DavorPetranovic/ownplan-source/issues/new/choose)

[![Farnsworth House in Ownplan’s 3D editor, looking up the terrace steps towards the glass entrance](docs/media/farnsworth-terrace.jpg)](https://app.ownplan.org/)

## Explore Farnsworth House

[Open the live demo](https://app.ownplan.org/) in a desktop browser and choose **See the demo** if the welcome panel appears. You can explore the house without an account.

1. In **Views → 3D**, open **Lower terrace to the steps**. Follow the two flights of steps from the lawn to the entrance.
2. Switch to **Living area to the river** to look back out through the glass walls.
3. In **Sheets**, open **A101 Plan** to trace the route from the terrace into the house. Open **A301 Sections** and look at **Section C** to see how the steps connect the two levels.

![Sheet A301 in Ownplan showing three sections through Farnsworth House, with the terrace steps in Section C](docs/media/farnsworth-sections.jpg)

The hosted house is view-only. The [local example](#open-the-local-example) is a separate, editable house and survey included with the source.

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

### Open the local example

1. Click **Load** and select [examples/demo.json](examples/demo.json) from the extracted folder.
2. Switch between **Model** and **Reference** to compare the fictional house with its site survey.
3. Make an edit, click **Save**, then reload the page to reopen your work.

For more examples, append `?demo=stairs` to the local URL for [four stair layouts](docs/media/stairs.jpg) or `?demo=sheets` for a drawing sheet. These examples start fresh on every reload. Remove the query string to reopen your latest local save.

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
