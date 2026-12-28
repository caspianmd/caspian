/** Minimal line-icon set (stroke-based, currentColor) shared across the explorer, tabs,
 *  menus, and docks — kept as one file rather than one component per icon so call sites
 *  stay a single `<Icon name="..."/>` rather than a growing import list. */

export type IconName =
  | 'chevron-right'
  | 'chevron-down'
  | 'chevron-up'
  | 'file'
  | 'folder'
  | 'folder-open'
  | 'file-plus'
  | 'folder-plus'
  | 'search'
  | 'bookmark'
  | 'bookmark-filled'
  | 'sort'
  | 'collapse'
  | 'close'
  | 'more-horizontal'
  | 'external-link'
  | 'copy'
  | 'trash'
  | 'history'
  | 'merge'
  | 'pencil'
  | 'split'
  | 'new-window'
  | 'reveal'
  | 'open-app'
  | 'plus'
  | 'panel-left'
  | 'panel-right'
  | 'layers'
  | 'check'
  | 'docs'
  | 'vault'
  | 'vault-switch'
  | 'settings'
  | 'grip'
  | 'image'
  | 'cube'
  | 'map'
  | 'globe'
  | 'message'
  | 'lock'
  | 'cpu'
  | 'bar-chart'
  | 'user'
  | 'cloud'
  | 'archive'
  | 'refresh'
  | 'help-circle'
  | 'repo'
  | 'code'
  | 'alert'
  | 'star'
  | 'users'
  | 'database'
  | 'send'
  | 'activity'
  | 'sliders'
  | 'plug'
  | 'camera'
  | 'chrome'

interface IconProps {
  name: IconName
  size?: number
  style?: React.CSSProperties
  className?: string
}

export function Icon({ name, size = 15, style, className }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0, ...style }}
      className={className}
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  )
}

