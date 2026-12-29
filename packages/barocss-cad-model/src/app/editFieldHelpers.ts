// Reusable feature-editor field builders for shells, fillets, holes, revolves, cuts, frames, and sketches.
import { CadPartLimits } from '@barocss/cad';
import { featureId } from '../doc/ids';
import type { Dim, ModelNode, SketchNode } from '../doc/types';
import { checkFastenerSizeRow } from '../engine/fastenerSizeRows';
import { rectangularShellFaces, rectangularShellOpening } from '../engine/rectangularShellOpening';
import { throughCutPlane, throughCutProblem } from '../engine/throughCut';
import { outlineOf } from '../sketch/loops';
import { outlineFields } from '../sketch/outlineFields';
import { mainShape, resolveSketchDims } from '../sketch/reopen';
import { EMPTY_DIM_CONTEXT, replace, type EditField, type EditScope, type Nodes, type RawEditField } from './editFieldContext';
import { ANCHORS } from './frameCommands';
import { sectionLabel } from '../doc/labels';
import { canonicalizeShellCornerNode, isShellNode } from '../engine/shellCornerPolicy';
import { shellCornerOptions } from './shellCorner';

/** A member section's dimensions as the feature editor names them (FR1, D123). */
export const MEMBER_FIELD_LABELS: Record<string, string> = {
  width: 'Width', height: 'Height', wall: 'Wall', outerRadius: 'Outer corner radius', innerRadius: 'Bore corner radius', diameter: 'Diameter',
  legX: 'Leg along x', legY: 'Leg along y', thickness: 'Thickness', rootRadius: 'Root radius', toeRadius: 'Toe radius', web: 'Web', flange: 'Flange thickness at overhang midpoint', flangeSlope: 'Flange slope (rise/run)',
  size: 'Size', opening: 'Slot opening', lip: 'Slot lip', undercut: 'Slot undercut', depth: 'Slot depth', bore: 'Core bore',
};

const SHELL_OPENING_OPTIONS = [
  { value: 'closed', label: 'Closed' },
  ...rectangularShellFaces.map(({ value, label }) => ({ value, label })),
] as const;
const FILLET_SECTION_OPTIONS = [
  { value: 'circular', label: 'Circular' },
  { value: 'conic', label: 'Conic' },
] as const;
const HOLE_END_OPTIONS = [
  { value: 'through', label: 'Through' },
  { value: 'blind', label: 'To a depth' },
] as const;
const REVOLVE_SKETCH_AXIS_OPTIONS = [
  { value: 'x', label: 'Sketch X' },
  { value: 'y', label: 'Sketch Y' },
] as const;
const FRAME_ANCHOR_OPTIONS = ANCHORS.map(value => ({ value, label: value }));
const CUT_DEPTH_MODE_OPTIONS = [
  { value: 'through', label: 'Through all' },
  { value: 'distance', label: 'Distance' },
] as const;
const SKETCH_OFFSET_SIDE_OPTIONS = [
  { value: 'out', label: 'Outward' },
  { value: 'in', label: 'Inward' },
] as const;
const SKETCH_OFFSET_CORNER_STYLE_OPTIONS = [
  { value: 'miter', label: 'Miter' },
  { value: 'round', label: 'Round' },
  { value: 'bevel', label: 'Bevel' },
] as const;
const SKETCH_OFFSET_SYMMETRIC_OPTIONS = [
  { value: 'no', label: 'One side' },
  { value: 'yes', label: 'Symmetric (both sides)' },
] as const;

/** Opening changes require a native parent proof in History admission, never the drag HUD. */
export function shellOpening(nodes: Nodes, index: number) {
  if (index !== 2 || nodes.length !== 3) return;
  const [sk, ex, sh] = nodes;
  const only = (node: object, keys: string[]) => Object.keys(node).every(key => keys.includes(key));
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (sk.kind !== 'sketch' || sk.profile !== 'rectangle' || !only(sk, ['id', 'kind', 'profile', 'min', 'max'])
    || ![...sk.min, ...sk.max].every(finite) || !(Number(sk.max[0]) > Number(sk.min[0]) && Number(sk.max[1]) > Number(sk.min[1]))) return;
  if (ex.kind !== 'extrude' || ex.sketch !== 0 || !only(ex, ['id', 'kind', 'sketch', 'height', 'from', 'draft'])
    || !finite(ex.height) || ex.height <= 0 || ex.height > CadPartLimits.length
    || (ex.from !== undefined && !finite(ex.from)) || (ex.draft !== undefined && ex.draft !== 0)) return;
  if (sh.kind !== 'shell' || !only(sh, ['id', 'kind', 'parent', 'thickness', 'open', 'sigs'])
    || !only(sh.parent, ['node', 'side']) || sh.parent.node !== 1 || sh.parent.side !== 'solid' || !Array.isArray(sh.open)
    || !finite(sh.thickness) || sh.thickness <= 0 || sh.thickness > CadPartLimits.length) return;
  return rectangularShellOpening(sh.open, featureId(nodes, 1));
}

