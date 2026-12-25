/**
 * Status bar (PU-T8): always-on feedback across the bottom — live cursor coords
 * (mm), active snap radius, units, and the prompt for the current command.
 * Coords/prompt update live during draw / measure / terrain / crop commands
 * (read from each command's transient cursor), so the bar reflects what the
 * pointer is doing without a per-frame store write.
 *
 * It also holds the two pickers that steer new elements rather than how the
 * views draw (S7, K-21: the quick options row is gone): the storey being
 * edited and the works status given to new elements. How the tiles draw
 * (scale, layers, works status filter, 3D style) lives in the View settings
 * card each tile's link badge opens.
 */
import { useMemo } from 'react';
import { useStore, type AppState } from '@state/store';
import { chooseEditStorey } from '@state/slices/levels';
import { planCommandRunning } from '@render/scene2d/commandActive';
import { axisLockRunning } from '@state/axisLock';
import { freeformLockAxis } from '@state/slices/freeformTool';
import { PLAN_INPUT_HINT, planInputTile, tileSketchPlane } from '@state/slices/tiles';
import { canvasOf } from '@state/tileLayout';
import { RENOVATION_STATUSES, elevationWorldH, itemHas3D, itemKindOfSpace, regionTargetNoun, type RenovationStatus, type SketchPlane, viewOf } from '@core/index';
import { RENO_LABELS } from './panels/SelectionSettingsPanel';

/** The world cursor of whichever pointer command is currently active, if any. */
const useCommandCursor = (): [number, number] | null =>
  useStore(
    (s) =>
      s.draw?.cursor ??
      s.measure?.cursor ??
      s.contour?.cursor ??
      s.spot?.cursor ??
      s.crop?.cursor ??
      s.setOrigin?.cursor ??
      s.rotateRef?.cursor ??
      s.annoDim?.cursor ??
      s.textTool?.cursor ??
      s.annoTool?.cursor ??
      null,
  );

/** The live plan cursor when idle (no command running), for the X/Y readout. */
const usePointerWorld = (): [number, number] | null => useStore((s) => s.pointerWorld);

/** The status-bar prompts for a 3D-only tool while the tile in hand is no 3D view (as PLAN_INPUT_HINT). */
export const VIEW3D_INPUT_HINT = 'Draw in the 3D view';
export const VIEW3D_PUSHPULL_HINT = 'Push/pull in the 3D view';
export const VIEW3D_EDGE_MOVE_HINT = 'Move the edge in the 3D view';
export const VIEW3D_SPLIT_HINT = 'Add the vertex in the 3D view';

/** The prompts of the split command (Add vertex and Divide), in plan and in 3D. */
export const ADD_VERTEX_HINT = 'Add vertex: click the edge, or Tab to type a distance to either end';
export const DIVIDE_HINT = 'Divide: Tab to type the number of parts, Enter to apply';

/** The prompts of a running push/pull, in plan and in 3D: plain, and measured from a reference. */
export const PUSHPULL_HINT = 'Push/pull: click to apply, or Tab to type a distance';
export const PUSHPULL_DISTANCE_HINT = 'Push/pull to distance: click a snap point to measure from';
export const PUSHPULL_REF_HINT = 'Push/pull: type the distance from the reference, or click to apply';

/** The hint of a running push/pull: its stage in Push/Pull to Distance, else the plain one. */
const pushPullHint = (pp: NonNullable<AppState['pushpull']>): string =>
  pp.ref ? PUSHPULL_REF_HINT : pp.toDistance ? PUSHPULL_DISTANCE_HINT : PUSHPULL_HINT;

/** Whether the tile under the cursor (the focused tile when the cursor is over none) is a 3D view. */
const view3dInHand = (s: AppState): boolean => {
  const t = s.tiles.tiles[s.hoveredTileId ?? ''] ?? s.tiles.tiles[s.tiles.focusedTileId];
  return !!t && canvasOf(t.item.kind) === '3d';
};

