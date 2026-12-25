/**
 * 3D bodies of railings (v95): posts, rails, balusters, glass panels or the
 * solid wall (`railingPartsOf`), each drawn through the shared `SolidMesh`, so
 * face style, edges, shadows and the selection highlight follow the 3D view
 * style. Glass takes its material's opacity, or clear glass.
 *
 * One component per railing with its geometry memo keyed on its layout: the
 * resolved path and walking surface (which follow a stair or slab host) and
 * the railing's own values. Visibility follows Structural3D: hidden layers and
 * the renovation filter of this pane.
 */
import { memo, useMemo } from 'react';
import {
  LOOK_BASE,
  lookMaterial,
  lookOf,
  isLayerHidden,
  isRenoHidden,
  railingLayoutEntry,
  railingPartsOf,
  railingsOf,
  renoStyle,
  statusOf,
  RAILING_GLASS_COLOR,
  RAILING_GLASS_OPACITY,
  type Railing,
  type RailingLayout,
  type ResolvedLook,
  type SceneModel,
  type SurfaceMaterial,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useLazyPick3d } from './usePick3d';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, buildSolidBody } from './SolidMesh';

/** A frame part with no material at all. */
const FRAME_LOOK: ResolvedLook = { ...LOOK_BASE, materialId: null, texture: null };
/** The base a panel material resolves over (a smooth finish), and the glass a railing with no panel material draws. */
const PANEL_LOOK: ResolvedLook = { ...FRAME_LOOK, roughness: 0.1 };
const GLASS_LOOK: ResolvedLook = { ...PANEL_LOOK, color: RAILING_GLASS_COLOR, opacity: RAILING_GLASS_OPACITY };

const RailingBodies = memo(
  ({
    railingId,
    layoutKey,
    layout,
    frame,
    panel,
    textures,
    renoTint,
  }: {
    railingId: string;
    layoutKey: string;
    layout: RailingLayout;
    frame?: SurfaceMaterial;
    panel?: SurfaceMaterial;
    /** The model's texture pool (a material's image, when it has one). */
    textures?: SceneModel['textures'];
    renoTint?: string;
  }) => {
    const frameLook = useMemo(() => (frame ? lookOf({ textures }, frame, FRAME_LOOK) : FRAME_LOOK), [frame, textures]);
    const panelLook = useMemo(() => (panel ? lookOf({ textures }, panel, PANEL_LOOK) : GLASS_LOOK), [panel, textures]);
    const selected = useStore(
      (s) => (s.selection?.kind === 'railing' && s.selection.id === railingId) || isMultiSelected(s.multiSelection, 'railing', railingId),
    );
    const pick = useLazyPick3d('railing', railingId);
    const { smoothAngle } = useStyle3d();
    const bodies = useMemo(
      () => railingPartsOf(layout).map((p) => ({ part: p, body: buildSolidBody(p.mesh, smoothAngle) })),
      // `layoutKey` stands for `layout`.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [layoutKey, smoothAngle],
    );
    return (
      <>
        {bodies.map(({ part, body }) =>
          part.material === 'panel' ? (
            <SolidMesh
              key={part.part}
              body={body}
              color={panelLook.color}
              opacity={panelLook.opacity}
              metalness={panelLook.metalness}
              roughness={panelLook.roughness}
              texture={panelLook.texture}
              surface={panelLook.surface}
              renoTint={renoTint}
              selected={selected}
              pick={pick}
              batch
            />
          ) : (
            <SolidMesh
              key={part.part}
              body={body}
              color={frameLook.color}
              metalness={frameLook.metalness}
              roughness={frameLook.roughness}
              opacity={frameLook.opacity}
              texture={frameLook.texture}
              surface={frameLook.surface}
              renoTint={renoTint}
              selected={selected}
              pick={pick}
              batch
            />
          ),
        )}
      </>
    );
  },
);
RailingBodies.displayName = 'RailingBodies';

/** The railings the 3D view draws: not on a hidden layer, not hidden by the renovation filter. */
const visibleRailings = (m: SceneModel, hidden: Record<string, boolean>, reno: ReturnType<typeof useRenoContext3d>): Railing[] =>
  railingsOf(m).filter((r) => !isLayerHidden(r.layerId, hidden) && !isRenoHidden(r, reno));

export const Railings3D = () => {
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useHiddenLayerIds3d();
  const reno = useRenoContext3d();
  const items = useMemo(
    () =>
      visibleRailings(model, hiddenLayerIds, reno).flatMap((r) => {
        // Stage 17: memoised on what the layout read, so an edit elsewhere costs a lookup.
        const e = railingLayoutEntry(model, r.id);
        return e ? [{ r, layout: e.layout, key: e.key }] : [];
      }),
    [model, hiddenLayerIds, reno],
  );
  return (
    <>
      {items.map(({ r, layout, key }) => (
        <RailingBodies
          key={r.id}
          railingId={r.id}
          layoutKey={key}
          layout={layout}
          frame={lookMaterial(model, r.materialId)}
          panel={r.panelMaterialId ? model.materials[r.panelMaterialId] : undefined}
          textures={model.textures}
          renoTint={renoStyle(statusOf(r), reno)?.materialColor}
        />
      ))}
    </>
  );
};
