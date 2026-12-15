/**
 * Typed `sweep.path` Chain Operations, Pipe Spec / Fitting Binding, Exact Kinematics,
 * and Typed Agent Action Surface (`barocss/cad#3678`).
 *
 * All operations are pure & immutable (never mutating caller `StudioDoc` in place), preserve
 * zero-loss compatibility with legacy 3-step `sweep` documents, and match `@barocss/cad`'s
 * `sweepBrep` Rodrigues frame evolution analytically.
 */
import { STANDARD_PIPE_SPECS, type PipeSpec } from '@barocss/cad-cae';
import { dimNumber, type Dim } from '../doc/dim';
import { withNode } from '../doc/graph';
import { featureId } from '../doc/ids';
import type {
  DocPlane,
  ModelNode,
  SketchNode,
  StudioDoc,
  SweepBendStep,
  SweepBendToward,
  SweepBranchMeta,
  SweepPathStep,
  SweepPipeSpecRef,
  SweepStepFitting,
  SweepStraightStep,
} from '../doc/types';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import { isRefusal, refusal } from '../engine/refusal';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { revisionOf } from '../util/revision';

export interface SweepChainActionRefusal {
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface SweepChainActionDiffNode {
  readonly index: number;
  readonly id: string;
  readonly kind: string;
  readonly parameter?: string;
  readonly beforeValue?: unknown;
  readonly afterValue?: unknown;
}

export interface SweepChainActionDiff {
  readonly revisionBefore: string;
  readonly revisionAfter: string;
  readonly nodeCountBefore: number;
  readonly nodeCountAfter: number;
  readonly historyDelta: number;
  readonly addedNodes: readonly SweepChainActionDiffNode[];
  readonly modifiedNodes: readonly SweepChainActionDiffNode[];
  readonly volumeBeforeMm3: number | null;
  readonly volumeAfterMm3: number | null;
  readonly volumeDeltaMm3: number | null;
}

/** Hard ceiling matching `@barocss/cad` `CadPartLimits.copies` (1..64 steps). */
export const MAX_SWEEP_CHAIN_STEPS = 64;

export const SWEEP_BEND_TOWARDS: readonly SweepBendToward[] = Object.freeze(['x', '-x', 'y', '-y']);

export const SWEEP_STEP_FITTINGS: readonly SweepStepFitting[] = Object.freeze([
  'elbow',
  'tee',
  'flange',
  'none',
]);

const EMPTY_WARNINGS: readonly string[] = Object.freeze([]);
const EMPTY_INDICES: readonly number[] = Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);

export type SweepNode = Extract<ModelNode, { kind: 'sweep' }>;

export interface SweepChainStepFrame {
  readonly index: number;
  readonly kind: 'straight' | 'bend';
  readonly startOrigin: Vec3;
  readonly endOrigin: Vec3;
  readonly startTangent: Vec3;
  readonly endTangent: Vec3;
  readonly xAxis: Vec3;
  readonly yAxis: Vec3;
  readonly arcLengthMM: number;
  readonly fitting?: SweepStepFitting;
  readonly specId?: string;
  readonly radiusOverride?: boolean;
  readonly branch?: SweepBranchMeta;
}

export interface SweepChainEvaluation {
  readonly nodeIndex: number;
  readonly featureId: string;
  readonly specId: string | null;
  readonly stepCount: number;
  readonly steps: readonly SweepChainStepFrame[];
  readonly tipOrigin: Vec3;
  readonly tipTangent: Vec3;
  readonly tipXAxis: Vec3;
  readonly tipYAxis: Vec3;
  readonly totalCenterlineLengthMM: number;
  readonly elbowCount: number;
  readonly teeCount: number;
  readonly flangeCount: number;
}

export interface AppendStraightInput {
  readonly length: Dim;
  readonly fitting?: SweepStepFitting;
  readonly spec?: SweepPipeSpecRef;
}

export interface AppendBendInput {
  /** Bend centerline radius in mm. When omitted, auto-populated from step/node bound `STANDARD_PIPE_SPECS`. */
  readonly radius?: Dim;
  readonly angle: number;
  readonly toward: SweepBendToward;
  /** Defaults to `'elbow'` when omitted. */
  readonly fitting?: SweepStepFitting;
  readonly spec?: SweepPipeSpecRef;
  /** Explicitly mark whether `radius` overrides the bound pipe spec default. */
  readonly radiusOverride?: boolean;
}

export type SweepChainStepInput =
  | ({ readonly kind: 'straight' } & AppendStraightInput)
  | ({ readonly kind: 'bend' } & AppendBendInput);

export interface SplitStepInput {
  /** Split fraction along the straight step in `(0, 1)` (default `0.5` unless `atDistance` is given). */
  readonly atRatio?: number;
  /** Optional explicit split distance in mm from the start of the straight step (`0 < atDistance < length`). */
  readonly atDistance?: number;
  /** Direction of the branch in the step's local sweep frame (`x` / `-x` / `y` / `-y`). */
  readonly toward: SweepBendToward;
  /** Branch takeoff angle in degrees from the parent tangent (`(0, 180)`, default `90` for a perpendicular tee). */
  readonly angleDeg?: number;
  /** Optional branch identifier (defaults to `branch_<stepIndex>_<toward>`). */
  readonly branchId?: string;
  /** Fitting marker placed at the split step (`'tee' | 'wye'`, default `'tee'`). */
  readonly fitting?: 'tee' | 'wye';
  /** Optional pipe spec for the branch stub (defaults to step/node spec when bound). */
  readonly spec?: SweepPipeSpecRef;
  /** Straight stub length for the spawned child branch sweep in mm (default `40`). */
  readonly stubLength?: Dim;
  /** Optional explicit branch circular profile radius in mm (defaults to parent sketch profile radius or spec OD/2). */
  readonly branchRadius?: number;
  /** Optional extra steps appended to the spawned child branch sweep after the initial straight stub. */
  readonly branchPath?: readonly SweepChainStepInput[];
  /** When `false`, records tee split & branch metadata on the parent chain without spawning child sketch/sweep nodes (default `true`). */
  readonly createBranchSweep?: boolean;
}

export interface SweepChainOpResult {
  readonly doc: StudioDoc;
  readonly nodeIndex: number;
  readonly stepIndex: number;
  readonly stepCount: number;
  readonly resolvedSpecId: string | null;
}

export interface SweepChainSplitResult extends SweepChainOpResult {
  readonly branchId: string;
  readonly splitPointWorld: Vec3;
  readonly branchDirectionWorld: Vec3;
  readonly childSketchNodeIndex: number | null;
  readonly childSweepNodeIndex: number | null;
}

export type SweepChainActionOp =
  | 'append_straight'
  | 'append_bend'
  | 'insert_step'
  | 'delete_step'
  | 'split_step'
  | 'bind_spec';

