import type { DocPlane } from './nodeTypes';

/** Supported encoded image formats stored as binary blobs inside a document's canvases. */
export type CanvasMimeType = 'image/png' | 'image/jpeg' | 'image/svg+xml';

/** Origin, construction, or planar face source kind for a reference canvas. */
export type CanvasPlaneKind = 'xy' | 'xz' | 'yz' | 'construction' | 'face';

/**
 * A parametric reference image (decal/blueprint/photo) anchored on an origin plane,
 * construction plane, or planar body face. Display-only: never alters B-Rep geometry directly.
 */
export interface DocCanvas {
  /** Stable identifier (for example `canvas-1`). */
  id: string;
  /** Display name shown in the browser tree and inspector. */
  name: string;
  /** Content-addressed SHA-256 hex digest of the stored `u8` image bytes in `blobs`. */
  blob: string;
  /** Encoded image MIME type (`image/png`, `image/jpeg`, or `image/svg+xml`). */
  mimeType: CanvasMimeType;
  /** Intrinsic pixel width (`> 0`). */
  widthPx: number;
  /** Intrinsic pixel height (`> 0`). */
  heightPx: number;
  /** Base plane frame (`origin`, `normal`, `xAxis`) in world mm. */
  plane: DocPlane;
  /** Optional construction plane node index when bound to a parametric construction plane. */
  planeRef?: number;
  /** Source plane classification (`xy`, `xz`, `yz`, `construction`, or `face`). */
  planeKind?: CanvasPlaneKind;
  /** In-plane X center offset along `plane.xAxis` (mm). */
  offsetX: number;
  /** In-plane Y center offset along `normal × xAxis` (mm). */
  offsetY: number;
  /** In-plane counter-clockwise rotation about canvas center (degrees). */
  rotationDeg: number;
  /** Uniform scale in millimeters per image pixel (`> 0`). */
  scale: number;
  /** Horizontal flip across the vertical centerline. */
  flipX?: boolean;
  /** Vertical flip across the horizontal centerline. */
  flipY?: boolean;
  /** Viewport opacity in `[0, 1]`. */
  opacity: number;
  /** Viewport visibility toggle. */
  hidden?: boolean;
}
