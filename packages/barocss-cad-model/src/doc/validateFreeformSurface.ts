// Structural admission validators for #1194 Freeform Surface completion nodes:
// surface-patch, ruled-surface, trim-surface, extend-surface, and boundary-fill.
import { leafBodies } from './graph';
import { BAND_MAX_EDGES, NODE_EXTRA_FIELDS, type BodyRef, type ModelNode } from './types';
import { textDimension, textRecord, textVector } from './validateHelpers';

function bodyRefProblem(raw: unknown, leaves: readonly BodyRef[], label: string): string | null {
  if (!textRecord(raw) || Object.keys(raw).sort().join(',') !== 'node,side'
    || !Number.isSafeInteger(raw.node) || (raw.node as number) < 0 || typeof raw.side !== 'string') {
    return `${label}: a valid body reference is required.`;
  }
  if (!leaves.some(l => l.node === raw.node && l.side === raw.side)) {
    return `${label}: referenced body (feature ${String(raw.node)}) is not currently visible.`;
  }
  return null;
}

function edgeNameListProblem(raw: unknown, label: string, maxCount = BAND_MAX_EDGES * 2): string | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > maxCount) {
    return `${label}: 1 to ${maxCount} non-empty edge names are required.`;
  }
  for (const name of raw) {
    if (typeof name !== 'string' || !name.trim() || name.includes('+') || name.includes('\0')) {
      return `${label}: exact individual edge names are required.`;
    }
  }
  return null;
}

function unknownFieldsProblem(input: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): string | null {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return `${label}: unknown field ${key}.`;
  }
  return null;
}

const PATCH_ALLOWED = new Set(['kind', 'version', 'sides', 'curves', 'skeleton', 'sketch', 'continuity', 'bulge', ...NODE_EXTRA_FIELDS]);

export function surfacePatchNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  void parameters;
  if (!textRecord(input) || input.kind !== 'surface-patch') return 'Surface patch: a surface-patch node is required.';
  const u = unknownFieldsProblem(input, PATCH_ALLOWED, 'Surface patch');
  if (u) return u;
  if (input.version !== 1) return 'Surface patch: version must be 1.';
  if (input.continuity !== undefined && input.continuity !== 'C0' && input.continuity !== 'G1') {
    return 'Surface patch: continuity must be "C0" or "G1".';
  }
  if (input.bulge !== undefined && (typeof input.bulge !== 'number' || !Number.isFinite(input.bulge) || Math.abs(input.bulge) > 2)) {
    return 'Surface patch: bulge must be a finite number in [-2, 2].';
  }
  const hasSides = Array.isArray(input.sides) && input.sides.length > 0;
  const hasCurves = Array.isArray(input.curves) && input.curves.length > 0;
  const hasSkeleton = input.skeleton !== undefined;
  const hasSketch = input.sketch !== undefined;
  if (!hasSides && !hasCurves && !hasSkeleton && !hasSketch) return 'Surface patch: either sides edge references, a closed 2D sketch, a 3D skeleton, or boundary curves are required.';
  if (hasSketch) {
    const sk = typeof input.sketch === 'number' && Number.isInteger(input.sketch) && input.sketch >= 0 && input.sketch < nodes.length ? nodes[input.sketch] : undefined;
    if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch')) {
      return 'Surface patch: sketch must reference an earlier closed 2D sketch feature.';
    }
    if (sk.kind === 'sketch' && 'closed' in sk && sk.closed === false) {
      return 'Surface patch: sketch must be a closed 2D profile (open sketches cannot be patched).';
    }
  }
  if (hasSkeleton) {
    if (typeof input.skeleton !== 'number' || !Number.isInteger(input.skeleton) || input.skeleton < 0 || input.skeleton >= nodes.length || nodes[input.skeleton]?.kind !== 'skeleton') {
      return 'Surface patch: skeleton must reference an earlier 3D skeleton feature.';
    }
  }
  if (hasSides) {
    const leaves = leafBodies(nodes);
    for (let i = 0; i < (input.sides as unknown[]).length; i++) {
      const side = (input.sides as unknown[])[i];
      if (!textRecord(side)) return `Surface patch: sides[${i}] must be an object.`;
      const refProb = bodyRefProblem(side.parent, leaves, `Surface patch sides[${i}]`);
      if (refProb) return refProb;
      const edgeProb = edgeNameListProblem(side.edges, `Surface patch sides[${i}]`);
      if (edgeProb) return edgeProb;
    }
  }
  return null;
}

