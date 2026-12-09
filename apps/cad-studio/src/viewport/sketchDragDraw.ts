export type SketchDragDrawTool = 'rectangle' | 'circle';

export interface SketchDragDrawState {
  tool: SketchDragDrawTool;
  start: [number, number];
  started: boolean;
}

export const SKETCH_DRAG_DRAW_THRESHOLD_PX = 6;

export function isSketchDragDrawTool(tool: string | undefined): tool is SketchDragDrawTool {
  return tool === 'rectangle' || tool === 'circle';
}

export function shouldBeginSketchDragDraw(
  state: SketchDragDrawState | undefined,
  tool: string | undefined,
  drafting: boolean,
  buttons: number,
  x0: number | undefined,
  y0: number | undefined,
  x: number,
  y: number,
): boolean {
  if (!state || state.started || drafting || buttons !== 1 || state.tool !== tool) return false;
  if (x0 === undefined || y0 === undefined) return false;
  return Math.hypot(x - x0, y - y0) > SKETCH_DRAG_DRAW_THRESHOLD_PX;
}
