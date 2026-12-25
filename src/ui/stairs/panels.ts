/**
 * Parameter panels of the stair builders, by builder id. The builders live in
 * pure core (`core/stairs/registry.ts`), which cannot hold React components,
 * so their panels register here. Every registered builder needs a panel
 * (tests/stairRegistry.test.ts checks it).
 *
 * A panel edits a SEED's params and does not know where the seed lives: the
 * Properties card of a placed stair hands it `stair.params` and writes through
 * `updateStairParams`; the armed Stair tool hands it its own seed and writes
 * through `setToolDefaults('stair', { params })`. Both sinks run the builder's
 * gate, so a panel only shapes the input.
 */
import type { FC } from 'react';
import type { StairParams, StairSite } from '@core/index';
import { BasicStairPanel } from './BasicStairPanel';
import { StringerStairPanel } from './StringerStairPanel';
import { HalfStairPanel, QuarterStairPanel } from './TurnStairPanel';

export type StairPanel = FC<{
  /** The seed's stored params, as they are (the panel reads them through its builder's `parse`). */
  params: StairParams;
  /** A params patch to merge into the seed. */
  onChange: (patch: StairParams) => void;
  /**
   * The storeys the seed sits between, for a size whose limit follows the
   * storey height. Absent = not known (the builder's own default applies).
   */
  site?: StairSite;
}>;

// A Map, so a stored builder id like "constructor" cannot hit a prototype key.
const PANELS = new Map<string, StairPanel>([
  ['basic', BasicStairPanel],
  ['quarter', QuarterStairPanel],
  ['half', HalfStairPanel],
  ['stringer', StringerStairPanel],
]);

export const stairPanel = (builderId: string): StairPanel | undefined => PANELS.get(builderId);

export const stairPanelIds = (): string[] => [...PANELS.keys()];
