/**
 * Live **section display** (Sections stages 2-3). When the active view is a
 * section (a `View` with `sectionLineId`), the 2D pane swaps the plan for
 * this: cut regions filled as poché (material colour) with heavy outlines,
 * beyond geometry as true hidden-line-removed edges (cached + rAF-sliced —
 * the same vendored HLR engine and scheduler the plan view uses for
 * revolves/sweeps/lofts, reused unchanged; see `sectionBeyondHlrMeshes`), and
 * a dashed storey datum line per level. The beyond BODIES also still render
 * as opaque raster surfaces (depth-mapped, nearer occludes farther) so solids
 * read as solid even in the instant before the first HLR result lands.
 * The model is read-only here (the plan pick/marquee overlays are gated off
 * while this shows); the Dimension and Text tools place annotations hosted
 * on the view (v86, `SectionAnnoToolOverlay`), snapping to the linework this
 * component publishes (`setSectionSnapGeometry`). The view's renovation
 * filter hides solids or draws them in the override look.
 *
 * Coordinates map straight onto the plan canvas: section (h, v) → canvas
 * (x, y) (the ObjectElevation2D convention). On activation the canvas's
 * camera is fitted to the section bounds; leaving the section, CameraSync
 * brings back the plan camera this canvas last showed, so switching into and
 * out of a section never loses the user's plan position.
 */
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Line, Html } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import {
  buildSectionScene,
  sectionSegmentsShown,
  datumLabel,
  ELEVATION_GROUND_INK,
  NATURAL_GROUND_LABEL,
  groundCaptionPoint,
  projectOpeningLines,
  resolveViewSettings,
  sectionBeyondHlrMeshes,
  sectionGlass,
  sectionGlassDrawing,
  glassKey,
  shownSectionPlants,
  sectionOpeningLines,
  sectionCutHatches,
  splitBeyondByStatus,
  sectionBodiesShown,
  sectionCutPaint,
  sectionCutPens,
  type SectionLine,
  type Id,
  groundPocheRings,
  modelDash,
} from '@core/index';
import { useRenoContext } from '../useRenoContext';
import { useDisplayPrefs } from '@state/displayPrefs';
import { setSectionSnapGeometry } from './sectionSnapGeometry';
import { PHONE } from '@state/phone';
import { useStore, type AppState } from '@state/store';
import { tileViewpoint } from '@state/slices/tiles';
import { useTileId } from '../tileContext';
import { useHlrPlanSegments, pruneHlrCache, hlrLiveIds } from '../projection/hlrCache';
import { COLORS } from '../edgeStyle';
import { SectionPlants2D } from './SectionPlants2D';
import { useBooleanEngineTick } from '../useBooleanEngineTick';
import { takeSectionCameraHanded } from '../cameraBridge';
import { SectionEnvelope2D } from './SectionEnvelope2D';

const Z_FILL = -0.5;
const Z_GROUND = -0.52; // terrain ground poché — just behind solid cut fills
const Z_GLASS = -0.54; // the tint of see-through glass: over the bodies, under every fill
const Z_BEHIND = -0.03; // lines seen through glass, under the beyond linework
const Z_HATCH = -0.3; // material hatch — over the poché, under every line
const Z_HLR = -0.02; // HLR beyond linework — above the datum, below cut ink
const Z_CUT = 0.1; // cut outlines above beyond linework
const Z_DATUM = -0.05;
const CUT_LINE = '#0f172a'; // near-black — the heaviest ink on the drawing
const DEFAULT_POCHE = '#aab6c4'; // solids without a material (reads as poché)
const GROUND_POCHE = '#d9cfbe'; // earth below a terrain's cut profile
const BODY_COLOR = '#ffffff'; // beyond bodies: opaque paper-white surfaces
const LEVEL_COLOR = '#94a3b8';
// Beyond depth → camera depth: bodies live at z = BODY_Z0 − w·DEPTH_K, all
// behind the 2D ink layers (≤ −1) but inside the camera's far plane for any
// plausible section depth. Only depth ORDER matters for occlusion.
const BODY_Z0 = -1;
const DEPTH_K = 0.001;
const bodyZ = (w: number): number => BODY_Z0 - w * DEPTH_K;

