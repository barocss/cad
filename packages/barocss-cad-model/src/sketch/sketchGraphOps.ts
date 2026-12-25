import type { P2 } from './profile';
import { detectRevolveAxisCrossings, reflectPointAcrossLine } from './sketchGraphSolverExtras';
import { detectVectorNetworkRegions, type VectorNetwork } from './vectorNetwork';
import type { SketchGraphDimensionKind, SketchGraphDimensionConstraint, SketchGraphConstraintInput, SketchGraphState, SketchGraphOp, SketchGraphOverDefineProposal, SketchGraphMigratedDimension, SketchGraphOpResult, SketchGraphConflict, SketchGraphWarning, SketchGraphRegionSummary, SketchGraphExtrudeValidation, ApplySketchGraphOpsOptions, SketchGraphOpsResponse } from './sketchGraphTypes';
import { GEOM_EPS, DEFAULT_MICRO_GAP_MM, dist2, nextUniqueId, asVectorNetwork, toSketchGraphState, isDimensionConstraint, measureSketchGraphDimensionValue, measureSketchGraphDimensions, syncDrivenDimensionValues, constraintEntityIds } from './sketchGraphBase';
import { solveSketchGraphWithGcs } from './sketchGraphGcsSolver';
import { detectStage3TopologyWarnings, detectStage5IntentWarnings, runStage4ExtrudeValidation } from './sketchGraphValidation';
import { applySingleOpStage1, buildSketchGraphDiff } from './sketchGraphMutation';
export type { SketchGraphDimensionKind, SketchGraphConstraint, SketchGraphDimensionConstraint, SketchGraphConstraintInput, SketchGraphState, SketchGraphOp, SketchGraphValidationStage, SketchGraphOpErrorCode, SketchGraphOverDefineProposal, SketchGraphMigratedDimension, SketchGraphMeasuredDimension, SketchGraphOpResult, SketchGraphConflict, SketchGraphWarningCode, SketchGraphWarning, SketchGraphRegionSummary, SketchGraphExtrudeValidation, SketchGraphStageSummary, SketchGraphDiff, ApplySketchGraphOpsOptions, SketchGraphOpsResponse } from './sketchGraphTypes';
export { createSketchGraph, isDimensionConstraint, measureSketchGraphDimensionValue, measureSketchGraphDimensions } from './sketchGraphBase';

// ---- Main Public API ----------------------------------------------------------------------------------

/**
 * Applies a batch of typed local sketch graph operations referencing stable entity IDs,
 * enforces per-op atomic rollback (`partialRollback: true` default), solves constraints via
 * `@barocss/cad`'s 2D GCS solver, and returns the complete 5-Stage Validation Ladder response + diff.
 */
