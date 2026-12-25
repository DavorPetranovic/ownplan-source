/**
 * The Part card of a solid (v99, gap G11): what the solid is (a plain solid,
 * a ceiling or a ramp; a footing is made by Generate Footings) and the values
 * of that part. A ramp shows its gradient and the NCC note when it is steeper
 * than 1:20; a ceiling warns when it reaches into the storey above.
 */
import { NumberInput } from "../../NumberInput";
import { ceilingClearance, rampGradeOf, type Extrusion } from "@core/index";
import { useStore } from "@state/store";
import { PropCard } from "../PropCard";

const warnStyle = { color: "var(--danger)", fontSize: "var(--ui-font-sm)", margin: "2px 0" } as const;

/** The Part row: a plain solid, a ceiling or a ramp. */
export const PartSelect = ({ ex }: { ex: Extrusion }) => {
  const setExtrusionPart = useStore((s) => s.setExtrusionPart);
  return (
    <label className="settings-field">
      <span>Part</span>
      <select
        aria-label="Part"
        value={ex.part ?? ""}
        onChange={(e) => setExtrusionPart(ex.id, (e.target.value || null) as "ceiling" | "ramp" | null)}
      >
        <option value="">Slab</option>
        <option value="ceiling">Ceiling</option>
        <option value="ramp">Ramp</option>
      </select>
    </label>
  );
};

export const PartCard = ({ ex }: { ex: Extrusion }) => {
  const model = useStore((s) => s.model);
  const setCeilingHeight = useStore((s) => s.setCeilingHeight);
  const setRamp = useStore((s) => s.setRamp);
  const setFootingSize = useStore((s) => s.setFootingSize);

  if (ex.part === "footing" && ex.footing) {
    const f = ex.footing;
    return (
      <PropCard title={f.host === "wall" ? "Strip footing" : "Pad footing"} icon="slab">
        <label className="settings-field">
          <span>Width</span>
          <NumberInput value={Math.round(f.width)} exact={f.width} min={50} step={50} onCommit={(v) => setFootingSize(ex.id, { width: v })} />
        </label>
        <label className="settings-field">
          <span>Depth</span>
          <NumberInput value={Math.round(f.depth)} exact={f.depth} min={50} step={50} onCommit={(v) => setFootingSize(ex.id, { depth: v })} />
        </label>
      </PropCard>
    );
  }

  const grade = ex.part === "ramp" ? rampGradeOf(model, ex) : null;
  const clearance = ex.part === "ceiling" ? ceilingClearance(model, ex) : null;
  return (
    <PropCard title={ex.part === "ramp" ? "Ramp" : "Ceiling"} icon="slab">
      <PartSelect ex={ex} />
      {ex.part === "ceiling" && (
        <>
          <label className="settings-field">
            <span>Ceiling height</span>
            <NumberInput
              value={Math.round(ex.baseOffset ?? 0)}
              exact={ex.baseOffset ?? 0}
              min={100}
              step={50}
              title="Underside above the storey (mm)"
              onCommit={(v) => setCeilingHeight(ex.id, v)}
            />
          </label>
          {clearance !== null && clearance < 0 && (
            <p role="alert" style={warnStyle}>
              Reaches {Math.round(-clearance)} mm into the storey above.
            </p>
          )}
        </>
      )}
      {ex.part === "ramp" && ex.ramp && (
        <>
          <label className="settings-field">
            <span>Start height</span>
            <NumberInput value={Math.round(ex.ramp.from)} exact={ex.ramp.from} step={50} onCommit={(v) => setRamp(ex.id, { from: v })} />
          </label>
          <label className="settings-field">
            <span>End height</span>
            <NumberInput value={Math.round(ex.ramp.to)} exact={ex.ramp.to} step={50} onCommit={(v) => setRamp(ex.id, { to: v })} />
          </label>
          <label className="settings-field">
            <span>Gradient</span>
            <span data-testid="ramp-gradient">{grade?.label ?? ""}</span>
          </label>
          <div className="settings-field">
            <span />
            <button type="button" className="settings-subaction" onClick={() => setRamp(ex.id, { reverse: true })}>
              Reverse run
            </button>
          </div>
          {grade?.warning && (
            <p role="alert" style={warnStyle}>
              {grade.warning}
            </p>
          )}
        </>
      )}
    </PropCard>
  );
};
