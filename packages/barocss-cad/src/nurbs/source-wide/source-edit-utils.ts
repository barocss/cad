import { evaluateCurveD1, evaluateSurfaceD1 } from '../../core/derivatives.js';
import {
  curveDomain,
  evaluateCurve,
  evaluateSurface,
  surfaceDomain,
  validateCurve,
  validateSurface,
} from '../../core/math.js';
import { hasExactOwnFields, isOwnRecord, ownSnapshot, type OwnSnapshotSpec } from '../../core/own-data.js';
import { same } from '../../core/structural-equality.js';
import type { CadAstField, CadOrdinaryAstDeclaration } from '../../language/source-ast.js';
import { compileCadModel, type CadCompileResult } from '../../model-compiler.js';
import { CadNumericPolicy, CadNurbsLimits } from '../../numeric-policy.js';
import type { Curve, Model, Point, Surface } from '../../types.js';
import type { C0ElevationKnotBlock } from '../curves/curve-c0-degree-elevation-internal.js';
import { elevateC0BezierChainCoefficientsTrusted } from '../curves/curve-c0-degree-elevation-internal.js';
import { curveDecimal } from '../curves/curve-source.js';

export type HomogeneousPole = [number, number, number, number];

export interface SourceFieldPatch {
  readonly field: string;
  readonly startUTF16: number;
  readonly endUTF16: number;
  readonly originalText: string;
  readonly replacementText: string;
}

export interface AlignedDistanceBound {
  readonly maxUpperBoundMM: number;
  readonly maxPoleDiffMM: number;
  readonly maxWeightDiff: number;
  readonly spanCount: number;
}

export interface ObservationSummary {
  readonly pointSamples: number;
  readonly derivativeSamples: number;
  readonly maxPointDifferenceMM: number;
  readonly endpointDifferenceMM: number;
}

export interface EditFail<C extends string> {
  readonly fail: (code: C, detail: string, cause?: unknown) => never;
  readonly isRefusal: (error: unknown) => boolean;
  readonly codes: {
    readonly input: C;
    readonly owned: C;
    readonly budget: C;
    readonly source: C;
    readonly model: C;
    readonly geometry: C;
    readonly binding: C;
    readonly bound: C;
    readonly observation: C;
  };
}

export interface DistinctKnotBlock {
  readonly value: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly multiplicity: number;
}

/** Snapshot plain own data with a bounded own-record check. */
export function snapshotEditValue<C extends string>(
  input: unknown,
  owned: boolean,
  ops: EditFail<C>,
): unknown {
  const spec: OwnSnapshotSpec<C> = {
    input: ops.codes.input,
    owned: ops.codes.owned,
    budget: ops.codes.budget,
    fail: (code, detail) => ops.fail(code, detail),
    wrap: (code, detail, cause) => ops.fail(code, detail, cause),
    isRefusal: ops.isRefusal,
  };
  return ownSnapshot(input, owned, spec);
}

export function requireEditRecord<C extends string>(
  value: unknown,
  requiredFields: readonly string[],
  optionalFields: readonly string[],
  code: C,
  fail: (code: C, detail: string) => never,
): Record<string, unknown> {
  if (!isOwnRecord(value)) fail(code, 'An own request record is required');
  for (const field of requiredFields) {
    if (!Object.hasOwn(value, field)) fail(code, `Missing required field '${field}'`);
  }
  const allowed = new Set([...requiredFields, ...optionalFields]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(code, `Unsupported field '${key}'`);
  }
  return value;
}

export function requireExactEditRecord<C extends string>(
  value: unknown,
  fields: readonly string[],
  code: C,
  fail: (code: C, detail: string) => never,
): Record<string, unknown> {
  if (!isOwnRecord(value) || !hasExactOwnFields(value, fields)) {
    fail(code, `Exact fields required: ${fields.join(', ')}`);
  }
  return value;
}

export function compileSource0<C extends string>(
  source: unknown,
  stage: string,
  ops: EditFail<C>,
): Extract<CadCompileResult, { ok: true }> {
  if (typeof source !== 'string' || source.length === 0) {
    ops.fail(ops.codes.input, `Complete ${stage} Source0 string is required`);
  }
  const utf8Length = new TextEncoder().encode(source).length;
  if (source.length > 262144 || utf8Length > 262144) {
    ops.fail(ops.codes.budget, `Complete ${stage} Source0 exceeds 262144 UTF16 units or UTF8 bytes`);
  }
  let compiled: CadCompileResult;
  try {
    compiled = compileCadModel(source, { sourceVersion: 0 });
  } catch (cause) {
    throw ops.fail(ops.codes.source, `Actual ${stage} Source0 compiler failed`, cause);
  }
  if (!compiled.ok) {
    ops.fail(ops.codes.source, `Actual ${stage} Source0 compilation refused`, compiled);
  }
  if (compiled.model.objects.length > CadNurbsLimits.maxModelObjects) {
    ops.fail(ops.codes.budget, `Complete Model object count exceeds ${CadNurbsLimits.maxModelObjects}`);
  }
  return compiled;
}

