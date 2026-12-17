/**
 * ISO 1302 / ASME Y14.36 Surface Texture & ISO 2553 / AWS A2.4 Weld Callout Symbols
 * (`@barocss/cad-projection/surface-weld-symbols`).
 *
 * Compiles manufacturing release drawing annotations into sheet-space (mm, Y-up) vector
 * primitives (`lines`, `circles`, `texts`) plus structured semantic PMI metadata so SVG,
 * vector PDF, DXF, and STEP AP242 exporters share a single 1:1 geometric representation.
 */

export type SymbolLayer = 'DIM';

export interface SymbolLinePrimitive {
  readonly layer: SymbolLayer;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly dash?: 'solid' | 'dashed';
}

export interface SymbolCirclePrimitive {
  readonly layer: SymbolLayer;
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly fill?: boolean;
}

export interface SymbolTextPrimitive {
  readonly layer: SymbolLayer;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly sizeMm: number;
  readonly anchor: 'start' | 'middle' | 'end';
}

export type SurfaceTextureStandard = 'ISO-1302' | 'ASME-Y14.36';
export type SurfaceTextureProcess = 'any' | 'removal-required' | 'removal-prohibited';
export type SurfaceTextureParameter = 'Ra' | 'Rz' | 'Rmax' | 'Rt';
export type SurfaceLayDirection = '=' | '⊥' | 'X' | 'M' | 'C' | 'R' | 'P';

export interface SurfaceTextureSpec {
  readonly id?: string;
  readonly standard?: SurfaceTextureStandard;
  readonly process: SurfaceTextureProcess;
  readonly parameter: SurfaceTextureParameter;
  readonly valueUm: number;
  readonly upperLimitUm?: number;
  readonly lowerLimitUm?: number;
  readonly lay?: SurfaceLayDirection;
  readonly machiningMethod?: string;
  readonly machiningAllowanceMm?: number;
  readonly allAround?: boolean;
  readonly target: readonly [number, number];
  readonly leaderTo?: readonly [number, number];
  readonly scale?: number;
}

export interface SurfaceTexturePmi {
  readonly kind: 'surface-texture';
  readonly standard: SurfaceTextureStandard;
  readonly process: SurfaceTextureProcess;
  readonly parameter: SurfaceTextureParameter;
  readonly valueUm: number;
  readonly upperLimitUm?: number;
  readonly lowerLimitUm?: number;
  readonly lay?: SurfaceLayDirection;
  readonly machiningMethod?: string;
  readonly machiningAllowanceMm?: number;
  readonly allAround: boolean;
}

export type WeldStandard = 'ISO-2553' | 'AWS-A2.4';
export type WeldType = 'fillet' | 'v-groove' | 'bevel' | 'square' | 'plug' | 'spot';
export type WeldSide = 'arrow' | 'other' | 'both';

export interface WeldCalloutSpec {
  readonly id?: string;
  readonly standard?: WeldStandard;
  readonly weldType: WeldType;
  readonly side: WeldSide;
  readonly legSizeMm?: number;
  readonly throatSizeMm?: number;
  readonly lengthMm?: number;
  readonly pitchMm?: number;
  readonly count?: number;
  readonly allAround?: boolean;
  readonly fieldWeld?: boolean;
  readonly tailNote?: string;
  readonly target: readonly [number, number];
  readonly referenceOrigin: readonly [number, number];
  readonly referenceDirection?: 1 | -1;
  readonly scale?: number;
}

export interface WeldCalloutPmi {
  readonly kind: 'weld-callout';
  readonly standard: WeldStandard;
  readonly weldType: WeldType;
  readonly side: WeldSide;
  readonly legSizeMm?: number;
  readonly throatSizeMm?: number;
  readonly lengthMm?: number;
  readonly pitchMm?: number;
  readonly count?: number;
  readonly allAround: boolean;
  readonly fieldWeld: boolean;
  readonly tailNote?: string;
}

export interface CompiledManufacturingSymbol<TPmi extends SurfaceTexturePmi | WeldCalloutPmi> {
  readonly id?: string;
  readonly kind: TPmi['kind'];
  readonly lines: readonly SymbolLinePrimitive[];
  readonly circles: readonly SymbolCirclePrimitive[];
  readonly texts: readonly SymbolTextPrimitive[];
  readonly pmi: TPmi;
}

