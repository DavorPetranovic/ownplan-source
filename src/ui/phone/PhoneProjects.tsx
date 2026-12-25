/** The projects of an account on a phone, to open one of them. */
import { useEffect, useState } from 'react';
import { openDemoOrSay } from '@state/demoUnread';
import { listProjects, openProject, type ProjectSummary } from '@state/projects';
import { useStore } from '@state/store';

export const PhoneProjects = () => {
  const open = useStore((s) => s.showProjects && s.accountServer);
  const loggedIn = useStore((s) => s.loggedIn);
  const current = useStore((s) => s.currentProject);
  const toggleProjects = useStore((s) => s.toggleProjects);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open || !loggedIn) return;
    let on = true;
    listProjects().then(
      (all) => on && setProjects(all.filter((p) => !p.archived)),
      (e: Error) => on && setError(e.message),
    );
    return () => void (on = false);
  }, [open, loggedIn]);
  if (!open) return null;
  const close = (): void => {
    setError('');
    toggleProjects(false);
  };
  const pick = async (p: ProjectSummary | null): Promise<void> => {
    close();
    try {
      await (p ? openProject(p) : openDemoOrSay());
    } catch (e) {
      setError((e as Error).message);
      toggleProjects(true);
    }
  };
  return (
    <div className="ph-projects" role="dialog" aria-label="Projects">
      <header className="ph-bar">
        <span className="ph-title">Projects</span>
        <button type="button" className="ph-close" aria-label="Close" onClick={close}>
          ×
        </button>
      </header>
      <div className="ph-list">
        {error && <p className="ph-error">{error}</p>}
        {loggedIn &&
          projects?.map((p) => (
            <button key={p.id} type="button" className="ph-row" aria-current={(current?.kind === 'project' && current.id === p.id) || undefined} onClick={() => void pick(p)}>
              <span className="ph-label">{p.name}</span>
            </button>
          ))}
        <button type="button" className="ph-row" aria-current={current?.kind === 'demo' || undefined} onClick={() => void pick(null)}>
          <span className="ph-label">Demo</span>
        </button>
      </div>
    </div>
  );
};
