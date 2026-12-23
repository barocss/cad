import { mulMat3 as mul3 } from './mat3-internal.js';
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { rotationMatrix } from '../engine/placement';
import type { JointTree } from './joints';
import { applyTo, forwardKinematics, rootOf } from './fk';
import { closeLoopsWithFk, loopCouplingMatrixAt, loopResidualWithFk, type LoopCloser } from './loopClosureCore';
import { linkFrames, linkInertia, type Mat3, type V3 } from './inertia';
import { pathOf } from './sweep';
import { onSegment, sCurve, trapezoid, type Profile, type ProfileKind, type Segment } from './profile';
import { refusal } from '../engine/refusal';
import { matTranspose as tr3, cross as cr, add as ad, sub as sb, dot as dt3 } from '../engine/vec3';

export const STANDARD_GRAVITY = 9.80665;
export interface LinkMass { massKg: number; com: V3 }

export function linkMasses(tree: JointTree, partOf: (part: string) => { doc: StudioDoc; bodies: readonly BodyResult[]; position: readonly number[]; rotation: readonly number[] } | null): Map<string, LinkMass> {
  const frames = linkFrames(tree, p => partOf(p)), out = new Map<string, LinkMass>();
  for (const l of tree.links) {
    if (l.part === null) { out.set(l.id, { massKg: 0, com: [0, 0, 0] }); continue; }
    const part = partOf(l.part), F = frames.get(l.id)!, li = linkInertia(l.id, l.part, part?.doc ?? null, part?.bodies ?? [], F);
    const local = [0, 1, 2].map(i => F.origin[i] + (F.R[i * 3] * li.comM[0] + F.R[i * 3 + 1] * li.comM[1] + F.R[i * 3 + 2] * li.comM[2]) * 1000);
    const P = (part ? rotationMatrix(part.rotation) : [1, 0, 0, 0, 1, 0, 0, 0, 1]) as Mat3, t = part?.position ?? [0, 0, 0];
    out.set(l.id, { massKg: li.massKg, com: [0, 1, 2].map(i => P[i * 3] * local[0] + P[i * 3 + 1] * local[1] + P[i * 3 + 2] * local[2] + t[i]) as V3 });
  }
  return out;
}

export interface GravityResult {
  torques: Record<string, number>;
  generalized: Record<string, number>;
  notReady?: { code: 'ROBOT_NOT_READY'; links: string[]; joints: string[]; message: string };
}