/** A short hint describing the active command (the "what now" prompt). */
export const commandHint = (s: AppState): string => {
  // A plan command over an object editor's elevation tile: it neither
  // previews nor takes clicks there (PlanInputOnly), so point to the Top tile.
  // The Datum tool is native to the elevations as well, so it prompts in every tile.
  if (s.datumTool)
    return s.datumTool.a ? 'Datum: click a second point to set its direction' : 'Datum: click a first point in Top, Front or Left';
  if (s.levelTool) {
    const n = s.levelTool.clicks.length;
    switch (s.levelTool.kind) {
      case 'levelMarker':
        return 'Level marker: click a height in a section or elevation';
      case 'spotLevel':
        return 'Spot level: click a point on the plan';
      case 'angleDim':
        return n === 0 ? 'Angle: click the vertex' : n === 1 ? 'Angle: click a point on the first arm' : 'Angle: click a point on the second arm';
      case 'levelDim':
        return n === 0 ? 'Level dimension: click the bottom' : 'Level dimension: click the top';
    }
  }
  // The Free form tool and a face push/pull take their clicks in the 3D view:
  // over any other tile (or with none in hand and another focused) point there.
  const facePush = s.pushpull?.target.kind === 'freeformFace' || s.freeformPushPullArmed;
  if ((s.freeformTool || facePush) && !view3dInHand(s)) return s.freeformTool ? VIEW3D_INPUT_HINT : VIEW3D_PUSHPULL_HINT;
  if (s.freeformTool) {
    if (!s.freeformTool.plane) return 'Free form: pick a plane';
    const n = s.freeformTool.points.length;
    if (n === 0) return 'Free form: click the first corner';
    return s.freeformTool.shape === 'rectangle' ? 'Free form: click the opposite corner' : 'Free form: click the next point, Enter to close';
  }
  if (s.pushpull?.target.kind === 'freeformFace') return pushPullHint(s.pushpull);
  if (s.freeformPushPullArmed) return s.freeformPushPullToDistance ? 'Push/pull to distance: click a face' : 'Push/pull: click a face';
  // An edge of the free form in edit moves in the 3D view too.
  const edgeMove = s.move?.target.kind === 'freeformEdge' ? s.move : null;
  if ((edgeMove || s.freeformEdgeMoveArmed) && !view3dInHand(s)) return VIEW3D_EDGE_MOVE_HINT;
  if (edgeMove) return edgeMove.base3 ? 'Move edge: click the destination, or type a distance' : 'Move edge: click a base point';
  if (s.freeformEdgeMoveArmed) return 'Move edge: click an edge';
  // Add vertex on an edge of the free form takes its click in the 3D view; the keys work anywhere.
  if (s.split?.target.kind === 'freeformEdge') {
    if (s.split.parts !== undefined) return DIVIDE_HINT;
    return view3dInHand(s) ? ADD_VERTEX_HINT : VIEW3D_SPLIT_HINT;
  }
  if (planCommandRunning(s) && !planInputTile(s, s.hoveredTileId)) return PLAN_INPUT_HINT;
  if (s.stairTool) return s.stairTool.base ? 'Stair: click the direction it climbs' : 'Stair: click its base point';
  if (s.structuralTool?.kind === 'beam')
    return s.structuralTool.start ? 'Beam: click its end point' : 'Beam: click its start point';
  if (s.structuralTool) return 'Column: click its position';
  if (s.plantTool) return 'Plant: click its position';
  if (s.lampTool) return 'Lamp: click its position';
  if (s.roomTool) return 'Room: click inside walls';
  if (s.roofTool) {
    if (s.roofTool.note) return `Roof: ${s.roofTool.note}`;
    if (s.roofTool.mode === 'walls') return 'Roof: click inside a closed loop of walls';
    const n = s.roofTool.points.length;
    if (n === 0) return 'Roof: click a corner';
    if (n === 1) return 'Roof: click the opposite corner, or along an axis to start an outline';
    return 'Roof: click the next corner; the first point or a double-click closes it';
  }
  if (s.roofGablePick?.mode === 'downpipe') return 'Downpipe: click near an eave';
  if (s.roofGablePick?.mode === 'skylight') return 'Skylight: click its centre on a roof face';
  if (s.roofGablePick) return 'Gable ends: click an edge to toggle its gable';
  if (s.openingTool && s.toolDefaults[s.openingTool.kind].standalone) {
    // Host None (v118): the centre, then the direction.
    const door = s.openingTool.kind === 'door';
    if (s.openingTool.pendingFree) return door ? 'Door (free): click the side it opens to' : 'Window (free): click its direction';
    return door ? 'Door (free): click its centre, then the side it opens to' : 'Window (free): click its centre, then its direction';
  }
  if (s.openingTool?.pending) return 'Door: click the side it swings to, towards the hinge end';
  if (s.openingTool) return s.openingTool.kind === 'door' ? 'Door: click a wall' : 'Window: click a wall';
  if (s.draw) {
    const d = s.draw;
    if (d.mode === 'terrain') return 'Draw terrain boundary — click points, close the loop';
    if (d.mode === 'hole') return 'Draw hole — click points, close the loop';
    // Rectangle / rotated-rect methods give the same guidance for every tool.
    if (d.shape === 'rectangle') return 'Rectangle — click two opposite corners (Shift = square)';
    if (d.shape === 'rotatedRectangle') return 'Rotated rect — base edge, then height';
    // Point-to-point method, per tool.
    // Enter adds a point while the cursor is away from the last one, so it ends
    // the path only on the last point (drawEnterPlacesPoint).
    if (d.mode === 'wall') return 'Wall: click each corner; Enter on the last corner or Finish ends it';
    if (d.mode === 'railing') return 'Railing: click each point of its path; Enter on the last point or Finish ends it';
    if (d.mode === 'polyline') return 'Polyline: click each point; Enter on the last point or Finish ends it open';
    if (d.mode === 'regionAdd') return `Add area — draw an area overlapping the ${regionTargetNoun(d.regionTarget)}; close the loop`;
    if (d.mode === 'regionSubtract')
      return `Subtract area — draw an area overlapping the ${regionTargetNoun(d.regionTarget)}; close the loop`;
    if (d.mode === 'filledRegion') return 'Fill — click points, close the loop';
    if (d.mode === 'plantingArea') return 'Planting area: click points, close the loop';
    return s.spaces[s.activeSpaceId]?.revolve
      ? 'Region — click points, close the loop'
      : 'Slab — click points, close the loop';
  }
  if (s.contour) return 'Contour — click points; set elevation in the HUD';
  if (s.spot) return 'Spot heights — click to place; set elevation in the HUD';
  if (s.measure) return 'Measure — click points; closes to report area';
  if (s.crop) return `Crop — draw the ${s.crop.stage} ring`;
  if (s.setOrigin) return 'Set origin — click the point to move to (0,0)';
  if (s.rotateRef) return 'Rotate reference — pivot, start line, then sweep';
  if (s.move?.target.kind === 'stairAnchor') return 'Anchor: click its new point on the stair';
  // A node or a stair is its own base point: only the destination is left to click.
  if (s.move) return s.move.base ? 'Move: click the destination' : 'Move: click a base point, then the destination';
  if (s.rotate) return 'Rotate — click the pivot, a start line, then the angle';
  if (s.mirror) return 'Mirror — click the two points of the axis';
  if (s.split) return s.split.parts !== undefined ? DIVIDE_HINT : ADD_VERTEX_HINT;
  if (s.pushpull) return pushPullHint(s.pushpull);
  if (s.annoDim) return s.annoDim.aRef ? 'Dimension — click the second point' : 'Dimension — click the first point (snaps to corners)';
  if (s.alignDim)
    return s.alignDim.mode === 'parallel'
      ? 'Align dimension — click the reference edge to run parallel to (Esc cancels)'
      : 'Align dimension — click the reference edge to run perpendicular to (Esc cancels)';
  if (s.textTool) return 'Text — type a note, then click to place';
  if (s.annoTool) {
    const t = s.annoTool;
    if (t.mode === 'leader') return 'Leader: click the bends and the end point, Enter adds it';
    if (t.mode === 'cloud') return 'Revision cloud: click the corners, Enter closes it';
    if (t.mode === 'keynote') return 'Keynote: click to place the tag';
    if (t.mode === 'legend') return 'Legend: click to place the table';
    return 'Tag: click an element';
  }
  if (s.linkSourceId) return 'Link — click the target edge';
  return 'Click an edge, face, or link for actions';
};

