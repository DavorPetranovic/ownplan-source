/**
 * Taking the pictures 3D views print as on the sheets (v129): "Update picture"
 * and the first one when a drawing turns to Picture. One frame takes them all,
 * one after another, and they reach the project together, as one undo step.
 */
import { create } from 'zustand';
import {
  drawingTitle,
  makeId,
  parallelPictureCamera,
  pictureSize,
  pictureStamp,
  pictureState,
  pictureViewOf,
  serializeModel,
  viewScaleOf,
  type Id,
  type SceneModel,
  type TakenPicture,
} from '@core/index';
import { hostModel, useStore } from '@state/store';
import { openPictureFrame } from './pictureFrame';

export interface DrawingRef {
  sheetId: Id;
  viewportId: Id;
}

interface PictureJobState {
  /** The job under way: its drawings, how many of them are done (the next is being taken) and when it began. */
  job: { done: number; drawings: readonly DrawingRef[]; startedAt: number } | null;
}
export const usePictureJob = create<PictureJobState>(() => ({ job: null }));

/** The drawings on the sheets whose picture is not taken yet, or is of an earlier model or view. */
export const picturesToUpdate = (m: SceneModel, sheetId?: Id): DrawingRef[] =>
  Object.values(m.sheets)
    .filter((s) => !sheetId || s.id === sheetId)
    .flatMap((s) =>
      Object.values(s.viewports)
        .filter((vp) => pictureViewOf(m, vp) && pictureState(m, vp) !== 'current')
        .map((vp) => ({ sheetId: s.id, viewportId: vp.id })),
    );

/** The model as the picture page loads it: without the sheets' own pictures, which it never shows. */
const modelJson = (m: SceneModel): string => serializeModel({ ...m, pictures: undefined });

/** What went wrong, in words. An error of the picture page is no `Error` of this one. */
const reason = (e: unknown): string => (e as { message?: string } | null)?.message || String(e);

/**
 * Take the picture of each drawing (all that are missing or out of date when
 * none is given). Drawings of a 3D view only; one that prints lines prints the
 * picture from now on. One that cannot be taken is left as it was and named in
 * a notice; the others are taken. Resolves with how many were taken.
 */
export const updatePictures = async (drawings: readonly DrawingRef[] = picturesToUpdate(hostModel(useStore.getState()))): Promise<number> => {
  if (usePictureJob.getState().job) {
    useStore.getState().setNotice('A picture is being taken. Try again when it is done.');
    return 0;
  }
  const of = (m: SceneModel, d: DrawingRef) => m.sheets[d.sheetId]?.viewports[d.viewportId];
  const start = hostModel(useStore.getState());
  const list = drawings.filter((d) => {
    const vp = of(start, d);
    return !!vp && !vp.itemId && !vp.scheduleId && start.views[vp.viewId]?.kind === '3d';
  });
  if (!list.length) return 0;
  const startedAt = Date.now();
  const taken: TakenPicture[] = [];
  const missed: string[] = [];
  let frame: Awaited<ReturnType<typeof openPictureFrame>> | null = null;
  let shown: SceneModel | null = null;
  /** Whether the picture before failed in this page. */
  let failed = false;
  const closeFrame = (): void => {
    frame?.close();
    frame = null;
    shown = null;
    failed = false;
  };
  try {
    for (const [i, d] of list.entries()) {
      usePictureJob.setState({ job: { done: i, drawings: list, startedAt } });
      const m: SceneModel = hostModel(useStore.getState());
      const vp = of(m, d);
      const view = vp && m.views[vp.viewId];
      // Deleted while the ones before it were taken.
      if (!vp || !view) continue;
      let opened = false;
      try {
        frame ??= await openPictureFrame();
        opened = true;
        if (shown !== m) frame.stage.open(modelJson(m));
        shown = m;
        const stamp = pictureStamp(m, view, vp.sheetRect);
        const camera = parallelPictureCamera(view, vp.sheetRect.h * viewScaleOf(view, m)) ?? view.camera3d ?? null;
        const image = await frame.stage.take(view.id, pictureSize(vp.sheetRect), camera);
        taken.push({ ...d, viewId: view.id, picture: { id: makeId('pic'), image, of: stamp } });
        failed = false;
      } catch (e) {
        missed.push(`${drawingTitle(m, vp)} (${reason(e)})`);
        // The next one goes on in the same page, with all it has loaded, unless the page itself is at fault.
        if (failed || !frame?.stage.sound()) closeFrame();
        else failed = true;
        // No page, no pictures: the rest would wait for nothing.
        if (!opened) {
          for (const r of list.slice(i + 1)) {
            const at = of(m, r);
            if (at) missed.push(drawingTitle(m, at));
          }
          break;
        }
      }
    }
  } finally {
    closeFrame();
    usePictureJob.setState({ job: null });
  }
  const kept = taken.length ? useStore.getState().setDrawingPictures(taken) : 0;
  if (missed.length) useStore.getState().setNotice(`${missed.length > 1 ? 'Pictures' : 'Picture'} not taken: ${missed.join(', ')}`);
  return kept;
};

// Scripts that drive a page take pictures with the same call (README "Pictures from a script").
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddPictures = { update: updatePictures, pending: picturesToUpdate, job: usePictureJob };
