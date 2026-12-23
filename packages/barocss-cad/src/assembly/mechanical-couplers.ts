// Kinematic Mechanical Mate Couplers (`Gear`, `Rack-Pinion`, `Screw`, `Belt-Pulley`, `Cam-Follower`)
// and Higher-Pair Mates (`Width`, `Slot`) for `@barocss/cad/assembly` (#3444).
import type { AnchorMateOrientation } from '../analysis/assembly-anchors.js';
import { CadAssemblyDiagnosticCode, CadAssemblyError } from '../document/cad-assembly.js';
import type { AssemblyLimitViolation, AssemblyMate, AssemblyMateTarget } from './types.js';

const KMC_DEG2RAD = Math.PI / 180;
const KMC_RAD2DEG = 180 / Math.PI;
const KMC_CONSISTENCY_TOL = 1e-6;

export interface GearCouplerSpec {
  readonly id: string;
  readonly kind: 'gear';
  /** Revolute mate ID of the driving gear (coupler mode). */
  readonly driverMateId?: string;
  /** Revolute mate ID of the driven gear (coupler mode). */
  readonly drivenMateId?: string;
  /** Optional direct mate targets (direct gear-axis pair mode when `driverMateId` / `drivenMateId` are omitted). */
  readonly targetA?: AssemblyMateTarget;
  readonly targetB?: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation;
  /** Optional pitch radius of driving gear in mm (direct mode pitch-circle tangency). */
  readonly driverRadiusMm?: number;
  /** Optional pitch radius of driven gear in mm (direct mode pitch-circle tangency). */
  readonly drivenRadiusMm?: number;
  /** Positive transmission ratio `k = |Δθ_driven / Δθ_driver|` (or omit when providing `driverTeeth` & `drivenTeeth`). */
  readonly ratio?: number;
  /** Tooth count of the driving gear (`ratio = driverTeeth / drivenTeeth`). */
  readonly driverTeeth?: number;
  /** Tooth count of the driven gear (`ratio = driverTeeth / drivenTeeth`). */
  readonly drivenTeeth?: number;
  /** `'opposite'` (default, external spur/helical gears: `θ₂ = -k·θ₁`) or `'same'` (internal ring gear: `θ₂ = +k·θ₁`). */
  readonly direction?: 'opposite' | 'same';
  /** Constant phase offset added to driven gear angle in degrees (default: 0). */
  readonly phaseOffsetDeg?: number;
  /** Reference zero angle of driver gear in degrees (default: 0). */
  readonly driverZeroDeg?: number;
  /** Reference zero angle of driven gear in degrees (default: 0). */
  readonly drivenZeroDeg?: number;
}

export interface RackPinionCouplerSpec {
  readonly id: string;
  readonly kind: 'rack-pinion';
  /** Revolute mate ID of the pinion gear in degrees (coupler mode). */
  readonly pinionMateId?: string;
  /** Slider mate ID of the translating rack in mm (coupler mode). */
  readonly rackMateId?: string;
  /** Optional direct mate targets (direct pinion/rack mode when `pinionMateId` / `rackMateId` are omitted). */
  readonly targetA?: AssemblyMateTarget;
  readonly targetB?: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation;
  /** Pitch radius `r` in mm (`x = r · θ_rad`). */
  readonly pitchRadiusMm?: number;
  /** Pitch diameter `D = 2r` in mm (alternative to `pitchRadiusMm`). */
  readonly pitchDiameterMm?: number;
  /** Linear rack travel per full 360° pinion revolution in mm (`2πr`, alternative to `pitchRadiusMm`). */
  readonly travelPerRevMm?: number;
  /** Reverse travel sign (`x = -r · θ_rad`) when true (default: false). */
  readonly reverse?: boolean;
  /** Reference zero angle of pinion in degrees (default: 0). */
  readonly pinionZeroDeg?: number;
  /** Reference zero position of rack in mm (default: 0). */
  readonly rackZeroMm?: number;
}

export interface ScrewCouplerSpec {
  readonly id: string;
  readonly kind: 'screw';
  /** Optional revolute mate ID (joint-pair mode: couples `driverMateId` rotation to `drivenMateId` translation). */
  readonly driverMateId?: string;
  /** Optional slider mate ID (joint-pair mode). */
  readonly drivenMateId?: string;
  /** Optional direct mate targets (self-contained helical screw joint mode when `driverMateId` / `drivenMateId` are omitted). */
  readonly targetA?: AssemblyMateTarget;
  readonly targetB?: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation;
  /** Axial lead per full 360° turn for a single-start thread in mm (`Δz = starts · pitchMm · Δθ / 360`). */
  readonly pitchMm: number;
  /** Number of thread starts (default: 1; lead = `pitchMm * starts`). */
  readonly starts?: number;
  /** `'right'` (default, positive rotation advances +Z) or `'left'` (negative axial advance). */
  readonly hand?: 'right' | 'left';
  /** Base axial offset along `targetA`'s axis at zero rotation in mm (default: 0). */
  readonly axialOffsetMm?: number;
  /** Optional driven screw angle in degrees (self-contained mode). */
  readonly angleDeg?: number;
  /** Optional driven screw travel in mm (self-contained mode, converted via pitch). */
  readonly travelMm?: number;
  /** Optional angular travel limits `[minDeg, maxDeg]` (self-contained mode). */
  readonly limitsDeg?: readonly [number, number];
  /** Optional linear travel limits `[minMm, maxMm]` (self-contained mode). */
  readonly limitsMm?: readonly [number, number];
  /** Reference zero angle of driver in degrees (default: 0). */
  readonly driverZeroDeg?: number;
  /** Reference zero position of driven slider in mm (default: 0). */
  readonly drivenZeroMm?: number;
}

