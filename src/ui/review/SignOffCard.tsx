/**
 * The issue register's review card (G37): the sign-offs recorded against one
 * Issue (status, name, role, date and the digest of the issued bytes), and
 * the form a reviewer signs with. Signing reads the issued files back from the
 * ledger and hashes them (state/reviewApi.ts); nothing is rendered again.
 */
import { useEffect, useState } from 'react';
import type { Issue } from '@core/index';
import { SIGN_OFF_STATUSES, type SignOffStatus } from '@core/review/signoff';
import { useStore } from '@state/store';
import { signOffIssue } from '@state/reviewApi';
import './review.css';

const STATUS_LABEL: Record<SignOffStatus, string> = { reviewed: 'Reviewed', signed: 'Signed' };

const today = (): string => {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

export const SignOffCard = ({ issue }: { issue: Issue }) => {
  const all = useStore((s) => s.signOffs);
  const ledger = useStore((s) => s.signOffLedger);
  const username = useStore((s) => s.username);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<SignOffStatus>('reviewed');
  const [name, setName] = useState(username ?? '');
  const [role, setRole] = useState('');
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The open project's sign-offs (they sit beside its issue ledger).
  const project = useStore((s) => s.currentProject);
  useEffect(() => {
    void useStore.getState().loadSignOffs();
  }, [project]);

  const mine = all.filter((r) => r.issueId === issue.id);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const why = await signOffIssue(issue, { status, name, role, date });
    setBusy(false);
    if (why) setError(why);
    else setOpen(false);
  };

  return (
    <div className="is-card" data-testid="signoff-card">
      <div className="is-h">
        Review
        <span className="grow" />
        {!open && ledger !== 'unavailable' && (
          <button type="button" className="dn-btn xs" onClick={() => setOpen(true)}>
            Sign off…
          </button>
        )}
      </div>
      {mine.length === 0 && !open && <div className="is-muted">{ledger === 'unavailable' ? 'Sign-offs are not available on this server.' : 'Not reviewed.'}</div>}
      {mine.map((r) => (
        <div key={r.id} className="so-row" title={`Digest ${r.digest}`}>
          <span className={`so-status ${r.status}`}>{STATUS_LABEL[r.status]}</span>
          <span className="is-name">
            {r.signer.name}, {r.signer.role}
          </span>
          <span className="is-muted">{r.date}</span>
          <span className="so-hash">{r.digest.slice(0, 8)}</span>
        </div>
      ))}
      {open && (
        <div>
          <label className="is-field">
            <span>Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as SignOffStatus)}>
              {SIGN_OFF_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="is-field">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="is-field">
            <span>Role</span>
            <input value={role} onChange={(e) => setRole(e.target.value)} />
          </label>
          <label className="is-field">
            <span>Date</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          {error && <div className="so-err">{error}</div>}
          <div className="is-add">
            <span className="grow" style={{ flex: 1 }} />
            <button type="button" className="dn-btn" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="button" className="dn-btn primary" disabled={busy || !name.trim() || !role.trim() || !date} onClick={() => void submit()}>
              {STATUS_LABEL[status]}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
