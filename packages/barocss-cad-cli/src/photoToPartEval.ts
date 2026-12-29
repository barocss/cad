import { renderPictureView, type PictureViewId } from '@barocss/cad-agent/views';
import { emptyDoc, type ModelNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { withParameters } from '@barocss/cad-model/engine/parameters';
import { digestOf, sha256Hex } from '@barocss/cad-model/util/digest';
import { checkDocument } from './check.ts';
import {
  comparePictureAgainstModel,
  type PictureAlignMode,
  type SegmentationConfidence,
} from './comparePicture.ts';
import { roundNum } from './refusal.ts';
import { buildDocSnapshot } from './snapshot.ts';

export const PHOTO_TO_PART_CORPUS_SCHEMA = 'barocss.photo-to-parametric-corpus/v1' as const;

export const PHOTO_TO_PART_CORPUS_CASE_IDS = [
  'simple-mounting-plate',
  'simple-l-bracket',
  'bracket-stepped-flange',
  'bracket-bossed-mount',
  'housing-pocketed-enclosure',
  'housing-ribbed-enclosure',
] as const;

export type PhotoToPartCorpusCaseId = (typeof PHOTO_TO_PART_CORPUS_CASE_IDS)[number];

export type PhotoPartDifficulty = 'simple' | 'bracket' | 'housing';

export type PhotoPartBlocker =
  | 'dimension_estimation'
  | 'curved_surface_sketch'
  | 'reference_selection'
  | 'history_propagation'
  | 'visual_mismatch';

export interface PhotoToPartCaseResult {
  readonly caseId: string;
  readonly difficulty: PhotoPartDifficulty;
  readonly featureCount: number;
  readonly compareError: number;
  readonly maxAllowedError: number;
  readonly historyPropagated: boolean;
  readonly blocker?: PhotoPartBlocker;
}

export interface PhotoToPartTierSummary {
  readonly total: number;
  readonly completed: number;
  readonly completionRate: number;
  readonly avgFeatureCount: number;
  readonly avgCompareError: number;
}

export interface PhotoToPartEvaluationReport {
  readonly total: number;
  readonly completed: number;
  readonly completionRate: number;
  readonly avgFeatureCount: number;
  readonly avgCompareError: number;
  readonly byDifficulty: Readonly<Record<PhotoPartDifficulty, PhotoToPartTierSummary>>;
  readonly blockerCounts: readonly { readonly blocker: PhotoPartBlocker; readonly count: number }[];
}

export interface PhotoToPartEditExpectation {
  readonly parameterName: string;
  readonly initialValue: number;
  readonly editedValue: number;
  readonly expectedBboxAxisDeltaMm?: {
    readonly axis: 'x' | 'y' | 'z';
    readonly deltaMm: number;
    readonly toleranceMm: number;
  };
  readonly expectedVolumeDeltaMm3: {
    readonly minDeltaMm3: number;
    readonly maxDeltaMm3: number;
  };
  readonly description: string;
}

export interface PhotoToPartCorpusCaseSpec {
  readonly id: PhotoToPartCorpusCaseId;
  readonly name: string;
  readonly difficulty: PhotoPartDifficulty;
  readonly prompt: string;
  readonly view: PictureViewId;
  readonly anchorsMm: Readonly<Record<string, number>>;
  readonly maxAllowedError: number;
  readonly editCheck: PhotoToPartEditExpectation;
  readonly buildGroundTruthDoc: () => StudioDoc;
  readonly buildReferenceParametricDoc: () => StudioDoc;
}

export interface RenderedReferencePhoto {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
}

export type PhotoToPartReconstructorResult =
  | StudioDoc
  | {
      readonly doc: StudioDoc;
      readonly explicitBlocker?: PhotoPartBlocker;
      readonly notes?: readonly string[];
    };

export type PhotoToPartReconstructorFn = (
  spec: PhotoToPartCorpusCaseSpec,
  referencePhoto: RenderedReferencePhoto,
) => PhotoToPartReconstructorResult | Promise<PhotoToPartReconstructorResult>;

export interface RunPhotoToPartCaseOptions {
  readonly renderSize?: number;
  readonly alignMode?: PictureAlignMode;
  readonly maxAllowedErrorOverride?: number;
  readonly reconstructCase?: PhotoToPartReconstructorFn;
}

export interface RunPhotoToPartCorpusOptions extends RunPhotoToPartCaseOptions {
  readonly caseIds?: readonly PhotoToPartCorpusCaseId[];
  readonly difficulties?: readonly PhotoPartDifficulty[];
}

export interface PhotoToPartHistoryEditResult {
  readonly parameterName: string;
  readonly initialValue: number;
  readonly editedValue: number;
  readonly rebuildCheckPassed: boolean;
  readonly editedVolumeMm3: number | null;
  readonly volumeDeltaMm3: number | null;
  readonly bboxAxisDeltaMm: number | null;
  readonly propagated: boolean;
}

export interface PhotoToPartCaseExecution {
  readonly caseId: string;
  readonly name: string;
  readonly difficulty: PhotoPartDifficulty;
  readonly view: PictureViewId;
  readonly referencePhotoSha256: string;
  readonly referencePhotoBytes: number;
  readonly anchorsMm: Readonly<Record<string, number>>;
  readonly featureCount: number;
  readonly sketchCount: number;
  readonly parameterCount: number;
  readonly checkPassed: boolean;
  readonly silhouetteIoU: number;
  readonly compareError: number;
  readonly maxAllowedError: number;
  readonly normalizedEdgeChamfer: number;
  readonly bboxMatchRatio: number;
  readonly aspectRatioMatch: number;
  readonly segmentationConfidence: SegmentationConfidence | null;
  readonly nominalVolumeMm3: number | null;
  readonly nominalBboxMm: { readonly min: [number, number, number]; readonly max: [number, number, number] } | null;
  readonly historyEdit: PhotoToPartHistoryEditResult;
  readonly completed: boolean;
  readonly blocker?: PhotoPartBlocker;
  readonly bottleneckNotes: readonly string[];
}

export interface PhotoToPartCorpusRunReportBody {
  readonly schema: typeof PHOTO_TO_PART_CORPUS_SCHEMA;
  readonly renderSize: number;
  readonly alignMode: PictureAlignMode;
  readonly evaluation: PhotoToPartEvaluationReport;
  readonly cases: readonly PhotoToPartCaseExecution[];
}

export interface PhotoToPartCorpusRunReport extends PhotoToPartCorpusRunReportBody {
  readonly digest: string;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertNoForbiddenKeysDeep(
  value: unknown,
  path: string,
  seen: WeakSet<object> = new WeakSet<object>(),
): void {
  if (typeof value !== 'object' || value === null) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new RangeError(`${path}.${key} is a forbidden prototype-polluting key`);
    }
    const child = (value as Record<string, unknown>)[key];
    if (typeof child === 'object' && child !== null) {
      assertNoForbiddenKeysDeep(child, `${path}.${key}`, seen);
    }
  }
}

