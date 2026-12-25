import { useStore } from '@state/store';
import { PushPullControls, PushToDistanceBtn } from './shared';
import { PalRow, PalBtn } from './pills';
import { PalHead } from './PalHead';

/**
 * Palette of a face of the free form in edit (v119): Push/pull moves the face
 * along its normal. While that push/pull runs, its controls (the distance
 * field, Tab / Enter / Esc, Apply / Cancel) take over the palette, as on a
 * wall run.
 */
export const FreeformFaceActions = ({ freeformId, face }: { freeformId: string; face: number }) => {
  const exists = useStore((s) => !!s.model.freeforms?.[freeformId]?.faces[face]);
  const pushing = useStore((s) => {
    const t = s.pushpull?.target;
    return t?.kind === 'freeformFace' && t.id === freeformId && t.face === face;
  });
  const startPushPullFreeformFace = useStore((s) => s.startPushPullFreeformFace);

  if (pushing) return <PushPullControls label="face" />;
  if (!exists) return null;
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Face</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="pushPull" label="Push/pull" title="Push or pull this face along its normal" onClick={() => startPushPullFreeformFace(freeformId, face)} />
        <PushToDistanceBtn start={() => startPushPullFreeformFace(freeformId, face)} />
      </PalRow>
    </div>
  );
};
