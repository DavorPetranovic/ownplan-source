/** The Lamp tool's values (v126), apart from the slice so that `toolDefaults` reads them without a cycle. */
import { DEFAULT_LAMP_LENGTH, DEFAULT_SPOT_ANGLE, LAMP_DEFAULTS, type Id, type Lamp, type LampKind } from '@core/index';

/** What the Lamp tool places next. */
export interface LampToolDefaults {
  kind: LampKind;
  height: number;
  output: number;
  temperature: number;
  angle: number;
  tilt: number;
  length: number;
  rotation: number;
}

export const initialLampDefaults = (): LampToolDefaults => ({ ...LAMP_DEFAULTS, angle: DEFAULT_SPOT_ANGLE, tilt: 0, length: DEFAULT_LAMP_LENGTH, rotation: 0 });

/** The lamp the tool's values describe at a point, with only the fields its kind reads. */
export const lampFromTool = (v: LampToolDefaults, id: Id, position: [number, number]): Lamp => ({
  id,
  kind: v.kind,
  position: [position[0], position[1]],
  height: v.height,
  output: v.output,
  temperature: v.temperature,
  ...(v.kind === 'spot' ? { angle: v.angle, ...(v.tilt ? { tilt: v.tilt } : {}) } : {}),
  ...(v.kind === 'line' ? { length: v.length } : {}),
  ...(v.kind !== 'point' && v.rotation ? { rotation: v.rotation } : {}),
});