function assertSafeCaseId(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
  if (FORBIDDEN_KEYS.has(value)) {
    throw new RangeError(`${label} value "${value}" is a forbidden prototype-polluting key`);
  }
  return value;
}

function getTierAcc(
  tierAcc: Record<PhotoPartDifficulty, { total: number; completed: number; featSum: number; errSum: number }>,
  difficulty: unknown,
): { total: number; completed: number; featSum: number; errSum: number } | null {
  switch (difficulty) {
    case 'simple':
      return tierAcc.simple;
    case 'bracket':
      return tierAcc.bracket;
    case 'housing':
      return tierAcc.housing;
    default:
      return null;
  }
}

function isDifficulty(value: unknown): value is PhotoPartDifficulty {
  return value === 'simple' || value === 'bracket' || value === 'housing';
}

function isBlocker(value: unknown): value is PhotoPartBlocker {
  return (
    value === 'dimension_estimation' ||
    value === 'curved_surface_sketch' ||
    value === 'reference_selection' ||
    value === 'history_propagation' ||
    value === 'visual_mismatch'
  );
}

/**
 * Evaluates a corpus of photo-to-parametric-part runs, tracking completion rate,
 * feature count, visual compare error, difficulty tiers, and blocker counts.
 */
export function evaluatePhotoToPartCorpus(
  cases: readonly PhotoToPartCaseResult[],
): PhotoToPartEvaluationReport {
  if (!Array.isArray(cases)) {
    throw new RangeError('photo-to-part corpus cases must be an array');
  }

  const tierAcc: Record<PhotoPartDifficulty, { total: number; completed: number; featSum: number; errSum: number }> = {
    simple: { total: 0, completed: 0, featSum: 0, errSum: 0 },
    bracket: { total: 0, completed: 0, featSum: 0, errSum: 0 },
    housing: { total: 0, completed: 0, featSum: 0, errSum: 0 },
  };
  const blockerMap = new Map<PhotoPartBlocker, number>();
  const seenCaseIds = new Set<string>();

  let completed = 0;
  let totalFeatures = 0;
  let totalError = 0;

  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    if (!c || typeof c !== 'object' || Array.isArray(c)) {
      throw new RangeError(`cases[${i}] must be an object`);
    }
    assertNoForbiddenKeysDeep(c, `cases[${i}]`);
    const caseId = assertSafeCaseId(c.caseId, `cases[${i}].caseId`);
    if (seenCaseIds.has(caseId)) {
      throw new RangeError(`cases[${i}].caseId is duplicated: "${caseId}"`);
    }
    seenCaseIds.add(caseId);

    const tier = getTierAcc(tierAcc, c.difficulty);
    if (!tier) {
      throw new RangeError(`cases[${i}].difficulty is unsupported: ${String(c.difficulty)}`);
    }
    if (typeof c.featureCount !== 'number' || !Number.isInteger(c.featureCount) || c.featureCount < 0) {
      throw new RangeError(`cases[${i}].featureCount must be a non-negative integer`);
    }
    if (typeof c.compareError !== 'number' || !Number.isFinite(c.compareError) || c.compareError < 0) {
      throw new RangeError(`cases[${i}].compareError must be a finite non-negative number`);
    }
    if (typeof c.maxAllowedError !== 'number' || !Number.isFinite(c.maxAllowedError) || c.maxAllowedError <= 0) {
      throw new RangeError(`cases[${i}].maxAllowedError must be a finite positive number`);
    }
    if (typeof c.historyPropagated !== 'boolean') {
      throw new RangeError(`cases[${i}].historyPropagated must be a boolean`);
    }
    if (c.blocker !== undefined && !isBlocker(c.blocker)) {
      throw new RangeError(`cases[${i}].blocker is unsupported: ${String(c.blocker)}`);
    }

    const ok = c.historyPropagated && c.compareError <= c.maxAllowedError && c.featureCount > 0;
    tier.total += 1;
    tier.featSum += c.featureCount;
    tier.errSum += c.compareError;

    totalFeatures += c.featureCount;
    totalError += c.compareError;

    if (ok) {
      completed += 1;
      tier.completed += 1;
    } else if (c.blocker !== undefined) {
      blockerMap.set(c.blocker, (blockerMap.get(c.blocker) ?? 0) + 1);
    }
  }

  const toSummary = (acc: { total: number; completed: number; featSum: number; errSum: number }): PhotoToPartTierSummary => ({
    total: acc.total,
    completed: acc.completed,
    completionRate: acc.total === 0 ? 0 : acc.completed / acc.total,
    avgFeatureCount: acc.total === 0 ? 0 : acc.featSum / acc.total,
    avgCompareError: acc.total === 0 ? 0 : acc.errSum / acc.total,
  });

  const total = cases.length;
  const blockerCounts = [...blockerMap.entries()]
    .map(([blocker, count]) => ({ blocker, count }))
    .sort((a, b) => b.count - a.count || a.blocker.localeCompare(b.blocker));

  return {
    total,
    completed,
    completionRate: total === 0 ? 0 : completed / total,
    avgFeatureCount: total === 0 ? 0 : totalFeatures / total,
    avgCompareError: total === 0 ? 0 : totalError / total,
    byDifficulty: {
      simple: toSummary(tierAcc.simple),
      bracket: toSummary(tierAcc.bracket),
      housing: toSummary(tierAcc.housing),
    },
    blockerCounts,
  };
}

