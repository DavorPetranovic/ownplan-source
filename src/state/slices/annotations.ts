/**
 * Annotations slice (P5): dimension / text / area-label / tag CRUD plus the
 * transient two-click **dimension placement** command (modelled on measure).
 * Annotations are associative — they store references, not baked values, so
 * `core/annotation/measure.ts` derives the live value/area/text on render.
 */
import { makeId, nearestAnchor, nearestArcEdge, extrusionCentroid, contextEdgeIds, withReno, sectionDimDirection, isHostView, isKitAnno, DEFAULT_TEXT_STYLE_ID, reorderStack, applyStackOrder } from '@core/index';
import { selectionStackRefsOf } from './stackSelection';
import { useDisplayPrefs } from '../displayPrefs';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { toolDefaultsOf, newElementLayer } from './toolDefaults';
import type { SceneModel, TextAnno, TextRun } from '@core/index';
import { mergeRuns, runFace, runStyle, runsStyled, runsText, snapRangeToFields, spliceRunsText } from '@core/index';
import { boundaryCentre, createTextBoxProfile, removeTextBox, type TextBoxShape } from '@core/index';
import type { TextToolState } from '../store';

/**
 * The note the text HUD is styling, for resolving a run's style: the edited
 * note (or a bare one while placing) with the HUD's base style.
 */
export const textToolAnno = (m: SceneModel, tool: Pick<TextToolState, 'text' | 'styleId' | 'editingId'>): TextAnno => {
  const edited = tool.editingId ? m.annotations[tool.editingId] : undefined;
  const base: TextAnno = edited && edited.kind === 'text' ? edited : { id: '', kind: 'text', position: [0, 0], text: tool.text };
  return { ...base, styleId: tool.styleId };
};

/** A run's effective bold / italic (its own flag over its style's) and underline. */
export const effectiveLook = (m: SceneModel, anno: TextAnno, run: TextRun): { bold: boolean; italic: boolean; underline: boolean } => {
  const face = runFace(runStyle(m, anno, run), run);
  return { bold: !!face.bold, italic: !!face.italic, underline: !!run.underline };
};

/**
 * Style the runs over [from, to) with `patch`, run by run: a bold or italic in
 * the patch is stored only where it differs from the run's style (an explicit
 * false where the style is bold, nothing where it already agrees), so a plain
 * run never carries redundant flags; an underline of false clears it.
 */
export const styleRunsRange = (
  m: SceneModel,
  anno: TextAnno,
  runs: readonly TextRun[],
  from: number,
  to: number,
  patch: Partial<Omit<TextRun, 'text'>>,
): TextRun[] => {
  const piece = (r: TextRun, text: string): TextRun => {
    const out: TextRun = { ...r, ...patch, text };
    for (const k of ['bold', 'italic'] as const) {
      if (patch[k] === undefined) continue;
      const fromStyle = !!runStyle(m, anno, out)[k];
      out[k] = patch[k] === fromStyle ? undefined : patch[k];
    }
    if (patch.underline === false) out.underline = undefined;
    return out;
  };
  const out: TextRun[] = [];
  let at = 0;
  for (const r of runs) {
    const start = at;
    const end = at + r.text.length;
    at = end;
    const a = Math.max(start, from);
    const b = Math.min(end, to);
    if (a >= b) {
      out.push(r);
      continue;
    }
    if (a > start) out.push({ ...r, text: r.text.slice(0, a - start) });
    out.push(piece(r, r.text.slice(a - start, b - start)));
    if (b < end) out.push({ ...r, text: r.text.slice(b - start) });
  }
  return mergeRuns(out);
};

/** The range a HUD look applies to: the selection (the whole text with none), widened over `{{Field}}` tokens. */
export const textToolRange = (text: string, from: number, to: number): [number, number] => {
  const [a, b] = from === to ? [0, text.length] : [Math.min(from, to), Math.max(from, to)];
  return snapRangeToFields(text, a, b);
};

/**
 * The HUD's text and runs, trimmed the same way (leading then trailing
 * whitespace), so `text === runsText(runs)` still holds after the trim.
 */
export const trimNoteText = (text: string, runs: readonly TextRun[] | undefined): { text: string; runs?: TextRun[] } => {
  const trimmed = text.trim();
  if (!runs) return { text: trimmed };
  const end = text.trimEnd();
  const r = spliceRunsText(spliceRunsText(runs, text, end), end, trimmed);
  return { text: trimmed, runs: r };
};

