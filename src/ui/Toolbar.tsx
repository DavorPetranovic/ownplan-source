/**
 * Standard toolbar: the thin row under the menu bar carrying the brand plus the
 * file-level actions (Undo / Redo, Log in, Save, Load, Reset). The drawing and
 * modelling tools live in the vertical {@link Toolbox} at the left edge of the
 * work area; element actions live in the contextual palette opened by clicking
 * an element.
 *
 * Undo / Redo / Reset render from the **command registry** (PU-T1) via
 * `CommandButton`, so each is one command shared with the menu bar + command
 * palette. Save / Load stay bespoke here (they need component-local state +
 * dev-server IO + a hidden file input). Save/load use the core's JSON
 * (de)serialisation.
 *
 * Save (dev): POSTs the model to the Vite dev server's `/api/save`, which writes
 * an incrementing `dev-saves/save-NNNN.json` in the repo (see vite.config.ts).
 * The newest save is auto-loaded on startup (App.tsx). Stopgap for local dev.
 */

import { useEffect, useRef, useState } from 'react';
import { useStore, type AppState } from '@state/store';
import { reloadLatestSave, saveAsNewProject, saveProject, type SaveConflict, type SaveResult } from '@state/saveProject';
import { canTakeOut, LOOK_ONLY_REASON } from '@state/lookOnly';
import { openFile } from '@state/projects';
import { CommandButton } from '@ui/commands';
import { SaveConflictDialog } from './SaveConflictDialog';

type ProjectSlots = Pick<AppState, 'spaceOrder' | 'inactiveSpaceData'>;

/**
 * True when the store moved to another project: every file load (Load here,
 * sign-in, startup) replaces the item list and the parked models together.
 * A save status names the previous project's version then, so the toolbar
 * drops it.
 */
export const projectReplaced = (next: ProjectSlots, prev: ProjectSlots): boolean =>
  next.spaceOrder !== prev.spaceOrder && next.inactiveSpaceData !== prev.inactiveSpaceData;

export const Toolbar = () => {
  const fileInput = useRef<HTMLInputElement>(null);
  const [saveStatus, setSaveStatus] = useState('');
  // Any file load (Load here, sign-in, startup) clears the save status.
  useEffect(() => useStore.subscribe((next, prev) => {
    if (projectReplaced(next, prev)) setSaveStatus('');
  }), []);
  const loggedIn = useStore((s) => s.loggedIn);
  const username = useStore((s) => s.username);
  const toggleLoginWindow = useStore((s) => s.toggleLoginWindow);
  const currentProject = useStore((s) => s.currentProject);
  const toggleProjects = useStore((s) => s.toggleProjects);
  const accountServer = useStore((s) => s.accountServer);
  const takeOut = useStore(canTakeOut);
  const saveTitle = !takeOut
    ? LOOK_ONLY_REASON
    : !loggedIn && accountServer
    ? 'Save (log in first)'
    : loggedIn && currentProject?.kind === 'demo'
      ? 'Save as a new project'
      : 'Save';
  // A save refused because a newer one landed since this tab opened (G36).
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  const [resolving, setResolving] = useState(false);

  /** Show a save's outcome; a stale-base refusal opens the conflict prompt. */
  const report = (r: SaveResult & { projectName?: string }) => {
    if (r.ok) {
      setSaveStatus(`Saved v${r.version}`);
      return;
    }
    if (r.conflict) {
      setSaveStatus('Not saved');
      setConflict(r.conflict);
      return;
    }
    setSaveStatus('Save failed');
    alert(`Failed to save project: ${r.error}`);
  };

  const reloadNewest = async () => {
    setResolving(true);
    try {
      await reloadLatestSave();
      setConflict(null);
      setSaveStatus('');
    } catch (err) {
      alert(`Failed to reload: ${(err as Error).message}`);
    } finally {
      setResolving(false);
    }
  };

  const saveCopy = async () => {
    const p = useStore.getState().currentProject;
    let r: SaveResult;
    if (p?.kind === 'project') {
      const name = window.prompt('Save this tab as a new project. Name:', `${p.name} (copy)`)?.trim();
      if (!name) return;
      setResolving(true);
      r = await saveAsNewProject(name);
    } else {
      // Dev: every save is its own numbered file, so a copy is a save without the check.
      setResolving(true);
      r = await saveProject({ unchecked: true });
    }
    setResolving(false);
    setConflict(null);
    report(r);
  };

  // Dev: persists to the repo via the dev server's /api/save (vite.config.ts).
  // Live: persists to the signed-in user's private project (worker/index.ts,
  // K-45 B; visitors keep the shared demo); a 401 here means "not logged in",
  // so open the login window instead of just failing.
  // One save path with the issue publisher (state/saveProject.ts, A12).
  const handleSave = async () => {
    // Signed in on the demo: Save makes it a project of your own (2026-11-08).
    if (loggedIn && currentProject?.kind === 'demo') {
      const name = window.prompt('Save the demo as a new project. Name:', 'My project')?.trim();
      if (!name) return;
      setSaveStatus('Saving…');
      report(await saveAsNewProject(name));
      return;
    }
    setSaveStatus('Saving…');
    const r = await saveProject();
    if (!r.ok && r.status === 401) {
      setSaveStatus('');
      toggleLoginWindow();
      return;
    }
    // Live + signed in: the save goes to the open project (private); File ▸ Publish as Public Demo shares it.
    report(r);
  };

  const handleLoad = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        openFile(String(reader.result));
        // One's own file took the look-only demo's place: it saves as any other.
        if (!canTakeOut(useStore.getState())) useStore.getState().setCurrentProject({ kind: 'demo' });
      } catch (err) {
        alert(`Failed to load project: ${(err as Error).message}`);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="toolbar">
      <div className="toolbar-group">
        <span className="brand">Ownplan</span>
        {currentProject && (
          <button
            className="tool-btn toolbar-project"
            onClick={() => toggleProjects(true)}
            title="Projects: open the demo or another project"
          >
            {currentProject.kind === 'demo' ? 'Demo' : currentProject.name} ▾
          </button>
        )}
      </div>
      <div className="toolbar-group">
        <CommandButton commandId="edit.undo" />
        <CommandButton commandId="edit.redo" />
      </div>
      <div className="toolbar-group right">
        {saveStatus && <span className="toolbar-status">{saveStatus}</span>}
        <button
          className="tool-btn"
          onClick={toggleLoginWindow}
          title={loggedIn ? `Logged in as ${username}` : 'Log in to save online'}
        >
          {loggedIn ? username : 'Log in'}
        </button>
        <button className="tool-btn" onClick={handleSave} disabled={!takeOut} title={saveTitle}>Save</button>
        <button className="tool-btn" onClick={() => fileInput.current?.click()}>Load</button>
        <CommandButton commandId="file.reset" />
        <input
          ref={fileInput}
          type="file"
          accept="application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleLoad(file);
            e.target.value = '';
          }}
        />
      </div>
      {conflict && (
        <SaveConflictDialog
          conflict={conflict}
          busy={resolving}
          onReload={() => void reloadNewest()}
          onCopy={() => void saveCopy()}
          onCancel={() => setConflict(null)}
        />
      )}
    </div>
  );
};
