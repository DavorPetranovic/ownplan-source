/**
 * A plain navigator row: icon + label, one click acts. Used by the editor
 * skins (revolve navigator, object editor member list); the project Navigator
 * itself is ui/navigator/DocNavigator.tsx.
 */
export const NavRow = ({
  label,
  depth,
  active,
  icon,
  onClick,
  hoverAction,
}: {
  label: string;
  depth: number;
  active?: boolean;
  icon?: string;
  onClick: () => void;
  /** Optional right-aligned action revealed on row hover. */
  hoverAction?: { label: string; title: string; onClick: () => void };
}) => {
  const row = (
    <button
      className={`nav-row${active ? ' active' : ''}`}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={onClick}
      title={label}
    >
      {icon && <span className="nav-icon">{icon}</span>}
      <span className="nav-label">{label}</span>
    </button>
  );
  if (!hoverAction) return row;
  // Buttons can't nest, so a row with an action becomes a flex line: the row
  // button keeps its look and the action sits at the right, hover-revealed.
  return (
    <div className="nav-row-line">
      {row}
      <button className="nav-mini nav-row-action" title={hoverAction.title} onClick={hoverAction.onClick}>
        {hoverAction.label}
      </button>
    </div>
  );
};
