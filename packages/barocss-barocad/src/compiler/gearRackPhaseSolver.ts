import { bodyKey, type ModelNode } from '@barocss/cad-model/doc';
import type { BarocadGearInstanceSpec, BarocadGearMeshingPeerSpec } from '../types.js';
import {
  buildInternalInvoluteGearHoleSegments,
  buildInvoluteGearLoopSegments,
  buildInvoluteRackPolygonPoints,
} from './gearAndRackBuilders.js';
import {
  axisAngleToMat3,
  buildOrthonormalPlaneBasis,
  cross3,
  dot3,
  mat3ToEulerXYZ,
  normalize3,
  normalizeAngle180,
  normalizeHalfPitchDeg,
  normalizeHalfPitchMm,
  rodriguesRotate3,
} from './parseHelpers.js';
import type {
  BodyRecord,
  PendingGearPrim,
  PendingRackPrim,
  SliceEvaluatorContext,
} from './types.js';

export interface ResolvedGearInstance {
  readonly id: string;
  readonly partName: string;
  readonly bodyId: string;
  readonly prim: PendingGearPrim;
  readonly teeth: number;
  readonly module: number;
  readonly height: number;
  readonly pitchRadius: number;
  readonly internal: boolean;
  readonly explicitPhase: boolean;
  readonly center: [number, number, number];
  readonly axis: [number, number, number];
  tooth0Dir: [number, number, number];
  readonly canRotateSketchInPlace: boolean;
}

export interface ResolvedRackInstance {
  readonly id: string;
  readonly partName: string;
  readonly bodyId: string;
  readonly prim: PendingRackPrim;
  readonly teeth: number;
  readonly module: number;
  readonly height: number;
  readonly length: number;
  readonly explicitPhase: boolean;
  readonly center: [number, number, number];
  readonly pitchDir: [number, number, number];
  readonly toothUpDir: [number, number, number];
  readonly axis: [number, number, number];
  readonly canRebuildInPlace: boolean;
}

interface ExtractedGearPose {
  readonly prim: PendingGearPrim;
  readonly center: [number, number, number];
  readonly xAxis: [number, number, number];
  readonly yAxis: [number, number, number];
  readonly axis: [number, number, number];
  readonly hasEdgeModifier: boolean;
}

interface ExtractedRackPose {
  readonly prim: PendingRackPrim;
  readonly center: [number, number, number];
  readonly pitchDir: [number, number, number];
  readonly toothUpDir: [number, number, number];
  readonly axis: [number, number, number];
  readonly hasEdgeModifier: boolean;
}

export interface SolvedGearRackNetwork {
  readonly resolvedGears: readonly ResolvedGearInstance[];
  readonly resolvedRacks: readonly ResolvedRackInstance[];
  readonly gearAdj: readonly (readonly number[])[];
  findGearForPartRef(partRef: string): ResolvedGearInstance | undefined;
  findRackForPartRef(partRef: string): ResolvedRackInstance | undefined;
}

