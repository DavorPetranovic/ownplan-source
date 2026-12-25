/**
 * Properties of a selected **plan region** (v73): its name and view range
 * (cut height, view top, view depth above / below its storey). Each edit
 * commits through `updatePlanRegion`, one undo step; an emptied top / depth
 * falls back to the storey's own value (shown as the placeholder).
 */
import { useStore } from '@state/store';
import { levelHeight, type Id } from '@core/index';
import { PropCard } from './PropCard';
import { NumberInput } from '../NumberInput';

/**
 * A mm field that commits on blur / Enter; empty = undefined. A `required`
 * field refuses empty (and non-numbers) and shows the stored value again.
 */
const MmInput = ({
  value,
  placeholder,
  title,
  required = false,
  onCommit,
}: {
  value: number | undefined;
  placeholder?: string;
  title: string;
  required?: boolean;
  onCommit: (v: number | undefined) => void;
}) => (
  <NumberInput
    step={100}
    value={value ?? null}
    placeholder={placeholder}
    title={title}
    onCommit={onCommit}
    onCommitEmpty={required ? undefined : () => onCommit(undefined)}
  />
);

export const PlanRegionProperties = ({ regionId }: { regionId: Id }) => {
  const region = useStore((s) => s.model.planRegions?.[regionId] ?? null);
  const level = useStore((s) => (region ? s.model.levels[region.levelId] : undefined));
  const storeyHeight = useStore((s) => (region ? levelHeight(s.model, region.levelId) : 0));
  const updatePlanRegion = useStore((s) => s.updatePlanRegion);
  if (!region) return null;
  return (
    <PropCard title="View range" icon="height">
      <label className="settings-field">
        <span>Cut height</span>
        <MmInput
          value={region.cutHeight}
          required
          title={`Cut height inside this region, above ${level?.name ?? 'the storey'} (mm).`}
          onCommit={(v) => v !== undefined && updatePlanRegion(region.id, { cutHeight: v })}
        />
      </label>
      <label className="settings-field">
        <span>View top</span>
        <MmInput
          value={region.viewTop}
          placeholder={String(level?.viewTop ?? storeyHeight)}
          title="Top of the view range inside this region (mm). Empty = the storey's."
          onCommit={(v) => updatePlanRegion(region.id, { viewTop: v })}
        />
      </label>
      <label className="settings-field">
        <span>View depth</span>
        <MmInput
          value={region.viewDepth}
          placeholder={String(level?.viewDepth ?? 0)}
          title="Depth below the storey inside this region (mm). Empty = the storey's."
          onCommit={(v) => updatePlanRegion(region.id, { viewDepth: v })}
        />
      </label>
    </PropCard>
  );
};

/** The plan region's name, for the Properties header. An unchanged or emptied name writes nothing. */
export const PlanRegionNameInput = ({ regionId }: { regionId: Id }) => {
  const region = useStore((s) => s.model.planRegions?.[regionId] ?? null);
  const updatePlanRegion = useStore((s) => s.updatePlanRegion);
  if (!region) return null;
  const name = region.name ?? 'Plan region';
  return (
    <input
      type="text"
      className="prop-head-name"
      aria-label="Name"
      title="Name"
      key={`${region.id}-${name}`}
      defaultValue={name}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && v !== name) updatePlanRegion(region.id, { name: v });
        else e.target.value = name;
      }}
    />
  );
};
