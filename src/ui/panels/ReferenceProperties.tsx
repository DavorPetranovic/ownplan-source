/**
 * Properties of a selected **underlay** (a PDF page, an image or a DXF drawing
 * in a 2D drawing; Dev Note 29b1670f): the values the retired References panel
 * had. Name in the header; the source (the file, when the name does not
 * already say it, and a DXF's parse status) on its card; X, Y, Scale and Rotation under Position; Opacity under Display.
 * Its verbs are on its palette (palette/ReferenceActions.tsx).
 */
import { DEFAULT_PLACEMENT, drawsAsVector, type Id } from '@core/index';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { isPdfPage } from '@state/pdfReference';
import { NumberInput } from '../NumberInput';
import { GestureRange } from '../GestureInput';
import { PropCard } from './PropCard';
import type { KindPanelEntry, KindPanelProps } from './kinds/types';

/** Human-readable byte size. */
export const formatSize = (bytes?: number): string => {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/** What an underlay is, in a few words ("PDF page", "Image", "DXF drawing"). */
export const underlayKindLabel = (r: { kind: string; mimeType?: string; fileName?: string; page?: number }): string =>
  r.kind === 'dxf'
    ? 'DXF drawing'
    : r.kind === 'pdf' && r.page != null
      ? 'PDF page'
      : r.kind === 'image'
        ? isPdfPage(r)
          ? 'PDF page (picture)'
          : 'Image'
        : r.kind.toUpperCase();

/** A vector underlay's parse status: entities drawn, and the entity types not drawn yet (a PDF page: paths and texts, images). */
const DxfStatus = ({ id, what, picture }: { id: Id; what: string; picture?: boolean }) => {
  const entry = useDxfDrawings((s) => s.entries[id]);
  if (!entry || entry.status === 'loading') return <div className="muted small">Reading…</div>;
  // A vector PDF page whose file is not on this device draws the picture saved with it.
  if (entry.status === 'error' && picture)
    return <div className="muted small">Shown as a picture: the PDF is not on this device.</div>;
  if (entry.status === 'error') return <div className="danger small">{entry.error ?? `Couldn't read the ${what}`}</div>;
  const p = entry.prepared;
  if (!p) return null;
  const breakdown = Object.entries(p.skipped).sort((a, b) => b[1] - a[1]);
  return (
    <div className="muted small">
      {p.renderedCount} of {p.entityCount} {what === 'PDF' ? 'items' : 'entities'} drawn
      {breakdown.length > 0 && (
        <div title={what === 'PDF' ? 'Kept out of the line work' : 'Entity types not drawn yet'}>Not drawn: {breakdown.map(([type, n]) => `${type} ${n}`).join(' · ')}</div>
      )}
    </div>
  );
};

const NameInput = ({ id }: { id: Id }) => {
  const r = useStore((s) => s.model.references[id] ?? null);
  const renameReference = useStore((s) => s.renameReference);
  if (!r) return null;
  return (
    <input
      type="text"
      className="prop-head-name"
      aria-label="Name"
      title="Name"
      key={`${r.id}:${r.name}`}
      defaultValue={r.name}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && v !== r.name) renameReference(r.id, v);
        else e.target.value = r.name;
      }}
    />
  );
};

const SourceCard = ({ id }: { id: Id }) => {
  const r = useStore((s) => s.model.references[id] ?? null);
  if (!r) return null;
  // The file name only when the header name does not already say it (a PDF
  // page is named "<file>, page N"); pixel and byte size stay in its tooltip.
  const fileShown = !!r.fileName && !r.name.startsWith(r.fileName);
  const details = [r.image && !drawsAsVector(r) ? `${r.image.width} × ${r.image.height} px` : '', formatSize(r.size)].filter(Boolean).join(' · ');
  return (
    <PropCard title={underlayKindLabel(r)} icon="place">
      {fileShown && (
        <p className="muted small" title={details || undefined}>
          {r.fileName}
        </p>
      )}
      {drawsAsVector(r) && <DxfStatus id={r.id} what={r.kind === 'pdf' ? 'PDF' : 'DXF'} picture={!!r.image} />}
      {!drawsAsVector(r) && !r.image && <div className="muted small">Not drawn: no picture in this file.</div>}
    </PropCard>
  );
};

/** A placement value as shown: two decimals, or four significant figures below 1. */
export const shownNumber = (v: number): number => (Math.abs(v) >= 1 || v === 0 ? Math.round(v * 100) / 100 : Number(v.toPrecision(4)));

const Num = ({ label, value, step, title, onCommit }: { label: string; value: number; step: number; title?: string; onCommit: (v: number) => void }) => (
  <label className="settings-field" title={title}>
    <span>{label}</span>
    {/* Shown rounded (a PDF page's mm per pixel is a long decimal); the stored value stays exact. */}
    <NumberInput aria-label={label} step={step} value={shownNumber(value)} exact={value} onCommit={onCommit} />
  </label>
);

const PositionFields = ({ id }: { id: Id }) => {
  const r = useStore((s) => s.model.references[id] ?? null);
  const setReferencePlacement = useStore((s) => s.setReferencePlacement);
  const rotateReferenceAround = useStore((s) => s.rotateReferenceAround);
  if (!r) return null;
  const p = r.placement ?? DEFAULT_PLACEMENT;
  return (
    <>
      <Num label="X" value={p.x} step={10} onCommit={(x) => setReferencePlacement(id, { x })} />
      <Num label="Y" value={p.y} step={10} onCommit={(y) => setReferencePlacement(id, { y })} />
      <Num
        label="Scale"
        value={p.scale}
        step={0.1}
        title={r.image && !drawsAsVector(r) ? 'Model mm per image pixel' : 'Model mm per drawing unit'}
        onCommit={(scale) => setReferencePlacement(id, { scale })}
      />
      {/* Rotation pivots about the drawing's origin (0,0), so X and Y follow the arc. */}
      <Num label="Rotation" value={p.rotation} step={5} onCommit={(rot) => rotateReferenceAround(id, [0, 0], rot - p.rotation)} />
    </>
  );
};

const OpacityField = ({ id }: { id: Id }) => {
  const opacity = useStore((s) => s.model.references[id]?.opacity ?? 0.9);
  const setReferenceOpacity = useStore((s) => s.setReferenceOpacity);
  return (
    <label className="settings-field" title="Underlay opacity">
      <span>Opacity</span>
      {/* Live while dragging, one undo step per drag. */}
      <GestureRange
        aria-label="Opacity"
        gestureKey={`reference-opacity:${id}`}
        min={0.05}
        max={1}
        step={0.05}
        value={opacity}
        onValue={(v) => setReferenceOpacity(id, v)}
      />
    </label>
  );
};

const ReferencePanel = ({ id, slot }: KindPanelProps) => {
  switch (slot) {
    case 'name':
      return <NameInput id={id} />;
    case 'head':
      return <SourceCard id={id} />;
    case 'position':
      return <PositionFields id={id} />;
    case 'displayLead':
      return <OpacityField id={id} />;
    default:
      return null;
  }
};

export const referencePanel: KindPanelEntry = {
  Panel: ReferencePanel,
  slots: (m, id) => {
    const r = m.references[id];
    if (!r) return [];
    const placed = drawsAsVector(r) || !!r.image;
    return ['name', 'head', ...(placed ? (['position'] as const) : []), ...(r.image && !drawsAsVector(r) ? (['displayLead'] as const) : [])];
  },
  summary: (m, id) => (m.references[id] ? '1 underlay' : null),
};
