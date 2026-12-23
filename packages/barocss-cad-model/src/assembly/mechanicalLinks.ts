import type { Mate, MateKind } from '../doc/domainTypes';
import type { PartInstance } from '../doc/types';
// Matches engine/occurrences#hostOf without pulling occurrences.ts into a circular runtime SCC with mates.ts.
const hostOf = (part: string): string => {
  const slash = part.indexOf('/');
  return slash < 0 ? part : part.slice(0, slash);
};
import { axisAngle, clean, DEG, matMul, rotationMatrix, type Mat3 } from '../engine/placement';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import type { FaceTable, Freedom, MateFace, Problem } from './mates';

export const BASE_ID = 'base';
const DIR_TOL = 1e-9;
const POS_TOL = 1e-6;
const LINK_TOL = 1e-4;
const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const LOOP_PREFIX = 'It closes a loop';

const apply = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

const fmtNum = (v: number) => String(Math.round(v * 1000) / 1000);
export const wrapRad = (rad: number) => Math.atan2(Math.sin(rad), Math.cos(rad));
export const wrapDeg = (deg: number) => wrapRad(deg * DEG) / DEG;

function acrossDir(z: Vec3): Vec3 {
  const p: Vec3 = Math.abs(z[0]) < 1 - 1e-12 ? [1, 0, 0] : [0, 1, 0];
  return unit(sub(p, scale(z, dot(p, z))));
}

function perpendiculars(a: Vec3): [Vec3, Vec3] {
  const pref: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unit(sub(pref, scale(a, dot(pref, a))));
  return [e1, cross(a, e1)];
}

