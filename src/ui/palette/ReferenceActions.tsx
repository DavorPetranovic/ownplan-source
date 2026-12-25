/**
 * Palette of a selected **underlay** (a PDF page, an image or a DXF drawing in
 * a 2D drawing; Dev Note 29b1670f): verbs only. Move is the shared Move (base
 * point, then destination, typed X / Y). Set origin, Rotate, Crop (or Redraw
 * crop), Add hole, Clear crop and Delete are the verbs the retired References
 * panel had; the running one is highlighted and the underlay stays selected.
 * Add area / Subtract area are the shared region draw on a `referenceCrop`
 * RegionTarget (the crop, else the underlay's frame, unioned with or carved by
 * the drawn shape; a result in pieces is refused), as on a fill.
 * Its boundary is edited by its parts, as a fill's outline: picked by an edge
 * or a corner, the underlay opens that part's palette
 * (ReferenceBoundaryActions). Its values (placement, opacity, source) are in
 * Properties (panels/ReferenceProperties.tsx).
 */
import { drawsAsVector, underlayRings } from '@core/index';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { MoveControls } from './shared';
import { ReferenceEdgeActions, ReferenceVertexActions } from './ReferenceBoundaryActions';
import { PalHead } from './PalHead';

export const ReferenceActions = ({
  referenceId,
  ring,
  edge,
  vertex,
}: {
  referenceId: string;
  ring?: number;
  edge?: number;
  vertex?: number;
}) => {
  if (ring !== undefined && vertex !== undefined) return <ReferenceVertexActions referenceId={referenceId} ring={ring} vertex={vertex} />;
  if (ring !== undefined && edge !== undefined) return <ReferenceEdgeActions referenceId={referenceId} ring={ring} edge={edge} />;
  return <WholeReferenceActions referenceId={referenceId} />;
};

const WholeReferenceActions = ({ referenceId }: { referenceId: string }) => {
  const reference = useStore((s) => s.model.references[referenceId] ?? null);
  const startMoveReference = useStore((s) => s.startMoveReference);
  const startSetOrigin = useStore((s) => s.startSetOrigin);
  const startRotateRef = useStore((s) => s.startRotateRef);
  const startCrop = useStore((s) => s.startCrop);
  const startCropHole = useStore((s) => s.startCropHole);
  const clearReferenceClip = useStore((s) => s.clearReferenceClip);
  const deleteReference = useStore((s) => s.deleteReference);
  const closePalette = useStore((s) => s.closePalette);
  const moving = useStore((s) => s.move?.target.kind === 'reference' && s.move.target.id === referenceId);
  const settingOrigin = useStore((s) => s.setOrigin?.referenceId === referenceId);
  const rotating = useStore((s) => s.rotateRef?.referenceId === referenceId);
  const cropStage = useStore((s) => (s.crop?.referenceId === referenceId ? s.crop.stage : null));
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  // A vector underlay's drawn bounds (its frame while it has no crop) come from the device's DXF store.
  const bounds = useDxfDrawings((s) => {
    const e = s.entries[referenceId];
    return e?.status === 'ready' ? (e.prepared?.bounds ?? undefined) : undefined;
  });
  if (!reference) return null;
  // A running Move takes over the palette with the shared base point / X / Y controls.
  if (moving) return <MoveControls label="underlay" />;
  const isImage = reference.kind === 'image' && !!reference.image;
  const placeable = drawsAsVector(reference) || isImage;
  const hasClip = !!reference.clip;
  const holes = reference.clip?.holes.length ?? 0;
  // Add / Subtract area start from the crop, else the frame: off until the frame is known.
  const areaReady = !!underlayRings(reference, bounds ? { bounds } : null);
  const areaTarget = { kind: 'referenceCrop' as const, id: reference.id, ...(bounds ? { bounds } : {}) };
  const notReady = 'The underlay has not loaded yet';
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{reference.name}</span>
        <span className="palette-note" title="Tab over an edge to edit it">
          {!hasClip ? 'Underlay' : holes === 0 ? 'Cropped' : `${holes} hole${holes > 1 ? 's' : ''}`}
        </span>
      </PalHead>
      <PalRow>
        {placeable && (
          <>
            <PalBtn
              icon="move"
              label="Move"
              title="Move: pick a base point, then the destination"
              onClick={() => startMoveReference(reference.id)}
            />
            <PalBtn
              icon="anchor"
              label="Set origin"
              title="Set origin: pick a point on the underlay, it moves to the drawing's origin (0,0)"
              active={settingOrigin}
              onClick={() => startSetOrigin(reference.id)}
            />
            <PalBtn
              icon="rotate"
              label="Rotate"
              title="Rotate: click a pivot, a start line, then the angle"
              active={rotating}
              onClick={() => startRotateRef(reference.id)}
            />
            <PalBtn
              icon="crop"
              label={hasClip ? 'Redraw crop' : 'Crop'}
              title="Crop: draw a polygon, only what is inside shows"
              active={cropStage === 'outer'}
              onClick={() => startCrop(reference.id)}
            />
            {hasClip && (
              <PalBtn
                icon="hole"
                label="Add hole"
                title="Cut a hole out of the crop"
                active={cropStage === 'hole'}
                onClick={() => startCropHole(reference.id)}
              />
            )}
            <PalBtn
              icon="areaAdd"
              label="Add area"
              title={areaReady ? 'Add area: draw a shape overlapping the underlay to merge it in' : notReady}
              disabled={!areaReady}
              onClick={() => startRegionAdd(areaTarget)}
            />
            <PalBtn
              icon="areaSubtract"
              label="Subtract area"
              title={areaReady ? 'Subtract area: draw a shape overlapping the underlay to carve it out' : notReady}
              disabled={!areaReady}
              onClick={() => startRegionSubtract(areaTarget)}
            />
            {hasClip && (
              <PalBtn
                icon="cropClear"
                label="Clear crop"
                title="Clear crop: show the whole underlay"
                onClick={() => clearReferenceClip(reference.id)}
              />
            )}
          </>
        )}
        <PalFill />
        <PalDelete
          label="Delete underlay"
          onClick={() => {
            deleteReference(reference.id);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
