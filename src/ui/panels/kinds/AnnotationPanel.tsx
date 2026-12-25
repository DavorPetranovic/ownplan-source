/** Properties of a text note, an associative dimension or a schedule. */
import { NumberInput } from '../../NumberInput';
import { DEFAULT_DIM_STYLE_ID, DIMENSION_DEFAULT_OFFSET, hasRuns, isKitAnno, TEXT_BG_PAD_MM } from '@core/index';
import { KitHeadCard, LeadersCard } from './KitAnnotationCards';
import { useStore } from '@state/store';
import { NOTE_FIELD_HINT } from '@ui/TextControls';
import { PropCard } from '../PropCard';
import { LayerOptions } from './shared';
import { ScheduleCard } from './ScheduleCard';
import type { KindPanelEntry, KindPanelProps } from './types';
import { SiteMarkHead, SiteMarkLayer } from './SiteMarkPanel';

/** What an `<input type="text">` shows of a value: the browser strips its line breaks. */
export const oneLine = (text: string): string => text.replace(/[\r\n]/g, '');

const AnnotationPanel = ({ id, slot }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const updateText = useStore((s) => s.updateText);
  const setTextStyleId = useStore((s) => s.setTextStyleId);
  const setTextSpace = useStore((s) => s.setTextSpace);
  const setTextHeight = useStore((s) => s.setTextHeight);
  const setDimensionStyle = useStore((s) => s.setDimensionStyle);
  const setDimensionTextStyle = useStore((s) => s.setDimensionTextStyle);
  const setDimensionOffset = useStore((s) => s.setDimensionOffset);
  const setDimensionLayer = useStore((s) => s.setDimensionLayer);
  const setTextBackground = useStore((s) => s.setTextBackground);
  const setTextFrame = useStore((s) => s.setTextFrame);
  const setDimensionTextBackground = useStore((s) => s.setDimensionTextBackground);
  const toggleResourceWindow = useStore((s) => s.toggleResourceWindow);
  const anno = model.annotations[id];
  const textAnno = anno && anno.kind === 'text' ? anno : null;
  const dimAnno = anno && anno.kind === 'dimension' ? anno : null;
  const textStyles = Object.values(model.textStyles);
  const dimStyles = Object.values(model.dimStyles);
  // Site marks (v104) have their own card.
  if (anno && anno.kind === 'siteMark') {
    if (slot === 'head') return <SiteMarkHead anno={anno} />;
    if (slot === 'displayTail') return <SiteMarkLayer anno={anno} />;
    return null;
  }

  if (slot === 'head' && anno?.kind === 'schedule') return <ScheduleCard id={id} />;
  // The annotation kit (v97): its own card, then the leaders card.
  if (slot === 'head' && anno && isKitAnno(anno))
    return (
      <>
        <KitHeadCard anno={anno} />
        <LeadersCard anno={anno} />
      </>
    );
  if (slot === 'afterPosition' && textAnno) return <LeadersCard anno={textAnno} />;

  if (slot === 'head' && textAnno)
    return (
      <PropCard title="Text" icon="text">
        <label className="settings-field">
          <span>Text</span>
          <input
            type="text"
            key={`${textAnno.id}-text`}
            defaultValue={textAnno.text}
            title={NOTE_FIELD_HINT}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            onBlur={(e) => {
              // A one-line field drops the note's line breaks from what it shows:
              // a blur with nothing typed must not write that back over them.
              if (e.target.value === oneLine(textAnno.text)) return;
              const v = e.target.value.trim();
              if (v && v !== textAnno.text) updateText(textAnno.id, v);
              else e.target.value = textAnno.text;
            }}
          />
        </label>
        <label className="settings-field">
          {/* A note with styled words: this is the style of its unstyled words. */}
          <span>{hasRuns(textAnno) ? 'Base style' : 'Style'}</span>
          <select
            value={textAnno.styleId ?? textStyles[0]?.id ?? ''}
            title={hasRuns(textAnno) ? 'Style of the words with no style of their own; styled words keep theirs (Edit text)' : undefined}
            onChange={(e) => setTextStyleId(textAnno.id, e.target.value)}
          >
            {textStyles.map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>
        </label>
        <label className="settings-field">
          <span>Size in</span>
          <select value={textAnno.space ?? 'model'} onChange={(e) => setTextSpace(textAnno.id, e.target.value as 'model' | 'paper')}>
            <option value="model">Model (constant size)</option>
            <option value="paper">Paper (sized by drawing scale)</option>
          </select>
        </label>
        <label className="settings-field">
          <span>Height</span>
          <NumberInput
            min={10}
            step={10}
            placeholder="from style"
            value={textAnno.height ?? null}
            title="Per-instance text height in mm (blank = from the style)"
            onCommit={(v) => setTextHeight(textAnno.id, v)}
            onCommitEmpty={() => setTextHeight(textAnno.id, null)}
          />
        </label>
        <label className="settings-field">
          <span>Background</span>
          <input
            type="checkbox"
            checked={textAnno.background === true}
            title="Hide the fills, hatches and lines under the note"
            onChange={(e) => setTextBackground(textAnno.id, e.target.checked)}
          />
        </label>
        {textAnno.background === true && (
          <label className="settings-field">
            <span>Margin</span>
            <NumberInput
              min={0}
              step={0.5}
              placeholder={String(TEXT_BG_PAD_MM)}
              value={textAnno.backgroundPadding ?? null}
              title="Background margin round the text, in paper mm (blank = default)"
              onCommit={(v) => setTextBackground(textAnno.id, true, v)}
              onCommitEmpty={() => setTextBackground(textAnno.id, true, null)}
            />
          </label>
        )}
        {textAnno.boxProfileId && (
          <label className="settings-field">
            <span>Frame</span>
            <input
              type="checkbox"
              checked={textAnno.frame === true}
              title="Draw and print the box outline (off: it shows only while the note is selected)"
              onChange={(e) => setTextFrame(textAnno.id, e.target.checked)}
            />
          </label>
        )}
      </PropCard>
    );

  if (slot === 'head' && dimAnno)
    return (
      <PropCard title="Dimension" icon="dimension">
        <label className="settings-field">
          <span>Dim style</span>
          <select
            value={dimAnno.styleId ?? ''}
            title="Dimension style (line / leader / tick graphics) — edit them in Options ▸ Dimension Styles"
            onChange={(e) => setDimensionStyle(dimAnno.id, e.target.value || null)}
          >
            <option value="">Default</option>
            {dimStyles
              .filter((st) => st.id !== DEFAULT_DIM_STYLE_ID)
              .map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name}
                </option>
              ))}
          </select>
        </label>
        <label className="settings-field">
          <span>Text style</span>
          <select
            value={dimAnno.textStyleId ?? ''}
            title="Text style for the number (blank = from the dimension style)"
            onChange={(e) => setDimensionTextStyle(dimAnno.id, e.target.value || null)}
          >
            <option value="">From dim style</option>
            {textStyles.map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>
        </label>
        <label className="settings-field">
          <span>Offset</span>
          <NumberInput
            step={50}
            value={Math.round(dimAnno.offset ?? DIMENSION_DEFAULT_OFFSET)}
            exact={dimAnno.offset ?? DIMENSION_DEFAULT_OFFSET}
            title="Perpendicular clearance of the dimension line from the measured points (mm) — or just drag the line"
            onCommit={(v) => setDimensionOffset(dimAnno.id, v)}
          />
        </label>
        <label className="settings-field">
          <span>Background</span>
          <input
            type="checkbox"
            checked={dimAnno.textBackground === true}
            title="Hide what lies under the number"
            onChange={(e) => setDimensionTextBackground(dimAnno.id, e.target.checked)}
          />
        </label>
        <label className="settings-field">
          <span />
          <button type="button" className="settings-subaction" onClick={() => toggleResourceWindow('dimStyles')}>
            Edit dimension styles…
          </button>
        </label>
      </PropCard>
    );

  const layered = dimAnno ?? textAnno ?? (anno && isKitAnno(anno) ? anno : null);
  if (slot === 'displayTail' && layered)
    return (
      <label className="settings-field">
        <span>Layer</span>
        <select
          value={layered.layerId ?? ''}
          title="Organizational layer: hiding the layer hides this dimension or note"
          onChange={(e) => setDimensionLayer(layered.id, e.target.value || null)}
        >
          <option value="">No layer</option>
          <LayerOptions />
        </select>
      </label>
    );
  return null;
};

const textOrDim = (kind: string | undefined) => kind === 'text' || kind === 'dimension' || kind === 'siteMark';

const KIT_SUMMARY: Record<string, string> = {
  keynote: '1 keynote',
  legend: '1 legend',
  revisionCloud: '1 revision cloud',
  elementTag: '1 tag',
};

export const annotationPanel: KindPanelEntry = {
  Panel: AnnotationPanel,
  // Area labels and legacy tags have no Properties of their own yet; a schedule has its card (v103).
  slots: (m, id) => {
    const a = m.annotations[id];
    if (a?.kind === 'text') return ['head', 'afterPosition', 'displayTail'];
    if (textOrDim(a?.kind) || isKitAnno(a)) return ['head', 'displayTail'];
    if (a?.kind === 'schedule') return ['head'];
    return [];
  },
  summary: (m, id) => {
    const k = m.annotations[id]?.kind;
    return k === 'text' ? '1 text' : k === 'dimension' ? '1 dimension' : k === 'siteMark' ? '1 site mark' : k === 'schedule' ? '1 schedule' : (k && KIT_SUMMARY[k]) || null;
  },
};
