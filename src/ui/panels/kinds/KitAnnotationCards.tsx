/**
 * Properties of the annotation kit (v97): leaders on a note, keynote or tag,
 * the keynote a keynote tag shows, an element tag's text and template, a
 * revision cloud's revision, and a legend's title and rows.
 */
import {
  compareKeynoteCodes,
  elementTagText,
  legendRows,
  registerRevisions,
  BUILTIN_HATCH_PATTERNS,
  type Annotation,
  type LeaderEnd,
  type LegendEntry,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { LEADER_END_LABEL, TAG_KIND_LABEL, KeynoteListEditor, TagTemplatesEditor } from '@ui/AnnoKitControls';
import { PropCard } from '../PropCard';

const commitOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => e.key === 'Enter' && (e.target as HTMLInputElement).blur();

/** The leaders card of a note, keynote or tag. */
export const LeadersCard = ({ anno }: { anno: Annotation }) => {
  const startAnnoTool = useStore((s) => s.startAnnoTool);
  const clearLeaders = useStore((s) => s.clearLeaders);
  const setLeaderEnd = useStore((s) => s.setLeaderEnd);
  if (anno.kind !== 'text' && anno.kind !== 'keynote' && anno.kind !== 'elementTag') return null;
  const leaders = anno.leaders ?? [];
  return (
    <PropCard title="Leaders">
      {leaders.length > 0 && (
        <label className="settings-field">
          <span>End</span>
          <select value={leaders[0].end ?? 'arrow'} onChange={(e) => setLeaderEnd(anno.id, e.target.value as LeaderEnd)}>
            {(Object.keys(LEADER_END_LABEL) as LeaderEnd[]).map((k) => (
              <option key={k} value={k}>
                {LEADER_END_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="settings-field">
        <span>{leaders.length || ''}</span>
        <span>
          <button type="button" className="settings-subaction" onClick={() => startAnnoTool('leader')}>
            Add leader
          </button>
          {leaders.length > 0 && (
            <button type="button" className="settings-subaction" onClick={() => clearLeaders(anno.id)}>
              Remove leaders
            </button>
          )}
        </span>
      </label>
    </PropCard>
  );
};

const refOptions = (m: SceneModel): { value: string; label: string }[] => [
  ...Object.values(m.fills).map((f) => ({ value: `fill:${f.id}`, label: `Fill: ${f.name}` })),
  ...BUILTIN_HATCH_PATTERNS.filter((p) => p !== 'solid' && p !== 'percentBlend').map((p) => ({ value: `hatch:${p}`, label: `Hatch: ${p}` })),
  ...Object.values(m.hatchPatterns).map((h) => ({ value: `hatch:${h.id}`, label: `Hatch: ${h.name}` })),
  ...Object.values(m.lineTypes)
    .filter((l) => l.segments.length > 0)
    .map((l) => ({ value: `lineType:${l.id}`, label: `Line: ${l.name}` })),
];

/** The kit annotation's own card. */
export const KitHeadCard = ({ anno }: { anno: Annotation }) => {
  const model = useStore((s) => s.model);
  const issues = useStore((s) => s.issues);
  const setKeynoteOfTag = useStore((s) => s.setKeynoteOfTag);
  const setCloudRevision = useStore((s) => s.setCloudRevision);
  const setLegendTitle = useStore((s) => s.setLegendTitle);
  const setLegendEntries = useStore((s) => s.setLegendEntries);

  if (anno.kind === 'keynote') {
    const rows = Object.values(model.keynotes ?? {}).sort((a, b) => compareKeynoteCodes(a.code, b.code));
    return (
      <PropCard title="Keynote">
        <label className="settings-field">
          <span>Keynote</span>
          <select value={anno.keynoteId} onChange={(e) => setKeynoteOfTag(anno.id, e.target.value)}>
            {rows.map((k) => (
              <option key={k.id} value={k.id}>
                {k.code} {k.text}
              </option>
            ))}
          </select>
        </label>
        <details>
          <summary>Keynote list</summary>
          <KeynoteListEditor />
        </details>
      </PropCard>
    );
  }

  if (anno.kind === 'elementTag')
    return (
      <PropCard title="Tag">
        <label className="settings-field">
          <span>{TAG_KIND_LABEL[anno.target.kind]}</span>
          <span>{elementTagText(model, anno.target) ?? ''}</span>
        </label>
        <details>
          <summary>Templates</summary>
          <TagTemplatesEditor />
        </details>
      </PropCard>
    );

  if (anno.kind === 'revisionCloud') {
    const revisions = registerRevisions(issues);
    return (
      <PropCard title="Revision cloud">
        <label className="settings-field">
          <span>Revision</span>
          <input
            aria-label="Cloud revision"
            list="anno-cloud-revisions"
            defaultValue={anno.revision}
            key={`${anno.id}-${anno.revision}`}
            onBlur={(e) => e.target.value.trim() !== anno.revision && setCloudRevision(anno.id, e.target.value)}
            onKeyDown={commitOnEnter}
          />
          <datalist id="anno-cloud-revisions">
            {revisions.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </label>
      </PropCard>
    );
  }

  if (anno.kind === 'legend') {
    const rows = legendRows(model, anno);
    const picked = !!anno.entries;
    const entries: LegendEntry[] = anno.entries ?? rows.map((r) => r.entry);
    const write = (next: LegendEntry[]) => setLegendEntries(anno.id, next);
    return (
      <PropCard title="Legend">
        <label className="settings-field">
          <span>Title</span>
          <input
            aria-label="Legend title"
            defaultValue={anno.title ?? ''}
            placeholder="Legend"
            key={`${anno.id}-${anno.title ?? ''}`}
            onBlur={(e) => e.target.value.trim() !== (anno.title ?? '') && setLegendTitle(anno.id, e.target.value)}
            onKeyDown={commitOnEnter}
          />
        </label>
        <label className="settings-field">
          <span>Rows</span>
          <select
            aria-label="Legend rows"
            value={picked ? 'picked' : 'used'}
            onChange={(e) => setLegendEntries(anno.id, e.target.value === 'picked' ? rows.map((r) => r.entry) : null)}
          >
            <option value="used">In use</option>
            <option value="picked">Picked</option>
          </select>
        </label>
        {picked &&
          entries.map((e, i) => (
            <label className="settings-field" key={`${e.kind}:${e.ref}:${i}`}>
              <span>{rows.find((r) => r.entry.kind === e.kind && r.entry.ref === e.ref)?.label ?? e.ref}</span>
              <span>
                <input
                  aria-label="Row label"
                  key={`label-${e.label ?? ''}`}
                  size={10}
                  defaultValue={e.label ?? ''}
                  onBlur={(ev) => ev.target.value !== (e.label ?? '') && write(entries.map((x, j) => (j === i ? { ...x, label: ev.target.value } : x)))}
                  onKeyDown={commitOnEnter}
                />
                <button type="button" className="subtle" aria-label="Remove row" onClick={() => write(entries.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            </label>
          ))}
        {picked && (
          <label className="settings-field">
            <span />
            <select
              aria-label="Add legend row"
              value=""
              onChange={(e) => {
                const [kind, ...rest] = e.target.value.split(':');
                if (!rest.length) return;
                write([...entries, { kind: kind as LegendEntry['kind'], ref: rest.join(':') }]);
              }}
            >
              <option value="">+ Row</option>
              {refOptions(model).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </PropCard>
    );
  }
  return null;
};
