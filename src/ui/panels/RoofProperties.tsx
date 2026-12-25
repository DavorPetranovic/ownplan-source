/**
 * Roof values in Properties (v83, stage 3).
 *
 *  - `RoofToolRows`: what the armed Roof tool places next (`toolDefaults.roof`):
 *    pitch, plate height (empty = the top of the walls under the roof, else
 *    the storey height), overhangs, thickness and material.
 *  - `RoofProperties`: the selected roof's values: Pitch, Plate height,
 *    Overhang, Verge overhang, Thickness, Edge pitch (folded, v98), Material
 *    and Storey, then Layer and Renovation folded under Display. A number
 *    commits on Enter or when the
 *    field loses focus, so one edit is one undo step; a value the model
 *    refuses (`patchRoof`) leaves the field showing the stored one. The eave
 *    parts (v101) fold under "Eave parts" (RoofPartsRows.tsx).
 *  - `RoofNameInput`: the name in the panel header.
 */
import { useState } from 'react';
import {
  orderedLayers,
  orderedLevels,
  roofHomeLevel,
  roofPitch,
  roofEdgesWithPitch,
  RENOVATION_STATUSES,
  type RenovationStatus,
  type Roof,
} from '@core/index';
import { useStore } from '@state/store';
import { Num } from './PropNum';
import { RoofPartsRows } from './RoofPartsRows';

const DEG = 180 / Math.PI;
const RENO_LABELS: Record<RenovationStatus, string> = { existing: 'Existing', demolition: 'Demolition', proposed: 'Proposed' };

const Select = ({
  label,
  value,
  none,
  options,
  onChange,
  title,
}: {
  label: string;
  value: string | null;
  none?: string;
  options: { id: string; name: string }[];
  onChange: (id: string | null) => void;
  title?: string;
}) => (
  <label className="settings-field" title={title}>
    <span>{label}</span>
    <select
      aria-label={label}
      value={value && options.some((o) => o.id === value) ? value : ''}
      onChange={(e) => onChange(e.target.value || null)}
    >
      {none !== undefined && <option value="">{none}</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  </label>
);

/**
 * One numeric row that commits once: on Enter or on blur, and only when the
 * value changed. Typing "30" is one commit, not one per keystroke.
 */
export const CommitNum = ({
  label,
  value,
  onCommit,
  step = 10,
  unit = 'mm',
  title,
  disabled,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  step?: number;
  unit?: string;
  title?: string;
  disabled?: boolean;
}) => {
  const shown = Math.round(value * 100) / 100;
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = parseFloat(draft);
    setDraft(null);
    if (Number.isFinite(v) && v !== shown) onCommit(v);
  };
  return (
    <div className="settings-field" title={title}>
      <span>{label}</span>
      <span className="prop-num">
        <input
          type="number"
          aria-label={label}
          value={draft ?? String(shown)}
          step={step}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            else if (e.key === 'Escape') setDraft(null);
          }}
        />
        {unit && <span className="prop-num-u">{unit}</span>}
      </span>
    </div>
  );
};

/** The armed Roof tool's values (`toolDefaults.roof`). */
export const RoofToolRows = () => {
  const v = useStore((s) => s.toolDefaults.roof);
  const set = useStore((s) => s.setToolDefaults);
  const materials = useStore((s) => s.model.materials);
  return (
    <>
      <Num label="Pitch" value={v.pitch * DEG} step={2.5} unit="°" onChange={(d) => d !== null && set('roof', { pitch: d / DEG })} />
      <Num
        label="Plate height"
        value={v.plateHeight}
        nullable
        placeholder="Wall top"
        step={50}
        title="Plate line above the storey; empty = the top of the walls under the roof"
        onChange={(h) => set('roof', { plateHeight: h })}
      />
      <Num label="Overhang" value={v.overhang} step={50} title="Eave overhang of pitched edges" onChange={(x) => x !== null && set('roof', { overhang: x })} />
      <Num
        label="Verge overhang"
        value={v.vergeOverhang}
        step={50}
        title="Overhang of gable edges"
        onChange={(x) => x !== null && set('roof', { vergeOverhang: x })}
      />
      <Num label="Thickness" value={v.thickness} step={10} onChange={(x) => x !== null && set('roof', { thickness: x })} />
      <Select label="Material" value={v.materialId} none="Default" options={Object.values(materials)} onChange={(id) => set('roof', { materialId: id })} />
    </>
  );
};

/** A roof's name, for the panel header. */
export const RoofNameInput = ({ roofId }: { roofId: string }) => {
  const r = useStore((s) => s.model.roofs?.[roofId] ?? null);
  const updateRoof = useStore((s) => s.updateRoof);
  if (!r) return null;
  return (
    <input
      type="text"
      className="prop-head-name"
      aria-label="Name"
      title="Name"
      key={`${r.id}:${r.name}`}
      defaultValue={r.name}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && v !== r.name) updateRoof(r.id, { name: v });
        else e.target.value = r.name;
      }}
    />
  );
};

