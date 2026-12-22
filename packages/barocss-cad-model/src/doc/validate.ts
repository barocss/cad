// Acceptance validators for text, profile-relief, weld-bead, band-surface, cylindrical-wrap, rectangular/linear feature patterns, and direct face edits.
import { CadPartLimits } from '@barocss/cad';
import { leafBodies } from './graph';
import { BAND_MAX_EDGES, NODE_EXTRA_FIELDS, resolveDim, type BodyRef, type ModelNode } from './types';
import { assemblyDocumentCountProblem, textDimension, textRecord, textSizingProblem, textSourceProblem, textVector } from './validateHelpers';
import { surfaceEmbossNodeProblem, surfaceEmbossOrderProblem } from './surfaceEmboss';

export * from './validateFaceEdits';
export * from './validateFreeformSurface';
export * from './frameIsolation';
export * from './contactSets';
export { splitOutputNodesProblem } from './splitOutput';

/** Current text-node admission only; no missing fields are filled and no source data is rewritten. */
export function textNodeProblem(input: unknown, parameters: Readonly<Record<string, number>>): string | null {
  if (!textRecord(input) || input.kind !== 'text') return 'Text solid: a text recipe object is required.';
  const allowed = new Set(['kind', 'text', 'font', 'style', 'size', 'height', 'strokeWidth', 'tolerance', 'tracking', 'plane', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `Text solid: unknown field ${key}.`;
  const sourceProblem = textSourceProblem(input, 'Text solid');
  if (sourceProblem) return sourceProblem;
  const style = input.style ?? 'outline';
  const isCenterline = style === 'single-line' || style === 'skeleton';
  const size = textDimension(input.size, parameters);
  if (size === null || size <= 0) return 'Text solid: size and height must resolve to positive native lengths.';
  if (isCenterline) {
    if (input.height !== undefined) {
      const height = textDimension(input.height, parameters);
      if (height === null || height < 0) return 'Text solid: height for single-line/skeleton text must be non-negative.';
    }
  } else {
    const height = textDimension(input.height, parameters);
    if (height === null || height <= 0) return 'Text solid: size and height must resolve to positive native lengths.';
  }
  const sizingProblem = textSizingProblem(input, parameters, size, 'Text solid');
  if (sizingProblem) return sizingProblem;
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Text solid: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Text solid: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Text solid: bought must be boolean.';
  if (input.plane !== undefined) {
    const p = input.plane;
    if (!textRecord(p) || Object.keys(p).sort().join(',') !== 'normal,origin,xAxis' || !textVector(p.origin, true) || !textVector(p.normal, false) || !textVector(p.xAxis, false)) return 'Text solid: plane must contain finite origin, normal and xAxis vectors.';
    const n = Math.hypot(...p.normal), x = Math.hypot(...p.xAxis);
    if (!Number.isFinite(n) || !Number.isFinite(x) || n <= 1e-12 || x <= 1e-12) return 'Text solid: plane directions must be nonzero and representable.';
    const product = p.normal[0] / n * (p.xAxis[0] / x) + p.normal[1] / n * (p.xAxis[1] / x) + p.normal[2] / n * (p.xAxis[2] / x);
    if (Math.abs(product) > 1e-9) return 'Text solid: plane xAxis must be perpendicular to its normal.';
  }
  return null;
}

function reliefSignatureProblem(value: unknown): boolean {
  if (!textRecord(value)) return true;
  for (const key of Object.keys(value)) if (key !== 'k' && key !== 'p' && key !== 'd' && key !== 's' && key !== 'r' && key !== 'n') return true;
  if (value.k !== 'plane' || !textVector(value.p, true) || !textVector(value.d, false) || Math.hypot(...value.d) <= 1e-12 || !Number.isFinite(Math.hypot(...value.d))) return true;
  if (typeof value.s !== 'number' || !Number.isFinite(value.s) || value.s < 0) return true;
  if (value.r !== undefined && (typeof value.r !== 'number' || !Number.isFinite(value.r) || value.r < 0)) return true;
  return value.n !== undefined && value.n !== 1;
}

/** Structural admission only. An omitted selected-face signature is refused later at native expansion. */
export function textReliefNodeProblem(input: unknown, parameters: Readonly<Record<string, number>>): string | null {
  if (!textRecord(input) || input.kind !== 'text-relief') return 'Text relief: a text recipe modifier is required.';
  const allowed = new Set(['kind', 'parent', 'faces', 'text', 'font', 'style', 'size', 'at', 'depth', 'strokeWidth', 'mode', 'tolerance', 'tracking', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `Text relief: unknown field ${key}.`;
  const sourceProblem = textSourceProblem(input, 'Text relief');
  if (sourceProblem) return sourceProblem;
  const size = textDimension(input.size, parameters), depth = textDimension(input.depth, parameters);
  if (size === null || size <= 0 || depth === null || depth <= 0) return 'Text relief: size and depth must resolve to positive native lengths.';
  const sizingProblem = textSizingProblem(input, parameters, size, 'Text relief');
  if (sizingProblem) return sizingProblem;
  if (!Array.isArray(input.at) || input.at.length !== 2 || textDimension(input.at[0], parameters) === null || textDimension(input.at[1], parameters) === null) return 'Text relief: at must contain two finite native dimensions.';
  const parent = input.parent;
  if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || !Number.isSafeInteger(parent.node) || (parent.node as number) < 0 || typeof parent.side !== 'string' || !/^(solid|negative|positive|instance[123]|part(0|[1-9]\d*))$/.test(parent.side)) return 'Text relief: a valid parent body reference is required.';
  if (!Array.isArray(input.faces) || input.faces.length !== 1 || typeof input.faces[0] !== 'string' || !input.faces[0].trim() || input.faces[0].includes('+') || input.faces[0].includes('\0')) return 'Text relief: exactly one unmerged persistent face name is required.';
  if (input.mode !== 'emboss' && input.mode !== 'engrave') return 'Text relief: mode must be emboss or engrave.';
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Text relief: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Text relief: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Text relief: bought must be boolean.';
  if (input.held !== undefined && typeof input.held !== 'string') return 'Text relief: held must be a string.';
  if (input.rematched !== undefined) {
    if (!textRecord(input.rematched)) return 'Text relief: rematched values must be persistent names.';
    for (const name of Object.values(input.rematched)) if (typeof name !== 'string') return 'Text relief: rematched values must be persistent names.';
  }
  if (input.sigs !== undefined) {
    if (!textRecord(input.sigs)) return 'Text relief: sigs must be a signature record.';
    for (const signature of Object.values(input.sigs)) if (reliefSignatureProblem(signature)) return 'Text relief: face signatures must be individual finite plane signatures.';
  }
  return null;
}

/**
 * Structural admission of a band-surface node (B2): known fields, two earlier visible bodies, bounded edge-name lists with
 * no name on both sides. The kernel proves the chains. Thickening is refused until exact thicken (#2258).
 */
export function bandSurfaceNodeProblem(input: unknown, nodes: readonly ModelNode[], parameters: Readonly<Record<string, number>>): string | null {
  void parameters;
  if (!textRecord(input) || input.kind !== 'band-surface') return 'Band surface: a band-surface node is required.';
  if (input.thickness !== undefined || input.side !== undefined) return 'Band surface: band thickening waits on exact thicken (#2258).';
  const allowed = new Set(['kind', 'version', 'a', 'b', 'flip', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `Band surface: unknown field ${key}.`;
  if (input.version !== 1) return 'Band surface: version must be 1.';
  if (input.flip !== undefined && input.flip !== true) return 'Band surface: flip, when present, must be true.';
  const leaves = leafBodies(nodes), seen = new Set<string>();
  for (const key of ['a', 'b'] as const) {
    const side = input[key], label = `side ${key.toUpperCase()}`;
    if (!textRecord(side) || Object.keys(side).sort().join(',') !== 'edges,parent') return `Band surface: ${label} needs a parent body and edges.`;
    const parent = side.parent;
    if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || !Number.isSafeInteger(parent.node) || (parent.node as number) < 0 || typeof parent.side !== 'string') return `Band surface: ${label} needs a body reference.`;
    if (!leaves.some(l => l.node === parent.node && l.side === parent.side)) return `Band surface: ${label} is not a visible body (feature ${String(parent.node)}).`;
    const edges = side.edges;
    if (!Array.isArray(edges) || edges.length < 1 || edges.length > BAND_MAX_EDGES) return `Band surface: ${label} needs 1 to ${BAND_MAX_EDGES} edge names.`;
    for (const name of edges) {
      if (typeof name !== 'string' || !name.trim() || name.includes('+') || name.includes('\0')) return `Band surface: ${label} needs exact individual edge names.`;
      if (seen.has(name)) return `Band surface: the edge "${name}" is named twice (a name may stand on one side only, once).`;
      seen.add(name);
    }
  }
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Band surface: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Band surface: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Band surface: bought must be boolean.';
  if (input.held !== undefined && typeof input.held !== 'string') return 'Band surface: held must be a string.';
  if (input.rematched !== undefined && (!textRecord(input.rematched) || Object.values(input.rematched).some(x => typeof x !== 'string'))) return 'Band surface: rematched values must be persistent names.';
  if (input.sigs !== undefined && !textRecord(input.sigs)) return 'Band surface: sigs must be a signature record.';
  return null;
}

const BLEND_SURFACE_ALLOWED_KEYS = new Set(['kind', 'version', 'a', 'b', 'continuity', 'bulge1', 'bulge2', 'flipA', 'flipB', 'reverse', ...NODE_EXTRA_FIELDS]);
const BLEND_SIDE_KEYS = ['a', 'b'] as const;
const BLEND_CONTINUITIES: readonly string[] = ['g0', 'g1', 'g2'];

/** Structural admission of a blend-surface node (#2678). */
export function blendSurfaceNodeProblem(input: unknown, nodes: readonly ModelNode[], parameters: Readonly<Record<string, number>>): string | null {
  void parameters;
  if (!textRecord(input) || input.kind !== 'blend-surface') return 'Blend surface: a blend-surface node is required.';
  for (const key of Object.keys(input)) if (!BLEND_SURFACE_ALLOWED_KEYS.has(key)) return `Blend surface: unknown field ${key}.`;
  if (input.version !== 1) return 'Blend surface: version must be 1.';
  if (input.continuity !== undefined && (typeof input.continuity !== 'string' || !BLEND_CONTINUITIES.includes(input.continuity))) return 'Blend surface: continuity must be g0, g1, or g2.';
  if (input.bulge1 !== undefined && (typeof input.bulge1 !== 'number' || !Number.isFinite(input.bulge1) || input.bulge1 < 0.05 || input.bulge1 > 4)) return 'Blend surface: bulge1 must be between 0.05 and 4.';
  if (input.bulge2 !== undefined && (typeof input.bulge2 !== 'number' || !Number.isFinite(input.bulge2) || input.bulge2 < 0.05 || input.bulge2 > 4)) return 'Blend surface: bulge2 must be between 0.05 and 4.';
  if (input.flipA !== undefined && input.flipA !== true) return 'Blend surface: flipA, when present, must be true.';
  if (input.flipB !== undefined && input.flipB !== true) return 'Blend surface: flipB, when present, must be true.';
  if (input.reverse !== undefined && input.reverse !== true) return 'Blend surface: reverse, when present, must be true.';
  const leaves = leafBodies(nodes), seen = new Set<string>();
  for (const key of BLEND_SIDE_KEYS) {
    const side = input[key], label = `side ${key.toUpperCase()}`;
    if (!textRecord(side) || Object.keys(side).sort().join(',') !== 'edges,parent') return `Blend surface: ${label} needs a parent body and edges.`;
    const parent = side.parent;
    if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || !Number.isSafeInteger(parent.node) || (parent.node as number) < 0 || typeof parent.side !== 'string') return `Blend surface: ${label} needs a body reference.`;
    if (!leaves.some(l => l.node === parent.node && l.side === parent.side)) return `Blend surface: ${label} is not a visible body (feature ${String(parent.node)}).`;
    const edges = side.edges;
    if (!Array.isArray(edges) || edges.length < 1 || edges.length > BAND_MAX_EDGES) return `Blend surface: ${label} needs 1 to ${BAND_MAX_EDGES} edge names.`;
    for (const name of edges) {
      if (typeof name !== 'string' || !name.trim() || name.includes('+') || name.includes('\0')) return `Blend surface: ${label} needs exact individual edge names.`;
      if (seen.has(name)) return `Blend surface: the edge "${name}" is named twice (a name may stand on one side only, once).`;
      seen.add(name);
    }
  }
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Blend surface: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Blend surface: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Blend surface: bought must be boolean.';
  if (input.held !== undefined && typeof input.held !== 'string') return 'Blend surface: held must be a string.';
  if (input.rematched !== undefined && (!textRecord(input.rematched) || Object.values(input.rematched).some(x => typeof x !== 'string'))) return 'Blend surface: rematched values must be persistent names.';
  if (input.sigs !== undefined && !textRecord(input.sigs)) return 'Blend surface: sigs must be a signature record.';
  return null;
}

const NETWORK_SURFACE_ALLOWED_KEYS = new Set([
  'kind', 'version', 'uCurves', 'vCurves', 'uSides', 'vSides', 'intersectionTolerance',
  'width', 'depth', 'uCrown', 'vCrown', 'centerHeight', 'twist',
  'origin', 'xAxis', 'normal', 'mode', 'uSamples', 'vSamples', 'flip', ...NODE_EXTRA_FIELDS,
]);
const NETWORK_MODES: readonly string[] = ['smooth', 'ruled'];

/** Structural admission of a network-surface (Gordon transfinite NURBS) node (#2786). */
export function networkSurfaceNodeProblem(input: unknown, nodes: readonly ModelNode[], parameters: Readonly<Record<string, number>>): string | null {
  if (!textRecord(input) || input.kind !== 'network-surface') return 'Network surface: a network-surface node is required.';
  for (const key of Object.keys(input)) if (!NETWORK_SURFACE_ALLOWED_KEYS.has(key)) return `Network surface: unknown field ${key}.`;
  if (input.version !== 1) return 'Network surface: version must be 1.';
  if (input.mode !== undefined && (typeof input.mode !== 'string' || !NETWORK_MODES.includes(input.mode))) {
    return 'Network surface: mode must be smooth or ruled.';
  }
  if (input.flip !== undefined && typeof input.flip !== 'boolean') return 'Network surface: flip must be boolean.';
  if (input.twist !== undefined && (typeof input.twist !== 'number' || !Number.isFinite(input.twist) || Math.abs(input.twist) > 45)) {
    return 'Network surface: twist must be between -45 and 45 degrees.';
  }
  if (input.uSamples !== undefined && (typeof input.uSamples !== 'number' || !Number.isFinite(input.uSamples) || input.uSamples < 5 || input.uSamples > 25)) {
    return 'Network surface: uSamples must be between 5 and 25.';
  }
  if (input.vSamples !== undefined && (typeof input.vSamples !== 'number' || !Number.isFinite(input.vSamples) || input.vSamples < 5 || input.vSamples > 25)) {
    return 'Network surface: vSamples must be between 5 and 25.';
  }
  if (input.intersectionTolerance !== undefined && (typeof input.intersectionTolerance !== 'number' || !Number.isFinite(input.intersectionTolerance) || input.intersectionTolerance < 0)) {
    return 'Network surface: intersectionTolerance must be a non-negative finite number.';
  }
  for (const k of ['width', 'depth'] as const) {
    if (input[k] !== undefined) {
      const val = textDimension(input[k], parameters);
      if (val === null || val <= 0 || val > 10000) return `Network surface: ${k} must be between 0 and 10000 mm.`;
    }
  }
  for (const k of ['uCrown', 'vCrown', 'centerHeight'] as const) {
    if (input[k] !== undefined) {
      const val = textDimension(input[k], parameters);
      if (val === null || Math.abs(val) > 5000) return `Network surface: ${k} must be within ±5000 mm.`;
    }
  }
  if (input.uSides !== undefined || input.vSides !== undefined) {
    const leaves = leafBodies(nodes);
    for (const sk of ['uSides', 'vSides'] as const) {
      const sides = input[sk];
      if (!Array.isArray(sides) || !sides.length) return `Network surface: ${sk} must list at least one body edge group.`;
      for (const side of sides) {
        if (!textRecord(side) || !textRecord(side.parent) || !Array.isArray(side.edges) || !side.edges.length) {
          return `Network surface: each ${sk} entry needs a parent body and edges.`;
        }
        const p = side.parent;
        if (!leaves.some(l => l.node === p.node && l.side === p.side)) {
          return `Network surface: ${sk} references a missing or hidden body.`;
        }
      }
    }
  }
  if (input.uCurves !== undefined || input.vCurves !== undefined) {
    if (!Array.isArray(input.uCurves) || input.uCurves.length < 2) return 'Network surface: uCurves needs at least 2 curves.';
    if (!Array.isArray(input.vCurves) || input.vCurves.length < 2) return 'Network surface: vCurves needs at least 2 curves.';
  }
  return null;
}

/** Structural admission; the kernel proves source identity, native margins and radial height bounds. */
export function cylindricalWrapNodeProblem(input: unknown, parameters: Readonly<Record<string, number>>): string | null {
  if (!textRecord(input) || input.kind !== 'cylindrical-wrap') return 'Cylindrical wrap: a rectangle modifier is required.';
  const allowed = new Set(['kind', 'parent', 'faces', 'rectangle', 'height', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `Cylindrical wrap: unknown field ${key}.`;
  const parent = input.parent;
  if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || !Number.isSafeInteger(parent.node) || (parent.node as number) < 0 || parent.side !== 'solid') return 'Cylindrical wrap: one solid parent is required.';
  if (!Array.isArray(input.faces) || input.faces.length !== 1 || typeof input.faces[0] !== 'string' || !input.faces[0].trim() || input.faces[0].includes('+') || input.faces[0].includes('\0')) return 'Cylindrical wrap: one exact individual face name is required.';
  const r = input.rectangle;
  if (!textRecord(r) || Object.keys(r).sort().join(',') !== 'u,v' || !Array.isArray(r.u) || !Array.isArray(r.v) || r.u.length !== 2 || r.v.length !== 2 || [...r.u, ...r.v].some(x => typeof x !== 'number' || !Number.isFinite(x))) return 'Cylindrical wrap: rectangle needs finite native u and v intervals.';
  if (!(0 < r.u[0] && r.u[0] < r.u[1] && r.u[1] < 0.5 && 0 < r.v[0] && r.v[0] < r.v[1] && r.v[1] < 1)) return 'Cylindrical wrap: require 0 < u0 < u1 < 0.5 and 0 < v0 < v1 < 1.';
  const h = textDimension(input.height, parameters);
  if (h === null || h <= 0) return 'Cylindrical wrap: height must resolve to a positive native length.';
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Cylindrical wrap: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Cylindrical wrap: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Cylindrical wrap: bought must be boolean.';
  if (input.held !== undefined && typeof input.held !== 'string') return 'Cylindrical wrap: held must be a string.';
  if (input.rematched !== undefined && (!textRecord(input.rematched) || Object.values(input.rematched).some(x => typeof x !== 'string'))) return 'Cylindrical wrap: rematched values must be persistent names.';
  if (input.sigs !== undefined) {
    if (!textRecord(input.sigs)) return 'Cylindrical wrap: sigs must be a signature record.';
    for (const sig of Object.values(input.sigs)) if (!textRecord(sig) || Object.keys(sig).some(key => !['k', 'p', 'd', 's', 'r', 'n'].includes(key)) || sig.d !== undefined && !textVector(sig.d, false) || sig.k !== 'curved' || !textVector(sig.p, true) || typeof sig.s !== 'number' || !Number.isFinite(sig.s) || sig.s <= 0 || typeof sig.r !== 'number' || !Number.isFinite(sig.r) || sig.r <= 0 || sig.n !== undefined && sig.n !== 1) return 'Cylindrical wrap: an individual curved-face signature is required.';
  }
  return null;
}

/** Current sketch-text item admission: checks text, font source, size, at, tracking, tolerance, and optional angle/id. */
export function sketchTextsProblem(texts: unknown, parameters: Readonly<Record<string, number>>, label = 'Sketch text'): string | null {
  if (!Array.isArray(texts)) return `${label}: texts must be an array.`;
  const allowed = new Set(['text', 'font', 'size', 'at', 'angle', 'tracking', 'tolerance', 'construction', 'id']);
  for (let i = 0; i < texts.length; i++) {
    const item = texts[i];
    if (!textRecord(item)) return `${label}: entry ${i} must be an object.`;
    for (const key of Object.keys(item)) if (!allowed.has(key)) return `${label}: unknown field ${key}.`;
    const sourceProblem = textSourceProblem(item, label);
    if (sourceProblem) return sourceProblem;
    const size = textDimension(item.size, parameters);
    if (size === null || size <= 0) return `${label}: size must resolve to a positive native length.`;
    const sizingProblem = textSizingProblem(item, parameters, size, label);
    if (sizingProblem) return sizingProblem;
    if (!Array.isArray(item.at) || item.at.length !== 2 || textDimension(item.at[0], parameters) === null || textDimension(item.at[1], parameters) === null) {
      return `${label}: at must contain two finite native dimensions.`;
    }
    if (item.angle !== undefined && (typeof item.angle !== 'number' || !Number.isFinite(item.angle))) {
      return `${label}: angle must be a finite number in degrees.`;
    }
    if (item.construction !== undefined && item.construction !== true) {
      return `${label}: construction, when present, must be true.`;
    }
    if (item.id !== undefined && typeof item.id !== 'string') {
      return `${label}: id must be a string.`;
    }
  }
  return null;
}

/** Validate text recipes in saved part trees without loading fonts or evaluating geometry. */
export function textDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!textRecord(value) || seen.has(value)) continue;
    seen.add(value);
    const countProblem = assemblyDocumentCountProblem(seen.size);
    if (countProblem) return countProblem;
    const parameters = textRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    if (Array.isArray(value.nodes)) for (let i = 0; i < value.nodes.length; i++) {
      const node = value.nodes[i];
      if (textRecord(node) && node.kind === 'band-surface') {
        const { a, b, thickness, side } = node as Record<string, unknown>;
        if (thickness !== undefined || side !== undefined) return 'Band surface: band thickening waits on exact thicken (#2258).';
        for (const s of [a, b]) if (!textRecord(s) || !textRecord(s.parent) || !Number.isSafeInteger(s.parent.node) || (s.parent.node as number) >= i || (s.parent.node as number) < 0 || !Array.isArray(s.edges) || s.edges.length < 1 || s.edges.length > BAND_MAX_EDGES || s.edges.some(e => typeof e !== 'string')) return 'Band surface: both sides need a preceding parent body and 1 to 32 edge names.';
        if (node.version !== 1) return 'Band surface: version must be 1.';
        continue;
      }
      if (textRecord(node) && node.kind === 'surface-emboss') {
        const sErr = surfaceEmbossNodeProblem(node, parameters) ?? surfaceEmbossOrderProblem(node as never, i);
        if (sErr) return sErr;
        continue;
      }
      if (textRecord(node) && node.kind === 'sketch' && (node.profile === 'text' || node.texts !== undefined)) {
        if (node.profile === 'text' && (!Array.isArray(node.texts) || !node.texts.length)) return 'Sketch text: texts must be non-empty for a text sketch.';
        if (node.texts !== undefined) {
          const stErr = sketchTextsProblem(node.texts, parameters);
          if (stErr) return stErr;
        }
      }
      if (!textRecord(node) || node.kind !== 'text' && node.kind !== 'text-relief' && node.kind !== 'cylindrical-wrap') continue;
      const why = node.kind === 'text' ? textNodeProblem(node, parameters) : node.kind === 'cylindrical-wrap' ? cylindricalWrapNodeProblem(node, parameters) : textReliefNodeProblem(node, parameters);
      if (why) return why;
      if ((node.kind === 'text-relief' || node.kind === 'cylindrical-wrap') && (node.parent as BodyRef).node >= i) return `${node.kind === 'cylindrical-wrap' ? 'Cylindrical wrap' : 'Text relief'}: the parent must precede its modifier.`;
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (textRecord(instance)) stack.push(instance.doc);
    if (textRecord(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (textRecord(pending)) stack.push(pending.doc);
  }
  return null;
}

export const FEATURE_PATTERN_TARGET_KINDS: ReadonlySet<ModelNode['kind']> = new Set([
  'difference',
  'union',
  'hole',
  'blind-drill-hole',
  'rib',
  'rectangular-relief',
  'profile-relief',
  'mounting-boss',
  'lip-groove',
  'snap-fit',
  'snap-groove',
  'keyhole-slot',
  'captive-nut-slot',
  'panel-cutout',
  'cable-grommet',
  'vent',
  'web',
  'plastic-rest',
  'living-hinge',
  'cell-grid',
]);

export function isFeaturePatternTargetKind(kind: string): boolean {
  return FEATURE_PATTERN_TARGET_KINDS.has(kind as ModelNode['kind']);
}

const PLACING_FEATURE_KINDS: ReadonlySet<ModelNode['kind']> = new Set([
  'translate', 'rotate', 'scale', 'mirror', 'linear-pattern', 'linear-span-pattern', 'circular-pattern', 'curve-body-pattern',
]);

function nextUnplacedSolidParent(cur: ModelNode | undefined): BodyRef | undefined {
  if (!cur || cur.suppressed || cur.held !== undefined || PLACING_FEATURE_KINDS.has(cur.kind)) return undefined;
  if (cur.kind === 'union') {
    return textRecord(cur.left) && Number.isSafeInteger(cur.left.node) && cur.left.side === 'solid'
      ? (cur.left as BodyRef)
      : undefined;
  }
  if ('parent' in cur && textRecord(cur.parent) && Number.isSafeInteger(cur.parent.node) && cur.parent.side === 'solid') {
    return cur.parent as BodyRef;
  }
  return undefined;
}

function reachesUnplacedSolidAncestor(startIdx: number, ancestorIdx: number, nodes: readonly ModelNode[]): boolean {
  const visited = new Set<number>();
  let idx = startIdx;
  while (idx >= ancestorIdx) {
    if (idx === ancestorIdx) return true;
    if (visited.has(idx)) return false;
    visited.add(idx);
    const parentRef = nextUnplacedSolidParent(nodes[idx]);
    if (!parentRef || parentRef.node < 0 || parentRef.node >= idx) return false;
    idx = parentRef.node;
  }
  return false;
}

/** True when `node` is an unsuppressed additive raised-boss or embossed detail feature. */
export function isRaisedBossFeatureNode(node: ModelNode | undefined): boolean {
  if (!node || node.suppressed || node.held !== undefined) return false;
  switch (node.kind) {
    case 'union':
    case 'mounting-boss':
    case 'rib':
    case 'snap-fit':
    case 'web':
    case 'plastic-rest':
      return true;
    case 'profile-relief':
      return node.mode === 'emboss';
    case 'rectangular-relief': {
      const rec = node as unknown as Record<string, unknown>;
      return rec.mode !== 'engrave' && rec.cut !== true;
    }
    default:
      return false;
  }
}

/** True when `prototype` names an earlier unsuppressed/unheld hole or blind-drill-hole on `parent`'s unplaced solid lineage. */
export function isEarlierHoleFeaturePatternSource(prototype: unknown, parent: BodyRef, nodes: readonly ModelNode[]): boolean {
  if (!textRecord(prototype) || !Number.isSafeInteger(prototype.node) || prototype.side !== 'solid'
    || Object.keys(prototype).some(key => key !== 'node' && key !== 'side')) return false;
  const sourceIndex = prototype.node as number;
  if (sourceIndex < 0 || sourceIndex >= parent.node) return false;
  const holeNode = nodes[sourceIndex];
  if (!holeNode || (holeNode.kind !== 'hole' && holeNode.kind !== 'blind-drill-hole') || holeNode.suppressed || holeNode.held !== undefined) return false;
  const parentNode = nodes[parent.node];
  if (!parentNode || parent.side !== 'solid' || parentNode.suppressed || parentNode.held !== undefined) return false;
  if (!leafBodies(nodes).some(r => r.node === parent.node && r.side === 'solid')) return false;
  return reachesUnplacedSolidAncestor(parent.node, sourceIndex, nodes);
}

/** True when `prototype` names an earlier unsuppressed/unheld raised-boss feature (`union` or additive detail/emboss) on `parent`'s unplaced solid lineage. */
export function isEarlierRaisedBossFeaturePatternSource(prototype: unknown, parent: BodyRef, nodes: readonly ModelNode[]): boolean {
  if (!textRecord(prototype) || !Number.isSafeInteger(prototype.node) || prototype.side !== 'solid'
    || Object.keys(prototype).some(key => key !== 'node' && key !== 'side')) return false;
  const sourceIndex = prototype.node as number;
  if (sourceIndex < 0 || sourceIndex >= parent.node) return false;
  const bossNode = nodes[sourceIndex];
  if (!isRaisedBossFeatureNode(bossNode)) return false;
  if (bossNode.kind === 'union') {
    if (!textRecord(bossNode.left) || !textRecord(bossNode.right)
      || !Number.isSafeInteger(bossNode.left.node) || bossNode.left.node < 0 || bossNode.left.node >= sourceIndex || bossNode.left.side !== 'solid'
      || !Number.isSafeInteger(bossNode.right.node) || bossNode.right.node < 0 || bossNode.right.node >= sourceIndex || bossNode.right.side !== 'solid') {
      return false;
    }
    const base = nodes[bossNode.left.node], tool = nodes[bossNode.right.node];
    if (!base || base.suppressed || base.held !== undefined || !tool || tool.suppressed || tool.held !== undefined) return false;
  }
  const parentNode = nodes[parent.node];
  if (!parentNode || parent.side !== 'solid' || parentNode.suppressed || parentNode.held !== undefined) return false;
  if (!leafBodies(nodes).some(r => r.node === parent.node && r.side === 'solid')) return false;
  return reachesUnplacedSolidAncestor(parent.node, sourceIndex, nodes);
}

/** True when `prototype` names an earlier hole or raised-boss feature on `parent`'s unplaced solid lineage. */
export function isEarlierHoleOrBossFeaturePatternSource(prototype: unknown, parent: BodyRef, nodes: readonly ModelNode[]): boolean {
  return isEarlierHoleFeaturePatternSource(prototype, parent, nodes)
    || isEarlierRaisedBossFeaturePatternSource(prototype, parent, nodes);
}

/**
 * Map a picked face/edge owner node index (such as a boss tool `extrude`/`revolve`/`fillet` feeding `union.right`)
 * to its consuming raised-boss feature index along `parent`'s unplaced solid lineage.
 */
export function resolveRaisedBossSourceNodeIndex(candidateIndex: number, parent: BodyRef, nodes: readonly ModelNode[]): number | null {
  if (!Number.isSafeInteger(candidateIndex) || candidateIndex < 0 || candidateIndex > parent.node) return null;
  if (candidateIndex < parent.node && isEarlierRaisedBossFeaturePatternSource({ node: candidateIndex, side: 'solid' }, parent, nodes)) {
    return candidateIndex;
  }
  const visited = new Set<number>();
  let idx = parent.node;
  while (idx >= 0 && !visited.has(idx)) {
    visited.add(idx);
    const cur = nodes[idx];
    if (!cur || cur.suppressed || cur.held !== undefined || PLACING_FEATURE_KINDS.has(cur.kind)) break;
    if (cur.kind === 'union' && textRecord(cur.right) && Number.isSafeInteger(cur.right.node) && cur.right.side === 'solid') {
      const toolNode = nodes[cur.right.node];
      if (toolNode && !toolNode.suppressed && toolNode.held === undefined && reachesUnplacedSolidAncestor(cur.right.node, candidateIndex, nodes)) {
        return idx;
      }
    }
    const parentRef = nextUnplacedSolidParent(cur);
    if (!parentRef || parentRef.node < 0 || parentRef.node >= idx) break;
    idx = parentRef.node;
  }
  return null;
}

/** Shared target-admission check for feature patterns accepting cuts, holes, union bosses, or detail features. */
export function featurePatternTargetProblem(parent: unknown, nodes: readonly ModelNode[], label: string, source?: unknown): string | null {
  if (!textRecord(parent) || !Number.isSafeInteger(parent.node) || parent.side !== 'solid' || Object.keys(parent).some(key => key !== 'node' && key !== 'side')) {
    return `[BAD_REFERENCE] ${label} needs one current solid feature reference.`;
  }
  if (source !== undefined && isEarlierHoleOrBossFeaturePatternSource(source, parent as unknown as BodyRef, nodes)) {
    return null;
  }
  const targetNode = nodes[parent.node as number];
  if (!targetNode || !isFeaturePatternTargetKind(targetNode.kind) || targetNode.suppressed || !leafBodies(nodes).some(r => r.node === parent.node && r.side === 'solid')) {
    return `[BAD_REFERENCE] ${label} needs a current unsuppressed cut, hole, union boss, or detail feature body.`;
  }
  return null;
}

/** Validate the public rectangular cut recipe before command, saved-file or evaluation admission. */
export function rectangularFeaturePatternProblem(node: Record<string, unknown>, nodes: readonly ModelNode[], parameters: Record<string, number>): string | null {
  const allowed = new Set(['kind', 'parent', 'source', 'axis', 'spacing', 'count', 'axis2', 'spacing2', 'count2', ...NODE_EXTRA_FIELDS]);
  if (Object.keys(node).some(key => !allowed.has(key))) return '[VALUE] Rectangular cut pattern contains an unknown field.';
  if (!['x', 'y', 'z'].includes(String(node.axis)) || !['x', 'y', 'z'].includes(String(node.axis2)) || node.axis === node.axis2) return '[VALUE] Rectangular cut pattern needs two different global directions X, Y or Z.';
  const count = node.count, count2 = node.count2;
  if (typeof count !== 'number' || typeof count2 !== 'number' || !Number.isSafeInteger(count) || !Number.isSafeInteger(count2) || count < 1 || count2 < 1 || count > 64 || count2 > 64 || !Number.isSafeInteger(count * count2) || count * count2 > 64) return '[VALUE] Rectangular cut pattern counts must be whole numbers from 1 to 64, with product at most 64 including the original cut.';
  for (const key of ['spacing', 'spacing2']) {
    const value = resolveDim(node[key], parameters);
    if (value === null || value <= 0 || value > 10000) return `[VALUE] Rectangular cut pattern ${key} must be positive and at most 10000.`;
  }
  const parentProblem = featurePatternTargetProblem(node.parent, nodes, 'Rectangular cut pattern', node.source);
  if (parentProblem) return parentProblem;
  const parent = node.parent as unknown as BodyRef;
  const problem = rectangularFeaturePatternSourceProblem(node.source, parent, nodes, 'Rectangular cut pattern', true);
  if (problem) return problem;
  const freeAxisSource = node.source !== undefined && isEarlierHoleOrBossFeaturePatternSource(node.source, parent, nodes);
  if (node.source !== undefined && !freeAxisSource && (node.axis === 'z' || node.axis2 === 'z'))
    return '[VALUE] An earlier Rectangular cut pattern source needs both X and Y directions.';
  return null;
}

/** An explicit prototype is an earlier Difference (or an earlier Hole / Raised Boss on Linear, Rectangular, and Circular feature patterns); it is never consumed again. */
export function rectangularFeaturePatternSourceProblem(prototype: unknown, parent: BodyRef, nodes: readonly ModelNode[], label = 'Rectangular cut pattern', allowEarlierHole = false): string | null {
  if (prototype !== undefined) {
    if (allowEarlierHole && isEarlierHoleOrBossFeaturePatternSource(prototype, parent, nodes)) return null;
    const bad = `[BAD_REFERENCE] ${label} source must be an earlier unsuppressed solid Difference in the current target's direct Difference chain.`;
    if (!textRecord(prototype) || !Number.isSafeInteger(prototype.node) || prototype.side !== 'solid'
      || Object.keys(prototype).some(key => key !== 'node' && key !== 'side') || (prototype.node as number) < 0
      || (prototype.node as number) >= parent.node) return bad;
    const sourceIndex = prototype.node as number;
    let at = parent.node;
    while (at >= sourceIndex) {
      const cut = nodes[at];
      if (cut?.kind !== 'difference' || cut.suppressed || cut.held !== undefined
        || !textRecord(cut.parent) || !textRecord(cut.tool)
        || !Number.isSafeInteger(cut.parent.node) || cut.parent.node < 0 || cut.parent.node >= at || cut.parent.side !== 'solid'
        || !Number.isSafeInteger(cut.tool.node) || cut.tool.node < 0 || cut.tool.node >= at || cut.tool.side !== 'solid') return bad;
      const stock = nodes[cut.parent.node], tool = nodes[cut.tool.node];
      if (!textRecord(stock) || stock.suppressed || stock.held !== undefined || !textRecord(tool) || tool.suppressed || tool.held !== undefined) return bad;
      if (at === sourceIndex) return null;
      at = cut.parent.node;
    }
    return bad;
  }
  return null;
}

/** Validate only the explicit-source Linear recipe. Earlier documents keep their existing admission. */
export function priorLinearFeaturePatternProblem(node: Record<string, unknown>, nodes: readonly ModelNode[], parameters: Record<string, number>): string | null {
  const allowed = new Set(['kind', 'parent', 'source', 'axis', 'spacing', 'count', ...NODE_EXTRA_FIELDS]);
  if (Object.keys(node).some(key => !allowed.has(key))) return '[VALUE] Linear cut pattern contains an unknown field.';
  const parent = node.parent;
  if (!textRecord(parent) || !Number.isSafeInteger(parent.node) || parent.side !== 'solid' || Object.keys(parent).some(key => key !== 'node' && key !== 'side') ||
    !leafBodies(nodes).some(ref => ref.node === parent.node && ref.side === 'solid'))
    return '[BAD_REFERENCE] Linear cut pattern needs a current solid Difference reference.';
  const freeAxisSource = isEarlierHoleOrBossFeaturePatternSource(node.source, parent as unknown as BodyRef, nodes);
  if (freeAxisSource ? !['x', 'y', 'z'].includes(String(node.axis)) : (node.axis !== 'x' && node.axis !== 'y'))
    return '[VALUE] An earlier Linear cut pattern source needs direction X or Y.';
  if (typeof node.count !== 'number' || !Number.isSafeInteger(node.count) || node.count < 2 || node.count > 64)
    return '[VALUE] Linear cut pattern count must be a whole number from 2 to 64 including the original cut.';
  const spacing = resolveDim(node.spacing, parameters);
  if (spacing === null || spacing === 0 || Math.abs(spacing) > 10000)
    return '[VALUE] Linear cut pattern spacing must be nonzero with magnitude at most 10000.';
  return rectangularFeaturePatternSourceProblem(node.source, parent as unknown as BodyRef, nodes, 'Linear cut pattern', true);
}

/** Check Rectangular and explicit-source Linear patterns in saved and nested recipes. */
export function rectangularPatternDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!textRecord(value) || seen.has(value)) continue;
    seen.add(value);
    const countProblem = assemblyDocumentCountProblem(seen.size);
    if (countProblem) return countProblem;
    const parameters = textRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    if (Array.isArray(value.nodes)) for (let i = 0; i < value.nodes.length; i++) {
      const node = value.nodes[i];
      if (!textRecord(node) || node.suppressed === true) continue;
      const validate = node.kind === 'rectangular-feature-pattern' ? rectangularFeaturePatternProblem
        : node.kind === 'linear-feature-pattern' && node.source !== undefined ? priorLinearFeaturePatternProblem : null;
      if (!validate) continue;
      const why = validate(node, value.nodes.slice(0, i) as ModelNode[], parameters);
      if (why) return why;
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (textRecord(instance)) stack.push(instance.doc);
    if (textRecord(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (textRecord(pending)) stack.push(pending.doc);
  }
  return null;
}

const PROFILE_RELIEF_FIELDS = new Set(['kind', 'parent', 'faces', 'sketches', 'depth', 'mode', 'clearance', ...NODE_EXTRA_FIELDS]);
const WELD_BEAD_FIELDS = new Set(['kind', 'frame', 'on', 'leg', 'inner', ...NODE_EXTRA_FIELDS]);

function isValidSolidRef(value: unknown, limit: number): value is BodyRef {
  if (!textRecord(value) || !Number.isInteger(value.node)) return false;
  const node = value.node as number;
  if (node < 0 || node >= limit) return false;
  if (typeof value.side !== 'string' || !value.side.trim()) return false;
  return Object.keys(value).every(k => k === 'node' || k === 'side');
}

/** Validate a stored or candidate `profile-relief` node; returns a human-readable problem message or null. */
export function profileReliefNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>> = {},
  maxIndex: number = nodes.length,
): string | null {
  if (!textRecord(input) || input.kind !== 'profile-relief') return 'Profile relief: a profile-relief node is required.';
  for (const key of Object.keys(input)) if (!PROFILE_RELIEF_FIELDS.has(key)) return `Profile relief: unknown field ${key}.`;
  if (!isValidSolidRef(input.parent, maxIndex)) return 'Profile relief: parent must reference an earlier body.';
  if (!Array.isArray(input.faces) || input.faces.length !== 1 || typeof input.faces[0] !== 'string' || !input.faces[0].trim() || input.faces[0].includes('+') || input.faces[0].includes('\0')) {
    return 'Profile relief: faces must contain exactly one exact +Z cap face name.';
  }
  if (input.mode !== 'emboss' && input.mode !== 'engrave') return 'Profile relief: mode must be "emboss" or "engrave".';
  if (!Array.isArray(input.sketches) || !input.sketches.length || input.sketches.length > CadPartLimits.edges) {
    return `Profile relief: sketches must contain 1 to ${CadPartLimits.edges} distinct earlier sketch indices.`;
  }
  const seenSketches = new Set<number>();
  for (const s of input.sketches) {
    if (typeof s !== 'number' || !Number.isInteger(s) || s < 0 || s >= maxIndex) return 'Profile relief: every sketch index must reference an earlier sketch.';
    if (seenSketches.has(s)) return 'Profile relief: sketches must not repeat a sketch index.';
    seenSketches.add(s);
    const sk = nodes[s];
    if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch')) return `Profile relief: feature ${s} is not a sketch.`;
  }
  const depth = textDimension(input.depth, parameters);
  if (depth === null || depth <= 0) return 'Profile relief: depth must resolve to a positive native length.';
  if (input.clearance !== undefined && (typeof input.clearance !== 'number' || !Number.isFinite(input.clearance) || input.clearance < 0 || input.clearance > CadPartLimits.length)) {
    return 'Profile relief: clearance must be a finite nonnegative native length.';
  }
  return null;
}

/** Validate a stored or candidate `weld-bead` node; returns a human-readable problem message or null. */
export function weldBeadNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>> = {},
  maxIndex: number = nodes.length,
): string | null {
  if (!textRecord(input) || input.kind !== 'weld-bead') return 'Weld bead: a weld-bead node is required.';
  for (const key of Object.keys(input)) if (!WELD_BEAD_FIELDS.has(key)) return `Weld bead: unknown field ${key}.`;
  if (typeof input.frame !== 'number' || !Number.isInteger(input.frame) || input.frame < 0 || input.frame >= maxIndex || nodes[input.frame]?.kind !== 'frame') {
    return 'Weld bead: frame must reference an earlier frame feature.';
  }
  const frameIndex = input.frame;
  const on = input.on;
  if (!textRecord(on)) return 'Weld bead: "on" must name { member, end }, { gusset }, or { cap }.';
  const onKeys = Object.keys(on);
  let endpoint = false;
  if (Object.hasOwn(on, 'member') || Object.hasOwn(on, 'end')) {
    if (onKeys.some(k => k !== 'member' && k !== 'end') || !Number.isInteger(on.member) || (on.member as number) < 0 || (on.end !== 'start' && on.end !== 'end')) {
      return 'Weld bead: member endpoint target requires integer member >= 0 and end "start" or "end".';
    }
    endpoint = true;
  } else if (Object.hasOwn(on, 'gusset')) {
    const g = on.gusset;
    const gusset = typeof g === 'number' && Number.isInteger(g) && g >= 0 && g < maxIndex ? nodes[g] : undefined;
    if (onKeys.length !== 1 || gusset?.kind !== 'gusset') return 'Weld bead: gusset target must reference an earlier gusset feature.';
    if (gusset.frame !== frameIndex) return 'Weld bead: gusset target must belong to the referenced frame.';
  } else if (Object.hasOwn(on, 'cap')) {
    const c = on.cap;
    const cap = typeof c === 'number' && Number.isInteger(c) && c >= 0 && c < maxIndex ? nodes[c] : undefined;
    if (onKeys.length !== 1 || cap?.kind !== 'end-cap') return 'Weld bead: cap target must reference an earlier end-cap feature.';
    if (cap.frame !== frameIndex) return 'Weld bead: end-cap target must belong to the referenced frame.';
  } else {
    return 'Weld bead: "on" must name { member, end }, { gusset }, or { cap }.';
  }
  const leg = textDimension(input.leg, parameters);
  if (leg === null || leg <= 0) return 'Weld bead: leg must resolve to a positive native length.';
  if (input.inner !== undefined && typeof input.inner !== 'boolean') return 'Weld bead: inner must be a boolean.';
  if (input.inner === true && !endpoint) return 'Weld bead: inner bore fillet is only supported on a member endpoint target.';
  return null;
}

/** Validate associative `offsets` specs inside sketch nodes across the document tree. */
export function sketchOffsetsDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!textRecord(value) || seen.has(value)) continue;
    seen.add(value);
    const parameters = textRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    if (Array.isArray(value.nodes)) {
      for (let i = 0; i < value.nodes.length; i++) {
        const node = value.nodes[i];
        if (!textRecord(node) || node.kind !== 'sketch' || node.offsets === undefined || node.suppressed === true) continue;
        if (!Array.isArray(node.offsets) || node.offsets.length > 64) {
          return `Sketch ${i + 1}: offsets must list at most 64 items.`;
        }
        const ids = new Set<string>();
        for (const [k, raw] of node.offsets.entries()) {
          if (!textRecord(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.source !== 'string' || !raw.source) {
            return `Sketch ${i + 1}, offset ${k + 1}: invalid offset id or source.`;
          }
          if (ids.has(raw.id)) return `Sketch ${i + 1}: duplicate offset id ${raw.id}.`;
          ids.add(raw.id);
          if (raw.side !== 'out' && raw.side !== 'in') return `Sketch ${i + 1}, offset ${raw.id}: side must be "out" or "in".`;
          const d = resolveDim(raw.distance, parameters);
          if (d === null || !Number.isFinite(d) || d <= 0) {
            return `Sketch ${i + 1}, offset ${raw.id}: Offset distance must resolve to a finite number greater than zero.`;
          }
          if (raw.instances !== undefined) {
            const c = resolveDim(raw.instances, parameters);
            if (c === null || !Number.isFinite(c) || Math.abs(c - Math.round(c)) > 1e-9 || Math.round(c) < 1 || Math.round(c) > 64) {
              return `Sketch ${i + 1}, offset ${raw.id}: Offset instances must resolve to a whole number from 1 to 64.`;
            }
          }
        }
      }
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (textRecord(instance)) stack.push(instance.doc);
    if (textRecord(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (textRecord(pending)) stack.push(pending.doc);
  }
  return null;
}

/** Validate `profile-relief` and `weld-bead` nodes across the document tree (including instances and pending parts). */
export function profileReliefAndWeldBeadDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!textRecord(value) || seen.has(value)) continue;
    seen.add(value);
    const parameters = textRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    if (Array.isArray(value.nodes)) {
      const nodes: unknown[] = value.nodes;
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (!textRecord(node)) continue;
        if (node.kind === 'profile-relief') {
          const problem = profileReliefNodeProblem(node, nodes as ModelNode[], parameters, i);
          if (problem) return problem;
        } else if (node.kind === 'weld-bead') {
          const problem = weldBeadNodeProblem(node, nodes as ModelNode[], parameters, i);
          if (problem) return problem;
        }
      }
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (textRecord(instance)) stack.push(instance.doc);
    if (textRecord(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (textRecord(pending)) stack.push(pending.doc);
  }
  return null;
}
