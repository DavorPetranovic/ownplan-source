/**
 * Properties of one solid (extrusion), however it was picked: by its face, or
 * as the only solid its selected edges belong to. The Properties panel passes
 * that sole solid's id.
 */
import { NumberInput } from "../../NumberInput";
import {
  AREA_CLASSES,
  SURFACE_CLASSES,
  SURFACE_CLASS_LABELS,
  type AreaClass,
  type SurfaceClass,
} from "@core/index";
import { useStore } from "@state/store";
import { PropCard } from "../PropCard";
import { PartCard, PartSelect } from "./PartCard";
import { VariablesSection } from "../VariablesSection";
import {
  hasVisibleVars,
  type KindPanelEntry,
  type KindPanelProps,
  type PanelSlot,
} from "./types";

/** The Build-up select's "new type from this slab" entry. */
const NEW_SLAB_TYPE = "__new";

const ExtrusionPanel = ({ id, slot, ctx }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const setExtrusionHeight = useStore((s) => s.setExtrusionHeight);
  const setExtrusionBaseOffset = useStore((s) => s.setExtrusionBaseOffset);
  const setExtrusionAreaClass = useStore((s) => s.setExtrusionAreaClass);
  const setExtrusionSurfaceClass = useStore((s) => s.setExtrusionSurfaceClass);
  const setExtrusionBuilding = useStore((s) => s.setExtrusionBuilding);
  const setExtrusionTaper = useStore((s) => s.setExtrusionTaper);
  const setExtrusionTiltAngle = useStore((s) => s.setExtrusionTiltAngle);
  const setExtrusionTiltPivotZ = useStore((s) => s.setExtrusionTiltPivotZ);
  const setExtrusionMaterial = useStore((s) => s.setExtrusionMaterial);
  const toggleResourceWindow = useStore((s) => s.toggleResourceWindow);
  const slabTypesOpen = useStore((s) => s.resourceWindows.slabTypes);
  const setExtrusionSlabType = useStore((s) => s.setExtrusionSlabType);
  const slabTypeFromExtrusion = useStore((s) => s.slabTypeFromExtrusion);
  const setSlabEdgeOffset = useStore((s) => s.setSlabEdgeOffset);
  const setSlabStairwells = useStore((s) => s.setSlabStairwells);
  const soleSolid = model.extrusions[id];
  if (!soleSolid) return null;

  switch (slot) {
    // Prism-only geometry: a region inside a revolve editor is a profile to
    // revolve; its height/offset/taper drive nothing.
    case "head":
      // A building part (v99): its own card; the shape and slab cards stand down (a ramp's tilt is derived).
      if (soleSolid.part) return <PartCard ex={soleSolid} />;
      return (
        <>
          <PropCard title="Shape" icon="region">
            <label className="settings-field">
              <span>Taper</span>
              <NumberInput
                value={Math.round(
                  ((soleSolid.taperAngle ?? 0) * 180) / Math.PI,
                )}
                exact={((soleSolid.taperAngle ?? 0) * 180) / Math.PI}
                min={-85}
                max={85}
                step={1}
                title="Draft angle (°): positive leans the sides inward as they rise (battered walls, pyramids); negative flares outward; 0 = straight prism"
                onCommit={(v) =>
                  Math.abs(v) <= 85 &&
                  setExtrusionTaper(soleSolid.id, (v * Math.PI) / 180)
                }
              />
            </label>
            <label className="settings-field">
              <span>Tilt</span>
              <NumberInput
                value={Math.round(
                  ((soleSolid.tilt?.angle ?? 0) * 180) / Math.PI,
                )}
                exact={((soleSolid.tilt?.angle ?? 0) * 180) / Math.PI}
                step={1}
                title="Lean (°) about a horizontal hinge — 0 = plumb. No hinge drawn yet defaults one at the profile centre; drag it graphically in the Object Editor's elevation views."
                onCommit={(v) =>
                  setExtrusionTiltAngle(soleSolid.id, (v * Math.PI) / 180)
                }
              />
            </label>
            {soleSolid.tilt && (
              <label className="settings-field">
                <span>Hinge height</span>
                <NumberInput
                  value={Math.round(soleSolid.tilt.pivotZ)}
                  exact={soleSolid.tilt.pivotZ}
                  step={50}
                  title="Hinge height above the solid's base (mm)"
                  onCommit={(v) => setExtrusionTiltPivotZ(soleSolid.id, v)}
                />
              </label>
            )}
          </PropCard>
          {/* Slab (v89): build-up type, edge offset and stairwells of a plan solid. */}
          {!soleSolid.tilt && (
            <PropCard title="Slab" icon="slab">
              <PartSelect ex={soleSolid} />
              <label className="settings-field">
                <span>Build-up</span>
                <select
                  value={soleSolid.slabTypeId ?? ""}
                  onChange={(e) => {
                    if (e.target.value === NEW_SLAB_TYPE)
                      slabTypeFromExtrusion(soleSolid.id);
                    else
                      setExtrusionSlabType(
                        soleSolid.id,
                        e.target.value || null,
                      );
                  }}
                >
                  <option value="">None</option>
                  {Object.values(model.slabTypes ?? {}).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                  {!soleSolid.slabTypeId && (
                    <option value={NEW_SLAB_TYPE}>
                      New type from this slab
                    </option>
                  )}
                </select>
              </label>
              <label className="settings-field">
                <span />
                <button
                  type="button"
                  className="settings-subaction"
                  onClick={() =>
                    !slabTypesOpen && toggleResourceWindow("slabTypes")
                  }
                >
                  Edit slab types…
                </button>
              </label>
              <label className="settings-field">
                <span>Edge offset</span>
                <NumberInput
                  value={Math.round(soleSolid.edgeOffset ?? 0)}
                  exact={soleSolid.edgeOffset ?? 0}
                  step={10}
                  title="Outline offset from the drawn line (mm; + out, - in)"
                  onCommit={(v) => setSlabEdgeOffset(soleSolid.id, v)}
                />
              </label>
              <label className="settings-field">
                <span>Stairwells</span>
                <input
                  type="checkbox"
                  checked={!!soleSolid.stairwells}
                  title="Stairs passing through this slab cut their footprint out of it"
                  onChange={(e) =>
                    setSlabStairwells(soleSolid.id, e.target.checked)
                  }
                />
              </label>
            </PropCard>
          )}
        </>
      );
    case "position":
      return (
        <>
          <label className="settings-field">
            <span>Height</span>
            <NumberInput
              value={Math.round(soleSolid.height)}
              exact={soleSolid.height}
              min={1}
              step={100}
              // A typed slab is as thick as its build-up.
              disabled={
                !!soleSolid.slabTypeId &&
                !!model.slabTypes?.[soleSolid.slabTypeId]
              }
              title={
                soleSolid.slabTypeId ? "Set by the slab build-up" : undefined
              }
              onCommit={(v) => v > 0 && setExtrusionHeight(soleSolid.id, v)}
            />
          </label>
          <label className="settings-field">
            <span>Base offset</span>
            <NumberInput
              value={Math.round(soleSolid.baseOffset ?? 0)}
              exact={soleSolid.baseOffset ?? 0}
              step={50}
              title="Bottom relative to the home storey (mm; +up, −down) — the whole solid shifts"
              onCommit={(v) => setExtrusionBaseOffset(soleSolid.id, v)}
            />
          </label>
        </>
      );
    case "displayTail":
      return (
        <label className="settings-field">
          <span>Material</span>
          <select
            value={soleSolid.materialId ?? ""}
            onChange={(e) =>
              setExtrusionMaterial(soleSolid.id, e.target.value || null)
            }
          >
            <option value="">Default</option>
            {Object.values(model.materials).map((mat) => (
              <option key={mat.id} value={mat.id}>
                {mat.name}
              </option>
            ))}
          </select>
        </label>
      );
    case "tail":
      return (
        <>
          <PropCard title="Area" icon="areaLabel">
            <label className="settings-field">
              <span>Area class</span>
              <select
                value={soleSolid.areaClass ?? "living"}
                title="Statutory footprint class — GFA/FSR counts 'living' only; garages, porches and outdoor rooms cover the site but are excluded from GFA"
                onChange={(e) =>
                  setExtrusionAreaClass(
                    soleSolid.id,
                    e.target.value as AreaClass,
                  )
                }
              >
                {AREA_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="settings-field">
              <span>Surface</span>
              <select
                aria-label="Surface class"
                value={soleSolid.surfaceClass ?? ""}
                title="Site surface for the landscaped, deep soil and impervious areas. A classed solid is also a cut and fill pad at its base."
                onChange={(e) =>
                  setExtrusionSurfaceClass(
                    soleSolid.id,
                    (e.target.value || null) as SurfaceClass | null,
                  )
                }
              >
                <option value="">Auto</option>
                {SURFACE_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {SURFACE_CLASS_LABELS[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="settings-field">
              <span>Building</span>
              <input
                type="text"
                defaultValue={soleSolid.building ?? ""}
                key={soleSolid.id}
                placeholder="Unassigned"
                title="Building/dwelling label — groups the GFA schedule per building (dual occs, secondary dwellings). Empty = unassigned."
                onBlur={(e) =>
                  setExtrusionBuilding(soleSolid.id, e.target.value)
                }
              />
            </label>
          </PropCard>
          {/* A solid's per-instance variables (a region's dimensions are driven by edge links). */}
          {!ctx.isRevolveSpace && hasVisibleVars(soleSolid.variables) && (
            <PropCard title="Variables" icon="labels">
              <VariablesSection
                owner={{ kind: "extrusion", id: soleSolid.id }}
                hideTitle
              />
            </PropCard>
          )}
        </>
      );
    default:
      return null;
  }
};

export const extrusionPanel: KindPanelEntry = {
  Panel: ExtrusionPanel,
  slots: (m, id, ctx) => {
    if (!m.extrusions[id]) return [];
    const out: PanelSlot[] = ["displayTail"];
    if (!ctx.isRevolveSpace) out.push("head", "position", "tail");
    return out;
  },
  // Solids are counted from the resolved selection targets (edges can pick them too).
  summary: () => null,
};
