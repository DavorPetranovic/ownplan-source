/**
 * Hover-pick candidate list — a plain DOM overlay (not an in-scene drei `Html`)
 * so it is never clipped or mispositioned by the 3D projection near the viewport
 * edges. It mirrors the transient `hover` state computed by `PickOverlay`:
 *
 * - Opens only on **Tab** (`hover.listVisible`); plain hovering just pre-
 *   highlights the top candidate on the geometry. Moving the cursor closes it.
 * - Lists every pickable element under the cursor, ordered most-specific-first,
 *   highlighting the **active** candidate (what a click commits / Tab cycles to).
 * - Clicking a row selects that element directly (sets the index, then commits).
 *
 * Anchored at the cursor's client position captured when the hover was last
 * computed (only on canvas moves), so the list stays put while the pointer is
 * over it — making the rows clickable.
 */

import { useStore } from '@state/store';
import type { SceneModel } from '@core/index';
import type { PickCandidate } from '@core/index';
import { dimensionText, drawingNumber, drawingTitle, lampName, plantName, resolveAutotext, resolveSectionProfile, spotLevelText, isRoofPlanView } from '@core/index';

/** Longest note text shown in a candidate row; the rest is cut with an ellipsis. */
const TEXT_ROW_MAX = 24;

const KIND_LABEL: Record<PickCandidate['kind'], string> = {
  vertex: 'Vertex',
  edge: 'Edge',
  openPath: 'Polyline',
  link: 'Link',
  face: 'Solid',
  revolve: 'Revolve',
  importedModel: 'Imported model',
  sweep: 'Sweep',
  loft: 'Loft',
  freeform: 'Free form',
  plant: 'Plant',
  plantingArea: 'Planting',
  lamp: 'Lamp',
  freeformFace: 'Face',
  freeformEdge: 'Edge',
  filledRegion: 'Fill',
  wall: 'Wall',
  wallSegment: 'Wall run',
  wallVertex: 'Wall node',
  group: 'Group',
  terrain: 'Terrain',
  boundaryPoint: 'Boundary pt',
  boundaryEdge: 'Boundary edge',
  contour: 'Contour',
  contourVertex: 'Contour pt',
  spot: 'Spot height',
  region: 'Region',
  dimension: 'Dimension',
  text: 'Text',
  planRegion: 'Plan region',
  stair: 'Stair',
  structural: 'Structure',
  beamEnd: 'Beam end',
  room: 'Room',
  roof: 'Roof',
  railing: 'Railing',
  opening: 'Opening',
  reference: 'Underlay',
  elevMember: 'Member',
  datum: 'Datum',
  drawing: 'Drawing',
  drawingEdge: 'Edge',
  drawingVertex: 'Vertex',
  siteMark: 'Site mark',
};

