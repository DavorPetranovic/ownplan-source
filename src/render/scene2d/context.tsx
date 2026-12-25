/**
 * Active editing-context helpers for the 2D scene.
 *
 * Group contents are stored in the group's **local** frame. To display them at
 * their world placement we wrap them in a transformed three.js `<group>`; at top
 * level the transform is identity. Overlays that read raw world points from a
 * capture plane convert them to the active frame via the store's `worldToActive`
 * before mutating, then render their previews inside `<ActiveContextGroup>` so
 * local coordinates land at the right world position.
 */

import { type ReactNode } from 'react';
import { groupTransform, type Group, type Transform } from '@core/index';
import { useStore } from '@state/store';

/** The active editing context's local→world transform (identity at top level). */
export const useActiveTransform = (): Transform => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  return groupTransform(model, activeGroupId);
};

/** Wraps children in the active context's transform so local geometry renders in world space. */
export const ActiveContextGroup = ({ children }: { children: ReactNode }) => {
  const t = useActiveTransform();
  return (
    <group position={[t.position[0], t.position[1], 0]} rotation={[0, 0, t.rotation]}>
      {children}
    </group>
  );
};

/** Wraps children in a specific group's local→world transform (any group, not just the active one). */
export const TransformedGroup = ({ group, children }: { group: Group; children: ReactNode }) => (
  <group
    position={[group.transform.position[0], group.transform.position[1], 0]}
    rotation={[0, 0, group.transform.rotation]}
  >
    {children}
  </group>
);
