/**
 * Account and project state (gates the online Save — see worker/index.ts).
 * Anyone can load and edit the shared scene client-side regardless of this;
 * only a logged-in Save request is accepted server-side. This slice mirrors
 * what the server told us (via `/api/auth/me`, fetched once on startup in
 * App.tsx), an invite link's token read from the URL, the project on the
 * canvas (state/projects.ts), and the Account window's and Projects page's
 * open/closed flags — no model data, no `commit`.
 */
import type { AppState } from '../store';
import { canTakeOut } from '../lookOnly';
import type { StoreSlice } from './types';

type AuthSlice = Pick<
  AppState,
  | 'loggedIn'
  | 'username'
  | 'role'
  | 'canRequests'
  | 'openRegistration'
  | 'needsSetup'
  | 'inviteToken'
  | 'setAuth'
  | 'showLoginWindow'
  | 'toggleLoginWindow'
  | 'accountServer'
  | 'currentProject'
  | 'setCurrentProject'
  | 'showProjects'
  | 'toggleProjects'
>;

export const createAuthSlice: StoreSlice<AuthSlice> = (set, _get, _commit) => ({
  loggedIn: false,
  username: null,
  role: null,
  canRequests: false,
  openRegistration: false,
  needsSetup: false,
  inviteToken: null,
  showLoginWindow: false,
  accountServer: false,
  currentProject: null,
  showProjects: false,

  // Signing out (or in as someone else) clears the role and the Requests grant unless the patch names them.
  // Whether anyone may register is what the server last said; a patch without it keeps it.
  setAuth: ({ requests, registration, ...patch }) =>
    set((s) => ({
      ...patch,
      role: patch.loggedIn ? (patch.role ?? null) : null,
      canRequests: patch.loggedIn && requests === true,
      openRegistration: registration ?? s.openRegistration,
    })),
  toggleLoginWindow: () => set((s) => ({ showLoginWindow: !s.showLoginWindow })),
  // What was copied in a look-only demo stays there.
  setCurrentProject: (p) => set((s) => ({ currentProject: p, ...(canTakeOut(s) ? {} : { clipboard: null }) })),
  toggleProjects: (open) => set((s) => ({ showProjects: open ?? !s.showProjects })),
});
