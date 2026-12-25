/** Properties of a section-line marker (v64). */
import { NumberInput } from '../../NumberInput';
import { buildingFaceDistance, type RenovationStatus } from '@core/index';
import { useStore } from '@state/store';
import { PropCard } from '../PropCard';
import { BelowGroundField } from './BelowGroundField';
import { LayerOptions, RenoOptions } from './shared';
import type { KindPanelEntry, KindPanelProps } from './types';

const SectionLinePanel = ({ id, slot }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const sectionLine = model.sectionLines[id];
  const renameSectionLine = useStore((s) => s.renameSectionLine);
  const flipSectionLineSide = useStore((s) => s.flipSectionLineSide);
  const setSectionDepth = useStore((s) => s.setSectionDepth);
  const setSectionGroundAt = useStore((s) => s.setSectionGroundAt);
  const setSectionBelowGround = useStore((s) => s.setSectionBelowGround);
  const setNotice = useStore((s) => s.setNotice);
  const setSectionLayer = useStore((s) => s.setSectionLayer);
  const setSectionRenovation = useStore((s) => s.setSectionRenovation);
  if (!sectionLine) return null;
  if (slot === 'name')
    return (
      <input
        type="text"
        className="prop-head-name"
        aria-label="Name"
        key={sectionLine.id}
        defaultValue={sectionLine.name}
        title="Marker name — also names the section view"
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v && v !== sectionLine.name) renameSectionLine(sectionLine.id, v);
          else e.target.value = sectionLine.name;
        }}
      />
    );
  if (slot !== 'head') return null;
  return (
    <PropCard title="Section" icon="section">
      <label className="settings-field">
        <span>Depth</span>
        <NumberInput
          min={0}
          step={100}
          placeholder="infinite"
          value={sectionLine.depth != null ? Math.round(sectionLine.depth) : null}
          exact={sectionLine.depth ?? null}
          title="How far past the cut the section shows (mm; blank = everything)"
          onCommit={(v) => setSectionDepth(sectionLine.id, v)}
          onCommitEmpty={() => setSectionDepth(sectionLine.id, null)}
        />
      </label>
      {sectionLine.marker !== 'interior' && (
        <div className="settings-field">
          <span>Ground at</span>
          <NumberInput
            step={100}
            placeholder="line"
            aria-label="Ground at"
            value={sectionLine.groundAt != null ? Math.round(sectionLine.groundAt) : null}
            exact={sectionLine.groundAt ?? null}
            title="Where the terrain is read for the ground lines and the height plane (mm from the line, along the view)"
            onCommit={(v) => setSectionGroundAt(sectionLine.id, v)}
            onCommitEmpty={() => setSectionGroundAt(sectionLine.id, null)}
          />
          <button
            className="tool-btn"
            title="Read the ground at the nearest building face"
            onClick={() => {
              // Computed on click only: it builds every solid's mesh.
              const d = buildingFaceDistance(useStore.getState().model, sectionLine);
              if (d === null) setNotice('No building in front of this view.');
              else setSectionGroundAt(sectionLine.id, d);
            }}
          >
            Face
          </button>
        </div>
      )}
      <BelowGroundField model={model} line={sectionLine} onChange={(hidden) => setSectionBelowGround(sectionLine.id, hidden)} />
      {sectionLine.marker !== 'elevation' && (
        <div className="settings-field">
          <span>Looks</span>
          <button
            onClick={() => flipSectionLineSide(sectionLine.id)}
            title="Flip which side of the line the section looks toward (the plan flags follow)"
          >
            Flip viewing side
          </button>
        </div>
      )}
      <label className="settings-field">
        <span>Layer</span>
        <select
          aria-label="Layer"
          value={sectionLine.layerId ?? ''}
          title="Organizational layer: hiding the layer hides this marker"
          onChange={(e) => setSectionLayer(sectionLine.id, e.target.value || null)}
        >
          <option value="">No layer</option>
          <LayerOptions />
        </select>
      </label>
      <label className="settings-field">
        <span>Renovation</span>
        <select
          aria-label="Renovation"
          value={sectionLine.renovation ?? 'existing'}
          onChange={(e) => setSectionRenovation(sectionLine.id, e.target.value as RenovationStatus)}
        >
          <RenoOptions />
        </select>
      </label>
    </PropCard>
  );
};

export const sectionLinePanel: KindPanelEntry = {
  Panel: SectionLinePanel,
  slots: (m, id) => (m.sectionLines[id] ? ['name', 'head'] : []),
  summary: (m, id) => (m.sectionLines[id] ? '1 section line' : null),
};
