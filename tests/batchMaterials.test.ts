/**
 * Palette bucket materials (incremental scale stage 9, batchMaterials.ts).
 * Node has no WebGL, so these check the shader patches against the shader
 * sources three 0.169 and three-stdlib actually compile (every anchor found
 * exactly once, the slot colour replacing `diffuse`, the clip for non-shown
 * slots), and that each material carries the look SolidMesh and drei's
 * `<Line>` give a solid drawn on its own. The pixels are compared in the
 * browser by scripts/stress/parity.ts.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { LineMaterial } from 'three-stdlib';
import {
  GHOST_OPACITY,
  batchedFaceMaterialProps,
  makeDepthMaterial,
  makeEdgeMaterial,
  makeFaceMaterial,
  makeGhostMaterial,
  patchLineFragment,
  patchLineVertex,
  patchMeshFragment,
  patchMeshVertex,
} from '../src/render/scene3d/batchMaterials';
import { FLAG_GHOST, FLAG_SHOWN, SolidBatcher, placementMatrix, type EdgeBucketOut, type FaceBucketOut } from '../src/render/scene3d/solidBatch';
import { COLORS } from '../src/render/edgeStyle';

const bucketPair = (opacity = 1) => {
  const b = new SolidBatcher();
  b.set({}, {
    geom: new THREE.BoxGeometry(1, 1, 1),
    face: { color: '#336699', metalness: 0.2, roughness: 0.7, polygonOffset: true, castShadow: true, receiveShadow: true, opacity, renderOrder: opacity < 1 ? 1 : 0 },
    edgePoints: [
      [0, 0, 0],
      [1, 0, 0],
    ],
    edge: { color: COLORS.edge3d, width: 2 },
    matrix: placementMatrix([1, 2, 3]),
  });
  b.flush();
  const face = b.snapshot().find((x): x is FaceBucketOut => x.kind === 'face')!;
  const edge = b.snapshot().find((x): x is EdgeBucketOut => x.kind === 'edge')!;
  return { face, edge };
};

/** Runs a material's onBeforeCompile on the shader three would compile for it. */
const compiled = (m: THREE.Material, vertexShader: string, fragmentShader: string) => {
  const sh = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader, fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
  m.onBeforeCompile(sh, {} as THREE.WebGLRenderer);
  return sh as unknown as { uniforms: Record<string, THREE.IUniform>; vertexShader: string; fragmentShader: string };
};