export interface SweepChainActionInput {
  readonly op: SweepChainActionOp;
  /** Target `sweep` node index in `doc.nodes`. */
  readonly nodeIndex: number;
  /** Step index for `insert_step`, `delete_step`, or `split_step`. */
  readonly stepIndex?: number;
  /** Straight run length (`append_straight`). */
  readonly length?: Dim;
  /** Bend radius (`append_bend`, optional when spec-bound). */
  readonly radius?: Dim;
  /** Bend angle in degrees (`append_bend`) or branch angle (`split_step`). */
  readonly angle?: number;
  /** Bend or branch direction (`append_bend`, `split_step`). */
  readonly toward?: SweepBendToward;
  /** Step fitting tag (`append_straight`, `append_bend`, `split_step`). */
  readonly fitting?: SweepStepFitting | 'wye';
  /** Pipe spec reference (`append_straight`, `append_bend`, `split_step`, `bind_spec`). */
  readonly spec?: SweepPipeSpecRef;
  /** Explicit radius override flag (`append_bend`). */
  readonly radiusOverride?: boolean;
  /** Preserve manual bend radius overrides during `bind_spec` (default `true`). */
  readonly preserveOverrides?: boolean;
  /** Step payload for `insert_step`. */
  readonly step?: SweepChainStepInput;
  /** Split parameters for `split_step`. */
  readonly atRatio?: number;
  readonly atDistance?: number;
  readonly branchId?: string;
  readonly stubLength?: Dim;
  readonly branchRadius?: number;
  readonly branchPath?: readonly SweepChainStepInput[];
  readonly createBranchSweep?: boolean;
  /** When `true`, validates and evaluates without committing changes to the returned `doc`. */
  readonly dryRun?: boolean;
}

export interface SweepChainActionReceipt {
  readonly ok: boolean;
  readonly action: 'sweep_chain';
  readonly op: SweepChainActionOp;
  readonly dryRun: boolean;
  readonly nodeIndex: number;
  readonly featureId: string | null;
  readonly stepCountBefore: number | null;
  readonly stepCountAfter: number | null;
  readonly historyDelta: number;
  readonly addedNodeIndices: readonly number[];
  readonly addedFeatureIds: readonly string[];
  readonly childSweepNodeIndex: number | null;
  readonly branchId: string | null;
  readonly bodyCount: number;
  readonly volumeBeforeMm3: number | null;
  readonly volumeAfterMm3: number | null;
  readonly volumeDeltaMm3: number | null;
  readonly chain: SweepChainEvaluation | null;
  readonly diff: SweepChainActionDiff | null;
  readonly warnings: readonly string[];
  readonly refusal: SweepChainActionRefusal | null;
  readonly doc: StudioDoc;
}

// ── Pipe Spec Lookup Helpers ──

function normalizeScheduleToken(schedule?: string): string {
  if (!schedule || !schedule.trim()) return 'SCH40';
  const upper = schedule.trim().toUpperCase().replace(/\s+/g, '');
  if (/^\d+[A-Z]*$/.test(upper)) return `SCH${upper}`;
  return upper;
}

/**
 * Resolve a `SweepPipeSpecRef` against `@barocss/cad-cae`'s `STANDARD_PIPE_SPECS`.
 * Supports direct `specId` (e.g. `'DN50-SCH40'`, `'HVAC-DUCT-120'`) or `{ dn, schedule }` (e.g. `{ dn: 50, schedule: 'SCH40' }`).
 */
export function resolveSweepPipeSpec(specRef?: SweepPipeSpecRef | null): PipeSpec | null {
  if (!specRef) return null;
  if (typeof specRef.specId === 'string' && specRef.specId.trim().length > 0) {
    const raw = specRef.specId.trim();
    if (Object.hasOwn(STANDARD_PIPE_SPECS, raw)) return STANDARD_PIPE_SPECS[raw];
    const upper = raw.toUpperCase();
    for (const [key, spec] of Object.entries(STANDARD_PIPE_SPECS)) {
      if (key.toUpperCase() === upper) return spec;
    }
  }
  if (typeof specRef.dn === 'number' && Number.isFinite(specRef.dn) && specRef.dn > 0) {
    const sched = normalizeScheduleToken(specRef.schedule);
    const candidate = `DN${Math.round(specRef.dn)}-${sched}`;
    if (Object.hasOwn(STANDARD_PIPE_SPECS, candidate)) return STANDARD_PIPE_SPECS[candidate];
    const upper = candidate.toUpperCase();
    for (const [key, spec] of Object.entries(STANDARD_PIPE_SPECS)) {
      if (key.toUpperCase() === upper) return spec;
    }
  }
  return null;
}

/** Return the standard minimum bend centerline radius (mm) for a pipe spec reference, or `null` if unknown/unbound. */
export function resolveBendRadiusFromSpec(specRef?: SweepPipeSpecRef | null): number | null {
  const spec = resolveSweepPipeSpec(specRef);
  return spec ? spec.minBendRadiusMM : null;
}

function normalizeSpecRefStrict(specRef: SweepPipeSpecRef): { readonly ref: SweepPipeSpecRef; readonly spec: PipeSpec } {
  const resolved = resolveSweepPipeSpec(specRef);
  if (!resolved) {
    const known = Object.keys(STANDARD_PIPE_SPECS).join(', ');
    throw refusal(
      'VALUE',
      `Unknown pipe specification (${JSON.stringify(specRef)}). Known STANDARD_PIPE_SPECS: ${known}.`,
      { spec: specRef, knownSpecs: Object.keys(STANDARD_PIPE_SPECS) },
    );
  }
  const dnMatch = /^DN(\d+)-(.+)$/i.exec(resolved.specId);
  const canonical: SweepPipeSpecRef = {
    specId: resolved.specId,
    ...(specRef.dn !== undefined ? { dn: specRef.dn } : dnMatch ? { dn: Number(dnMatch[1]) } : {}),
    ...(specRef.schedule !== undefined
      ? { schedule: normalizeScheduleToken(specRef.schedule) }
      : dnMatch
        ? { schedule: dnMatch[2].toUpperCase() }
        : {}),
  };
  return { ref: canonical, spec: resolved };
}

// ── Node & Step Validation Helpers ──

function getSweepNode(doc: StudioDoc, nodeIndex: number): SweepNode {
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= doc.nodes.length) {
    throw refusal('BAD_REFERENCE', `Sweep node index ${nodeIndex} is out of range (0..${Math.max(0, doc.nodes.length - 1)}).`, { nodeIndex });
  }
  const node = doc.nodes[nodeIndex];
  if (node.kind !== 'sweep') {
    throw refusal('BAD_REFERENCE', `Node ${nodeIndex} is "${node.kind}", expected "sweep".`, { nodeIndex, kind: node.kind });
  }
  return node;
}

