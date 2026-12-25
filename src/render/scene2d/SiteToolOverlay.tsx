/**
 * Site tool overlay (v104): a capture plane tracks the cursor (snapping like
 * the plan's line tools) and every click goes to `clickSiteTool`. The ghost
 * is the mark the click would place, drawn by the same core primitives as
 * the placed mark. Escape (globalKeys) drops a start point, then ends the tool.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { siteMarkPrint, terrainElevationSampler, nextGridLabel, type AnnoPrintSet, type SiteMarkAnno } from '@core/index';
import type { DxfSnapKind } from '@state/dxf/dxfPick';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { siteToolSizeKey } from '@state/slices/siteMarks';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { otherPlanCommandRunning } from './commandActive';
import { usePlanSnap, SnapMarker } from './planSnap';
import { PrintSet2D } from './SiteMarks2D';

const ZP = 1;

type Pt = [number, number];

export const SiteToolOverlay = () => {
  const tool = useStore((s) => s.siteTool);
  const model = useStore((s) => s.model);
  const setCursor = useStore((s) => s.setSiteToolCursor);
  const click = useStore((s) => s.clickSiteTool);
  const cancel = useStore((s) => s.cancelSiteTool);
  const workingScale = useStore((s) => s.workingScale);
  const prefScale = useDisplayPrefs((s) => s.planScale);
  const scale = workingScale ?? prefScale;
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const displaced = useStore((s) => !!s.siteTool && otherPlanCommandRunning(s, 'siteTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  const planSnap = usePlanSnap({ modelGeometry: true });
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  const ghost = useMemo((): AnnoPrintSet | null => {
    if (!tool?.cursor) return null;
    const twoClick = tool.mark === 'gradient' || tool.mark === 'grid' || tool.mark === 'pipe';
    if (twoClick && !tool.start) return null;
    const sizeKey = siteToolSizeKey(tool.mark);
    const a: SiteMarkAnno = {
      id: 'site-preview',
      kind: 'siteMark',
      mark: tool.mark,
      points: twoClick ? [tool.start!, tool.cursor] : [tool.cursor],
      ...(sizeKey ? { size: tool[sizeKey] } : {}),
      ...(tool.mark === 'pipe' ? { grade: tool.grade } : {}),
      ...(tool.mark === 'grid' ? { label: nextGridLabel(model, tool.gridFamily) } : {}),
    };
    const out: AnnoPrintSet = { lines: [], texts: [], fills: [] };
    siteMarkPrint(model, a, scale, out, tool.mark === 'gradient' ? terrainElevationSampler(model) : undefined);
    return out;
  }, [tool, model, scale]);

  if (!tool) return null;
  const resolve = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const r = planSnap.resolve([e.point.x, e.point.y]);
    snapKindRef.current = r.kind;
    return r.active;
  };

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => setCursor(resolve(e))}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          click(resolve(e));
        }}
      />
      {ghost && <PrintSet2D set={ghost} scale={scale} ink={COLORS.preselect} z={0.4} />}
      {tool.cursor && snapKindRef.current && <SnapMarker p={tool.cursor} kind={snapKindRef.current} zoom={zoom} />}
    </>
  );
};
