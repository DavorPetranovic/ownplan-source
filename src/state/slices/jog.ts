/**
 * Jog-connector linking slice (P0-T4). Follow-up to a push-pull whose jog
 * connector bridged two faces sharing no offset link: the user steps through
 * each pending `JogConnector`, optionally assigning a parameter to give the
 * return wall a real thickness.
 */
import { makeId } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type JogSlice = Pick<AppState, 'jog' | 'linkJogParameter' | 'skipJog' | 'cancelJog'>;

export const createJogSlice: StoreSlice<JogSlice> = (set, get, commit) => ({
  jog: null,

  linkJogParameter: (parameterId) => {
    const { jog } = get();
    if (!jog) return;
    const item = jog.items[jog.index];
    if (item && parameterId) {
      commit((m) => {
        const id = makeId('link');
        m.links[id] = {
          id,
          type: 'parallelOffset',
          referenceEdgeId: item.outerConnectorId,
          dependentEdgeId: item.innerConnectorId,
          side: item.side,
          distanceParameterId: parameterId,
        };
        return m;
      });
    }
    const next = jog.index + 1;
    set({ jog: next < jog.items.length ? { ...jog, index: next } : null });
  },

  skipJog: () => {
    const { jog } = get();
    if (!jog) return;
    const next = jog.index + 1;
    set({ jog: next < jog.items.length ? { ...jog, index: next } : null });
  },

  cancelJog: () => set({ jog: null }),
});
