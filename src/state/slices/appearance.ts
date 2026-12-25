/**
 * Appearance slice (P3-T7): pen + material table CRUD and per-entity assignment.
 * Pens/materials are model data (undoable). Assignment writes `penId`/
 * `materialId` on entities; clearing (null) returns them to ByLayer, so
 * `resolveAppearance` falls back through the tiers. Line type is a separate
 * element attribute (independent of the pen), assigned via `assignLineTypeToSelection`.
 */
import { cloneData } from '@core/cloneData';
import {
  makeId,
  type Id,
  type MaterialTexture,
  type TextureMapKind,
  type TextureSource,
  type Pen,
  type SurfaceMaterial,
  type Fill,
  type HatchPattern,
  type LineStyle,
  type TextStyle,
  type DimStyle,
  type StairStyle,
  SOLID_LINE_ID,
  DEFAULT_TEXT_STYLE_ID,
  DEFAULT_DIM_STYLE_ID,
  DEFAULT_STAIR_STYLE_ID,
  defaultStairStyle,
  normalizeStairStyle,
  forEachStairStyleLine,
  mergeRuns,
  runsStyled,
  removeMaterial,
  setMaterialMap,
  setMaterialTexture,
  finishPatchOf,
  patchMaterial,
  suggestFinishes,
  updateMaterialTexture,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

/** The material texture actions (v116); part of {@link AppState}. */
export interface MaterialTextureSlice {
  /** Give a material an image texture (shared when the model already holds the image), or take it away (null). */
  setMaterialTexture: (materialId: Id, src: TextureSource | null) => void;
  /** Change how a material's texture lies on a face: the size of one repeat, rotation, offset. */
  updateMaterialTexture: (materialId: Id, patch: Partial<Omit<MaterialTexture, 'textureId' | 'maps'>>) => void;
  /** Give a material images, the colour image or surface maps (v122), or take them away (null), in one undo step. */
  setMaterialMaps: (materialId: Id, maps: Partial<Record<TextureMapKind | 'color', (TextureSource & { directX?: boolean }) | null>>) => void;
  /** Set the finish of every matte material whose name says otherwise, in one undo step. */
  applyMaterialFinishes: () => void;
}

type AppearanceSlice = Pick<
  AppState,
  | 'addPen'
  | 'updatePen'
  | 'deletePen'
  | 'addLineType'
  | 'updateLineType'
  | 'deleteLineType'
  | 'addMaterial'
  | 'updateMaterial'
  | 'deleteMaterial'
  | 'setMaterialTexture'
  | 'updateMaterialTexture'
  | 'setMaterialMaps'
  | 'applyMaterialFinishes'
  | 'addFill'
  | 'updateFill'
  | 'deleteFill'
  | 'addHatchPattern'
  | 'updateHatchPattern'
  | 'deleteHatchPattern'
  | 'addTextStyle'
  | 'updateTextStyle'
  | 'deleteTextStyle'
  | 'addDimStyle'
  | 'updateDimStyle'
  | 'deleteDimStyle'
  | 'addStairStyle'
  | 'duplicateStairStyle'
  | 'updateStairStyle'
  | 'deleteStairStyle'
  | 'setEdgePen'
  | 'setExtrusionPen'
  | 'setExtrusionMaterial'
  | 'setExtrusionFill'
  | 'setWallFill'
  | 'setTerrainFill'
  | 'setTerrainRegionFill'
  | 'assignPenToSelection'
  | 'assignLineTypeToSelection'
  | 'assignFillToSelection'
>;

export const createAppearanceSlice: StoreSlice<AppearanceSlice> = (_set, get, commit) => ({
  addPen: (name) => {
    const id = makeId('pen');
    const n = name?.trim() || `Pen ${Object.keys(get().model.pens).length + 1}`;
    commit((m) => {
      m.pens[id] = { id, name: n, color: '#1e293b', weight: 0.25 };
      return m;
    });
    return id;
  },

  updatePen: (penId, patch: Partial<Pen>) =>
    commit((m) => {
      const p = m.pens[penId];
      if (p) Object.assign(p, patch, { id: p.id });
      return m;
    }),

  deletePen: (penId) =>
    commit((m) => {
      // Drop the pen + any assignments to it (entities fall back to the default).
      delete m.pens[penId];
      for (const e of Object.values(m.edges)) if (e.penId === penId) delete e.penId;
      for (const p of Object.values(m.profiles)) if (p.penId === penId) delete p.penId;
      for (const ex of Object.values(m.extrusions)) if (ex.penId === penId) delete ex.penId;
      // Dim styles fall back to their fixed px widths.
      for (const ds of Object.values(m.dimStyles)) {
        if (ds.linePenId === penId) delete ds.linePenId;
        if (ds.witnessPenId === penId) delete ds.witnessPenId;
        if (ds.tickPenId === penId) delete ds.tickPenId;
      }
      // Stair styles fall back to the default pen, stroke by stroke.
      for (const st of Object.values(m.stairStyles ?? {})) {
        forEachStairStyleLine(st, (line) => {
          if (line.penId === penId) delete line.penId;
        });
      }
      return m;
    }),

  addLineType: (name) => {
    const id = makeId('line');
    const n = name?.trim() || `Line ${Object.keys(get().model.lineTypes).length + 1}`;
    commit((m) => {
      // Seed a new line type with a single visible dash so the editor preview is
      // non-empty (an empty `segments` array would render solid).
      m.lineTypes[id] = { id, name: n, segments: [{ dash: 3, gap: 1.5 }], scale: 'paper', round: 0 };
      return m;
    });
    return id;
  },

  updateLineType: (lineTypeId, patch: Partial<LineStyle>) =>
    commit((m) => {
      const lt = m.lineTypes[lineTypeId];
      if (lt) Object.assign(lt, patch, { id: lt.id });
      return m;
    }),

  deleteLineType: (lineTypeId) =>
    commit((m) => {
      if (lineTypeId === SOLID_LINE_ID) return m; // keep the solid default
      delete m.lineTypes[lineTypeId];
      // Drop assignments to it (entities fall back to the solid default).
      for (const e of Object.values(m.edges)) if (e.lineTypeId === lineTypeId) delete e.lineTypeId;
      for (const p of Object.values(m.profiles)) if (p.lineTypeId === lineTypeId) delete p.lineTypeId;
      for (const ex of Object.values(m.extrusions)) if (ex.lineTypeId === lineTypeId) delete ex.lineTypeId;
      for (const ds of Object.values(m.dimStyles)) {
        if (ds.lineTypeId === lineTypeId) delete ds.lineTypeId;
        if (ds.witnessTypeId === lineTypeId) delete ds.witnessTypeId;
      }
      // Stair style strokes fall back to solid.
      for (const st of Object.values(m.stairStyles ?? {})) {
        forEachStairStyleLine(st, (line) => {
          if (line.lineTypeId === lineTypeId) delete line.lineTypeId;
        });
      }
      return m;
    }),

  addMaterial: (name) => {
    const id = makeId('mat');
    const n = name?.trim() || `Material ${Object.keys(get().model.materials).length + 1}`;
    commit((m) => {
      m.materials[id] = { id, name: n, color: '#b08968', roughness: 0.9, metalness: 0 };
      return m;
    });
    return id;
  },

  updateMaterial: (materialId, patch) =>
    commit((m) => {
      const mat = m.materials[materialId];
      if (!mat) return m;
      // The texture has its own actions, which check the mapping and keep the image pool in step.
      const { texture: _texture, ...rest } = patch as Partial<SurfaceMaterial>;
      patchMaterial(mat, rest);
      return m;
    }),

  setMaterialTexture: (materialId, src) =>
    commit((m) => {
      setMaterialTexture(m, materialId, src);
      return m;
    }),

  updateMaterialTexture: (materialId, patch) =>
    commit((m) => {
      updateMaterialTexture(m, materialId, patch);
      return m;
    }),

  setMaterialMaps: (materialId, maps) =>
    commit((m) => {
      for (const [kind, src] of Object.entries(maps)) {
        if (src === undefined) continue;
        if (kind === 'color') setMaterialTexture(m, materialId, src);
        else setMaterialMap(m, materialId, kind as TextureMapKind, src);
      }
      return m;
    }),

  applyMaterialFinishes: () =>
    commit((m) => {
      for (const { id, preset } of suggestFinishes(m.materials)) patchMaterial(m.materials[id], finishPatchOf(preset));
      return m;
    }),

  deleteMaterial: (materialId) =>
    commit((m) => {
      // The material and every assignment to it, on every element kind (core/textures.ts).
      removeMaterial(m, materialId);
      return m;
    }),

  addFill: (name) => {
    const id = makeId('fill');
    const n = name?.trim() || `Fill ${Object.keys(get().model.fills).length + 1}`;
    commit((m) => {
      m.fills[id] = { id, name: n, pattern: 'hatch45', color: '#475569' };
      return m;
    });
    return id;
  },

  updateFill: (fillId, patch: Partial<Fill>) =>
    commit((m) => {
      const f = m.fills[fillId];
      if (f) Object.assign(f, patch, { id: f.id });
      return m;
    }),

  deleteFill: (fillId) =>
    commit((m) => {
      delete m.fills[fillId];
      // Drop assignments to it everywhere (elements fall back to no fill / material hatch).
      for (const p of Object.values(m.profiles)) if (p.fillId === fillId) delete p.fillId;
      for (const ex of Object.values(m.extrusions)) if (ex.fillId === fillId) delete ex.fillId;
      for (const w of Object.values(m.walls)) if (w.fillId === fillId) delete w.fillId;
      for (const t of Object.values(m.terrains)) {
        if (t.fillId === fillId) delete t.fillId;
        for (const r of Object.values(t.regions)) if (r.fillId === fillId) delete r.fillId;
      }
      return m;
    }),

  addHatchPattern: (name) => {
    const id = makeId('hp');
    const n = name?.trim() || `Pattern ${Object.keys(get().model.hatchPatterns).length + 1}`;
    commit((m) => {
      // Seed with one 45° family so the editor preview is non-empty.
      m.hatchPatterns[id] = { id, name: n, families: [{ angle: 45, spacing: 200 }] };
      return m;
    });
    return id;
  },

  updateHatchPattern: (patternId, patch: Partial<HatchPattern>) =>
    commit((m) => {
      const p = m.hatchPatterns[patternId];
      if (p) Object.assign(p, patch, { id: p.id });
      return m;
    }),

  deleteHatchPattern: (patternId) =>
    commit((m) => {
      delete m.hatchPatterns[patternId];
      // Any fill that referenced this custom pattern falls back to a flat solid.
      for (const f of Object.values(m.fills)) if (f.pattern === patternId) f.pattern = 'solid';
      return m;
    }),

  addTextStyle: (name) => {
    const id = makeId('text');
    const n = name?.trim() || `Text Style ${Object.keys(get().model.textStyles).length + 1}`;
    commit((m) => {
      m.textStyles[id] = { id, name: n, height: 250, color: '#1e293b' };
      return m;
    });
    return id;
  },

  updateTextStyle: (styleId, patch: Partial<TextStyle>) =>
    commit((m) => {
      const st = m.textStyles[styleId];
      if (st) Object.assign(st, patch, { id: st.id });
      return m;
    }),

  deleteTextStyle: (styleId) => {
    if (styleId === DEFAULT_TEXT_STYLE_ID) return; // keep the default style
    commit((m) => {
      if (styleId === DEFAULT_TEXT_STYLE_ID) return m; // keep the default style
      delete m.textStyles[styleId];
      // Drop assignments to it (text annotations fall back to the default style;
      // dimension numbers fall back to their dim style / the built-in look).
      for (const a of Object.values(m.annotations)) {
        if (a.kind === 'text' && a.styleId === styleId) delete a.styleId;
        // Runs in the style fall back to the note's look; runs left with no styling go.
        if (a.kind === 'text' && a.runs?.some((r) => r.styleId === styleId)) {
          const runs = mergeRuns(
            a.runs.map((r) => {
              if (r.styleId !== styleId) return r;
              const { styleId: _gone, ...rest } = r;
              return rest;
            }),
          );
          if (runs.length && runsStyled(runs)) a.runs = runs;
          else delete a.runs;
        }
        if (a.kind === 'dimension' && a.textStyleId === styleId) delete a.textStyleId;
      }
      for (const ds of Object.values(m.dimStyles)) {
        if (ds.textStyleId === styleId) delete ds.textStyleId;
      }
      return m;
    });
    // Notes in other Spaces keep their reference: with the style gone they draw with the
    // Default (resolveTextStyle), and an undo of the delete gives them their style back.
  },

  addDimStyle: (name) => {
    const id = makeId('dim');
    const n = name?.trim() || `Dim Style ${Object.keys(get().model.dimStyles).length + 1}`;
    commit((m) => {
      // New styles start from the built-in look (the seeded default's values).
      m.dimStyles[id] = {
        id,
        name: n,
        lineWidth: 1.2,
        witnessWidth: 0.8,
        tickWidth: 1.4,
        tickAngle: 45,
        tickLength: 7,
      };
      return m;
    });
    return id;
  },

  updateDimStyle: (styleId, patch: Partial<DimStyle>) =>
    commit((m) => {
      const st = m.dimStyles[styleId];
      if (st) Object.assign(st, patch, { id: st.id });
      return m;
    }),

  deleteDimStyle: (styleId) =>
    commit((m) => {
      if (styleId === DEFAULT_DIM_STYLE_ID) return m; // keep the default style
      delete m.dimStyles[styleId];
      // Drop assignments to it (dimensions fall back to the default style).
      for (const a of Object.values(m.annotations)) {
        if (a.kind === 'dimension' && a.styleId === styleId) delete a.styleId;
      }
      return m;
    }),

  addStairStyle: (name) => {
    const id = makeId('stair-style');
    const n = name?.trim() || `Stair Style ${Object.keys(get().model.stairStyles ?? {}).length + 1}`;
    commit((m) => {
      if (!m.stairStyles) m.stairStyles = {};
      // New styles start from the default look.
      m.stairStyles[id] = { ...defaultStairStyle(), id, name: n };
      return m;
    });
    return id;
  },

  duplicateStairStyle: (styleId) => {
    const src = get().model.stairStyles?.[styleId];
    if (!src) return '';
    const id = makeId('stair-style');
    commit((m) => {
      // A deep copy: the two styles share no stroke object.
      m.stairStyles[id] = { ...cloneData(src), id, name: `${src.name} copy` };
      return m;
    });
    return id;
  },

  updateStairStyle: (styleId, patch: Partial<Omit<StairStyle, 'id'>>) =>
    commit((m) => {
      const st = m.stairStyles?.[styleId];
      // A nested block in the patch replaces the stored one whole (the caller
      // spreads it); whatever comes in, the stored style stays complete.
      if (st && patch) m.stairStyles[styleId] = normalizeStairStyle({ ...st, ...patch, id: st.id });
      return m;
    }),

  deleteStairStyle: (styleId) =>
    commit((m) => {
      if (styleId === DEFAULT_STAIR_STYLE_ID) return m; // keep the default style
      if (m.stairStyles) delete m.stairStyles[styleId];
      // Drop assignments to it (stairs fall back to the default style).
      for (const s of Object.values(m.stairs ?? {})) {
        if (s.styleId === styleId) delete s.styleId;
      }
      return m;
    }),

  setEdgePen: (edgeId, penId) =>
    commit((m) => {
      const e = m.edges[edgeId];
      if (!e) return m;
      if (penId) e.penId = penId;
      else delete e.penId;
      return m;
    }),

  setExtrusionPen: (extrusionId, penId) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      if (!ex) return m;
      if (penId) ex.penId = penId;
      else delete ex.penId;
      return m;
    }),

  setExtrusionMaterial: (extrusionId, materialId) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      if (!ex) return m;
      if (materialId) ex.materialId = materialId;
      else delete ex.materialId;
      return m;
    }),

  assignPenToSelection: (penId) => {
    const { selectedEdgeIds, selectedExtrusionId } = get();
    if (selectedEdgeIds.length === 0 && !selectedExtrusionId) return;
    commit((m) => {
      for (const id of selectedEdgeIds) {
        const e = m.edges[id];
        if (e) {
          if (penId) e.penId = penId;
          else delete e.penId;
        }
      }
      if (selectedExtrusionId) {
        const ex = m.extrusions[selectedExtrusionId];
        if (ex) {
          if (penId) ex.penId = penId;
          else delete ex.penId;
        }
      }
      return m;
    });
  },

  setExtrusionFill: (extrusionId, fillId) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      if (!ex) return m;
      if (fillId) ex.fillId = fillId;
      else delete ex.fillId;
      return m;
    }),

  setWallFill: (wallId, fillId) =>
    commit((m) => {
      const w = m.walls[wallId];
      if (!w) return m;
      if (fillId) w.fillId = fillId;
      else delete w.fillId;
      return m;
    }),

  setTerrainFill: (terrainId, fillId) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      if (fillId) t.fillId = fillId;
      else delete t.fillId;
      return m;
    }),

  setTerrainRegionFill: (terrainId, regionId, fillId) =>
    commit((m) => {
      const r = m.terrains[terrainId]?.regions[regionId];
      if (!r) return m;
      if (fillId) r.fillId = fillId;
      else delete r.fillId;
      return m;
    }),

  // Assign a fill to every fillable element in the current selection: a selected
  // solid / wall / terrain (single or multi), plus any **closed** polyline a
  // selected edge belongs to (an open run has no enclosed area, so it's skipped).
  // `null` clears the fill (back to no plan fill / the material's hatch).
  assignFillToSelection: (fillId) => {
    const { selectedEdgeIds, selectedExtrusionId, selectedWallId, selectedTerrainId, multiSelection } = get();
    const exIds = new Set([
      ...(selectedExtrusionId ? [selectedExtrusionId] : []),
      ...multiSelection.filter((r) => r.kind === 'extrusion').map((r) => r.id),
    ]);
    const wallIds = new Set([
      ...(selectedWallId ? [selectedWallId] : []),
      ...multiSelection.filter((r) => r.kind === 'wall').map((r) => r.id),
    ]);
    const terrainIds = new Set([
      ...(selectedTerrainId ? [selectedTerrainId] : []),
      ...multiSelection.filter((r) => r.kind === 'terrain').map((r) => r.id),
    ]);
    commit((m) => {
      const apply = (o: { fillId?: string }) => {
        if (fillId) o.fillId = fillId;
        else delete o.fillId;
      };
      for (const id of exIds) if (m.extrusions[id]) apply(m.extrusions[id]);
      for (const id of wallIds) if (m.walls[id]) apply(m.walls[id]);
      for (const id of terrainIds) if (m.terrains[id]) apply(m.terrains[id]);
      // Closed polylines reached through their selected edges (de-duped by profile).
      const seen = new Set<string>();
      for (const eid of selectedEdgeIds) {
        const pid = m.edges[eid]?.profileId;
        if (!pid || seen.has(pid)) continue;
        seen.add(pid);
        const p = m.profiles[pid];
        if (p?.type === 'openPath' && p.closed) apply(p);
      }
      return m;
    });
  },

  // Line type is independent of the pen: assign it to the same geometry the pen
  // assignment targets (selected edges / a selected solid). `null` clears the
  // override so the element inherits (→ solid).
  assignLineTypeToSelection: (lineTypeId) => {
    const { selectedEdgeIds, selectedExtrusionId } = get();
    if (selectedEdgeIds.length === 0 && !selectedExtrusionId) return;
    commit((m) => {
      for (const id of selectedEdgeIds) {
        const e = m.edges[id];
        if (e) {
          if (lineTypeId) e.lineTypeId = lineTypeId;
          else delete e.lineTypeId;
        }
      }
      if (selectedExtrusionId) {
        const ex = m.extrusions[selectedExtrusionId];
        if (ex) {
          if (lineTypeId) ex.lineTypeId = lineTypeId;
          else delete ex.lineTypeId;
        }
      }
      return m;
    });
  },
});
