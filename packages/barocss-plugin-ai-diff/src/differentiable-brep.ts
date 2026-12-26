/**
 * #3505 — Differentiable B-Rep & Analytic Parametric Geometry Jacobians (∂Face/∂p, ∂Volume/∂p).
 *
 * Provides forward-mode dual-number automatic differentiation through core sketch constraints
 * and B-Rep features (Extrude, Revolve, Fillet, Shell, Hole), propagating exact first-order
 * sensitivities (∂point/∂p, ∂normal/∂p, ∂volume/∂p, ∂surfaceArea/∂p, ∂CoM/∂p, ∂clearance/∂p)
 * and a gradient-guided parametric CAD optimizer (`optimizeParametricCadWithGradients`).
 */
import { BarocssError } from '@barocss/cad/spi';

// ─── Public Types ────────────────────────────────────────────────────────────

export interface DualScalar {
  readonly value: number;
  readonly grad: Readonly<Record<string, number>>;
}

export interface DualVec3 {
  readonly x: DualScalar;
  readonly y: DualScalar;
  readonly z: DualScalar;
}

export type DifferentiableExpr =
  | number
  | string
  | { readonly op: 'add' | 'sub' | 'mul' | 'div' | 'pow' | 'min' | 'max'; readonly left: DifferentiableExpr; readonly right: DifferentiableExpr }
  | { readonly op: 'neg' | 'sqrt' | 'sin' | 'cos' | 'abs'; readonly arg: DifferentiableExpr };

export interface DifferentiableParameterSpec {
  readonly name: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly unit?: 'mm' | 'deg' | 'ratio';
}

export type DifferentiableSketchConstraint =
  | { readonly kind: 'equal'; readonly target: string; readonly source: string }
  | { readonly kind: 'ratio'; readonly target: string; readonly source: string; readonly factor: number; readonly offset?: number }
  | { readonly kind: 'expression'; readonly target: string; readonly expr: DifferentiableExpr };

export type DifferentiableExtrudeProfile =
  | { readonly kind: 'rectangle'; readonly width: DifferentiableExpr; readonly depth: DifferentiableExpr }
  | { readonly kind: 'circle'; readonly radius: DifferentiableExpr }
  | { readonly kind: 'polygon'; readonly vertices: readonly (readonly [DifferentiableExpr, DifferentiableExpr])[] };

export interface DifferentiableExtrudeFeature {
  readonly kind: 'extrude';
  readonly id: string;
  readonly profile: DifferentiableExtrudeProfile;
  readonly height: DifferentiableExpr;
  readonly draftAngleDeg?: DifferentiableExpr;
  readonly origin?: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
  readonly operation?: 'add' | 'cut';
}

export type DifferentiableRevolveProfile =
  | { readonly kind: 'rectangle'; readonly innerRadius: DifferentiableExpr; readonly outerRadius: DifferentiableExpr; readonly height: DifferentiableExpr }
  | { readonly kind: 'trapezoid'; readonly bottomRadius: DifferentiableExpr; readonly topRadius: DifferentiableExpr; readonly height: DifferentiableExpr }
  | { readonly kind: 'torus'; readonly majorRadius: DifferentiableExpr; readonly minorRadius: DifferentiableExpr };

export interface DifferentiableRevolveFeature {
  readonly kind: 'revolve';
  readonly id: string;
  readonly profile: DifferentiableRevolveProfile;
  readonly angleDeg?: DifferentiableExpr;
  readonly origin?: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
  readonly operation?: 'add' | 'cut';
}

export interface DifferentiableFilletFeature {
  readonly kind: 'fillet';
  readonly id: string;
  readonly radius: DifferentiableExpr;
  readonly edgeLength: DifferentiableExpr;
  readonly edgeCount?: number;
  readonly convexity?: 'convex' | 'concave';
  readonly anchorPoint?: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
}

export interface DifferentiableShellFeature {
  readonly kind: 'shell';
  readonly id: string;
  readonly wallThickness: DifferentiableExpr;
  readonly outerWidth?: DifferentiableExpr;
  readonly outerDepth?: DifferentiableExpr;
  readonly outerHeight?: DifferentiableExpr;
  readonly openTopFace?: boolean;
  readonly origin?: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
}

export interface DifferentiableHoleFeature {
  readonly kind: 'hole';
  readonly id: string;
  readonly diameter: DifferentiableExpr;
  readonly depth: DifferentiableExpr;
  readonly center: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
  readonly axis?: readonly [number, number, number];
  readonly counterbore?: {
    readonly diameter: DifferentiableExpr;
    readonly depth: DifferentiableExpr;
  };
}

export type DifferentiableBrepFeature =
  | DifferentiableExtrudeFeature
  | DifferentiableRevolveFeature
  | DifferentiableFilletFeature
  | DifferentiableShellFeature
  | DifferentiableHoleFeature;

export type DifferentiableClearanceProbe =
  | {
      readonly id: string;
      readonly kind: 'face-to-plane';
      readonly faceId: string;
      readonly planePoint: readonly [number, number, number];
      readonly planeNormal: readonly [number, number, number];
    }
  | {
      readonly id: string;
      readonly kind: 'face-to-point';
      readonly faceId: string;
      readonly targetPoint: readonly [number, number, number];
    }
  | {
      readonly id: string;
      readonly kind: 'hole-to-edge';
      readonly holeFeatureId: string;
      readonly edgeCoord: DifferentiableExpr;
      readonly axis: 'x' | 'y';
    };

export interface DifferentiableCadModel {
  readonly parameters: readonly DifferentiableParameterSpec[];
  readonly constraints?: readonly DifferentiableSketchConstraint[];
  readonly features: readonly DifferentiableBrepFeature[];
  readonly clearanceProbes?: readonly DifferentiableClearanceProbe[];
  readonly densityKgPerM3?: number;
}

export interface DifferentiableFaceSample {
  readonly faceId: string;
  readonly featureId: string;
  readonly featureKind: DifferentiableBrepFeature['kind'];
  readonly pointMM: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly dPointDp: Readonly<Record<string, readonly [number, number, number]>>;
  readonly dNormalDp: Readonly<Record<string, readonly [number, number, number]>>;
}

export interface DifferentiableClearanceResult {
  readonly probeId: string;
  readonly clearanceMM: number;
  readonly dClearanceDp: Readonly<Record<string, number>>;
}

export interface DifferentiableFeatureContribution {
  readonly featureId: string;
  readonly kind: DifferentiableBrepFeature['kind'];
  readonly signedVolumeMM3: number;
  readonly dVolumeDp: Readonly<Record<string, number>>;
  readonly surfaceAreaDeltaMM2: number;
}

export interface DifferentiableBrepEvaluation {
  readonly parameterNames: readonly string[];
  readonly parameters: Readonly<Record<string, number>>;
  readonly volumeMM3: number;
  readonly dVolumeDp: Readonly<Record<string, number>>;
  readonly massKg: number;
  readonly dMassDp: Readonly<Record<string, number>>;
  readonly surfaceAreaMM2: number;
  readonly dSurfaceAreaDp: Readonly<Record<string, number>>;
  readonly centerOfMassMM: readonly [number, number, number];
  readonly dCenterOfMassDp: Readonly<Record<string, readonly [number, number, number]>>;
  readonly faces: readonly DifferentiableFaceSample[];
  readonly clearances: readonly DifferentiableClearanceResult[];
  readonly featureBreakdown: readonly DifferentiableFeatureContribution[];
}

export interface DifferentiableOptimizationObjective {
  readonly targetVolumeMM3?: number;
  readonly targetMassKg?: number;
  readonly minimizeVolumeWeight?: number;
  readonly targetCenterOfMassMM?: {
    readonly x?: number;
    readonly y?: number;
    readonly z?: number;
    readonly weight?: number;
  };
  readonly minClearanceMM?: number;
  readonly probeMinClearances?: Readonly<Record<string, number>>;
  readonly clearancePenaltyWeight?: number;
  readonly customLoss?: (evalResult: DifferentiableBrepEvaluation) => {
    readonly loss: number;
    readonly dLossDp: Readonly<Record<string, number>>;
  };
}

export interface DifferentiableOptimizationOptions {
  readonly maxIterations?: number;
  readonly tolerance?: number;
  readonly activeParameters?: readonly string[];
}

export interface DifferentiableOptimizationStep {
  readonly iteration: number;
  readonly loss: number;
  readonly gradNorm: number;
  readonly params: Readonly<Record<string, number>>;
}

export interface DifferentiableOptimizationResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly initialLoss: number;
  readonly finalLoss: number;
  readonly optimalParams: Readonly<Record<string, number>>;
  readonly evaluation: DifferentiableBrepEvaluation;
  readonly history: readonly DifferentiableOptimizationStep[];
}

// ─── Internal Dual-Number Engine (Vectorized Float64Array) ───────────────────

interface InternalDual {
  readonly v: number;
  readonly g: Float64Array;
}

interface InternalDualVec3 {
  readonly x: InternalDual;
  readonly y: InternalDual;
  readonly z: InternalDual;
}

interface InternalFaceDual {
  readonly faceId: string;
  readonly featureId: string;
  readonly featureKind: DifferentiableBrepFeature['kind'];
  readonly point: InternalDualVec3;
  readonly normal: InternalDualVec3;
}

interface InternalHoleRecord {
  readonly featureId: string;
  readonly center: InternalDualVec3;
  readonly radius: InternalDual;
}

interface InternalBoxEnvelope {
  readonly width: InternalDual;
  readonly depth: InternalDual;
  readonly height: InternalDual;
  readonly origin: InternalDualVec3;
}