function turnOnto(from: Vec3, to: Vec3): Mat3 {
  const c = dot(from, to);
  if (c > 1 - 1e-15) return IDENTITY;
  if (c < -1 + 1e-12) {
    const pref: Vec3 = Math.abs(from[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    return axisAngle(unit(sub(pref, scale(from, dot(pref, from)))), Math.PI);
  }
  const k = cross(from, to), s = len(k);
  return axisAngle(scale(k, 1 / s), Math.atan2(s, c));
}

export function isLinkMateKind(kind: MateKind): boolean {
  return kind === 'gear' || kind === 'rack-pinion';
}

export function isCouplingMateKind(kind: MateKind): boolean {
  return kind === 'gear' || kind === 'rack-pinion' || kind === 'screw';
}

export function isRackFace(f: MateFace): boolean {
  return f.kind === 'line' || f.kind === 'cylinder' || f.kind === 'cone' || f.kind === 'plane' || f.kind === 'slot';
}

export function gearRatioOf(m: Mate): number {
  return m.ratio !== undefined ? m.ratio : m.teethA! / m.teethB!;
}

export function screwLeadMmPerRad(m: Mate): number {
  const sign = m.hand === 'left' ? -1 : 1;
  return (sign * (m.pitchMmPerRev ?? 1)) / (2 * Math.PI);
}

export function localFaceFrame(f: MateFace): { point: Vec3; axis: Vec3; x: Vec3 } {
  const point = f.kind === 'plane' ? (f.centre ?? f.point) : f.point;
  const rawAxis = f.kind === 'plane' ? f.normal : (f as { axis: Vec3 }).axis;
  const axis = unit(rawAxis);
  const x = f.kind === 'plane' && f.x ? unit(f.x) : acrossDir(axis);
  return { point, axis, x };
}

function measureWorldAngleRad(R: Mat3, localAxis: Vec3, localX: Vec3): { worldAxis: Vec3; angleRad: number } {
  const worldAxis = unit(apply(R, localAxis));
  const [e1, e2] = perpendiculars(worldAxis);
  const xW = apply(R, localX);
  const perp = sub(xW, scale(worldAxis, dot(xW, worldAxis)));
  const xProj = len(perp) > 1e-12 ? unit(perp) : e1;
  return { worldAxis, angleRad: Math.atan2(dot(xProj, e2), dot(xProj, e1)) };
}

function measureWorldLinearMm(R: Mat3, t: Vec3, localPoint: Vec3, localAxis: Vec3): { worldAxis: Vec3; posMm: number } {
  const worldAxis = unit(apply(R, localAxis));
  const worldPt = add(apply(R, localPoint), t);
  return { worldAxis, posMm: dot(worldAxis, worldPt) };
}

function projectOntoPerp(R: Mat3, xLocal: Vec3, uWorld: Vec3): Vec3 {
  const v = apply(R, xLocal);
  const p = sub(v, scale(uWorld, dot(v, uWorld)));
  return len(p) > 1e-12 ? unit(p) : perpendiculars(uWorld)[0];
}

function relTwistRad(uWorld: Vec3, wA: Vec3, wB: Vec3): number {
  return Math.atan2(dot(uWorld, cross(wA, wB)), dot(wA, wB));
}

function placementOf(byId: ReadonlyMap<string, PartInstance>, partRef: string): { R: Mat3; t: Vec3 } {
  if (partRef === BASE_ID) return { R: IDENTITY, t: [0, 0, 0] };
  const inst = byId.get(hostOf(partRef));
  if (!inst) return { R: IDENTITY, t: [0, 0, 0] };
  return { R: rotationMatrix(inst.rotation), t: [...inst.position] as Vec3 };
}

/** Orthonormal basis of linear translation directions still free after rigid constraints and optional travel tangent. */
export function computeFreeSlideBasis(held: readonly Vec3[], freeTangent?: Vec3): Vec3[] {
  const basis: Vec3[] = [];
  for (const e of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) {
    let v = e;
    for (const q of held) v = sub(v, scale(q, dot(v, q)));
    for (const q of basis) v = sub(v, scale(q, dot(v, q)));
    if (len(v) > 1e-6) basis.push(unit(v));
  }
  if (freeTangent) {
    let v = freeTangent;
    for (const q of basis) v = sub(v, scale(q, dot(v, q)));
    if (len(v) > 1e-6) basis.push(unit(v));
  }
  return basis;
}

function inSubspace(dir: Vec3, basis: readonly Vec3[]): boolean {
  if (!basis.length) return false;
  let rem = dir;
  for (const q of basis) rem = sub(rem, scale(q, dot(rem, q)));
  return len(rem) <= LINK_TOL;
}

export interface ScrewTermSolveInput {
  mate: Mate;
  fixedWorld: { point: Vec3; axis: Vec3 };
  movingLocal: { point: Vec3; axis: Vec3 };
  fixedLocal: { point: Vec3; axis: Vec3; x: Vec3 };
  R: Mat3;
  instPosition: Vec3;
  frameLocked: boolean;
  /** True when part A is a rotatable shaft free to turn about `fixedWorld.axis` (e.g. anti-rotation ball-screw nut on rotatable leadscrew). */
  canTurnRefA?: boolean;
  refA: { R: Mat3; t: Vec3 };
  wasInst?: PartInstance;
  refAWas?: { R: Mat3; t: Vec3 };
  unwrappedLinkDeltaRad?: number;
  unwrappedLinkIsIncremental?: boolean;
  labelFn: (m: Mate) => string;
  partName: string;
}

export interface ScrewTermSolveResult {
  R: Mat3;
  targetAxialMm: number;
  /** Wrapped incremental rotation (rad) to apply to part A around `uWorld` through `fixedWorld.point` when `b` is rotationally locked. */
  refATurnRad?: number;
  /** Unwrapped driven rotation (rad) of part A from screw home around `uWorld` (when `b` is rotationally locked and `a` turns). */
  refAUnwrappedFromHomeRad?: number;
  /** Unwrapped driven rotation (rad) of part B from screw home around `uWorld` (when `b` turns). */
  movingUnwrappedFromHomeRad?: number;
  problem?: Problem;
}

/** Resolve angular sync (when driven or axial-dragged) and target axial displacement along `uWorld` for a Screw mate. */
export function resolveScrewTerm(input: ScrewTermSolveInput): ScrewTermSolveResult {
  const {
    mate,
    fixedWorld,
    movingLocal,
    fixedLocal,
    instPosition,
    frameLocked,
    canTurnRefA = false,
    refA,
    wasInst,
    refAWas,
    unwrappedLinkDeltaRad,
    unwrappedLinkIsIncremental = false,
    labelFn,
    partName,
  } = input;
  let R = input.R;
  const uWorld = unit(fixedWorld.axis);
  const wA = projectOntoPerp(refA.R, fixedLocal.x, uWorld);
  const xLocalB = acrossDir(movingLocal.axis);
  const wB = projectOntoPerp(R, xLocalB, uWorld);
  const psiNow = relTwistRad(uWorld, wA, wB);
  const zNow = dot(uWorld, sub(add(apply(R, movingLocal.point), instPosition), fixedWorld.point));
  const lead = screwLeadMmPerRad(mate);

  // Baseline axial/twist coordinates from `wasInst` & `refAWas` when aligned, else current aligned placement.
  let baselinePsiRad = psiNow;
  let baselineZMm = zNow;
  let hasAlignedBaseline = false;
  if (wasInst && refAWas) {
    const RwB = rotationMatrix(wasInst.rotation);
    const uWas = unit(apply(refAWas.R, fixedLocal.axis));
    if (len(cross(apply(RwB, movingLocal.axis), uWas)) < 1e-3) {
      const wAWas = projectOntoPerp(refAWas.R, fixedLocal.x, uWas);
      const wBWas = projectOntoPerp(RwB, xLocalB, uWas);
      baselinePsiRad = relTwistRad(uWas, wAWas, wBWas);
      const fWasPt = add(apply(refAWas.R, fixedLocal.point), refAWas.t);
      baselineZMm = dot(uWas, sub(add(apply(RwB, movingLocal.point), wasInst.position), fWasPt));
      hasAlignedBaseline = true;
    }
  }

  const homeA_rad = mate.home !== undefined ? mate.home.a * DEG : 0;
  const homeB_mm = mate.home !== undefined ? mate.home.b : 0;

  if (mate.driveAngle !== undefined || mate.driveDistance !== undefined) {
    const deltaRad = mate.driveAngle !== undefined ? mate.driveAngle * DEG : mate.driveDistance! / lead;
    const targetZ = mate.driveDistance !== undefined ? homeB_mm + mate.driveDistance : homeB_mm + lead * deltaRad;
    const targetRelRad = homeA_rad + deltaRad;
    if (unwrappedLinkDeltaRad !== undefined && !unwrappedLinkIsIncremental) {
      const linkDiff = Math.abs(deltaRad - unwrappedLinkDeltaRad);
      if (linkDiff > 1e-4) {
        return {
          R,
          targetAxialMm: targetZ,
          problem: { mate: mate.id, reason: `Conflicts with coupled link: ${labelFn(mate)} driven motion disagrees with the gear/rack-pinion chain.` },
        };
      }
    }
    const err = wrapRad(targetRelRad - psiNow);
    if (frameLocked) {
      if (canTurnRefA) {
        return {
          R,
          targetAxialMm: targetZ,
          refATurnRad: Math.abs(err) > 1e-9 ? -err : 0,
          refAUnwrappedFromHomeRad: -deltaRad,
        };
      }
      if (Math.abs(err) > 1e-6) {
        return {
          R,
          targetAxialMm: targetZ,
          problem: { mate: mate.id, reason: `Conflicts with other mates: ${labelFn(mate)} requires turning ${partName} by ${fmtNum(err / DEG)}°, which is locked.` },
        };
      }
      return { R, targetAxialMm: targetZ };
    }
    if (Math.abs(err) > 1e-9) {
      R = matMul(axisAngle(uWorld, err), R);
    }
    return {
      R,
      targetAxialMm: targetZ,
      movingUnwrappedFromHomeRad: deltaRad,
    };
  }

  if (unwrappedLinkDeltaRad !== undefined) {
    const effectiveHomeB = !unwrappedLinkIsIncremental && mate.home !== undefined ? homeB_mm : baselineZMm;
    return { R, targetAxialMm: effectiveHomeB + lead * unwrappedLinkDeltaRad };
  }

  if (hasAlignedBaseline) {
    const dPsi = wrapRad(psiNow - baselinePsiRad);
    const dZ = zNow - baselineZMm;
    if (Math.abs(dPsi) > 1e-11 && Math.abs(dZ) <= 1e-11) {
      return { R, targetAxialMm: baselineZMm + lead * dPsi };
    }
    if (Math.abs(dZ) > 1e-11 && Math.abs(dPsi) <= 1e-11) {
      const rotRad = dZ / lead;
      if (frameLocked) {
        if (canTurnRefA) {
          return {
            R,
            targetAxialMm: zNow,
            refATurnRad: wrapRad(-rotRad),
            refAUnwrappedFromHomeRad: -rotRad,
          };
        }
        return {
          R,
          targetAxialMm: zNow,
          problem: { mate: mate.id, reason: `Conflicts with other mates: moving ${partName} axially requires rotating ${fmtNum(rotRad / DEG)}°, which is locked.` },
        };
      }
      R = matMul(axisAngle(uWorld, rotRad), R);
      return { R, targetAxialMm: zNow, movingUnwrappedFromHomeRad: rotRad };
    }
    if (Math.abs(dZ) > 1e-11 && Math.abs(dZ - lead * dPsi) > POS_TOL) {
      return {
        R,
        targetAxialMm: zNow,
        problem: { mate: mate.id, reason: `Axial displacement (${fmtNum(dZ)} mm) and rotation (${fmtNum(dPsi / DEG)}°) violate screw pitch (${fmtNum(mate.pitchMmPerRev!)} mm/rev).` },
      };
    }
  }
  return { R, targetAxialMm: zNow };
}

export interface DrivenRotRecord {
  canonAxis: Vec3;
  unwrappedFromHomeRad: number;
  /** True when `unwrappedFromHomeRad` is an incremental delta from `before` rather than absolute from `mate.home`. */
  incrementalFromBefore?: boolean;
}

export interface LinkSolveResult {
  problems: Problem[];
  updatedParts: Set<string>;
  drivenRotByPart: Map<string, DrivenRotRecord>;
  allCompPartIds: Set<string>;
}

interface LinkNode {
  key: string;
  partId: string;
  mode: 'rot' | 'lin';
  canonAxis: Vec3;
}

interface LinkEdge {
  mate: Mate;
  hostA: string;
  hostB: string;
  keyA: string;
  keyB: string;
  locA: { point: Vec3; axis: Vec3; x: Vec3 };
  locB: { point: Vec3; axis: Vec3; x: Vec3 };
  axisA: Vec3;
  axisB: Vec3;
  signA: number;
  signB: number;
  rawGain: number;
  kAB: number;
}

function sideUnitRadOrMm(mate: Mate, side: 'a' | 'b'): number {
  return side === 'a' || mate.kind === 'gear' ? DEG : 1;
}

function measureEdgeSide(edge: LinkEdge, side: 'a' | 'b', R: Mat3, t: Vec3): number {
  const loc = side === 'a' ? edge.locA : edge.locB;
  if (side === 'a' || edge.mate.kind === 'gear') {
    return measureWorldAngleRad(R, loc.axis, loc.x).angleRad;
  }
  return measureWorldLinearMm(R, t, loc.point, loc.axis).posMm;
}

function edgeGain(edge: LinkEdge, fromSide: 'a' | 'b'): number {
  return fromSide === 'a' ? edge.rawGain : 1 / edge.rawGain;
}

function edgeAxis(edge: LinkEdge, side: 'a' | 'b'): Vec3 {
  return side === 'a' ? edge.axisA : edge.axisB;
}

function edgeLocal(edge: LinkEdge, side: 'a' | 'b') {
  return side === 'a' ? edge.locA : edge.locB;
}

/** Solve connected components of Gear and Rack-and-Pinion mates after rigid mates establish baseline frames. */
export function solveLinkCouplings(params: {
  linkMates: readonly Mate[];
  allMates: readonly Mate[];
  placed: Map<string, { R: Mat3; t: Vec3 }>;
  moved: Set<string>;
  freedom: Record<string, Freedom>;
  hinges: Map<string, Vec3>;
  freeSlides: Map<string, Vec3[]>;
  facesOfFn: (mate: Mate) => { a: MateFace; b: MateFace };
  before?: readonly PartInstance[];
  /** Unwrapped rotational states driven externally by active `screw` mates in Pass 1. */
  externalDrivenRotByPart?: ReadonlyMap<string, DrivenRotRecord>;
  nameFn: (part: string) => string;
  labelFn: (m: Mate) => string;
}): LinkSolveResult {
  const {
    linkMates,
    placed,
    moved,
    freedom,
    hinges,
    freeSlides,
    facesOfFn,
    before,
    externalDrivenRotByPart,
    nameFn,
    labelFn,
  } = params;
  const problems: Problem[] = [];
  const updatedParts = new Set<string>();
  const drivenRotByPart = new Map<string, DrivenRotRecord>();
  const allCompPartIds = new Set<string>();

  if (!linkMates.length) return { problems, updatedParts, drivenRotByPart, allCompPartIds };

  const nodes = new Map<string, LinkNode>();
  const edges: LinkEdge[] = [];

  for (const m of linkMates) {
    const sf = facesOfFn(m);
    const locA = localFaceFrame(sf.a);
    const locB = localFaceFrame(sf.b);
    const hostA = hostOf(m.a.part);
    const hostB = hostOf(m.b.part);
    const pA = placed.get(hostA)!;
    const pB = placed.get(hostB)!;
    const axisA = unit(apply(pA.R, locA.axis));
    const axisB = unit(apply(pB.R, locB.axis));

    if (moved.has(hostA)) {
      const turnsA = freedom[hostA]?.turns ?? 0;
      if (turnsA === 0) {
        problems.push({ mate: m.id, reason: `${nameFn(hostA)} has 0 rotational degrees of freedom, so ${labelFn(m)} cannot drive it.` });
        continue;
      }
      const hA = hinges.get(hostA);
      if (turnsA === 1 && hA && len(cross(axisA, hA)) > LINK_TOL) {
        problems.push({ mate: m.id, reason: `${nameFn(hostA)} only turns around its hinge axis, not the axis selected in ${labelFn(m)}.` });
        continue;
      }
    }

    if (m.kind === 'gear') {
      if (moved.has(hostB)) {
        const turnsB = freedom[hostB]?.turns ?? 0;
        if (turnsB === 0) {
          problems.push({ mate: m.id, reason: `${nameFn(hostB)} has 0 rotational degrees of freedom, so ${labelFn(m)} cannot turn it.` });
          continue;
        }
        const hB = hinges.get(hostB);
        if (turnsB === 1 && hB && len(cross(axisB, hB)) > LINK_TOL) {
          problems.push({ mate: m.id, reason: `${nameFn(hostB)} only turns around its hinge axis, not the axis selected in ${labelFn(m)}.` });
          continue;
        }
      }
    } else {
      if (moved.has(hostB)) {
        const subsB = freeSlides.get(hostB) ?? [];
        if (!inSubspace(axisB, subsB)) {
          problems.push({ mate: m.id, reason: `${nameFn(hostB)} cannot slide along the rack direction required by ${labelFn(m)}.` });
          continue;
        }
      }
    }

    const keyA = `${hostA}:rot`;
    const keyB = `${hostB}:${m.kind === 'gear' ? 'rot' : 'lin'}`;
    const existingA = nodes.get(keyA);
    if (existingA && len(cross(existingA.canonAxis, axisA)) > LINK_TOL) {
      problems.push({ mate: m.id, reason: `${nameFn(hostA)} is already coupled around a different rotation axis.` });
      continue;
    }
    const existingB = nodes.get(keyB);
    if (existingB && len(cross(existingB.canonAxis, axisB)) > LINK_TOL) {
      problems.push({ mate: m.id, reason: `${nameFn(hostB)} is already coupled along a different ${m.kind === 'gear' ? 'rotation' : 'slide'} axis.` });
      continue;
    }

    if (!existingA) nodes.set(keyA, { key: keyA, partId: hostA, mode: 'rot', canonAxis: axisA });
    if (!existingB) nodes.set(keyB, { key: keyB, partId: hostB, mode: m.kind === 'gear' ? 'rot' : 'lin', canonAxis: axisB });

    const canonA = nodes.get(keyA)!.canonAxis;
    const canonB = nodes.get(keyB)!.canonAxis;
    const signA = dot(axisA, canonA) >= 0 ? 1 : -1;
    const signB = dot(axisB, canonB) >= 0 ? 1 : -1;
    const rawGain = m.kind === 'gear'
      ? (m.reverse ? 1 : -1) * gearRatioOf(m)
      : (m.reverse ? -1 : 1) * m.pitchRadius!;
    const kAB = signA * signB * rawGain;

    edges.push({ mate: m, hostA, hostB, keyA, keyB, locA, locB, axisA, axisB, signA, signB, rawGain, kAB });
  }

  // Group into connected components.
  const visitedNodes = new Set<string>();
  const adj = new Map<string, LinkEdge[]>();
  for (const key of nodes.keys()) adj.set(key, []);
  for (const e of edges) {
    adj.get(e.keyA)!.push(e);
    adj.get(e.keyB)!.push(e);
  }

  const beforeMap = before ? new Map(before.map(i => [i.id, i])) : null;

  for (const startKey of nodes.keys()) {
    if (visitedNodes.has(startKey)) continue;
    const compNodeKeys: string[] = [];
    const compEdgesSet = new Set<LinkEdge>();
    const queue = [startKey];
    visitedNodes.add(startKey);
    while (queue.length) {
      const u = queue.shift()!;
      compNodeKeys.push(u);
      for (const e of adj.get(u)!) {
        compEdgesSet.add(e);
        const v = e.keyA === u ? e.keyB : e.keyA;
        if (!visitedNodes.has(v)) {
          visitedNodes.add(v);
          queue.push(v);
        }
      }
    }
    const compEdges = edges.filter(e => compEdgesSet.has(e));
    if (!compEdges.length) continue;

    // 1. Spanning forest & authored-order loop ratio compatibility check.
    const ufParent = new Map<string, string>(compNodeKeys.map(k => [k, k]));
    const ufGain = new Map<string, number>(compNodeKeys.map(k => [k, 1]));
    const find = (x: string): { root: string; gain: number } => {
      let cur = x, g = 1;
      while (ufParent.get(cur) !== cur) {
        g *= ufGain.get(cur)!;
        cur = ufParent.get(cur)!;
      }
      return { root: cur, gain: g };
    };
    const scaleFromRoot = new Map<string, number>();
    const rejectedCycleIds = new Set<string>();
    for (const e of compEdges) {
      const ra = find(e.keyA), rb = find(e.keyB);
      if (ra.root !== rb.root) {
        ufParent.set(rb.root, ra.root);
        ufGain.set(rb.root, (ra.gain * e.kAB) / rb.gain);
      } else {
        const expected = ra.gain * e.kAB;
        const actual = rb.gain;
        if (Math.abs(actual - expected) > 1e-5 * Math.max(1, Math.abs(actual))) {
          problems.push({ mate: e.mate.id, reason: `${LOOP_PREFIX}: ${labelFn(e.mate)} closes an incompatible gear/rack-pinion loop that locks motion.` });
          rejectedCycleIds.add(e.mate.id);
        }
      }
    }
    const baseRoot = find(compNodeKeys[0]).root;
    for (const nk of compNodeKeys) {
      const f = find(nk);
      scaleFromRoot.set(nk, f.root === baseRoot ? f.gain : 1);
    }

    const activeEdges = compEdges.filter(e => !rejectedCycleIds.has(e.mate.id));
    if (!activeEdges.length) continue;

    for (const nk of compNodeKeys) allCompPartIds.add(nodes.get(nk)!.partId);

    const drivenEdges = activeEdges.filter(e => e.mate.driveAngle !== undefined || e.mate.driveDistance !== undefined);
    const externalRotSeeds = compNodeKeys.filter(nk => {
      const nd = nodes.get(nk)!;
      if (nd.mode !== 'rot') return false;
      const rec = externalDrivenRotByPart?.get(nd.partId);
      return !!(rec && !rec.incrementalFromBefore && len(cross(rec.canonAxis, nd.canonAxis)) <= LINK_TOL);
    });

    if (drivenEdges.length > 0 || externalRotSeeds.length > 0) {
      interface NodeSolvedState {
        edge: LinkEdge;
        side: 'a' | 'b';
        val: number;
      }
      let seedNodeKey: string;
      let seedEdge: LinkEdge;
      let seedSide: 'a' | 'b';
      let seedVal: number;

      if (drivenEdges.length > 0) {
        seedEdge = drivenEdges[0];
        seedSide = seedEdge.mate.driveAngle !== undefined ? 'a' : 'b';
        seedNodeKey = seedSide === 'a' ? seedEdge.keyA : seedEdge.keyB;
        const seedUnit = sideUnitRadOrMm(seedEdge.mate, seedSide);
        const seedHome = (seedEdge.mate.home?.[seedSide] ?? 0) * seedUnit;
        const seedSpec = seedEdge.mate.driveAngle !== undefined ? seedEdge.mate.driveAngle * DEG : seedEdge.mate.driveDistance!;
        seedVal = seedHome + seedSpec;
      } else {
        seedNodeKey = externalRotSeeds[0];
        const seedNode = nodes.get(seedNodeKey)!;
        const extRec = externalDrivenRotByPart!.get(seedNode.partId)!;
        seedEdge = activeEdges.find(e => e.keyA === seedNodeKey || e.keyB === seedNodeKey)!;
        seedSide = seedEdge.keyA === seedNodeKey ? 'a' : 'b';
        const pSeed = placed.get(seedNode.partId)!;
        const curAngle = measureEdgeSide(seedEdge, seedSide, pSeed.R, pSeed.t);
        const homeOnEdge = (seedEdge.mate.home?.[seedSide] ?? 0) * sideUnitRadOrMm(seedEdge.mate, seedSide);
        const signAxis = dot(edgeAxis(seedEdge, seedSide), extRec.canonAxis) >= 0 ? 1 : -1;
        const deltaOnEdge = signAxis * extRec.unwrappedFromHomeRad;
        seedVal = homeOnEdge + deltaOnEdge + wrapRad(curAngle - (homeOnEdge + deltaOnEdge));
      }

      const solvedState = new Map<string, NodeSolvedState>([[seedNodeKey, { edge: seedEdge, side: seedSide, val: seedVal }]]);
      const bfsQueue = [seedNodeKey];

      while (bfsQueue.length) {
        const uKey = bfsQueue.shift()!;
        const uState = solvedState.get(uKey)!;
        const uNode = nodes.get(uKey)!;
        const uPlaced = placed.get(uNode.partId)!;

        for (const e of activeEdges) {
          if (e.keyA !== uKey && e.keyB !== uKey) continue;
          const sFrom: 'a' | 'b' = e.keyA === uKey ? 'a' : 'b';
          const sTo: 'a' | 'b' = sFrom === 'a' ? 'b' : 'a';
          const vKey = sTo === 'a' ? e.keyA : e.keyB;

          const curFromPrev = measureEdgeSide(uState.edge, uState.side, uPlaced.R, uPlaced.t);
          const curFromNext = measureEdgeSide(e, sFrom, uPlaced.R, uPlaced.t);
          const signRel = dot(edgeAxis(e, sFrom), edgeAxis(uState.edge, uState.side)) >= 0 ? 1 : -1;
          const rawPhase = curFromNext - signRel * curFromPrev;
          const phase = uNode.mode === 'rot' ? wrapRad(rawPhase) : rawPhase;
          const uValInE = signRel * uState.val + phase;

          const homeFrom = (e.mate.home?.[sFrom] ?? 0) * sideUnitRadOrMm(e.mate, sFrom);
          const homeTo = (e.mate.home?.[sTo] ?? 0) * sideUnitRadOrMm(e.mate, sTo);
          const valTo = homeTo + edgeGain(e, sFrom) * (uValInE - homeFrom);

          if (!solvedState.has(vKey)) {
            solvedState.set(vKey, { edge: e, side: sTo, val: valTo });
            bfsQueue.push(vKey);
          }
        }
      }

      // Check additional driven gear/rack-pinion mates in same component for disagreement.
      if (drivenEdges.length > 1) {
        const d0 = drivenEdges[0];
        for (const dOther of drivenEdges.slice(1)) {
          const oSide: 'a' | 'b' = dOther.mate.driveAngle !== undefined ? 'a' : 'b';
          const oKey = oSide === 'a' ? dOther.keyA : dOther.keyB;
          const uState = solvedState.get(oKey);
          if (!uState) continue;
          const uNode = nodes.get(oKey)!;
          const uPlaced = placed.get(uNode.partId)!;
          const curPrev = measureEdgeSide(uState.edge, uState.side, uPlaced.R, uPlaced.t);
          const curOther = measureEdgeSide(dOther, oSide, uPlaced.R, uPlaced.t);
          const signRel = dot(edgeAxis(dOther, oSide), edgeAxis(uState.edge, uState.side)) >= 0 ? 1 : -1;
          const rawPhase = curOther - signRel * curPrev;
          const phase = uNode.mode === 'rot' ? wrapRad(rawPhase) : rawPhase;
          const predicted = signRel * uState.val + phase;
          const oUnit = sideUnitRadOrMm(dOther.mate, oSide);
          const oHome = (dOther.mate.home?.[oSide] ?? 0) * oUnit;
          const oSpec = dOther.mate.driveAngle !== undefined ? dOther.mate.driveAngle * DEG : dOther.mate.driveDistance!;
          const expected = oHome + oSpec;
          if (Math.abs(predicted - expected) > 1e-4) {
            const gotInUnit = (predicted - oHome) / oUnit;
            const wantInUnit = oSpec / oUnit;
            problems.push({
              mate: dOther.mate.id,
              reason: `Conflicts with ${labelFn(d0.mate)}: driven value (${fmtNum(wantInUnit)}) disagrees with ${fmtNum(gotInUnit)} from the coupled chain.`,
            });
          }
        }
      } else if (drivenEdges.length === 0 && externalRotSeeds.length > 1) {
        for (const otherSeedKey of externalRotSeeds.slice(1)) {
          const uState = solvedState.get(otherSeedKey);
          if (!uState) continue;
          const uNode = nodes.get(otherSeedKey)!;
          const extRec = externalDrivenRotByPart!.get(uNode.partId)!;
          const uPlaced = placed.get(uNode.partId)!;
          const curAngle = measureEdgeSide(uState.edge, uState.side, uPlaced.R, uPlaced.t);
          const homeOnEdge = (uState.edge.mate.home?.[uState.side] ?? 0) * sideUnitRadOrMm(uState.edge.mate, uState.side);
          const signAxis = dot(edgeAxis(uState.edge, uState.side), extRec.canonAxis) >= 0 ? 1 : -1;
          const deltaOnEdge = signAxis * extRec.unwrappedFromHomeRad;
          const expected = homeOnEdge + deltaOnEdge + wrapRad(curAngle - (homeOnEdge + deltaOnEdge));
          if (Math.abs(uState.val - expected) > 1e-4) {
            problems.push({
              mate: uState.edge.mate.id,
              reason: `Conflicts with coupled link: ${labelFn(uState.edge.mate)} connects two driven screws at incompatible ratios.`,
            });
          }
        }
      }

      // Apply exact solved transforms to nodes.
      for (const uKey of compNodeKeys) {
        const uNode = nodes.get(uKey)!;
        const st = solvedState.get(uKey);
        if (!st) continue;
        const pU = placed.get(uNode.partId)!;
        const curVal = measureEdgeSide(st.edge, st.side, pU.R, pU.t);
        const homeU = (st.edge.mate.home?.[st.side] ?? 0) * sideUnitRadOrMm(st.edge.mate, st.side);
        const axisW = edgeAxis(st.edge, st.side);
        const loc = edgeLocal(st.edge, st.side);

        if (uNode.mode === 'rot') {
          const turnRad = wrapRad(st.val - curVal);
          const unwrappedFromHomeRad = (st.val - homeU) * dot(axisW, uNode.canonAxis);
          drivenRotByPart.set(uNode.partId, { canonAxis: uNode.canonAxis, unwrappedFromHomeRad });
          if (Math.abs(turnRad) > DIR_TOL) {
            const pivotW = add(apply(pU.R, loc.point), pU.t);
            const D = axisAngle(axisW, turnRad);
            placed.set(uNode.partId, {
              R: matMul(D, pU.R),
              t: add(apply(D, sub(pU.t, pivotW)), pivotW),
            });
            updatedParts.add(uNode.partId);
          }
        } else {
          const shiftMm = st.val - curVal;
          if (Math.abs(shiftMm) > POS_TOL) {
            placed.set(uNode.partId, {
              R: pU.R,
              t: add(pU.t, scale(axisW, shiftMm)),
            });
            updatedParts.add(uNode.partId);
          }
        }
      }
      continue;
    }

    // Free mode (no active driveAngle / driveDistance): propagate direct pose changes from `before` (using unwrapped screw delta if present).
    if (!beforeMap) continue;
    const movedDrivers: { key: string; deltaCanon: number; edge: LinkEdge }[] = [];
    for (const uKey of compNodeKeys) {
      const uNode = nodes.get(uKey)!;
      const extInc = uNode.mode === 'rot' ? externalDrivenRotByPart?.get(uNode.partId) : undefined;
      if (extInc && extInc.incrementalFromBefore && len(cross(extInc.canonAxis, uNode.canonAxis)) <= LINK_TOL) {
        const deltaCanon = dot(extInc.canonAxis, uNode.canonAxis) * extInc.unwrappedFromHomeRad;
        if (Math.abs(deltaCanon) > 1e-9) {
          movedDrivers.push({ key: uKey, deltaCanon, edge: adj.get(uKey)![0] });
          continue;
        }
      }
      const was = beforeMap.get(uNode.partId);
      if (!was) continue;
      const pU = placed.get(uNode.partId)!;
      const refEdge = adj.get(uKey)![0];
      const refSide: 'a' | 'b' = refEdge.keyA === uKey ? 'a' : 'b';
      const loc = edgeLocal(refEdge, refSide);
      const Rw = rotationMatrix(was.rotation);
      const axisNow = edgeAxis(refEdge, refSide);
      const axisWas = unit(apply(Rw, loc.axis));
      if (len(cross(axisNow, axisWas)) > 1e-3) continue;
      const curVal = measureEdgeSide(refEdge, refSide, pU.R, pU.t);
      const wasVal = measureEdgeSide(refEdge, refSide, Rw, was.position as Vec3);
      const rawDiff = uNode.mode === 'rot' ? wrapRad(curVal - wasVal) : curVal - wasVal;
      const signNode = dot(axisNow, uNode.canonAxis) >= 0 ? 1 : -1;
      const deltaCanon = rawDiff * signNode;
      if (Math.abs(deltaCanon) > 1e-9) {
        movedDrivers.push({ key: uKey, deltaCanon, edge: refEdge });
      }
    }

    if (!movedDrivers.length) continue;
    const driver = movedDrivers[0];
    const driverScale = scaleFromRoot.get(driver.key)!;

    const conflicted = new Set<string>();
    for (const other of movedDrivers.slice(1)) {
      const expected = (scaleFromRoot.get(other.key)! / driverScale) * driver.deltaCanon;
      if (Math.abs(other.deltaCanon - expected) > 1e-5) {
        problems.push({ mate: other.edge.mate.id, reason: `Direct pose movement of parts in ${labelFn(other.edge.mate)} violates its kinematic coupling.` });
        conflicted.add(other.key);
      }
    }
    if (conflicted.size) continue;

    for (const uKey of compNodeKeys) {
      const uNode = nodes.get(uKey)!;
      const deltaCanon = (scaleFromRoot.get(uKey)! / driverScale) * driver.deltaCanon;
      if (uNode.mode === 'rot' && Math.abs(deltaCanon) > 1e-11) {
        drivenRotByPart.set(uNode.partId, {
          canonAxis: uNode.canonAxis,
          unwrappedFromHomeRad: deltaCanon,
          incrementalFromBefore: true,
        });
      }
      if (movedDrivers.some(d => d.key === uKey)) continue;
      if (Math.abs(deltaCanon) <= 1e-11) continue;
      const refEdge = adj.get(uKey)![0];
      const refSide: 'a' | 'b' = refEdge.keyA === uKey ? 'a' : 'b';
      const loc = edgeLocal(refEdge, refSide);
      const pU = placed.get(uNode.partId)!;

      if (uNode.mode === 'rot') {
        const pivotW = add(apply(pU.R, loc.point), pU.t);
        const D = axisAngle(uNode.canonAxis, deltaCanon);
        placed.set(uNode.partId, {
          R: matMul(D, pU.R),
          t: add(apply(D, sub(pU.t, pivotW)), pivotW),
        });
        updatedParts.add(uNode.partId);
      } else {
        placed.set(uNode.partId, {
          R: pU.R,
          t: add(pU.t, scale(uNode.canonAxis, deltaCanon)),
        });
        updatedParts.add(uNode.partId);
      }
    }
  }

  return { problems, updatedParts, drivenRotByPart, allCompPartIds };
}

function collectExistingDrivenRots(
  instances: readonly PartInstance[],
  matesBefore: readonly Mate[],
  tables: (part: string) => FaceTable | undefined,
  facesOfFn: (mate: Mate, faces: { a: MateFace; b: MateFace }) => { a: MateFace; b: MateFace },
): Map<string, DrivenRotRecord> {
  const byId = new Map(instances.map(i => [i.id, i]));
  const placed = new Map<string, { R: Mat3; t: Vec3 }>();
  for (const inst of instances) placed.set(inst.id, { R: rotationMatrix(inst.rotation), t: [...inst.position] as Vec3 });

  const screwRots = new Map<string, DrivenRotRecord>();
  for (const m of matesBefore) {
    if (m.kind !== 'screw' || (m.driveAngle === undefined && m.driveDistance === undefined)) continue;
    const ta = tables(m.a.part), tb = tables(m.b.part);
    if (!ta?.[m.a.face] || !tb?.[m.b.face]) continue;
    const sf = facesOfFn(m, { a: ta[m.a.face], b: tb[m.b.face] });
    const locA = localFaceFrame(sf.a);
    const pA = placementOf(byId, m.a.part);
    const uWorld = unit(apply(pA.R, locA.axis));
    const lead = screwLeadMmPerRad(m);
    const deltaRad = m.driveAngle !== undefined ? m.driveAngle * DEG : m.driveDistance! / lead;
    const hb = hostOf(m.b.part), ha = hostOf(m.a.part);
    const bHasOtherDirMate = matesBefore.some(
      o => o !== m && hostOf(o.b.part) === hb && (o.kind === 'coincident' || o.kind === 'distance' || o.kind === 'angle' || o.kind === 'fastened' || o.kind === 'lock'),
    );
    if (bHasOtherDirMate && ha !== BASE_ID && !byId.get(ha)?.grounded) {
      screwRots.set(ha, { canonAxis: uWorld, unwrappedFromHomeRad: -deltaRad });
    } else if (hb !== BASE_ID) {
      screwRots.set(hb, { canonAxis: uWorld, unwrappedFromHomeRad: deltaRad });
    }
  }

  const validLinks = matesBefore.filter(m => {
    if (!isLinkMateKind(m.kind)) return false;
    const ta = tables(m.a.part), tb = tables(m.b.part);
    return !!(ta && tb && ta[m.a.face] && tb[m.b.face]);
  });
  if (!validLinks.length) return screwRots;

  const res = solveLinkCouplings({
    linkMates: validLinks,
    allMates: matesBefore,
    placed,
    moved: new Set<string>(),
    freedom: {},
    hinges: new Map<string, Vec3>(),
    freeSlides: new Map<string, Vec3[]>(),
    facesOfFn: m => facesOfFn(m, { a: tables(m.a.part)![m.a.face], b: tables(m.b.part)![m.b.face] }),
    externalDrivenRotByPart: screwRots,
    nameFn: p => byId.get(p)?.name ?? p,
    labelFn: m => m.id,
  });
  const merged = new Map<string, DrivenRotRecord>(screwRots);
  for (const [pid, rec] of res.drivenRotByPart) merged.set(pid, rec);
  return merged;
}

/** Capture immutable initial `{ a, b }` home offsets when creating a gear, rack-pinion, or screw mate. */
export function captureLinkHome(
  instances: readonly PartInstance[],
  matesBefore: readonly Mate[],
  mate: Mate,
  tables: (part: string) => FaceTable | undefined,
  facesOfFn: (mate: Mate, faces: { a: MateFace; b: MateFace }) => { a: MateFace; b: MateFace },
  solveFn: (insts: readonly PartInstance[], ms: readonly Mate[], tbls: (p: string) => FaceTable | undefined) => { instances: PartInstance[] },
): { a: number; b: number } | undefined {
  if (!isCouplingMateKind(mate.kind)) return undefined;
  if (mate.home !== undefined) return mate.home;
  const ta = tables(mate.a.part), tb = tables(mate.b.part);
  if (!ta || !tb || !ta[mate.a.face] || !tb[mate.b.face]) return undefined;

  const sf = facesOfFn(mate, { a: ta[mate.a.face], b: tb[mate.b.face] });
  const locA = localFaceFrame(sf.a), locB = localFaceFrame(sf.b);
  const byId = new Map(instances.map(i => [i.id, i]));
  const pA = placementOf(byId, mate.a.part);
  const pB = placementOf(byId, mate.b.part);
  const drivenRots = collectExistingDrivenRots(instances, matesBefore, tables, facesOfFn);

  if (mate.kind === 'screw') {
    const axisAW = unit(apply(pA.R, locA.axis));
    const axisBW = unit(apply(pB.R, locB.axis));
    const targetB = mate.flip ? scale(axisAW, -1) : axisAW;
    const alignR = len(cross(axisBW, targetB)) > 1e-6 || dot(axisBW, targetB) < 0 ? matMul(turnOnto(axisBW, targetB), pB.R) : pB.R;
    const wA = projectOntoPerp(pA.R, locA.x, axisAW);
    const wB = projectOntoPerp(alignR, locB.x, axisAW);
    const psiDeg = relTwistRad(axisAW, wA, wB) / DEG;
    const worldA = add(apply(pA.R, locA.point), pA.t);
    const worldB = add(apply(alignR, locB.point), pB.t);
    const zMm = dot(axisAW, sub(worldB, worldA));

    const recA = drivenRots.get(hostOf(mate.a.part));
    const recB = drivenRots.get(hostOf(mate.b.part));
    const existingDeltaRad =
      (recB ? dot(recB.canonAxis, axisAW) * recB.unwrappedFromHomeRad : 0) -
      (recA ? dot(recA.canonAxis, axisAW) * recA.unwrappedFromHomeRad : 0);
    const lead = screwLeadMmPerRad(mate);
    return {
      a: clean(wrapDeg(psiDeg - existingDeltaRad / DEG)),
      b: clean(zMm - lead * existingDeltaRad),
    };
  }

  void solveFn;
  const unwrapSideDeg = (partId: string, R: Mat3, localAxis: Vec3, localX: Vec3): number => {
    const curWrappedDeg = measureWorldAngleRad(R, localAxis, localX).angleRad / DEG;
    const rec = drivenRots.get(partId);
    if (!rec) return curWrappedDeg;
    const approxUnwrapped = (rec.unwrappedFromHomeRad / DEG) * (dot(unit(apply(R, localAxis)), rec.canonAxis) >= 0 ? 1 : -1);
    const turns = Math.round((approxUnwrapped - curWrappedDeg) / 360);
    return curWrappedDeg + turns * 360;
  };

  const aDeg = unwrapSideDeg(hostOf(mate.a.part), pA.R, locA.axis, locA.x);
  if (mate.kind === 'gear') {
    const bDeg = unwrapSideDeg(hostOf(mate.b.part), pB.R, locB.axis, locB.x);
    return { a: clean(aDeg), b: clean(bDeg) };
  }

  const bMm = measureWorldLinearMm(pB.R, pB.t, locB.point, locB.axis).posMm;
  return { a: clean(aDeg), b: clean(bMm) };
}

/**
 * When driving a coupling mate (`gear`, `rack-pinion`, `screw`) in a connected mechanism interactively,
 * clear competing explicit `driveAngle`/`driveDistance` on sibling coupling mates in the same connected
 * component while leaving independent mechanisms intact.
 */
export function prepareCouplingEdit(
  mates: readonly Mate[],
  updated: Mate,
  patch: { driveAngle?: number | null; driveDistance?: number | null },
): Mate[] {
  const isDriving = typeof patch.driveAngle === 'number' || typeof patch.driveDistance === 'number';
  if (!isDriving || !isCouplingMateKind(updated.kind)) {
    return mates.map(m => (m.id === updated.id ? updated : m));
  }
  const coupling = mates.filter(m => isCouplingMateKind(m.kind));
  const compParts = new Set<string>([hostOf(updated.a.part), hostOf(updated.b.part)]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const m of coupling) {
      const ha = hostOf(m.a.part), hb = hostOf(m.b.part);
      if (compParts.has(ha) || compParts.has(hb)) {
        if (!compParts.has(ha)) { compParts.add(ha); changed = true; }
        if (!compParts.has(hb)) { compParts.add(hb); changed = true; }
      }
    }
  }
  const compMateIds = new Set(
    coupling.filter(m => compParts.has(hostOf(m.a.part)) || compParts.has(hostOf(m.b.part))).map(m => m.id),
  );
  return mates.map(m => {
    if (m.id === updated.id) return updated;
    if (!compMateIds.has(m.id)) return m;
    if (m.driveAngle === undefined && m.driveDistance === undefined) return m;
    const copy = { ...m };
    delete copy.driveAngle;
    delete copy.driveDistance;
    return copy;
  });
}

/**
 * Resolve interactive viewport gizmo dragging on a part participating in any `gear`, `rack-pinion`, or `screw` mate.
 * Returns `null` if the part does not belong to any mechanical coupling mate.
 */
export function solveMechanicalLinkDrag(params: {
  instances: readonly PartInstance[];
  mates: readonly Mate[];
  draggedId: string;
  candidatePose: { position: Vec3; rotation: Vec3 };
  tables: (part: string) => FaceTable | undefined;
  facesOfFn: (mate: Mate, faces: { a: MateFace; b: MateFace }) => { a: MateFace; b: MateFace };
  solveFn: (insts: readonly PartInstance[], ms: readonly Mate[], tbls: (p: string) => FaceTable | undefined, before?: readonly PartInstance[]) => { instances: PartInstance[]; problems: Problem[] };
  before?: readonly PartInstance[];
}): { instances: PartInstance[]; mates: Mate[]; problems: Problem[] } | null {
  const { instances, mates, draggedId, candidatePose, tables, facesOfFn, solveFn, before } = params;
  const coupling = mates.filter(m => isCouplingMateKind(m.kind));
  if (!coupling.some(m => hostOf(m.a.part) === draggedId || hostOf(m.b.part) === draggedId)) {
    return null;
  }

  const compParts = new Set<string>([draggedId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const m of coupling) {
      const ha = hostOf(m.a.part), hb = hostOf(m.b.part);
      if (compParts.has(ha) || compParts.has(hb)) {
        if (!compParts.has(ha)) { compParts.add(ha); changed = true; }
        if (!compParts.has(hb)) { compParts.add(hb); changed = true; }
      }
    }
  }
  const compMateIds = new Set(
    coupling.filter(m => compParts.has(hostOf(m.a.part)) || compParts.has(hostOf(m.b.part))).map(m => m.id),
  );
  const activeDriver = mates.find(m => compMateIds.has(m.id) && (m.driveAngle !== undefined || m.driveDistance !== undefined));

  const freeMates = mates.map(m => {
    if (!compMateIds.has(m.id) || (m.driveAngle === undefined && m.driveDistance === undefined)) return m;
    const copy = { ...m };
    delete copy.driveAngle;
    delete copy.driveDistance;
    return copy;
  });

  const prevInsts = before ?? instances;
  const candidateInsts = prevInsts.map(i =>
    i.id === draggedId
      ? { ...i, position: candidatePose.position.map(v => clean(v)) as Vec3, rotation: candidatePose.rotation.map(v => clean(v)) as Vec3 }
      : i,
  );
  const solved = solveFn(candidateInsts, freeMates, tables, prevInsts);

  const targetMate = activeDriver
    ?? mates.find(m => m.kind === 'screw' && (hostOf(m.a.part) === draggedId || hostOf(m.b.part) === draggedId))
    ?? mates.find(m => isCouplingMateKind(m.kind) && (hostOf(m.a.part) === draggedId || hostOf(m.b.part) === draggedId));
  if (!targetMate) {
    return { instances: solved.instances, mates: freeMates, problems: solved.problems };
  }

  const ta = tables(targetMate.a.part), tb = tables(targetMate.b.part);
  if (!ta || !tb || !ta[targetMate.a.face] || !tb[targetMate.b.face]) {
    return { instances: solved.instances, mates: freeMates, problems: solved.problems };
  }

  const sf = facesOfFn(targetMate, { a: ta[targetMate.a.face], b: tb[targetMate.b.face] });
  const locA = localFaceFrame(sf.a), locB = localFaceFrame(sf.b);
  const prevById = new Map(prevInsts.map(i => [i.id, i]));
  const nextById = new Map(solved.instances.map(i => [i.id, i]));

  const updatedMates = freeMates.map(m => {
    if (m.id !== targetMate.id) return m;
    if (m.kind === 'screw') {
      const prevA = placementOf(prevById, m.a.part), nextA = placementOf(nextById, m.a.part);
      const prevB = placementOf(prevById, m.b.part), nextB = placementOf(nextById, m.b.part);
      const uPrev = unit(apply(prevA.R, locA.axis)), uNext = unit(apply(nextA.R, locA.axis));
      const psiPrev = relTwistRad(uPrev, projectOntoPerp(prevA.R, locA.x, uPrev), projectOntoPerp(prevB.R, locB.x, uPrev));
      const psiNext = relTwistRad(uNext, projectOntoPerp(nextA.R, locA.x, uNext), projectOntoPerp(nextB.R, locB.x, uNext));
      const zPrev = dot(uPrev, sub(add(apply(prevB.R, locB.point), prevB.t), add(apply(prevA.R, locA.point), prevA.t)));
      const zNext = dot(uNext, sub(add(apply(nextB.R, locB.point), nextB.t), add(apply(nextA.R, locA.point), nextA.t)));
      const lead = screwLeadMmPerRad(m);
      const prevDriveDeg = activeDriver?.id === m.id
        ? (activeDriver.driveAngle !== undefined ? activeDriver.driveAngle : (activeDriver.driveDistance! / lead) / DEG)
        : 0;
      const prevDriveMm = activeDriver?.id === m.id
        ? (activeDriver.driveDistance !== undefined ? activeDriver.driveDistance : activeDriver.driveAngle! * DEG * lead)
        : 0;
      const home = m.home ?? {
        a: clean(wrapDeg(psiPrev / DEG - prevDriveDeg)),
        b: clean(zPrev - prevDriveMm),
      };
      if (Math.abs(zNext - zPrev) > 1e-6) {
        if (activeDriver?.id === m.id && activeDriver.driveDistance !== undefined) {
          return { ...m, home, driveDistance: clean(zNext - home.b) };
        }
        return { ...m, home, driveAngle: clean(((zNext - home.b) / lead) / DEG) };
      }
      const baseAngle = activeDriver?.id === m.id && activeDriver.driveAngle !== undefined
        ? activeDriver.driveAngle
        : clean(wrapDeg(psiPrev / DEG - home.a));
      const dDeg = wrapDeg((psiNext - psiPrev) / DEG);
      return { ...m, home, driveAngle: clean(baseAngle + dDeg) };
    }
    if (m.kind === 'rack-pinion' && (activeDriver?.driveDistance !== undefined || (!activeDriver && hostOf(m.b.part) === draggedId))) {
      const prevA = placementOf(prevById, m.a.part), prevB = placementOf(prevById, m.b.part);
      const nextB = placementOf(nextById, m.b.part);
      const prevPosMm = measureWorldLinearMm(prevB.R, prevB.t, locB.point, locB.axis).posMm;
      const posMm = measureWorldLinearMm(nextB.R, nextB.t, locB.point, locB.axis).posMm;
      const home = m.home ?? {
        a: clean(measureWorldAngleRad(prevA.R, locA.axis, locA.x).angleRad / DEG),
        b: clean(prevPosMm - (activeDriver?.id === m.id && activeDriver.driveDistance !== undefined ? activeDriver.driveDistance : 0)),
      };
      return { ...m, home, driveDistance: clean(posMm - home.b) };
    }
    const prevA = placementOf(prevById, m.a.part), nextA = placementOf(nextById, m.a.part);
    const prevB = placementOf(prevById, m.b.part);
    const thPrev = measureWorldAngleRad(prevA.R, locA.axis, locA.x).angleRad;
    const thNext = measureWorldAngleRad(nextA.R, locA.axis, locA.x).angleRad;
    const home = m.home ?? {
      a: clean(thPrev / DEG - (activeDriver?.id === m.id && activeDriver.driveAngle !== undefined ? activeDriver.driveAngle : 0)),
      b: clean(
        m.kind === 'gear'
          ? measureWorldAngleRad(prevB.R, locB.axis, locB.x).angleRad / DEG
          : measureWorldLinearMm(prevB.R, prevB.t, locB.point, locB.axis).posMm,
      ),
    };
    const prevDrive = activeDriver?.driveAngle ?? clean(wrapDeg(thPrev / DEG - home.a));
    return { ...m, home, driveAngle: clean(prevDrive + wrapDeg((thNext - thPrev) / DEG)) };
  });

  return { instances: solved.instances, mates: updatedMates, problems: solved.problems };
}
