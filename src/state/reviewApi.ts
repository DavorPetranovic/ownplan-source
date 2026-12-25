/**
 * Sign an issue off (G37): read every issued file back from the issue ledger,
 * hash the bytes, build the record and append it to `/api/issues/signoffs`.
 * The bytes signed are the bytes issued; nothing is rendered again.
 */
import type { Issue } from '@core/index';
import { buildSignOff, hashIssuedFiles, type SignOffStatus } from '@core/review/signoff';
import { fetchIssueBlob } from './issuePublish';
import { projectHeaders } from './projects';
import { useStore } from './store';

export interface SignOffForm {
  status: SignOffStatus;
  name: string;
  role: string;
  date: string;
  comment?: string;
}

/** Returns null when recorded, else why not. */
export const signOffIssue = async (issue: Issue, form: SignOffForm): Promise<string | null> => {
  const s = useStore.getState();
  if (!s.loggedIn && s.accountServer) return 'Log in to sign off.';
  const blobs = new Map<string, Uint8Array | null>();
  for (const f of issue.files) if (!blobs.has(f.blobId)) blobs.set(f.blobId, await fetchIssueBlob(f.blobId));
  const hashed = hashIssuedFiles(issue, (id) => blobs.get(id) ?? null);
  if (!hashed.ok) return hashed.error;
  const rec = buildSignOff({
    issue,
    files: hashed.files,
    status: form.status,
    account: s.username ?? 'dev',
    name: form.name,
    role: form.role,
    date: form.date,
    comment: form.comment,
  });
  try {
    const res = await fetch('/api/issues/signoffs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...projectHeaders() },
      body: JSON.stringify(rec),
    });
    if (!res.ok) {
      try {
        return ((await res.json()) as { error?: string }).error ?? `HTTP ${res.status}`;
      } catch {
        return `HTTP ${res.status}`;
      }
    }
  } catch {
    return 'The server did not answer.';
  }
  useStore.getState().addSignOffRecord(rec);
  return null;
};
