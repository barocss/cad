// Closed-Loop Subgraph Bridge for Document Mate Solver (`barocss/cad#4845`).
// Routes anchored multi-link closed kinematic loops (4-bar linkages, crank-sliders, parallel grippers,
// 6-bar linkages) from `solveAssembly` to the simultaneous SE(3) Levenberg-Marquardt solver
// (`solveClosedLoopMechanism`), preserving driven link poses when feasible and reporting exact
// residual diagnostics when a loop is geometrically unreachable.
import type { PartInstance } from '../doc/types';
import { eulerOf, rotationMatrix, type Mat3 } from '../engine/placement';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import {
  diagnoseMechanismDof,
  solveClosedLoopMechanism,
  type MechanismBody,
  type MechanismConnectorFrame,
  type MechanismJoint,
  type MechanismSolveResult,
} from './mechanismSolver';
import type { Freedom, Mate, MateFace, Problem } from './mates';

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const CLOSURE_TOL_MM = 1e-8;

function applyMat(R: Mat3, v: Vec3): Vec3 {
  return [
    R[0] * v[0] + R[1] * v[1] + R[2] * v[2],
    R[3] * v[0] + R[4] * v[1] + R[5] * v[2],
    R[6] * v[0] + R[7] * v[1] + R[8] * v[2],
  ];
}