function diffBrepFail(message: string): never {
  throw new BarocssError('INVALID_INPUT', `[INVALID_INPUT] ${message}`);
}

function diffBrepConst(v: number, n: number): InternalDual {
  return { v, g: new Float64Array(n) };
}

function diffBrepVar(v: number, idx: number, n: number): InternalDual {
  const g = new Float64Array(n);
  g[idx] = 1;
  return { v, g };
}

function diffBrepAdd(a: InternalDual, b: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = a.g[i] + b.g[i];
  return { v: a.v + b.v, g };
}

function diffBrepSub(a: InternalDual, b: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = a.g[i] - b.g[i];
  return { v: a.v - b.v, g };
}

function diffBrepNeg(a: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = -a.g[i];
  return { v: -a.v, g };
}

function diffBrepScale(a: InternalDual, s: number): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = a.g[i] * s;
  return { v: a.v * s, g };
}

function diffBrepMul(a: InternalDual, b: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = a.g[i] * b.v + a.v * b.g[i];
  return { v: a.v * b.v, g };
}

function diffBrepDiv(a: InternalDual, b: InternalDual): InternalDual {
  if (Math.abs(b.v) < 1e-15) {
    diffBrepFail('Division by zero in differentiable geometry expression');
  }
  const n = a.g.length;
  const g = new Float64Array(n);
  const invB2 = 1 / (b.v * b.v);
  for (let i = 0; i < n; i++) g[i] = (a.g[i] * b.v - a.v * b.g[i]) * invB2;
  return { v: a.v / b.v, g };
}

function diffBrepSqrt(a: InternalDual): InternalDual {
  if (a.v < 0) {
    diffBrepFail('Square root of negative value in differentiable expression');
  }
  const n = a.g.length;
  const g = new Float64Array(n);
  const s = Math.sqrt(a.v);
  if (s > 1e-15) {
    const inv2s = 0.5 / s;
    for (let i = 0; i < n; i++) g[i] = a.g[i] * inv2s;
  }
  return { v: s, g };
}

function diffBrepSin(a: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  const c = Math.cos(a.v);
  for (let i = 0; i < n; i++) g[i] = a.g[i] * c;
  return { v: Math.sin(a.v), g };
}

function diffBrepCos(a: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  const negS = -Math.sin(a.v);
  for (let i = 0; i < n; i++) g[i] = a.g[i] * negS;
  return { v: Math.cos(a.v), g };
}

function diffBrepAbs(a: InternalDual): InternalDual {
  if (a.v >= 0) return a;
  return diffBrepNeg(a);
}

function diffBrepPow(a: InternalDual, b: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  const v = Math.pow(a.v, b.v);
  // When b.v === 0, a^0 = 1 identically wrt a -> dA = 0 (avoids 0 * Math.pow(0, -1) = 0 * Infinity = NaN) (#3812).
  const dA = b.v === 0 ? 0 : b.v * Math.pow(a.v, b.v - 1);
  const dB = a.v > 0 ? v * Math.log(a.v) : 0;
  for (let i = 0; i < n; i++) {
    const termA = a.g[i] !== 0 ? dA * a.g[i] : 0;
    const termB = b.g[i] !== 0 ? dB * b.g[i] : 0;
    g[i] = termA + termB;
  }
  return { v, g };
}

function diffBrepMin(a: InternalDual, b: InternalDual): InternalDual {
  return a.v <= b.v ? a : b;
}

function diffBrepMax(a: InternalDual, b: InternalDual): InternalDual {
  return a.v >= b.v ? a : b;
}

function diffBrepVec3(x: InternalDual, y: InternalDual, z: InternalDual): InternalDualVec3 {
  return { x, y, z };
}

function diffBrepVec3Const(x: number, y: number, z: number, n: number): InternalDualVec3 {
  return {
    x: diffBrepConst(x, n),
    y: diffBrepConst(y, n),
    z: diffBrepConst(z, n),
  };
}

function diffBrepVec3Add(a: InternalDualVec3, b: InternalDualVec3): InternalDualVec3 {
  return {
    x: diffBrepAdd(a.x, b.x),
    y: diffBrepAdd(a.y, b.y),
    z: diffBrepAdd(a.z, b.z),
  };
}

function diffBrepVec3Sub(a: InternalDualVec3, b: InternalDualVec3): InternalDualVec3 {
  return {
    x: diffBrepSub(a.x, b.x),
    y: diffBrepSub(a.y, b.y),
    z: diffBrepSub(a.z, b.z),
  };
}

function diffBrepVec3Dot(a: InternalDualVec3, b: InternalDualVec3): InternalDual {
  return diffBrepAdd(diffBrepAdd(diffBrepMul(a.x, b.x), diffBrepMul(a.y, b.y)), diffBrepMul(a.z, b.z));
}

function diffBrepVec3Length(a: InternalDualVec3): InternalDual {
  const sumSq = diffBrepAdd(
    diffBrepAdd(diffBrepMul(a.x, a.x), diffBrepMul(a.y, a.y)),
    diffBrepMul(a.z, a.z),
  );
  return diffBrepSqrt(sumSq);
}

function diffBrepVec3Normalize(a: InternalDualVec3): InternalDualVec3 {
  const len = diffBrepVec3Length(a);
  if (len.v < 1e-15) {
    diffBrepFail('Cannot normalize zero-length vector in differentiable geometry');
  }
  return {
    x: diffBrepDiv(a.x, len),
    y: diffBrepDiv(a.y, len),
    z: diffBrepDiv(a.z, len),
  };
}

function diffBrepDualToGradMap(d: InternalDual, names: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < names.length; i++) {
    out[names[i]] = d.g[i];
  }
  return out;
}

function diffBrepVec3ToGradMap(v: InternalDualVec3, names: readonly string[]): Record<string, readonly [number, number, number]> {
  const out: Record<string, readonly [number, number, number]> = {};
  for (let i = 0; i < names.length; i++) {
    out[names[i]] = [v.x.g[i], v.y.g[i], v.z.g[i]];
  }
  return out;
}

// ─── Public Dual-Number Arithmetic Helpers ───────────────────────────────────

export function createDualScalar(value: number, grad: Readonly<Record<string, number>> = {}): DualScalar {
  if (!Number.isFinite(value)) {
    diffBrepFail('DualScalar value must be finite');
  }
  return { value, grad: { ...grad } };
}

function diffBrepCollectKeys(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): string[] {
  const keys = Object.keys(a);
  const seen = new Set<string>(keys);
  const bKeys = Object.keys(b);
  for (let i = 0; i < bKeys.length; i++) {
    if (!seen.has(bKeys[i])) {
      seen.add(bKeys[i]);
      keys.push(bKeys[i]);
    }
  }
  return keys;
}

export function dualAdd(a: DualScalar, b: DualScalar): DualScalar {
  const keys = diffBrepCollectKeys(a.grad, b.grad);
  const grad: Record<string, number> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    grad[k] = (a.grad[k] ?? 0) + (b.grad[k] ?? 0);
  }
  return { value: a.value + b.value, grad };
}

export function dualSub(a: DualScalar, b: DualScalar): DualScalar {
  const keys = diffBrepCollectKeys(a.grad, b.grad);
  const grad: Record<string, number> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    grad[k] = (a.grad[k] ?? 0) - (b.grad[k] ?? 0);
  }
  return { value: a.value - b.value, grad };
}

export function dualMul(a: DualScalar, b: DualScalar): DualScalar {
  const keys = diffBrepCollectKeys(a.grad, b.grad);
  const grad: Record<string, number> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    grad[k] = (a.grad[k] ?? 0) * b.value + a.value * (b.grad[k] ?? 0);
  }
  return { value: a.value * b.value, grad };
}

export function dualDiv(a: DualScalar, b: DualScalar): DualScalar {
  if (Math.abs(b.value) < 1e-15) {
    diffBrepFail('Division by zero in dualDiv');
  }
  const keys = diffBrepCollectKeys(a.grad, b.grad);
  const grad: Record<string, number> = {};
  const invB2 = 1 / (b.value * b.value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    grad[k] = ((a.grad[k] ?? 0) * b.value - a.value * (b.grad[k] ?? 0)) * invB2;
  }
  return { value: a.value / b.value, grad };
}

export function dualSqrt(a: DualScalar): DualScalar {
  if (a.value < 0) {
    diffBrepFail('Negative argument to dualSqrt');
  }
  const s = Math.sqrt(a.value);
  const inv2s = s > 1e-15 ? 0.5 / s : 0;
  const grad: Record<string, number> = {};
  const keys = Object.keys(a.grad);
  for (let i = 0; i < keys.length; i++) {
    grad[keys[i]] = a.grad[keys[i]] * inv2s;
  }
  return { value: s, grad };
}

export function dualSin(a: DualScalar): DualScalar {
  const c = Math.cos(a.value);
  const grad: Record<string, number> = {};
  const keys = Object.keys(a.grad);
  for (let i = 0; i < keys.length; i++) {
    grad[keys[i]] = a.grad[keys[i]] * c;
  }
  return { value: Math.sin(a.value), grad };
}

export function dualCos(a: DualScalar): DualScalar {
  const negS = -Math.sin(a.value);
  const grad: Record<string, number> = {};
  const keys = Object.keys(a.grad);
  for (let i = 0; i < keys.length; i++) {
    grad[keys[i]] = a.grad[keys[i]] * negS;
  }
  return { value: Math.cos(a.value), grad };
}

// ─── Expression & Origin Evaluators ──────────────────────────────────────────

