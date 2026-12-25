/**
 * The first visit on a phone: what this is, and one button. It leaves the same
 * mark as the welcome window of a computer (ui/WelcomeOverlay.tsx); what is
 * new is told on a computer only.
 */
import { useState } from 'react';
import { useNoDemo } from '../DemoUnread';
import { Loading, useLoading, useToTheEnd } from '../Loading';
import { loadLastSeen, newestDate, saveLastSeen, WHATS_NEW } from '../whatsnew';

export const PhoneWelcome = () => {
  // A link into an example project's sheet opens on that sheet.
  const [open, setOpen] = useState(() => loadLastSeen() === null && !new URLSearchParams(window.location.search).has('project'));
  const loading = useToTheEnd(useLoading());
  const noDemo = useNoDemo();
  if (noDemo || !open) return null;
  return (
    <div className="ph-welcome">
      <div className="ph-card" role="dialog" aria-label="Welcome">
        <h1>Ownplan</h1>
        <p>Architectural drawing in the browser: plans, 3D and sheets from one model.</p>
        <p>Drawing needs a computer.</p>
        <button
          type="button"
          onClick={() => {
            saveLastSeen(newestDate(WHATS_NEW));
            setOpen(false);
          }}
        >
          Look around
        </button>
      </div>
      <div className="ph-under">{loading && <Loading {...loading} />}</div>
    </div>
  );
};