/**
 * Edge pitches (v98), folded: one row per pitched edge, empty = the roof's
 * pitch. Setting one solves the roof with the straight skeleton.
 */
export const RoofEdgePitches = ({ roof, pitchDeg }: { roof: Roof; pitchDeg: number }) => {
  const updateRoof = useStore((s) => s.updateRoof);
  const own = roof.footprint.filter((_, i) => !roof.edges?.[i]?.gable && roof.edges?.[i]?.pitch !== undefined).length;
  const roofDeg = String(Math.round(pitchDeg * 100) / 100);
  return (
    <details className="sp-grp">
      <summary>
        <span className="sp-grp-t">Edge pitch</span>
        <span className="sp-grp-s">{own ? `${own} set` : 'Roof pitch'}</span>
      </summary>
      <div className="sp-grp-b">
        {roof.footprint.map((_, i) => {
          const e = roof.edges?.[i];
          if (e?.gable) return null;
          return (
            <Num
              key={i}
              label={`Edge ${i + 1}`}
              value={e?.pitch === undefined ? null : e.pitch * DEG}
              nullable
              placeholder={roofDeg}
              step={2.5}
              unit="°"
              onChange={(d) => {
                const edges = roofEdgesWithPitch(roof, i, d === null ? undefined : d / DEG);
                if (edges) updateRoof(roof.id, { edges });
              }}
            />
          );
        })}
      </div>
    </details>
  );
};

/** The selected roof's values; every row writes through `updateRoof` (one commit per edit). */
export const RoofProperties = ({ roofId }: { roofId: string }) => {
  const r: Roof | null = useStore((s) => s.model.roofs?.[roofId] ?? null);
  const model = useStore((s) => s.model);
  const updateRoof = useStore((s) => s.updateRoof);
  if (!r) return null;
  const linked = !!(r.pitchParameterId && model.parameters?.[r.pitchParameterId]);
  const home = roofHomeLevel(model, r);
  const displaySummary = [(r.layerId && model.layers?.[r.layerId]?.name) || 'No layer', RENO_LABELS[r.renovation ?? 'existing']].join(' · ');
  return (
    <>
      <CommitNum
        label="Pitch"
        value={roofPitch(model, r) * DEG}
        step={2.5}
        unit="°"
        disabled={linked}
        title={linked ? `Set by the parameter ${model.parameters[r.pitchParameterId!].name}` : 'Slope of every pitched plane without its own edge pitch'}
        onCommit={(d) => updateRoof(r.id, { pitch: d / DEG })}
      />
      <CommitNum
        label="Plate height"
        value={r.baseOffset}
        step={50}
        title="Plate line above the storey"
        onCommit={(v) => updateRoof(r.id, { baseOffset: v })}
      />
      <CommitNum label="Overhang" value={r.overhang} step={50} title="Eave overhang of pitched edges" onCommit={(v) => updateRoof(r.id, { overhang: v })} />
      <CommitNum
        label="Verge overhang"
        value={r.vergeOverhang ?? 0}
        step={50}
        title="Overhang of gable edges"
        onCommit={(v) => updateRoof(r.id, { vergeOverhang: v })}
      />
      <CommitNum label="Thickness" value={r.thickness} step={10} onCommit={(v) => updateRoof(r.id, { thickness: v })} />
      <RoofEdgePitches roof={r} pitchDeg={roofPitch(model, r) * DEG} />
      <Select
        label="Material"
        value={r.materialId ?? null}
        none="Default"
        options={Object.values(model.materials)}
        onChange={(id) => updateRoof(r.id, { materialId: id ?? undefined })}
      />
      <Select
        label="Storey"
        value={home?.id ?? null}
        options={orderedLevels(model)}
        onChange={(id) => id && updateRoof(r.id, { levelId: id })}
      />
      <RoofPartsRows roof={r} />
      <details className="sp-grp">
        <summary>
          <span className="sp-grp-t">Display</span>
          <span className="sp-grp-s">{displaySummary}</span>
        </summary>
        <div className="sp-grp-b">
          <Select
            label="Layer"
            value={r.layerId ?? null}
            none="No layer"
            options={orderedLayers(model)}
            onChange={(id) => updateRoof(r.id, { layerId: id ?? undefined })}
          />
          <label className="settings-field">
            <span>Renovation</span>
            <select
              aria-label="Renovation"
              value={r.renovation ?? 'existing'}
              onChange={(e) => updateRoof(r.id, { renovation: e.target.value as RenovationStatus })}
            >
              {RENOVATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {RENO_LABELS[st]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </details>
    </>
  );
};