function diffBrepEvalExpr(
  expr: DifferentiableExpr,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): InternalDual {
  if (typeof expr === 'number') {
    if (!Number.isFinite(expr)) diffBrepFail('Non-finite numeric literal in expression');
    return diffBrepConst(expr, n);
  }
  if (typeof expr === 'string') {
    const found = env.get(expr);
    if (!found) diffBrepFail(`Unknown parameter '${expr}' in differentiable expression`);
    return found;
  }
  if ('arg' in expr) {
    if (expr.op === 'neg') return diffBrepNeg(diffBrepEvalExpr(expr.arg, env, n));
    if (expr.op === 'sqrt') return diffBrepSqrt(diffBrepEvalExpr(expr.arg, env, n));
    if (expr.op === 'sin') return diffBrepSin(diffBrepEvalExpr(expr.arg, env, n));
    if (expr.op === 'cos') return diffBrepCos(diffBrepEvalExpr(expr.arg, env, n));
    return diffBrepAbs(diffBrepEvalExpr(expr.arg, env, n));
  }
  const left = diffBrepEvalExpr(expr.left, env, n);
  const right = diffBrepEvalExpr(expr.right, env, n);
  if (expr.op === 'add') return diffBrepAdd(left, right);
  if (expr.op === 'sub') return diffBrepSub(left, right);
  if (expr.op === 'mul') return diffBrepMul(left, right);
  if (expr.op === 'div') return diffBrepDiv(left, right);
  if (expr.op === 'pow') return diffBrepPow(left, right);
  if (expr.op === 'min') return diffBrepMin(left, right);
  return diffBrepMax(left, right);
}

function diffBrepEvalOrigin(
  origin: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr] | undefined,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): InternalDualVec3 {
  if (!origin) return diffBrepVec3Const(0, 0, 0, n);
  return diffBrepVec3(
    diffBrepEvalExpr(origin[0], env, n),
    diffBrepEvalExpr(origin[1], env, n),
    diffBrepEvalExpr(origin[2], env, n),
  );
}

// ─── Feature Evaluators (Exact Analytic Dual-Number Propagation) ─────────────

interface FeatureEvalOutput {
  readonly signedVolume: InternalDual;
  readonly firstMoment: InternalDualVec3;
  readonly surfaceAreaDelta: InternalDual;
  readonly faces: readonly InternalFaceDual[];
  readonly envelope?: InternalBoxEnvelope;
  readonly holeRecord?: InternalHoleRecord;
}