export function shellOpeningField(index: number): EditField {
  return {
    kind: 'choice', key: 'shellOpening', label: 'Opening',
    options: SHELL_OPENING_OPTIONS,
    get: nodes => shellOpening(nodes, index) ?? '',
    set: (nodes, value) => {
      const mode = shellOpening(nodes, index), node = nodes[index];
      const face = rectangularShellFaces.find(face => face.value === value);
      if (!mode || node?.kind !== 'shell' || (!face && value !== 'closed') || mode === value) return [...nodes];
      return nodes.map((n, i) => i === index ? { ...node, open: face ? [`${featureId(nodes, 1)}.${face.suffix}`] : [] } : n);
    },
  };
}

export function shellCornerField(index: number): EditField {
  return {
    kind: 'choice', key: 'join', label: 'Inner corner', options: shellCornerOptions,
    get: nodes => {
      const node = nodes[index];
      return isShellNode(node) ? node.join ?? 'default' : 'default';
    },
    set: (nodes, value) => {
      const node = nodes[index];
      if (!isShellNode(node) || (value !== 'default' && value !== 'sharp' && value !== 'arc')) return [...nodes];
      const next = canonicalizeShellCornerNode(node as unknown as Record<string, unknown>, value) as ModelNode;
      return nodes.map((n, i) => i === index ? next : n);
    },
  };
}

export type FilletSectionRefusalCode =
  | 'NOT_A_FILLET'
  | 'UNSUPPORTED_SCOPE'
  | 'FEATURE_HELD'
  | 'GENERATED_FEATURE'
  | 'PER_EDGE_RADII'
  | 'INVALID_PARENT'
  | 'NO_EDGES'
  | 'PARAMETER_BOUND'
  | 'INVALID_RADIUS'
  | 'G2_SECTION_ACTIVE'
  | 'INVALID_CONIC_RHO'
  | 'MISSING_OR_INVALID_SIGNATURE'
  | 'SHARED_EDGE_UNSUPPORTED';

export interface FilletSectionRefusal {
  readonly eligible: false;
  readonly code: FilletSectionRefusalCode;
  readonly reason: string;
}

export interface FilletSectionEligible {
  readonly eligible: true;
  readonly mode: 'circular' | 'conic';
  readonly rho?: number;
}

export type FilletSectionEligibility = FilletSectionEligible | FilletSectionRefusal;

export interface FilletSectionOptions {
  readonly scope?: Pick<EditScope, 'doc'>;
}

const NON_SOLID_FILLET_PARENTS = new Set<string>(['sketch', 'driven-sketch', 'plane', 'plane-along-path', 'offset-plane', 'angled-plane', 'point-cloud']);

/** Validates conic cross-section parameter `rho` strictly in `(0, 1)` (rejecting NaN, Infinity, <= 0, >= 1). */
export function validateConicRho(rho: unknown): { readonly ok: true; readonly rho: number } | { readonly ok: false; readonly code: 'INVALID_CONIC_RHO'; readonly reason: string } {
  if (typeof rho !== 'number' || !Number.isFinite(rho) || !(rho > 0 && rho < 1)) {
    return {
      ok: false,
      code: 'INVALID_CONIC_RHO',
      reason: 'Conic rho must be a finite number strictly between 0 and 1 (e.g., 0.25 elliptical, 0.5 parabolic, 0.75 hyperbolic).',
    };
  }
  return { ok: true, rho };
}

/**
 * Evaluates conic/circular section eligibility for any valid fillet feature across general solids
 * (constant or variable radius, single or multi-edge, any solid parent), returning a structured
 * refusal code and user-facing reason message whenever ineligible.
 */
