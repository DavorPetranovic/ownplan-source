/**
 * Ghosts every solid of the 3D canvas under it while a free form is open for
 * editing in place (see ghostOthers.ts for the readers).
 */
import type { ReactNode } from 'react';
import { useStore } from '@state/store';
import { GhostOthersContext } from './ghostOthers';

export const GhostOthersProvider = ({ children }: { children?: ReactNode }) => {
  const on = useStore((s) => s.freeformEditId !== null);
  return <GhostOthersContext.Provider value={on}>{children}</GhostOthersContext.Provider>;
};
