/**
 * Properties panels of the kinds whose fields already live in their own
 * components: walls, plan regions, openings, stairs, beams and columns.
 */
import { isOperator, solidOpsForTarget, type SceneModel, type Id } from '@core/index';
import { PropCard } from '../PropCard';
import { SolidOpList } from '../../palette/shared';
import { WallNameInput, WallSizeFields, WallPositionFields } from '../WallProperties';
import { PlanRegionProperties, PlanRegionNameInput } from '../PlanRegionProperties';
import {
  OpeningProperties,
  StairProperties,
  StairNameInput,
  StructuralProperties,
  StructuralNameInput,
} from '../ToolProperties';
import { RoofNameInput, RoofProperties } from '../RoofProperties';
import { RoomNameInput, RoomProperties } from '../RoomProperties';
import { RailingNameInput, RailingProperties } from '../RailingProperties';
import type { KindPanelEntry, KindPanelProps, PanelSlot } from './types';

/** The wall has a solid operation, or cuts another solid. */
const wallHasOps = (m: SceneModel, id: Id): boolean => solidOpsForTarget(m, id).length > 0 || isOperator(m, id);

const WallPanel = ({ id, slot }: KindPanelProps) => {
  switch (slot) {
    case 'name':
      return <WallNameInput wallId={id} />;
    // The wall's own values (moved here from the wall palette, which holds verbs only).
    case 'head':
      return (
        <PropCard title="Size" icon="thickness">
          <WallSizeFields wallId={id} />
        </PropCard>
      );
    case 'position':
      return <WallPositionFields wallId={id} />;
    case 'afterPosition':
      return (
        <PropCard title="Solid operations" icon="solidOp">
          <SolidOpList targetId={id} card />
        </PropCard>
      );
    default:
      return null;
  }
};

export const wallPanel: KindPanelEntry = {
  Panel: WallPanel,
  slots: (m, id) => {
    if (!m.walls[id]) return [];
    const out: PanelSlot[] = ['name', 'head', 'position'];
    if (wallHasOps(m, id)) out.push('afterPosition');
    return out;
  },
  summary: (m, id) => (m.walls[id] ? '1 wall' : null),
};

const PlanRegionPanel = ({ id, slot }: KindPanelProps) =>
  slot === 'name' ? <PlanRegionNameInput regionId={id} /> : slot === 'head' ? <PlanRegionProperties regionId={id} /> : null;

export const planRegionPanel: KindPanelEntry = {
  Panel: PlanRegionPanel,
  slots: (m, id) => (m.planRegions?.[id] ? ['name', 'head'] : []),
  summary: (m, id) => (m.planRegions?.[id] ? '1 plan region' : null),
};

const OpeningPanel = ({ id, slot }: KindPanelProps) => (slot === 'head' ? <OpeningProperties openingId={id} /> : null);

export const openingPanel: KindPanelEntry = {
  Panel: OpeningPanel,
  slots: (m, id) => (m.openings?.[id] ? ['head'] : []),
  summary: (m, id) => {
    const o = m.openings?.[id];
    return o ? `1 ${o.kind}` : null;
  },
};

const StairPanel = ({ id, slot }: KindPanelProps) =>
  slot === 'name' ? <StairNameInput stairId={id} /> : slot === 'head' ? <StairProperties stairId={id} /> : null;

export const stairPanel: KindPanelEntry = {
  Panel: StairPanel,
  slots: (m, id) => (m.stairs?.[id] ? ['name', 'head'] : []),
  summary: (m, id) => (m.stairs?.[id] ? '1 stair' : null),
};

const StructuralPanel = ({ id, slot }: KindPanelProps) =>
  slot === 'name' ? (
    <StructuralNameInput structuralId={id} />
  ) : slot === 'head' ? (
    <StructuralProperties structuralId={id} />
  ) : null;

const RoomPanel = ({ id, slot }: KindPanelProps) =>
  slot === 'name' ? <RoomNameInput roomId={id} /> : slot === 'head' ? <RoomProperties roomId={id} /> : null;

export const roomPanel: KindPanelEntry = {
  Panel: RoomPanel,
  slots: (m, id) => (m.rooms?.[id] ? ['name', 'head'] : []),
  summary: (m, id) => (m.rooms?.[id] ? '1 room' : null),
};

const RoofPanel = ({ id, slot }: KindPanelProps) =>
  slot === 'name' ? (
    <RoofNameInput roofId={id} />
  ) : slot === 'head' ? (
    <PropCard title="Roof" icon="roof">
      <RoofProperties roofId={id} />
    </PropCard>
  ) : null;

export const roofPanel: KindPanelEntry = {
  Panel: RoofPanel,
  slots: (m, id) => (m.roofs?.[id] ? ['name', 'head'] : []),
  summary: (m, id) => (m.roofs?.[id] ? '1 roof' : null),
};

const RailingPanel = ({ id, slot }: KindPanelProps) =>
  slot === 'name' ? <RailingNameInput railingId={id} /> : slot === 'head' ? <RailingProperties railingId={id} /> : null;

export const railingPanel: KindPanelEntry = {
  Panel: RailingPanel,
  slots: (m, id) => (m.railings?.[id] ? ['name', 'head'] : []),
  summary: (m, id) => (m.railings?.[id] ? '1 railing' : null),
};

export const structuralPanel: KindPanelEntry = {
  Panel: StructuralPanel,
  slots: (m, id) => (m.structuralMembers?.[id] ? ['name', 'head'] : []),
  summary: (m, id) => {
    const x = m.structuralMembers?.[id];
    return x ? `1 ${x.kind}` : null;
  },
};