const PATHS: Record<IconName, JSX.Element> = {
  camera: (
    <>
      <path d="M14.5 4h-5L7.7 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3.7z" />
      <circle cx="12" cy="13.5" r="3.5" />
    </>
  ),
  chrome: (
    <>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="4" />
      <path d="M21.17 8H12M3.95 6.06 8.54 14M10.88 21.94 15.46 14" />
    </>
  ),
  'chevron-right': <path d="M9 6l6 6-6 6" />,
  'chevron-down': <path d="M6 9l6 6 6-6" />,
  'chevron-up': <path d="M6 15l6-6 6 6" />,
  users: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
      <circle cx="17" cy="9" r="2.4" />
      <path d="M17.5 14.2c2.2.4 3.5 2.2 3.5 4.3" />
    </>
  ),
  star: <path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3z" />,
  activity: <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
  send: (
    <>
      <path d="M21 3 10 14" />
      <path d="M21 3l-7 18-4-7-7-4 18-7z" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="7" ry="2.8" />
      <path d="M5 5.5v13c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-13" />
      <path d="M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="17" r="2" />
    </>
  ),
  plug: (
    <>
      <path d="M12 22v-5" />
      <path d="M9 8V2M15 8V2" />
      <path d="M18 8v4a6 6 0 0 1-12 0V8h12z" />
    </>
  ),
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5" />
      <path d="M12 16.2h.01" />
    </>
  ),
  code: (
    <>
      <path d="M8.5 7L3.5 12l5 5" />
      <path d="M15.5 7l5 5-5 5" />
    </>
  ),
  file: (
    <>
      <path d="M6 2.5h8l4 4V21a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 21V3a.5.5 0 0 1 .5-.5z" />
      <path d="M14 2.5V7h4.5" />
    </>
  ),
  folder: <path d="M3 6.5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6.5z" />,
  'folder-open': (
    <>
      <path d="M3 7.5a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v.5H6l-2 8H2.5L3 7.5z" />
      <path d="M6 18H20l2-8H8l-2 8z" />
    </>
  ),
  'file-plus': (
    <>
      <path d="M6 2.5h8l4 4V21a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 21V3a.5.5 0 0 1 .5-.5z" />
      <path d="M14 2.5V7h4.5" />
      <path d="M9.5 14h5M12 11.5v5" />
    </>
  ),
  'folder-plus': (
    <>
      <path d="M3 6.5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6.5z" />
      <path d="M9.5 13h5M12 10.5v5" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M20 20l-4.7-4.7" />
    </>
  ),
  bookmark: <path d="M6 3.5h12a.5.5 0 0 1 .5.5v16.2a.5.5 0 0 1-.77.42L12 16.9l-5.73 3.72a.5.5 0 0 1-.77-.42V4a.5.5 0 0 1 .5-.5z" />,
  'bookmark-filled': (
    <path
      d="M6 3.5h12a.5.5 0 0 1 .5.5v16.2a.5.5 0 0 1-.77.42L12 16.9l-5.73 3.72a.5.5 0 0 1-.77-.42V4a.5.5 0 0 1 .5-.5z"
      fill="currentColor"
    />
  ),
  sort: (
    <>
      <path d="M4 7h11M4 12h7M4 17h4" />
      <path d="M17 4v16M17 20l3.5-3.5M17 20l-3.5-3.5" />
    </>
  ),
  collapse: (
    <>
      <path d="M4 5h16M4 19h16" />
      <path d="M8 9l4 4 4-4M8 15l4-4 4 4" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  'more-horizontal': (
    <>
      <circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  'external-link': (
    <>
      <path d="M9 5H5.5a1 1 0 0 0-1 1v12.5a1 1 0 0 0 1 1H18a1 1 0 0 0 1-1V15" />
      <path d="M13 3.5h7.5V11M20.3 3.7 11 13" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="12" height="12" rx="1.5" />
      <path d="M5.5 15.5H4.7a1.2 1.2 0 0 1-1.2-1.2V4.2A1.2 1.2 0 0 1 4.7 3h10.1a1.2 1.2 0 0 1 1.2 1.2v.8" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9 7V4.8A.8.8 0 0 1 9.8 4h4.4a.8.8 0 0 1 .8.8V7" />
      <path d="M6 7l1 13.2a1 1 0 0 0 1 .8h8a1 1 0 0 0 1-.8L18 7" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
  history: (
    <>
      <path d="M4 12a8 8 0 1 0 2.6-5.9" />
      <path d="M3 4v4.5h4.5" />
      <path d="M12 8v4.5l3 2" />
    </>
  ),
  merge: (
    <>
      <circle cx="7" cy="6" r="2.2" />
      <circle cx="7" cy="18" r="2.2" />
      <circle cx="17" cy="12" r="2.2" />
      <path d="M7 8.2V18M7 8.2C7 12 10.5 12 14.9 12" />
    </>
  ),
  pencil: (
    <>
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7.5 18.5 3 20l1.5-4.5L16.5 3.5z" />
    </>
  ),
  split: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <path d="M12 4v16" />
    </>
  ),
  'new-window': (
    <>
      <rect x="7" y="7" width="14" height="14" rx="1.5" />
      <path d="M17 3H4.5a1.5 1.5 0 0 0-1.5 1.5V17" />
    </>
  ),
  reveal: (
    <>
      <path d="M3 6.5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6.5z" />
      <path d="M12 10.5V16M9.5 13.5l2.5-3 2.5 3" />
    </>
  ),
  'open-app': (
    <>
      <rect x="3" y="4" width="18" height="14" rx="1.5" />
      <path d="M8 21h8M12 18v3" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  'panel-left': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <path d="M9 4v16" />
    </>
  ),
  'panel-right': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <path d="M15 4v16" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
  check: <path d="M5 13l4 4L19 7" />,
  docs: (
    <>
      <path d="M6 2.5h8l4 4V21a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 21V3a.5.5 0 0 1 .5-.5z" />
      <path d="M9 12h6M9 16h6M9 8h2" />
    </>
  ),
  vault: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 10.5v-1M12 14.5v-1" />
    </>
  ),
  'vault-switch': <path d="M12 3.5 20.5 12 12 20.5 3.5 12 12 3.5z" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82A1.65 1.65 0 0 0 3 13.09H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  ),
  grip: (
    <>
      <circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M3 16.5l5-5 4.5 4.5L16 12l5 5" />
    </>
  ),
  cube: (
    <>
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
      <path d="M4 7.5l8 4.5 8-4.5M12 12v9" />
    </>
  ),
  map: (
    <>
      <path d="M9 4.5 3.5 6.5v13L9 17.5l6 2 5.5-2v-13l-5.5 2-6-2z" />
      <path d="M9 4.5v13M15 6.5v13" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.8 2.5 4.2 5.8 4.2 9s-1.4 6.5-4.2 9c-2.8-2.5-4.2-5.8-4.2-9s1.4-6.5 4.2-9z" />
    </>
  ),
  message: <path d="M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9l-4 4v-4H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />,
  lock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="1.6" />
      <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />
    </>
  ),
  cpu: (
    <>
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <rect x="10" y="10" width="4" height="4" />
      <path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3" />
    </>
  ),
  'bar-chart': (
    <>
      <path d="M4 20V10M11 20V4M18 20v-7" />
      <path d="M2.5 20h19" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M4.5 20c1-4 4-6 7.5-6s6.5 2 7.5 6" />
    </>
  ),
  cloud: (
    <path d="M7 18.5a4.5 4.5 0 0 1-.7-8.94 5.5 5.5 0 0 1 10.6-1.4A4.25 4.25 0 0 1 17 18.5H7z" />
  ),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4.5" rx="1" />
      <path d="M4.5 8.5V19a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1V8.5" />
      <path d="M10 13h4" />
    </>
  ),
  refresh: (
    <>
      <path d="M4 12a8 8 0 0 1 13.66-5.66L20 8.5" />
      <path d="M20 4v4.5h-4.5" />
      <path d="M20 12a8 8 0 0 1-13.66 5.66L4 15.5" />
      <path d="M4 20v-4.5h4.5" />
    </>
  ),
  'help-circle': (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.2 9.3a2.8 2.8 0 1 1 4.2 2.6c-.9.5-1.4 1-1.4 2.1" />
      <circle cx="12" cy="17" r="0.15" fill="currentColor" stroke="currentColor" strokeWidth="1.6" />
    </>
  ),
  repo: (
    <>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="9" r="2.5" />
      <path d="M6 8.5V15.5" />
      <path d="M6 15.5c0-4.2 3.2-6.3 9.3-6.9" />
    </>
  )
}