/** Human-readable name for a candidate row (best-effort from the model). */
const candidateName = (model: SceneModel, c: PickCandidate): string => {
  switch (c.kind) {
    case 'vertex':
      return `(${Math.round(c.point[0])}, ${Math.round(c.point[1])})`;
    case 'edge':
      return c.id;
    case 'openPath':
      return model.profiles[c.id]?.name ?? c.id;
    case 'link': {
      const link = model.links[c.id];
      if (!link) return c.id;
      return link.type === 'rigidOffset' ? '\u2934 rigid' : '\u2194 parallel';
    }
    case 'face':
      return model.extrusions[c.id]?.name ?? c.id;
    case 'revolve':
      return model.revolves[c.id]?.name ?? c.id;
    case 'importedModel':
      return model.importedModels[c.id]?.name ?? c.id;
    case 'sweep':
      return model.sweeps[c.id]?.name ?? c.id;
    case 'loft':
      return model.lofts[c.id]?.name ?? c.id;
    case 'filledRegion':
      return model.filledRegions[c.id]?.name ?? c.id;
    case 'wall':
      return model.walls[c.id]?.name ?? c.id;
    case 'wallSegment':
      return `${model.walls[c.wallId]?.name ?? c.wallId} · run ${c.segIndex + 1}`;
    case 'wallVertex': {
      const p = model.walls[c.wallId]?.baseline[c.index];
      const at = p ? `(${Math.round(p[0])}, ${Math.round(p[1])})` : `#${c.index}`;
      return c.wallIds.length > 1 ? `${at} · ${c.wallIds.length} walls` : at;
    }
    case 'group':
      return model.groups[c.id]?.name ?? c.id;
    case 'terrain':
      return model.terrains[c.id]?.name ?? c.id;
    case 'boundaryPoint': {
      const z = model.terrains[c.terrainId]?.boundary[c.index]?.[2];
      return z === undefined ? `#${c.index}` : `${Math.round(z)} mm`;
    }
    case 'boundaryEdge':
      return model.terrains[c.terrainId]?.name ?? `#${c.index}`;
    case 'contour': {
      const z = model.terrains[c.terrainId]?.contours[c.id]?.points[0]?.[2];
      return z === undefined ? c.id : `${Math.round(z)} mm`;
    }
    case 'contourVertex': {
      const p = model.terrains[c.terrainId]?.contours[c.contourId]?.points[c.index];
      return p ? `(${Math.round(p[0])}, ${Math.round(p[1])})` : `#${c.index}`;
    }
    case 'siteMark': {
      const a = model.annotations[c.id];
      return a?.kind === 'siteMark' ? (a.label?.trim() || a.mark) : c.id;
    }
    case 'spot': {
      const z = model.terrains[c.terrainId]?.points[c.id]?.position[2];
      return z === undefined ? c.id : `${Math.round(z)} mm`;
    }
    case 'region': {
      const r = model.terrains[c.terrainId]?.regions[c.id];
      if (!r) return c.id;
      return model.materials[r.materialId]?.name ?? r.name ?? c.id;
    }
    case 'dimension': {
      const dim = model.annotations[c.id];
      if (dim?.kind === 'spotLevel') {
        // Read on the plan in hand, as the canvas label does.
        const st = useStore.getState();
        const view = st.activeViewId ? model.views[st.activeViewId] : undefined;
        const onPlan = view?.kind === 'plan' ? view : undefined;
        return `Spot level ${spotLevelText(model, dim, onPlan?.levelId ?? st.activeLevelId, {
          roofPlan: isRoofPlanView(onPlan),
          viewCutHeight: onPlan?.cutHeight,
        })}`;
      }
      return dim && dim.kind === 'dimension' ? dimensionText(model, dim) : c.id;
    }
    case 'text': {
      const a = model.annotations[c.id];
      if (!a || a.kind !== 'text') return c.id;
      const line = resolveAutotext(model, a.text).split('\n')[0].trim();
      return line.length > TEXT_ROW_MAX ? `${line.slice(0, TEXT_ROW_MAX - 1)}…` : line || c.id;
    }
    case 'stair':
      return model.stairs?.[c.id]?.name ?? 'Stair';
    case 'beamEnd':
      return model.structuralMembers?.[c.id]?.name ?? c.id;
    case 'structural': {
      // The name and the profile, e.g. "Beam 2 (200UB25.4)".
      const x = model.structuralMembers?.[c.id];
      return x ? `${x.name} (${resolveSectionProfile(model, x.sectionProfileId).name})` : c.id;
    }
    case 'railing':
      return model.railings?.[c.id]?.name ?? 'Railing';
    case 'freeform':
    case 'freeformFace':
    case 'freeformEdge':
      return model.freeforms?.[c.id]?.name ?? 'Free form';
    case 'plant': {
      const p = model.plants?.[c.id];
      return p ? [p.mark, plantName(p)].filter(Boolean).join(' ') : 'Plant';
    }
    case 'lamp': {
      const l = model.lamps?.[c.id];
      return l ? [l.mark, lampName(l)].filter(Boolean).join(' ') : 'Lamp';
    }
    case 'plantingArea':
      return model.plantingAreas?.[c.id]?.name ?? 'Planting area';
    case 'roof':
      return model.roofs?.[c.id]?.name ?? 'Roof';
    case 'opening': {
      const o = model.openings?.[c.id];
      return o ? `${Math.round(o.width)} mm` : c.id;
    }
    case 'planRegion':
      return model.planRegions?.[c.id]?.name ?? 'Plan region';
    case 'room': {
      const r = model.rooms?.[c.id];
      return r ? [r.number, r.name].filter(Boolean).join(' ') || 'Room' : 'Room';
    }
    case 'reference':
      // The DXF layer the hovered line belongs to; a picture or PDF page by its name.
      return c.index < 0 ? model.references[c.refId]?.name ?? 'Underlay' : c.layer;
    case 'elevMember':
      return (model.extrusions[c.id]?.name ?? model.revolves[c.id]?.name ?? c.id) + ` · ${c.face}`;
    case 'datum':
      return model.referencePlanes?.[c.id]?.name ?? c.id;
    case 'drawing':
    case 'drawingEdge':
    case 'drawingVertex': {
      const sheet = model.sheets[c.sheetId];
      const vp = sheet?.viewports[c.id];
      const base = vp
        ? `${drawingNumber(sheet.viewports, c.id)} · ${drawingTitle(model, vp, useStore.getState().spaces)}`
        : c.id;
      return c.kind === 'drawing' ? base : `${base} · #${c.index + 1}`;
    }
  }
};