// ---------------------------------------------------------------------------
// 6-Case Tiered Photo-to-Parametric Corpus Builders
// ---------------------------------------------------------------------------

function makeParametricDoc(
  parameters: Record<string, number>,
  nodes: ModelNode[],
): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = { ...parameters };
  doc.nodes = nodes;
  return doc;
}

function buildSimpleMountingPlateDoc(): StudioDoc {
  return makeParametricDoc(
    { plate_len: 80, plate_wid: 40, plate_thk: 10, hole_r: 4 },
    [
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'plate_len' }, { parameter: 'plate_wid' }],
      },
      { kind: 'extrude', sketch: 0, height: { parameter: 'plate_thk' } },
      { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [14, 20], radius: { parameter: 'hole_r' } },
      { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [66, 20], radius: { parameter: 'hole_r' } },
    ],
  );
}

function buildSimpleLBracketDoc(): StudioDoc {
  return makeParametricDoc(
    { leg_x: 60, leg_y: 50, wall_t: 12, depth_z: 24, hole_r: 4 },
    [
      {
        kind: 'sketch',
        profile: 'polygon',
        points: [
          [0, 0],
          [{ parameter: 'leg_x' }, 0],
          [{ parameter: 'leg_x' }, { parameter: 'wall_t' }],
          [{ parameter: 'wall_t' }, { parameter: 'wall_t' }],
          [{ parameter: 'wall_t' }, { parameter: 'leg_y' }],
          [0, { parameter: 'leg_y' }],
        ],
      },
      { kind: 'extrude', sketch: 0, height: { parameter: 'depth_z' } },
      { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [36, 6], radius: { parameter: 'hole_r' } },
    ],
  );
}

function buildBracketSteppedFlangeDoc(): StudioDoc {
  return makeParametricDoc(
    { base_w: 70, base_d: 50, base_h: 8, boss_r: 18, boss_total_h: 22, bore_r: 7 },
    [
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'base_w' }, { parameter: 'base_d' }],
      },
      { kind: 'extrude', sketch: 0, height: { parameter: 'base_h' } },
      { kind: 'sketch', profile: 'circle', center: [35, 25], radius: { parameter: 'boss_r' } },
      { kind: 'extrude', sketch: 2, height: { parameter: 'boss_total_h' } },
      { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } },
      { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [35, 25], radius: { parameter: 'bore_r' } },
    ],
  );
}

function buildBracketBossedMountDoc(): StudioDoc {
  return makeParametricDoc(
    { mount_len: 80, mount_wid: 44, base_h: 8, tower_h: 22, hole_r: 4 },
    [
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'mount_len' }, { parameter: 'mount_wid' }],
      },
      { kind: 'extrude', sketch: 0, height: { parameter: 'base_h' } },
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [18, { parameter: 'mount_wid' }] },
      { kind: 'extrude', sketch: 2, height: { parameter: 'tower_h' } },
      { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } },
      { kind: 'sketch', profile: 'rectangle', min: [62, 0], max: [{ parameter: 'mount_len' }, { parameter: 'mount_wid' }] },
      { kind: 'extrude', sketch: 5, height: { parameter: 'tower_h' } },
      { kind: 'union', left: { node: 4, side: 'solid' }, right: { node: 6, side: 'solid' } },
      { kind: 'hole', parent: { node: 7, side: 'solid' }, center: [9, 22], radius: { parameter: 'hole_r' } },
      { kind: 'hole', parent: { node: 8, side: 'solid' }, center: [71, 22], radius: { parameter: 'hole_r' } },
    ],
  );
}

