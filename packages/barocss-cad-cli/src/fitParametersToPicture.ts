import type { PictureViewId } from '@barocss/cad-agent/views';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { buildParameterUsedByIndex, parameterUsages, withParameters } from '@barocss/cad-model/engine/parameters';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { checkDocument } from './check.ts';
import {
  comparePictureAgainstModel,
  type BinaryMaskInput,
  type ComparePictureOptions,
  type PictureAlignMode,
  type SegmentationMode,
} from './comparePicture.ts';
import type {
  PhotoPartBlocker,
  PhotoToPartCorpusCaseSpec,
  PhotoToPartReconstructorFn,
  RenderedReferencePhoto,
} from './photoToPartEval.ts';
import { roundNum } from './refusal.ts';
import { buildDocSnapshot } from './snapshot.ts';

export const FIT_PARAMETERS_SCHEMA = 'barocss-cad-fit-parameters' as const;
export const FIT_PARAMETERS_VERSION = 1 as const;
export const DEFAULT_PASS1_MIN_SILHOUETTE_IOU = 0.85;

export type FitOptimizationPass = 1 | 2;

export interface FitParameterSpec {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly initial?: number;
  /** Pass 1 = outer blockout dimensions; Pass 2 = internal bosses, bores, holes, fillets (default: 1). */
  readonly pass?: FitOptimizationPass;
  readonly initialStepFraction?: number;
  readonly minStepMm?: number;
}

export interface FitReferenceViewTarget {
  readonly id?: string;
  readonly referenceBytes: Uint8Array;
  readonly view?: PictureViewId;
  readonly camera?: ComparePictureOptions['camera'];
  readonly weight?: number;
  readonly alignMode?: PictureAlignMode;
  readonly threshold?: number;
  readonly segmentationMode?: SegmentationMode;
  readonly backgroundColor?: readonly [number, number, number];
  readonly mask?: BinaryMaskInput;
  readonly diffOut?: string;
  readonly edgeOverlayOut?: string;
}

export interface FitParametersToPictureOptions {
  readonly parameters: readonly FitParameterSpec[];
  readonly referenceBytes?: Uint8Array;
  readonly view?: PictureViewId;
  readonly camera?: ComparePictureOptions['camera'];
  readonly alignMode?: PictureAlignMode;
  readonly diffOut?: string;
  readonly edgeOverlayOut?: string;
  readonly views?: readonly FitReferenceViewTarget[];
  readonly renderSize?: number;
  readonly padding?: number;
  readonly minPass1IoU?: number;
  readonly maxIterationsPerPass?: number;
  readonly allowPass2OnGateFail?: boolean;
}

export interface FitViewEvaluationSummary {
  readonly id: string;
  readonly view: string;
  readonly weight: number;
  readonly silhouetteIoU: number;
  readonly normalizedEdgeChamfer: number;
  readonly aspectRatioMatch: number;
  readonly rawBboxIoU: number;
  readonly innerOuterEdgeChamferPx: number;
  readonly within2PxRatio: number;
  readonly chromaEdgeChamferPx: number | null;
  readonly chromaWithin2PxRatio: number | null;
  readonly diffOut?: string;
  readonly diffImageSha256?: string;
  readonly edgeOverlayOut?: string;
  readonly edgeOverlaySha256?: string;
}

export interface FitAggregateMetrics {
  readonly meanSilhouetteIoU: number;
  readonly compareError: number;
  readonly meanNormalizedEdgeChamfer: number;
  readonly meanAspectRatioMatch: number;
  readonly meanRawBboxIoU: number;
  readonly meanInnerOuterEdgeChamferPx: number;
  readonly meanWithin2PxRatio: number;
  readonly pass1Loss: number;
  readonly pass2Loss: number;
  readonly volumeMm3: number | null;
}

export interface FitIterationTraceEntry {
  readonly pass: FitOptimizationPass;
  readonly iteration: number;
  readonly maxStepMm: number;
  readonly loss: number;
  readonly meanSilhouetteIoU: number;
  readonly meanWithin2PxRatio: number;
  readonly parameters: Readonly<Record<string, number>>;
}

export interface FitParametersToPictureReport {
  readonly schema: typeof FIT_PARAMETERS_SCHEMA;
  readonly version: typeof FIT_PARAMETERS_VERSION;
  readonly ok: true;
  readonly completed: boolean;
  readonly pass1GatePassed: boolean;
  readonly pass2Executed: boolean;
  readonly minPass1IoU: number;
  readonly renderSize: number;
  readonly doc: StudioDoc;
  readonly revision: string;
  readonly digest: string;
  readonly initialParameters: Readonly<Record<string, number>>;
  readonly pass1Parameters: Readonly<Record<string, number>>;
  readonly fittedParameters: Readonly<Record<string, number>>;
  readonly initialMetrics: FitAggregateMetrics;
  readonly pass1Metrics: FitAggregateMetrics;
  readonly finalMetrics: FitAggregateMetrics;
  readonly views: readonly FitViewEvaluationSummary[];
  readonly evaluations: number;
  readonly cacheHits: number;
  readonly rejectedInvalidCandidates: number;
  readonly blocker?: PhotoPartBlocker;
  readonly notes: readonly string[];
  readonly trace: readonly FitIterationTraceEntry[];
}