export function findSourceDeclaration<C extends string>(
  compiled: Extract<CadCompileResult, { ok: true }>,
  kind: 'curve' | 'surface',
  id: string,
  ops: EditFail<C>,
): { declaration: CadOrdinaryAstDeclaration; geometryIndex: number } {
  const declarations = compiled.ast.declarations.filter(
    (d): d is CadOrdinaryAstDeclaration => d.kind === kind && d.id === id,
  );
  if (declarations.length !== 1) {
    ops.fail(ops.codes.model, `Unique Source0 @${kind} #${id} declaration is required`);
  }
  const modelIndices = compiled.model.objects
    .map((obj, idx) => (obj.kind === kind && obj.id === id ? idx : -1))
    .filter(idx => idx >= 0);
  if (modelIndices.length !== 1) {
    ops.fail(ops.codes.model, `Unique compiled ${kind} #${id} object is required`);
  }
  return { declaration: declarations[0], geometryIndex: modelIndices[0] };
}

export function emitSourceDecimal<C extends string>(
  value: number,
  label: string,
  ops: EditFail<C>,
): string {
  const clean = value === 0 ? 0 : value;
  if (!Number.isFinite(clean)) ops.fail(ops.codes.binding, `${label}: finite scalar required`);
  let text: string;
  try {
    text = curveDecimal(clean, label);
  } catch (cause) {
    throw ops.fail(ops.codes.binding, `${label}: decimal emission refused`, cause);
  }
  if (text.length > 512 || !Object.is(Number(text), clean)) {
    ops.fail(ops.codes.binding, `${label}: emitted decimal failed bit round-trip`);
  }
  return text;
}

export function formatNumberList<C extends string>(
  values: readonly number[],
  label: string,
  ops: EditFail<C>,
): string {
  return `[${values.map(v => emitSourceDecimal(v, label, ops)).join(',')}]`;
}

export function formatPointList<C extends string>(
  points: readonly Point[],
  label: string,
  ops: EditFail<C>,
): string {
  return `[${points.map(p => formatNumberList(p, label, ops)).join(',')}]`;
}

export function formatSurfacePointGrid<C extends string>(
  grid: readonly (readonly Point[])[],
  label: string,
  ops: EditFail<C>,
): string {
  return `[${grid.map(row => formatPointList(row, label, ops)).join(',')}]`;
}

export function formatSurfaceWeightGrid<C extends string>(
  weights: readonly (readonly number[])[],
  label: string,
  ops: EditFail<C>,
): string {
  return `[${weights.map(row => formatNumberList(row, label, ops)).join(',')}]`;
}

export function createFieldPatch<C extends string>(
  source: string,
  declaration: CadOrdinaryAstDeclaration,
  fieldName: string,
  replacementText: string,
  ops: EditFail<C>,
): SourceFieldPatch {
  const matching: CadAstField[] = declaration.fields.filter(f => f.name === fieldName);
  if (matching.length !== 1) {
    ops.fail(ops.codes.binding, `Expected unique AST field '${fieldName}' on #${declaration.id}`);
  }
  const range = matching[0].value.range;
  if (
    !Number.isInteger(range.start) ||
    !Number.isInteger(range.end) ||
    range.start < declaration.range.start ||
    range.end > declaration.range.end ||
    range.start < 0 ||
    range.start >= range.end ||
    range.end > source.length
  ) {
    ops.fail(ops.codes.binding, `Invalid AST source range for field '${fieldName}'`);
  }
  return {
    field: fieldName,
    startUTF16: range.start,
    endUTF16: range.end,
    originalText: source.slice(range.start, range.end),
    replacementText,
  };
}

export function applySourceFieldPatches<C extends string>(
  source: string,
  rawPatches: readonly SourceFieldPatch[],
  ops: EditFail<C>,
): { source: string; patches: SourceFieldPatch[] } {
  const patches = [...rawPatches].sort((a, b) => a.startUTF16 - b.startUTF16);
  for (let i = 1; i < patches.length; i++) {
    if (patches[i - 1].endUTF16 > patches[i].startUTF16) {
      ops.fail(ops.codes.binding, 'Overlapping Source0 AST field patches are refused');
    }
  }
  let result = source;
  for (let i = patches.length - 1; i >= 0; i--) {
    const patch = patches[i];
    if (result.slice(patch.startUTF16, patch.endUTF16) !== patch.originalText) {
      ops.fail(ops.codes.binding, `Original text mismatch while patching '${patch.field}'`);
    }
    result = result.slice(0, patch.startUTF16) + patch.replacementText + result.slice(patch.endUTF16);
  }
  // Independently verify every untouched byte outside patched ranges remained identical.
  let beforeCursor = 0;
  let afterCursor = 0;
  for (const patch of patches) {
    const gap = patch.startUTF16 - beforeCursor;
    if (source.slice(beforeCursor, patch.startUTF16) !== result.slice(afterCursor, afterCursor + gap)) {
      ops.fail(ops.codes.binding, 'An untouched Source0 prefix or separator span changed');
    }
    afterCursor += gap;
    if (result.slice(afterCursor, afterCursor + patch.replacementText.length) !== patch.replacementText) {
      ops.fail(ops.codes.binding, 'Patched Source0 text differs from intended replacement');
    }
    afterCursor += patch.replacementText.length;
    beforeCursor = patch.endUTF16;
  }
  if (source.slice(beforeCursor) !== result.slice(afterCursor)) {
    ops.fail(ops.codes.binding, 'Untouched Source0 suffix changed');
  }
  return { source: result, patches };
}

