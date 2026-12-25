/**
 * See-through cloth among glass, its tint and water: what is behind a curtain
 * draws before it, what is in front after it, and every face once.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BLEND_ORDER, CLOTH_PROPS, clothLayers, drawDepth, faceProps, mayBeBehind } from '../src/render/scene3d/clothLayers';
import { GLOSS_UNIFORMS, patchBehind, patchFinishFragment } from '../src/render/scene3d/realGloss';
import { TINT_ORDER, tintPatch } from '../src/render/scene3d/batchMaterials';

const CLOTH = { opacity: 0.4, roughness: 0.9, metalness: 0, surface: { cloth: true as const } };
const GLASS = { opacity: 0.3, roughness: 0.05, metalness: 0 };

const panel = (name: string, z: number, finish: object, props: object, size = 2): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.3, side: THREE.DoubleSide }));
  m.name = name;
  m.position.z = z;
  m.material.userData.finish = finish;
  return Object.assign(m, props);
};

/** A renderer that notes what is drawn, as three goes through a sorted see-through list. */
const draw = (meshes: THREE.Mesh[], frames = 1): string[] => {
  const scene = new THREE.Scene().add(...meshes);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  const seen: string[] = [];
  let target: THREE.WebGLRenderTarget | null = null;
  const renderer = {
    info: { render: { frame: 0 } },
    state: { buffers: { depth: { setMask: () => {} } } },
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => void (target = t),
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(640, 480),
    getCurrentViewport: (v: THREE.Vector4) => v.set(0, 0, 640, 480),
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    clear: () => seen.push('clear'),
    renderBufferDirect: (_c: unknown, _s: unknown, g: THREE.BufferGeometry, m: THREE.Material, o: THREE.Object3D) => {
      if (g.drawRange.count === 0 || m.side === THREE.BackSide) return;
      seen.push(`${o.name}${m.colorWrite ? '' : target ? ' picture' : ' depth'}${GLOSS_UNIFORMS.surfBehind.value ? ' behind' : ''}`);
    },
  } as unknown as THREE.WebGLRenderer;
  for (let i = 0; i < frames; i++) {
    renderer.info.render.frame++;
    for (const o of [...meshes].sort((a, b) => a.renderOrder - b.renderOrder || a.id - b.id)) {
      const m = o.material as THREE.Material;
      o.onBeforeRender(renderer, scene, camera, o.geometry, m, null as never);
      renderer.renderBufferDirect(camera, scene, o.geometry, m, o, null);
      o.onAfterRender(renderer, scene, camera, o.geometry, m, null as never);
    }
  }
  return seen;
};

describe('see-through things around cloth', () => {
  it('water and a pane behind a curtain draw before it, and once more in their own turn for what is in front', () => {
    const net = panel('net', -5, CLOTH, CLOTH_PROPS);
    const seen = draw([net, panel('pane', -7, GLASS, faceProps(1)), panel('water', -9, { ...GLASS, opacity: 0.85 }, faceProps(1))]);
    expect(seen).toEqual(['clear', 'net picture', 'water behind', 'pane behind', 'net depth', 'net', 'pane', 'water']);
    expect([GLOSS_UNIFORMS.surfBehind.value, GLOSS_UNIFORMS.surfClothDepth.value]).toEqual([0, null]);
    // The curtain's own turn was passed over, and its geometry is whole again.
    expect(net.geometry.drawRange.count).toBe(Infinity);
  });

  it('a pane in front of a curtain draws after it only, and takes no picture', () => {
    expect(draw([panel('net', -20, CLOTH, CLOTH_PROPS), panel('pane', -5, GLASS, faceProps(1))])).toEqual(['net depth', 'net', 'pane']);
  });

  it('the far one of two curtains draws first, whichever three comes to first', () => {
    const near = () => panel('near', -5, CLOTH, CLOTH_PROPS);
    const far = () => panel('far', -20, CLOTH, CLOTH_PROPS);
    const order = ['far depth', 'far', 'near depth', 'near'];
    expect(draw([near(), far()])).toEqual(order);
    expect(draw([far(), near()])).toEqual(order);
    // Every drawing has its own turn.
    expect(draw([near(), far()], 2)).toEqual([...order, ...order]);
  });

  it('takes in the tint of glass and faces with a see-through image, and leaves helpers and opaque faces', () => {
    const tint = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true }));
    Object.assign(tint, { name: 'tint', renderOrder: TINT_ORDER });
    tint.userData.batch = 'tint';
    const helper = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true }));
    helper.renderOrder = 10;
    const solid = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
    const leaf = panel('leaf', -8, { opacity: 1, roughness: 0.9, metalness: 0 }, faceProps(BLEND_ORDER));
    const hidden = Object.assign(panel('hidden', -8, GLASS, faceProps(1)), { visible: false });
    const away = panel('away', 8, GLASS, faceProps(1));
    const scene = new THREE.Scene().add(tint, helper, solid, leaf, hidden, away);
    tint.position.z = helper.position.z = solid.position.z = -8;
    scene.updateMatrixWorld();
    expect(clothLayers(scene, new THREE.PerspectiveCamera(50, 1, 0.1, 100)).others.map((o) => o.mesh.name)).toEqual(['leaf', 'tint']);
  });

  it('passes over what is in front of the curtain or beside it on the screen', () => {
    const ball = (x: number, z: number, radius = 1) => ({ centre: new THREE.Vector3(x, 0, z), radius });
    const net = ball(0, -10);
    const behind = (o: ReturnType<typeof ball>, perspective = true) => mayBeBehind(o, net, perspective);
    expect([behind(ball(0, -20)), behind(ball(0, -5)), behind(ball(30, -20)), behind(ball(8, -8, 12))]).toEqual([true, false, false, true]);
    expect([behind(ball(1, -20), false), behind(ball(3, -20), false)]).toEqual([true, false]);
  });

  it('puts the depth of cloth a hair behind its faces, also when those stand back from their edges', () => {
    const seen: number[][] = [];
    const renderer = { renderBufferDirect: (_c: unknown, _s: unknown, _g: unknown, m: THREE.Material) => seen.push([m.polygonOffsetFactor, m.polygonOffsetUnits]) };
    const mesh = new THREE.Mesh();
    mesh.position.set(0, 0, -5);
    mesh.updateMatrixWorld();
    const edged = new THREE.MeshStandardMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    for (const m of [new THREE.MeshStandardMaterial(), edged]) drawDepth(renderer as never, new THREE.PerspectiveCamera(), mesh, m);
    expect(seen).toEqual([[0, 4], [1, 5]]);
    expect(mesh.modelViewMatrix.elements[14]).toBe(-5);
  });

  it('tests every see-through material against the curtain, and no opaque one', () => {
    for (const src of [patchFinishFragment(THREE.ShaderLib.standard.fragmentShader), patchBehind(THREE.ShaderLib.basic.fragmentShader)]) {
      const rule = src.indexOf('texelFetch( surfClothDepth');
      expect(rule).toBeGreaterThan(src.indexOf('#include <clipping_planes_fragment>'));
      expect(src.lastIndexOf('#ifndef OPAQUE', rule)).toBeGreaterThan(src.indexOf('#include <clipping_planes_fragment>'));
    }
    const sh = { uniforms: {} as Record<string, THREE.IUniform>, fragmentShader: THREE.ShaderLib.basic.fragmentShader };
    tintPatch(sh);
    expect(sh.uniforms.surfBehind).toBe(GLOSS_UNIFORMS.surfBehind);
  });
});
