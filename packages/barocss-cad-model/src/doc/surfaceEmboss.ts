// Document validation and dependency-order helpers for the `surface-emboss` ModelNode.
import { CadPartLimits } from '@barocss/cad';
import { NODE_EXTRA_FIELDS, resolveDim, type BodyRef, type DocPlane, type ModelNode, type SurfaceEmbossNode } from './types';
import { textDimension, textRecord, textSizingProblem, textSourceProblem, textVector } from './validateHelpers';

const ALLOWED_FIELDS = new Set([
  'kind', 'parent', 'faces', 'sketch', 'sketches', 'text', 'mode',
  'depth', 'projection', 'direction', 'tolerance', 'tangentChain',
  'offsetX', 'offsetY', 'rotationDeg', 'name',
  ...NODE_EXTRA_FIELDS,
]);

const ALLOWED_TEXT_FIELDS = new Set(['text', 'font', 'size', 'at', 'tracking', 'tolerance', 'plane']);

function planeProblem(plane: unknown, label: string): string | null {
  if (!textRecord(plane)) return `${label}: plane must be an object with origin, normal, and xAxis.`;
  const keys = Object.keys(plane).sort().join(',');
  if (keys !== 'normal,origin,xAxis' || !textVector(plane.origin, true) || !textVector(plane.normal, false) || !textVector(plane.xAxis, false)) {
    return `${label}: plane must contain finite origin, normal, and xAxis vectors.`;
  }
  const nLen = Math.hypot(...plane.normal), xLen = Math.hypot(...plane.xAxis);
  if (!Number.isFinite(nLen) || !Number.isFinite(xLen) || nLen <= 1e-12 || xLen <= 1e-12) {
    return `${label}: plane normal and xAxis must be nonzero finite vectors.`;
  }
  const product = (plane.normal[0] * plane.xAxis[0] + plane.normal[1] * plane.xAxis[1] + plane.normal[2] * plane.xAxis[2]) / (nLen * xLen);
  if (Math.abs(product) > 1e-9) return `${label}: plane xAxis must be perpendicular to normal.`;
  return null;
}

