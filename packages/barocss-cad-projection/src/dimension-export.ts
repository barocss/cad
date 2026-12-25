import {
  assertFiniteDimensionPlacement,
  type AutoDimensionPlacement,
} from './auto-dimensioning.js';

export interface DimensionExportOptions {
  /** DXF layer name (default: `DIMENSIONS`). */
  readonly layer?: string;
  /** Text height in drawing units (default: `3.5`). */
  readonly textHeight?: number;
  /** Stroke width for PDF line operators (default: `0.25`). */
  readonly strokeWidth?: number;
}

function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function sanitizeDxfText(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim();
}

function dxfLine(layer: string, x1: number, y1: number, x2: number, y2: number): string[] {
  return [
    '0', 'LINE',
    '8', layer,
    '10', x1.toFixed(3),
    '20', y1.toFixed(3),
    '30', '0.000',
    '11', x2.toFixed(3),
    '21', y2.toFixed(3),
    '31', '0.000',
  ];
}

function dxfText(
  layer: string,
  x: number,
  y: number,
  height: number,
  label: string,
): string[] {
  return [
    '0', 'TEXT',
    '8', layer,
    '10', x.toFixed(3),
    '20', y.toFixed(3),
    '30', '0.000',
    '40', height.toFixed(3),
    '1', sanitizeDxfText(label),
  ];
}

/**
 * Renders computed 2D auto-dimension placements as DXF ENTITIES lines and text records.
 */
export function renderDimensionsDxf(
  dimensions: readonly AutoDimensionPlacement[],
  options: DimensionExportOptions = {},
): string {
  const layer = options.layer?.trim() || 'DIMENSIONS';
  const textHeight = options.textHeight ?? 3.5;
  if (!Number.isFinite(textHeight) || textHeight <= 0) {
    throw new Error('textHeight must be a positive finite number');
  }

  const out: string[] = [];
  for (const d of dimensions) {
    assertFiniteDimensionPlacement(d);
    if (d.kind === 'callout') {
      out.push(...dxfText(layer, d.textX, d.textY, textHeight, d.label));
    } else if (d.axis === 'x') {
      out.push(
        ...dxfLine(layer, d.startCoord, d.textY, d.endCoord, d.textY),
        ...dxfText(layer, d.textX, d.textY + 1.0, textHeight, d.label),
      );
    } else {
      out.push(
        ...dxfLine(layer, d.textX, d.startCoord, d.textX, d.endCoord),
        ...dxfText(layer, d.textX - 1.0, d.textY, textHeight, d.label),
      );
    }
  }
  return out.join('\n');
}

/**
 * Renders computed 2D auto-dimension placements as deterministic Vector PDF content-stream operators.
 */
export function renderDimensionsPdfOps(
  dimensions: readonly AutoDimensionPlacement[],
  options: DimensionExportOptions = {},
): string {
  const textHeight = options.textHeight ?? 3.5;
  const strokeWidth = options.strokeWidth ?? 0.25;
  if (!Number.isFinite(textHeight) || textHeight <= 0) {
    throw new Error('textHeight must be a positive finite number');
  }
  if (!Number.isFinite(strokeWidth) || strokeWidth <= 0) {
    throw new Error('strokeWidth must be a positive finite number');
  }

  const ops: string[] = ['q', `${strokeWidth.toFixed(3)} w`, '0 0 0 RG', '0 0 0 rg'];
  for (const d of dimensions) {
    assertFiniteDimensionPlacement(d);
    const label = escapePdfText(d.label);
    if (d.kind === 'callout') {
      ops.push(
        'BT',
        `/F1 ${textHeight.toFixed(2)} Tf`,
        `1 0 0 1 ${d.textX.toFixed(3)} ${d.textY.toFixed(3)} Tm`,
        `(${label}) Tj`,
        'ET',
      );
    } else if (d.axis === 'x') {
      ops.push(
        `${d.startCoord.toFixed(3)} ${d.textY.toFixed(3)} m ${d.endCoord.toFixed(3)} ${d.textY.toFixed(3)} l S`,
        'BT',
        `/F1 ${textHeight.toFixed(2)} Tf`,
        `1 0 0 1 ${d.textX.toFixed(3)} ${(d.textY + 1.0).toFixed(3)} Tm`,
        `(${label}) Tj`,
        'ET',
      );
    } else {
      ops.push(
        `${d.textX.toFixed(3)} ${d.startCoord.toFixed(3)} m ${d.textX.toFixed(3)} ${d.endCoord.toFixed(3)} l S`,
        'BT',
        `/F1 ${textHeight.toFixed(2)} Tf`,
        `1 0 0 1 ${(d.textX - 1.0).toFixed(3)} ${d.textY.toFixed(3)} Tm`,
        `(${label}) Tj`,
        'ET',
      );
    }
  }
  ops.push('Q');
  return ops.join('\n');
}
