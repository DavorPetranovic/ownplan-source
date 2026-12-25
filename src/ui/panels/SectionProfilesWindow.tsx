/**
 * Floating **Profiles** window (Options > Resources > Profiles, v82): the
 * cross-sections beams and columns use. A searchable list of the model's
 * profiles on the left, each with its outline and size; on the right the
 * selected profile drawn to fit with its depth and width in hairlines, and its
 * fields: name, shape and the shape's dimensions (mm). An edit that could not
 * be drawn (a flange thicker than the depth) is refused: the field keeps its
 * value and says why. Custom profiles (made from a selected outline) show
 * their outline only. Edit outline (Dev Note 0994667d) opens any profile but
 * the default in the profile editor, a 2D item drawn with the usual tools; the
 * window closes then, and inside that editor it only points back to the model.
 *
 * New sizes come three ways: New (a 100 x 50 rectangle), From catalogue (the
 * bundled Australian sizes, imported once each) and From selection (a closed
 * region or slab outline, holes included).
 */
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '@state/store';
import { selectedClosedRings } from '@state/slices/sectionProfiles';
import {
  DEFAULT_SECTION_PROFILE_ID,
  SECTION_CATALOGUE,
  SECTION_DIM_LABELS,
  SECTION_SHAPE_DIMS,
  SECTION_SHAPE_LABELS,
  patchedSectionProfile,
  resolveSectionProfile,
  ringsBounds,
  sectionDimsProblem,
  sectionProfileRings,
  sectionSizeLabel,
  type CatalogueEntry,
  type SceneModel,
  type SectionDims,
  type SectionProfile,
  type SectionShape,
} from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { ProfileThumb, ringsPath, ringsViewBox } from './profileSvg';
import './sectionProfiles.css';

type ParamShape = Exclude<SectionShape, 'custom'>;
const PARAM_SHAPES = Object.keys(SECTION_SHAPE_DIMS) as ParamShape[];

const fmt = (v: number): string => String(Math.round(v * 10) / 10);

/** The size shown in a row: the parametric label, or the bounding size of a custom outline. */
export const profileSizeText = (p: SectionProfile): string => {
  const label = sectionSizeLabel(p);
  if (label) return label;
  const r = sectionProfileRings(p);
  if (!r) return '';
  const b = ringsBounds(r);
  return `${fmt(b.maxY - b.minY)} x ${fmt(b.maxX - b.minX)}`;
};

/** How many beams and columns draw with each profile (a dangling id counts for the profile it falls back to). */
export const profileUsage = (m: Pick<SceneModel, 'sectionProfiles' | 'structuralMembers'>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const x of Object.values(m.structuralMembers ?? {})) {
    const id = resolveSectionProfile(m, x.sectionProfileId).id;
    out[id] = (out[id] ?? 0) + 1;
  }
  return out;
};

/**
 * Dimensions for switching `from` to `shape`: the shared ones kept, the
 * missing ones made up in proportion to the depth and width, so the switch
 * draws something sensible instead of being refused.
 */
export const dimsForShape = (shape: ParamShape, from: SectionDims | undefined): SectionDims => {
  const d = from?.d && from.d > 0 ? from.d : 100;
  const b = from?.b && from.b > 0 ? from.b : shape === 'circle' || shape === 'chs' ? d : Math.round(d / 2);
  const small = Math.min(d, b);
  const guess: SectionDims = {
    d,
    b,
    tf: Math.max(1, Math.round(d * 0.06 * 10) / 10),
    tw: Math.max(1, Math.round(b * 0.05 * 10) / 10),
    t: Math.max(1, Math.round(small * 0.06 * 10) / 10),
  };
  const next: SectionDims = {};
  const spec = SECTION_SHAPE_DIMS[shape];
  for (const k of spec.required) next[k] = from?.[k] && from[k]! > 0 ? from[k] : guess[k];
  for (const k of spec.optional) if (from?.[k] !== undefined) next[k] = from[k];
  // Kept values may not suit the new shape (a web as wide as a channel's flange): fall back to the guesses.
  if (sectionDimsProblem(shape, next)) {
    for (const k of spec.required) next[k] = guess[k];
    for (const k of spec.optional) delete next[k];
  }
  return next;
};

