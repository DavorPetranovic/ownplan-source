/**
 * One drawing on the on-screen sheet, drawn from the exporter's own SVG
 * chunks (`drawingSvgChunks`): walls, fills, hatches, poché, projections,
 * symbols, markers, annotations, scale bar and north point, exactly as the
 * SVG export prints them (the PDF emitter draws the same core primitives).
 *
 * The chunks are built once per drawing and content: a cache keyed by the
 * model, sheet, viewport, 2D drawings, HLR results and the plan cut switch
 * (all immutable snapshots or plain values) hands back the same string, so
 * pan, zoom and hover never rebuild it, and a second tile showing the same
 * sheet reuses it.
 *
 * HLR linework comes from the same cached, rAF-sliced hooks the canvas uses
 * and reaches the exporter as the export hands its precomputed segments: a
 * section's beyond lines, and a plan's hidden-line projections per job
 * (`precomputePlanProjections` computes the same jobs for File > Export). The
 * plan cut follows View > Plan Cut, as `planPrintOptionsFor` does for export.
 */
import { memo, useMemo, useState } from 'react';
import { useBooleanEngineTick } from '@render/useBooleanEngineTick';
import { useHlrFailed, useHlrPlanSegments, useHlrPlanSegmentsMany } from '@render/projection/hlrCache';
import { useDisplayPrefs } from '@state/displayPrefs';
import { FrameNote, useSeconds } from './FrameNote';
import {
  buildSectionScene,
  drawingSvgChunks,
  hiddenLayerMap,
  isBooleanEngineReady,
  modelViewOf,
  planProjectionJobs,
  projectionJobMeshes,
  renoContext,
  resolveViewSettings,
  sectionBeyondHlrMeshes,
  sectionGlass,
  glassKey,
  type Id,
  type IssueTextContext,
  type ItemDrawings,
  type MeshData,
  type Sheet,
  type SceneModel,
  type Viewport,
  view3dHlrMeshes,
} from '@core/index';

const NO_MESHES: ReturnType<typeof sectionBeyondHlrMeshes> = [];
const NO_JOBS: ReadonlyMap<Id, MeshData[]> = new Map();

interface CacheEntry {
  sheet: Sheet;
  items: ItemDrawings | undefined;
  beyond: Float32Array | null;
  behindGlass: Float32Array | null;
  projections: Record<Id, Float32Array> | undefined;
  planCut: boolean;
  view3d: Record<Id, Float32Array> | undefined;
  issueBySheet: Readonly<Record<Id, IssueTextContext>> | undefined;
  pageH: number;
  engineReady: boolean;
  html: string;
}

/** Per model snapshot, per viewport object: the last chunks built for it. */
const cache = new WeakMap<SceneModel, WeakMap<Viewport, CacheEntry>>();
let builds = 0;

/** How many times drawing chunks were built (tests pin the cache with it). */
export const sheetDrawingBuilds = (): number => builds;

/**
 * The drawing's content as one SVG string (paper mm, y-down; its clip, its
 * clipped content and its marks; the frame and the title line are drawn by
 * the sheet view, which colours them for selection).
 */
export const sheetDrawingHtml = (
  model: SceneModel,
  sheet: Sheet,
  vp: Viewport,
  pageH: number,
  items: ItemDrawings | undefined,
  beyond: Float32Array | null,
  projections?: Record<Id, Float32Array>,
  planCut = false,
  view3d?: Record<Id, Float32Array>,
  issueBySheet?: Record<Id, IssueTextContext>,
  behindGlass: Float32Array | null = null,
): string => {
  let perModel = cache.get(model);
  if (!perModel) {
    perModel = new WeakMap();
    cache.set(model, perModel);
  }
  const hit = perModel.get(vp);
  const engineReady = isBooleanEngineReady();
  if (
    hit &&
    hit.sheet === sheet &&
    hit.items === items &&
    hit.beyond === beyond &&
    hit.behindGlass === behindGlass &&
    hit.projections === projections &&
    hit.planCut === planCut &&
    hit.view3d === view3d &&
    hit.issueBySheet === issueBySheet &&
    hit.pageH === pageH &&
    hit.engineReady === engineReady
  )
    return hit.html;
  builds++;
  const sectionBeyond: Record<Id, Float32Array> | undefined =
    beyond || behindGlass ? { ...(beyond ? { [vp.viewId]: beyond } : {}), ...(behindGlass ? { [glassKey(vp.viewId)]: behindGlass } : {}) } : undefined;
  const html = drawingSvgChunks(model, sheet, vp, pageH, items, sectionBeyond, { frame: false, title: false }, {
    planCut,
    planProjections: projections,
    view3d,
    issueBySheet,
  }).join('');
  perModel.set(vp, { sheet, items, beyond, behindGlass, projections, planCut, view3d, issueBySheet, pageH, engineReady, html });
  return html;
};

/** A drawing's hidden-line work: its lines once they are there, and where it stands until then. */
interface LineWork<T> {
  lines: T;
  state: 'ready' | 'working' | 'failed';
}

const useLineWork = (id: Id, meshes: MeshData[]): LineWork<Float32Array | null> => {
  const lines = useHlrPlanSegments(id, meshes);
  const failed = useHlrFailed(meshes);
  return { lines, state: lines || !meshes.length ? 'ready' : failed ? 'failed' : 'working' };
};

