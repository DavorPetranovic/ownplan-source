/** The drawer of a phone: the views and the sheets. A tap opens one and closes the drawer. */
import { useEffect, useMemo, useRef } from 'react';
import { ask3d } from '@state/phone3d';
import { useStore } from '@state/store';
import { clickNode, opensSomething } from '../navigator/navActions';
import { NavIcon } from '../navigator/navIcons';
import type { NavNode } from '../navigator/navModel';
import { useNavInput, useOpenKeys } from '../navigator/useNavRows';
import { drawerSections } from './drawerRows';
import { toStart } from './TouchPlane';

/** Opens a row as it was saved, the one that is open too. */
export const openRow = (node: NavNode, on: boolean): void => {
  const { target: t } = node;
  const s = useStore.getState();
  if (t.t === '3d' || (t.t === 'view' && s.model.views[t.id]?.kind === '3d')) ask3d();
  if (!opensSomething(t, on)) return toStart(s.tiles.focusedTileId);
  clickNode(node, on);
  // The cameras this phone left behind, made for its screen already.
  useStore.setState({ pendingTileCameras: {}, pendingCamera2d: null, pendingCamera3d: null });
};

export const PhoneDrawer = ({ onClose }: { onClose: () => void }) => {
  const input = useNavInput();
  const [openKeys] = useOpenKeys();
  const sections = useMemo(() => drawerSections(input, openKeys), [input, openKeys]);
  const server = useStore((s) => s.accountServer);
  const loggedIn = useStore((s) => s.loggedIn);
  const username = useStore((s) => s.username);
  const toggleLoginWindow = useStore((s) => s.toggleLoginWindow);
  const toggleProjects = useStore((s) => s.toggleProjects);
  const list = useRef<HTMLDivElement>(null);
  // A block body: Chrome's scrollIntoView returns a promise, which React would take for a cleanup and call.
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'center' });
  }, []);
  const go = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <>
      <button type="button" className="ph-scrim" aria-label="Close" onClick={onClose} />
      <nav className="ph-drawer" aria-label="Views and sheets">
        <div className="ph-list" ref={list}>
          {sections.map((s) => (
            <section key={s.label}>
              <h2>{s.label}</h2>
              {s.rows.map(({ node, depth, on }) =>
                node.children ? (
                  <h3 key={node.key} style={{ paddingLeft: 16 + depth * 14 }}>
                    {node.no && <span>{node.no}</span>}
                    {node.label}
                  </h3>
                ) : (
                  <button key={node.key} type="button" className="ph-row" style={{ paddingLeft: 16 + depth * 14 }} aria-current={on || undefined} onClick={go(() => openRow(node, on))}>
                    {node.icon && <NavIcon name={node.icon} />}
                    {node.no && <span className="ph-no">{node.no}</span>}
                    <span className="ph-label">{node.label}</span>
                  </button>
                ),
              )}
            </section>
          ))}
        </div>
        {server && (
          <div className="ph-foot">
            {loggedIn && (
              <button type="button" onClick={go(() => toggleProjects(true))}>
                Projects
              </button>
            )}
            <button type="button" onClick={go(toggleLoginWindow)}>
              {loggedIn ? username : 'Log in'}
            </button>
          </div>
        )}
      </nav>
    </>
  );
};
