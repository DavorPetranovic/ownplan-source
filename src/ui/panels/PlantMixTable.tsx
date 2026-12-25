/**
 * The species of a planting area (v124) as a compact table: each species with
 * its share of the plants and its height range below it. An empty height takes
 * the species' own range, shown as the placeholder.
 */
import { Fragment } from 'react';
import { genericSpecies, speciesOr, type PlantingMix } from '@core/index';
import { NumberInput } from '../NumberInput';
import { Icon } from '../Icon';
import { SpeciesPicker } from './SpeciesPicker';

export const PlantMixTable = ({ mix, onChange }: { mix: readonly PlantingMix[]; onChange: (mix: PlantingMix[]) => void }) => {
  const total = mix.reduce((n, e) => n + e.weight, 0);
  const put = (i: number, patch: Partial<PlantingMix>) =>
    onChange(
      mix.map((e, k) => {
        if (k !== i) return e;
        const next = { ...e, ...patch };
        if (!next.height) delete next.height;
        return next;
      }),
    );
  const setHeight = (i: number, side: 0 | 1, v: number | null) => {
    const own = speciesOr(mix[i].speciesId, 'plant').height;
    const now = mix[i].height ?? [own[0], own[2]];
    if (v === null) return put(i, { height: undefined });
    if (!(v > 0)) return;
    put(i, { height: side === 0 ? [v, Math.max(v, now[1])] : [Math.min(v, now[0]), v] });
  };
  return (
    <div className="mix-table" role="group" aria-label="Species mix">
      <span title="Share of the plants">{mix.length ? 'Share' : 'Species'}</span>
      <span className="mix-wide">{mix.length ? 'Height mm' : ''}</span>
      <button
        type="button"
        className="mix-btn"
        aria-label="Add species"
        title="Add species"
        onClick={() => onChange([...mix, { speciesId: genericSpecies('plant').id, weight: mix.length ? total / mix.length : 1 }])}
      >
        +
      </button>
      {mix.map((e, i) => {
        const own = speciesOr(e.speciesId, 'plant').height;
        return (
          <Fragment key={i}>
            <div className="mix-species">
              <SpeciesPicker bare value={e.speciesId} onChange={(speciesId) => put(i, { speciesId, height: undefined })} />
            </div>
            <button type="button" className="mix-btn" aria-label={`Remove species ${i + 1}`} title="Remove" onClick={() => onChange(mix.filter((_, k) => k !== i))}>
              <Icon name="close" size={11} />
            </button>
            <NumberInput
              aria-label={`Share ${i + 1}`}
              title={total > 0 ? `${Math.round((100 * e.weight) / total)} % of the plants` : undefined}
              value={e.weight}
              step={1}
              onCommit={(v) => v > 0 && put(i, { weight: v })}
            />
            {([0, 1] as const).map((side) => (
              <NumberInput
                key={side}
                aria-label={`${side ? 'Highest' : 'Lowest'} ${i + 1}`}
                value={e.height ? e.height[side] : null}
                placeholder={`${own[side * 2]}`}
                step={50}
                onCommit={(v) => setHeight(i, side, v)}
                onCommitEmpty={() => setHeight(i, side, null)}
              />
            ))}
            <span />
          </Fragment>
        );
      })}
    </div>
  );
};