export function solveGearAndRackPhases(
  sliceCtx: SliceEvaluatorContext,
  emittedBodies: Map<string, BodyRecord>,
  pendingGearsByExtrudeIdx: ReadonlyMap<number, PendingGearPrim>,
  pendingRacksByExtrudeIdx: ReadonlyMap<number, PendingRackPrim>,
  errors: readonly string[],
  warnings: string[],
): SolvedGearRackNetwork {
  const { nodes } = sliceCtx;

  const collectBodyGears = (nodeIdx: number, visitedDag = new Set<number>()): ExtractedGearPose[] => {
    if (nodeIdx < 0 || nodeIdx >= nodes.length || visitedDag.has(nodeIdx)) return [];
    const nextVisited = new Set(visitedDag);
    nextVisited.add(nodeIdx);
    const prim = pendingGearsByExtrudeIdx.get(nodeIdx);
    if (prim) {
      return [
        {
          prim,
          center: [0, 0, 0],
          xAxis: [1, 0, 0],
          yAxis: [0, 1, 0],
          axis: [0, 0, 1],
          hasEdgeModifier: false,
        },
      ];
    }
    const node = nodes[nodeIdx];
    if (!node) return [];
    if (node.kind === 'translate') {
      if (node.parent.side !== 'solid') return [];
      const dx = Number(node.offset[0]);
      const dy = Number(node.offset[1]);
      const dz = Number(node.offset[2]);
      return collectBodyGears(node.parent.node, nextVisited).map((g) => ({
        ...g,
        center: [g.center[0] + dx, g.center[1] + dy, g.center[2] + dz],
      }));
    }
    if (node.kind === 'rotate') {
      if (node.parent.side !== 'solid') return [];
      const pivot: [number, number, number] = node.pivot
        ? [Number(node.pivot[0]), Number(node.pivot[1]), Number(node.pivot[2])]
        : [0, 0, 0];
      const unitAxis: [number, number, number] = node.axisVector
        ? normalize3([node.axisVector[0], node.axisVector[1], node.axisVector[2]])
        : node.axis === 'x'
          ? [1, 0, 0]
          : node.axis === 'y'
            ? [0, 1, 0]
            : [0, 0, 1];
      const angle = node.angle;
      return collectBodyGears(node.parent.node, nextVisited).map((g) => {
        const rel: [number, number, number] = [
          g.center[0] - pivot[0],
          g.center[1] - pivot[1],
          g.center[2] - pivot[2],
        ];
        const rotRel = rodriguesRotate3(rel, unitAxis, angle);
        return {
          ...g,
          center: [pivot[0] + rotRel[0], pivot[1] + rotRel[1], pivot[2] + rotRel[2]],
          xAxis: normalize3(rodriguesRotate3(g.xAxis, unitAxis, angle)),
          yAxis: normalize3(rodriguesRotate3(g.yAxis, unitAxis, angle)),
          axis: normalize3(rodriguesRotate3(g.axis, unitAxis, angle)),
        };
      });
    }
    if (node.kind === 'union') {
      const leftGears = node.left.side === 'solid' ? collectBodyGears(node.left.node, nextVisited) : [];
      const rightGears = node.right.side === 'solid' ? collectBodyGears(node.right.node, nextVisited) : [];
      return [...leftGears, ...rightGears];
    }
    if (node.kind === 'difference' || node.kind === 'hole' || node.kind === 'draft' || node.kind === 'shell') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyGears(node.parent.node, nextVisited);
    }
    if (node.kind === 'fillet' || node.kind === 'chamfer') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyGears(node.parent.node, nextVisited).map((g) => ({
        ...g,
        hasEdgeModifier: true,
      }));
    }
    return [];
  };

  const collectBodyRacks = (nodeIdx: number, visitedDag = new Set<number>()): ExtractedRackPose[] => {
    if (nodeIdx < 0 || nodeIdx >= nodes.length || visitedDag.has(nodeIdx)) return [];
    const nextVisited = new Set(visitedDag);
    nextVisited.add(nodeIdx);
    const prim = pendingRacksByExtrudeIdx.get(nodeIdx);
    if (prim) {
      return [
        {
          prim,
          center: [0, 0, 0],
          pitchDir: [1, 0, 0],
          toothUpDir: [0, 1, 0],
          axis: [0, 0, 1],
          hasEdgeModifier: false,
        },
      ];
    }
    const node = nodes[nodeIdx];
    if (!node) return [];
    if (node.kind === 'translate') {
      if (node.parent.side !== 'solid') return [];
      const dx = Number(node.offset[0]);
      const dy = Number(node.offset[1]);
      const dz = Number(node.offset[2]);
      return collectBodyRacks(node.parent.node, nextVisited).map((r) => ({
        ...r,
        center: [r.center[0] + dx, r.center[1] + dy, r.center[2] + dz],
      }));
    }
    if (node.kind === 'rotate') {
      if (node.parent.side !== 'solid') return [];
      const pivot: [number, number, number] = node.pivot
        ? [Number(node.pivot[0]), Number(node.pivot[1]), Number(node.pivot[2])]
        : [0, 0, 0];
      const unitAxis: [number, number, number] = node.axisVector
        ? normalize3([node.axisVector[0], node.axisVector[1], node.axisVector[2]])
        : node.axis === 'x'
          ? [1, 0, 0]
          : node.axis === 'y'
            ? [0, 1, 0]
            : [0, 0, 1];
      const angle = node.angle;
      return collectBodyRacks(node.parent.node, nextVisited).map((r) => {
        const rel: [number, number, number] = [
          r.center[0] - pivot[0],
          r.center[1] - pivot[1],
          r.center[2] - pivot[2],
        ];
        const rotRel = rodriguesRotate3(rel, unitAxis, angle);
        return {
          ...r,
          center: [pivot[0] + rotRel[0], pivot[1] + rotRel[1], pivot[2] + rotRel[2]],
          pitchDir: normalize3(rodriguesRotate3(r.pitchDir, unitAxis, angle)),
          toothUpDir: normalize3(rodriguesRotate3(r.toothUpDir, unitAxis, angle)),
          axis: normalize3(rodriguesRotate3(r.axis, unitAxis, angle)),
        };
      });
    }
    if (node.kind === 'union') {
      const leftRacks = node.left.side === 'solid' ? collectBodyRacks(node.left.node, nextVisited) : [];
      const rightRacks = node.right.side === 'solid' ? collectBodyRacks(node.right.node, nextVisited) : [];
      return [...leftRacks, ...rightRacks];
    }
    if (node.kind === 'difference' || node.kind === 'hole' || node.kind === 'draft' || node.kind === 'shell') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyRacks(node.parent.node, nextVisited);
    }
    if (node.kind === 'fillet' || node.kind === 'chamfer') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyRacks(node.parent.node, nextVisited).map((r) => ({
        ...r,
        hasEdgeModifier: true,
      }));
    }
    return [];
  };

  const cleanCoord = (v: number): number => (Math.abs(v) < 1e-12 ? 0 : v);
  const cleanVec3 = (v: readonly [number, number, number]): [number, number, number] => [
    cleanCoord(v[0]),
    cleanCoord(v[1]),
    cleanCoord(v[2]),
  ];

  const resolvedGears: ResolvedGearInstance[] = [];
  const usedGearIds = new Set<string>();
  if (pendingGearsByExtrudeIdx.size > 0) {
    for (const [bodyId, rec] of emittedBodies) {
      if (rec.partCount && rec.partCount > 1) continue;
      const bodyGears = collectBodyGears(rec.nodeIdx);
      if (bodyGears.length === 0) continue;
      for (const pose of bodyGears) {
        const { prim } = pose;
        const baseId = prim.partPrefix ? `${prim.partPrefix}.${prim.localGearId}` : prim.localGearId;
        let gearId = baseId;
        if (usedGearIds.has(gearId)) {
          let sfx = 2;
          while (usedGearIds.has(`${baseId}_${sfx}`)) sfx++;
          gearId = `${baseId}_${sfx}`;
        }
        usedGearIds.add(gearId);
        const phaseRad = (prim.localPhaseDeg * Math.PI) / 180;
        const c = Math.cos(phaseRad);
        const s = Math.sin(phaseRad);
        const tooth0Dir = normalize3([
          pose.xAxis[0] * c + pose.yAxis[0] * s,
          pose.xAxis[1] * c + pose.yAxis[1] * s,
          pose.xAxis[2] * c + pose.yAxis[2] * s,
        ]);
        resolvedGears.push({
          id: gearId,
          partName: prim.partPrefix ?? bodyId,
          bodyId,
          prim,
          teeth: prim.teeth,
          module: prim.module,
          height: prim.height,
          pitchRadius: 0.5 * prim.teeth * prim.module,
          internal: prim.internal,
          explicitPhase: prim.explicitPhase,
          center: cleanVec3(pose.center),
          axis: cleanVec3(pose.axis),
          tooth0Dir,
          canRotateSketchInPlace: !(bodyGears.length === 1 && pose.hasEdgeModifier),
        });
      }
    }
  }

  const resolvedRacks: ResolvedRackInstance[] = [];
  const usedRackIds = new Set<string>();
  if (pendingRacksByExtrudeIdx.size > 0) {
    for (const [bodyId, rec] of emittedBodies) {
      if (rec.partCount && rec.partCount > 1) continue;
      const bodyRacks = collectBodyRacks(rec.nodeIdx);
      if (bodyRacks.length === 0) continue;
      for (const pose of bodyRacks) {
        const { prim } = pose;
        const baseId = prim.partPrefix ? `${prim.partPrefix}.${prim.localRackId}` : prim.localRackId;
        let rackId = baseId;
        if (usedRackIds.has(rackId)) {
          let sfx = 2;
          while (usedRackIds.has(`${baseId}_${sfx}`)) sfx++;
          rackId = `${baseId}_${sfx}`;
        }
        usedRackIds.add(rackId);
        resolvedRacks.push({
          id: rackId,
          partName: prim.partPrefix ?? bodyId,
          bodyId,
          prim,
          teeth: prim.teeth,
          module: prim.module,
          height: prim.height,
          length: prim.teeth * Math.PI * prim.module,
          explicitPhase: prim.explicitPhase,
          center: cleanVec3(pose.center),
          pitchDir: cleanVec3(pose.pitchDir),
          toothUpDir: cleanVec3(pose.toothUpDir),
          axis: cleanVec3(pose.axis),
          canRebuildInPlace: !(bodyRacks.length === 1 && pose.hasEdgeModifier),
        });
      }
    }
  }

  const gearAdj: number[][] = Array.from({ length: resolvedGears.length }, () => []);
  const meshingPairs: [number, number][] = [];
  for (let i = 0; i < resolvedGears.length; i++) {
    const gi = resolvedGears[i];
    for (let j = i + 1; j < resolvedGears.length; j++) {
      const gj = resolvedGears[j];
      if (Math.abs(dot3(gi.axis, gj.axis)) < 1 - 1e-4) continue;
      const n = gi.axis;
      const cProjI = dot3(gi.center, n);
      const cProjJ = dot3(gj.center, n);
      const axialOverlap =
        Math.min(cProjI + gi.height / 2, cProjJ + gj.height / 2) -
        Math.max(cProjI - gi.height / 2, cProjJ - gj.height / 2);
      const dx = gj.center[0] - gi.center[0];
      const dy = gj.center[1] - gi.center[1];
      const dz = gj.center[2] - gi.center[2];
      const axialDelta = dx * n[0] + dy * n[1] + dz * n[2];
      const ipx = dx - axialDelta * n[0];
      const ipy = dy - axialDelta * n[1];
      const ipz = dz - axialDelta * n[2];
      const dPerp = Math.hypot(ipx, ipy, ipz);

      if (dPerp <= 1e-6 && axialOverlap > 1e-4) {
        let validConcentricHousing = false;
        if (gi.internal !== gj.internal) {
          const rGear = gi.internal ? gi : gj;
          const pGear = gi.internal ? gj : gi;
          const rRingInnerTip = rGear.pitchRadius - rGear.module;
          const rSunOuterTip = pGear.pitchRadius + pGear.module;
          if (rRingInnerTip > rSunOuterTip + 1e-4) {
            validConcentricHousing = true;
          }
        }
        if (!validConcentricHousing) {
          warnings.push(
            `Concentric gears "${gi.id}" and "${gj.id}" overlap at the same axial height (dPerp=0 mm, axialOverlap=${axialOverlap.toFixed(2)} mm).`,
          );
        }
        continue;
      }

      if (gi.internal && gj.internal) continue;
      if (axialOverlap < 0.2 * Math.min(gi.height, gj.height)) continue;
      if (Math.abs(cProjJ - cProjI) > 0.8 * (gi.height + gj.height)) continue;

      let dNominal: number;
      if (gi.internal !== gj.internal) {
        const rGear = gi.internal ? gi : gj;
        const pGear = gi.internal ? gj : gi;
        dNominal = rGear.pitchRadius - pGear.pitchRadius;
      } else {
        dNominal = gi.pitchRadius + gj.pitchRadius;
      }
      if (dPerp <= 1e-6 || dNominal <= 0 || Math.abs(dPerp - dNominal) > 0.22 * Math.max(gi.module, gj.module)) {
        continue;
      }
      if (Math.abs(gi.module - gj.module) > 1e-3 * Math.max(1, gi.module)) {
        warnings.push(
          `Gear module mismatch between "${gi.id}" (module=${gi.module}) and "${gj.id}" (module=${gj.module}) at pitch-contact distance ${dPerp.toFixed(2)} mm; skipping auto-phase meshing.`,
        );
        continue;
      }
      if (gi.internal !== gj.internal) {
        const rGear = gi.internal ? gi : gj;
        const pGear = gi.internal ? gj : gi;
        if (rGear.teeth <= pGear.teeth + 2) continue;
      }
      if (Math.abs(gi.prim.pressureAngle - gj.prim.pressureAngle) > 0.1) {
        warnings.push(
          `Gear pressure_angle mismatch between "${gi.id}" (pressure_angle=${gi.prim.pressureAngle}°) and "${gj.id}" (pressure_angle=${gj.prim.pressureAngle}°); skipping auto-phase meshing.`,
        );
        continue;
      }
      gearAdj[i].push(j);
      gearAdj[j].push(i);
      meshingPairs.push([i, j]);
    }
  }

  const meshingGearRackPairs: [number, number][] = [];
  for (let giIdx = 0; giIdx < resolvedGears.length; giIdx++) {
    const g = resolvedGears[giIdx];
    if (g.internal) continue;
    for (let rkIdx = 0; rkIdx < resolvedRacks.length; rkIdx++) {
      const rk = resolvedRacks[rkIdx];
      if (Math.abs(dot3(g.axis, rk.axis)) < 1 - 1e-4) continue;
      const n = rk.axis;
      const cProjG = dot3(g.center, n);
      const cProjR = dot3(rk.center, n);
      const axialOverlap =
        Math.min(cProjG + g.height / 2, cProjR + rk.height / 2) -
        Math.max(cProjG - g.height / 2, cProjR - rk.height / 2);
      if (axialOverlap < 0.2 * Math.min(g.height, rk.height)) continue;
      const rel: [number, number, number] = [
        g.center[0] - rk.center[0],
        g.center[1] - rk.center[1],
        g.center[2] - rk.center[2],
      ];
      const dUp = dot3(rel, rk.toothUpDir);
      if (Math.abs(dUp - g.pitchRadius) > 0.22 * Math.max(g.module, rk.module)) continue;
      const xProj = dot3(rel, rk.pitchDir);
      if (Math.abs(xProj) > rk.length / 2 + 0.25 * g.pitchRadius) continue;
      if (Math.abs(g.module - rk.module) > 1e-3 * Math.max(1, g.module)) {
        warnings.push(
          `Gear-rack module mismatch between "${g.id}" (module=${g.module}) and "${rk.id}" (module=${rk.module}) at pitch contact; skipping auto-phase meshing.`,
        );
        continue;
      }
      if (Math.abs(g.prim.pressureAngle - rk.prim.pressureAngle) > 0.1) {
        warnings.push(
          `Gear-rack pressure_angle mismatch between "${g.id}" (pressure_angle=${g.prim.pressureAngle}°) and "${rk.id}" (pressure_angle=${rk.prim.pressureAngle}°); skipping auto-phase meshing.`,
        );
        continue;
      }
      meshingGearRackPairs.push([giIdx, rkIdx]);
    }
  }

  const pushWorldAxisPivotRotation = (
    startIdx: number,
    unitNormal: readonly [number, number, number],
    angleDeg: number,
    pivot: readonly [number, number, number],
  ): number => {
    if (Math.abs(unitNormal[0]) >= 1 - 1e-6) {
      const sign = unitNormal[0] >= 0 ? 1 : -1;
      return sliceCtx.pushNode({
        kind: 'rotate',
        parent: { node: startIdx, side: 'solid' },
        axis: 'x',
        angle: sign * angleDeg,
        pivot: [pivot[0], pivot[1], pivot[2]],
      });
    }
    if (Math.abs(unitNormal[1]) >= 1 - 1e-6) {
      const sign = unitNormal[1] >= 0 ? 1 : -1;
      return sliceCtx.pushNode({
        kind: 'rotate',
        parent: { node: startIdx, side: 'solid' },
        axis: 'y',
        angle: sign * angleDeg,
        pivot: [pivot[0], pivot[1], pivot[2]],
      });
    }
    if (Math.abs(unitNormal[2]) >= 1 - 1e-6) {
      const sign = unitNormal[2] >= 0 ? 1 : -1;
      return sliceCtx.pushNode({
        kind: 'rotate',
        parent: { node: startIdx, side: 'solid' },
        axis: 'z',
        angle: sign * angleDeg,
        pivot: [pivot[0], pivot[1], pivot[2]],
      });
    }
    const rotMat = axisAngleToMat3(unitNormal, angleDeg);
    const euler = mat3ToEulerXYZ(rotMat);
    const shiftedIdx = sliceCtx.applyTransforms(startIdx, [0, 0, 0], [-pivot[0], -pivot[1], -pivot[2]]);
    return sliceCtx.applyTransforms(shiftedIdx, euler, [pivot[0], pivot[1], pivot[2]]);
  };

  const applyGearPhaseDelta = (
    gj: ResolvedGearInstance,
    unitNormal: readonly [number, number, number],
    deltaDeg: number,
  ): void => {
    if (Math.abs(deltaDeg) <= 1e-5) return;
    gj.tooth0Dir = normalize3(rodriguesRotate3(gj.tooth0Dir, unitNormal, deltaDeg));
    if (gj.canRotateSketchInPlace) {
      const axisSign = dot3(gj.axis, unitNormal) >= 0 ? 1 : -1;
      gj.prim.localPhaseDeg = normalizeAngle180(gj.prim.localPhaseDeg + axisSign * deltaDeg);
      if (gj.internal) {
        const rebuilt = buildInternalInvoluteGearHoleSegments(
          gj.teeth,
          gj.module,
          gj.prim.pressureAngle,
          gj.prim.localPhaseDeg,
        );
        const skNode = nodes[gj.prim.sketchIdx] as Extract<ModelNode, { kind: 'sketch'; profile: 'circle' }>;
        nodes[gj.prim.sketchIdx] = { ...skNode, holes: [rebuilt.segments] };
      } else {
        const rebuilt = buildInvoluteGearLoopSegments(
          gj.teeth,
          gj.module,
          gj.prim.pressureAngle,
          gj.prim.localPhaseDeg,
        );
        const skNode = nodes[gj.prim.sketchIdx] as Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }>;
        nodes[gj.prim.sketchIdx] = { ...skNode, segments: rebuilt.segments };
      }
    } else {
      const bodyRec = emittedBodies.get(gj.bodyId);
      if (bodyRec) {
        bodyRec.nodeIdx = pushWorldAxisPivotRotation(bodyRec.nodeIdx, unitNormal, deltaDeg, gj.center);
      }
    }
  };

  const G = resolvedGears.length;
  const R = resolvedRacks.length;
  if ((meshingPairs.length > 0 || meshingGearRackPairs.length > 0) && errors.length === 0) {
    const unifiedAdj: number[][] = Array.from({ length: G + R }, () => []);
    for (const [i, j] of meshingPairs) {
      unifiedAdj[i].push(j);
      unifiedAdj[j].push(i);
    }
    for (const [gIdx, rkIdx] of meshingGearRackPairs) {
      const rNode = G + rkIdx;
      unifiedAdj[gIdx].push(rNode);
      unifiedAdj[rNode].push(gIdx);
    }

    const isPinnedNode = (nodeId: number): boolean => {
      if (nodeId < G) return resolvedGears[nodeId].explicitPhase;
      const rk = resolvedRacks[nodeId - G];
      return rk.explicitPhase || !rk.canRebuildInPlace;
    };
    const nodeTeethWeight = (nodeId: number): number =>
      nodeId < G ? resolvedGears[nodeId].teeth : resolvedRacks[nodeId - G].teeth;

    const compVisited = new Uint8Array(G + R);
    const phaseAligned = new Uint8Array(G + R);
    for (let seed = 0; seed < G + R; seed++) {
      if (compVisited[seed] || unifiedAdj[seed].length === 0) continue;
      const comp: number[] = [];
      const cQueue: number[] = [seed];
      compVisited[seed] = 1;
      for (let qh = 0; qh < cQueue.length; qh++) {
        const u = cQueue[qh];
        comp.push(u);
        for (const v of unifiedAdj[u]) {
          if (!compVisited[v]) {
            compVisited[v] = 1;
            cQueue.push(v);
          }
        }
      }

      const pinnedRoots = comp.filter(isPinnedNode);
      const bfsQueue: number[] = [];
      if (pinnedRoots.length > 0) {
        for (const rIdx of pinnedRoots) {
          phaseAligned[rIdx] = 1;
          bfsQueue.push(rIdx);
        }
      } else {
        let bestRoot = comp[0];
        for (let k = 1; k < comp.length; k++) {
          const cand = comp[k];
          const degDiff = unifiedAdj[cand].length - unifiedAdj[bestRoot].length;
          if (degDiff > 0) {
            bestRoot = cand;
          } else if (degDiff === 0) {
            const teethDiff = nodeTeethWeight(cand) - nodeTeethWeight(bestRoot);
            if (teethDiff > 0 || (teethDiff === 0 && cand < bestRoot)) {
              bestRoot = cand;
            }
          }
        }
        phaseAligned[bestRoot] = 1;
        bfsQueue.push(bestRoot);
      }

      for (let qh = 0; qh < bfsQueue.length; qh++) {
        const u = bfsQueue[qh];
        if (u < G) {
          const gi = resolvedGears[u];
          const n = gi.axis;
          const { ex, ey } = buildOrthonormalPlaneBasis(n);
          const phiI = (Math.atan2(dot3(gi.tooth0Dir, ey), dot3(gi.tooth0Dir, ex)) * 180) / Math.PI;
          for (const v of unifiedAdj[u]) {
            if (phaseAligned[v]) continue;
            phaseAligned[v] = 1;
            bfsQueue.push(v);
            if (v < G) {
              const gj = resolvedGears[v];
              const phiJ = (Math.atan2(dot3(gj.tooth0Dir, ey), dot3(gj.tooth0Dir, ex)) * 180) / Math.PI;
              let phiJTarget: number;
              if (gi.internal !== gj.internal) {
                const rGear = gi.internal ? gi : gj;
                const pGear = gi.internal ? gj : gi;
                const dxRP = pGear.center[0] - rGear.center[0];
                const dyRP = pGear.center[1] - rGear.center[1];
                const dzRP = pGear.center[2] - rGear.center[2];
                const axialRP = dxRP * n[0] + dyRP * n[1] + dzRP * n[2];
                const inPlaneRP: [number, number, number] = [
                  dxRP - axialRP * n[0],
                  dyRP - axialRP * n[1],
                  dzRP - axialRP * n[2],
                ];
                const thetaRP = (Math.atan2(dot3(inPlaneRP, ey), dot3(inPlaneRP, ex)) * 180) / Math.PI;
                if (gi.internal) {
                  phiJTarget = thetaRP - (gi.teeth / gj.teeth) * (thetaRP - phiI) + 180 / gj.teeth;
                } else {
                  phiJTarget = thetaRP - (gi.teeth / gj.teeth) * (thetaRP - phiI) - 180 / gj.teeth;
                }
              } else {
                const dx = gj.center[0] - gi.center[0];
                const dy = gj.center[1] - gi.center[1];
                const dz = gj.center[2] - gi.center[2];
                const axialDelta = dx * n[0] + dy * n[1] + dz * n[2];
                const inPlane: [number, number, number] = [
                  dx - axialDelta * n[0],
                  dy - axialDelta * n[1],
                  dz - axialDelta * n[2],
                ];
                const thetaIJ = (Math.atan2(dot3(inPlane, ey), dot3(inPlane, ex)) * 180) / Math.PI;
                phiJTarget = thetaIJ + 180 + (gi.teeth / gj.teeth) * (thetaIJ - phiI) - 180 / gj.teeth;
              }
              const deltaDeg = normalizeHalfPitchDeg(phiJTarget - phiJ, gj.teeth);
              applyGearPhaseDelta(gj, n, deltaDeg);
            } else {
              const rk = resolvedRacks[v - G];
              const contactDir: [number, number, number] = [-rk.toothUpDir[0], -rk.toothUpDir[1], -rk.toothUpDir[2]];
              const thetaContact = (Math.atan2(dot3(contactDir, ey), dot3(contactDir, ex)) * 180) / Math.PI;
              const tangentDir = cross3(n, contactDir);
              const sDir = dot3(tangentDir, rk.pitchDir) >= 0 ? 1 : -1;
              const xProj = dot3(
                [gi.center[0] - rk.center[0], gi.center[1] - rk.center[1], gi.center[2] - rk.center[2]],
                rk.pitchDir,
              );
              const p = Math.PI * rk.module;
              const xMin = -rk.length / 2;
              const deltaUG = (phiI - thetaContact) / (360 / gi.teeth);
              const targetPhaseMm = normalizeHalfPitchMm(xProj - xMin + sDir * deltaUG * p, p);
              if (Math.abs(normalizeHalfPitchMm(targetPhaseMm - rk.prim.localPhaseMm, p)) > 1e-5) {
                rk.prim.localPhaseMm = targetPhaseMm;
                const rebuiltPts = buildInvoluteRackPolygonPoints(
                  rk.teeth,
                  rk.module,
                  rk.prim.baseH,
                  rk.prim.pressureAngle,
                  rk.prim.localPhaseMm,
                );
                const skNode = nodes[rk.prim.sketchIdx] as Extract<ModelNode, { kind: 'sketch'; profile: 'polygon' }>;
                nodes[rk.prim.sketchIdx] = { ...skNode, points: rebuiltPts };
              }
            }
          }
        } else {
          const rk = resolvedRacks[u - G];
          const p = Math.PI * rk.module;
          const xMin = -rk.length / 2;
          const contactDir: [number, number, number] = [-rk.toothUpDir[0], -rk.toothUpDir[1], -rk.toothUpDir[2]];
          for (const v of unifiedAdj[u]) {
            if (phaseAligned[v]) continue;
            phaseAligned[v] = 1;
            bfsQueue.push(v);
            const g = resolvedGears[v];
            const n = g.axis;
            const { ex, ey } = buildOrthonormalPlaneBasis(n);
            const thetaContact = (Math.atan2(dot3(contactDir, ey), dot3(contactDir, ex)) * 180) / Math.PI;
            const phiG = (Math.atan2(dot3(g.tooth0Dir, ey), dot3(g.tooth0Dir, ex)) * 180) / Math.PI;
            const tangentDir = cross3(n, contactDir);
            const sDir = dot3(tangentDir, rk.pitchDir) >= 0 ? 1 : -1;
            const xProj = dot3(
              [g.center[0] - rk.center[0], g.center[1] - rk.center[1], g.center[2] - rk.center[2]],
              rk.pitchDir,
            );
            const deltaU = sDir * ((xMin + rk.prim.localPhaseMm - xProj) / p);
            const phiGTarget = thetaContact + deltaU * (360 / g.teeth);
            const deltaDeg = normalizeHalfPitchDeg(phiGTarget - phiG, g.teeth);
            applyGearPhaseDelta(g, n, deltaDeg);
          }
        }
      }
    }

    for (const [i, j] of meshingPairs) {
      const gi = resolvedGears[i];
      const gj = resolvedGears[j];
      const n = gi.axis;
      const { ex, ey } = buildOrthonormalPlaneBasis(n);
      const phiI = (Math.atan2(dot3(gi.tooth0Dir, ey), dot3(gi.tooth0Dir, ex)) * 180) / Math.PI;
      const phiJ = (Math.atan2(dot3(gj.tooth0Dir, ey), dot3(gj.tooth0Dir, ex)) * 180) / Math.PI;
      let residual: number;
      if (gi.internal !== gj.internal) {
        const rGear = gi.internal ? gi : gj;
        const pGear = gi.internal ? gj : gi;
        const phiR = gi.internal ? phiI : phiJ;
        const phiP = gi.internal ? phiJ : phiI;
        const dxRP = pGear.center[0] - rGear.center[0];
        const dyRP = pGear.center[1] - rGear.center[1];
        const dzRP = pGear.center[2] - rGear.center[2];
        const axialRP = dxRP * n[0] + dyRP * n[1] + dzRP * n[2];
        const inPlaneRP: [number, number, number] = [
          dxRP - axialRP * n[0],
          dyRP - axialRP * n[1],
          dzRP - axialRP * n[2],
        ];
        const thetaRP = (Math.atan2(dot3(inPlaneRP, ey), dot3(inPlaneRP, ex)) * 180) / Math.PI;
        const uR = (thetaRP - phiR) / (360 / rGear.teeth);
        const uP = (thetaRP - phiP) / (360 / pGear.teeth);
        const diffMinusHalf = uR - uP - 0.5;
        residual = diffMinusHalf - Math.round(diffMinusHalf);
      } else {
        const dx = gj.center[0] - gi.center[0];
        const dy = gj.center[1] - gi.center[1];
        const dz = gj.center[2] - gi.center[2];
        const axialDelta = dx * n[0] + dy * n[1] + dz * n[2];
        const inPlane: [number, number, number] = [
          dx - axialDelta * n[0],
          dy - axialDelta * n[1],
          dz - axialDelta * n[2],
        ];
        const thetaIJ = (Math.atan2(dot3(inPlane, ey), dot3(inPlane, ex)) * 180) / Math.PI;
        const uI = (thetaIJ - phiI) / (360 / gi.teeth);
        const uJ = (thetaIJ + 180 - phiJ) / (360 / gj.teeth);
        const sumMinusHalf = uI + uJ - 0.5;
        residual = sumMinusHalf - Math.round(sumMinusHalf);
      }
      if (Math.abs(residual) > 1e-3) {
        warnings.push(
          `Gear mesh phase mismatch between "${gi.id}" (teeth=${gi.teeth}) and "${gj.id}" (teeth=${gj.teeth}): closed-loop or explicit-phase tooth offset residual is ${(residual * 100).toFixed(1)}% of a pitch.`,
        );
      }
    }

    for (const [gIdx, rkIdx] of meshingGearRackPairs) {
      const g = resolvedGears[gIdx];
      const rk = resolvedRacks[rkIdx];
      const n = g.axis;
      const { ex, ey } = buildOrthonormalPlaneBasis(n);
      const contactDir: [number, number, number] = [-rk.toothUpDir[0], -rk.toothUpDir[1], -rk.toothUpDir[2]];
      const thetaContact = (Math.atan2(dot3(contactDir, ey), dot3(contactDir, ex)) * 180) / Math.PI;
      const phiG = (Math.atan2(dot3(g.tooth0Dir, ey), dot3(g.tooth0Dir, ex)) * 180) / Math.PI;
      const tangentDir = cross3(n, contactDir);
      const sDir = dot3(tangentDir, rk.pitchDir) >= 0 ? 1 : -1;
      const xProj = dot3(
        [g.center[0] - rk.center[0], g.center[1] - rk.center[1], g.center[2] - rk.center[2]],
        rk.pitchDir,
      );
      const p = Math.PI * rk.module;
      const xMin = -rk.length / 2;
      const deltaUG = (phiG - thetaContact) / (360 / g.teeth);
      const targetPhaseMm = normalizeHalfPitchMm(xProj - xMin + sDir * deltaUG * p, p);
      const phaseResidualRatio = normalizeHalfPitchMm(rk.prim.localPhaseMm - targetPhaseMm, p) / p;
      if (Math.abs(phaseResidualRatio) > 1e-3) {
        warnings.push(
          `Gear-rack mesh phase mismatch between "${g.id}" (teeth=${g.teeth}) and "${rk.id}" (teeth=${rk.teeth}): tooth offset residual is ${(phaseResidualRatio * 100).toFixed(1)}% of a pitch.`,
        );
      }
    }
  }

  return {
    resolvedGears,
    resolvedRacks,
    gearAdj,
    findGearForPartRef: (partRef: string) =>
      resolvedGears.find((g) => g.id === partRef || g.partName === partRef || g.bodyId === partRef),
    findRackForPartRef: (partRef: string) =>
      resolvedRacks.find((r) => r.id === partRef || r.partName === partRef || r.bodyId === partRef),
  };
}

