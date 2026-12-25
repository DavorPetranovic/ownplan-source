/**
 * Floating **Project Information** window (File ▸ Project Information…). Edit the
 * project's named fields — Project Name, Client, Address, … — and add / remove
 * your own. Each field's name is its **autotext key**: a text annotation
 * containing `{{Project Name}}` resolves to that field's value, so titles update
 * everywhere when the project info changes (see `resolveAutotext`). The window
 * shows each field's reference token for easy copy/paste into text.
 *
 * Three project-wide drawing settings sit on top: Opening lines (v81), how
 * operable doors and windows are marked in 3D, elevations and sections (a
 * view may set its own in its Navigator options), True north (v91, G20),
 * the angle sheet north points draw and the shadow study reads, and the
 * datum (v94), the AHD height of model 0 that every RL label adds.
 */
import { useState } from 'react';
import {
  OPENING_LINES_LABELS,
  OPENING_LINES_MODES,
  datumOffsetOf,
  isOpeningLinesMode,
  projectOpeningLines,
  projectTrueNorth,
} from '@core/index';
import { useStore } from '@state/store';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

export const ProjectInfoWindow = ({ onClose }: { onClose: () => void }) => {
  const projectInfoMap = useStore((s) => s.model.projectInfo);
  const projectInfo = Object.values(projectInfoMap);
  const addProjectInfo = useStore((s) => s.addProjectInfo);
  const updateProjectInfo = useStore((s) => s.updateProjectInfo);
  const deleteProjectInfo = useStore((s) => s.deleteProjectInfo);
  const openingLines = useStore((s) => projectOpeningLines(s.model));
  const setOpeningLines = useStore((s) => s.setOpeningLines);
  const trueNorth = useStore((s) => projectTrueNorth(s.model));
  const setTrueNorth = useStore((s) => s.setTrueNorth);
  const datumOffset = useStore((s) => datumOffsetOf(s.model));
  const setDatumOffset = useStore((s) => s.setDatumOffset);
  const datumLabel = useStore((s) => s.model.docSettings?.datumLabel ?? 'name-rl');
  const setDatumLabel = useStore((s) => s.setDatumLabel);

  const [newName, setNewName] = useState('');

  const submit = () => {
    const n = newName.trim();
    if (!n) return;
    addProjectInfo(n);
    setNewName('');
  };

  return (
    <FloatingPalette
      title="Project Information"
      storageKey="cadd.projectInfo.rect"
      defaultRect={{ x: 340, y: 130, w: 340, h: 360 }}
      onClose={onClose}
    >
      <div className="pen-row">
        <label className="small" htmlFor="pi-opening-lines">
          Opening lines
        </label>
        <select
          id="pi-opening-lines"
          value={openingLines}
          title="How operable doors and windows are marked in 3D, elevations and sections"
          onChange={(ev) => isOpeningLinesMode(ev.target.value) && setOpeningLines(ev.target.value)}
        >
          {OPENING_LINES_MODES.map((mo) => (
            <option key={mo} value={mo}>
              {OPENING_LINES_LABELS[mo]}
            </option>
          ))}
        </select>
      </div>
      <div className="pen-row">
        <label className="small" htmlFor="pi-true-north">
          True north °
        </label>
        <NumberInput
          id="pi-true-north"
          value={trueNorth}
          step={0.5}
          title="Degrees clockwise from plan up to true north. Sheet north points and the shadow study use it."
          onCommit={(v) => setTrueNorth(v)}
          onCommitEmpty={() => setTrueNorth(null)}
        />
      </div>
      <div className="pen-row">
        <label className="small" htmlFor="pi-datum">
          Datum (AHD)
        </label>
        <NumberInput
          id="pi-datum"
          step={100}
          value={datumOffset}
          title="AHD height of model 0 (mm). Every RL adds it."
          onCommit={(v) => setDatumOffset(v)}
          onCommitEmpty={() => setDatumOffset(0)}
        />
      </div>
      <div className="pen-row">
        <label className="small" htmlFor="pi-datum-label">
          Datum label
        </label>
        <select
          id="pi-datum-label"
          value={datumLabel}
          title="How storey datums read in sections and elevations"
          onChange={(ev) => setDatumLabel(ev.target.value === 'rl-name' ? 'rl-name' : 'name-rl')}
        >
          <option value="name-rl">FIRST FLOOR RL 13.000</option>
          <option value="rl-name">RL 13,000 / FIRST FLOOR</option>
        </select>
      </div>

      {projectInfo.length === 0 && <p className="muted small">No fields yet. Add one below.</p>}

      {projectInfo.map((e) => (
        <div className="pi-field" key={e.id}>
          <div className="pi-field-row">
            <input
              key={`${e.id}-name`}
              className="space-name"
              defaultValue={e.name}
              title="Field name (this is its {{autotext}} key)"
              onKeyDown={(ev) => ev.key === 'Enter' && (ev.target as HTMLInputElement).blur()}
              onBlur={(ev) => {
                const v = ev.target.value.trim();
                if (v && v !== e.name) updateProjectInfo(e.id, { name: v });
                else ev.target.value = e.name;
              }}
            />
            <button className="param-del danger" title="Delete field" onClick={() => deleteProjectInfo(e.id)}>
              {'×'}
            </button>
          </div>
          <input
            className="space-name"
            placeholder="value"
            defaultValue={e.value}
            key={`${e.id}-value`}
            onKeyDown={(ev) => ev.key === 'Enter' && (ev.target as HTMLInputElement).blur()}
            onBlur={(ev) => updateProjectInfo(e.id, { value: ev.target.value })}
          />
          <span className="pi-token muted small" title="Autotext reference — paste into a text note">
            {`{{${e.name}}}`}
          </span>
        </div>
      ))}

      <div className="pen-row pen-add">
        <input
          className="space-name"
          placeholder="New field name"
          value={newName}
          onChange={(ev) => setNewName(ev.target.value)}
          onKeyDown={(ev) => ev.key === 'Enter' && submit()}
        />
        <button className="param-add-btn" onClick={submit} title="Add a project info field">
          + Field
        </button>
      </div>
    </FloatingPalette>
  );
};
