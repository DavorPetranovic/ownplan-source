/**
 * Load normalisation of the v110 print settings (Example St conventions): the
 * dimension number format and text gap, the page border, a storey's "show in
 * sections", the datum label format and a view's height plane. Additive
 * fields, so nothing migrates: absent prints the v104 drawing, and a value
 * that does not read is dropped so it prints the same. Idempotent. Also the
 * see-through glass of a section or elevation view (v128).
 */
import { DATUM_LABEL_FORMATS, DIM_NUMBER_FORMATS, type HeightPlaneDisplay, type SceneModel } from '../types';

/** A section or elevation view can carry a height plane setting. */
const drawsHeightPlane = (kind: unknown): boolean => kind === 'section' || kind === 'elevation';

export const normalizePrintSettings = (m: SceneModel): void => {
  for (const st of Object.values(m.dimStyles ?? {})) {
    if (!st) continue;
    if (st.numberFormat !== undefined && !DIM_NUMBER_FORMATS.includes(st.numberFormat)) delete st.numberFormat;
    if (st.textGap !== undefined && !(typeof st.textGap === 'number' && Number.isFinite(st.textGap) && st.textGap >= 0)) delete st.textGap;
  }
  for (const s of Object.values(m.sheets ?? {})) if (s && s.pageBorder !== undefined && s.pageBorder !== false) delete s.pageBorder;
  for (const l of Object.values(m.levels ?? {})) if (l && l.showInSections !== undefined && l.showInSections !== false) delete l.showInSections;
  if (m.docSettings?.datumLabel !== undefined && !DATUM_LABEL_FORMATS.includes(m.docSettings.datumLabel)) delete m.docSettings.datumLabel;
  for (const v of Object.values(m.views ?? {})) {
    if (v && v.seeThroughGlass !== undefined && !(v.seeThroughGlass === true && drawsHeightPlane(v.kind))) delete v.seeThroughGlass;
    if (!v || v.heightPlane === undefined) continue;
    const raw = v.heightPlane as unknown;
    const r = raw && typeof raw === 'object' && drawsHeightPlane(v.kind) ? (raw as Record<string, unknown>) : {};
    const out: HeightPlaneDisplay = {};
    if (r.show === false) out.show = false;
    if (typeof r.penId === 'string' && m.pens?.[r.penId]) out.penId = r.penId;
    if (typeof r.lineTypeId === 'string' && m.lineTypes?.[r.lineTypeId]) out.lineTypeId = r.lineTypeId;
    if (Object.keys(out).length > 0) v.heightPlane = out;
    else delete v.heightPlane;
  }
};
