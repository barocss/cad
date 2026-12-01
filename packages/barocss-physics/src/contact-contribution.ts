import type { Vec3 } from './internal-types.js';
import { PhysicsError } from './types.js';
import { cross, scale } from './math.js';

/** Actual application operands. These are not geometric boundary witnesses. */
export interface ContactApplicationSide {
  readonly comM: Vec3;
  readonly armM: Vec3;
  readonly linearImpulseNs: Vec3;
  readonly armTorqueNms: Vec3;
}
export interface ContactApplication {
  readonly onA: ContactApplicationSide;
  readonly onB: ContactApplicationSide;
  /** Present only for the original normal-axis/scalar angular mutation. */
  readonly normalOperands?: { readonly direction: Vec3; readonly torqueAxisA: Vec3;
    readonly torqueAxisB: Vec3; readonly scalarNs: number };
}
export interface ContactContribution {
  readonly applications: readonly ContactApplication[];
}
interface BodyTotal { linearImpulseNs: Vec3; angularImpulseAboutWorldOriginNms: Vec3 }
interface PairTotal { anyNonzero: boolean; onA: BodyTotal; onB: BodyTotal }
export interface CompletedContactPair {
  readonly aId: string; readonly bId: string; readonly anyNonzero: boolean;
  readonly onA: BodyTotal; readonly onB: BodyTotal;
}
const zero = (): BodyTotal => ({ linearImpulseNs: [0, 0, 0], angularImpulseAboutWorldOriginNms: [0, 0, 0] });
const copy = (v: Vec3): Vec3 => [v[0], v[1], v[2]];
function check(v: Vec3): void {
  if (v.length !== 3 || !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
    throw new PhysicsError('NUMERIC_LIMIT', 'unsafe actual contact contribution');
  }
}
function side(com: Vec3, arm: Vec3, impulse: Vec3, torque: Vec3): ContactApplicationSide {
  check(com); check(arm); check(impulse); check(torque);
  return {
    comM: [com[0], com[1], com[2]],
    armM: [arm[0], arm[1], arm[2]],
    linearImpulseNs: [impulse[0], impulse[1], impulse[2]],
    armTorqueNms: [torque[0], torque[1], torque[2]],
  };
}
export function emptyContactContribution(): ContactContribution { return { applications: [] }; }

/** Capture before mutation. Keep each body's actual COM and arm separately. */
export function contactApplication(comA: Vec3, comB: Vec3, armA: Vec3, armB: Vec3,
  impulseOnB: Vec3): ContactContribution {
  const impulseOnA = scale(impulseOnB, -1);
  return { applications: [{ onA: side(comA, armA, impulseOnA, scale(cross(armA, impulseOnB), -1)),
    onB: side(comB, armB, impulseOnB, cross(armB, impulseOnB)) }] };
}

/** Record cross(arm,normal)*scalar, exactly the original normal operands. */
export function normalContactApplication(comA: Vec3, comB: Vec3, armA: Vec3, armB: Vec3,
  direction: Vec3, torqueAxisA: Vec3, torqueAxisB: Vec3, scalarNs: number): ContactContribution {
  const impulseOnB = scale(direction, scalarNs);
  const contribution: ContactContribution = { applications: [{
    onA: side(comA, armA, scale(impulseOnB, -1), scale(scale(torqueAxisA, scalarNs), -1)),
    onB: side(comB, armB, impulseOnB, scale(torqueAxisB, scalarNs)),
    normalOperands: { direction: copy(direction), torqueAxisA: copy(torqueAxisA),
      torqueAxisB: copy(torqueAxisB), scalarNs },
  }] };
  return contribution;
}
export function combineContactContributions(a: ContactContribution, b: ContactContribution): ContactContribution {
  return { applications: [...a.applications, ...b.applications] };
}

function accumulateSide(target: BodyTotal, applied: ContactApplicationSide): boolean {
  const com = applied.comM, arm = applied.armM, imp = applied.linearImpulseNs, trq = applied.armTorqueNms;
  check(com); check(arm); check(imp); check(trq);
  const ix = imp[0], iy = imp[1], iz = imp[2];
  const tx = trq[0], ty = trq[1], tz = trq[2];
  const nonzero = ix !== 0 || iy !== 0 || iz !== 0 || tx !== 0 || ty !== 0 || tz !== 0;
  const cx = com[0], cy = com[1], cz = com[2];
  const lin = target.linearImpulseNs;
  lin[0] += ix; lin[1] += iy; lin[2] += iz;
  const ang = target.angularImpulseAboutWorldOriginNms;
  ang[0] += (cy * iz - cz * iy) + tx;
  ang[1] += (cz * ix - cx * iz) + ty;
  ang[2] += (cx * iy - cy * ix) + tz;
  return nonzero;
}

/** Step-local storage: at most one bucket per existing solver pair, no trace. */
export class ContactPairAccumulator {
  private readonly pairs = new Map<string, PairTotal & { aId: string; bId: string }>();
  add(aId: string, bId: string, contribution: ContactContribution): void {
    const apps = contribution.applications;
    if (apps.length === 0) return;
    const key = aId + '\u0000' + bId;
    let pair = this.pairs.get(key);
    if (!pair) { pair = { aId, bId, anyNonzero: false, onA: zero(), onB: zero() }; this.pairs.set(key, pair); }
    for (let i = 0; i < apps.length; i++) {
      const application = apps[i];
      if (accumulateSide(pair.onA, application.onA)) pair.anyNonzero = true;
      if (accumulateSide(pair.onB, application.onB)) pair.anyNonzero = true;
    }
  }
  /** Validate the complete candidate ledger before World's existing commit. */
  finish(): readonly CompletedContactPair[] {
    const out: CompletedContactPair[] = [];
    for (const pair of this.pairs.values()) {
      check(pair.onA.linearImpulseNs);
      check(pair.onA.angularImpulseAboutWorldOriginNms);
      check(pair.onB.linearImpulseNs);
      check(pair.onB.angularImpulseAboutWorldOriginNms);
      out.push({
        aId: pair.aId, bId: pair.bId, anyNonzero: pair.anyNonzero,
        onA: {
          linearImpulseNs: copy(pair.onA.linearImpulseNs),
          angularImpulseAboutWorldOriginNms: copy(pair.onA.angularImpulseAboutWorldOriginNms),
        },
        onB: {
          linearImpulseNs: copy(pair.onB.linearImpulseNs),
          angularImpulseAboutWorldOriginNms: copy(pair.onB.angularImpulseAboutWorldOriginNms),
        },
      });
    }
    return out;
  }
}
