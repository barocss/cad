import { circleOriginProfile as circleLoop } from './profile-helpers.js';
// Anchored Standard Mechanical Parts (#3363).
// Wraps standard mechanical part generators (stepped shafts, radial ball bearings,
// involute spur/helical gears, compression springs, ISO 4017 hex bolts, ISO 4032 hex nuts,
// shaft collars, and hex standoffs) with deterministic Named Part Anchors (`PartAnchor3D`)
// so developers and AI agents can assemble multi-part drivetrains semantically via
// `placeByAnchor` / `solveAnchoredAssembly` without manual XYZ transforms.
import {
  booleanAnalytic,
  brepEnclosingBounds,
  checkBrep,
  createAnchoredPart,
  definePartAnchor,
  extrudeProfileWithHoles,
  type AnchoredPart,
  type PartAnchor3D,
  type Point,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad';
import { bearingEnvelope, type BearingRow } from './bearing.js';
import { spurGear, type SpurGearReport, type SpurGearSpec } from './gear.js';
import { buildHexStandoff, type HexStandoffResult, type HexStandoffSpec } from './hex-standoff.js';
import { hasOwnKey } from './part-validation.js';
import { buildShaftCollar, type ShaftCollarSpec } from './shaft-collar.js';
import { shaftSolid, type ShaftReport, type ShaftSpec } from './shaft.js';
import { compressionSpring, type SpringReport, type SpringSpec } from './spring.js';

// ---------------------------------------------------------------------------
// Frozen Standard Reference Tables
// ---------------------------------------------------------------------------

/** Nominal ISO 15 / 6000 & 6200 series single-row radial ball bearing envelopes (mm). */
export const STANDARD_RADIAL_BALL_BEARINGS: Readonly<Record<string, BearingRow>> = Object.freeze({
  '6002': Object.freeze({ id: '6002', designation: '6002', bore: 15, outside: 32, width: 9, chamfer: 0.3, daMin: 17, DaMax: 30, raMax: 0.3, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6004': Object.freeze({ id: '6004', designation: '6004', bore: 20, outside: 42, width: 12, chamfer: 0.6, daMin: 23.2, DaMax: 38.8, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6202': Object.freeze({ id: '6202', designation: '6202', bore: 15, outside: 35, width: 11, chamfer: 0.6, daMin: 19, DaMax: 31, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6203': Object.freeze({ id: '6203', designation: '6203', bore: 17, outside: 40, width: 12, chamfer: 0.6, daMin: 21, DaMax: 36, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6204': Object.freeze({ id: '6204', designation: '6204', bore: 20, outside: 47, width: 14, chamfer: 1.0, daMin: 25, DaMax: 42, raMax: 1.0, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6205': Object.freeze({ id: '6205', designation: '6205', bore: 25, outside: 52, width: 15, chamfer: 1.0, daMin: 30, DaMax: 47, raMax: 1.0, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6206': Object.freeze({ id: '6206', designation: '6206', bore: 30, outside: 62, width: 16, chamfer: 1.0, daMin: 35, DaMax: 57, raMax: 1.0, source: 'ISO 15:2017 nominal envelope dimensions' }),
});

export interface IsoHexFastenerRow {
  readonly designation: string;
  readonly nominalDiameter: number;
  readonly pitch: number;
  readonly acrossFlats: number;
  readonly headHeight: number;
  readonly nutHeight: number;
}

/** Nominal ISO 4017 hex bolt & ISO 4032 hex nut dimensions (mm). */
export const ISO_METRIC_HEX_FASTENERS: Readonly<Record<string, IsoHexFastenerRow>> = Object.freeze({
  M3: Object.freeze({ designation: 'M3', nominalDiameter: 3, pitch: 0.5, acrossFlats: 5.5, headHeight: 2.0, nutHeight: 2.4 }),
  M4: Object.freeze({ designation: 'M4', nominalDiameter: 4, pitch: 0.7, acrossFlats: 7.0, headHeight: 2.8, nutHeight: 3.2 }),
  M5: Object.freeze({ designation: 'M5', nominalDiameter: 5, pitch: 0.8, acrossFlats: 8.0, headHeight: 3.5, nutHeight: 4.7 }),
  M6: Object.freeze({ designation: 'M6', nominalDiameter: 6, pitch: 1.0, acrossFlats: 10.0, headHeight: 4.0, nutHeight: 5.2 }),
  M8: Object.freeze({ designation: 'M8', nominalDiameter: 8, pitch: 1.25, acrossFlats: 13.0, headHeight: 5.3, nutHeight: 6.8 }),
  M10: Object.freeze({ designation: 'M10', nominalDiameter: 10, pitch: 1.5, acrossFlats: 16.0, headHeight: 6.4, nutHeight: 8.4 }),
  M12: Object.freeze({ designation: 'M12', nominalDiameter: 12, pitch: 1.75, acrossFlats: 18.0, headHeight: 7.5, nutHeight: 10.8 }),
  M16: Object.freeze({ designation: 'M16', nominalDiameter: 16, pitch: 2.0, acrossFlats: 24.0, headHeight: 10.0, nutHeight: 14.8 }),
  M20: Object.freeze({ designation: 'M20', nominalDiameter: 20, pitch: 2.5, acrossFlats: 30.0, headHeight: 12.5, nutHeight: 18.0 }),
});

const POS_X: Point = [1, 0, 0];
const POS_Z: Point = [0, 0, 1];
const NEG_Z: Point = [0, 0, -1];

function hexLoop(acrossFlats: number): ProfileSegmentInput[] {
  const circumRadius = acrossFlats / Math.sqrt(3);
  return Array.from({ length: 6 }, (_, i) => {
    const theta = (i * Math.PI) / 3;
    return { kind: 'line' as const, start: [circumRadius * Math.cos(theta), circumRadius * Math.sin(theta)] as XY };
  });
}

function resolveFastenerDims(nominalDiameter: number, acrossFlats?: number, headHeight?: number, nutHeight?: number): {
  readonly s: number;
  readonly k: number;
  readonly m: number;
} {
  if (!Number.isFinite(nominalDiameter) || nominalDiameter <= 0) {
    throw new RangeError(`nominalDiameter must be a positive finite number (got ${nominalDiameter})`);
  }
  const key = `M${nominalDiameter}`;
  const row = hasOwnKey(ISO_METRIC_HEX_FASTENERS, key) ? ISO_METRIC_HEX_FASTENERS[key] : undefined;
  const s = acrossFlats ?? row?.acrossFlats ?? Number((nominalDiameter * 1.65).toFixed(2));
  const k = headHeight ?? row?.headHeight ?? Number((nominalDiameter * 0.65).toFixed(2));
  const m = nutHeight ?? row?.nutHeight ?? Number((nominalDiameter * 0.85).toFixed(2));
  if (!Number.isFinite(s) || !(s > nominalDiameter)) {
    throw new RangeError(`acrossFlats (${s} mm) must be finite and exceed nominalDiameter (${nominalDiameter} mm)`);
  }
  if (!Number.isFinite(k) || !(k > 0) || !Number.isFinite(m) || !(m > 0)) {
    throw new RangeError('headHeight and nutHeight must be positive finite numbers');
  }
  return { s, k, m };
}

// ---------------------------------------------------------------------------
// 1. Anchored Stepped Shaft
// ---------------------------------------------------------------------------

export interface ShaftAxialEndBoreSpec {
  readonly end: 'start' | 'end';
  readonly diameter: number;
  readonly depth: number;
}

export interface AnchoredShaftOptions {
  readonly id?: string;
  /** Optional coaxial end bore (e.g. tapped retaining-bolt bore on shaft end). */
  readonly axialEndBore?: ShaftAxialEndBoreSpec;
}

export interface AnchoredShaftPart extends AnchoredPart {
  readonly report: ShaftReport;
}

/**
 * Builds a stepped shaft B-rep with semantic Named Part Anchors:
 * - `end_start`, `end_end`, `axis_center`
 * - `step_<k>_start`, `step_<k>_mid`, `step_<k>_end` for every step `k` (1-based)
 * - `shaft_shoulder_<k>` (plus `shaft_shoulder` alias for shoulder 1), with `zAxis` pointing
 *   out of the shoulder face into the smaller step so `'opposed'` mates seat bearings/gears flush.
 */
export function createAnchoredShaft(spec: ShaftSpec, options: AnchoredShaftOptions = {}): AnchoredShaftPart {
  const id = options.id?.trim() || 'shaft';
  const built = shaftSolid(spec, { id });
  let brep = built.brep;
  const report = built.report;

  if (options.axialEndBore) {
    const { end, diameter, depth } = options.axialEndBore;
    if (end !== 'start' && end !== 'end') {
      throw new RangeError(`axialEndBore.end must be 'start' or 'end' (got ${String(end)})`);
    }
    if (!Number.isFinite(diameter) || diameter <= 0 || !Number.isFinite(depth) || depth <= 0) {
      throw new RangeError('axialEndBore diameter and depth must be positive finite numbers');
    }
    if (depth >= report.length) {
      throw new RangeError(
        `axialEndBore depth (${depth} mm) must be strictly less than total shaft length (${report.length} mm)`,
      );
    }
    const boreStart = end === 'start' ? 0 : report.length - depth;
    const boreEnd = end === 'start' ? depth : report.length;
    const eps = 1e-9;
    for (const step of report.steps) {
      // Check every step penetrated or reached at the shoulder by the bore interval [boreStart, boreEnd] (#3802).
      if (step.to > boreStart - eps && step.from < boreEnd + eps) {
        if (diameter >= step.diameter - 0.5) {
          throw new RangeError(
            `axialEndBore diameter (${diameter} mm) at depth ${depth} mm exceeds safe wall of shaft step #${step.index} (Ø${step.diameter} mm, [${step.from}, ${step.to}] mm)`,
          );
        }
      }
    }
    const overshoot = 2;
    const from = end === 'start' ? -overshoot : report.length - depth;
    const cutter = extrudeProfileWithHoles({
      id: `${id}_axial_bore`,
      outer: circleLoop(diameter / 2),
      from,
      height: depth + overshoot,
    });
    brep = booleanAnalytic(brep, cutter, 'difference');
  }

  const anchors: PartAnchor3D[] = [
    definePartAnchor({ name: 'end_start', origin: [0, 0, 0], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: report.steps[0].diameter / 2 }),
    definePartAnchor({ name: 'end_end', origin: [0, 0, report.length], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: report.steps[report.steps.length - 1].diameter / 2 }),
    definePartAnchor({ name: 'axis_center', origin: [0, 0, report.length / 2], zAxis: POS_Z, xAxis: POS_X, kind: 'explicit' }),
  ];

  for (const step of report.steps) {
    const r = step.diameter / 2;
    anchors.push(
      definePartAnchor({ name: `step_${step.index}_start`, origin: [0, 0, step.from], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: r }),
      definePartAnchor({ name: `step_${step.index}_mid`, origin: [0, 0, (step.from + step.to) / 2], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: r }),
      definePartAnchor({ name: `step_${step.index}_end`, origin: [0, 0, step.to], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: r }),
    );
  }

  for (const sh of report.shoulders) {
    // Outward normal of the shoulder annulus points toward the smaller-diameter step.
    const outward = sh.after < sh.before ? POS_Z : NEG_Z;
    const seatRadius = Math.min(sh.before, sh.after) / 2;
    const shoulderAnchor = definePartAnchor({
      name: `shaft_shoulder_${sh.index}`,
      origin: [0, 0, sh.at],
      zAxis: outward,
      xAxis: POS_X,
      kind: 'face-planar',
      radius: seatRadius,
    });
    anchors.push(shoulderAnchor);
    if (sh.index === 1) {
      anchors.push(
        definePartAnchor({
          name: 'shaft_shoulder',
          origin: [0, 0, sh.at],
          zAxis: outward,
          xAxis: POS_X,
          kind: 'face-planar',
          radius: seatRadius,
        }),
      );
    }
  }

  const part = createAnchoredPart(id, brep, anchors);
  return { ...part, report };
}

// ---------------------------------------------------------------------------
// 2. Anchored Radial Ball Bearing
// ---------------------------------------------------------------------------

export interface AnchoredBearingPart extends AnchoredPart {
  readonly row: BearingRow;
}

/**
 * Builds a rolling bearing envelope B-rep with Named Part Anchors:
 * - `bore_center` (mid-plane axis, `zAxis: +Z`, `radius: bore/2`)
 * - `mount_face_a` (`z = 0`, outward `-Z`)
 * - `mount_face_b` (`z = width`, outward `+Z`)
 * - `outer_center` (mid-plane axis, `radius: outside/2`)
 */
export function createAnchoredBearing(
  rowOrDesignation: BearingRow | keyof typeof STANDARD_RADIAL_BALL_BEARINGS,
  options: { readonly id?: string } = {},
): AnchoredBearingPart {
  const row = typeof rowOrDesignation === 'string'
    ? (hasOwnKey(STANDARD_RADIAL_BALL_BEARINGS, rowOrDesignation)
      ? STANDARD_RADIAL_BALL_BEARINGS[rowOrDesignation]
      : undefined)
    : rowOrDesignation;
  if (!row) {
    throw new RangeError(`Unknown standard bearing designation "${String(rowOrDesignation)}" (available: ${Object.keys(STANDARD_RADIAL_BALL_BEARINGS).join(', ')})`);
  }
  const id = options.id?.trim() || `bearing_${row.id}`;
  const brep = bearingEnvelope(row, id);
  const halfW = row.width / 2;
  const part = createAnchoredPart(id, brep, [
    definePartAnchor({ name: 'bore_center', origin: [0, 0, halfW], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: row.bore / 2 }),
    definePartAnchor({ name: 'mount_face_a', origin: [0, 0, 0], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: row.bore / 2 }),
    definePartAnchor({ name: 'mount_face_b', origin: [0, 0, row.width], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: row.bore / 2 }),
    definePartAnchor({ name: 'outer_center', origin: [0, 0, halfW], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: row.outside / 2 }),
  ]);
  return { ...part, row };
}

// ---------------------------------------------------------------------------
// 3. Anchored Spur / Helical Gear
// ---------------------------------------------------------------------------

export interface AnchoredGearPart extends AnchoredPart {
  readonly report: SpurGearReport;
}

/**
 * Builds an exact involute spur or helical gear B-rep with Named Part Anchors:
 * - `bore_center` (mid-plane axis, `radius: boreDiameter/2`)
 * - `mount_face_a` (`z = 0`, outward `-Z`)
 * - `mount_face_b` (`z = faceWidth`, outward `+Z`)
 * - `pitch_axis` (mid-plane axis, `radius: referenceDiameter/2`)
 * - `pitch_point` (pitch circle point at `[r_pitch, 0, faceWidth/2]`, `zAxis: +X`, for direct gear-to-gear mating)
 */
export function createAnchoredSpurGear(spec: SpurGearSpec, options: { readonly id?: string } = {}): AnchoredGearPart {
  const id = options.id?.trim() || 'spur_gear';
  const { brep, report } = spurGear(spec, { id });
  const halfB = spec.faceWidth / 2;
  const pitchR = report.dimensions.referenceDiameter / 2;
  const boreR = (spec.boreDiameter ?? 0) / 2;

  const part = createAnchoredPart(id, brep, [
    definePartAnchor({ name: 'bore_center', origin: [0, 0, halfB], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: boreR }),
    definePartAnchor({ name: 'mount_face_a', origin: [0, 0, 0], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: boreR }),
    definePartAnchor({ name: 'mount_face_b', origin: [0, 0, spec.faceWidth], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: boreR }),
    definePartAnchor({ name: 'pitch_axis', origin: [0, 0, halfB], zAxis: POS_Z, xAxis: POS_X, kind: 'explicit', radius: pitchR }),
    definePartAnchor({ name: 'pitch_point', origin: [pitchR, 0, halfB], zAxis: POS_X, xAxis: POS_Z, kind: 'explicit', radius: pitchR }),
  ]);
  return { ...part, report };
}

// ---------------------------------------------------------------------------
// 4. Anchored Compression Spring
// ---------------------------------------------------------------------------

export interface AnchoredCompressionSpringPart extends AnchoredPart {
  readonly report: SpringReport;
}

/**
 * Builds a helical compression spring B-rep with Named Part Anchors:
 * - `mount_face_a` (bottom seat at `zMin`, outward `-Z`)
 * - `mount_face_b` (top seat at `zMax`, outward `+Z`)
 * - `bore_center` & `spring_axis` (mid-plane axis, `radius: innerDiameter / 2`)
 */
export function createAnchoredCompressionSpring(
  spec: SpringSpec,
  options: { readonly id?: string } = {},
): AnchoredCompressionSpringPart {
  const id = options.id?.trim() || 'compression_spring';
  const { brep, report } = compressionSpring(spec, { id });
  const bounds = brepEnclosingBounds(brep);
  const minZ = bounds.min[2];
  const maxZ = bounds.max[2];
  const midZ = (minZ + maxZ) / 2;
  const meanDiameter = report.dimensions.meanDiameter;
  const innerR = Math.max(0, report.dimensions.innerDiameter / 2);

  const part = createAnchoredPart(id, brep, [
    definePartAnchor({ name: 'mount_face_a', origin: [0, 0, minZ], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: innerR }),
    definePartAnchor({ name: 'mount_face_b', origin: [0, 0, maxZ], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: innerR }),
    definePartAnchor({ name: 'bore_center', origin: [0, 0, midZ], zAxis: POS_Z, xAxis: POS_X, kind: 'explicit', radius: innerR }),
    definePartAnchor({ name: 'spring_axis', origin: [0, 0, midZ], zAxis: POS_Z, xAxis: POS_X, kind: 'explicit', radius: meanDiameter / 2 }),
  ]);
  return { ...part, report };
}

// ---------------------------------------------------------------------------
// 5. Anchored ISO 4017 Hex Bolt & ISO 4032 Hex Nut
// ---------------------------------------------------------------------------

export interface HexBoltSpec {
  readonly id?: string;
  /** Nominal thread/shank diameter in mm (e.g. 6, 8, 10). */
  readonly nominalDiameter: number;
  /** Under-head shank length in mm. */
  readonly length: number;
  /** Hex head width across flats (defaults to ISO 4017). */
  readonly acrossFlats?: number;
  /** Hex head height (defaults to ISO 4017). */
  readonly headHeight?: number;
}

export interface AnchoredHexBoltPart extends AnchoredPart {
  readonly nominalDiameter: number;
  readonly length: number;
  readonly acrossFlats: number;
  readonly headHeight: number;
}

/**
 * Builds an exact manifold ISO 4017 hex-head bolt B-rep seated at `z = 0` (under-head bearing plane):
 * - Hex head occupies `z ∈ [0, headHeight]`, cylindrical shank occupies `z ∈ [-length, 0]`.
 * - Anchors:
 *   - `under_head` / `mount_face_a` (`z = 0`, `zAxis: -Z` along shank, so `'opposed'` against a `+Z` face seats flush!)
 *   - `head_top` / `mount_face_b` (`z = headHeight`, `zAxis: +Z`)
 *   - `shank_tip` (`z = -length`, `zAxis: -Z`)
 *   - `bore_center` (`z = -length / 2`, `zAxis: +Z`, `radius: nominalDiameter / 2`)
 */
export function createAnchoredHexBolt(spec: HexBoltSpec): AnchoredHexBoltPart {
  const id = spec.id?.trim() || `hex_bolt_m${spec.nominalDiameter}`;
  if (!Number.isFinite(spec.length) || spec.length <= 0) {
    throw new RangeError(`HexBoltSpec.length must be positive (got ${spec.length})`);
  }
  const { s, k } = resolveFastenerDims(spec.nominalDiameter, spec.acrossFlats, spec.headHeight);
  const head = extrudeProfileWithHoles({
    id: `${id}_head`,
    outer: hexLoop(s),
    from: 0,
    height: k,
  });
  const shank = extrudeProfileWithHoles({
    id: `${id}_shank`,
    outer: circleLoop(spec.nominalDiameter / 2),
    from: -spec.length,
    height: spec.length + Math.min(0.5, k * 0.25),
  });
  const brep = booleanAnalytic(head, shank, 'union');
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    throw new Error(`createAnchoredHexBolt(${id}) failed strict B-rep validation: ${JSON.stringify(check.issues)}`);
  }

  const r = spec.nominalDiameter / 2;
  const part = createAnchoredPart(id, brep, [
    definePartAnchor({ name: 'under_head', origin: [0, 0, 0], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
    definePartAnchor({ name: 'mount_face_a', origin: [0, 0, 0], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
    definePartAnchor({ name: 'head_top', origin: [0, 0, k], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: s / 2 }),
    definePartAnchor({ name: 'mount_face_b', origin: [0, 0, k], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: s / 2 }),
    definePartAnchor({ name: 'shank_tip', origin: [0, 0, -spec.length], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
    definePartAnchor({ name: 'bore_center', origin: [0, 0, -spec.length / 2], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: r }),
  ]);
  return { ...part, nominalDiameter: spec.nominalDiameter, length: spec.length, acrossFlats: s, headHeight: k };
}

export interface HexNutSpec {
  readonly id?: string;
  /** Nominal thread bore diameter in mm (e.g. 6, 8, 10). */
  readonly nominalDiameter: number;
  /** Optional explicit bore clearance diameter in mm (default: `nominalDiameter`). */
  readonly boreDiameter?: number;
  /** Width across hex flats (defaults to ISO 4032). */
  readonly acrossFlats?: number;
  /** Nut height (defaults to ISO 4032). */
  readonly height?: number;
}

export interface AnchoredHexNutPart extends AnchoredPart {
  readonly nominalDiameter: number;
  readonly boreDiameter: number;
  readonly acrossFlats: number;
  readonly height: number;
}

/**
 * Builds an exact manifold ISO 4032 hex nut B-rep (`z ∈ [0, height]`) with Named Part Anchors:
 * - `mount_face_a` (`z = 0`, outward `-Z`)
 * - `mount_face_b` (`z = height`, outward `+Z`)
 * - `bore_center` (`z = height / 2`, `zAxis: +Z`, `radius: boreDiameter / 2`)
 */
export function createAnchoredHexNut(spec: HexNutSpec): AnchoredHexNutPart {
  const id = spec.id?.trim() || `hex_nut_m${spec.nominalDiameter}`;
  const { s, m } = resolveFastenerDims(spec.nominalDiameter, spec.acrossFlats, undefined, spec.height);
  const boreDiameter = spec.boreDiameter ?? spec.nominalDiameter;
  if (!Number.isFinite(boreDiameter) || boreDiameter <= 0 || boreDiameter >= s - 0.8) {
    throw new RangeError(`HexNutSpec.boreDiameter (${boreDiameter} mm) must be positive and smaller than acrossFlats (${s} mm)`);
  }
  const brep = extrudeProfileWithHoles({
    id,
    outer: hexLoop(s),
    holes: [circleLoop(boreDiameter / 2)],
    from: 0,
    height: m,
  });
  const r = boreDiameter / 2;
  const part = createAnchoredPart(id, brep, [
    definePartAnchor({ name: 'mount_face_a', origin: [0, 0, 0], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
    definePartAnchor({ name: 'mount_face_b', origin: [0, 0, m], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
    definePartAnchor({ name: 'bore_center', origin: [0, 0, m / 2], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: r }),
  ]);
  return { ...part, nominalDiameter: spec.nominalDiameter, boreDiameter, acrossFlats: s, height: m };
}

// ---------------------------------------------------------------------------
// 6. Anchored Shaft Collar & Hex Standoff
// ---------------------------------------------------------------------------

/** Builds a DIN 705 / split-clamp shaft collar with `bore_center`, `mount_face_a`, and `mount_face_b`. */
export function createAnchoredShaftCollar(
  spec: ShaftCollarSpec,
  options: { readonly id?: string } = {},
): AnchoredPart {
  const id = options.id?.trim() || 'shaft_collar';
  const brep = buildShaftCollar(spec, id, (code, msg) => {
    throw new RangeError(`[${code}] ${msg}`);
  });
  const r = spec.boreDiameter / 2;
  return createAnchoredPart(id, brep, [
    definePartAnchor({ name: 'bore_center', origin: [0, 0, spec.width / 2], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: r }),
    definePartAnchor({ name: 'mount_face_a', origin: [0, 0, 0], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
    definePartAnchor({ name: 'mount_face_b', origin: [0, 0, spec.width], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
  ]);
}

export interface AnchoredHexStandoffPart extends AnchoredPart {
  readonly result: HexStandoffResult;
}

/** Builds a hex standoff spacer with `mount_face_a`, `mount_face_b`, `bore_center`, and optional `stud_tip`. */
export function createAnchoredHexStandoff(spec: HexStandoffSpec): AnchoredHexStandoffPart {
  const id = spec.id?.trim() || 'hex_standoff';
  const result = buildHexStandoff(spec);
  const [cx, cy] = spec.center ?? [0, 0];
  const z0 = spec.from ?? 0;
  const r = spec.boreDiameter / 2;
  const anchors: PartAnchor3D[] = [
    definePartAnchor({ name: 'mount_face_a', origin: [cx, cy, z0], zAxis: NEG_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
    definePartAnchor({ name: 'mount_face_b', origin: [cx, cy, z0 + spec.bodyHeight], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: r }),
    definePartAnchor({ name: 'bore_center', origin: [cx, cy, z0 + spec.bodyHeight / 2], zAxis: POS_Z, xAxis: POS_X, kind: 'face-cylindrical', radius: r }),
  ];
  if (result.style === 'male-female') {
    anchors.push(
      definePartAnchor({ name: 'stud_tip', origin: [cx, cy, z0 + result.totalHeight], zAxis: POS_Z, xAxis: POS_X, kind: 'face-planar', radius: (spec.studDiameter ?? spec.boreDiameter) / 2 }),
    );
  }
  const part = createAnchoredPart(id, result.brep, anchors);
  return { ...part, result };
}
