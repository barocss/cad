import { runCancelableStepsAsync, withOperationCancel } from '../core/cancel.js';
import { CadPartError, CadPartLimits, stepSizeProblem, isRecord, resolvedDefinition, splitBodies, empty, planarBrep, FACET_EXPLODE_TRIANGLES, profiling, brepOf, exactVolume, faceVertices, facetTriangles, volumeOfSolid, affine, moveAll, sweepBrep } from './part-runtime.js';
import type { CadPartDim, CadPartAxis, CadPartPoint2, CadPartPoint3, CadPartLoopSegment, CadPartSketchPlane, CadPartFeature, CadPartDocument, CadPartErrorCode, CadPartOutput, CadPartOutputDiagnostic, CadPartCurveOutput, CadPartSnapshot, Solid, Part, Result, Frame, CadPartEvaluationOptions, CadPartFeatureProfile } from './part-types.js';
import { type Cache, withPartRuntime, isExactAdoptableBrep, type PartTrustedCheckpointExport, type HydrateCadPartFromCheckpointsResult, canonicalJsonString, makeDimResolvers, snapshotState, reevaluateTarget, deepFreeze } from './part-model-geometry-utils.js';
import { collectSnapshotOutputs } from './part-model-threads-holes.js';
import { admit, evaluateWithSteps, resolveSketchResult, type PendingFeatureMemo, featureMemoKey, commitFrozenDocument } from './part-model-checkpoints.js';
export { type ExactBrepCheckResult, isExactAdoptableBrep, type PartTrustedCheckpointPart, type PartTrustedCheckpoint, type PartTrustedCheckpointExport, type HydrateCadPartFromCheckpointsResult, exportPartTrustedCheckpoints, assertEvaluatedSnapshot, outputOf, saveCadPart, emptyCadPart, type Tools } from './part-model-geometry-utils.js';
export { boolean, massPropertiesOf, surfaceAreaOf, checkOutput, exportStl, flatPatternOf, type PartHelpers, cloneCurve, cloneSurface } from './part-model-threads-holes.js';

export {
  CadPartError, CadPartLimits, stepSizeProblem, isRecord, resolvedDefinition,
  splitBodies, empty, planarBrep, FACET_EXPLODE_TRIANGLES, FACET_PREVIEW_TRIANGLES,
  profiling, brepOf, exactVolume, faceVertices, obliqueHalf, facetTriangles,
  planarBoolean, volumeOfSolid, affine, moveAll, movedMass, sweepBrep,
} from './part-runtime.js';
export type { CadPartDim, CadPartAxis, CadPartPoint2, CadPartPoint3, CadPartLoopSegment, CadPartPathSegment, CadPartSketchPlane, CadPartPlaneAlongPathSource, CadPartCurvedFaceTarget, CadPartPlanarTarget, CadPartAxisSource, CadPartPointSource, CadPartSideTags, CadPartFeature, CadPartSheetK, CadPartDocument, CadPartLoftSection, CadPartSweepStep, CadPartFrameCorners, CadPartFrameNotch, CadPartFrameTrim, CadPartFrameOverride, CadPartFrameSegment, CadPartSection, CadPartErrorCode, CadPartBeadSharing, CadPartOutput, CadPartOutputDiagnostic, CadPartCurveOutput, CadPartSnapshot, Solid, Finish, Part, RackPlacement, GearPlacement, WormPlacement, BevelGearPlacement, SweepStep, Result, CadPartEvaluationOptions, CadPartProfileCalls, CadPartFeatureProfile } from './part-types.js';
export type { Frame, Cache };

/** Extract the internal Feature-DAG evaluation cache bound to an evaluated `CadPartSnapshot` for worker session reuse. */
export function snapshotCacheOf(snapshot: CadPartSnapshot): Cache | undefined {
  return snapshotState.get(snapshot)?.cache;
}

export function evaluateCadPart(input: CadPartDocument, previous?: Cache, options: CadPartEvaluationOptions = {}): CadPartSnapshot {
  return withPartRuntime(options, () =>
    withOperationCancel({ signal: options.signal, onProgress: options.onProgress }, () => {
      const steps = evaluateWithSteps(input, previous, options);
      let step = steps.next();
      while (!step.done) step = steps.next();
      return step.value;
    }),
  );
}

/**
 * Evaluate a part document asynchronously by yielding between feature steps so worker message loops
 * can process mid-flight cancellation without duplicating feature evaluation logic.
 */
