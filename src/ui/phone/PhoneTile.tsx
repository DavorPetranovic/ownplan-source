/**
 * The one picture a phone shows: the tile in focus, without the tools, menus
 * and marks a computer has around it. What a phone cannot show gives way to
 * the first sheet or plan.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { TileIdContext } from '@render/tileContext';
import { Viewport2D } from '@render/Viewport2D';
import { Viewport3D } from '@render/Viewport3D';
import { nothingDrawn, useOpening } from '@state/opening';
import { begin3d, canDraw, opens3d, stop3d, usePhone3d } from '@state/phone3d';
import { usePreparing } from '@state/preparing';
import { useStore } from '@state/store';
import { canvasOf, tileCount, type Tile } from '@state/tileLayout';
import { openTarget } from '../navigator/navActions';
import { useNavInput } from '../navigator/useNavRows';
import { SheetView } from '../SheetView';
import { ViewLoading } from '../tiles/ViewLoading';
import { firstToShow, isPicture } from './drawerRows';
import { byHand, TouchPlane, toStart, type Picture } from './TouchPlane';

/** The picture stays complete for this long before the view counts as come through, ms. */
const THROUGH_MS = 1500;
/** A browser that gives its graphics back does so within this, in front, ms. */
const BACK_MS = 5000;
/** Graphics that go this soon after the page came to the front went while it was in the back, ms. */
const CAME_MS = 2000;

/** `view`: which one of which project, for the mark that is left while it is built. */
const View3d = ({ tileId, view }: { tileId: string; view: string }) => {
  const ref = useRef<HTMLDivElement>(null);
  const complete = usePreparing(({ views }) => [...views].some(([c, v]) => ref.current?.contains(c) && v.seen && !v.lacking && !v.plants));
  const building = useRef<ReturnType<typeof begin3d> | null>(null);
  useLayoutEffect(() => {
    const b = (building.current = begin3d());
    return () => b.leave();
  }, [view]);
  useEffect(() => {
    if (!complete) return;
    const timer = setTimeout(() => building.current?.done(), THROUGH_MS);
    return () => clearTimeout(timer);
  }, [complete, view]);
  useEffect(() => {
    const el = ref.current!;
    let timer = 0;
    let gone = false;
    let blame = false;
    let came = -Infinity;
    const inFront = (): boolean => document.visibilityState === 'visible';
    // A page in the back gets its graphics again when it comes to the front.
    const wait = (): void => {
      window.clearTimeout(timer);
      if (gone && inFront()) timer = window.setTimeout(() => stop3d(blame, view), BACK_MS);
    };
    const lost = (): void => {
      gone = true;
      // A phone takes the graphics of a page in the back for itself.
      blame = inFront() && performance.now() - came > CAME_MS;
      wait();
    };
    const back = (): void => {
      gone = false;
      wait();
    };
    const turned = (): void => {
      if (inFront()) came = performance.now();
      wait();
    };
    document.addEventListener('visibilitychange', turned);
    el.addEventListener('webglcontextlost', lost, true);
    el.addEventListener('webglcontextrestored', back, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', turned);
      el.removeEventListener('webglcontextlost', lost, true);
      el.removeEventListener('webglcontextrestored', back, true);
    };
  }, [view]);
  return (
    <div className="ph-view" ref={ref}>
      <Viewport3D tileId={tileId} />
      <ViewLoading />
    </div>
  );
};

const Shown = ({ tile, picture, view }: { tile: Tile; picture: Picture; view: string }) => {
  const ref = useRef<HTMLDivElement>(null);
  const open = useStore((s) => `${tile.item.refId} ${s.activeViewId} ${s.activeLevelId}`);
  useEffect(() => void (byHand.moved = false), [open, view]);
  useEffect(() => {
    let first = true;
    const ob = new ResizeObserver(() => {
      if (!first && !byHand.moved && picture === '2d') requestAnimationFrame(() => toStart(tile.id));
      first = false;
    });
    ob.observe(ref.current!);
    return () => ob.disconnect();
  }, [tile.id, picture]);
  return (
    <div className="ph-picture" ref={ref}>
      <div className="ph-drawn" data-tile={tile.id} data-kind={tile.item.kind}>
        {picture === '2d' ? <Viewport2D tileId={tile.id} /> : picture === '3d' ? <View3d tileId={tile.id} view={view} /> : tile.item.refId && <SheetView sheetId={tile.item.refId} />}
      </div>
      <TouchPlane tileId={tile.id} picture={picture} />
    </div>
  );
};

/** In place of a picture this phone cannot show: the drawer has the others. */
const Cannot = () => <div className="ph-cannot">This phone cannot show this view.</div>;

export const PhoneTile = () => {
  const layout = useStore((s) => s.tiles);
  const tile = layout.tiles[layout.focusedTileId];
  const pictured = useStore((s) => !!tile && isPicture(s, tile));
  // Before the first project is here there is nothing to set up a canvas for.
  const waiting = useOpening((s) => s.what !== null);
  const bare = useStore((s) => nothingDrawn(s.model) && !Object.keys(s.model.sheets).length);
  const phone = usePhone3d();
  const view = useStore((s) => [s.currentProject?.kind, s.currentProject?.kind === 'project' && s.currentProject.id, tile?.item.refId].join());
  const stopped = phone.stopped === view;
  const input = useNavInput();

  // A project may have been saved with several tiles.
  const many = tileCount(layout) > 1;
  useEffect(() => {
    if (many) useStore.getState().closeOtherTiles();
  }, [many]);

  const canvas = tile ? canvasOf(tile.item.kind) : 'doc';
  const picture: Picture | null = !pictured || canvas === 'doc' ? null : canvas;
  const elsewhere = !picture || (picture === '3d' && !stopped && !(opens3d(phone) && canDraw()));
  const instead = elsewhere && !(waiting && bare) ? firstToShow(input) : null;
  const nowhere = elsewhere && !instead;
  useEffect(() => {
    if (instead) openTarget(instead.target);
  }, [instead]);

  if ((waiting && bare) || !tile || instead) return null;
  if (nowhere || !picture || (picture === '3d' && stopped) || (picture !== 'sheet' && !canDraw())) return <Cannot />;
  return (
    <TileIdContext.Provider value={tile.id}>
      <Shown key={`${tile.id}:${picture}`} tile={tile} picture={picture} view={view} />
    </TileIdContext.Provider>
  );
};