export const HoverPickList = () => {
  const hover = useStore((s) => s.hover);
  const model = useStore((s) => s.model);
  const setHoverIndex = useStore((s) => s.setHoverIndex);
  const commitPick = useStore((s) => s.commitPick);

  // Pre-highlighting happens on plain hover; the list itself only opens on Tab.
  if (!hover || !hover.listVisible || hover.candidates.length === 0) return null;

  const [x, y] = hover.screen;
  // Clamp so the list never spills past the right/bottom edges of the window.
  const left = Math.min(x + 16, window.innerWidth - 220);
  const top = Math.min(y + 16, window.innerHeight - (hover.candidates.length * 26 + 28));

  return (
    <div className="pick-list" style={{ left, top }} onMouseDown={(e) => e.stopPropagation()}>
      {hover.candidates.map((c, i) => (
        <button
          key={`${c.kind}:${
            c.kind === 'vertex'
              ? c.point.join(',')
              : c.kind === 'reference'
                ? `${c.refId}:${c.index}:${c.ring ?? ''}:${c.vertex !== undefined ? `n${c.vertex}` : c.edge !== undefined ? `e${c.edge}` : ''}`
                : c.kind === 'boundaryPoint'
                  ? `${c.terrainId}:${c.index}`
                  : c.kind === 'boundaryEdge'
                    ? `${c.terrainId}:e${c.index}`
                  : c.kind === 'contourVertex'
                    ? `${c.contourId}:${c.index}`
                    : c.kind === 'wallSegment'
                      ? `${c.wallId}:s${c.segIndex}`
                      : c.kind === 'wallVertex'
                        ? `${c.wallId}:n${c.index}`
                      : c.kind === 'beamEnd'
                        ? `${c.id}:${c.end}`
                      : c.kind === 'planRegion'
                        ? `${c.id}:${c.vertex !== undefined ? `n${c.vertex}` : c.edge !== undefined ? `e${c.edge}` : ''}`
                      : c.kind === 'plantingArea'
                        ? `${c.id}:${c.ring ?? ''}${c.vertex !== undefined ? `n${c.vertex}` : c.edge !== undefined ? `e${c.edge}` : ''}`
                      : c.kind === 'drawingEdge' || c.kind === 'drawingVertex'
                        ? `${c.id}:${c.index}`
                        : c.id
          }`}
          className={`pick-row${i === hover.index ? ' active' : ''}`}
          onMouseEnter={() => setHoverIndex(i)}
          onClick={(e) => {
            e.stopPropagation();
            setHoverIndex(i);
            commitPick(e.shiftKey, e.clientX, e.clientY);
          }}
        >
          <span className="pick-kind">
            {c.kind === 'planRegion' && c.vertex !== undefined
              ? 'Region node'
              : c.kind === 'planRegion' && c.edge !== undefined
                ? 'Region edge'
                : c.kind === 'plantingArea' && (c.vertex !== undefined || c.edge !== undefined)
                  ? `Planting ${c.vertex !== undefined ? 'node' : 'edge'}`
                : c.kind === 'reference' && (c.vertex !== undefined || c.edge !== undefined)
                  ? `${c.ring ? 'Hole' : 'Underlay'} ${c.vertex !== undefined ? 'corner' : 'edge'}`
                : c.kind === 'opening'
                  ? model.openings?.[c.id]?.kind === 'window'
                    ? 'Window'
                    : 'Door'
                  : KIND_LABEL[c.kind]}
          </span>
          <span className="pick-name">{candidateName(model, c)}</span>
        </button>
      ))}
      {hover.candidates.length > 1 && <div className="pick-hint">Tab to cycle</div>}
    </div>
  );
};