const requirePositiveFinite = (value: number, label: string): number => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive finite number (got ${value})`);
  }
  return value;
};

const requireFinite = (value: number, label: string): number => {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number (got ${value})`);
  }
  return value;
};

const formatNum = (value: number): string => {
  if (Math.abs(value - Math.round(value)) < 1e-6) return String(Math.round(value));
  return Number(value.toFixed(3)).toString();
};

const escapeXml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/**
 * Compiles an ISO 1302 / ASME Y14.36 surface texture symbol into vector primitives and PMI metadata.
 */
export function compileSurfaceTextureSymbol(
  spec: SurfaceTextureSpec,
): CompiledManufacturingSymbol<SurfaceTexturePmi> {
  const valueUm = requirePositiveFinite(spec.valueUm, 'valueUm');
  const scale = requirePositiveFinite(spec.scale ?? 1, 'scale');
  const standard: SurfaceTextureStandard = spec.standard ?? 'ISO-1302';
  const [tx, ty] = [requireFinite(spec.target[0], 'target[0]'), requireFinite(spec.target[1], 'target[1]')];

  if (spec.upperLimitUm !== undefined) requirePositiveFinite(spec.upperLimitUm, 'upperLimitUm');
  if (spec.lowerLimitUm !== undefined) requirePositiveFinite(spec.lowerLimitUm, 'lowerLimitUm');
  if (spec.machiningAllowanceMm !== undefined) requirePositiveFinite(spec.machiningAllowanceMm, 'machiningAllowanceMm');

  const lines: SymbolLinePrimitive[] = [];
  const circles: SymbolCirclePrimitive[] = [];
  const texts: SymbolTextPrimitive[] = [];

  // Core ISO 1302 checkmark legs at 60° from horizontal
  const shortH = 3.5 * scale;
  const longH = 7.5 * scale;
  const tan60 = Math.sqrt(3);
  const leftX = tx - shortH / tan60;
  const leftY = ty + shortH;
  const rightX = tx + longH / tan60;
  const rightY = ty + longH;

  lines.push({ layer: 'DIM', x1: tx, y1: ty, x2: leftX, y2: leftY });
  lines.push({ layer: 'DIM', x1: tx, y1: ty, x2: rightX, y2: rightY });

  if (spec.process === 'removal-required') {
    lines.push({ layer: 'DIM', x1: leftX, y1: leftY, x2: tx + shortH / tan60, y2: leftY });
  } else if (spec.process === 'removal-prohibited') {
    circles.push({
      layer: 'DIM',
      cx: tx,
      cy: ty + shortH * 0.56,
      r: shortH * 0.42,
    });
  }

  const shelfLen = Math.max(10 * scale, (spec.machiningMethod?.length ?? 0) * 1.9 * scale);
  const needsShelf = Boolean(spec.machiningMethod || spec.allAround || spec.upperLimitUm !== undefined);
  if (needsShelf) {
    lines.push({ layer: 'DIM', x1: rightX, y1: rightY, x2: rightX + shelfLen, y2: rightY });
  }
  if (spec.allAround) {
    circles.push({ layer: 'DIM', cx: rightX, cy: rightY, r: 1.4 * scale });
  }

  if (spec.leaderTo) {
    lines.push({
      layer: 'DIM',
      x1: tx,
      y1: ty,
      x2: requireFinite(spec.leaderTo[0], 'leaderTo[0]'),
      y2: requireFinite(spec.leaderTo[1], 'leaderTo[1]'),
    });
  }

  const label = `${spec.parameter} ${formatNum(valueUm)}`;
  texts.push({
    layer: 'DIM',
    x: rightX + (needsShelf ? shelfLen * 0.5 : 0.8 * scale),
    y: rightY - 2.6 * scale,
    text: label,
    sizeMm: 2.5 * scale,
    anchor: needsShelf ? 'middle' : 'start',
  });

  if (spec.machiningMethod) {
    texts.push({
      layer: 'DIM',
      x: rightX + shelfLen * 0.5,
      y: rightY + 1.0 * scale,
      text: spec.machiningMethod,
      sizeMm: 2.2 * scale,
      anchor: 'middle',
    });
  }
  if (spec.lay) {
    texts.push({
      layer: 'DIM',
      x: tx + 1.8 * scale,
      y: ty + 0.6 * scale,
      text: spec.lay,
      sizeMm: 2.4 * scale,
      anchor: 'start',
    });
  }
  if (spec.machiningAllowanceMm !== undefined) {
    texts.push({
      layer: 'DIM',
      x: leftX - 1.2 * scale,
      y: ty + 0.6 * scale,
      text: formatNum(spec.machiningAllowanceMm),
      sizeMm: 2.2 * scale,
      anchor: 'end',
    });
  }

  return {
    ...(spec.id ? { id: spec.id } : {}),
    kind: 'surface-texture',
    lines,
    circles,
    texts,
    pmi: {
      kind: 'surface-texture',
      standard,
      process: spec.process,
      parameter: spec.parameter,
      valueUm,
      ...(spec.upperLimitUm !== undefined ? { upperLimitUm: spec.upperLimitUm } : {}),
      ...(spec.lowerLimitUm !== undefined ? { lowerLimitUm: spec.lowerLimitUm } : {}),
      ...(spec.lay ? { lay: spec.lay } : {}),
      ...(spec.machiningMethod ? { machiningMethod: spec.machiningMethod } : {}),
      ...(spec.machiningAllowanceMm !== undefined ? { machiningAllowanceMm: spec.machiningAllowanceMm } : {}),
      allAround: Boolean(spec.allAround),
    },
  };
}

