/**
 * What can be traced (v72, the trace is a view setting): the rules every
 * trace picker shares, the View settings card, a view's rows in the Navigator
 * and the view preset dialog. Valid targets are the other Spaces: never the
 * Space the canvas shows, never revolve editors (their plan is a section,
 * radius by height, the wrong frame to trace under a plan) or sheet templates.
 * While a project item is open the model is a target too, listed on its own
 * as "The model", never as one more drawing.
 */
import { hostSpaceIdOf, type Id, type Space } from '@core/index';

/** How the model is named in the trace list while a project item is open. */
export const TRACE_MODEL_LABEL = 'The model';

type SpaceState = { spaces: Record<Id, Space>; spaceOrder: Id[]; activeSpaceId: Id };

export interface TraceTargets {
  /** The model, when it can be traced from `ownerId` (an item is open); else null. */
  model: Id | null;
  /** The 2D drawings that can be traced, in the Spaces' order. */
  drawings: { id: Id; name: string }[];
}

/**
 * The Spaces a canvas showing `ownerId` can trace. `ownerId` defaults to the
 * open Space; the model's views and view presets trace from the model.
 */
export const traceTargets = (s: SpaceState, ownerId: Id = s.activeSpaceId): TraceTargets => {
  const hostId = hostSpaceIdOf(s);
  const ok = (id: Id) => id !== ownerId && !!s.spaces[id] && !s.spaces[id].revolve && !s.spaces[id].master;
  return {
    model: hostId !== ownerId && ok(hostId) ? hostId : null,
    drawings: s.spaceOrder.filter((id) => id !== hostId && ok(id)).map((id) => ({ id, name: s.spaces[id].name })),
  };
};

/** Every Space's name as a trace shows it (the model as "The model"), for drift words. */
export const traceNames = (s: SpaceState): Record<Id, string> => {
  const hostId = hostSpaceIdOf(s);
  const out: Record<Id, string> = {};
  for (const id of s.spaceOrder) if (s.spaces[id]) out[id] = id === hostId ? TRACE_MODEL_LABEL : s.spaces[id].name;
  return out;
};
