import type { BodyResult } from '../../engine/evaluate';
import { r6 } from '../../util/round';

export type ScriptSemanticHintCode =
  | 'BOOLEAN_NOOP_CUT'
  | 'KISSING_CONTACT_MULTI_BODY'
  | 'SKIN_WALL_WARNING'
  | 'FILLET_OVERFLOW_SUGGEST'
  | 'ASSEMBLY_CLASH_AT_MATE';

export type ScriptSemanticHintSeverity = 'info' | 'warning' | 'error';

export interface ScriptSemanticHint {
  readonly code: ScriptSemanticHintCode;
  readonly severity: ScriptSemanticHintSeverity;
  readonly line: number | null;
  readonly tool?: string;
  readonly message: string;
  readonly repairHint: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface StepSemanticHintInput {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly line: number | null;
  readonly beforeBodies: readonly BodyResult[];
  readonly afterBodies: readonly BodyResult[];
}

export interface RefusalSemanticHintInput {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly line: number | null;
  readonly reason: string;
  readonly beforeBodies: readonly BodyResult[];
}

const VOLUME_EPS_MM3 = 1e-4;
const KISSING_GAP_TOL_MM = 2e-3;
const SKIN_WALL_MAX_MM = 0.05;

function totalBodyVolume(bodies: readonly BodyResult[]): { sum: number; valid: boolean } {
  let sum = 0;
  let valid = true;
  for (const b of bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume)) {
      sum += b.volume;
    } else {
      valid = false;
    }
  }
  return { sum, valid };
}

function totalPieces(bodies: readonly BodyResult[]): number {
  let count = 0;
  for (const b of bodies) {
    count += typeof b.pieces === 'number' && Number.isFinite(b.pieces) && b.pieces >= 1 ? b.pieces : 1;
  }
  return count;
}

function getCommandName(tool: string, args: Readonly<Record<string, unknown>>): string {
  if (tool === 'run_command' && typeof args.command === 'string') {
    return args.command.toLowerCase();
  }
  return tool.toLowerCase();
}

function isSubtractiveStep(tool: string, args: Readonly<Record<string, unknown>>): boolean {
  const cmd = getCommandName(tool, args);
  if (
    cmd === 'difference'
    || cmd === 'hole'
    || cmd === 'pocket'
    || cmd === 'cut_parts'
    || cmd === 'counterbore'
    || cmd === 'countersink'
    || cmd === 'slot'
    || cmd === 'groove'
  ) {
    return true;
  }
  if (cmd === 'extrude' || cmd === 'revolve' || cmd === 'sweep') {
    const vals = args.values;
    if (vals && typeof vals === 'object' && !Array.isArray(vals)) {
      const op = String((vals as Record<string, unknown>).op ?? (vals as Record<string, unknown>).operation ?? '').toLowerCase();
      if (op === 'cut' || op === 'subtract' || op === 'difference') return true;
    }
  }
  if (tool === 'add_features' && Array.isArray(args.features)) {
    for (const f of args.features) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) continue;
      const rec = f as Record<string, unknown>;
      const kind = String(rec.kind ?? '').toLowerCase();
      const op = String(rec.op ?? rec.operation ?? '').toLowerCase();
      if (kind === 'hole' || kind === 'pocket') return true;
      if (kind === 'boolean' && (op === 'difference' || op === 'subtract' || op === 'cut')) return true;
      if ((kind === 'extrude' || kind === 'revolve' || kind === 'sweep') && (op === 'cut' || op === 'subtract')) return true;
    }
  }
  return false;
}

function isAdditiveMergeStep(tool: string, args: Readonly<Record<string, unknown>>): boolean {
  const cmd = getCommandName(tool, args);
  if (cmd === 'union') return true;
  if (cmd === 'extrude' || cmd === 'revolve' || cmd === 'sweep') {
    const vals = args.values;
    if (vals && typeof vals === 'object' && !Array.isArray(vals)) {
      const op = String((vals as Record<string, unknown>).op ?? (vals as Record<string, unknown>).operation ?? '').toLowerCase();
      if (op === 'add' || op === 'join' || op === 'union') return true;
    }
  }
  if (tool === 'add_features' && Array.isArray(args.features)) {
    for (const f of args.features) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) continue;
      const rec = f as Record<string, unknown>;
      const kind = String(rec.kind ?? '').toLowerCase();
      const op = String(rec.op ?? rec.operation ?? '').toLowerCase();
      if (kind === 'boolean' && (op === 'union' || op === 'add' || op === 'join')) return true;
      if ((kind === 'extrude' || kind === 'revolve' || kind === 'sweep') && (op === 'add' || op === 'join' || op === 'union')) return true;
    }
  }
  return false;
}