function diffBrepEvalExtrude(
  feat: DifferentiableExtrudeFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): FeatureEvalOutput {
  const height = diffBrepEvalExpr(feat.height, env, n);
  if (height.v <= 0) diffBrepFail(`Extrude '${feat.id}' height must be positive`);
  const origin = diffBrepEvalOrigin(feat.origin, env, n);
  const sign = feat.operation === 'cut' ? -1 : 1;
  const half = diffBrepConst(0.5, n);
  const zero = diffBrepConst(0, n);
  const one = diffBrepConst(1, n);
  const negOne = diffBrepConst(-1, n);

  const draftDeg = feat.draftAngleDeg !== undefined
    ? diffBrepEvalExpr(feat.draftAngleDeg, env, n)
    : zero;
  const draftRad = diffBrepScale(draftDeg, Math.PI / 180);
  const sinD = diffBrepSin(draftRad);
  const cosD = diffBrepCos(draftRad);
  const tanD = diffBrepDiv(sinD, cosD);
  const taper = diffBrepMul(height, tanD);

  const faces: InternalFaceDual[] = [];
  let vol: InternalDual;
  let area: InternalDual;
  let com: InternalDualVec3;
  let envelope: InternalBoxEnvelope | undefined;

  if (feat.profile.kind === 'rectangle') {
    const w0 = diffBrepEvalExpr(feat.profile.width, env, n);
    const d0 = diffBrepEvalExpr(feat.profile.depth, env, n);
    if (w0.v <= 0 || d0.v <= 0) diffBrepFail(`Extrude '${feat.id}' width/depth must be positive`);
    const twoTaper = diffBrepScale(taper, 2);
    const w1 = diffBrepSub(w0, twoTaper);
    const d1 = diffBrepSub(d0, twoTaper);
    if (w1.v <= 0 || d1.v <= 0) diffBrepFail(`Extrude '${feat.id}' draft angle collapses top face`);

    // Exact rectangular frustum volume: V = (H / 6) * (2*w0*d0 + w0*d1 + w1*d0 + 2*w1*d1)
    const a0 = diffBrepMul(w0, d0);
    const a1 = diffBrepMul(w1, d1);
    const crossTerms = diffBrepAdd(diffBrepMul(w0, d1), diffBrepMul(w1, d0));
    vol = diffBrepMul(
      diffBrepScale(height, 1 / 6),
      diffBrepAdd(diffBrepAdd(diffBrepScale(a0, 2), crossTerms), diffBrepScale(a1, 2)),
    );

    // Exact frustum centroid z-coordinate relative to origin.z:
    // z_c = (H / (12 * V/H)) * ... = (H^2 / (12 * V)) * (w0*d0 + w0*d1 + w1*d0 + 3*w1*d1)
    const zNumer = diffBrepMul(
      diffBrepMul(height, height),
      diffBrepAdd(diffBrepAdd(a0, crossTerms), diffBrepScale(a1, 3)),
    );
    const zLocal = diffBrepDiv(zNumer, diffBrepScale(vol, 12));
    const cx = diffBrepAdd(origin.x, diffBrepMul(w0, half));
    const cy = diffBrepAdd(origin.y, diffBrepMul(d0, half));
    const cz = diffBrepAdd(origin.z, zLocal);
    com = diffBrepVec3(cx, cy, cz);

    const slant = diffBrepDiv(height, cosD);
    const sideArea = diffBrepMul(
      slant,
      diffBrepAdd(diffBrepAdd(w0, w1), diffBrepAdd(d0, d1)),
    );
    area = diffBrepAdd(diffBrepAdd(a0, a1), sideArea);

    const zMid = diffBrepAdd(origin.z, diffBrepMul(height, half));
    const xPosSide = diffBrepAdd(origin.x, diffBrepSub(w0, diffBrepMul(taper, half)));
    const yPosSide = diffBrepAdd(origin.y, diffBrepSub(d0, diffBrepMul(taper, half)));

    faces.push(
      {
        faceId: `${feat.id}:top`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(cx, cy, diffBrepAdd(origin.z, height)),
        normal: diffBrepVec3(zero, zero, one),
      },
      {
        faceId: `${feat.id}:bottom`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(cx, cy, origin.z),
        normal: diffBrepVec3(zero, zero, negOne),
      },
      {
        faceId: `${feat.id}:side_x_pos`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(xPosSide, cy, zMid),
        normal: diffBrepVec3Normalize(diffBrepVec3(cosD, zero, sinD)),
      },
      {
        faceId: `${feat.id}:side_y_pos`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(cx, yPosSide, zMid),
        normal: diffBrepVec3Normalize(diffBrepVec3(zero, cosD, sinD)),
      },
    );

    envelope = { width: w0, depth: d0, height, origin };
  } else if (feat.profile.kind === 'circle') {
    const r0 = diffBrepEvalExpr(feat.profile.radius, env, n);
    if (r0.v <= 0) diffBrepFail(`Extrude '${feat.id}' radius must be positive`);
    const r1 = diffBrepSub(r0, taper);
    if (r1.v <= 0) diffBrepFail(`Extrude '${feat.id}' draft collapses circular top`);

    // Exact conical frustum volume: V = (π * H / 3) * (r0^2 + r0*r1 + r1^2)
    const r0Sq = diffBrepMul(r0, r0);
    const r1Sq = diffBrepMul(r1, r1);
    const r0r1 = diffBrepMul(r0, r1);
    const rPoly = diffBrepAdd(diffBrepAdd(r0Sq, r0r1), r1Sq);
    vol = diffBrepScale(diffBrepMul(height, rPoly), Math.PI / 3);

    // Exact frustum z centroid: z_c = (H / 4) * (r0^2 + 2*r0*r1 + 3*r1^2) / (r0^2 + r0*r1 + r1^2)
    const zTopPoly = diffBrepAdd(diffBrepAdd(r0Sq, diffBrepScale(r0r1, 2)), diffBrepScale(r1Sq, 3));
    const zLocal = diffBrepDiv(diffBrepScale(diffBrepMul(height, zTopPoly), 0.25), rPoly);
    com = diffBrepVec3(origin.x, origin.y, diffBrepAdd(origin.z, zLocal));

    const slant = diffBrepDiv(height, cosD);
    const sideArea = diffBrepScale(diffBrepMul(diffBrepAdd(r0, r1), slant), Math.PI);
    area = diffBrepAdd(diffBrepScale(diffBrepAdd(r0Sq, r1Sq), Math.PI), sideArea);

    const rMid = diffBrepScale(diffBrepAdd(r0, r1), 0.5);
    faces.push(
      {
        faceId: `${feat.id}:top`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(origin.x, origin.y, diffBrepAdd(origin.z, height)),
        normal: diffBrepVec3(zero, zero, one),
      },
      {
        faceId: `${feat.id}:wall`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(diffBrepAdd(origin.x, rMid), origin.y, diffBrepAdd(origin.z, diffBrepMul(height, half))),
        normal: diffBrepVec3Normalize(diffBrepVec3(cosD, zero, sinD)),
      },
    );
  } else {
    // General 2D polygon extrusion with exact miter-offset draft prismatoid volume,
    // exact 3D centroid (analytical z + exact 2-pt Gauss-Legendre xy for degree-3 cross-section moment),
    // and exact lateral slanted surface area in dual numbers (#3812).
    const verts = feat.profile.vertices;
    const m = verts.length;
    if (m < 3) diffBrepFail(`Extrude '${feat.id}' polygon requires at least 3 vertices`);
    const px: InternalDual[] = [];
    const py: InternalDual[] = [];
    for (let i = 0; i < m; i++) {
      px.push(diffBrepEvalExpr(verts[i][0], env, n));
      py.push(diffBrepEvalExpr(verts[i][1], env, n));
    }
    let twiceArea0 = zero;
    let perim0 = zero;
    const edgeDx0: InternalDual[] = [];
    const edgeDy0: InternalDual[] = [];
    const edgeLen0: InternalDual[] = [];
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const cross = diffBrepSub(diffBrepMul(px[i], py[j]), diffBrepMul(px[j], py[i]));
      twiceArea0 = diffBrepAdd(twiceArea0, cross);
      const dx = diffBrepSub(px[j], px[i]);
      const dy = diffBrepSub(py[j], py[i]);
      const eLen = diffBrepSqrt(diffBrepAdd(diffBrepMul(dx, dx), diffBrepMul(dy, dy)));
      if (eLen.v < 1e-12) diffBrepFail(`Extrude '${feat.id}' polygon has degenerate zero-length edge`);
      edgeDx0.push(dx);
      edgeDy0.push(dy);
      edgeLen0.push(eLen);
      perim0 = diffBrepAdd(perim0, eLen);
    }
    if (Math.abs(twiceArea0.v) < 1e-12) diffBrepFail(`Extrude '${feat.id}' polygon has zero area`);
    const orient = twiceArea0.v >= 0 ? 1 : -1;
    const polyArea0 = diffBrepScale(twiceArea0, 0.5 * orient);

    // Exact inward unit normals per edge: n_i = orient * (-dy / L, dx / L)
    const nxIn: InternalDual[] = [];
    const nyIn: InternalDual[] = [];
    for (let i = 0; i < m; i++) {
      nxIn.push(diffBrepScale(diffBrepDiv(edgeDy0[i], edgeLen0[i]), -orient));
      nyIn.push(diffBrepScale(diffBrepDiv(edgeDx0[i], edgeLen0[i]), orient));
    }

    // Exact miter vertex offsets at top (s = 1): delta_i = taper * (n_{i-1} + n_i) / (1 + n_{i-1} · n_i)
    const dVx: InternalDual[] = [];
    const dVy: InternalDual[] = [];
    const px1: InternalDual[] = [];
    const py1: InternalDual[] = [];
    for (let i = 0; i < m; i++) {
      const prev = (i - 1 + m) % m;
      const dotN = diffBrepAdd(diffBrepMul(nxIn[prev], nxIn[i]), diffBrepMul(nyIn[prev], nyIn[i]));
      const denom = diffBrepAdd(one, dotN);
      if (denom.v < 1e-9) {
        diffBrepFail(`Extrude '${feat.id}' polygon contains 180-degree spike incompatible with draft offset`);
      }
      const scaleMiter = diffBrepDiv(taper, denom);
      const dvx = diffBrepMul(scaleMiter, diffBrepAdd(nxIn[prev], nxIn[i]));
      const dvy = diffBrepMul(scaleMiter, diffBrepAdd(nyIn[prev], nyIn[i]));
      dVx.push(dvx);
      dVy.push(dvy);
      px1.push(diffBrepAdd(px[i], dvx));
      py1.push(diffBrepAdd(py[i], dvy));
    }

    // Verify top polygon has not collapsed and compute top perimeter + exact quadratic cross-section area polynomial:
    // 2 * A(s) = orient * (c0 + c1*s + c2*s^2)
    let c0 = zero;
    let c1 = zero;
    let c2 = zero;
    let perim1 = zero;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const dx1 = diffBrepSub(px1[j], px1[i]);
      const dy1 = diffBrepSub(py1[j], py1[i]);
      const dotDir = dx1.v * edgeDx0[i].v + dy1.v * edgeDy0[i].v;
      if (dotDir <= 0) {
        diffBrepFail(`Extrude '${feat.id}' draft angle collapses polygon top face`);
      }
      perim1 = diffBrepAdd(perim1, diffBrepSqrt(diffBrepAdd(diffBrepMul(dx1, dx1), diffBrepMul(dy1, dy1))));

      c0 = diffBrepAdd(c0, diffBrepSub(diffBrepMul(px[i], py[j]), diffBrepMul(px[j], py[i])));
      const t1 = diffBrepSub(
        diffBrepAdd(diffBrepMul(px[i], dVy[j]), diffBrepMul(dVx[i], py[j])),
        diffBrepAdd(diffBrepMul(px[j], dVy[i]), diffBrepMul(dVx[j], py[i])),
      );
      c1 = diffBrepAdd(c1, t1);
      c2 = diffBrepAdd(c2, diffBrepSub(diffBrepMul(dVx[i], dVy[j]), diffBrepMul(dVx[j], dVy[i])));
    }
    const twiceArea1 = diffBrepAdd(diffBrepAdd(c0, c1), c2);
    if (twiceArea1.v * orient <= 1e-12) {
      diffBrepFail(`Extrude '${feat.id}' draft angle collapses polygon top face`);
    }
    const polyArea1 = diffBrepScale(twiceArea1, 0.5 * orient);

    // Exact integral V = H * integral_0^1 A(s) ds = (H / 2) * orient * (c0 + c1/2 + c2/3)
    const intTwiceA = diffBrepAdd(diffBrepAdd(c0, diffBrepScale(c1, 0.5)), diffBrepScale(c2, 1 / 3));
    vol = diffBrepMul(height, diffBrepScale(intTwiceA, 0.5 * orient));

    // Exact z-centroid: zLocal = H * (c0/2 + c1/3 + c2/4) / (c0 + c1/2 + c2/3)
    const intSTwiceA = diffBrepAdd(
      diffBrepAdd(diffBrepScale(c0, 0.5), diffBrepScale(c1, 1 / 3)),
      diffBrepScale(c2, 0.25),
    );
    const zLocal = diffBrepMul(height, diffBrepDiv(intSTwiceA, intTwiceA));

    // Exact x/y-centroid via 2-point Gauss-Legendre quadrature (exact for degree-3 cross-section first moments!)
    const gOffset = 1 / (2 * Math.sqrt(3));
    const gaussS = [0.5 - gOffset, 0.5 + gOffset];
    let int6Mx = zero;
    let int6My = zero;
    for (const sVal of gaussS) {
      let mxS = zero;
      let myS = zero;
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        const xi = diffBrepAdd(px[i], diffBrepScale(dVx[i], sVal));
        const yi = diffBrepAdd(py[i], diffBrepScale(dVy[i], sVal));
        const xj = diffBrepAdd(px[j], diffBrepScale(dVx[j], sVal));
        const yj = diffBrepAdd(py[j], diffBrepScale(dVy[j], sVal));
        const cross = diffBrepSub(diffBrepMul(xi, yj), diffBrepMul(xj, yi));
        mxS = diffBrepAdd(mxS, diffBrepMul(diffBrepAdd(xi, xj), cross));
        myS = diffBrepAdd(myS, diffBrepMul(diffBrepAdd(yi, yj), cross));
      }
      int6Mx = diffBrepAdd(int6Mx, diffBrepScale(mxS, 0.5));
      int6My = diffBrepAdd(int6My, diffBrepScale(myS, 0.5));
    }
    const cxLocal = diffBrepDiv(int6Mx, diffBrepScale(intTwiceA, 3));
    const cyLocal = diffBrepDiv(int6My, diffBrepScale(intTwiceA, 3));

    const slant = diffBrepDiv(height, cosD);
    const sideArea = diffBrepMul(diffBrepScale(diffBrepAdd(perim0, perim1), 0.5), slant);
    area = diffBrepAdd(diffBrepAdd(polyArea0, polyArea1), sideArea);
    com = diffBrepVec3(
      diffBrepAdd(origin.x, cxLocal),
      diffBrepAdd(origin.y, cyLocal),
      diffBrepAdd(origin.z, zLocal),
    );

    // Top-face centroid at s = 1
    let cx1Sum = zero;
    let cy1Sum = zero;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const cross1 = diffBrepSub(diffBrepMul(px1[i], py1[j]), diffBrepMul(px1[j], py1[i]));
      cx1Sum = diffBrepAdd(cx1Sum, diffBrepMul(diffBrepAdd(px1[i], px1[j]), cross1));
      cy1Sum = diffBrepAdd(cy1Sum, diffBrepMul(diffBrepAdd(py1[i], py1[j]), cross1));
    }
    const cxTop = diffBrepDiv(cx1Sum, diffBrepScale(twiceArea1, 3));
    const cyTop = diffBrepDiv(cy1Sum, diffBrepScale(twiceArea1, 3));
    faces.push({
      faceId: `${feat.id}:top`,
      featureId: feat.id,
      featureKind: 'extrude',
      point: diffBrepVec3(diffBrepAdd(origin.x, cxTop), diffBrepAdd(origin.y, cyTop), diffBrepAdd(origin.z, height)),
      normal: diffBrepVec3(zero, zero, one),
    });
  }

  const signedVol = sign > 0 ? vol : diffBrepNeg(vol);
  const firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, com.x),
    diffBrepMul(signedVol, com.y),
    diffBrepMul(signedVol, com.z),
  );
  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: sign > 0 ? area : diffBrepNeg(area),
    faces,
    envelope,
  };
}

