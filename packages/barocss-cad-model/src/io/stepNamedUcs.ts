import {
  brepMassProperties,
  checkBrep,
  importStep,
  inspectStepNamedCoordinateSystems,
  transformLocalPointByNamedUcs,
  type StepNamedCoordinateSystemRecord,
  type StepNamedCoordinateSystemReport,
} from '@barocss/cad';
import { emptyDoc, withNode } from '../engine/doc';
import type { StudioDoc } from '../doc/types';
import { exportStudioStep, type StudioStep } from '../engine/evaluate';
import { revisionOf } from '../util/revision';

type StudioDatum = NonNullable<StudioDoc['references']>['datums'][number];

export interface StepNamedUcsRoundTripResult {
  readonly exported: StudioStep;
  readonly readback: StepNamedCoordinateSystemReport;
  readonly solidVolumeMM3: number;
  readonly strictBrepValid: boolean;
  readonly sampleWorldPointMM?: readonly [number, number, number];
}

export type AdoptStepNamedUcsResult =
  | {
      readonly ok: true;
      readonly doc: StudioDoc;
      readonly adopted: readonly StudioDatum[];
      readonly skippedInvalidCount: number;
    }
  | {
      readonly ok: false;
      readonly code: 'STEP_UCS_STALE_REVISION' | 'STEP_UCS_NONE_AVAILABLE';
      readonly reason: string;
      readonly doc: StudioDoc;
    };

/** Revision fingerprint of `doc` for stale-adoption guards (#205). */
export function stepNamedUcsDocRevision(doc: StudioDoc): string {
  return revisionOf(doc);
}

/**
 * Builds the canonical #205 fixture:
 * - 80 × 50 × 10 mm box (exact analytic volume 40,000 mm³)
 * - 3 root plane datums:
 *   - D1: `F_SETUP` at [10,20,30], X=[0,1,0], Z=[1,0,0] (Y=[0,0,1]; local [2,3,5] -> world [15,22,33] mm)
 *   - D2: `F_SETUP` (duplicate display name, distinct stable ID & oblique normal [0,0.6,0.8])
 *   - D3: `설치_기준면` (Korean Unicode display name at [80,50,10])
 */
export function makeStepNamedUcsFixtureDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  return {
    ...doc,
    parameters: { ...doc.parameters, stepNamedUcsDemo: 1 },
    references: {
      version: 1,
      references: [],
      keepouts: [],
      datums: [
        { id: 'D1', name: 'F_SETUP', kind: 'plane', origin: [10, 20, 30], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        { id: 'D2', name: 'F_SETUP', kind: 'plane', origin: [40, 25, 10], normal: [0, 0.6, 0.8], xAxis: [1, 0, 0] },
        { id: 'D3', name: '설치_기준면', kind: 'plane', origin: [80, 50, 10], normal: [0, 0, 1], xAxis: [0, -1, 0] },
      ],
    },
  };
}

/**
 * Exports `doc` to STEP with the explicitly selected root plane datum IDs (default: empty = off),
 * then independently parses the emitted STEP text for both B-Rep solid geometry and named UCS frames.
 */
export function runStepNamedUcsExchangeCheck(
  doc: StudioDoc,
  includeRootDatumIds: readonly string[],
  options: { readonly name?: string; readonly timestamp?: string } = {},
): StepNamedUcsRoundTripResult {
  const exported = exportStudioStep(doc, {
    name: options.name ?? 'step-named-ucs',
    ...(options.timestamp ? { timestamp: options.timestamp } : {}),
    ...(includeRootDatumIds.length ? { includeRootDatumIds } : {}),
  });
  const readback = inspectStepNamedCoordinateSystems(exported.text);
  const reopenedBrep = importStep(exported.text);
  const strictBrepValid = checkBrep(reopenedBrep, { strict: true }).valid;
  const solidVolumeMM3 = brepMassProperties(reopenedBrep, 1).volume;
  const firstFSetup = readback.coordinateSystems.find(u => u.id === 'D1') ?? readback.coordinateSystems[0];
  const sampleWorldPointMM = firstFSetup ? transformLocalPointByNamedUcs(firstFSetup, [2, 3, 5]) : undefined;
  return {
    exported,
    readback,
    solidVolumeMM3,
    strictBrepValid,
    ...(sampleWorldPointMM ? { sampleWorldPointMM } : {}),
  };
}

/**
 * Revision-guarded additive adoption of STEP named UCS frames into `doc.references.datums` (#205).
 * Never overwrites or deletes existing datums, never mutates feature history, and refuses stale revisions.
 */
export function adoptStepNamedUcsIntoDoc(
  doc: StudioDoc,
  expectedRevision: string,
  stepText: string,
  selectedUcsIds?: readonly string[],
): AdoptStepNamedUcsResult {
  if (revisionOf(doc) !== expectedRevision) {
    return {
      ok: false,
      code: 'STEP_UCS_STALE_REVISION',
      reason: 'Document changed after STEP readback; re-run inspection before adopting named UCS frames.',
      doc,
    };
  }
  const report = inspectStepNamedCoordinateSystems(stepText);
  const pool: readonly StepNamedCoordinateSystemRecord[] = selectedUcsIds?.length
    ? report.coordinateSystems.filter(u => selectedUcsIds.includes(u.id))
    : report.coordinateSystems;

  if (pool.length === 0) {
    return {
      ok: false,
      code: 'STEP_UCS_NONE_AVAILABLE',
      reason: 'No valid semantic named coordinate systems are available to adopt from this STEP file.',
      doc,
    };
  }

  const existingRefs = doc.references ?? { version: 1 as const, references: [], datums: [], keepouts: [] };
  const usedIds = new Set(existingRefs.datums.map(d => d.id));
  const allocId = (base: string): string => {
    const clean = base.trim() || 'ucs';
    if (!usedIds.has(clean)) { usedIds.add(clean); return clean; }
    let n = 1;
    while (usedIds.has(`${clean}_imp${n}`)) n++;
    const next = `${clean}_imp${n}`;
    usedIds.add(next);
    return next;
  };

  const adopted: StudioDatum[] = pool.map(u => ({
    id: allocId(u.id),
    name: u.name,
    kind: 'plane',
    origin: [u.originMM[0], u.originMM[1], u.originMM[2]],
    normal: [u.zAxis[0], u.zAxis[1], u.zAxis[2]],
    xAxis: [u.xAxis[0], u.xAxis[1], u.xAxis[2]],
  }));

  const nextDoc: StudioDoc = {
    ...doc,
    references: {
      ...existingRefs,
      datums: [...existingRefs.datums, ...adopted],
    },
  };

  return {
    ok: true,
    doc: nextDoc,
    adopted,
    skippedInvalidCount: report.invalid.length,
  };
}