export interface BeltPulleyCouplerSpec {
  readonly id: string;
  readonly kind: 'belt-pulley';
  /** Revolute mate ID of the driving pulley. */
  readonly driverMateId: string;
  /** Revolute mate ID of the driven pulley. */
  readonly drivenMateId: string;
  /** Pitch radius of the driving pulley in mm. */
  readonly driverRadiusMm: number;
  /** Pitch radius of the driven pulley in mm. */
  readonly drivenRadiusMm: number;
  /** Open belt (`false`, default, same rotation direction) or crossed belt (`true`, opposite rotation direction). */
  readonly crossed?: boolean;
  /** Optional belt slip fraction in `[0, 1)` (default: 0). */
  readonly slipRatio?: number;
  /** Constant phase offset added to driven pulley angle in degrees (default: 0). */
  readonly phaseOffsetDeg?: number;
  /** Reference zero angle of driver pulley in degrees (default: 0). */
  readonly driverZeroDeg?: number;
  /** Reference zero angle of driven pulley in degrees (default: 0). */
  readonly drivenZeroDeg?: number;
}

export interface WidthCenterMateSpec {
  readonly id: string;
  readonly kind: 'width';
  /** Two opposing boundary faces/anchors on the housing/clevis defining the width span. */
  readonly widthTargets: readonly [AssemblyMateTarget, AssemblyMateTarget];
  /** Two opposing faces/anchors on the tab to center inside `widthTargets`. */
  readonly tabTargets: readonly [AssemblyMateTarget, AssemblyMateTarget];
  /** `'centered'` (default), `'dimension'` (offset from center), or `'percent'` (`0..1` across width). */
  readonly mode?: 'centered' | 'dimension' | 'percent';
  /** Signed axial offset from the exact center plane in mm (default: 0). */
  readonly offsetMm?: number;
  /** Fractional placement `[0, 1]` between `widthTargets[0]` and `widthTargets[1]` when `mode === 'percent'` (default: 0.5). */
  readonly percent?: number;
  /** Normal alignment of the centered mid-planes (default: `'aligned'`). */
  readonly orientation?: AnchorMateOrientation;
}

export interface SlotMateSpec {
  readonly id: string;
  readonly kind: 'slot';
  /** Reference frame at the center of the slot (`xAxis` = slot travel axis, `zAxis` = pin/slot normal axis). */
  readonly slotTarget: AssemblyMateTarget;
  /** Pin / follower axis target constrained to ride along the slot. */
  readonly followerTarget: AssemblyMateTarget;
  /** Total linear travel length (or arc length for curved slots) in mm; centered around 0 (`[-L/2, +L/2]`). */
  readonly slotLengthMm: number;
  /** Optional circular-arc slot centerline radius in mm (omitted = straight linear slot). */
  readonly slotRadiusMm?: number;
  /** Optional driven position along the slot centerline in mm (`0` = slot midpoint). */
  readonly positionMm?: number;
  /** Optional fractional position in `[0, 1]` along the slot (`0.5` = slot midpoint). */
  readonly fraction?: number;
  /** Axial offset along `slotTarget`'s normal axis in mm (default: 0). */
  readonly axialOffsetMm?: number;
  /** Pin orientation relative to slot normal (default: `'aligned'`). */
  readonly orientation?: AnchorMateOrientation;
  /** Optional fixed spin angle of the follower around the pin axis in degrees (default: 0). */
  readonly spinDeg?: number;
  /** Optional narrower travel limits `[minMm, maxMm]` within `[-slotLengthMm/2, +slotLengthMm/2]`. */
  readonly limitsMm?: readonly [number, number];
}

export type CamProfileSpec =
  | {
      readonly kind: 'eccentric-circle';
      /** Base circle radius in mm. */
      readonly baseRadiusMm: number;
      /** Eccentricity offset `e` in mm (`0 <= e < baseRadiusMm`). */
      readonly eccentricityMm: number;
      /** Optional roller follower radius in mm (default: 0, flat/knife-edge follower). */
      readonly rollerRadiusMm?: number;
    }
  | {
      readonly kind: 'harmonic';
      /** Total follower lift in mm. */
      readonly liftMm: number;
      /** Angular rise duration in degrees (`> 0`). */
      readonly riseDeg: number;
      /** High-dwell duration in degrees (default: 0). */
      readonly dwellHighDeg?: number;
      /** Angular return duration in degrees (`> 0`). */
      readonly returnDeg: number;
      /** Cam angle where rise begins in degrees (default: 0). */
      readonly startDeg?: number;
    }
  | {
      readonly kind: 'cycloidal';
      /** Total follower lift in mm. */
      readonly liftMm: number;
      /** Angular rise duration in degrees (`> 0`). */
      readonly riseDeg: number;
      /** High-dwell duration in degrees (default: 0). */
      readonly dwellHighDeg?: number;
      /** Angular return duration in degrees (`> 0`). */
      readonly returnDeg: number;
      /** Cam angle where rise begins in degrees (default: 0). */
      readonly startDeg?: number;
    }
  | {
      readonly kind: 'table';
      /** Sorted `[angleDeg, liftMm]` profile samples. */
      readonly points: readonly (readonly [number, number])[];
      /** Wrap angles modulo 360° (default: true). */
      readonly periodic?: boolean;
    };

export interface PathMateSpec {
  readonly id: string;
  readonly kind: 'path';
  /** Reference frame on the path carrier (`xAxis` = path tangent, `zAxis` = path normal). */
  readonly pathTarget?: AssemblyMateTarget;
  /** Follower target constrained to move along the path. */
  readonly followerTarget?: AssemblyMateTarget;
  /** Direct target aliases (`targetA` = path carrier, `targetB` = follower). */
  readonly targetA?: AssemblyMateTarget;
  readonly targetB?: AssemblyMateTarget;
  /** Optional 3D polyline waypoints in the path carrier's local frame. */
  readonly waypoints?: readonly (readonly [number, number, number])[];
  /** Total linear/arc path length in mm when `waypoints` is omitted (default: 20). */
  readonly pathLengthMm?: number;
  /** Optional circular-arc path radius in mm (omitted = straight path when `waypoints` is omitted). */
  readonly pathRadiusMm?: number;
  /** Optional driven arc-length position along the path in mm. */
  readonly positionMm?: number;
  /** Optional normalized parametric position `t` in `[0, 1]` along the path. */
  readonly parametricT?: number;
  /** Align follower frame tangent to the path (default: true). */
  readonly followTangent?: boolean;
  /** Axial offset along path normal in mm (default: 0). */
  readonly axialOffsetMm?: number;
  readonly orientation?: AnchorMateOrientation;
  readonly spinDeg?: number;
  readonly limitsMm?: readonly [number, number];
}