export function evaluateCadPartAsync(
  input: CadPartDocument,
  previous?: Cache,
  options: CadPartEvaluationOptions = {},
  yieldTick: () => Promise<void> = () => Promise.resolve(),
): Promise<CadPartSnapshot> {
  return runCancelableStepsAsync(
    { signal: options.signal, onProgress: options.onProgress },
    () => evaluateWithSteps(input, previous, options),
    yieldTick,
    fn => withPartRuntime(options, fn),
  );
}

export function hydrateCadPartFromCheckpoints(
  input: CadPartDocument,
  exported: PartTrustedCheckpointExport,
  options: CadPartEvaluationOptions = {},
): HydrateCadPartFromCheckpointsResult {
  if (!exported || !exported.adoptable || !Array.isArray(exported.checkpoints)) {
    return { ok: false, reason: exported?.nonAdoptableReason ?? 'checkpoints-not-adoptable' };
  }
  let doc: CadPartDocument;
  try {
    doc = admit(input);
  } catch (err) {
    return { ok: false, reason: `document-admit-failed:${err instanceof Error ? err.message : String(err)}` };
  }
  if (exported.checkpoints.length !== doc.features.length) {
    return { ok: false, reason: 'feature-count-mismatch' };
  }

  const cache: Cache = new Map();
  const results = new Map<string, Result>();
  const featureRecords = new Map<string, { readonly memoKey: string; readonly inputDeps: readonly string[]; readonly result: Result }>();
  const pendingMemos: PendingFeatureMemo[] = [];
  const features: { id: string; kind: CadPartFeature['kind']; dependencies: string[] }[] = [];
  const reusedIds: string[] = [];

  for (let i = 0; i < doc.features.length; i++) {
    const f = doc.features[i] as CadPartFeature & Record<string, unknown>;
    const cp = exported.checkpoints[i];
    if (!cp || !cp.adoptable || cp.featureId !== f.id || cp.kind !== f.kind) {
      return { ok: false, reason: `checkpoint-mismatch:${f.id}` };
    }

    // Verify exact feature memo key for non-sketch features so any 1-byte parameter/STEP mismatch is rejected.
    if (f.kind !== 'sketch') {
      const expectedKey = featureMemoKey(f.id, f, doc, pendingMemos);
      if (cp.memoKey !== expectedKey) {
        return { ok: false, reason: `feature-memo-key-mismatch:${f.id}` };
      }
    }

    const depResults: Result[] = [];
    for (let d = 0; d < cp.inputDeps.length; d++) {
      const depRes = results.get(cp.inputDeps[d]);
      if (!depRes) return { ok: false, reason: `missing-dependency-result:${f.id}->${cp.inputDeps[d]}` };
      depResults.push(depRes);
    }

    let hydratedResult: Result;
    if (cp.resultKind === 'sketch') {
      if (!cp.sketch || cp.sketch.kind !== 'sketch') return { ok: false, reason: `missing-sketch-payload:${f.id}` };
      if (!cp.memoKey.startsWith('sketch:')) return { ok: false, reason: `sketch-memo-key-mismatch:${f.id}` };
      try {
        const parsedMemo = JSON.parse(cp.memoKey.slice('sketch:'.length));
        const cpCanonical = canonicalJsonString(cp.sketch);
        if (canonicalJsonString(parsedMemo) !== cpCanonical) {
          return { ok: false, reason: `sketch-memo-key-mismatch:${f.id}` };
        }
        // Validate directly against doc.features[i] so direct callers cannot adopt stale sketch geometry!
        const failHydrate = (code: CadPartErrorCode, detail: string): never => {
          throw new CadPartError(code, f.id, detail);
        };
        const { dim: dimH, xy: xyH, xyz: xyzH } = makeDimResolvers(doc.parameters, failHydrate);
        const expectedSketch = resolveSketchResult(
          f,
          f.id,
          doc,
          dimH,
          xyH,
          xyzH,
          (planeRef) => {
            if (typeof planeRef !== 'string') return failHydrate('REFERENCE', 'planeRef must name an earlier feature');
            const planeRes = results.get(planeRef);
            if (!planeRes || planeRes.kind !== 'plane') return failHydrate('REFERENCE', `planeRef: ${planeRef} is not a construction plane`);
            return planeRes.frame;
          },
          failHydrate,
        );
        if (canonicalJsonString(expectedSketch) !== cpCanonical) {
          return { ok: false, reason: `sketch-doc-mismatch:${f.id}` };
        }
      } catch {
        return { ok: false, reason: `sketch-memo-key-mismatch:${f.id}` };
      }
      hydratedResult = cp.sketch;
    } else if (cp.resultKind === 'plane') {
      if (!cp.plane || cp.plane.kind !== 'plane') return { ok: false, reason: `missing-plane-payload:${f.id}` };
      hydratedResult = cp.plane;
    } else if (cp.resultKind === 'curve') {
      if (!cp.curve || cp.curve.kind !== 'curve') return { ok: false, reason: `missing-curve-payload:${f.id}` };
      hydratedResult = cp.curve;
    } else {
      if (!Array.isArray(cp.parts)) return { ok: false, reason: `missing-solid-parts:${f.id}` };
      const hydratedParts: Part[] = [];
      for (let k = 0; k < cp.parts.length; k++) {
        const p = cp.parts[k];
        const exact = isExactAdoptableBrep(p?.brep);
        if (!exact.exact) return { ok: false, reason: `non-exact-hydrated-brep:${f.id}:${exact.reason ?? 'invalid'}` };
        hydratedParts.push({
          solid: { kind: 'brep', brep: p.brep },
          brep: p.brep,
          ...(p.cosmeticThreads?.length ? { cosmeticThreads: p.cosmeticThreads } : {}),
        });
      }
      hydratedResult = { kind: 'solid', parts: hydratedParts };
    }

    results.set(f.id, hydratedResult);
    features.push({ id: f.id, kind: f.kind, dependencies: [...cp.dependencies] });
    if (f.kind !== 'sketch') reusedIds.push(f.id);
    const list = cache.get(cp.memoKey);
    if (list) list.push({ deps: depResults, result: hydratedResult });
    else cache.set(cp.memoKey, [{ deps: depResults, result: hydratedResult }]);
    featureRecords.set(f.id, { memoKey: cp.memoKey, inputDeps: [...cp.inputDeps], result: hydratedResult });
  }

  const consumed = new Map<string, Set<number> | 'all'>();
  for (const [fid, used] of Object.entries(exported.consumed ?? {})) {
    consumed.set(fid, used === 'all' ? 'all' : new Set(used));
  }

  const { outputs, curveOutputs } = collectSnapshotOutputs(doc.features, results, consumed);

  const snapshot: CadPartSnapshot = {
    document: commitFrozenDocument(doc, pendingMemos),
    outputs: Object.freeze(outputs),
    ...(curveOutputs.length ? { curves: Object.freeze(curveOutputs) } : {}),
    features: deepFreeze(features),
    recomputation: deepFreeze({ evaluated: [], reused: reusedIds }),
  };
  snapshotState.set(snapshot, { cache, featureRecords, consumed, ...(options ? { options } : {}) });
  return { ok: true, snapshot: Object.freeze(snapshot) };
}

