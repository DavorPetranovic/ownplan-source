# Vendored: three-edge-projection (ProjectionGenerator only)

- **Source:** https://github.com/gkjohnson/three-edge-projection
- **Commit:** `59a0a452c378a84f250c835804eecd14fee703f0` (v0.0.10 line, vendored 2026-07-10)
- **License:** MIT (see `LICENSE` in this directory)

## Why vendored (not an npm dependency)

The package is pre-release (v0.0.10), GitHub-only at a version matching our stack,
and its **async API is broken** under our dependency versions (three 0.169 /
three-mesh-bvh 0.9.11 vs its `^0.155` / `^0.6` peer locks): `generateAsync` relies
on `requestAnimationFrame` scheduling plus an `options.signal.throwIfAborted` that
current three-mesh-bvh never supplies. The **sync `*generate()` iterator works**
and is all we use — Ownplan drives it in its own chunked scheduler
(`src/render/projection/`). Vendoring pins us to a verified-good snapshot and
avoids `--legacy-peer-deps` in the deploy build.

## What is included / excluded

Included: `ProjectionGenerator` (hidden-line-removal visible-edge projection) and
its transitive utils + `EdgeGenerator`.

Excluded: `SilhouetteGenerator` / `PlanarIntersectionGenerator` (they pull in
`clipper2-js`, and the triangle-union silhouette approach measured too slow —
~1.25 s at 14k tris), the `webgpu/` + `worker/` variants, and
`MeshVisibilityCuller`.

## Local modifications

Files are verbatim from the commit above, except:

- `EdgeGenerator.js` + `ProjectionGenerator.js`: BVH option `maxLeafSize` renamed
  to `targetLeafSize` (the name three-mesh-bvh ≥0.8 expects; the old name only
  triggered a per-solid console deprecation warning — same behavior).
- `ProjectionGenerator.js`: **`heightOffset` made configurable** (on both
  `ProjectionGenerator` and `ProjectedEdgeCollector`, threaded into
  `LineObjectsBVH`; upstream-compatible default 1e3). Upstream hardcodes how far
  above an edge an occluding triangle may sit and still pair in the BVH walk to
  1e3 world units — a unit-scale assumption that **silently disables occlusion**
  in mm-unit models (an occluder more than ~1 m above an edge never pairs, so
  nothing gets trimmed). Ownplan sets it to the projected scene's height span in
  `src/render/projection/hlr.ts`.

- **Boundary rule** (`tolerance`, `depthTolerance`, 2026-11-09, stream
  `hlr-boundary`). Two new options (world
  units) on `ProjectionGenerator` and `ProjectedEdgeCollector`: `tolerance`
  (plan, default 0) and `depthTolerance` (depth, default null = same as
  `tolerance`). At 0 the output is upstream's exactly (same segment sets on
  every committed HLR fixture). Ownplan sets them in
  `src/render/blocks/hidden-line-projection/threeEdgeProjection.ts`:
  `tolerance` = 16 float32 ulp at the largest input coordinate
  (`boundaryTolerance`), `depthTolerance` = 2 ulp (`boundaryDepthTolerance`),
  both with a floor of 1e-6. They do two things:
  - *Depth (F2):* an occluder hides an edge only where it lies more than
    `depthTolerance` above it (`trimToBeneathTriPlane.js` takes a
    `depthTolerance` that lowers the plane; `bvhcastEdges.js` applies the same
    margin to its two fast paths). Upstream compared at 1e-16, so a face
    0.0004 mm (about 0.2 ulp) above a crease of an interpenetrating body hid
    the crease.
  - *Shared edges (F1):* upstream treats a point on an occluder's boundary as
    uncovered, so an edge running exactly beneath the shared edge of two
    occluding triangles was never trimmed. When an edge's plan runs along one
    edge of an occluding triangle (both ends within `tolerance`), and no
    ordinary overlap was found, `bvhcastEdges.js` records the covered range
    on that triangle's side (`appendSideOverlap`); `ProjectionGenerator.js`
    hides the ranges covered on both sides (`appendBothSidesOverlaps`)
    before it splits the edge. An edge beneath an occluder's outline (one
    side covered) stays drawn, so a box still draws its top and bottom edges
    (the duplicates, F3, are unchanged).
  `LineObjectsBVH.js` pads each line's plan bounds by `tolerance` so a
  triangle edge within it still pairs. Segment order is unchanged. The
  generator still yields where it did (cooperative step profile unchanged).

  What the depth margin costs, and why it is kept at 2 ulp:
  - Hidden geometry less than `depthTolerance` beneath a face is drawn. The
    margin grows with the distance from the origin: 0.0078 mm for a model
    within 32 m of the origin, 0.125 mm at a site offset of 1e6 mm, 16 mm at
    1e8 mm (where float32 positions only resolve 8 mm anyway). An earlier
    draft used 16 ulp for both rules, which drew a box outline 0.5 mm under
    a plate at a 1e6 mm offset.
  - Where an edge dives beneath a face at slope s, the piece within the
    margin, about `depthTolerance / s` long, stays visible. On the committed
    fixtures this adds at most 0.0029 mm outside the F1/F2 fixtures; inside
    them, stubs of 0.1 to 0.25 mm remain where nearly coplanar bodies meet
    (the 16 ulp draft left 0.08 to 0.10 mm corner stubs and 1.9 mm
    collinear overshoots).

Type declarations for the small API surface we use live in
`ProjectionGenerator.d.ts` (ours, hand-written). If you edit a vendored file,
record the change here.

## Coordinate convention (important)

The generator projects **along +Y onto the XZ plane** (three.js "up"). Ownplan's
plan is a **Z-up world projected onto XY**. The adapter in
`src/render/projection/hlr.ts` maps our `(x, y, z)` → generator `(x, z, y)` on
input and generator `(x, _, z)` → our `(x, y)` on output. Do not feed Ownplan
geometry to the generator directly.