export function diagnoseFilletSection(nodes: Nodes, index: number, options?: FilletSectionOptions): FilletSectionEligibility {
  const refuse = (code: FilletSectionRefusalCode, reason: string): FilletSectionRefusal => ({ eligible: false, code, reason });
  if (options?.scope?.doc?.direct !== undefined || options?.scope?.doc?.instances?.length) {
    return refuse('UNSUPPORTED_SCOPE', 'Fillet section switching is only available on editable base-part fillet features.');
  }
  if (!Number.isInteger(index) || index < 0 || index >= nodes.length) {
    return refuse('NOT_A_FILLET', 'Feature index is out of range.');
  }
  const f = nodes[index];
  if (!f || f.kind !== 'fillet') {
    return refuse('NOT_A_FILLET', 'Select a fillet feature to change its cross-section profile.');
  }
  if (f.held || f.suppressed) {
    return refuse('FEATURE_HELD', 'Resolve or unsuppress this fillet before changing its cross-section.');
  }
  if ('made' in f && (f as { made?: unknown }).made !== undefined) {
    return refuse('GENERATED_FEATURE', 'Generated composite fillets cannot switch cross-section directly.');
  }
  if (f.edgeRadii !== undefined) {
    return refuse('PER_EDGE_RADII', 'Conic cross-section cannot be combined with per-edge radii.');
  }
  if (!f.parent || typeof f.parent !== 'object' || !Number.isInteger(f.parent.node) || f.parent.node < 0 || f.parent.node >= index
    || typeof f.parent.side !== 'string' || !f.parent.side || !nodes[f.parent.node] || NON_SOLID_FILLET_PARENTS.has(nodes[f.parent.node].kind)) {
    return refuse('INVALID_PARENT', 'Fillet parent solid reference is missing, invalid, or points to a non-solid feature.');
  }
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const validRadius = (v: unknown) => finite(v) && v > 0 && v <= CadPartLimits.length;
  if (typeof f.radius === 'object' && f.radius !== null) {
    return refuse('PARAMETER_BOUND', 'Unbind the fillet radius parameter before switching cross-section mode.');
  }
  if (f.radius !== undefined && !validRadius(f.radius)) {
    return refuse('INVALID_RADIUS', 'Fillet radius must be a finite number greater than 0 mm and within model limits.');
  }
  if (f.radii !== undefined) {
    if (!Array.isArray(f.radii) || f.radii.length < 2) {
      return refuse('INVALID_RADIUS', 'Variable-radius fillet must list at least two valid stations.');
    }
    for (const st of f.radii) {
      if (!st || typeof st !== 'object') return refuse('INVALID_RADIUS', 'Variable-radius station is malformed.');
      if (typeof st.radius === 'object' && st.radius !== null) {
        return refuse('PARAMETER_BOUND', 'Unbind variable-radius station parameters before switching cross-section mode.');
      }
      if (!validRadius(st.radius)) {
        return refuse('INVALID_RADIUS', 'Every variable-radius station must have a finite radius greater than 0 mm.');
      }
    }
  } else if (f.radius === undefined) {
    return refuse('INVALID_RADIUS', 'Fillet radius is missing.');
  }
  if (!Array.isArray(f.edges) || f.edges.length === 0 || !f.edges.every(e => typeof e === 'string' && e.length > 0 && !e.includes('+'))) {
    return refuse('NO_EDGES', 'Pick one or more individual solid edges to change fillet cross-section.');
  }
  if (f.sigs !== undefined) {
    if (typeof f.sigs !== 'object' || f.sigs === null || Array.isArray(f.sigs)) {
      return refuse('MISSING_OR_INVALID_SIGNATURE', 'Stored edge signatures are malformed; re-select the edge.');
    }
    const keys = Object.keys(f.sigs);
    if (keys.length !== f.edges.length || !f.edges.every(name => Object.hasOwn(f.sigs!, name))) {
      return refuse('MISSING_OR_INVALID_SIGNATURE', 'Stored edge signatures do not match the selected fillet edges.');
    }
    for (const name of f.edges) {
      const sig = f.sigs[name];
      if (!sig || typeof sig !== 'object') {
        return refuse('MISSING_OR_INVALID_SIGNATURE', `Stored geometry signature for edge "${name}" is malformed.`);
      }
      if (sig.n !== undefined && sig.n !== 1) {
        return refuse('SHARED_EDGE_UNSUPPORTED', `Edge "${name}" is a merged display edge; pick an individual edge to switch cross-section.`);
      }
    }
  }
  if (f.section === undefined) {
    return { eligible: true, mode: 'circular' };
  }
  const secKind = (f.section as { kind?: unknown }).kind;
  if (secKind === 'circular') {
    return { eligible: true, mode: 'circular' };
  }
  if (secKind === 'g2') {
    return refuse('G2_SECTION_ACTIVE', 'Switch curvature (G2) section back to circular before selecting a conic section.');
  }
  if (secKind === 'conic') {
    const rhoCheck = validateConicRho((f.section as { rho?: unknown }).rho);
    if (!rhoCheck.ok) return refuse(rhoCheck.code, rhoCheck.reason);
    return { eligible: true, mode: 'conic', rho: rhoCheck.rho };
  }
  return refuse('INVALID_CONIC_RHO', 'Unsupported fillet cross-section kind.');
}

