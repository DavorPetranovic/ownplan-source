/**
 * What a drawing of a 3D view says over its frame on the open sheet while its
 * picture is missing or being taken (v129). Screen only.
 */
import { drawingPicture, pictureViewOf, type Id, type SceneModel, type Viewport } from '@core/index';
import { usePictureJob } from '@render/picture/pictureJob';
import { FrameNote, useSeconds } from './FrameNote';

/** The progress of the picture at place `at` of the job. */
const Progress = ({ at }: { at: number }) => {
  const job = usePictureJob((s) => s.job);
  const seconds = useSeconds(job?.startedAt ?? Date.now());
  if (!job) return null;
  const total = job.drawings.length;
  if (at < job.done) return <>Taken, shown when all {total} are done</>;
  if (at > job.done) return <>Waiting: picture {at + 1} of {total}</>;
  return <>{total > 1 ? `Taking picture ${at + 1} of ${total}, ${seconds} s` : `Taking picture, ${seconds} s`}</>;
};

export const PictureNote = ({ model, sheetId, vp, pageH }: { model: SceneModel; sheetId: Id; vp: Viewport; pageH: number }) => {
  const at = usePictureJob((s) => s.job?.drawings.findIndex((d) => d.sheetId === sheetId && d.viewportId === vp.id) ?? -1);
  if (at < 0 && (!pictureViewOf(model, vp) || drawingPicture(model, vp))) return null;
  return (
    <FrameNote vp={vp} pageH={pageH}>
      {at >= 0 ? <Progress at={at} /> : 'No picture yet: Update picture takes it'}
    </FrameNote>
  );
};
