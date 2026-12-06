// Pixel-aligned framebuffer coordinate & NDC resolver for WebGL2 / WebGPU picking parity.
// Eliminates fractional-DPR vertical drift and floating-point boundary splits
// (e.g. projected 458.99999999999994 vs CSS pointer 459.0 reading different readPixels cells).

export interface ResolvedPickPixel {
  readonly px: number;
  readonly py: number;
  readonly dprX: number;
  readonly dprY: number;
  readonly pointerNdcX: number;
  readonly pointerNdcY: number;
  readonly sampleNdcX: number;
  readonly sampleNdcY: number;
  readonly inBounds: boolean;
}

const PIXEL_BOUNDARY_SNAP_EPS = 1e-9;

function snapFloor(value: number): number {
  return Math.floor(value + PIXEL_BOUNDARY_SNAP_EPS);
}

/**
 * Resolve exact WebGL framebuffer pixel `(px, py)` (origin bottom-left) and matching pointer/pixel-center NDCs
 * from local CSS canvas coordinates `(cssX, cssY)` across arbitrary DPRs (1, 1.25, 1.5, 2, 3).
 */
export function resolvePickPixel(
  cssX: number,
  cssY: number,
  clientWidth: number,
  clientHeight: number,
  fbWidth: number,
  fbHeight: number,
): ResolvedPickPixel {
  const safeW = Math.max(1, clientWidth);
  const safeH = Math.max(1, clientHeight);
  const safeFbW = Math.max(1, fbWidth);
  const safeFbH = Math.max(1, fbHeight);
  const dprX = safeFbW / safeW;
  const dprY = safeFbH / safeH;

  const px = snapFloor(cssX * dprX);
  // Flip CSS top-down Y to WebGL bottom-up readPixels Y using independent dprY.
  const fbTopY = snapFloor(cssY * dprY);
  const py = safeFbH - 1 - fbTopY;

  const inBounds =
    clientWidth > 0 &&
    clientHeight > 0 &&
    fbWidth > 0 &&
    fbHeight > 0 &&
    px >= 0 &&
    px < safeFbW &&
    py >= 0 &&
    py < safeFbH;

  const pointerNdcX = (2 * cssX) / safeW - 1;
  const pointerNdcY = 1 - (2 * cssY) / safeH;
  const sampleNdcX = (2 * (px + 0.5)) / safeFbW - 1;
  const sampleNdcY = (2 * (py + 0.5)) / safeFbH - 1;

  return {
    px,
    py,
    dprX,
    dprY,
    pointerNdcX,
    pointerNdcY,
    sampleNdcX,
    sampleNdcY,
    inBounds,
  };
}
