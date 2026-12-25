/**
 * Site plan content on the canvas (v104, gap G38): site marks (gradient
 * arrows, stormwater pits, downpipes, pipe lines, grid lines), the labels of
 * fences and retaining walls, and, when the tile's view has its Site levels
 * switch on, terrain contours and spot levels.
 *
 * Every mark is drawn from the print primitives core builds for the sheet
 * emitters (core/site/siteMarks.ts), sized at the drawing scale, so the
 * canvas, the SVG and the PDF agree. Clicks go through the hover pick
 * (`siteMark` candidates, pick.ts), so a mark selects like a dimension.
 *
 * `SectionGrids2D` draws the grid lines a section or elevation tile crosses.
 */
import { memo, useMemo } from 'react';
import { Line } from '@react-three/drei';
import { Text } from './SdfText';
import { printTextFont } from '../text/screenFonts';
import * as THREE from 'three';
import {
  annoShownInView,
  isRenoHidden,
  renoStyle,
  datumOffsetOf,
  sectionGridsPrint,
  siteLevelsOn,
  siteLevelsPrint,
  siteMarkOnLevel,
  siteMarkPrint,
  siteWallsPrint,
  statusOf,
  terrainElevationSampler,
  terrainsOnPlan,
  viewScaleOf,
  LEVEL_0_ID,
  type AnnoPrintSet,
  type SiteMarkAnno,
  type View,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { useTileLevelId, useTileView, useTileReveal } from '../tileContext';

const Z = 0.32;

type P3 = [number, number, number];

const emptySet = (): AnnoPrintSet => ({ lines: [], texts: [], fills: [] });

/** Draw a print set: segments per colour, filled rings, world-sized texts. `ink` overrides every colour. */
export const PrintSet2D = memo(({ set, scale, ink, z = Z }: { set: AnnoPrintSet; scale: number; ink?: string; z?: number }) => {
  const byColor = useMemo(() => {
    const m = new Map<string, { thick: P3[]; thin: P3[] }>();
    for (const l of set.lines) {
      const c = ink ?? l.color;
      let b = m.get(c);
      if (!b) m.set(c, (b = { thick: [], thin: [] }));
      (l.weight >= 0.25 ? b.thick : b.thin).push([l.a[0], l.a[1], z], [l.b[0], l.b[1], z]);
    }
    return [...m.entries()];
  }, [set, ink, z]);
  const fills = useMemo(
    () =>
      set.fills.map((f) => {
        const g = new THREE.BufferGeometry();
        const pos: number[] = [];
        for (let i = 1; i < f.ring.length - 1; i++)
          pos.push(f.ring[0][0], f.ring[0][1], z, f.ring[i][0], f.ring[i][1], z, f.ring[i + 1][0], f.ring[i + 1][1], z);
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        return { g, color: ink ?? f.color };
      }),
    [set, ink, z],
  );
  return (
    <>
      {byColor.map(([color, b]) => (
        <group key={color}>
          {b.thick.length > 0 && <Line points={b.thick} segments color={color} lineWidth={1.6} />}
          {b.thin.length > 0 && <Line points={b.thin} segments color={color} lineWidth={1} />}
        </group>
      ))}
      {fills.map((f, i) => (
        <mesh key={`f${i}`} geometry={f.g}>
          <meshBasicMaterial color={f.color} side={THREE.DoubleSide} />
        </mesh>
      ))}
      {set.texts.map((t, i) => (
        <Text
          key={`t${i}`}
          position={[t.at[0], t.at[1], z]}
          rotation={[0, 0, t.rotation ?? 0]}
          fontSize={t.height * scale}
          color={ink ?? t.color}
          anchorX={t.anchor === 'start' ? 'left' : t.anchor === 'end' ? 'right' : 'center'}
          anchorY="bottom-baseline"
          font={printTextFont(t.face)}
        >
          {t.text}
        </Text>
      ))}
    </>
  );
});
PrintSet2D.displayName = 'PrintSet2D';

/** The drawing scale the canvas draws marks at: the tile view's, else the working scale, else the display default. */
const useMarkScale = (view: View | null): number => {
  const model = useStore((s) => s.model);
  const workingScale = useStore((s) => s.workingScale);
  const prefScale = useDisplayPrefs((s) => s.planScale);
  return view ? viewScaleOf(view, model) : workingScale ?? prefScale;
};

const SiteMark2D = memo(({ anno, scale, renoColor }: { anno: SiteMarkAnno; scale: number; renoColor?: string }) => {
  const model = useStore((s) => s.model);
  const selected = useStore((s) => s.selectedAnnotationId === anno.id || isMultiSelected(s.multiSelection, 'annotation', anno.id));
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'siteMark' && c.id === anno.id;
  });
  const set = useMemo(() => {
    const out = emptySet();
    siteMarkPrint(model, anno, scale, out, anno.mark === 'gradient' ? terrainElevationSampler(model) : undefined);
    return out;
  }, [model, anno, scale]);
  const ink = selected ? COLORS.selected : pre ? COLORS.preselect : renoColor;
  return <PrintSet2D set={set} scale={scale} ink={ink} />;
});
SiteMark2D.displayName = 'SiteMark2D';

export const SiteMarks2D = () => {
  const annotations = useStore((s) => s.model.annotations);
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const reveal = useTileReveal();
  const modelActive = useStore((s) => s.activeGroupId === null && s.activeTerrainId === null) && !reveal;
  const levelId = useTileLevelId();
  const view = useTileView();
  const scale = useMarkScale(view);
  const reno = useRenoContext(!modelActive);
  const levelsOn = siteLevelsOn(view);
  const extras = useMemo(() => {
    const out = emptySet();
    const walls = Object.values(model.walls).filter(
      (w) => w.siteKind && (w.levelId ?? LEVEL_0_ID) === levelId && !(w.layerId && hiddenLayerIds[w.layerId]) && !isRenoHidden(w, reno),
    );
    siteWallsPrint(model, walls, scale, out, (w) => renoStyle(statusOf(w), reno)?.color);
    if (levelsOn) siteLevelsPrint(terrainsOnPlan(model, levelId, hiddenLayerIds), scale, out, datumOffsetOf(model));
    return out;
  }, [model, levelId, hiddenLayerIds, reno, scale, levelsOn]);
  if (!modelActive) return null;
  return (
    <>
      {Object.values(annotations).map((a) => {
        if (a.kind !== 'siteMark' || !siteMarkOnLevel(a, levelId)) return null;
        if (a.layerId && hiddenLayerIds[a.layerId]) return null;
        if (!annoShownInView(a, view?.id)) return null;
        if (isRenoHidden(a, reno)) return null;
        return <SiteMark2D key={a.id} anno={a} scale={scale} renoColor={renoStyle(statusOf(a), reno)?.color} />;
      })}
      <PrintSet2D set={extras} scale={scale} />
    </>
  );
};

/** The grid lines a section or elevation tile crosses (v104), in its drawing plane, as they print. */
export const SectionGrids2D = ({ viewId }: { viewId: string }) => {
  const model = useStore((s) => s.model);
  const view = model.views[viewId];
  const set = useMemo(() => {
    const out = emptySet();
    if (!view) return out;
    sectionGridsPrint(model, view, out);
    return out;
  }, [model, view]);
  if (!view || (!set.lines.length && !set.texts.length)) return null;
  return <PrintSet2D set={set} scale={viewScaleOf(view, model)} />;
};