export function checkSiblingPreservation<C extends string>(
  original: Model,
  candidate: Model,
  targetKind: 'curve' | 'surface',
  targetId: string,
  ops: EditFail<C>,
): void {
  if (
    original.name !== candidate.name ||
    original.version !== candidate.version ||
    original.lengthUnit !== candidate.lengthUnit ||
    original.objects.length !== candidate.objects.length
  ) {
    ops.fail(ops.codes.model, 'Model metadata, object count, or unit changed unexpectedly');
  }
  for (let i = 0; i < original.objects.length; i++) {
    const a = original.objects[i];
    const b = candidate.objects[i];
    if (a.kind !== b.kind || a.id !== b.id) {
      ops.fail(ops.codes.model, `Object order or identity changed at index ${i}`);
    }
    if (!(a.kind === targetKind && a.id === targetId) && !same(a, b)) {
      ops.fail(ops.codes.model, `Unselected sibling #${a.id} changed unexpectedly`);
    }
  }
}

export function toHomogeneous(point: readonly number[], weight: number): HomogeneousPole {
  return [weight * point[0], weight * point[1], weight * point[2], weight];
}

export function fromHomogeneous<C extends string>(
  pole: HomogeneousPole,
  ops: EditFail<C>,
  failureCode: C,
): { point: Point; weight: number } {
  const [hx, hy, hz, hw] = pole;
  const weight = hw === 0 ? 0 : hw;
  if (
    !Number.isFinite(weight) ||
    weight < CadNurbsLimits.minWeight ||
    weight > CadNurbsLimits.maxWeight
  ) {
    ops.fail(
      failureCode,
      `Resulting weight ${weight} falls outside valid NURBS range [${CadNurbsLimits.minWeight}, ${CadNurbsLimits.maxWeight}]`,
    );
  }
  const clean = (v: number): number => (v === 0 ? 0 : v);
  const px = clean(hx / weight);
  const py = clean(hy / weight);
  const pz = clean(hz / weight);
  const maxCoord = CadNumericPolicy.geometryCoordinateAbs;
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(py) ||
    !Number.isFinite(pz) ||
    Math.abs(px) > maxCoord ||
    Math.abs(py) > maxCoord ||
    Math.abs(pz) > maxCoord
  ) {
    ops.fail(failureCode, `Resulting Cartesian pole exceeds coordinate limit ±${maxCoord} mm`);
  }
  return { point: [px, py, pz], weight };
}

/**
 * Solves overdetermined/exact tiny linear system A * x = rhs in Homogeneous R^4 via
 * normal equations (A^T A) x = A^T rhs with partial pivoting (nCols <= 4).
 */
