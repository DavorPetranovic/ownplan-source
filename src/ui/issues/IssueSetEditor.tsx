/**
 * The issue set editor (S9; UI-80, UI-81, OUT-25 to OUT-29), shown in a tile
 * of kind `issueSet`: the set's documents on the left (ordered; each one file
 * or one family of split files), the selected document's fields in the middle
 * (name, what it lists, name template with its field picker, split, format),
 * and on the right every file name the set will write, live, with its length
 * against the 150-character limit (the extension counts).
 *
 * The preview uses what Publish would suggest now: the next revision, today's
 * date and the set's default purpose. Every edit is one store action, one
 * undo step; text fields commit on Enter or when they lose focus.
 */
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import {
  FILE_NAME_TOKENS,
  ISSUE_PURPOSES,
  MAX_FILE_NAME,
  entryExists,
  issueSetSheetIds,
  planIssueFiles,
  sheetNumberOf,
  sheetsInBookOrder,
  suggestedRevision,
  type Id,
  type IssueDocument,
  type IssueEntry,
  type IssueSet,
  type SceneModel,
} from '@core/index';
import { useStore, hostModel } from '@state/store';
import { currentRevisions, LEDGER_UNAVAILABLE } from '@state/issuePublish';
import './issues.css';

const st = () => useStore.getState();

/** Today as ISO `YYYY-MM-DD` in local time. */
export const todayIso = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** A text input that commits on Enter or blur (one undo step per edit, not per key). */
export const CommitInput = ({
  value,
  onCommit,
  placeholder,
  ariaLabel,
  list,
  titled,
}: {
  value: string;
  onCommit: (v: string) => void;
  placeholder?: string;
  ariaLabel: string;
  list?: string;
  /** Carry the full text as a tooltip (a long value the field may cut). */
  titled?: boolean;
}) => {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      type="text"
      value={draft}
      placeholder={placeholder}
      aria-label={ariaLabel}
      title={titled && draft ? draft : undefined}
      list={list}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setDraft(value);
      }}
    />
  );
};

const entryLabel = (m: SceneModel, e: IssueEntry): { name: string; tag: string; gone: boolean } => {
  if (!entryExists(m, e)) return { name: 'Missing', tag: e.kind === 'group' ? 'group' : 'sheet', gone: true };
  if (e.kind === 'group') return { name: m.sheetGroups[e.groupId].name, tag: 'group, linked', gone: false };
  const sh = m.sheets[e.sheetId];
  return { name: `${sheetNumberOf(m, sh)} ${sh.name}`.trim(), tag: 'sheet', gone: false };
};

const sameEntry = (a: IssueEntry, b: IssueEntry): boolean =>
  a.kind === b.kind && (a.kind === 'group' ? a.groupId === (b as typeof a).groupId : a.sheetId === (b as { sheetId: Id }).sheetId);

/**
 * A field whose value runs long (the file name template): its label sits
 * above it, so the input takes the column's whole width.
 */
export const WIDE_FIELD_STYLE = { gridTemplateColumns: 'minmax(0, 1fr)', gap: 2 } as const;

