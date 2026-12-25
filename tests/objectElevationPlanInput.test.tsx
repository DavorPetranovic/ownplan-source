// @vitest-environment jsdom
/**
 * Plan-only input stays in plan tiles. An object editor's Front / Side / Left
 * tile draws the object in elevation, so:
 * 1. the plan draw / place / transform overlays are not mounted there (no
 *    preview, no click lands as a plan point), while the Top tile and a
 *    building plan tile keep them; the status bar points to the Top view;
 * 2. Move / Rotate / Mirror do not start from an elevation tile and the face
 *    palette does not offer them there;
 * 3. the elevation-native gestures still work: tilt and datum link.
 */
import './ui/indexedDBStub'; // must load before @state/store
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { tileOrder } from '@state/tileLayout';
import {
  PLAN_INPUT_HINT,
  PLAN_TRANSFORM_NOTICE,
  planHudTile,
  planInputBlocked,
  planInputTile,
  tileSketchPlane,
} from '@state/slices/tiles';
import { idleOverlaysStandDown } from '../src/render/scene2d/commandActive';
import { buildElevationScene } from '@core/index';
import { TileIdContext } from '../src/render/tileContext';
import { PlanInputOnly } from '../src/render/scene2d/PlanInputOnly';
import { FaceActions } from '../src/ui/palette/FaceActions';
import { commandHint } from '../src/ui/StatusBar';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const ordered = () => tileOrder(s().tiles.tree).map((id) => s().tiles.tiles[id]);
const tileOf = (plane: 'top' | 'front' | 'left') =>
  ordered().find((t) => t.item.kind === 'plan' && tileSketchPlane(s(), t.id) === plane)!;
const tile3d = () => ordered().find((t) => t.item.kind === '3d')!;

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  s().cancelDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** An object editor holding one 1000 x 1000 x 500 member. */
const objectWithMember = (): string => {
  s().addObjectSpace();
  const id = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
  s().setExtrusionHeight(id, 500);
  return id;
};

const Probe = ({ tileId }: { tileId: string | null }) => (
  <TileIdContext.Provider value={tileId}>
    <PlanInputOnly>
      <div data-testid="plan-overlay" />
    </PlanInputOnly>
  </TileIdContext.Provider>
);

describe('1. plan tools stay out of elevation tiles', () => {
  it('a Front tile mounts no plan overlay while the Top tile does, with a slab draw armed', () => {
    s().addObjectSpace();
    s().startDrawRegion('polygon');
    const top = tileOf('top');
    const front = tileOf('front');
    expect(planInputTile(s(), front.id)).toBe(false);
    expect(planInputTile(s(), top.id)).toBe(true);

    render(<Probe tileId={front.id} />);
    expect(screen.queryByTestId('plan-overlay')).toBeNull();
    cleanup();
    render(<Probe tileId={top.id} />);
    expect(screen.getByTestId('plan-overlay')).toBeInTheDocument();
  });

  it('the Left tile and a focused Front tile take no plan input either', () => {
    s().addObjectSpace();
    expect(planInputTile(s(), tileOf('left').id)).toBe(false);
    const front = tileOf('front');
    s().focusTile(front.id);
    expect(planInputTile(s(), front.id)).toBe(false);
    expect(planInputTile(s(), null)).toBe(false);
  });

  it('a building plan tile keeps plan input', () => {
    for (const t of ordered()) expect(planInputTile(s(), t.id)).toBe(true);
    expect(planInputTile(s(), null)).toBe(true);
    render(<Probe tileId={ordered()[0]?.id ?? null} />);
    expect(screen.getByTestId('plan-overlay')).toBeInTheDocument();
  });

  it('every plan draw / place / transform overlay sits inside the gate; pick, marquee and tilt do not', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/render/Viewport2D.tsx'), 'utf8');
    const open = src.indexOf('<PlanInputOnly>');
    const close = src.indexOf('</PlanInputOnly>');
    expect(open).toBeGreaterThan(0);
    const inside = (name: string) => {
      const at = src.indexOf(`<${name} />`);
      return at > open && at < close;
    };
    for (const name of [
      'DrawOverlay',
      'MoveOverlay',
      'RotateOverlay',
      'MirrorOverlay',
      'CopyArrayOverlay',
      'SplitOverlay',
      'PushPullOverlay',
      'MoveDimOverlay',
      'MeasureOverlay',
      'ContourOverlay',
      'SpotOverlay',
      'RegionOverlay',
      'CropOverlay',
      'SetOriginOverlay',
      'RotateRefOverlay',
      'DimensionOverlay',
      'SectionOverlay',
      'AlignDimOverlay',
      'TextOverlay',
    ])
      expect(inside(name), name).toBe(true);
    for (const name of ['ObjectTiltOverlay', 'MarqueeOverlay', 'PickOverlay', 'ObjectElevation2D'])
      expect(inside(name), name).toBe(false);
  });

  it('the status bar says to draw in the Top view over an elevation tile', () => {
    s().addObjectSpace();
    s().startDrawRegion('polygon');
    useStore.setState({ hoveredTileId: tileOf('front').id });
    expect(commandHint(s())).toBe(PLAN_INPUT_HINT);
    useStore.setState({ hoveredTileId: tileOf('top').id });
    expect(commandHint(s())).toMatch(/^Slab/);
  });
});

const refs = (id: string) => ({
    edgeIds: [],
    extrusionIds: [id],
    revolveIds: [],
    wallIds: [],
    terrainIds: [],
    groupIds: [],
    annotationIds: [],
    filledRegionIds: [],
});