const OFFSET_SURFACE_ALLOWED = new Set(['kind', 'version', 'parent', 'faces', 'distance', 'flip', ...NODE_EXTRA_FIELDS]);

export function offsetSurfaceNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  if (!textRecord(input) || input.kind !== 'offset-surface') return 'Offset surface: an offset-surface node is required.';
  const u = unknownFieldsProblem(input, OFFSET_SURFACE_ALLOWED, 'Offset surface');
  if (u) return u;
  if (input.version !== 1) return 'Offset surface: version must be 1.';
  const leaves = leafBodies(nodes);
  const refProb = bodyRefProblem(input.parent, leaves, 'Offset surface');
  if (refProb) return refProb;
  if (!Array.isArray(input.faces) || !input.faces.length || input.faces.length > BAND_MAX_EDGES * 2) {
    return `Offset surface: 1 to ${BAND_MAX_EDGES * 2} non-empty face names are required.`;
  }
  for (const name of input.faces) {
    if (typeof name !== 'string' || !name.trim() || name.includes('+') || name.includes('\0')) {
      return 'Offset surface: exact individual face names are required.';
    }
  }
  const dist = textDimension(input.distance, parameters);
  if (dist === null || !Number.isFinite(dist) || Math.abs(dist) > 10000) {
    return 'Offset surface: distance must resolve to a finite dimension in [-10000, 10000] mm.';
  }
  if (input.flip !== undefined && typeof input.flip !== 'boolean') {
    return 'Offset surface: flip must be a boolean.';
  }
  return null;
}

const SURFACE_EXTRUDE_ALLOWED = new Set([
  'kind', 'version', 'sketch', 'edgeIndices', 'parent', 'edges', 'directionAxis', 'referenceFace',
  'distance', 'direction', 'distance2', 'draftAngle', 'flip', ...NODE_EXTRA_FIELDS,
]);

