// Engineering physics chat tool handlers (#999):
// query.stability (check_stability), query.drop_settle (simulate_drop_settle),
// and assembly.motion_clearance (check_motion_clearance).
import {
  evaluateDocDropSettle,
  evaluateDocMotionClearance,
  evaluateDocStability,
} from '../../analysis/engineeringPhysics';
import { isObj } from '../../util/guards';
import { type ChatState, type Evaluate, type PartHandler, type ToolOutcome, fail, json } from '../toolKit';

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec3Tuple(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(isFiniteNumber);
}

function isNumberRecord(v: unknown): v is Record<string, number> {
  return isObj(v) && Object.values(v).every(isFiniteNumber);
}

async function checkStabilityTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  if (args.datumZ !== undefined && !isFiniteNumber(args.datumZ)) {
    return fail(state, '"datumZ" must be a finite number (mm).');
  }
  if (args.minMarginMm !== undefined && !isFiniteNumber(args.minMarginMm)) {
    return fail(state, '"minMarginMm" must be a finite number (mm).');
  }
  if (args.gravity !== undefined && !isVec3Tuple(args.gravity)) {
    return fail(state, '"gravity" must be a 3-number vector [gx, gy, gz].');
  }
  if (args.includeInstances !== undefined && typeof args.includeInstances !== 'boolean') {
    return fail(state, '"includeInstances" must be a boolean.');
  }
  try {
    const result = evaluateDocStability(state.doc, state.bodies, {
      ...(args.datumZ !== undefined ? { datumZ: args.datumZ } : {}),
      ...(args.minMarginMm !== undefined ? { minMarginMm: args.minMarginMm } : {}),
      ...(args.gravity !== undefined ? { gravity: args.gravity } : {}),
      ...(args.includeInstances !== undefined ? { includeInstances: args.includeInstances } : {}),
    });
    if (!result) {
      return fail(state, 'The part has no evaluated solid bodies to check stability.');
    }
    return {
      state,
      content: json(result),
      isError: false,
      changed: false,
      summary: `${result.status} (margin ${result.marginMm} mm, mass ${result.totalMassKg} kg)`,
    };
  } catch (err) {
    return fail(state, err instanceof Error ? err.message : String(err));
  }
}

async function simulateDropSettleTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  if (args.datumZ !== undefined && !isFiniteNumber(args.datumZ)) {
    return fail(state, '"datumZ" must be a finite number (mm).');
  }
  if (args.dropHeightMm !== undefined && (!isFiniteNumber(args.dropHeightMm) || args.dropHeightMm < 0)) {
    return fail(state, '"dropHeightMm" must be a non-negative finite number (mm).');
  }
  if (args.durationSec !== undefined && (!isFiniteNumber(args.durationSec) || args.durationSec <= 0)) {
    return fail(state, '"durationSec" must be a positive finite number (s).');
  }
  if (args.body !== undefined && (typeof args.body !== 'string' || !args.body)) {
    return fail(state, '"body" must be a body key string.');
  }
  try {
    const result = evaluateDocDropSettle(state.doc, state.bodies, {
      ...(args.datumZ !== undefined ? { datumZ: args.datumZ } : {}),
      ...(args.dropHeightMm !== undefined ? { dropHeightMm: args.dropHeightMm } : {}),
      ...(args.durationSec !== undefined ? { durationSec: args.durationSec } : {}),
      ...(args.body !== undefined ? { body: args.body } : {}),
    });
    return {
      state,
      content: json(result),
      isError: false,
      changed: false,
      summary: `${result.bodyId}: ${result.converged ? 'settled' : 'unsettled'} (Δz ${result.heightDeltaMm} mm, tilt ${result.tiltDeg}°)`,
    };
  } catch (err) {
    return fail(state, err instanceof Error ? err.message : String(err));
  }
}

async function checkMotionClearanceTool(
  state: ChatState,
  args: Record<string, unknown>,
  evaluate: Evaluate,
): Promise<ToolOutcome> {
  if (!isNumberRecord(args.to)) {
    return fail(state, '"to" must be an object mapping joint keys to finite numbers (degrees or mm).');
  }
  if (args.from !== undefined && !isNumberRecord(args.from)) {
    return fail(state, '"from" must be an object mapping joint keys to finite numbers (degrees or mm).');
  }
  if (args.steps !== undefined && (!Number.isInteger(args.steps) || (args.steps as number) < 1 || (args.steps as number) > 200)) {
    return fail(state, '"steps" must be an integer between 1 and 200.');
  }
  if (args.minClearanceMm !== undefined && (!isFiniteNumber(args.minClearanceMm) || args.minClearanceMm < 0)) {
    return fail(state, '"minClearanceMm" must be a non-negative finite number (mm).');
  }
  if (args.stopOnFirstCollision !== undefined && typeof args.stopOnFirstCollision !== 'boolean') {
    return fail(state, '"stopOnFirstCollision" must be a boolean.');
  }
  try {
    const result = await evaluateDocMotionClearance(state.doc, state.bodies, evaluate, {
      to: args.to,
      ...(args.from !== undefined ? { from: args.from } : {}),
      ...(args.steps !== undefined ? { steps: args.steps as number } : {}),
      ...(args.minClearanceMm !== undefined ? { minClearanceMm: args.minClearanceMm } : {}),
      ...(args.stopOnFirstCollision !== undefined ? { stopOnFirstCollision: args.stopOnFirstCollision } : {}),
    });
    const summary = result.colliding && result.firstCollision
      ? `collision ${result.firstCollision.partA}/${result.firstCollision.partB} at step ${result.firstCollision.stepIndex} (${result.firstCollision.clearanceMm} mm)`
      : result.minClearanceMm !== null
        ? `${result.ok ? 'clear' : 'below min clearance'} (min ${result.minClearanceMm} mm)`
        : 'no eligible part pairs';
    return {
      state,
      content: json(result),
      isError: false,
      changed: false,
      summary,
    };
  } catch (err) {
    return fail(state, err instanceof Error ? err.message : String(err));
  }
}

/** Engineering physics handlers, keyed by v1 handler name. */
export const PHYSICS_HANDLERS: Readonly<Record<string, PartHandler>> = {
  check_stability: checkStabilityTool,
  simulate_drop_settle: simulateDropSettleTool,
  check_motion_clearance: checkMotionClearanceTool,
};
