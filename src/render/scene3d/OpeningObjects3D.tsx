/**
 * 3D bodies of typed wall openings (v81, doors and windows as object types).
 * The parts come LOCAL from the opening type's cached evaluation
 * (`openingParts3d.ts`), so one body per part is built once and shared by
 * every opening of the same type and size; each opening places them with its
 * transform (position at the hinge jamb and sill, rotation about Z, a
 * mirroring scale for the flips). Stage 17: every part goes through one
 * `useBatchSync` (as walls do); a part that cannot batch (selected, glass in
 * some styles) draws as a SolidMesh.
 *
 * A commit elsewhere in the model keeps an opening's parts and placement, so
 * the sync leaves its entries alone. Selecting the opening in plan highlights its body. Glass parts
 * (material opacity < 1) blend through SolidMesh. Opening lines (v81) draw
 * thin in the 3D edge colour, in the convention of the applied 3D view (its
 * own setting, else the project's).
 */
import { memo, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import {
  pickCandidate3d,
  projectOpeningLines,
  renoStyle,
  resolveViewSettings,
  statusOf,
  type Id,
  type OpeningPart,
  type PickCandidate,
  type RenovationStatus,
} from '@core/index';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, buildSolidBody, type SolidBody } from './SolidMesh';
import { openingItems3d, type OpeningItem3d } from './openingParts3d';
import { openingRenovation } from '@core/wall/openings';
import { placementMatrix, type BatchEntrySpec } from './solidBatch';
import { useSolidBatchEntry, useSolidBatcher } from './SolidBatchLayer';
import { useBatchSync, type SyncItem } from './useBatchSync';
import { pick3dContextOf } from './usePick3d';

/** Bodies per shared local part mesh and smooth angle: built once, shared by every opening placing it. */
const bodyCache = new WeakMap<OpeningPart['mesh'], Map<number, SolidBody>>();
export const openingPartBody = (part: Pick<OpeningPart, 'mesh'>, smoothAngle: number): SolidBody => {
  let byAngle = bodyCache.get(part.mesh);
  if (!byAngle) {
    byAngle = new Map();
    bodyCache.set(part.mesh, byAngle);
  }
  let body = byAngle.get(smoothAngle);
  if (!body) {
    body = buildSolidBody(part.mesh, smoothAngle);
    byAngle.set(smoothAngle, body);
  }
  return body;
};
/** Whether a part mesh already has its body at this angle (the cold-load gate posts only the parts that do not). */
export const partBodyKnown = (mesh: object, smoothAngle: number): boolean => !!bodyCache.get(mesh as OpeningPart['mesh'])?.has(smoothAngle);

/**
 * An opening's lines (v81): they join the scene's merged edge buckets when
 * there is a batcher (same points under the same placement, same colour and
 * width), else draw as a fat line. One small component per opening that has
 * lines; the parts' faces and outlines go through the layer's batch sync.
 */
const OpeningLines = memo(
  ({ item }: { item: OpeningItem3d }) => {
    const linePoints = useMemo(() => {
      const pts: [number, number, number][] = [];
      for (let i = 0; i + 2 < item.lines.length; i += 3) pts.push([item.lines[i], item.lines[i + 1], item.lines[i + 2]]);
      return pts;
    }, [item.lines]);
    const batcher = useSolidBatcher();
    const lineSpec = useMemo<BatchEntrySpec | null>(
      () =>
        batcher && linePoints.length > 1
          ? {
              geom: null,
              face: null,
              edgePoints: linePoints,
              edge: { color: COLORS.edge3d, width: 1 },
              matrix: placementMatrix(item.position, item.rotation, item.scale),
            }
          : null,
      [batcher, linePoints, item.position, item.rotation, item.scale],
    );
    const linesBatched = useSolidBatchEntry(batcher, lineSpec);
    if (linePoints.length < 2 || linesBatched) return null;
    return (
      <group position={item.position} rotation={item.rotation} scale={item.scale}>
        <Line points={linePoints} segments color={COLORS.edge3d} lineWidth={1} />
      </group>
    );
  },
  (a, b) => a.item.bodyKey === b.item.bodyKey && a.item.lines === b.item.lines,
);
OpeningLines.displayName = 'OpeningLines';

/** One opening part as the batch sync takes it (SolidMesh's defaults spelled out). */
type PartItem = SyncItem & { color: string; opacity: number };