/** Returns `'circular' | 'conic'` when the fillet feature supports cross-section switching, or `undefined` when ineligible. */
export function filletSection(nodes: Nodes, index: number, options?: FilletSectionOptions): 'circular' | 'conic' | undefined {
  const res = diagnoseFilletSection(nodes, index, options);
  return res.eligible ? res.mode : undefined;
}

export function filletSectionField(index: number, options?: FilletSectionOptions): EditField {
  return {
    kind: 'choice', key: 'filletSection', label: 'Section', options: FILLET_SECTION_OPTIONS,
    get: nodes => filletSection(nodes, index, options) ?? '',
    set: (nodes, value) => {
      const mode = filletSection(nodes, index, options), node = nodes[index];
      if (!mode || node?.kind !== 'fillet' || !['circular', 'conic'].includes(value) || mode === value) return [...nodes];
      const next = { ...node };
      if (value === 'conic') next.section = { kind: 'conic', rho: 0.5 }; else delete next.section;
      return nodes.map((n, i) => i === index ? next : n);
    },
  };
}

/** End changes add/remove native faces: initially limit them to an ordinary terminal hole. */
export function editableHoleEnd(nodes: Nodes, index: number) {
  const hole = nodes[index];
  if (hole?.kind !== 'hole' || index !== nodes.length - 1 || hole.held || hole.suppressed
    || hole.made !== undefined || hole.thread !== undefined || hole.pattern !== undefined
    || hole.countersink !== undefined || hole.csk !== undefined || 'routeBundleMember' in hole
    || !Number.isInteger(hole.parent.node) || hole.parent.node < 0 || hole.parent.node >= index
    || hole.parent.side !== 'solid' || !nodes[hole.parent.node] || nodes[hole.parent.node].kind === 'hole'
    || typeof hole.radius !== 'number' || !Number.isFinite(hole.radius) || hole.radius <= 0
    || hole.center.length !== 2 || !hole.center.every(value => typeof value === 'number' && Number.isFinite(value))
    || (hole.depth !== undefined && (typeof hole.depth !== 'number' || !Number.isFinite(hole.depth) || hole.depth <= 0))) return;
  return hole;
}

export function holeEndField(index: number): EditField {
  return {
    kind: 'choice', key: 'end', label: 'Ends', options: HOLE_END_OPTIONS,
    get: nodes => nodes[index]?.kind === 'hole' && nodes[index].depth !== undefined ? 'blind' : 'through',
    set: (nodes, value) => {
      const hole = editableHoleEnd(nodes, index);
      if (!hole || (value !== 'through' && value !== 'blind') || (hole.depth === undefined ? 'through' : 'blind') === value) return [...nodes];
      const next = { ...hole };
      if (value === 'blind') {
        next.depth = 6;
        if (hole.plane && !hole.fromObject) next.fromObject = { plane: hole.plane };
      } else {
        delete next.depth;
      }
      return nodes.map((node, i) => i === index ? next : node);
    },
  };
}

/** A terminal sketch-axis Revolve, never an interpretation of a picked or offset axis. */
export function editableRevolveSketchAxis(nodes: Nodes, index: number) {
  const node = nodes[index];
  if (node?.kind !== 'revolve' || index !== nodes.length - 1 || node.held || node.suppressed || node.made !== undefined
    || (node.axis !== 'x' && node.axis !== 'y') || node.origin !== undefined || node.dir !== undefined || node.axisRef !== undefined
    || !Number.isInteger(node.sketch) || node.sketch < 0 || node.sketch >= index) return;
  const sketch = nodes[node.sketch];
  if (sketch?.kind !== 'sketch' || sketch.held || sketch.suppressed || sketch.association !== undefined || sketch.pocketFloor !== undefined) return;
  return node;
}

export function revolveSketchAxisField(index: number): EditField {
  return {
    kind: 'choice', key: 'sketchAxis', label: 'Axis',
    options: REVOLVE_SKETCH_AXIS_OPTIONS,
    get: nodes => nodes[index]?.kind === 'revolve' ? nodes[index].axis : '',
    set: (nodes, value) => {
      const node = editableRevolveSketchAxis(nodes, index);
      return node && (value === 'x' || value === 'y') && node.axis !== value
        ? replace(nodes, index, { ...node, axis: value }) : [...nodes];
    },
  };
}