function ensureLoopClosed(
  tree: JointTree,
  q: Readonly<Record<string, number>>,
  closer?: LoopCloser | null,
  warmFrom?: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> {
  if (!closer) return q;
  if (loopResidualWithFk(forwardKinematics, tree, closer, q) <= 1e-7) return q;
  const drv = Object.fromEntries(closer.drivers.map(k => [k, q[k] ?? 0]));
  const closed = closeLoopsWithFk(forwardKinematics, tree, closer, drv, warmFrom ?? q);
  return { ...q, ...closed.q };
}

export function gravityTorques(
  tree: JointTree,
  masses: ReadonlyMap<string, LinkMass>,
  q: Readonly<Record<string, number>>,
  g: V3 = [0, 0, -STANDARD_GRAVITY],
  closer?: LoopCloser | null,
): GravityResult {
  const qEff = closer ? ensureLoopClosed(tree, q, closer) : q;
  const fk = forwardKinematics(tree, qEff), torques: Record<string, number> = {}, below = new Map<string, string[]>();
  for (const l of tree.links) for (const k of pathOf(tree, l.id)) (below.get(k) ?? below.set(k, []).get(k)!).push(l.id);
  const centre = new Map<string, V3>();
  const links: string[] = [], joints: string[] = [];
  for (const l of tree.links) { const m = masses.get(l.id); if (!(m && m.massKg > 0)) continue; const M = fk.motions.get(l.id); if (M) centre.set(l.id, applyTo(M, m.com)); else links.push(l.id); }
  for (const j of tree.joints) {
    if (j.type === 'fixed') { torques[j.key] = 0; continue; }
    const P = fk.motions.get(j.parent);
    if (!P) { joints.push(j.key); continue; }
    const a = [0, 1, 2].map(i => P.R[i * 3] * j.axis[0] + P.R[i * 3 + 1] * j.axis[1] + P.R[i * 3 + 2] * j.axis[2]) as V3, p = applyTo(P, j.origin);
    let t = 0;
    for (const id of below.get(j.key) ?? []) {
      const c = centre.get(id); if (!c) continue;
      const m = masses.get(id)!.massKg;
      if (j.type === 'prismatic') { t += m * -(g[0] * a[0] + g[1] * a[1] + g[2] * a[2]); continue; }
      const r = [(c[0] - p[0]) / 1000, (c[1] - p[1]) / 1000, (c[2] - p[2]) / 1000];
      const v = [a[1] * r[2] - a[2] * r[1], a[2] * r[0] - a[0] * r[2], a[0] * r[1] - a[1] * r[0]];
      t += m * -(g[0] * v[0] + g[1] * v[1] + g[2] * v[2]);
    }
    torques[j.key] = t;
  }
  const freeTau: Record<string, number> = {};
  for (const j of tree.joints) if (j.type !== 'fixed' && !j.mimic && j.key in torques) freeTau[j.key] = torques[j.key];
  for (const j of tree.joints) if (j.mimic && j.key in torques) { const r = rootOf(tree, j.key, fk.values); if (r.key in freeTau) freeTau[r.key] += rateInSI(tree, j, r.key, r.rate) * torques[j.key]; }
  const generalized: Record<string, number> = {};
  if (!closer) {
    Object.assign(generalized, freeTau);
  } else {
    const cm = loopCouplingMatrixAt(forwardKinematics, tree, closer, fk.values);
    const passiveSet = new Set(cm.passive);
    for (const [k, v] of Object.entries(freeTau)) {
      if (!passiveSet.has(k)) generalized[k] = v;
    }
    const nD = cm.drivers.length;
    for (let p = 0; p < cm.passive.length; p++) {
      const pKey = cm.passive[p];
      const pVal = freeTau[pKey];
      if (pVal === undefined) continue;
      const jP = tree.joints.find(x => x.key === pKey)!;
      for (let d = 0; d < nD; d++) {
        const dKey = cm.drivers[d];
        if (dKey in generalized) {
          generalized[dKey] += rateInSI(tree, jP, dKey, cm.G[p * nD + d]) * pVal;
        }
      }
    }
  }
  if (!links.length && !joints.length) return { torques, generalized };
  return { torques, generalized, notReady: { code: 'ROBOT_NOT_READY', links, joints, message: `not reached from the base yet: ${[...links.map(l => `link ${l}`), ...joints.map(k => `joint ${k}`)].join(', ')} — their torques are not given (a part not yet mated, or a joint mid-edit)` } };
}

export interface LinkBody extends LinkMass { I: Mat3 }
export function linkBodies(tree: JointTree, partOf: Parameters<typeof linkMasses>[1]): Map<string, LinkBody> {
  const frames = linkFrames(tree, p => partOf(p)), masses = linkMasses(tree, partOf), out = new Map<string, LinkBody>();
  for (const l of tree.links) {
    const m = masses.get(l.id)!;
    if (l.part === null) { out.set(l.id, { ...m, I: [0, 0, 0, 0, 0, 0, 0, 0, 0] }); continue; }
    const part = partOf(l.part), F = frames.get(l.id)!, li = linkInertia(l.id, l.part, part?.doc ?? null, part?.bodies ?? [], F);
    const P = (part ? rotationMatrix(part.rotation) : [1, 0, 0, 0, 1, 0, 0, 0, 1]) as Mat3, R = mul3(P, F.R);
    out.set(l.id, { ...m, I: mul3(mul3(R, li.inertia), tr3(R)) });
  }
  return out;
}
const mv = (m: ArrayLike<number>, v: readonly number[]): V3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
const sc = (a: readonly number[], s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];

function posed(tree: JointTree, bodies: ReadonlyMap<string, LinkBody>, q: Readonly<Record<string, number>>) {
  const fk = forwardKinematics(tree, q), joint = new Map<string, { a: V3; p: V3 }>(), link = new Map<string, { c: V3; I: Mat3; m: number }>();
  for (const j of tree.joints) { const P = fk.motions.get(j.parent)!; joint.set(j.key, { a: mv(P.R, j.axis), p: sc(applyTo(P, j.origin), 1e-3) }); }
  for (const l of tree.links) {
    const b = bodies.get(l.id), D = fk.motions.get(l.id)!;
    if (!b || !(b.massKg > 0)) { link.set(l.id, { c: [0, 0, 0], I: [0, 0, 0, 0, 0, 0, 0, 0, 0], m: 0 }); continue; }
    const R = [...D.R] as Mat3;
    link.set(l.id, { c: sc(applyTo(D, b.com), 1e-3), I: mul3(mul3(R, b.I), tr3(R)), m: b.massKg });
  }
  return { fk, joint, link, values: fk.values };
}
const siScaleOf = (j: JointTree['joints'][number] | undefined): number => (j?.type === 'prismatic' ? 1e-3 : 1);
const rateInSI = (tree: JointTree, j: JointTree['joints'][number], rootKey: string, rate: number): number =>
  (rate * siScaleOf(j)) / siScaleOf(tree.joints.find(x => x.key === rootKey));

function jointRate(tree: JointTree, j: JointTree['joints'][number], m: Readonly<Record<string, number>>, values: Readonly<Record<string, number>>): number {
  for (let cur: JointTree['joints'][number] | undefined = j, guard = 0; cur && guard <= tree.joints.length; guard++) {
    if (cur.cam) throw refusal('CAM_UNSUPPORTED', `${j.key} follows a cam (${cur.cam.mate}): motion torques through a cam are not worked out yet`);
    if (!cur.mimic) break;
    cur = tree.joints.find(x => x.key === cur!.mimic!.joint);
  }
  const r = j.mimic ? rootOf(tree, j.key, values) : null;
  const v = r ? r.rate * (m[r.key] ?? 0) : m[j.key] ?? 0;
  return j.type === 'prismatic' ? v * 1e-3 : v;
}
const kidsOf = new WeakMap<JointTree, Map<string, JointTree['joints']>>();
function childJoints(tree: JointTree): Map<string, JointTree['joints']> {
  let m = kidsOf.get(tree);
  if (!m) { m = new Map(); for (const j of tree.joints) (m.get(j.parent) ?? m.set(j.parent, []).get(j.parent)!).push(j); kidsOf.set(tree, m); }
  return m;
}

function rneaOpen(
  tree: JointTree,
  bodies: ReadonlyMap<string, LinkBody>,
  q: Readonly<Record<string, number>>,
  qd: Readonly<Record<string, number>>,
  qdd: Readonly<Record<string, number>>,
  g: V3,
): Record<string, number> {
  const { joint, link, values } = posed(tree, bodies, q), kids = childJoints(tree);
  const w = new Map<string, V3>([[tree.base, [0, 0, 0]]]), wd = new Map<string, V3>([[tree.base, [0, 0, 0]]]), ref = new Map<string, { o: V3; v: V3; acc: V3 }>([[tree.base, { o: [0, 0, 0], v: [0, 0, 0], acc: sc(g, -1) }]]);
  for (const j of tree.joints) {
    const { a, p } = joint.get(j.key)!, wp = w.get(j.parent)!, wdp = wd.get(j.parent)!, r = ref.get(j.parent)!, d = j.type === 'fixed' ? 0 : jointRate(tree, j, qd, values), dd = j.type === 'fixed' ? 0 : jointRate(tree, j, qdd, values);
    const rp = sb(p, r.o), vP = ad(r.v, cr(wp, rp)), aP = ad(ad(r.acc, cr(wdp, rp)), cr(wp, cr(wp, rp)));
    if (j.type === 'prismatic') {
      w.set(j.child, wp); wd.set(j.child, wdp);
      ref.set(j.child, { o: p, v: ad(vP, sc(a, d)), acc: ad(ad(aP, sc(a, dd)), sc(cr(wp, a), 2 * d)) });
    } else {
      const wc = ad(wp, sc(a, d));
      w.set(j.child, wc); wd.set(j.child, ad(ad(wdp, sc(a, dd)), cr(wp, sc(a, d))));
      ref.set(j.child, { o: p, v: vP, acc: aP });
    }
  }
  const F = new Map<string, V3>(), N = new Map<string, V3>(), rawTau: Record<string, number> = {};
  for (let k = tree.joints.length - 1; k >= 0; k--) {
    const j = tree.joints[k], L = link.get(j.child)!, r = ref.get(j.child)!, wc = w.get(j.child)!, wdc = wd.get(j.child)!, rc = sb(L.c, r.o);
    const ac = ad(ad(r.acc, cr(wdc, rc)), cr(wc, cr(wc, rc))), f = sc(ac, L.m), n = ad(mv(L.I, wdc), cr(wc, mv(L.I, wc)));
    let Fj = f, Nj = ad(n, cr(rc, f));
    for (const c of kids.get(j.child) ?? []) { const Fc = F.get(c.child)!, Nc = N.get(c.child)!, rcj = sb(ref.get(c.child)!.o, r.o); Fj = ad(Fj, Fc); Nj = ad(ad(Nj, Nc), cr(rcj, Fc)); }
    F.set(j.child, Fj); N.set(j.child, Nj);
    const { a } = joint.get(j.key)!;
    rawTau[j.key] = j.type === 'fixed' ? 0 : j.type === 'prismatic' ? dt3(a, Fj) : dt3(a, Nj);
  }
  const tau: Record<string, number> = { ...rawTau };
  for (const j of tree.joints) {
    if (!j.mimic || j.type === 'fixed') continue;
    const r = rootOf(tree, j.key, values);
    if (r.key in tau && r.key !== j.key) tau[r.key] += rateInSI(tree, j, r.key, r.rate) * rawTau[j.key];
  }
  return tau;
}

export function rnea(
  tree: JointTree,
  bodies: ReadonlyMap<string, LinkBody>,
  q: Readonly<Record<string, number>>,
  qd: Readonly<Record<string, number>>,
  qdd: Readonly<Record<string, number>>,
  g: V3 = [0, 0, -STANDARD_GRAVITY],
  closer?: LoopCloser | null,
  warmFrom?: Readonly<Record<string, number>>,
): Record<string, number> {
  if (!closer) return rneaOpen(tree, bodies, q, qd, qdd, g);

  const qClosed = ensureLoopClosed(tree, q, closer, warmFrom);
  const cm = loopCouplingMatrixAt(forwardKinematics, tree, closer, qClosed);
  const nD = cm.drivers.length;
  const nP = cm.passive.length;
  const qdFull: Record<string, number> = { ...qd };
  const qddFull: Record<string, number> = { ...qdd };

  if (nD > 0 && nP > 0) {
    const drvSpeed = Math.hypot(...cm.drivers.map(d => qd[d] ?? 0));
    let convAcc: Float64Array | null = null;
    if (drvSpeed > 1e-11) {
      const dt = 1e-5 / Math.max(1, drvSpeed);
      const drvPlus = Object.fromEntries(cm.drivers.map(d => [d, (qClosed[d] ?? 0) + dt * (qd[d] ?? 0)]));
      const drvMinus = Object.fromEntries(cm.drivers.map(d => [d, (qClosed[d] ?? 0) - dt * (qd[d] ?? 0)]));
      let gLeft: Float64Array = cm.G;
      let gRight: Float64Array = cm.G;
      let spanDt = 0;
      try {
        const cMinus = closeLoopsWithFk(forwardKinematics, tree, closer, drvMinus, qClosed);
        gLeft = loopCouplingMatrixAt(forwardKinematics, tree, closer, { ...qClosed, ...cMinus.q }).G;
        spanDt += dt;
      } catch { /* boundary fallback to one-sided */ }
      try {
        const cPlus = closeLoopsWithFk(forwardKinematics, tree, closer, drvPlus, qClosed);
        gRight = loopCouplingMatrixAt(forwardKinematics, tree, closer, { ...qClosed, ...cPlus.q }).G;
        spanDt += dt;
      } catch { /* boundary fallback to one-sided */ }
      if (spanDt > 0) {
        convAcc = new Float64Array(nP);
        for (let p = 0; p < nP; p++) {
          let acc = 0;
          for (let d = 0; d < nD; d++) {
            const dGdt = (gRight[p * nD + d] - gLeft[p * nD + d]) / spanDt;
            acc += dGdt * (qd[cm.drivers[d]] ?? 0);
          }
          convAcc[p] = acc;
        }
      }
    }

    for (let p = 0; p < nP; p++) {
      let vel = 0;
      let acc = convAcc ? convAcc[p] : 0;
      for (let d = 0; d < nD; d++) {
        const gVal = cm.G[p * nD + d];
        const dKey = cm.drivers[d];
        vel += gVal * (qd[dKey] ?? 0);
        acc += gVal * (qdd[dKey] ?? 0);
      }
      qdFull[cm.passive[p]] = vel;
      qddFull[cm.passive[p]] = acc;
    }
  }

  const tau = rneaOpen(tree, bodies, qClosed, qdFull, qddFull, g);
  for (let p = 0; p < nP; p++) {
    const pKey = cm.passive[p];
    const pTau = tau[pKey];
    if (pTau === undefined) continue;
    const jP = tree.joints.find(x => x.key === pKey)!;
    for (let d = 0; d < nD; d++) {
      const dKey = cm.drivers[d];
      if (dKey in tau) {
        tau[dKey] += rateInSI(tree, jP, dKey, cm.G[p * nD + d]) * pTau;
      }
    }
  }
  return tau;
}

export const coordinates = (tree: JointTree, closer?: LoopCloser | null): string[] => {
  const passive = closer ? new Set(closer.free.filter(k => !closer.drivers.includes(k))) : null;
  return tree.joints.filter(j => j.type !== 'fixed' && !j.mimic && !passive?.has(j.key)).map(j => j.key);
};

export function massMatrix(
  tree: JointTree,
  bodies: ReadonlyMap<string, LinkBody>,
  q: Readonly<Record<string, number>>,
  closer?: LoopCloser | null,
): { keys: string[]; M: number[][] } {
  const qEff = closer ? ensureLoopClosed(tree, q, closer) : q;
  const { joint, link, values } = posed(tree, bodies, qEff), freeKeys = coordinates(tree), n = freeKeys.length, Mfree = freeKeys.map(() => new Array(n).fill(0));
  const col = (j: (typeof tree.joints)[number]) => { if (!j.mimic) return { k: freeKeys.indexOf(j.key), s: 1 }; const r = rootOf(tree, j.key, values); return { k: freeKeys.indexOf(r.key), s: rateInSI(tree, j, r.key, r.rate) }; };
  for (const l of tree.links) {
    const L = link.get(l.id)!; if (!(L.m > 0)) continue;
    const Jv = freeKeys.map(() => [0, 0, 0] as V3), Jw = freeKeys.map(() => [0, 0, 0] as V3);
    for (const key of pathOf(tree, l.id)) {
      const j = tree.joints.find(x => x.key === key)!; if (j.type === 'fixed') continue;
      const { a, p } = joint.get(key)!, { k, s } = col(j); if (k < 0) continue;
      if (j.type === 'prismatic') Jv[k] = ad(Jv[k], sc(a, s));
      else { Jv[k] = ad(Jv[k], sc(cr(a, sb(L.c, p)), s)); Jw[k] = ad(Jw[k], sc(a, s)); }
    }
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) Mfree[r][c] += L.m * dt3(Jv[r], Jv[c]) + dt3(Jw[r], mv(L.I, Jw[c]));
  }
  if (!closer) return { keys: freeKeys, M: Mfree };

  const indepKeys = coordinates(tree, closer);
  const mInd = indepKeys.length;
  const cm = loopCouplingMatrixAt(forwardKinematics, tree, closer, values);
  const nD = cm.drivers.length;
  const indepIdx = new Map(indepKeys.map((k, idx) => [k, idx]));
  const passiveIdx = new Map(cm.passive.map((k, idx) => [k, idx]));
  const P: number[][] = Array.from({ length: n }, () => new Array<number>(mInd).fill(0));
  for (let i = 0; i < n; i++) {
    const fKey = freeKeys[i];
    const direct = indepIdx.get(fKey);
    if (direct !== undefined) {
      P[i][direct] = 1;
      continue;
    }
    const pRow = passiveIdx.get(fKey);
    if (pRow !== undefined) {
      const jP = tree.joints.find(x => x.key === fKey)!;
      for (let d = 0; d < nD; d++) {
        const dKey = cm.drivers[d];
        const dCol = indepIdx.get(dKey);
        if (dCol !== undefined) {
          P[i][dCol] = rateInSI(tree, jP, dKey, cm.G[pRow * nD + d]);
        }
      }
    }
  }
  const Mclosed = Array.from({ length: mInd }, () => new Array<number>(mInd).fill(0));
  for (let a = 0; a < mInd; a++) {
    for (let b = 0; b < mInd; b++) {
      let sum = 0;
      for (let r = 0; r < n; r++) {
        const pra = P[r][a];
        if (pra === 0) continue;
        for (let c = 0; c < n; c++) {
          const pcb = P[c][b];
          if (pcb !== 0) sum += pra * Mfree[r][c] * pcb;
        }
      }
      Mclosed[a][b] = sum;
    }
  }
  return { keys: indepKeys, M: Mclosed };
}