/** The section line a tile's view cuts along (S6: the tile's own view), or null for a plan. */
export const tileSectionLine = (
  s: Pick<AppState, 'tiles' | 'model' | 'activeLevelId' | 'activeViewId'>,
  tileId: string | null,
): SectionLine | null => {
  const viewId = tileViewpoint(s, tileId).viewId;
  const view = viewId ? s.model.views[viewId] : null;
  return (view?.sectionLineId && s.model.sectionLines[view.sectionLineId]) || null;
};

/**
 * The section line this tile shows, or null when it should show the plan.
 * `tileId` names the tile when the caller sits outside the tile's context.
 */
export const useActiveSectionLine = (tileId?: string | null): SectionLine | null => {
  const ctx = useTileId();
  const id = tileId === undefined ? ctx : tileId;
  return useStore((s) => tileSectionLine(s, id));
};

/**
 * Frame the section once per activation (lineId dep). It stands down when
 * the canvas was handed a known camera for the section it opened on (a
 * parked or session camera, CameraSync marks it), or when the section view
 * has a saved camera of its own (CameraSync takes it). Going back to the plan
 * is CameraSync's: it keeps each coordinate space's camera per canvas.
 */
export const CameraFit = ({ lineId, bounds }: { lineId: Id; bounds: { hMin: number; hMax: number; vMin: number; vMax: number } | null }) => {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as { target: THREE.Vector3; update: () => void } | null;
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  const tileId = useTileId();

  // How this activation went: once it stood down, a later controls instance
  // (drei rebuilds them) must not fit over the handed camera, which CameraSync
  // re-applies to the new controls.
  const outcome = useRef<{ lineId: Id; stood: boolean } | null>(null);
  useEffect(() => {
    // Waits for a laid-out canvas (a 0 x 0 canvas would fit to zoom 0).
    if (!controls || size.width === 0 || size.height === 0) return;
    if (outcome.current?.lineId === lineId && outcome.current.stood) return;
    const st = useStore.getState();
    const viewId = tileViewpoint(st, tileId).viewId;
    if (takeSectionCameraHanded(camera) || (viewId && st.model.views[viewId]?.camera)) {
      outcome.current = { lineId, stood: true };
      return;
    }
    outcome.current = { lineId, stood: false };
    const b = bounds ?? { hMin: 0, hMax: 10000, vMin: 0, vMax: 5000 };
    const w = Math.max(1000, b.hMax - b.hMin);
    const h = Math.max(1000, b.vMax - b.vMin);
    const cx = (b.hMin + b.hMax) / 2;
    const cy = (b.vMin + b.vMax) / 2;
    const zoom = Math.min(size.width / (w * 1.25), size.height / (h * 1.25));
    camera.position.set(cx, cy, 100);
    (camera as THREE.OrthographicCamera).zoom = zoom;
    camera.updateProjectionMatrix();
    controls.target.set(cx, cy, 0);
    controls.update();
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineId, controls, size.width > 0 && size.height > 0]);
  return null;
};