/** The middle column: one document's fields. */
const DocumentFields = ({ m, set, doc }: { m: SceneModel; set: IssueSet; doc: IssueDocument }) => {
  const update = (patch: Partial<Omit<IssueDocument, 'id'>>) => {
    st().ensureHostActive();
    st().updateIssueDocument(set.id, doc.id, patch);
  };
  const groups = Object.values(m.sheetGroups).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const sheets = sheetsInBookOrder(m);
  const addable = [
    ...groups.map((g) => ({ key: `g:${g.id}`, label: `${g.name} (group)`, entry: { kind: 'group', groupId: g.id } as IssueEntry })),
    ...sheets.map((sh) => ({
      key: `s:${sh.id}`,
      label: `${sheetNumberOf(m, sh)} ${sh.name}`.trim(),
      entry: { kind: 'sheet', sheetId: sh.id } as IssueEntry,
    })),
  ].filter((o) => !doc.entries.some((e) => sameEntry(e, o.entry)));
  return (
    <div className="is-card">
      <div className="is-h">Document</div>
      <label className="is-field">
        <span>Name</span>
        <CommitInput ariaLabel="Document name" value={doc.name} onCommit={(v) => v.trim() && update({ name: v })} />
      </label>
      <div className="is-field" style={{ alignItems: 'start' }}>
        <span style={{ paddingTop: 4 }}>Lists</span>
        <div>
          {doc.entries.map((e, i) => {
            const l = entryLabel(m, e);
            return (
              <div key={`${e.kind}:${i}`} className="is-row">
                <span className={`is-name${l.gone ? ' is-bad' : ''}`}>{l.name}</span>
                <span className="is-tag">{l.tag}</span>
                <button
                  type="button"
                  className="is-x"
                  title="Remove from the document"
                  aria-label={`Remove ${l.name}`}
                  onClick={() => update({ entries: doc.entries.filter((_, j) => j !== i) })}
                >
                  ×
                </button>
              </div>
            );
          })}
          {!doc.entries.length && <div className="is-empty">Nothing listed</div>}
          {addable.length > 0 && (
            <div className="is-add">
              <select
                aria-label="Add a sheet group or sheet"
                value=""
                onChange={(e) => {
                  const o = addable.find((x) => x.key === e.target.value);
                  if (o) update({ entries: [...doc.entries, o.entry] });
                }}
              >
                <option value="">Add sheet group or sheet…</option>
                {addable.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>
      <label className="is-field" style={WIDE_FIELD_STYLE}>
        <span>File name</span>
        <CommitInput
          ariaLabel="File name template"
          value={doc.fileNameTemplate}
          onCommit={(v) => update({ fileNameTemplate: v })}
          titled
        />
      </label>
      <div className="is-field" style={WIDE_FIELD_STYLE}>
        <select
          aria-label="Insert a field into the file name"
          value=""
          onChange={(e) => e.target.value && update({ fileNameTemplate: `${doc.fileNameTemplate}{{${e.target.value}}}` })}
        >
          <option value="">Insert field…</option>
          {FILE_NAME_TOKENS.map((t) => (
            <option key={t.token} value={t.token}>
              {t.token}
              {t.perSheet ? ' (per sheet)' : ''}
            </option>
          ))}
        </select>
      </div>
      <label className="is-field">
        <span>Split</span>
        <select
          aria-label="Split"
          value={doc.format === 'svg' ? 'per-sheet' : doc.split}
          disabled={doc.format === 'svg'}
          onChange={(e) => update({ split: e.target.value as IssueDocument['split'] })}
        >
          <option value="one-file">One file</option>
          <option value="per-group">One file per sheet group</option>
          <option value="per-sheet">One file per sheet</option>
        </select>
      </label>
      <label className="is-field">
        <span>Format</span>
        <select aria-label="Format" value={doc.format} onChange={(e) => update({ format: e.target.value as IssueDocument['format'] })}>
          <option value="pdf">PDF</option>
          <option value="svg">SVG</option>
        </select>
      </label>
    </div>
  );
};

export const IssueSetEditor = ({ setId }: { setId: Id }) => {
  const m = useStore(hostModel);
  const issues = useStore((s) => s.issues);
  const ledger = useStore((s) => s.issueLedger);
  const focus = useStore((s) => s.issueDocFocus);
  const spaces = useStore((s) => s.spaces);
  const inactive = useStore((s) => s.inactiveSpaceData);
  const set = m.issueSets[setId];
  const [selDoc, setSelDoc] = useState<Id | null>(null);

  // A document row in the Navigator opens the set at that document.
  useEffect(() => {
    if (focus && focus.setId === setId) {
      setSelDoc(focus.docId);
      st().focusIssueDocument(setId, null);
    }
  }, [focus, setId]);

  const masters = useMemo(
    () => st().mastersForRender(),
    // The templates are read live; these are what they come from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [m, spaces, inactive],
  );
  const preview = useMemo(() => {
    if (!set) return null;
    const ids = issueSetSheetIds(m, set);
    const input = {
      purpose: set.purposeDefault ?? ISSUE_PURPOSES[0],
      date: todayIso(),
      revision: suggestedRevision(ids, issues, m.docSettings.revisionScheme),
      revised: new Set(ids),
      current: currentRevisions(m, issues),
    };
    return { files: planIssueFiles(m, set, input, masters), revision: input.revision, count: ids.length };
  }, [m, set, issues, masters]);

  if (!set || !preview) return <div className="is-tile"><div className="is-empty">This issue set no longer exists.</div></div>;
  const doc = set.documents.find((d) => d.id === selDoc) ?? set.documents[0];

  return (
    <div className="is-tile">
      <div className="is-grid">
        <div className="is-card">
          <div className="is-h">
            Documents<span className="grow" />
            <button
              type="button"
              className="dn-btn xs"
              title="Add a document"
              onClick={() => {
                st().ensureHostActive();
                const id = st().addIssueDocument(set.id, `Document ${set.documents.length + 1}`);
                if (id) setSelDoc(id);
              }}
            >
              + Document
            </button>
          </div>
          {set.documents.map((d, i) => (
            <div
              key={d.id}
              className={`is-row click${d.id === doc.id ? ' sel' : ''}`}
              onClick={() => setSelDoc(d.id)}
            >
              <span className="is-no is-idx">{i + 1}</span>
              <span className="is-name" title={d.name}>
                {d.name}
              </span>
              <span className="is-tag">{d.format.toUpperCase()}</span>
              <button
                type="button"
                className="is-x"
                title="Move up"
                aria-label={`Move ${d.name} up`}
                disabled={i === 0}
                onClick={(e) => {
                  e.stopPropagation();
                  st().moveIssueDocument(set.id, d.id, i - 1);
                }}
              >
                ↑
              </button>
              <button
                type="button"
                className="is-x"
                title="Remove the document"
                aria-label={`Remove ${d.name}`}
                disabled={set.documents.length <= 1}
                onClick={(e) => {
                  e.stopPropagation();
                  st().removeIssueDocument(set.id, d.id);
                }}
              >
                ×
              </button>
            </div>
          ))}
          <div className="is-h" style={{ marginTop: 10 }}>
            Issue set
          </div>
          <label className="is-field">
            <span>Name</span>
            <CommitInput ariaLabel="Issue set name" value={set.name} onCommit={(v) => v.trim() && st().updateIssueSet(set.id, { name: v })} />
          </label>
          <label className="is-field">
            <span>Purpose</span>
            <CommitInput
              ariaLabel="Default purpose"
              list="issue-purposes"
              placeholder={ISSUE_PURPOSES[0]}
              value={set.purposeDefault ?? ''}
              onCommit={(v) => st().updateIssueSet(set.id, { purposeDefault: v || null })}
            />
          </label>
          <datalist id="issue-purposes">
            {ISSUE_PURPOSES.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </div>

        <DocumentFields m={m} set={set} doc={doc} />

        <div className="is-card">
          <div className="is-h">
            Files<span className="grow" />
            <span className="is-muted" style={{ textTransform: 'none', letterSpacing: 0 }}>
              Rev {preview.revision}, {preview.count} sheet{preview.count === 1 ? '' : 's'}
            </span>
          </div>
          {preview.files.map((f) => {
            const over = f.name.length > MAX_FILE_NAME;
            const bad = over || f.unresolved.length > 0;
            const dup = preview.files.filter((g) => g.name.toLowerCase() === f.name.toLowerCase()).length > 1;
            return (
              <div key={`${f.documentId}:${f.part}`} className="is-row" title={f.unresolved.length ? `No value: ${f.unresolved.join(', ')}` : undefined}>
                <span className={`is-fn${bad || dup ? ' is-bad' : ''}`}>{f.name}</span>
                <span className={`is-len${over ? ' is-bad' : ' is-muted'}`}>
                  {f.name.length} / {MAX_FILE_NAME}
                </span>
              </div>
            );
          })}
          {!preview.files.length && <div className="is-empty">No sheets listed</div>}
          <div style={{ marginTop: 10 }}>
            <button
              type="button"
              className="dn-btn primary"
              disabled={!preview.files.length || ledger !== 'ready'}
              title={ledger === 'unavailable' ? LEDGER_UNAVAILABLE : undefined}
              onClick={() => st().openPublish(set.id)}
            >
              Publish…
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