interface FitPicInternalParamSpec {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly initial: number;
  readonly pass: FitOptimizationPass;
  readonly initialStepFraction: number;
  readonly minStepMm: number;
}

interface FitPicInternalViewTarget {
  readonly id: string;
  readonly referenceBytes: Uint8Array;
  readonly view?: PictureViewId;
  readonly camera?: ComparePictureOptions['camera'];
  readonly weight: number;
  readonly alignMode: PictureAlignMode;
  readonly threshold?: number;
  readonly segmentationMode?: SegmentationMode;
  readonly backgroundColor?: readonly [number, number, number];
  readonly mask?: BinaryMaskInput;
  readonly diffOut?: string;
  readonly edgeOverlayOut?: string;
}

interface FitPicInternalCandidateEval {
  readonly valid: boolean;
  readonly doc?: StudioDoc;
  readonly geometryDigest?: string;
  readonly metrics?: FitAggregateMetrics;
  readonly views?: readonly FitViewEvaluationSummary[];
}

interface FitPicInternalEvalContext {
  readonly baseDoc: StudioDoc;
  readonly paramNames: readonly string[];
  readonly views: readonly FitPicInternalViewTarget[];
  readonly renderSize: number;
  readonly padding: number;
  readonly cache: Map<string, FitPicInternalCandidateEval>;
  evaluations: number;
  cacheHits: number;
  rejectedInvalidCandidates: number;
}

const FIT_FORBIDDEN_PROP_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

function fitPicAssertSafeObject(
  rootValue: unknown,
  rootLabel: string,
  visited: WeakSet<object> = new WeakSet<object>(),
): void {
  if (typeof rootValue !== 'object' || rootValue === null || rootValue instanceof Uint8Array) {
    return;
  }
  if (visited.has(rootValue)) return;
  visited.add(rootValue);
  const ownKeys = Object.getOwnPropertyNames(rootValue);
  for (let i = 0; i < ownKeys.length; i++) {
    const prop = ownKeys[i];
    if (FIT_FORBIDDEN_PROP_NAMES.has(prop)) {
      throw new RangeError(`${rootLabel}.${prop} is a forbidden prototype-polluting key`);
    }
    const nested = (rootValue as Record<string, unknown>)[prop];
    if (typeof nested === 'object' && nested !== null && !(nested instanceof Uint8Array)) {
      fitPicAssertSafeObject(nested, `${rootLabel}.${prop}`, visited);
    }
  }
}

function fitPicClampParam(rawVal: number, lower: number, upper: number): number {
  return roundNum(Math.min(upper, Math.max(lower, rawVal)), 4);
}

function fitPicBuildCacheKey(
  orderedNames: readonly string[],
  paramValues: Readonly<Record<string, number>>,
): string {
  const parts: string[] = [];
  for (let i = 0; i < orderedNames.length; i++) {
    const name = orderedNames[i];
    parts.push(`${name}=${roundNum(paramValues[name] ?? 0, 4)}`);
  }
  return parts.join('&');
}