/**
 * A snapshot evaluated again: with new parameter values (`parameters`, each one the document declares), or another
 * document (`document`); every feature whose resolved definition is unchanged is reused.
 */
export function reevaluate(snapshot: CadPartSnapshot, change: { readonly parameters: Readonly<Record<string, number>> } | { readonly document: CadPartDocument }, options?: CadPartEvaluationOptions): CadPartSnapshot {
  const target = reevaluateTarget(snapshot, change, options);
  return evaluateCadPart(target.doc, target.cache, target.merged);
}

/**
 * Asynchronous counterpart to `reevaluate` that yields between feature steps via `yieldTick`.
 */
export function reevaluateAsync(
  snapshot: CadPartSnapshot,
  change: { readonly parameters: Readonly<Record<string, number>> } | { readonly document: CadPartDocument },
  options?: CadPartEvaluationOptions,
  yieldTick?: () => Promise<void>,
): Promise<CadPartSnapshot> {
  const target = reevaluateTarget(snapshot, change, options);
  return evaluateCadPartAsync(target.doc, target.cache, target.merged, yieldTick);
}

/** Parses and evaluates a saved part document. */
export function loadCadPart(text: string): CadPartSnapshot {
  if (typeof text !== 'string' || text.length > CadPartLimits.fileBytes) throw new CadPartError('FORMAT', null, 'a part document of at most 4 MiB is required');
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new CadPartError('FORMAT', null, 'malformed JSON'); }
  return evaluateCadPart(parsed as CadPartDocument);
}