function buildHousingPocketedEnclosureDoc(): StudioDoc {
  return makeParametricDoc(
    { outer_w: 96, outer_d: 60, outer_h: 26, hole_r: 3 },
    [
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'outer_w' }, { parameter: 'outer_d' }],
      },
      { kind: 'extrude', sketch: 0, height: { parameter: 'outer_h' } },
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [12, 8],
        max: [84, 52],
        plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      { kind: 'extrude', sketch: 2, height: 36 },
      { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } },
      { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [6, 30], radius: { parameter: 'hole_r' } },
      { kind: 'hole', parent: { node: 5, side: 'solid' }, center: [90, 30], radius: { parameter: 'hole_r' } },
    ],
  );
}

function buildHousingRibbedEnclosureDoc(): StudioDoc {
  return makeParametricDoc(
    { outer_w: 100, outer_d: 64, outer_h: 28, rib_h: 18, hole_r: 3 },
    [
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'outer_w' }, { parameter: 'outer_d' }],
      },
      { kind: 'extrude', sketch: 0, height: { parameter: 'outer_h' } },
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [10, 8],
        max: [90, 56],
        plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      { kind: 'extrude', sketch: 2, height: 40 },
      { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } },
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [47, 8],
        max: [53, 56],
      },
      { kind: 'extrude', sketch: 5, height: { parameter: 'rib_h' } },
      { kind: 'union', left: { node: 4, side: 'solid' }, right: { node: 6, side: 'solid' } },
      { kind: 'hole', parent: { node: 7, side: 'solid' }, center: [5, 32], radius: { parameter: 'hole_r' } },
      { kind: 'hole', parent: { node: 8, side: 'solid' }, center: [95, 32], radius: { parameter: 'hole_r' } },
    ],
  );
}

