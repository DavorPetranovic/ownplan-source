/**
 * First-open overlay with two audiences behind two tabs:
 *   - "Welcome" — marketing-oriented intro for brand-new visitors (no
 *     localStorage marker yet). The live demo scene loads underneath it, so
 *     the pitch sits on top of the product itself.
 *   - "What's New" — curated changelog for returning users, shown on boot
 *     only when entries are newer than their last-seen marker (quiet
 *     otherwise — see src/ui/whatsnew.ts for the marker contract).
 *   - "Timeline": history and roadmap on a zoomable axis (TimelinePanel.tsx).
 * Reopened any time via Help ▸ What's New… (`help.whatsnew` command → window
 * event, the same pure-command pattern as the About / Shortcuts sheets).
 * Every dismissal — button, Escape, click-away — advances the marker.
 */
import { useEffect, useState } from 'react';
import { WHATS_NEW, entriesSince, loadLastSeen, newestDate, saveLastSeen } from './whatsnew';
import { nothingDrawn, useOpening } from '@state/opening';
import { useStore } from '@state/store';
import { Loading, useLoading, useToTheEnd } from './Loading';
import { useNoDemo } from './DemoUnread';
import { TimelinePanel } from './TimelinePanel';

export const WHATSNEW_EVENT = 'cadd:open-whatsnew';

type Tab = 'welcome' | 'news' | 'timeline';

const fmtDate = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

/** What lies under this window, and so what closing it leads to. */
const NEXT = {
  demo: { says: 'Close this window to look around the demo.', does: 'See the demo' },
  empty: { says: 'Close this window and start drawing on the empty project, or open another one from Projects.', does: 'Start drawing' },
  project: { says: 'Close this window to go on with your project.', does: 'Close' },
} as const;

const useNext = (): keyof typeof NEXT => {
  const opening = useOpening((s) => s.what);
  const demo = useStore((s) => s.currentProject?.kind === 'demo');
  const bare = useStore((s) => nothingDrawn(s.model));
  // On its way: the demo for a visitor, who is the one this window greets.
  if (opening) return opening === 'project' ? 'project' : 'demo';
  return bare ? 'empty' : demo ? 'demo' : 'project';
};

/** The marketing panel: what Ownplan is, in short user-facing points. */
const WelcomePanel = ({ next }: { next: keyof typeof NEXT }) => (
  <div className="welcome-body">
    <div className="welcome-tag">
      Parametric architectural CAD that runs entirely in your browser — draft in 2D, model in 3D,
      lay it out on paper.
    </div>
    <div className="welcome-point">
      <div className="welcome-point-title">Free for personal use and small and medium-sized businesses*</div>
      * Businesses and organisations qualify if their whole group has fewer than 100 staff and less than USD 10 million in gross revenue over the past 12 months.{' '}
      <a href="https://github.com/DavorPetranovic/ownplan-source/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">Licence terms</a>
    </div>
    <div className="welcome-point">
      <div className="welcome-point-title">A live plan and a live model</div>
      Draw on the 2D plan and the 3D model builds itself alongside — one building, two synced
      views, no export step between them.
    </div>
    <div className="welcome-point">
      <div className="welcome-point-title">Parametric from the ground up</div>
      Variables, formulas and geometric links drive your dimensions. Change one number and the
      geometry follows.
    </div>
    <div className="welcome-point">
      <div className="welcome-point-title">Your own object library</div>
      Design a parametric object once — a window, a truss, a table — and place it many times,
      each copy with its own settings.
    </div>
    <div className="welcome-point">
      <div className="welcome-point-title">Real sites, real paper</div>
      Build 3D terrain from a surveyor's DXF, import 3D models (GLB, OBJ, STL…), and place
      cropped, numbered drawings on titleblock layout sheets.
    </div>
    <div className="welcome-point">
      <div className="welcome-point-title">Nothing to install</div>
      It runs in your browser. {NEXT[next].says}
    </div>
    <div className="welcome-note">
      Ownplan is an early, fast-moving prototype — expect rough edges and daily changes.
    </div>
  </div>
);

