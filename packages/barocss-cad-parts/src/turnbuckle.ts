import { circleOriginProfile as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric Open-Body & Hex-Body Turnbuckle Tensioner Sleeve (#2922).
//
// Builds an exact watertight analytical B-rep turnbuckle body seated flat on Z = 0:
// - `open-body`: forged open-frame sleeve with twin parallel side struts, central stadium
//   wrench/inspection window, coaxial cylindrical end bosses, and coaxial LH/RH axial rod bores.
// - `hex-body`: machined hexagonal wrench-flat sleeve with horizontal seating flats, optional
//   transverse tommy-bar / inspection cross-hole, and coaxial axial rod bores.
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad/plugin';

export type TurnbuckleStyle = 'open-body' | 'hex-body';

export interface TurnbuckleSpec {
  readonly style: TurnbuckleStyle;
  readonly bodyLength: number;
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  readonly windowLength: number;
  readonly windowWidth: number;
  readonly bossDiameter: number;
  readonly bossLength: number;
  readonly boreDiameter: number;
}

type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

// Right-handed cyclic permutation: (u, v, w) -> (w, u, v) maps Z-extruded (u, v) section to X-extruded (Y, Z) section.
const Z_AXIS_TO_X_AXIS_MATRIX: Matrix3x3 = [
  0, 0, 1,
  1, 0, 0,
  0, 1, 0,
];

const HEX_ANGLES_RAD: readonly number[] = [
  0,
  Math.PI / 3,
  (2 * Math.PI) / 3,
  Math.PI,
  (4 * Math.PI) / 3,
  (5 * Math.PI) / 3,
];

function stadiumProfile(length: number, width: number, direction: 'ccw' | 'cw' = 'ccw'): ProfileSegmentInput[] {
  const r = width / 2;
  const halfStraight = Math.max(0.05, length / 2 - r);
  if (direction === 'cw') {
    return [
      { kind: 'line', start: [halfStraight, -r] },
      { kind: 'arc', start: [-halfStraight, -r], center: [-halfStraight, 0], direction: 'cw' },
      { kind: 'line', start: [-halfStraight, r] },
      { kind: 'arc', start: [halfStraight, r], center: [halfStraight, 0], direction: 'cw' },
    ];
  }
  return [
    { kind: 'line', start: [-halfStraight, -r] },
    { kind: 'arc', start: [halfStraight, -r], center: [halfStraight, 0], direction: 'ccw' },
    { kind: 'line', start: [halfStraight, r] },
    { kind: 'arc', start: [-halfStraight, r], center: [-halfStraight, 0], direction: 'ccw' },
  ];
}

function hexProfileFlatTopBottom(acrossFlats: number): ProfileSegmentInput[] {
  const r = acrossFlats / Math.sqrt(3);
  return HEX_ANGLES_RAD.map(a => ({
    kind: 'line' as const,
    start: [r * Math.cos(a), r * Math.sin(a)] as XY,
  }));
}

/**
 * Build an exact watertight analytical B-rep turnbuckle tensioner sleeve seated on Z = 0 (#2922).
 */
export function buildTurnbuckle(
  spec: TurnbuckleSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    style,
    bodyLength,
    bodyWidth,
    bodyHeight,
    windowLength,
    windowWidth,
    bossDiameter,
    bossLength,
    boreDiameter,
  } = spec;

  if (style !== 'open-body' && style !== 'hex-body') {
    fail('PARAMETER', `turnbuckle style must be open-body or hex-body (got ${String(style)})`);
  }
  assertFinitePartFields(
    'turnbuckle',
    {
      bodyLength,
      bodyWidth,
      bodyHeight,
      windowLength,
      windowWidth,
      bossDiameter,
      bossLength,
      boreDiameter,
    },
    fail,
  );
  if (!(bodyLength >= 32)) fail('PARAMETER', 'turnbuckle bodyLength must be at least 32 mm');
  if (!(bodyWidth >= 10)) fail('PARAMETER', 'turnbuckle bodyWidth must be at least 10 mm');
  if (boreDiameter < 0) fail('PARAMETER', 'turnbuckle boreDiameter must be non-negative');
  if (boreDiameter > 0 && boreDiameter < 2) {
    fail('PARAMETER', 'turnbuckle boreDiameter must be at least 2 mm when enabled');
  }

  let body: Brep;
  let zCenter: number;

  if (style === 'hex-body') {
    if (boreDiameter > 0 && boreDiameter > bodyWidth - 3) {
      fail('PARAMETER', `turnbuckle boreDiameter (${boreDiameter} mm) leaves insufficient hex wall inside bodyWidth (${bodyWidth} mm)`);
    }
    if (windowWidth < 0) fail('PARAMETER', 'turnbuckle cross-hole diameter must be non-negative');
    if (windowWidth > 0 && windowWidth > bodyWidth - 4) {
      fail('PARAMETER', `turnbuckle cross-hole diameter (${windowWidth} mm) exceeds safe hex flat width (max ${(bodyWidth - 4).toFixed(1)} mm)`);
    }
    zCenter = bodyWidth / 2;
    const hexPrism = prismaticFromProfile({
      outer: hexProfileFlatTopBottom(bodyWidth),
      from: -bodyLength / 2,
      height: bodyLength,
      tag: `${at}.hex`,
    });
    body = transformBrep(brepFromPrismatic(hexPrism, { id: `${at}_hex` }), {
      matrix: Z_AXIS_TO_X_AXIS_MATRIX,
      offset: [0, 0, zCenter],
    });

    if (windowWidth > 0) {
      const crossPrism = prismaticFromProfile({
        outer: circleProfile(windowWidth / 2),
        from: -2,
        height: bodyWidth + 4,
        tag: `${at}.cross`,
      });
      body = booleanAnalytic(body, brepFromPrismatic(crossPrism, { id: `${at}_cross` }), 'difference', { id: `${at}_cross_cut` });
    }
  } else {
    if (!(bodyHeight >= 6)) fail('PARAMETER', 'turnbuckle bodyHeight must be at least 6 mm');
    if (!(windowWidth >= 4)) fail('PARAMETER', 'turnbuckle windowWidth must be at least 4 mm');
    if (windowWidth > bodyWidth - 5) {
      fail('PARAMETER', `turnbuckle windowWidth (${windowWidth} mm) leaves insufficient side rail thickness inside bodyWidth (${bodyWidth} mm)`);
    }
    if (!(windowLength > windowWidth + 2)) {
      fail('PARAMETER', `turnbuckle windowLength (${windowLength} mm) must exceed windowWidth + 2 mm`);
    }
    const endWallTotal = bodyLength - windowLength;
    if (endWallTotal < 16) {
      fail('PARAMETER', `turnbuckle windowLength (${windowLength} mm) leaves insufficient solid end walls inside bodyLength (${bodyLength} mm)`);
    }
    const maxEndLength = endWallTotal / 2;
    if (bossLength < 0) fail('PARAMETER', 'turnbuckle bossLength must be non-negative');
    if (bossLength > 0) {
      if (!(bossDiameter >= 8)) fail('PARAMETER', 'turnbuckle bossDiameter must be at least 8 mm when end bosses are enabled');
      if (bossDiameter > bodyWidth) {
        fail('PARAMETER', `turnbuckle bossDiameter (${bossDiameter} mm) must not exceed bodyWidth (${bodyWidth} mm)`);
      }
      if (bossLength > maxEndLength - 1) {
        fail('PARAMETER', `turnbuckle bossLength (${bossLength} mm) must stay clear of the central window (max ${(maxEndLength - 1).toFixed(1)} mm)`);
      }
    }
    const boreWallRef = bossLength > 0 ? Math.min(bossDiameter, Math.max(bodyHeight, bossDiameter)) : bodyHeight;
    if (boreDiameter > 0 && boreDiameter > boreWallRef - 2.4) {
      fail('PARAMETER', `turnbuckle boreDiameter (${boreDiameter} mm) leaves insufficient end-boss wall (max ${(boreWallRef - 2.4).toFixed(1)} mm)`);
    }

    zCenter = Math.max(bodyHeight, bossLength > 0 ? bossDiameter : 0) / 2;
    const zBot = zCenter - bodyHeight / 2;

    // 1. Open-frame forged stadium body with central through-window carved directly as a hole loop.
    const framePrism = prismaticFromProfile({
      outer: stadiumProfile(bodyLength, bodyWidth, 'ccw'),
      holes: [stadiumProfile(windowLength, windowWidth, 'cw')],
      from: zBot,
      height: bodyHeight,
      tag: `${at}.frame`,
    });
    body = brepFromPrismatic(framePrism, { id: `${at}_frame` });

    // 2. Twin coaxial cylindrical end bosses at both ends along X.
    if (bossLength > 0) {
      const tangentEqual = Math.abs(bossDiameter - bodyHeight) < 1e-4 || Math.abs(bossDiameter - bodyWidth) < 1e-4;
      const effBossDia = tangentEqual ? bossDiameter - 0.04 : bossDiameter;
      const xHalf = bodyLength / 2;
      const bossEnds: readonly [number, number][] = [
        [-xHalf, bossLength],
        [xHalf - bossLength, bossLength],
      ];
      for (let i = 0; i < bossEnds.length; i++) {
        const [fromX, lenX] = bossEnds[i];
        const bossPrism = prismaticFromProfile({
          outer: circleProfile(effBossDia / 2),
          from: fromX,
          height: lenX,
          tag: `${at}.boss_${i}`,
        });
        const bossBrep = transformBrep(brepFromPrismatic(bossPrism, { id: `${at}_boss_${i}` }), {
          matrix: Z_AXIS_TO_X_AXIS_MATRIX,
          offset: [0, 0, zCenter],
        });
        body = booleanAnalytic(body, bossBrep, 'union', { id: `${at}_boss_union_${i}` });
      }
    }
  }

  // Coaxial axial rod bore passing cleanly through both ends (and opening into the center window on open-body).
  if (boreDiameter > 0) {
    const borePrism = prismaticFromProfile({
      outer: circleProfile(boreDiameter / 2),
      from: -bodyLength / 2 - 2,
      height: bodyLength + 4,
      tag: `${at}.bore`,
    });
    const boreBrep = transformBrep(brepFromPrismatic(borePrism, { id: `${at}_bore` }), {
      matrix: Z_AXIS_TO_X_AXIS_MATRIX,
      offset: [0, 0, zCenter],
    });
    body = booleanAnalytic(body, boreBrep, 'difference', { id: `${at}_bore_cut` });
  }

  const check = checkBrep(body, { strict: true });
  if (!check.valid || body.bodies.length !== 1) {
    fail('GEOMETRY', `turnbuckle geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return body;
}
