// @vitest-environment jsdom
/** Flip viewing side: on sections and interior elevations, not on exterior elevations. */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { SectionLineActions } from '@ui/palette/SectionLineActions';
import { sectionLinePanel } from '@ui/panels/kinds/SectionLinePanel';
import type { SectionLine } from '../../src/core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const withMarker = (marker?: SectionLine['marker']): void => {
  const { model } = useStore.getState();
  const line: SectionLine = { id: 'l', name: 'S', a: [0, 0], b: [1000, 0], side: 1, viewId: 'v', ...(marker ? { marker } : {}) };
  useStore.setState({
    model: {
      ...model,
      sectionLines: { l: line },
      views: { ...model.views, v: { id: 'v', name: 'S', kind: 'section', scale: 100, sectionLineId: 'l' } },
    },
  });
};

describe('Flip viewing side', () => {
  for (const [marker, shown] of [[undefined, true], ['interior', true], ['elevation', false]] as const)
    it(`${marker ?? 'section'}: ${shown ? 'shown' : 'hidden'}`, () => {
      withMarker(marker);
      const { unmount } = render(<SectionLineActions lineId="l" />);
      expect(screen.queryAllByRole('button', { name: 'Flip viewing side' })).toHaveLength(shown ? 1 : 0);
      unmount();
      const Panel = sectionLinePanel.Panel;
      render(<Panel id="l" slot="head" ctx={{ isRevolveSpace: false, isEditorSpace: false }} />);
      expect(screen.queryAllByText('Flip viewing side')).toHaveLength(shown ? 1 : 0);
      expect(screen.queryAllByText('Looks')).toHaveLength(shown ? 1 : 0);
    });
});