export function solveTinyHomogeneousLeastSquares<C extends string>(
  matrixA: readonly (readonly number[])[],
  rhs: readonly HomogeneousPole[],
  nCols: number,
  ops: EditFail<C>,
  failureCode: C,
): HomogeneousPole[] {
  const nRows = matrixA.length;
  const g: number[][] = Array.from({ length: nCols }, () => new Array<number>(nCols).fill(0));
  const b: number[][] = Array.from({ length: nCols }, () => [0, 0, 0, 0]);
  for (let i = 0; i < nCols; i++) {
    for (let j = 0; j < nCols; j++) {
      let sum = 0;
      for (let r = 0; r < nRows; r++) sum += matrixA[r][i] * matrixA[r][j];
      g[i][j] = sum;
    }
    for (let d = 0; d < 4; d++) {
      let sum = 0;
      for (let r = 0; r < nRows; r++) sum += matrixA[r][i] * rhs[r][d];
      b[i][d] = sum;
    }
  }
  for (let col = 0; col < nCols; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(g[col][col]);
    for (let r = col + 1; r < nCols; r++) {
      const candidate = Math.abs(g[r][col]);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = r;
      }
    }
    if (!Number.isFinite(pivotAbs) || pivotAbs <= 1e-18) {
      ops.fail(failureCode, 'Singular local refinement linear system');
    }
    if (pivotRow !== col) {
      [g[col], g[pivotRow]] = [g[pivotRow], g[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }
    const diag = g[col][col];
    for (let r = col + 1; r < nCols; r++) {
      const factor = g[r][col] / diag;
      if (factor === 0) continue;
      for (let k = col; k < nCols; k++) g[r][k] -= factor * g[col][k];
      for (let d = 0; d < 4; d++) b[r][d] -= factor * b[col][d];
    }
  }
  const out: HomogeneousPole[] = Array.from({ length: nCols }, () => [0, 0, 0, 0]);
  for (let col = nCols - 1; col >= 0; col--) {
    for (let d = 0; d < 4; d++) {
      let sum = b[col][d];
      for (let k = col + 1; k < nCols; k++) sum -= g[col][k] * out[k][d];
      out[col][d] = sum / g[col][col];
    }
  }
  return out;
}

export function collectDistinctKnotBlocks(knots: readonly number[]): DistinctKnotBlock[] {
  const blocks: DistinctKnotBlock[] = [];
  let start = 0;
  while (start < knots.length) {
    const value = knots[start];
    let end = start;
    while (end + 1 < knots.length && knots[end + 1] === value) end++;
    blocks.push({ value, startIndex: start, endIndex: end, multiplicity: end - start + 1 });
    start = end + 1;
  }
  return blocks;
}

function pointDistance(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Exact continuous L-infinity upper bound between two rational NURBS curves that share
 * identical degree and identical knot vector (computed by convex-hull bounding per knot span).
 */
export function computeAlignedRationalCurveDistanceBound<C extends string>(
  a: Curve,
  b: Curve,
  ops: EditFail<C>,
): AlignedDistanceBound {
  if (a.degree !== b.degree || a.controlPoints.length !== b.controlPoints.length || !same(a.knots, b.knots)) {
    ops.fail(ops.codes.bound, 'Re-parameterized curve does not match original degree or knot vector');
  }
  const p = a.degree;
  const n = a.controlPoints.length;
  let maxUpperBoundMM = 0;
  let maxPoleDiffMM = 0;
  let maxWeightDiff = 0;
  for (let i = 0; i < n; i++) {
    maxPoleDiffMM = Math.max(maxPoleDiffMM, pointDistance(a.controlPoints[i], b.controlPoints[i]));
    maxWeightDiff = Math.max(maxWeightDiff, Math.abs(a.weights[i] - b.weights[i]));
  }
  let spanCount = 0;
  for (let s = p; s < n; s++) {
    if (!(a.knots[s] < a.knots[s + 1])) continue;
    spanCount++;
    let minWa = Infinity;
    let minWb = Infinity;
    for (let i = s - p; i <= s; i++) {
      minWa = Math.min(minWa, a.weights[i]);
      minWb = Math.min(minWb, b.weights[i]);
    }
    let forwardSpan = 0;
    let reverseSpan = 0;
    for (let i = s - p; i <= s; i++) {
      let diamA = 0;
      let diamB = 0;
      for (let j = s - p; j <= s; j++) {
        diamA = Math.max(diamA, pointDistance(a.controlPoints[i], a.controlPoints[j]));
        diamB = Math.max(diamB, pointDistance(b.controlPoints[i], b.controlPoints[j]));
      }
      const dP = pointDistance(b.controlPoints[i], a.controlPoints[i]);
      const dW = Math.abs(b.weights[i] - a.weights[i]);
      forwardSpan = Math.max(forwardSpan, (b.weights[i] * dP + dW * diamA) / minWb);
      reverseSpan = Math.max(reverseSpan, (a.weights[i] * dP + dW * diamB) / minWa);
    }
    maxUpperBoundMM = Math.max(maxUpperBoundMM, Math.min(forwardSpan, reverseSpan));
  }
  return { maxUpperBoundMM, maxPoleDiffMM, maxWeightDiff, spanCount };
}

/**
 * Exact continuous L-infinity upper bound between two tensor-product rational surfaces sharing
 * identical degrees and knot grids, using per-cell convex hull partition of unity.
 */
export function computeAlignedRationalSurfaceDistanceBound<C extends string>(
  a: Surface,
  b: Surface,
  ops: EditFail<C>,
): AlignedDistanceBound {
  if (
    a.degreeU !== b.degreeU ||
    a.degreeV !== b.degreeV ||
    a.controlPoints.length !== b.controlPoints.length ||
    a.controlPoints[0].length !== b.controlPoints[0].length ||
    !same(a.knotsU, b.knotsU) ||
    !same(a.knotsV, b.knotsV)
  ) {
    ops.fail(ops.codes.bound, 'Re-parameterized surface does not match original degrees or knot grids');
  }
  const pU = a.degreeU;
  const pV = a.degreeV;
  const nu = a.controlPoints.length;
  const nv = a.controlPoints[0].length;
  let maxUpperBoundMM = 0;
  let maxPoleDiffMM = 0;
  let maxWeightDiff = 0;
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      maxPoleDiffMM = Math.max(maxPoleDiffMM, pointDistance(a.controlPoints[i][j], b.controlPoints[i][j]));
      maxWeightDiff = Math.max(maxWeightDiff, Math.abs(a.weights[i][j] - b.weights[i][j]));
    }
  }
  let spanCount = 0;
  for (let su = pU; su < nu; su++) {
    if (!(a.knotsU[su] < a.knotsU[su + 1])) continue;
    for (let sv = pV; sv < nv; sv++) {
      if (!(a.knotsV[sv] < a.knotsV[sv + 1])) continue;
      spanCount++;
      let minWa = Infinity;
      let minWb = Infinity;
      for (let i = su - pU; i <= su; i++) {
        for (let j = sv - pV; j <= sv; j++) {
          minWa = Math.min(minWa, a.weights[i][j]);
          minWb = Math.min(minWb, b.weights[i][j]);
        }
      }
      let forwardCell = 0;
      let reverseCell = 0;
      for (let i = su - pU; i <= su; i++) {
        for (let j = sv - pV; j <= sv; j++) {
          let diamA = 0;
          let diamB = 0;
          for (let ii = su - pU; ii <= su; ii++) {
            for (let jj = sv - pV; jj <= sv; jj++) {
              diamA = Math.max(diamA, pointDistance(a.controlPoints[i][j], a.controlPoints[ii][jj]));
              diamB = Math.max(diamB, pointDistance(b.controlPoints[i][j], b.controlPoints[ii][jj]));
            }
          }
          const dP = pointDistance(b.controlPoints[i][j], a.controlPoints[i][j]);
          const dW = Math.abs(b.weights[i][j] - a.weights[i][j]);
          forwardCell = Math.max(forwardCell, (b.weights[i][j] * dP + dW * diamA) / minWb);
          reverseCell = Math.max(reverseCell, (a.weights[i][j] * dP + dW * diamB) / minWa);
        }
      }
      maxUpperBoundMM = Math.max(maxUpperBoundMM, Math.min(forwardCell, reverseCell));
    }
  }
  return { maxUpperBoundMM, maxPoleDiffMM, maxWeightDiff, spanCount };
}

