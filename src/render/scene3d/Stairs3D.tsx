/**
 * 3D stair bodies. Each stair draws the world part meshes of
 * `resolveStair(...).parts()` (concrete, treads, risers), one styled solid per
 * part through the shared `SolidMesh`, so face style, edges, shadows and the
 * selection highlight follow the 3D view style like walls and prisms.
 *
 * One component per stair with its own geometry memo, keyed on what the body
 * depends on (`stairBodyKey`): a commit elsewhere in the model rebuilds no
 * stair. A stair under a handle drag in the stair editor is drawn from the
 * draft (`stairDraft`) in place of its stored parameters, so the 3D view
 * follows the drag live. Each stair reads the draft for itself, so a drag
 * redraws that one stair only. A part with a material draws its colour, finish
 * and texture, else the part's fixed colour.
 */

import { memo, useMemo } from 'react';
import { LOOK_BASE, lookOf, renoStyle, stairSite, stairWithDraft, statusOf, type SceneModel, type Stair } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useLazyPick3d } from './usePick3d';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, buildSolidBody } from './SolidMesh';
import { stairBodyKey, stairParts3dIn, visibleStairs3d } from './stairParts3d';

export const Stair3D = memo(
  ({
    stair,
    levels,
    materials,
    textures,
    renoTint,
  }: {
    stair: Stair;
    levels: SceneModel['levels'];
    materials: SceneModel['materials'];
    /** The model's texture pool (a material's image, when it has one). */
    textures?: SceneModel['textures'];
    /** Renovation override colour (demolition red etc.). */
    renoTint?: string;
  }) => {
    const selected = useStore((s) => s.selectedStairId === stair.id || isMultiSelected(s.multiSelection, 'stair', stair.id));
    const pick = useLazyPick3d('stair', stair.id);
    // Crease threshold rebuilds the bodies; other style prefs live in SolidMesh.
    const { smoothAngle: smoothAngle3d } = useStyle3d();
    const draft = useStore((s) => (s.stairDraft?.id === stair.id ? s.stairDraft : null));
    const drawn = stairWithDraft(stair, draft);
    const site = stairSite({ levels }, drawn);
    const bodyKey = stairBodyKey(drawn, site);
    const parts = useMemo(
      () => stairParts3dIn(site, drawn).map((p) => ({ key: p.key, part: p.part, color: p.color, body: buildSolidBody(p.mesh, smoothAngle3d) })),
      // `bodyKey` stands for `site` and `drawn`.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [bodyKey, smoothAngle3d],
    );
    const looks = useMemo(
      () =>
        parts.map(({ part, color }) => {
          const base = { ...LOOK_BASE, color, texture: null, surface: undefined };
          const mat = materials[(part && stair.materials?.[part]) ?? ''];
          return mat ? lookOf({ textures }, mat, base) : base;
        }),
      [parts, stair.materials, materials, textures],
    );
    return (
      <>
        {parts.map(({ key, body }, i) => (
          <SolidMesh
            key={key}
            body={body}
            color={looks[i].color}
            metalness={looks[i].metalness}
            roughness={looks[i].roughness}
            opacity={looks[i].opacity}
            surface={looks[i].surface}
            texture={looks[i].texture}
            renoTint={renoTint}
            selected={selected}
            pick={pick}
            batch
          />
        ))}
      </>
    );
  },
);
Stair3D.displayName = 'Stair3D';

export const Stairs3D = () => {
  const stairs = useStore((s) => s.model.stairs);
  const levels = useStore((s) => s.model.levels);
  const materials = useStore((s) => s.model.materials);
  const textures = useStore((s) => s.model.textures);
  const hiddenLayerIds = useHiddenLayerIds3d();
  // Renovation filter applies to the whole-model 3D preview unconditionally.
  const reno = useRenoContext3d();
  const visible = useMemo(() => visibleStairs3d({ stairs }, reno, hiddenLayerIds), [stairs, reno, hiddenLayerIds]);
  return (
    <>
      {visible.map((st) => (
        <Stair3D key={st.id} stair={st} levels={levels} materials={materials} textures={textures} renoTint={renoStyle(statusOf(st), reno)?.materialColor} />
      ))}
    </>
  );
};