function replaceNode(doc: StudioDoc, nodeIndex: number, nextNode: ModelNode): StudioDoc {
  return {
    ...doc,
    nodes: doc.nodes.map((n, idx) => (idx === nodeIndex ? nextNode : n)),
  };
}

/**
 * Synchronize `parentBranch.stepIndex` across child branch `sweep` nodes referencing
 * `parentSweepIndex` whenever `insertStep`, `splitStep`, or `deleteStep` shifts step indices.
 */
function syncChildParentBranchIndices(
  doc: StudioDoc,
  parentSweepIndex: number,
  options: {
    readonly shiftFromStepIndex: number;
    readonly delta: 1 | -1;
    readonly detachStepIndex?: number;
  },
): StudioDoc {
  let changed = false;
  const nextNodes = doc.nodes.map(node => {
    if (node.kind !== 'sweep' || !node.parentBranch) return node;
    if (node.parentBranch.sweepNode !== parentSweepIndex) return node;
    const currentStep = node.parentBranch.stepIndex;
    if (options.detachStepIndex !== undefined && currentStep === options.detachStepIndex) {
      changed = true;
      const { parentBranch, ...rest } = node;
      void parentBranch;
      return rest as SweepNode;
    }
    if (currentStep >= options.shiftFromStepIndex) {
      changed = true;
      return {
        ...node,
        parentBranch: {
          ...node.parentBranch,
          stepIndex: currentStep + options.delta,
        },
      };
    }
    return node;
  });
  return changed ? { ...doc, nodes: nextNodes } : doc;
}

function validatePositiveDim(value: Dim, parameters: Record<string, number>, label: string): number {
  let num: number;
  try {
    num = dimNumber(value, parameters);
  } catch (err) {
    throw refusal('VALUE', `${label}: ${err instanceof Error ? err.message : String(err)}`, { label });
  }
  if (!Number.isFinite(num) || num <= 0) {
    throw refusal('VALUE', `${label} must evaluate to a finite positive distance in mm (got ${num}).`, { label, value: num });
  }
  return num;
}

function validateToward(toward: unknown, label: string): SweepBendToward {
  if (toward === 'x' || toward === '-x' || toward === 'y' || toward === '-y') return toward;
  throw refusal('VALUE', `${label} must be one of "x", "-x", "y", "-y" (got ${String(toward)}).`, { label, toward });
}

function validateFitting(fitting: unknown, label: string): SweepStepFitting | undefined {
  if (fitting === undefined) return undefined;
  if (fitting === 'elbow' || fitting === 'tee' || fitting === 'flange' || fitting === 'none') return fitting;
  throw refusal('VALUE', `${label} must be one of "elbow", "tee", "flange", "none" (got ${String(fitting)}).`, { label, fitting });
}

function buildStraightStep(
  input: AppendStraightInput,
  parameters: Record<string, number>,
  nodeSpec?: SweepPipeSpecRef,
): { readonly step: SweepStraightStep; readonly resolvedSpecId: string | null } {
  validatePositiveDim(input.length, parameters, 'Straight run length');
  const fitting = validateFitting(input.fitting, 'Straight step fitting');
  let specRef: SweepPipeSpecRef | undefined;
  let resolvedSpecId: string | null = null;
  if (input.spec) {
    const norm = normalizeSpecRefStrict(input.spec);
    specRef = norm.ref;
    resolvedSpecId = norm.spec.specId;
  } else if (nodeSpec) {
    const resolved = resolveSweepPipeSpec(nodeSpec);
    resolvedSpecId = resolved?.specId ?? nodeSpec.specId ?? null;
  }
  const step: SweepStraightStep = {
    kind: 'straight',
    length: input.length,
    ...(fitting !== undefined ? { fitting } : {}),
    ...(specRef !== undefined ? { spec: specRef } : {}),
  };
  return { step, resolvedSpecId };
}

function buildBendStep(
  input: AppendBendInput,
  parameters: Record<string, number>,
  nodeSpec?: SweepPipeSpecRef,
): { readonly step: SweepBendStep; readonly resolvedSpecId: string | null } {
  const toward = validateToward(input.toward, 'Bend toward');
  if (typeof input.angle !== 'number' || !Number.isFinite(input.angle) || !(input.angle > 0 && input.angle <= 180)) {
    throw refusal('VALUE', `Bend angle must be in (0, 180] degrees (got ${String(input.angle)}).`, { angle: input.angle });
  }
  const fitting = validateFitting(input.fitting, 'Bend step fitting') ?? 'elbow';

  let stepSpecRef: SweepPipeSpecRef | undefined;
  let effectiveSpec: PipeSpec | null = null;
  if (input.spec) {
    const norm = normalizeSpecRefStrict(input.spec);
    stepSpecRef = norm.ref;
    effectiveSpec = norm.spec;
  } else if (nodeSpec) {
    effectiveSpec = resolveSweepPipeSpec(nodeSpec);
  }

  let radius: Dim;
  let radiusOverride: boolean | undefined;
  if (input.radius !== undefined) {
    const resolvedRadius = validatePositiveDim(input.radius, parameters, 'Bend radius');
    radius = input.radius;
    if (effectiveSpec) {
      radiusOverride = input.radiusOverride !== undefined
        ? input.radiusOverride
        : Math.abs(resolvedRadius - effectiveSpec.minBendRadiusMM) > 1e-9;
    } else if (input.radiusOverride === true) {
      radiusOverride = true;
    }
  } else if (effectiveSpec) {
    radius = effectiveSpec.minBendRadiusMM;
    radiusOverride = false;
  } else {
    throw refusal(
      'VALUE',
      'Bend step requires either an explicit positive `radius` or a bound pipe `spec` (STANDARD_PIPE_SPECS).',
    );
  }

  const step: SweepBendStep = {
    kind: 'bend',
    radius,
    angle: input.angle,
    toward,
    fitting,
    ...(stepSpecRef !== undefined ? { spec: stepSpecRef } : {}),
    ...(radiusOverride === true ? { radiusOverride: true } : {}),
  };
  return { step, resolvedSpecId: effectiveSpec?.specId ?? null };
}

function buildStepFromInput(
  input: SweepChainStepInput,
  parameters: Record<string, number>,
  nodeSpec?: SweepPipeSpecRef,
): { readonly step: SweepPathStep; readonly resolvedSpecId: string | null } {
  if (input.kind === 'straight') return buildStraightStep(input, parameters, nodeSpec);
  if (input.kind === 'bend') return buildBendStep(input, parameters, nodeSpec);
  throw refusal('VALUE', `Sweep step kind must be "straight" or "bend" (got ${String((input as { kind?: unknown }).kind)}).`);
}

// ── Exact 3D Rodrigues Kinematics (1:1 with @barocss/cad sweepBrep) ──