function diffBrepEvalRevolve(
  feat: DifferentiableRevolveFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): FeatureEvalOutput {
  const angleDeg = feat.angleDeg !== undefined
    ? diffBrepEvalExpr(feat.angleDeg, env, n)
    : diffBrepConst(360, n);
  if (angleDeg.v <= 0 || angleDeg.v > 360 + 1e-9) {
    diffBrepFail(`Revolve '${feat.id}' angleDeg must be in (0, 360]`);
  }
  const theta = diffBrepScale(angleDeg, Math.PI / 180);
  const origin = diffBrepEvalOrigin(feat.origin, env, n);
  const sign = feat.operation === 'cut' ? -1 : 1;
  const zero = diffBrepConst(0, n);
  const one = diffBrepConst(1, n);
  const faces: InternalFaceDual[] = [];

  // Partial-revolution centroid radial factor: k_r = sin(θ/2) / (θ/2) along mid-angle θ/2
  const halfTheta = diffBrepScale(theta, 0.5);
  const isFullRev = Math.abs(angleDeg.v - 360) < 1e-9;
  const radialFactor = isFullRev ? zero : diffBrepDiv(diffBrepSin(halfTheta), halfTheta);
  const midCos = diffBrepCos(halfTheta);
  const midSin = diffBrepSin(halfTheta);

  let vol: InternalDual;
  let area: InternalDual;
  let rCentroid: InternalDual;
  let zCentroid: InternalDual;

  if (feat.profile.kind === 'rectangle') {
    const rIn = diffBrepEvalExpr(feat.profile.innerRadius, env, n);
    const rOut = diffBrepEvalExpr(feat.profile.outerRadius, env, n);
    const h = diffBrepEvalExpr(feat.profile.height, env, n);
    if (rIn.v < 0 || rOut.v <= rIn.v || h.v <= 0) {
      diffBrepFail(`Revolve '${feat.id}' requires 0 <= innerRadius < outerRadius and height > 0`);
    }
    const rOut2 = diffBrepMul(rOut, rOut);
    const rIn2 = diffBrepMul(rIn, rIn);
    const diffR2 = diffBrepSub(rOut2, rIn2);
    // V = (θ/2) * (rOut^2 - rIn^2) * h
    vol = diffBrepMul(diffBrepMul(halfTheta, diffR2), h);
    // Exact annular sector radial centroid: (2/3) * (rOut^3 - rIn^3) / (rOut^2 - rIn^2) * sin(θ/2)/(θ/2)
    const rOut3 = diffBrepMul(rOut2, rOut);
    const rIn3 = diffBrepMul(rIn2, rIn);
    const rAvg2D = diffBrepScale(diffBrepDiv(diffBrepSub(rOut3, rIn3), diffR2), 2 / 3);
    rCentroid = diffBrepMul(rAvg2D, radialFactor);
    zCentroid = diffBrepScale(h, 0.5);

    const capsArea = diffBrepMul(theta, diffR2);
    const wallArea = diffBrepMul(diffBrepMul(theta, diffBrepAdd(rOut, rIn)), h);
    area = diffBrepAdd(capsArea, wallArea);

    faces.push(
      {
        faceId: `${feat.id}:outer_wall`,
        featureId: feat.id,
        featureKind: 'revolve',
        point: diffBrepVec3(diffBrepAdd(origin.x, rOut), origin.y, diffBrepAdd(origin.z, zCentroid)),
        normal: diffBrepVec3(one, zero, zero),
      },
      {
        faceId: `${feat.id}:top_cap`,
        featureId: feat.id,
        featureKind: 'revolve',
        point: diffBrepVec3(
          diffBrepAdd(origin.x, diffBrepScale(diffBrepAdd(rIn, rOut), 0.5)),
          origin.y,
          diffBrepAdd(origin.z, h),
        ),
        normal: diffBrepVec3(zero, zero, one),
      },
    );
  } else if (feat.profile.kind === 'trapezoid') {
    const r0 = diffBrepEvalExpr(feat.profile.bottomRadius, env, n);
    const r1 = diffBrepEvalExpr(feat.profile.topRadius, env, n);
    const h = diffBrepEvalExpr(feat.profile.height, env, n);
    if (r0.v < 0 || r1.v < 0 || (r0.v === 0 && r1.v === 0) || h.v <= 0) {
      diffBrepFail(`Revolve '${feat.id}' trapezoid radii/height must be positive`);
    }
    const r0Sq = diffBrepMul(r0, r0);
    const r1Sq = diffBrepMul(r1, r1);
    const r0r1 = diffBrepMul(r0, r1);
    const rPoly = diffBrepAdd(diffBrepAdd(r0Sq, r0r1), r1Sq);
    vol = diffBrepScale(diffBrepMul(diffBrepMul(theta, h), rPoly), 1 / 6);
    const zTopPoly = diffBrepAdd(diffBrepAdd(r0Sq, diffBrepScale(r0r1, 2)), diffBrepScale(r1Sq, 3));
    zCentroid = diffBrepDiv(diffBrepScale(diffBrepMul(h, zTopPoly), 0.25), rPoly);
    // Exact revolved frustum sector radial centroid:
    // r_c = 0.5 * (r0^3 + r0^2*r1 + r0*r1^2 + r1^3) / (r0^2 + r0*r1 + r1^2) * radialFactor
    //     = 0.5 * (r0 + r1) * (r0^2 + r1^2) / (r0^2 + r0*r1 + r1^2) * radialFactor (#3812)
    const rCubeSum = diffBrepMul(diffBrepAdd(r0, r1), diffBrepAdd(r0Sq, r1Sq));
    rCentroid = diffBrepMul(diffBrepScale(diffBrepDiv(rCubeSum, rPoly), 0.5), radialFactor);

    const dr = diffBrepSub(r0, r1);
    const slant = diffBrepSqrt(diffBrepAdd(diffBrepMul(dr, dr), diffBrepMul(h, h)));
    area = diffBrepAdd(
      diffBrepScale(diffBrepMul(theta, diffBrepAdd(r0Sq, r1Sq)), 0.5),
      diffBrepScale(diffBrepMul(diffBrepMul(theta, diffBrepAdd(r0, r1)), slant), 0.5),
    );
    faces.push({
      faceId: `${feat.id}:conical_wall`,
      featureId: feat.id,
      featureKind: 'revolve',
      point: diffBrepVec3(
        diffBrepAdd(origin.x, diffBrepScale(diffBrepAdd(r0, r1), 0.5)),
        origin.y,
        diffBrepAdd(origin.z, diffBrepScale(h, 0.5)),
      ),
      normal: diffBrepVec3Normalize(diffBrepVec3(h, zero, dr)),
    });
  } else {
    const R = diffBrepEvalExpr(feat.profile.majorRadius, env, n);
    const r = diffBrepEvalExpr(feat.profile.minorRadius, env, n);
    if (r.v <= 0 || R.v <= r.v) {
      diffBrepFail(`Revolve '${feat.id}' torus requires majorRadius > minorRadius > 0`);
    }
    // Exact torus volume: V = θ * π * r^2 * R
    const r2 = diffBrepMul(r, r);
    vol = diffBrepScale(diffBrepMul(diffBrepMul(theta, r2), R), Math.PI);
    area = diffBrepScale(diffBrepMul(diffBrepMul(theta, R), r), 2 * Math.PI);
    rCentroid = diffBrepMul(R, radialFactor);
    zCentroid = zero;
    faces.push({
      faceId: `${feat.id}:torus_outer`,
      featureId: feat.id,
      featureKind: 'revolve',
      point: diffBrepVec3(diffBrepAdd(origin.x, diffBrepAdd(R, r)), origin.y, origin.z),
      normal: diffBrepVec3(one, zero, zero),
    });
  }

  const com = diffBrepVec3(
    diffBrepAdd(origin.x, diffBrepMul(rCentroid, midCos)),
    diffBrepAdd(origin.y, diffBrepMul(rCentroid, midSin)),
    diffBrepAdd(origin.z, zCentroid),
  );
  const signedVol = sign > 0 ? vol : diffBrepNeg(vol);
  const firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, com.x),
    diffBrepMul(signedVol, com.y),
    diffBrepMul(signedVol, com.z),
  );
  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: sign > 0 ? area : diffBrepNeg(area),
    faces,
  };
}

function diffBrepEvalFillet(
  feat: DifferentiableFilletFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): FeatureEvalOutput {
  const r = diffBrepEvalExpr(feat.radius, env, n);
  const len = diffBrepEvalExpr(feat.edgeLength, env, n);
  if (r.v <= 0 || len.v <= 0) {
    diffBrepFail(`Fillet '${feat.id}' radius and edgeLength must be positive`);
  }
  const count = feat.edgeCount ?? 1;
  if (!Number.isInteger(count) || count < 1) {
    diffBrepFail(`Fillet '${feat.id}' edgeCount must be a positive integer`);
  }
  const isConcave = feat.convexity === 'concave';
  const sign = isConcave ? 1 : -1;
  const anchor = diffBrepEvalOrigin(feat.anchorPoint, env, n);

  // Exact 90° constant-radius blend volume delta: (1 - π/4) * R^2 * L * count
  const kVol = (1 - Math.PI / 4) * count * sign;
  const r2 = diffBrepMul(r, r);
  const signedVol = diffBrepScale(diffBrepMul(r2, len), kVol);

  // Exact surface area delta: (π/2 - 2) * R * L * count
  const kArea = (Math.PI / 2 - 2) * count;
  const areaDelta = diffBrepScale(diffBrepMul(r, len), kArea);

  // Mid-blend point shifts inward along 45° diagonal by (1 - 1/√2) * R
  const shiftFactor = (1 - Math.SQRT1_2) * (isConcave ? -1 : 1);
  const shift = diffBrepScale(r, shiftFactor);
  const blendPoint = diffBrepVec3(
    diffBrepSub(anchor.x, shift),
    anchor.y,
    diffBrepSub(anchor.z, shift),
  );
  const diagN = diffBrepConst(Math.SQRT1_2, n);
  const zero = diffBrepConst(0, n);

  const firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, blendPoint.x),
    diffBrepMul(signedVol, blendPoint.y),
    diffBrepMul(signedVol, blendPoint.z),
  );

  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: areaDelta,
    faces: [
      {
        faceId: `${feat.id}:blend`,
        featureId: feat.id,
        featureKind: 'fillet',
        point: blendPoint,
        normal: diffBrepVec3(diagN, zero, diagN),
      },
    ],
  };
}