function fitPicNormalizeParamSpecs(
  doc: StudioDoc,
  specs: readonly FitParameterSpec[],
): readonly FitPicInternalParamSpec[] {
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new RangeError('parameters must be a non-empty array of FitParameterSpec');
  }
  const docParams = doc.parameters ?? {};
  const usedBy = buildParameterUsedByIndex(doc);
  const seenNames = new Set<string>();
  const normalized: FitPicInternalParamSpec[] = [];

  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      throw new RangeError(`parameters[${i}] must be a plain object`);
    }
    if (typeof s.name !== 'string' || s.name.trim().length === 0) {
      throw new RangeError(`parameters[${i}].name must be a non-empty string`);
    }
    if (FIT_FORBIDDEN_PROP_NAMES.has(s.name)) {
      throw new RangeError(`parameters[${i}].name "${s.name}" is a forbidden prototype-polluting key`);
    }
    if (seenNames.has(s.name)) {
      throw new RangeError(`Duplicate parameter spec "${s.name}" at parameters[${i}]`);
    }
    if (!Object.hasOwn(docParams, s.name)) {
      throw new RangeError(`Parameter "${s.name}" does not exist in doc.parameters`);
    }
    const usage = usedBy[s.name];
    const isReferencedByGeometry =
      (usage !== undefined && usage.all.some(r => r.kind !== 'parameter')) ||
      parameterUsages(doc, s.name).length > 0;
    if (!isReferencedByGeometry) {
      throw new RangeError(
        `Parameter "${s.name}" is not referenced by any node in doc.nodes (or derived geometry expression) and cannot be optimized`,
      );
    }
    seenNames.add(s.name);

    if (
      typeof s.min !== 'number' ||
      !Number.isFinite(s.min) ||
      typeof s.max !== 'number' ||
      !Number.isFinite(s.max) ||
      s.min >= s.max
    ) {
      throw new RangeError(
        `parameters[${i}] ("${s.name}") bounds [${String(s.min)}, ${String(s.max)}] must be finite with min < max`,
      );
    }
    const pass: FitOptimizationPass = s.pass === undefined ? 1 : s.pass;
    if (pass !== 1 && pass !== 2) {
      throw new RangeError(`parameters[${i}].pass must be 1 or 2 (received ${String(s.pass)})`);
    }
    const fallbackInit = fitPicClampParam(Number(docParams[s.name]), s.min, s.max);
    const initial = s.initial === undefined ? fallbackInit : s.initial;
    if (typeof initial !== 'number' || !Number.isFinite(initial) || initial < s.min || initial > s.max) {
      throw new RangeError(`parameters[${i}].initial (${String(initial)}) must be finite within [${s.min}, ${s.max}]`);
    }
    const stepFrac = s.initialStepFraction === undefined ? 0.25 : s.initialStepFraction;
    if (typeof stepFrac !== 'number' || !Number.isFinite(stepFrac) || stepFrac <= 0 || stepFrac > 0.5) {
      throw new RangeError(`parameters[${i}].initialStepFraction must be in (0, 0.5]`);
    }
    const minStepMm = s.minStepMm === undefined ? 0.1 : s.minStepMm;
    if (typeof minStepMm !== 'number' || !Number.isFinite(minStepMm) || minStepMm <= 0) {
      throw new RangeError(`parameters[${i}].minStepMm must be a finite positive number`);
    }
    normalized.push({
      name: s.name,
      min: s.min,
      max: s.max,
      initial: roundNum(initial, 4),
      pass,
      initialStepFraction: stepFrac,
      minStepMm,
    });
  }
  return normalized;
}

function fitPicNormalizeViewTargets(
  options: FitParametersToPictureOptions,
): readonly FitPicInternalViewTarget[] {
  const defaultAlign: PictureAlignMode = options.alignMode ?? 'bbox-fit';
  if (defaultAlign !== 'bbox-fit' && defaultAlign !== 'pixel') {
    throw new RangeError(`alignMode must be "bbox-fit" or "pixel" (received ${String(defaultAlign)})`);
  }

  if (options.views !== undefined) {
    if (!Array.isArray(options.views) || options.views.length === 0) {
      throw new RangeError('views must be a non-empty array when provided');
    }
    const out: FitPicInternalViewTarget[] = [];
    for (let idx = 0; idx < options.views.length; idx++) {
      const v = options.views[idx];
      if (!v || typeof v !== 'object' || !(v.referenceBytes instanceof Uint8Array) || v.referenceBytes.byteLength === 0) {
        throw new RangeError(`views[${idx}].referenceBytes must be a non-empty Uint8Array`);
      }
      const weight = v.weight === undefined ? 1 : v.weight;
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
        throw new RangeError(`views[${idx}].weight must be a finite positive number`);
      }
      const alignMode = v.alignMode ?? defaultAlign;
      if (alignMode !== 'bbox-fit' && alignMode !== 'pixel') {
        throw new RangeError(`views[${idx}].alignMode must be "bbox-fit" or "pixel"`);
      }
      out.push({
        id: typeof v.id === 'string' && v.id.trim() ? v.id.trim() : `view_${idx}`,
        referenceBytes: v.referenceBytes,
        ...(v.view ? { view: v.view } : !v.camera ? { view: 'isometric' as PictureViewId } : {}),
        ...(v.camera ? { camera: v.camera } : {}),
        weight,
        alignMode,
        ...(v.threshold !== undefined ? { threshold: v.threshold } : {}),
        ...(v.segmentationMode !== undefined ? { segmentationMode: v.segmentationMode } : {}),
        ...(v.backgroundColor !== undefined ? { backgroundColor: v.backgroundColor } : {}),
        ...(v.mask !== undefined ? { mask: v.mask } : {}),
        ...(v.diffOut ? { diffOut: v.diffOut } : {}),
        ...(v.edgeOverlayOut ? { edgeOverlayOut: v.edgeOverlayOut } : {}),
      });
    }
    return out;
  }

  if (!(options.referenceBytes instanceof Uint8Array) || options.referenceBytes.byteLength === 0) {
    throw new RangeError('Provide either `referenceBytes` or a non-empty `views` array');
  }
  return [
    {
      id: options.view ?? 'view_0',
      referenceBytes: options.referenceBytes,
      ...(options.view ? { view: options.view } : !options.camera ? { view: 'isometric' as PictureViewId } : {}),
      ...(options.camera ? { camera: options.camera } : {}),
      weight: 1,
      alignMode: defaultAlign,
      ...(options.diffOut ? { diffOut: options.diffOut } : {}),
      ...(options.edgeOverlayOut ? { edgeOverlayOut: options.edgeOverlayOut } : {}),
    },
  ];
}

