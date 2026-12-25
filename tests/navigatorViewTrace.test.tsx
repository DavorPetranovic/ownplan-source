// @vitest-environment jsdom
/**
 * The Trace row under a view in the Navigator (v72, the trace is a view
 * setting): a Manual 2D view edits it, a 3D view has none, a preset that sets
 * the trace shows it read-only, a preset that leaves it to the view keeps it
 * editable.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, resolveViewSettings, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { ViewOptionsBlock, type PickOption } from '@ui/navigator/ViewOptionsBlock';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** The project: the model plus one 2D drawing, "Survey", that a view can trace. */
const setup = (m: SceneModel) => {
  const st = s();
  useStore.setState({
    model: m,
    history: { past: [], future: [] },
    spaces: { ...st.spaces, survey: { id: 'survey', name: 'Survey', kind: '2d' } },
    spaceOrder: [...st.spaceOrder, 'survey'],
  });
};

const model = (): SceneModel => {
  const m = emptyModel();
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.v3 = { id: 'v3', name: 'Axo', kind: '3d', scale: 100 } as SceneModel['views'][string];
  return m;
};

const block = (viewId: string, openPicker = vi.fn()) =>
  render(
    <ViewOptionsBlock host={s().model} viewId={viewId} pad={0} marks={[]} openCell={null} openPicker={openPicker} />,
  );

/** The value cell of the row labelled `label`. */
const cellOf = (container: HTMLElement, label: string): HTMLElement | null => {
  const row = [...container.querySelectorAll('.dn-srow')].find((r) => r.querySelector('.dn-sl')?.textContent === label);
  return (row?.querySelector('.dn-vc') as HTMLElement) ?? null;
};

describe('Navigator view Cut height row', () => {
  it('a plan view edits its own cut height; empty returns it to the storey', () => {
    setup(model());
    const { container } = block('v1');
    const input = screen.getByLabelText('Cut height') as HTMLInputElement;
    expect(input.placeholder).toBe('1200 (storey)');
    fireEvent.change(input, { target: { value: '1500' } });
    fireEvent.blur(input);
    expect(s().model.views.v1.cutHeight).toBe(1500);
    cleanup();
    block('v1');
    const again = screen.getByLabelText('Cut height') as HTMLInputElement;
    expect(again.value).toBe('1500');
    fireEvent.change(again, { target: { value: '' } });
    fireEvent.blur(again);
    expect(s().model.views.v1.cutHeight).toBeUndefined();
    expect(container).toBeTruthy();
  });

  it('a 3D view has a 3D style row and no cut height', () => {
    setup(model());
    const { container } = block('v3');
    const labels = [...container.querySelectorAll('.dn-sl')].map((l) => l.textContent);
    expect(labels).toContain('3D style');
    expect(labels).not.toContain('Cut height');
  });
});

describe('Navigator view Trace row', () => {
  it('a Manual 2D view shows Trace after Works and no 3D style; picking a drawing stores the trace', () => {
    setup(model());
    const openPicker = vi.fn();
    const { container } = block('v1', openPicker);
    const labels = [...container.querySelectorAll('.dn-sl')].map((l) => l.textContent);
    expect(labels.indexOf('Trace')).toBe(labels.indexOf('Works status') + 1);
    // A 2D view has no 3D style; a plan view has its own cut height.
    expect(labels).not.toContain('3D style');
    const cell = cellOf(container, 'Trace')!;
    expect(within(cell).getByText('None')).toBeInTheDocument();
    cell.click();
    const options = openPicker.mock.calls[0][2] as PickOption[];
    expect(options[0].label).toBe('None');
    const survey = options.find((o) => o.label === 'Survey')!;
    expect(survey.value).toBe('d:survey');
    expect(options.some((o) => o.value === 'show')).toBe(false);
    const onPick = openPicker.mock.calls[0][3] as (value: string) => void;
    onPick(survey.value);
    const v = s().model.views.v1;
    expect(resolveViewSettings(v, s().model).trace).toMatchObject({ spaceId: 'survey', enabled: true });
    expect(v.trace?.color).toBeTruthy();
  });

  it('with a trace set, the picker offers Show trace, which switches it off', () => {
    const m = model();
    m.views.v1.trace = { spaceId: 'survey', color: '#123456', enabled: true };
    setup(m);
    const openPicker = vi.fn();
    const { container } = block('v1', openPicker);
    const cell = cellOf(container, 'Trace')!;
    expect(within(cell).getByText('Survey')).toBeInTheDocument();
    cell.click();
    const options = openPicker.mock.calls[0][2] as PickOption[];
    expect(options.find((o) => o.value === 'show')?.checked).toBe(true);
    (openPicker.mock.calls[0][3] as (value: string) => void)('show');
    expect(s().model.views.v1.trace).toEqual({ spaceId: 'survey', color: '#123456', enabled: false });
  });

  it('a 3D view has no Trace row', () => {
    setup(model());
    block('v3');
    expect(screen.queryByText('Trace')).toBeNull();
  });

  it('a preset that sets the trace shows it read-only', () => {
    const m = model();
    m.viewPresets.p = { id: 'p', name: 'Traced', settings: { trace: { spaceId: 'survey', color: '#e08a3c', enabled: true } } };
    m.views.v1 = { ...m.views.v1, settingsMode: 'preset', viewPresetId: 'p' };
    setup(m);
    const { container } = block('v1');
    const cell = cellOf(container, 'Trace')!;
    expect(cell.tagName).toBe('SPAN');
    expect(cell).toHaveClass('ro');
    expect(cell).toHaveTextContent('Survey');
  });

  it('a preset that leaves the trace to the view keeps the row editable', () => {
    const m = model();
    m.viewPresets.p = { id: 'p', name: 'Plain', settings: { scale: 200 } };
    m.views.v1 = { ...m.views.v1, settingsMode: 'preset', viewPresetId: 'p' };
    setup(m);
    const openPicker = vi.fn();
    const { container } = block('v1', openPicker);
    const cell = cellOf(container, 'Trace')!;
    expect(cell.tagName).toBe('BUTTON');
    cell.click();
    (openPicker.mock.calls[0][3] as (value: string) => void)('d:survey');
    expect(s().model.views.v1.trace?.spaceId).toBe('survey');
  });
});
