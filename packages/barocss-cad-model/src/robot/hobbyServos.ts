/**
 * Hobby Servo Catalogue & Parametric Bracket/Gripper Generators (`@barocss/cad-model/robot/hobbyServos`).
 *
 * Adds hobby serial-bus servos (Feetech STS3215 C001 7.4V / C018 12V) using the same
 * provenance discipline as `robot/actuators.ts`: every numeric value carries an explicit
 * `Source` (`{ page, read, label }`, `{ derived }`, or `{ estimate }`). No unsourced numbers.
 *
 * Also provides lightweight parametric `StudioDoc` builders for a servo U-bracket and
 * a parallel gripper base/finger draft driven by the selected servo's physical envelope.
 */
import { emptyDoc, type ModelNode, type StudioDoc } from '../doc/types';
import type { Source, Value } from './actuators';

export interface HobbyServo {
  readonly id: string;
  readonly name: string;
  readonly maker: string;
  readonly series: string;
  readonly protocol: 'ttl-half-duplex-serial';
  readonly encoderStepsPerRev: Value;
  readonly nominalVoltage: Value;
  readonly voltageMin: Value;
  readonly voltageMax: Value;
  readonly stallTorque: Value;
  readonly ratedTorque: Value;
  readonly noLoadSpeed: Value;
  readonly noLoadCurrent: Value;
  readonly stallCurrent: Value;
  readonly mass: Value;
  readonly bodyLengthMM: Value;
  readonly bodyWidthMM: Value;
  readonly bodyHeightMM: Value;
  readonly hornSpline: string;
  readonly hornOuterDiameterMM: Value;
  readonly mountingHoleDiameterMM: Value;
  readonly notes?: readonly string[];
}

export interface HobbyServoSiSpec {
  readonly id: string;
  readonly nominalVoltageV: number;
  readonly stallTorqueNm: number;
  readonly ratedTorqueNm: number;
  readonly noLoadSpeedRpm: number;
  readonly noLoadSpeedRadPerS: number;
  readonly noLoadCurrentA: number;
  readonly stallCurrentA: number;
  readonly massKg: number;
  readonly bodySizeMM: readonly [number, number, number];
}

export interface HobbyServoProvenanceSummary {
  readonly id: string;
  readonly pageCount: number;
  readonly derivedCount: number;
  readonly estimateCount: number;
  readonly estimatedFields: readonly string[];
}

export interface ServoBracketOptions {
  readonly wallThicknessMM?: number;
  readonly clearanceMM?: number;
  readonly flangeDepthMM?: number;
  readonly name?: string;
}

export interface ParallelGripperOptions {
  readonly jawWidthMM?: number;
  readonly jawOpeningMM?: number;
  readonly fingerLengthMM?: number;
  readonly fingerThicknessMM?: number;
  readonly baseThicknessMM?: number;
  readonly name?: string;
}


class SolidDocBuilder {
  private readonly nodes: ModelNode[] = [];
  private current = -1;
  private readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  private push(node: Record<string, unknown>): number {
    const idx = this.nodes.length;
    this.nodes.push({ ...node, id: `n${idx}` } as ModelNode);
    return idx;
  }

  private addBox(w: number, d: number, h: number, x: number, y: number, z: number): number {
    const sk = this.push({ kind: 'sketch', profile: 'rectangle', min: [x, y], max: [x + w, y + d] });
    return this.push({
      kind: 'extrude',
      sketch: sk,
      height: h,
      ...(z !== 0 ? { from: z } : {}),
      made: { command: 'box', values: { w, d, h, x, y, z } },
    });
  }

  private addCylinder(r: number, h: number, x: number, y: number, z: number): number {
    const sk = this.push({ kind: 'sketch', profile: 'circle', center: [x, y], radius: r });
    return this.push({
      kind: 'extrude',
      sketch: sk,
      height: h,
      ...(z !== 0 ? { from: z } : {}),
      made: { command: 'cylinder', values: { r, h, x, y, z } },
    });
  }

  box(o: { w: number; d: number; h: number; x: number; y: number; z: number }): this {
    this.current = this.addBox(o.w, o.d, o.h, o.x, o.y, o.z);
    return this;
  }

  subtractBox(o: { w: number; d: number; h: number; x: number; y: number; z: number }): this {
    const tool = this.addBox(o.w, o.d, o.h, o.x, o.y, o.z);
    this.current = this.push({
      kind: 'difference',
      parent: { node: this.current, side: 'solid' },
      tool: { node: tool, side: 'solid' },
    });
    return this;
  }