async function fitPicEvaluateCandidate(
  ctx: FitPicInternalEvalContext,
  params: Readonly<Record<string, number>>,
): Promise<FitPicInternalCandidateEval> {
  const cacheKey = fitPicBuildCacheKey(ctx.paramNames, params);
  const hit = ctx.cache.get(cacheKey);
  if (hit) {
    ctx.cacheHits++;
    return hit;
  }

  ctx.evaluations++;
  let candDoc: StudioDoc;
  try {
    candDoc = withParameters(ctx.baseDoc, { ...params });
  } catch {
    // Reject parameter combinations that violate parameter update invariants
    ctx.rejectedInvalidCandidates++;
    const invalid: FitPicInternalCandidateEval = { valid: false };
    ctx.cache.set(cacheKey, invalid);
    return invalid;
  }

  const chk = await checkDocument(candDoc);
  const ev = evaluateDoc(candDoc, 0, 8, false);
  if (!chk.ok || chk.exitCode !== 0 || !ev.ok || ev.bodies.length === 0) {
    ctx.rejectedInvalidCandidates++;
    const invalid: FitPicInternalCandidateEval = { valid: false };
    ctx.cache.set(cacheKey, invalid);
    return invalid;
  }

  const diagPx = Math.hypot(ctx.renderSize, ctx.renderSize);
  let weightSum = 0;
  let iouAcc = 0;
  let normChamferAcc = 0;
  let aspectAcc = 0;
  let rawBboxAcc = 0;
  let innerOuterAcc = 0;
  let within2PxAcc = 0;
  let chromaLossAcc = 0;
  const viewSummaries: FitViewEvaluationSummary[] = [];

  for (let i = 0; i < ctx.views.length; i++) {
    const target = ctx.views[i];
    const cmp = await comparePictureAgainstModel(candDoc, ev.bodies, {
      referenceBytes: target.referenceBytes,
      ...(target.view ? { view: target.view } : {}),
      ...(target.camera ? { camera: target.camera } : {}),
      size: ctx.renderSize,
      padding: ctx.padding,
      alignMode: target.alignMode,
      ...(target.threshold !== undefined ? { threshold: target.threshold } : {}),
      ...(target.segmentationMode !== undefined ? { segmentationMode: target.segmentationMode } : {}),
      ...(target.backgroundColor !== undefined ? { backgroundColor: target.backgroundColor } : {}),
      ...(target.mask !== undefined ? { mask: target.mask } : {}),
    });

    const w = target.weight;
    weightSum += w;
    iouAcc += w * cmp.metrics.silhouetteIoU;
    normChamferAcc += w * cmp.metrics.normalizedEdgeChamfer;
    aspectAcc += w * cmp.metrics.aspectRatioMatch;
    rawBboxAcc += w * cmp.metrics.rawBboxIoU;
    innerOuterAcc += w * cmp.metrics.innerOuterEdgeChamferPx;
    within2PxAcc += w * cmp.metrics.within2PxRatio;

    if (cmp.metrics.chromaEdgeChamferPx !== null && cmp.metrics.chromaWithin2PxRatio !== null) {
      chromaLossAcc +=
        w * (0.8 * (cmp.metrics.chromaEdgeChamferPx / diagPx) + 0.3 * (1 - cmp.metrics.chromaWithin2PxRatio));
    }

    viewSummaries.push({
      id: target.id,
      view: cmp.view,
      weight: w,
      silhouetteIoU: cmp.metrics.silhouetteIoU,
      normalizedEdgeChamfer: cmp.metrics.normalizedEdgeChamfer,
      aspectRatioMatch: cmp.metrics.aspectRatioMatch,
      rawBboxIoU: cmp.metrics.rawBboxIoU,
      innerOuterEdgeChamferPx: cmp.metrics.innerOuterEdgeChamferPx,
      within2PxRatio: cmp.metrics.within2PxRatio,
      chromaEdgeChamferPx: cmp.metrics.chromaEdgeChamferPx,
      chromaWithin2PxRatio: cmp.metrics.chromaWithin2PxRatio,
    });
  }

  const meanSilhouetteIoU = roundNum(iouAcc / weightSum, 6);
  const meanNormalizedEdgeChamfer = roundNum(normChamferAcc / weightSum, 6);
  const meanAspectRatioMatch = roundNum(aspectAcc / weightSum, 6);
  const meanRawBboxIoU = roundNum(rawBboxAcc / weightSum, 6);
  const meanInnerOuterEdgeChamferPx = roundNum(innerOuterAcc / weightSum, 4);
  const meanWithin2PxRatio = roundNum(within2PxAcc / weightSum, 6);
  const meanChromaLoss = chromaLossAcc / weightSum;

  const pass1Loss = roundNum(
    1.0 * (1 - meanSilhouetteIoU) +
      1.5 * meanNormalizedEdgeChamfer +
      0.6 * (1 - meanAspectRatioMatch) +
      0.4 * (1 - meanRawBboxIoU) +
      0.25 * (meanInnerOuterEdgeChamferPx / diagPx),
    6,
  );

  const pass2Loss = roundNum(
    1.0 * (1 - meanSilhouetteIoU) +
      1.2 * meanNormalizedEdgeChamfer +
      0.4 * (1 - meanAspectRatioMatch) +
      2.2 * (meanInnerOuterEdgeChamferPx / diagPx) +
      0.75 * (1 - meanWithin2PxRatio) +
      meanChromaLoss,
    6,
  );

  const snap = buildDocSnapshot(candDoc);
  const geometryDigest = snap.bodies.map(b => b.sha256).join('|');
  const evaluated: FitPicInternalCandidateEval = {
    valid: true,
    doc: candDoc,
    geometryDigest,
    metrics: {
      meanSilhouetteIoU,
      compareError: roundNum(Math.max(0, 1 - meanSilhouetteIoU), 6),
      meanNormalizedEdgeChamfer,
      meanAspectRatioMatch,
      meanRawBboxIoU,
      meanInnerOuterEdgeChamferPx,
      meanWithin2PxRatio,
      pass1Loss,
      pass2Loss,
      volumeMm3: snap.totals.volumeMm3,
    },
    views: viewSummaries,
  };
  ctx.cache.set(cacheKey, evaluated);
  return evaluated;
}