function perpAxis(z: Vec3): Vec3 {
  const uz = unit(z);
  const pref: Vec3 = Math.abs(uz[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return unit(sub(pref, scale(uz, dot(pref, uz))));
}

function cleanNum(v: number): number {
  return Math.abs(v) < 1e-12 ? 0 : Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v;
}

function fmtResidualMm(v: number): string {
  return `${Math.round(v * 100) / 100}`.replace(/^-0$/, '0');
}

function projectPointOntoAxis(axisOrigin: Vec3, axisDir: Vec3, pt: Vec3): Vec3 {
  const u = unit(axisDir);
  const t = dot(sub(pt, axisOrigin), u);
  return add(axisOrigin, scale(u, t));
}

function buildJointsForComponent(
  compMates: readonly Mate[],
  rawMatesById: ReadonlyMap<string, Mate>,
  faces: ReadonlyMap<string, { as: Mate['kind']; a: MateFace; b: MateFace }>,
  poseOf: (partId: string) => { R: Mat3; t: Vec3 },
  planesAligned: (m: Mate) => boolean,
): MechanismJoint[] | null {
  const consumed = new Set<string>();
  const joints: MechanismJoint[] = [];

  for (let i = 0; i < compMates.length; i++) {
    const m = compMates[i]!;
    if (consumed.has(m.id)) continue;

    if (m.kind === 'lock') {
      if (!m.rel) return null;
      const Rrel = rotationMatrix(m.rel.rotation);
      const frameA: MechanismConnectorFrame = {
        origin: [...m.rel.position] as Vec3,
        xAxis: [Rrel[0], Rrel[3], Rrel[6]],
        zAxis: [Rrel[2], Rrel[5], Rrel[8]],
      };
      const frameB: MechanismConnectorFrame = {
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        zAxis: [0, 0, 1],
      };
      joints.push({
        id: m.id,
        kind: 'fastened',
        bodyA: m.a.part,
        bodyB: m.b.part,
        frameA,
        frameB,
      });
      consumed.add(m.id);
      continue;
    }

    const sf = faces.get(m.id);
    if (!sf) return null;
    const raw = rawMatesById.get(m.id) ?? m;

    if (m.kind === 'fastened') {
      if (sf.a.kind !== 'plane' || sf.b.kind !== 'plane') return null;
      const zA = scale(unit(sf.a.normal), m.flip ? -1 : 1);
      const xA = sf.a.x ? unit(sf.a.x) : perpAxis(zA);
      const zB = unit(sf.b.normal);
      const xB = sf.b.x ? unit(sf.b.x) : perpAxis(zB);
      joints.push({
        id: m.id,
        kind: 'fastened',
        bodyA: m.a.part,
        bodyB: m.b.part,
        frameA: { origin: sf.a.point, xAxis: xA, zAxis: zA },
        frameB: { origin: sf.b.point, xAxis: xB, zAxis: zB },
      });
      consumed.add(m.id);
      continue;
    }

    if (m.kind === 'ball' || (m.kind === 'coincident' && sf.a.kind === 'sphere' && sf.b.kind === 'sphere')) {
      joints.push({
        id: m.id,
        kind: 'ball',
        bodyA: m.a.part,
        bodyB: m.b.part,
        frameA: { origin: sf.a.point, xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
        frameB: { origin: sf.b.point, xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      });
      consumed.add(m.id);
      continue;
    }

    if (m.kind === 'distance' && sf.a.kind === 'sphere' && sf.b.kind === 'sphere') {
      joints.push({
        id: m.id,
        kind: 'distance',
        bodyA: m.a.part,
        bodyB: m.b.part,
        frameA: { origin: sf.a.point, xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
        frameB: { origin: sf.b.point, xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
        distanceMm: m.distance ?? 0,
      });
      consumed.add(m.id);
      continue;
    }

    if (m.kind === 'concentric' && sf.a.kind === 'cylinder' && sf.b.kind === 'cylinder') {
      const zA = unit(sf.a.axis);
      const pA = poseOf(m.a.part);
      const pB = poseOf(m.b.part);
      const signB =
        raw.kind === 'cylindrical'
          ? 1
          : raw.flip === true
            ? -1
            : raw.flip === false
              ? 1
              : dot(applyMat(pA.R, sf.a.axis), applyMat(pB.R, sf.b.axis)) < -1e-6
                ? -1
                : 1;

      // Fuse coaxial concentric + planar coincident (offset 0) between the same body pair into a 5-equation revolute joint.
      let pairedCoin: Mate | undefined;
      for (let j = i + 1; j < compMates.length; j++) {
        const cand = compMates[j]!;
        if (consumed.has(cand.id)) continue;
        if (cand.kind !== 'coincident' || (cand.distance !== undefined && cand.distance !== 0)) continue;
        const sameDir = cand.a.part === m.a.part && cand.b.part === m.b.part;
        const revDir = cand.a.part === m.b.part && cand.b.part === m.a.part;
        if (!sameDir && !revDir) continue;
        const csf = faces.get(cand.id);
        if (!csf || csf.a.kind !== 'plane' || csf.b.kind !== 'plane') continue;
        const plA = sameDir ? csf.a : csf.b;
        const plB = sameDir ? csf.b : csf.a;
        const dotA = dot(zA, unit(plA.normal));
        const dotB = dot(unit(sf.b.axis), unit(plB.normal));
        if (Math.abs(dotA) > 0.999 && Math.abs(dotB) > 0.999) {
          pairedCoin = cand;
          const aligned = planesAligned(cand);
          // Enforce planar normal alignment: R_B * plB.normal = (aligned ? +1 : -1) * R_A * plA.normal
          // Since plA.normal = sign(dotA)*zA and plB.normal = sign(dotB)*unit(sf.b.axis),
          // R_B * (revSignB * unit(sf.b.axis)) = R_A * zA where revSignB = (aligned ? +1 : -1) * sign(dotA * dotB).
          const revSignB = (aligned ? 1 : -1) * (dotA * dotB >= 0 ? 1 : -1);
          const zBRev = scale(unit(sf.b.axis), revSignB);
          const origA = projectPointOntoAxis(sf.a.point, zA, plA.point);
          const origB = projectPointOntoAxis(sf.b.point, sf.b.axis, plB.point);
          joints.push({
            id: `${m.id}+${cand.id}`,
            kind: 'revolute',
            bodyA: m.a.part,
            bodyB: m.b.part,
            frameA: { origin: origA, xAxis: perpAxis(zA), zAxis: zA },
            frameB: { origin: origB, xAxis: perpAxis(zBRev), zAxis: zBRev },
          });
          consumed.add(m.id);
          consumed.add(cand.id);
          break;
        }
      }
      if (pairedCoin) continue;

      const zB = scale(unit(sf.b.axis), signB);
      joints.push({
        id: m.id,
        kind: 'cylindrical',
        bodyA: m.a.part,
        bodyB: m.b.part,
        frameA: { origin: sf.a.point, xAxis: perpAxis(zA), zAxis: zA },
        frameB: { origin: sf.b.point, xAxis: perpAxis(zB), zAxis: zB },
      });
      consumed.add(m.id);
      continue;
    }

    if ((m.kind === 'coincident' || m.kind === 'distance') && sf.a.kind === 'plane' && sf.b.kind === 'plane') {
      const zA = unit(sf.a.normal);
      const zB = unit(planesAligned(m) ? sf.b.normal : scale(sf.b.normal, -1));
      const offset = m.kind === 'distance' ? (m.distance ?? 0) : (m.distance ?? 0);
      joints.push({
        id: m.id,
        kind: 'planar',
        bodyA: m.a.part,
        bodyB: m.b.part,
        frameA: { origin: sf.a.point, xAxis: perpAxis(zA), zAxis: zA },
        frameB: { origin: sf.b.point, xAxis: perpAxis(zB), zAxis: zB },
        positionMm: offset,
      });
      consumed.add(m.id);
      continue;
    }

    // Unsupported higher-pair mate in loop (e.g. tangent, gear, screw, path, slot, angle): leave existing solver diagnostics untouched.
    return null;
  }

  return joints;
}

function trySolveWithCollinearEscape(
  bodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
): MechanismSolveResult {
  const baseRes = solveClosedLoopMechanism(bodies, joints, {
    maxIterations: 120,
    tolerance: CLOSURE_TOL_MM,
  });
  if (baseRes.converged) return baseRes;

  let best = baseRes;
  // Escape exact collinear dead-center initial configurations (e.g. horizontal bars placed at rotation [0,0,0])
  const yawOffsets: readonly number[] = [18, -18, 42, -42];
  for (const yaw of yawOffsets) {
    let freeIdx = 0;
    const perturbed: MechanismBody[] = bodies.map(b => {
      if (b.grounded) return b;
      freeIdx++;
      const sign = freeIdx % 2 === 1 ? 1 : -1;
      return {
        ...b,
        rotation: [b.rotation[0], b.rotation[1], b.rotation[2] + sign * yaw * freeIdx * 0.5] as Vec3,
      };
    });
    const res = solveClosedLoopMechanism(perturbed, joints, {
      maxIterations: 120,
      tolerance: CLOSURE_TOL_MM,
    });
    if (res.converged) return res;
    if (res.maxResidual < best.maxResidual) best = res;
  }
  return best;
}

export interface ClosedLoopDocReconcileContext {
  readonly basePartId: string;
  readonly loopReason: string;
  readonly planesAligned: (m: Mate) => boolean;
  readonly instances: readonly PartInstance[];
  readonly allMates: readonly Mate[];
  readonly valid: readonly Mate[];
  readonly faces: ReadonlyMap<string, { as: Mate['kind']; a: MateFace; b: MateFace }>;
  readonly placed: Map<string, { R: Mat3; t: Vec3 }>;
  readonly out: Map<string, PartInstance>;
  readonly problems: Problem[];
  readonly freedom: Record<string, Freedom>;
  readonly hinges: Map<string, Vec3>;
  readonly freeSlides: Map<string, Vec3[]>;
  readonly moved: ReadonlySet<string>;
  readonly before?: readonly PartInstance[];
}

export function reconcileClosedLoopSubgraphs(ctx: ClosedLoopDocReconcileContext): void {
  const {
    basePartId,
    loopReason,
    planesAligned,
    instances,
    allMates,
    valid,
    faces,
    placed,
    out,
    problems,
    freedom,
    hinges,
    freeSlides,
    moved,
    before,
  } = ctx;
  if (problems.length === 0 || valid.length < 3) return;

  const byId = new Map(instances.map(i => [i.id, i]));
  const rawMatesById = new Map(allMates.map(m => [m.id, m]));
  const beforeById = before ? new Map(before.map(i => [i.id, i])) : null;
  const problemMateIds = new Set(problems.map(p => p.mate));

  const isMovableTopBody = (partRef: string): boolean => {
    if (!partRef || partRef === basePartId || partRef.includes('/')) return false;
    const inst = byId.get(partRef);
    if (!inst || inst.grounded) return false;
    return moved.has(partRef);
  };

  // Build connected components over movable top-level rigid bodies linked by valid mates.
  const movableIds = [...moved].filter(id => {
    const inst = byId.get(id);
    return Boolean(inst && !inst.grounded && !(inst.doc.instances && inst.doc.instances.length > 0));
  });
  if (movableIds.length < 2) return;

  const movableSet = new Set(movableIds);
  const adj = new Map<string, Set<string>>();
  for (const id of movableIds) adj.set(id, new Set());
  for (const m of valid) {
    if (m.a.part.includes('/') || m.b.part.includes('/')) continue;
    if (movableSet.has(m.a.part) && movableSet.has(m.b.part)) {
      adj.get(m.a.part)!.add(m.b.part);
      adj.get(m.b.part)!.add(m.a.part);
    }
  }

  const visited = new Set<string>();
  for (const seed of movableIds) {
    if (visited.has(seed)) continue;
    const compMovable: string[] = [];
    const queue = [seed];
    visited.add(seed);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      compMovable.push(cur);
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    if (compMovable.length < 2) continue;

    const compMovableSet = new Set(compMovable);
    const compMates = valid.filter(m => compMovableSet.has(m.a.part) || compMovableSet.has(m.b.part));
    if (!compMates.some(m => problemMateIds.has(m.id))) continue;
    // Skip components containing sub-assembly path references or flexible nested assemblies.
    if (
      compMates.some(m => {
        if (m.a.part.includes('/') || m.b.part.includes('/')) return true;
        const ia = m.a.part === basePartId ? undefined : byId.get(m.a.part);
        const ib = m.b.part === basePartId ? undefined : byId.get(m.b.part);
        return Boolean((ia?.doc.instances?.length ?? 0) > 0 || (ib?.doc.instances?.length ?? 0) > 0);
      })
    ) {
      continue;
    }

    const compFixedSet = new Set<string>();
    for (const m of compMates) {
      if (!isMovableTopBody(m.a.part)) compFixedSet.add(m.a.part);
      if (!isMovableTopBody(m.b.part)) compFixedSet.add(m.b.part);
    }
    // Unanchored floating cycles (0 grounded/fixed anchors) keep existing LOOP_REASON refusal.
    if (compFixedSet.size === 0) continue;

    // Verify a genuine multi-body kinematic cycle exists when fixed anchors are collapsed to '__ground__'
    // and parallel mates between the same unordered body pair are deduplicated.
    const simpleEdges = new Set<string>();
    for (const m of compMates) {
      const u = compMovableSet.has(m.a.part) ? m.a.part : '__ground__';
      const v = compMovableSet.has(m.b.part) ? m.b.part : '__ground__';
      if (u === v) continue;
      const edgeKey = u < v ? `${u}::${v}` : `${v}::${u}`;
      simpleEdges.add(edgeKey);
    }
    const simpleVertexCount = 1 + compMovable.length;
    if (simpleEdges.size < simpleVertexCount) continue;

    const poseOf = (partId: string): { R: Mat3; t: Vec3 } => {
      const p = placed.get(partId);
      if (p) return p;
      if (partId === basePartId) return { R: IDENTITY_MAT3, t: [0, 0, 0] };
      const inst = byId.get(partId);
      return inst ? { R: rotationMatrix(inst.rotation), t: [...inst.position] as Vec3 } : { R: IDENTITY_MAT3, t: [0, 0, 0] };
    };

    const joints = buildJointsForComponent(compMates, rawMatesById, faces, poseOf, planesAligned);
    if (!joints) continue;

    const fixedBodies: MechanismBody[] = [...compFixedSet].map(fid => {
      const p = poseOf(fid);
      return {
        id: fid,
        grounded: true,
        position: [...p.t] as Vec3,
        rotation: eulerOf(p.R),
      };
    });

    const movableBodies: MechanismBody[] = compMovable.map(mid => {
      const p = poseOf(mid);
      return {
        id: mid,
        grounded: false,
        position: [...p.t] as Vec3,
        rotation: eulerOf(p.R),
      };
    });

    // Identify candidate ground-connected driver link (preferring a link explicitly moved/rotated vs `before`,
    // else the first ground-connected movable link whose sequential ground mates had 0 problems and >0 free DOF).
    const groundConnectedClean = compMovable.filter(mid => {
      const groundMates = compMates.filter(
        m => (m.b.part === mid && compFixedSet.has(m.a.part)) || (m.a.part === mid && compFixedSet.has(m.b.part)),
      );
      if (groundMates.length === 0) return false;
      if (groundMates.some(m => problemMateIds.has(m.id))) return false;
      const f = freedom[mid];
      // Must either have sequential free DOF or be directly mated to ground before a directed waiting loop
      return f === undefined || f.turns > 0 || f.slides > 0;
    });

    const userDrivenLink = beforeById
      ? groundConnectedClean.find(mid => {
          const prev = beforeById.get(mid);
          const cur = byId.get(mid);
          if (!prev || !cur) return false;
          const posChanged = len(sub(cur.position, prev.position)) > 1e-6;
          const rotChanged = len(sub(cur.rotation, prev.rotation)) > 1e-6;
          return posChanged || rotChanged;
        })
      : undefined;
    const preferredDriver = userDrivenLink ?? groundConnectedClean[0];

    let solved: MechanismSolveResult | null = null;
    if (preferredDriver && freedom[preferredDriver] !== undefined) {
      const pinnedBodies: MechanismBody[] = [
        ...fixedBodies,
        ...movableBodies.map(b => (b.id === preferredDriver ? { ...b, grounded: true } : b)),
      ];
      const stage1 = trySolveWithCollinearEscape(pinnedBodies, joints);
      if (stage1.converged) {
        solved = stage1;
      }
    }

    const allBodiesUnpinned: MechanismBody[] = [...fixedBodies, ...movableBodies];
    const stage2 = solved ?? trySolveWithCollinearEscape(allBodiesUnpinned, joints);
    if (!stage2.converged) {
      // Enhance any loop or sequential conflict messages in this anchored closed-loop component with exact residual (mm).
      const compMateIdSet = new Set(compMates.map(m => m.id));
      const diagSuffix = `closed-loop mechanism cannot close (residual ${fmtResidualMm(stage2.maxResidual)} mm — check link lengths or dead-center limits).`;
      for (let pi = 0; pi < problems.length; pi++) {
        const prob = problems[pi]!;
        if (!compMateIdSet.has(prob.mate)) continue;
        if (prob.reason.startsWith(loopReason)) {
          problems[pi] = {
            mate: prob.mate,
            reason: `${loopReason}: ${diagSuffix}`,
          };
        } else if (!prob.reason.includes('closed-loop mechanism cannot close')) {
          problems[pi] = {
            mate: prob.mate,
            reason: `${prob.reason} (${diagSuffix})`,
          };
        }
      }
      continue;
    }

    // Converged! Clear sequential/loop problems for every mate in this closed-loop component and commit poses + mobility.
    const compMateIdSet = new Set(compMates.map(m => m.id));
    for (let pi = problems.length - 1; pi >= 0; pi--) {
      if (compMateIdSet.has(problems[pi]!.mate)) {
        problems.splice(pi, 1);
      }
    }

    const poseById = new Map(stage2.poses.map(p => [p.id, p]));
    const convergedBodiesForDiag: MechanismBody[] = allBodiesUnpinned.map(b => {
      const sp = poseById.get(b.id);
      return sp ? { ...b, position: [...sp.position] as Vec3, rotation: [...sp.rotation] as Vec3 } : b;
    });
    const diag = diagnoseMechanismDof(convergedBodiesForDiag, joints);
    const loopMobility = Math.max(0, diag.actualDof);

    for (const mid of compMovable) {
      const sp = poseById.get(mid);
      if (!sp) continue;
      const origInst = out.get(mid) ?? byId.get(mid)!;
      placed.set(mid, { R: sp.matrix, t: sp.position });
      out.set(mid, {
        ...origInst,
        position: sp.position.map(cleanNum) as Vec3,
        rotation: sp.rotation.map(cleanNum) as Vec3,
      });

      // Classify per-link DOF representation (rotary vs sliding) from its incident joints & overall loop mobility.
      const incidentJoints = joints.filter(j => j.bodyA === mid || j.bodyB === mid);
      const hasPlanar = incidentJoints.some(j => j.kind === 'planar');
      const hasRevolute = incidentJoints.some(j => j.kind === 'revolute');
      const cylAxes = incidentJoints
        .filter(j => j.kind === 'cylindrical')
        .map(j => {
          const frame = j.bodyA === mid ? j.frameA : j.frameB;
          return unit(applyMat(sp.matrix, frame.zAxis));
        });
      const hasOrthogonalCyls =
        cylAxes.length >= 2 && cylAxes.some(a1 => cylAxes.some(a2 => Math.abs(dot(a1, a2)) < 0.95));

      if (loopMobility === 0) {
        freedom[mid] = { turns: 0, slides: 0 };
        hinges.delete(mid);
        freeSlides.set(mid, []);
      } else if (hasOrthogonalCyls && !hasRevolute) {
        // E.g. slider-crank piston (wrist pin along Z + bore along X -> pure 1-DOF linear translation along bore axis!)
        freedom[mid] = { turns: 0, slides: 1 };
        hinges.delete(mid);
        freeSlides.set(mid, [cylAxes[cylAxes.length - 1]!]);
      } else if (hasRevolute || cylAxes.length > 0 || hasPlanar) {
        const rotAxis = hasRevolute
          ? (() => {
              const rj = incidentJoints.find(j => j.kind === 'revolute')!;
              const frame = rj.bodyA === mid ? rj.frameA : rj.frameB;
              return unit(applyMat(sp.matrix, frame.zAxis));
            })()
          : cylAxes[0];
        freedom[mid] = { turns: Math.min(3, loopMobility), slides: 0 };
        if (rotAxis && loopMobility === 1) hinges.set(mid, rotAxis);
        else hinges.delete(mid);
        freeSlides.set(mid, []);
      } else {
        freedom[mid] = { turns: 0, slides: Math.min(3, loopMobility) };
        hinges.delete(mid);
        freeSlides.set(mid, []);
      }
    }
  }
}
