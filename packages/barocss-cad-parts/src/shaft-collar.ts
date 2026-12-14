import { circleProfileAt as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric DIN 705 Set-Screw & Single-Split Clamping Shaft Collar (#2850).
//
// Builds an exact watertight analytical B-rep cylindrical shaft collar with chamfered ends:
// - `set-screw` (DIN 705): solid collar ring with 1 or 2 radial tapped set-screw bores (90° apart).
// - `split-clamp`: single-split clamping collar with a full-wall radial saw-cut slit and a
//   perpendicular tangential clamping bolt clearance bore + socket-head counterbore pocket.
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  revolveProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad/plugin';

export type ShaftCollarStyle = 'set-screw' | 'split-clamp';

export interface ShaftCollarSpec {
  readonly style: ShaftCollarStyle;
  readonly boreDiameter: number;
  readonly outerDiameter: number;
  readonly width: number;
  readonly chamfer: number;
  readonly screwDiameter: number;
  readonly screwCount: number;
  readonly slitWidth: number;
}

const UPRIGHT_FROM_REVOLVE_Y: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];
// Maps local +Z -> world +X (det = +1).
const X_FROM_Z: readonly [number, number, number, number, number, number, number, number, number] = [
  0, 0, 1,
  0, 1, 0,
  -1, 0, 0,
];
// Maps local +Z -> world +Y (det = +1).
const Y_FROM_Z: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, 1,
  0, -1, 0,
];
const REVOLVE_Y_AXIS = { origin: [0, 0] as XY, direction: [0, 1] as XY };

/**
 * Build an exact watertight analytical B-rep DIN 705 or Split-Clamp Shaft Collar seated at Z = 0 (#2850).
 */
