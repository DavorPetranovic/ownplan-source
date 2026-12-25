/**
 * Active text-placement overlay (text tool). While armed, a capture plane tracks
 * the cursor (`textToolCursor`) and shows a ghost of the typed note at the
 * pointer; clicking the plan places it (`placeText`). The note text + style are
 * entered in the HUD (`ui/TextControls.tsx`). Escape cancels via the HUD. A
 * text box just drawn (`textTool.boundary`, v112) shows its outline and the
 * words wrapped in it; a click places the box.
 */
import { Text } from './SdfText';
import { screenFontUrl } from '../text/screenFonts';
import type { ThreeEvent } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import { boundaryCentre, resolveAutotext } from '@core/index';
import { COLORS } from '../edgeStyle';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { ActiveContextGroup } from './context';
import { CapturePlane } from './capturePlane';
import { textWorldHeight, textPlanScale } from './textSize';
import { toolRunDrawProps } from './richTextSpans';
import { RunText } from './RunText';

const ZP = 1;
const ZG = 0.33;

export const TextOverlay = () => {
  const textTool = useStore((s) => s.textTool);
  const model = useStore((s) => s.model);
  const worldToActive = useStore((s) => s.worldToActive);
  const textToolCursor = useStore((s) => s.textToolCursor);
  const placeText = useStore((s) => s.placeText);
  const commitTextEdit = useStore((s) => s.commitTextEdit);
  const planScale = useDisplayPrefs((s) => s.planScale);
  // Same scale the placed note draws at (a sheet template sizes paper text at 1:1).
  const onPaperPage = useStore((s) => !!(s.activeSpaceId && s.spaces[s.activeSpaceId]?.master));

  if (!textTool) return null;
  const cursor = textTool.cursor;
  const style = textTool.styleId ? model.textStyles[textTool.styleId] : undefined;
  const ghost = textTool.text ? resolveAutotext(model, textTool.text) : 'Text';
  // Preview at the same world size + space the placed note will draw at.
  const worldH = textWorldHeight(style?.height ?? 250, textTool.space, textPlanScale(planScale, onPaperPage));
  // Styled words (Dev Note c99c9f83): the ghost draws span by span, as the note will.
  const ghostRuns = toolRunDrawProps(model, textTool, (h) => textWorldHeight(h, textTool.space, textPlanScale(planScale, onPaperPage)));

  // A pending text box: the ghost sits at the box centre, where the note will.
  const box = textTool.boundary && textTool.boundary.length >= 3 ? textTool.boundary : null;
  const ghostAt = box ? boundaryCentre(box) : cursor;

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => textToolCursor(worldToActive([e.point.x, e.point.y]))}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          // Editing: a click anywhere on the plan is a focus shift → apply the edit
          // and close. Placing: drop the note at the click.
          if (textTool.editingId) commitTextEdit();
          else placeText(worldToActive([e.point.x, e.point.y]));
        }}
      />
      <ActiveContextGroup>
        {/* No cursor ghost while editing an existing note in place — it already
            sits at its own position; the HUD drives the edit. */}
        {box && !textTool.editingId && (
          <Line points={[...box, box[0]].map((p) => [p[0], p[1], ZG] as [number, number, number])} color={COLORS.reference} lineWidth={1} />
        )}
        {ghostAt && !textTool.editingId && ghostRuns && (
          <group position={[ghostAt[0], ghostAt[1], ZG]}>
            <RunText draw={ghostRuns} fillOpacity={0.55} />
          </group>
        )}
        {cursor && !textTool.editingId && !ghostRuns && (
          <Text
            position={[cursor[0], cursor[1], ZG]}
            fontSize={worldH}
            color={style?.color ?? '#1e293b'}
            anchorX="center"
            anchorY="middle"
            fillOpacity={0.55}
            font={screenFontUrl(style)}
          >
            {ghost}
          </Text>
        )}
      </ActiveContextGroup>
    </>
  );
};