  unionBox(o: { w: number; d: number; h: number; x: number; y: number; z: number }): this {
    const tool = this.addBox(o.w, o.d, o.h, o.x, o.y, o.z);
    this.current = this.push({
      kind: 'union',
      left: { node: this.current, side: 'solid' },
      right: { node: tool, side: 'solid' },
    });
    return this;
  }

  unionCylinder(o: { r: number; h: number; x: number; y: number; z: number }): this {
    const tool = this.addCylinder(o.r, o.h, o.x, o.y, o.z);
    this.current = this.push({
      kind: 'union',
      left: { node: this.current, side: 'solid' },
      right: { node: tool, side: 'solid' },
    });
    return this;
  }

  subtractCylinder(o: { r: number; h: number; x: number; y: number; z: number }): this {
    const tool = this.addCylinder(o.r, o.h, o.x, o.y, o.z);
    this.current = this.push({
      kind: 'difference',
      parent: { node: this.current, side: 'solid' },
      tool: { node: tool, side: 'solid' },
    });
    return this;
  }

  get doc(): StudioDoc {
    const base = emptyDoc();
    return {
      ...base,
      nodes: this.nodes,
      outputs: this.current >= 0 ? { [`b${this.current}`]: { node: this.current, side: 'solid' } } : {},
      nextId: this.nodes.length,
    };
  }
}

const GRAVITY = 9.80665;
const READ_DATE = '2026-12-17';

const FEETECH_C001_URL =
  'https://www.feetechrc.com/74v-19-kgcm-plastic-case-metal-tooth-magnetic-code-double-axis-ttl-series-steering-gear.html';
const ROBOTSHOP_C018_URL =
  'https://www.robotshop.com/products/feetech-12v-30kgcm-magnetic-encoding-servo-sts3215';
const WITMOTION_SERIES_URL =
  'https://witmotion-sensor.com/products/feetech-sts3215-servo-7-4v-12v-20kg-30kg-360-magnetic-encoding-feedback-serial-bus-ttl-servo-for-so-arm100-robot-arm-diy-progra';

const pageVal = (page: string, v: number, unit: string, label: string): Value => ({
  v,
  unit,
  src: { page, read: READ_DATE, label },
});

const derivedVal = (v: number, unit: string, derived: string): Value => ({
  v,
  unit,
  src: { derived },
});

const estimateVal = (v: number, unit: string, estimate: string): Value => ({
  v,
  unit,
  src: { estimate },
});

/**
 * Feetech STS3215 hobby serial-bus servo catalogue entries.
 * Every numeric field carries an explicit `page`, `derived`, or `estimate` source.
 */