function bodyBounds(body: BodyResult): { min: readonly [number, number, number]; max: readonly [number, number, number] } | null {
  const b = body.mesh?.bounds;
  if (!b || !b.min.every(Number.isFinite) || !b.max.every(Number.isFinite)) return null;
  return b;
}

function findKissingBodyPair(
  bodies: readonly BodyResult[],
): { a: string; b: string; axis: 'X' | 'Y' | 'Z'; gapMm: number } | null {
  const axes: readonly ('X' | 'Y' | 'Z')[] = ['X', 'Y', 'Z'];
  for (let i = 0; i < bodies.length; i++) {
    const ba = bodyBounds(bodies[i]);
    if (!ba) continue;
    for (let j = i + 1; j < bodies.length; j++) {
      const bb = bodyBounds(bodies[j]);
      if (!bb) continue;
      // Signed gap along each axis: > 0 separated, ~0 kissing/tangent, < 0 overlapping
      const gaps: [number, number, number] = [
        Math.max(ba.min[0] - bb.max[0], bb.min[0] - ba.max[0]),
        Math.max(ba.min[1] - bb.max[1], bb.min[1] - ba.max[1]),
        Math.max(ba.min[2] - bb.max[2], bb.min[2] - ba.max[2]),
      ];
      let kissingAxis = -1;
      let overlappingOtherAxes = 0;
      for (let k = 0; k < 3; k++) {
        if (Math.abs(gaps[k]) <= KISSING_GAP_TOL_MM) {
          kissingAxis = k;
        } else if (gaps[k] < -KISSING_GAP_TOL_MM) {
          overlappingOtherAxes++;
        }
      }
      if (kissingAxis >= 0 && overlappingOtherAxes >= 2) {
        return {
          a: bodies[i].key,
          b: bodies[j].key,
          axis: axes[kissingAxis],
          gapMm: r6(gaps[kissingAxis]),
        };
      }
    }
  }
  return null;
}

function minExtentMm(body: BodyResult): { minDim: number; axis: 'X' | 'Y' | 'Z' } | null {
  const b = bodyBounds(body);
  if (!b) return null;
  const dx = b.max[0] - b.min[0];
  const dy = b.max[1] - b.min[1];
  const dz = b.max[2] - b.min[2];
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return null;
  if (dx <= dy && dx <= dz) return { minDim: dx, axis: 'X' };
  if (dy <= dx && dy <= dz) return { minDim: dy, axis: 'Y' };
  return { minDim: dz, axis: 'Z' };
}

/**
 * Inspects before/after evaluated bodies for a single script step to emit actionable
 * semantic diagnostics (`BOOLEAN_NOOP_CUT`, `KISSING_CONTACT_MULTI_BODY`, `SKIN_WALL_WARNING`)
 * without running any extra `evaluateDoc` passes.
 */
