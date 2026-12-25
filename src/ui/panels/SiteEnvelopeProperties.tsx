/**
 * A terrain's site values in Properties (v93, gap G27): which ground it stands
 * for (existing or finished), the maximum building height above natural
 * ground, a setback per boundary edge (role and distance), and how sections
 * draw it (ground fill full, as a band or none; cut only). Numbers commit
 * on Enter or blur. The edge rows sit folded under "Setbacks".
 */
import { DEFAULT_TERRAIN_BAND_DEPTH, SETBACK_ROLES, type SetbackRole, type Terrain, type TerrainSectionDisplay } from '@core/index';
import { useStore } from '@state/store';
import { NumberInput } from '../NumberInput';
import { Num } from './PropNum';

const ROLE_NAMES: Record<SetbackRole, string> = { front: 'Front', side: 'Side', rear: 'Rear' };
type Poche = NonNullable<TerrainSectionDisplay['poche']>;
const POCHE_NAMES: Record<Poche, string> = { full: 'Full depth', band: 'Band', none: 'Line only' };

export const SiteEnvelopeProperties = ({ terrain }: { terrain: Terrain }) => {
  const setTerrainGround = useStore((s) => s.setTerrainGround);
  const setSiteMaxHeight = useStore((s) => s.setSiteMaxHeight);
  const setSiteEdgeSetback = useStore((s) => s.setSiteEdgeSetback);
  const edges = terrain.envelope?.edges ?? [];
  const n = terrain.boundary.length;
  const maxHeight = terrain.envelope?.maxHeight ?? null;
  const set = edges.filter((e) => e?.distance).length;
  const setSectionDisplay = useStore((s) => s.setTerrainSectionDisplay);
  const poche: Poche = terrain.sectionDisplay?.poche ?? 'full';
  const cutOnly = !!terrain.sectionDisplay?.cutOnly;
  const pens = useStore((s) => s.model.pens);
  const lineTypes = useStore((s) => s.model.lineTypes);
  return (
    <>
      <label className="settings-field">
        <span>Ground</span>
        <select
          aria-label="Ground"
          value={terrain.ground ?? 'existing'}
          onChange={(e) => setTerrainGround(terrain.id, e.target.value === 'finished' ? 'finished' : 'existing')}
        >
          <option value="existing">Existing</option>
          <option value="finished">Finished</option>
        </select>
      </label>
      <Num
        label="Max height"
        unit="m"
        step={0.1}
        nullable
        placeholder="none"
        title="Maximum building height above natural ground"
        value={maxHeight === null ? null : maxHeight / 1000}
        onChange={(v) => setSiteMaxHeight(terrain.id, v === null ? null : v * 1000)}
      />
      <details className="sp-grp">
        <summary>
          <span className="sp-grp-t">Setbacks</span>
          <span className="sp-grp-s">{set ? `${set} of ${n} edges` : 'none'}</span>
        </summary>
        <div className="sp-grp-b">
          {Array.from({ length: n }, (_, i) => {
            const e = edges[i] ?? null;
            return (
              <div key={i} className="settings-field">
                <span>Edge {i + 1}</span>
                <select
                  aria-label={`Edge ${i + 1} role`}
                  value={e?.role ?? ''}
                  onChange={(ev) => setSiteEdgeSetback(terrain.id, i, { role: (ev.target.value || undefined) as SetbackRole | undefined })}
                >
                  <option value="">-</option>
                  {SETBACK_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_NAMES[r]}
                    </option>
                  ))}
                </select>
                <span className="prop-num">
                  <NumberInput
                    aria-label={`Edge ${i + 1} setback`}
                    value={e?.distance ? e.distance / 1000 : null}
                    step={0.1}
                    min={0}
                    placeholder="none"
                    onCommit={(v) => setSiteEdgeSetback(terrain.id, i, { distance: v * 1000 })}
                    onCommitEmpty={() => setSiteEdgeSetback(terrain.id, i, { distance: 0 })}
                  />
                  <span className="prop-num-u">m</span>
                </span>
              </div>
            );
          })}
        </div>
      </details>
      <details className="sp-grp">
        <summary>
          <span className="sp-grp-t">Section</span>
          <span className="sp-grp-s">{POCHE_NAMES[poche]}{cutOnly ? ', cut only' : ''}</span>
        </summary>
        <div className="sp-grp-b">
          <label className="settings-field" title="Ground fill under the cut line in sections and elevations">
            <span>Ground fill</span>
            <select aria-label="Ground fill" value={poche} onChange={(e) => setSectionDisplay(terrain.id, { poche: e.target.value as Poche })}>
              {(Object.keys(POCHE_NAMES) as Poche[]).map((k) => (
                <option key={k} value={k}>
                  {POCHE_NAMES[k]}
                </option>
              ))}
            </select>
          </label>
          {poche === 'band' && (
            <Num
              label="Band depth"
              unit="m"
              step={0.1}
              title="Depth of the ground band below the surface (no bottom line)"
              value={(terrain.sectionDisplay?.bandDepth ?? DEFAULT_TERRAIN_BAND_DEPTH) / 1000}
              onChange={(v) => setSectionDisplay(terrain.id, { bandDepth: v === null || v <= 0 ? null : v * 1000 })}
            />
          )}
          <label className="settings-field" title="Draw only the cut: nothing of this terrain beyond the cut plane">
            <span>Cut only</span>
            <input type="checkbox" aria-label="Cut only" checked={cutOnly} onChange={(e) => setSectionDisplay(terrain.id, { cutOnly: e.target.checked })} />
          </label>
          <label className="settings-field" title="Pen of the cut line in sections">
            <span>Line pen</span>
            <select aria-label="Section line pen" value={terrain.sectionDisplay?.penId ?? ''} onChange={(e) => setSectionDisplay(terrain.id, { penId: e.target.value || null })}>
              <option value="">Default</option>
              {Object.values(pens).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="settings-field" title="Line type of the cut line in sections">
            <span>Line type</span>
            <select
              aria-label="Section line type"
              value={terrain.sectionDisplay?.lineTypeId ?? ''}
              onChange={(e) => setSectionDisplay(terrain.id, { lineTypeId: e.target.value || null })}
            >
              <option value="">Solid</option>
              {Object.values(lineTypes).map((lt) => (
                <option key={lt.id} value={lt.id}>
                  {lt.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </details>
    </>
  );
};
