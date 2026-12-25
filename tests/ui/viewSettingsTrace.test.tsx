// @vitest-environment jsdom
/**
 * The trace in the View settings card (v72, the trace is a view setting):
 * the Trace field shows only with a 2D tile; its popover picks a drawing or
 * None; the model is listed as "The model" only while an item is open;
 * revolve editors are never offered; a linked view whose trace differs from
 * the working one shows the Changed dot on the field.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { TileChrome } from '@ui/tiles/TileChrome';
import { ViewSettingsCard } from '@ui/tiles/ViewSettingsCard';
import { TRACE_MODEL_LABEL } from '@ui/traceTargets';
import { hostSpaceIdOf, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

beforeEach(() => {
  useDisplayPrefs.setState({ navTab: 'views', navStyle: 'tabs', navLens: 'doc', navOpen: {}, inheritanceMarks: 'both' });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

/** The chrome of every tile on screen, and the card. */
const Tiles = () => {
  const tiles = useStore((st) => st.tiles);
  return (
    <>
      {Object.values(tiles.tiles).map((t) => (
        <div key={t.id} data-tile={t.id}>
          <TileChrome tile={t} full={false} last={false} menuOpen={false} onMenu={() => {}} />
        </div>
      ))}
      <ViewSettingsCard />
    </>
  );
};

const card = () => screen.getByRole('dialog', { name: 'View settings' });
const traceButton = () => within(card()).getByRole('button', { name: /^Trace: / });
const menuLabels = () => screen.getAllByRole('menuitem').map((b) => b.textContent ?? '');

/** A 2D drawing item next to the model; the canvas stays on the model. */
const addDrawing = (): string => {
  const hostId = hostSpaceIdOf(s());
  const id = s().addItem('drawing-2d');
  if (s().activeSpaceId !== hostId) s().switchSpace(hostId);
  return id;
};

const openCard = async () => {
  render(<Tiles />);
  await userEvent.click(screen.getAllByRole('button', { name: /^View settings/ })[0]);
};

describe('the Trace field of the View settings card', () => {
  it('shows with a 2D tile and not in a 3D-only layout', async () => {
    s().setViewportLayout('2d');
    await openCard();
    expect(within(card()).getByText('Trace')).toBeInTheDocument();
    expect(traceButton()).toHaveTextContent('None');
    s().closeViewSettingsCard();
    cleanup();

    s().setViewportLayout('3d');
    expect(Object.values(s().tiles.tiles).map((t) => t.item.kind)).toEqual(['3d']);
    await openCard();
    expect(within(card()).queryByText('Trace')).toBeNull();
  });

  it('picking a drawing sets the working trace; None clears it', async () => {
    const drawing = addDrawing();
    const name = s().spaces[drawing]!.name;
    s().setViewportLayout('2d');
    await openCard();
    expect(within(card()).queryByLabelText('Trace colour')).toBeNull();
    await userEvent.click(traceButton());
    await userEvent.click(screen.getByRole('menuitem', { name: new RegExp(name) }));
    expect(s().workingTrace).toMatchObject({ spaceId: drawing, enabled: true });
    expect(traceButton()).toHaveTextContent(name);
    expect(within(card()).getByLabelText('Trace colour')).toBeInTheDocument();

    // Show trace toggles it off and on again.
    await userEvent.click(traceButton());
    await userEvent.click(screen.getByRole('menuitem', { name: /Show trace/ }));
    expect(s().workingTrace?.enabled).toBe(false);

    await userEvent.click(traceButton());
    await userEvent.click(screen.getByRole('menuitem', { name: /^None/ }));
    expect(s().workingTrace).toBeNull();
    expect(within(card()).queryByLabelText('Trace colour')).toBeNull();
  });

  it('lists the model as "The model" only while an item is open; never a revolve editor', async () => {
    const hostId = hostSpaceIdOf(s());
    addDrawing();
    s().addRevolveSpace();
    s().switchSpace(hostId);
    s().setViewportLayout('2d');
    await openCard();
    await userEvent.click(traceButton());
    expect(menuLabels().some((t) => t.includes(TRACE_MODEL_LABEL))).toBe(false);
    expect(menuLabels().some((t) => t.includes('Revolve'))).toBe(false);
    s().closeViewSettingsCard();
    cleanup();

    const item = s().addItem('drawing-2d');
    s().openItem({ kind: 'drawing-2d', id: item });
    expect(s().activeSpaceId).toBe(item);
    await openCard();
    await userEvent.click(traceButton());
    const labels = menuLabels();
    expect(labels.some((t) => t.includes(TRACE_MODEL_LABEL))).toBe(true);
    // The model's own Space name is never one more drawing, and the item never traces itself.
    expect(labels.some((t) => t.includes(s().spaces[hostId]!.name))).toBe(false);
    expect(labels.some((t) => t.includes(s().spaces[item]!.name))).toBe(false);
    await userEvent.click(screen.getByRole('menuitem', { name: new RegExp(TRACE_MODEL_LABEL) }));
    expect(s().workingTrace?.spaceId).toBe(hostId);
  });

  it('a linked view whose trace differs shows the changed dot on the field', async () => {
    const drawing = addDrawing();
    const m: SceneModel = structuredClone(s().model);
    m.views.vT = {
      id: 'vT',
      name: 'Traced plan',
      kind: 'plan',
      levelId: s().activeLevelId,
      scale: 100,
      trace: { spaceId: drawing, color: '#ff0000', enabled: true },
    };
    useStore.setState({ model: m, history: { past: [], future: [] } });
    s().setViewportLayout('2d');
    s().openView('vT');
    s().setTraceRefSpace(null);
    await openCard();
    const field = traceButton().closest('.vs-f') as HTMLElement;
    expect(field.querySelector('.vt-wdot')).not.toBeNull();
    expect(traceButton()).toHaveClass('chg');
  });
});