function diffBrepEvalShell(
  feat: DifferentiableShellFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
  lastEnvelope: InternalBoxEnvelope | undefined,
): FeatureEvalOutput {
  const t = diffBrepEvalExpr(feat.wallThickness, env, n);
  if (t.v <= 0) diffBrepFail(`Shell '${feat.id}' wallThickness must be positive`);

  const w = feat.outerWidth !== undefined
    ? diffBrepEvalExpr(feat.outerWidth, env, n)
    : lastEnvelope?.width;
  const d = feat.outerDepth !== undefined
    ? diffBrepEvalExpr(feat.outerDepth, env, n)
    : lastEnvelope?.depth;
  const h = feat.outerHeight !== undefined
    ? diffBrepEvalExpr(feat.outerHeight, env, n)
    : lastEnvelope?.height;
  if (!w || !d || !h) {
    diffBrepFail(`Shell '${feat.id}' requires outerWidth/outerDepth/outerHeight or a preceding rectangular extrude`);
  }
  if (w.v <= 0 || d.v <= 0 || h.v <= 0) {
    diffBrepFail(`Shell '${feat.id}' outerWidth, outerDepth, and outerHeight must be positive`);
  }
  const origin = feat.origin !== undefined
    ? diffBrepEvalOrigin(feat.origin, env, n)
    : (lastEnvelope ? lastEnvelope.origin : diffBrepVec3Const(0, 0, 0, n));

  const openTop = feat.openTopFace !== false;
  const twoT = diffBrepScale(t, 2);
  const iw = diffBrepSub(w, twoT);
  const id = diffBrepSub(d, twoT);
  const ih = openTop ? diffBrepSub(h, t) : diffBrepSub(h, twoT);
  if (iw.v <= 0 || id.v <= 0 || ih.v <= 0) {
    diffBrepFail(`Shell '${feat.id}' wallThickness exceeds outer solid dimensions`);
  }

  const cavityVol = diffBrepMul(diffBrepMul(iw, id), ih);
  const half = diffBrepConst(0.5, n);
  const cx = diffBrepAdd(origin.x, diffBrepMul(w, half));
  const cy = diffBrepAdd(origin.y, diffBrepMul(d, half));
  const cz = diffBrepAdd(diffBrepAdd(origin.z, t), diffBrepMul(ih, half));

  // Inner cavity surface area added (for openTop, removed top opening iw*id cancels inner floor iw*id)
  const innerFloorArea = diffBrepMul(iw, id);
  const innerWallsArea = diffBrepScale(diffBrepMul(diffBrepAdd(iw, id), ih), 2);
  const innerAreaDelta = openTop
    ? innerWallsArea
    : diffBrepAdd(diffBrepScale(innerFloorArea, 2), innerWallsArea);

  const zero = diffBrepConst(0, n);
  const one = diffBrepConst(1, n);
  const negOne = diffBrepConst(-1, n);

  const innerFaces: InternalFaceDual[] = [
    {
      faceId: `${feat.id}:inner_floor`,
      featureId: feat.id,
      featureKind: 'shell',
      point: diffBrepVec3(cx, cy, diffBrepAdd(origin.z, t)),
      normal: diffBrepVec3(zero, zero, one),
    },
    {
      faceId: `${feat.id}:inner_wall_x_pos`,
      featureId: feat.id,
      featureKind: 'shell',
      point: diffBrepVec3(diffBrepSub(diffBrepAdd(origin.x, w), t), cy, cz),
      normal: diffBrepVec3(negOne, zero, zero),
    },
  ];

  // Standalone shell without a preceding rectangular extrude (#5161):
  // emit the outer rectangular box minus the inner cavity, preserving exact dual-number AD derivatives.
  if (lastEnvelope === undefined) {
    const outerVol = diffBrepMul(diffBrepMul(w, d), h);
    const outerZMid = diffBrepAdd(origin.z, diffBrepMul(h, half));
    const netVol = diffBrepSub(outerVol, cavityVol);
    const firstMoment = diffBrepVec3(
      diffBrepSub(diffBrepMul(outerVol, cx), diffBrepMul(cavityVol, cx)),
      diffBrepSub(diffBrepMul(outerVol, cy), diffBrepMul(cavityVol, cy)),
      diffBrepSub(diffBrepMul(outerVol, outerZMid), diffBrepMul(cavityVol, cz)),
    );
    const outerArea = diffBrepScale(
      diffBrepAdd(diffBrepAdd(diffBrepMul(w, d), diffBrepMul(w, h)), diffBrepMul(d, h)),
      2,
    );
    const totalArea = diffBrepAdd(outerArea, innerAreaDelta);
    const outerFaces: InternalFaceDual[] = [
      {
        faceId: `${feat.id}:outer_top`,
        featureId: feat.id,
        featureKind: 'shell',
        point: diffBrepVec3(cx, cy, diffBrepAdd(origin.z, h)),
        normal: diffBrepVec3(zero, zero, one),
      },
      {
        faceId: `${feat.id}:outer_side_x_pos`,
        featureId: feat.id,
        featureKind: 'shell',
        point: diffBrepVec3(diffBrepAdd(origin.x, w), cy, outerZMid),
        normal: diffBrepVec3(one, zero, zero),
      },
      {
        faceId: `${feat.id}:outer_side_y_pos`,
        featureId: feat.id,
        featureKind: 'shell',
        point: diffBrepVec3(cx, diffBrepAdd(origin.y, d), outerZMid),
        normal: diffBrepVec3(zero, one, zero),
      },
    ];
    return {
      signedVolume: netVol,
      firstMoment,
      surfaceAreaDelta: totalArea,
      faces: [...outerFaces, ...innerFaces],
      envelope: { width: w, depth: d, height: h, origin },
    };
  }

  const signedVol = diffBrepNeg(cavityVol);
  const firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, cx),
    diffBrepMul(signedVol, cy),
    diffBrepMul(signedVol, cz),
  );

  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: innerAreaDelta,
    faces: innerFaces,
  };
}

function diffBrepEvalHole(
  feat: DifferentiableHoleFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): FeatureEvalOutput {
  const dia = diffBrepEvalExpr(feat.diameter, env, n);
  const depth = diffBrepEvalExpr(feat.depth, env, n);
  if (dia.v <= 0 || depth.v <= 0) {
    diffBrepFail(`Hole '${feat.id}' diameter and depth must be positive`);
  }
  const r = diffBrepScale(dia, 0.5);
  const center = diffBrepEvalOrigin(feat.center, env, n);
  const rawAxis = feat.axis ?? [0, 0, -1];
  const axLen = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
  if (axLen < 1e-12) diffBrepFail(`Hole '${feat.id}' axis cannot be zero`);
  const ax: readonly [number, number, number] = [rawAxis[0] / axLen, rawAxis[1] / axLen, rawAxis[2] / axLen];

  const halfDepth = diffBrepScale(depth, 0.5);
  const mainVol = diffBrepScale(diffBrepMul(diffBrepMul(r, r), depth), Math.PI);
  let mainArea = diffBrepScale(diffBrepMul(dia, depth), Math.PI);

  const mainCenter = diffBrepVec3(
    diffBrepAdd(center.x, diffBrepScale(halfDepth, ax[0])),
    diffBrepAdd(center.y, diffBrepScale(halfDepth, ax[1])),
    diffBrepAdd(center.z, diffBrepScale(halfDepth, ax[2])),
  );

  let signedVol = diffBrepNeg(mainVol);
  let firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, mainCenter.x),
    diffBrepMul(signedVol, mainCenter.y),
    diffBrepMul(signedVol, mainCenter.z),
  );

  if (feat.counterbore) {
    const cbDia = diffBrepEvalExpr(feat.counterbore.diameter, env, n);
    const cbDepth = diffBrepEvalExpr(feat.counterbore.depth, env, n);
    if (cbDia.v <= dia.v || cbDepth.v <= 0 || cbDepth.v >= depth.v) {
      diffBrepFail(`Hole '${feat.id}' counterbore requires cbDiameter > diameter and 0 < cbDepth < depth`);
    }
    const cbR = diffBrepScale(cbDia, 0.5);
    const ringArea = diffBrepScale(diffBrepSub(diffBrepMul(cbR, cbR), diffBrepMul(r, r)), Math.PI);
    const cbExtraVol = diffBrepMul(ringArea, cbDepth);
    const cbSigned = diffBrepNeg(cbExtraVol);
    const halfCb = diffBrepScale(cbDepth, 0.5);
    const cbCenter = diffBrepVec3(
      diffBrepAdd(center.x, diffBrepScale(halfCb, ax[0])),
      diffBrepAdd(center.y, diffBrepScale(halfCb, ax[1])),
      diffBrepAdd(center.z, diffBrepScale(halfCb, ax[2])),
    );
    signedVol = diffBrepAdd(signedVol, cbSigned);
    firstMoment = diffBrepVec3Add(
      firstMoment,
      diffBrepVec3(
        diffBrepMul(cbSigned, cbCenter.x),
        diffBrepMul(cbSigned, cbCenter.y),
        diffBrepMul(cbSigned, cbCenter.z),
      ),
    );
    mainArea = diffBrepAdd(mainArea, diffBrepScale(diffBrepMul(diffBrepSub(cbDia, dia), cbDepth), Math.PI));
  }

  // Bore wall point on +X radial direction (or orthogonal to axis)
  const radX = Math.abs(ax[0]) < 0.9 ? 1 : 0;
  const radY = Math.abs(ax[0]) < 0.9 ? 0 : 1;
  const zero = diffBrepConst(0, n);
  const borePoint = diffBrepVec3(
    diffBrepAdd(mainCenter.x, diffBrepScale(r, radX)),
    diffBrepAdd(mainCenter.y, diffBrepScale(r, radY)),
    mainCenter.z,
  );
  const boreNormal = diffBrepVec3(
    diffBrepConst(-radX, n),
    diffBrepConst(-radY, n),
    zero,
  );

  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: mainArea,
    faces: [
      {
        faceId: `${feat.id}:bore_wall`,
        featureId: feat.id,
        featureKind: 'hole',
        point: borePoint,
        normal: boreNormal,
      },
    ],
    holeRecord: {
      featureId: feat.id,
      center,
      radius: r,
    },
  };
}

