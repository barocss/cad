import type { ExplodeTextPoint } from '@barocss/cad';
import {
  explodeTextContours,
  extrudeExplodedText,
  type ExplodeTextContoursOptions,
  type ExplodedTextContoursResult,
  type ExtrudedExplodedTextResult,
} from '@barocss/plugin-vcarve-text';
import { projectGeometry } from './scene.js';
import type { GeometryProjectionDocument, ProjectionItem, SceneProjectionOptions } from './scene-types.js';

export interface ExplodedTextProjectionItemsOptions extends ExplodeTextContoursOptions {
  /** Include exploded exact cubic BSpline `Curve` items in the projection scene. Default: true. */
  readonly includeCurves?: boolean;
  /** Optional extrusion height (mm) to also project the watertight solid B-rep. */
  readonly height?: number;
  /** Optional extrusion base height (mm). Default: 0. */
  readonly from?: number;
}

export interface ExplodedTextProjectionItemsResult {
  readonly items: ProjectionItem[];
  readonly exploded: ExplodedTextContoursResult;
  readonly extruded?: ExtrudedExplodedTextResult;
}

export interface ProjectExplodedTextResult extends ExplodedTextProjectionItemsResult {
  readonly document: GeometryProjectionDocument;
}

/**
 * Convert raw/placed glyph contours into `ProjectionItem[]` containing exact exploded
 * quadratic-to-cubic BSpline `Curve` items and (when `height > 0`) an extruded B-rep solid.
 */
export function explodedTextProjectionItems(
  contours: readonly (readonly ExplodeTextPoint[])[],
  options: ExplodedTextProjectionItemsOptions = {},
): ExplodedTextProjectionItemsResult {
  const idPrefix = options.idPrefix ?? 'text';
  const exploded = explodeTextContours(contours, { ...options, idPrefix });
  const items: ProjectionItem[] = [];
  if (options.includeCurves !== false) {
    for (let i = 0; i < exploded.cubicCurves.length; i++) {
      items.push({ kind: 'curve', id: `${idPrefix}_curve_${i}`, curve: exploded.cubicCurves[i] });
    }
  }
  let extruded: ExtrudedExplodedTextResult | undefined;
  if (options.height !== undefined && exploded.components.length > 0) {
    extruded = extrudeExplodedText(exploded.components, {
      height: options.height,
      from: options.from,
      id: `${idPrefix}_solid`,
      tag: idPrefix,
    });
    items.push({ kind: 'brep', id: `${idPrefix}_solid`, brep: extruded.brep });
  }
  return { items, exploded, ...(extruded ? { extruded } : {}) };
}

/**
 * Explode glyph contours into cubic NURBS curves (and optional extruded B-rep solid) and project
 * them into 2D vector curves / SVG / raster views via `projectGeometry`.
 */
export function projectExplodedText(
  contours: readonly (readonly ExplodeTextPoint[])[],
  options: ExplodedTextProjectionItemsOptions & { readonly projection?: SceneProjectionOptions } = {},
): ProjectExplodedTextResult {
  const { projection, ...rest } = options;
  const built = explodedTextProjectionItems(contours, rest);
  const document = projectGeometry(built.items, projection);
  return { ...built, document };
}
