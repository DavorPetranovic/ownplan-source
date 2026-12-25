// @vitest-environment jsdom
/**
 * Doors and windows as object types (v81), stage 2 UI: the Door card's Type
 * select lists the object Spaces hosted as doors, picking one types the
 * opening, and the type's own plain variables show as fields of the card. The
 * Object Editor offers "Hosted as".
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { OpeningProperties } from '@ui/panels/ToolProperties';
import { ObjectEditorPanel } from '@ui/panels/ObjectEditorPanel';
import { useStore } from '@state/store';
import { clearOpeningTypeCache, createWall, emptyModel } from '@core/index';
import { buildOpeningTypeFixture } from '../helpers/openingTypeFixture';

/** Types a value into a number field and leaves it: the field commits on blur. */
const commitNum = (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
});

const setup = () => {
  const fx = buildOpeningTypeFixture('Door - Panel');
  s().setSpaceObjectHost(fx.spaceId, 'door');
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  m.walls[wallId].height = 3000;
  useStore.setState({ model: m, history: { past: [], future: [] } });
  const id = s().addOpening({ wallId, segIndex: 0, distance: 1000, width: 920, kind: 'door', headHeight: 2100 })!;
  return { fx, id };
};

describe('Door card: object type', () => {
  it('lists hosted door Spaces, types the opening, and shows the type values', () => {
    const { fx, id } = setup();
    render(<OpeningProperties openingId={id} />);
    const select = screen.getByRole('combobox', { name: 'Type' });
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['None', 'Door - Panel']);
    expect(screen.queryByRole('spinbutton', { name: 'Leaf Inset' })).toBeNull();

    fireEvent.change(select, { target: { value: fx.spaceId } });
    expect(s().model.openings![id].typeId).toBe(fx.spaceId);
    // Plain, non-reserved variables only: Leaf Inset, never Width / OpenAngle / the calculated ones.
    const inset = screen.getByRole('spinbutton', { name: 'Leaf Inset' });
    expect(inset).toHaveValue(50);
    expect(screen.queryByRole('spinbutton', { name: 'OpenAngle' })).toBeNull();
    expect(screen.queryByRole('spinbutton', { name: 'Leaf Width' })).toBeNull();
    commitNum(inset, '70');
    expect(s().model.openings![id].values).toEqual({ [fx.vars.leafInset]: 70 });

    fireEvent.change(select, { target: { value: '' } });
    expect(s().model.openings![id].typeId).toBeUndefined();
  });

  it('the Object Editor flags its Space as a door or window type', () => {
    const fx = buildOpeningTypeFixture('Plain');
    s().switchSpace(fx.spaceId);
    render(<ObjectEditorPanel />);
    const hosted = screen.getByRole('combobox', { name: 'Hosted as' });
    expect(hosted).toHaveValue('');
    fireEvent.change(hosted, { target: { value: 'window' } });
    expect(s().spaces[fx.spaceId].object?.host).toBe('window');
    fireEvent.change(hosted, { target: { value: '' } });
    expect(s().spaces[fx.spaceId].object?.host).toBeUndefined();
    // A skylight type shows and sets its host (R6 review).
    fireEvent.change(hosted, { target: { value: 'skylight' } });
    expect(s().spaces[fx.spaceId].object?.host).toBe('skylight');
    expect(hosted).toHaveValue('skylight');
  });
});