export function buildShaftCollar(
  spec: ShaftCollarSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const { style, boreDiameter, outerDiameter, width, chamfer, screwDiameter, screwCount, slitWidth } = spec;

  if (style !== 'set-screw' && style !== 'split-clamp') {
    fail('PARAMETER', `shaft-collar style must be set-screw or split-clamp (got ${String(style)})`);
  }
  assertFinitePartFields(
    'shaft-collar',
    {
      boreDiameter,
      outerDiameter,
      width,
      chamfer,
      screwDiameter,
      screwCount,
      slitWidth,
    },
    fail,
  );
  if (!(boreDiameter >= 3)) fail('PARAMETER', 'shaft-collar boreDiameter must be at least 3 mm');
  if (!(outerDiameter >= 8)) fail('PARAMETER', 'shaft-collar outerDiameter must be at least 8 mm');
  if (!(width >= 4)) fail('PARAMETER', 'shaft-collar width must be at least 4 mm');
  if (!(chamfer >= 0)) fail('PARAMETER', 'shaft-collar chamfer must be non-negative');
  if (!(screwDiameter >= 2)) fail('PARAMETER', 'shaft-collar screwDiameter must be at least 2 mm');

  const rBore = boreDiameter / 2;
  const rOut = outerDiameter / 2;
  const wall = rOut - rBore;
  if (!(wall >= 3)) {
    fail('PARAMETER', `shaft-collar radial wall thickness (${wall.toFixed(1)} mm) must be at least 3 mm`);
  }

  const ch = Math.min(chamfer, wall * 0.28, width * 0.25);
  if (!(screwDiameter <= width - 2 * ch - 1.2)) {
    fail('PARAMETER', `shaft-collar screwDiameter (${screwDiameter} mm) is too large for collar width (${width} mm)`);
  }

  // 1. Chamfered cylindrical collar body via 360° revolve around +Z.
  const ringSection: ProfileSegmentInput[] = ch > 1e-4
    ? [
        { kind: 'line', start: [rBore, 0] },
        { kind: 'line', start: [rOut - ch, 0] },
        { kind: 'line', start: [rOut, ch] },
        { kind: 'line', start: [rOut, width - ch] },
        { kind: 'line', start: [rOut - ch, width] },
        { kind: 'line', start: [rBore, width] },
      ]
    : [
        { kind: 'line', start: [rBore, 0] },
        { kind: 'line', start: [rOut, 0] },
        { kind: 'line', start: [rOut, width] },
        { kind: 'line', start: [rBore, width] },
      ];
  const rev = revolveProfile({
    id: `${at}_ring_rev`,
    profile: ringSection,
    axis: REVOLVE_Y_AXIS,
    angle: 360,
  });
  let current = transformBrep(rev, { matrix: UPRIGHT_FROM_REVOLVE_Y, offset: [0, 0, 0] });

  if (style === 'set-screw') {
    if (!Number.isInteger(screwCount) || screwCount < 1 || screwCount > 2) {
      fail('PARAMETER', 'shaft-collar screwCount must be 1 or 2 in set-screw style');
    }
    const rScrew = screwDiameter / 2;
    const radialLen = wall + 4;
    const screwPrism = prismaticFromProfile({
      outer: circleProfile([0, 0], rScrew),
      from: rBore - 2,
      height: radialLen,
      tag: `${at}.setscrew`,
    });
    const screwRaw = brepFromPrismatic(screwPrism, { id: `${at}_setscrew_raw` });
    // First radial set-screw along +X at Z = width / 2.
    const screw1 = transformBrep(screwRaw, { matrix: X_FROM_Z, offset: [0, 0, width / 2] });
    current = booleanAnalytic(current, screw1, 'difference', { id: `${at}_ss1` });

    if (screwCount === 2) {
      // Second radial set-screw along +Y (90° apart) at Z = width / 2.
      const screw2 = transformBrep(screwRaw, { matrix: Y_FROM_Z, offset: [0, 0, width / 2] });
      current = booleanAnalytic(current, screw2, 'difference', { id: `${at}_ss2` });
    }
  } else {
    // Single-split clamping collar: radial clamping slit along +X + tangential bolt bore & counterbore along Y.
    if (!(slitWidth >= 0.8 && slitWidth <= Math.min(6, rBore * 0.6))) {
      fail('PARAMETER', 'shaft-collar slitWidth must be between 0.8 mm and 6 mm (and clear the bore)');
    }
    if (!(screwDiameter <= wall - 1.8)) {
      fail('PARAMETER', `shaft-collar screwDiameter (${screwDiameter} mm) is too large for radial wall thickness (${wall.toFixed(1)} mm) in split-clamp style`);
    }

    // 2a. Radial saw-cut slit along +X.
    const halfSlit = slitWidth / 2;
    const slitProfile: ProfileSegmentInput[] = [
      { kind: 'line', start: [rBore - 2, -halfSlit] },
      { kind: 'line', start: [rOut + 2, -halfSlit] },
      { kind: 'line', start: [rOut + 2, halfSlit] },
      { kind: 'line', start: [rBore - 2, halfSlit] },
    ];
    const slitPrism = prismaticFromProfile({
      outer: slitProfile,
      from: -1,
      height: width + 2,
      tag: `${at}.slit`,
    });
    const slitBrep = brepFromPrismatic(slitPrism, { id: `${at}_slit` });
    current = booleanAnalytic(current, slitBrep, 'difference', { id: `${at}_slit_cut` });

    // 2b. Tangential clamping bolt bore centered at (rMid, y, width / 2) along Y.
    const rMid = (rBore + rOut) / 2;
    const yChordHalf = Math.sqrt(Math.max(1, rOut * rOut - rMid * rMid));
    const boltHalfSpan = yChordHalf + 2;
    const boltPrism = prismaticFromProfile({
      outer: circleProfile([0, 0], screwDiameter / 2),
      from: -boltHalfSpan,
      height: 2 * boltHalfSpan,
      tag: `${at}.clamp_bolt`,
    });
    const boltRaw = brepFromPrismatic(boltPrism, { id: `${at}_clamp_bolt_raw` });
    const boltPlaced = transformBrep(boltRaw, { matrix: Y_FROM_Z, offset: [rMid, 0, width / 2] });
    current = booleanAnalytic(current, boltPlaced, 'difference', { id: `${at}_clamp_bolt_cut` });

    // 2c. Socket-head counterbore seat on the +Y clamping ear when enough wall/width clearance exists.
    const cbDia = Math.min(screwDiameter * 1.55, width - 2 * ch - 1.4, wall - 1.2);
    const ySeat = halfSlit + Math.max(2.0, (yChordHalf - halfSlit) * 0.42);
    if (cbDia > screwDiameter + 0.8 && ySeat < yChordHalf - 1.2) {
      const cbPrism = prismaticFromProfile({
        outer: circleProfile([0, 0], cbDia / 2),
        from: ySeat,
        height: boltHalfSpan - ySeat + 2,
        tag: `${at}.clamp_cb`,
      });
      const cbRaw = brepFromPrismatic(cbPrism, { id: `${at}_clamp_cb_raw` });
      const cbPlaced = transformBrep(cbRaw, { matrix: Y_FROM_Z, offset: [rMid, 0, width / 2] });
      current = booleanAnalytic(current, cbPlaced, 'difference', { id: `${at}_clamp_cb_cut` });
    }
  }

  const check = checkBrep(current, { strict: true });
  if (!check.valid || current.bodies.length !== 1) {
    fail('GEOMETRY', `shaft-collar geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return current;
}