describe('shader patches', () => {
  it('find their anchors once in three 0.169 standard, basic and depth shaders', () => {
    for (const lib of ['standard', 'basic', 'depth'] as const) {
      const v = patchMeshVertex(THREE.ShaderLib[lib].vertexShader, FLAG_SHOWN, lib !== 'depth');
      expect(v).toContain('attribute float batchSlot;');
      expect(v).toContain('texelFetch( batchPalette');
      expect(v).toContain('gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 )');
      // The clip comes after the projection, so it wins.
      expect(v.indexOf('texelFetch')).toBeGreaterThan(v.indexOf('#include <project_vertex>'));
    }
    for (const lib of ['standard', 'basic'] as const) {
      const f = patchMeshFragment(THREE.ShaderLib[lib].fragmentShader);
      expect(f).toContain('vec4 diffuseColor = vec4( vBatchColor, opacity );');
      expect(f).not.toContain('vec4( diffuse, opacity )');
    }
  });

  it('find their anchors once in three-stdlib LineMaterial (drei <Line>)', () => {
    const m = new LineMaterial();
    const v = patchLineVertex(m.vertexShader);
    const f = patchLineFragment(m.fragmentShader);
    expect(v).toContain('attribute float instanceSlot;');
    expect(v.indexOf('texelFetch')).toBeGreaterThan(v.indexOf('gl_Position = clip;'));
    expect(f).toContain('vec4 diffuseColor = vec4( vBatchColor, alpha );');
  });

  it('refuse a shader whose anchor moved (a three upgrade fails loudly)', () => {
    expect(() => patchMeshFragment('void main() {}')).toThrow(/anchor/);
    expect(() => patchLineVertex('void main() {}')).toThrow(/anchor/);
  });

  it('show the shown slots in the main and shadow passes and only ghosts in the ghost pass', () => {
    const { face } = bucketPair();
    const main = compiled(makeFaceMaterial(face), THREE.ShaderLib.standard.vertexShader, THREE.ShaderLib.standard.fragmentShader);
    const depth = compiled(makeDepthMaterial(face), THREE.ShaderLib.depth.vertexShader, THREE.ShaderLib.depth.fragmentShader);
    const ghost = compiled(makeGhostMaterial(face), THREE.ShaderLib.basic.vertexShader, THREE.ShaderLib.basic.fragmentShader);
    expect(main.vertexShader).toContain(`batchP.a - ${FLAG_SHOWN.toFixed(1)}`);
    expect(depth.vertexShader).toContain(`batchP.a - ${FLAG_SHOWN.toFixed(1)}`);
    expect(ghost.vertexShader).toContain(`batchP.a - ${FLAG_GHOST.toFixed(1)}`);
    // The ghost keeps its uniform colour (SolidMesh's ghost look).
    expect(ghost.fragmentShader).toContain('vec4( diffuse, opacity )');
    for (const sh of [main, depth, ghost]) expect(sh.uniforms.batchPalette.value).toBe(face.palette);
  });
});

describe('materials carry the per-solid look', () => {
  it('the face material is SolidMesh flat material for the class; every bucket shares one program', () => {
    const { face } = bucketPair();
    const m = makeFaceMaterial(face);
    const p = batchedFaceMaterialProps(face.look);
    expect(m.metalness).toBe(0.2);
    expect(m.roughness).toBe(0.7);
    expect(m.side).toBe(THREE.DoubleSide);
    expect(m.polygonOffset).toBe(true);
    expect(m.polygonOffsetFactor).toBe(1);
    expect(m.polygonOffsetUnits).toBe(1);
    expect(m.transparent).toBe(false);
    expect(m.depthWrite).toBe(true);
    expect(p.opacity).toBe(1);
    const other = makeFaceMaterial(bucketPair().face);
    expect(m.customProgramCacheKey()).toBe(other.customProgramCacheKey());
  });

  it('a see-through class blends without depth writes at its opacity (glass and x-ray)', () => {
    const { face } = bucketPair(0.35);
    const m = makeFaceMaterial(face);
    expect(face.glass).toBe(true);
    expect(m.transparent).toBe(true);
    expect(m.opacity).toBe(0.35);
    expect(m.depthWrite).toBe(false);
  });

  it('the ghost material is SolidMesh ghost look', () => {
    const m = makeGhostMaterial(bucketPair().face);
    expect(m.color.getHexString()).toBe(new THREE.Color(COLORS.gridMajor).getHexString());
    expect(m.opacity).toBe(GHOST_OPACITY);
    expect(m.transparent).toBe(true);
    expect(m.depthWrite).toBe(false);
    expect(m.side).toBe(THREE.DoubleSide);
  });

  it('the edge material is drei <Line segments> at the bucket width, no dashes', () => {
    const { edge } = bucketPair();
    const m = makeEdgeMaterial(edge, 800, 600);
    expect(m.linewidth).toBe(2);
    expect(m.resolution.x).toBe(800);
    expect(m.resolution.y).toBe(600);
    expect(m.vertexColors).toBe(false);
    expect('USE_DASH' in (m.defines as object)).toBe(false);
    expect(m.transparent).toBe(false);
  });

  it('the depth material packs depth as three default shadow material does', () => {
    const m = makeDepthMaterial(bucketPair().face);
    expect(m.depthPacking).toBe(THREE.RGBADepthPacking);
  });
});
