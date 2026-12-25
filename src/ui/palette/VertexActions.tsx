import { useState } from 'react';
import { useStore } from '@state/store';
import { MoveControls } from './shared';
import { PalRow, PalBtn, PalFill } from './pills';
import { PalHead } from './PalHead';

/** Active vertex palette: Move / Glue, plus Fillet (round the corner into an arc). */
export const VertexActions = ({ point }: { point: [number, number] }) => {
  const move = useStore((s) => s.move);
  const startMoveVertex = useStore((s) => s.startMoveVertex);
  const beginGlueVertex = useStore((s) => s.beginGlueVertex);
  const beginVertexLink = useStore((s) => s.beginVertexLink);
  const filletVertex = useStore((s) => s.filletVertex);

  const [radiusStr, setRadiusStr] = useState('100');

  // A vertex move takes over the whole palette.
  if (move && move.target.kind === 'vertex')
    return <MoveControls label={`vertex (${Math.round(point[0])}, ${Math.round(point[1])})`} />;

  const radius = parseFloat(radiusStr);
  const canFillet = Number.isFinite(radius) && radius > 0;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{`Vertex (${Math.round(point[0])}, ${Math.round(point[1])})`}</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" title="Move (every edge meeting here follows)" onClick={() => startMoveVertex(point)} />
        <PalBtn icon="glue" label="Glue to vertex" title="Glue to a vertex (pick it next)" onClick={() => beginGlueVertex(point)} />
        <PalBtn
          icon="link"
          label="Link to edge"
          title="Hold this corner at a driven distance from an edge (pick the edge next). Bind the distance to a variable or parameter in the link's properties."
          onClick={() => beginVertexLink(point)}
        />
        <PalFill />
        <label className="pal-field" title="Fillet radius (mm)">
          <span>R</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label="Fillet radius"
            value={radiusStr}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setRadiusStr(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && canFillet) filletVertex(point, radius);
            }}
          />
        </label>
        <PalBtn icon="fillet" label="Fillet" title="Round this corner into an arc of that radius" disabled={!canFillet} onClick={() => filletVertex(point, radius)} />
      </PalRow>
    </div>
  );
};