export function detectStepSemanticHints(input: StepSemanticHintInput): ScriptSemanticHint[] {
  const hints: ScriptSemanticHint[] = [];
  const cmd = getCommandName(input.tool, input.args);
  const volBefore = totalBodyVolume(input.beforeBodies);
  const volAfter = totalBodyVolume(input.afterBodies);

  // 1. BOOLEAN_NOOP_CUT: subtractive step removed 0 mm³ from target solid
  if (isSubtractiveStep(input.tool, input.args) && input.beforeBodies.length > 0) {
    // For boolean difference([target, tool]), `tool` is consumed while `target` remains:
    // compare target body volume before vs resulting target body volume after!
    const rawBodies = Array.isArray(input.args.bodies)
      ? input.args.bodies.filter((x): x is string => typeof x === 'string')
      : [];
    const targetKey = rawBodies.length >= 2 ? rawBodies[0] : null;
    const targetBefore = targetKey ? input.beforeBodies.find(b => b.key === targetKey) : undefined;
    const targetAfter = targetKey
      ? (input.afterBodies.find(b => b.key === targetKey) ?? (input.afterBodies.length === 1 ? input.afterBodies[0] : undefined))
      : undefined;

    const useTargetComparison = Boolean(
      targetBefore
      && targetAfter
      && typeof targetBefore.volume === 'number'
      && Number.isFinite(targetBefore.volume)
      && typeof targetAfter.volume === 'number'
      && Number.isFinite(targetAfter.volume),
    );
    const refVolBefore = useTargetComparison ? (targetBefore!.volume as number) : volBefore.sum;
    const refVolAfter = useTargetComparison ? (targetAfter!.volume as number) : volAfter.sum;
    const effectiveDelta = r6(refVolAfter - refVolBefore);

    if ((useTargetComparison || (volBefore.valid && volAfter.valid)) && Math.abs(effectiveDelta) <= VOLUME_EPS_MM3) {
      hints.push({
        code: 'BOOLEAN_NOOP_CUT',
        severity: 'warning',
        line: input.line,
        tool: cmd,
        message: `Subtractive operation "${cmd}" removed 0 mm³ from target (Δvolume=${effectiveDelta} mm³).`,
        repairHint:
          'Verify cutter position, Z-depth, and face normal direction so the cutting solid actually intersects the target body.',
        details: {
          command: cmd,
          ...(targetKey ? { targetBody: targetKey } : {}),
          volumeBeforeMm3: r6(refVolBefore),
          volumeAfterMm3: r6(refVolAfter),
          deltaVolumeMm3: effectiveDelta,
        },
      });
    }
  }

  // 2. KISSING_CONTACT_MULTI_BODY: additive/union step resulted in multi-body/multi-piece tangent contact
  const piecesBefore = totalPieces(input.beforeBodies);
  const piecesAfter = totalPieces(input.afterBodies);
  const kissingPair = findKissingBodyPair(input.afterBodies);
  if (isAdditiveMergeStep(input.tool, input.args)) {
    const failedToMerge =
      (cmd === 'union' && piecesBefore >= 2 && piecesAfter >= piecesBefore)
      || input.afterBodies.some(b => (b.pieces ?? 1) > 1)
      || (input.afterBodies.length > 1 && kissingPair !== null);
    if (failedToMerge) {
      hints.push({
        code: 'KISSING_CONTACT_MULTI_BODY',
        severity: 'warning',
        line: input.line,
        tool: cmd,
        message: kissingPair
          ? `Operation "${cmd}" left touching bodies (${kissingPair.a}, ${kissingPair.b}) unmerged at ${kissingPair.axis}-axis tangent contact (gap=${kissingPair.gapMm} mm).`
          : `Operation "${cmd}" produced ${piecesAfter} disconnected solid pieces instead of merging into a single solid.`,
        repairHint:
          'Overlap mating solids by 0.05–0.10 mm along the contact normal before union so faces intersect cleanly instead of touching tangentially.',
        details: {
          command: cmd,
          piecesBefore,
          piecesAfter,
          bodyCountAfter: input.afterBodies.length,
          ...(kissingPair ? { kissingPair } : {}),
        },
      });
    }
  } else if (kissingPair !== null && input.afterBodies.length > input.beforeBodies.length) {
    // New body placed flush/tangentially against an existing body without union/overlap
    hints.push({
      code: 'KISSING_CONTACT_MULTI_BODY',
      severity: 'info',
      line: input.line,
      tool: cmd,
      message: `New solid "${kissingPair.b}" touches "${kissingPair.a}" tangentially along ${kissingPair.axis} (gap=${kissingPair.gapMm} mm) as a separate body.`,
      repairHint:
        'If a single unified solid is intended, overlap by 0.05–0.10 mm and union([a, b]); if distinct parts are intended, place them as assembly instances.',
      details: {
        command: cmd,
        kissingPair,
        bodyCountAfter: input.afterBodies.length,
      },
    });
  }

  // 3. SKIN_WALL_WARNING: subtractive step left an ultra-thin leftover skin/sliver (<= 0.05 mm)
  if (isSubtractiveStep(input.tool, input.args) && input.afterBodies.length > 0) {
    for (const b of input.afterBodies) {
      const ext = minExtentMm(b);
      if (ext && ext.minDim > 0 && ext.minDim <= SKIN_WALL_MAX_MM) {
        hints.push({
          code: 'SKIN_WALL_WARNING',
          severity: 'warning',
          line: input.line,
          tool: cmd,
          message: `Subtractive operation "${cmd}" left an ultra-thin skin sliver on body "${b.key}" (${r6(ext.minDim)} mm along ${ext.axis}).`,
          repairHint:
            'Extend the cutting depth or profile boundary by +0.5 mm past the outer face to eliminate zero-thickness leftover skins.',
          details: {
            command: cmd,
            bodyKey: b.key,
            axis: ext.axis,
            thicknessMm: r6(ext.minDim),
          },
        });
        break;
      }
    }
  }

  return hints;
}

/**
 * Inspects a refused script step (e.g. fillet/chamfer radius overflow) to emit
 * an actionable repair suggestion before the script rolls back.
 */