export function observeCurvePair<C extends string>(
  original: Curve,
  candidate: Curve,
  boundMM: number,
  maxObservations: number,
  ops: EditFail<C>,
): ObservationSummary {
  validateCurve(original);
  validateCurve(candidate);
  const dom = curveDomain(original);
  const candDom = curveDomain(candidate);
  if (!same(dom, candDom)) {
    ops.fail(ops.codes.geometry, 'Candidate curve domain differs from original');
  }
  const params: number[] = [dom[0], dom[1]];
  const blocks = collectDistinctKnotBlocks(original.knots);
  for (let s = 0; s + 1 < blocks.length && params.length < maxObservations; s++) {
    const a = blocks[s].value;
    const b = blocks[s + 1].value;
    for (const frac of [0.25, 0.5, 0.75]) {
      const t = a + (b - a) * frac;
      if (t > a && t < b && params.length < maxObservations) params.push(t);
    }
  }
  const coordScale = Math.max(
    1,
    ...original.controlPoints.flatMap(p => p.map(v => Math.abs(v))),
  );
  const margin = Math.max(1e-10 * coordScale, 1e-10);
  let maxPointDifferenceMM = 0;
  let endpointDifferenceMM = 0;
  let derivativeSamples = 0;
  for (let idx = 0; idx < params.length; idx++) {
    const t = params[idx];
    const pA = evaluateCurve(original, t);
    const pB = evaluateCurve(candidate, t);
    const diff = pointDistance(pA, pB);
    maxPointDifferenceMM = Math.max(maxPointDifferenceMM, diff);
    if (idx < 2) endpointDifferenceMM = Math.max(endpointDifferenceMM, diff);
    if (diff > boundMM + margin) {
      ops.fail(
        ops.codes.observation,
        `Observed point difference ${diff} mm at t=${t} exceeded certified bound ${boundMM} mm`,
      );
    }
    if (idx >= 2) {
      try {
        const dA = evaluateCurveD1(original, t);
        const dB = evaluateCurveD1(candidate, t);
        if (!dA.derivative.every(Number.isFinite) || !dB.derivative.every(Number.isFinite)) {
          ops.fail(ops.codes.observation, 'Non-finite native D1 evaluation on edited curve');
        }
        derivativeSamples++;
      } catch (err) {
        if (err instanceof Error && /C0 interior knot/.test(err.message)) {
          continue;
        }
        throw ops.fail(ops.codes.observation, 'Native D1 observation failed', err);
      }
    }
  }
  return {
    pointSamples: params.length,
    derivativeSamples,
    maxPointDifferenceMM,
    endpointDifferenceMM,
  };
}

export function observeSurfacePair<C extends string>(
  original: Surface,
  candidate: Surface,
  boundMM: number,
  maxObservations: number,
  ops: EditFail<C>,
): ObservationSummary {
  validateSurface(original);
  validateSurface(candidate);
  const dom = surfaceDomain(original);
  const candDom = surfaceDomain(candidate);
  if (!same(dom, candDom)) {
    ops.fail(ops.codes.geometry, 'Candidate surface domain differs from original');
  }
  const uBlocks = collectDistinctKnotBlocks(original.knotsU);
  const vBlocks = collectDistinctKnotBlocks(original.knotsV);
  const uParams: number[] = [dom.u[0], dom.u[1]];
  const vParams: number[] = [dom.v[0], dom.v[1]];
  for (let s = 0; s + 1 < uBlocks.length; s++) {
    const mid = uBlocks[s].value + 0.5 * (uBlocks[s + 1].value - uBlocks[s].value);
    if (mid > uBlocks[s].value && mid < uBlocks[s + 1].value) uParams.push(mid);
  }
  for (let s = 0; s + 1 < vBlocks.length; s++) {
    const mid = vBlocks[s].value + 0.5 * (vBlocks[s + 1].value - vBlocks[s].value);
    if (mid > vBlocks[s].value && mid < vBlocks[s + 1].value) vParams.push(mid);
  }
  const pairs: [number, number][] = [
    [dom.u[0], dom.v[0]],
    [dom.u[1], dom.v[0]],
    [dom.u[0], dom.v[1]],
    [dom.u[1], dom.v[1]],
  ];
  for (const u of uParams) {
    for (const v of vParams) {
      if (pairs.length >= maxObservations) break;
      pairs.push([u, v]);
    }
    if (pairs.length >= maxObservations) break;
  }
  const coordScale = Math.max(
    1,
    ...original.controlPoints.flatMap(row => row.flatMap(p => p.map(v => Math.abs(v)))),
  );
  const margin = Math.max(1e-10 * coordScale, 1e-10);
  let maxPointDifferenceMM = 0;
  let endpointDifferenceMM = 0;
  let derivativeSamples = 0;
  for (let idx = 0; idx < pairs.length; idx++) {
    const [u, v] = pairs[idx];
    const pA = evaluateSurface(original, u, v);
    const pB = evaluateSurface(candidate, u, v);
    const diff = pointDistance(pA, pB);
    maxPointDifferenceMM = Math.max(maxPointDifferenceMM, diff);
    if (idx < 4) endpointDifferenceMM = Math.max(endpointDifferenceMM, diff);
    if (diff > boundMM + margin) {
      ops.fail(
        ops.codes.observation,
        `Observed surface difference ${diff} mm at (${u}, ${v}) exceeded certified bound ${boundMM} mm`,
      );
    }
    if (u > dom.u[0] && u < dom.u[1] && v > dom.v[0] && v < dom.v[1]) {
      try {
        const dA = evaluateSurfaceD1(original, u, v);
        const dB = evaluateSurfaceD1(candidate, u, v);
        if (
          !dA.du.every(Number.isFinite) ||
          !dA.dv.every(Number.isFinite) ||
          !dB.du.every(Number.isFinite) ||
          !dB.dv.every(Number.isFinite)
        ) {
          ops.fail(ops.codes.observation, 'Non-finite native surface D1 evaluation');
        }
        derivativeSamples++;
      } catch (err) {
        if (err instanceof Error && /C0 interior knot/.test(err.message)) {
          continue;
        }
        throw ops.fail(ops.codes.observation, 'Native surface D1 observation failed', err);
      }
    }
  }
  return {
    pointSamples: pairs.length,
    derivativeSamples,
    maxPointDifferenceMM,
    endpointDifferenceMM,
  };
}

