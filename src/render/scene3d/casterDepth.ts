/**
 * Depth pictures of what casts shadows, from any view, beside the scene's own
 * shadow maps: the sky a place sees (`skyOpen.ts`) and where a lamp's light
 * ends (`lampLight.ts`). The meshes are borrowed for the draw and given back
 * as they were. No React.
 */
import * as THREE from 'three';

/** The layer casters answer to while their depth is drawn. */
export const CASTER_LAYER = 29;

export interface CasterDepth {
  /** Runs `draw` with a scene that holds only `casters`, each in its depth material, both sides of every face unless `side` says which. A camera sees them on {@link CASTER_LAYER}. */
  borrow(casters: readonly THREE.Mesh[], draw: (stage: THREE.Scene) => void, side?: THREE.Side): void;
  dispose(): void;
}

export const createCasterDepth = (): CasterDepth => {
  const plain = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  const stage = new THREE.Scene();
  stage.matrixWorldAutoUpdate = false;
  return {
    borrow(casters, draw, side = THREE.DoubleSide) {
      plain.side = side;
      const own = casters.map((m) => {
        const was = { material: m.material, layers: m.layers.mask, side: m.customDepthMaterial?.side };
        m.material = m.customDepthMaterial ?? plain;
        if (m.customDepthMaterial) m.customDepthMaterial.side = side;
        m.layers.enable(CASTER_LAYER);
        return was;
      });
      stage.children = [...casters];
      try {
        draw(stage);
      } finally {
        stage.children = [];
        casters.forEach((m, i) => {
          m.material = own[i].material;
          m.layers.mask = own[i].layers;
          if (m.customDepthMaterial) m.customDepthMaterial.side = own[i].side!;
        });
      }
    },
    dispose: () => plain.dispose(),
  };
};

/** Runs `draw` and gives the renderer back its target, clear colour and clearing. */
export const keepRenderer = (gl: THREE.WebGLRenderer, draw: () => void): void => {
  const target = gl.getRenderTarget();
  const { autoClear } = gl;
  const clear = gl.getClearColor(new THREE.Color());
  const alpha = gl.getClearAlpha();
  try {
    draw();
  } finally {
    gl.setRenderTarget(target);
    gl.setClearColor(clear, alpha);
    gl.autoClear = autoClear;
  }
};
