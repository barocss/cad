// #4942 Track 3 & #4919: External STEP (AP214 / AP242) Assembly & Mechanical Golden Corpus
// Structured Import Fidelity Evaluator and E2E Downstream B-Rep Modification Loop
// (Import -> Heal -> Fillet / Chamfer / Hole / Boolean Cut -> Export -> Re-Import -> Watertight + Volume Conservation).
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  composeStepPlacement,
  curveDomain,
  evaluateCurve,
  exportStep,
  extrudeProfileWithHoles,
  finishBrepEdges,
  importStepAssembly,
  importStepWithReport,
  STEP_IDENTITY_PLACEMENT,
  tessellateBrep,
  transformBrep,
  type Brep,
  type Point,
  type StepPlacement,
  type StepSchema,
} from '@barocss/cad';
import { detectStepLengthUnit, healStepBrep } from './step-healing.js';
import {
  classifyStepImportLosses,
  computeStepSha256Hex,
  type StepImportLossClassificationReport,
  type StepImportLossEntry,
  type StepLossCategory,
} from './step-corpus-loss.js';

export {
  computeStepSha256Hex,
  type StepImportLossClassificationReport,
  type StepImportLossEntry,
  type StepLossCategory,
};

export type StepDownstreamModificationSpec =
  | {
      readonly kind: 'fillet';
      readonly targetPartName?: string;
      readonly edgeNearPointMM: readonly [number, number, number];
      readonly edgeAxis: 'x' | 'y' | 'z';
      readonly radiusMM: number;
      readonly expectedRemovedVolumeMM3: number;
    }
  | {
      readonly kind: 'chamfer';
      readonly targetPartName?: string;
      readonly edgeNearPointMM: readonly [number, number, number];
      readonly edgeAxis: 'x' | 'y' | 'z';
      readonly distanceMM: number;
      readonly expectedRemovedVolumeMM3: number;
    }
  | {
      readonly kind: 'hole';
      readonly targetPartName?: string;
      readonly centerXYMM: readonly [number, number];
      readonly radiusMM: number;
      readonly zMinMM: number;
      readonly zMaxMM: number;
      readonly expectedRemovedVolumeMM3: number;
    }
  | {
      readonly kind: 'boolean-cut-box';
      readonly targetPartName?: string;
      readonly minMM: readonly [number, number, number];
      readonly maxMM: readonly [number, number, number];
      readonly expectedRemovedVolumeMM3: number;
    };

export interface StepDownstreamModificationReport {
  readonly kind: StepDownstreamModificationSpec['kind'];
  readonly targetPartName: string;
  readonly healedInputWatertight: boolean;
  readonly modifiedStrictValid: boolean;
  readonly reImportedStrictValid: boolean;
  readonly reImportedWatertight: boolean;
  readonly volumeBeforeMM3: number;
  readonly volumeModifiedMM3: number;
  readonly volumeExpectedAfterMM3: number;
  readonly volumeReImportedMM3: number;
  readonly modificationVolumeRelError: number;
  readonly roundTripVolumeRelError: number;
  readonly passed: boolean;
  readonly failureReason?: string;
}

export interface StepGoldenCorpusProvenance {
  readonly author: string;
  readonly originatingSystem: string;
  readonly createdIsoDate: string;
  readonly license: 'CC0-1.0' | 'MIT';
  readonly notes: string;
}

export interface StepGoldenCorpusEntryExpectation {
  readonly id: string;
  readonly file: string;
  readonly title: string;
  readonly sha256: string;
  readonly provenance: StepGoldenCorpusProvenance;
  readonly expectedSchema: StepSchema;
  readonly expectedSourceUnits: 'mm' | 'cm' | 'm' | 'inch';
  readonly expectedUnitScaleToMM: number;
  readonly expectedSolidDefinitionCount: number;
  readonly expectedPlacedOccurrenceCount: number;
  readonly expectedHierarchyDepth: number;
  readonly densityGPerCm3: number;
  readonly expectedTotalVolumeMM3: number;
  readonly expectedTotalMassG: number;
  readonly maxVolumeMassRelError?: number;
  readonly expectedWorldBoundsMM: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
  readonly boundsToleranceMM?: number;
  readonly expectedPartNames: readonly string[];
  readonly expectedColorsHex: readonly string[];
  readonly expectedLosses: readonly { readonly category: StepLossCategory; readonly count: number }[];
  readonly downstreamModification: StepDownstreamModificationSpec;
}