// ─── Core Evaluation Entry Point ─────────────────────────────────────────────

export function evaluateWithGradients(
  model: DifferentiableCadModel,
  paramOverrides?: Readonly<Record<string, number>>,
): DifferentiableBrepEvaluation {
  if (!model || !Array.isArray(model.parameters) || model.parameters.length === 0) {
    diffBrepFail('DifferentiableCadModel requires at least one parameter');
  }
  if (!Array.isArray(model.features) || model.features.length === 0) {
    diffBrepFail('DifferentiableCadModel requires at least one feature');
  }

  const n = model.parameters.length;
  const paramNames: string[] = [];
  const env = new Map<string, InternalDual>();
  const resolvedParams: Record<string, number> = {};

  for (let i = 0; i < n; i++) {
    const spec = model.parameters[i];
    if (!spec.name || env.has(spec.name)) {
      diffBrepFail(`Invalid or duplicate parameter name '${spec.name}'`);
    }
    const rawVal = paramOverrides && paramOverrides[spec.name] !== undefined
      ? paramOverrides[spec.name]
      : spec.value;
    if (!Number.isFinite(rawVal)) {
      diffBrepFail(`Parameter '${spec.name}' value must be finite`);
    }
    paramNames.push(spec.name);
    env.set(spec.name, diffBrepVar(rawVal, i, n));
    resolvedParams[spec.name] = rawVal;
  }

  // Propagate sketch constraints in topological declaration order
  if (model.constraints) {
    for (let i = 0; i < model.constraints.length; i++) {
      const c = model.constraints[i];
      if (c.kind === 'equal') {
        const src = env.get(c.source);
        if (!src) diffBrepFail(`Constraint references unknown source parameter '${c.source}'`);
        env.set(c.target, src);
        resolvedParams[c.target] = src.v;
      } else if (c.kind === 'ratio') {
        const src = env.get(c.source);
        if (!src) diffBrepFail(`Constraint references unknown source parameter '${c.source}'`);
        const scaled = diffBrepAdd(diffBrepScale(src, c.factor), diffBrepConst(c.offset ?? 0, n));
        env.set(c.target, scaled);
        resolvedParams[c.target] = scaled.v;
      } else {
        const evaluated = diffBrepEvalExpr(c.expr, env, n);
        env.set(c.target, evaluated);
        resolvedParams[c.target] = evaluated.v;
      }
    }
  }

  let totalVol = diffBrepConst(0, n);
  let totalMoment = diffBrepVec3Const(0, 0, 0, n);
  let totalArea = diffBrepConst(0, n);
  const allFacesDual: InternalFaceDual[] = [];
  const faceMap = new Map<string, InternalFaceDual>();
  const holeMap = new Map<string, InternalHoleRecord>();
  const featureBreakdown: DifferentiableFeatureContribution[] = [];
  let lastEnvelope: InternalBoxEnvelope | undefined;

  for (let i = 0; i < model.features.length; i++) {
    const feat = model.features[i];
    let out: FeatureEvalOutput;
    if (feat.kind === 'extrude') {
      out = diffBrepEvalExtrude(feat, env, n);
    } else if (feat.kind === 'revolve') {
      out = diffBrepEvalRevolve(feat, env, n);
    } else if (feat.kind === 'fillet') {
      out = diffBrepEvalFillet(feat, env, n);
    } else if (feat.kind === 'shell') {
      out = diffBrepEvalShell(feat, env, n, lastEnvelope);
    } else {
      out = diffBrepEvalHole(feat, env, n);
    }

    totalVol = diffBrepAdd(totalVol, out.signedVolume);
    totalMoment = diffBrepVec3Add(totalMoment, out.firstMoment);
    totalArea = diffBrepAdd(totalArea, out.surfaceAreaDelta);
    if (out.envelope) lastEnvelope = out.envelope;
    if (out.holeRecord) holeMap.set(out.holeRecord.featureId, out.holeRecord);

    for (let f = 0; f < out.faces.length; f++) {
      allFacesDual.push(out.faces[f]);
      faceMap.set(out.faces[f].faceId, out.faces[f]);
    }
    featureBreakdown.push({
      featureId: feat.id,
      kind: feat.kind,
      signedVolumeMM3: out.signedVolume.v,
      dVolumeDp: diffBrepDualToGradMap(out.signedVolume, paramNames),
      surfaceAreaDeltaMM2: out.surfaceAreaDelta.v,
    });
  }

  if (totalVol.v <= 1e-12) {
    diffBrepFail('Evaluated differentiable B-Rep has non-positive net volume');
  }

  const comDual = diffBrepVec3(
    diffBrepDiv(totalMoment.x, totalVol),
    diffBrepDiv(totalMoment.y, totalVol),
    diffBrepDiv(totalMoment.z, totalVol),
  );

  // Evaluate clearance probes with exact ∂clearance/∂p
  const clearances: DifferentiableClearanceResult[] = [];
  if (model.clearanceProbes) {
    for (let i = 0; i < model.clearanceProbes.length; i++) {
      const probe = model.clearanceProbes[i];
      let clrDual: InternalDual;
      if (probe.kind === 'face-to-plane') {
        const face = faceMap.get(probe.faceId);
        if (!face) diffBrepFail(`Clearance probe '${probe.id}' references unknown face '${probe.faceId}'`);
        const pnLen = Math.hypot(probe.planeNormal[0], probe.planeNormal[1], probe.planeNormal[2]);
        if (pnLen < 1e-12) diffBrepFail(`Clearance probe '${probe.id}' planeNormal cannot be zero`);
        const unitN = diffBrepVec3Const(
          probe.planeNormal[0] / pnLen,
          probe.planeNormal[1] / pnLen,
          probe.planeNormal[2] / pnLen,
          n,
        );
        const planeP = diffBrepVec3Const(probe.planePoint[0], probe.planePoint[1], probe.planePoint[2], n);
        clrDual = diffBrepVec3Dot(diffBrepVec3Sub(planeP, face.point), unitN);
      } else if (probe.kind === 'face-to-point') {
        const face = faceMap.get(probe.faceId);
        if (!face) diffBrepFail(`Clearance probe '${probe.id}' references unknown face '${probe.faceId}'`);
        const target = diffBrepVec3Const(probe.targetPoint[0], probe.targetPoint[1], probe.targetPoint[2], n);
        clrDual = diffBrepVec3Length(diffBrepVec3Sub(target, face.point));
      } else {
        const hole = holeMap.get(probe.holeFeatureId);
        if (!hole) diffBrepFail(`Clearance probe '${probe.id}' references unknown hole '${probe.holeFeatureId}'`);
        const edgeCoord = diffBrepEvalExpr(probe.edgeCoord, env, n);
        const holeAxisCoord = probe.axis === 'x' ? hole.center.x : hole.center.y;
        clrDual = diffBrepSub(diffBrepAbs(diffBrepSub(edgeCoord, holeAxisCoord)), hole.radius);
      }
      clearances.push({
        probeId: probe.id,
        clearanceMM: clrDual.v,
        dClearanceDp: diffBrepDualToGradMap(clrDual, paramNames),
      });
    }
  }

  const density = model.densityKgPerM3 ?? 2700;
  const massFactor = density * 1e-9; // mm^3 -> m^3 -> kg
  const massDual = diffBrepScale(totalVol, massFactor);

  const faces: DifferentiableFaceSample[] = [];
  for (let i = 0; i < allFacesDual.length; i++) {
    const fd = allFacesDual[i];
    faces.push({
      faceId: fd.faceId,
      featureId: fd.featureId,
      featureKind: fd.featureKind,
      pointMM: [fd.point.x.v, fd.point.y.v, fd.point.z.v],
      normal: [fd.normal.x.v, fd.normal.y.v, fd.normal.z.v],
      dPointDp: diffBrepVec3ToGradMap(fd.point, paramNames),
      dNormalDp: diffBrepVec3ToGradMap(fd.normal, paramNames),
    });
  }

  return {
    parameterNames: paramNames,
    parameters: resolvedParams,
    volumeMM3: totalVol.v,
    dVolumeDp: diffBrepDualToGradMap(totalVol, paramNames),
    massKg: massDual.v,
    dMassDp: diffBrepDualToGradMap(massDual, paramNames),
    surfaceAreaMM2: totalArea.v,
    dSurfaceAreaDp: diffBrepDualToGradMap(totalArea, paramNames),
    centerOfMassMM: [comDual.x.v, comDual.y.v, comDual.z.v],
    dCenterOfMassDp: diffBrepVec3ToGradMap(comDual, paramNames),
    faces,
    clearances,
    featureBreakdown,
  };
}

