/**
 * Floating **3D Styles** window (Options ▸ 3D Styles…). Master-detail like
 * the Renovation editor: the left list holds the **Global default** (the
 * localStorage display prefs) plus the named, model-stored **style presets**;
 * the right side edits the selected entry's parameters — face style
 * (by-material / white / transparent / wireframe), crease edges + thickness,
 * the smooth angle, shadows, and its light (LightFields3D.tsx). The quality
 * beside the global default belongs to this browser and wins over every style.
 *
 * Presets are *applied* elsewhere, renovation-style: the status-bar "3D"
 * picker activates one for the viewport, and a View's settings assign one per
 * view (restored on activation). The list marks the currently displayed entry
 * with ●. A new preset snapshots the selected entry's effective values.
 */
import { useEffect, useState } from 'react';
import { resolveLight3d, type Style3D, type StyleLight3D } from '@core/index';
import { useStore } from '@state/store';
import {
  useDisplayPrefs,
  EDGE_WIDTH_3D_MIN,
  EDGE_WIDTH_3D_MAX,
  SMOOTH_ANGLE_3D_MIN,
  SMOOTH_ANGLE_3D_MAX,
  type FaceStyle3D,
} from '@state/displayPrefs';
import { resolveStyle3d, type ResolvedStyle3D } from '../../render/style3d';
import { qualityOfGpu, useLight3dPrefs, type QualityChoice3D } from '@state/realLight';
import { useVegetation3d } from '@state/vegetation3d';
import { FloatingPalette } from '../FloatingPalette';
import { GestureRange } from '../GestureInput';
import { LightFields3D } from './LightFields3D';

/** List selection: the global-default pseudo entry, or a preset id. */
const GLOBAL = 'global';

