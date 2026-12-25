import { useState } from 'react';
import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { MoveControls, PushPullControls, PushToDistanceBtn } from './shared';
import { PalRow, PalBtn } from './pills';
import { PalHead } from './PalHead';

/**
 * Wall baseline-**run** palette: act on one segment of the wall's baseline
 * polyline (`baseline[segIndex]→[segIndex+1]`). Push/pull the run perpendicular
 * (neighbours stretch), split it with a new node, or glue it to an edge/run. The
 * push-pull HUD — and the insert command's move on the new node — take over the
 * palette, mirroring the edge/vertex flows.
 */
export const WallSegmentActions = ({ palette }: { palette: PaletteState }) => {
  const t = palette.target;
  const wallId = t.kind === 'wallSegment' ? t.wallId : '';
  const segIndex = t.kind === 'wallSegment' ? t.segIndex : -1;
  const wall = useStore((s) => s.model.walls[wallId]);
  const move = useStore((s) => s.move);
  const pushpull = useStore((s) => s.pushpull);
  const beginGlueWallSegment = useStore((s) => s.beginGlueWallSegment);
  const insertWallSegmentNode = useStore((s) => s.insertWallSegmentNode);
  const startPushPullWallSegment = useStore((s) => s.startPushPullWallSegment);
  const setWallSegmentSweep = useStore((s) => s.setWallSegmentSweep);

  // Current sweep of this run (degrees), for the Curve field.
  const currentSweepDeg =
    Math.round(((wall?.baselineArcs?.find((a) => a.segment === segIndex)?.sweep ?? 0) * 180) / Math.PI);
  const [sweepStr, setSweepStr] = useState(String(currentSweepDeg));

  // Insert starts a move on the new node → show the shared move HUD.
  if (move && move.target.kind === 'wallVertex' && move.target.wallId === wallId)
    return <MoveControls label="wall node" />;
  // A push-pull for this run takes over the palette.
  if (
    pushpull &&
    pushpull.target.kind === 'wallSegment' &&
    pushpull.target.wallId === wallId &&
    pushpull.target.segIndex === segIndex
  )
    return <PushPullControls label={`run ${segIndex + 1}`} />;

  if (!wall) return null;
  const a = wall.baseline[segIndex];
  const b = wall.baseline[segIndex + 1];
  if (!a || !b) return null;
  const length = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]));

  const applySweep = () => {
    const deg = parseFloat(sweepStr);
    if (!Number.isFinite(deg)) return;
    const clamped = Math.max(-350, Math.min(350, deg));
    setWallSegmentSweep(wallId, segIndex, (clamped * Math.PI) / 180);
  };

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Wall run {segIndex + 1}</span>
        <span className="palette-note">{length} mm</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="pushPull" label="Push/pull" title="Push/pull this run (neighbours stretch)" onClick={() => startPushPullWallSegment(wallId, segIndex)} />
        <PushToDistanceBtn start={() => startPushPullWallSegment(wallId, segIndex)} />
        <PalBtn icon="nodeAdd" label="Insert node" title="Insert a node (splits the wall here)" onClick={() => insertWallSegmentNode(wallId, segIndex)} />
        <PalBtn icon="glue" label="Glue to edge/run" title="Glue to an edge or wall run (pick it next)" onClick={() => beginGlueWallSegment(wallId, segIndex)} />
      </PalRow>
      <PalRow>
        <label className="pal-field" title="Arc angle of this run in degrees; a negative value flips the bulge side">
          <span>∠</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label="Curve angle"
            value={sweepStr}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setSweepStr(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applySweep();
            }}
          />
        </label>
        <PalBtn icon="curve" label="Curve" title="Bend this run into an arc of that angle" onClick={applySweep} />
        <PalBtn
          icon="straighten"
          label="Straighten"
          onClick={() => {
            setSweepStr('0');
            setWallSegmentSweep(wallId, segIndex, 0);
          }}
        />
      </PalRow>
    </div>
  );
};
