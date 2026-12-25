// @vitest-environment jsdom
/** The imported model panel: glass or cloth for each see-through material of the file. */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { deserializeModel, emptyModel, encodeMesh, importedContentRev, serializeModel } from '@core/index';
import { useStore } from '@state/store';
import { importedModelPanel } from '../src/ui/panels/kinds/ImportedModelPanel';

const INITIAL_STATE = useStore.getState();
beforeEach(() => useStore.setState(INITIAL_STATE, true));
afterEach(cleanup);

const show = (parts: { material?: string; opacity?: number; color?: string }[]) => {
  const mesh = encodeMesh({ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) });
  const m = emptyModel();
  const all = parts.map((p) => ({ mesh, ...p }));
  m.importedModelDefs.d = { id: 'd', fileName: 'x.glb', format: 'glb', parts: all, rev: importedContentRev(all) };
  m.importedModels.i = { id: 'i', name: 'x', defId: 'd', position: [0, 0], rotation: 0, cloth: { Sheer: true } };
  useStore.setState({ model: m });
  const { Panel } = importedModelPanel;
  render(<Panel id="i" slot="displayTail" ctx={{ isEditorSpace: true } as never} />);
};

describe('see-through parts', () => {
  it('each take Glass or Cloth, kept with the model', () => {
    show([{ material: 'Sheer', opacity: 0.6 }, { material: 'Frame' }, { material: 'Screen', opacity: 0.4 }, { opacity: 0.4, color: '#aabbcc' }]);
    const value = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).value;
    expect([value('Sheer'), value('Screen'), value('Unnamed #aabbcc')]).toEqual(['cloth', 'glass', 'glass']);
    expect(screen.queryByLabelText('Frame')).toBeNull();
    fireEvent.change(screen.getByLabelText('Screen'), { target: { value: 'cloth' } });
    fireEvent.change(screen.getByLabelText('Sheer'), { target: { value: 'glass' } });
    expect([value('Sheer'), value('Screen')]).toEqual(['glass', 'cloth']);
    const back = deserializeModel(serializeModel(useStore.getState().model));
    expect(back.importedModels.i.cloth).toEqual({ Sheer: false, Screen: true });
    useStore.getState().undo();
    expect(useStore.getState().model.importedModels.i.cloth).toEqual({ Sheer: true, Screen: true });
  });

  it('start as cloth where the file names them so', async () => {
    const file = (name: string, text: string) => Object.assign(new File([text], name), { arrayBuffer: async () => new TextEncoder().encode(text).buffer });
    const obj = ['mtllib a.mtl', 'v 0 0 0', 'v 1000 0 0', 'v 0 500 0', 'usemtl Sheer_Curtain', 'f 1 2 3', 'usemtl Curtain_Wall_Glass', 'f 3 2 1', ''].join(String.fromCharCode(10));
    const mtl = ['newmtl Sheer_Curtain', 'Kd 1 1 1', 'd 0.5', 'newmtl Curtain_Wall_Glass', 'Kd 0 1 1', 'd 0.3', ''].join(String.fromCharCode(10));
    const id = await useStore.getState().importModelFromFiles([file('a.obj', obj), file('a.mtl', mtl)]);
    expect(useStore.getState().model.importedModels[id!].cloth).toEqual({ Sheer_Curtain: true });
  });

  it('are not mentioned for a model without any', () => {
    show([{ material: 'Frame' }]);
    expect(screen.queryByText('See-through parts')).toBeNull();
  });
});
