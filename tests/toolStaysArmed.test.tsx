// @vitest-environment jsdom
/** Requests 15356c5d: a tool stays on after it places an element; Escape, or another command, ends it. */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LEVEL_0_ID, emptyModel } from '@core/index';
import { useStore } from '@state/store';
import { drawOwnsKeys } from '@state/drawRepeat';
import { DrawControls } from '@ui/DrawControls';
import { useCommandShortcuts } from '@ui/commands/useCommandShortcuts';
import '@ui/commands'; // registers the commands
import { handleGlobalKey } from '@ui/globalKeys';

const INITIAL = useStore.getState();
const s = () => useStore.getState();
beforeEach(() => useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID }));
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL, true);
});

const wall = (y = 0) => {
  s().addDrawPoint([0, y]);
  s().addDrawPoint([3000, y]);
  s().closeDraw();
};

describe('a drawing tool', () => {
  it('draws one wall after another, keeping its method and kind', () => {
    s().startDrawWall('fence');
    s().setDrawShape('polygon');
    wall(0);
    expect(s().draw).toMatchObject({ mode: 'wall', siteKind: 'fence', points: [] });
    wall(2000);
    const walls = Object.values(s().model.walls);
    expect(walls).toHaveLength(2);
    expect(walls.every((w) => w.siteKind === 'fence')).toBe(true);
    expect(s().history.past).toHaveLength(2);
  });

  it('keeps a construction line a construction line', () => {
    s().startDrawReferenceLine();
    wall();
    expect(s().draw).toMatchObject({ mode: 'polyline', construction: true, points: [] });
  });

  it('stays on when the outline crosses itself', () => {
    s().startDrawRegion('polygon');
    s().closeDraw([[0, 0], [1000, 1000], [1000, 0], [0, 1000]]);
    expect(s().notice).toBe('Shape crosses itself.');
    expect(s().draw).toMatchObject({ mode: 'region', points: [] });
  });

  it('Escape drops the points placed, then ends the tool', () => {
    render(<DrawControls />);
    act(() => {
      s().startDrawWall();
      s().addDrawPoint([0, 0]);
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(s().draw).toMatchObject({ mode: 'wall', points: [] });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(s().draw).toBeNull();
  });

  it('leaves the keyboard to undo and the tool letters until a point is placed', () => {
    const Keys = () => {
      useCommandShortcuts();
      return null;
    };
    render(<Keys />);
    act(() => {
      s().startDrawWall();
      wall();
    });
    expect(drawOwnsKeys(s().draw)).toBe(false);
    act(() => void fireEvent.keyDown(window, { key: 'z', ctrlKey: true }));
    expect(Object.keys(s().model.walls)).toHaveLength(0);
    expect(s().draw?.mode).toBe('wall'); // still on
    act(() => s().addDrawPoint([0, 0]));
    expect(drawOwnsKeys(s().draw)).toBe(true);
  });

  it('keys typed in another field are that field\'s', () => {
    render(
      <>
        <DrawControls />
        <input aria-label="Name" />
      </>,
    );
    act(() => s().startDrawWall());
    const input = document.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
    input.focus();
    for (const key of ['a', 'Backspace', 'Enter']) expect(fireEvent.keyDown(input, { key }), key).toBe(true);
    expect(s().draw?.arcMode).toBeFalsy();
    // A field that commits on Enter by losing focus does so before the window hears the key.
    act(() => {
      s().addDrawPoint([0, 0]);
      s().addDrawPoint([3000, 0]);
      s().setDrawCursor([4000, 500]);
    });
    input.addEventListener('keydown', () => input.blur());
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(s().draw?.points).toHaveLength(2);
  });

  /** The HUD under a parent with the app's own listener, as App mounts them. */
  const App = () => {
    useEffect(() => {
      const onKey = (e: KeyboardEvent) => handleGlobalKey(s(), e);
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }, []);
    return <DrawControls />;
  };

  it('Escape ends the tool and nothing else; Delete reaches the selection while nothing is placed', () => {
    render(<App />);
    act(() => {
      s().startDrawWall();
      wall();
    });
    const id = Object.keys(s().model.walls)[0];
    act(() => s().selectWall(id));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(s().draw).toBeNull();
    expect(s().selectedWallId).toBe(id);

    act(() => {
      s().startDrawWall();
      s().selectWall(id);
      s().addDrawPoint([0, 5000]);
    });
    fireEvent.keyDown(window, { key: 'Backspace' }); // takes the point back, not the wall
    expect(s().draw?.points).toEqual([]);
    fireEvent.keyDown(window, { key: 'Backspace' }); // one press too many
    expect(s().model.walls[id]).toBeDefined();
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(s().model.walls[id]).toBeUndefined();
  });

  it('opening a group, whose frame differs, ends the armed tools', () => {
    useStore.setState({ activeGroupId: null });
    s().startDrawWall();
    useStore.setState({ activeGroupId: 'g' });
    expect(s().draw).toBeNull();
    useStore.setState({ activeGroupId: null });
    s().startRoofTool();
    useStore.setState({ activeTerrainId: 't' });
    expect(s().roofTool).toBeNull();
  });

  it('a text box keeps the Paper size for the next one', () => {
    const box = () => s().closeDraw([[0, 0], [2000, 0], [2000, 1000], [0, 1000]]);
    s().startDrawTextBox();
    box();
    s().setTextToolSpace('paper');
    s().setTextToolText('Note');
    s().placeText([0, 0]);
    expect(drawOwnsKeys(s().draw)).toBe(false);
    box();
    expect(s().textTool?.space).toBe('paper');
  });

  it('a one-off outline still ends', () => {
    s().startDrawRegion('polygon');
    s().closeDraw([[0, 0], [4000, 0], [4000, 4000], [0, 4000]]);
    s().cancelDraw();
    const id = Object.keys(s().model.extrusions)[0];
    s().startDrawHole(id);
    s().closeDraw([[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]]);
    expect(s().draw).toBeNull();
  });

  it('Move, Rotate and Mirror take over from an armed tool', () => {
    s().startDrawWall();
    wall();
    const id = Object.keys(s().model.walls)[0];
    s().selectWall(id);
    s().startSelectionMove();
    expect(s().move).not.toBeNull();
    expect(s().draw).toBeNull();
    s().cancelMove();
    s().startSectionLine();
    s().selectWall(id);
    s().startSelectionRotate();
    expect(s().rotate).not.toBeNull();
    expect(s().sectionTool).toBeNull();
  });
});

describe('the point tools', () => {
  const esc = () => handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));

  it('Stair, Roof and Section place one after another until Escape', () => {
    s().startStairTool();
    for (const x of [0, 5000]) {
      s().clickStairTool([x, 0]);
      s().clickStairTool([x, 3000]);
    }
    expect(Object.keys(s().model.stairs ?? {})).toHaveLength(2);
    esc();
    expect(s().stairTool).toBeNull();

    s().startRoofTool();
    for (const x of [0, 12000]) {
      s().clickRoofTool([x, 0]);
      s().clickRoofTool([x + 8000, 5000]);
    }
    expect(Object.keys(s().model.roofs ?? {})).toHaveLength(2);
    esc();
    expect(s().roofTool).toBeNull();

    s().startSectionLine();
    for (const y of [0, 5000]) {
      s().placeSectionPoint([0, y]);
      s().placeSectionPoint([8000, y]);
    }
    expect(Object.keys(s().model.sectionLines)).toHaveLength(2);
    esc();
    expect(s().sectionTool).toBeNull();
  });
});