export function surfaceExtrudeNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  if (!textRecord(input) || input.kind !== 'surface-extrude') return 'Surface extrude: a surface-extrude node is required.';
  const u = unknownFieldsProblem(input, SURFACE_EXTRUDE_ALLOWED, 'Surface extrude');
  if (u) return u;
  if (input.version !== 1) return 'Surface extrude: version must be 1.';
  const hasSketch = input.sketch !== undefined;
  const hasEdges = input.parent !== undefined || input.edges !== undefined;
  if (hasSketch === hasEdges) {
    return 'Surface extrude: give either sketch (with optional edgeIndices) or { parent, edges } (3D body edges).';
  }
  if (hasSketch) {
    if (typeof input.sketch !== 'number' || !Number.isInteger(input.sketch) || input.sketch < 0 || input.sketch >= nodes.length) {
      return 'Surface extrude: sketch must reference an existing sketch node.';
    }
    const sk = nodes[input.sketch];
    if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch' && sk.kind !== 'fit-mesh-section')) {
      return 'Surface extrude: referenced node is not a sketch.';
    }
    if (input.edgeIndices !== undefined) {
      if (
        !Array.isArray(input.edgeIndices)
        || input.edgeIndices.length === 0
        || input.edgeIndices.some(idx => typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0)
      ) {
        return 'Surface extrude: edgeIndices must be a non-empty array of non-negative integer edge indices.';
      }
    }
  } else {
    const parent = input.parent;
    if (!textRecord(parent) || typeof parent.node !== 'number' || !Number.isInteger(parent.node) || parent.node < 0 || parent.node >= nodes.length || typeof parent.side !== 'string' || !parent.side.length) {
      return 'Surface extrude: parent must be a valid body reference { node, side }.';
    }
    if (!Array.isArray(input.edges) || input.edges.length === 0 || input.edges.some(e => typeof e !== 'string' || !e.length)) {
      return 'Surface extrude: edges must be a non-empty array of persistent 3D edge names.';
    }
    if (input.referenceFace !== undefined && (typeof input.referenceFace !== 'string' || !input.referenceFace.length)) {
      return 'Surface extrude: referenceFace must be a non-empty face name.';
    }
    if (input.directionAxis !== undefined) {
      const da = input.directionAxis;
      const validAxis = da === 'x' || da === 'y' || da === 'z'
        || (Array.isArray(da) && da.length === 3 && da.every(v => typeof v === 'number' && Number.isFinite(v)) && Math.hypot(da[0], da[1], da[2]) > 1e-9);
      if (!validAxis) {
        return 'Surface extrude: directionAxis must be "x", "y", "z", or a non-zero [dx, dy, dz] vector.';
      }
    }
  }
  const dist = textDimension(input.distance, parameters);
  if (dist === null || !Number.isFinite(dist) || !(dist > 0) || dist > 10000) {
    return 'Surface extrude: distance must resolve to a positive dimension up to 10000 mm.';
  }
  const dir = input.direction ?? 'one';
  if (dir !== 'one' && dir !== 'symmetric' && dir !== 'two') {
    return 'Surface extrude: direction must be one, symmetric, or two.';
  }
  if (dir === 'two' && input.distance2 !== undefined) {
    const dist2 = textDimension(input.distance2, parameters);
    if (dist2 === null || !Number.isFinite(dist2) || !(dist2 > 0) || dist2 > 10000) {
      return 'Surface extrude: distance2 must resolve to a positive dimension up to 10000 mm.';
    }
  }
  if (input.draftAngle !== undefined && (typeof input.draftAngle !== 'number' || !Number.isFinite(input.draftAngle) || Math.abs(input.draftAngle) > 45)) {
    return 'Surface extrude: draftAngle must be between -45° and 45°.';
  }
  if (input.flip !== undefined && typeof input.flip !== 'boolean') {
    return 'Surface extrude: flip must be a boolean.';
  }
  return null;
}

const SURFACE_REVOLVE_ALLOWED = new Set([
  'kind', 'version', 'sketch', 'axis', 'angle', 'direction', 'angle2', 'flip', ...NODE_EXTRA_FIELDS,
]);

export function surfaceRevolveNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  if (!textRecord(input) || input.kind !== 'surface-revolve') return 'Surface revolve: a surface-revolve node is required.';
  const u = unknownFieldsProblem(input, SURFACE_REVOLVE_ALLOWED, 'Surface revolve');
  if (u) return u;
  if (input.version !== 1) return 'Surface revolve: version must be 1.';
  if (typeof input.sketch !== 'number' || !Number.isInteger(input.sketch) || input.sketch < 0 || input.sketch >= nodes.length) {
    return 'Surface revolve: sketch must reference an existing sketch node.';
  }
  const sk = nodes[input.sketch];
  if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch' && sk.kind !== 'fit-mesh-section')) {
    return 'Surface revolve: referenced node is not a sketch.';
  }
  if (input.axis !== undefined) {
    if (!textRecord(input.axis)) return 'Surface revolve: axis must be { origin, direction }.';
    if (!Array.isArray(input.axis.origin) || input.axis.origin.length !== 2) {
      return 'Surface revolve: axis.origin must be [x, y].';
    }
    const ox = textDimension(input.axis.origin[0], parameters);
    const oy = textDimension(input.axis.origin[1], parameters);
    if (ox === null || oy === null || !Number.isFinite(ox) || !Number.isFinite(oy)) {
      return 'Surface revolve: axis.origin coordinates must be finite dimensions.';
    }
    const d = input.axis.direction;
    const validDir = d === 'x' || d === 'y'
      || (Array.isArray(d) && d.length === 2 && d.every(v => typeof v === 'number' && Number.isFinite(v)) && Math.hypot(d[0], d[1]) > 1e-9);
    if (!validDir) return 'Surface revolve: axis.direction must be "x", "y", or a non-zero [dx, dy].';
  }
  const angle = input.angle === undefined ? 360 : input.angle;
  if (typeof angle !== 'number' || !Number.isFinite(angle) || angle <= 1e-3 || angle > 360 + 1e-6) {
    return 'Surface revolve: angle must be in (0°, 360°].';
  }
  const dir = input.direction ?? 'one';
  if (dir !== 'one' && dir !== 'symmetric' && dir !== 'two') {
    return 'Surface revolve: direction must be one, symmetric, or two.';
  }
  if (dir === 'two') {
    const a2 = input.angle2 === undefined ? 90 : input.angle2;
    if (typeof a2 !== 'number' || !Number.isFinite(a2) || a2 <= 1e-3 || angle + a2 > 360 + 1e-6) {
      return 'Surface revolve: angle + angle2 must be in (0°, 360°].';
    }
  }
  if (input.flip !== undefined && typeof input.flip !== 'boolean') {
    return 'Surface revolve: flip must be a boolean.';
  }
  return null;
}