export interface CamFollowerMateSpec {
  readonly id: string;
  readonly kind: 'cam-follower' | 'cam';
  /** Revolute mate ID of the rotating cam in degrees (optional in standalone geometric cam contact mode). */
  readonly camMateId?: string;
  /** Slider (or oscillating revolute) mate ID of the follower driven by cam lift. */
  readonly followerMateId?: string;
  /** Optional direct follower targets when `followerMateId` is omitted. */
  readonly targetA?: AssemblyMateTarget;
  readonly targetB?: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation;
  /** Deterministic cam lift law `L(θ)` (defaults to zero/baseOffset contact when omitted in standalone mode). */
  readonly profile?: CamProfileSpec;
  /** Optional cam angle in degrees for standalone geometric cam evaluation (default: 0). */
  readonly angleDeg?: number;
  /** Base offset added to cam lift in mm (default: 0). */
  readonly baseOffsetMm?: number;
  /** Phase shift added to cam angle before evaluating `profile` in degrees (default: 0). */
  readonly phaseOffsetDeg?: number;
  /** Output multiplier applied to cam lift (default: 1). */
  readonly scaleFactor?: number;
}

export type CamMateSpec = CamFollowerMateSpec & { readonly kind: 'cam' };

export type MechanicalCouplerMate =
  | GearCouplerSpec
  | RackPinionCouplerSpec
  | ScrewCouplerSpec
  | BeltPulleyCouplerSpec
  | CamMateSpec
  | CamFollowerMateSpec;

export interface CouplerEvaluationRecord {
  readonly mateId: string;
  readonly kind: 'gear' | 'rack-pinion' | 'screw' | 'belt-pulley' | 'cam-follower' | 'cam';
  readonly driverMateId: string;
  readonly drivenMateId: string;
  readonly driverValue: number;
  readonly drivenValue: number;
  readonly residual: number;
  readonly unit: 'deg' | 'mm';
}

export interface CouplerPropagationResult {
  readonly effectiveDrives: Readonly<Record<string, number>>;
  readonly couplerRecords: readonly CouplerEvaluationRecord[];
  readonly couplerResidualMm: number;
  readonly couplerResidualRad: number;
  readonly conflictingCouplers: readonly string[];
}

export interface CouplerPropagationOptions {
  readonly clampLimits?: boolean;
  readonly limitViolations?: AssemblyLimitViolation[];
}

interface KmcEdge {
  readonly couplerId: string;
  readonly kind: CouplerEvaluationRecord['kind'];
  readonly from: string;
  readonly to: string;
  readonly unit: 'deg' | 'mm';
  readonly evaluate: (fromVal: number) => number;
  readonly affine?: { readonly slope: number; readonly intercept: number };
}

interface JointLimitInfo {
  readonly min: number;
  readonly max: number;
  readonly unit: 'deg' | 'mm';
  readonly kind: AssemblyLimitViolation['kind'];
}

function kmc_jointLimitOf(mate: AssemblyMate): JointLimitInfo | null {
  if (mate.kind === 'revolute' && mate.limitsDeg) {
    return { min: mate.limitsDeg[0], max: mate.limitsDeg[1], unit: 'deg', kind: 'revolute' };
  }
  if (mate.kind === 'slider' && mate.limitsMm) {
    return { min: mate.limitsMm[0], max: mate.limitsMm[1], unit: 'mm', kind: 'slider' };
  }
  if (mate.kind === 'slot' && Number.isFinite(mate.slotLengthMm) && mate.slotLengthMm > 0) {
    const halfLen = 0.5 * mate.slotLengthMm;
    const min = mate.limitsMm ? Math.max(-halfLen, mate.limitsMm[0]) : -halfLen;
    const max = mate.limitsMm ? Math.min(halfLen, mate.limitsMm[1]) : halfLen;
    return { min, max, unit: 'mm', kind: 'slot' };
  }
  if (mate.kind === 'path' && mate.limitsMm) {
    return { min: mate.limitsMm[0], max: mate.limitsMm[1], unit: 'mm', kind: 'path' };
  }
  if (mate.kind === 'universal' && mate.limitsDeg) {
    return { min: mate.limitsDeg[0], max: mate.limitsDeg[1], unit: 'deg', kind: 'universal' };
  }
  if (mate.kind === 'cylindrical') {
    if (mate.limitsMm) return { min: mate.limitsMm[0], max: mate.limitsMm[1], unit: 'mm', kind: 'cylindrical' };
    if (mate.limitsDeg) return { min: mate.limitsDeg[0], max: mate.limitsDeg[1], unit: 'deg', kind: 'cylindrical' };
  }
  if (mate.kind === 'screw' && !mate.driverMateId && !mate.drivenMateId && (mate.limitsDeg || mate.limitsMm)) {
    const lead = kmc_resolveScrewLeadMm(mate);
    let min = -Infinity;
    let max = Infinity;
    if (mate.limitsDeg) {
      min = Math.max(min, mate.limitsDeg[0]);
      max = Math.min(max, mate.limitsDeg[1]);
    }
    if (mate.limitsMm) {
      const a0 = (mate.limitsMm[0] / lead) * 360;
      const a1 = (mate.limitsMm[1] / lead) * 360;
      min = Math.max(min, Math.min(a0, a1));
      max = Math.min(max, Math.max(a0, a1));
    }
    if (Number.isFinite(min) || Number.isFinite(max)) {
      return { min, max, unit: 'deg', kind: 'screw' };
    }
  }
  return null;
}

