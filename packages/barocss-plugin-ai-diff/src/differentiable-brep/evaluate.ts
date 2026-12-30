/**
 * #3505 — Core differentiable B-Rep evaluation entry point (`evaluateWithGradients`).
 */
import type {
  DifferentiableBrepEvaluation,
  DifferentiableCadModel,
  DifferentiableClearanceResult,
  DifferentiableFaceSample,
  DifferentiableFeatureContribution,
  FeatureEvalOutput,
  InternalBoxEnvelope,
  InternalDual,
  InternalFaceDual,
  InternalHoleRecord,
} from './types.js';
import {
  diffBrepAbs,
  diffBrepAdd,
  diffBrepConst,
  diffBrepDiv,
  diffBrepDualToGradMap,
  diffBrepEvalExpr,
  diffBrepFail,
  diffBrepScale,
  diffBrepSub,
  diffBrepVar,
  diffBrepVec3,
  diffBrepVec3Add,
  diffBrepVec3Const,
  diffBrepVec3Dot,
  diffBrepVec3Length,
  diffBrepVec3Sub,
  diffBrepVec3ToGradMap,
} from './dual-math.js';
import { diffBrepEvalExtrude } from './eval-extrude.js';
import { diffBrepEvalFillet, diffBrepEvalRevolve } from './eval-revolve-fillet.js';
import { diffBrepEvalHole, diffBrepEvalShell } from './eval-shell-hole.js';