export function applySketchGraphOps(
  inputSketch: SketchGraphState | VectorNetwork,
  ops: readonly SketchGraphOp[],
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  const partialRollback = options.partialRollback ?? true;
  const rollbackOnConflict = options.rollbackOnConflict ?? partialRollback;
  const microGapThresholdMm = options.microGapThresholdMm ?? DEFAULT_MICRO_GAP_MM;
  const regionToleranceMm = options.regionToleranceMm;
  const autoConvertOverDefinedToDriven = options.autoConvertOverDefinedToDriven ?? false;

  const baseInitialState = toSketchGraphState(inputSketch);
  const mergedVariables = baseInitialState.variables || options.variables
    ? { ...(baseInitialState.variables ?? {}), ...(options.variables ?? {}) }
    : undefined;
  const initialState: SketchGraphState = mergedVariables
    ? { ...baseInitialState, variables: mergedVariables }
    : baseInitialState;
  const initialDetected = detectVectorNetworkRegions(asVectorNetwork(initialState), regionToleranceMm);
  const initialRegionIds = initialDetected.map(r => r.id);
  const initialRegionCentroidById = new Map(initialDetected.map(r => [r.id, r.centroid]));

  let current = initialState;
  const opResults: SketchGraphOpResult[] = [];
  const conflicts: SketchGraphConflict[] = [];
  const migratedDimensions: SketchGraphMigratedDimension[] = [];
  const overDefineProposals: SketchGraphOverDefineProposal[] = [];
  const extraWarnings: SketchGraphWarning[] = [];
  let appliedCount = 0;
  let rolledBackCount = 0;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const snapshot = current;
    const step = applySingleOpStage1(current, op, regionToleranceMm, mergedVariables);

    if (!step.ok) {
      rolledBackCount++;
      opResults.push({
        opIndex: i,
        opType: op.type,
        ok: false,
        stage: 1,
        code: step.code,
        entityIds: step.entityIds,
        message: step.message,
      });
      if (!partialRollback) {
        current = initialState;
        for (let k = 0; k < opResults.length; k++) {
          if (opResults[k].ok) {
            opResults[k] = {
              ...opResults[k],
              ok: false,
              code: 'BATCH_ROLLED_BACK',
              message: `Rolled back because batch operation #${i} failed (partialRollback: false).`,
            };
          }
        }
        for (let k = i + 1; k < ops.length; k++) {
          opResults.push({
            opIndex: k,
            opType: ops[k].type,
            ok: false,
            stage: 1,
            code: 'BATCH_ROLLED_BACK',
            entityIds: [],
            message: `Skipped and rolled back because batch operation #${i} failed (partialRollback: false).`,
          });
        }
        appliedCount = 0;
        rolledBackCount = ops.length;
        break;
      }
      current = snapshot;
      continue;
    }

    if (step.migratedDimensions && step.migratedDimensions.length > 0) {
      for (const md of step.migratedDimensions) {
        migratedDimensions.push({ ...md, opIndex: i });
        extraWarnings.push({
          stage: 5,
          code: 'DIMENSION_MIGRATED_ON_SPLIT',
          severity: 'info',
          entityIds: [md.constraintId, md.fromSegmentId, ...md.targetEntityIds],
          measuredMm: +md.value.toFixed(6),
          message: md.message,
        });
      }
    }

    // Solve immediately after constraint/dimension/move ops to detect Stage 2 conflicts & over-defines per-op!
    const needsSolveCheck =
      op.type === 'add_constraint'
      || op.type === 'remove_constraint'
      || op.type === 'set_dimension'
      || op.type === 'move_point';

    const addedDrivingDimension =
      op.type === 'add_constraint'
      && step.addedConstraint !== undefined
      && isDimensionConstraint(step.addedConstraint)
      && !step.addedConstraint.driven
        ? step.addedConstraint
        : null;

    const prevSetDimConstraint =
      op.type === 'set_dimension'
        ? snapshot.constraints.find(c => c.id === op.constraintId)
        : undefined;
    const nextSetDimConstraint =
      op.type === 'set_dimension'
        ? step.state.constraints.find(c => c.id === op.constraintId)
        : undefined;
    const promotedDrivingDimension =
      prevSetDimConstraint !== undefined
      && nextSetDimConstraint !== undefined
      && isDimensionConstraint(prevSetDimConstraint)
      && isDimensionConstraint(nextSetDimConstraint)
      && Boolean(prevSetDimConstraint.driven)
      && !nextSetDimConstraint.driven
        ? nextSetDimConstraint
        : null;

    const newlyDrivingDimension = addedDrivingDimension ?? promotedDrivingDimension;

    if (needsSolveCheck && step.state.constraints.length > 0) {
      const beforeSolveDof = newlyDrivingDimension
        ? solveSketchGraphWithGcs(snapshot, undefined, mergedVariables).dof
        : undefined;
      const solveCheck = solveSketchGraphWithGcs(
        step.state,
        step.dragTarget ? [step.dragTarget] : undefined,
        mergedVariables,
      );

      const isOverDefinedDimension =
        newlyDrivingDimension !== null
        && (
          !solveCheck.solved
          || solveCheck.status === 'over-constrained'
          || solveCheck.redundantConstraintIds.includes(newlyDrivingDimension.id)
          || (beforeSolveDof === 0 && solveCheck.dof === 0)
        );

      if (isOverDefinedDimension && newlyDrivingDimension) {
        const measured = measureSketchGraphDimensionValue(snapshot, newlyDrivingDimension) ?? newlyDrivingDimension.value;
        const proposedDriven: SketchGraphDimensionConstraint = {
          ...newlyDrivingDimension,
          value: measured,
          driven: true,
        };
        const conflictIds = solveCheck.conflictingConstraintIds.length > 0
          ? solveCheck.conflictingConstraintIds
          : (solveCheck.redundantConstraintIds.length > 0
            ? solveCheck.redundantConstraintIds
            : [newlyDrivingDimension.id]);
        const removableSet = new Set<string>();
        for (const id of solveCheck.singleRemovalFixes) {
          if (id !== newlyDrivingDimension.id) removableSet.add(id);
        }
        for (const id of solveCheck.redundantConstraintIds) {
          if (id !== newlyDrivingDimension.id) removableSet.add(id);
        }
        if (removableSet.size === 0) {
          for (const existingC of snapshot.constraints) {
            if (isDimensionConstraint(existingC) && !existingC.driven && existingC.id !== newlyDrivingDimension.id) {
              removableSet.add(existingC.id);
            }
          }
        }
        const removableCandidates = [...removableSet];

        if (autoConvertOverDefinedToDriven) {
          const withDrivenConstraints = promotedDrivingDimension
            ? snapshot.constraints.map(c => (c.id === newlyDrivingDimension.id ? proposedDriven : c))
            : [...snapshot.constraints, proposedDriven];
          const withDriven: SketchGraphState = {
            ...snapshot,
            constraints: withDrivenConstraints,
          };
          const syncedDriven = syncDrivenDimensionValues(withDriven);
          current = syncedDriven;
          appliedCount++;
          extraWarnings.push({
            stage: 2,
            code: 'DIMENSION_CONVERTED_TO_DRIVEN',
            severity: 'info',
            entityIds: constraintEntityIds(proposedDriven),
            measuredMm: +measured.toFixed(6),
            message: `Dimension '${newlyDrivingDimension.id}' would over-define the sketch and was converted to a driven reference dimension (${measured.toFixed(4)}).`,
          });
          opResults.push({
            opIndex: i,
            opType: op.type,
            ok: true,
            stage: 2,
            entityIds: step.entityIds,
            ...(promotedDrivingDimension ? {} : { createdIds: [newlyDrivingDimension.id] }),
            overDefined: true,
            suggestedDriven: true,
            proposedDrivenConstraint: proposedDriven,
            removableCandidates,
            message: `Auto-converted over-defining dimension '${newlyDrivingDimension.id}' to driven reference (${measured.toFixed(4)}).`,
          });
          continue;
        }

        const cMap = new Map(step.state.constraints.map(c => [c.id, c]));
        const involvedEntities = new Set<string>(step.entityIds);
        for (const cid of conflictIds) {
          const cObj = cMap.get(cid);
          if (cObj) for (const eid of constraintEntityIds(cObj)) involvedEntities.add(eid);
        }
        const proposalMsg = `Dimension '${newlyDrivingDimension.id}' (${newlyDrivingDimension.kind}) over-defines the sketch; convert to a driven reference dimension (${measured.toFixed(4)}) or remove one of [${removableCandidates.join(', ')}].`;
        const proposal: SketchGraphOverDefineProposal = {
          opIndex: i,
          constraintId: newlyDrivingDimension.id,
          overDefined: true,
          suggestedDriven: true,
          proposedDrivenConstraint: proposedDriven,
          conflicts: conflictIds,
          removableCandidates,
          message: proposalMsg,
        };
        overDefineProposals.push(proposal);
        conflicts.push({
          stage: 2,
          code: 'SOLVER_CONFLICT',
          constraintIds: conflictIds,
          entityIds: [...involvedEntities],
          minimalConflictingIds: solveCheck.minimalConflictingIds.length > 0 ? solveCheck.minimalConflictingIds : conflictIds,
          singleRemovalFixes: solveCheck.singleRemovalFixes.length > 0 ? solveCheck.singleRemovalFixes : [newlyDrivingDimension.id, ...removableCandidates],
          opIndex: i,
          rolledBack: true,
          message: proposalMsg,
        });
        extraWarnings.push({
          stage: 2,
          code: 'OVER_DEFINED_SUGGESTED_DRIVEN',
          severity: 'warning',
          entityIds: [...involvedEntities],
          measuredMm: +measured.toFixed(6),
          message: proposalMsg,
        });
        rolledBackCount++;
        opResults.push({
          opIndex: i,
          opType: op.type,
          ok: false,
          stage: 2,
          code: 'OVER_DEFINED_SUGGESTED_DRIVEN',
          entityIds: [...involvedEntities],
          overDefined: true,
          suggestedDriven: true,
          proposedDrivenConstraint: proposedDriven,
          removableCandidates,
          message: proposalMsg,
        });
        current = snapshot;
        if (!partialRollback) {
          current = initialState;
          for (let k = 0; k < opResults.length; k++) {
            if (opResults[k].ok) {
              opResults[k] = {
                ...opResults[k],
                ok: false,
                code: 'BATCH_ROLLED_BACK',
                message: `Rolled back because batch operation #${i} failed (partialRollback: false).`,
              };
            }
          }
          for (let k = i + 1; k < ops.length; k++) {
            opResults.push({
              opIndex: k,
              opType: ops[k].type,
              ok: false,
              stage: 2,
              code: 'BATCH_ROLLED_BACK',
              entityIds: [],
              message: `Skipped and rolled back because batch operation #${i} failed (partialRollback: false).`,
            });
          }
          appliedCount = 0;
          rolledBackCount = ops.length;
          break;
        }
        continue;
      }

      if (!solveCheck.solved) {
        const conflictConstraintIds = solveCheck.conflictingConstraintIds.length > 0
          ? solveCheck.conflictingConstraintIds
          : (step.createdIds ?? step.entityIds);
        const cMap = new Map(step.state.constraints.map(c => [c.id, c]));
        const involvedEntities = new Set<string>(step.entityIds);
        for (const cid of conflictConstraintIds) {
          const cObj = cMap.get(cid);
          if (cObj) for (const eid of constraintEntityIds(cObj)) involvedEntities.add(eid);
        }
        const conflictMsg = `Operation #${i} (${op.type}) caused a solver conflict across [${conflictConstraintIds.join(', ')}] (maxResidual=${solveCheck.maxResidual.toExponential(2)}).`;
        conflicts.push({
          stage: 2,
          code: 'SOLVER_CONFLICT',
          constraintIds: conflictConstraintIds,
          entityIds: [...involvedEntities],
          minimalConflictingIds: solveCheck.minimalConflictingIds,
          singleRemovalFixes: solveCheck.singleRemovalFixes,
          opIndex: i,
          rolledBack: rollbackOnConflict,
          message: conflictMsg,
        });
        if (rollbackOnConflict) {
          rolledBackCount++;
          opResults.push({
            opIndex: i,
            opType: op.type,
            ok: false,
            stage: 2,
            code: 'SOLVER_CONFLICT',
            entityIds: [...involvedEntities],
            removableCandidates: solveCheck.singleRemovalFixes,
            message: conflictMsg,
          });
          current = snapshot;
          if (!partialRollback) {
            current = initialState;
            for (let k = 0; k < opResults.length; k++) {
              if (opResults[k].ok) {
                opResults[k] = {
                  ...opResults[k],
                  ok: false,
                  code: 'BATCH_ROLLED_BACK',
                  message: `Rolled back because batch operation #${i} failed (partialRollback: false).`,
                };
              }
            }
            for (let k = i + 1; k < ops.length; k++) {
              opResults.push({
                opIndex: k,
                opType: ops[k].type,
                ok: false,
                stage: 2,
                code: 'BATCH_ROLLED_BACK',
                entityIds: [],
                message: `Skipped and rolled back because batch operation #${i} failed (partialRollback: false).`,
              });
            }
            appliedCount = 0;
            rolledBackCount = ops.length;
            break;
          }
          continue;
        }
        // Keep unrolled state when rollbackOnConflict === false (caller wants active conflict surfaced).
        current = step.state;
        appliedCount++;
        opResults.push({
          opIndex: i,
          opType: op.type,
          ok: true,
          stage: 2,
          entityIds: step.entityIds,
          ...(step.createdIds ? { createdIds: step.createdIds } : {}),
          message: step.message,
        });
        continue;
      }
      current = solveCheck.sketch;
    } else {
      current = step.state;
    }

    appliedCount++;
    opResults.push({
      opIndex: i,
      opType: op.type,
      ok: true,
      stage: 1,
      entityIds: step.entityIds,
      ...(step.createdIds ? { createdIds: step.createdIds } : {}),
      message: step.message,
    });
  }

  // Final Stage 2 solve on the resulting sketch graph.
  const finalSolve = solveSketchGraphWithGcs(current, undefined, mergedVariables);
  const finalSketch = finalSolve.sketch;
  if (!finalSolve.solved && conflicts.every(c => c.rolledBack)) {
    const cMap = new Map(finalSketch.constraints.map(c => [c.id, c]));
    const involvedEntities = new Set<string>();
    for (const cid of finalSolve.conflictingConstraintIds) {
      const cObj = cMap.get(cid);
      if (cObj) for (const eid of constraintEntityIds(cObj)) involvedEntities.add(eid);
    }
    conflicts.push({
      stage: 2,
      code: 'SOLVER_CONFLICT',
      constraintIds: finalSolve.conflictingConstraintIds,
      entityIds: [...involvedEntities],
      minimalConflictingIds: finalSolve.minimalConflictingIds,
      singleRemovalFixes: finalSolve.singleRemovalFixes,
      rolledBack: false,
      message: `Final sketch graph failed to converge (${finalSolve.status}, maxResidual=${finalSolve.maxResidual.toExponential(2)}).`,
    });
  }

  // Stage 3: Region extraction & topology diagnostics (including construction revolve-axis crossings).
  const bindingByRegion = new Map(finalSketch.regionBindings.map(b => [b.regionId, b]));
  const finalDetected = detectVectorNetworkRegions(asVectorNetwork(finalSketch), regionToleranceMm);
  const regions: SketchGraphRegionSummary[] = finalDetected
    .filter(r => r.area > 1e-12)
    .map(r => ({
      id: r.id,
      area: r.area,
      centroid: r.centroid,
      interiorPoint: r.interiorPoint,
      role: bindingByRegion.get(r.id)?.role ?? 'active',
      holeCount: r.holes.length,
      sourceEntityIds: r.sourceEntityIds,
    }));

  const diff = buildSketchGraphDiff(
    initialState,
    finalSketch,
    initialRegionIds,
    regions.map(r => r.id),
  );

  const warnings: SketchGraphWarning[] = [
    ...extraWarnings,
    ...detectStage3TopologyWarnings(finalSketch, microGapThresholdMm),
  ];
  for (const crossing of detectRevolveAxisCrossings(finalDetected, finalSketch.vertices, finalSketch.edges, options.revolveAxisSegmentId)) {
    warnings.push({
      stage: 3,
      code: 'REVOLVE_AXIS_CROSSING',
      severity: 'warning',
      entityIds: [crossing.regionId, crossing.axisSegmentId],
      location: crossing.location,
      message: crossing.message,
    });
  }
  for (const lostId of diff.lostRegions) {
    warnings.push({
      stage: 3,
      code: 'REGION_LOST',
      severity: 'warning',
      entityIds: [lostId],
      ...(initialRegionCentroidById.has(lostId) ? { location: initialRegionCentroidById.get(lostId) } : {}),
      message: `Previously closed region '${lostId}' was lost after applying the sketch graph operations.`,
    });
  }

  // Stage 4: Optional strict B-Rep extrude validation.
  let extrudeValidation: SketchGraphExtrudeValidation | null = null;
  if (options.validateExtrude) {
    extrudeValidation = runStage4ExtrudeValidation(finalSketch, options.validateExtrude.depthMm, regionToleranceMm);
    if (!extrudeValidation.valid) {
      warnings.push({
        stage: 4,
        code: 'EXTRUDE_INVALID',
        severity: 'error',
        entityIds: regions.filter(r => r.role === 'active').map(r => r.id),
        message: `Stage 4 extrude validation failed (${options.validateExtrude.depthMm} mm): ${extrudeValidation.issues.join('; ')}`,
      });
    }
  }

  // Stage 5: Dimension & design-intent sanity warnings.
  warnings.push(...detectStage5IntentWarnings(finalSketch, regions, finalSolve.redundantConstraintIds, finalSolve.status));

  const measuredDimensions = measureSketchGraphDimensions(finalSketch);

  const stage1SyntaxOk = opResults.every(r => r.ok || r.stage !== 1);
  const stage2SolverOk = finalSolve.solved && conflicts.every(c => c.rolledBack);
  const stage3RegionsOk =
    regions.every(r => r.area > 0)
    && !warnings.some(w => w.stage === 3 && (w.code === 'INVALID_COORDINATE' || w.code === 'SELF_INTERSECTION' || w.code === 'OPEN_ENDPOINT' || w.code === 'MICRO_GAP' || w.code === 'REVOLVE_AXIS_CROSSING'));
  const stage4ExtrudeOk = extrudeValidation ? extrudeValidation.valid : null;
  const stage5IntentOk = !warnings.some(w => w.stage === 5 && (w.code === 'INVALID_COORDINATE' || w.code === 'ZERO_LENGTH_SEGMENT' || w.code === 'DUPLICATE_SEGMENT' || w.code === 'OVERCONSTRAINED'));

  return {
    sketch: finalSketch,
    solved: finalSolve.solved,
    dof: finalSolve.dof,
    maxResidual: finalSolve.maxResidual,
    conflicts,
    regions,
    warnings,
    stages: {
      stage1SyntaxOk,
      stage2SolverOk,
      stage3RegionsOk,
      stage4ExtrudeOk,
      stage5IntentOk,
    },
    extrudeValidation,
    diff,
    opResults,
    appliedCount,
    rolledBackCount,
    measuredDimensions,
    migratedDimensions,
    overDefineProposals,
  };
}

