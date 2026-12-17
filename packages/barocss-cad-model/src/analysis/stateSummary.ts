/**
 * #4596 — Common post-edit `stateSummary` for mutation responses.
 * Bundles revision, body geometry totals, requirement check status,
 * unconfirmed assumption count, and before/after deltas so callers can
 * judge mutation impact without issuing a separate check call.
 */
import type { StudioDoc } from '../doc/types';
import type { Report } from '../engine/schema/spec';
import { revisionOf } from '../util/revision';

export const STATE_SUMMARY_SCHEMA = 'barocss.state-summary/v1' as const;

export type StateSummaryCheckStatus = 'pass' | 'fail' | 'unknown' | 'not_run';

export interface StateSummaryBodyInput {
  readonly key: string;
  readonly volume?: number;
  readonly massG?: number;
  readonly mesh?: {
    readonly bounds?: {
      readonly min: readonly [number, number, number];
      readonly max: readonly [number, number, number];
    };
  };
}

export interface StateSummaryBBox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface StateSummaryBodies {
  readonly count: number;
  readonly names: readonly string[];
  readonly bbox: StateSummaryBBox | null;
  readonly totalVolumeMM3: number;
  readonly totalMassG: number;
}

export interface StateSummaryCheck {
  readonly status: StateSummaryCheckStatus;
  readonly pass: number;
  readonly fail: number;
  readonly unknown: number;
  readonly hardFailing: number;
}

export interface StateSummaryDeltas {
  readonly bodyCount: number | null;
  readonly volumeMM3: number | null;
  readonly massG: number | null;
  readonly requirementsPassed: number | null;
  readonly requirementsFailed: number | null;
  readonly unconfirmedCount: number | null;
}

export interface StateSummary {
  readonly schema: typeof STATE_SUMMARY_SCHEMA;
  readonly revision: string;
  readonly bodies: StateSummaryBodies;
  readonly check: StateSummaryCheck;
  readonly unconfirmedCount: number;
  readonly deltas: StateSummaryDeltas;
}

export interface BuildStateSummaryInput {
  readonly doc: StudioDoc;
  readonly bodies?: readonly StateSummaryBodyInput[];
  readonly report?: Report | null;
  readonly unconfirmedCount?: number;
  readonly previous?: StateSummary | null;
}

function round6(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : 0;
}

function summarizeBodies(bodies: readonly StateSummaryBodyInput[] | undefined): StateSummaryBodies {
  if (!bodies || bodies.length === 0) {
    return { count: 0, names: [], bbox: null, totalVolumeMM3: 0, totalMassG: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasBounds = false;
  let totalVolumeMM3 = 0;
  let totalMassG = 0;
  const names: string[] = [];

  for (const body of bodies) {
    names.push(body.key);
    if (typeof body.volume === 'number' && Number.isFinite(body.volume)) {
      totalVolumeMM3 += body.volume;
    }
    if (typeof body.massG === 'number' && Number.isFinite(body.massG)) {
      totalMassG += body.massG;
    }
    const b = body.mesh?.bounds;
    if (b) {
      hasBounds = true;
      if (b.min[0] < minX) minX = b.min[0];
      if (b.min[1] < minY) minY = b.min[1];
      if (b.min[2] < minZ) minZ = b.min[2];
      if (b.max[0] > maxX) maxX = b.max[0];
      if (b.max[1] > maxY) maxY = b.max[1];
      if (b.max[2] > maxZ) maxZ = b.max[2];
    }
  }

  return {
    count: bodies.length,
    names,
    bbox: hasBounds
      ? {
          min: [round6(minX), round6(minY), round6(minZ)],
          max: [round6(maxX), round6(maxY), round6(maxZ)],
          size: [round6(maxX - minX), round6(maxY - minY), round6(maxZ - minZ)],
        }
      : null,
    totalVolumeMM3: round6(totalVolumeMM3),
    totalMassG: round6(totalMassG),
  };
}

function summarizeCheck(report: Report | null | undefined): StateSummaryCheck {
  if (!report) {
    return { status: 'not_run', pass: 0, fail: 0, unknown: 0, hardFailing: 0 };
  }
  const { pass, fail, unknown, hard_failing } = report.summary;
  const status: StateSummaryCheckStatus =
    fail > 0 || hard_failing > 0 ? 'fail' : unknown > 0 ? 'unknown' : 'pass';
  return { status, pass, fail, unknown, hardFailing: hard_failing };
}

/** Count unconfirmed/estimated assumptions declared on a StudioDoc. */
export function countUnconfirmedAssumptions(doc: StudioDoc): number {
  let count = 0;
  const asRecord = doc as unknown as Record<string, unknown>;
  const assumptions = asRecord.assumptions;
  if (Array.isArray(assumptions)) {
    for (const item of assumptions) {
      if (item && typeof item === 'object' && (item as Record<string, unknown>).confirmed !== true) {
        count++;
      }
    }
  }
  const pcb = asRecord.pcb as { components?: readonly { thermal?: { source?: string } }[] } | undefined;
  if (Array.isArray(pcb?.components)) {
    for (const comp of pcb.components) {
      if (comp?.thermal?.source === 'estimated') count++;
    }
  }
  return count;
}

function numericDelta(current: number, previous: number | undefined): number | null {
  if (previous === undefined || !Number.isFinite(previous) || !Number.isFinite(current)) {
    return null;
  }
  return round6(current - previous);
}

/** Build a standardized post-edit `stateSummary` with optional deltas against a prior summary. */
export function buildStateSummary(input: BuildStateSummaryInput): StateSummary {
  const revision = revisionOf(input.doc);
  const bodies = summarizeBodies(input.bodies);
  const check = summarizeCheck(input.report);
  const unconfirmedCount =
    typeof input.unconfirmedCount === 'number' && Number.isFinite(input.unconfirmedCount)
      ? Math.max(0, Math.floor(input.unconfirmedCount))
      : countUnconfirmedAssumptions(input.doc);

  const prev = input.previous ?? null;
  const checkRanBoth = prev !== null && prev.check.status !== 'not_run' && check.status !== 'not_run';

  return {
    schema: STATE_SUMMARY_SCHEMA,
    revision,
    bodies,
    check,
    unconfirmedCount,
    deltas: {
      bodyCount: prev ? numericDelta(bodies.count, prev.bodies.count) : null,
      volumeMM3: prev ? numericDelta(bodies.totalVolumeMM3, prev.bodies.totalVolumeMM3) : null,
      massG: prev ? numericDelta(bodies.totalMassG, prev.bodies.totalMassG) : null,
      requirementsPassed: checkRanBoth ? numericDelta(check.pass, prev.check.pass) : null,
      requirementsFailed: checkRanBoth ? numericDelta(check.fail, prev.check.fail) : null,
      unconfirmedCount: prev ? numericDelta(unconfirmedCount, prev.unconfirmedCount) : null,
    },
  };
}

/** Attach a standardized `stateSummary` field onto any mutation response payload. */
export function attachStateSummary<T extends Record<string, unknown>>(
  response: T,
  input: BuildStateSummaryInput,
): T & { readonly stateSummary: StateSummary } {
  return {
    ...response,
    stateSummary: buildStateSummary(input),
  };
}