const NewsPanel = ({ fresh }: { fresh: ReadonlySet<string> }) => (
  <div className="welcome-body">
    {WHATS_NEW.map((e) => (
      <div className="news-entry" key={`${e.date}:${e.title}`}>
        <div className="news-head">
          <span className="news-title">{e.title}</span>
          {fresh.has(`${e.date}:${e.title}`) && <span className="news-new-badge">new</span>}
          <span className="news-date">{fmtDate(e.date)}</span>
        </div>
        <div className="news-body">{e.body}</div>
      </div>
    ))}
  </div>
);

/** This window lies over what is being loaded, so it says so too. Read out from there. */
const Underneath = () => {
  const loading = useToTheEnd(useLoading());
  return loading ? (
    <div className="welcome-loading" aria-hidden>
      <Loading {...loading} />
    </div>
  ) : null;
};

export const WelcomeOverlay = () => {
  const noDemo = useNoDemo();
  const next = useNext();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('news');
  // Entry keys that are newer than the boot-time marker — badged in the list
  // (stable for the whole session even after dismissal advances the marker).
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());

  // Boot decision: marker absent → new visitor → marketing tab; marker present
  // and newer entries exist → returning user → what's-new tab; otherwise quiet.
  useEffect(() => {
    const lastSeen = loadLastSeen();
    const freshEntries = entriesSince(WHATS_NEW, lastSeen);
    setFresh(new Set(freshEntries.map((e) => `${e.date}:${e.title}`)));
    // A link into an example project's sheet opens on that sheet, not behind this window.
    if (new URLSearchParams(window.location.search).has('project')) return;
    if (lastSeen === null) {
      setTab('welcome');
      setOpen(true);
    } else if (freshEntries.length > 0) {
      setTab('news');
      setOpen(true);
    }
  }, []);

  // Help ▸ What's New… reopens it on demand (full list, marketing tab a click away).
  useEffect(() => {
    const onOpen = () => {
      setTab('news');
      setOpen(true);
    };
    window.addEventListener(WHATSNEW_EVENT, onOpen);
    return () => window.removeEventListener(WHATSNEW_EVENT, onOpen);
  }, []);

  // Any dismissal counts as "seen": the popup must not reappear until the next
  // shipped entry, no matter how it was closed.
  const dismiss = () => {
    saveLastSeen(newestDate(WHATS_NEW));
    setOpen(false);
  };

  useEffect(() => {
    if (!open || noDemo) return;
    // Capture phase, and the Esc is used up: it closes this popup only, never
    // also a focused sheet tile or a tool listening further down.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, noDemo]);

  // Nothing to welcome to while the demo is not there.
  if (!open || noDemo) return null;

  return (
    <div className="cmd-palette-backdrop" onPointerDown={dismiss}>
      <div
        className={`shortcuts-sheet welcome-sheet${tab === 'timeline' ? ' wide' : ''}`}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="welcome-head">
          <div className="shortcuts-head welcome-title">Ownplan</div>
          <div className="welcome-tabs">
            <button
              type="button"
              className={`welcome-tab${tab === 'welcome' ? ' active' : ''}`}
              onClick={() => setTab('welcome')}
            >
              Welcome
            </button>
            <button
              type="button"
              className={`welcome-tab${tab === 'news' ? ' active' : ''}`}
              onClick={() => setTab('news')}
            >
              What's New
            </button>
            <button
              type="button"
              className={`welcome-tab${tab === 'timeline' ? ' active' : ''}`}
              onClick={() => setTab('timeline')}
            >
              Timeline
            </button>
          </div>
        </div>
        <div className="welcome-scroll">
          {tab === 'welcome' && <WelcomePanel next={next} />}
          {tab === 'news' && <NewsPanel fresh={fresh} />}
          {tab === 'timeline' && <TimelinePanel />}
        </div>
        {/* Does not scroll: a small window shows the way on as well. */}
        <div className="welcome-foot">
          <Underneath />
          {tab === 'welcome' && (
            <button type="button" className="welcome-cta" onClick={dismiss}>
              {NEXT[next].does}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
