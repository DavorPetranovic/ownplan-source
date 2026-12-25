// @vitest-environment jsdom
/**
 * Railing palette and Properties (v95): height, type and baluster spacing in
 * the palette commit once each; a 150 mm spacing shows the gap warning; glass
 * hides the spacing; Properties shows the largest gap and the host.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { LEVEL_0_ID, createStair, emptyModel } from '@core/index';
import { useStore } from '@state/store';
import { RailingActions } from '@ui/palette/RailingActions';
import { RailingProperties } from '@ui/panels/RailingProperties';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const commit = (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  fireEvent.keyDown(el, { key: 'Enter' });
};

const withRailing = (spacing?: number): string => {
  useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
  return s().addRailing({ path: [[0, 0], [3000, 0]], ...(spacing ? { balusterSpacing: spacing } : {}) });
};

describe('railing palette', () => {
  it('edits height, spacing and type; each commit is one undo step', () => {
    const id = withRailing();
    render(<RailingActions railingId={id} />);
    expect(screen.queryByText(/is over 125 mm/)).not.toBeInTheDocument();
    commit(screen.getByLabelText('Height'), '1100');
    expect(s().model.railings![id].height).toBe(1100);
    commit(screen.getByLabelText('Baluster spacing'), '150');
    expect(s().model.railings![id].balusterSpacing).toBe(150);
    expect(screen.getByText('Gap 130 mm is over 125 mm')).toBeInTheDocument();
    s().undo();
    expect(s().model.railings![id].balusterSpacing).toBeUndefined();
    expect(s().model.railings![id].height).toBe(1100);
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'glass' } });
    expect(s().model.railings![id].type).toBe('glass');
    expect(screen.queryByLabelText('Baluster spacing')).not.toBeInTheDocument();
  });

  it('a hosted railing cannot be moved from its palette', () => {
    const m = emptyModel();
    const stairId = createStair(m, { position: [0, 0], width: 1000, going: 250, risers: 15, levelId: LEVEL_0_ID });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const [id] = s().addRailingsOnStair(stairId, 'left');
    render(<RailingActions railingId={id} />);
    expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled();
  });
});

describe('railing Properties', () => {
  it('shows the largest gap, flagged over 125 mm', () => {
    const id = withRailing(150);
    render(<RailingProperties railingId={id} />);
    expect(screen.getByText('130 mm (over 125)')).toBeInTheDocument();
  });

  it('names the stair a hosted railing follows', () => {
    const m = emptyModel();
    const stairId = createStair(m, { position: [0, 0], width: 1000, going: 250, risers: 15, levelId: LEVEL_0_ID, name: 'Main stair' });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const [id] = s().addRailingsOnStair(stairId, 'right');
    render(<RailingProperties railingId={id} />);
    expect(screen.getByText('Main stair, right side')).toBeInTheDocument();
    expect(screen.getByLabelText('Height')).toHaveValue(865);
  });
});
