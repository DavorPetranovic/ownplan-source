/**
 * The height rows of a stair's Properties card (v80): where the stair starts
 * and where it ends, the first thing its calculation reads. Base offset (the
 * foot above the home storey), Top (a storey the top is linked to, or not
 * linked), then Top offset and the resulting Height while linked, or the
 * Height itself while not. Serves a placed stair (`updateStair`) and the armed
 * Stair tool (its `stairHeight` values) alike: it reads the fields it is given
 * and reports a patch.
 */
import { stairHomeLevel, stairSite, stairTopLevel, type SceneModel, type StairHeightFields } from '@core/index';
import { Num } from '../panels/PropNum';

/** What a height row reports; `topLevelId: null` = the next storey above. */
export interface StairHeightPatch {
  baseOffset?: number;
  topLinked?: boolean;
  topLevelId?: string | null;
  topOffset?: number;
  height?: number;
}

/** Select value of "the next storey above" (no `topLevelId` stored). */
const NEXT = '@next';

export const StairHeightRows = ({
  model,
  fields,
  onChange,
  noun = 'stair',
  defaultHeight = 'from risers',
}: {
  model: Pick<SceneModel, 'levels'>;
  fields: StairHeightFields;
  onChange: (patch: StairHeightPatch) => void;
  /** What the rows place (titles): a stair, or a column (v82) on the same height rules. */
  noun?: string;
  /** Placeholder of Height while no height is known. */
  defaultHeight?: string;
}) => {
  const home = stairHomeLevel(model, fields);
  const top = home ? stairTopLevel(model, fields) : null;
  const rise = stairSite(model, fields).storeyRise;
  // The storeys above the home storey, lowest first.
  const above = Object.values(model.levels)
    .filter((l) => home && l.elevation > home.elevation)
    .sort((a, b) => a.elevation - b.elevation);
  // "Storey above" follows whichever storey is next above (no storey stored);
  // a named storey stays that storey.
  const value = !top ? '' : fields.topLevelId === top.id ? top.id : NEXT;
  return (
    <>
      <Num
        label="Base offset"
        value={fields.baseOffset ?? 0}
        step={10}
        title={`Height of the ${noun}'s foot above its home storey`}
        onChange={(v) => v !== null && onChange({ baseOffset: v })}
      />
      <label className="settings-field" title={`The storey the top of the ${noun} is linked to`}>
        <span>Top link</span>
        <select
          aria-label="Top link"
          value={value}
          onChange={(e) => {
            const id = e.target.value;
            // Unlinking keeps the height it has, so nothing moves.
            if (!id) onChange({ topLinked: false, ...(rise !== null && rise > 0 ? { height: rise } : {}) });
            else onChange({ topLinked: true, topLevelId: id === NEXT ? null : id });
          }}
        >
          <option value="">Not linked</option>
          {above.length > 0 && <option value={NEXT}>Storey above</option>}
          {above.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      {top ? (
        <>
          <Num
            label="Top offset"
            value={fields.topOffset ?? 0}
            step={10}
            title={`Height of the ${noun}'s top above ${top.name}`}
            onChange={(v) => v !== null && onChange({ topOffset: v })}
          />
          <div className="kv" title="From the foot to the top: the linked storey and its offset">
            <span>Height</span>
            <span>{rise !== null ? `${Math.round(rise)} mm` : '-'}</span>
          </div>
        </>
      ) : (
        <Num
          label="Height"
          value={rise}
          step={10}
          placeholder={defaultHeight}
          title={`${noun[0].toUpperCase()}${noun.slice(1)} height, from the foot to the top`}
          onChange={(v) => v !== null && v > 0 && onChange({ height: v })}
        />
      )}
    </>
  );
};
