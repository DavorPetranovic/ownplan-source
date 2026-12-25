import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createFilledRegion,
  serializeProject,
  deserializeProject,
  serializeModel,
  deserializeModel,
  SCHEMA_VERSION,
  type LoadedProject,
  type Reference,
  type Space,
  type SceneModel,
} from '@core/index';

/** A model holding one DXF reference with a non-default placement + crop. */
const modelWithPlacedReference = (): SceneModel => {
  const m = emptyModel();
  const ref: Reference = {
    id: 'ref_survey',
    name: 'survey.dxf',
    kind: 'dxf',
    fileName: 'survey.dxf',
    size: 1234,
    addedAt: 0,
    placement: { x: 100, y: -50, scale: 2.5, rotation: 90 },
    clip: { outer: [[0, 0], [10, 0], [10, 10]], holes: [[[2, 2], [4, 2], [4, 4]]] },
  };
  m.references[ref.id] = ref;
  return m;
};

const project = (): LoadedProject => {
  const spaces: Record<string, Space> = {
    space_model: { id: 'space_model', name: 'Model', kind: '2d3d' },
    space_ref: { id: 'space_ref', name: 'Reference', kind: '2d' },
  };
  return {
    activeSpaceId: 'space_model',
    spaceOrder: ['space_model', 'space_ref'],
    spaces,
    models: { space_model: emptyModel(), space_ref: modelWithPlacedReference() },
  };
};

describe('project persistence', () => {
  it('round-trips reference placement and crop across all spaces', () => {
    const out = deserializeProject(serializeProject(project()));
    expect(out).not.toBeNull();
    expect(out!.activeSpaceId).toBe('space_model');
    expect(out!.spaceOrder).toEqual(['space_model', 'space_ref']);
    expect(out!.spaces.space_ref.name).toBe('Reference');

    // The reference lives in the *non-active* "Reference" space — exactly the
    // case the dev save used to drop. Its placement + crop must survive.
    const ref = out!.models.space_ref.references.ref_survey;
    expect(ref.placement).toEqual({ x: 100, y: -50, scale: 2.5, rotation: 90 });
    expect(ref.clip).toEqual({ outer: [[0, 0], [10, 0], [10, 10]], holes: [[[2, 2], [4, 2], [4, 4]]] });
  });

  it('reconciles a missing model and a stale spaceOrder entry', () => {
    const p = project();
    delete p.models.space_ref; // a Space with no saved model
    p.spaceOrder = ['space_ref', 'ghost', 'space_model']; // unknown id + reordering
    const out = deserializeProject(serializeProject(p));
    expect(out!.models.space_ref).toBeDefined(); // filled with an empty model
    expect(out!.spaceOrder).toEqual(['space_ref', 'space_model']); // ghost dropped, rest kept
  });

  it('falls back (returns null) for a legacy single-model file', () => {
    const legacy = serializeModel(modelWithPlacedReference());
    expect(deserializeProject(legacy)).toBeNull();
    // …and the legacy model still loads on its own.
    const m = deserializeModel(legacy);
    expect(m.references.ref_survey.placement?.scale).toBe(2.5);
  });

  it('round-trips a filled region (schema v27) and migrates the legacy raw-ring shape', () => {
    const m = emptyModel();
    const id = createFilledRegion(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'Fill 1', {
      fillId: 'fill-solid',
      levelId: 'level-0',
    });
    const back = deserializeModel(serializeModel(m));
    const fr = back.filledRegions[id];
    expect(fr.fillId).toBe('fill-solid');
    expect(back.profiles[fr.outerProfileId].edgeIds).toHaveLength(4); // real outline edges survived
    expect(back.version).toBe(SCHEMA_VERSION); // a load stamps the current schema

    // An early-v27 file stored raw { outer, holes }; the loader mints profiles for it.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const legacy = JSON.parse(serializeModel(emptyModel())) as Record<string, any>;
    legacy.filledRegions = {
      r: { id: 'r', name: 'Legacy', outer: [[0, 0], [10, 0], [10, 10], [0, 10]], holes: [[[3, 3], [6, 3], [6, 6], [3, 6]]] },
    };
    const loaded = deserializeModel(JSON.stringify(legacy));
    expect(loaded.filledRegions.r.outerProfileId).toBeTruthy();
    expect(loaded.filledRegions.r.holeProfileIds).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((loaded.filledRegions.r as any).outer).toBeUndefined();

    // A pre-v27 file (no `filledRegions`) loads with an empty map, not undefined.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const old = JSON.parse(serializeModel(emptyModel())) as Record<string, any>;
    delete old.filledRegions;
    old.version = 26;
    expect(deserializeModel(JSON.stringify(old)).filledRegions).toEqual({});
  });

  it('migrates a v38 single-profile revolve to sections (v39)', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = JSON.parse(serializeModel(emptyModel())) as Record<string, any>;
    raw.version = 38;
    raw.revolves = {
      r1: { id: 'r1', name: 'Lathe', profileId: 'p1', axisOrigin: [0, 0], axisDir: [0, 1], sweepAngle: Math.PI, upright: true, materialId: 'mat-x' },
    };
    const back = deserializeModel(JSON.stringify(raw));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rev = back.revolves.r1 as any;
    expect(rev.sections).toEqual([{ profileId: 'p1', materialId: 'mat-x' }]);
    expect(rev.profileId).toBeUndefined();
  });

  it('refuses a file saved by a newer schema version instead of loading it best-effort', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const future = JSON.parse(serializeModel(emptyModel())) as Record<string, any>;
    future.version = 9999;
    expect(() => deserializeModel(JSON.stringify(future))).toThrow(/newer app version/i);

    const p = project();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (p.models.space_model as any).version = 9999;
    expect(() => deserializeProject(serializeProject(p))).toThrow(/newer app version/i);
  });
});
