/**
 * Projects page (File ▸ Projects…, the project name in the toolbar): open the
 * shared demo or one of your own projects, start a new one, rename or archive.
 * Archive hides a project and keeps its saves (Archived ▸ Restore). Opening
 * another project over unsaved changes asks first. Signed out, only the demo
 * is listed. Server side: worker/index.ts /api/projects; client logic:
 * state/projects.ts.
 */
import { useCallback, useEffect, useState } from 'react';
import { useStore } from '@state/store';
import {
  confirmLeave,
  createProject,
  listProjects,
  openDemo,
  openProject,
  updateProject,
  type ProjectSummary,
} from '@state/projects';

const savedLabel = (p: ProjectSummary) =>
  p.savedAt
    ? `Saved ${new Date(p.savedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
    : 'Not saved yet';

/** Ask before replacing unsaved work on the canvas. */
const okToLeave = (what: string) => confirmLeave(`Open ${what}`);

export const ProjectsPage = () => {
  // No account server (dev): no projects to list, the page stays closed.
  const open = useStore((s) => s.showProjects && s.accountServer);
  const toggleProjects = useStore((s) => s.toggleProjects);
  const loggedIn = useStore((s) => s.loggedIn);
  const current = useStore((s) => s.currentProject);

  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [naming, setNaming] = useState<{ id: number | 'new'; value: string } | null>(null);

  const close = useCallback(() => toggleProjects(false), [toggleProjects]);

  const load = useCallback(async () => {
    if (!loggedIn) {
      setProjects(null);
      return;
    }
    try {
      setProjects(await listProjects());
      setError('');
    } catch (err) {
      setProjects(null);
      setError((err as Error).message);
    }
  }, [loggedIn]);

  useEffect(() => {
    if (!open) return;
    setNaming(null);
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    // Escape closes the page; in the name field it only cancels the name (handled there).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || naming || e.target instanceof HTMLInputElement) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, naming, close]);

  if (!open) return null;

  const run = async (fn: () => Promise<unknown>, closeAfter = false) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      if (closeAfter) close();
      else await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openOne = (p: ProjectSummary) => okToLeave(`“${p.name}”`) && run(() => openProject(p), true);
  const openTheDemo = () => okToLeave('the demo') && run(openDemo, true);
  const submitName = () => {
    if (!naming) return;
    const name = naming.value.trim();
    if (!name) return;
    if (naming.id === 'new') {
      if (!okToLeave(`a new project`)) return;
      void run(async () => openProject(await createProject(name)), true);
    } else {
      const id = naming.id;
      void run(async () => {
        const p = await updateProject(id, { name });
        // What is open now: another project may have been opened while the server answered.
        const { currentProject: open, setCurrentProject } = useStore.getState();
        if (open?.kind === 'project' && open.id === id) setCurrentProject({ kind: 'project', id, name: p.name });
        setNaming(null);
      });
    }
  };

  const active = (projects ?? []).filter((p) => !p.archived);
  const archived = (projects ?? []).filter((p) => p.archived);
  const isCurrent = (p: ProjectSummary) => current?.kind === 'project' && current.id === p.id;
  const nameInput = (
    <input
      autoFocus
      className="projects-name-input"
      aria-label="Project name"
      maxLength={80}
      value={naming?.value ?? ''}
      onChange={(e) => setNaming((n) => (n ? { ...n, value: e.target.value } : n))}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') submitName();
        if (e.key === 'Escape') setNaming(null);
      }}
    />
  );

  return (
    <div className="cmd-palette-backdrop" onPointerDown={close}>
      <div className="shortcuts-sheet projects-sheet" role="dialog" aria-label="Projects" onPointerDown={(e) => e.stopPropagation()}>
        <div className="welcome-head">
          <div className="welcome-title">Projects</div>
          <button type="button" className="tool-btn" onClick={close} aria-label="Close">
            ✕
          </button>
        </div>

        <ul className="projects-list">
          <li className={current?.kind === 'demo' ? 'on' : undefined}>
            <span className="projects-name">
              Demo <span className="muted small">shared example</span>
            </span>
            <button type="button" className="tool-btn" disabled={busy} onClick={openTheDemo}>
              Open
            </button>
          </li>
          {active.map((p) => (
            <li key={p.id} className={isCurrent(p) ? 'on' : undefined}>
              {naming?.id === p.id ? (
                <span className="projects-name">{nameInput}</span>
              ) : (
                <span className="projects-name" title={p.name}>
                  {p.name} <span className="muted small">{isCurrent(p) ? 'open' : savedLabel(p)}</span>
                </span>
              )}
              {naming?.id === p.id ? (
                <button type="button" className="tool-btn" disabled={busy} onClick={submitName}>
                  Rename
                </button>
              ) : (
                <span className="projects-actions">
                  <button type="button" className="tool-btn" disabled={busy} onClick={() => setNaming({ id: p.id, value: p.name })}>
                    Rename
                  </button>
                  <button
                    type="button"
                    className="tool-btn"
                    disabled={busy || isCurrent(p)}
                    title={isCurrent(p) ? 'Open another project first' : 'Hide it from this list; its saves are kept'}
                    onClick={() => run(() => updateProject(p.id, { archived: true }))}
                  >
                    Archive
                  </button>
                  <button type="button" className="tool-btn" disabled={busy} onClick={() => openOne(p)}>
                    Open
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>

        {loggedIn && projects && (
          <div className="projects-new">
            {naming?.id === 'new' ? (
              <>
                {nameInput}
                <button type="button" className="tool-btn" disabled={busy || !naming.value.trim()} onClick={submitName}>
                  Create
                </button>
              </>
            ) : (
              <button type="button" className="tool-btn" disabled={busy} onClick={() => setNaming({ id: 'new', value: '' })}>
                New project
              </button>
            )}
          </div>
        )}

        {archived.length > 0 && (
          <details className="projects-archived">
            <summary>Archived ({archived.length})</summary>
            <ul className="projects-list">
              {archived.map((p) => (
                <li key={p.id}>
                  <span className="projects-name muted" title={p.name}>
                    {p.name}
                  </span>
                  <button type="button" className="tool-btn" disabled={busy} onClick={() => run(() => updateProject(p.id, { archived: false }))}>
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}

        {!loggedIn && (
          <p className="muted small">
            <button type="button" className="projects-link" onClick={() => useStore.getState().toggleLoginWindow()}>
              Log in
            </button>{' '}
            to keep your own projects.
          </p>
        )}
        {error && <p className="muted small" style={{ color: '#ff5a5a' }}>{error}</p>}
      </div>
    </div>
  );
};