// ─── Gradient-Guided Parametric CAD Optimizer ────────────────────────────────

interface ObjectiveEval {
  readonly loss: number;
  readonly grad: Float64Array;
  readonly evalResult: DifferentiableBrepEvaluation;
}

function diffBrepEvalObjective(
  model: DifferentiableCadModel,
  params: Readonly<Record<string, number>>,
  activeNames: readonly string[],
  objective: DifferentiableOptimizationObjective,
): ObjectiveEval {
  const ev = evaluateWithGradients(model, params);
  const m = activeNames.length;
  const grad = new Float64Array(m);
  let loss = 0;

  if (objective.targetVolumeMM3 !== undefined) {
    const scale = Math.max(1, Math.abs(objective.targetVolumeMM3));
    const r = (ev.volumeMM3 - objective.targetVolumeMM3) / scale;
    loss += 0.5 * r * r;
    const coeff = r / scale;
    for (let i = 0; i < m; i++) {
      grad[i] += coeff * (ev.dVolumeDp[activeNames[i]] ?? 0);
    }
  }

  if (objective.targetMassKg !== undefined) {
    const scale = Math.max(1e-6, Math.abs(objective.targetMassKg));
    const r = (ev.massKg - objective.targetMassKg) / scale;
    loss += 0.5 * r * r;
    const coeff = r / scale;
    for (let i = 0; i < m; i++) {
      grad[i] += coeff * (ev.dMassDp[activeNames[i]] ?? 0);
    }
  }

  if (objective.minimizeVolumeWeight !== undefined && objective.minimizeVolumeWeight > 0) {
    const w = objective.minimizeVolumeWeight;
    loss += w * ev.volumeMM3;
    for (let i = 0; i < m; i++) {
      grad[i] += w * (ev.dVolumeDp[activeNames[i]] ?? 0);
    }
  }

  if (objective.targetCenterOfMassMM) {
    const tCom = objective.targetCenterOfMassMM;
    const w = tCom.weight ?? 1;
    const axes: readonly [number, number | undefined][] = [
      [0, tCom.x],
      [1, tCom.y],
      [2, tCom.z],
    ];
    for (let a = 0; a < axes.length; a++) {
      const idx = axes[a][0];
      const targetVal = axes[a][1];
      if (targetVal === undefined) continue;
      const diff = ev.centerOfMassMM[idx] - targetVal;
      loss += 0.5 * w * diff * diff;
      for (let i = 0; i < m; i++) {
        const dCom = ev.dCenterOfMassDp[activeNames[i]];
        grad[i] += w * diff * (dCom ? dCom[idx] : 0);
      }
    }
  }

  const clrWeight = objective.clearancePenaltyWeight ?? 10;
  if (objective.minClearanceMM !== undefined || objective.probeMinClearances) {
    for (let c = 0; c < ev.clearances.length; c++) {
      const clr = ev.clearances[c];
      const req = objective.probeMinClearances?.[clr.probeId] ?? objective.minClearanceMM;
      if (req === undefined) continue;
      const deficit = req - clr.clearanceMM;
      if (deficit > 0) {
        loss += 0.5 * clrWeight * deficit * deficit;
        for (let i = 0; i < m; i++) {
          grad[i] += -clrWeight * deficit * (clr.dClearanceDp[activeNames[i]] ?? 0);
        }
      }
    }
  }

  if (objective.customLoss) {
    const custom = objective.customLoss(ev);
    loss += custom.loss;
    for (let i = 0; i < m; i++) {
      grad[i] += custom.dLossDp[activeNames[i]] ?? 0;
    }
  }

  return { loss, grad, evalResult: ev };
}

function diffBrepClampParams(
  vec: Float64Array,
  mins: Float64Array,
  maxs: Float64Array,
): Float64Array {
  const out = new Float64Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    let v = vec[i];
    if (v < mins[i]) v = mins[i];
    if (v > maxs[i]) v = maxs[i];
    out[i] = v;
  }
  return out;
}

function diffBrepBuildParamMap(
  base: Readonly<Record<string, number>>,
  activeNames: readonly string[],
  vec: Float64Array,
): Record<string, number> {
  const out: Record<string, number> = { ...base };
  for (let i = 0; i < activeNames.length; i++) {
    out[activeNames[i]] = vec[i];
  }
  return out;
}

function diffBrepVecNorm(v: Float64Array): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s);
}

/**
 * Optimizes parametric CAD dimensions using exact analytic dual-number gradients via
 * projected Barzilai-Borwein / Newton-scaled gradient descent with Armijo backtracking.
 * Typically converges in < 10 gradient steps.
 */
export function optimizeParametricCadWithGradients(
  model: DifferentiableCadModel,
  objective: DifferentiableOptimizationObjective,
  options: DifferentiableOptimizationOptions = {},
): DifferentiableOptimizationResult {
  const maxIterations = options.maxIterations ?? 9;
  const tolerance = options.tolerance ?? 1e-6;
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 1000) {
    diffBrepFail(`maxIterations must be an integer in [1, 1000] (got ${maxIterations})`);
  }
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    diffBrepFail(`tolerance must be a non-negative finite number (got ${tolerance})`);
  }

  const activeSet = options.activeParameters ? new Set(options.activeParameters) : null;
  const activeNames: string[] = [];
  const baseParams: Record<string, number> = {};
  const initList: number[] = [];
  const minList: number[] = [];
  const maxList: number[] = [];

  for (let i = 0; i < model.parameters.length; i++) {
    const p = model.parameters[i];
    if (!Number.isFinite(p.value)) {
      diffBrepFail(`Parameter "${p.name}" initial value must be finite (got ${p.value})`);
    }
    const lo = p.min ?? -Infinity;
    const hi = p.max ?? Infinity;
    if (Number.isNaN(lo) || Number.isNaN(hi) || lo > hi) {
      diffBrepFail(`Parameter "${p.name}" bounds [${lo}, ${hi}] are invalid`);
    }
    baseParams[p.name] = p.value;
    if (!activeSet || activeSet.has(p.name)) {
      activeNames.push(p.name);
      initList.push(p.value);
      minList.push(lo);
      maxList.push(hi);
    }
  }
  if (activeNames.length === 0) {
    diffBrepFail('No active parameters selected for optimization');
  }

  const m = activeNames.length;
  let x: Float64Array = new Float64Array(initList);
  const mins = new Float64Array(minList);
  const maxs = new Float64Array(maxList);

  let curr = diffBrepEvalObjective(model, diffBrepBuildParamMap(baseParams, activeNames, x), activeNames, objective);
  const initialLoss = curr.loss;
  const history: DifferentiableOptimizationStep[] = [
    {
      iteration: 0,
      loss: curr.loss,
      gradNorm: diffBrepVecNorm(curr.grad),
      params: diffBrepBuildParamMap(baseParams, activeNames, x),
    },
  ];

  let prevX: Float64Array | null = null;
  let prevG: Float64Array | null = null;
  let converged = curr.loss <= tolerance || diffBrepVecNorm(curr.grad) <= tolerance;
  let iters = 0;

  for (let iter = 1; iter <= maxIterations && !converged; iter++) {
    iters = iter;
    const gNormSq = diffBrepVecNorm(curr.grad) ** 2;
    if (gNormSq <= tolerance * tolerance) {
      converged = true;
      break;
    }

    // Compute step size: Barzilai-Borwein when prior step exists, else exact Gauss-Newton/Polyak step (2*loss / ||g||^2)
    let alpha = curr.loss > 0 ? (2 * curr.loss) / gNormSq : 1 / Math.sqrt(gNormSq);
    if (prevX && prevG) {
      let sDotS = 0;
      let sDotY = 0;
      for (let i = 0; i < m; i++) {
        const s = x[i] - prevX[i];
        const y = curr.grad[i] - prevG[i];
        sDotS += s * s;
        sDotY += s * y;
      }
      if (sDotY > 1e-14 && sDotS > 1e-18) {
        alpha = sDotS / sDotY;
      }
    }

    // Backtracking line search with box projection
    let accepted: ObjectiveEval | null = null;
    let nextX = x;
    let stepScale = alpha;
    for (let ls = 0; ls < 18; ls++) {
      const cand = new Float64Array(m);
      for (let i = 0; i < m; i++) {
        cand[i] = x[i] - stepScale * curr.grad[i];
      }
      const proj = diffBrepClampParams(cand, mins, maxs);
      try {
        const trial = diffBrepEvalObjective(
          model,
          diffBrepBuildParamMap(baseParams, activeNames, proj),
          activeNames,
          objective,
        );
        if (trial.loss < curr.loss - 1e-12 || trial.loss <= tolerance) {
          accepted = trial;
          nextX = proj;
          break;
        }
      } catch {
        // Infeasible step (e.g. negative wall thickness) -> shrink step
      }
      stepScale *= 0.5;
    }

    if (!accepted) {
      converged = curr.loss <= tolerance;
      break;
    }

    prevX = x;
    prevG = curr.grad;
    x = nextX;
    curr = accepted;

    const gNorm = diffBrepVecNorm(curr.grad);
    history.push({
      iteration: iter,
      loss: curr.loss,
      gradNorm: gNorm,
      params: diffBrepBuildParamMap(baseParams, activeNames, x),
    });

    if (curr.loss <= tolerance || gNorm <= tolerance) {
      converged = true;
    }
  }

  return {
    converged,
    iterations: iters,
    initialLoss,
    finalLoss: curr.loss,
    optimalParams: diffBrepBuildParamMap(baseParams, activeNames, x),
    evaluation: curr.evalResult,
    history,
  };
}