export interface StepGoldenCorpusManifest {
  readonly schema: 'barocss-step-golden-corpus-manifest';
  readonly version: 1;
  readonly entries: readonly StepGoldenCorpusEntryExpectation[];
}

export interface StepCorpusEntryEvaluationResult {
  readonly id: string;
  readonly passed: boolean;
  readonly sha256Matched: boolean;
  readonly computedSha256: string;
  readonly importedSchema: StepSchema;
  readonly detectedUnits: 'mm' | 'cm' | 'm' | 'inch';
  readonly unitScaleToMM: number;
  readonly solidDefinitionCount: number;
  readonly placedOccurrenceCount: number;
  readonly maxHierarchyDepth: number;
  readonly worldBoundsMM: { readonly min: Point; readonly max: Point };
  readonly maxBoundsErrorMM: number;
  readonly totalVolumeMM3: number;
  readonly totalMassG: number;
  readonly volumeRelError: number;
  readonly massRelError: number;
  readonly preservedPartNames: readonly string[];
  readonly preservedColorsHex: readonly string[];
  readonly lossClassification: StepImportLossClassificationReport;
  readonly downstreamModification: StepDownstreamModificationReport;
  readonly mismatches: readonly string[];
}

type StepOptionalVolumeDownstreamSpec =
  | {
      readonly kind: 'fillet';
      readonly targetPartName?: string;
      readonly edgeNearPointMM: readonly [number, number, number];
      readonly edgeAxis: 'x' | 'y' | 'z';
      readonly radiusMM: number;
      readonly expectedRemovedVolumeMM3?: number;
      readonly minRemovedVolumeMM3?: number;
    }
  | {
      readonly kind: 'chamfer';
      readonly targetPartName?: string;
      readonly edgeNearPointMM: readonly [number, number, number];
      readonly edgeAxis: 'x' | 'y' | 'z';
      readonly distanceMM: number;
      readonly expectedRemovedVolumeMM3?: number;
      readonly minRemovedVolumeMM3?: number;
    }
  | {
      readonly kind: 'hole';
      readonly targetPartName?: string;
      readonly centerXYMM: readonly [number, number];
      readonly radiusMM: number;
      readonly zMinMM: number;
      readonly zMaxMM: number;
      readonly expectedRemovedVolumeMM3?: number;
      readonly minRemovedVolumeMM3?: number;
    }
  | {
      readonly kind: 'boolean-cut-box';
      readonly targetPartName?: string;
      readonly minMM: readonly [number, number, number];
      readonly maxMM: readonly [number, number, number];
      readonly expectedRemovedVolumeMM3?: number;
      readonly minRemovedVolumeMM3?: number;
    };

export interface StepCurvedNurbsCorpusCaseInput {
  readonly id: string;
  readonly partName: string;
  readonly brep: Brep;
  readonly densityGPerCm3: number;
  readonly schema?: StepSchema;
  readonly maxVolumeRelError?: number;
  readonly downstreamModification: StepOptionalVolumeDownstreamSpec;
}

export interface StepCurvedNurbsCorpusResult {
  readonly id: string;
  readonly partName: string;
  readonly schema: StepSchema;
  readonly stepSha256: string;
  readonly inputStrictValid: boolean;
  readonly healedStrictValid: boolean;
  readonly healedWatertight: boolean;
  readonly volumeInputMM3: number;
  readonly volumeImportedMM3: number;
  readonly initialRoundTripVolumeRelError: number;
  readonly downstreamModification: StepDownstreamModificationReport;
  readonly passed: boolean;
  readonly mismatches: readonly string[];
}

function collectBrepColors(brep: Brep, target: Set<string>): void {
  for (const body of brep.bodies) {
    if (body.color) target.add(body.color.toLowerCase());
  }
  for (const face of brep.faces) {
    if (face.color) target.add(face.color.toLowerCase());
  }
}

function makeCircleLoop2D(cx: number, cy: number, r: number) {
  return [
    { kind: 'arc' as const, start: [cx + r, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const },
    { kind: 'arc' as const, start: [cx - r, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const },
  ];
}

function buildBoxToolBrep(min: readonly [number, number, number], max: readonly [number, number, number]): Brep {
  const prism = extrudeProfileWithHoles({
    id: 'corpus_cut_box',
    outer: [
      { kind: 'line', start: [min[0], min[1]] },
      { kind: 'line', start: [max[0], min[1]] },
      { kind: 'line', start: [max[0], max[1]] },
      { kind: 'line', start: [min[0], max[1]] },
    ],
    height: max[2] - min[2],
  });
  return min[2] === 0
    ? prism
    : transformBrep(prism, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, min[2]] });
}