export const HOBBY_SERVOS: readonly HobbyServo[] = [
  {
    id: 'feetech-sts3215-c001',
    name: 'Feetech STS3215 (ST-3215-C001, 7.4 V)',
    maker: 'Feetech',
    series: 'STS3215',
    protocol: 'ttl-half-duplex-serial',
    encoderStepsPerRev: pageVal(WITMOTION_SERIES_URL, 4096, 'steps', '12-bit magnetic, 4096 steps (0-4095)'),
    nominalVoltage: pageVal(FEETECH_C001_URL, 7.4, 'V', 'Nominal operating voltage'),
    voltageMin: pageVal(WITMOTION_SERIES_URL, 6.0, 'V', 'Operating voltage range min'),
    voltageMax: pageVal(WITMOTION_SERIES_URL, 7.4, 'V', 'Operating voltage range max'),
    stallTorque: pageVal(FEETECH_C001_URL, 19.5, 'kg·cm', 'Peak stall torque (19.5 kg·cm)'),
    ratedTorque: pageVal(FEETECH_C001_URL, 6.5, 'kg·cm', 'Rated torque (6.5 kg·cm)'),
    noLoadSpeed: derivedVal(60 / (6 * 0.238), 'rpm', '60 / (6 * 0.238 s/60°) from Feetech C001 no-load speed at 6 V'),
    noLoadCurrent: pageVal(FEETECH_C001_URL, 150, 'mA', 'No-load current (150 mA)'),
    stallCurrent: pageVal(WITMOTION_SERIES_URL, 2500, 'mA', 'Stall current (2500 mA)'),
    mass: pageVal(FEETECH_C001_URL, 55, 'g', 'Weight (55 ± 1 g)'),
    bodyLengthMM: pageVal(FEETECH_C001_URL, 45.2, 'mm', 'Size A (45.2 mm)'),
    bodyWidthMM: pageVal(FEETECH_C001_URL, 24.7, 'mm', 'Size B (24.7 mm)'),
    bodyHeightMM: pageVal(FEETECH_C001_URL, 35.0, 'mm', 'Size C (35 mm)'),
    hornSpline: '25T',
    hornOuterDiameterMM: estimateVal(5.9, 'mm', 'Shared STS3215 25T horn OD listed on C018 variant; verify on physical horn'),
    mountingHoleDiameterMM: estimateVal(3.0, 'mm', 'Typical M3 clearance for 3 x 6 mm mounting threads listed on series page'),
    notes: [
      'Widely used in open-source 6-DOF arms (SO-100 / SO-101 class).',
      'Half-duplex TTL serial bus, IDs 0-253, 38400 bps to 1 Mbps.',
    ],
  },
  {
    id: 'feetech-sts3215-c018',
    name: 'Feetech STS3215 (ST-3215-C018, 12 V)',
    maker: 'Feetech',
    series: 'STS3215',
    protocol: 'ttl-half-duplex-serial',
    encoderStepsPerRev: pageVal(WITMOTION_SERIES_URL, 4096, 'steps', '12-bit magnetic, 4096 steps (0-4095)'),
    nominalVoltage: pageVal(ROBOTSHOP_C018_URL, 12.0, 'V', 'Nominal voltage (12 V)'),
    voltageMin: pageVal(ROBOTSHOP_C018_URL, 4.0, 'V', 'Operating Voltage Range min (4 V)'),
    voltageMax: pageVal(ROBOTSHOP_C018_URL, 14.0, 'V', 'Operating Voltage Range max (14 V)'),
    stallTorque: pageVal(ROBOTSHOP_C018_URL, 30.0, 'kg·cm', 'Peak Stall Torque (30 kg·cm at 12 V)'),
    ratedTorque: pageVal(ROBOTSHOP_C018_URL, 10.0, 'kg·cm', 'Rated Torque (10 kg·cm at 12 V)'),
    noLoadSpeed: derivedVal(60 / (6 * 0.222), 'rpm', '60 / (6 * 0.222 s/60°) from RobotShop C018 no-load speed at 12 V'),
    noLoadCurrent: pageVal(ROBOTSHOP_C018_URL, 180, 'mA', 'Running Current at no load (180 mA at 12 V)'),
    stallCurrent: pageVal(ROBOTSHOP_C018_URL, 2700, 'mA', 'Stall Current (2.7 A at 12 V)'),
    mass: pageVal(WITMOTION_SERIES_URL, 55, 'g', 'Weight (55 g)'),
    bodyLengthMM: pageVal(ROBOTSHOP_C018_URL, 45.2, 'mm', 'Dimensions length (45.2 mm)'),
    bodyWidthMM: pageVal(ROBOTSHOP_C018_URL, 24.7, 'mm', 'Dimensions width (24.7 mm)'),
    bodyHeightMM: pageVal(ROBOTSHOP_C018_URL, 35.0, 'mm', 'Dimensions height (35 mm)'),
    hornSpline: '25T',
    hornOuterDiameterMM: estimateVal(5.9, 'mm', '25T / OD 5.9 mm reported on vendor specification table; verify against CAD blueprint'),
    mountingHoleDiameterMM: estimateVal(3.0, 'mm', 'Typical M3 clearance for 3 x 6 mm mounting threads listed on series page'),
    notes: [
      'High-torque 12 V variant sharing the identical 45.2 x 24.7 x 35 mm envelope.',
      'Recommended for shoulder and base joints in SO-101 class arms.',
    ],
  },
];

const kgCmToNm = (v: number): number => v * 0.01 * GRAVITY;

/** Converts a hobby servo record into SI mechanical/electrical values. */
export function hobbyServoToSi(servo: HobbyServo): HobbyServoSiSpec {
  const noLoadSpeedRpm = servo.noLoadSpeed.v;
  return {
    id: servo.id,
    nominalVoltageV: servo.nominalVoltage.v,
    stallTorqueNm: kgCmToNm(servo.stallTorque.v),
    ratedTorqueNm: kgCmToNm(servo.ratedTorque.v),
    noLoadSpeedRpm,
    noLoadSpeedRadPerS: (noLoadSpeedRpm * 2 * Math.PI) / 60,
    noLoadCurrentA: servo.noLoadCurrent.v * 1e-3,
    stallCurrentA: servo.stallCurrent.v * 1e-3,
    massKg: servo.mass.v * 1e-3,
    bodySizeMM: [servo.bodyLengthMM.v, servo.bodyWidthMM.v, servo.bodyHeightMM.v],
  };
}

const VALUE_FIELDS = [
  'encoderStepsPerRev',
  'nominalVoltage',
  'voltageMin',
  'voltageMax',
  'stallTorque',
  'ratedTorque',
  'noLoadSpeed',
  'noLoadCurrent',
  'stallCurrent',
  'mass',
  'bodyLengthMM',
  'bodyWidthMM',
  'bodyHeightMM',
  'hornOuterDiameterMM',
  'mountingHoleDiameterMM',
] as const;