function kmc_wrap360(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function kmc_resolveGearRatio(spec: GearCouplerSpec): number {
  if (spec.ratio !== undefined) {
    if (!(Number.isFinite(spec.ratio) && spec.ratio > 0)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `gear coupler "${spec.id}" ratio must be positive`);
    }
    return spec.ratio;
  }
  if (spec.driverTeeth !== undefined && spec.drivenTeeth !== undefined) {
    if (!(Number.isFinite(spec.driverTeeth) && spec.driverTeeth > 0 && Number.isFinite(spec.drivenTeeth) && spec.drivenTeeth > 0)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `gear coupler "${spec.id}" tooth counts must be positive`);
    }
    return spec.driverTeeth / spec.drivenTeeth;
  }
  throw new CadAssemblyError(
    CadAssemblyDiagnosticCode.INPUT,
    `gear coupler "${spec.id}" requires either positive ratio or driverTeeth/drivenTeeth`,
  );
}

function kmc_resolveRackRadius(spec: RackPinionCouplerSpec): number {
  let r: number | undefined;
  if (spec.pitchRadiusMm !== undefined) r = spec.pitchRadiusMm;
  else if (spec.pitchDiameterMm !== undefined) r = 0.5 * spec.pitchDiameterMm;
  else if (spec.travelPerRevMm !== undefined) r = spec.travelPerRevMm / (2 * Math.PI);
  if (r === undefined || !(Number.isFinite(r) && r > 0)) {
    throw new CadAssemblyError(
      CadAssemblyDiagnosticCode.INPUT,
      `rack-pinion coupler "${spec.id}" requires positive pitchRadiusMm, pitchDiameterMm, or travelPerRevMm`,
    );
  }
  return r;
}

export function kmc_resolveScrewLeadMm(spec: ScrewCouplerSpec): number {
  const starts = spec.starts ?? 1;
  if (!(Number.isFinite(spec.pitchMm) && spec.pitchMm > 0)) {
    throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `screw coupler "${spec.id}" pitchMm must be positive`);
  }
  if (!(Number.isFinite(starts) && starts >= 1)) {
    throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `screw coupler "${spec.id}" starts must be >= 1`);
  }
  const sign = spec.hand === 'left' ? -1 : 1;
  return sign * spec.pitchMm * starts;
}

function kmc_resolveBeltRatio(spec: BeltPulleyCouplerSpec): number {
  if (!(Number.isFinite(spec.driverRadiusMm) && spec.driverRadiusMm > 0 && Number.isFinite(spec.drivenRadiusMm) && spec.drivenRadiusMm > 0)) {
    throw new CadAssemblyError(
      CadAssemblyDiagnosticCode.INPUT,
      `belt-pulley coupler "${spec.id}" driverRadiusMm and drivenRadiusMm must be positive`,
    );
  }
  const slip = spec.slipRatio ?? 0;
  if (!(Number.isFinite(slip) && slip >= 0 && slip < 1)) {
    throw new CadAssemblyError(
      CadAssemblyDiagnosticCode.INPUT,
      `belt-pulley coupler "${spec.id}" slipRatio must be in [0, 1)`,
    );
  }
  const sign = spec.crossed ? -1 : 1;
  return sign * (1 - slip) * (spec.driverRadiusMm / spec.drivenRadiusMm);
}

/**
 * Evaluate a deterministic cam lift law `L(θ)` in mm at cam angle `angleDeg`.
 */
export function evaluateCamLiftMm(profile: CamProfileSpec, angleDeg: number): number {
  if (!Number.isFinite(angleDeg)) {
    throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, 'cam angleDeg must be finite');
  }
  switch (profile.kind) {
    case 'eccentric-circle': {
      const rBase = profile.baseRadiusMm;
      const e = profile.eccentricityMm;
      const rRoller = profile.rollerRadiusMm ?? 0;
      if (!(Number.isFinite(rBase) && rBase > 0 && Number.isFinite(e) && e >= 0 && e < rBase)) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, 'eccentric-circle cam requires 0 <= eccentricityMm < baseRadiusMm');
      }
      if (!(Number.isFinite(rRoller) && rRoller >= 0)) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, 'eccentric-circle cam rollerRadiusMm must be >= 0');
      }
      const theta = angleDeg * KMC_DEG2RAD;
      const rEff = rBase + rRoller;
      const sinT = Math.sin(theta);
      const disc = Math.max(0, rEff * rEff - (e * sinT) * (e * sinT));
      // Minimum follower center distance at θ = π is (rEff - e); lift is measured from that minimum.
      return Math.sqrt(disc) + e * Math.cos(theta) - (rEff - e);
    }

    case 'harmonic':
    case 'cycloidal': {
      const lift = profile.liftMm;
      const rise = profile.riseDeg;
      const dwell = profile.dwellHighDeg ?? 0;
      const ret = profile.returnDeg;
      if (!(Number.isFinite(lift) && Number.isFinite(rise) && rise > 0 && Number.isFinite(ret) && ret > 0 && Number.isFinite(dwell) && dwell >= 0)) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `${profile.kind} cam requires positive riseDeg and returnDeg`);
      }
      if (rise + dwell + ret > 360 + 1e-9) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `${profile.kind} cam riseDeg + dwellHighDeg + returnDeg must be <= 360`);
      }
      const phi = kmc_wrap360(angleDeg - (profile.startDeg ?? 0));
      if (phi <= rise) {
        const u = phi / rise;
        return profile.kind === 'harmonic'
          ? 0.5 * lift * (1 - Math.cos(Math.PI * u))
          : lift * (u - Math.sin(2 * Math.PI * u) / (2 * Math.PI));
      }
      if (phi <= rise + dwell) {
        return lift;
      }
      if (phi <= rise + dwell + ret) {
        const u = (phi - rise - dwell) / ret;
        return profile.kind === 'harmonic'
          ? 0.5 * lift * (1 + Math.cos(Math.PI * u))
          : lift * (1 - u + Math.sin(2 * Math.PI * u) / (2 * Math.PI));
      }
      return 0;
    }

    case 'table': {
      const pts = profile.points;
      if (pts.length < 2) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, 'table cam profile requires at least 2 [angleDeg, liftMm] points');
      }
      const periodic = profile.periodic !== false;
      const theta = periodic ? kmc_wrap360(angleDeg) : angleDeg;
      if (theta <= pts[0][0]) return pts[0][1];
      const last = pts[pts.length - 1];
      if (theta >= last[0]) {
        if (periodic && last[0] < 360 && pts[0][0] >= 0) {
          const span = (360 + pts[0][0]) - last[0];
          if (span > 1e-12) {
            const t = (theta - last[0]) / span;
            return last[1] + t * (pts[0][1] - last[1]);
          }
        }
        return last[1];
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const [a0, y0] = pts[i];
        const [a1, y1] = pts[i + 1];
        if (theta >= a0 && theta <= a1) {
          const span = a1 - a0;
          if (!(span > 1e-12)) return y0;
          const t = (theta - a0) / span;
          return y0 + t * (y1 - y0);
        }
      }
      return last[1];
    }
  }
}