function round6(x: number): number {
  const r = Math.round(x * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function rodrigues(v: Vec3, axis: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return add(add(scale(v, c), scale(cross(axis, v), s)), scale(axis, dot(axis, v) * (1 - c)));
}

function resolveSketchFrameAndProfile(
  doc: StudioDoc,
  sketchIndex: number,
): {
  readonly origin: Vec3;
  readonly xAxis: Vec3;
  readonly yAxis: Vec3;
  readonly normal: Vec3;
  readonly centroid2D: readonly [number, number];
  readonly approxRadiusMM: number;
} {
  const node = doc.nodes[sketchIndex] as SketchNode | undefined;
  let origin: Vec3 = [0, 0, 0];
  let xAxis: Vec3 = [1, 0, 0];
  let normal: Vec3 = [0, 0, 1];

  if (node && node.kind === 'sketch' && node.plane) {
    const p = node.plane;
    origin = [
      dimNumber(p.origin[0], doc.parameters),
      dimNumber(p.origin[1], doc.parameters),
      dimNumber(p.origin[2], doc.parameters),
    ];
    normal = unit([p.normal[0], p.normal[1], p.normal[2]]);
    const rawX: Vec3 = [p.xAxis[0], p.xAxis[1], p.xAxis[2]];
    const projX = sub(rawX, scale(normal, dot(rawX, normal)));
    xAxis = len(projX) > 1e-9
      ? unit(projX)
      : unit(cross(Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], normal));
  }
  const yAxis = unit(cross(normal, xAxis));

  let centroid2D: readonly [number, number] = [0, 0];
  let approxRadiusMM = 10;
  if (node && node.kind === 'sketch') {
    if (node.profile === 'circle') {
      centroid2D = [
        dimNumber(node.center[0], doc.parameters),
        dimNumber(node.center[1], doc.parameters),
      ];
      approxRadiusMM = Math.max(0.5, dimNumber(node.radius, doc.parameters));
    } else if (node.profile === 'rectangle') {
      const x0 = dimNumber(node.min[0], doc.parameters);
      const y0 = dimNumber(node.min[1], doc.parameters);
      const x1 = dimNumber(node.max[0], doc.parameters);
      const y1 = dimNumber(node.max[1], doc.parameters);
      centroid2D = [(x0 + x1) * 0.5, (y0 + y1) * 0.5];
      approxRadiusMM = Math.max(0.5, Math.min(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 0.5);
    } else if (node.profile === 'polygon' && node.points.length > 0) {
      let sx = 0;
      let sy = 0;
      const pts: [number, number][] = [];
      for (const pt of node.points) {
        const px = dimNumber(pt[0], doc.parameters);
        const py = dimNumber(pt[1], doc.parameters);
        sx += px;
        sy += py;
        pts.push([px, py]);
      }
      const cx = sx / pts.length;
      const cy = sy / pts.length;
      centroid2D = [cx, cy];
      const maxD = pts.reduce((m, [px, py]) => Math.max(m, Math.hypot(px - cx, py - cy)), 0);
      if (maxD > 0) approxRadiusMM = maxD;
    } else if (node.profile === 'loop' && node.segments.length > 0) {
      let sx = 0;
      let sy = 0;
      const pts: [number, number][] = [];
      for (const seg of node.segments) {
        const px = dimNumber(seg.start[0], doc.parameters);
        const py = dimNumber(seg.start[1], doc.parameters);
        sx += px;
        sy += py;
        pts.push([px, py]);
      }
      const cx = sx / pts.length;
      const cy = sy / pts.length;
      centroid2D = [cx, cy];
      const maxD = pts.reduce((m, [px, py]) => Math.max(m, Math.hypot(px - cx, py - cy)), 0);
      if (maxD > 0) approxRadiusMM = maxD;
    }
  }

  return { origin, xAxis, yAxis, normal, centroid2D, approxRadiusMM };
}

/**
 * Analytically evaluate the exact 3D centerline frames, step endpoints, and tip position/tangent
 * of a `sweep` node (1:1 with `@barocss/cad`'s `sweepBrep` Rodrigues math).
 */
export function evaluateSweepChainFrames(doc: StudioDoc, nodeIndex: number): SweepChainEvaluation {
  const sweep = getSweepNode(doc, nodeIndex);
  const sk = resolveSketchFrameAndProfile(doc, sweep.sketch);

  const toWorldPoint = (local: Vec3): Vec3 => add(
    add(add(sk.origin, scale(sk.xAxis, local[0])), scale(sk.yAxis, local[1])),
    scale(sk.normal, local[2]),
  );
  const toWorldVec = (local: Vec3): Vec3 => unit(add(
    add(scale(sk.xAxis, local[0]), scale(sk.yAxis, local[1])),
    scale(sk.normal, local[2]),
  ));

  let o: Vec3 = [sk.centroid2D[0], sk.centroid2D[1], 0];
  let x: Vec3 = [1, 0, 0];
  let y: Vec3 = [0, 1, 0];
  let z: Vec3 = [0, 0, 1];

  const steps: SweepChainStepFrame[] = [];
  let totalLen = 0;
  let elbowCount = 0;
  let teeCount = 0;
  let flangeCount = 0;

  for (let k = 0; k < sweep.path.length; k++) {
    const st = sweep.path[k];
    const startOrigin = toWorldPoint(o);
    const startTangent = toWorldVec(z);

    if (st.fitting === 'elbow') elbowCount++;
    else if (st.fitting === 'tee') teeCount++;
    else if (st.fitting === 'flange') flangeCount++;

    const stepSpecId = resolveSweepPipeSpec(st.spec ?? sweep.spec)?.specId ?? st.spec?.specId ?? sweep.spec?.specId;

    if (st.kind === 'straight') {
      const lengthMM = dimNumber(st.length, doc.parameters);
      o = add(o, scale(z, lengthMM));
      totalLen += lengthMM;
      steps.push({
        index: k,
        kind: 'straight',
        startOrigin,
        endOrigin: toWorldPoint(o),
        startTangent,
        endTangent: toWorldVec(z),
        xAxis: toWorldVec(x),
        yAxis: toWorldVec(y),
        arcLengthMM: lengthMM,
        ...(st.fitting !== undefined ? { fitting: st.fitting } : {}),
        ...(stepSpecId ? { specId: stepSpecId } : {}),
        ...(st.branch ? { branch: st.branch } : {}),
      });
    } else {
      const radiusMM = dimNumber(st.radius, doc.parameters);
      const sx = st.toward === 'x' ? 1 : st.toward === '-x' ? -1 : 0;
      const sy = st.toward === 'y' ? 1 : st.toward === '-y' ? -1 : 0;
      const sideDir = sx ? scale(x, sx) : scale(y, sy);
      const rotAxis = unit(cross(z, sideDir));
      const center = add(o, scale(sideDir, radiusMM));
      const rad = (st.angle * Math.PI) / 180;
      o = add(center, rodrigues(sub(o, center), rotAxis, rad));
      x = unit(rodrigues(x, rotAxis, rad));
      y = unit(rodrigues(y, rotAxis, rad));
      z = unit(rodrigues(z, rotAxis, rad));
      const arcLengthMM = radiusMM * rad;
      totalLen += arcLengthMM;
      steps.push({
        index: k,
        kind: 'bend',
        startOrigin,
        endOrigin: toWorldPoint(o),
        startTangent,
        endTangent: toWorldVec(z),
        xAxis: toWorldVec(x),
        yAxis: toWorldVec(y),
        arcLengthMM,
        ...(st.fitting !== undefined ? { fitting: st.fitting } : {}),
        ...(stepSpecId ? { specId: stepSpecId } : {}),
        ...(st.radiusOverride === true ? { radiusOverride: true } : {}),
      });
    }
  }

  return {
    nodeIndex,
    featureId: featureId(doc.nodes, nodeIndex),
    specId: resolveSweepPipeSpec(sweep.spec)?.specId ?? sweep.spec?.specId ?? null,
    stepCount: sweep.path.length,
    steps,
    tipOrigin: toWorldPoint(o),
    tipTangent: toWorldVec(z),
    tipXAxis: toWorldVec(x),
    tipYAxis: toWorldVec(y),
    totalCenterlineLengthMM: round6(totalLen),
    elbowCount,
    teeCount,
    flangeCount,
  };
}

// ── Core Typed Sweep Chain Operations ──

/** Append a straight run step to the end of `sweep.path`. */
export function appendStraight(
  doc: StudioDoc,
  nodeIndex: number,
  input: AppendStraightInput,
): SweepChainOpResult {
  const sweep = getSweepNode(doc, nodeIndex);
  if (sweep.path.length >= MAX_SWEEP_CHAIN_STEPS) {
    throw refusal('LIMIT', `Sweep chain cannot exceed ${MAX_SWEEP_CHAIN_STEPS} steps.`, { maxSteps: MAX_SWEEP_CHAIN_STEPS });
  }
  const { step, resolvedSpecId } = buildStraightStep(input, doc.parameters, sweep.spec);
  const nextPath = [...sweep.path, step];
  const nextDoc = replaceNode(doc, nodeIndex, { ...sweep, path: nextPath });
  return {
    doc: nextDoc,
    nodeIndex,
    stepIndex: nextPath.length - 1,
    stepCount: nextPath.length,
    resolvedSpecId,
  };
}

/**
 * Append a bend/elbow step to the end of `sweep.path`.
 * When `input.radius` is omitted and the step or parent `sweep` node is bound to a `STANDARD_PIPE_SPECS`
 * specification, `radius` is auto-populated from `spec.minBendRadiusMM`.
 */
export function appendBend(
  doc: StudioDoc,
  nodeIndex: number,
  input: AppendBendInput,
): SweepChainOpResult {
  const sweep = getSweepNode(doc, nodeIndex);
  if (sweep.path.length >= MAX_SWEEP_CHAIN_STEPS) {
    throw refusal('LIMIT', `Sweep chain cannot exceed ${MAX_SWEEP_CHAIN_STEPS} steps.`, { maxSteps: MAX_SWEEP_CHAIN_STEPS });
  }
  const { step, resolvedSpecId } = buildBendStep(input, doc.parameters, sweep.spec);
  const nextPath = [...sweep.path, step];
  const nextDoc = replaceNode(doc, nodeIndex, { ...sweep, path: nextPath });
  return {
    doc: nextDoc,
    nodeIndex,
    stepIndex: nextPath.length - 1,
    stepCount: nextPath.length,
    resolvedSpecId,
  };
}

/** Insert a straight or bend step at `index` (`0 <= index <= sweep.path.length`). */
export function insertStep(
  doc: StudioDoc,
  nodeIndex: number,
  index: number,
  stepInput: SweepChainStepInput,
): SweepChainOpResult {
  const sweep = getSweepNode(doc, nodeIndex);
  if (sweep.path.length >= MAX_SWEEP_CHAIN_STEPS) {
    throw refusal('LIMIT', `Sweep chain cannot exceed ${MAX_SWEEP_CHAIN_STEPS} steps.`, { maxSteps: MAX_SWEEP_CHAIN_STEPS });
  }
  if (!Number.isInteger(index) || index < 0 || index > sweep.path.length) {
    throw refusal('VALUE', `insertStep index ${index} must be an integer in [0, ${sweep.path.length}].`, { index, stepCount: sweep.path.length });
  }
  const { step, resolvedSpecId } = buildStepFromInput(stepInput, doc.parameters, sweep.spec);
  const nextPath = [...sweep.path.slice(0, index), step, ...sweep.path.slice(index)];
  let nextDoc = replaceNode(doc, nodeIndex, { ...sweep, path: nextPath });
  nextDoc = syncChildParentBranchIndices(nextDoc, nodeIndex, { shiftFromStepIndex: index, delta: 1 });
  return {
    doc: nextDoc,
    nodeIndex,
    stepIndex: index,
    stepCount: nextPath.length,
    resolvedSpecId,
  };
}

/** Delete a step at `index` (`0 <= index < sweep.path.length`), preserving at least 1 step. */
export function deleteStep(
  doc: StudioDoc,
  nodeIndex: number,
  index: number,
): SweepChainOpResult {
  const sweep = getSweepNode(doc, nodeIndex);
  if (sweep.path.length <= 1) {
    throw refusal('VALUE', 'Cannot delete the only remaining step in sweep.path (at least 1 step is required).', { stepCount: sweep.path.length });
  }
  if (!Number.isInteger(index) || index < 0 || index >= sweep.path.length) {
    throw refusal('VALUE', `deleteStep index ${index} must be an integer in [0, ${sweep.path.length - 1}].`, { index, stepCount: sweep.path.length });
  }
  const nextPath = sweep.path.filter((_, idx) => idx !== index);
  let nextDoc = replaceNode(doc, nodeIndex, { ...sweep, path: nextPath });
  nextDoc = syncChildParentBranchIndices(nextDoc, nodeIndex, {
    shiftFromStepIndex: index + 1,
    delta: -1,
    detachStepIndex: index,
  });
  return {
    doc: nextDoc,
    nodeIndex,
    stepIndex: Math.min(index, nextPath.length - 1),
    stepCount: nextPath.length,
    resolvedSpecId: resolveSweepPipeSpec(sweep.spec)?.specId ?? sweep.spec?.specId ?? null,
  };
}

/**
 * Bind (or update) a `STANDARD_PIPE_SPECS` specification on a `sweep` node and synchronize bend step
 * default radii from `spec.minBendRadiusMM` while preserving any bend with `radiusOverride: true`
 * (unless `options.preserveOverrides === false`).
 */
export function bindSweepSpec(
  doc: StudioDoc,
  nodeIndex: number,
  specRef: SweepPipeSpecRef,
  options: { readonly preserveOverrides?: boolean } = {},
): SweepChainOpResult {
  const sweep = getSweepNode(doc, nodeIndex);
  const { ref: canonicalSpec, spec } = normalizeSpecRefStrict(specRef);
  const preserveOverrides = options.preserveOverrides !== false;

  const nextPath: SweepPathStep[] = sweep.path.map(st => {
    if (st.kind === 'straight') return st;
    if (preserveOverrides && st.radiusOverride === true) {
      return {
        ...st,
        spec: st.spec ?? canonicalSpec,
      };
    }
    return {
      ...st,
      radius: spec.minBendRadiusMM,
      spec: canonicalSpec,
      ...(st.fitting === undefined ? { fitting: 'elbow' as const } : {}),
      ...(st.radiusOverride ? { radiusOverride: false } : {}),
    };
  });

  const nextDoc = replaceNode(doc, nodeIndex, { ...sweep, spec: canonicalSpec, path: nextPath });
  return {
    doc: nextDoc,
    nodeIndex,
    stepIndex: 0,
    stepCount: nextPath.length,
    resolvedSpecId: spec.specId,
  };
}

/**
 * Split a straight step at `stepIndex` to create a tee/wye branch point.
 *
 * - Divides the target straight step into two consecutive straight runs (`len1 + len2 === origLen`).
 * - Records tee/wye `fitting` and `branch` metadata on the split step.
 * - Unless `input.createBranchSweep === false`, spawns an analytically positioned child branch
 *   circular sketch + child `sweep` node anchored at the exact 3D split point and links
 *   `branch.childSweepNode` + child `parentBranch`.
 */
export function splitStep(
  doc: StudioDoc,
  nodeIndex: number,
  stepIndex: number,
  input: SplitStepInput,
): SweepChainSplitResult {
  const sweep = getSweepNode(doc, nodeIndex);
  if (sweep.path.length >= MAX_SWEEP_CHAIN_STEPS) {
    throw refusal('LIMIT', `Sweep chain cannot exceed ${MAX_SWEEP_CHAIN_STEPS} steps.`, { maxSteps: MAX_SWEEP_CHAIN_STEPS });
  }
  if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= sweep.path.length) {
    throw refusal('VALUE', `splitStep stepIndex ${stepIndex} must be in [0, ${sweep.path.length - 1}].`, { stepIndex });
  }
  const target = sweep.path[stepIndex];
  if (target.kind !== 'straight') {
    throw refusal('VALUE', `splitStep can only split a "straight" step (step ${stepIndex} is "${target.kind}").`, { stepIndex, kind: target.kind });
  }
  const toward = validateToward(input.toward, 'Branch toward');
  const angleDeg = input.angleDeg ?? 90;
  if (!Number.isFinite(angleDeg) || !(angleDeg > 0 && angleDeg < 180)) {
    throw refusal('VALUE', `Branch angleDeg must be in (0, 180) degrees (got ${String(angleDeg)}).`, { angleDeg });
  }
  const branchFitting: 'tee' | 'wye' = input.fitting === 'wye' ? 'wye' : 'tee';

  const totalLen = validatePositiveDim(target.length, doc.parameters, `path[${stepIndex}].length`);
  let len1: number;
  let ratio: number;
  if (input.atDistance !== undefined) {
    if (!Number.isFinite(input.atDistance) || !(input.atDistance > 0 && input.atDistance < totalLen)) {
      throw refusal(
        'VALUE',
        `splitStep atDistance (${String(input.atDistance)}) must be strictly inside (0, ${totalLen}).`,
        { atDistance: input.atDistance, stepLength: totalLen },
      );
    }
    len1 = input.atDistance;
    ratio = len1 / totalLen;
  } else {
    ratio = input.atRatio ?? 0.5;
    if (!Number.isFinite(ratio) || !(ratio > 0 && ratio < 1)) {
      throw refusal('VALUE', `splitStep atRatio (${String(ratio)}) must be strictly inside (0, 1).`, { atRatio: ratio });
    }
    len1 = totalLen * ratio;
  }
  const len2 = totalLen - len1;

  // Evaluate exact 3D split frame BEFORE mutating the path.
  const evalBefore = evaluateSweepChainFrames(doc, nodeIndex);
  const stepFrame = evalBefore.steps[stepIndex];
  const splitPointWorld = add(stepFrame.startOrigin, scale(stepFrame.startTangent, len1));

  const sideDir =
    toward === 'x' ? stepFrame.xAxis
      : toward === '-x' ? scale(stepFrame.xAxis, -1)
        : toward === 'y' ? stepFrame.yAxis
          : scale(stepFrame.yAxis, -1);
  const rad = (angleDeg * Math.PI) / 180;
  const branchDirectionWorld = unit(add(
    scale(stepFrame.startTangent, Math.cos(rad)),
    scale(sideDir, Math.sin(rad)),
  ));

  let branchSpecRef: SweepPipeSpecRef | undefined;
  let resolvedBranchSpec: PipeSpec | null = null;
  if (input.spec) {
    const norm = normalizeSpecRefStrict(input.spec);
    branchSpecRef = norm.ref;
    resolvedBranchSpec = norm.spec;
  } else if (target.spec ?? sweep.spec) {
    const inherited = target.spec ?? sweep.spec;
    resolvedBranchSpec = resolveSweepPipeSpec(inherited);
    branchSpecRef = inherited;
  }

  const branchId = input.branchId?.trim() || `branch_${stepIndex}_${toward.replace('-', 'neg_')}`;
  const stubLengthDim: Dim = input.stubLength ?? 40;
  validatePositiveDim(stubLengthDim, doc.parameters, 'Branch stubLength');

  // Shift existing child branch back-references (>= stepIndex, including any branch moving onto secondRun)
  // BEFORE appending the newly created child branch sweep node at `stepIndex`.
  let nextDoc = syncChildParentBranchIndices(doc, nodeIndex, { shiftFromStepIndex: stepIndex, delta: 1 });
  let childSketchNodeIndex: number | null = null;
  let childSweepNodeIndex: number | null = null;

  if (input.createBranchSweep !== false) {
    const parentSketchInfo = resolveSketchFrameAndProfile(doc, sweep.sketch);
    const branchRadius = input.branchRadius !== undefined
      ? input.branchRadius
      : parentSketchInfo.approxRadiusMM;
    if (!Number.isFinite(branchRadius) || branchRadius <= 0) {
      throw refusal('VALUE', `Branch profile radius must be a positive finite number (got ${String(branchRadius)}).`);
    }

    // Build orthonormal branch sketch plane with normal = branchDirectionWorld.
    const refAxis = Math.abs(dot(branchDirectionWorld, stepFrame.startTangent)) < 0.95
      ? stepFrame.startTangent
      : Math.abs(branchDirectionWorld[2]) < 0.95
        ? ([0, 0, 1] as Vec3)
        : ([1, 0, 0] as Vec3);
    const planeX = unit(sub(refAxis, scale(branchDirectionWorld, dot(refAxis, branchDirectionWorld))));
    const branchPlane: DocPlane = {
      origin: [round6(splitPointWorld[0]), round6(splitPointWorld[1]), round6(splitPointWorld[2])],
      normal: [round6(branchDirectionWorld[0]), round6(branchDirectionWorld[1]), round6(branchDirectionWorld[2])],
      xAxis: [round6(planeX[0]), round6(planeX[1]), round6(planeX[2])],
    };

    const branchSketchNode: ModelNode = {
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: branchRadius,
      plane: branchPlane,
    };
    nextDoc = withNode(nextDoc, branchSketchNode);
    childSketchNodeIndex = nextDoc.nodes.length - 1;

    const childSteps: SweepPathStep[] = [
      {
        kind: 'straight',
        length: stubLengthDim,
        fitting: 'none',
        ...(branchSpecRef ? { spec: branchSpecRef } : {}),
      },
    ];
    if (input.branchPath && input.branchPath.length > 0) {
      for (const extra of input.branchPath) {
        if (childSteps.length >= MAX_SWEEP_CHAIN_STEPS) {
          throw refusal('LIMIT', `Branch sweep chain cannot exceed ${MAX_SWEEP_CHAIN_STEPS} steps.`);
        }
        childSteps.push(buildStepFromInput(extra, doc.parameters, branchSpecRef).step);
      }
    }

    const childSweepNode: ModelNode = {
      kind: 'sweep',
      sketch: childSketchNodeIndex,
      path: childSteps,
      ...(branchSpecRef ? { spec: branchSpecRef } : {}),
      parentBranch: {
        sweepNode: nodeIndex,
        stepIndex,
        branchId,
      },
    };
    nextDoc = withNode(nextDoc, childSweepNode);
    childSweepNodeIndex = nextDoc.nodes.length - 1;
  }

  const branchMeta: SweepBranchMeta = {
    branchId,
    atRatio: round6(ratio),
    toward,
    angleDeg,
    fitting: branchFitting,
    ...(branchSpecRef ? { spec: branchSpecRef } : {}),
    ...(childSweepNodeIndex !== null ? { childSweepNode: childSweepNodeIndex } : {}),
    stubLength: stubLengthDim,
  };

  const firstRun: SweepStraightStep = {
    kind: 'straight',
    length: round6(len1),
    fitting: 'tee',
    ...(target.spec ? { spec: target.spec } : {}),
    branch: branchMeta,
  };
  const secondRun: SweepStraightStep = {
    kind: 'straight',
    length: round6(len2),
    ...(target.fitting !== undefined ? { fitting: target.fitting } : {}),
    ...(target.spec ? { spec: target.spec } : {}),
    ...(target.branch ? { branch: target.branch } : {}),
  };

  const latestSweep = getSweepNode(nextDoc, nodeIndex);
  const nextPath = [
    ...latestSweep.path.slice(0, stepIndex),
    firstRun,
    secondRun,
    ...latestSweep.path.slice(stepIndex + 1),
  ];
  nextDoc = replaceNode(nextDoc, nodeIndex, { ...latestSweep, path: nextPath });

  return {
    doc: nextDoc,
    nodeIndex,
    stepIndex,
    stepCount: nextPath.length,
    resolvedSpecId: resolvedBranchSpec?.specId ?? resolveSweepPipeSpec(latestSweep.spec)?.specId ?? null,
    branchId,
    splitPointWorld,
    branchDirectionWorld,
    childSketchNodeIndex,
    childSweepNodeIndex,
  };
}

// ── Typed Agent Action Surface (matching #3594 vefbAgentActions.ts) ──

function totalSolidVolume(bodies: readonly BodyResult[]): number | null {
  if (bodies.length === 0) return null;
  let sum = 0;
  let seen = false;
  for (const b of bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume)) {
      sum += b.volume;
      seen = true;
    }
  }
  return seen ? round6(sum) : null;
}

