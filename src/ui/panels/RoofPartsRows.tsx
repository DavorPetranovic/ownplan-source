/**
 * A roof's parts in Properties (v101, gap G04): fascia, gutter and eave lining
 * switched on and sized, then one row per downpipe and per skylight. The
 * downpipes and skylights are placed from the roof's palette (a click in
 * plan); here they are sized, typed or removed. Folded under "Eave parts".
 */
import {
  DEFAULT_FASCIA,
  DEFAULT_GUTTER,
  DEFAULT_GUTTER_FALL,
  DEFAULT_DOWNPIPE_DIAMETER,
  DEFAULT_SOFFIT,
  type Roof,
  type RoofGutterProfile,
} from '@core/index';
import { useStore } from '@state/store';
import { Checks, Num } from './PropNum';

const PROFILE_LABELS: Record<RoofGutterProfile, string> = { quad: 'Quad', 'half-round': 'Half round' };

/** A field with its remove button at the end. */
const ROW = { display: 'flex', alignItems: 'center', gap: 4 } as const;

/** A size must stay positive: 0 or less is ignored (the part keeps its settings). */
const pos = (v: number | null): v is number => v !== null && Number.isFinite(v) && v > 0;

const RowDel = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" className="param-del danger" aria-label={label} title={label} onClick={onClick}>
    ×
  </button>
);

export const RoofPartsRows = ({ roof: r }: { roof: Roof }) => {
  const updateRoof = useStore((s) => s.updateRoof);
  const updateOpening = useStore((s) => s.updateRoofOpening);
  const removePart = useStore((s) => s.removeRoofPart);
  const spaces = useStore((s) => s.spaces);
  const skylightTypes = Object.values(spaces)
    .filter((sp) => sp.object?.host === 'skylight')
    .map((sp) => ({ id: sp.id, name: sp.name }));
  const typeNames = useStore((s) => s.model.openingTypes);
  const on = [r.fascia && 'Fascia', r.gutter && 'Gutter', r.soffit && 'Lining'].filter(Boolean) as string[];
  if (r.downpipes?.length) on.push(`${r.downpipes.length} DP`);
  if (r.openings?.length) on.push(`${r.openings.length} skylight${r.openings.length > 1 ? 's' : ''}`);
  const fascia = r.fascia;
  const gutter = r.gutter;
  return (
    <details className="sp-grp">
      <summary>
        <span className="sp-grp-t">Eave parts</span>
        <span className="sp-grp-s">{on.join(' · ') || 'None'}</span>
      </summary>
      <div className="sp-grp-b">
        <Checks
          items={[
            { label: 'Fascia', checked: !!fascia, onChange: (v) => updateRoof(r.id, { fascia: v ? { ...DEFAULT_FASCIA } : undefined }) },
            { label: 'Gutter', checked: !!gutter, onChange: (v) => updateRoof(r.id, { gutter: v ? { ...DEFAULT_GUTTER } : undefined }) },
            { label: 'Lining', checked: !!r.soffit, title: 'Eave lining under the overhang', onChange: (v) => updateRoof(r.id, { soffit: v ? { ...DEFAULT_SOFFIT } : undefined }) },
          ]}
        />
        {fascia && (
          <>
            <Num label="Fascia depth" value={fascia.depth} step={10} onChange={(v) => pos(v) && updateRoof(r.id, { fascia: { ...fascia, depth: v } })} />
            <Num label="Fascia thickness" value={fascia.thickness} step={5} onChange={(v) => pos(v) && updateRoof(r.id, { fascia: { ...fascia, thickness: v } })} />
          </>
        )}
        {gutter && (
          <>
            <label className="settings-field">
              <span>Gutter profile</span>
              <select
                aria-label="Gutter profile"
                value={gutter.profile}
                onChange={(e) => updateRoof(r.id, { gutter: { ...gutter, profile: e.target.value as RoofGutterProfile } })}
              >
                {(Object.keys(PROFILE_LABELS) as RoofGutterProfile[]).map((p) => (
                  <option key={p} value={p}>
                    {PROFILE_LABELS[p]}
                  </option>
                ))}
              </select>
            </label>
            <Num label="Gutter width" value={gutter.size} step={5} onChange={(v) => pos(v) && updateRoof(r.id, { gutter: { ...gutter, size: v } })} />
            <Num
              label="Gutter fall 1 in"
              value={gutter.fall ?? DEFAULT_GUTTER_FALL}
              step={50}
              unit=""
              onChange={(v) => pos(v) && updateRoof(r.id, { gutter: { ...gutter, fall: v } })}
            />
          </>
        )}
        {r.soffit && <Num label="Lining thickness" value={r.soffit.thickness} step={1} onChange={(v) => pos(v) && updateRoof(r.id, { soffit: { thickness: v } })} />}
        {(r.downpipes ?? []).map((d, i) => (
          <div key={d.id} style={ROW}>
            <Num
              label={`DP${i + 1} diameter`}
              value={d.diameter ?? DEFAULT_DOWNPIPE_DIAMETER}
              step={10}
              onChange={(v) =>
                pos(v) && updateRoof(r.id, { downpipes: r.downpipes!.map((x) => (x.id === d.id ? { ...x, diameter: v } : x)) })
              }
            />
            <RowDel label={`Remove DP${i + 1}`} onClick={() => removePart(r.id, 'downpipe', d.id)} />
          </div>
        ))}
        {(r.openings ?? []).map((o, i) => (
          <div key={o.id}>
            <div style={ROW}>
              <label className="settings-field">
                <span>{`Skylight ${i + 1}`}</span>
                <select
                  aria-label={`Skylight ${i + 1} type`}
                  value={o.typeId ?? ''}
                  onChange={(e) => updateOpening(r.id, o.id, { typeId: e.target.value || null })}
                >
                  <option value="">Hole only</option>
                  {skylightTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                  {o.typeId && !skylightTypes.some((t) => t.id === o.typeId) && (
                    <option value={o.typeId}>{typeNames?.[o.typeId]?.name ?? 'Type'}</option>
                  )}
                </select>
              </label>
              <RowDel label={`Remove skylight ${i + 1}`} onClick={() => removePart(r.id, 'opening', o.id)} />
            </div>
            <Num label="Width" value={o.width} step={10} title="Along the eave" onChange={(v) => pos(v) && updateOpening(r.id, o.id, { width: v })} />
            <Num label="Length" value={o.length} step={10} title="Up the slope" onChange={(v) => pos(v) && updateOpening(r.id, o.id, { length: v })} />
          </div>
        ))}
      </div>
    </details>
  );
};
