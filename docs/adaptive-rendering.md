# Adaptive 3D rendering

**Automatic** aims for responsive navigation and editing, with a target of 60 fps and faster reductions below roughly 30 fps. Actual speed depends on the scene, the hardware and the display. Each live view learns independently.

- During orbit, pan, zoom or a change to the model, the renderer scales the drawing buffers. High starts at 82% of each dimension and Laptop starts at 55%. The other steps are 68% and 42%. The canvas, model coordinates, selection tools and snap distances keep their normal sizes.
- Moving frames use simpler vegetation, half-resolution ambient occlusion when enabled, and omit screen-space reflections. At 68% or below, the renderer also reuses available sun shadow maps, limits glass to one planar reflection, thins grass further and reduces the full-detail triangle budget for imports already using distance-based detail. Selected imports stay at full detail.
- After 160 ms without camera or model changes the next frame uses full resolution and the normal effects for the chosen profile. A timer requests that frame even on an idle canvas. The profile's existing limits still apply. For example, Laptop omits bloom. Still pictures for sheets and hidden warm-up views bypass adaptive scaling.
- Manual **High** and **Laptop** keep their fixed behaviour. On phones the existing Laptop limit still applies.

The controller samples time from a moving frame until the next browser animation callback. This includes scheduling and other work on the page. It avoids treating a pause between input events as a slow draw. During each eight-sample window it steps down on five samples above 20 ms or three above 33 ms. Recovery takes six consecutive windows with at least seven samples at or below 17.5 ms each. A pause clears these counters and retains the learned step.

## Repeat the Farnsworth House benchmark

1. Start a local development server with `npm run dev:stable -- --host 127.0.0.1`. Append `?bench=orbit` to the printed URL.
2. Open an authorised local copy of Farnsworth House with its plant assets. Use one 3D view, **South lawn, the maple**, with the saved afternoon lighting and detailed plants. Select **Automatic**. Wait for loading to finish and close any dialogs. The benchmark can also run on another project. Project files and plant assets are excluded from this benchmark code.
3. Click **Benchmark 3D view** and leave the window visible and untouched. Repeat three times with the same view and drawing buffer size. Compare the median run and inspect the 95th percentile for slow frames. Check the reported profile, scale counts and glass mesh size before comparing runs.

The development tool warms up for 24 frames and orbits through ±0.24 radians over 90 frames. A one-pixel WebGL readback waits for the GPU on each frame. The reported fps uses browser frame intervals. The orbit timings measure the draw and readback. These measurements include synchronisation overhead and exclude loading and the initial shader warm-up. They cannot predict every interactive frame or input latency.

The tool waits at least 500 ms and checks full resolution before measuring ten settled frames. It restores the camera and frame loop. It also moves one element 10 mm at a time on a detached copy of the largest visible mesh carrying glass classifications. This measures the classifier alone. It excludes model updates and redraws.

### Reference measurements

Windows, GeForce RTX 4080 SUPER, ANGLE D3D11, 2110 × 1246 browser window, 1436 × 1152 drawing buffer. Each row summarises three runs. Frame times are medians of each run's corresponding statistic.

| Renderer | Orbit fps range | Median draw | 95th percentile draw | Median settled draw |
| --- | ---: | ---: | ---: | ---: |
| Original High on Automatic | 40.6–41.9 | 23.7 ms | 25.1 ms | 19.6 ms |
| Adaptive, 82% moving | 60.0–62.4 | 15.8 ms | 16.9 ms | 19.5 ms |

All runs settled at 100%. On the same machine a 3840 × 2160 window with a 3166 × 2066 buffer produced 53.7–54.3 fps across two runs at 55% moving. Returning to the smaller window brought moving resolution back through 68% to 82%. These are reference measurements on one desktop GPU.

## Regression tests and timing checks

The house has nine visible meshes with glass classifications in this view. The largest sampled mesh had 3,679 vertices. The synthetic glass tests cover a much heavier case, with 496,800 vertices across 300 curved elements. Editing one should cause one cache miss. An unchanged read should cause zero. A translated 4,000-pane facade should reuse the classification, and deformation should change it. CI checks these results on every run. The classifier still reads the vertex data to detect changes.

Run the original timing limits separately on an idle machine. In PowerShell use

```powershell
$env:OWNPLAN_BENCHMARK = '1'
npm test -- --maxWorkers=1 --disableConsoleIntercept tests/mirrorSheets.test.ts
Remove-Item Env:OWNPLAN_BENCHMARK
```

The test reports the three-call batch time, median and 95th percentile of 30 edits, and scaling from 500 to 4,000 panes. The three-call limit remains the larger of 50 ms and half the initial batched time. This tests CPU throughput on a large batch. It is independent of the live frame target.

The rendering tests also cover the scale limits, delayed recovery, idle redraw, per-view isolation, manual choices and picture bypass. Existing picking, terrain, planting, shadow, PDF and other timing limits are unchanged. For those workloads, compare timings on matched machines before changing a limit.