const isSourceKind = (src: Source, kind: 'page' | 'derived' | 'estimate'): boolean => kind in src;

/** Summarizes how many numeric fields are sourced from pages, derived, or estimated. */
export function hobbyServoProvenanceSummary(servo: HobbyServo): HobbyServoProvenanceSummary {
  let pageCount = 0;
  let derivedCount = 0;
  let estimateCount = 0;
  const estimatedFields: string[] = [];

  for (const field of VALUE_FIELDS) {
    const src = servo[field].src;
    if (isSourceKind(src, 'page')) pageCount += 1;
    else if (isSourceKind(src, 'derived')) derivedCount += 1;
    else {
      estimateCount += 1;
      estimatedFields.push(field);
    }
  }

  return { id: servo.id, pageCount, derivedCount, estimateCount, estimatedFields };
}

const requirePositive = (v: number, label: string): number => {
  if (!Number.isFinite(v) || v <= 0) {
    throw new Error(`${label} must be a positive finite number (got ${v})`);
  }
  return v;
};

/**
 * Generates a parametric U-bracket `StudioDoc` sized to wrap the servo body with mounting bores.
 */
export function buildServoBracketDraft(
  servo: HobbyServo,
  options: ServoBracketOptions = {},
): StudioDoc {
  const wallT = requirePositive(options.wallThicknessMM ?? 3.0, 'wallThicknessMM');
  const clearance = options.clearanceMM ?? 0.4;
  if (!Number.isFinite(clearance) || clearance < 0) {
    throw new Error(`clearanceMM must be non-negative (got ${clearance})`);
  }
  const flangeD = requirePositive(options.flangeDepthMM ?? servo.bodyHeightMM.v * 0.65, 'flangeDepthMM');
  const innerW = servo.bodyWidthMM.v + 2 * clearance;
  const outerW = innerW + 2 * wallT;
  const outerL = servo.bodyLengthMM.v + 2 * clearance + 2 * wallT;
  const outerH = wallT + flangeD;
  const boreR = servo.mountingHoleDiameterMM.v / 2;

  return new SolidDocBuilder(options.name?.trim() || `${servo.id}-bracket`)
    .box({ w: outerL, d: outerW, h: outerH, x: -outerL / 2, y: -outerW / 2, z: 0 })
    .subtractBox({
      w: outerL - 2 * wallT,
      d: outerW + 2,
      h: flangeD + 1,
      x: -(outerL - 2 * wallT) / 2,
      y: -(outerW + 2) / 2,
      z: wallT,
    })
    .subtractCylinder({
      r: boreR,
      h: wallT + 2,
      x: 0,
      y: 0,
      z: -1,
    })
    .doc;
}

/**
 * Generates a parametric parallel gripper base & jaw draft `StudioDoc` driven by `jawWidthMM`
 * and `jawOpeningMM`, sized to mount onto a `HobbyServo` body.
 */
export function buildParallelGripperDraft(
  servo: HobbyServo,
  options: ParallelGripperOptions = {},
): StudioDoc {
  const jawW = requirePositive(options.jawWidthMM ?? 18.0, 'jawWidthMM');
  const jawOpening = requirePositive(options.jawOpeningMM ?? 40.0, 'jawOpeningMM');
  const fingerL = requirePositive(options.fingerLengthMM ?? 45.0, 'fingerLengthMM');
  const fingerT = requirePositive(options.fingerThicknessMM ?? 6.0, 'fingerThicknessMM');
  const baseT = requirePositive(options.baseThicknessMM ?? 8.0, 'baseThicknessMM');

  const baseW = Math.max(servo.bodyLengthMM.v, jawOpening + 2 * fingerT + 6.0);
  const baseD = Math.max(servo.bodyWidthMM.v, jawW + 4.0);
  const jawOffsetX = jawOpening / 2;

  return new SolidDocBuilder(options.name?.trim() || `${servo.id}-gripper`)
    .box({ w: baseW, d: baseD, h: baseT, x: -baseW / 2, y: -baseD / 2, z: 0 })
    .unionBox({
      w: fingerT,
      d: jawW,
      h: fingerL,
      x: -jawOffsetX - fingerT,
      y: -jawW / 2,
      z: baseT,
    })
    .unionBox({
      w: fingerT,
      d: jawW,
      h: fingerL,
      x: jawOffsetX,
      y: -jawW / 2,
      z: baseT,
    })
    .doc;
}