const SURFACE_LOFT_ALLOWED = new Set([
  'kind', 'version', 'sections', 'smooth', 'closed', 'guide', 'guides', ...NODE_EXTRA_FIELDS,
]);

function loftGuideValueProblem(v: unknown, label: string): string | null {
  if (!textRecord(v)) return `${label}: must be a quadratic-bezier, cubic-bezier, or nurbs guide object.`;
  const isPt3 = (q: unknown): boolean =>
    Array.isArray(q) && q.length === 3 && [0, 1, 2].every(i => typeof q[i] === 'number' && Number.isFinite(q[i]));
  if (v.kind === 'nurbs') {
    const keys = Object.keys(v).sort().join(',');
    if (keys !== 'controlPoints,degree,kind,knots' && keys !== 'controlPoints,degree,kind,knots,weights') {
      return `${label}: a nurbs guide must have kind, degree, knots, controlPoints (and optional weights).`;
    }
    const p = v.degree;
    if (typeof p !== 'number' || !Number.isInteger(p) || p < 1 || p > 5) {
      return `${label}: nurbs degree must be an integer 1..5.`;
    }
    if (!Array.isArray(v.controlPoints) || v.controlPoints.length < p + 1 || v.controlPoints.length > 64 || !v.controlPoints.every(isPt3)) {
      return `${label}: nurbs guide needs ${p + 1}..64 finite 3D control points.`;
    }
    if (!Array.isArray(v.knots) || v.knots.length !== v.controlPoints.length + p + 1 || !v.knots.every(k => typeof k === 'number' && Number.isFinite(k))) {
      return `${label}: nurbs guide needs ${v.controlPoints.length + p + 1} finite knots.`;
    }
    if (v.weights !== undefined && (!Array.isArray(v.weights) || v.weights.length !== v.controlPoints.length || !v.weights.every(w => typeof w === 'number' && Number.isFinite(w) && w > 0))) {
      return `${label}: nurbs guide weights must be ${v.controlPoints.length} positive finite numbers.`;
    }
    return null;
  }
  if ((v.kind === 'quadratic-bezier' || v.kind === 'cubic-bezier') && Object.keys(v).length === 2 && Object.hasOwn(v, 'controlPoints')) {
    const count = v.kind === 'quadratic-bezier' ? 3 : 4;
    if (!Array.isArray(v.controlPoints) || v.controlPoints.length !== count || !v.controlPoints.every(isPt3)) {
      return `${label}: ${v.kind} guide needs exactly ${count} finite 3D control points.`;
    }
    return null;
  }
  return `${label}: must be a quadratic-bezier, cubic-bezier, or nurbs guide.`;
}

