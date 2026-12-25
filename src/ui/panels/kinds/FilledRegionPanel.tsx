/** Properties of a 2D filled region. */
import { LEVEL_0_ID } from '@core/index';
import { useStore } from '@state/store';
import { LevelOptions } from './shared';
import type { KindPanelEntry, KindPanelProps, PanelSlot } from './types';

const FilledRegionPanel = ({ id, slot }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const renameFilledRegion = useStore((s) => s.renameFilledRegion);
  const setFilledRegionLevel = useStore((s) => s.setFilledRegionLevel);
  const setFilledRegionFill = useStore((s) => s.setFilledRegionFill);
  const filledRegion = model.filledRegions[id];
  if (!filledRegion) return null;
  switch (slot) {
    case 'name':
      return (
        <input
          type="text"
          className="prop-head-name"
          aria-label="Name"
          title="Name"
          key={filledRegion.id}
          defaultValue={filledRegion.name}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== filledRegion.name) renameFilledRegion(filledRegion.id, v);
            else e.target.value = filledRegion.name;
          }}
        />
      );
    case 'position':
      return (
        <label className="settings-field">
          <span>Level</span>
          <select value={filledRegion.levelId ?? LEVEL_0_ID} onChange={(e) => setFilledRegionLevel(filledRegion.id, e.target.value)}>
            <LevelOptions />
          </select>
        </label>
      );
    case 'displayTail':
      return (
        <>
          <label className="settings-field">
            <span>Fill</span>
            <select value={filledRegion.fillId ?? ''} onChange={(e) => setFilledRegionFill(filledRegion.id, e.target.value || null)}>
              <option value="">No fill</option>
              {Object.values(model.fills).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">Tab over an outline edge to set its pen / line type or push-pull it.</p>
        </>
      );
    default:
      return null;
  }
};

export const filledRegionPanel: KindPanelEntry = {
  Panel: FilledRegionPanel,
  slots: (m, id, ctx) => {
    if (!m.filledRegions[id]) return [];
    const out: PanelSlot[] = ['name', 'displayTail'];
    if (!ctx.isEditorSpace) out.push('position');
    return out;
  },
  summary: (m, id) => (m.filledRegions[id] ? '1 fill' : null),
};