/** Returns the 6-case tiered photo-to-parametric evaluation corpus in deterministic order. */
export function getBuiltInPhotoToPartCorpusCases(): readonly PhotoToPartCorpusCaseSpec[] {
  return [
    {
      id: 'simple-mounting-plate',
      name: 'Tier 1: Two-Hole Mounting Plate',
      difficulty: 'simple',
      prompt: 'Reconstruct the 80x40x10 mm rectangular mounting plate with two 8 mm diameter symmetric through-holes as a parametric history model.',
      view: 'isometric',
      anchorsMm: { plate_len: 80, plate_wid: 40, plate_thk: 10, hole_d: 8 },
      maxAllowedError: 0.08,
      editCheck: {
        parameterName: 'plate_thk',
        initialValue: 10,
        editedValue: 16,
        expectedBboxAxisDeltaMm: { axis: 'z', deltaMm: 6, toleranceMm: 0.1 },
        expectedVolumeDeltaMm3: { minDeltaMm3: 18000, maxDeltaMm3: 19200 },
        description: 'Increasing plate_thk from 10 mm to 16 mm must propagate +6 mm in Z height and ~+18597 mm^3 volume.',
      },
      buildGroundTruthDoc: buildSimpleMountingPlateDoc,
      buildReferenceParametricDoc: buildSimpleMountingPlateDoc,
    },
    {
      id: 'simple-l-bracket',
      name: 'Tier 1: Polygon-Profile L-Bracket',
      difficulty: 'simple',
      prompt: 'Reconstruct the 60x50 mm L-profile bracket (12 mm legs, 24 mm extrusion depth) with an 8 mm base mounting hole.',
      view: 'isometric',
      anchorsMm: { leg_x: 60, leg_y: 50, wall_t: 12, depth_z: 24, hole_d: 8 },
      maxAllowedError: 0.08,
      editCheck: {
        parameterName: 'depth_z',
        initialValue: 24,
        editedValue: 36,
        expectedBboxAxisDeltaMm: { axis: 'z', deltaMm: 12, toleranceMm: 0.1 },
        expectedVolumeDeltaMm3: { minDeltaMm3: 13000, maxDeltaMm3: 14000 },
        description: 'Increasing depth_z from 24 mm to 36 mm must propagate +12 mm in Z height and ~+13509 mm^3 volume.',
      },
      buildGroundTruthDoc: buildSimpleLBracketDoc,
      buildReferenceParametricDoc: buildSimpleLBracketDoc,
    },
    {
      id: 'bracket-stepped-flange',
      name: 'Tier 2: Stepped Circular-Boss Flange Mount',
      difficulty: 'bracket',
      prompt: 'Reconstruct the 70x50x8 mm flange plate with a centered 36 mm OD stepped boss (22 mm overall height) and 14 mm through-bore.',
      view: 'isometric',
      anchorsMm: { base_w: 70, base_d: 50, boss_od: 36, boss_total_h: 22, bore_d: 14 },
      maxAllowedError: 0.08,
      editCheck: {
        parameterName: 'boss_total_h',
        initialValue: 22,
        editedValue: 30,
        expectedBboxAxisDeltaMm: { axis: 'z', deltaMm: 8, toleranceMm: 0.1 },
        expectedVolumeDeltaMm3: { minDeltaMm3: 6500, maxDeltaMm3: 7400 },
        description: 'Increasing boss_total_h from 22 mm to 30 mm must propagate +8 mm in Z height and ~+6912 mm^3 volume.',
      },
      buildGroundTruthDoc: buildBracketSteppedFlangeDoc,
      buildReferenceParametricDoc: buildBracketSteppedFlangeDoc,
    },
    {
      id: 'bracket-bossed-mount',
      name: 'Tier 2: Twin-Tower Bossed Servo Mount',
      difficulty: 'bracket',
      prompt: 'Reconstruct the 80x44x8 mm base plate with twin 18 mm wide end towers (22 mm tall) and two 8 mm vertical bolt bores.',
      view: 'isometric',
      anchorsMm: { mount_len: 80, mount_wid: 44, base_h: 8, tower_h: 22, hole_d: 8 },
      maxAllowedError: 0.08,
      editCheck: {
        parameterName: 'tower_h',
        initialValue: 22,
        editedValue: 30,
        expectedBboxAxisDeltaMm: { axis: 'z', deltaMm: 8, toleranceMm: 0.1 },
        expectedVolumeDeltaMm3: { minDeltaMm3: 11200, maxDeltaMm3: 12500 },
        description: 'Increasing tower_h from 22 mm to 30 mm must propagate +8 mm in Z height and ~+11868 mm^3 volume across both towers.',
      },
      buildGroundTruthDoc: buildBracketBossedMountDoc,
      buildReferenceParametricDoc: buildBracketBossedMountDoc,
    },
    {
      id: 'housing-pocketed-enclosure',
      name: 'Tier 3: Pocketed Electronics Housing',
      difficulty: 'housing',
      prompt: 'Reconstruct the 96x60x26 mm pocketed electronics enclosure (6 mm floor, 12 mm end walls, 8 mm side walls) with two 6 mm end mounting holes.',
      view: 'isometric',
      anchorsMm: { outer_w: 96, outer_d: 60, outer_h: 26, hole_d: 6 },
      maxAllowedError: 0.1,
      editCheck: {
        parameterName: 'outer_h',
        initialValue: 26,
        editedValue: 34,
        expectedBboxAxisDeltaMm: { axis: 'z', deltaMm: 8, toleranceMm: 0.1 },
        expectedVolumeDeltaMm3: { minDeltaMm3: 19500, maxDeltaMm3: 21000 },
        description: 'Increasing outer_h from 26 mm to 34 mm must raise walls by +8 mm and increase volume by ~+20284 mm^3 while preserving the open pocket.',
      },
      buildGroundTruthDoc: buildHousingPocketedEnclosureDoc,
      buildReferenceParametricDoc: buildHousingPocketedEnclosureDoc,
    },
    {
      id: 'housing-ribbed-enclosure',
      name: 'Tier 3: Ribbed Pocketed Structural Housing',
      difficulty: 'housing',
      prompt: 'Reconstruct the 100x64x28 mm ribbed structural housing with an 80x48 mm interior cavity, central 6x18 mm transverse stiffening rib, and twin 6 mm end mounting holes.',
      view: 'isometric',
      anchorsMm: { outer_w: 100, outer_d: 64, outer_h: 28, rib_h: 18, hole_d: 6 },
      maxAllowedError: 0.1,
      editCheck: {
        parameterName: 'outer_h',
        initialValue: 28,
        editedValue: 36,
        expectedBboxAxisDeltaMm: { axis: 'z', deltaMm: 8, toleranceMm: 0.1 },
        expectedVolumeDeltaMm3: { minDeltaMm3: 19200, maxDeltaMm3: 20800 },
        description: 'Increasing outer_h from 28 mm to 36 mm must raise housing walls by +8 mm and increase volume by ~+20028 mm^3 while keeping the internal rib and holes valid.',
      },
      buildGroundTruthDoc: buildHousingRibbedEnclosureDoc,
      buildReferenceParametricDoc: buildHousingRibbedEnclosureDoc,
    },
  ];
}

function validateRenderSize(size: unknown): number {
  const val = size === undefined ? 256 : size;
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 64 || val > 1024) {
    throw new RangeError(`renderSize must be an integer in [64, 1024] (received ${String(val)})`);
  }
  return val;
}

function validateAlignMode(mode: unknown): PictureAlignMode {
  const val = mode === undefined ? 'bbox-fit' : mode;
  if (val !== 'bbox-fit' && val !== 'pixel') {
    throw new RangeError(`alignMode must be "bbox-fit" or "pixel" (received ${String(val)})`);
  }
  return val;
}