/** Validate a stored or candidate `surface-emboss` node; returns a human-readable problem message or null. */
export function surfaceEmbossNodeProblem(
  node: unknown,
  parameters: Readonly<Record<string, number>> = {},
): string | null {
  if (!textRecord(node)) return 'Surface emboss must be an object.';
  if (node.kind !== 'surface-emboss') return 'Expected a surface-emboss node.';
  for (const key of Object.keys(node)) {
    if (!ALLOWED_FIELDS.has(key)) return `Surface emboss: unknown field ${key}.`;
  }

  const parent = node.parent as BodyRef | undefined;
  if (!textRecord(parent) || !Number.isInteger(parent.node) || parent.node < 0 || parent.side !== 'solid') {
    return 'Surface emboss: parent must be a solid BodyRef.';
  }

  const isWrap = node.projection === 'wrap';
  if (!Array.isArray(node.faces) || (!isWrap && node.faces.length < 1) || node.faces.length > 64) {
    return 'Surface emboss: faces must contain 1 to 64 face names.';
  }
  const seenFaces = new Set<string>();
  for (const face of node.faces) {
    if (typeof face !== 'string' || !face.trim() || face.includes('+') || face.includes('\0')) {
      return 'Surface emboss: faces entries must be exact non-empty face names.';
    }
    if (seenFaces.has(face)) return `Surface emboss: duplicate face name "${face}".`;
    seenFaces.add(face);
  }

  if (node.mode !== 'emboss' && node.mode !== 'deboss' && node.mode !== 'split-face') {
    return 'Surface emboss: mode must be "emboss", "deboss", or "split-face".';
  }

  const depth = node.depth !== undefined ? textDimension(node.depth, parameters) : null;
  if (node.mode !== 'split-face') {
    if (node.depth === undefined || depth === null || !(depth > 0)) {
      return 'Surface emboss: emboss and deboss require a positive depth in mm.';
    }
  } else if (node.depth !== undefined && (depth === null || depth < 0)) {
    return 'Surface emboss: split-face depth must be zero or omitted.';
  }

  if (node.projection !== undefined && node.projection !== 'along-direction' && node.projection !== 'closest-point' && node.projection !== 'wrap') {
    return 'Surface emboss: projection must be "along-direction", "closest-point", or "wrap".';
  }

  if (node.tangentChain !== undefined && typeof node.tangentChain !== 'boolean') {
    return 'Surface emboss: tangentChain must be a boolean.';
  }

  if (node.offsetX !== undefined && (typeof node.offsetX !== 'number' || !Number.isFinite(node.offsetX))) {
    return 'Surface emboss: offsetX must be a finite number.';
  }
  if (node.offsetY !== undefined && (typeof node.offsetY !== 'number' || !Number.isFinite(node.offsetY))) {
    return 'Surface emboss: offsetY must be a finite number.';
  }
  if (node.rotationDeg !== undefined && (typeof node.rotationDeg !== 'number' || !Number.isFinite(node.rotationDeg))) {
    return 'Surface emboss: rotationDeg must be a finite number.';
  }

  if (node.direction !== undefined) {
    if (!textVector(node.direction, false)) return 'Surface emboss: direction must be a finite 3D vector [dx, dy, dz].';
    if (Math.hypot(...node.direction) <= 1e-9) return 'Surface emboss: direction vector cannot be zero length.';
  }

  if (node.tolerance !== undefined && (typeof node.tolerance !== 'number' || !Number.isFinite(node.tolerance) || node.tolerance <= 0)) {
    return 'Surface emboss: tolerance must be a finite positive number.';
  }

  const hasSketch = node.sketch !== undefined;
  const hasSketches = node.sketches !== undefined;
  const hasText = node.text !== undefined;
  if (!hasSketch && !hasSketches && !hasText) {
    return 'Surface emboss: supply sketch, sketches, or text.';
  }
  if (hasText && (hasSketch || hasSketches)) {
    return 'Surface emboss: specify either text or sketch/sketches, not both.';
  }

  if (hasSketch && (typeof node.sketch !== 'number' || !Number.isSafeInteger(node.sketch) || node.sketch < 0)) {
    return 'Surface emboss: sketch must be a valid non-negative node index.';
  }
  if (hasSketches) {
    if (!Array.isArray(node.sketches) || node.sketches.length < 1 || node.sketches.length > CadPartLimits.edges) {
      return `Surface emboss: sketches must contain 1 to ${CadPartLimits.edges} sketch node indices.`;
    }
    for (const idx of node.sketches) {
      if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0) {
        return 'Surface emboss: each sketches entry must be a non-negative node index.';
      }
    }
  }

  if (hasText) {
    const tSpec = node.text;
    if (!textRecord(tSpec)) return 'Surface emboss text: must be a text specification object.';
    for (const k of Object.keys(tSpec)) {
      if (!ALLOWED_TEXT_FIELDS.has(k)) return `Surface emboss text: unknown field ${k}.`;
    }
    const srcProblem = textSourceProblem(tSpec, 'Surface emboss text');
    if (srcProblem) return srcProblem;
    const size = textDimension(tSpec.size, parameters);
    if (size === null || size <= 0) return 'Surface emboss text: size must resolve to a positive native length.';
    const szProblem = textSizingProblem(tSpec, parameters, size, 'Surface emboss text');
    if (szProblem) return szProblem;
    if (tSpec.at !== undefined) {
      if (!Array.isArray(tSpec.at) || tSpec.at.length !== 2 || resolveDim(tSpec.at[0], parameters) === null || resolveDim(tSpec.at[1], parameters) === null) {
        return 'Surface emboss text: at must be [Dim, Dim] resolving to finite numbers.';
      }
    }
    if (tSpec.plane !== undefined) {
      const pErr = planeProblem(tSpec.plane as DocPlane, 'Surface emboss text');
      if (pErr) return pErr;
    }
  }

  if (node.name !== undefined && (typeof node.name !== 'string' || !node.name.trim())) {
    return 'Surface emboss: name must be a non-empty string.';
  }

  return null;
}

/** Whether a node index precedes all dependencies of a `surface-emboss` node. */
export function surfaceEmbossOrderProblem(node: SurfaceEmbossNode, index: number): string | null {
  if (node.parent.node >= index) return 'Surface emboss: parent body must precede this feature.';
  if (node.sketch !== undefined && node.sketch >= index) return 'Surface emboss: sketch must precede this feature.';
  if (node.sketches?.some(s => s >= index)) return 'Surface emboss: all sketches must precede this feature.';
  return null;
}

/** Type guard for narrowed model node checks. */
export function isSurfaceEmbossNode(node: ModelNode): node is SurfaceEmbossNode {
  return node.kind === 'surface-emboss';
}