export function kmc_isCouplerOnlyMate(mate: AssemblyMate): boolean {
  if (mate.kind === 'belt-pulley') {
    return true;
  }
  if (mate.kind === 'gear') {
    return Boolean(mate.driverMateId && mate.drivenMateId);
  }
  if (mate.kind === 'rack-pinion') {
    return Boolean(mate.pinionMateId && mate.rackMateId);
  }
  if (mate.kind === 'screw') {
    return Boolean(mate.driverMateId && mate.drivenMateId);
  }
  if (mate.kind === 'cam-follower' || mate.kind === 'cam') {
    return Boolean(mate.camMateId && mate.followerMateId);
  }
  return false;
}

function kmc_addEdge(adj: Map<string, KmcEdge[]>, edge: KmcEdge): void {
  const list = adj.get(edge.from);
  if (list) list.push(edge);
  else adj.set(edge.from, [edge]);
}

function kmc_seedJointValues(
  mates: readonly AssemblyMate[],
  initialDrives: Readonly<Record<string, number>>,
): Map<string, number> {
  const values = new Map<string, number>();
  // Explicit user drives always take highest priority.
  for (const [id, val] of Object.entries(initialDrives)) {
    if (Number.isFinite(val)) values.set(id, val);
  }
  // Fall back to default driven coordinates declared on base joints.
  for (const m of mates) {
    if (values.has(m.id)) continue;
    if (m.kind === 'revolute' && m.angleDeg !== undefined) {
      values.set(m.id, m.angleDeg);
    } else if (m.kind === 'slider' && m.travelMm !== undefined) {
      values.set(m.id, m.travelMm);
    } else if (m.kind === 'slot') {
      if (m.positionMm !== undefined) values.set(m.id, m.positionMm);
      else if (m.fraction !== undefined) values.set(m.id, (m.fraction - 0.5) * m.slotLengthMm);
    } else if (m.kind === 'path') {
      if (m.positionMm !== undefined) values.set(m.id, m.positionMm);
      else if (m.parametricT !== undefined) values.set(m.id, (m.parametricT - 0.5) * (m.pathLengthMm ?? 20));
    } else if (m.kind === 'universal' && m.angleDeg !== undefined) {
      values.set(m.id, m.angleDeg);
    } else if (m.kind === 'cylindrical') {
      if (m.axialOffsetMm !== undefined) values.set(m.id, m.axialOffsetMm);
      else if (m.angleDeg !== undefined) values.set(m.id, m.angleDeg);
    } else if (m.kind === 'screw' && !m.driverMateId && !m.drivenMateId) {
      if (m.angleDeg !== undefined) values.set(m.id, m.angleDeg);
      else if (m.travelMm !== undefined) {
        const lead = kmc_resolveScrewLeadMm(m);
        values.set(m.id, (m.travelMm / lead) * 360);
      }
    }
  }
  return values;
}

/**
 * Deterministically propagate kinematic drives across multi-stage mechanical mate coupler graphs
 * (`Gear`, `Rack-Pinion`, `Screw`, `Belt-Pulley`, `Cam-Follower`) and report exact coupler residuals.
 */
