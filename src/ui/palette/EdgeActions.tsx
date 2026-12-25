import { useState } from 'react';
import { useStore } from '@state/store';
import { isDependentEdge, isArc, arcRadius, parameterOriginSuffix, type Parameter } from '@core/index';
import type { PaletteState } from '@state/store';
import { MoveControls, PushPullControls, PushToDistanceBtn } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete, HideInViewPill } from './pills';
import { PalHead } from './PalHead';

export const EdgeActions = ({ palette }: { palette: PaletteState }) => {
  const edgeId = palette.target.kind === 'edge' ? palette.target.id : '';
  const model = useStore((s) => s.model);
  const move = useStore((s) => s.move);
  const split = useStore((s) => s.split);
  const pushpull = useStore((s) => s.pushpull);
  const beginLink = useStore((s) => s.beginLink);
  const beginGlueEdge = useStore((s) => s.beginGlueEdge);
  const startMove = useStore((s) => s.startMove);
  const startSplit = useStore((s) => s.startSplit);
  const startDivide = useStore((s) => s.startDivide);
  const startPushPull = useStore((s) => s.startPushPull);
  const deleteEdge = useStore((s) => s.deleteEdge);
  const breakLink = useStore((s) => s.breakLink);

  // A move command for this edge takes over the whole palette.
  if (move && move.target.kind === 'edge' && move.target.edgeId === edgeId)
    return <MoveControls label={edgeId} />;

  // An add-vertex (split) command for this edge takes over the palette.
  if (split?.target.kind === 'edge' && split.target.edgeId === edgeId) return <SplitControls label={edgeId} />;

  // A push-pull command for this edge takes over the palette.
  if (pushpull && pushpull.target.kind === 'edge' && pushpull.target.edgeId === edgeId)
    return <PushPullControls label={edgeId} />;

  const dependent = isDependentEdge(model, edgeId);
  const drivingLink = Object.values(model.links).find((l) => l.dependentEdgeId === edgeId);

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{edgeId}</span>
        {dependent && <span className="palette-note">Driven by a link</span>}
      </PalHead>

      {dependent ? (
        // A driven edge's own position is solver-controlled, so its direct
        // manipulators (Move / Push-pull / Arc / Delete) stay hidden. But it may
        // still DRIVE further edges (a link/glue chain A→B→C is acyclic and
        // resolves in topological order), so it can be armed as a base.
        <PalRow>
          {drivingLink && <PalBtn icon="unlink" label="Break link" onClick={() => breakLink(drivingLink.id)} />}
          <PalBtn icon="nodeAdd" label="Add vertex" onClick={() => startSplit(edgeId)} />
          <PalBtn icon="divide" label="Divide" title="Divide into equal parts" onClick={() => startDivide({ kind: 'edge', edgeId })} />
          <PalBtn icon="linkParallel" label="Link to edge (parallel)" title="Link to an edge, kept parallel at a driven distance (pick it next)" onClick={() => beginLink(edgeId)} />
          <PalBtn icon="linkRigid" label="Link to edge (rigid)" title="Link to an edge rigidly: both follow as one (pick it next)" onClick={() => beginLink(edgeId, 'rigid')} />
          <PalBtn icon="glue" label="Glue to edge" title="Glue to an edge (pick it next)" onClick={() => beginGlueEdge(edgeId)} />
        </PalRow>
      ) : (
        <>
          <PalRow>
            <PalBtn icon="move" label="Move" onClick={() => startMove(edgeId)} />
            <PalBtn icon="pushPull" label="Push/pull" onClick={() => startPushPull(edgeId)} />
            <PushToDistanceBtn start={() => startPushPull(edgeId)} />
            <PalBtn icon="nodeAdd" label="Add vertex" onClick={() => startSplit(edgeId)} />
            <PalBtn icon="divide" label="Divide" title="Divide into equal parts" onClick={() => startDivide({ kind: 'edge', edgeId })} />
            <PalFill />
            <PalDelete label="Delete edge" onClick={() => deleteEdge(edgeId)} />
          </PalRow>
          <PalRow>
            <PalBtn icon="linkParallel" label="Link to edge (parallel)" title="Link to an edge, kept parallel at a driven distance (pick it next)" onClick={() => beginLink(edgeId)} />
            <PalBtn icon="linkRigid" label="Link to edge (rigid)" title="Link to an edge rigidly: both follow as one (pick it next)" onClick={() => beginLink(edgeId, 'rigid')} />
            <PalBtn icon="glue" label="Glue to edge" title="Glue to an edge (pick it next)" onClick={() => beginGlueEdge(edgeId)} />
            <HideInViewPill entityId={edgeId} />
          </PalRow>
          <ArcControls edgeId={edgeId} />
        </>
      )}
    </div>
  );
};

