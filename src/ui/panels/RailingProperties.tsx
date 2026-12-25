/**
 * Properties of a selected **railing** (v95): type, height, baluster and post
 * spacing, the largest gap, the host and its inset, materials and storey, then
 * Layer and Renovation under Display. Each number commits on Enter or blur
 * through `updateRailing`, one undo step; a value the model refuses
 * (`patchedRailing`) leaves the field showing the stored one.
 */
import {
  orderedLayers,
  orderedLevels,
  railingBalusterSpacing,
  railingGapCheck,
  railingHomeLevel,
  railingInset,
  railingLayout,
  railingPostSpacing,
  RAILING_MAX_GAP,
  RAILING_TYPES,
  RAILING_TYPE_LABELS,
  RENOVATION_STATUSES,
  type Id,
  type RailingType,
  type RenovationStatus,
} from '@core/index';
import { useStore } from '@state/store';
import { PropCard } from './PropCard';
import { CommitNum } from './RoofProperties';

const RENO_LABELS: Record<RenovationStatus, string> = { existing: 'Existing', demolition: 'Demolition', proposed: 'Proposed' };

const Select = ({
  label,
  value,
  none,
  options,
  onChange,
}: {
  label: string;
  value: string | null;
  none?: string;
  options: { id: string; name: string }[];
  onChange: (id: string | null) => void;
}) => (
  <label className="settings-field">
    <span>{label}</span>
    <select aria-label={label} value={value && options.some((o) => o.id === value) ? value : ''} onChange={(e) => onChange(e.target.value || null)}>
      {none !== undefined && <option value="">{none}</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  </label>
);

export const RailingProperties = ({ railingId }: { railingId: Id }) => {
  const r = useStore((s) => s.model.railings?.[railingId] ?? null);
  const model = useStore((s) => s.model);
  const updateRailing = useStore((s) => s.updateRailing);
  if (!r) return null;
  const gap = railingGapCheck(railingLayout(model, r));
  const hostName = r.host?.kind === 'stair' ? model.stairs?.[r.host.stairId]?.name : r.host?.kind === 'slab' ? model.extrusions[r.host.extrusionId]?.name : null;
  const hostLine = r.host ? `${hostName ?? (r.host.kind === 'stair' ? 'Stair' : 'Slab')}${r.host.kind === 'stair' ? `, ${r.host.side} side` : ''}` : null;
  const displaySummary = [(r.layerId && model.layers?.[r.layerId]?.name) || 'No layer', RENO_LABELS[r.renovation ?? 'existing']].join(' · ');
  return (
    <PropCard title="Railing" icon="railing">
      <label className="settings-field">
        <span>Type</span>
        <select aria-label="Type" value={r.type} onChange={(e) => updateRailing(r.id, { type: e.target.value as RailingType })}>
          {RAILING_TYPES.map((t) => (
            <option key={t} value={t}>
              {RAILING_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </label>
      <CommitNum
        label="Height"
        value={r.height}
        step={5}
        title={r.host?.kind === 'stair' ? 'Top of the rail above the pitch line' : 'Top of the rail above the floor'}
        onCommit={(v) => updateRailing(r.id, { height: v })}
      />
      {r.type === 'balusters' && (
        <CommitNum label="Balusters at" value={railingBalusterSpacing(r)} step={5} title="Baluster centres" onCommit={(v) => updateRailing(r.id, { balusterSpacing: v })} />
      )}
      {r.type !== 'solid' && (
        <CommitNum label="Posts at most" value={railingPostSpacing(r)} step={100} title="Largest distance between post centres" onCommit={(v) => updateRailing(r.id, { postSpacing: v })} />
      )}
      {gap && (
        <label className="settings-field" title={`Largest clear gap; the limit is ${RAILING_MAX_GAP} mm`}>
          <span>Largest gap</span>
          <output className={gap.ok ? 'muted' : 'warn'}>{`${Math.round(gap.maxGap)} mm${gap.ok ? '' : ` (over ${RAILING_MAX_GAP})`}`}</output>
        </label>
      )}
      {hostLine ? (
        <>
          <label className="settings-field">
            <span>Follows</span>
            <output className="muted">{hostLine}</output>
          </label>
          <CommitNum label="Inset" value={railingInset(r)} step={10} title="Distance inside the host's edge" onCommit={(v) => updateRailing(r.id, { inset: v })} />
        </>
      ) : (
        <CommitNum label="Base offset" value={r.baseOffset ?? 0} step={10} title="Floor under the railing above its storey" onCommit={(v) => updateRailing(r.id, { baseOffset: v })} />
      )}
      <Select
        label="Material"
        value={r.materialId ?? null}
        none="Default"
        options={Object.values(model.materials)}
        onChange={(id) => updateRailing(r.id, { materialId: id ?? undefined })}
      />
      {r.type === 'glass' && (
        <Select
          label="Glass"
          value={r.panelMaterialId ?? null}
          none="Clear glass"
          options={Object.values(model.materials)}
          onChange={(id) => updateRailing(r.id, { panelMaterialId: id ?? undefined })}
        />
      )}
      {!r.host && (
        <Select label="Storey" value={railingHomeLevel(model, r)?.id ?? null} options={orderedLevels(model)} onChange={(id) => id && updateRailing(r.id, { levelId: id })} />
      )}
      <details className="sp-grp">
        <summary>
          <span className="sp-grp-t">Display</span>
          <span className="sp-grp-s">{displaySummary}</span>
        </summary>
        <div className="sp-grp-b">
          <Select label="Layer" value={r.layerId ?? null} none="No layer" options={orderedLayers(model)} onChange={(id) => updateRailing(r.id, { layerId: id ?? undefined })} />
          <label className="settings-field">
            <span>Renovation</span>
            <select aria-label="Renovation" value={r.renovation ?? 'existing'} onChange={(e) => updateRailing(r.id, { renovation: e.target.value as RenovationStatus })}>
              {RENOVATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {RENO_LABELS[st]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </details>
    </PropCard>
  );
};

/** The railing's name, for the Properties header. */
export const RailingNameInput = ({ railingId }: { railingId: Id }) => {
  const r = useStore((s) => s.model.railings?.[railingId] ?? null);
  const updateRailing = useStore((s) => s.updateRailing);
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
        if (v && v !== r.name) updateRailing(r.id, { name: v });
        else e.target.value = r.name;
      }}
    />
  );
};
