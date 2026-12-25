/**
 * Floating **Storey Visibility** panel: sets the **relative storey reach** of the
 * current selection — how many storeys **above** and **below** each element's home
 * the plan footprint also shows on (0/0 = home only). Relative (not named) so the
 * reach travels with a copied/instanced element. Opened from the "Storeys ▸ Range…"
 * control in the Selection Settings panel; applies to the whole placeable selection
 * (a single pick or a marquee) through `setSelectionLevelSpan`.
 */
import { useStore } from '@state/store';
import { resolvePlaceableRefs, placeableLevelEls } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

export const StoreyVisibilityPanel = ({ onClose }: { onClose: () => void }) => {
  const model = useStore((s) => s.model);
  const selectedEdgeIds = useStore((s) => s.selectedEdgeIds);
  const selectedExtrusionId = useStore((s) => s.selectedExtrusionId);
  const selectedRevolveId = useStore((s) => s.selectedRevolveId);
  const selectedTerrainId = useStore((s) => s.selectedTerrainId);
  const selectedWallId = useStore((s) => s.selectedWallId);
  const selectedGroupId = useStore((s) => s.selectedGroupId);
  const multiSelection = useStore((s) => s.multiSelection);
  const setSelectionLevelSpan = useStore((s) => s.setSelectionLevelSpan);

  const els = placeableLevelEls(
    model,
    resolvePlaceableRefs(model, {
      edgeIds: selectedEdgeIds,
      extrusionId: selectedExtrusionId,
      revolveId: selectedRevolveId,
      terrainId: selectedTerrainId,
      wallId: selectedWallId,
      groupId: selectedGroupId,
      multi: multiSelection,
    }),
  );

  // Shared above/below across the selection (null when they differ).
  const aboveSet = new Set(els.map((el) => el.levelSpan?.above ?? 0));
  const belowSet = new Set(els.map((el) => el.levelSpan?.below ?? 0));
  const above = aboveSet.size === 1 ? [...aboveSet][0] : null;
  const below = belowSet.size === 1 ? [...belowSet][0] : null;

  return (
    <FloatingPalette
      title="Storey Visibility"
      storageKey="cadd.storeyVisibility.rect"
      defaultRect={{ x: 420, y: 200, w: 240, h: 200 }}
      minW={210}
      minH={150}
      onClose={onClose}
    >
      {els.length === 0 ? (
        <p className="muted small">Select an element to set its storey reach.</p>
      ) : (
        <>
          <p className="muted small">
            {els.length} element{els.length > 1 ? 's' : ''} — show on storeys around home:
          </p>
          <label className="settings-field">
            <span>Above</span>
            <NumberInput
              min={0}
              step={1}
              value={above ?? null}
              placeholder={above === null ? 'Mixed' : ''}
              onCommit={(v) => setSelectionLevelSpan(v, below ?? 0)}
            />
          </label>
          <label className="settings-field">
            <span>Below</span>
            <NumberInput
              min={0}
              step={1}
              value={below ?? null}
              placeholder={below === null ? 'Mixed' : ''}
              onCommit={(v) => setSelectionLevelSpan(above ?? 0, v)}
            />
          </label>
          <p className="muted small">Storeys up / down from each element's home. 0 / 0 = home only.</p>
        </>
      )}
    </FloatingPalette>
  );
};
