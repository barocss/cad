import { BrepError, type Brep, type BrepCheckReport, brepInput, brepGeometry, checkBrepStrict } from '../../brep/brep-core.js';
import { BarocssError, type KernelDiagnostic, kernelDiagnosticOf, makeDiagnostic } from '../../core/barocss-error.js';
import { isAbortError, withOperationDeadline, type OperationDeadline } from '../../core/cancel.js';
import { transformBrep } from '../../brep/brep-transform.js';
import { attachOperationLineage } from '../../brep/brep-lineage.js';
import { linearToleranceMM } from '../../numeric-policy.js';
import { finishBrepEdges } from '../edge-finish.js';
import {
  type FilletOverflowStrategy,
  type ResilientFilletOptions,
  type SkippedFilletEdge,
  RESILIENT_FILLET_BUDGET_MS,
  RESILIENT_FILLET_STRATEGY_BUDGET_MS,
  type ResilientFilletResult,
} from './types.js';
import { canonicalFacePairKey, rolloverSafeVolume } from './topology.js';
import { healPostBooleanFilletChains } from './chain-heal.js';
import { analyzeFilletOverflow } from './overflow-analysis.js';
import {
  hasValidClosedSolidShells,
  validateFilletSolid,
  resolveWaveEdgesOnBody,
  tryConsumeNarrowFacesAndRefillet,
} from './defeature-refillet.js';

export function filletEdgesResilient(
  body: Brep,
  edgeNames: readonly string[],
  radiusMM: number,
  options: ResilientFilletOptions = {},
): ResilientFilletResult {
  const budgetMs = options.budgetMs ?? RESILIENT_FILLET_BUDGET_MS;
  if (!(typeof budgetMs === 'number' && budgetMs > 0)) {
    brepInput(`PARAMETER: budgetMs must be a positive number of milliseconds (got ${String(budgetMs)})`);
  }
  return withOperationDeadline(budgetMs, deadline => {
    try {
      return filletEdgesResilientWithin(body, edgeNames, radiusMM, options, deadline);
    } catch (err) {
      // A real caller cancel stays an abort; our own budget running out becomes a typed refusal (#5303).
      if (!isAbortError(err) || deadline.outerAborted()) throw err;
      brepGeometry(`CAPABILITY: [FILLET_BUDGET_EXCEEDED] resilient fillet of ${+radiusMM.toFixed(6)} mm on [${edgeNames.join(', ')}] exceeded its ${deadline.budgetMs} ms budget`,
        undefined,
        undefined,
        makeDiagnostic('FILLET_BUDGET_EXCEEDED', [...edgeNames], 'Reduce the fillet radius, select fewer edges, or fillet the interacting edge chains in separate features.', radiusMM, undefined, 'mm', undefined, { budgetMs: deadline.budgetMs }),
      );
    }
  });
}

/**
 * One full-selection strategy attempt under a nested sub-budget: when only the sub-budget runs out the attempt
 * fails with a typed `[FILLET_BUDGET_EXCEEDED]` refusal (recorded as the strategy's error) so the ladder moves on;
 * the total budget or a caller cancel still propagates as an abort (#5303).
 */
export function withinStrategyBudget<T>(deadline: OperationDeadline, label: string, fn: () => T): T {
  const subBudget = Math.min(RESILIENT_FILLET_STRATEGY_BUDGET_MS, deadline.remainingMs());
  try {
    return withOperationDeadline(subBudget, () => fn());
  } catch (err) {
    if (!isAbortError(err) || deadline.outerAborted() || deadline.expired()) throw err;
    brepGeometry(`CAPABILITY: [FILLET_BUDGET_EXCEEDED] ${label} fillet attempt exceeded its ${+subBudget.toFixed(0)} ms strategy budget`,
      undefined,
      undefined,
      makeDiagnostic('FILLET_BUDGET_EXCEEDED', undefined, undefined, undefined, undefined, undefined, undefined, { budgetMs: +subBudget.toFixed(0), strategy: label }),
    );
  }
}