// ---- #3555 Ergonomic Helpers: Driven Conversion, Over-Define Safe Add & Mirror-with-Symmetry ----------

export interface TryAddDimensionResult {
  readonly ok: boolean;
  readonly sketch: SketchGraphState;
  readonly overDefined: boolean;
  readonly suggestedDriven: boolean;
  readonly proposedDrivenConstraint: SketchGraphDimensionConstraint | null;
  readonly conflicts: readonly string[];
  readonly removableCandidates: readonly string[];
  readonly response: SketchGraphOpsResponse;
}

/**
 * Attempts to add a driving dimension constraint to `sketch`.
 * If adding it would over-define or conflict with existing constraints, refuses cleanly
 * (without corrupting solver state) and returns `{ overDefined: true, suggestedDriven: true, proposedDrivenConstraint, conflicts, removableCandidates }`.
 */
export function tryAddDimensionConstraint(
  sketch: SketchGraphState | VectorNetwork,
  constraint: Extract<SketchGraphConstraintInput, { readonly kind: SketchGraphDimensionKind }>,
  options: ApplySketchGraphOpsOptions = {},
): TryAddDimensionResult {
  const response = applySketchGraphOps(sketch, [{ type: 'add_constraint', constraint }], options);
  const opRes = response.opResults[0];
  const proposal = response.overDefineProposals[0];
  if (proposal) {
    return {
      ok: false,
      sketch: response.sketch,
      overDefined: true,
      suggestedDriven: true,
      proposedDrivenConstraint: proposal.proposedDrivenConstraint,
      conflicts: proposal.conflicts,
      removableCandidates: proposal.removableCandidates,
      response,
    };
  }
  return {
    ok: Boolean(opRes?.ok),
    sketch: response.sketch,
    overDefined: Boolean(opRes?.overDefined),
    suggestedDriven: Boolean(opRes?.suggestedDriven),
    proposedDrivenConstraint: opRes?.proposedDrivenConstraint ?? null,
    conflicts: response.conflicts.flatMap(c => c.constraintIds),
    removableCandidates: opRes?.removableCandidates ?? [],
    response,
  };
}