/**
 * Renders diff / edge-overlay artifact PNGs for the already-selected final candidate
 * without incrementing `ctx.evaluations`, `ctx.cacheHits`, or mutating the candidate cache.
 */
async function fitPicRenderFinalArtifacts(
  ctx: FitPicInternalEvalContext,
  finalEval: FitPicInternalCandidateEval,
): Promise<readonly FitViewEvaluationSummary[]> {
  const doc = finalEval.doc!;
  const baseViews = finalEval.views!;
  const ev = evaluateDoc(doc, 0, 8, false);
  if (!ev.ok || ev.bodies.length === 0) {
    return baseViews;
  }

  const updatedViews: FitViewEvaluationSummary[] = [];
  for (let i = 0; i < ctx.views.length; i++) {
    const target = ctx.views[i];
    const existing = baseViews[i];
    if (!target.diffOut && !target.edgeOverlayOut) {
      updatedViews.push(existing);
      continue;
    }
    const cmp = await comparePictureAgainstModel(doc, ev.bodies, {
      referenceBytes: target.referenceBytes,
      ...(target.view ? { view: target.view } : {}),
      ...(target.camera ? { camera: target.camera } : {}),
      size: ctx.renderSize,
      padding: ctx.padding,
      alignMode: target.alignMode,
      ...(target.threshold !== undefined ? { threshold: target.threshold } : {}),
      ...(target.segmentationMode !== undefined ? { segmentationMode: target.segmentationMode } : {}),
      ...(target.backgroundColor !== undefined ? { backgroundColor: target.backgroundColor } : {}),
      ...(target.mask !== undefined ? { mask: target.mask } : {}),
      ...(target.diffOut ? { diffOut: target.diffOut } : {}),
      ...(target.edgeOverlayOut ? { edgeOverlayOut: target.edgeOverlayOut } : {}),
    });
    updatedViews.push({
      ...existing,
      ...(cmp.diffOut ? { diffOut: cmp.diffOut } : {}),
      ...(cmp.diffImageSha256 ? { diffImageSha256: cmp.diffImageSha256 } : {}),
      ...(cmp.edgeOverlayOut ? { edgeOverlayOut: cmp.edgeOverlayOut } : {}),
      ...(cmp.edgeOverlaySha256 ? { edgeOverlaySha256: cmp.edgeOverlaySha256 } : {}),
    });
  }
  return updatedViews;
}

