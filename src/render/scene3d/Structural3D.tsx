/**
 * 3D bodies of structural members (v82): beams and columns. Each member draws
 * `buildStructuralMesh` (its profile extruded along its line) through the shared
 * `SolidMesh`, so face style, edges, shadows and the selection highlight follow
 * the 3D view style like walls and stairs.
 *
 * One component per member with its own geometry memo, keyed on what the body
 * depends on (`structuralBodyKey`): the store clones the model on every commit,
 * so a record's identity says nothing, and a commit elsewhere must not rebuild
 * every beam. Visibility follows Stairs3D: hidden layers and the renovation
 * filter of this pane. A member that is a solid-operation operand is skipped,
 * like a swept or revolved solid (Sweeps3D, Revolves3D): BooleanSolids3D draws a
 * target from its cut body and an operator as the cutter ghost, so each member
 * draws exactly once. The visible list therefore depends on `model.solidOps`
 * too: creating or removing an op changes nothing else on the member.
 */

import { memo, useMemo } from 'react';
import {
  buildStructuralMesh,
  LOOK_BASE,
  lookMaterial,
  lookOf,
  isBooleanTarget,
  isLayerHidden,
  isOperator,
  isRenoHidden,
  renoStyle,
  resolveSectionProfile,
  statusOf,
  structuralMembersOf,
  type Id,
  type ResolvedLook,
  type SurfaceMaterial,
  type RenoContext,
  type SceneModel,
  type StructuralMember,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useLazyPick3d } from './usePick3d';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, buildSolidBody } from './SolidMesh';

/** What a member draws when its material is missing (matches the other solids). */
const STRUCTURAL_LOOK: ResolvedLook = { ...LOOK_BASE, materialId: null, texture: null };

/**
 * The members Structural3D draws: not a solid-op target or operator (BooleanSolids3D
 * draws those), not on a hidden layer, not hidden by the renovation filter.
 */
export const visibleStructural3d = (
  model: Pick<SceneModel, 'structuralMembers' | 'solidOps'>,
  reno: RenoContext | null,
  hiddenLayerIds: Record<Id, boolean>,
): StructuralMember[] => {
  // The op lookups read only `solidOps` (their relation index is keyed on that table).
  const m = model as SceneModel;
  return structuralMembersOf(model).filter(
    (x) =>
      !isBooleanTarget(m, x.id) &&
      !isOperator(m, x.id) &&
      !isLayerHidden(x.layerId, hiddenLayerIds) &&
      !isRenoHidden(x, reno),
  );
};

/**
 * Everything a member's body depends on, as one string: the record, its
 * profile record and the storey elevations (a column's top links to a storey).
 */
const structuralBodyKey = (x: StructuralMember, model: Pick<SceneModel, 'levels' | 'sectionProfiles'>): string =>
  JSON.stringify([
    x,
    // The profile actually drawn: a member without its own draws the default, so an
    // edit of the default must rebuild it too.
    resolveSectionProfile(model, x.sectionProfileId),
    Object.values(model.levels).map((l) => [l.id, l.elevation]),
  ]);

export const StructuralMember3D = memo(
  ({
    member,
    levels,
    sectionProfiles,
    material,
    textures,
    renoTint,
  }: {
    member: StructuralMember;
    levels: SceneModel['levels'];
    sectionProfiles: SceneModel['sectionProfiles'];
    material?: SurfaceMaterial;
    /** The model's texture pool (the material's image, when it has one). */
    textures?: SceneModel['textures'];
    /** Renovation override colour (demolition red etc.). */
    renoTint?: string;
  }) => {
    const selected = useStore((s) => s.selectedStructuralId === member.id || isMultiSelected(s.multiSelection, 'structural', member.id));
    const pick = useLazyPick3d('structural', member.id);
    // Crease threshold rebuilds the body; other style prefs live in SolidMesh.
    const { smoothAngle: smoothAngle3d } = useStyle3d();
    const site = { levels, sectionProfiles };
    const bodyKey = structuralBodyKey(member, site);
    const body = useMemo(
      () => {
        const mesh = buildStructuralMesh(site, member);
        return mesh ? buildSolidBody(mesh, smoothAngle3d) : null;
      },
      // `bodyKey` stands for `member`, `levels` and the member's profile.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [bodyKey, smoothAngle3d],
    );
    const look = useMemo(() => (material ? lookOf({ textures }, material, STRUCTURAL_LOOK) : STRUCTURAL_LOOK), [material, textures]);
    if (!body) return null;
    return (
      <SolidMesh
        body={body}
        color={look.color}
        metalness={look.metalness}
        roughness={look.roughness}
        opacity={look.opacity}
        texture={look.texture}
        surface={look.surface}
        renoTint={renoTint}
        selected={selected}
        pick={pick}
        batch
      />
    );
  },
);
StructuralMember3D.displayName = 'StructuralMember3D';

export const Structural3D = () => {
  const members = useStore((s) => s.model.structuralMembers);
  // An op created or removed changes only `solidOps`: without this the member
  // would draw twice (here and in BooleanSolids3D) or stay hidden.
  const solidOps = useStore((s) => s.model.solidOps);
  const levels = useStore((s) => s.model.levels);
  const sectionProfiles = useStore((s) => s.model.sectionProfiles);
  const materials = useStore((s) => s.model.materials);
  const textures = useStore((s) => s.model.textures);
  const hiddenLayerIds = useHiddenLayerIds3d();
  // Renovation filter applies to the whole-model 3D preview unconditionally.
  const reno = useRenoContext3d();
  const visible = useMemo(
    () => visibleStructural3d({ structuralMembers: members, solidOps }, reno, hiddenLayerIds),
    [members, solidOps, reno, hiddenLayerIds],
  );
  return (
    <>
      {visible.map((x) => (
        <StructuralMember3D
          key={x.id}
          member={x}
          levels={levels}
          sectionProfiles={sectionProfiles}
          material={lookMaterial({ materials }, x.materialId)}
          textures={textures}
          renoTint={renoStyle(statusOf(x), reno)?.materialColor}
        />
      ))}
    </>
  );
};
