/** Properties of a site mark (v104): its label, size, grade or end levels, and its layer. */
import {
  gradientReading,
  siteGradientLabel,
  pipeFall,
  formatRL,
  PIT_SIZE,
  DOWNPIPE_SIZE,
  PIPE_SIZE,
  PIPE_GRADE,
  type SiteMarkAnno,
} from '@core/index';
import { useStore } from '@state/store';
import { PropCard } from '../PropCard';
import { Num } from '../PropNum';
import { LayerOptions } from './shared';

const TITLE: Record<SiteMarkAnno['mark'], string> = {
  pit: 'Stormwater pit',
  downpipe: 'Downpipe',
  pipe: 'Stormwater pipe',
  gradient: 'Gradient arrow',
  grid: 'Grid line',
};

const Readout = ({ label, value }: { label: string; value: string }) => (
  <div className="settings-field">
    <span>{label}</span>
    <span>{value}</span>
  </div>
);

export const SiteMarkHead = ({ anno }: { anno: SiteMarkAnno }) => {
  const model = useStore((s) => s.model);
  const update = useStore((s) => s.updateSiteMark);
  const labelled = anno.mark === 'grid' || anno.mark === 'pit' || anno.mark === 'downpipe';
  const reading = anno.mark === 'gradient' ? gradientReading(model, anno) : null;
  return (
    <PropCard title={TITLE[anno.mark]} icon={anno.mark === 'grid' ? 'grid' : 'site'}>
      {labelled && (
        <label className="settings-field">
          <span>Label</span>
          <input
            type="text"
            aria-label="Label"
            key={`${anno.id}-${anno.label ?? ''}`}
            defaultValue={anno.label ?? ''}
            placeholder={anno.mark === 'pit' ? 'SWP' : anno.mark === 'downpipe' ? 'DP' : ''}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v !== (anno.label ?? '')) update(anno.id, { label: v || null });
            }}
          />
        </label>
      )}
      {(anno.mark === 'pit' || anno.mark === 'downpipe' || anno.mark === 'pipe') && (
        <Num
          label={anno.mark === 'pit' ? 'Size' : 'Diameter'}
          value={anno.size ?? (anno.mark === 'pit' ? PIT_SIZE : anno.mark === 'downpipe' ? DOWNPIPE_SIZE : PIPE_SIZE)}
          onChange={(v) => v !== null && v > 0 && update(anno.id, { size: v })}
        />
      )}
      {anno.mark === 'pipe' && (
        <>
          <Num label="Grade" unit="%" step={0.5} value={anno.grade ?? PIPE_GRADE} onChange={(v) => v !== null && v > 0 && update(anno.id, { grade: v })} />
          <Readout label="Fall" value={`${Math.round(pipeFall(anno))} mm`} />
        </>
      )}
      {anno.mark === 'gradient' && (
        <>
          {([0, 1] as const).map((i) => (
            <Num
              key={i}
              label={i === 0 ? 'Start RL' : 'End RL'}
              nullable
              step={10}
              placeholder="terrain"
              title="Blank reads the terrain under the point"
              value={anno.levels?.[i] ?? null}
              onChange={(v) => {
                // The other end as stored now (an edit to it may not have re-rendered this card yet).
                const cur = useStore.getState().model.annotations[anno.id];
                const levels = cur?.kind === 'siteMark' ? cur.levels : anno.levels;
                const next: [number | null, number | null] = [levels?.[0] ?? null, levels?.[1] ?? null];
                next[i] = v;
                update(anno.id, { levels: next[0] === null && next[1] === null ? null : next });
              }}
            />
          ))}
          <Readout label="Gradient" value={reading ? `${siteGradientLabel(reading)}, ${formatRL(model, reading.start)} to ${formatRL(model, reading.end)}` : 'No ground under an end'} />
        </>
      )}
    </PropCard>
  );
};

export const SiteMarkLayer = ({ anno }: { anno: SiteMarkAnno }) => {
  const update = useStore((s) => s.updateSiteMark);
  return (
    <label className="settings-field">
      <span>Layer</span>
      <select value={anno.layerId ?? ''} onChange={(e) => update(anno.id, { layerId: e.target.value || null })}>
        <option value="">No layer</option>
        <LayerOptions />
      </select>
    </label>
  );
};
