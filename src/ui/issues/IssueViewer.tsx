/**
 * The Issue viewer (S9; UI-92, DM-68), shown in a tile of kind `issue`: one
 * Issue exactly as issued. The record (revision, purpose, date, the sheets
 * with the revision each took, the files to download again) sits on the
 * left; the selected sheet draws on the right from the frozen snapshot, the
 * SVG rendered at publish, so a later model edit never changes it. The build
 * and save the issue came from are technical metadata, collapsed.
 *
 * Records are never edited here; a correction is a new issue.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Id, IssueSnapshot } from '@core/index';
import { useStore } from '@state/store';
import { downloadFile, fetchIssueBlob, sizeLabel } from '@state/issuePublish';
import { issueStamp } from '@ui/navigator/navModel';
import { SignOffCard } from '@ui/review/SignOffCard';
import './issues.css';

/**
 * When an issue was published, as the History rows show it: the local date
 * (YYYY-MM-DD) and HH:MM, so the record reads the same in every locale.
 */
export const publishedStamp = (publishedAt: string): string => {
  const t = new Date(publishedAt);
  if (Number.isNaN(t.getTime())) return publishedAt;
  const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  return issueStamp(day, publishedAt) ?? day;
};

/** Snapshots already fetched, by blob id (they never change). */
const snapshotCache = new Map<string, IssueSnapshot>();

export const IssueViewer = ({ issueId }: { issueId: Id }) => {
  const issue = useStore((s) => s.issues.find((i) => i.id === issueId) ?? null);
  const ledger = useStore((s) => s.issueLedger);
  const [snap, setSnap] = useState<IssueSnapshot | null>(issue ? snapshotCache.get(issue.snapshot.blobId) ?? null : null);
  const [failed, setFailed] = useState(false);
  const [sel, setSel] = useState<Id | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!issue) return;
    const cached = snapshotCache.get(issue.snapshot.blobId);
    if (cached) {
      setSnap(cached);
      return;
    }
    let live = true;
    setFailed(false);
    void fetchIssueBlob(issue.snapshot.blobId).then((bytes) => {
      if (!live) return;
      if (!bytes) return setFailed(true);
      try {
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as IssueSnapshot;
        snapshotCache.set(issue.snapshot.blobId, parsed);
        setSnap(parsed);
      } catch {
        setFailed(true);
      }
    });
    return () => {
      live = false;
    };
  }, [issue]);

  const page = snap?.sheets.find((p) => p.sheet.id === sel) ?? snap?.sheets[0] ?? null;
  const url = useMemo(
    () => (page ? URL.createObjectURL(new Blob([page.svg], { type: 'image/svg+xml' })) : null),
    [page],
  );
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);

  if (!issue)
    return (
      <div className="is-tile">
        <div className="is-empty">
          {ledger === 'loading' ? 'Loading the issue…' : ledger === 'unavailable' ? 'The issue record is not available on this server.' : 'This issue is not in the record.'}
        </div>
      </div>
    );

  const download = async (blobId: string, name: string, mime: string) => {
    setBusy(blobId);
    const bytes = await fetchIssueBlob(blobId);
    setBusy(null);
    if (bytes) downloadFile(name, bytes, mime);
    else useStore.getState().setNotice(`${name} could not be fetched.`);
  };

  return (
    <div className="is-tile">
      <div className="iv-grid">
        <div className="iv-side">
          <div className="is-card">
            <div className="iv-head">
              <span className="is-rev">{issue.revision}</span>
              <b className="is-name">{issue.purpose}</b>
              <span className="is-muted">{issue.date}</span>
            </div>
            <div className="is-muted">
              {issue.issueSet.name}, issue {issue.seq}
            </div>
          </div>
          <div className="is-card">
            <div className="is-h">Sheets</div>
            {issue.sheets.map((s) => (
              <div
                key={s.sheetId}
                className={`is-row click${page?.sheet.id === s.sheetId ? ' sel' : ''}`}
                onClick={() => setSel(s.sheetId)}
              >
                <span className="is-no">{s.number}</span>
                <span className="is-name">{s.name}</span>
                <span className={s.revised ? 'is-tag' : 'is-muted'} title={s.revised ? 'Revised in this issue' : 'Unchanged'}>
                  Rev {s.revision}
                </span>
              </div>
            ))}
          </div>
          <div className="is-card">
            <div className="is-h">Files</div>
            {issue.files.map((f) => (
              <div key={f.blobId + f.name} className="is-row">
                <span className="is-fn">{f.name}</span>
                <span className="is-len is-muted">{sizeLabel(f.bytes)}</span>
                <button type="button" className="dn-btn xs" disabled={busy === f.blobId} onClick={() => void download(f.blobId, f.name, f.mime)}>
                  Download
                </button>
              </div>
            ))}
          </div>
          <SignOffCard issue={issue} />
          <details className="is-card iv-tech">
            <summary>Technical</summary>
            <dl>
              <dt>Save</dt>
              <dd>v{issue.saveVersion}</dd>
              <dt>Build</dt>
              <dd>{issue.build.sha}</dd>
              <dt>Published</dt>
              <dd>
                {publishedStamp(issue.publishedAt)}, {issue.publishedBy}
              </dd>
              <dt>Schema</dt>
              <dd>{issue.schema}</dd>
              <dt>Snapshot</dt>
              <dd>
                {issue.snapshot.sha256.slice(0, 12)}, {sizeLabel(issue.snapshot.bytes)}
              </dd>
            </dl>
          </details>
        </div>
        <div className="iv-paper" aria-label="Sheet as issued">
          {url ? (
            <img src={url} alt={page ? `${page.number} ${page.name}, as issued` : ''} />
          ) : (
            <span className="is-muted">{failed ? 'The snapshot could not be read.' : 'Loading the snapshot…'}</span>
          )}
        </div>
      </div>
    </div>
  );
};