function buildCylinderHoleToolBrep(center: readonly [number, number], radius: number, zMin: number, zMax: number): Brep {
  const cyl = extrudeProfileWithHoles({
    id: 'corpus_cut_hole',
    outer: makeCircleLoop2D(center[0], center[1], radius),
    height: zMax - zMin,
  });
  return zMin === 0
    ? cyl
    : transformBrep(cyl, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, zMin] });
}

function pickEdgeOnBrep(
  brep: Brep,
  axis: 'x' | 'y' | 'z',
  nearPoint: readonly [number, number, number],
): string {
  const axisIdx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  let bestKey: string | null = null;
  let bestDist = Infinity;
  for (const edge of brep.edges) {
    if (edge.curve.degree !== 1 || edge.curve.controlPoints.length !== 2) continue;
    const [t0, t1] = curveDomain(edge.curve);
    const p0 = evaluateCurve(edge.curve, t0);
    const p1 = evaluateCurve(edge.curve, t1);
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz);
    if (len <= 1e-6) continue;
    const dir = [Math.abs(dx / len), Math.abs(dy / len), Math.abs(dz / len)];
    if (dir[axisIdx] < 0.999) continue;
    const mid: Point = [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2])];
    const d = Math.hypot(mid[0] - nearPoint[0], mid[1] - nearPoint[1], mid[2] - nearPoint[2]);
    if (d < bestDist) {
      bestDist = d;
      bestKey = edge.name ?? edge.id;
    }
  }
  if (!bestKey) {
    throw new Error(`No straight edge along '${axis}' found near (${nearPoint.join(', ')})`);
  }
  return bestKey;
}

export interface StepGoldenCorpusSuiteReport {
  readonly allPassed: boolean;
  readonly totalEntries: number;
  readonly passedEntries: number;
  readonly failedEntries: number;
  readonly results: readonly StepCorpusEntryEvaluationResult[];
}