function fitPicSelectPassLoss(metrics: FitAggregateMetrics, pass: FitOptimizationPass): number {
  return pass === 1 ? metrics.pass1Loss : metrics.pass2Loss;
}

async function fitPicRunHookeJeevesPass(
  ctx: FitPicInternalEvalContext,
  activeSpecs: readonly FitPicInternalParamSpec[],
  startParams: Readonly<Record<string, number>>,
  startEval: FitPicInternalCandidateEval,
  pass: FitOptimizationPass,
  maxIterations: number,
  trace: FitIterationTraceEntry[],
  notes: string[],
  inertParams: Set<string>,
  minSilhouetteIoUFloor?: number,
): Promise<{ readonly params: Record<string, number>; readonly evaluated: FitPicInternalCandidateEval }> {
  let baseParams: Record<string, number> = { ...startParams };
  let baseEval = startEval;
  const meetsFloor = (metrics: FitAggregateMetrics): boolean =>
    minSilhouetteIoUFloor === undefined || metrics.meanSilhouetteIoU >= minSilhouetteIoUFloor;

  const steps = new Map<string, number>();
  for (let i = 0; i < activeSpecs.length; i++) {
    const s = activeSpecs[i];
    const frac = pass === 2 && s.pass === 1 ? s.initialStepFraction * 0.25 : s.initialStepFraction;
    steps.set(s.name, Math.max(s.minStepMm, (s.max - s.min) * frac));
  }

  for (let iter = 1; iter <= maxIterations; iter++) {
    let workingParams: Record<string, number> = { ...baseParams };
    let workingEval = baseEval;
    let improved = false;

    for (let i = 0; i < activeSpecs.length; i++) {
      const spec = activeSpecs[i];
      if (inertParams.has(spec.name)) continue;
      const step = steps.get(spec.name)!;
      let bestAxisParams = workingParams;
      let bestAxisEval = workingEval;
      let bestAxisLoss = fitPicSelectPassLoss(workingEval.metrics!, pass);
      let validProbesOnAxis = 0;
      let geometryChangedOnAxis = 0;

      for (const dir of [1, -1] as const) {
        const candVal = fitPicClampParam(workingParams[spec.name] + dir * step, spec.min, spec.max);
        if (Math.abs(candVal - workingParams[spec.name]) < 1e-6) continue;
        const candParams = { ...workingParams, [spec.name]: candVal };
        const candEval = await fitPicEvaluateCandidate(ctx, candParams);
        if (!candEval.valid || !candEval.metrics) continue;
        validProbesOnAxis++;
        if (candEval.geometryDigest !== workingEval.geometryDigest) {
          geometryChangedOnAxis++;
        }
        if (!meetsFloor(candEval.metrics)) continue;
        const candLoss = fitPicSelectPassLoss(candEval.metrics, pass);
        if (candLoss < bestAxisLoss - 1e-6) {
          bestAxisLoss = candLoss;
          bestAxisParams = candParams;
          bestAxisEval = candEval;
        }
      }

      if (iter === 1 && validProbesOnAxis > 0 && geometryChangedOnAxis === 0) {
        inertParams.add(spec.name);
        notes.push(
          `Parameter "${spec.name}" produced identical geometry digest across step probes in Pass ${pass}; skipped further probes.`,
        );
      }

      if (bestAxisEval !== workingEval) {
        workingParams = bestAxisParams;
        workingEval = bestAxisEval;
        improved = true;
      }
    }

    if (improved) {
      const patternParams: Record<string, number> = { ...workingParams };
      let moved = false;
      for (let i = 0; i < activeSpecs.length; i++) {
        const spec = activeSpecs[i];
        const delta = workingParams[spec.name] - baseParams[spec.name];
        if (Math.abs(delta) > 1e-6) {
          const jumped = fitPicClampParam(workingParams[spec.name] + delta, spec.min, spec.max);
          if (Math.abs(jumped - workingParams[spec.name]) > 1e-6) {
            patternParams[spec.name] = jumped;
            moved = true;
          }
        }
      }
      if (moved) {
        const patternEval = await fitPicEvaluateCandidate(ctx, patternParams);
        if (
          patternEval.valid &&
          patternEval.metrics &&
          meetsFloor(patternEval.metrics) &&
          fitPicSelectPassLoss(patternEval.metrics, pass) < fitPicSelectPassLoss(workingEval.metrics!, pass) - 1e-6
        ) {
          workingParams = patternParams;
          workingEval = patternEval;
        }
      }

      baseParams = workingParams;
      baseEval = workingEval;
    } else {
      let anyAboveMin = false;
      for (let i = 0; i < activeSpecs.length; i++) {
        const spec = activeSpecs[i];
        if (inertParams.has(spec.name)) continue;
        const nextStep = steps.get(spec.name)! * 0.5;
        steps.set(spec.name, nextStep);
        if (nextStep >= spec.minStepMm - 1e-9) anyAboveMin = true;
      }
      if (!anyAboveMin) break;
    }

    let maxStep = 0;
    for (const v of steps.values()) {
      if (v > maxStep) maxStep = v;
    }
    trace.push({
      pass,
      iteration: iter,
      maxStepMm: roundNum(maxStep, 4),
      loss: fitPicSelectPassLoss(baseEval.metrics!, pass),
      meanSilhouetteIoU: baseEval.metrics!.meanSilhouetteIoU,
      meanWithin2PxRatio: baseEval.metrics!.meanWithin2PxRatio,
      parameters: { ...baseParams },
    });

    if (fitPicSelectPassLoss(baseEval.metrics!, pass) <= 1e-6) break;
  }

  return { params: baseParams, evaluated: baseEval };
}

