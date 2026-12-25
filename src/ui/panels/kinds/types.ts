/**
 * Per-kind Properties panels (gap G35). Each selectable unit kind registers one
 * panel component in `src/ui/selection/kindPanels.ts`; the Properties panel
 * (SelectionSettingsPanel) draws the cards every kind shares and asks the
 * selected kind's panel for its own fields, one slot at a time.
 *
 * Slots, in reading order:
 *  - `name`: the header's name field;
 *  - `head`: the kind's own cards, before Position;
 *  - `position`: fields inside the shared Position card, before the shared ones;
 *  - `afterPosition`: cards between Position and Display;
 *  - `displayLead` / `displayTail`: fields inside the shared Display card,
 *    before / after the shared pen, renovation, layer and fill fields;
 *  - `tail`: cards after Display (area, variables);
 *  - `actions`: the destructive buttons that close the panel.
 *
 * `slots` says which of them the kind fills for one element; it is a plain
 * function so the shared cards can hide when they would be empty (a PropCard
 * counts a child component even when it renders nothing).
 */
import type { ComponentType } from 'react';
import type { Id, SceneModel } from '@core/index';

export type PanelSlot = 'name' | 'head' | 'position' | 'afterPosition' | 'displayLead' | 'displayTail' | 'tail' | 'actions';

/** Where the panel is being drawn from. */
export interface PanelCtx {
  /** Inside a revolve editor (a drawn region is section stock). */
  isRevolveSpace: boolean;
  /** Inside a revolve or an object editor (no storeys). */
  isEditorSpace: boolean;
  /** The selected face of the free form in edit, when there is one (its panel then shows the face alone). */
  freeformFace?: number | null;
  /** The selected edge of the free form in edit (its two vertex indices), when there is one (its panel then shows the edge alone). */
  freeformEdge?: readonly [number, number] | null;
}

export interface KindPanelProps {
  id: Id;
  slot: PanelSlot;
  ctx: PanelCtx;
}

export interface KindPanelEntry {
  Panel: ComponentType<KindPanelProps>;
  /** The slots the panel fills for this element ([] when the element is gone). */
  slots: (m: SceneModel, id: Id, ctx: PanelCtx) => readonly PanelSlot[];
  /** The header summary piece ("1 wall"), or null when the kind adds none. */
  summary: (m: SceneModel, id: Id) => string | null;
}

/** Variables worth a card: at least one that is not hidden. */
export const hasVisibleVars = (vars: Record<Id, { hidden?: boolean }> | undefined): boolean =>
  Object.values(vars ?? {}).some((v) => !v.hidden);