export const Styles3DWindow = ({ onClose }: { onClose: () => void }) => {
  const presets = useStore((s) => s.model.styles3d);
  const activeStyle3dId = useStore((s) => s.activeStyle3dId);
  const addStyle3dPreset = useStore((s) => s.addStyle3dPreset);
  const updateStyle3dPreset = useStore((s) => s.updateStyle3dPreset);
  const deleteStyle3dPreset = useStore((s) => s.deleteStyle3dPreset);

  const prefs: ResolvedStyle3D = {
    faceStyle: useDisplayPrefs((s) => s.faceStyle3d),
    edges: useDisplayPrefs((s) => s.edges3d),
    edgeWidth: useDisplayPrefs((s) => s.edgeWidth3d),
    smoothAngle: useDisplayPrefs((s) => s.smoothAngle3d),
    shadows: useDisplayPrefs((s) => s.shadows3d),
    light: useLight3dPrefs((s) => s.light),
  };
  const setFaceStyle3d = useDisplayPrefs((s) => s.setFaceStyle3d);
  const setEdges3d = useDisplayPrefs((s) => s.setEdges3d);
  const setEdgeWidth3d = useDisplayPrefs((s) => s.setEdgeWidth3d);
  const setSmoothAngle3d = useDisplayPrefs((s) => s.setSmoothAngle3d);
  const setShadows3d = useDisplayPrefs((s) => s.setShadows3d);
  const shadowsAutoOff = useDisplayPrefs((s) => s.shadowsAutoOff);
  const shadowsToggled = useDisplayPrefs((s) => s.shadowsToggled);
  const { quality, setQuality, gpu, setLight } = useLight3dPrefs();
  const plants = useVegetation3d();

  const [selectedId, setSelectedId] = useState<string>(GLOBAL);
  // Keep the selection valid as presets are deleted.
  useEffect(() => {
    if (selectedId !== GLOBAL && !presets[selectedId]) setSelectedId(GLOBAL);
  }, [presets, selectedId]);

  const preset = selectedId === GLOBAL ? null : presets[selectedId];
  // What the controls display: a preset's fields resolved against the globals.
  const style = resolveStyle3d(preset ?? undefined, prefs);
  const wireframe = style.faceStyle === 'wireframe';
  // A realistic view draws no outlines.
  const real = resolveLight3d(style.light).on;

  // Route an edit: into the selected preset, or into the global display prefs.
  const apply = (patch: Partial<Style3D>) => {
    // Stage 17: any shadow toggle ends an automatic suspension (the user's choice wins).
    if (patch.shadows !== undefined) shadowsToggled();
    if (preset) {
      updateStyle3dPreset(preset.id, patch);
      return;
    }
    if (patch.faceStyle !== undefined) setFaceStyle3d(patch.faceStyle);
    if (patch.edges !== undefined) setEdges3d(patch.edges);
    if (patch.edgeWidth !== undefined) setEdgeWidth3d(patch.edgeWidth);
    if (patch.smoothAngle !== undefined) setSmoothAngle3d(patch.smoothAngle);
    if (patch.shadows !== undefined) setShadows3d(patch.shadows);
  };

  // The light is one block: a style that edits a part of it keeps the whole of what it shows.
  const applyLight = (patch: StyleLight3D) => {
    if (patch.on && !style.shadows) apply({ shadows: true });
    if (preset) updateStyle3dPreset(preset.id, { light: { ...style.light, ...patch } });
    else setLight(patch);
  };

  /** ● marks the style the 3D preview currently displays through. */
  const isDisplayed = (id: string): boolean => (activeStyle3dId ?? GLOBAL) === id;

  return (
    <FloatingPalette
      title="3D Styles"
      storageKey="cadd.styles3dWindow.rect"
      defaultRect={{ x: 340, y: 140, w: 480, h: 520 }}
      minW={400}
      minH={320}
      onClose={onClose}
    >
      <div className="lines-editor">
        {/* Master: Global default + the named presets. */}
        <div className="lines-list">
          <button
            className={`lines-list-item${selectedId === GLOBAL ? ' active' : ''}`}
            onClick={() => setSelectedId(GLOBAL)}
            title="The default 3D style (per browser, not saved in the project)"
          >
            <span className="lines-list-name">Global default{isDisplayed(GLOBAL) ? ' ●' : ''}</span>
          </button>
          {Object.values(presets).map((p) => (
            <button
              key={p.id}
              className={`lines-list-item${p.id === selectedId ? ' active' : ''}`}
              onClick={() => setSelectedId(p.id)}
              title={p.name}
            >
              <span className="lines-list-name">
                {p.name}
                {isDisplayed(p.id) ? ' ●' : ''}
              </span>
            </button>
          ))}
          <button
            className="param-add-btn lines-add"
            onClick={() => setSelectedId(addStyle3dPreset(undefined, { ...style }))}
            title="Add a style preset (starts from the selected style's values)"
          >
            + Style
          </button>
        </div>

        {/* Detail: the selected style's parameters. */}
        <div className="lines-detail">
          {preset ? (
            <label className="settings-field">
              <span>Name</span>
              <input
                type="text"
                key={preset.id}
                defaultValue={preset.name}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== preset.name) updateStyle3dPreset(preset.id, { name: v });
                  else e.target.value = preset.name;
                }}
              />
            </label>
          ) : (
            <p className="muted small">
              The style used when no preset is active. Pick presets in the status bar (3D) or per view.
            </p>
          )}

          <label className="settings-field">
            <span title="How 3D solid faces are painted">Face style</span>
            <select value={style.faceStyle} onChange={(e) => apply({ faceStyle: e.target.value as FaceStyle3D })}>
              <option value="by-material">By material</option>
              <option value="white">White</option>
              <option value="transparent">Transparent</option>
              <option value="wireframe">Wireframe</option>
            </select>
          </label>

          {(!real || wireframe) && (
            <>
              <label className="settings-field">
                <span title="Outline sharp edges of 3D solids (wireframe always shows them)">Edges</span>
                <input
                  type="checkbox"
                  checked={style.edges || wireframe}
                  disabled={wireframe}
                  onChange={(e) => apply({ edges: e.target.checked })}
                />
              </label>

              <label className="settings-field">
                <span title="On-screen thickness of 3D edge lines, in pixels">Edge thickness</span>
                <span className="settings-inline">
                  <GestureRange
                    gestureKey={`style3d-edge-width:${selectedId}`}
                    min={EDGE_WIDTH_3D_MIN}
                    max={EDGE_WIDTH_3D_MAX}
                    step={0.5}
                    value={style.edgeWidth}
                    onValue={(v) => apply({ edgeWidth: v })}
                  />
                  <span className="muted small">{style.edgeWidth.toFixed(1)} px</span>
                </span>
              </label>
            </>
          )}

          <label className="settings-field">
            <span title="Edges sharper than this angle get outlined (and shade with a hard crease); smoother ones — curved surfaces — stay smooth and unlined">
              Smooth angle
            </span>
            <span className="settings-inline">
              <GestureRange
                gestureKey={`style3d-smooth-angle:${selectedId}`}
                min={SMOOTH_ANGLE_3D_MIN}
                max={SMOOTH_ANGLE_3D_MAX}
                step={1}
                value={style.smoothAngle}
                onValue={(v) => apply({ smoothAngle: v })}
              />
              <span className="muted small">{style.smoothAngle}°</span>
            </span>
          </label>

          <label className="settings-field">
            <span title="Sun shadows in the 3D view (costs performance)">Shadows</span>
            <input type="checkbox" checked={style.shadows && (real || !shadowsAutoOff)} onChange={(e) => apply({ shadows: e.target.checked })} />
          </label>

          <LightFields3D id={selectedId} light={style.light} onChange={applyLight} />

          {!preset && (
            <label className="settings-field">
              <span title="Automatic adjusts detail while you navigate or edit. Pause to see full resolution.">Quality</span>
              <select value={quality} onChange={(e) => setQuality(e.target.value as QualityChoice3D)}>
                <option value="auto">Automatic ({qualityOfGpu(gpu) === 'high' ? 'High' : 'Laptop'} at rest)</option>
                <option value="high">High</option>
                <option value="laptop">Laptop</option>
              </select>
            </label>
          )}
          {!preset && (
            <label className="settings-field">
              <span title="Plants, lawns and meadows with leaves and blades, or as simple bodies">Plants</span>
              <select value={plants.detailed ? 'detailed' : 'simple'} onChange={(e) => plants.setDetailed(e.target.value === 'detailed')}>
                <option value="detailed">Detailed</option>
                <option value="simple">Simple</option>
              </select>
            </label>
          )}
          {!preset && plants.detailed && (
            <label className="settings-field">
              <span title="Moves plants and grass; the 3D view then draws all the time">Wind</span>
              <span className="settings-inline">
                <GestureRange gestureKey="plants3d-wind" aria-label="Wind" min={0} max={1} step={0.05} value={plants.wind} onValue={plants.setWind} />
                <span className="muted small">{plants.wind ? `${Math.round(plants.wind * 100)} %` : 'Off'}</span>
              </span>
            </label>
          )}

          {preset && (
            <label className="settings-field">
              <span />
              <button
                className="param-del danger"
                title="Delete this preset (views using it fall back to the global default)"
                onClick={() => deleteStyle3dPreset(preset.id)}
              >
                Delete style
              </button>
            </label>
          )}
        </div>
      </div>
    </FloatingPalette>
  );
};