/**
 * Curve controls for an edge: set a fixed radius (mm) or included angle (deg),
 * or bind either to a parameter (a 'distance' param drives radius, an 'angle'
 * param drives sweep — mutually exclusive). Setting a value on a straight edge
 * curves it. When a parameter drives a field, its input is read-only and shows
 * the resolved value.
 */
const ArcControls = ({ edgeId }: { edgeId: string }) => {
  const edge = useStore((s) => s.model.edges[edgeId]);
  const parameters = useStore((s) => s.model.parameters);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const setEdgeRadius = useStore((s) => s.setEdgeRadius);
  const setEdgeSweep = useStore((s) => s.setEdgeSweep);
  const setEdgeRadiusParameter = useStore((s) => s.setEdgeRadiusParameter);
  const setEdgeSweepParameter = useStore((s) => s.setEdgeSweepParameter);
  const paramLabel = (p: Parameter) => p.name + parameterOriginSuffix(p, activeSpaceId, (id) => spaces[id]?.name);

  const arc = edge ? isArc(edge.sweep) : false;
  const chord = edge ? Math.hypot(edge.end[0] - edge.start[0], edge.end[1] - edge.start[1]) : 0;
  const radius = arc ? Math.round(arcRadius(chord, edge!.sweep!)) : 0;
  const angleDeg = arc ? Math.round((edge!.sweep! * 180) / Math.PI) : 0;

  const [rStr, setRStr] = useState(radius ? String(radius) : '');
  const [aStr, setAStr] = useState(String(angleDeg));
  if (!edge) return null;

  const distParams = Object.values(parameters).filter((p) => (p.kind ?? 'distance') === 'distance');
  const angleParams = Object.values(parameters).filter((p) => p.kind === 'angle');
  const rBound = edge.radiusParameterId ?? '';
  const aBound = edge.sweepParameterId ?? '';

  const applyRadius = () => {
    const n = parseFloat(rStr);
    if (Number.isFinite(n)) setEdgeRadius(edgeId, n);
  };
  const applyAngle = () => {
    const n = parseFloat(aStr);
    if (Number.isFinite(n)) setEdgeSweep(edgeId, (n * Math.PI) / 180);
  };

  return (
    <>
      <div className="palette-label">Curve · radius / angle (drive with a parameter)</div>
      <div className="move-fields">
        <label>
          <span>R</span>
          <input
            type="text"
            inputMode="decimal"
            value={rBound ? String(radius) : rStr}
            disabled={!!rBound}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setRStr(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyRadius();
            }}
          />
        </label>
        <select value={rBound} onChange={(e) => setEdgeRadiusParameter(edgeId, e.target.value || null)}>
          <option value="">Fixed (mm)</option>
          {distParams.map((p) => (
            <option key={p.id} value={p.id}>
              {paramLabel(p)}
            </option>
          ))}
        </select>
      </div>
      <div className="move-fields">
        <label>
          <span>∠</span>
          <input
            type="text"
            inputMode="decimal"
            value={aBound ? String(angleDeg) : aStr}
            disabled={!!aBound}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setAStr(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyAngle();
            }}
          />
        </label>
        <select value={aBound} onChange={(e) => setEdgeSweepParameter(edgeId, e.target.value || null)}>
          <option value="">Fixed (°)</option>
          {angleParams.map((p) => (
            <option key={p.id} value={p.id}>
              {paramLabel(p)}
            </option>
          ))}
        </select>
      </div>
      <div className="palette-note">mm · ° · ± flips the bulge · 0 straightens</div>
    </>
  );
};

/**
 * Add vertex or Divide running: the palette holds the verbs. The distances
 * (or Divide's number of parts) sit in boxes on the edge in the plan; Tab
 * moves between them, Enter applies, Escape cancels (the app key handler).
 */
export const SplitControls = ({ label }: { label: string }) => {
  const divide = useStore((s) => s.split?.parts !== undefined);
  const commitSplit = useStore((s) => s.commitSplit);
  const cancelSplit = useStore((s) => s.cancelSplit);
  const verb = divide ? 'Divide' : 'Add vertex';
  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">{verb} · {label}</span></PalHead>
      <PalBtn icon={divide ? 'divide' : 'check'} label={verb} onClick={commitSplit} />
      <PalBtn icon="close" label="Cancel" onClick={cancelSplit} />
    </div>
  );
};
