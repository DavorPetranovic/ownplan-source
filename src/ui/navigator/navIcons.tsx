/**
 * Navigator icons (S4): 16 x 16 stroke glyphs drawn in house, after the
 * approved prototype's set. Row kinds use {@link NavIconName}; the chrome
 * (chevrons, plus, search, options, tab styles) uses the extra names.
 */
import type { ReactNode } from 'react';
import type { NavIconName } from './navModel';

type ChromeIcon =
  | 'chev'
  | 'chevd'
  | 'plus'
  | 'expand'
  | 'search'
  | 'sliders'
  | 'check'
  | 'close'
  | 'enter'
  | 'tabs'
  | 'tree'
  | 'eye'
  | 'eyeoff'
  | 'link';

const PATHS: Record<NavIconName | ChromeIcon, ReactNode> = {
  storey: <path d="M2 4.5h12M2 8h12M2 11.5h12M2 4.5v7M14 4.5v7" />,
  section: <path d="M2 9h12M4 9V5M12 9V5M4 5L2.5 6.5M12 5l-1.5 1.5" />,
  elevation: <path d="M2 13.5h12M3.5 13.5V7l4.5-3.5L12.5 7v6.5M6.5 13.5v-3h3v3" />,
  cube: <path d="M8 2l5.5 3v6L8 14l-5.5-3V5zM8 8l5.5-3M8 8v6M8 8L2.5 5" />,
  drafting: <path d="M2.5 13.5l2-5 6-6 3 3-6 6zM4.5 8.5l3 3M10.5 2.5l3 3" />,
  folder: <path d="M1.5 4.5V12.5h13v-6.5H7.5L6 4.5z" />,
  plan: <path d="M2.5 2.5h11v11h-11zM2.5 8h5M7.5 2.5v8M10 8h3.5" />,
  sheet: <path d="M3 1.5h7l3 3v10H3zM10 1.5v3h3M5 10.5h6M5 12.5h4" />,
  template: <path d="M2 3h12v10H2zM2 10.5h12M9.5 10.5V13" />,
  set: <path d="M8 2l6 3-6 3-6-3zM2 8.2l6 3 6-3M2 11.2l6 3 6-3" />,
  issue: <path d="M3 1.5h7l3 3v10H3zM5.5 9l2 2 3.5-4" />,
  doc: <path d="M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3" />,
  group: <path d="M2.5 2.5h6v6h-6zM7.5 7.5h6v6h-6z" />,
  terrain: <path d="M1.5 12.5l3.5-4.5 3 2.5 3-5 3.5 7z" />,
  solid: <path d="M8 2.5a5.5 2 0 1 0 0.01 0M2.5 4.5v7a5.5 2 0 0 0 11 0v-7" />,
  object: <path d="M8 1.5l6 3.5v6L8 14.5 2 11V5zM5 6.5l3 1.8 3-1.8" />,
  viewpreset: <path d="M8 2l6 3-6 3-6-3zM2 8.2l6 3 6-3M2 11.2l6 3 6-3" />,
  layerpreset: <path d="M2 5l6-3 6 3-6 3zM2 8l6 3 6-3M2 11l6 3 6-3" />,
  model: <path d="M8 2l5.5 3v6L8 14l-5.5-3V5z" />,
  wall: <path d="M1.5 5.5h13v5h-13zM5.5 5.5v5M10.5 5.5v5" />,
  opening: <path d="M2.5 13.5h11M4 13.5V3h8v10.5M4 3l5 1.5v9" />,
  stair: <path d="M2 13.5h3v-3h3v-3h3v-3h3" />,
  // A table: frame, header rule, two column rules.
  schedule: <path d="M1.5 2.5h13v11h-13zM1.5 5.5h13M1.5 8.5h13M1.5 11h13M6 2.5v11M10.5 2.5v11" />,
  // An I section seen end on, the mark for beams and columns.
  structure: <path d="M3.5 2.5h9M3.5 13.5h9M8 2.5v11" />,
  // A room outline with its tag lines.
  room: <path d="M2.5 2.5h11v11h-11zM5.5 7h5M6.5 9.5h3" />,
  // A hipped roof in plan: eave outline, ridge, hips.
  roof: <path d="M1.5 3.5h13v9h-13zM5.5 8h5M1.5 3.5l4 4.5-4 4.5M14.5 3.5l-4 4.5 4 4.5" />,
  // A top rail on two posts with balusters between them.
  plantingArea: <path d="M2 5l5-3 7 2-1 9-9 1zM6.5 10.5V7M6.5 10.5L5 8M6.5 10.5L8 8M10.5 9.5V6.5M10.5 9.5l-1-2M10.5 9.5l1-2" />,
  plant: <path d="M8 1.5a4.5 4.5 0 0 1 3 7.9c-.8.7-1.8 1.1-3 1.1s-2.2-.4-3-1.1a4.5 4.5 0 0 1 3-7.9zM8 6.5v8M5.5 14.5h5" />,
  lamp: <path d="M5.5 2h5l2 5h-9zM8 7v7M5.5 14h5" />,
  railing: <path d="M2 4h12M3 4v9.5M13 4v9.5M6 4v9M8 4v9M10 4v9M2 12h12" />,
  line: <path d="M2 12l4-6 4 4 4-7" />,
  region: <path d="M2.5 3.5h11v9h-11zM2.5 8l5.5-4.5M5 12.5l8.5-7M9.5 12.5l4-3.5" />,
  text: <path d="M3 3.5h10M8 3.5v9.5M6 13h4" />,
  underlay: <path d="M1.5 9.5l6.5 3.5 6.5-3.5M1.5 6.5L8 3l6.5 3.5L8 10z" />,
  filter: <path d="M2 3h12l-4.5 5.5V13l-3-1.5v-3z" />,
  chev: <path d="M6 4l4 4-4 4" />,
  chevd: <path d="M4 6l4 4 4-4" />,
  plus: <path d="M8 3v10M3 8h10" />,
  expand: <path d="M2.5 3.5h11M4.5 6.5h9M4.5 9.5h9M2.5 12.5h11" />,
  search: <path d="M7 2.5a4.5 4.5 0 1 0 0.01 0M10.3 10.3l3.2 3.2" />,
  sliders: (
    <>
      <path d="M2 4.5h12M2 8h12M2 11.5h12" />
      <circle cx="10.5" cy="4.5" r="1.6" fill="var(--panel)" />
      <circle cx="5.5" cy="8" r="1.6" fill="var(--panel)" />
      <circle cx="9" cy="11.5" r="1.6" fill="var(--panel)" />
    </>
  ),
  check: <path d="M3 8.5l3 3 7-7" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  enter: <path d="M6 4l4 4-4 4" />,
  tabs: <path d="M1.5 6h13v7.5h-13zM1.5 6V3h4.5v3M6 3h4.5v3" />,
  tree: <path d="M3.5 2.5v10.5M3.5 5.5h3M3.5 9.5h3M3.5 13h3M8 4.5h6M8 8.5h6M8 12h5" />,
  eye: (
    <>
      <path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  link: (
    <>
      <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9" />
      <path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.9-.9" />
    </>
  ),
  eyeoff: <path d="M2.5 2.5l11 11M6.2 4A7 7 0 0 1 8 3.5c4 0 6.5 4.5 6.5 4.5a12 12 0 0 1-1.9 2.4M10 11.9a5 5 0 0 1-2 .6C4 12.5 1.5 8 1.5 8a12 12 0 0 1 2.4-2.9" />,
};

export const NavIcon = ({ name, size = 16 }: { name: NavIconName | ChromeIcon; size?: number }) => (
  <svg
    className="dn-ic"
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.2}
    strokeLinejoin="round"
    strokeLinecap="round"
    aria-hidden="true"
  >
    {PATHS[name]}
  </svg>
);
