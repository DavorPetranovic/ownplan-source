/** File > Publish as Public Demo: whether visitors may take the model with them, then publish. */
import { useState } from 'react';
import { publishDemo, usePublishDemo } from '@state/publishDemo';

const close = (): void => usePublishDemo.setState({ open: false });

const Dialog = () => {
  const [lookOnly, setLookOnly] = useState(true);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const publish = async (): Promise<void> => {
    setBusy(true);
    setSaid(null);
    try {
      setSaid(`Published (v${await publishDemo(lookOnly)}).`);
      setDone(true);
    } catch (err) {
      setSaid(`Publishing failed: ${(err as Error).message}`);
    }
    setBusy(false);
  };
  return (
    <div className="cmd-palette-backdrop" onPointerDown={busy ? undefined : close}>
      <div className="shortcuts-sheet save-conflict" role="dialog" aria-label="Publish as public demo" onPointerDown={(e) => e.stopPropagation()}>
        <div className="shortcuts-head">Publish as public demo</div>
        <div className="save-conflict-text">Every visitor will open this model in place of the present demo.</div>
        {!done && (
          <label className="publish-demo-look">
            <input type="checkbox" checked={lookOnly} disabled={busy} onChange={(e) => setLookOnly(e.target.checked)} />
            Look only: visitors cannot save, export or copy it
          </label>
        )}
        {said && (
          <div className="save-conflict-text" role="status">
            {said}
          </div>
        )}
        <div className="save-conflict-actions">
          {!done && (
            <button className="tool-btn" disabled={busy} onClick={() => void publish()}>
              {busy ? 'Publishing…' : 'Publish'}
            </button>
          )}
          <button className="tool-btn" disabled={busy} onClick={close}>
            {done ? 'Close' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const PublishDemoDialog = () => (usePublishDemo((s) => s.open) ? <Dialog /> : null);
