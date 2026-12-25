/** The canvases whose light is not complete yet: its pictures are drawn between frames. A picture for a sheet waits for it (render/picture/stillFrame.ts). */
export const lightUnderway = new Set<object>();