export interface MoveLimits { velocity: number; acceleration: number; jerk?: number }
export interface MoveTorques {
  kind: ProfileKind; duration: number;
  joints: Record<string, { peak: number; rms: number; atPeak: number; distance: number; vPeak: number; aPeak: number; jPeak: number }>;
  sampling: string;
}
const SAMPLES_PER_SEGMENT = 256;
export interface MoveMotion { keys: string[]; q0: Readonly<Record<string, number>>; dq: Record<string, number>; profile: Profile | null }

export function moveMotion(
  tree: JointTree,
  q0: Readonly<Record<string, number>>,
  q1: Readonly<Record<string, number>>,
  kind: ProfileKind,
  limits: (key: string) => MoveLimits,
  closer?: LoopCloser | null,
): MoveMotion {
  const keys = coordinates(tree, closer), dq = Object.fromEntries(keys.map(k => [k, (q1[k] ?? 0) - (q0[k] ?? 0)]));
  let v = Infinity, a = Infinity, jk = Infinity;
  for (const k of keys) { const D = Math.abs(dq[k]); if (!D) continue; const l = limits(k); v = Math.min(v, l.velocity / D); a = Math.min(a, l.acceleration / D); jk = Math.min(jk, (l.jerk ?? Infinity) / D); }
  if (!Number.isFinite(v)) return { keys, q0, dq, profile: null };
  if (kind === 's-curve' && !Number.isFinite(jk)) throw refusal('LIMITS_MISSING', 'an S-curve needs a jerk limit for each moving joint');
  return { keys, q0, dq, profile: kind === 'trapezoid' ? trapezoid(1, v, a) : sCurve(1, v, a, jk) };
}
export function moveState(m: MoveMotion, seg: Segment, t: number): { q: Record<string, number>; qd: Record<string, number>; qdd: Record<string, number> } {
  const s = onSegment(seg, t), q: Record<string, number> = {}, qd: Record<string, number> = {}, qdd: Record<string, number> = {};
  for (const k of m.keys) { q[k] = (m.q0[k] ?? 0) + s.s * m.dq[k]; qd[k] = s.v * m.dq[k]; qdd[k] = s.a * m.dq[k]; }
  return { q, qd, qdd };
}