/**
 * Converts a driving dimension constraint into a driven/reference dimension (`driven: true`),
 * freeing its DOF while keeping its live measured value updated on every subsequent solve (#3555).
 */
export function convertConstraintToDriven(
  sketch: SketchGraphState | VectorNetwork,
  constraintId: string,
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  const state = toSketchGraphState(sketch);
  const existing = state.constraints.find(c => c.id === constraintId);
  if (!existing || !isDimensionConstraint(existing)) {
    return applySketchGraphOps(state, [{ type: 'set_dimension', constraintId, value: 1 }], options);
  }
  const measured = measureSketchGraphDimensionValue(state, existing) ?? existing.value;
  return applySketchGraphOps(
    state,
    [{ type: 'set_dimension', constraintId, value: measured, driven: true }],
    options,
  );
}

/**
 * Converts a driven/reference dimension back into a driving constraint (`driven: false`),
 * enforcing full over-define & solver conflict protection (#3555).
 */
export function convertConstraintToDriving(
  sketch: SketchGraphState | VectorNetwork,
  constraintId: string,
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  const state = toSketchGraphState(sketch);
  const existing = state.constraints.find(c => c.id === constraintId);
  if (!existing || !isDimensionConstraint(existing)) {
    return applySketchGraphOps(state, [{ type: 'set_dimension', constraintId, value: 1 }], options);
  }
  const measured = measureSketchGraphDimensionValue(state, existing) ?? existing.value;
  return applySketchGraphOps(
    state,
    [{ type: 'set_dimension', constraintId, value: measured, driven: false }],
    options,
  );
}