export function surfaceLoftNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
): string | null {
  if (!textRecord(input) || input.kind !== 'surface-loft') return 'Surface loft: a surface-loft node is required.';
  const u = unknownFieldsProblem(input, SURFACE_LOFT_ALLOWED, 'Surface loft');
  if (u) return u;
  if (input.version !== 1) return 'Surface loft: version must be 1.';
  if (!Array.isArray(input.sections) || input.sections.length < 2) {
    return 'Surface loft: at least 2 sketch section indices are required.';
  }
  const seen = new Set<number>();
  for (const idx of input.sections) {
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= nodes.length) {
      return 'Surface loft: every section must reference an existing sketch node.';
    }
    const sk = nodes[idx];
    if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch' && sk.kind !== 'fit-mesh-section')) {
      return 'Surface loft: every section must reference a sketch.';
    }
    if (seen.has(idx)) return 'Surface loft: duplicate sketch section index.';
    seen.add(idx);
  }
  if (input.smooth !== undefined && typeof input.smooth !== 'boolean') {
    return 'Surface loft: smooth must be a boolean.';
  }
  if (input.closed !== undefined && typeof input.closed !== 'boolean') {
    return 'Surface loft: closed must be a boolean.';
  }
  if (input.closed === true && input.sections.length < 3) {
    return 'Surface loft: closed loop requires at least 3 sections.';
  }
  if (input.guide !== undefined && input.guides !== undefined) {
    return 'Surface loft: specify either guide or guides, not both.';
  }
  if (input.closed === true && (input.guide !== undefined || input.guides !== undefined)) {
    return 'Surface loft: closed loop cannot be combined with guide curves.';
  }
  if (input.guide !== undefined) {
    const gWhy = loftGuideValueProblem(input.guide, 'Surface loft guide');
    if (gWhy) return gWhy;
  }
  if (input.guides !== undefined) {
    if (!Array.isArray(input.guides) || input.guides.length < 2) {
      return 'Surface loft: guides must be an array of at least 2 guide curves.';
    }
    for (let gi = 0; gi < input.guides.length; gi++) {
      const gWhy = loftGuideValueProblem(input.guides[gi], `Surface loft guide ${gi + 1}`);
      if (gWhy) return gWhy;
    }
  }
  return null;
}

const SURFACE_SWEEP_ALLOWED = new Set([
  'kind', 'version', 'profile', 'path', 'orientation', 'twistAngle', 'endScale', ...NODE_EXTRA_FIELDS,
]);

export function surfaceSweepNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
): string | null {
  if (!textRecord(input) || input.kind !== 'surface-sweep') return 'Surface sweep: a surface-sweep node is required.';
  const u = unknownFieldsProblem(input, SURFACE_SWEEP_ALLOWED, 'Surface sweep');
  if (u) return u;
  if (input.version !== 1) return 'Surface sweep: version must be 1.';
  for (const [field, label] of [['profile', 'profile'], ['path', 'path']] as const) {
    const idx = input[field];
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= nodes.length) {
      return `Surface sweep: ${label} must reference an existing sketch node.`;
    }
    const sk = nodes[idx];
    if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch' && sk.kind !== 'fit-mesh-section')) {
      return `Surface sweep: ${label} must reference a sketch.`;
    }
  }
  if (input.profile === input.path) {
    return 'Surface sweep: profile and path must be two different sketches.';
  }
  if (input.orientation !== undefined && input.orientation !== 'perpendicular' && input.orientation !== 'parallel') {
    return 'Surface sweep: orientation must be "perpendicular" or "parallel".';
  }
  if (input.twistAngle !== undefined && (typeof input.twistAngle !== 'number' || !Number.isFinite(input.twistAngle) || Math.abs(input.twistAngle) > 720)) {
    return 'Surface sweep: twistAngle must be a finite angle in [-720°, 720°].';
  }
  if (input.endScale !== undefined && (typeof input.endScale !== 'number' || !Number.isFinite(input.endScale) || input.endScale < 0.05 || input.endScale > 20)) {
    return 'Surface sweep: endScale must be a finite ratio in [0.05, 20].';
  }
  return null;
}

const RULED_ALLOWED = new Set([
  'kind', 'version', 'parent', 'edges', 'referenceFace', 'curves', 'referenceNormal',
  'directionMode', 'length', 'draftAngle', 'direction', 'flip', 'cornerMode', ...NODE_EXTRA_FIELDS,
]);