export function moveTorques(
  tree: JointTree,
  bodies: ReadonlyMap<string, LinkBody>,
  q0: Readonly<Record<string, number>>,
  q1: Readonly<Record<string, number>>,
  kind: ProfileKind,
  limits: (key: string) => MoveLimits,
  g: V3 = [0, 0, -STANDARD_GRAVITY],
  closer?: LoopCloser | null,
): MoveTorques {
  const motion = moveMotion(tree, q0, q1, kind, limits, closer), { keys, dq } = motion, prof = motion.profile;
  if (!prof) { const zero = Object.fromEntries(keys.map(k => [k, { peak: 0, rms: 0, atPeak: 0, distance: 0, vPeak: 0, aPeak: 0, jPeak: 0 }])); return { kind, duration: 0, joints: zero, sampling: 'no motion' }; }
  let warmPose: Readonly<Record<string, number>> = closer ? ensureLoopClosed(tree, q0, closer) : q0;
  const tauAt = (seg: Segment, t: number, warm?: Readonly<Record<string, number>>) => {
    const x = moveState(motion, seg, t);
    if (!closer) return { tau: rnea(tree, bodies, x.q, x.qd, x.qdd, g), qClosed: x.q };
    const qClosed = ensureLoopClosed(tree, x.q, closer, warm ?? warmPose);
    return { tau: rnea(tree, bodies, qClosed, x.qd, x.qdd, g, closer, qClosed), qClosed };
  };
  const out: MoveTorques['joints'] = {};
  for (const k of keys) out[k] = { peak: 0, rms: 0, atPeak: 0, distance: dq[k], vPeak: prof.vPeak * Math.abs(dq[k]), aPeak: prof.aPeak * Math.abs(dq[k]), jPeak: prof.jPeak * Math.abs(dq[k]) };
  const sq: Record<string, number> = Object.fromEntries(keys.map(k => [k, 0]));
  for (const seg of prof.segments) {
    const n = SAMPLES_PER_SEGMENT, h = (seg.t1 - seg.t0) / n, taus: Record<string, number>[] = [], closedGrid: Readonly<Record<string, number>>[] = [];
    for (let i = 0; i <= n; i++) {
      const ev = tauAt(seg, seg.t0 + i * h, warmPose);
      warmPose = ev.qClosed;
      taus.push(ev.tau);
      closedGrid.push(ev.qClosed);
    }
    for (const k of keys) {
      let acc = 0; for (let i = 0; i <= n; i++) acc += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * taus[i][k] ** 2;
      sq[k] += acc * h / 3;
      let best = 0; for (let i = 1; i <= n; i++) if (Math.abs(taus[i][k]) > Math.abs(taus[best][k])) best = i;
      const warmBest = closedGrid[best];
      let lo = seg.t0 + Math.max(0, best - 1) * h, hi = seg.t0 + Math.min(n, best + 1) * h;
      for (let it = 0; it < 40; it++) { const m1 = hi - (hi - lo) * 0.618033988749895, m2 = lo + (hi - lo) * 0.618033988749895; if (Math.abs(tauAt(seg, m1, warmBest).tau[k]) > Math.abs(tauAt(seg, m2, warmBest).tau[k])) hi = m2; else lo = m1; }
      const t = (lo + hi) / 2, refined = Math.abs(tauAt(seg, t, warmBest).tau[k]), peak = Math.max(Math.abs(taus[best][k]), refined);
      if (peak > Math.abs(out[k].peak)) { out[k].peak = peak; out[k].atPeak = refined >= Math.abs(taus[best][k]) ? t : seg.t0 + best * h; }
    }
  }
  for (const k of keys) out[k].rms = Math.sqrt(sq[k] / prof.duration);
  return { kind, duration: prof.duration, joints: out, sampling: `every segment end and ${SAMPLES_PER_SEGMENT} samples a segment (${prof.segments.length} segments); the peak refined by golden section between its neighbours; RMS by Simpson's rule` };
}