export function resolveMaximumObservations<C extends string>(
  raw: unknown,
  defaultCount: number,
  maxCap: number,
  ops: EditFail<C>,
): number {
  if (raw === undefined) return defaultCount;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 4 || raw > maxCap) {
    ops.fail(ops.codes.input, `maximumObservations must be an integer in [4, ${maxCap}]`);
  }
  return raw;
}

export interface KnotRemovalTarget {
  readonly targetKnot: number;
  readonly removalIndex: number;
  readonly multiplicityBefore: number;
  readonly multiplicityAfter: number;
}

export function selectInteriorKnotTarget<C extends string>(
  degree: number,
  knots: readonly number[],
  requestedKnot: number,
  rangeCode: C,
  removalCode: C,
  ops: EditFail<C>,
): KnotRemovalTarget {
  const domMin = knots[degree];
  const domMax = knots[knots.length - degree - 1];
  if (!Number.isFinite(requestedKnot) || requestedKnot <= domMin || requestedKnot >= domMax) {
    ops.fail(rangeCode, `Knot ${requestedKnot} must lie strictly inside domain (${domMin}, ${domMax})`);
  }
  const interiorStart = degree + 1;
  const interiorEnd = knots.length - degree - 2;
  if (interiorStart > interiorEnd) {
    ops.fail(removalCode, 'No interior knot is present to remove');
  }
  const blocks = collectDistinctKnotBlocks(knots);
  const interiorBlocks = blocks.filter((_, idx) => idx > 0 && idx < blocks.length - 1);
  if (interiorBlocks.length === 0) {
    ops.fail(removalCode, 'No distinct interior knot is present to remove');
  }
  let chosen = interiorBlocks[0];
  let bestDist = Math.abs(chosen.value - requestedKnot);
  for (let i = 1; i < interiorBlocks.length; i++) {
    const dist = Math.abs(interiorBlocks[i].value - requestedKnot);
    if (dist < bestDist) {
      bestDist = dist;
      chosen = interiorBlocks[i];
    }
  }
  return {
    targetKnot: chosen.value,
    removalIndex: chosen.endIndex,
    multiplicityBefore: chosen.multiplicity,
    multiplicityAfter: chosen.multiplicity - 1,
  };
}