/** Explicit replacement of an existing cosmetic thread and its drill; never infer a catalogue row. */
export function holeThreadField(nodes: Nodes, index: number, scope?: EditScope): EditField {
  const original = nodes[index] as Extract<ModelNode, { kind: 'hole' }>;
  const rows = () => scope?.doc?.fastenerSizes?.rows ?? [];
  const eligible = () => rows().filter(row => rows().filter(other => other.id === row.id).length === 1 && checkFastenerSizeRow(row).length === 0);
  const designation = (row: ReturnType<typeof rows>[number]) => `${row.id}×${row.pitch}`;
  const options = eligible().map(row => ({ value: designation(row), label: `${row.id} × ${row.pitch} (drill Ø${row.tap})${row.estimate ? ' (estimate)' : ''}` }));
  if (!options.some(option => option.value === original.thread)) options.unshift({ value: original.thread!, label: `Saved ${original.thread} — no unique loaded row` });
  return {
    kind: 'choice', key: 'thread', label: 'Thread', options,
    get: current => current[index]?.kind === 'hole' ? current[index].thread ?? '' : '',
    set: (current, value) => {
      const hole = current[index];
      if (hole?.kind !== 'hole' || !hole.thread || value === hole.thread) return [...current];
      const row = eligible().find(row => designation(row) === value);
      if (!row) throw new Error('Choose a unique valid loaded thread row.');
      if (typeof hole.radius !== 'number') throw new Error('Unbind the Diameter parameter before changing Thread.');
      return current.map((node, i) => i === index ? { ...hole, thread: designation(row), radius: row.tap / 2 } : node);
    },
  };
}

/** The global anchor only; explicit member overrides retain their own placement. */
export function frameAnchorField(index: number, kind: 'frame' | 'frame-member'): EditField {
  return {
    kind: 'choice', key: 'anchor', label: kind === 'frame' ? 'Lines through' : 'Line through',
    options: FRAME_ANCHOR_OPTIONS,
    get: nodes => { const node = nodes[index]; return node?.kind === kind ? node.anchor ?? 'centroid' : 'centroid'; },
    set: (nodes, value) => {
      const node = nodes[index], anchor = ANCHORS.find(option => option === value);
      if (node?.kind !== kind || !anchor) return [...nodes];
      const next = { ...node };
      if (anchor === 'centroid') delete next.anchor; else next.anchor = anchor;
      return nodes.map((node, i) => i === index ? next : node);
    },
  };
}

/** Only an existing library-backed section can select a different authored row. */
export function frameSectionRowField(nodes: Nodes, index: number, scope?: EditScope): EditField {
  const original = nodes[index] as Extract<ModelNode, { kind: 'frame' | 'frame-member' }>;
  const rows = () => scope?.doc?.frames?.sections ?? [];
  const unique = (id: string) => id.length > 0 && rows().filter(row => row.id === id).length === 1;
  const current = original.section.kind === 'library' ? original.section.id : '';
  const options = rows().filter(row => unique(row.id)).map(row => ({ value: row.id, label: `${row.name ?? row.id} (${row.id}) · ${sectionLabel(row.section, String)}${row.estimate ? ' (estimate)' : ''}` }));
  if (!unique(current)) options.unshift({ value: current, label: `${current || '(empty ID)'} (${rows().some(row => row.id === current) ? 'ambiguous' : 'missing'} section row)` });
  return {
    kind: 'choice', key: 'sectionRow', label: 'Section row', options,
    get: nodes => { const node = nodes[index]; return node?.kind === original.kind && node.section.kind === 'library' ? node.section.id : ''; },
    set: (nodes, id) => {
      const node = nodes[index];
      if (node?.kind !== original.kind || node.section.kind !== 'library' || !unique(id)) return [...nodes];
      const next = { ...node, section: { ...node.section, id } };
      return nodes.map((node, i) => i === index ? next : node);
    },
  };
}

/** A fixed-distance Cut whose adjacent Difference uses the sketch's attached body. */
export function isSketchAnchoredCut(nodes: Nodes, index: number): boolean {
  const tool = nodes[index], cut = nodes[index + 1];
  if (tool?.kind !== 'extrude' || tool.cutDepth || tool.made || typeof tool.height !== 'number'
    || !Number.isFinite(tool.height) || (tool.draft !== undefined && !Number.isFinite(tool.draft))
    || cut?.kind !== 'difference' || cut.tool.node !== index || cut.tool.side !== 'solid') return false;
  const fromSketch = tool.height < 0 && (tool.from === undefined || tool.from === 0);
  const toSketch = !tool.draft && tool.height > 0 && tool.from === -tool.height;
  if (!fromSketch && !toSketch) return false;
  const sketch = nodes[tool.sketch];
  return sketch?.kind === 'sketch' && !!sketch.on && cut.parent.node === sketch.on.node && cut.parent.side === sketch.on.side;
}

