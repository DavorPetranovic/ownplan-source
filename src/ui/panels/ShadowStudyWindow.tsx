/**
 * Floating **Shadow Study** window (View ▸ Shadow Study…, gap G21): the site's
 * latitude, longitude and UTC offset, true north, the live overlay's date and
 * switch, and the button that makes the council set (21 June at 9 am, 12 noon
 * and 3 pm as three plans on a new sheet).
 */
import { useMemo } from 'react';
import { projectSite, projectTrueNorth } from '@core/index';
import { useStore } from '@state/store';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

const pad2 = (n: number) => String(n).padStart(2, '0');

export const ShadowStudyWindow = ({ onClose }: { onClose: () => void }) => {
  const docSettings = useStore((s) => s.model.docSettings);
  const site = useMemo(() => projectSite({ docSettings }), [docSettings]);
  const trueNorth = useStore((s) => projectTrueNorth(s.model));
  const solar = useStore((s) => s.solar);
  const setSolar = useStore((s) => s.setSolar);
  const setSiteLocation = useStore((s) => s.setSiteLocation);
  const setSiteTrueNorth = useStore((s) => s.setSiteTrueNorth);
  const makeShadowDiagrams = useStore((s) => s.makeShadowDiagrams);
  const dateValue = `${solar.date.year}-${pad2(solar.date.month)}-${pad2(solar.date.day)}`;

  return (
    <FloatingPalette
      title="Shadow Study"
      storageKey="cadd.shadowStudy.rect"
      defaultRect={{ x: 360, y: 140, w: 280, h: 250 }}
      onClose={onClose}
    >
      <div className="pen-row">
        <label className="small" htmlFor="ss-lat">
          Latitude °
        </label>
        <NumberInput id="ss-lat" value={site.lat} step={0.0001} onCommit={(v) => setSiteLocation({ lat: v })} />
      </div>
      <div className="pen-row">
        <label className="small" htmlFor="ss-lon">
          Longitude °
        </label>
        <NumberInput id="ss-lon" value={site.lon} step={0.0001} onCommit={(v) => setSiteLocation({ lon: v })} />
      </div>
      <div className="pen-row">
        <label className="small" htmlFor="ss-tz">
          UTC offset h
        </label>
        <NumberInput id="ss-tz" value={site.tzOffset} step={0.5} onCommit={(v) => setSiteLocation({ tzOffset: v })} />
      </div>
      <div className="pen-row">
        <label className="small" htmlFor="ss-north">
          True north °
        </label>
        <NumberInput
          id="ss-north"
          value={trueNorth}
          step={0.5}
          onCommit={(v) => setSiteTrueNorth(v)}
          onCommitEmpty={() => setSiteTrueNorth(null)}
        />
      </div>
      <div className="pen-row">
        <label className="small" htmlFor="ss-date">
          Date
        </label>
        <input
          id="ss-date"
          type="date"
          value={dateValue}
          onChange={(ev) => {
            const [y, mo, d] = ev.target.value.split('-').map(Number);
            if (y && mo && d) setSolar({ date: { year: y, month: mo, day: d } });
          }}
        />
      </div>
      <div className="pen-row">
        <label className="small" htmlFor="ss-show">
          Show on plan
        </label>
        <input id="ss-show" type="checkbox" checked={solar.showShadows} onChange={(ev) => setSolar({ showShadows: ev.target.checked })} />
      </div>
      <div className="pen-row">
        <button type="button" onClick={() => makeShadowDiagrams()}>
          Make 21 June diagrams
        </button>
      </div>
    </FloatingPalette>
  );
};
