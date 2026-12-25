/**
 * Help → About This Build… — shows exactly which commit the running bundle was
 * built from, when, and the commits leading up to it. The bundle IS the deploy,
 * so after a hard reload this answers "did my push land or am I on the stale
 * build?" directly: compare the hash to what was pushed, or just read the age
 * line. Opened by the `help.about` command via a window event (same pure-command
 * pattern as the shortcuts sheet) and closed with Escape / click-away.
 */
import { useEffect, useState } from 'react';

export const ABOUT_EVENT = 'cadd:open-about';

/** "2 min ago" / "3 h ago" / "5 d ago" for the build timestamp. */
const age = (iso: string): string => {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 90) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
};

const fmtLocal = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

export const AboutSheet = () => {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(ABOUT_EVENT, onOpen);
    return () => window.removeEventListener(ABOUT_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    // Capture phase, and the Esc is used up: it closes this dialog only, never
    // also a focused sheet tile or a tool listening further down.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  if (!open) return null;
  const info = __BUILD_INFO__;
  const source = import.meta.env.VITE_OWNPLAN_SOURCE_URL;
  const dev = info.mode !== 'production';
  const recent = info.recent
    .map((line) => {
      const [sha, at, ...subject] = line.split('|');
      return { sha, at, subject: subject.join('|') };
    })
    .filter((c) => c.sha);

  return (
    <div className="cmd-palette-backdrop" onPointerDown={() => setOpen(false)}>
      <div className="shortcuts-sheet about-sheet" onPointerDown={(e) => e.stopPropagation()}>
        <div className="shortcuts-head">About this build</div>
        <div className="about-section">
          <div className="shortcuts-group-title">Running build</div>
          <div className="about-row">
            <span className="about-key">Version</span>
            <span className="about-val">{info.version}</span>
          </div>
          <div className="about-row">
            <span className="about-key">Commit</span>
            <span className="about-val">
              <kbd className="shortcuts-kbd">{info.sha}</kbd>
              {info.subject && <span className="about-subject-inline"> {info.subject}</span>}
            </span>
          </div>
          <div className="about-row">
            <span className="about-key">Built</span>
            <span className="about-val">
              {fmtLocal(info.buildTime)}
              {age(info.buildTime) && <strong> · {age(info.buildTime)}</strong>}
            </span>
          </div>
          <div className="about-row">
            <span className="about-key">Branch</span>
            <span className="about-val">
              {info.branch} · {dev ? `${info.mode} (dev server)` : 'production'}
            </span>
          </div>
          <div className="about-row">
            <span className="about-key">Licence</span>
            <span className="about-val">
              <a href="/ownplan-licence.txt" target="_blank" rel="noopener noreferrer">Ownplan source-available terms</a>
              {' · '}
              <a href="/third-party-notices.txt" target="_blank" rel="noopener noreferrer">Third-party notices</a>
              {source?.startsWith('https://') && (
                <> · <a href={source} target="_blank" rel="noopener noreferrer">Source for this build</a></>
              )}
            </span>
          </div>
        </div>
        {recent.length > 0 && (
          <div className="about-section">
            <div className="shortcuts-group-title">Commits in this build</div>
            {recent.map((c) => (
              <div className="about-commit" key={c.sha}>
                <kbd className="shortcuts-kbd">{c.sha}</kbd>
                <span className="about-subject" title={c.subject}>
                  {c.subject}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
