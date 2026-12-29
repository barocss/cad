import { circleProfileAt as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields, assertOptionalFinitePartFields } from './part-validation.js';
// ANSI/DIN bolted pipe flange builder (slip-on, weld-neck, and blind flange, #2806).
//
// Builds an exact analytical revolved flange body (main disc, optional raised sealing face,
// cylindrical slip-on hub or tapered conical weld-neck, and exact cylindrical PCD bolt holes).
import { booleanAnalytic } from '@barocss/cad/plugin';
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import { transformBrep } from '@barocss/cad/plugin';
import type { ProfileSegmentInput, XY } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';
import { revolveProfile } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';

export type PipeFlangeStyle = 'slip-on' | 'weld-neck' | 'blind';

export interface PipeFlangeSpec {
  readonly style: PipeFlangeStyle;
  readonly outerDiameter: number;
  readonly flangeThickness: number;
  readonly boreDiameter: number;
  readonly boltCircleDiameter: number;
  readonly boltCount: number;
  readonly boltHoleDiameter: number;
  readonly raisedFaceDiameter: number;
  readonly raisedFaceHeight: number;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly neckDiameter?: number;
}

const UPRIGHT_FROM_REVOLVE_Y: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

const ZERO_OFFSET: Point = [0, 0, 0];

/**
 * Build an exact watertight analytical B-rep pipe flange centered at the origin along +Z (#2806).
 */