/** Deterministically renders a synthetic orthographic/isometric reference photo PNG for a corpus part. */
export async function renderCorpusReferencePhotoPng(
  spec: PhotoToPartCorpusCaseSpec,
  size = 256,
): Promise<RenderedReferencePhoto> {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('spec must be a valid PhotoToPartCorpusCaseSpec');
  }
  assertNoForbiddenKeysDeep(spec, 'spec');
  assertSafeCaseId(spec.id, 'spec.id');
  const safeSize = validateRenderSize(size);
  const gtDoc = spec.buildGroundTruthDoc();
  const ev = evaluateDoc(gtDoc, 0, 8, false);
  if (!ev.ok || ev.bodies.length === 0) {
    throw new RangeError(`Ground-truth geometry failed to evaluate for case "${spec.id}"`);
  }
  const rendered = await renderPictureView(gtDoc, ev.bodies, {
    view: spec.view,
    size: safeSize,
    padding: Math.max(12, Math.round(safeSize * 0.06)),
    hiddenLines: false,
  });
  if (typeof rendered === 'string') {
    throw new RangeError(`Failed to render reference photo for case "${spec.id}": ${rendered}`);
  }
  const bytes = rendered.png;
  return {
    bytes,
    sha256: sha256Hex(bytes),
    width: rendered.width,
    height: rendered.height,
  };
}

function axisSpan(
  bbox: { readonly min: [number, number, number]; readonly max: [number, number, number] },
  axis: 'x' | 'y' | 'z',
): number {
  const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  return bbox.max[idx] - bbox.min[idx];
}

function isStudioDocLike(val: unknown): val is StudioDoc {
  return Boolean(
    val &&
    typeof val === 'object' &&
    !Array.isArray(val) &&
    Array.isArray((val as StudioDoc).nodes),
  );
}