/** History-only end changes: one terminal Difference, preserving the attached sketch and target. */
export function editableCutDepth(nodes: Nodes, index: number) {
  const tool = nodes[index], cut = nodes[index + 1];
  if (tool?.kind !== 'extrude' || index !== nodes.length - 2 || tool.held || tool.suppressed || tool.made !== undefined
    || typeof tool.height !== 'number' || !Number.isFinite(tool.height) || tool.height <= 0 || tool.height > CadPartLimits.length || tool.from !== -tool.height
    || (tool.draft !== undefined && tool.draft !== 0) || (tool.cutDepth !== undefined && tool.cutDepth !== 'through')
    || !Number.isInteger(tool.sketch) || tool.sketch < 0 || tool.sketch >= index
    || cut?.kind !== 'difference' || cut.held || cut.suppressed || cut.made !== undefined || cut.tool.node !== index || cut.tool.side !== 'solid') return;
  const sketch = nodes[tool.sketch];
  if (sketch?.kind !== 'sketch' || sketch.held || sketch.suppressed || sketch.association !== undefined || sketch.pocketFloor !== undefined
    || !throughCutPlane(sketch.plane) || !sketch.on || sketch.on.side !== 'solid'
    || !Number.isInteger(sketch.on.node) || sketch.on.node < 0 || sketch.on.node >= tool.sketch
    || cut.parent.node !== sketch.on.node || cut.parent.side !== sketch.on.side) return;
  const target = nodes[sketch.on.node];
  if (!target || target.held || target.suppressed || throughCutProblem({ nodes })) return;
  return tool;
}

export function cutDepthModeField(index: number): EditField {
  return {
    kind: 'choice', key: 'cutDepthMode', label: 'Cut depth',
    options: CUT_DEPTH_MODE_OPTIONS,
    get: nodes => nodes[index]?.kind === 'extrude' && nodes[index].cutDepth === 'through' ? 'through' : 'distance',
    set: (nodes, value) => {
      const tool = editableCutDepth(nodes, index);
      if (!tool || (value !== 'through' && value !== 'distance') || (tool.cutDepth === 'through' ? 'through' : 'distance') === value) return [...nodes];
      const next = { ...tool };
      if (value === 'distance') { delete next.cutDepth; next.height = 8; next.from = -8; }
      else next.cutDepth = 'through';
      return replace(nodes, index, next);
    },
  };
}

export function anchoredCut(tool: Extract<ModelNode, { kind: 'extrude' }>, depth: number, draft: number): typeof tool {
  const next = { ...tool, height: depth };
  if (draft === 0) {
    delete next.draft;
    next.from = -depth;
  } else {
    next.draft = draft;
    next.height = -depth;
    delete next.from;
  }
  return next;
}

/** A band sketch's (B1) offset and width, and each circle source's radius and centre. */
export function bandFields(nodes: Nodes, s: number, prefix: string): RawEditField[] {
  const sk = nodes[s] as Extract<SketchNode, { profile: 'band' }>, out: RawEditField[] = [];
  const band = (n: Nodes) => (n[s] as typeof sk).band;
  const putBand = (n: Nodes, b: Partial<typeof sk.band>) => replace(n, s, { ...(n[s] as typeof sk), band: { ...band(n), ...b } });
  out.push({ kind: 'number', key: prefix + 'bo', label: prefix + 'Band offset', unit: 'mm', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(band(n).offset ?? 0), set: (n, v) => putBand(n, { offset: v }) });
  if (sk.band.width !== undefined) out.push({ kind: 'number', key: prefix + 'bw', label: prefix + 'Band width', unit: 'mm', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(band(n).width), set: (n, v) => putBand(n, { width: v }) });
  type Circle = { kind: 'circle'; c: [Dim, Dim]; r: Dim };
  sk.band.sources.forEach((ref, k) => {
    const where = (n: Nodes) => ((n[s] as typeof sk).construction ?? []).findIndex(x => (x as { ids?: string[] })?.ids?.includes(ref));
    const circle = (n: Nodes) => ((n[s] as typeof sk).construction as unknown[])[where(n)] as Circle;
    const put = (n: Nodes, c: Circle) => replace(n, s, { ...(n[s] as typeof sk), construction: (n[s] as typeof sk).construction!.map((x, i) => i === where(n) ? c : x) });
    if (circle(nodes)?.kind !== 'circle') return;
    out.push(
      { kind: 'number', key: `${prefix}bs${k}r`, label: `${prefix}Band source ${k + 1} radius`, unit: 'mm', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(circle(n).r), set: (n, v) => put(n, { ...circle(n), r: v }) },
      ...[0, 1].map((a): RawEditField => ({
        kind: 'number', key: `${prefix}bs${k}c${a}`, label: `${prefix}Band source ${k + 1} centre ${'XY'[a]}`, unit: 'mm',
        get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(circle(n).c[a]),
        set: (n, v) => { const c = [...circle(n).c] as [Dim, Dim]; c[a] = v; return put(n, { ...circle(n), c }); },
      })),
    );
  });
  return out;
}

