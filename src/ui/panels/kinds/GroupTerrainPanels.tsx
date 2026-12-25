/** Properties of a group (or placed object) and of a terrain. */
import { defMemberIds, planDisplaySettable, type Id, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { PropCard } from '../PropCard';
import { SiteEnvelopeProperties } from '../SiteEnvelopeProperties';
import { VariablesSection } from '../VariablesSection';
import { hasVisibleVars, type KindPanelEntry, type KindPanelProps, type PanelCtx, type PanelSlot } from './types';
import { PlanDisplayField } from './shared';

/**
 * Member variables (v46): every variable carried by the group's member
 * revolves / prisms, listed value-editable under the group.
 */
const groupVariableOwners = (model: SceneModel, groupId: Id) => {
  const out: { owner: { kind: 'revolve' | 'extrusion'; id: Id }; label: string }[] = [];
  const group = model.groups[groupId];
  if (!group) return out;
  for (const mid of defMemberIds(model, group)) {
    const r = model.revolves[mid];
    const ex = model.extrusions[mid];
    if (r && r.variables && Object.keys(r.variables).length > 0) out.push({ owner: { kind: 'revolve', id: mid }, label: r.name });
    else if (ex && ex.variables && Object.keys(ex.variables).length > 0)
      out.push({ owner: { kind: 'extrusion', id: mid }, label: 'Prism' });
  }
  return out;
};

const groupHasVariables = (model: SceneModel, groupId: Id): boolean => {
  const group = model.groups[groupId];
  if (!group) return false;
  return (
    hasVisibleVars(group.variables) ||
    groupVariableOwners(model, groupId).some(({ owner }) =>
      hasVisibleVars(owner.kind === 'revolve' ? model.revolves[owner.id]?.variables : model.extrusions[owner.id]?.variables),
    )
  );
};

const GroupPanel = ({ id, slot }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const renameGroup = useStore((s) => s.renameGroup);
  const group = model.groups[id];
  if (!group) return null;
  if (slot === 'name')
    return (
      <input
        type="text"
        className="prop-head-name"
        aria-label="Name"
        title="Name"
        defaultValue={group.name}
        key={group.id}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (!v) return;
          if (v !== group.name) renameGroup(group.id, v);
        }}
      />
    );
  // A group draws on plans as one unit (v108), like a revolve.
  if (slot === 'displayTail') return <PlanDisplayField ids={[group.id]} />;
  if (slot === 'tail')
    return (
      <>
        <PropCard title="Group" icon="group">
          <div className="kv">
            <span>Members</span>
            <span>{defMemberIds(model, group).length}</span>
          </div>
        </PropCard>
        {/* A placed OBJECT (v56, `group.source`) surfaces its own object-level
            variables first (non-hidden), then, as any group does (v46), every
            variable its member revolves / prisms carry, grouped by member. */}
        {groupHasVariables(model, group.id) && (
          <PropCard title="Variables" icon="labels">
            {group.variables !== undefined && <VariablesSection owner={{ kind: 'group', id: group.id }} hideTitle />}
            {groupVariableOwners(model, group.id).map(({ owner, label }) => (
              <VariablesSection key={`${owner.kind}:${owner.id}`} owner={owner} memberLabel={label} />
            ))}
          </PropCard>
        )}
      </>
    );
  return null;
};

/**
 * A group in a model space carries a plan display for all its members (v108),
 * unless it draws its own plan symbol (v90) or is itself a member.
 */
const showsObjectPlanDisplay = (m: SceneModel, id: Id, ctx: PanelCtx): boolean => !ctx.isEditorSpace && planDisplaySettable(m, id);

export const groupPanel: KindPanelEntry = {
  Panel: GroupPanel,
  slots: (m, id, ctx) => (m.groups[id] ? (showsObjectPlanDisplay(m, id, ctx) ? ['name', 'displayTail', 'tail'] : ['name', 'tail']) : []),
  summary: (m, id) => (m.groups[id] ? '1 group' : null),
};

const TerrainPanel = ({ id, slot }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const renameTerrain = useStore((s) => s.renameTerrain);
  const setTerrainPen = useStore((s) => s.setTerrainPen);
  const setTerrainLineType = useStore((s) => s.setTerrainLineType);
  const setBaseMaterial = useStore((s) => s.setTerrainBaseMaterial);
  const terrain = model.terrains[id];
  if (!terrain) return null;
  if (slot === 'name')
    return (
      <input
        type="text"
        className="prop-head-name"
        aria-label="Name"
        title="Name"
        defaultValue={terrain.name}
        key={terrain.id}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (!v) return;
          if (v !== terrain.name) renameTerrain(terrain.id, v);
        }}
      />
    );
  if (slot === 'head')
    return (
      <PropCard title="Site" icon="height">
        <SiteEnvelopeProperties terrain={terrain} />
      </PropCard>
    );
  if (slot === 'displayLead')
    return (
      <>
        <label className="settings-field">
          <span>Pen</span>
          <select value={terrain.penId ?? ''} onChange={(e) => setTerrainPen(terrain.id, e.target.value || null)}>
            <option value="">Default</option>
            {Object.values(model.pens).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="settings-field">
          <span>Line Type</span>
          <select value={terrain.lineTypeId ?? ''} onChange={(e) => setTerrainLineType(terrain.id, e.target.value || null)}>
            <option value="">Default (solid)</option>
            {Object.values(model.lineTypes).map((lt) => (
              <option key={lt.id} value={lt.id}>
                {lt.name}
              </option>
            ))}
          </select>
        </label>
      </>
    );
  if (slot === 'displayTail')
    return (
      <label className="settings-field">
        <span>Material</span>
        <select
          aria-label="Material"
          value={terrain.materialId ?? ''}
          title="The ground outside every material region"
          onChange={(e) => setBaseMaterial(terrain.id, e.target.value || null)}
        >
          <option value="">Default (earthy)</option>
          {Object.values(model.materials).map((mat) => (
            <option key={mat.id} value={mat.id}>
              {mat.name}
            </option>
          ))}
        </select>
      </label>
    );
  return null;
};

export const terrainPanel: KindPanelEntry = {
  Panel: TerrainPanel,
  slots: (m, id): PanelSlot[] => (m.terrains[id] ? ['name', 'head', 'displayLead', 'displayTail'] : []),
  summary: (m, id) => (m.terrains[id] ? '1 terrain' : null),
};