export function buildCompiledGearsList(
  network: SolvedGearRackNetwork,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  docNodes: readonly ModelNode[],
): BarocadGearInstanceSpec[] {
  const { resolvedGears, gearAdj } = network;
  const gearBodyKeys: (string | undefined)[] = resolvedGears.map((g) => {
    const rec = emittedBodies.get(g.bodyId);
    if (!rec || rec.consumed) return undefined;
    return bodyKey({ node: rec.nodeIdx, side: rec.side ?? 'solid' }, docNodes);
  });
  const out: BarocadGearInstanceSpec[] = [];
  for (let i = 0; i < resolvedGears.length; i++) {
    const ownKey = gearBodyKeys[i];
    if (!ownKey) continue;
    const g = resolvedGears[i];
    const meshingWith: BarocadGearMeshingPeerSpec[] = [];
    for (const j of gearAdj[i]) {
      const peerKey = gearBodyKeys[j];
      if (!peerKey) continue;
      const peer = resolvedGears[j];
      const axisSign = dot3(g.axis, peer.axis) >= 0 ? 1 : -1;
      const senseSign = g.internal !== peer.internal ? 1 : -1;
      meshingWith.push({
        id: peer.id,
        bodyKey: peerKey,
        ratio: senseSign * axisSign * (g.teeth / peer.teeth),
      });
    }
    out.push({
      id: g.id,
      partName: g.partName,
      bodyKey: ownKey,
      teeth: g.teeth,
      module: g.module,
      pitchRadius: g.pitchRadius,
      internal: g.internal,
      center: g.center,
      axis: g.axis,
      meshingWith,
    });
  }
  return out;
}