export function evaluateWithGradients(
  model: DifferentiableCadModel,
  paramOverrides?: Readonly<Record<string, number>>,
): DifferentiableBrepEvaluation {
  if (!model || !Array.isArray(model.parameters) || model.parameters.length === 0) {
    diffBrepFail('DifferentiableCadModel requires at least one parameter');
  }
  if (!Array.isArray(model.features) || model.features.length === 0) {
    diffBrepFail('DifferentiableCadModel requires at least one feature');
  }

  const n = model.parameters.length;
  const paramNames: string[] = [];
  const env = new Map<string, InternalDual>();
  const resolvedParams: Record<string, number> = {};

  for (let i = 0; i < n; i++) {
    const spec = model.parameters[i];
    if (!spec.name || env.has(spec.name)) {
      diffBrepFail(`Invalid or duplicate parameter name '${spec.name}'`);
    }
    const rawVal = paramOverrides && paramOverrides[spec.name] !== undefined
      ? paramOverrides[spec.name]
      : spec.value;
    if (!Number.isFinite(rawVal)) {
      diffBrepFail(`Parameter '${spec.name}' value must be finite`);
    }
    paramNames.push(spec.name);
    env.set(spec.name, diffBrepVar(rawVal, i, n));
    resolvedParams[spec.name] = rawVal;
  }

  // Propagate sketch constraints in topological declaration order
  if (model.constraints) {
    for (let i = 0; i < model.constraints.length; i++) {
      const c = model.constraints[i];
      if (c.kind === 'equal') {
        const src = env.get(c.source);
        if (!src) diffBrepFail(`Constraint references unknown source parameter '${c.source}'`);
        env.set(c.target, src);
        resolvedParams[c.target] = src.v;
      } else if (c.kind === 'ratio') {
        const src = env.get(c.source);
        if (!src) diffBrepFail(`Constraint references unknown source parameter '${c.source}'`);
        const scaled = diffBrepAdd(diffBrepScale(src, c.factor), diffBrepConst(c.offset ?? 0, n));
        env.set(c.target, scaled);
        resolvedParams[c.target] = scaled.v;
      } else {
        const evaluated = diffBrepEvalExpr(c.expr, env, n);
        env.set(c.target, evaluated);
        resolvedParams[c.target] = evaluated.v;
      }
    }
  }

  let totalVol = diffBrepConst(0, n);
  let totalMoment = diffBrepVec3Const(0, 0, 0, n);
  let totalArea = diffBrepConst(0, n);
  const allFacesDual: InternalFaceDual[] = [];
  const faceMap = new Map<string, InternalFaceDual>();
  const holeMap = new Map<string, InternalHoleRecord>();
  const featureBreakdown: DifferentiableFeatureContribution[] = [];
  let lastEnvelope: InternalBoxEnvelope | undefined;

  for (let i = 0; i < model.features.length; i++) {
    const feat = model.features[i];
    let out: FeatureEvalOutput;
    if (feat.kind === 'extrude') {
      out = diffBrepEvalExtrude(feat, env, n);
    } else if (feat.kind === 'revolve') {
      out = diffBrepEvalRevolve(feat, env, n);
    } else if (feat.kind === 'fillet') {
      out = diffBrepEvalFillet(feat, env, n);
    } else if (feat.kind === 'shell') {
      out = diffBrepEvalShell(feat, env, n, lastEnvelope);
    } else {
      out = diffBrepEvalHole(feat, env, n);
    }

    totalVol = diffBrepAdd(totalVol, out.signedVolume);
    totalMoment = diffBrepVec3Add(totalMoment, out.firstMoment);
    totalArea = diffBrepAdd(totalArea, out.surfaceAreaDelta);
    if (out.envelope) lastEnvelope = out.envelope;
    if (out.holeRecord) holeMap.set(out.holeRecord.featureId, out.holeRecord);

    for (let f = 0; f < out.faces.length; f++) {
      allFacesDual.push(out.faces[f]);
      faceMap.set(out.faces[f].faceId, out.faces[f]);
    }
    featureBreakdown.push({
      featureId: feat.id,
      kind: feat.kind,
      signedVolumeMM3: out.signedVolume.v,
      dVolumeDp: diffBrepDualToGradMap(out.signedVolume, paramNames),
      surfaceAreaDeltaMM2: out.surfaceAreaDelta.v,
    });
  }

  if (totalVol.v <= 1e-12) {
    diffBrepFail('Evaluated differentiable B-Rep has non-positive net volume');
  }

  const comDual = diffBrepVec3(
    diffBrepDiv(totalMoment.x, totalVol),
    diffBrepDiv(totalMoment.y, totalVol),
    diffBrepDiv(totalMoment.z, totalVol),
  );

  // Evaluate clearance probes with exact ∂clearance/∂p
  const clearances: DifferentiableClearanceResult[] = [];
  if (model.clearanceProbes) {
    for (let i = 0; i < model.clearanceProbes.length; i++) {
      const probe = model.clearanceProbes[i];
      let clrDual: InternalDual;
      if (probe.kind === 'face-to-plane') {
        const face = faceMap.get(probe.faceId);
        if (!face) diffBrepFail(`Clearance probe '${probe.id}' references unknown face '${probe.faceId}'`);
        const pnLen = Math.hypot(probe.planeNormal[0], probe.planeNormal[1], probe.planeNormal[2]);
        if (pnLen < 1e-12) diffBrepFail(`Clearance probe '${probe.id}' planeNormal cannot be zero`);
        const unitN = diffBrepVec3Const(
          probe.planeNormal[0] / pnLen,
          probe.planeNormal[1] / pnLen,
          probe.planeNormal[2] / pnLen,
          n,
        );
        const planeP = diffBrepVec3Const(probe.planePoint[0], probe.planePoint[1], probe.planePoint[2], n);
        clrDual = diffBrepVec3Dot(diffBrepVec3Sub(planeP, face.point), unitN);
      } else if (probe.kind === 'face-to-point') {
        const face = faceMap.get(probe.faceId);
        if (!face) diffBrepFail(`Clearance probe '${probe.id}' references unknown face '${probe.faceId}'`);
        const target = diffBrepVec3Const(probe.targetPoint[0], probe.targetPoint[1], probe.targetPoint[2], n);
        clrDual = diffBrepVec3Length(diffBrepVec3Sub(target, face.point));
      } else {
        const hole = holeMap.get(probe.holeFeatureId);
        if (!hole) diffBrepFail(`Clearance probe '${probe.id}' references unknown hole '${probe.holeFeatureId}'`);
        const edgeCoord = diffBrepEvalExpr(probe.edgeCoord, env, n);
        const holeAxisCoord = probe.axis === 'x' ? hole.center.x : hole.center.y;
        clrDual = diffBrepSub(diffBrepAbs(diffBrepSub(edgeCoord, holeAxisCoord)), hole.radius);
      }
      clearances.push({
        probeId: probe.id,
        clearanceMM: clrDual.v,
        dClearanceDp: diffBrepDualToGradMap(clrDual, paramNames),
      });
    }
  }

  const density = model.densityKgPerM3 ?? 2700;
  const massFactor = density * 1e-9; // mm^3 -> m^3 -> kg
  const massDual = diffBrepScale(totalVol, massFactor);

  const faces: DifferentiableFaceSample[] = [];
  for (let i = 0; i < allFacesDual.length; i++) {
    const fd = allFacesDual[i];
    faces.push({
      faceId: fd.faceId,
      featureId: fd.featureId,
      featureKind: fd.featureKind,
      pointMM: [fd.point.x.v, fd.point.y.v, fd.point.z.v],
      normal: [fd.normal.x.v, fd.normal.y.v, fd.normal.z.v],
      dPointDp: diffBrepVec3ToGradMap(fd.point, paramNames),
      dNormalDp: diffBrepVec3ToGradMap(fd.normal, paramNames),
    });
  }

  return {
    parameterNames: paramNames,
    parameters: resolvedParams,
    volumeMM3: totalVol.v,
    dVolumeDp: diffBrepDualToGradMap(totalVol, paramNames),
    massKg: massDual.v,
    dMassDp: diffBrepDualToGradMap(massDual, paramNames),
    surfaceAreaMM2: totalArea.v,
    dSurfaceAreaDp: diffBrepDualToGradMap(totalArea, paramNames),
    centerOfMassMM: [comDual.x.v, comDual.y.v, comDual.z.v],
    dCenterOfMassDp: diffBrepVec3ToGradMap(comDual, paramNames),
    faces,
    clearances,
    featureBreakdown,
  };
}