/** Width, depth and corner of a rectangle; diameter and centre of a circle; a drawn outline's driving dimensions. */
export function sketchFields(nodes: Nodes, s: number, prefix: string, params: Record<string, number> = {}): RawEditField[] {
  const sk = nodes[s] as SketchNode | undefined, out: RawEditField[] = [];
  if (nodes[s]?.kind === 'driven-sketch') return outlineFields(nodes, s, prefix, params);
  if (!sk || sk.kind !== 'sketch') return out;
  const at = (n: Nodes) => n[s] as SketchNode;
  if (sk.association) return [{
    kind: 'number', key: prefix + 'linkedInsetMM', label: prefix + 'Linked inset distance', unit: 'mm',
    get: n => at(n).association?.insetMM ?? NaN,
    set: (n, insetMM) => {
      const sketch = at(n), association = sketch.association;
      return association && Number.isFinite(insetMM) && insetMM > 0
        ? replace(n, s, { ...sketch, association: { ...association, insetMM } }) : [...n];
    },
  }];
  if (sk.profile === 'rectangle') {
    const rect = (n: Nodes) => at(n) as Extract<SketchNode, { profile: 'rectangle' }>;
    const put = (n: Nodes, min: Dim[], max: Dim[]) => {
      const next = { ...rect(n), min: [min[0], min[1]], max: [max[0], max[1]] } as Extract<SketchNode, { profile: 'rectangle' }>;
      if (next.outline) {
        const shape = mainShape(resolveSketchDims(next, params));
        if (shape?.kind === 'polygon') next.outline = outlineOf(shape) ?? undefined;
      }
      return replace(n, s, next);
    };
    out.push(
      { kind: 'number', key: prefix + 'w', label: prefix + 'Width', unit: 'mm', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(rect(n).max[0]) - ctx.num(rect(n).min[0]), set: (n, v, ctx = EMPTY_DIM_CONTEXT) => put(n, rect(n).min, [ctx.num(rect(n).min[0]) + v, rect(n).max[1]]) },
      { kind: 'number', key: prefix + 'd', label: prefix + 'Depth', unit: 'mm', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(rect(n).max[1]) - ctx.num(rect(n).min[1]), set: (n, v, ctx = EMPTY_DIM_CONTEXT) => put(n, rect(n).min, [rect(n).max[0], ctx.num(rect(n).min[1]) + v]) },
      ...[0, 1].map((k): RawEditField => ({
        kind: 'number', key: prefix + 'c' + k, label: prefix + 'Corner ' + 'XY'[k], unit: 'mm',
        get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(rect(n).min[k]),
        set: (n, v, ctx = EMPTY_DIM_CONTEXT) => { const r = rect(n), d = v - ctx.num(r.min[k]), min = [...r.min], max = [...r.max]; min[k] = v; max[k] = ctx.num(r.max[k]) + d; return put(n, min, max); },
      })),
    );
  } else if (sk.profile === 'circle') {
    const circ = (n: Nodes) => at(n) as Extract<SketchNode, { profile: 'circle' }>;
    out.push(
      { kind: 'number', key: prefix + 'dia', label: prefix + 'Diameter', unit: 'mm', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(circ(n).radius) * 2, set: (n, v) => replace(n, s, { ...circ(n), radius: v / 2 }) },
      ...[0, 1].map((k): RawEditField => ({
        kind: 'number', key: prefix + 'cc' + k, label: prefix + 'Centre ' + 'XY'[k], unit: 'mm',
        get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(circ(n).center[k]),
        set: (n, v) => { const c = [...circ(n).center] as [Dim, Dim]; c[k] = v; return replace(n, s, { ...circ(n), center: c }); },
      })),
    );
  }
  else if (sk.profile === 'equation-curve') {
    const eq = (n: Nodes) => at(n) as Extract<SketchNode, { profile: 'equation-curve' }>;
    if (sk.mode === 'parametric') {
      out.push(
        { kind: 'number', key: prefix + 'tMin', label: prefix + 't min', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(eq(n).tMin), set: (n, v) => replace(n, s, { ...eq(n), tMin: v }) },
        { kind: 'number', key: prefix + 'tMax', label: prefix + 't max', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(eq(n).tMax), set: (n, v) => replace(n, s, { ...eq(n), tMax: v }) },
      );
    } else {
      out.push(
        { kind: 'number', key: prefix + 'xMin', label: prefix + 'x min', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(eq(n).xMin), set: (n, v) => replace(n, s, { ...eq(n), xMin: v }) },
        { kind: 'number', key: prefix + 'xMax', label: prefix + 'x max', get: (n, ctx = EMPTY_DIM_CONTEXT) => ctx.num(eq(n).xMax), set: (n, v) => replace(n, s, { ...eq(n), xMax: v }) },
      );
    }
  } else if (sk.profile === 'band') out.push(...bandFields(nodes, s, prefix));
  out.push(...outlineFields(nodes, s, prefix, params));
  if (sk.offsets?.length) {
    const offsets = sk.offsets;
    for (let k = 0; k < offsets.length; k++) {
      const multi = offsets.length > 1;
      const tagPrefix = multi ? `offset${k}` : 'offset';
      const labelPrefix = multi ? `Offset ${k + 1} ` : 'Offset ';
      const patchOffset = (n: Nodes, updater: (cur: NonNullable<SketchNode['offsets']>[number]) => NonNullable<SketchNode['offsets']>[number] | null) => {
        const sketch = at(n), list = sketch.offsets;
        if (!list?.[k]) return [...n];
        const nextSpec = updater(list[k]);
        if (!nextSpec) return [...n];
        return replace(n, s, {
          ...sketch,
          offsets: list.map((item, idx) => (idx === k ? nextSpec : item)),
        });
      };
      out.push(
        {
          kind: 'number',
          key: `${prefix}${tagPrefix}Distance`,
          label: `${prefix}${labelPrefix}distance`,
          unit: 'mm',
          get: (n, ctx = EMPTY_DIM_CONTEXT) => {
            const d = at(n).offsets?.[k]?.distance;
            return d === undefined ? NaN : ctx.num(d);
          },
          set: (n, v) => patchOffset(n, cur => (Number.isFinite(v) && v > 0 ? { ...cur, distance: v } : null)),
        },
        {
          kind: 'number',
          key: `${prefix}${tagPrefix}Instances`,
          label: `${prefix}${labelPrefix}instances`,
          integerRange: { min: 1, max: 64 },
          get: (n, ctx = EMPTY_DIM_CONTEXT) => {
            const c = at(n).offsets?.[k]?.instances;
            return c === undefined ? 1 : ctx.num(c);
          },
          set: (n, v) => patchOffset(n, cur => {
            if (!Number.isFinite(v)) return null;
            const rounded = Math.round(v);
            if (Math.abs(v - rounded) > 1e-9 || rounded < 1 || rounded > 64) return null;
            return { ...cur, instances: rounded };
          }),
        },
        {
          kind: 'choice',
          key: `${prefix}${tagPrefix}Side`,
          label: `${prefix}${labelPrefix}direction`,
          options: SKETCH_OFFSET_SIDE_OPTIONS,
          get: n => at(n).offsets?.[k]?.side ?? 'out',
          set: (n, value) => patchOffset(n, cur => (value === 'out' || value === 'in' ? { ...cur, side: value } : null)),
        },
        {
          kind: 'choice',
          key: `${prefix}${tagPrefix}CornerStyle`,
          label: `${prefix}${labelPrefix}corners`,
          options: SKETCH_OFFSET_CORNER_STYLE_OPTIONS,
          get: n => at(n).offsets?.[k]?.cornerStyle ?? 'miter',
          set: (n, value) => patchOffset(n, cur => {
            if (value !== 'miter' && value !== 'round' && value !== 'bevel') return null;
            if (value === 'miter') {
              const { cornerStyle: _drop, ...rest } = cur;
              return rest;
            }
            return { ...cur, cornerStyle: value };
          }),
        },
        {
          kind: 'choice',
          key: `${prefix}${tagPrefix}Symmetric`,
          label: `${prefix}${labelPrefix}symmetric`,
          options: SKETCH_OFFSET_SYMMETRIC_OPTIONS,
          get: n => (at(n).offsets?.[k]?.symmetric ? 'yes' : 'no'),
          set: (n, value) => patchOffset(n, cur => {
            if (value === 'yes') return { ...cur, symmetric: true };
            if (value === 'no') {
              const { symmetric: _drop, ...rest } = cur;
              return rest;
            }
            return null;
          }),
        },
      );
    }
  }
  return out;
}
