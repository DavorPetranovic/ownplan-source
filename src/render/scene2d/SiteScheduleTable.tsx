import type { CSSProperties } from 'react';
import type { ScheduleTableData } from '@core/index';

/**
 * The canvas face of a neutral schedule table (v88: roof catchment, cut and
 * fill; v103: openings, finishes, drawing index, planting, materials). It
 * draws the neutral cells from `core/schedule/tables.ts`, the same ones the
 * sheet emitters print.
 */
export const SiteScheduleTable = ({ data, title, style }: { data: ScheduleTableData; title?: string; style?: CSSProperties }) => {
  const align = (i: number): CSSProperties => ({ textAlign: data.columns[i]?.align === 'end' ? 'right' : 'left' });
  return (
    <table className="anno-schedule" style={style}>
      <caption>{title ?? data.title}</caption>
      <tbody>
        <tr>
          {data.columns.map((c, i) => (
            <th key={i} style={align(i)}>
              {c.head}
            </th>
          ))}
        </tr>
        {data.rows.map((r, ri) => (
          <tr key={ri}>
            {r.map((c, i) => (
              <td key={i} style={align(i)}>
                {c}
              </td>
            ))}
          </tr>
        ))}
        {data.rows.length === 0 && (
          <tr>
            <td colSpan={data.columns.length}>{data.empty}</td>
          </tr>
        )}
        {data.total && (
          <tr className="anno-schedule-total">
            {data.total.map((c, i) => (
              <td key={i} style={align(i)}>
                {c}
              </td>
            ))}
          </tr>
        )}
      </tbody>
    </table>
  );
};
