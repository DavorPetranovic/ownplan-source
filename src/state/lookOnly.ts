/**
 * The look-only demo in the app: one rule, {@link canTakeOut}. The server says
 * with the demo whether it is look only (worker/demo.ts); then visitors look,
 * walk, select, move things and undo, and nothing of it leaves the tab. The
 * owner, signed in, keeps everything.
 *
 * Commands that carry the model out are marked `takesOut` (ui/commands/registry.ts),
 * every file goes through downloadFile (state/download.ts), and every save
 * through saveProject (state/saveProject.ts); each asks this rule.
 */
import type { AppState } from './store';
import type { CurrentProject } from './projects';
import { LOOK_ONLY_HEADER } from '../../worker/demoHeaders';

export const LOOK_ONLY_REASON = 'This demo is to look at only';

/** Whether a visitor looks at the demo. */
export const isLookedAt = (s: Pick<AppState, 'currentProject' | 'loggedIn' | 'role'>): boolean => s.currentProject?.kind === 'demo' && !canTakeOut(s);

/** Whether the model on the canvas may leave this tab: to a file, a project of one's own, or another program. */
export const canTakeOut = (s: Pick<AppState, 'currentProject' | 'loggedIn' | 'role'>): boolean =>
  !(s.currentProject?.kind === 'demo' && s.currentProject.lookOnly) || (s.loggedIn && s.role === 'owner');

/** The demo a load-latest response carries, as the app's current project. */
export const demoOf = (res: Response | null): CurrentProject =>
  res?.headers.get(LOOK_ONLY_HEADER) === '1' ? { kind: 'demo', lookOnly: true } : { kind: 'demo' };
