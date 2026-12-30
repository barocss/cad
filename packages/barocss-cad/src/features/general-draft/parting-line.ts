/**
 * General Draft Engine (#3491) — Pillar 2: 3D Parting-Line & Step Draft entry point.
 */
import { BrepError, checkBrep, type Brep } from '../../brep/brep-core.js';
import { attachOperationLineage } from '../../brep/brep-lineage.js';
import { curveDomain, evaluateCurve } from '../../core/math.js';
import { cardinalOrthonormalBasis as pullBasis, clamp, dot, subScaled } from '../../core/vec3.js';
import type { Point } from '../../types.js';
import { draftTwoSidedPartingPlane } from '../parting-draft.js';
import type {
  PartingLineDraftMode,
  PartingLineDraftOptions,
  PartingLineDraftResult,
  Sampled3DPartingCurve,
} from './types.js';
import {
  assertDraftArgs,
  draftFail,
  ensureNamedFacesAndEdges,
  fmtD,
  normalizePullDir,
  resolveFaceMatches,
  safeId,
  safeVolume,
  stableEdgeName,
  validateAngleDeg,
} from './common.js';
import { analyzeDraftTangentChain } from './neutral-chain.js';
import { buildPartingHeightField, samplePartingPoints } from './parting-curve.js';
import { extractPrismaticOuterLoop } from './outer-loop.js';
import { computePartingGridLayout } from './parting-layout.js';
import { buildPartingVerticesEdgesAndWalls } from './parting-edges-walls.js';
import { finalizePartingDraftSolid } from './parting-caps-holes.js';