const addWeldGlyph = (
  lines: SymbolLinePrimitive[],
  circles: SymbolCirclePrimitive[],
  weldType: WeldType,
  cx: number,
  refY: number,
  dirY: 1 | -1,
  size: number,
): void => {
  const h = size * dirY;
  switch (weldType) {
    case 'fillet':
      lines.push({ layer: 'DIM', x1: cx - size * 0.5, y1: refY, x2: cx - size * 0.5, y2: refY + h });
      lines.push({ layer: 'DIM', x1: cx - size * 0.5, y1: refY + h, x2: cx + size * 0.5, y2: refY });
      break;
    case 'v-groove':
      lines.push({ layer: 'DIM', x1: cx, y1: refY, x2: cx - size * 0.55, y2: refY + h });
      lines.push({ layer: 'DIM', x1: cx, y1: refY, x2: cx + size * 0.55, y2: refY + h });
      break;
    case 'bevel':
      lines.push({ layer: 'DIM', x1: cx - size * 0.3, y1: refY, x2: cx - size * 0.3, y2: refY + h });
      lines.push({ layer: 'DIM', x1: cx - size * 0.3, y1: refY, x2: cx + size * 0.5, y2: refY + h });
      break;
    case 'square':
      lines.push({ layer: 'DIM', x1: cx - size * 0.25, y1: refY, x2: cx - size * 0.25, y2: refY + h });
      lines.push({ layer: 'DIM', x1: cx + size * 0.25, y1: refY, x2: cx + size * 0.25, y2: refY + h });
      break;
    case 'plug':
      lines.push({ layer: 'DIM', x1: cx - size * 0.5, y1: refY, x2: cx - size * 0.5, y2: refY + h * 0.65 });
      lines.push({ layer: 'DIM', x1: cx - size * 0.5, y1: refY + h * 0.65, x2: cx + size * 0.5, y2: refY + h * 0.65 });
      lines.push({ layer: 'DIM', x1: cx + size * 0.5, y1: refY + h * 0.65, x2: cx + size * 0.5, y2: refY });
      break;
    case 'spot':
      circles.push({ layer: 'DIM', cx, cy: refY + h * 0.5, r: size * 0.42 });
      break;
  }
};

/**
 * Compiles an ISO 2553 / AWS A2.4 weld callout symbol into vector primitives and PMI metadata.
 */
