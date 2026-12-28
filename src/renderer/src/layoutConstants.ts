/** Shared header row height for the canvas-dock header, so the two
 *  sit level with each other across the workspace/canvas boundary. */
export const HEADER_HEIGHT = 52

/** Fixed width of the right-hand icon rail (Copilot / Version history / … — see
 *  RightIconRail.tsx), always visible at the window's true right edge. Matches the
 *  ~140px the OS-drawn minimize/maximize/close cluster (`titleBarOverlay`, see
 *  main/window.ts) needs, so nothing behind the rail ever has to duck under it — the
 *  same number `WorkspacePane` used to reserve on its own header before this rail took
 *  over that job for the whole right side. 140 is the floor; 184 leaves room for readable labels,
 *  status icons and the scrollbar without cutting off "Project Settings". */
export const RIGHT_RAIL_WIDTH = 184