export function removeOneKnotStepCoefficients<C extends string>(
  degree: number,
  knots: readonly number[],
  controlPoints: readonly Point[],
  weights: readonly number[],
  target: KnotRemovalTarget,
  removalCode: C,
  ops: EditFail<C>,
): { knots: number[]; controlPoints: Point[]; weights: number[] } {
  const n = controlPoints.length;
  const r = target.removalIndex;
  const s = target.multiplicityBefore;
  const first = r - degree;
  const last = r - s;
  const unknownCount = last - first;
  if (first < 1 || last > n - 2 || unknownCount < 0) {
    ops.fail(removalCode, 'Interior knot indexing cannot support knot removal');
  }
  const homogP = controlPoints.map((pt, i) => toHomogeneous(pt, weights[i]));
  let homogQ: HomogeneousPole[];
  if (unknownCount === 0) {
    homogQ = [...homogP.slice(0, first), ...homogP.slice(last + 1)];
  } else {
    const leftFixed = homogP[first - 1];
    const rightFixed = homogP[last + 1];
    const rowCount = unknownCount + 1;
    const matrixA: number[][] = Array.from({ length: rowCount }, () => new Array<number>(unknownCount).fill(0));
    const rhs: HomogeneousPole[] = new Array<HomogeneousPole>(rowCount);
    for (let row = 0; row < rowCount; row++) {
      const m = first + row;
      const denom = knots[m + degree + 1] - knots[m];
      if (!Number.isFinite(denom) || denom <= 0) {
        ops.fail(removalCode, 'Degenerate knot span prevents knot removal');
      }
      const alpha = (target.targetKnot - knots[m]) / denom;
      const oneMinusAlpha = 1 - alpha;
      const targetVec: HomogeneousPole = [homogP[m][0], homogP[m][1], homogP[m][2], homogP[m][3]];
      if (row === 0) {
        for (let d = 0; d < 4; d++) targetVec[d] -= oneMinusAlpha * leftFixed[d];
      } else {
        matrixA[row][row - 1] = oneMinusAlpha;
      }
      if (row === rowCount - 1) {
        for (let d = 0; d < 4; d++) targetVec[d] -= alpha * rightFixed[d];
      } else {
        matrixA[row][row] = alpha;
      }
      rhs[row] = targetVec;
    }
    const interior = solveTinyHomogeneousLeastSquares(matrixA, rhs, unknownCount, ops, removalCode);
    homogQ = [...homogP.slice(0, first), ...interior, ...homogP.slice(last + 1)];
  }
  const nextPoints: Point[] = [];
  const nextWeights: number[] = [];
  for (const h of homogQ) {
    const decoded = fromHomogeneous(h, ops, removalCode);
    nextPoints.push(decoded.point);
    nextWeights.push(decoded.weight);
  }
  const nextKnots = [...knots.slice(0, r), ...knots.slice(r + 1)];
  return { knots: nextKnots, controlPoints: nextPoints, weights: nextWeights };
}

export function validateC0ChainStructure<C extends string>(
  degree: number,
  knots: readonly number[],
  poleCount: number,
  continuityCode: C,
  ops: EditFail<C>,
): { blocks: DistinctKnotBlock[]; spanCount: number } {
  const blocks = collectDistinctKnotBlocks(knots);
  if (
    blocks.length < 2 ||
    blocks[0].multiplicity !== degree + 1 ||
    blocks[blocks.length - 1].multiplicity !== degree + 1
  ) {
    ops.fail(continuityCode, 'End knots must remain clamped with multiplicity degree + 1');
  }
  for (let i = 1; i < blocks.length - 1; i++) {
    if (blocks[i].multiplicity !== degree) {
      ops.fail(
        continuityCode,
        'Degree operation requires a single Bezier span or exact C0-joined spans (interior knot multiplicity equal to degree)',
      );
    }
  }
  const spanCount = blocks.length - 1;
  if (poleCount !== spanCount * degree + 1) {
    ops.fail(continuityCode, 'Control pole count must equal spanCount * degree + 1 for C0 chains');
  }
  return { blocks, spanCount };
}

export function toC0ElevationBlocks(blocks: readonly DistinctKnotBlock[]): C0ElevationKnotBlock[] {
  return blocks.map((b, index) => ({
    index,
    value: b.value,
    originalFirstKnotIndex: b.startIndex,
    originalLastKnotIndex: b.endIndex,
    multiplicity: b.multiplicity,
  }));
}

export function reduceCurveC0OneDegreeStep<C extends string>(
  degree: number,
  knots: readonly number[],
  controlPoints: readonly Point[],
  weights: readonly number[],
  continuityCode: C,
  reductionCode: C,
  ops: EditFail<C>,
): { degree: number; knots: number[]; controlPoints: Point[]; weights: number[] } {
  const { blocks, spanCount } = validateC0ChainStructure(degree, knots, controlPoints.length, continuityCode, ops);
  const homogP = controlPoints.map((pt, i) => toHomogeneous(pt, weights[i]));
  const reducedHomog: HomogeneousPole[] = [];
  for (let s = 0; s < spanCount; s++) {
    const start = s * degree;
    const span = homogP.slice(start, start + degree + 1);
    let reducedSpan: HomogeneousPole[];
    if (degree === 2) {
      reducedSpan = [span[0], span[2]];
    } else {
      const nRows = degree - 1;
      const nCols = degree - 2;
      const matrixM: number[][] = Array.from({ length: nRows }, () => new Array<number>(nCols).fill(0));
      const rhs: HomogeneousPole[] = new Array<HomogeneousPole>(nRows);
      for (let r = 0; r < nRows; r++) {
        const k = r + 1;
        const alpha = k / degree;
        const beta = 1 - alpha;
        const targetVec: HomogeneousPole = [span[k][0], span[k][1], span[k][2], span[k][3]];
        if (r === 0) {
          for (let d = 0; d < 4; d++) targetVec[d] -= alpha * span[0][d];
        } else {
          matrixM[r][r - 1] = alpha;
        }
        if (r === nRows - 1) {
          for (let d = 0; d < 4; d++) targetVec[d] -= beta * span[degree][d];
        } else {
          matrixM[r][r] = beta;
        }
        rhs[r] = targetVec;
      }
      const interior = solveTinyHomogeneousLeastSquares(matrixM, rhs, nCols, ops, reductionCode);
      reducedSpan = [span[0], ...interior, span[degree]];
    }
    if (s === 0) reducedHomog.push(...reducedSpan);
    else reducedHomog.push(...reducedSpan.slice(1));
  }
  const nextDegree = degree - 1;
  const nextPoints: Point[] = [];
  const nextWeights: number[] = [];
  for (const h of reducedHomog) {
    const decoded = fromHomogeneous(h, ops, reductionCode);
    nextPoints.push(decoded.point);
    nextWeights.push(decoded.weight);
  }
  const nextKnots: number[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const mult = i === 0 || i === blocks.length - 1 ? nextDegree + 1 : nextDegree;
    for (let k = 0; k < mult; k++) nextKnots.push(blocks[i].value);
  }
  return { degree: nextDegree, knots: nextKnots, controlPoints: nextPoints, weights: nextWeights };
}