/**
 * Closed-loop Pass 1 (outer silhouette blockout IoU gate) -> Pass 2 (1px RGB + R-B chroma inner/outer edge lock)
 * parametric B-Rep dimension optimizer against single-view or multi-view reference photos.
 */
export async function fitParametersToPicture(
  doc: StudioDoc,
  options: FitParametersToPictureOptions,
): Promise<FitParametersToPictureReport> {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.nodes)) {
    throw new RangeError('doc must be a valid StudioDoc');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('options must be a plain object');
  }
  fitPicAssertSafeObject(doc, 'doc');
  fitPicAssertSafeObject(options, 'options');

  const renderSize = options.renderSize ?? 160;
  if (typeof renderSize !== 'number' || !Number.isInteger(renderSize) || renderSize < 64 || renderSize > 1024) {
    throw new RangeError(`renderSize must be an integer in [64, 1024] (received ${String(renderSize)})`);
  }
  const padding = options.padding ?? Math.max(12, Math.round(renderSize * 0.06));
  if (typeof padding !== 'number' || !Number.isInteger(padding) || padding < 0 || padding * 2 >= renderSize) {
    throw new RangeError('padding must be a non-negative integer < renderSize / 2');
  }
  const minPass1IoU = options.minPass1IoU ?? DEFAULT_PASS1_MIN_SILHOUETTE_IOU;
  if (typeof minPass1IoU !== 'number' || !Number.isFinite(minPass1IoU) || minPass1IoU <= 0 || minPass1IoU > 1) {
    throw new RangeError(`minPass1IoU must be in (0, 1] (received ${String(minPass1IoU)})`);
  }
  const maxIterationsPerPass = options.maxIterationsPerPass ?? 24;
  if (
    typeof maxIterationsPerPass !== 'number' ||
    !Number.isInteger(maxIterationsPerPass) ||
    maxIterationsPerPass < 1 ||
    maxIterationsPerPass > 200
  ) {
    throw new RangeError('maxIterationsPerPass must be an integer in [1, 200]');
  }

  const specs = fitPicNormalizeParamSpecs(doc, options.parameters);
  const views = fitPicNormalizeViewTargets(options);
  const paramNames: string[] = [];
  const initialParameters: Record<string, number> = {};
  const pass1Specs: FitPicInternalParamSpec[] = [];
  const pass2Specs: FitPicInternalParamSpec[] = [];

  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    paramNames.push(s.name);
    initialParameters[s.name] = s.initial;
    if (s.pass === 1) pass1Specs.push(s);
    else pass2Specs.push(s);
  }

  const ctx: FitPicInternalEvalContext = {
    baseDoc: doc,
    paramNames,
    views,
    renderSize,
    padding,
    cache: new Map<string, FitPicInternalCandidateEval>(),
    evaluations: 0,
    cacheHits: 0,
    rejectedInvalidCandidates: 0,
  };

  const initialEval = await fitPicEvaluateCandidate(ctx, initialParameters);
  if (!initialEval.valid || !initialEval.metrics || !initialEval.doc) {
    throw new RangeError('Initial parameter configuration failed strict B-Rep check or produced 0 solid bodies');
  }

  const trace: FitIterationTraceEntry[] = [];
  const notes: string[] = [];
  const inertParams = new Set<string>();
  let pass1Params: Record<string, number> = { ...initialParameters };
  let pass1Eval = initialEval;

  if (pass1Specs.length > 0) {
    const p1 = await fitPicRunHookeJeevesPass(
      ctx,
      pass1Specs,
      initialParameters,
      initialEval,
      1,
      maxIterationsPerPass,
      trace,
      notes,
      inertParams,
    );
    pass1Params = p1.params;
    pass1Eval = p1.evaluated;
  }

  const pass1GatePassed = pass1Eval.metrics!.meanSilhouetteIoU >= minPass1IoU;
  let blocker: PhotoPartBlocker | undefined;

  if (!pass1GatePassed) {
    blocker = pass1Eval.metrics!.meanAspectRatioMatch < 0.92 ? 'dimension_estimation' : 'visual_mismatch';
    notes.push(
      `Pass 1 silhouetteIoU=${pass1Eval.metrics!.meanSilhouetteIoU} did not reach minPass1IoU=${minPass1IoU}.`,
    );
  }

  let finalParams = pass1Params;
  let finalEval = pass1Eval;
  let pass2Executed = false;

  if (pass1GatePassed || options.allowPass2OnGateFail === true) {
    pass2Executed = true;
    const orderedPass2Specs: readonly FitPicInternalParamSpec[] = [...pass2Specs, ...pass1Specs];
    const p2 = await fitPicRunHookeJeevesPass(
      ctx,
      orderedPass2Specs,
      pass1Params,
      pass1Eval,
      2,
      maxIterationsPerPass,
      trace,
      notes,
      inertParams,
      pass1GatePassed ? minPass1IoU : undefined,
    );
    if (pass1GatePassed && p2.evaluated.metrics!.meanSilhouetteIoU < minPass1IoU) {
      notes.push(
        `Pass 2 candidate regressed silhouetteIoU=${p2.evaluated.metrics!.meanSilhouetteIoU} below minPass1IoU=${minPass1IoU}; kept Pass 1 parameters.`,
      );
    } else {
      finalParams = p2.params;
      finalEval = p2.evaluated;
    }
  }

  let needsArtifacts = false;
  for (let i = 0; i < views.length; i++) {
    if (views[i].diffOut || views[i].edgeOverlayOut) {
      needsArtifacts = true;
      break;
    }
  }
  const finalViews = needsArtifacts ? await fitPicRenderFinalArtifacts(ctx, finalEval) : finalEval.views!;

  const finalGatePassed = finalEval.metrics!.meanSilhouetteIoU >= minPass1IoU;
  if (finalGatePassed) blocker = undefined;
  else if (!blocker) blocker = 'visual_mismatch';

  const finalDoc = finalEval.doc!;
  return {
    schema: FIT_PARAMETERS_SCHEMA,
    version: FIT_PARAMETERS_VERSION,
    ok: true,
    completed: finalGatePassed,
    pass1GatePassed,
    pass2Executed,
    minPass1IoU,
    renderSize,
    doc: finalDoc,
    revision: revisionOf(finalDoc),
    digest: digestOf(finalDoc),
    initialParameters,
    pass1Parameters: pass1Params,
    fittedParameters: finalParams,
    initialMetrics: initialEval.metrics!,
    pass1Metrics: pass1Eval.metrics!,
    finalMetrics: finalEval.metrics!,
    views: finalViews,
    evaluations: ctx.evaluations,
    cacheHits: ctx.cacheHits,
    rejectedInvalidCandidates: ctx.rejectedInvalidCandidates,
    ...(blocker ? { blocker } : {}),
    notes,
    trace,
  };
}