export const OpeningObjects3D = () => {
  const model = useStore((s) => s.model);
  // The applied 3D view's opening lines (its own setting, else the project's).
  const linesMode = useStore((s) => {
    const view = s.activeView3dId ? s.model.views[s.activeView3dId] : undefined;
    return view ? resolveViewSettings(view, s.model).openingLines : projectOpeningLines(s.model);
  });
  const selectedOpeningId = useStore((s) => s.selectedOpeningId);
  const hiddenLayerIds = useHiddenLayerIds3d();
  // Renovation filter applies to the whole-model 3D preview unconditionally.
  const reno = useRenoContext3d();
  const style = useStyle3d();
  const smoothAngle3d = style.smoothAngle;
  const items = useMemo(() => {
    // The tint follows the status: a hosted opening's wall's, a free one's own (v118).
    const tints = new Map<RenovationStatus, string | undefined>();
    return openingItems3d(model, reno, hiddenLayerIds, linesMode).map((item) => {
      const o = model.openings?.[item.id];
      const status = statusOf({ renovation: o ? openingRenovation(model, o) : undefined });
      if (!tints.has(status)) tints.set(status, renoStyle(status, reno)?.materialColor);
      return { item, renoTint: tints.get(status) };
    });
  }, [model, reno, hiddenLayerIds, linesMode]);
  // A 3D click on the parts selects the opening (decision 6). Whether it may
  // is read from the store at click time, so a change of editing context
  // (member focus, an open group, a lock) re-renders nothing. One resolver per
  // opening id, kept across renders: the batch compares picks by identity.
  const picks = useRef(new Map<Id, () => PickCandidate | null>());
  // An opening whose parts, placement (`bodyKey`), tint, selection and angle are
  // unchanged keeps its part items (the old per-opening memo's rule), so the
  // sync compares the same objects.
  const kept = useRef(new Map<Id, { bodyKey: string; parts: unknown; renoTint?: string; selected: boolean; angle: number; out: PartItem[] }>());
  const parts = useMemo(() => {
    const live = new Map<Id, () => PickCandidate | null>();
    const liveKept: typeof kept.current = new Map();
    const out: PartItem[] = [];
    for (const { item, renoTint } of items) {
      let pick = picks.current.get(item.id);
      if (!pick) {
        const id = item.id;
        pick = (): PickCandidate | null => {
          const s = useStore.getState();
          return pickCandidate3d(s.model, { kind: 'opening', id }, pick3dContextOf(s));
        };
      }
      live.set(item.id, pick);
      const selected = item.id === selectedOpeningId;
      const k = kept.current.get(item.id);
      if (k && k.bodyKey === item.bodyKey && k.parts === item.parts && k.renoTint === renoTint && k.selected === selected && k.angle === smoothAngle3d) {
        liveKept.set(item.id, k);
        for (const it of k.out) out.push(it);
        continue;
      }
      const mine: PartItem[] = [];
      liveKept.set(item.id, { bodyKey: item.bodyKey, parts: item.parts, renoTint, selected, angle: smoothAngle3d, out: mine });
      for (const p of item.parts)
        mine.push({
          key: `${item.id}|${p.key}`,
          body: openingPartBody(p, smoothAngle3d),
          color: p.color,
          opacity: p.opacity ?? 1,
          ...(p.texture ? { texture: p.texture } : {}),
          ...(p.surface ? { surface: p.surface } : {}),
          metalness: p.metalness,
          roughness: p.roughness,
          renoTint,
          position: item.position,
          rotation: item.rotation,
          scale: item.scale,
          selected,
          pick,
        });
      for (const it of mine) out.push(it);
    }
    picks.current = live;
    kept.current = liveKept;
    return out;
  }, [items, selectedOpeningId, smoothAngle3d]);
  // Stage 17: every part through one batch sync, as walls and extrusions do.
  // Before, each opening mounted a component and each part a SolidMesh, which
  // with the bucket entries was the largest part of what a 3D tile added to
  // the JS heap at 10x (a sampling heap profile, build log stage 17).
  const own = useBatchSync('openings', parts, style);
  return (
    <>
      {own.map((it) => (
        <SolidMesh
          key={it.key}
          body={it.body}
          color={it.color}
          opacity={it.opacity}
          metalness={it.metalness}
          roughness={it.roughness}
          texture={it.texture}
          surface={it.surface}
          renoTint={it.renoTint}
          position={it.position as [number, number, number]}
          rotation={it.rotation as [number, number, number]}
          scale={it.scale as [number, number, number]}
          selected={it.selected}
          pick={it.pick}
          batch
        />
      ))}
      {items.map(({ item }) => (item.lines.length >= 6 ? <OpeningLines key={item.id} item={item} /> : null))}
    </>
  );
};