export interface MirrorWithSymmetryResult {
  readonly ok: boolean;
  readonly sketch: SketchGraphState;
  readonly mirroredVertexMap: Readonly<Record<string, string>>;
  readonly mirroredSegmentMap: Readonly<Record<string, string>>;
  readonly addedConstraintIds: readonly string[];
  readonly response: SketchGraphOpsResponse;
  readonly error?: string;
}

/**
 * Single-call Mirror + Symmetry helper (#3555):
 * Analytically reflects the requested vertices and/or segments (lines, arcs with negated bulge,
 * cubic Béziers with reflected control handles) across `axisSegmentId`, inserts the mirrored
 * entities into the sketch graph, attaches `symmetric` constraints pairing every original vertex
 * with its mirror across `axisSegmentId`, and solves cleanly with GCS.
 */
export function mirrorWithSymmetry(
  inputSketch: SketchGraphState | VectorNetwork,
  entityIds: readonly string[],
  axisSegmentId: string,
  options: ApplySketchGraphOpsOptions = {},
): MirrorWithSymmetryResult {
  const state = toSketchGraphState(inputSketch);
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));
  const axisEdge = eMap.get(axisSegmentId);
  if (!axisEdge || axisEdge.kind !== 'line') {
    const resp = applySketchGraphOps(state, [], options);
    return {
      ok: false,
      sketch: state,
      mirroredVertexMap: {},
      mirroredSegmentMap: {},
      addedConstraintIds: [],
      response: resp,
      error: `Mirror axis '${axisSegmentId}' must be an existing line segment.`,
    };
  }
  const axA = vMap.get(axisEdge.startVertexId);
  const axB = vMap.get(axisEdge.endVertexId);
  if (!axA || !axB || dist2([axA.x, axA.y], [axB.x, axB.y]) <= GEOM_EPS) {
    const resp = applySketchGraphOps(state, [], options);
    return {
      ok: false,
      sketch: state,
      mirroredVertexMap: {},
      mirroredSegmentMap: {},
      addedConstraintIds: [],
      response: resp,
      error: `Mirror axis '${axisSegmentId}' has degenerate endpoints.`,
    };
  }

  const axisP0: P2 = [axA.x, axA.y];
  const axisP1: P2 = [axB.x, axB.y];

  // Collect all unique vertices and segments to mirror (excluding the axis itself).
  const targetSegmentIds: string[] = [];
  const targetVertexSet = new Set<string>();
  const targetSegmentSet = new Set<string>();
  for (const id of entityIds) {
    if (id === axisSegmentId) continue;
    const edge = eMap.get(id);
    if (edge) {
      if (!targetSegmentSet.has(id)) {
        targetSegmentSet.add(id);
        targetSegmentIds.push(id);
        targetVertexSet.add(edge.startVertexId);
        targetVertexSet.add(edge.endVertexId);
      }
      continue;
    }
    if (vMap.has(id)) {
      targetVertexSet.add(id);
    }
  }

  if (targetVertexSet.size === 0 && targetSegmentIds.length === 0) {
    const resp = applySketchGraphOps(state, [], options);
    return {
      ok: false,
      sketch: state,
      mirroredVertexMap: {},
      mirroredSegmentMap: {},
      addedConstraintIds: [],
      response: resp,
      error: 'No valid vertices or segments found to mirror.',
    };
  }

  const usedVIds = new Set(state.vertices.map(v => v.id));
  const usedEIds = new Set(state.edges.map(e => e.id));
  const usedCIds = new Set(state.constraints.map(c => c.id));
  const ops: SketchGraphOp[] = [];
  const mirroredVertexMap: Record<string, string> = {};
  const mirroredSegmentMap: Record<string, string> = {};
  const addedConstraintIds: string[] = [];

  // 1. Mirror vertices (reusing vertices that lie directly on the mirror axis!).
  for (const vid of targetVertexSet) {
    const v = vMap.get(vid)!;
    const refPt = reflectPointAcrossLine([v.x, v.y], axisP0, axisP1);
    if (dist2([v.x, v.y], refPt) <= 1e-6) {
      mirroredVertexMap[vid] = vid;
      continue;
    }
    const mid = nextUniqueId(`${vid}_m`, usedVIds);
    usedVIds.add(mid);
    mirroredVertexMap[vid] = mid;
    ops.push({
      type: 'add_point',
      id: mid,
      x: refPt[0],
      y: refPt[1],
      ...(v.cornerRadius ? { cornerRadius: v.cornerRadius } : {}),
    });
  }

  // 2. Mirror segments analytically (negating arc bulge; reflecting cubic Bézier handles).
  for (const sid of targetSegmentIds) {
    const e = eMap.get(sid)!;
    const mStart = mirroredVertexMap[e.startVertexId] ?? e.startVertexId;
    const mEnd = mirroredVertexMap[e.endVertexId] ?? e.endVertexId;
    if (mStart === mEnd) continue;
    const mid = nextUniqueId(`${sid}_m`, usedEIds);
    usedEIds.add(mid);
    mirroredSegmentMap[sid] = mid;
    if (e.kind === 'arc') {
      ops.push({
        type: 'add_segment',
        id: mid,
        startVertexId: mStart,
        endVertexId: mEnd,
        kind: 'arc',
        bulge: -(e.bulge ?? 0),
        ...(e.construction ? { construction: true } : {}),
      });
    } else if (e.kind === 'bezier') {
      const va = vMap.get(e.startVertexId)!;
      const vb = vMap.get(e.endVertexId)!;
      const cp1: P2 = e.cp1 ?? [va.x + (vb.x - va.x) / 3, va.y + (vb.y - va.y) / 3];
      const cp2: P2 = e.cp2 ?? [va.x + (2 * (vb.x - va.x)) / 3, va.y + (2 * (vb.y - va.y)) / 3];
      ops.push({
        type: 'add_segment',
        id: mid,
        startVertexId: mStart,
        endVertexId: mEnd,
        kind: 'bezier',
        cp1: reflectPointAcrossLine(cp1, axisP0, axisP1),
        cp2: reflectPointAcrossLine(cp2, axisP0, axisP1),
        ...(e.construction ? { construction: true } : {}),
      });
    } else {
      ops.push({
        type: 'add_segment',
        id: mid,
        startVertexId: mStart,
        endVertexId: mEnd,
        kind: 'line',
        ...(e.construction ? { construction: true } : {}),
      });
    }
  }

  // 3. Attach `symmetric` constraints pairing each mirrored vertex with its original across `axisSegmentId`.
  for (const [origId, mirId] of Object.entries(mirroredVertexMap)) {
    if (origId === mirId) continue;
    const cid = nextUniqueId(`sym_${origId}_`, usedCIds);
    usedCIds.add(cid);
    addedConstraintIds.push(cid);
    ops.push({
      type: 'add_constraint',
      constraint: { id: cid, kind: 'symmetric', aVertexId: origId, bVertexId: mirId, axisSegmentId },
    });
  }
  // For mirrored arcs, tie equal_radius so curvature tracks dimension edits on either side.
  for (const [origSid, mirSid] of Object.entries(mirroredSegmentMap)) {
    const origEdge = eMap.get(origSid);
    if (origEdge?.kind === 'arc' && Math.abs(origEdge.bulge ?? 0) > 1e-9) {
      const cid = nextUniqueId(`symr_${origSid}_`, usedCIds);
      usedCIds.add(cid);
      addedConstraintIds.push(cid);
      ops.push({
        type: 'add_constraint',
        constraint: { id: cid, kind: 'equal_radius', segmentAId: origSid, segmentBId: mirSid },
      });
    }
  }

  const response = applySketchGraphOps(state, ops, options);
  return {
    ok: response.solved && response.rolledBackCount === 0,
    sketch: response.sketch,
    mirroredVertexMap,
    mirroredSegmentMap,
    addedConstraintIds,
    response,
  };
}

/**
 * Pure non-mutating preview for human-in-the-loop review: evaluates the full 5-stage validation
 * ladder and structured `diff` without committing to the caller's live sketch state.
 */
export function previewSketchGraphOps(
  sketch: SketchGraphState | VectorNetwork,
  ops: readonly SketchGraphOp[],
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  return applySketchGraphOps(sketch, ops, options);
}

/**
 * Human-in-the-loop partial approval helper: applies only the user-approved operation indices
 * from a candidate agent batch while preserving canonical ordering.
 */
export function applyApprovedSketchGraphOps(
  sketch: SketchGraphState | VectorNetwork,
  ops: readonly SketchGraphOp[],
  approvedOpIndices: readonly number[],
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  const approvedSet = new Set(approvedOpIndices);
  const filteredOps = ops.filter((_, idx) => approvedSet.has(idx));
  return applySketchGraphOps(sketch, filteredOps, options);
}
