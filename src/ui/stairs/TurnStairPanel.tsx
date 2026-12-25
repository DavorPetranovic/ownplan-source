/**
 * Parameter panels of the turned stair builders, 'quarter' (L) and 'half' (U):
 * the rows of a Properties card, registered in `ui/stairs/panels.ts`. Going,
 * Risers (with Auto), the riser height read-out and Width as for a straight
 * flight, then the turn: its side, the risers up to it (with Auto), and for an
 * L whether a landing or winders take it, for a U the landing depth and the
 * gap. Like the straight flight's panel it reports a patch only; the caller's
 * sink runs the builder's gate.
 */
import {
  halfStairBuilder,
  quarterStairBuilder,
  turnStairSplit,
  WINDERS_MAX,
  WINDERS_MIN,
  type StairParams,
  type StairSite,
  type TurnStairParams,
} from '@core/index';
import { Num } from '../panels/PropNum';
import { NumberInput } from '../NumberInput';
import { basicFlightNumbers } from './BasicStairPanel';

type Props = { params: StairParams; onChange: (patch: StairParams) => void; site?: StairSite };

/** Going, risers, riser height and width: the rows every stair has. */
const FlightRows = ({ p, site, onChange }: { p: TurnStairParams; site?: StairSite; onChange: Props['onChange'] }) => {
  const { risers, riserHeight: rh, twoRPlusG } = basicFlightNumbers(p, site);
  return (
    <>
      <Num
        label="Going"
        value={p.going}
        step={5}
        title="Tread depth, riser face to riser face"
        onChange={(v) => v !== null && v > 0 && onChange({ going: v })}
      />
      <div className="settings-field" title="Risers: counted from the height and the going while Auto is on; a count typed here is kept">
        <span>Risers</span>
        <span className="prop-num">
          <NumberInput
            aria-label="Risers"
            style={{ paddingRight: 4 }}
            value={Math.max(4, risers)}
            step={1}
            min={4}
            onCommit={(v) => v >= 4 && onChange({ risers: Math.round(v), risersAuto: false })}
          />
          <label className="prop-inline-check" title="Count the risers from the height and the going">
            <input type="checkbox" aria-label="Auto risers" checked={p.risersAuto} onChange={(e) => onChange({ risersAuto: e.target.checked })} />
            Auto
          </label>
        </span>
      </div>
      <div className="kv" title="Riser height, and two risers plus one going (mm)">
        <span>Riser height</span>
        <span>{rh > 0 ? `${Math.round(rh * 10) / 10} · 2R+G ${Math.round(twoRPlusG)}` : '-'}</span>
      </div>
      <Num label="Width" value={p.width} step={50} onChange={(v) => v !== null && v > 0 && onChange({ width: v })} />
    </>
  );
};

/** The turn's side and the risers up to it. */
const TurnRows = ({ builder, p, site, onChange }: { builder: 'quarter' | 'half'; p: TurnStairParams; site?: StairSite; onChange: Props['onChange'] }) => {
  const split = turnStairSplit(builder, p, site ?? { baseZ: 0, storeyRise: null }) ?? p.split;
  return (
    <>
      <label className="settings-field" title="The side the stair turns to, walking up">
        <span>Turn</span>
        <select aria-label="Turn" value={p.direction} onChange={(e) => onChange({ direction: e.target.value })}>
          <option value="left">Left</option>
          <option value="right">Right</option>
        </select>
      </label>
      <div className="settings-field" title="Risers up to the turn: picked by the stair while Auto is on">
        <span>To turn</span>
        <span className="prop-num">
          <NumberInput
            aria-label="Risers to turn"
            style={{ paddingRight: 4 }}
            value={split}
            step={1}
            min={1}
            onCommit={(v) => v >= 1 && onChange({ split: Math.round(v), splitAuto: false })}
          />
          <label className="prop-inline-check" title="Pick the risers up to the turn">
            <input type="checkbox" aria-label="Auto split" checked={p.splitAuto} onChange={(e) => onChange({ splitAuto: e.target.checked })} />
            Auto
          </label>
        </span>
      </div>
    </>
  );
};

export const QuarterStairPanel = ({ params, onChange, site }: Props) => {
  const p = quarterStairBuilder.parse(params);
  if (!p) return null;
  return (
    <>
      <FlightRows p={p} site={site} onChange={onChange} />
      <TurnRows builder="quarter" p={p} site={site} onChange={onChange} />
      <label className="settings-field" title="What takes the turn">
        <span>Corner</span>
        <select aria-label="Corner" value={p.turnType} onChange={(e) => onChange({ turnType: e.target.value })}>
          <option value="landing">Landing</option>
          <option value="winders">Winders</option>
        </select>
      </label>
      {p.turnType === 'winders' && (
        <Num
          label="Winders"
          value={p.winders}
          step={1}
          unit=""
          title={`Tapered treads round the turn (${WINDERS_MIN} to ${WINDERS_MAX})`}
          onChange={(v) => v !== null && v >= WINDERS_MIN && v <= WINDERS_MAX && onChange({ winders: Math.round(v) })}
        />
      )}
    </>
  );
};

export const HalfStairPanel = ({ params, onChange, site }: Props) => {
  const p = halfStairBuilder.parse(params);
  if (!p) return null;
  return (
    <>
      <FlightRows p={p} site={site} onChange={onChange} />
      <TurnRows builder="half" p={p} site={site} onChange={onChange} />
      <Num
        label="Landing"
        value={p.landingDepth}
        step={50}
        title="Landing depth along the flights"
        onChange={(v) => v !== null && v > 0 && onChange({ landingDepth: v })}
      />
      <Num label="Gap" value={p.gap} step={10} title="Gap between the two flights" onChange={(v) => v !== null && v >= 0 && onChange({ gap: v })} />
    </>
  );
};