/** Executes a single photo-to-parametric corpus case with silhouette comparison and real history-edit verification. */
export async function runPhotoToPartCase(
  spec: PhotoToPartCorpusCaseSpec,
  options: RunPhotoToPartCaseOptions = {},
): Promise<PhotoToPartCaseExecution> {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('spec must be a valid PhotoToPartCorpusCaseSpec');
  }
  assertNoForbiddenKeysDeep(spec, 'spec');
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('options must be a plain object');
  }
  assertNoForbiddenKeysDeep(options, 'options');
  assertSafeCaseId(spec.id, 'spec.id');
  if (options.reconstructCase !== undefined && typeof options.reconstructCase !== 'function') {
    throw new RangeError('reconstructCase must be a function when provided');
  }

  const renderSize = validateRenderSize(options.renderSize);
  const alignMode = validateAlignMode(options.alignMode);
  const maxAllowedError = options.maxAllowedErrorOverride ?? spec.maxAllowedError;
  if (typeof maxAllowedError !== 'number' || !Number.isFinite(maxAllowedError) || maxAllowedError <= 0 || maxAllowedError > 1) {
    throw new RangeError(`maxAllowedError must be a finite number in (0, 1] (received ${String(maxAllowedError)})`);
  }

  const refPhoto = await renderCorpusReferencePhotoPng(spec, renderSize);

  let explicitBlocker: PhotoPartBlocker | undefined;
  const bottleneckNotes: string[] = [];
  let candidateDoc: StudioDoc;

  if (options.reconstructCase) {
    const out = await options.reconstructCase(spec, refPhoto);
    if (out && typeof out === 'object') {
      assertNoForbiddenKeysDeep(out, 'reconstructCase()');
    }
    if (isStudioDocLike(out)) {
      candidateDoc = out;
    } else if (out && typeof out === 'object' && isStudioDocLike(out.doc)) {
      candidateDoc = out.doc;
      if (out.explicitBlocker !== undefined) {
        if (!isBlocker(out.explicitBlocker)) {
          throw new RangeError(`reconstructCase returned unsupported explicitBlocker: ${String(out.explicitBlocker)}`);
        }
        explicitBlocker = out.explicitBlocker;
      }
      if (Array.isArray(out.notes)) {
        for (const n of out.notes) {
          if (typeof n === 'string' && n.trim().length > 0) bottleneckNotes.push(n);
        }
      }
    } else {
      throw new RangeError(`reconstructCase for "${spec.id}" must return a StudioDoc or { doc: StudioDoc }`);
    }
  } else {
    candidateDoc = spec.buildReferenceParametricDoc();
  }

  const featureCount = candidateDoc.nodes.length;
  const sketchCount = candidateDoc.nodes.filter(n => n.kind === 'sketch').length;
  const parameterCount = Object.keys(candidateDoc.parameters ?? {}).length;

  const nominalCheck = await checkDocument(candidateDoc);
  const nominalEval = evaluateDoc(candidateDoc, 0, 8, false);
  const checkPassed = nominalCheck.ok && nominalCheck.exitCode === 0 && nominalEval.ok && nominalEval.bodies.length > 0;

  let nominalVolumeMm3: number | null = null;
  let nominalBboxMm: { readonly min: [number, number, number]; readonly max: [number, number, number] } | null = null;
  let silhouetteIoU = 0;
  let compareError = 1;
  let normalizedEdgeChamfer = 1;
  let bboxMatchRatio = 0;
  let aspectRatioMatch = 0;
  let segmentationConfidence: SegmentationConfidence | null = null;
  let inferredBlocker: PhotoPartBlocker | undefined = explicitBlocker;

  if (checkPassed) {
    const snap = buildDocSnapshot(candidateDoc);
    nominalVolumeMm3 = snap.totals.volumeMm3;
    nominalBboxMm = snap.totals.bboxMm;

    const cmp = await comparePictureAgainstModel(candidateDoc, nominalEval.bodies, {
      referenceBytes: refPhoto.bytes,
      view: spec.view,
      size: renderSize,
      padding: Math.max(12, Math.round(renderSize * 0.06)),
      alignMode,
    });
    silhouetteIoU = cmp.metrics.silhouetteIoU;
    compareError = roundNum(Math.max(0, 1 - silhouetteIoU), 6);
    normalizedEdgeChamfer = cmp.metrics.normalizedEdgeChamfer;
    bboxMatchRatio = cmp.metrics.bboxMatchRatio;
    aspectRatioMatch = cmp.metrics.aspectRatioMatch;
    segmentationConfidence = cmp.segmentation.confidence;

    if (compareError > maxAllowedError) {
      const aspectMismatch = aspectRatioMatch < 0.92;
      if (!inferredBlocker) {
        inferredBlocker = aspectMismatch ? 'dimension_estimation' : 'visual_mismatch';
      }
      bottleneckNotes.push(
        `compareError=${compareError} exceeded maxAllowedError=${maxAllowedError} (silhouetteIoU=${silhouetteIoU}, aspectRatioMatch=${aspectRatioMatch}, chamfer=${normalizedEdgeChamfer}).`,
      );
    }
  } else {
    if (!inferredBlocker) {
      const hasCurvedSketch = candidateDoc.nodes.some(
        n => n.kind === 'sketch' && (n.profile === 'circle' || n.profile === 'polygon'),
      );
      inferredBlocker = hasCurvedSketch ? 'curved_surface_sketch' : 'reference_selection';
    }
    bottleneckNotes.push(`Baseline B-rep check failed (exitCode=${nominalCheck.exitCode}, evalOk=${nominalEval.ok}).`);
  }

  // Real history-edit propagation check: mutate the driving parameter, rebuild B-Rep, and verify bbox/volume propagation
  const edit = spec.editCheck;
  let rebuildCheckPassed = false;
  let editedVolumeMm3: number | null = null;
  let volumeDeltaMm3: number | null = null;
  let bboxAxisDeltaMm: number | null = null;
  let propagated = false;

  if (checkPassed && nominalVolumeMm3 !== null && nominalBboxMm !== null) {
    const hasParam = Object.hasOwn(candidateDoc.parameters ?? {}, edit.parameterName);
    if (!hasParam) {
      bottleneckNotes.push(`Driving parameter "${edit.parameterName}" is missing from document.parameters (non-parametric / unbound model).`);
      if (!inferredBlocker) inferredBlocker = 'history_propagation';
    } else {
      const editedDoc = withParameters(candidateDoc, { [edit.parameterName]: edit.editedValue });
      const editedCheck = await checkDocument(editedDoc);
      const editedEval = evaluateDoc(editedDoc, 0, 8, false);
      rebuildCheckPassed = editedCheck.ok && editedCheck.exitCode === 0 && editedEval.ok && editedEval.bodies.length > 0;
      if (!rebuildCheckPassed) {
        bottleneckNotes.push(
          `History edit (${edit.parameterName}: ${edit.initialValue} -> ${edit.editedValue}) broke B-rep rebuild (exitCode=${editedCheck.exitCode}).`,
        );
        if (!inferredBlocker) inferredBlocker = 'reference_selection';
      } else {
        const editedSnap = buildDocSnapshot(editedDoc);
        editedVolumeMm3 = editedSnap.totals.volumeMm3;
        volumeDeltaMm3 = roundNum(editedVolumeMm3 - nominalVolumeMm3, 4);
        const volOk =
          volumeDeltaMm3 >= edit.expectedVolumeDeltaMm3.minDeltaMm3 &&
          volumeDeltaMm3 <= edit.expectedVolumeDeltaMm3.maxDeltaMm3;

        let bboxOk = true;
        if (edit.expectedBboxAxisDeltaMm && editedSnap.totals.bboxMm) {
          const { axis, deltaMm, toleranceMm } = edit.expectedBboxAxisDeltaMm;
          bboxAxisDeltaMm = roundNum(
            axisSpan(editedSnap.totals.bboxMm, axis) - axisSpan(nominalBboxMm, axis),
            4,
          );
          bboxOk = Math.abs(bboxAxisDeltaMm - deltaMm) <= toleranceMm;
        }

        propagated = volOk && bboxOk;
        if (!propagated) {
          bottleneckNotes.push(
            `History edit (${edit.parameterName}: ${edit.initialValue} -> ${edit.editedValue}) did not propagate expected geometry change (volumeDelta=${volumeDeltaMm3} mm^3, bboxAxisDelta=${String(bboxAxisDeltaMm)} mm).`,
          );
          if (!inferredBlocker) inferredBlocker = 'history_propagation';
        }
      }
    }
  }

  const completed = checkPassed && propagated && compareError <= maxAllowedError && featureCount > 0;
  const blocker = completed ? undefined : (inferredBlocker ?? 'visual_mismatch');

  return {
    caseId: spec.id,
    name: spec.name,
    difficulty: spec.difficulty,
    view: spec.view,
    referencePhotoSha256: refPhoto.sha256,
    referencePhotoBytes: refPhoto.bytes.byteLength,
    anchorsMm: { ...spec.anchorsMm },
    featureCount,
    sketchCount,
    parameterCount,
    checkPassed,
    silhouetteIoU,
    compareError,
    maxAllowedError,
    normalizedEdgeChamfer,
    bboxMatchRatio,
    aspectRatioMatch,
    segmentationConfidence,
    nominalVolumeMm3,
    nominalBboxMm,
    historyEdit: {
      parameterName: edit.parameterName,
      initialValue: edit.initialValue,
      editedValue: edit.editedValue,
      rebuildCheckPassed,
      editedVolumeMm3,
      volumeDeltaMm3,
      bboxAxisDeltaMm,
      propagated,
    },
    completed,
    ...(blocker !== undefined ? { blocker } : {}),
    bottleneckNotes,
  };
}