/** Runs worth saving on a note: merged, and only when they carry styling. */
export const savedRuns = (runs: readonly TextRun[] | undefined): TextRun[] | undefined => {
  if (!runs) return undefined;
  const merged = mergeRuns(runs);
  return merged.length && runsStyled(merged) ? merged : undefined;
};

/** The Dimension tool's values for a new dimension: its layer and styles, while they still exist. */
const newDimensionProps = (s: Parameters<typeof newElementLayer>[0], m: SceneModel): { layerId?: string; styleId?: string; textStyleId?: string } => {
  const d = toolDefaultsOf(s).dimension;
  return {
    ...newElementLayer(s),
    ...(d.styleId && m.dimStyles[d.styleId] ? { styleId: d.styleId } : {}),
    ...(d.textStyleId && m.textStyles[d.textStyleId] ? { textStyleId: d.textStyleId } : {}),
  };
};
import { clearedSelection } from './clearTransient';

type AnnotationsSlice = Pick<
  AppState,
  | 'annoDim'
  | 'alignDim'
  | 'startAlignDimension'
  | 'cancelAlignDimension'
  | 'setDimensionDirection'
  | 'textTool'
  | 'startTextTool'
  | 'startEditText'
  | 'commitTextEdit'
  | 'setTextToolText'
  | 'setTextToolStyled'
  | 'styleTextToolRange'
  | 'setTextToolStyle'
  | 'setTextToolSpace'
  | 'textToolCursor'
  | 'placeText'
  | 'cancelTextTool'
  | 'startDimension'
  | 'dimensionCursor'
  | 'placeDimensionPoint'
  | 'cancelDimension'
  | 'addText'
  | 'updateText'
  | 'setTextHeight'
  | 'setTextSpace'
  | 'setTextStyleId'
  | 'setTextBackground'
  | 'setTextBox'
  | 'setTextFrame'
  | 'setDimensionTextBackground'
  | 'reorderSelection'
  | 'addAreaLabel'
  | 'addTag'
  | 'addSchedule'
  | 'setScheduleColumns'
  | 'setScheduleTitle'
  | 'setDimensionOffset'
  | 'setDimensionStyle'
  | 'setDimensionTextStyle'
  | 'setDimensionLayer'
  | 'deleteAnnotation'
>;