/**
 * The command hint, with the shared axis lock named while it is on. On the
 * Free form tool's picked plane the lock holds the plane's own axes, so it is
 * named by the world axis that plane axis runs along (Z up a wall face, the
 * colour of the rubber band), or by its direction on a face along none.
 */
export const hintWithLock = (s: AppState): string => {
  const hint = commandHint(s);
  if (!s.axisLock || !axisLockRunning(s)) return hint;
  const keys = s.axisLock === 'x' ? '←/→' : '↑/↓';
  const plane = s.freeformTool?.plane;
  if (!plane) return `${hint} · locked to ${s.axisLock === 'x' ? 'X' : 'Y'} (${keys} frees)`;
  const axis = freeformLockAxis(plane, s.axisLock);
  const held = axis ? `to ${axis.toUpperCase()}` : s.axisLock === 'x' ? 'across the face' : 'up the face';
  return `${hint} · locked ${held} (${keys} frees)`;
};

const useCommandHint = (): string => useStore(hintWithLock);

const AXES: Record<SketchPlane, readonly [string, string]> = {
  top: ['X', 'Y'],
  front: ['X', 'Z'],
  side: ['Y', 'Z'],
  left: ['Y', 'Z'],
};

/** The axis letters the cursor readout uses for a canvas's sketch plane (one stable pair per plane). */
export const cursorAxes = (plane: SketchPlane): readonly [string, string] => AXES[plane];