export function filletEdgesResilientWithin(
  body: Brep,
  edgeNames: readonly string[],
  radiusMM: number,
  options: ResilientFilletOptions,
  deadline: OperationDeadline,
): ResilientFilletResult {
  if (!hasValidClosedSolidShells(body)) {
    brepGeometry('CAPABILITY: filletEdgesResilient requires a single closed solid body');
  }
  if (!(Number.isFinite(radiusMM) && radiusMM > 0)) {
    brepInput(`PARAMETER: fillet radius must be a finite positive number (got ${radiusMM})`,
      undefined,
      undefined,
      {
        diagnosticCode: 'INVALID_RADIUS',
        entityIds: [...edgeNames],
        ...(Number.isFinite(radiusMM) ? { measured: radiusMM } : {}),
        unit: 'mm',
        recoveryHint: 'Provide a finite positive fillet radius in millimetres.',
      },
    );
  }
  if (edgeNames.length === 0) {
    brepInput('SELECTION: select at least one edge to fillet');
  }

  // Scale-invariant normalization for extreme micro (< 1 mm) or macro (> 1000 mm / coords > 5000 mm)
  // solids so internal blend/profile tolerances remain well-conditioned (#4573).
  const internalNormalized = (options as { readonly __normalized?: boolean }).__normalized === true;
  if (!internalNormalized && body.vertices.length > 0) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let maxCoordAbs = 0;
    for (const v of body.vertices) {
      const [x, y, z] = v.point;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      maxCoordAbs = Math.max(maxCoordAbs, Math.abs(x), Math.abs(y), Math.abs(z));
    }
    const spanMM = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    const needsNorm =
      spanMM > 0
      && (spanMM < 1 || spanMM > 1000 || maxCoordAbs > 5000 || radiusMM < 0.05 || radiusMM > 1000);
    if (needsNorm) {
      const normScale = 100 / spanMM;
      const invScale = spanMM / 100;
      const cx = 0.5 * (minX + maxX);
      const cy = 0.5 * (minY + maxY);
      const cz = 0.5 * (minZ + maxZ);
      const scaledIn = transformBrep(body, {
        matrix: [normScale, 0, 0, 0, normScale, 0, 0, 0, normScale],
        offset: [-cx * normScale, -cy * normScale, -cz * normScale],
      });
      const scaledInputWithTol: Brep = {
        ...scaledIn,
        vertices: scaledIn.vertices.map(v => ({ ...v, tolerance: Math.max(1e-7, v.tolerance * normScale) })),
        edges: scaledIn.edges.map(e => ({ ...e, tolerance: Math.max(1e-7, e.tolerance * normScale) })),
      };
      const scaledHealOpts = options.healOptions
        ? {
            ...options.healOptions,
            ...(options.healOptions.sliverThresholdMM !== undefined
              ? { sliverThresholdMM: options.healOptions.sliverThresholdMM * normScale }
              : {}),
          }
        : undefined;
      const unscaleDiag = (d: KernelDiagnostic): KernelDiagnostic => {
        const isMm = d.unit === 'mm';
        const unscaledCtx =
          isMm && d.context && typeof d.context.safeMax === 'number' && Number.isFinite(d.context.safeMax)
            ? { ...d.context, safeMax: +(d.context.safeMax * invScale).toFixed(6) }
            : d.context;
        return {
          ...d,
          ...(isMm && d.measured !== undefined ? { measured: +(d.measured * invScale).toFixed(6) } : {}),
          ...(isMm && d.limit !== undefined ? { limit: +(d.limit * invScale).toFixed(6) } : {}),
          ...(d.location
            ? {
                location: [
                  d.location[0] * invScale + cx,
                  d.location[1] * invScale + cy,
                  d.location[2] * invScale + cz,
                ] as const,
              }
            : {}),
          ...(unscaledCtx ? { context: unscaledCtx } : {}),
        };
      };
      let inner: ResilientFilletResult;
      try {
        inner = filletEdgesResilient(scaledInputWithTol, edgeNames, radiusMM * normScale, {
          ...options,
          ...(scaledHealOpts ? { healOptions: scaledHealOpts } : {}),
          __normalized: true,
        } as ResilientFilletOptions);
      } catch (err) {
        if (err instanceof BrepError) {
          const origDiag = kernelDiagnosticOf(err);
          if (origDiag) {
            throw new BrepError(err.code, err.message.replace(/^B-rep:\s*/, ''), err.report, err.reason, unscaleDiag(origDiag));
          }
        }
        throw err;
      }
      const unscaledRaw = transformBrep(inner.brep, {
        matrix: [invScale, 0, 0, 0, invScale, 0, 0, 0, invScale],
        offset: [cx, cy, cz],
      });
      const outTol = linearToleranceMM(spanMM);
      const unscaledBrep: Brep = {
        ...unscaledRaw,
        vertices: unscaledRaw.vertices.map(v => ({ ...v, tolerance: Math.max(outTol, v.tolerance * invScale) })),
        edges: unscaledRaw.edges.map(e => ({ ...e, tolerance: Math.max(outTol, e.tolerance * invScale) })),
      };
      const volFactor = invScale * invScale * invScale;
      const unscaledSkipped = inner.skippedEdges?.map(s => ({
        edgeName: s.edgeName,
        diagnostic: unscaleDiag(s.diagnostic),
      }));
      const unscaledAnalysis = {
        ...inner.analysis,
        radiusMM,
        maxDirectRadiusMM: Number.isFinite(inner.analysis.maxDirectRadiusMM)
          ? +(inner.analysis.maxDirectRadiusMM * invScale).toFixed(6)
          : inner.analysis.maxDirectRadiusMM,
        edges: inner.analysis.edges.map(e => ({
          ...e,
          requiredSetbackMM: +(e.requiredSetbackMM * invScale).toFixed(6),
          faceReachesMM: [
            Number.isFinite(e.faceReachesMM[0]) ? +(e.faceReachesMM[0] * invScale).toFixed(6) : e.faceReachesMM[0],
            Number.isFinite(e.faceReachesMM[1]) ? +(e.faceReachesMM[1] * invScale).toFixed(6) : e.faceReachesMM[1],
          ] as readonly [number, number],
          minReachMM: Number.isFinite(e.minReachMM) ? +(e.minReachMM * invScale).toFixed(6) : e.minReachMM,
          maxDirectRadiusMM: Number.isFinite(e.maxDirectRadiusMM) ? +(e.maxDirectRadiusMM * invScale).toFixed(6) : e.maxDirectRadiusMM,
          ...(e.diagnostic ? { diagnostic: unscaleDiag(e.diagnostic) } : {}),
        })),
        diagnostics: inner.analysis.diagnostics.map(unscaleDiag),
      };
      return {
        ...inner,
        brep: unscaledBrep,
        radiusMM,
        ...(unscaledSkipped ? { skippedEdges: unscaledSkipped } : {}),
        analysis: unscaledAnalysis,
        volumeBeforeMM3: inner.volumeBeforeMM3 * volFactor,
        volumeAfterMM3: inner.volumeAfterMM3 * volFactor,
        volumeDeltaMM3: inner.volumeDeltaMM3 * volFactor,
        check: checkBrepStrict(unscaledBrep),
      };
    }
  }

  const opId = options.id ?? 'resilient_fillet';
  const allowOverflow = options.allowOverflow ?? true;
  const allowFaceConsumption = options.allowFaceConsumption ?? allowOverflow;
  const allowChainedWaves = options.allowChainedWaves ?? true;
  const allowPartialSkip = options.allowPartialSkip ?? false;
  const volBefore = rolloverSafeVolume(body);
  const warnings: string[] = [];

  const heal = healPostBooleanFilletChains(body, edgeNames, options.healOptions);
  if (heal.unresolvedInputs.length > 0) {
    brepInput(`SELECTION: no edge named ${heal.unresolvedInputs.join(', ')}`,
      undefined,
      undefined,
      makeDiagnostic('SELECTION_NOT_FOUND', heal.unresolvedInputs, 'Check the available edge names on the solid before filleting.'),
    );
  }
  if (heal.resolvedEdgeNames.length === 0) {
    if (heal.droppedTangentEdges.length > 0) {
      brepGeometry(`TANGENT_FACES: all selected edges (${heal.droppedTangentEdges.join(', ')}) meet tangentially`,
        undefined,
        undefined,
        makeDiagnostic('TANGENT_FACES', heal.droppedTangentEdges, 'Select sharp non-tangent edges to fillet.'),
      );
    }
    brepInput('SELECTION: no filletable edges remain after post-boolean chain healing');
  }

  const analysis = analyzeFilletOverflow(body, heal.resolvedEdgeNames, radiusMM, options.healOptions);
  const targetNames = heal.resolvedEdgeNames;
  let lastError: unknown = null;

  const makeResult = (
    outBrep: Brep,
    strategy: Exclude<FilletOverflowStrategy, 'tangent-skip' | 'unfeasible'>,
    appliedEdgeNames: readonly string[],
    volumeAfterMM3: number,
    check: BrepCheckReport,
    consumedFaceNames: readonly string[] = analysis.consumedFaceNames,
    bridgedSliverEdges: readonly string[] = heal.bridgedSliverEdges,
    skippedEdges?: readonly SkippedFilletEdge[],
  ): ResilientFilletResult => ({
    brep: attachOperationLineage(outBrep, [body], opId, 'fillet', { generatedSourceEdges: appliedEdgeNames }),
    strategy,
    radiusMM,
    appliedEdgeNames,
    healedChains: heal.chains,
    consumedFaceNames,
    bridgedSliverEdges,
    droppedTangentEdges: heal.droppedTangentEdges,
    ...(skippedEdges && skippedEdges.length > 0 ? { skippedEdges } : {}),
    analysis,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3,
    volumeDeltaMM3: volumeAfterMM3 - volBefore,
    check,
    warnings,
  });

  // Strategy 1: Direct exact fillet (when no overflow is detected)
  if (analysis.recommendedStrategy === 'direct' || !allowOverflow) {
    try {
      const directBrep = withinStrategyBudget(deadline, 'direct', () => finishBrepEdges(body, targetNames, radiusMM, 'fillet', opId));
      const val = validateFilletSolid(directBrep, body.bodies.length);
      if (val.ok) return makeResult(directBrep, 'direct', targetNames, val.volume, val.check, []);
    } catch (err) {
      if (isAbortError(err)) throw err;
      lastError = err;
    }
  }

  // Strategy 2: Smooth overflow / cliff roll-over fillet
  if (allowOverflow) {
    try {
      const overflowBrep = withinStrategyBudget(deadline, 'overflow', () => finishBrepEdges(body, targetNames, radiusMM, 'fillet', opId, {
        overflow: 'auto',
        rollOver: true,
        keepTopEdge: true,
      }));
      const val = validateFilletSolid(overflowBrep, body.bodies.length);
      if (val.ok) {
        const strat: Exclude<FilletOverflowStrategy, 'tangent-skip' | 'unfeasible'> =
          analysis.recommendedStrategy === 'smooth-overflow'
            ? 'smooth-overflow'
            : analysis.recommendedStrategy === 'cliff-rollover'
              ? 'cliff-rollover'
              : analysis.consumedFaceNames.length > 0
                ? 'smooth-overflow'
                : 'direct';
        return makeResult(overflowBrep, strat, targetNames, val.volume, val.check);
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      lastError = err;
    }
  }

  // Strategy 3: Consume overtaken narrow prior bevel / fillet face(s) via deleteFacesAndHeal, then re-fillet
  if (allowFaceConsumption && analysis.consumedFaceNames.length > 0) {
    const consumed = tryConsumeNarrowFacesAndRefillet(
      body,
      analysis.consumedFaceNames,
      targetNames,
      radiusMM,
      allowOverflow,
      opId,
    );
    if (consumed) {
      warnings.push(`Consumed narrow overtaken face(s): ${analysis.consumedFaceNames.join(', ')}`);
      return makeResult(consumed.brep, 'consume-narrow-face', consumed.appliedEdges, consumed.volume, consumed.check);
    }
  }

  // Strategy 4: Multi-wave sequential execution across healed post-boolean chains.
  // Skip when the static overflow analysis already proved the radius unfeasible AND a prior strategy
  // emitted an exact RADIUS_EXCEEDS_FACE / RADIUS_EXCEEDS_CIRCLE diagnostic (avoids clobbering the
  // true radius-limit diagnostic with a secondary CHAIN_WAVE_UNRESOLVED error, #4942).
  const priorRadiusLimitCode = kernelDiagnosticOf(lastError)?.diagnosticCode;
  const hasExactRadiusLimitFailure =
    analysis.recommendedStrategy === 'unfeasible'
    && (priorRadiusLimitCode === 'RADIUS_EXCEEDS_FACE' || priorRadiusLimitCode === 'RADIUS_EXCEEDS_CIRCLE');
  if (allowChainedWaves && heal.chains.length > 1 && !hasExactRadiusLimitFailure) {
    let cur = body;
    const appliedWaveEdges: string[] = [];
    let wavesOk = true;
    for (let wi = 0; wi < heal.chains.length; wi++) {
      const chain = heal.chains[wi];
      const waveTargets = wi === 0 ? [...chain.edgeNames] : resolveWaveEdgesOnBody(cur, chain.edgeNames);
      if (waveTargets.length === 0) {
        lastError = new BrepError(
          'GEOMETRY',
          `CHAIN_WAVE_UNRESOLVED: chained fillet wave ${wi + 1}/${heal.chains.length} lost all target edges (${chain.edgeNames.join(', ')}) after earlier waves`,
          undefined,
          undefined,
          makeDiagnostic('CHAIN_WAVE_UNRESOLVED', [...chain.edgeNames], 'Reduce fillet radius or apply the interacting edge chains in separate sequential fillet features.', wi + 1, heal.chains.length, 'count'),
        );
        wavesOk = false;
        break;
      }
      try {
        cur = finishBrepEdges(cur, waveTargets, radiusMM, 'fillet', `${opId}_w${wi}`, {
          overflow: allowOverflow ? 'auto' : 'none',
          rollOver: allowOverflow,
          keepTopEdge: allowOverflow,
        });
        for (let k = 0; k < waveTargets.length; k++) appliedWaveEdges.push(waveTargets[k]);
      } catch (err) {
        if (isAbortError(err)) throw err;
        lastError = err;
        wavesOk = false;
        break;
      }
    }
    if (wavesOk && appliedWaveEdges.length > 0) {
      const val = validateFilletSolid(cur, body.bodies.length);
      if (val.ok) return makeResult(cur, 'chained-wave', appliedWaveEdges, val.volume, val.check);
    }
  }

  // Strategy 5: If post-boolean chain healing altered the requested edge set (e.g. bridging or
  // splitting sliver edges across a kink) and Strategies 1–4 failed on the healed set, retry
  // directly on the caller's original edgeNames (#5097).
  const targetNameSet = new Set(targetNames);
  const selectionChangedByHeal =
    heal.bridgedSliverEdges.length > 0 ||
    targetNames.length !== edgeNames.length ||
    edgeNames.some(n => !targetNameSet.has(n));
  if (selectionChangedByHeal && edgeNames.length > 0) {
    try {
      const rawBrep = finishBrepEdges(body, edgeNames, radiusMM, 'fillet', opId);
      const val = validateFilletSolid(rawBrep, body.bodies.length);
      if (val.ok) {
        const applied = [...edgeNames];
        warnings.push('Applied fillet directly on requested edges after post-boolean chain healing failed.');
        return makeResult(rawBrep, 'direct', applied, val.volume, val.check, [], []);
      }
    } catch {
      // Keep lastError from Strategies 1–4.
    }
  }

  // Strategy 6 (opt-in): Partial-skip with explicit per-edge KernelDiagnostic attribution (#4942).
  // Never drops edges silently: every skipped edge is recorded in `skippedEdges` with its exact diagnostic.
  if (allowPartialSkip && targetNames.length > 1) {
    const skipped: SkippedFilletEdge[] = [];
    const feasibleNames: string[] = [];
    const analysisByEdge = new Map(analysis.edges.map(e => [e.edgeName, e]));
    for (const name of targetNames) {
      const entry = analysisByEdge.get(name);
      if (entry && entry.recommendedStrategy === 'unfeasible') {
        skipped.push({
          edgeName: name,
          diagnostic:
            entry.diagnostic
            ?? makeDiagnostic(
              'RADIUS_EXCEEDS_FACE',
              [name, ...(entry.narrowFaceName ? [entry.narrowFaceName] : [])],
              `Fillet radius ${+radiusMM.toFixed(4)} mm exceeds edge ${name} reach (${+entry.minReachMM.toFixed(4)} mm).`,
              radiusMM,
              Number.isFinite(entry.maxDirectRadiusMM) ? +entry.maxDirectRadiusMM.toFixed(6) : 0,
              'mm',
            ),
        });
      } else {
        feasibleNames.push(name);
      }
    }

    // Attempt full feasible subset first when static analysis already isolated unfeasible edges.
    if (feasibleNames.length > 0 && skipped.length > 0) {
      try {
        const subRes = filletEdgesResilientWithin(
          body,
          feasibleNames,
          radiusMM,
          { ...options, allowPartialSkip: false },
          deadline,
        );
        warnings.push(`Skipped ${skipped.length} unfeasible edge(s): ${skipped.map(s => s.edgeName).join(', ')}`);
        return makeResult(
          subRes.brep,
          'partial-skip',
          subRes.appliedEdgeNames,
          subRes.volumeAfterMM3,
          subRes.check,
          subRes.consumedFaceNames,
          subRes.bridgedSliverEdges,
          skipped,
        );
      } catch (err) {
        if (isAbortError(err)) throw err;
      }
    }

    // Deterministic per-chain partial-skip fallback: apply each valid chain in order, skipping any
    // chain whose geometry overflows or fails strict manifold check with full diagnostic attribution.
    let cur = body;
    const appliedPartial: string[] = [];
    const chainSkipped: SkippedFilletEdge[] = [...skipped];
    const skippedSet = new Set(chainSkipped.map(s => s.edgeName));
    for (let ci = 0; ci < heal.chains.length; ci++) {
      const chainEdges = heal.chains[ci].edgeNames.filter(n => !skippedSet.has(n));
      if (chainEdges.length === 0) continue;
      const liveEdges = appliedPartial.length === 0 ? chainEdges : resolveWaveEdgesOnBody(cur, chainEdges);
      if (liveEdges.length === 0) {
        for (const ename of chainEdges) {
          chainSkipped.push({
            edgeName: ename,
            diagnostic: makeDiagnostic(
              'CHAIN_WAVE_UNRESOLVED',
              [ename],
              `Edge ${ename} was consumed or invalidated by an earlier fillet chain.`,
              radiusMM,
              undefined,
              'mm',
            ),
          });
        }
        continue;
      }
      try {
        const curBrep = cur;
        const nextBrep = withinStrategyBudget(deadline, `partial-chain-${ci}`, () => finishBrepEdges(curBrep, liveEdges, radiusMM, 'fillet', `${opId}_p${ci}`, {
          overflow: allowOverflow ? 'auto' : 'none',
          rollOver: allowOverflow,
          keepTopEdge: allowOverflow,
        }));
        const val = validateFilletSolid(nextBrep, body.bodies.length);
        if (val.ok) {
          cur = nextBrep;
          for (const ename of liveEdges) appliedPartial.push(ename);
          if (liveEdges.length < chainEdges.length) {
            const liveSet = new Set(liveEdges);
            const livePairSet = new Set(liveEdges.map(canonicalFacePairKey));
            for (const ename of chainEdges) {
              if (!liveSet.has(ename) && !livePairSet.has(canonicalFacePairKey(ename))) {
                chainSkipped.push({
                  edgeName: ename,
                  diagnostic: makeDiagnostic(
                    'CHAIN_WAVE_UNRESOLVED',
                    [ename],
                    `Edge ${ename} was consumed or invalidated by an earlier fillet chain.`,
                    radiusMM,
                    undefined,
                    'mm',
                  ),
                });
              }
            }
          }
        } else {
          for (const ename of chainEdges) {
            chainSkipped.push({
              edgeName: ename,
              diagnostic: makeDiagnostic(
                'FILLET_TOPOLOGY_REFUSED',
                [ename],
                `Filleting edge ${ename} at ${+radiusMM.toFixed(4)} mm failed strict manifold validation (${val.check.issues[0] ?? 'invalid B-Rep'}).`,
                radiusMM,
                undefined,
                'mm',
              ),
            });
          }
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        const errDiag = kernelDiagnosticOf(err);
        for (const ename of chainEdges) {
          chainSkipped.push({
            edgeName: ename,
            diagnostic:
              errDiag
                ? { ...errDiag, entityIds: errDiag.entityIds?.length ? errDiag.entityIds : [ename] }
                : makeDiagnostic(
                    'RADIUS_EXCEEDS_FACE',
                    [ename],
                    err instanceof Error ? err.message : String(err),
                    radiusMM,
                    undefined,
                    'mm',
                  ),
          });
        }
      }
    }
    if (appliedPartial.length > 0 && chainSkipped.length > 0) {
      const val = validateFilletSolid(cur, body.bodies.length);
      if (val.ok) {
        warnings.push(`Skipped ${chainSkipped.length} edge(s): ${chainSkipped.map(s => s.edgeName).join(', ')}`);
        return makeResult(cur, 'partial-skip', appliedPartial, val.volume, val.check, [], heal.bridgedSliverEdges, chainSkipped);
      }
    }
  }

  if (lastError instanceof BrepError) {
    if (lastError.code === 'TOPOLOGY') {
      // Unrecoverable manifold-stitch failure during internal tool boolean (e.g., grazing shallow-dihedral
      // facets on a triangulated sweepSolid after booleanAnalytic, #5153): refuse cleanly with a typed
      // GEOMETRY / CAPABILITY diagnostic instead of crashing with uncaught TOPOLOGY.
      const origDiag = kernelDiagnosticOf(lastError);
      const underlyingDiagCode = origDiag?.diagnosticCode;
      brepGeometry(`CAPABILITY: [FILLET_TOPOLOGY_REFUSED] resilient fillet of ${+radiusMM.toFixed(6)} mm cannot stitch a manifold solid on [${targetNames.join(', ')}] (${lastError.message})`,
        undefined,
        undefined,
        {
          diagnosticCode: 'FILLET_TOPOLOGY_REFUSED',
          entityIds: [...targetNames],
          measured: radiusMM,
          unit: 'mm',
          ...(origDiag?.location ? { location: origDiag.location } : {}),
          recoveryHint:
            'The fillet tool intersects adjacent shallow or faceted faces at a grazing angle. Reduce the fillet radius, select fewer edges, or use a smoother analytic/NURBS surface.',
          context: {
            underlyingCode: lastError.code,
            ...(underlyingDiagCode ? { underlyingDiagnosticCode: underlyingDiagCode } : {}),
          },
        },
      );
    }
    if (lastError.code === 'GEOMETRY' && /\[TANGENT_FACES\]/.test(lastError.message) && !kernelDiagnosticOf(lastError)) {
      brepGeometry(
        lastError.message.replace(/^B-rep:\s*/, ''),
        undefined,
        undefined,
        makeDiagnostic('TANGENT_FACES', [...targetNames], 'Select sharp non-tangent edges or reduce fillet radius.'),
      );
    }
    throw lastError;
  }
  if (lastError instanceof BarocssError) {
    throw lastError;
  }
  const firstDiag = analysis.diagnostics[0];
  brepGeometry(`RADIUS_EXCEEDS_FACE: resilient fillet of ${+radiusMM.toFixed(6)} mm failed on [${targetNames.join(', ')}]`,
    undefined,
    undefined,
    firstDiag ?? {
      diagnosticCode: 'RADIUS_EXCEEDS_FACE',
      entityIds: targetNames,
      measured: radiusMM,
      ...(Number.isFinite(analysis.maxDirectRadiusMM) ? { limit: analysis.maxDirectRadiusMM } : {}),
      unit: 'mm',
      recoveryHint: 'Reduce the fillet radius or split the selection into separate fillet features.',
    },
  );
}