export const createAnnotationsSlice: StoreSlice<AnnotationsSlice> = (set, get, commit) => ({
  annoDim: null,
  alignDim: null,
  textTool: null,

  // --- align a dimension to a reference (rotated dimension) ---
  // Arms the pick: the next edge click aligns the dimension's line parallel /
  // perpendicular to that edge (commitPick completes it; Escape cancels). The
  // dimension stays selected so its palette/properties remain in reach.
  startAlignDimension: (dimId, mode) => {
    const a = get().model.annotations[dimId];
    if (!a || a.kind !== 'dimension') return;
    set({ alignDim: { dimId, mode }, palette: null });
  },

  cancelAlignDimension: () => set({ alignDim: null }),

  setDimensionDirection: (id, direction) =>
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'dimension') {
        if (direction === null) delete a.direction; // back to aligned (along a→b)
        else a.direction = direction;
      }
      return m;
    }),

  // --- text tool: type + style in the HUD, then click the plan to place ---
  startTextTool: () => {
    // Default to the first style, preferring the seeded default.
    const styles = get().model.textStyles;
    const fallback = styles[DEFAULT_TEXT_STYLE_ID] ? DEFAULT_TEXT_STYLE_ID : Object.keys(styles)[0] ?? DEFAULT_TEXT_STYLE_ID;
    // The style picked for new notes (a tool value) while this model has it.
    const picked = toolDefaultsOf(get()).text.styleId;
    const styleId = picked && styles[picked] ? picked : fallback;
    // A sheet template is 1:1 paper: a note there is sized on paper, or it
    // prints at model size (250 mm high). Elsewhere the default stays model size.
    const s = get();
    const onPaper = !!(s.activeSpaceId && s.spaces[s.activeSpaceId]?.master);
    set({
      textTool: { text: '', styleId, space: onPaper ? 'paper' : 'model', cursor: null },
      // Owns the cursor: stand down other commands + clear selection.
      annoDim: null,
      alignDim: null,
      annoTool: null,
      draw: null,
      measure: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      crop: null,
      setOrigin: null,
      rotateRef: null,
      contour: null,
      spot: null,
      palette: null,
      ...clearedSelection(),
      linkSourceId: null,
    });
  },

  // Edit an existing note in the same HUD: pre-fill its text/style/space and set
  // `editingId` so the HUD updates it in place (Done/Enter) instead of placing a
  // new one. Keeps the note selected (so it stays highlighted) and stands the
  // other commands down, mirroring `startTextTool`.
  startEditText: (id) => {
    const note = get().model.annotations[id];
    if (!note || note.kind !== 'text') return;
    const styles = get().model.textStyles;
    const styleId =
      (note.styleId && styles[note.styleId] && note.styleId) ||
      (styles[DEFAULT_TEXT_STYLE_ID] ? DEFAULT_TEXT_STYLE_ID : Object.keys(styles)[0]) ||
      DEFAULT_TEXT_STYLE_ID;
    set({
      textTool: {
        text: note.text,
        styleId,
        space: note.space ?? 'model',
        cursor: null,
        editingId: id,
        ...(note.runs && note.runs.length ? { runs: note.runs.map((r) => ({ ...r })) } : {}),
      },
      annoDim: null,
      alignDim: null,
      annoTool: null,
      draw: null,
      measure: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      crop: null,
      setOrigin: null,
      rotateRef: null,
      contour: null,
      spot: null,
      palette: null,
      ...clearedSelection(),
      selectedAnnotationId: id,
      linkSourceId: null,
    });
  },

  // Apply the edit HUD back to the note as one undo step (text + style + space),
  // then close the tool. Empty text is ignored (keeps the existing text).
  commitTextEdit: () => {
    const { textTool } = get();
    if (!textTool || !textTool.editingId) return;
    const id = textTool.editingId;
    const trimmed = trimNoteText(textTool.text, textTool.runs);
    const text = trimmed.text;
    const runs = savedRuns(trimmed.runs);
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'text') {
        if (text) {
          // Styled words set the text (kept equal to the runs' text); one style drops them.
          if (runs) {
            a.runs = runs;
            a.text = runsText(runs);
          } else {
            delete a.runs;
            a.text = text;
          }
        }
        a.styleId = textTool.styleId;
        a.space = textTool.space;
      }
      return m;
    });
    set({ textTool: null });
  },

  setTextToolText: (text) => {
    const { textTool } = get();
    if (!textTool) return;
    // Styled words follow the typing: the new text takes the look before the caret.
    const runs = textTool.runs ? spliceRunsText(textTool.runs, textTool.text, text) : undefined;
    set({ textTool: { ...textTool, text, ...(runs ? { runs } : {}) } });
  },

  setTextToolStyled: (styled) => {
    const { textTool } = get();
    if (!textTool || styled === !!textTool.runs) return;
    if (styled) set({ textTool: { ...textTool, runs: mergeRuns([{ text: textTool.text }]) } });
    else {
      const { runs: _drop, ...rest } = textTool;
      set({ textTool: rest });
    }
  },

  styleTextToolRange: (from, to, patch) => {
    const { textTool } = get();
    if (!textTool) return;
    const runs = textTool.runs ?? mergeRuns([{ text: textTool.text }]);
    // No selection: the look applies to the whole text; a field reference is styled whole.
    const [a, b] = textToolRange(textTool.text, from, to);
    const m = get().model;
    set({ textTool: { ...textTool, runs: styleRunsRange(m, textToolAnno(m, textTool), runs, a, b, patch) } });
  },

  setTextToolStyle: (styleId) => {
    const { textTool } = get();
    if (!textTool) return;
    // Placing (not editing a note): the pick is the tool value for the next notes.
    const tools = toolDefaultsOf(get());
    set({
      textTool: { ...textTool, styleId },
      ...(textTool.editingId ? {} : { toolDefaults: { ...tools, text: { ...tools.text, styleId } } }),
    });
  },

  setTextToolSpace: (space) => {
    const { textTool } = get();
    if (!textTool) return;
    set({ textTool: { ...textTool, space } });
  },

  textToolCursor: (point) => {
    const { textTool } = get();
    if (!textTool || textTool.boundary) return; // a text box stays at its centre
    set({ textTool: { ...textTool, cursor: point } });
  },

  placeText: (point, hostViewId) => {
    const { textTool } = get();
    if (!textTool || textTool.editingId) return; // edit mode commits via the HUD, not a plan click
    const { text, runs } = trimNoteText(textTool.text, textTool.runs);
    if (!text) return; // nothing to place yet — type something first
    // A text box (v112) sits at its outline's centre, in the plan it was drawn in.
    const ring = textTool.boundary && textTool.boundary.length >= 3 ? textTool.boundary : undefined;
    const box = ring ? textTool.box ?? { points: ring } : undefined;
    const at = ring ? boundaryCentre(ring) : point;
    get().addText(at, text, textTool.styleId, textTool.space, toolDefaultsOf(get()).text.height, box ? undefined : hostViewId, runs, box);
    // A text box: back to drawing the next one.
    if (box) {
      get().startDrawTextBox();
      const { draw } = get();
      if (draw) set({ draw: { ...draw, textSpace: textTool.space } });
      return;
    }
    // Re-arm (keep the style, space and mode) so several notes can be dropped in a row.
    set({ textTool: { text: '', styleId: textTool.styleId, space: textTool.space, cursor: null, ...(textTool.runs ? { runs: [] } : {}) } });
  },

  cancelTextTool: () => set({ textTool: null }),

  startDimension: () =>
    set({
      annoDim: { aRef: null, cursor: null },
      // Owns the cursor: stand down other commands + clear selection (like measure).
      alignDim: null,
      annoTool: null,
      draw: null,
      measure: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      crop: null,
      setOrigin: null,
      rotateRef: null,
      contour: null,
      spot: null,
      palette: null,
      ...clearedSelection(),
      linkSourceId: null,
    }),

  dimensionCursor: (point) => {
    const { annoDim } = get();
    if (!annoDim) return;
    set({ annoDim: { ...annoDim, cursor: point } });
  },

  placeDimensionPoint: (point, hostViewId) => {
    const s = get();
    const annoDim = s.annoDim;
    if (!annoDim) return;
    // A section or elevation view (v86): free (h, v) points, the dimension
    // level or plumb, hosted on the view. A first point picked in another
    // view (or the plan) starts over here.
    if (hostViewId) {
      // A view that draws no section line cannot host a dimension.
      if (!isHostView(s.model, hostViewId)) return;
      const p: [number, number] = [point[0], point[1]];
      if (!annoDim.aRef?.point || annoDim.hostViewId !== hostViewId) {
        set({ annoDim: { aRef: { point: p }, cursor: annoDim.cursor, hostViewId } });
        return;
      }
      const a = annoDim.aRef.point;
      if (Math.hypot(p[0] - a[0], p[1] - a[1]) < 1e-6) return;
      const id = makeId('dim');
      commit((m) => {
        m.annotations[id] = {
          id,
          kind: 'dimension',
          dimType: 'aligned',
          a: { point: [a[0], a[1]] },
          b: { point: p },
          direction: sectionDimDirection(a, p),
          hostViewId,
          ...withReno(get().workingRenovationStatus),
          ...newDimensionProps(get(), m),
        };
        return m;
      });
      set({ annoDim: { aRef: null, cursor: null } });
      return;
    }
    if (annoDim.hostViewId) {
      // The first point sat in a section view: a plan click starts a plan dimension.
      set({ annoDim: { aRef: null, cursor: annoDim.cursor } });
      return get().placeDimensionPoint(point);
    }
    const ctx = contextEdgeIds(s.model, s.activeGroupId);
    const ref = nearestAnchor(s.model, point, 600, ctx);

    // No first anchor yet, and click is not near a vertex → check for arc edge
    // (single-click radius dimension on the arc interior).
    if (!annoDim.aRef && !ref) {
      const arcEdgeId = nearestArcEdge(s.model, point, 600, ctx);
      if (arcEdgeId) {
        const id = makeId('dim');
        commit((m) => {
          m.annotations[id] = {
            id, kind: 'dimension', dimType: 'radius',
            a: { edgeId: arcEdgeId },
            b: { point: [0, 0] },
            ...withReno(get().workingRenovationStatus),
            ...newDimensionProps(get(), m),
          };
          return m;
        });
        set({ annoDim: { aRef: null, cursor: null } });
        return;
      }
    }

    const anchor = ref ?? { point: [point[0], point[1]] };
    if (!annoDim.aRef) {
      set({ annoDim: { ...annoDim, aRef: anchor } });
      return;
    }
    // Second anchor: create an aligned dimension, then re-arm for the next one.
    // New annotations are stamped with the working renovation status, like any
    // other placeable ('existing' spreads nothing).
    const a = annoDim.aRef;
    const id = makeId('dim');
    commit((m) => {
      m.annotations[id] = {
        id,
        kind: 'dimension',
        dimType: 'aligned',
        a,
        b: anchor,
        ...withReno(get().workingRenovationStatus),
        ...newDimensionProps(get(), m),
      };
      return m;
    });
    set({ annoDim: { aRef: null, cursor: null } });
  },

  cancelDimension: () => set({ annoDim: null }),

  addText: (position, text, styleId, space, height, hostViewId, runs, box) => {
    const id = makeId('text');
    const styled = savedRuns(runs);
    commit((m) => {
      const hosted = !!hostViewId && isHostView(m, hostViewId);
      m.annotations[id] = {
        id,
        kind: 'text',
        position: [position[0], position[1]],
        text: styled ? runsText(styled) : text,
        ...(styled ? { runs: styled } : {}),
        // A note in a section or elevation view (v86) belongs to the view;
        // a plan note is pinned to the storey it's placed on (home only, like
        // other elements), and the Storeys control widens it.
        ...(hosted ? { hostViewId } : { levelId: get().activeLevelId }),
        ...(styleId ? { styleId } : {}),
        ...(space ? { space } : {}),
        ...(height != null && height > 0 ? { height } : {}),
        // A text box (v112): its outline is a profile of real plan edges, made in the same step.
        ...(box && box.points.length >= 3 && !hosted ? { boxProfileId: createTextBoxProfile(m, box.points, box.sweeps) } : {}),
        ...withReno(get().workingRenovationStatus),
        ...newElementLayer(get()),
      };
      return m;
    });
    return id;
  },

  updateText: (id, text) =>
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'text') {
        // Styled words follow a plain-text edit, as in the text HUD.
        if (a.runs && a.runs.length) {
          const runs = savedRuns(spliceRunsText(a.runs, a.text, text));
          if (runs) a.runs = runs;
          else delete a.runs;
        }
        a.text = text;
      }
      return m;
    }),

  setTextHeight: (id, height) =>
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'text') {
        if (height === null || !Number.isFinite(height) || height <= 0) delete a.height;
        else a.height = height;
      }
      return m;
    }),

  setTextSpace: (id, space) =>
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'text') a.space = space;
      return m;
    }),

  setTextStyleId: (id, styleId) =>
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'text') a.styleId = styleId;
      return m;
    }),

  addAreaLabel: (extrusionId) => {
    if (!get().model.extrusions[extrusionId]) return null;
    const id = makeId('area');
    const pos = extrusionCentroid(get().model, extrusionId) ?? undefined;
    commit((m) => {
      m.annotations[id] = { id, kind: 'area', extrusionId, position: pos, ...withReno(get().workingRenovationStatus) };
      return m;
    });
    return id;
  },

  addTag: (extrusionId, position, field) => {
    if (!get().model.extrusions[extrusionId]) return null;
    const id = makeId('tag');
    commit((m) => {
      m.annotations[id] = { id, kind: 'tag', extrusionId, position: [position[0], position[1]], field, ...withReno(get().workingRenovationStatus) };
      return m;
    });
    return id;
  },

  addSchedule: (position, title, table) => {
    const id = makeId('sched');
    commit((m) => {
      m.annotations[id] = {
        id,
        kind: 'schedule',
        position: [position[0], position[1]],
        title,
        // 'area' is the absent default (v66 adds the openings table).
        ...(table && table !== 'area' ? { table } : {}),
        ...withReno(get().workingRenovationStatus),
      };
      return m;
    }, 'annotation.addSchedule');
    return id;
  },

  setScheduleColumns: (id, columns) =>
    commit((m) => {
      const a = m.annotations[id];
      if (!a || a.kind !== 'schedule') return m;
      if (columns && columns.length > 0) a.columns = [...columns];
      else delete a.columns;
      return m;
    }, 'annotation.scheduleColumns'),

  setScheduleTitle: (id, title) =>
    commit((m) => {
      const a = m.annotations[id];
      if (!a || a.kind !== 'schedule') return m;
      const t = title.trim();
      if (t) a.title = t;
      else delete a.title;
      return m;
    }, 'annotation.scheduleTitle'),

  setDimensionOffset: (id, offset) =>
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'dimension') a.offset = offset;
      return m;
    }),

  setDimensionStyle: (id, styleId) =>
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'dimension') {
        if (styleId) a.styleId = styleId;
        else delete a.styleId; // back to the default dim style
      }
      return m;
    }),

  setDimensionTextStyle: (id, styleId) =>
    commit((m) => {
      const a = m.annotations[id];
      if (a && a.kind === 'dimension') {
        if (styleId) a.textStyleId = styleId;
        else delete a.textStyleId; // back to the dim style's / built-in number
      }
      return m;
    }),

  setDimensionLayer: (id, layerId) =>
    commit((m) => {
      const a = m.annotations[id];
      // A dimension or a note: the two annotation kinds that sit on a layer.
      if (a && (a.kind === 'dimension' || a.kind === 'text' || isKitAnno(a))) {
        if (layerId) a.layerId = layerId;
        else delete a.layerId; // no layer → always visible
      }
      return m;
    }),

  deleteAnnotation: (id) =>
    commit((m) => {
      removeTextBox(m, id); // a text box's outline goes with its note
      delete m.annotations[id];
      return m;
    }),

  // --- v106: text backgrounds and display order ---
  setTextBackground: (id, on, padding) => {
    const a = get().model.annotations[id];
    if (a?.kind !== 'text') return;
    const pad = padding === undefined ? a.backgroundPadding : padding === null || !(Number.isFinite(padding) && padding >= 0) ? undefined : padding;
    if ((a.background === true) === on && pad === a.backgroundPadding) return;
    commit((m) => {
      const t = m.annotations[id];
      if (t?.kind !== 'text') return m;
      if (on) t.background = true;
      else delete t.background;
      if (pad === undefined) delete t.backgroundPadding;
      else t.backgroundPadding = pad;
      return m;
    });
  },

  // --- v112: text boxes ---
  // A box is an outline of real plan edges, edited afterwards as a fill's outline
  // is (corners, edges, Add / Subtract area). Here it is only given (a fresh
  // outline, replacing any) or removed. Boxes are plan-wide: a note hosted on a
  // section or bound to one plan view takes none.
  setTextBox: (id, box: TextBoxShape | null) => {
    const a = get().model.annotations[id];
    if (a?.kind !== 'text') return false;
    if (box === null) {
      if (!a.boxProfileId && !a.frame) return false;
    } else if (box.points.length < 3 || a.hostViewId || a.viewId) return false;
    commit((m) => {
      const t = m.annotations[id];
      if (t?.kind !== 'text') return m;
      removeTextBox(m, id);
      if (box === null) delete t.frame;
      else t.boxProfileId = createTextBoxProfile(m, box.points, box.sweeps);
      return m;
    });
    return true;
  },

  setTextFrame: (id, on) => {
    const a = get().model.annotations[id];
    if (a?.kind !== 'text' || (a.frame === true) === on) return;
    commit((m) => {
      const t = m.annotations[id];
      if (t?.kind !== 'text') return m;
      if (on) t.frame = true;
      else delete t.frame;
      return m;
    });
  },

  setDimensionTextBackground: (id, on) => {
    const a = get().model.annotations[id];
    if (a?.kind !== 'dimension' || (a.textBackground === true) === on) return;
    commit((m) => {
      const d = m.annotations[id];
      if (d?.kind !== 'dimension') return m;
      if (on) d.textBackground = true;
      else delete d.textBackground;
      return m;
    });
  },

  // Bring to Front / Send to Back / one step (Dev Note 78e75d34): the selected
  // stack elements move as a block; core renumbers the stack and only the
  // values that change are written, in one commit.
  reorderSelection: (op) => {
    const s = get();
    const refs = selectionStackRefsOf(s);
    if (refs.length === 0) return;
    const keys = reorderStack(s.model, refs, op, { levelId: s.activeLevelId, scale: useDisplayPrefs.getState().planScale });
    if (Object.keys(keys).length === 0) return;
    commit((m) => {
      applyStackOrder(m, keys);
      return m;
    });
  },
});
