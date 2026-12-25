/**
 * Annotations hosted on a section or elevation view (v86, kit kinds v97) on the
 * on-screen sheet: the same print set the SVG and PDF emitters draw, in the
 * same order (fills, then lines, then texts), so the sheet tile and the print
 * agree (a styled text in its face). `place` maps a view (h, v) point to SVG paper coordinates.
 */
import { cssFontFamily, type AnnoPrintSet } from '@core/index';

type Vec2 = [number, number];

export const HostedAnnoSvg = ({ annos, place }: { annos: AnnoPrintSet; place: (p: Vec2) => [number, number] }) => (
  <>
    {annos.fills.map((f, i) => (
      <path
        key={`af${i}`}
        d={'M' + f.ring.map((p) => place(p).map((n) => n.toFixed(3)).join(' ')).join('L') + 'Z'}
        fill={f.color}
        stroke="none"
      />
    ))}
    {annos.lines.map((l, i) => {
      const [x1, y1] = place(l.a);
      const [x2, y2] = place(l.b);
      return <line key={`al${i}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke={l.color} strokeWidth={l.weight} />;
    })}
    {annos.texts.map((t, i) => {
      const [x, y] = place(t.at);
      return (
        <text
          key={`at${i}`}
          x={x}
          y={y}
          fontSize={t.height}
          fill={t.color}
          textAnchor={t.anchor}
          fontFamily={t.face ? cssFontFamily(t.face) : undefined}
          fontWeight={t.face?.bold ? 'bold' : undefined}
          fontStyle={t.face?.italic ? 'italic' : undefined}
          transform={t.rotation ? `rotate(${((-t.rotation * 180) / Math.PI).toFixed(2)}, ${x.toFixed(3)}, ${y.toFixed(3)})` : undefined}
        >
          {t.text}
        </text>
      );
    })}
  </>
);
