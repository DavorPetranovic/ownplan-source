/**
 * The selection tint of an area body: a fill's interactive body (FilledRegions2D)
 * and a picked underlay (UnderlayHighlight2D) colour the same way. Selected
 * over pre-selected (hover or Tab); a body outside the open context washes out
 * grey; at rest a fill keeps a faint body (an underlay draws none at rest).
 */
import { COLORS } from '../edgeStyle';

export const bodyTint = (selected: boolean, preselected: boolean, dimmed = false): { color: string; opacity: number } => ({
  color: selected ? COLORS.selected : preselected ? COLORS.preselect : dimmed ? COLORS.gridMajor : COLORS.plain,
  opacity: dimmed ? 0.05 : selected ? 0.16 : preselected ? 0.22 : 0.02,
});