export function ruledSurfaceNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  if (!textRecord(input) || input.kind !== 'ruled-surface') return 'Ruled surface: a ruled-surface node is required.';
  const u = unknownFieldsProblem(input, RULED_ALLOWED, 'Ruled surface');
  if (u) return u;
  if (input.version !== 1) return 'Ruled surface: version must be 1.';
  const len = textDimension(input.length, parameters);
  if (len === null || len <= 0) return 'Ruled surface: length must resolve to a positive dimension.';
  if (input.draftAngle !== undefined && (typeof input.draftAngle !== 'number' || !Number.isFinite(input.draftAngle) || Math.abs(input.draftAngle) > 85)) {
    return 'Ruled surface: draftAngle must be between -85 and 85 degrees.';
  }
  const mode = input.directionMode ?? 'normal';
  if (mode !== 'normal' && mode !== 'tangent' && mode !== 'direction') {
    return 'Ruled surface: directionMode must be normal, tangent, or direction.';
  }
  if (mode === 'direction' && (!textVector(input.direction, false) || Math.hypot(...input.direction) <= 1e-12)) {
    return 'Ruled surface: directionMode "direction" requires a non-zero direction vector.';
  }
  if (input.parent !== undefined) {
    const leaves = leafBodies(nodes);
    const refProb = bodyRefProblem(input.parent, leaves, 'Ruled surface');
    if (refProb) return refProb;
    const edgeProb = edgeNameListProblem(input.edges, 'Ruled surface');
    if (edgeProb) return edgeProb;
  } else if (!Array.isArray(input.curves) || !input.curves.length) {
    return 'Ruled surface: either a parent body with edges or curves is required.';
  }
  return null;
}

const TRIM_ALLOWED = new Set(['kind', 'version', 'parent', 'tool', 'keep', ...NODE_EXTRA_FIELDS]);

export function trimSurfaceNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  void parameters;
  if (!textRecord(input) || input.kind !== 'trim-surface') return 'Trim surface: a trim-surface node is required.';
  const u = unknownFieldsProblem(input, TRIM_ALLOWED, 'Trim surface');
  if (u) return u;
  if (input.version !== 1) return 'Trim surface: version must be 1.';
  const leaves = leafBodies(nodes);
  const parentProb = bodyRefProblem(input.parent, leaves, 'Trim surface parent');
  if (parentProb) return parentProb;
  if (!textRecord(input.tool) || typeof input.tool.kind !== 'string') return 'Trim surface: a valid tool is required.';
  if (input.tool.kind === 'plane') {
    if (!textVector(input.tool.origin, true) || !textVector(input.tool.normal, false) || Math.hypot(...input.tool.normal) <= 1e-12) {
      return 'Trim surface: plane tool requires finite origin and non-zero normal.';
    }
  } else if (input.tool.kind === 'body') {
    const tProb = bodyRefProblem(input.tool.target, leaves, 'Trim surface tool body');
    if (tProb) return tProb;
  } else if (input.tool.kind === 'curves') {
    if (!Array.isArray(input.tool.curves) || !input.tool.curves.length) return 'Trim surface: curve tool requires at least one curve.';
  } else {
    return `Trim surface: unsupported tool kind "${input.tool.kind}".`;
  }
  return null;
}

const EXTEND_ALLOWED = new Set(['kind', 'version', 'parent', 'edges', 'side', 'distance', 'mode', ...NODE_EXTRA_FIELDS]);

export function extendSurfaceNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  if (!textRecord(input) || input.kind !== 'extend-surface') return 'Extend surface: an extend-surface node is required.';
  const u = unknownFieldsProblem(input, EXTEND_ALLOWED, 'Extend surface');
  if (u) return u;
  if (input.version !== 1) return 'Extend surface: version must be 1.';
  const leaves = leafBodies(nodes);
  const parentProb = bodyRefProblem(input.parent, leaves, 'Extend surface parent');
  if (parentProb) return parentProb;
  const dist = textDimension(input.distance, parameters);
  if (dist === null || dist <= 0) return 'Extend surface: distance must resolve to a positive dimension.';
  if (input.mode !== undefined && input.mode !== 'linear' && input.mode !== 'natural') {
    return 'Extend surface: mode must be "linear" or "natural".';
  }
  if (input.edges !== undefined) {
    const edgeProb = edgeNameListProblem(input.edges, 'Extend surface');
    if (edgeProb) return edgeProb;
  } else if (input.side !== 'u-min' && input.side !== 'u-max' && input.side !== 'v-min' && input.side !== 'v-max') {
    return 'Extend surface: either edges or boundary side (u-min/u-max/v-min/v-max) is required.';
  }
  return null;
}