export function detectRefusalSemanticHints(input: RefusalSemanticHintInput): ScriptSemanticHint[] {
  const hints: ScriptSemanticHint[] = [];
  const cmd = getCommandName(input.tool, input.args);
  const lowerReason = input.reason.toLowerCase();
  const isBlendCmd = cmd === 'fillet' || cmd === 'chamfer'
    || /\b(fillet|chamfer|blend)\b/.test(lowerReason);

  if (isBlendCmd) {
    const vals = (input.args.values && typeof input.args.values === 'object' && !Array.isArray(input.args.values))
      ? (input.args.values as Record<string, unknown>)
      : {};
    const requestedRaw = vals.radius ?? vals.r ?? vals.distance ?? vals.d;
    const requestedMm = typeof requestedRaw === 'number' && Number.isFinite(requestedRaw) && requestedRaw > 0
      ? requestedRaw
      : null;

    // Estimate a conservative geometric ceiling from the smallest body extent (if available)
    let minBodyDim: number | null = null;
    for (const b of input.beforeBodies) {
      const ext = minExtentMm(b);
      if (ext && ext.minDim > 0) {
        minBodyDim = minBodyDim === null ? ext.minDim : Math.min(minBodyDim, ext.minDim);
      }
    }

    const ceilingFromBody = minBodyDim !== null ? r6(Math.max(0.1, minBodyDim * 0.4)) : null;
    const suggestedRadiusMm = requestedMm !== null
      ? r6(
          ceilingFromBody !== null
            ? Math.min(requestedMm * 0.5, ceilingFromBody)
            : requestedMm * 0.5,
        )
      : ceilingFromBody;

    hints.push({
      code: 'FILLET_OVERFLOW_SUGGEST',
      severity: 'error',
      line: input.line,
      tool: cmd,
      message: requestedMm !== null
        ? `${cmd} radius/distance ${requestedMm} mm exceeded local geometric ceiling (${input.reason}).`
        : `${cmd} failed due to edge/radius geometric limit (${input.reason}).`,
      repairHint: suggestedRadiusMm !== null
        ? `Reduce ${cmd} radius/distance to <= ${suggestedRadiusMm} mm or pass { overflow: "auto" } to consume narrow adjacent faces.`
        : `Reduce ${cmd} radius/distance below half the shortest adjacent edge/wall thickness or pass { overflow: "auto" }.`,
      details: {
        command: cmd,
        ...(requestedMm !== null ? { requestedMm } : {}),
        ...(suggestedRadiusMm !== null ? { suggestedRadiusMm } : {}),
        ...(ceilingFromBody !== null ? { estimatedCeilingMm: ceilingFromBody } : {}),
      },
    });
  }

  if (
    isSubtractiveStep(input.tool, input.args)
    && /(do not intersect|does not overlap|no overlap|without cutting|disjoint|outside|miss|nothing to cut|did not cut|empty)/i.test(lowerReason)
  ) {
    hints.push({
      code: 'BOOLEAN_NOOP_CUT',
      severity: 'error',
      line: input.line,
      tool: cmd,
      message: `Subtractive operation "${cmd}" did not intersect the target solid (${input.reason}).`,
      repairHint:
        'Verify cutter position, Z-depth, and face normal direction so the cutting solid intersects the target body.',
      details: { command: cmd, deltaVolumeMm3: 0 },
    });
  }

  return hints;
}

/**
 * Post-evaluation static check for standalone `.bcad` evaluation (when no script step deltas ran):
 * detects touching multi-body solids (`KISSING_CONTACT_MULTI_BODY`) and thin slivers (`SKIN_WALL_WARNING`).
 */
export function detectPostEvalBodyHints(bodies: readonly BodyResult[]): ScriptSemanticHint[] {
  const hints: ScriptSemanticHint[] = [];
  if (bodies.length > 1) {
    const kissing = findKissingBodyPair(bodies);
    if (kissing) {
      hints.push({
        code: 'KISSING_CONTACT_MULTI_BODY',
        severity: 'warning',
        line: null,
        message: `Bodies "${kissing.a}" and "${kissing.b}" touch tangentially along ${kissing.axis} (gap=${kissing.gapMm} mm) without merging.`,
        repairHint:
          'Overlap mating solids by 0.05–0.10 mm along the contact normal before union, or separate them into assembly instances.',
        details: { kissingPair: kissing },
      });
    }
  }
  for (const b of bodies) {
    if ((b.pieces ?? 1) > 1) {
      hints.push({
        code: 'KISSING_CONTACT_MULTI_BODY',
        severity: 'warning',
        line: null,
        message: `Body "${b.key}" contains ${b.pieces} disconnected solid pieces.`,
        repairHint:
          'Ensure intersecting solids overlap by 0.05–0.10 mm before boolean union so no disconnected islands remain.',
        details: { bodyKey: b.key, pieces: b.pieces },
      });
    }
    const ext = minExtentMm(b);
    if (ext && ext.minDim > 0 && ext.minDim <= SKIN_WALL_MAX_MM) {
      hints.push({
        code: 'SKIN_WALL_WARNING',
        severity: 'warning',
        line: null,
        message: `Body "${b.key}" has an ultra-thin dimension (${r6(ext.minDim)} mm along ${ext.axis}).`,
        repairHint:
          'Extend cuts through outer faces by +0.5 mm or thicken the wall above manufacturing minimums.',
        details: { bodyKey: b.key, axis: ext.axis, thicknessMm: r6(ext.minDim) },
      });
    }
  }
  return hints;
}
