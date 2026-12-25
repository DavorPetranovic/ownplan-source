/**
 * The stairs of this tile's plan as covers (core/view/stairCover.ts): the
 * symbolic plan layers cut the lines of what lies under a stair with them, as
 * the print does. None while `on` is false (an open group, reveal mode) or the
 * plan has no stair; the array keeps its identity while the model does.
 */
import { useMemo } from 'react';
import { stairCovers, type StairCover } from '@core/index';
import { useStore } from '@state/store';
import { useRenoContext } from '../useRenoContext';
import { useTileLevelId, useTileView } from '../tileContext';

const NONE: StairCover[] = [];

export const useStairCovers = (on: boolean): StairCover[] => {
  const model = useStore((s) => s.model);
  const hidden = useStore((s) => s.hiddenLayerIds);
  const hiddenElements = useStore((s) => s.hiddenElementIds);
  const reno = useRenoContext(!on);
  const levelId = useTileLevelId();
  const cutHeight = useTileView()?.cutHeight;
  return useMemo(() => {
    if (!on || Object.keys(model.stairs ?? {}).length === 0) return NONE;
    const covers = stairCovers(model, levelId, { hidden, reno, cutHeight }).filter((c) => !hiddenElements[c.stairId]);
    return covers.length ? covers : NONE;
  }, [on, model, hidden, hiddenElements, reno, levelId, cutHeight]);
};