export const SectionView2D = () => {
  const line = useActiveSectionLine();
  const tileId = useTileId();
  const model = useStore((s) => s.model);
  // The tile's view's opening lines (its own, else the project's).
  const linesMode = useStore((s) => {
    const viewId = tileViewpoint(s, tileId).viewId;
    const view = viewId ? s.model.views[viewId] : undefined;
    return view ? resolveViewSettings(view, s.model).openingLines : projectOpeningLines(s.model);
  });
  // The view's drawing scale sets the hatch density (G23), as on the sheet.
  const scale = useStore((s) => {
    const viewId = tileViewpoint(s, tileId).viewId;
    const view = viewId ? s.model.views[viewId] : undefined;
    return view ? resolveViewSettings(view, s.model).scale : 100;
  });
  // Whether the view shows what stands behind glass (v128).
  const seeThrough = useStore((s) => {
    const viewId = tileViewpoint(s, tileId).viewId;
    const view = viewId ? s.model.views[viewId] : undefined;
    return !!view && resolveViewSettings(view, s.model).seeThroughGlass;
  });
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const levels = useMemo(() => Object.values(model.levels).filter((l) => l.showInSections !== false), [model.levels]); // v110: shown storeys
  // The renovation filter applies here as on plans (v86).
  const reno = useRenoContext();

  // Solid op targets cut once the CSG engine is ready (re-derive then).
  const engineTick = useBooleanEngineTick();
  const scene = useMemo(
    () => (line ? buildSectionScene(model, line, hiddenLayerIds, reno) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [line, model, hiddenLayerIds, reno, engineTick],
  );

  // Evict cache entries for section lines that no longer exist (and never
  // stomp Projections2D's plan-solid entries — `hlrLiveIds` unions both).
  useEffect(() => {
    pruneHlrCache(hlrLiveIds(model));
  }, [model]);

  // Every beyond body, combined into ONE mesh array: the vendored HLR engine
  // treats one `meshes` argument as a single BVH scene, so occlusion resolves
  // ACROSS solids (a near wall hides a farther one), not just within one.
  const hlrMeshes = useMemo(
    () => (scene ? sectionBeyondHlrMeshes(scene.bodies) : []),
    [scene],
  );
  // Cached + rAF-sliced (hlrCache.ts) — the SAME machinery Projections2D uses
  // for plan HLR, keyed by the section LINE's id (not a solid id): moving the
  // line or editing any beyond geometry changes the content hash and
  // recomputes; anything else is a cache hit.
  const beyondSegments = useHlrPlanSegments(line?.id ?? '', hlrMeshes);

  // See-through glass (v128): a second, smaller hidden-line pass of what stands behind the panes.
  const behindMeshes = useMemo(() => (scene && seeThrough ? sectionGlass(scene.bodies).meshes : []), [scene, seeThrough]);
  const behindSegments = useHlrPlanSegments(glassKey(line?.id ?? ''), behindMeshes);
  const glass = useMemo(
    () => (scene && seeThrough ? sectionGlassDrawing(scene, behindMeshes.length ? behindSegments : null) : null),
    [scene, seeThrough, behindMeshes, behindSegments],
  );
  const glassFills = useMemo(
    () =>
      (glass?.fills ?? []).map(({ color, region }) => ({
        color,
        geometry: new THREE.ShapeGeometry(
          region.map((p) => {
            const shape = new THREE.Shape(p.outer.map(([h, v]) => new THREE.Vector2(h, v)));
            for (const hole of p.holes) shape.holes.push(new THREE.Path(hole.map(([h, v]) => new THREE.Vector2(h, v))));
            return shape;
          }),
        ),
      })),
    [glass],
  );
  const glassLineSets = useMemo(
    () =>
      (glass?.lines ?? []).map(({ color, segments }) => {
        const positions = new Float32Array(segments.length * 6);
        segments.forEach(([a, b], i) => positions.set([a[0], a[1], Z_BEHIND, b[0], b[1], Z_BEHIND], i * 6));
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        return { color, geometry };
      }),
    [glass],
  );
  useEffect(() => () => glassFills.forEach((f) => f.geometry.dispose()), [glassFills]);
  useEffect(() => () => glassLineSets.forEach((f) => f.geometry.dispose()), [glassLineSets]);

  // Plants and planting areas: light outlines, hidden lines already taken out in core (sectionPlants.ts).
  const plants = useMemo(() => (scene ? shownSectionPlants(scene, seeThrough) : []), [scene, seeThrough]);

  // Beyond lines as pairs, split by renovation look (v86): the lines of a
  // solid under an override draw in that look, the rest plain.
  const beyondSplit = useMemo(() => {
    if (!beyondSegments || beyondSegments.length === 0 || !scene) return null;
    const pairs: [[number, number], [number, number]][] = [];
    for (let i = 0; i < beyondSegments.length; i += 4)
      pairs.push([[beyondSegments[i], beyondSegments[i + 1]], [beyondSegments[i + 2], beyondSegments[i + 3]]]);
    return splitBeyondByStatus(scene, sectionSegmentsShown(pairs, scene));
  }, [beyondSegments, scene]);

  // Beyond linework at a fixed depth — HLR already resolved occlusion, so no
  // per-edge depth test is needed (unlike the raster bodies below).
  const beyondGeometry = useMemo(() => {
    const plain = beyondSplit?.plain;
    if (!plain || plain.length === 0) return null;
    const positions = new Float32Array(plain.length * 6);
    plain.forEach(([a, b], i) => {
      positions.set([a[0], a[1], Z_HLR, b[0], b[1], Z_HLR], i * 6);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return g;
  }, [beyondSplit]);

  // Opening lines of the doors and windows beyond (v81), above the beyond
  // linework; occlusion is resolved in core, so they draw at a fixed depth.
  // Solid where a panel opens toward the viewer, dashed where it opens away.
  const openingLines = useMemo(
    () => {
      if (!line || !scene || linesMode === 'off') return null;
      const ol = sectionOpeningLines(model, line, linesMode, scene, hiddenLayerIds, reno);
      // An elevation marker's crop (v84) and the ground line trim them like the drawing.
      return { solid: sectionSegmentsShown(ol.solid, scene), dashed: sectionSegmentsShown(ol.dashed, scene) };
    },
    [line, scene, model, linesMode, hiddenLayerIds, reno],
  );

  // What the annotation tools snap to in this tile (v86): the drawn lines
  // (cut outlines, beyond lines, ground line) and the storey datums.
  useEffect(() => {
    if (!scene) {
      setSectionSnapGeometry(tileId, null);
      return;
    }
    const segments: [[number, number], [number, number]][] = [];
    const pushRing = (ring: [number, number][], closed: boolean) => {
      for (let i = 0; i + 1 < ring.length; i++) segments.push([ring[i], ring[i + 1]]);
      if (closed && ring.length > 2) segments.push([ring[ring.length - 1], ring[0]]);
    };
    for (const cut of scene.cuts) {
      for (const r of cut.regions) {
        pushRing(r.outer, true);
        r.holes.forEach((h) => pushRing(h, true));
      }
      cut.chains.forEach((c) => pushRing(c, false));
    }
    if (beyondSplit) {
      segments.push(...beyondSplit.plain);
      for (const g of beyondSplit.styled) segments.push(...g.segments);
    }
    for (const g of glass?.lines ?? []) segments.push(...g.segments);
    for (const p of plants) segments.push(...p.segments);
    if (scene.ground) segments.push(...scene.ground.segments);
    setSectionSnapGeometry(tileId, { segments, datums: levels.map((l) => l.elevation) });
  }, [scene, beyondSplit, glass, plants, levels, tileId]);
  useEffect(() => () => setSectionSnapGeometry(tileId, null), [tileId]);

  // Opaque beyond bodies: slab-clipped surfaces at their mapped depth, ended at the ground where their lines are.
  const bodyGeometries = useMemo(() => {
    if (!scene || !line) return [];
    return sectionBodiesShown(model, line, scene).map(({ solidId, body }) => {
      const positions = new Float32Array(body.positions.length);
      for (let p = 0; p < body.positions.length; p += 3) {
        positions[p] = body.positions[p];
        positions[p + 1] = body.positions[p + 1];
        positions[p + 2] = bodyZ(body.positions[p + 2]);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      g.setIndex(new THREE.BufferAttribute(body.indices.slice(), 1));
      return { solidId, geometry: g };
    });
    // The scene is built from this line and model.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);

  // Poché fills: one ShapeGeometry per cut region (outer + holes); a typed
  // wall fills skin by skin at 1:100 and larger (v96, sectionCutPaint).
  const planScale = useDisplayPrefs((s) => s.planScale);
  const paints = useMemo(() => (scene ? scene.cuts.map((cut) => ({ cut, paint: sectionCutPaint(cut, planScale) })) : []), [scene, planScale]);
  const fills = useMemo(() => {
    const out: { key: string; geometry: THREE.ShapeGeometry; color: string }[] = [];
    for (const { cut, paint } of paints) {
      paint.fills.forEach(({ region, color }, i) => {
        const shape = new THREE.Shape(region.outer.map(([h, v]) => new THREE.Vector2(h, v)));
        for (const hole of region.holes) {
          shape.holes.push(new THREE.Path(hole.map(([h, v]) => new THREE.Vector2(h, v))));
        }
        out.push({ key: `${cut.solidId}:${i}`, geometry: new THREE.ShapeGeometry(shape), color: color ?? DEFAULT_POCHE });
      });
    }
    return out;
  }, [paints]);
  // Skin hatches and skin lines (thin), over the fills and under the cut outline.
  const skinLines = useMemo(() => {
    const flat = (segs: [number, number][][], z: number): THREE.BufferGeometry | null => {
      if (segs.length === 0) return null;
      const pos = new Float32Array(segs.length * 6);
      segs.forEach(([a, b], i) => pos.set([a[0], a[1], z, b[0], b[1], z], i * 6));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      return g;
    };
    const out: { key: string; geometry: THREE.BufferGeometry; color: string; width: number }[] = [];
    for (const { cut, paint } of paints) {
      paint.hatch.forEach((h, i) => {
        const g = flat(h.segments, Z_FILL + 0.01);
        if (g) out.push({ key: `${cut.solidId}:h${i}`, geometry: g, color: h.color, width: 1 });
      });
      const l = flat(paint.lines, Z_CUT - 0.01);
      if (l) out.push({ key: `${cut.solidId}:sl`, geometry: l, color: CUT_LINE, width: 1 });
    }
    return out;
  }, [paints]);
  // Core boundaries draw a little heavier (drei Line: a lineSegments width is always 1 px).
  const coreLines = useMemo(
    () =>
      paints
        .filter(({ paint }) => paint.coreLines.length > 0)
        .map(({ cut, paint }) => ({
          key: `${cut.solidId}:sc`,
          points: paint.coreLines.flatMap(([a, b]): [number, number, number][] => [
            [a[0], a[1], Z_CUT - 0.01],
            [b[0], b[1], Z_CUT - 0.01],
          ]),
        })),
    [paints],
  );
  useEffect(() => () => { for (const s of skinLines) s.geometry.dispose(); }, [skinLines]);

  // Material hatches over the poché (G23): one line set per ink.
  const hatchGeometries = useMemo(() => {
    if (!scene) return [];
    const byInk = new Map<string, number[]>();
    const baseline = scene.bounds ? scene.bounds.vMin - 2000 : undefined; // the ground poché's baseline
    for (const h of sectionCutHatches(model, scene.cuts, scale, baseline)) {
      const list = byInk.get(h.color) ?? [];
      for (const [a, b] of h.segments) list.push(a[0], a[1], Z_HATCH, b[0], b[1], Z_HATCH);
      byInk.set(h.color, list);
    }
    return [...byInk].map(([color, list]) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(list), 3));
      return { color, geometry: g };
    });
  }, [scene, model, scale]);

  // Ground poché: a terrain's cut is an open profile — close it down to a
  // baseline below everything so the earth under the surface reads solid.
  const groundFills = useMemo(() => {
    if (!scene || !scene.bounds) return [];
    const baseline = scene.bounds.vMin - 2000;
    const out: { key: string; geometry: THREE.ShapeGeometry; color: string }[] = [];
    for (const cut of scene.cuts) {
      // A terrain's band or full fill (groundPocheRings); an open cut gives none.
      groundPocheRings(cut, baseline).forEach((ring, i) => {
        const shape = new THREE.Shape(ring.map(([h, v]) => new THREE.Vector2(h, v)));
        out.push({ key: `${cut.solidId}:g${i}`, geometry: new THREE.ShapeGeometry(shape), color: cut.color ?? GROUND_POCHE });
      });
    }
    return out;
  }, [scene]);

  // The pens of the cut outlines, as on the sheet: where two cut bodies touch, the line they share is thin.
  const cutLines = useMemo(() => {
    if (!scene) return [];
    const pens = sectionCutPens(scene.cuts, scale);
    const at = ([h, v]: readonly [number, number]): [number, number, number] => [h, v, Z_CUT];
    return scene.cuts.map((cut, i) => ({
      cut,
      heavy: [
        ...pens[i].outer.filter((o) => o.points.length > 1).map((o) => (o.closed ? [...o.points, o.points[0]] : o.points).map(at)),
        ...cut.chains.map((c) => c.map(at)),
      ],
      thin: pens[i].joints.flatMap(([a, b]) => [at(a), at(b)]),
    }));
  }, [scene, scale]);

  useEffect(
    () => () => {
      beyondGeometry?.dispose();
      for (const bg of bodyGeometries) bg.geometry.dispose();
      for (const f of fills) f.geometry.dispose();
      for (const f of groundFills) f.geometry.dispose();
      for (const h of hatchGeometries) h.geometry.dispose();
    },
    [beyondGeometry, bodyGeometries, fills, groundFills, hatchGeometries],
  );

  if (!line || !scene) return null;
  const b = scene.bounds;
  const pad = b ? Math.max(500, (b.hMax - b.hMin) * 0.08) : 500;

  return (
    <>
      <CameraFit lineId={line.id} bounds={b} />

      {/* Opaque beyond bodies — solids read as solid: nearer surfaces occlude
          farther geometry via the depth buffer; polygonOffset pushes the faces
          just behind their own feature edges so the linework stays crisp. */}
      {bodyGeometries.map((bg) => (
        <mesh key={bg.solidId} geometry={bg.geometry} frustumCulled={false}>
          <meshBasicMaterial color={BODY_COLOR} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
        </mesh>
      ))}

      {/* See-through glass (v128): its tint, and the lighter lines behind it. */}
      {glassFills.map((f) => (
        <mesh key={`glass-${f.color}`} geometry={f.geometry} position={[0, 0, Z_GLASS]}>
          <meshBasicMaterial color={f.color} />
        </mesh>
      ))}
      {glassLineSets.map((l, i) => (
        <lineSegments key={`behind-${i}`} geometry={l.geometry} frustumCulled={false}>
          <lineBasicMaterial color={l.color} />
        </lineSegments>
      ))}

      {plants.length > 0 && <SectionPlants2D plants={plants} lineTypes={model.lineTypes} scale={scale} z={Z_BEHIND} />}

      {/* Ground poché under terrain cut profiles. */}
      {groundFills.map((f) => (
        <mesh key={f.key} geometry={f.geometry} position={[0, 0, Z_GROUND]}>
          <meshBasicMaterial color={f.color} />
        </mesh>
      ))}

      {/* Cut poché fills. */}
      {fills.map((f) => (
        <mesh key={f.key} geometry={f.geometry} position={[0, 0, Z_FILL]}>
          <meshBasicMaterial color={f.color} />
        </mesh>
      ))}
      {/* Wall skins (v96): hatches and skin lines inside the cut. */}
      {skinLines.map((s) => (
        <lineSegments key={s.key} geometry={s.geometry} frustumCulled={false}>
          <lineBasicMaterial color={s.color} />
        </lineSegments>
      ))}
      {coreLines.map((c) => (
        <Line key={c.key} points={c.points} segments color={CUT_LINE} lineWidth={1.6} />
      ))}

      {/* Material hatches over the cut poché. */}
      {hatchGeometries.map((h) => (
        <lineSegments key={`hatch-${h.color}`} geometry={h.geometry} frustumCulled={false}>
          <lineBasicMaterial color={h.color} />
        </lineSegments>
      ))}

      {/* Heavy cut outlines: region loops + open chains (terrain profiles). */}
      {cutLines.map(({ cut, heavy, thin }) => {
        // The cut's line type as the printers draw it: its own pattern, solid when it has none.
        const lt = cut.lineTypeId ? model.lineTypes[cut.lineTypeId] : undefined;
        const dash = lt ? modelDash(lt, scale) : { dashed: false };
        return (
          <group key={cut.solidId}>
            {heavy.map((points, i) => (
              <Line key={i} points={points} color={cut.ink ?? CUT_LINE} lineWidth={2.2} {...dash} />
            ))}
            {thin.length > 0 && <Line points={thin} segments color={cut.ink ?? CUT_LINE} lineWidth={1} {...dash} />}
          </group>
        );
      })}

      {/* Beyond linework: true hidden-line-removed edges (cached, rAF-sliced —
          occlusion already resolved across every beyond solid, so no
          per-edge depth test is needed). Null until the first HLR pass
          lands; the opaque bodies above still read as solid meanwhile. */}
      {beyondGeometry && (
        <lineSegments geometry={beyondGeometry} frustumCulled={false}>
          <lineBasicMaterial color={COLORS.plain} />
        </lineSegments>
      )}
      {beyondSplit?.styled.map((g) => (
        <Line
          key={`reno-${g.status}`}
          points={g.segments.flatMap(([a, c]) => [[a[0], a[1], Z_HLR], [c[0], c[1], Z_HLR]] as [number, number, number][])}
          segments
          color={g.color ?? COLORS.plain}
          lineWidth={1}
          dashed={!!g.lineTypeId}
          dashSize={120}
          gapSize={80}
        />
      ))}
      {openingLines?.solid.length ? (
        <Line points={openingLines.solid.flatMap(([a, c]) => [[a[0], a[1], Z_HLR], [c[0], c[1], Z_HLR]] as [number, number, number][])} segments color={COLORS.plain} lineWidth={1} />
      ) : null}
      {openingLines?.dashed.length ? (
        <Line
          points={openingLines.dashed.flatMap(([a, c]) => [[a[0], a[1], Z_HLR], [c[0], c[1], Z_HLR]] as [number, number, number][])}
          segments
          color={COLORS.plain}
          lineWidth={1}
          dashed
          dashSize={60}
          gapSize={40}
        />
      ) : null}

      {/* An elevation's ground line (v84), captioned when read from the terrain. */}
      {scene.ground && (
        <>
          <Line
            points={scene.ground.segments.flatMap(([a, c]) => [[a[0], a[1], Z_CUT], [c[0], c[1], Z_CUT]] as [number, number, number][])}
            segments
            color={ELEVATION_GROUND_INK}
            lineWidth={2.5}
          />
          {scene.ground.natural && !PHONE && (
            <Html wrapperClass="plan-html" position={[groundCaptionPoint(scene.ground)[0], groundCaptionPoint(scene.ground)[1], Z_CUT]} style={{ pointerEvents: 'none' }}>
              <div className="small" style={{ whiteSpace: 'nowrap', color: ELEVATION_GROUND_INK, transform: 'translate(-100%, -130%)' }}>
                {NATURAL_GROUND_LABEL}
              </div>
            </Html>
          )}
        </>
      )}

      {/* The planning envelope (v93): height plane, breach, finished ground. */}
      {scene.envelope && <SectionEnvelope2D envelope={scene.envelope} />}

      {/* Storey datums: a dashed level line + name across the section; a phone has no room for the names. */}
      {b &&
        !PHONE &&
        levels.map((lv) => (
          <group key={lv.id}>
            <Line
              points={[
                [b.hMin - pad, lv.elevation, Z_DATUM],
                [b.hMax + pad, lv.elevation, Z_DATUM],
              ]}
              color={LEVEL_COLOR}
              lineWidth={1}
              dashed
              dashSize={220}
              gapSize={140}
            />
            <Html wrapperClass="plan-html" position={[b.hMax + pad, lv.elevation, Z_DATUM]} style={{ pointerEvents: 'none' }}>
              <div className="muted small" style={{ whiteSpace: 'nowrap', transform: 'translateY(-50%)' }}>
                {datumLabel(model, lv.name, lv.elevation)}
              </div>
            </Html>
          </group>
        ))}
    </>
  );
};