const CAP_SURFACE_ALLOWED = new Set(['kind', 'version', 'parent', 'mode', ...NODE_EXTRA_FIELDS]);

export function capSurfaceNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
): string | null {
  if (!textRecord(input) || input.kind !== 'cap-surface') return 'Cap surface: a cap-surface node is required.';
  const u = unknownFieldsProblem(input, CAP_SURFACE_ALLOWED, 'Cap surface');
  if (u) return u;
  if (input.version !== 1) return 'Cap surface: version must be 1.';
  const leaves = leafBodies(nodes);
  const parentProb = bodyRefProblem(input.parent, leaves, 'Cap surface parent');
  if (parentProb) return parentProb;
  if (input.mode !== undefined && input.mode !== 'solid' && input.mode !== 'sheet') {
    return 'Cap surface: mode must be "solid" or "sheet".';
  }
  return null;
}

const REVERSE_SURFACE_ALLOWED = new Set(['kind', 'version', 'parent', ...NODE_EXTRA_FIELDS]);

export function reverseSurfaceNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
): string | null {
  if (!textRecord(input) || input.kind !== 'reverse-surface') return 'Reverse normal: a reverse-surface node is required.';
  const u = unknownFieldsProblem(input, REVERSE_SURFACE_ALLOWED, 'Reverse normal');
  if (u) return u;
  if (input.version !== 1) return 'Reverse normal: version must be 1.';
  const leaves = leafBodies(nodes);
  const parentProb = bodyRefProblem(input.parent, leaves, 'Reverse normal parent');
  if (parentProb) return parentProb;
  return null;
}

const UNSTITCH_SURFACE_ALLOWED = new Set(['kind', 'version', 'parent', 'faces', 'pieces', ...NODE_EXTRA_FIELDS]);

export function unstitchSurfaceNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
): string | null {
  if (!textRecord(input) || input.kind !== 'unstitch-surface') return 'Unstitch surface: an unstitch-surface node is required.';
  const u = unknownFieldsProblem(input, UNSTITCH_SURFACE_ALLOWED, 'Unstitch surface');
  if (u) return u;
  if (input.version !== 1) return 'Unstitch surface: version must be 1.';
  const leaves = leafBodies(nodes);
  const parentProb = bodyRefProblem(input.parent, leaves, 'Unstitch surface parent');
  if (parentProb) return parentProb;
  if (input.pieces !== undefined && (!Number.isInteger(input.pieces) || (input.pieces as number) < 1)) {
    return 'Unstitch surface: pieces must be a positive integer.';
  }
  if (input.faces !== undefined) {
    if (!Array.isArray(input.faces) || input.faces.length > BAND_MAX_EDGES * 4) {
      return `Unstitch surface: faces must be an array of up to ${BAND_MAX_EDGES * 4} face names.`;
    }
    for (const name of input.faces) {
      if (typeof name !== 'string' || !name.trim() || name.includes('+') || name.includes('\0')) {
        return 'Unstitch surface: exact individual face names are required.';
      }
    }
  }
  return null;
}

const UNTRIM_SURFACE_ALLOWED = new Set(['kind', 'version', 'parent', 'faces', 'mode', 'keepParent', ...NODE_EXTRA_FIELDS]);

