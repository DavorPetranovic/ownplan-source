/**
 * The stair editor: the body of a tile of kind 'stair' (ui/tiles/ViewTiles.tsx).
 * It takes the stair's id and nothing else, so it can be hosted elsewhere.
 *
 * The drawing (`StairEditorCanvas`) under the tile's title (the stair's name):
 * plan over section, with the step detail and, for a concrete flight in a tall
 * tile, the foot and the top enlarged in a band under the section (the drawing
 * lays them out; nothing here knows of them). The editor takes over the whole
 * work area (`openStairEditor`); its values sit in Properties, under the
 * stair's own (`StairProperties`, the Build group). A typed size goes through
 * `updateStairParams`, so the builder's gate decides and each one is a single
 * undo step. A handle drag writes the draft
 * (`stairDraft`) on every move and becomes one such edit on release.
 *
 * Nothing here holds the edit: the drawing is derived from the stored stair
 * (with the draft of a running handle drag over it) on every render.
 *
 * The section also shows the model around the stair as a grey ghost
 * (`stairSectionGhost`): cut here from the stored stair, so it is cut again on
 * a commit and never during a drag, and handed to the drawing with the app's
 * snap reach. The cut covers what the end details show around their windows
 * too (`ghostReachOf`); the section gets the part in its own window.
 */
import { useEffect, useMemo } from 'react';
import {
  LEVEL_0_ID,
  stairEditor,
  stairGhostWithin,
  stairSectionGhost,
  stairSite,
  stairWithDraft,
  type SceneModel,
  type Stair,
} from '@core/index';
import { useBooleanEngineTick } from '@render/useBooleanEngineTick';
import { useStore } from '@state/store';
import { StairEditorCanvas } from './StairEditorCanvas';
import { ghostReachOf, ghostWindowOf } from './stairEditorLayout';

/** The storeys the flight runs between: its home, and the next one up (null = none). */
const floorNamesOf = (levels: SceneModel['levels'], stair: Pick<Stair, 'levelId'>): [string | null, string | null] => {
  const home = levels[stair.levelId ?? LEVEL_0_ID] ?? levels[LEVEL_0_ID];
  if (!home) return [null, null];
  const above = Object.values(levels)
    .filter((l) => l.elevation > home.elevation)
    .sort((a, b) => a.elevation - b.elevation)[0];
  return [home.name, above ? above.name : null];
};


export const StairEditorView = ({ stairId }: { stairId: string }) => {
  const stair = useStore((s) => s.model.stairs?.[stairId] ?? null);
  const levels = useStore((s) => s.model.levels);
  const draft = useStore((s) => s.stairDraft);
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const snapTolerance = useStore((s) => s.snapTolerance);
  // Solid operations cut once the CSG engine is ready: the ghost is cut again then.
  const engineTick = useBooleanEngineTick();
  // A draft belongs to a drag in this drawing: it ends with the drawing.
  useEffect(() => () => useStore.getState().setStairDraft(stairId, null), [stairId]);

  // The ghost windows follow the STORED stair, so they stand still during a drag.
  const stored = useMemo(() => {
    const ed = stair ? stairEditor(stair.builder) : undefined;
    const s = stair && ed ? ed.scene(stair.params, stairSite({ levels }, stair)) : null;
    return s ? { bounds: s.bounds, ends: s.ends } : null;
  }, [stair, levels]);
  // One cut, over everything the drawing may show a ghost in: the section's
  // window and what the end details show around theirs. The end details draw
  // all of it; the section draws, and is fitted with, its own window only.
  const win = stored ? ghostWindowOf(stored.bounds) : null;
  const reach = stored ? ghostReachOf(stored) : null;
  const around = useMemo(
    () => (reach ? stairSectionGhost(model, stairId, hiddenLayerIds, reach) : null),
    // The window by its numbers: it is a new object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, stairId, hiddenLayerIds, engineTick, reach?.xMin, reach?.xMax, reach?.zMin, reach?.zMax],
  );
  const ghost = useMemo(
    () => (around && win ? stairGhostWithin(around, win) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [around, win?.xMin, win?.xMax, win?.zMin, win?.zMax],
  );

  // The tile turns back on the next store pass when its stair is gone.
  if (!stair) return null;

  const drawn = stairWithDraft(stair, draft);
  const editor = stairEditor(drawn.builder);
  const scene = editor ? editor.scene(drawn.params, stairSite({ levels }, drawn)) : null;

  /** A typed dimension, read against the stored stair: true = written (or already so), false = refused. */
  const typed = (dim: string, value: number): boolean => {
    const s = useStore.getState();
    const stored = s.model.stairs?.[stairId];
    const patch = stored && editor ? editor.typed(dim, stored.params, stairSite(s.model, stored), value) : null;
    if (!patch) return false;
    s.updateStairParams(stairId, patch);
    return true;
  };

  /**
   * A handle under drag: the draft becomes the stored stair with the handle's
   * patch for that travel. Nothing is written before the release, so the stored
   * parameters are the drag's start for its whole length. `exact` = the travel
   * is a snap to the ghost: the handle's limits hold, its grid does not.
   */
  const dragged = (handle: string, delta: number, exact?: boolean) => {
    const s = useStore.getState();
    const stored = s.model.stairs?.[stairId];
    if (!stored || !editor) return;
    s.setStairDraft(stairId, editor.drag(handle, stored.params, stairSite(s.model, stored), delta, { exact }));
  };
  /** The drag is over: a release writes the draft as one edit, a cancel drops it. */
  const dragEnded = (commit: boolean) => {
    const s = useStore.getState();
    if (commit) s.commitStairDraft();
    else s.setStairDraft(stairId, null);
  };

  /**
   * Tab walks the controls and the dimension values and stays in the tile: past
   * the last stop it starts again at the first (Shift+Tab the other way round),
   * so it never lands in the chrome around the tiles.
   */
  const keepTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const stops = [...e.currentTarget.querySelectorAll<HTMLElement | SVGElement>('button:not(:disabled), input, select, [tabindex="0"]')];
    const edge = e.shiftKey ? 0 : stops.length - 1;
    if (stops.length === 0 || stops[edge] !== document.activeElement) return;
    e.preventDefault();
    stops[e.shiftKey ? stops.length - 1 : 0].focus();
  };

  return (
    <div className="se-tile" onKeyDown={keepTab}>
      {scene ? (
        <StairEditorCanvas
          scene={scene}
          floorNames={floorNamesOf(levels, stair)}
          onTyped={typed}
          onDrag={dragged}
          onDragEnd={dragEnded}
          ghost={ghost}
          endGhost={around}
          snapTolerance={snapTolerance}
        />
      ) : (
        <div className="se-empty">Nothing to draw for these settings</div>
      )}
    </div>
  );
};
