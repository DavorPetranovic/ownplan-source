// @vitest-environment jsdom
/**
 * The object definition hash of an array-free object must not move when member
 * arrays (v81) arrive: placed objects store it (`Group.source.rev`), and a new
 * hash would re-sync every placed object of every existing project on the first
 * Space switch. The fixture uses fixed ids so the hash is reproducible; the
 * pinned value is the one the code before member arrays computed.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { collectObjectDefinition } from '@state/slices/objectSpace';
import { emptyModel, type RevolveSolid, type SceneModel } from '@core/index';

const square = (m: SceneModel, pid: string, x0: number, y0: number, s: number): void => {
  const pts: [number, number][] = [
    [x0, y0],
    [x0 + s, y0],
    [x0 + s, y0 + s],
    [x0, y0 + s],
  ];
  const edgeIds = pts.map((_, i) => `${pid}-e${i}`);
  pts.forEach((p, i) => {
    m.edges[edgeIds[i]] = { id: edgeIds[i], start: p, end: pts[(i + 1) % 4], profileId: pid };
  });
  m.profiles[pid] = { id: pid, name: pid, type: 'closedProfile', edgeIds };
};

const fixture = (): SceneModel => {
  const m = emptyModel();
  square(m, 'p-box', 0, 0, 100);
  m.extrusions['ex-box'] = { id: 'ex-box', name: 'Box', type: 'extrudeRegion', outerProfileId: 'p-box', holeProfileIds: [], height: 500 };
  square(m, 'p-leg', 200, 0, 20);
  m.revolves['rev-leg'] = { id: 'rev-leg', name: 'Leg', sections: [{ profileId: 'p-leg' }], sweepAngle: Math.PI * 2 } as unknown as RevolveSolid;
  m.variables = {
    'var-h': { id: 'var-h', name: 'H', value: 500, unit: 'mm', bindings: [{ target: 'memberHeight', memberId: 'ex-box' }] },
  };
  return m;
};

describe('object definition hash', () => {
  it('an array-free object hashes as it did before member arrays', () => {
    expect(collectObjectDefinition(fixture(), 'X')!.hash).toBe('43e4f1fc');
  });
});