/**
 * Executes the tiered Photo-to-Parametric evaluation corpus (Tier 1 simple -> Tier 2 bracket -> Tier 3 housing)
 * against deterministic reference photo PNGs, measuring compare_picture silhouette error, feature counts,
 * parametric history-edit propagation, and structured bottleneck telemetry.
 */
export async function runPhotoToPartCorpus(
  options: RunPhotoToPartCorpusOptions = {},
): Promise<PhotoToPartCorpusRunReport> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('runPhotoToPartCorpus options must be a plain object');
  }
  assertNoForbiddenKeysDeep(options, 'options');
  if (options.reconstructCase !== undefined && typeof options.reconstructCase !== 'function') {
    throw new RangeError('reconstructCase must be a function when provided');
  }

  const renderSize = validateRenderSize(options.renderSize);
  const alignMode = validateAlignMode(options.alignMode);

  const builtIn = getBuiltInPhotoToPartCorpusCases();
  const byId = new Map<string, PhotoToPartCorpusCaseSpec>(builtIn.map(c => [c.id, c]));

  let selected: PhotoToPartCorpusCaseSpec[] = [...builtIn];

  if (options.caseIds !== undefined) {
    if (!Array.isArray(options.caseIds) || options.caseIds.length === 0) {
      throw new RangeError('caseIds must be a non-empty array when provided');
    }
    const seen = new Set<string>();
    selected = [];
    for (let i = 0; i < options.caseIds.length; i++) {
      const id = assertSafeCaseId(options.caseIds[i], `caseIds[${i}]`);
      const spec = byId.get(id);
      if (!spec) {
        throw new RangeError(`Unknown photo-to-part corpus caseId "${id}"`);
      }
      if (seen.has(id)) {
        throw new RangeError(`Duplicate caseId "${id}" in caseIds`);
      }
      seen.add(id);
      selected.push(spec);
    }
  }

  if (options.difficulties !== undefined) {
    if (!Array.isArray(options.difficulties) || options.difficulties.length === 0) {
      throw new RangeError('difficulties must be a non-empty array when provided');
    }
    const allowedDiffs = new Set<PhotoPartDifficulty>();
    for (let i = 0; i < options.difficulties.length; i++) {
      const d = options.difficulties[i];
      if (!isDifficulty(d)) {
        throw new RangeError(`difficulties[${i}] is unsupported: ${String(d)}`);
      }
      allowedDiffs.add(d);
    }
    selected = selected.filter(spec => allowedDiffs.has(spec.difficulty));
    if (selected.length === 0) {
      throw new RangeError('No corpus cases matched the combined caseIds and difficulties filters');
    }
  }

  const executions: PhotoToPartCaseExecution[] = [];
  for (const spec of selected) {
    executions.push(
      await runPhotoToPartCase(spec, {
        renderSize,
        alignMode,
        ...(options.maxAllowedErrorOverride !== undefined
          ? { maxAllowedErrorOverride: options.maxAllowedErrorOverride }
          : {}),
        ...(options.reconstructCase ? { reconstructCase: options.reconstructCase } : {}),
      }),
    );
  }

  const evalCases: PhotoToPartCaseResult[] = executions.map(exec => ({
    caseId: exec.caseId,
    difficulty: exec.difficulty,
    featureCount: exec.featureCount,
    compareError: exec.compareError,
    maxAllowedError: exec.maxAllowedError,
    historyPropagated: exec.historyEdit.propagated && exec.checkPassed,
    ...(exec.blocker !== undefined ? { blocker: exec.blocker } : {}),
  }));

  const evaluation = evaluatePhotoToPartCorpus(evalCases);
  const body: PhotoToPartCorpusRunReportBody = {
    schema: PHOTO_TO_PART_CORPUS_SCHEMA,
    renderSize,
    alignMode,
    evaluation,
    cases: executions,
  };

  return {
    ...body,
    digest: digestOf(body),
  };
}
