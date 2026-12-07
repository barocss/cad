import type { CameraFitArea } from './camera';

const PADDING = 12;

/** Read the current space between Studio's persistent controls when a model frame is requested. */
export function modelFitArea(canvas: HTMLCanvasElement): CameraFitArea | undefined {
  const studio = canvas.closest('.studio');
  if (!studio) return undefined;
  const toolbar = studio.querySelector('nav.toolbar');
  if (!toolbar?.getClientRects().length) return undefined;
  const box = canvas.getBoundingClientRect();
  const toolbarBox = toolbar.getBoundingClientRect();
  const isHorizontalRibbon = toolbarBox.width > toolbarBox.height * 2;
  const panels = (selector: string) => Array.from(studio.querySelectorAll(selector), element => element.getBoundingClientRect())
    .filter(rect => rect.width > 0 && rect.height > 0 && rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top);
  const left = (isHorizontalRibbon ? box.left : Math.max(box.left, toolbarBox.right)) + PADDING;
  const right = Math.min(box.right, ...panels('.dock, .dock-strip').map(rect => rect.left)) - PADDING;
  const top = Math.max(box.top, ...(isHorizontalRibbon ? [toolbarBox.bottom] : []), ...panels('.topbar, .view-cube').map(rect => rect.bottom)) + PADDING;
  const bottom = Math.min(box.bottom, ...panels('.corner-right, .corner-right .previews, .history').map(rect => rect.top)) - PADDING;
  if (right <= left || bottom <= top) return undefined;
  return { left: (left - box.left) / box.width, right: (right - box.left) / box.width,
    top: (top - box.top) / box.height, bottom: (bottom - box.top) / box.height };
}

/** The canvas-pixel box not covered by the docked panel (or its strip), inset by `inset`: where on-canvas chips stay readable. */
export function stageVisibleBox(canvas: HTMLCanvasElement, inset = 4): { left: number; top: number; right: number; bottom: number } {
  const box = canvas.getBoundingClientRect(), w = canvas.clientWidth, h = canvas.clientHeight;
  const studio = canvas.closest('.studio');
  let right = w;
  if (studio) for (const element of studio.querySelectorAll('.dock, .dock-strip')) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.left > box.left && rect.left < box.right && rect.top < box.bottom && rect.bottom > box.top) right = Math.min(right, rect.left - box.left);
  }
  return { left: inset, top: inset, right: right - inset, bottom: h - inset };
}
