/**
 * One group of the Properties panel (design round "Properties panel", option 8:
 * a card per group): a white card on the panel's grey rail with a small icon +
 * title, then its fields. Renders nothing when every child is empty
 * (null / false / undefined), so a card whose fields all hide disappears.
 * A child COMPONENT that renders null still counts: callers gate those.
 */
import { Children, type ReactNode } from 'react';
import { Icon } from '../Icon';

export const PropCard = ({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: string;
  children?: ReactNode;
}) => {
  if (Children.toArray(children).length === 0) return null;
  return (
    <section className="prop-card" aria-label={title}>
      <div className="prop-card-title">
        <Icon name={icon} size={13} />
        {title}
      </div>
      {children}
    </section>
  );
};
