import type { GlueViolation, LinkViolation, SceneModel } from '@core/index';
import { scopedGlueViolations, scopedLinkViolations } from '@core/solver/scopedViolations';
import { sharedDefConflicts, type SharedDefConflict } from '@core/sharedDefs';

/**
 * The link, glue and shared-definition warnings of a model (stage 12 behaviour
 * fix 6, extended in the final review). Every site that puts a model on
 * screen without running the commit passes (undo, redo, a load, a Space
 * switch) sets the warnings of that model, so the list never names links the
 * model satisfies or misses ones it breaks, and the idle verify finds nothing
 * to replace (before the final review a load and a switch cleared the lists
 * and the idle verify reported them a second later as a missed dependency).
 */
export const modelWarnings = (
  m: SceneModel,
): { linkWarnings: LinkViolation[] | null; glueWarnings: GlueViolation[] | null; sharedDefWarnings: SharedDefConflict[] | null } => {
  const l = scopedLinkViolations(m);
  const g = scopedGlueViolations(m);
  const d = sharedDefConflicts(m);
  return { linkWarnings: l.length ? l : null, glueWarnings: g.length ? g : null, sharedDefWarnings: d.length ? d : null };
};