/** The profile drawn to fit, its depth written up the right side and its width under it, in hairlines. */
const DimensionedPreview = ({ profile }: { profile: SectionProfile }) => {
  const rings = sectionProfileRings(profile);
  if (!rings) return <div className="sp-preview sp-preview-empty">Cannot be drawn</div>;
  const b = ringsBounds(rings);
  const W = b.maxX - b.minX;
  const H = b.maxY - b.minY;
  const big = Math.max(W, H);
  const vb = ringsViewBox(rings, 0.08);
  // Room right of and under the outline for the dimension lines and their numbers.
  const gap = big * 0.12;
  const text = big * 0.075;
  const extra = gap + text * 2.6;
  const x0 = b.minX;
  const x1 = b.maxX;
  const yTop = -b.maxY;
  const yBot = -b.minY;
  const dimX = x1 + gap;
  const dimY = yBot + gap;
  const tick = big * 0.025;
  return (
    <svg
      className="sp-preview"
      viewBox={`${vb.x} ${vb.y} ${vb.w + extra} ${vb.h + extra}`}
      role="img"
      aria-label={`${profile.name}: depth ${fmt(H)}, width ${fmt(W)}`}
    >
      <path className="sp-outline" d={ringsPath(rings)} fillRule="evenodd" vectorEffect="non-scaling-stroke" />
      <g className="sp-dim">
        {/* Depth: extension lines from the top and bottom, the dimension line between, ticks at its ends. */}
        <path
          d={`M${x1 + gap * 0.2} ${yTop}H${dimX + tick}M${x1 + gap * 0.2} ${yBot}H${dimX + tick}M${dimX} ${yTop}V${yBot}` +
            `M${dimX - tick} ${yTop + tick}L${dimX + tick} ${yTop - tick}M${dimX - tick} ${yBot + tick}L${dimX + tick} ${yBot - tick}`}
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={`M${x0} ${yBot + gap * 0.2}V${dimY + tick}M${x1} ${yBot + gap * 0.2}V${dimY + tick}M${x0} ${dimY}H${x1}` +
            `M${x0 - tick} ${dimY + tick}L${x0 + tick} ${dimY - tick}M${x1 - tick} ${dimY + tick}L${x1 + tick} ${dimY - tick}`}
          vectorEffect="non-scaling-stroke"
        />
      </g>
      <text className="sp-dim-text" x={dimX + text * 0.5} y={(yTop + yBot) / 2} fontSize={text} dominantBaseline="middle" data-dim="depth">
        {fmt(H)}
      </text>
      <text className="sp-dim-text" x={(x0 + x1) / 2} y={dimY + text * 1.2} fontSize={text} textAnchor="middle" data-dim="width">
        {fmt(W)}
      </text>
    </svg>
  );
};

/** One dimension field: written on Enter or leaving the field; a refused value is put back and the reason shown. */
const DimField = ({
  profile,
  dim,
  optional,
  onRefused,
}: {
  profile: SectionProfile;
  dim: keyof SectionDims;
  optional: boolean;
  onRefused: (msg: string | null) => void;
}) => {
  const update = useStore((s) => s.updateSectionProfile);
  const cur = profile.dims?.[dim];
  const label = SECTION_DIM_LABELS[dim];
  return (
    <label className="settings-field">
      <span>{label}</span>
      <span className="prop-num">
        <input
          type="number"
          aria-label={label}
          step={0.1}
          min={0}
          placeholder={optional ? 'none' : undefined}
          // Remounts when the stored value changes (undo, a refused edit): the field always shows the model.
          key={`${profile.id}:${dim}:${cur ?? ''}`}
          defaultValue={cur ?? ''}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          onBlur={(e) => {
            const raw = e.target.value.trim();
            const v = raw === '' ? undefined : Number(raw);
            if (v === cur) return;
            if (v !== undefined && !Number.isFinite(v)) {
              e.target.value = cur === undefined ? '' : String(cur);
              return;
            }
            const patch = { dims: { ...(profile.dims ?? {}), [dim]: v } };
            if (!patchedSectionProfile(profile, patch)) {
              const shape = profile.shape;
              onRefused(sectionDimsProblem(shape, { ...(profile.dims ?? {}), [dim]: v }) ?? 'This size cannot be drawn.');
              e.target.value = cur === undefined ? '' : String(cur);
              return;
            }
            onRefused(null);
            update(profile.id, patch);
          }}
        />
        <span className="prop-num-u">mm</span>
      </span>
    </label>
  );
};

