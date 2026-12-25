// @vitest-environment jsdom
/**
 * Material finish (v122): the presets and the finish a name suggests, the
 * surface numbers on load, the Finish fields of the Materials window, and that
 * openings, the terrain and the batches draw with their material's finish.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as THREE from 'three';
import {
  FINISH_PRESETS,
  deserializeModel,
  emptyModel,
  finishPreset,
  finishPresetOf,
  insertFinishDemo,
  resolveLook,
  serializeModel,
  suggestFinishes,
  suggestedFinish,
  surfaceExtras,
  type SurfaceMaterial,
} from '../src/core/index';
import { useStore } from '@state/store';
import { MaterialFinishFields } from '../src/ui/panels/MaterialFinishFields';
import { SolidBatcher, faceClassKey, faceClassOf, faceLookKey, type FaceBucketOut, type FaceLook } from '../src/render/scene3d/solidBatch';
import { makeFaceMaterial, makeTintMaterial } from '../src/render/scene3d/batchMaterials';
import { solidBatchPlan, solidFlags, type PlanSolid, type PlanStyle } from '../src/render/scene3d/solidPlan';
import { buildStoreBody } from '../src/render/scene3d/bodyStore';

const INITIAL_STATE = useStore.getState();
const mat = (name: string, over: Partial<SurfaceMaterial> = {}): SurfaceMaterial => ({ id: name, name, color: '#888888', roughness: 0.9, metalness: 0, ...over });
const suggests = (name: string, over: Partial<SurfaceMaterial> = {}) => suggestedFinish(mat(name, over))?.id ?? null;

beforeEach(() => useStore.setState(INITIAL_STATE, true));
afterEach(cleanup);

describe('presets', () => {
  it('are found again from their numbers; anything else is custom', () => {
    for (const p of FINISH_PRESETS) expect(finishPresetOf(p)?.id).toBe(p.id);
    expect(finishPresetOf({ roughness: 0.77, metalness: 0.2 })).toBeNull();
    expect(finishPreset('mirror')?.metalness).toBe(1);
  });
});

describe('finish from a name', () => {
  it('reads common building materials', () => {
    expect(suggests('Stainless Steel')).toBe('brushed-metal');
    expect(suggests('Aluminium frame')).toBe('brushed-metal');
    expect(suggests('Colorbond Monument')).toBe('painted-metal');
    expect(suggests('Painted steel')).toBe('painted-metal');
    expect(suggests('Clear glass')).toBe('glass');
    expect(suggests('Polished concrete')).toBe('polished');
    expect(suggests('Floor tiles')).toBe('semi-gloss');
    expect(suggests('Oak floorboards')).toBe('satin');
    expect(suggests('Bathroom mirror')).toBe('mirror');
  });
  it('keeps dull things dull and says nothing when the name does not', () => {
    expect(suggests('Carpet tile')).toBe('matte');
    expect(suggests('Glass wool insulation')).toBe('matte');
    expect(suggests('Face brick')).toBe('matte');
    expect(suggests('Material 4')).toBeNull();
    expect(suggests('M01', { opacity: 0.3 })).toBe('glass');
  });
  it('a see-through curtain is cloth, a curtain wall and an opaque curtain are not', () => {
    const through = { opacity: 0.8 };
    for (const name of ['Curtain, thin layer', 'Sheer curtains', 'Fly screen', 'Linen']) expect(suggests(name, through)).toBe('cloth');
    expect(suggests('Curtain wall', through)).toBe('glass');
    for (const name of ['Roller blind', 'Blinds', 'Mosquito net', 'Fly mesh', 'Shade sail', 'Sunscreen', 'Sheer_Curtain-01', 'sheerCurtain2']) expect(suggests(name, through)).toBe('cloth');
    for (const name of ['Curtain glazing', 'Curtain Panel', 'Curtain - Wall', 'Curtain walling', 'Curtain wall mullion', 'Glass with blinds', 'Network cabinet']) expect(suggests(name, through)).not.toBe('cloth');
    expect(suggests('Curtain glazing', through)).toBe('glass');
    expect(suggests('Curtain Panel', through)).toBe('glass');
    expect(suggests('Linen')).toBe('matte');
    // Chosen cloth is a finish: nothing to suggest.
    expect(suggestFinishes({ a: mat('M01', { ...through, cloth: true }) })).toEqual([]);
  });
  it('a starting roughness someone chose is a finish of its own, through a save, until another number is', () => {
    const s = useStore.getState();
    const id = s.addMaterial('Pane');
    const now = () => useStore.getState().model.materials[id];
    s.updateMaterial(id, { opacity: 0.4 });
    expect([now().finishSet, resolveLook(useStore.getState().model, id).surface]).toEqual([undefined, undefined]);
    s.updateMaterial(id, { roughness: 0.9 });
    expect(now().finishSet).toBe(true);
    expect(suggestFinishes({ [id]: now() })).toEqual([]);
    const back = deserializeModel(serializeModel(useStore.getState().model));
    expect(resolveLook(back, id).surface?.finishSet).toBe(true);
    s.updateMaterial(id, { color: '#123456' });
    expect(now().finishSet).toBe(true);
    s.updateMaterial(id, { roughness: 0.4 });
    expect(now()).not.toHaveProperty('finishSet');
  });
  it('only touches materials nobody has set', () => {
    const own = mat('Steel', { roughness: 0.5 });
    expect(suggestFinishes({ a: own, b: mat('Carpet'), c: mat('Zinc') }).map((s) => s.id)).toEqual(['Zinc']);
  });
  it('leaves a material alone whose finish is in an image', () => {
    const mapped = (maps: object) => mat('Zinc', { roughness: 1, texture: { maps } } as never);
    expect(suggestFinishes({ a: mapped({ roughness: 't1' }), b: mapped({ arm: 't2' }) })).toEqual([]);
    expect(suggestFinishes({ a: mapped({ normal: 't3' }) })).toHaveLength(1);
  });
  it('lands as one undo step', () => {
    const s = useStore.getState();
    const glass = s.addMaterial('Glass');
    const steel = s.addMaterial('Steel beam');
    useStore.getState().applyMaterialFinishes();
    const m = () => useStore.getState().model.materials;
    expect(finishPresetOf(m()[glass])?.id).toBe('glass');
    expect(finishPresetOf(m()[steel])?.id).toBe('brushed-metal');
    useStore.getState().undo();
    expect(finishPresetOf(m()[glass])?.id).toBe('matte');
    expect(finishPresetOf(m()[steel])?.id).toBe('matte');
  });
});

describe('surface numbers', () => {
  it('load clamped, and a value that does not read or says nothing goes', () => {
    const m = emptyModel();
    m.materials.a = mat('a', { reflection: 9, clearCoat: -1, glow: 'x' as never, tint: 0.5, clearCoatRoughness: 0.05 });
    const back = deserializeModel(serializeModel(m)).materials.a;
    expect(back).toMatchObject({ reflection: 2, tint: 0.5 });
    for (const k of ['clearCoat', 'glow', 'clearCoatRoughness']) expect(back).not.toHaveProperty(k);
  });
  it('keep cloth through a save, and only as true', () => {
    const m = emptyModel();
    m.materials.a = mat('a', { opacity: 0.8, cloth: true });
    m.materials.b = mat('b', { opacity: 0.8, cloth: 'yes' as never });
    const back = deserializeModel(serializeModel(m));
    expect(resolveLook(back, 'a').surface?.cloth).toBe(true);
    expect(back.materials.b).not.toHaveProperty('cloth');
    expect(surfaceExtras({ cloth: true, glow: 0.5 })!.key).not.toBe(surfaceExtras({ glow: 0.5 })!.key);
  });
  it('make one key, and a material without them resolves as it did', () => {
    const m = emptyModel();
    m.materials.a = mat('a');
    m.materials.b = mat('b', { glow: 0.5 });
    expect(resolveLook(m, 'a')).not.toHaveProperty('surface');
    expect(resolveLook(m, 'b').surface?.key).toBe(surfaceExtras({ glow: 0.5 })!.key);
    expect(surfaceExtras({ glow: 0.5 })!.key).not.toBe(surfaceExtras({ tint: 0.5 })!.key);
  });
});

describe('Finish fields', () => {
  it('name the preset, set one, and offer the tint on glass only', () => {
    const got: object[] = [];
    const { rerender } = render(<MaterialFinishFields mat={mat('x')} onChange={(p) => got.push(p)} />);
    expect(screen.getByText('Finish · Matte')).toBeTruthy();
    expect(screen.queryByLabelText('Glass tint')).toBeNull();
    expect(screen.queryByLabelText('Coat roughness')).toBeNull();
    fireEvent.change(screen.getByLabelText('Finish'), { target: { value: 'mirror' } });
    expect(got).toEqual([{ roughness: 0.02, metalness: 1 }]);
    rerender(<MaterialFinishFields mat={mat('x', { roughness: 0.66, opacity: 0.4, clearCoat: 1 })} onChange={(p) => got.push(p)} />);
    expect(screen.getByText('Finish · Custom')).toBeTruthy();
    expect(screen.getByLabelText('Glass tint')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Clear coat'), { target: { value: '0' } });
    expect(got.at(-1)).toEqual({ clearCoat: undefined });
  });
  it('offer cloth on a see-through material; it stays cloth at any number until another finish is chosen', () => {
    const got: Partial<SurfaceMaterial>[] = [];
    const show = (over: Partial<SurfaceMaterial>) => <MaterialFinishFields mat={mat('x', over)} onChange={(p) => got.push(p)} />;
    const { rerender } = render(show({}));
    expect(screen.queryByText('Cloth')).toBeNull();
    rerender(show({ opacity: 0.8 }));
    fireEvent.change(screen.getByLabelText('Finish'), { target: { value: 'cloth' } });
    expect(got.at(-1)).toMatchObject({ cloth: true });
    rerender(show({ opacity: 0.8, cloth: true, roughness: 0.3 }));
    expect(screen.getByText('Finish · Cloth')).toBeTruthy();
    expect(screen.queryByLabelText('Glass tint')).toBeNull();
    fireEvent.change(screen.getByLabelText('Finish'), { target: { value: 'glass' } });
    expect(got.at(-1)).toHaveProperty('cloth', undefined);
  });
});

describe('the finish in the batches', () => {
  const cube = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]),
    indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]),
  };
  const look = (patch: Partial<FaceLook> = {}): FaceLook => ({ color: '#ffffff', metalness: 0, roughness: 0.9, polygonOffset: false, castShadow: false, receiveShadow: false, ...patch });
  const plan = (faceStyle: PlanStyle['faceStyle'], over: Partial<PlanSolid> = {}) =>
    solidBatchPlan({ body: buildStoreBody(cube, 30), color: '#336699', surface: surfaceExtras({ clearCoat: 1 }), ...over } as PlanSolid, { faceStyle, edges: false, edgeWidth: 1, shadows: false }, true, true).spec!;

  it('is a class of its own, and leaves a plain class as it was', () => {
    const coat = look({ surface: surfaceExtras({ clearCoat: 1 }) });
    expect(faceLookKey(coat)).not.toBe(faceLookKey(look()));
    expect(faceClassKey(faceClassOf(coat))).not.toBe(faceClassKey(faceClassOf(look())));
    expect(faceClassKey(faceClassOf(look()))).toBe('f:0|0.9|0|0|0|1|0');
  });

  it('cloth draws its own faces in the by-material style, selected or not; glass stays in the batch', () => {
    const flags = (over: Partial<PlanSolid>, faceStyle: PlanStyle['faceStyle'] = 'by-material') =>
      solidFlags({ body: buildStoreBody(cube, 30), color: '#336699', opacity: 0.9, roughness: 0.9, ...over } as PlanSolid, { faceStyle, edges: false, edgeWidth: 1, shadows: true }, true, true);
    const surface = surfaceExtras({ cloth: true });
    expect([flags({}).batchFaces, flags({ surface }).batchFaces, flags({ surface, selected: true }).batchFaces]).toEqual([true, false, false]);
    expect(flags({ surface }).fullyBatched).toBe(false);
    expect([flags({ surface, opacity: 1 }).batchFaces, flags({ surface }, 'white').batchFaces, flags({ surface, ghost: true }).batchFaces]).toEqual([true, true, true]);
  });

  it('draws by material only', () => {
    expect(plan('by-material').face?.surface?.clearCoat).toBe(1);
    expect(plan('white').face).not.toHaveProperty('surface');
  });

  it('a clear coat is three\'s physical material, anything else the standard one', () => {
    const bucket = (surface: FaceLook['surface'], opacity?: number): FaceBucketOut => {
      const b = new SolidBatcher();
      const spec = plan('by-material', { surface, ...(opacity ? { opacity } : {}) });
      b.set({}, spec);
      b.flush();
      return b.snapshot().find((o): o is FaceBucketOut => o.kind === 'face')!;
    };
    const coat = makeFaceMaterial(bucket(surfaceExtras({ clearCoat: 0.8, clearCoatRoughness: 0.2 }))) as THREE.MeshPhysicalMaterial;
    expect([coat.isMeshPhysicalMaterial, coat.clearcoat, coat.clearcoatRoughness]).toEqual([true, 0.8, 0.2]);
    const plain = bucket(undefined);
    expect((makeFaceMaterial(plain) as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial).toBeUndefined();
    const glass = bucket(surfaceExtras({ tint: 1 }), 0.3);
    expect(glass.glass).toBe(true);
    const tint = makeTintMaterial(glass, 1);
    const sh = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader };
    tint.onBeforeCompile(sh as never, null as never);
    expect(sh.uniforms.batchTint.value).toBe(1);
    expect(sh.fragmentShader).toContain('batchTint ), 1.0 )');
    expect([tint.blending, tint.depthWrite]).toEqual([THREE.MultiplyBlending, false]);
  });
});

describe('the demo', () => {
  it('stands one column per preset', () => {
    const m = emptyModel();
    const { columnIds, blockIds } = insertFinishDemo(m);
    expect(columnIds).toHaveLength(FINISH_PRESETS.length);
    expect(blockIds.some((id) => resolveLook(m, m.extrusions[id].materialId).surface?.clearCoat === 1)).toBe(true);
  });
});
