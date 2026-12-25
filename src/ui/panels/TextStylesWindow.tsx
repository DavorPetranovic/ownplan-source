/**
 * Floating **Text Styles** editor (Options ▸ Text Styles). Define + edit the
 * reusable text styles (name, height in model mm, colour, font, bold/italic) that
 * the text tool and text annotations draw with. The name field shows the style's
 * face, so the list previews each font. The seeded "Default" style can be
 * edited but not deleted. Drag/resize/persist chrome comes from FloatingPalette.
 */
import { useStore } from '@state/store';
import { DEFAULT_TEXT_STYLE_ID, TEXT_FONTS, cssFontFamily, fontOf, type TextFont } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';
import { GestureColor } from '../GestureInput';

export const TextStylesWindow = ({ onClose }: { onClose: () => void }) => {
  const textStyles = useStore((s) => s.model.textStyles);
  const addTextStyle = useStore((s) => s.addTextStyle);
  const updateTextStyle = useStore((s) => s.updateTextStyle);
  const deleteTextStyle = useStore((s) => s.deleteTextStyle);

  return (
    <FloatingPalette
      title="Text Styles"
      storageKey="cadd.textStylesWindow.rect"
      defaultRect={{ x: 380, y: 150, w: 380, h: 320 }}
      onClose={onClose}
    >
      {Object.values(textStyles).map((st) => {
        const isDefault = st.id === DEFAULT_TEXT_STYLE_ID;
        return (
          <div className="pen-row" key={st.id}>
            <GestureColor
              gestureKey={`text-style-color:${st.id}`}
              className="pen-swatch"
              value={st.color}
              title="Text colour"
              onValue={(v) => updateTextStyle(st.id, { color: v })}
            />
            <input
              key={st.name}
              className="space-name"
              defaultValue={st.name}
              title="Style name"
              style={{ fontFamily: cssFontFamily(st), fontWeight: st.bold ? 700 : undefined, fontStyle: st.italic ? 'italic' : undefined }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== st.name) updateTextStyle(st.id, { name: v });
                else e.target.value = st.name;
              }}
            />
            <NumberInput
              className="pen-weight"
              min={10}
              step={10}
              value={Math.round(st.height)}
              exact={st.height}
              title="Text height (model mm)"
              onCommit={(v) => v > 0 && updateTextStyle(st.id, { height: v })}
            />
            <select
              value={fontOf(st)}
              title="Font (Sans, Serif and Mono print as Helvetica, Times and Courier)"
              onChange={(e) => updateTextStyle(st.id, { font: e.target.value as TextFont })}
            >
              {TEXT_FONTS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <button
              className={`tool-btn${st.bold ? ' active' : ''}`}
              title="Bold"
              style={{ fontWeight: 700 }}
              onClick={() => updateTextStyle(st.id, { bold: !st.bold })}
            >
              B
            </button>
            <button
              className={`tool-btn${st.italic ? ' active' : ''}`}
              title="Italic"
              style={{ fontStyle: 'italic' }}
              onClick={() => updateTextStyle(st.id, { italic: !st.italic })}
            >
              I
            </button>
            <button
              className="param-del danger"
              disabled={isDefault}
              title={isDefault ? 'The default style cannot be deleted' : 'Delete text style'}
              onClick={() => deleteTextStyle(st.id)}
            >
              {'×'}
            </button>
          </div>
        );
      })}
      <div className="pen-row pen-add">
        <button className="param-add-btn" onClick={() => addTextStyle()} title="Add a text style">
          + Text Style
        </button>
      </div>
    </FloatingPalette>
  );
};