function buildSweepDiff(
  beforeDoc: StudioDoc,
  afterDoc: StudioDoc,
  nodeIndex: number,
  volBefore: number | null,
  volAfter: number | null,
): SweepChainActionDiff {
  const addedNodes: SweepChainActionDiffNode[] = [];
  for (let i = beforeDoc.nodes.length; i < afterDoc.nodes.length; i++) {
    addedNodes.push({
      index: i,
      id: featureId(afterDoc.nodes, i),
      kind: afterDoc.nodes[i].kind,
    });
  }
  const modifiedNodes: SweepChainActionDiffNode[] = [];
  if (nodeIndex >= 0 && nodeIndex < beforeDoc.nodes.length && nodeIndex < afterDoc.nodes.length) {
    const prev = beforeDoc.nodes[nodeIndex];
    const next = afterDoc.nodes[nodeIndex];
    if (JSON.stringify(prev) !== JSON.stringify(next)) {
      modifiedNodes.push({
        index: nodeIndex,
        id: featureId(afterDoc.nodes, nodeIndex),
        kind: next.kind,
        parameter: 'path',
        beforeValue: prev.kind === 'sweep' ? prev.path.length : undefined,
        afterValue: next.kind === 'sweep' ? next.path.length : undefined,
      });
    }
  }
  return {
    revisionBefore: revisionOf(beforeDoc),
    revisionAfter: revisionOf(afterDoc),
    nodeCountBefore: beforeDoc.nodes.length,
    nodeCountAfter: afterDoc.nodes.length,
    historyDelta: afterDoc.nodes.length - beforeDoc.nodes.length,
    addedNodes,
    modifiedNodes,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volAfter,
    volumeDeltaMm3: volBefore !== null && volAfter !== null ? round6(volAfter - volBefore) : null,
  };
}