/** Says over the frame that its lines are being worked out: a large 3D view takes half a minute. */
const LinesNote = ({ vp, pageH, failed }: { vp: Viewport; pageH: number; failed: boolean }) => {
  const [from] = useState(() => Date.now());
  const seconds = useSeconds(from);
  return (
    <FrameNote vp={vp} pageH={pageH}>
      {failed ? 'The lines could not be worked out' : `Working out the lines, ${seconds} s`}
    </FrameNote>
  );
};

/** The HLR segments of a section drawing, beyond and behind glass (null for any other drawing, or while they compute). */
const useSectionBeyond = (model: SceneModel, vp: Viewport): LineWork<Float32Array | null> & { behindGlass: Float32Array | null } => {
  const engineTick = useBooleanEngineTick();
  const view = modelViewOf(model, vp);
  const line = view?.sectionLineId ? model.sectionLines[view.sectionLineId] : undefined;
  const { meshes, behind } = useMemo(() => {
    if (!view || !line) return { meshes: NO_MESHES, behind: NO_MESHES };
    const settings = resolveViewSettings(view, model);
    const reno = renoContext(model, resolveViewSettings(view, model).renovationFilterId);
    const { bodies } = buildSectionScene(model, line, hiddenLayerMap(settings), reno);
    return { meshes: sectionBeyondHlrMeshes(bodies), behind: settings.seeThroughGlass ? sectionGlass(bodies).meshes : NO_MESHES };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, view, line, engineTick]);
  // Keyed by the view: two drawings of one line under different filters keep their own segments.
  const key = view?.id ?? vp.id;
  const work = useLineWork(`sheet:${key}`, meshes);
  const glass = useLineWork(`sheet:${glassKey(key)}`, behind);
  if (!line) return { lines: null, behindGlass: null, state: 'ready' };
  const states = [work.state, glass.state];
  const state = states.includes('failed') ? 'failed' : states.includes('working') ? 'working' : 'ready';
  return { lines: work.lines, behindGlass: behind.length ? glass.lines : null, state };
};

/**
 * The hidden-line projections of a plan drawing by job id (undefined for any
 * other drawing): the jobs `precomputePlanProjections` exports for the view's
 * storey, hidden layers and renovation filter, each through the HLR cache.
 */
const usePlanProjections = (model: SceneModel, vp: Viewport): Record<Id, Float32Array> | undefined => {
  const view = modelViewOf(model, vp);
  const isPlan = !!view && view.kind === 'plan' && !view.sectionLineId;
  const jobs = useMemo(() => {
    if (!view || !isPlan) return NO_JOBS;
    return projectionJobMeshes(
      planProjectionJobs(model, {
        levelId: view.levelId ?? 'level-0',
        reno: renoContext(model, resolveViewSettings(view, model).renovationFilterId),
        hidden: hiddenLayerMap(resolveViewSettings(view, model)),
        // Every job the print may draw, plan cut on or off (v108: a placed object as a projection).
        cutOn: true,
        cutHeight: view.cutHeight,
      }),
    );
  }, [model, view, isPlan]);
  const segments = useHlrPlanSegmentsMany(jobs);
  return isPlan ? segments : undefined;
};

/**
 * The visible edges of a 3D view drawing (G22) keyed by its view id, as the
 * export's `view3d` option carries them (undefined for any other drawing):
 * computed off the interaction path by the shared HLR cache, keyed on the
 * projected meshes' content so an unrelated edit or a frame move is a hit.
 */
const useView3d = (model: SceneModel, vp: Viewport): LineWork<Record<Id, Float32Array> | undefined> => {
  const engineTick = useBooleanEngineTick();
  const view = modelViewOf(model, vp);
  // One printed as a picture has no lines to find.
  const is3d = view?.kind === '3d' && !vp.picture;
  const meshes = useMemo(
    () => (view && is3d ? view3dHlrMeshes(model, view) : NO_MESHES),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, view, is3d, engineTick],
  );
  const { lines, state } = useLineWork(view?.id ?? vp.id, meshes);
  return { lines: useMemo(() => (view && is3d && lines ? { [view.id]: lines } : undefined), [view, is3d, lines]), state };
};

export const SheetDrawing = memo(function SheetDrawing({
  model,
  sheet,
  vp,
  pageH,
  items,
  issueBySheet,
}: {
  model: SceneModel;
  sheet: Sheet;
  vp: Viewport;
  pageH: number;
  items: ItemDrawings | undefined;
  /** Each sheet's issued revision, for a drawing index (schedules) on this drawing. */
  issueBySheet?: Record<Id, IssueTextContext>;
}) {
  // Re-derive once the CSG engine is ready: plans and elevations draw solid op cuts.
  const engineTick = useBooleanEngineTick();
  const { lines: beyond, behindGlass, state: beyondState } = useSectionBeyond(model, vp);
  const projections = usePlanProjections(model, vp);
  // The export reads View > Plan Cut (planPrintOptionsFor); the screen follows the same switch.
  const planCut = useDisplayPrefs((s) => s.planCut);
  const { lines: view3d, state: view3dState } = useView3d(model, vp);
  const html = useMemo(
    () => sheetDrawingHtml(model, sheet, vp, pageH, items, beyond, projections, planCut, view3d, issueBySheet, behindGlass),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, sheet, vp, pageH, items, beyond, behindGlass, projections, planCut, view3d, issueBySheet, engineTick],
  );
  const states = [beyondState, view3dState];
  const failed = states.includes('failed');
  return (
    <>
      {html && <g pointerEvents="none" data-drawing={vp.id} dangerouslySetInnerHTML={{ __html: html }} />}
      {(failed || states.includes('working')) && <LinesNote vp={vp} pageH={pageH} failed={failed} />}
    </>
  );
});