/**
 * Wraps `fitParametersToPicture` as a `PhotoToPartReconstructorFn` pluggable directly into `runPhotoToPartCorpus`.
 */
export function createFittedPhotoReconstructor(
  buildTemplate: (spec: PhotoToPartCorpusCaseSpec) => {
    readonly doc: StudioDoc;
    readonly parameters: readonly FitParameterSpec[];
  },
  options?: {
    readonly alignMode?: PictureAlignMode;
    readonly minPass1IoU?: number;
    readonly maxIterationsPerPass?: number;
  },
): PhotoToPartReconstructorFn {
  return async (spec: PhotoToPartCorpusCaseSpec, referencePhoto: RenderedReferencePhoto) => {
    const tpl = buildTemplate(spec);
    const fitted = await fitParametersToPicture(tpl.doc, {
      parameters: tpl.parameters,
      referenceBytes: referencePhoto.bytes,
      view: spec.view,
      renderSize: referencePhoto.width,
      alignMode: options?.alignMode ?? 'bbox-fit',
      minPass1IoU: options?.minPass1IoU ?? DEFAULT_PASS1_MIN_SILHOUETTE_IOU,
      maxIterationsPerPass: options?.maxIterationsPerPass ?? 24,
    });
    return {
      doc: fitted.doc,
      ...(fitted.blocker ? { explicitBlocker: fitted.blocker } : {}),
      notes: fitted.notes,
    };
  };
}