/** The catalogue: a search field and the sizes grouped by family. Picking one imports it. */
const CataloguePicker = ({ onPick, onClose }: { onPick: (key: string) => void; onClose: () => void }) => {
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const map = new Map<string, CatalogueEntry[]>();
    for (const e of SECTION_CATALOGUE) {
      if (needle && !`${e.name} ${e.family}`.toLowerCase().includes(needle)) continue;
      const list = map.get(e.family) ?? [];
      list.push(e);
      map.set(e.family, list);
    }
    return [...map.entries()];
  }, [q]);
  return (
    <div className="sp-catalogue" role="dialog" aria-label="Catalogue">
      <div className="sp-catalogue-head">
        <input
          type="search"
          autoFocus
          placeholder="Search sizes"
          aria-label="Search catalogue"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onClose()}
        />
        <button type="button" className="param-add-btn" onClick={onClose}>
          Cancel
        </button>
      </div>
      <div className="sp-catalogue-list">
        {groups.length === 0 && <p className="muted small">No size matches.</p>}
        {groups.map(([family, entries]) => (
          <div key={family} className="sp-catalogue-group">
            <div className="sp-catalogue-family">{family}</div>
            {entries.map((e) => (
              <button key={e.key} type="button" className="sp-row" title={`Add ${e.name} to the project`} onClick={() => onPick(e.key)}>
                <ProfileThumb profile={{ shape: e.shape, dims: e.dims }} />
                <span className="sp-row-name">{e.name}</span>
                <span className="sp-row-size">{sectionSizeLabel(e)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
};

export const SectionProfilesWindow = ({ onClose }: { onClose: () => void }) => {
  // Inside a profile editor the active model is the editor's: the profiles live in its host.
  const inEditor = useStore((s) => !!s.spaces[s.activeSpaceId]?.profile);
  if (inEditor) {
    return (
      <FloatingPalette title="Profiles" storageKey="cadd.sectionProfilesWindow.rect" defaultRect={{ x: 300, y: 100, w: 620, h: 520 }} minW={500} minH={340} onClose={onClose}>
        <p className="muted small sp-unavailable">Go back to the model to manage profiles.</p>
      </FloatingPalette>
    );
  }
  return <ProfilesEditor onClose={onClose} />;
};

const ProfilesEditor = ({ onClose }: { onClose: () => void }) => {
  const model = useStore((s) => s.model);
  const editSectionProfile = useStore((s) => s.editSectionProfile);
  const addSectionProfile = useStore((s) => s.addSectionProfile);
  const duplicateSectionProfile = useStore((s) => s.duplicateSectionProfile);
  const updateSectionProfile = useStore((s) => s.updateSectionProfile);
  const deleteSectionProfile = useStore((s) => s.deleteSectionProfile);
  const importCatalogueProfile = useStore((s) => s.importCatalogueProfile);
  const sectionProfileFromSelection = useStore((s) => s.sectionProfileFromSelection);
  const hasClosed = useStore((s) => selectedClosedRings(s) !== null);

  const profiles = model.sectionProfiles ?? {};
  const all = Object.values(profiles);
  // "Edit profile" on a beam or column asks for its profile; from the menu the window opens on the first.
  const focus = useStore((s) => s.sectionProfilesFocus);
  const [selectedId, setSelectedId] = useState<string>(
    focus && profiles[focus.id] ? focus.id : all[0]?.id ?? DEFAULT_SECTION_PROFILE_ID,
  );
  useEffect(() => {
    if (!focus || !useStore.getState().model.sectionProfiles?.[focus.id]) return;
    setSelectedId(focus.id);
    // The asked-for profile must be on screen: leave the catalogue, clear a search that hides it.
    setCatalogueOpen(false);
    setQuery('');
  }, [focus]);
  useEffect(() => {
    if (!profiles[selectedId]) setSelectedId(Object.keys(profiles)[0] ?? DEFAULT_SECTION_PROFILE_ID);
  }, [profiles, selectedId]);

  const [query, setQuery] = useState('');
  const [catalogueOpen, setCatalogueOpen] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  // A message belongs to the profile it was refused on.
  useEffect(() => setRefused(null), [selectedId]);

  const usage = useMemo(() => profileUsage(model), [model]);
  const needle = query.trim().toLowerCase();
  const list = needle ? all.filter((p) => `${p.name} ${profileSizeText(p)}`.toLowerCase().includes(needle)) : all;
  const p = profiles[selectedId];
  const select = (id: string) => {
    if (id) setSelectedId(id);
  };

  return (
    <FloatingPalette
      title="Profiles"
      storageKey="cadd.sectionProfilesWindow.rect"
      defaultRect={{ x: 300, y: 100, w: 620, h: 520 }}
      minW={500}
      minH={340}
      onClose={onClose}
    >
      <div className="lines-editor section-profiles">
        <div className="lines-list">
          <input
            type="search"
            className="sp-search"
            placeholder="Search"
            aria-label="Search profiles"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {list.map((x) => {
            const n = usage[x.id] ?? 0;
            return (
              <button
                key={x.id}
                className={`lines-list-item sp-row${x.id === selectedId ? ' active' : ''}`}
                onClick={() => setSelectedId(x.id)}
                title={`${x.name}: used by ${n === 0 ? 'no beam or column' : n === 1 ? '1 beam or column' : `${n} beams and columns`}`}
                data-profile={x.id}
              >
                <ProfileThumb profile={x} />
                <span className="lines-list-name sp-row-name">{x.name}</span>
                <span className="sp-row-size">{profileSizeText(x)}</span>
              </button>
            );
          })}
          <div className="sp-list-foot">
            <button className="param-add-btn" title="Add a 100 x 50 rectangle profile" onClick={() => select(addSectionProfile())}>
              New
            </button>
            <button className="param-add-btn" title="Add a standard Australian size" onClick={() => setCatalogueOpen(true)}>
              From catalogue…
            </button>
            <button
              className="param-add-btn"
              disabled={!hasClosed}
              title={
                hasClosed
                  ? 'Make a profile from the selected closed outline, holes included'
                  : 'Select a closed region or slab first: its outline becomes the profile'
              }
              onClick={() => select(sectionProfileFromSelection())}
            >
              From selection
            </button>
          </div>
        </div>

        {catalogueOpen ? (
          <div className="lines-detail">
            <CataloguePicker
              onClose={() => setCatalogueOpen(false)}
              onPick={(key) => {
                select(importCatalogueProfile(key));
                setCatalogueOpen(false);
              }}
            />
          </div>
        ) : (
          p && (
            <div className="lines-detail">
              <label className="settings-field">
                <span>Name</span>
                <input
                  type="text"
                  aria-label="Name"
                  key={`${p.id}:${p.name}`}
                  defaultValue={p.name}
                  onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== p.name) updateSectionProfile(p.id, { name: v });
                    else e.target.value = p.name;
                  }}
                />
              </label>

              <div className="lines-preview">
                <DimensionedPreview profile={p} />
              </div>

              <label className="settings-field">
                <span>Shape</span>
                <select
                  aria-label="Shape"
                  value={p.shape}
                  disabled={p.shape === 'custom'}
                  onChange={(e) => {
                    const shape = e.target.value as ParamShape;
                    setRefused(null);
                    updateSectionProfile(p.id, { shape, dims: dimsForShape(shape, p.dims) });
                  }}
                >
                  {PARAM_SHAPES.map((s) => (
                    <option key={s} value={s}>
                      {SECTION_SHAPE_LABELS[s]}
                    </option>
                  ))}
                  {p.shape === 'custom' && <option value="custom">{SECTION_SHAPE_LABELS.custom}</option>}
                </select>
              </label>

              {p.shape !== 'custom' && (
                <>
                  {SECTION_SHAPE_DIMS[p.shape].required.map((k) => (
                    <DimField key={k} profile={p} dim={k} optional={false} onRefused={setRefused} />
                  ))}
                  {SECTION_SHAPE_DIMS[p.shape].optional.map((k) => (
                    <DimField key={k} profile={p} dim={k} optional onRefused={setRefused} />
                  ))}
                </>
              )}
              {refused && (
                <p className="sp-refused" role="alert">
                  {refused}
                </p>
              )}

              <div className="lines-detail-foot">
                <button
                  className="param-add-btn"
                  disabled={p.id === DEFAULT_SECTION_PROFILE_ID}
                  title={
                    p.id === DEFAULT_SECTION_PROFILE_ID
                      ? 'Duplicate the default profile to edit its outline'
                      : p.shape === 'custom'
                        ? 'Draw this outline in 2D with the usual tools'
                        : 'Draw this outline in 2D with the usual tools. Changing it makes this a custom profile'
                  }
                  onClick={() => {
                    if (editSectionProfile(p.id)) onClose();
                  }}
                >
                  Edit outline
                </button>
                <button className="param-add-btn" title="Copy this profile" onClick={() => select(duplicateSectionProfile(p.id))}>
                  Duplicate
                </button>
                <button
                  className="param-del danger"
                  disabled={p.id === DEFAULT_SECTION_PROFILE_ID}
                  title={
                    p.id === DEFAULT_SECTION_PROFILE_ID
                      ? 'The default profile cannot be deleted'
                      : 'Delete this profile: beams and columns using it change to the default'
                  }
                  onClick={() => deleteSectionProfile(p.id)}
                >
                  Delete
                </button>
              </div>
            </div>
          )
        )}
      </div>
    </FloatingPalette>
  );
};