export function reElevateCurveC0ToDegree<C extends string>(
  curve: Curve,
  targetDegree: number,
  continuityCode: C,
  ops: EditFail<C>,
): Curve {
  let current = curve;
  while (current.degree < targetDegree) {
    const { blocks, spanCount } = validateC0ChainStructure(
      current.degree,
      current.knots,
      current.controlPoints.length,
      continuityCode,
      ops,
    );
    const maxCoord = Math.max(0, ...current.controlPoints.flatMap(p => p.map(v => Math.abs(v))));
    if (maxCoord <= CadNumericPolicy.coordinateAbs) {
      const res = elevateC0BezierChainCoefficientsTrusted(current, toC0ElevationBlocks(blocks));
      current = res.candidate;
      continue;
    }
    const p = current.degree;
    const q = p + 1;
    const homogP = current.controlPoints.map((pt, i) => toHomogeneous(pt, current.weights[i]));
    const outHomog: HomogeneousPole[] = [];
    for (let s = 0; s < spanCount; s++) {
      const span = homogP.slice(s * p, s * p + p + 1);
      const elevated: HomogeneousPole[] = [span[0]];
      for (let k = 1; k < q; k++) {
        const alpha = k / q;
        const beta = 1 - alpha;
        elevated.push([
          alpha * span[k - 1][0] + beta * span[k][0],
          alpha * span[k - 1][1] + beta * span[k][1],
          alpha * span[k - 1][2] + beta * span[k][2],
          alpha * span[k - 1][3] + beta * span[k][3],
        ]);
      }
      elevated.push(span[p]);
      if (s === 0) outHomog.push(...elevated);
      else outHomog.push(...elevated.slice(1));
    }
    const nextPoints: Point[] = [];
    const nextWeights: number[] = [];
    for (const h of outHomog) {
      const d = fromHomogeneous(h, ops, ops.codes.bound);
      nextPoints.push(d.point);
      nextWeights.push(d.weight);
    }
    const nextKnots: number[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const mult = i === 0 || i === blocks.length - 1 ? q + 1 : q;
      for (let k = 0; k < mult; k++) nextKnots.push(blocks[i].value);
    }
    current = {
      kind: 'curve',
      id: current.id,
      degree: q,
      knots: nextKnots,
      controlPoints: nextPoints,
      weights: nextWeights,
    };
  }
  return current;
}

export function stripCurveFromSurface(surface: Surface, axis: 'u' | 'v', stripIndex: number): Curve {
  if (axis === 'u') {
    return {
      kind: 'curve',
      id: `${surface.id}_strip_u_${stripIndex}`,
      degree: surface.degreeU,
      knots: [...surface.knotsU],
      controlPoints: surface.controlPoints.map(row => [...row[stripIndex]] as Point),
      weights: surface.weights.map(row => row[stripIndex]),
    };
  }
  return {
    kind: 'curve',
    id: `${surface.id}_strip_v_${stripIndex}`,
    degree: surface.degreeV,
    knots: [...surface.knotsV],
    controlPoints: surface.controlPoints[stripIndex].map(pt => [...pt] as Point),
    weights: [...surface.weights[stripIndex]],
  };
}

export function assembleSurfaceFromStrips(
  original: Surface,
  axis: 'u' | 'v',
  updatedAxisDegree: number,
  updatedAxisKnots: number[],
  stripResults: readonly { controlPoints: Point[]; weights: number[] }[],
): Surface {
  if (axis === 'u') {
    const nu = stripResults[0].controlPoints.length;
    const nv = stripResults.length;
    const controlPoints: Point[][] = Array.from({ length: nu }, (_, i) =>
      Array.from({ length: nv }, (__, j) => [...stripResults[j].controlPoints[i]] as Point),
    );
    const weights: number[][] = Array.from({ length: nu }, (_, i) =>
      Array.from({ length: nv }, (__, j) => stripResults[j].weights[i]),
    );
    return {
      kind: 'surface',
      id: original.id,
      degreeU: updatedAxisDegree,
      degreeV: original.degreeV,
      knotsU: updatedAxisKnots,
      knotsV: [...original.knotsV],
      controlPoints,
      weights,
    };
  }
  return {
    kind: 'surface',
    id: original.id,
    degreeU: original.degreeU,
    degreeV: updatedAxisDegree,
    knotsU: [...original.knotsU],
    knotsV: updatedAxisKnots,
    controlPoints: stripResults.map(s => s.controlPoints.map(pt => [...pt] as Point)),
    weights: stripResults.map(s => [...s.weights]),
  };
}



