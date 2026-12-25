/**
 * Heads-up panel of the annotation kit tool (v97, gaps G17 and G18): the
 * leader end mark, the keynote to place and the project keynote list, the
 * revision a cloud is tagged with, and the Tag tool's per-kind templates and
 * "Tag all".
 */
import {
  DEFAULT_TAG_TEMPLATES,
  TAG_TARGET_KINDS,
  TAG_TOKENS,
  compareKeynoteCodes,
  registerRevisions,
  type LeaderEnd,
  type TagTargetKind,
} from '@core/index';
import { useStore } from '@state/store';

const MODE_TITLE = { leader: 'Leader', keynote: 'Keynote', cloud: 'Revision cloud', legend: 'Legend', tag: 'Tag' } as const;

export const TAG_KIND_LABEL: Record<TagTargetKind, string> = {
  wall: 'Wall',
  opening: 'Door / window',
  room: 'Room',
  roof: 'Roof',
  stair: 'Stair',
  structural: 'Beam / column',
};

export const LEADER_END_LABEL: Record<LeaderEnd, string> = { arrow: 'Arrow', dot: 'Dot', none: 'None' };

/** The project keynote list: code and text per row, add and delete. */
export const KeynoteListEditor = () => {
  const keynotes = useStore((s) => s.model.keynotes);
  const addKeynote = useStore((s) => s.addKeynote);
  const updateKeynote = useStore((s) => s.updateKeynote);
  const deleteKeynote = useStore((s) => s.deleteKeynote);
  const rows = Object.values(keynotes ?? {}).sort((a, b) => compareKeynoteCodes(a.code, b.code));
  return (
    <div className="keynote-list">
      {rows.map((k) => (
        <div className="draw-hud-row" key={k.id}>
          <input
            className="keynote-code"
            aria-label="Keynote code"
            size={4}
            defaultValue={k.code}
            key={`${k.id}-c-${k.code}`}
            onBlur={(e) => e.target.value.trim() !== k.code && updateKeynote(k.id, { code: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <input
            aria-label="Keynote text"
            defaultValue={k.text}
            key={`${k.id}-t-${k.text}`}
            onBlur={(e) => e.target.value !== k.text && updateKeynote(k.id, { text: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <button type="button" className="subtle" aria-label={`Delete keynote ${k.code}`} onClick={() => deleteKeynote(k.id)}>
            ×
          </button>
        </div>
      ))}
      <button type="button" className="subtle" onClick={() => addKeynote()}>
        + Keynote
      </button>
    </div>
  );
};

/** The per-kind tag templates ({token} fields). */
export const TagTemplatesEditor = () => {
  const templates = useStore((s) => s.model.tagTemplates);
  const setTagTemplate = useStore((s) => s.setTagTemplate);
  return (
    <>
      {TAG_TARGET_KINDS.map((k) => {
        const value = templates?.[k] ?? DEFAULT_TAG_TEMPLATES[k];
        return (
          <label className="settings-field" key={k} title={TAG_TOKENS[k].map((t) => `{${t}}`).join(' ')}>
            <span>{TAG_KIND_LABEL[k]}</span>
            <input
              aria-label={`${TAG_KIND_LABEL[k]} tag template`}
              defaultValue={value}
              key={`${k}-${value}`}
              onBlur={(e) => e.target.value !== value && setTagTemplate(k, e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </label>
        );
      })}
    </>
  );
};

export const AnnoKitControls = () => {
  const annoTool = useStore((s) => s.annoTool);
  const keynotes = useStore((s) => s.model.keynotes);
  const issues = useStore((s) => s.issues);
  const setAnnoTool = useStore((s) => s.setAnnoTool);
  const finishAnnoTool = useStore((s) => s.finishAnnoTool);
  const cancelAnnoTool = useStore((s) => s.cancelAnnoTool);
  const tagAllInView = useStore((s) => s.tagAllInView);
  if (!annoTool) return null;
  const mode = annoTool.mode;
  const keynoteRows = Object.values(keynotes ?? {}).sort((a, b) => compareKeynoteCodes(a.code, b.code));
  const revisions = registerRevisions(issues);

  return (
    <div className="draw-hud" data-testid="anno-kit-hud">
      <div className="draw-hud-row">
        <strong>{MODE_TITLE[mode]}</strong>
        {mode === 'tag' && annoTool.target && <span className="muted small">{TAG_KIND_LABEL[annoTool.target.kind]}</span>}
        <span style={{ flex: 1 }} />
        <button type="button" className="subtle" aria-label="End tool" onClick={() => cancelAnnoTool()}>
          ×
        </button>
      </div>

      {mode === 'leader' && (
        <>
          <label className="settings-field">
            <span>End</span>
            <select value={annoTool.leaderEnd} onChange={(e) => setAnnoTool({ leaderEnd: e.target.value as LeaderEnd })}>
              {(Object.keys(LEADER_END_LABEL) as LeaderEnd[]).map((k) => (
                <option key={k} value={k}>
                  {LEADER_END_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <button type="button" disabled={!annoTool.points.length} onClick={() => finishAnnoTool()}>
            Done
          </button>
        </>
      )}

      {mode === 'keynote' && (
        <>
          <label className="settings-field">
            <span>Keynote</span>
            <select
              aria-label="Keynote to place"
              value={annoTool.keynoteId ?? ''}
              onChange={(e) => setAnnoTool({ keynoteId: e.target.value || undefined })}
            >
              {!keynoteRows.length && <option value="">none</option>}
              {keynoteRows.map((k) => (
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
        </>
      )}

      {mode === 'cloud' && (
        <>
          <label className="settings-field">
            <span>Revision</span>
            <input
              aria-label="Cloud revision"
              list="anno-kit-revisions"
              size={4}
              value={annoTool.revision}
              onChange={(e) => setAnnoTool({ revision: e.target.value })}
            />
            <datalist id="anno-kit-revisions">
              {revisions.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
          </label>
          <button type="button" disabled={annoTool.points.length < 3} onClick={() => finishAnnoTool()}>
            Close cloud
          </button>
        </>
      )}

      {mode === 'tag' && (
        <>
          <button type="button" onClick={() => tagAllInView()}>
            Tag all openings
          </button>
          <details>
            <summary>Templates</summary>
            <TagTemplatesEditor />
          </details>
        </>
      )}
    </div>
  );
};
