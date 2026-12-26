# Ownplan releases

## v0.1.0-alpha.1 · Early alpha

[Explore Farnsworth House](https://app.ownplan.org/) in Ownplan. Walk up the terrace steps in 3D, then find them on the floor plan and in Section C. The [45-second walkthrough](docs/media/farnsworth-house.mp4) follows the house from the lawn to the living room and shows how the model appears on the drawing sheets.

The hosted demo is view-only. To edit and save a project, [run Ownplan locally](README.md#run-locally) and open the separate house and survey included with the alpha.

### What's included

- A local CAD and BIM editor with linked plans, 3D models, elevations, sections and drawing sheets.
- A fictional [house and survey](examples/demo.json), plus stair and drawing sheet examples.
- DXF, PDF and image references, PDF and SVG output, and optional [self-hosted storage](docs/hosting.md).
- The version in **Help → About This Build**, including when you use the source ZIP.

### What to expect

This is a source distribution. Use Node.js 22.16.0 and a desktop browser with WebGL 2. Installation requires npm. Online accounts and shared projects need a separately configured Worker. The downloadable examples exclude separately licensed plant libraries.

Use sample geometry or copies of your work. Keep independent backups before trying a newer build. Check dimensions and exported sheets before relying on them. Save formats and tools can change during the alpha.

### Feedback and terms

The most useful reports include the shortest steps to reproduce a drawing, display, save or export problem. Share invented geometry only. See [contributing](CONTRIBUTING.md) and [private security reporting](SECURITY.md).

**Free for personal use and small and medium-sized businesses**\*

\* Businesses and organisations qualify if their whole group has fewer than 100 staff and less than USD 10 million in gross revenue over the past 12 months. At either limit, a separate paid licence is required. [Source-available licence](LICENSE) · [Questions](mailto:hello@ownplan.org)