export function compileWeldCalloutSymbol(
  spec: WeldCalloutSpec,
): CompiledManufacturingSymbol<WeldCalloutPmi> {
  if (spec.legSizeMm === undefined && spec.throatSizeMm === undefined) {
    throw new Error('weld callout requires at least one of legSizeMm or throatSizeMm');
  }
  if (spec.legSizeMm !== undefined) requirePositiveFinite(spec.legSizeMm, 'legSizeMm');
  if (spec.throatSizeMm !== undefined) requirePositiveFinite(spec.throatSizeMm, 'throatSizeMm');
  if (spec.lengthMm !== undefined) requirePositiveFinite(spec.lengthMm, 'lengthMm');
  if (spec.pitchMm !== undefined) requirePositiveFinite(spec.pitchMm, 'pitchMm');
  if (spec.count !== undefined && (!Number.isInteger(spec.count) || spec.count <= 0)) {
    throw new Error(`count must be a positive integer (got ${spec.count})`);
  }

  const standard: WeldStandard = spec.standard ?? 'ISO-2553';
  const scale = requirePositiveFinite(spec.scale ?? 1, 'scale');
  const dir: 1 | -1 = spec.referenceDirection ?? 1;
  const [tx, ty] = [requireFinite(spec.target[0], 'target[0]'), requireFinite(spec.target[1], 'target[1]')];
  const [rx, ry] = [requireFinite(spec.referenceOrigin[0], 'referenceOrigin[0]'), requireFinite(spec.referenceOrigin[1], 'referenceOrigin[1]')];

  const lines: SymbolLinePrimitive[] = [];
  const circles: SymbolCirclePrimitive[] = [];
  const texts: SymbolTextPrimitive[] = [];

  const refLen = 18 * scale;
  const refEndX = rx + dir * refLen;
  const symX = rx + dir * (refLen * 0.5);
  const symSize = 4.0 * scale;

  // Leader line and arrow tip
  lines.push({ layer: 'DIM', x1: tx, y1: ty, x2: rx, y2: ry });
  const dx = tx - rx;
  const dy = ty - ry;
  const len = Math.hypot(dx, dy);
  if (len > 1e-6) {
    const ux = dx / len;
    const uy = dy / len;
    const headLen = 2.6 * scale;
    const headW = 1.0 * scale;
    lines.push({ layer: 'DIM', x1: tx, y1: ty, x2: tx - ux * headLen - uy * headW, y2: ty - uy * headLen + ux * headW });
    lines.push({ layer: 'DIM', x1: tx, y1: ty, x2: tx - ux * headLen + uy * headW, y2: ty - uy * headLen - ux * headW });
  }

  // Reference line (+ ISO 2553 dashed identification line)
  lines.push({ layer: 'DIM', x1: rx, y1: ry, x2: refEndX, y2: ry });
  if (standard === 'ISO-2553') {
    lines.push({ layer: 'DIM', x1: rx, y1: ry - 1.4 * scale, x2: refEndX, y2: ry - 1.4 * scale, dash: 'dashed' });
  }

  if (spec.allAround) {
    circles.push({ layer: 'DIM', cx: rx, cy: ry, r: 1.5 * scale });
  }
  if (spec.fieldWeld) {
    const flagTopY = ry + 4.8 * scale;
    lines.push({ layer: 'DIM', x1: rx, y1: ry, x2: rx, y2: flagTopY });
    lines.push({ layer: 'DIM', x1: rx, y1: flagTopY, x2: rx + dir * 2.8 * scale, y2: flagTopY - 1.2 * scale });
    lines.push({ layer: 'DIM', x1: rx + dir * 2.8 * scale, y1: flagTopY - 1.2 * scale, x2: rx, y2: flagTopY - 2.4 * scale });
  }

  if (spec.side === 'arrow' || spec.side === 'both') {
    addWeldGlyph(lines, circles, spec.weldType, symX, ry, -1, symSize);
  }
  if (spec.side === 'other' || spec.side === 'both') {
    addWeldGlyph(lines, circles, spec.weldType, symX, ry, 1, symSize);
  }

  const sizeParts: string[] = [];
  if (spec.throatSizeMm !== undefined) sizeParts.push(`a${formatNum(spec.throatSizeMm)}`);
  if (spec.legSizeMm !== undefined) sizeParts.push(`z${formatNum(spec.legSizeMm)}`);
  const sizeLabel = sizeParts.join(' ');
  const sizeY = spec.side === 'other' ? ry + 1.4 * scale : ry - 3.6 * scale;
  texts.push({
    layer: 'DIM',
    x: symX - dir * 3.0 * scale,
    y: sizeY,
    text: sizeLabel,
    sizeMm: 2.5 * scale,
    anchor: dir === 1 ? 'end' : 'start',
  });

  if (spec.lengthMm !== undefined || spec.pitchMm !== undefined || spec.count !== undefined) {
    const countPrefix = spec.count !== undefined ? `${spec.count}×` : '';
    const lenText = spec.lengthMm !== undefined ? formatNum(spec.lengthMm) : '';
    const pitchText = spec.pitchMm !== undefined ? `(${formatNum(spec.pitchMm)})` : '';
    texts.push({
      layer: 'DIM',
      x: symX + dir * 3.0 * scale,
      y: sizeY,
      text: `${countPrefix}${lenText}${pitchText}`,
      sizeMm: 2.3 * scale,
      anchor: dir === 1 ? 'start' : 'end',
    });
  }

  if (spec.tailNote) {
    const tailX = refEndX + dir * 2.5 * scale;
    lines.push({ layer: 'DIM', x1: refEndX, y1: ry, x2: tailX, y2: ry + 2.5 * scale });
    lines.push({ layer: 'DIM', x1: refEndX, y1: ry, x2: tailX, y2: ry - 2.5 * scale });
    texts.push({
      layer: 'DIM',
      x: tailX + dir * 1.2 * scale,
      y: ry - 0.8 * scale,
      text: spec.tailNote,
      sizeMm: 2.3 * scale,
      anchor: dir === 1 ? 'start' : 'end',
    });
  }

  return {
    ...(spec.id ? { id: spec.id } : {}),
    kind: 'weld-callout',
    lines,
    circles,
    texts,
    pmi: {
      kind: 'weld-callout',
      standard,
      weldType: spec.weldType,
      side: spec.side,
      ...(spec.legSizeMm !== undefined ? { legSizeMm: spec.legSizeMm } : {}),
      ...(spec.throatSizeMm !== undefined ? { throatSizeMm: spec.throatSizeMm } : {}),
      ...(spec.lengthMm !== undefined ? { lengthMm: spec.lengthMm } : {}),
      ...(spec.pitchMm !== undefined ? { pitchMm: spec.pitchMm } : {}),
      ...(spec.count !== undefined ? { count: spec.count } : {}),
      allAround: Boolean(spec.allAround),
      fieldWeld: Boolean(spec.fieldWeld),
      ...(spec.tailNote ? { tailNote: spec.tailNote } : {}),
    },
  };
}