export function draftFromPartingLine(
  brep: Brep,
  options: PartingLineDraftOptions,
): PartingLineDraftResult {
  assertDraftArgs<PartingLineDraftOptions>(brep, options);
  if (options.mode !== undefined && options.mode !== 'one-sided' && options.mode !== 'two-sided' && options.mode !== 'step') {
    throw new BrepError('INPUT', `[INVALID_INPUT] mode must be 'one-sided', 'two-sided', or 'step' (got ${fmtD(options.mode)}).`);
  }
  if (options.side !== undefined && options.side !== 'upper' && options.side !== 'lower') {
    throw new BrepError('INPUT', `[INVALID_INPUT] side must be 'upper' or 'lower' (got ${fmtD(options.side)}).`);
  }
  if (
    options.samplesPerSegment !== undefined
    && !(typeof options.samplesPerSegment === 'number' && Number.isFinite(options.samplesPerSegment) && options.samplesPerSegment >= 2)
  ) {
    throw new BrepError('INPUT', `[INVALID_INPUT] samplesPerSegment must be a finite number >= 2 (got ${fmtD(options.samplesPerSegment)}).`);
  }
  if (options.partingCoordinate !== undefined && !Number.isFinite(options.partingCoordinate)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] partingCoordinate must be finite (got ${fmtD(options.partingCoordinate)}).`);
  }
  if (options.stepOffsetMM !== undefined && !Number.isFinite(options.stepOffsetMM)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] stepOffsetMM must be finite (got ${fmtD(options.stepOffsetMM)}).`);
  }
  const working = ensureNamedFacesAndEdges(brep);
  const pullDir = normalizePullDir(options.pullDirection);
  const angle1Rad = validateAngleDeg(options.angleDeg, 'angleDeg');
  const mode: PartingLineDraftMode = options.mode ?? 'one-sided';
  const angle2Deg = mode === 'two-sided' ? (options.angle2Deg ?? options.angleDeg) : 0;
  const angle2Rad = mode === 'two-sided' ? validateAngleDeg(angle2Deg, 'angle2Deg') : 0;
  const opId = safeId(options.id ?? 'general_draft_parting');
  const volBefore = safeVolume(working);

  const chain = analyzeDraftTangentChain(working, {
    seedFaces: options.faces,
    pullDirection: pullDir,
    propagate: options.tangentPropagation ?? true,
  });
  const selectedFaces = resolveFaceMatches(working, chain.propagatedFaceNames);
  const selectedIds = new Set(selectedFaces.map(f => f.id));

  const [e1, e2, d] = pullBasis(pullDir);
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const v of working.vertices) {
    const s = dot(v.point, d);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  const H = sMax - sMin;
  if (!(H > 1e-6)) {
    throw new BrepError('GEOMETRY', 'Target solid has degenerate height along pullDirection.');
  }

  const firstV = working.vertices[0]?.point ?? [0, 0, 0];
  const o3: Point = subScaled(firstV, d, dot(firstV, d));

  const sampledPts = samplePartingPoints(working, options);
  let heightField: Sampled3DPartingCurve;
  if (sampledPts) {
    heightField = buildPartingHeightField(sampledPts, e1, e2, d, o3, sMin, sMax);
  } else {
    const zP = options.partingCoordinate ?? 0.5 * (sMin + sMax);
    const margin = Math.max(1e-4, 1e-4 * H);
    if (!(zP > sMin + margin && zP < sMax - margin)) {
      throw new BrepError(
        'INPUT',
        `[INVALID_INPUT] partingCoordinate (${zP.toFixed(3)} mm) must lie strictly inside (${sMin.toFixed(3)}, ${sMax.toFixed(3)}) mm.`,
      );
    }
    heightField = {
      samples2D: [{ xy: [0, 0], s: zP }, { xy: [1, 0], s: zP }],
      zMin: zP,
      zMax: zP,
      isNonPlanar: false,
    };
  }

  if (!heightField.isNonPlanar && mode === 'two-sided') {
    const exact = draftTwoSidedPartingPlane(
      working,
      chain.propagatedFaceNames,
      pullDir,
      heightField.zMin,
      angle1Rad,
      angle2Rad,
      opId,
      draftFail,
    );
    const inputInnerLoopCount = working.loops.filter(l => l.kind === 'inner').length;
    const exactInnerLoopCount = exact ? exact.loops.filter(l => l.kind === 'inner').length : 0;
    if (exact && exactInnerLoopCount >= inputInnerLoopCount) {
      const check = checkBrep(exact, { strict: true });
      if (check.valid) {
        const withLineage = attachOperationLineage(exact, [brep], opId, 'draft');
        const volAfter = safeVolume(withLineage);
        const partingEdges: string[] = [];
        for (const e of withLineage.edges) {
          const dom = curveDomain(e.curve);
          const p0 = evaluateCurve(e.curve, dom[0]);
          const p1 = evaluateCurve(e.curve, dom[1]);
          if (Math.abs(dot(p0, d) - heightField.zMin) <= 1e-3 && Math.abs(dot(p1, d) - heightField.zMin) <= 1e-3) {
            partingEdges.push(stableEdgeName(e));
          }
        }
        return {
          brep: withLineage,
          operation: 'general-draft-parting-line',
          mode,
          pullDirection: pullDir,
          angleDeg: options.angleDeg,
          angle2Deg,
          isNonPlanarParting: false,
          partingHeightRangeMM: [heightField.zMin, heightField.zMax],
          splitFaceNames: chain.propagatedFaceNames.flatMap(n => [`${n}.lo`, `${n}.hi`]),
          partingEdgeNames: partingEdges,
          stepFaceNames: [],
          volumeBeforeMM3: volBefore,
          volumeAfterMM3: volAfter,
          volumeDeltaMM3: volAfter - volBefore,
          check,
        };
      }
    }
  }

  const samplesPerSeg = clamp(Math.round(options.samplesPerSegment ?? 8), 2, 32);
  const extracted = extractPrismaticOuterLoop(working, e1, e2, d, o3, sMin, sMax, selectedIds, samplesPerSeg);
  if (!extracted) {
    throw new BrepError('GEOMETRY', '3D parting-line draft requires a closed prismatic solid with planar end caps perpendicular to pullDirection.');
  }

  const items = extracted.items;
  const holes = extracted.holes;
  const slopeUp = (mode === 'one-sided' && options.side === 'lower') ? 0 : Math.tan(angle1Rad);
  const slopeDn = mode === 'two-sided'
    ? Math.tan(angle2Rad)
    : (mode === 'one-sided' && options.side === 'lower' ? Math.tan(angle1Rad) : 0);
  const stepOffset = mode === 'step'
    ? (options.stepOffsetMM ?? Math.max(0.5, 0.25 * (heightField.zMax - heightField.zMin + 1) * Math.abs(Math.tan(angle1Rad))))
    : 0;
  if (mode === 'step' && !(Number.isFinite(stepOffset) && Math.abs(stepOffset) > 1e-5)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] stepOffsetMM must be a finite non-zero distance for step draft.');
  }

  const hasStep = mode === 'step';
  const layout = computePartingGridLayout(
    working, items, holes, heightField, o3, e1, e2, d, sMin, sMax, slopeUp, slopeDn, stepOffset, hasStep,
  );
  const wallBuild = buildPartingVerticesEdgesAndWalls(
    opId, items, layout, heightField, o3, e1, e2, d, sMin, sMax, stepOffset, hasStep,
  );
  const built = finalizePartingDraftSolid(
    opId, working, extracted.botCap, extracted.topCap, items.length, holes, layout, wallBuild, o3, e1, e2, d, sMin, sMax,
  );

  const check = checkBrep(built, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `3D parting-line draft produced invalid B-rep: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const withLineage = attachOperationLineage(built, [brep], opId, 'draft');
  const volAfter = safeVolume(withLineage);

  return {
    brep: withLineage,
    operation: 'general-draft-parting-line',
    mode,
    pullDirection: pullDir,
    angleDeg: options.angleDeg,
    angle2Deg,
    isNonPlanarParting: heightField.isNonPlanar,
    partingHeightRangeMM: [heightField.zMin, heightField.zMax],
    splitFaceNames: wallBuild.splitFaceNames,
    partingEdgeNames: wallBuild.partingEdgeNames,
    stepFaceNames: wallBuild.stepFaceNames,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check,
  };
}