/** The world values the cursor readout shows for a canvas cursor: a Left tile
 *  draws world +Y to the left, so its screen horizontal reads back negated. */
export const cursorWorld = (plane: SketchPlane, cursor: readonly [number, number]): [number, number] =>
  plane === 'top' ? [cursor[0], cursor[1]] : [elevationWorldH(plane, cursor[0]), cursor[1]];

/** The storeys for the Storey select, top first (the Navigator's order). */
export const storeysTopDown = <L extends { elevation: number }>(levels: Record<string, L>): L[] =>
  Object.values(levels).sort((a, b) => b.elevation - a.elevation);

export const StatusBar = () => {
  // A live command's cursor wins (it's the snapped/constrained point); otherwise
  // fall back to the plain hover position so X/Y always tracks the mouse over the
  // plan, not only while drawing/measuring/snapping. Both hooks must be called
  // unconditionally (never `a() ?? b()` — that skips b's hooks when a is truthy
  // and violates the Rules of Hooks).
  const commandCursor = useCommandCursor();
  const pointerWorld = usePointerWorld();
  const cursor = commandCursor ?? pointerWorld;
  const hint = useCommandHint();
  // A transient notice (e.g. a rejected Add/Subtract) preempts the command hint.
  const notice = useStore((s) => s.notice);
  // The publish progress line (S9, UI-87) wins while an issue renders.
  const issueProgress = useStore((s) => s.issueProgress);
  const snap = useStore((s) => s.snapTolerance);
  // Links the last solve could not satisfy (conflicting constraints).
  const linkWarnings = useStore((s) => s.linkWarnings);
  // Glues a link moved one side of after glue ran (stage 12: reported, never moved).
  const glueWarnings = useStore((s) => s.glueWarnings);
  const sharedDefWarnings = useStore((s) => s.sharedDefWarnings);
  const links = useStore((s) => s.model.links);
  const fillets = useStore((s) => s.model.filletLinks);
  const frozen = useMemo(() => Object.values(links).filter((l) => l.frozen).length + Object.values(fillets ?? {}).filter((f) => f.frozen).length, [links, fillets]);
  // The storey being edited (the plan is filtered to it) and the works status
  // stamped on new elements, flagged while it is not Existing.
  // Both steer a model with storeys: the host model or an open definition.
  // A 2D drawing or a sheet template has none (s.model is its own flat
  // model), so the pickers are hidden there.
  const onModel = useStore((s) => itemHas3D(itemKindOfSpace(s.spaces[s.activeSpaceId])));
  // An object or revolve editor is a definition: it has no storeys of its own
  // to pick (Dev Notes 5beb54bf), so the Storey picker stays off there.
  const onDefinition = useStore((s) => itemKindOfSpace(s.spaces[s.activeSpaceId]) === 'definition');
  // The axes the cursor reads in: a Front tile draws X across and Z up, a
  // Left or Right tile Y across and Z up (Left with +Y to the left).
  // A command cursor is a plan point (plan commands run in Top tiles only), so
  // it reads in plan X / Y even with the pointer over an elevation tile.
  const hoveredPlane = useStore((s) => tileSketchPlane(s, s.hoveredTileId));
  const readPlane: SketchPlane = commandCursor ? 'top' : hoveredPlane;
  const axes = cursorAxes(readPlane);
  const levels = useStore((s) => s.model.levels);
  const activeLevelId = useStore((s) => s.activeLevelId);
  // Top storey first, the order the Navigator lists them in.
  const orderedLevels = storeysTopDown(levels);
  const workingRenovationStatus = useStore((s) => s.workingRenovationStatus);
  const setWorkingRenovationStatus = useStore((s) => s.setWorkingRenovationStatus);
  const newFlagged = workingRenovationStatus !== 'existing';
  // Show hidden elements is a mode (it ghosts the view's hidden elements and
  // pauses annotation editing). The chip shows whenever the open view hides
  // something ("N hidden", click to show them) and while the mode is on
  // ("Showing hidden ✕", click to leave it); the View settings card has the
  // same switch plus Unhide all.
  const revealHidden = useStore((s) => s.revealHiddenInView);
  const toggleRevealHidden = useStore((s) => s.toggleRevealHidden);
  const hiddenCount = useStore((s) => {
    const v = s.activeViewId ? viewOf(s, s.activeViewId) : undefined;
    let n = 0;
    for (const d of Object.values(v?.overrides?.byEntity ?? {})) if (d.hidden) n++;
    return n;
  });

  return (
    <div className="status-bar">
      <span className="status-coords">
        {cursor
          ? `${axes[0]} ${Math.round(cursorWorld(readPlane, cursor)[0])}  ${axes[1]} ${Math.round(cursor[1])}`
          : `${axes[0]} —  ${axes[1]} —`}
      </span>
      {linkWarnings && (
        <>
          <span className="status-sep" />
          <span
            className="status-link-warning"
            title={`${linkWarnings.length} link${linkWarnings.length > 1 ? 's' : ''} cannot reach the set distance — conflicting constraints (worst off by ${Math.round(Math.max(...linkWarnings.map((w) => w.error)))} mm). The markers are red; break or re-reference one of the conflicting links.`}
          >
            ⚠ {linkWarnings.length} link conflict{linkWarnings.length > 1 ? 's' : ''}
          </span>
        </>
      )}
      {glueWarnings && (
        <>
          <span className="status-sep" />
          <span
            className="status-link-warning status-glue-warning"
            title={`${glueWarnings.length} glue${glueWarnings.length > 1 ? 's' : ''} no longer hold${glueWarnings.length > 1 ? '' : 's'} (worst off by ${Math.round(Math.max(...glueWarnings.map((w) => w.error)))} mm): a link moved one side after glue ran. Move either side to re-glue, or break the glue.`}
          >
            ⚠ {glueWarnings.length} open glue{glueWarnings.length > 1 ? 's' : ''}
          </span>
        </>
      )}
      {sharedDefWarnings && (
        <>
          <span className="status-sep" />
          <span
            className="status-link-warning"
            title={`${sharedDefWarnings.length} shared object type${sharedDefWarnings.length > 1 ? 's have' : ' has'} instances with different values; their geometry follows only one of them. Edit a value on an instance to give it its own copy, or use Make unique.`}
          >
            ⚠ {sharedDefWarnings.length} shared object{sharedDefWarnings.length > 1 ? 's' : ''} with own values
          </span>
        </>
      )}
      {frozen > 0 && (
        <>
          <span className="status-sep" />
          <span className="status-frozen-links" title={`${frozen} link${frozen > 1 ? 's are' : ' is'} frozen: kept, not solved. Edit ▸ Unfreeze Links solves them again.`}>
            {frozen} frozen link{frozen > 1 ? 's' : ''}
          </span>
        </>
      )}
      {(revealHidden || hiddenCount > 0) && (
        <>
          <span className="status-sep" />
          <button
            type="button"
            className={`status-chip${revealHidden ? ' on' : ''}`}
            title={
              revealHidden
                ? 'Hidden elements of this view are shown for editing. Click to hide them again.'
                : 'Elements hidden in this view. Click to show them for editing (click again to hide).'
            }
            onClick={toggleRevealHidden}
          >
            {revealHidden ? 'Showing hidden ✕' : `${hiddenCount} hidden`}
          </button>
        </>
      )}
      {onModel && (
        <>
          {!onDefinition && (
            <>
              <span className="status-sep" />
              <label className="status-level" title="Storey being edited (the plan shows it)" style={{ whiteSpace: 'nowrap' }}>
                Storey{' '}
                <select value={activeLevelId} onChange={(e) => chooseEditStorey(useStore.getState(), e.target.value)}>
                  {orderedLevels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <span className="status-sep" />
          <label className="status-level" title="Renovation status of new elements" style={{ whiteSpace: 'nowrap' }}>
            Renovation{' '}
            <select
              value={workingRenovationStatus}
              onChange={(e) => setWorkingRenovationStatus(e.target.value as RenovationStatus)}
              style={newFlagged ? { fontWeight: 600 } : undefined}
            >
              {RENOVATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {RENO_LABELS[st]}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <span className="status-sep" />
      <span title="Move-snap radius (screen px); 0 = off">Snap {snap}px</span>
      <span className="status-sep" />
      <span>Units mm</span>
      <span className={`status-hint${notice || issueProgress ? ' notice' : ''}`}>{issueProgress ?? notice ?? hint}</span>
    </div>
  );
};