export function untrimSurfaceNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
): string | null {
  if (!textRecord(input) || input.kind !== 'untrim-surface') return 'Untrim surface: an untrim-surface node is required.';
  const u = unknownFieldsProblem(input, UNTRIM_SURFACE_ALLOWED, 'Untrim surface');
  if (u) return u;
  if (input.version !== 1) return 'Untrim surface: version must be 1.';
  const leaves = leafBodies(nodes);
  const parentProb = bodyRefProblem(input.parent, leaves, 'Untrim surface parent');
  if (parentProb) return parentProb;
  if (input.mode !== undefined && input.mode !== 'internal' && input.mode !== 'all') {
    return 'Untrim surface: mode must be "internal" or "all".';
  }
  if (input.keepParent !== undefined && typeof input.keepParent !== 'boolean') {
    return 'Untrim surface: keepParent must be a boolean.';
  }
  if (input.faces !== undefined) {
    if (!Array.isArray(input.faces) || input.faces.length > BAND_MAX_EDGES * 4) {
      return `Untrim surface: faces must be an array of up to ${BAND_MAX_EDGES * 4} face names.`;
    }
    for (const name of input.faces) {
      if (typeof name !== 'string' || !name.trim() || name.includes('+') || name.includes('\0')) {
        return 'Untrim surface: exact individual face names are required.';
      }
    }
  }
  return null;
}

const BOUNDARY_FILL_ALLOWED = new Set(['kind', 'version', 'tools', 'select', 'consume', ...NODE_EXTRA_FIELDS]);

export function boundaryFillNodeProblem(
  input: unknown,
  nodes: readonly ModelNode[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  void parameters;
  if (!textRecord(input) || input.kind !== 'boundary-fill') return 'Boundary fill: a boundary-fill node is required.';
  const u = unknownFieldsProblem(input, BOUNDARY_FILL_ALLOWED, 'Boundary fill');
  if (u) return u;
  if (input.version !== 1) return 'Boundary fill: version must be 1.';
  if (!Array.isArray(input.tools) || input.tools.length < 2) {
    return 'Boundary fill: at least 2 boundary tools (bodies or planes) are required.';
  }
  const leaves = leafBodies(nodes);
  for (let i = 0; i < input.tools.length; i++) {
    const t = input.tools[i];
    if (!textRecord(t) || typeof t.kind !== 'string') return `Boundary fill: tools[${i}] must have a kind.`;
    if (t.kind === 'body') {
      const refProb = bodyRefProblem(t.target, leaves, `Boundary fill tools[${i}]`);
      if (refProb) return refProb;
    } else if (t.kind === 'plane') {
      if (!textVector(t.origin, true) || !textVector(t.normal, false) || Math.hypot(...t.normal) <= 1e-12) {
        return `Boundary fill: tools[${i}] plane requires finite origin and non-zero normal.`;
      }
    } else {
      return `Boundary fill: unsupported tool kind "${t.kind}".`;
    }
  }
  if (input.consume !== undefined && typeof input.consume !== 'boolean') {
    return 'Boundary fill: consume must be a boolean.';
  }
  if (input.select !== undefined) {
    const sel = input.select;
    if (typeof sel === 'string') {
      if (sel !== 'largest' && sel !== 'all' && sel !== 'outer-added') {
        return 'Boundary fill: select must be "largest", "all", "outer-added", { indices }, or { seedPoints }.';
      }
    } else if (textRecord(sel)) {
      const keys = Object.keys(sel);
      if (keys.length === 1 && keys[0] === 'indices') {
        if (!Array.isArray(sel.indices) || !sel.indices.length || !sel.indices.every(idx => Number.isInteger(idx) && (idx as number) >= 0)) {
          return 'Boundary fill: select.indices must be a non-empty array of non-negative integers.';
        }
      } else if (keys.length === 1 && keys[0] === 'seedPoints') {
        if (!Array.isArray(sel.seedPoints) || !sel.seedPoints.length || !sel.seedPoints.every(pt => textVector(pt, false))) {
          return 'Boundary fill: select.seedPoints must be a non-empty array of finite [x, y, z] points.';
        }
      } else {
        return 'Boundary fill: select must be "largest", "all", "outer-added", { indices }, or { seedPoints }.';
      }
    } else {
      return 'Boundary fill: select must be "largest", "all", "outer-added", { indices }, or { seedPoints }.';
    }
  }
  return null;
}
