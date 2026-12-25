// @vitest-environment jsdom
/**
 * The stringer stair's card: a size it would draw at another value is refused,
 * the Flight summary tells a first riser of its own height, and with several
 * stairs the Materials group reads and writes only the stairs with that part.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { createStair, emptyModel, LEVEL_0_ID, type StairParams } from '@core/index';
import { useStore } from '@state/store';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { StairProperties } from '@ui/panels/ToolProperties';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const modelWith = (builders: string[], params: StairParams = {}) => {
  const m = emptyModel();
  m.levels.up = { id: 'up', name: 'Up', elevation: 900 };
  m.materials.steel = { id: 'steel', name: 'Steel', color: '#f2f2ee', roughness: 0.4, metalness: 0 };
  const ids = builders.map((builder, i) =>
    createStair(m, { position: [i * 9000, 0], levelId: LEVEL_0_ID, builder, ...(builder === 'stringer' ? { params: { risers: 6, risersAuto: false, ...params } } : {}) }),
  );
  return { m, ids };
};
/** The card of one stringer stair with the stair editor open on it. */
const card = (params: StairParams) => {
  const { m, ids } = modelWith(['stringer'], params);
  useStore.setState({ model: m });
  s().openStairEditor(ids[0]);
  return { id: ids[0], ...render(<StairProperties stairId={ids[0]} />) };
};
const type = (name: string, value: string) => {
  const el = screen.getByRole('spinbutton', { name });
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};
const params = (id: string) => s().model.stairs![id].params;
const summaryOf = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('details.sp-grp')].find((d) => d.querySelector('.sp-grp-t')!.textContent === title)!;

describe('stringer stair card', () => {
  it('refuses a first riser past its limit, so no other value waits behind the field', () => {
    const { id } = card({ firstRiser: 150 });
    type('First riser height', '2000');
    expect(params(id).firstRiser).toBe(150);
    expect(screen.getByRole('spinbutton', { name: 'First riser height' })).toHaveValue(150);
    type('First riser height', '200');
    expect(params(id).firstRiser).toBe(200);
  });

  it('refuses a bearing plate thicker than the room under the tread', () => {
    const { id } = card({ support: 'bar', plateThickness: 15 });
    type('Plate thickness', '400');
    expect(params(id).plateThickness).toBe(15);
    type('Plate thickness', '99');
    expect(params(id).plateThickness).toBe(99);
  });

  it('refuses a top tread under nosing and half a going', () => {
    const { id } = card({ topTreadDepth: 700 });
    type('Top tread depth', '100');
    expect(params(id).topTreadDepth).toBe(700);
  });

  it('the Flight summary adds up to the stair height', () => {
    const own = card({ firstRiser: 150, risers: 4 });
    expect(summaryOf('Flight').querySelector('.sp-grp-s')).toHaveTextContent('150 + 3 × 250 · run 900');
    own.unmount();
    card({});
    expect(summaryOf('Flight').querySelector('.sp-grp-s')).toHaveTextContent('6 × 150 · run 1500');
  });

  it('a part without a material reads Part colour, apart from a material named Default', () => {
    card({});
    const group = summaryOf('Materials');
    expect(group.querySelector('.sp-grp-s')).toHaveTextContent('Part colour');
    const names = [...within(group).getByLabelText<HTMLSelectElement>('Treads').options].map((o) => o.textContent);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('materials of several stairs', () => {
  it('sit in a Materials group, and a part row keeps to the stairs that have the part', () => {
    const { m, ids } = modelWith(['stringer', 'stringer', 'basic']);
    for (const id of ids.slice(0, 2)) m.stairs![id].materials = { stringer: 'steel' };
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, multiSelection: ids.map((id) => ({ kind: 'stair', id })) });
    render(<SelectionSettingsPanel />);
    const rows = within(summaryOf('Materials'));
    // The straight flight has no stringer: the others agree.
    expect(rows.getByLabelText('Stringers')).toHaveValue('steel');
    fireEvent.change(rows.getByLabelText('Posts'), { target: { value: 'steel' } });
    expect(ids.map((id) => s().model.stairs![id].materials)).toEqual([
      { stringer: 'steel', post: 'steel' },
      { stringer: 'steel', post: 'steel' },
      undefined,
    ]);
    fireEvent.change(rows.getByLabelText('Treads'), { target: { value: 'steel' } });
    for (const id of ids) expect(s().model.stairs![id].materials?.tread).toBe('steel');
    fireEvent.change(rows.getByLabelText('Stringers'), { target: { value: '' } });
    expect(s().model.stairs![ids[0]].materials).toEqual({ post: 'steel', tread: 'steel' });
  });
});