function failSweepAction(
  doc: StudioDoc,
  input: SweepChainActionInput,
  refusalObj: SweepChainActionRefusal,
  stepCountBefore: number | null,
  volBefore: number | null,
  bodyCount: number,
): SweepChainActionReceipt {
  return {
    ok: false,
    action: 'sweep_chain',
    op: input.op,
    dryRun: input.dryRun === true,
    nodeIndex: input.nodeIndex,
    featureId: input.nodeIndex >= 0 && input.nodeIndex < doc.nodes.length ? featureId(doc.nodes, input.nodeIndex) : null,
    stepCountBefore,
    stepCountAfter: stepCountBefore,
    historyDelta: 0,
    addedNodeIndices: EMPTY_INDICES,
    addedFeatureIds: EMPTY_IDS,
    childSweepNodeIndex: null,
    branchId: null,
    bodyCount,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volBefore,
    volumeDeltaMm3: 0,
    chain: null,
    diff: null,
    warnings: EMPTY_WARNINGS,
    refusal: refusalObj,
    doc,
  };
}

function errorToRefusal(err: unknown): SweepChainActionRefusal {
  if (isRefusal(err)) {
    return { code: err.code, message: err.message };
  }
  return {
    code: 'SWEEP_CHAIN_FAILED',
    message: err instanceof Error ? err.message : String(err),
  };
}