function runDownstreamModificationLoop(
  healedByPartName: ReadonlyMap<string, { readonly healedBrep: Brep; readonly watertight: boolean }>,
  defaultPartName: string,
  spec: StepOptionalVolumeDownstreamSpec,
  densityGPerCm3: number,
  maxRelErr: number,
): StepDownstreamModificationReport {
  const targetName = spec.targetPartName ?? defaultPartName;
  const target = healedByPartName.get(targetName);
  if (!target) {
    return {
      kind: spec.kind,
      targetPartName: targetName,
      healedInputWatertight: false,
      modifiedStrictValid: false,
      reImportedStrictValid: false,
      reImportedWatertight: false,
      volumeBeforeMM3: 0,
      volumeModifiedMM3: 0,
      volumeExpectedAfterMM3: 0,
      volumeReImportedMM3: 0,
      modificationVolumeRelError: 1,
      roundTripVolumeRelError: 1,
      passed: false,
      failureReason: `Target part '${targetName}' was not found among imported solid definitions`,
    };
  }

  try {
    const baseBrep = target.healedBrep;
    const volumeBeforeMM3 = brepMassProperties(baseBrep, densityGPerCm3).volume;
    let modifiedBrep: Brep;
    if (spec.kind === 'fillet') {
      const edgeKey = pickEdgeOnBrep(baseBrep, spec.edgeAxis, spec.edgeNearPointMM);
      modifiedBrep = finishBrepEdges(baseBrep, [edgeKey], spec.radiusMM, 'fillet', 'e2e_fillet');
    } else if (spec.kind === 'chamfer') {
      const edgeKey = pickEdgeOnBrep(baseBrep, spec.edgeAxis, spec.edgeNearPointMM);
      modifiedBrep = finishBrepEdges(baseBrep, [edgeKey], spec.distanceMM, 'chamfer', 'e2e_chamfer');
    } else if (spec.kind === 'hole') {
      const cutter = buildCylinderHoleToolBrep(spec.centerXYMM, spec.radiusMM, spec.zMinMM, spec.zMaxMM);
      modifiedBrep = booleanAnalytic(baseBrep, cutter, 'difference', { id: 'e2e_hole' });
    } else {
      const cutter = buildBoxToolBrep(spec.minMM, spec.maxMM);
      modifiedBrep = booleanAnalytic(baseBrep, cutter, 'difference', { id: 'e2e_cut' });
    }

    const modifiedStrictValid = checkBrep(modifiedBrep, { strict: true }).valid;
    const volumeModifiedMM3 = brepMassProperties(modifiedBrep, densityGPerCm3).volume;
    const removedMM3 = volumeBeforeMM3 - volumeModifiedMM3;
    const volumeExpectedAfterMM3 = spec.expectedRemovedVolumeMM3 !== undefined
      ? volumeBeforeMM3 - spec.expectedRemovedVolumeMM3
      : volumeModifiedMM3;

    const exportedStep = exportStep([modifiedBrep], {
      name: `${targetName}_modified`,
      surfaceColour: (b, f) => f?.color ?? b.bodies[0]?.color,
    });
    const reImported = importStepWithReport(exportedStep, { id: 'e2e_reimport' });
    const reHealed = healStepBrep(reImported.brep);
    const reImportedBrep = reHealed.healedBrep;
    const reImportedStrictValid = checkBrep(reImportedBrep, { strict: true }).valid;
    const reImportedWatertight = reHealed.after.watertight;
    const volumeReImportedMM3 = brepMassProperties(reImportedBrep, densityGPerCm3).volume;

    const modificationVolumeRelError = spec.expectedRemovedVolumeMM3 !== undefined
      ? Math.abs(volumeModifiedMM3 - volumeExpectedAfterMM3) / Math.max(volumeExpectedAfterMM3, 1e-6)
      : (removedMM3 >= (spec.minRemovedVolumeMM3 ?? 1e-3) ? 0 : 1);
    const roundTripVolumeRelError = Math.abs(volumeReImportedMM3 - volumeModifiedMM3) / Math.max(volumeModifiedMM3, 1e-6);

    const passed =
      target.watertight
      && modifiedStrictValid
      && reImportedStrictValid
      && reImportedWatertight
      && modificationVolumeRelError <= maxRelErr
      && roundTripVolumeRelError <= maxRelErr;

    return {
      kind: spec.kind,
      targetPartName: targetName,
      healedInputWatertight: target.watertight,
      modifiedStrictValid,
      reImportedStrictValid,
      reImportedWatertight,
      volumeBeforeMM3,
      volumeModifiedMM3,
      volumeExpectedAfterMM3,
      volumeReImportedMM3,
      modificationVolumeRelError,
      roundTripVolumeRelError,
      passed,
      ...(!passed
        ? {
            failureReason: `watertight=${target.watertight}/${reImportedWatertight}, strict=${modifiedStrictValid}/${reImportedStrictValid}, modRelErr=${(modificationVolumeRelError * 100).toFixed(4)}%, rtRelErr=${(roundTripVolumeRelError * 100).toFixed(4)}%`,
          }
        : {}),
    };
  } catch (err) {
    return {
      kind: spec.kind,
      targetPartName: targetName,
      healedInputWatertight: target.watertight,
      modifiedStrictValid: false,
      reImportedStrictValid: false,
      reImportedWatertight: false,
      volumeBeforeMM3: 0,
      volumeModifiedMM3: 0,
      volumeExpectedAfterMM3: 0,
      volumeReImportedMM3: 0,
      modificationVolumeRelError: 1,
      roundTripVolumeRelError: 1,
      passed: false,
      failureReason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Evaluates a single STEP AP214/AP242 mechanical or multi-part assembly fixture against declared ground truth,
 * builds an explicit zero-silent-drop Loss Classification Report, and executes the E2E downstream B-Rep
 * modification loop (`STEP Import -> Heal -> Fillet / Chamfer / Hole / Boolean Cut -> STEP Export -> Re-Import`).
 */
export function evaluateStepCorpusEntry(
  stepText: string,
  expectation: StepGoldenCorpusEntryExpectation,
): StepCorpusEntryEvaluationResult {
  const mismatches: string[] = [];
  const computedSha256 = computeStepSha256Hex(stepText);
  const sha256Matched = computedSha256 === expectation.sha256.toLowerCase();
  if (!sha256Matched) {
    mismatches.push(`SHA-256 digest mismatch: expected ${expectation.sha256}, computed ${computedSha256}`);
  }

  const unitInfo = detectStepLengthUnit(stepText);
  if (unitInfo.unit !== expectation.expectedSourceUnits || Math.abs(unitInfo.scaleToMM - expectation.expectedUnitScaleToMM) > 1e-6) {
    mismatches.push(`Unit detection mismatch: expected ${expectation.expectedSourceUnits} (×${expectation.expectedUnitScaleToMM}), got ${unitInfo.unit} (×${unitInfo.scaleToMM})`);
  }

  const asm = importStepAssembly(stepText, { id: `corpus_${expectation.id}` });
  if (asm.schema !== expectation.expectedSchema) {
    mismatches.push(`Schema mismatch: expected ${expectation.expectedSchema}, got ${asm.schema}`);
  }

  const defById = new Map(asm.definitions.map(d => [d.id, d]));
  const healedByDefId = new Map<string, { readonly healedBreps: readonly Brep[]; readonly allWatertight: boolean }>();
  const healedByPartName = new Map<string, { readonly healedBrep: Brep; readonly watertight: boolean }>();
  const preservedColors = new Set<string>();
  const preservedNames: string[] = [];
  let importedUniqueSolidCount = 0;
  let solidDefinitionCount = 0;
  let firstSolidPartName = asm.definitions[0]?.name ?? expectation.id;

  for (const def of asm.definitions) {
    if (def.name) preservedNames.push(def.name);
    if (def.breps.length > 0) {
      solidDefinitionCount++;
      const healedList: Brep[] = [];
      let defWatertight = true;
      for (const b of def.breps) {
        importedUniqueSolidCount += b.bodies.filter(body => body.kind === 'solid' || body.kind === 'sheet').length;
        collectBrepColors(b, preservedColors);
        const healed = healStepBrep(b);
        collectBrepColors(healed.healedBrep, preservedColors);
        if (!healed.after.watertight || !checkBrep(healed.healedBrep, { strict: true }).valid) {
          defWatertight = false;
          mismatches.push(`Definition '${def.name}' (${def.id}) is not strictly watertight after healing`);
        }
        healedList.push(healed.healedBrep);
      }
      healedByDefId.set(def.id, { healedBreps: healedList, allWatertight: defWatertight });
      if (!healedByPartName.has(def.name) && healedList.length > 0) {
        healedByPartName.set(def.name, { healedBrep: healedList[0], watertight: defWatertight });
        firstSolidPartName = firstSolidPartName === asm.definitions[0]?.name && asm.definitions[0]?.breps.length === 0
          ? def.name
          : firstSolidPartName;
      }
    }
  }
  if (!healedByPartName.has(firstSolidPartName)) {
    const firstKey = healedByPartName.keys().next().value;
    if (firstKey) firstSolidPartName = firstKey;
  }

  let placedOccurrenceCount = 0;
  let maxHierarchyDepth = 0;
  let totalVolumeMM3 = 0;
  let totalMassG = 0;
  const worldMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const worldMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  const expandWorldBounds = (brep: Brep, world: StepPlacement) => {
    const placed = transformBrep(brep, { matrix: world.matrix, offset: world.offset });
    const mesh = tessellateBrep(placed, { segmentsPerQuarter: 12 });
    const pos = mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      if (pos[i] < worldMin[0]) worldMin[0] = pos[i];
      if (pos[i + 1] < worldMin[1]) worldMin[1] = pos[i + 1];
      if (pos[i + 2] < worldMin[2]) worldMin[2] = pos[i + 2];
      if (pos[i] > worldMax[0]) worldMax[0] = pos[i];
      if (pos[i + 1] > worldMax[1]) worldMax[1] = pos[i + 1];
      if (pos[i + 2] > worldMax[2]) worldMax[2] = pos[i + 2];
    }
  };

  const visit = (defId: string, world: StepPlacement, depth: number) => {
    if (depth > maxHierarchyDepth) maxHierarchyDepth = depth;
    const def = defById.get(defId);
    if (!def) return;
    const own = healedByDefId.get(defId);
    if (own && own.healedBreps.length > 0) {
      for (const hb of own.healedBreps) {
        placedOccurrenceCount++;
        const mp = brepMassProperties(hb, expectation.densityGPerCm3);
        totalVolumeMM3 += mp.volume;
        totalMassG += mp.mass;
        expandWorldBounds(hb, world);
      }
    }
    for (const occ of def.occurrences) {
      visit(occ.definitionId, composeStepPlacement(world, occ.placement), depth + 1);
    }
  };
  visit(asm.rootId, STEP_IDENTITY_PLACEMENT, 0);

  if (!Number.isFinite(worldMin[0])) {
    worldMin[0] = worldMin[1] = worldMin[2] = 0;
    worldMax[0] = worldMax[1] = worldMax[2] = 0;
  }

  if (solidDefinitionCount !== expectation.expectedSolidDefinitionCount) {
    mismatches.push(`Solid definition count mismatch: expected ${expectation.expectedSolidDefinitionCount}, got ${solidDefinitionCount}`);
  }
  if (placedOccurrenceCount !== expectation.expectedPlacedOccurrenceCount) {
    mismatches.push(`Placed occurrence count mismatch: expected ${expectation.expectedPlacedOccurrenceCount}, got ${placedOccurrenceCount}`);
  }
  if (maxHierarchyDepth !== expectation.expectedHierarchyDepth) {
    mismatches.push(`Assembly hierarchy depth mismatch: expected ${expectation.expectedHierarchyDepth}, got ${maxHierarchyDepth}`);
  }

  const maxRelErr = expectation.maxVolumeMassRelError ?? 0.001;
  const volumeRelError = Math.abs(totalVolumeMM3 - expectation.expectedTotalVolumeMM3) / Math.max(expectation.expectedTotalVolumeMM3, 1e-6);
  const massRelError = Math.abs(totalMassG - expectation.expectedTotalMassG) / Math.max(expectation.expectedTotalMassG, 1e-6);
  if (volumeRelError > maxRelErr) {
    mismatches.push(`Total volume relative error ${(volumeRelError * 100).toFixed(4)}% exceeds ${(maxRelErr * 100).toFixed(2)}%`);
  }
  if (massRelError > maxRelErr) {
    mismatches.push(`Total mass relative error ${(massRelError * 100).toFixed(4)}% exceeds ${(maxRelErr * 100).toFixed(2)}%`);
  }

  const boundsTol = expectation.boundsToleranceMM ?? 0.05;
  let maxBoundsErrorMM = 0;
  for (let axis = 0; axis < 3; axis++) {
    maxBoundsErrorMM = Math.max(
      maxBoundsErrorMM,
      Math.abs(worldMin[axis] - expectation.expectedWorldBoundsMM.min[axis]),
      Math.abs(worldMax[axis] - expectation.expectedWorldBoundsMM.max[axis]),
    );
  }
  if (maxBoundsErrorMM > boundsTol) {
    mismatches.push(`World 3D AABB error ${maxBoundsErrorMM.toFixed(4)} mm exceeds ${boundsTol} mm`);
  }

  const preservedNameSet = new Set(preservedNames);
  const missingPartNames = expectation.expectedPartNames.filter(n => !preservedNameSet.has(n));
  if (missingPartNames.length > 0) {
    mismatches.push(`Missing expected PRODUCT part names: ${missingPartNames.join(', ')}`);
  }

  const preservedColorsHex = [...preservedColors].sort();
  const missingColors = expectation.expectedColorsHex.map(c => c.toLowerCase()).filter(c => !preservedColors.has(c));
  if (missingColors.length > 0) {
    mismatches.push(`Missing expected STYLED_ITEM / COLOUR_RGB colors: ${missingColors.join(', ')}`);
  }

  const lossClassification = classifyStepImportLosses({
    stepText,
    unitInfo,
    importedUniqueSolidCount,
    missingPartNames,
    missingColors,
    preservedColorsCount: preservedColorsHex.length,
    expectedLosses: expectation.expectedLosses,
    mismatches,
  });

  const downstreamModification = runDownstreamModificationLoop(
    healedByPartName,
    firstSolidPartName,
    expectation.downstreamModification,
    expectation.densityGPerCm3,
    maxRelErr,
  );
  if (!downstreamModification.passed) {
    mismatches.push(`Downstream E2E modification (${downstreamModification.kind} on '${downstreamModification.targetPartName}') failed: ${downstreamModification.failureReason ?? 'unknown'}`);
  }

  return {
    id: expectation.id,
    passed: mismatches.length === 0,
    sha256Matched,
    computedSha256,
    importedSchema: asm.schema,
    detectedUnits: unitInfo.unit,
    unitScaleToMM: unitInfo.scaleToMM,
    solidDefinitionCount,
    placedOccurrenceCount,
    maxHierarchyDepth,
    worldBoundsMM: { min: worldMin, max: worldMax },
    maxBoundsErrorMM,
    totalVolumeMM3,
    totalMassG,
    volumeRelError,
    massRelError,
    preservedPartNames: preservedNames,
    preservedColorsHex,
    lossClassification,
    downstreamModification,
    mismatches,
  };
}

/** Runs the full STEP AP214/AP242 Golden Corpus E2E benchmark suite across all entries. */
export function evaluateStepGoldenCorpus(
  entries: readonly { readonly stepText: string; readonly expectation: StepGoldenCorpusEntryExpectation }[],
): StepGoldenCorpusSuiteReport {
  const results = entries.map(e => evaluateStepCorpusEntry(e.stepText, e.expectation));
  const passedEntries = results.filter(r => r.passed).length;
  return {
    allPassed: passedEntries === results.length && results.length > 0,
    totalEntries: results.length,
    passedEntries,
    failedEntries: results.length - passedEntries,
    results,
  };
}

/**
 * Evaluates a curved NURBS golden corpus case end-to-end:
 * `STEP Export -> STEP Import -> Heal -> Watertight & volRelErr <= maxVolumeRelError -> Downstream Op (Hole / Boolean Cut / Fillet / Chamfer) -> STEP Export -> Re-Import -> Heal -> Watertight & volRelErr <= maxVolumeRelError`.
 */
export function evaluateCurvedNurbsStepCorpusCase(
  input: StepCurvedNurbsCorpusCaseInput,
): StepCurvedNurbsCorpusResult {
  const schema: StepSchema = input.schema ?? 'AP242';
  const maxRelErr = input.maxVolumeRelError ?? 1e-6;
  const mismatches: string[] = [];

  const inputStrictValid = checkBrep(input.brep, { strict: true }).valid;
  if (!inputStrictValid) mismatches.push(`Input curved NURBS B-Rep '${input.id}' is not strict-valid`);
  const volumeInputMM3 = brepMassProperties(input.brep, input.densityGPerCm3).volume;

  const stepText = exportStep([input.brep], {
    name: input.partName,
    schema,
    surfaceColour: (b, f) => f?.color ?? b.bodies[0]?.color,
  });
  const stepSha256 = computeStepSha256Hex(stepText);
  const imported = importStepWithReport(stepText, { id: `curved_${input.id}` });
  const healed = healStepBrep(imported.brep);
  const healedBrep = healed.healedBrep;
  const healedWatertight = healed.after.watertight;
  const healedStrictValid = checkBrep(healedBrep, { strict: true }).valid;
  const volumeImportedMM3 = brepMassProperties(healedBrep, input.densityGPerCm3).volume;
  const initialRoundTripVolumeRelError = Math.abs(volumeImportedMM3 - volumeInputMM3) / Math.max(volumeInputMM3, 1e-6);

  if (!healedWatertight || !healedStrictValid) {
    mismatches.push(`Imported & healed curved NURBS '${input.id}' failed watertight/strict gate (watertight=${healedWatertight}, strict=${healedStrictValid})`);
  }
  if (initialRoundTripVolumeRelError > maxRelErr) {
    mismatches.push(`Initial STEP round-trip volume relErr ${initialRoundTripVolumeRelError.toExponential(3)} exceeds ${maxRelErr.toExponential(2)}`);
  }

  const healedMap = new Map([[input.partName, { healedBrep, watertight: healedWatertight }]]);
  const downstreamModification = runDownstreamModificationLoop(
    healedMap,
    input.partName,
    { ...input.downstreamModification, targetPartName: input.partName },
    input.densityGPerCm3,
    maxRelErr,
  );
  if (!downstreamModification.passed) {
    mismatches.push(`Downstream curved op (${downstreamModification.kind}) failed: ${downstreamModification.failureReason ?? 'unknown'}`);
  }

  return {
    id: input.id,
    partName: input.partName,
    schema,
    stepSha256,
    inputStrictValid,
    healedStrictValid,
    healedWatertight,
    volumeInputMM3,
    volumeImportedMM3,
    initialRoundTripVolumeRelError,
    downstreamModification,
    passed: mismatches.length === 0,
    mismatches,
  };
}