export function buildPipeFlange(
  spec: PipeFlangeSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    style,
    outerDiameter,
    flangeThickness,
    boreDiameter,
    boltCircleDiameter,
    boltCount,
    boltHoleDiameter,
    raisedFaceDiameter,
    raisedFaceHeight,
    hubDiameter,
    hubHeight,
  } = spec;

  if (style !== 'slip-on' && style !== 'weld-neck' && style !== 'blind') {
    fail('PARAMETER', `pipe-flange style must be slip-on, weld-neck, or blind (got ${String(style)})`);
  }
  assertFinitePartFields(
    'pipe-flange',
    {
      outerDiameter,
      flangeThickness,
      boreDiameter,
      boltCircleDiameter,
      boltCount,
      boltHoleDiameter,
      raisedFaceDiameter,
      raisedFaceHeight,
      hubDiameter,
      hubHeight,
    },
    fail,
  );
  assertOptionalFinitePartFields('pipe-flange', { neckDiameter: spec.neckDiameter }, fail);
  if (!(outerDiameter >= 20)) fail('PARAMETER', 'pipe-flange outerDiameter must be at least 20 mm');
  if (!(flangeThickness >= 2)) fail('PARAMETER', 'pipe-flange flangeThickness must be at least 2 mm');
  if (!Number.isInteger(boltCount) || boltCount < 3 || boltCount > 16) {
    fail('PARAMETER', 'pipe-flange boltCount must be an integer between 3 and 16');
  }
  if (!(boltHoleDiameter >= 2)) fail('PARAMETER', 'pipe-flange boltHoleDiameter must be at least 2 mm');

  const rOD = outerDiameter / 2;
  const rPCD = boltCircleDiameter / 2;
  const rBolt = boltHoleDiameter / 2;

  if (!(rPCD + rBolt <= rOD - 1.5)) {
    fail('PARAMETER', 'pipe-flange boltCircleDiameter + boltHoleDiameter leaves less than 1.5 mm outer rim');
  }
  // Ensure adjacent bolt holes do not collide around the bolt circle.
  const chord = 2 * rPCD * Math.sin(Math.PI / boltCount);
  if (!(chord >= boltHoleDiameter + 1.5)) {
    fail('PARAMETER', 'pipe-flange bolt holes overlap or crowd along boltCircleDiameter');
  }

  const hasRF = raisedFaceHeight > 1e-4 && raisedFaceDiameter > 1e-4;
  const rfH = hasRF ? raisedFaceHeight : 0;
  const rRF = hasRF ? raisedFaceDiameter / 2 : 0;
  if (hasRF && !(rRF <= rPCD - rBolt - 1.0)) {
    fail('PARAMETER', 'pipe-flange raisedFaceDiameter must clear the inner edge of the bolt holes by at least 1 mm');
  }

  const pts: XY[] = [];
  if (style === 'blind') {
    if (hasRF) {
      pts.push([0, 0], [rOD, 0], [rOD, flangeThickness], [rRF, flangeThickness], [rRF, flangeThickness + rfH], [0, flangeThickness + rfH]);
    } else {
      pts.push([0, 0], [rOD, 0], [rOD, flangeThickness], [0, flangeThickness]);
    }
  } else {
    if (!(boreDiameter >= 4)) fail('PARAMETER', 'pipe-flange boreDiameter must be at least 4 mm');
    const rBore = boreDiameter / 2;
    const isFlatSlipOn = style === 'slip-on' && hubHeight >= 0 && hubHeight <= 1e-4;
    if (hasRF && !(rRF >= rBore + 1.5)) {
      fail('PARAMETER', 'pipe-flange raisedFaceDiameter must exceed boreDiameter by at least 3 mm');
    }
    if (isFlatSlipOn) {
      if (hasRF) {
        pts.push([rBore, 0], [rRF, 0], [rRF, rfH], [rOD, rfH], [rOD, rfH + flangeThickness], [rBore, rfH + flangeThickness]);
      } else {
        pts.push([rBore, 0], [rOD, 0], [rOD, flangeThickness], [rBore, flangeThickness]);
      }
    } else {
      const rHub = hubDiameter / 2;
      if (!(rHub >= rBore + 2)) {
        fail('PARAMETER', 'pipe-flange hubDiameter must exceed boreDiameter by at least 4 mm');
      }
      if (!(rHub <= rPCD - rBolt - 1.0)) {
        const minBcd = Number((hubDiameter + boltHoleDiameter + 2.0).toFixed(3));
        fail(
          'PARAMETER',
          `pipe-flange hubDiameter must clear the inner edge of the bolt holes by at least 1 mm (hubDiameter=${hubDiameter} mm, min recommended bcd >= ${minBcd} mm for bolt_d=${boltHoleDiameter} mm)`,
        );
      }
      if (!(hubHeight >= 2)) {
        fail(
          'PARAMETER',
          style === 'slip-on'
            ? 'pipe-flange hubHeight must be 0 (flat) or at least 2 mm'
            : 'pipe-flange hubHeight must be at least 2 mm',
        );
      }

      const rNeck = style === 'weld-neck'
        ? (spec.neckDiameter !== undefined ? spec.neckDiameter / 2 : rBore + Math.max(2.5, (rHub - rBore) * 0.45))
        : rHub;
      if (style === 'weld-neck' && (!(rNeck >= rBore + 1.5) || !(rNeck <= rHub))) {
        fail('PARAMETER', 'pipe-flange weld-neck neckDiameter must lie between boreDiameter + 3 mm and hubDiameter');
      }

      if (hasRF) {
        pts.push([rBore, 0], [rRF, 0], [rRF, rfH], [rOD, rfH], [rOD, rfH + flangeThickness]);
      } else {
        pts.push([rBore, 0], [rOD, 0], [rOD, flangeThickness]);
      }
      pts.push([rHub, rfH + flangeThickness]);
      pts.push([rNeck, rfH + flangeThickness + hubHeight]);
      pts.push([rBore, rfH + flangeThickness + hubHeight]);
    }
  }

  const profile: ProfileSegmentInput[] = pts.map(p => ({ kind: 'line', start: p }));
  const revolved = revolveProfile({
    id: `${at}_rev`,
    profile,
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });

  let current = transformBrep(revolved, { matrix: UPRIGHT_FROM_REVOLVE_Y, offset: ZERO_OFFSET });

  // Subtract exact cylindrical PCD bolt holes through the main flange disc.
  const zCutStart = (style === 'blind' ? 0 : rfH) - 0.5;
  const zCutHeight = flangeThickness + 1.0;
  for (let i = 0; i < boltCount; i++) {
    // Straddle the X/Y axes (half-step offset) following ASME B16.5 two-hole-straddle convention.
    const theta = ((i + 0.5) * 2 * Math.PI) / boltCount;
    const bx = rPCD * Math.cos(theta);
    const by = rPCD * Math.sin(theta);
    const holePrism = prismaticFromProfile({
      outer: circleProfile([bx, by], rBolt),
      from: zCutStart,
      height: zCutHeight,
      tag: `${at}.bolt${i}`,
    });
    const holeBrep = brepFromPrismatic(holePrism, { id: `${at}_bolt_${i}` });
    current = booleanAnalytic(current, holeBrep, 'difference', { id: `${at}_sub_${i}` });
  }

  const check = checkBrep(current, { strict: true });
  if (!check.valid || current.bodies.length !== 1) {
    fail('GEOMETRY', `pipe-flange geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return current;
}