describe('2. Move / Rotate / Mirror stay in the Top view', () => {
  it('a transform does not start from a Front tile; it does from the Top tile', () => {
    const id = objectWithMember();
    s().focusTile(tileOf('front').id);
    s().startSelectionMove(refs(id));
    s().startSelectionRotate(refs(id));
    s().startSelectionMirror(refs(id));
    expect(s().move).toBeNull();
    expect(s().rotate).toBeNull();
    expect(s().mirror).toBeNull();
    expect(s().notice).toBe(PLAN_TRANSFORM_NOTICE);

    s().focusTile(tileOf('top').id);
    s().startSelectionMove(refs(id));
    expect(s().move).not.toBeNull();
  });

  it('the face palette hides Move / Rotate / Mirror in an elevation and offers Tilt', () => {
    const id = objectWithMember();
    const palette = { target: { kind: 'face' as const, id }, x: 0, y: 0 };
    s().focusTile(tileOf('front').id);
    render(<FaceActions palette={palette} />);
    expect(screen.queryByRole('button', { name: 'Move' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Rotate/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Mirror/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Tilt' })).toBeInTheDocument();
    cleanup();

    s().focusTile(tileOf('top').id);
    render(<FaceActions palette={palette} />);
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tilt' })).toBeNull();
  });
});

describe('3. elevation-native gestures still work in an elevation tile', () => {
  it('tilt starts and commits from a Front tile', () => {
    const id = objectWithMember();
    s().focusTile(tileOf('front').id);
    const b = buildElevationScene(s().model, 'front').members.find((m) => m.id === id)!;
    s().startObjectTilt(id);
    expect(s().objectTilt).toMatchObject({ plane: 'front', stage: 'pivot' });
    s().addObjectTiltPoint([b.hMin, b.zMin]);
    s().addObjectTiltPoint([b.hMin + 100, b.zMin + 100]);
    expect(s().model.extrusions[id].tilt?.angle).toBeCloseTo(Math.PI / 4, 6);
  });

  it('a datum link made in a Front tile binds the member height', () => {
    const id = objectWithMember();
    s().focusTile(tileOf('front').id);
    const plane = s().addReferencePlane('z', 900)!;
    s().beginDatumLink(plane);
    const b = buildElevationScene(s().model, 'front').members.find((m) => m.id === id)!;
    s().updateHoverAt([(b.hMin + b.hMax) / 2, b.zMax - 50], 5, [0, 0], {
      levelId: s().activeLevelId,
      viewId: null,
      plane: 'front',
    });
    s().commitPick(false, 0, 0);
    const bound = Object.values(s().model.variables ?? {}).flatMap((v) => v.bindings);
    expect(bound).toContainEqual({ target: 'memberHeight', memberId: id });
  });
});

describe('4. a command armed in Top owns the elevation tiles too', () => {
  it('pick and marquee stand down in a Front tile while Mirror runs, and stay live in Top', () => {
    const id = objectWithMember();
    s().focusTile(tileOf('top').id);
    s().startSelectionMirror(refs(id));
    expect(s().mirror).not.toBeNull();
    // Front mounts no mirror capture plane, so the idle overlays must yield there.
    expect(idleOverlaysStandDown(s(), tileOf('front').id)).toBe(true);
    expect(idleOverlaysStandDown(s(), tileOf('left').id)).toBe(true);
    // In Top the mirror overlay's capture plane sits in front of them.
    expect(idleOverlaysStandDown(s(), tileOf('top').id)).toBe(false);
    s().cancelMirror();
  });

  it('idle, the overlays stay live in a Front tile (hover, select, datum link)', () => {
    objectWithMember();
    expect(idleOverlaysStandDown(s(), tileOf('front').id)).toBe(false);
  });

  it('the plan tool HUDs stay in the Top tile while a Front tile has focus', () => {
    s().addObjectSpace();
    s().startDrawRegion('polygon');
    s().addDrawPoint([0, 0]);
    const top = tileOf('top').id;
    s().focusTile(tileOf('front').id);
    expect(planHudTile(s())).toBe(top);
    s().focusTile(top);
    expect(planHudTile(s())).toBe(top);
  });

  it('a building model keeps the HUDs on the live 2D tile', () => {
    const live = ordered().find((t) => t.item.kind === 'plan');
    expect(planHudTile(s())).toBe(live?.id ?? null);
  });

  it('the face palette offers no Add / Subtract area in an elevation', () => {
    const id = objectWithMember();
    const palette = { target: { kind: 'face' as const, id }, x: 0, y: 0 };
    s().focusTile(tileOf('front').id);
    render(<FaceActions palette={palette} />);
    expect(screen.queryByRole('button', { name: /^Add area/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Subtract area/ })).toBeNull();
    cleanup();
    s().focusTile(tileOf('top').id);
    render(<FaceActions palette={palette} />);
    expect(screen.getByRole('button', { name: /^Add area/ })).toBeInTheDocument();
  });

  it('a 3D tile in hand after a Front tile takes plan transforms again', () => {
    const id = objectWithMember();
    s().focusTile(tileOf('front').id);
    expect(planInputBlocked(s())).toBe(true);
    s().focusTile(tile3d().id);
    expect(s().objectSketchPlane).toBe('front');
    expect(planInputBlocked(s())).toBe(false);
    s().startSelectionMove(refs(id));
    expect(s().move).not.toBeNull();
  });
});