/**
 * Typed agent action for `sweep.path` chain mutations (`append_straight`, `append_bend`,
 * `insert_step`, `delete_step`, `split_step`, `bind_spec`), supporting `dryRun: true` and
 * returning a structured receipt with exact kinematics and volume/history diffs (#3678, #3594).
 */
export function executeSweepChainAction(
  doc: StudioDoc,
  input: SweepChainActionInput,
): SweepChainActionReceipt {
  const dryRun = input.dryRun === true;
  const baseEv = evaluateDoc(doc, 0, 8, false);
  const baseBodies = baseEv.ok ? baseEv.bodies : [];
  const volBefore = totalSolidVolume(baseBodies);
  const existingNode = input.nodeIndex >= 0 && input.nodeIndex < doc.nodes.length ? doc.nodes[input.nodeIndex] : null;
  const stepCountBefore = existingNode && existingNode.kind === 'sweep' ? existingNode.path.length : null;

  let nextDoc: StudioDoc;
  let childSweepNodeIndex: number | null = null;
  let branchId: string | null = null;

  try {
    switch (input.op) {
      case 'append_straight': {
        if (input.length === undefined) {
          throw refusal('VALUE', 'sweep_chain append_straight requires `length`.');
        }
        nextDoc = appendStraight(doc, input.nodeIndex, {
          length: input.length,
          ...(input.fitting !== undefined && input.fitting !== 'wye' ? { fitting: input.fitting } : {}),
          ...(input.spec !== undefined ? { spec: input.spec } : {}),
        }).doc;
        break;
      }
      case 'append_bend': {
        if (input.angle === undefined || input.toward === undefined) {
          throw refusal('VALUE', 'sweep_chain append_bend requires `angle` and `toward`.');
        }
        nextDoc = appendBend(doc, input.nodeIndex, {
          ...(input.radius !== undefined ? { radius: input.radius } : {}),
          angle: input.angle,
          toward: input.toward,
          ...(input.fitting !== undefined && input.fitting !== 'wye' ? { fitting: input.fitting } : {}),
          ...(input.spec !== undefined ? { spec: input.spec } : {}),
          ...(input.radiusOverride !== undefined ? { radiusOverride: input.radiusOverride } : {}),
        }).doc;
        break;
      }
      case 'insert_step': {
        if (input.stepIndex === undefined || !input.step) {
          throw refusal('VALUE', 'sweep_chain insert_step requires `stepIndex` and `step`.');
        }
        nextDoc = insertStep(doc, input.nodeIndex, input.stepIndex, input.step).doc;
        break;
      }
      case 'delete_step': {
        if (input.stepIndex === undefined) {
          throw refusal('VALUE', 'sweep_chain delete_step requires `stepIndex`.');
        }
        nextDoc = deleteStep(doc, input.nodeIndex, input.stepIndex).doc;
        break;
      }
      case 'split_step': {
        if (input.stepIndex === undefined || input.toward === undefined) {
          throw refusal('VALUE', 'sweep_chain split_step requires `stepIndex` and `toward`.');
        }
        const splitRes = splitStep(doc, input.nodeIndex, input.stepIndex, {
          ...(input.atRatio !== undefined ? { atRatio: input.atRatio } : {}),
          ...(input.atDistance !== undefined ? { atDistance: input.atDistance } : {}),
          toward: input.toward,
          ...(input.angle !== undefined ? { angleDeg: input.angle } : {}),
          ...(input.branchId !== undefined ? { branchId: input.branchId } : {}),
          ...(input.fitting === 'tee' || input.fitting === 'wye' ? { fitting: input.fitting } : {}),
          ...(input.spec !== undefined ? { spec: input.spec } : {}),
          ...(input.stubLength !== undefined ? { stubLength: input.stubLength } : {}),
          ...(input.branchRadius !== undefined ? { branchRadius: input.branchRadius } : {}),
          ...(input.branchPath !== undefined ? { branchPath: input.branchPath } : {}),
          ...(input.createBranchSweep !== undefined ? { createBranchSweep: input.createBranchSweep } : {}),
        });
        nextDoc = splitRes.doc;
        childSweepNodeIndex = splitRes.childSweepNodeIndex;
        branchId = splitRes.branchId;
        break;
      }
      case 'bind_spec': {
        if (!input.spec) {
          throw refusal('VALUE', 'sweep_chain bind_spec requires `spec`.');
        }
        nextDoc = bindSweepSpec(doc, input.nodeIndex, input.spec, {
          ...(input.preserveOverrides !== undefined ? { preserveOverrides: input.preserveOverrides } : {}),
        }).doc;
        break;
      }
      default:
        throw refusal('VALUE', `Unsupported sweep_chain op "${String(input.op)}".`);
    }
  } catch (err) {
    return failSweepAction(doc, input, errorToRefusal(err), stepCountBefore, volBefore, baseBodies.length);
  }

  const nextEv = evaluateDoc(nextDoc, 0, 8, false);
  if (!nextEv.ok) {
    return failSweepAction(
      doc,
      input,
      {
        code: nextEv.error.code || 'SWEEP_EVAL_FAILED',
        message: nextEv.error.detail || nextEv.error.title || 'Sweep chain evaluation failed.',
      },
      stepCountBefore,
      volBefore,
      baseBodies.length,
    );
  }

  const chain = evaluateSweepChainFrames(nextDoc, input.nodeIndex);
  const volAfter = totalSolidVolume(nextEv.bodies);
  const diff = buildSweepDiff(doc, nextDoc, input.nodeIndex, volBefore, volAfter);
  const addedNodeIndices = diff.addedNodes.map(n => n.index);
  const addedFeatureIds = diff.addedNodes.map(n => n.id);

  return {
    ok: true,
    action: 'sweep_chain',
    op: input.op,
    dryRun,
    nodeIndex: input.nodeIndex,
    featureId: chain.featureId,
    stepCountBefore,
    stepCountAfter: chain.stepCount,
    historyDelta: diff.historyDelta,
    addedNodeIndices,
    addedFeatureIds,
    childSweepNodeIndex,
    branchId,
    bodyCount: nextEv.bodies.length,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volAfter,
    volumeDeltaMm3: diff.volumeDeltaMm3,
    chain,
    diff,
    warnings: EMPTY_WARNINGS,
    refusal: null,
    doc: dryRun ? doc : nextDoc,
  };
}
