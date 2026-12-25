/**
 * Properties of the next lamp (v126). The layer and the renovation rows come in
 * as children (ToolProperties.tsx).
 */
import type { ReactNode } from 'react';
import { useStore } from '@state/store';
import { LampRows } from './LampRows';
import { PropCard } from './PropCard';

export const LampToolCard = ({ children }: { children?: ReactNode }) => {
  const v = useStore((s) => s.toolDefaults.lamp);
  const set = useStore((s) => s.setToolDefaults);
  return (
    <PropCard title="New lamp" icon="lamp">
      <LampRows value={v} onChange={(patch) => set('lamp', patch)} />
      {children}
    </PropCard>
  );
};