export function propagateKinematicCouplers(
  mates: readonly AssemblyMate[],
  initialDrives: Readonly<Record<string, number>>,
  options: CouplerPropagationOptions = {},
): CouplerPropagationResult {
  const mateById = new Map<string, AssemblyMate>();
  for (const m of mates) mateById.set(m.id, m);

  const adj = new Map<string, KmcEdge[]>();
  const affineAdj = new Map<string, KmcEdge[]>();
  const forwardEdges: KmcEdge[] = [];

  for (const m of mates) {
    if (m.kind === 'gear' && m.driverMateId && m.drivenMateId) {
      if (!mateById.has(m.driverMateId) || !mateById.has(m.drivenMateId)) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.REFERENCE,
          `gear coupler "${m.id}" references unknown mate "${!mateById.has(m.driverMateId) ? m.driverMateId : m.drivenMateId}"`,
        );
      }
      const k = kmc_resolveGearRatio(m);
      const sign = m.direction === 'same' ? 1 : -1;
      const z1 = m.driverZeroDeg ?? 0;
      const z2 = m.drivenZeroDeg ?? 0;
      const phase = m.phaseOffsetDeg ?? 0;
      const slopeF = sign * k;
      const interceptF = z2 + phase - slopeF * z1;
      const fwd: KmcEdge = {
        couplerId: m.id,
        kind: 'gear',
        from: m.driverMateId,
        to: m.drivenMateId,
        unit: 'deg',
        evaluate: (theta1) => z2 + phase + sign * k * (theta1 - z1),
        affine: { slope: slopeF, intercept: interceptF },
      };
      const rev: KmcEdge = {
        couplerId: m.id,
        kind: 'gear',
        from: m.drivenMateId,
        to: m.driverMateId,
        unit: 'deg',
        evaluate: (theta2) => z1 + (theta2 - z2 - phase) / (sign * k),
        affine: { slope: 1 / slopeF, intercept: -interceptF / slopeF },
      };
      forwardEdges.push(fwd);
      kmc_addEdge(adj, fwd);
      kmc_addEdge(adj, rev);
      kmc_addEdge(affineAdj, fwd);
      kmc_addEdge(affineAdj, rev);
    } else if (m.kind === 'rack-pinion' && m.pinionMateId && m.rackMateId) {
      if (!mateById.has(m.pinionMateId) || !mateById.has(m.rackMateId)) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.REFERENCE,
          `rack-pinion coupler "${m.id}" references unknown mate "${!mateById.has(m.pinionMateId) ? m.pinionMateId : m.rackMateId}"`,
        );
      }
      const r = kmc_resolveRackRadius(m);
      const sign = m.reverse ? -1 : 1;
      const zTheta = m.pinionZeroDeg ?? 0;
      const zRack = m.rackZeroMm ?? 0;
      const slopeF = sign * r * KMC_DEG2RAD;
      const interceptF = zRack - slopeF * zTheta;
      const fwd: KmcEdge = {
        couplerId: m.id,
        kind: 'rack-pinion',
        from: m.pinionMateId,
        to: m.rackMateId,
        unit: 'mm',
        evaluate: (thetaDeg) => zRack + sign * r * (thetaDeg - zTheta) * KMC_DEG2RAD,
        affine: { slope: slopeF, intercept: interceptF },
      };
      const rev: KmcEdge = {
        couplerId: m.id,
        kind: 'rack-pinion',
        from: m.rackMateId,
        to: m.pinionMateId,
        unit: 'deg',
        evaluate: (xMm) => zTheta + ((xMm - zRack) / (sign * r)) * KMC_RAD2DEG,
        affine: { slope: 1 / slopeF, intercept: -interceptF / slopeF },
      };
      forwardEdges.push(fwd);
      kmc_addEdge(adj, fwd);
      kmc_addEdge(adj, rev);
      kmc_addEdge(affineAdj, fwd);
      kmc_addEdge(affineAdj, rev);
    } else if (m.kind === 'screw' && m.driverMateId && m.drivenMateId) {
      if (!mateById.has(m.driverMateId) || !mateById.has(m.drivenMateId)) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.REFERENCE,
          `screw coupler "${m.id}" references unknown mate "${!mateById.has(m.driverMateId) ? m.driverMateId : m.drivenMateId}"`,
        );
      }
      const lead = kmc_resolveScrewLeadMm(m);
      const zTheta = m.driverZeroDeg ?? 0;
      const zPos = m.drivenZeroMm ?? 0;
      const slopeF = lead / 360;
      const interceptF = zPos - slopeF * zTheta;
      const fwd: KmcEdge = {
        couplerId: m.id,
        kind: 'screw',
        from: m.driverMateId,
        to: m.drivenMateId,
        unit: 'mm',
        evaluate: (thetaDeg) => zPos + lead * ((thetaDeg - zTheta) / 360),
        affine: { slope: slopeF, intercept: interceptF },
      };
      const rev: KmcEdge = {
        couplerId: m.id,
        kind: 'screw',
        from: m.drivenMateId,
        to: m.driverMateId,
        unit: 'deg',
        evaluate: (zMm) => zTheta + ((zMm - zPos) / lead) * 360,
        affine: { slope: 1 / slopeF, intercept: -interceptF / slopeF },
      };
      forwardEdges.push(fwd);
      kmc_addEdge(adj, fwd);
      kmc_addEdge(adj, rev);
      kmc_addEdge(affineAdj, fwd);
      kmc_addEdge(affineAdj, rev);
    } else if (m.kind === 'belt-pulley') {
      if (!mateById.has(m.driverMateId) || !mateById.has(m.drivenMateId)) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.REFERENCE,
          `belt-pulley coupler "${m.id}" references unknown mate "${!mateById.has(m.driverMateId) ? m.driverMateId : m.drivenMateId}"`,
        );
      }
      const signedRatio = kmc_resolveBeltRatio(m);
      const z1 = m.driverZeroDeg ?? 0;
      const z2 = m.drivenZeroDeg ?? 0;
      const phase = m.phaseOffsetDeg ?? 0;
      const slopeF = signedRatio;
      const interceptF = z2 + phase - slopeF * z1;
      const fwd: KmcEdge = {
        couplerId: m.id,
        kind: 'belt-pulley',
        from: m.driverMateId,
        to: m.drivenMateId,
        unit: 'deg',
        evaluate: (theta1) => z2 + phase + signedRatio * (theta1 - z1),
        affine: { slope: slopeF, intercept: interceptF },
      };
      const rev: KmcEdge = {
        couplerId: m.id,
        kind: 'belt-pulley',
        from: m.drivenMateId,
        to: m.driverMateId,
        unit: 'deg',
        evaluate: (theta2) => z1 + (theta2 - z2 - phase) / signedRatio,
        affine: { slope: 1 / slopeF, intercept: -interceptF / slopeF },
      };
      forwardEdges.push(fwd);
      kmc_addEdge(adj, fwd);
      kmc_addEdge(adj, rev);
      kmc_addEdge(affineAdj, fwd);
      kmc_addEdge(affineAdj, rev);
    } else if ((m.kind === 'cam-follower' || m.kind === 'cam') && m.camMateId && m.followerMateId) {
      if (!mateById.has(m.camMateId) || !mateById.has(m.followerMateId)) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.REFERENCE,
          `${m.kind} mate "${m.id}" references unknown mate "${!mateById.has(m.camMateId) ? m.camMateId : m.followerMateId}"`,
        );
      }
      if (!m.profile) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `${m.kind} coupler "${m.id}" requires a cam profile`);
      }
      const baseOff = m.baseOffsetMm ?? 0;
      const phase = m.phaseOffsetDeg ?? 0;
      const scaleFactor = m.scaleFactor ?? 1;
      const profile = m.profile;
      const fwd: KmcEdge = {
        couplerId: m.id,
        kind: m.kind,
        from: m.camMateId,
        to: m.followerMateId,
        unit: 'mm',
        evaluate: (thetaDeg) => baseOff + scaleFactor * evaluateCamLiftMm(profile, thetaDeg + phase),
      };
      forwardEdges.push(fwd);
      kmc_addEdge(adj, fwd);
    }
  }

  const values = kmc_seedJointValues(mates, initialDrives);
  const queue: string[] = Array.from(values.keys());
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    const curVal = values.get(cur)!;
    const edges = adj.get(cur);
    if (!edges) continue;
    for (const edge of edges) {
      if (!values.has(edge.to)) {
        values.set(edge.to, edge.evaluate(curVal));
        queue.push(edge.to);
      }
    }
  }

  // Solve undriven connected components in the affine coupler graph (#5166) so contradictory
  // undriven coupler loops (e.g. two conflicting gear couplers between j1 and j2 with no drives)
  // are never silently skipped during residual and conflict evaluation.
  const cycleConflictingCouplers = new Set<string>();
  const unseededVisited = new Set<string>();
  const collectPathCouplers = (
    nodeA: string,
    nodeB: string,
    parentMap: ReadonlyMap<string, { readonly parent: string; readonly couplerId: string }>,
  ): string[] => {
    const ancA = new Set<string>();
    let cur: string | undefined = nodeA;
    while (cur !== undefined) {
      ancA.add(cur);
      cur = parentMap.get(cur)?.parent;
    }
    let lca: string | undefined = nodeB;
    const couplers: string[] = [];
    while (lca !== undefined && !ancA.has(lca)) {
      const p = parentMap.get(lca);
      if (!p) break;
      couplers.push(p.couplerId);
      lca = p.parent;
    }
    cur = nodeA;
    while (cur !== undefined && cur !== lca) {
      const p = parentMap.get(cur);
      if (!p) break;
      couplers.push(p.couplerId);
      cur = p.parent;
    }
    return couplers;
  };

  for (const root of affineAdj.keys()) {
    if (values.has(root) || unseededVisited.has(root)) continue;
    const affineMap = new Map<string, { readonly slope: number; readonly intercept: number }>([
      [root, { slope: 1, intercept: 0 }],
    ]);
    const parentMap = new Map<string, { readonly parent: string; readonly couplerId: string }>();
    const compNodes: string[] = [root];
    unseededVisited.add(root);

    let fixedRoot: number | null = null;
    let fixedRootCouplers: string[] = [];

    for (let q = 0; q < compNodes.length; q++) {
      const u = compNodes[q];
      const au = affineMap.get(u)!;
      for (const e of affineAdj.get(u) ?? []) {
        if (!e.affine || values.has(e.to)) continue;
        const nextSlope = e.affine.slope * au.slope;
        const nextIntercept = e.affine.slope * au.intercept + e.affine.intercept;
        const existing = affineMap.get(e.to);
        if (!existing) {
          affineMap.set(e.to, { slope: nextSlope, intercept: nextIntercept });
          parentMap.set(e.to, { parent: u, couplerId: e.couplerId });
          unseededVisited.add(e.to);
          compNodes.push(e.to);
        } else {
          // Cycle equation: (existing.slope - nextSlope) * v_root = nextIntercept - existing.intercept
          const a = existing.slope - nextSlope;
          const b = nextIntercept - existing.intercept;
          const tol = e.unit === 'mm' ? KMC_CONSISTENCY_TOL : KMC_CONSISTENCY_TOL * KMC_RAD2DEG;
          if (Math.abs(a) <= 1e-12) {
            if (Math.abs(b) > tol) {
              cycleConflictingCouplers.add(e.couplerId);
              for (const cid of collectPathCouplers(u, e.to, parentMap)) {
                cycleConflictingCouplers.add(cid);
              }
            }
          } else {
            const candidateRoot = b / a;
            const cycleCouplers = [e.couplerId, ...collectPathCouplers(u, e.to, parentMap)];
            if (fixedRoot === null) {
              fixedRoot = candidateRoot;
              fixedRootCouplers = cycleCouplers;
            } else if (Math.abs(candidateRoot - fixedRoot) > tol) {
              for (const cid of fixedRootCouplers) cycleConflictingCouplers.add(cid);
              for (const cid of cycleCouplers) cycleConflictingCouplers.add(cid);
            }
          }
        }
      }
    }

    const vRoot = fixedRoot ?? 0;
    const newlySeeded: string[] = [];
    for (const id of compNodes) {
      const af = affineMap.get(id)!;
      values.set(id, af.slope * vRoot + af.intercept);
      newlySeeded.push(id);
    }
    // Propagate newly solved component values into any downstream non-affine (cam-follower) couplers.
    let nsHead = 0;
    while (nsHead < newlySeeded.length) {
      const cur = newlySeeded[nsHead++];
      const curVal = values.get(cur)!;
      for (const edge of adj.get(cur) ?? []) {
        if (!values.has(edge.to)) {
          values.set(edge.to, edge.evaluate(curVal));
          newlySeeded.push(edge.to);
        }
      }
    }
  }

  // When clampLimits is enabled on a coupled mechanism, intersect all joint limits across each
  // invertible affine coupler component (gear, rack-pinion, screw, belt-pulley) so clamping
  // preserves exact transmission ratios instead of silently breaking them (#4405).
  if (options.clampLimits === true && forwardEdges.length > 0) {
    const violations = options.limitViolations;
    const limitById = new Map<string, JointLimitInfo>();
    for (const id of values.keys()) {
      const mate = mateById.get(id);
      if (!mate) continue;
      const lim = kmc_jointLimitOf(mate);
      if (!lim) continue;
      limitById.set(id, lim);
      const val = values.get(id)!;
      if (val < lim.min - 1e-9 || val > lim.max + 1e-9) {
        violations?.push({ mateId: id, kind: lim.kind, value: val, min: lim.min, max: lim.max, unit: lim.unit });
      }
    }

    const visited = new Set<string>();
    for (const startId of values.keys()) {
      if (visited.has(startId)) continue;
      const comp: string[] = [startId];
      visited.add(startId);
      for (let q = 0; q < comp.length; q++) {
        const u = comp[q];
        for (const e of affineAdj.get(u) ?? []) {
          if (values.has(e.to) && !visited.has(e.to)) {
            visited.add(e.to);
            comp.push(e.to);
          }
        }
      }
      if (comp.length < 2) {
        const lim = limitById.get(startId);
        if (lim) {
          const v = values.get(startId)!;
          if (v < lim.min - 1e-9 || v > lim.max + 1e-9) {
            values.set(startId, Math.max(lim.min, Math.min(lim.max, v)));
          }
        }
        continue;
      }

      // Check whether any joint in this affine component violates its limit.
      const anyViolation = comp.some(id => {
        const lim = limitById.get(id);
        if (!lim) return false;
        const v = values.get(id)!;
        return v < lim.min - 1e-9 || v > lim.max + 1e-9;
      });
      if (!anyViolation) continue;

      // Prefer an explicitly driven joint as root of the affine parameterization.
      const root = comp.find(id => Object.prototype.hasOwnProperty.call(initialDrives, id) && Number.isFinite(initialDrives[id])) ?? comp[0];
      const affineMap = new Map<string, { slope: number; intercept: number }>([[root, { slope: 1, intercept: 0 }]]);
      let affineConsistent = true;
      const bfs: string[] = [root];
      for (let q = 0; q < bfs.length; q++) {
        const u = bfs[q];
        const au = affineMap.get(u)!;
        for (const e of affineAdj.get(u) ?? []) {
          if (!e.affine || !values.has(e.to)) continue;
          const nextSlope = e.affine.slope * au.slope;
          const nextIntercept = e.affine.slope * au.intercept + e.affine.intercept;
          const existing = affineMap.get(e.to);
          if (!existing) {
            affineMap.set(e.to, { slope: nextSlope, intercept: nextIntercept });
            bfs.push(e.to);
          } else {
            const curR = values.get(root)!;
            const vA = existing.slope * curR + existing.intercept;
            const vB = nextSlope * curR + nextIntercept;
            const tol = e.unit === 'mm' ? KMC_CONSISTENCY_TOL : KMC_CONSISTENCY_TOL * KMC_RAD2DEG;
            if (Math.abs(vA - vB) > tol) affineConsistent = false;
          }
        }
      }
      // Also check that pre-clamp values agreed with the affine chain (not conflicting multi-drives).
      if (affineConsistent) {
        const curR = values.get(root)!;
        for (const id of comp) {
          const af = affineMap.get(id);
          if (!af) continue;
          const expected = af.slope * curR + af.intercept;
          const lim = limitById.get(id);
          const tol = lim?.unit === 'mm' ? KMC_CONSISTENCY_TOL : KMC_CONSISTENCY_TOL * KMC_RAD2DEG;
          if (Math.abs(values.get(id)! - expected) > tol) {
            affineConsistent = false;
            break;
          }
        }
      }

      // Back-propagate every joint's limit interval onto `root`.
      let loR = -Infinity;
      let hiR = Infinity;
      for (const id of comp) {
        const lim = limitById.get(id);
        const af = affineMap.get(id);
        if (!lim || !af || Math.abs(af.slope) <= 1e-15) continue;
        const t0 = (lim.min - af.intercept) / af.slope;
        const t1 = (lim.max - af.intercept) / af.slope;
        loR = Math.max(loR, Math.min(t0, t1));
        hiR = Math.min(hiR, Math.max(t0, t1));
      }

      if (affineConsistent && loR <= hiR + 1e-9) {
        const clampedRoot = loR > hiR
          ? 0.5 * (loR + hiR)
          : Math.max(loR, Math.min(hiR, values.get(root)!));
        for (const id of comp) {
          const af = affineMap.get(id);
          if (!af) continue;
          let v = af.slope * clampedRoot + af.intercept;
          const lim = limitById.get(id);
          if (lim) {
            if (v < lim.min && lim.min - v <= 1e-6) v = lim.min;
            else if (v > lim.max && v - lim.max <= 1e-6) v = lim.max;
          }
          values.set(id, v);
        }
      } else {
        // Incompatible coupled limits (empty common feasible interval) or conflicting drives:
        // clamp each joint independently so post-clamp coupler residual & conflict are reported accurately.
        for (const id of comp) {
          const lim = limitById.get(id);
          if (!lim) continue;
          const v = values.get(id)!;
          values.set(id, Math.max(lim.min, Math.min(lim.max, v)));
        }
      }
    }

    // Re-evaluate downstream non-affine cam-followers after affine clamping, then clamp their limits.
    for (const edge of forwardEdges) {
      if (edge.affine) continue;
      const dVal = values.get(edge.from);
      if (dVal === undefined) continue;
      if (!Object.prototype.hasOwnProperty.call(initialDrives, edge.to)) {
        let targetVal = edge.evaluate(dVal);
        const lim = limitById.get(edge.to);
        if (lim && (targetVal < lim.min - 1e-9 || targetVal > lim.max + 1e-9)) {
          targetVal = Math.max(lim.min, Math.min(lim.max, targetVal));
        }
        values.set(edge.to, targetVal);
      }
    }
  }

  // Evaluate residuals across all forward coupler relations.
  const couplerRecords: CouplerEvaluationRecord[] = [];
  const conflictingSet = new Set<string>(cycleConflictingCouplers);
  let couplerResidualMm = 0;
  let couplerResidualRad = 0;

  for (const edge of forwardEdges) {
    const dVal = values.get(edge.from);
    const tVal = values.get(edge.to);
    if (dVal === undefined || tVal === undefined) continue;
    const expected = edge.evaluate(dVal);
    const diff = Math.abs(tVal - expected);
    couplerRecords.push({
      mateId: edge.couplerId,
      kind: edge.kind,
      driverMateId: edge.from,
      drivenMateId: edge.to,
      driverValue: dVal,
      drivenValue: tVal,
      residual: diff,
      unit: edge.unit,
    });
    if (edge.unit === 'mm') {
      if (diff > couplerResidualMm) couplerResidualMm = diff;
      if (diff > KMC_CONSISTENCY_TOL) conflictingSet.add(edge.couplerId);
    } else {
      const diffRad = diff * KMC_DEG2RAD;
      if (diffRad > couplerResidualRad) couplerResidualRad = diffRad;
      if (diffRad > KMC_CONSISTENCY_TOL) conflictingSet.add(edge.couplerId);
    }
  }

  const effectiveDrives: Record<string, number> = {};
  for (const [k, v] of values) effectiveDrives[k] = v;

  return {
    effectiveDrives,
    couplerRecords,
    couplerResidualMm,
    couplerResidualRad,
    conflictingCouplers: Array.from(conflictingSet),
  };
}