/** Renders a single compiled manufacturing symbol as an SVG `<g>` fragment. */
export function renderManufacturingSymbolSvg(
  symbol: CompiledManufacturingSymbol<SurfaceTexturePmi | WeldCalloutPmi>,
): string {
  const parts: string[] = [];
  for (const l of symbol.lines) {
    const dash = l.dash === 'dashed' ? ' stroke-dasharray="1.8,1.2"' : '';
    parts.push(`<line x1="${l.x1.toFixed(3)}" y1="${l.y1.toFixed(3)}" x2="${l.x2.toFixed(3)}" y2="${l.y2.toFixed(3)}"${dash}/>`);
  }
  for (const c of symbol.circles) {
    parts.push(`<circle cx="${c.cx.toFixed(3)}" cy="${c.cy.toFixed(3)}" r="${c.r.toFixed(3)}" fill="${c.fill ? 'currentColor' : 'none'}"/>`);
  }
  for (const t of symbol.texts) {
    parts.push(`<text x="${t.x.toFixed(3)}" y="${t.y.toFixed(3)}" font-size="${t.sizeMm.toFixed(2)}" text-anchor="${t.anchor}">${escapeXml(t.text)}</text>`);
  }
  const idAttr = symbol.id ? ` data-id="${escapeXml(symbol.id)}"` : '';
  return `<g data-symbol="${symbol.kind}" data-standard="${symbol.pmi.standard}"${idAttr}>\n${parts.join('\n')}\n</g>`;
}

/** Renders a collection of compiled surface/weld symbols inside a `DIM` SVG layer group. */
export function renderManufacturingAnnotationsSvg(
  symbols: readonly CompiledManufacturingSymbol<SurfaceTexturePmi | WeldCalloutPmi>[],
): string {
  return `<g data-layer="DIM" stroke="#0f172a" stroke-width="0.25" fill="#0f172a" font-family="sans-serif">\n${symbols.map(renderManufacturingSymbolSvg).join('\n')}\n</g>`;
}
