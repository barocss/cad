import { circleOriginProfile as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric DIN 508 & Aluminum Extrusion Profile T-Slot Nut (#2868).
//
// Builds an exact watertight analytical B-rep T-slot nut with:
// - `din-508`: precision machined DIN 508 T-slot nut (rectangular base flange + locating neck + top bevel)
// - `extrusion`: drop-in 2020/3030/4040 aluminum profile T-nut (45° sloped flange shoulders & corner chamfers)
// - Optional coaxial through bore or DIN 508 blind stud-stop bore along Z.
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

export type TSlotNutStyle = 'din-508' | 'extrusion';

export interface TSlotNutSpec {
  readonly style: TSlotNutStyle;
  readonly flangeWidth: number;
  readonly flangeThickness: number;
  readonly neckWidth: number;
  readonly neckHeight: number;
  readonly length: number;
  readonly boreDiameter: number;
  readonly boreDepth: number;
  readonly neckBevel: number;
}

const UPRIGHT_FROM_XZ_EXTRUSION: {
  readonly matrix: readonly [number, number, number, number, number, number, number, number, number];
  readonly offset: readonly [number, number, number];
} = {
  // Right-handed +90° rotation about X: (u, v, w) -> (u, -w, v) so 2D (X, Z) section extruded along [-L/2, L/2] sits upright on Z=0 along Y.
  matrix: [
    1, 0, 0,
    0, 0, -1,
    0, 1, 0,
  ],
  offset: [0, 0, 0],
};

function polygonSegments(pts: readonly XY[]): ProfileSegmentInput[] {
  return pts.map(start => ({ kind: 'line' as const, start }));
}

function buildSectionPoints(spec: TSlotNutSpec): XY[] {
  const { style, flangeWidth, flangeThickness, neckWidth, neckHeight, boreDiameter, neckBevel } = spec;
  const hwF = flangeWidth / 2;
  const hwN = neckWidth / 2;
  const totalH = flangeThickness + neckHeight;
  const maxBevelRadial = boreDiameter > 0 ? Math.max(0, (neckWidth - boreDiameter) * 0.32) : hwN * 0.4;
  const bev = neckBevel > 0 ? Math.min(neckBevel, maxBevelRadial, neckHeight * 0.4) : 0;

  if (style === 'extrusion') {
    const earStep = Math.min(flangeThickness * 0.48, (hwF - hwN) * 0.48);
    const bottomCham = Math.min(flangeThickness * 0.28, (hwF - hwN) * 0.32, 1.8);
    const pts: XY[] = [
      [-hwF + bottomCham, 0],
      [hwF - bottomCham, 0],
      [hwF, bottomCham],
      [hwF, flangeThickness - earStep],
      [hwN, flangeThickness],
    ];
    if (bev > 1e-4) {
      pts.push([hwN, totalH - bev], [hwN - bev, totalH], [-hwN + bev, totalH], [-hwN, totalH - bev]);
    } else {
      pts.push([hwN, totalH], [-hwN, totalH]);
    }
    pts.push([-hwN, flangeThickness], [-hwF, flangeThickness - earStep], [-hwF, bottomCham]);
    return pts;
  }

  // DIN 508 machined T-slot nut: crisp square base flange + locating neck + optional top bevel.
  const pts: XY[] = [
    [-hwF, 0],
    [hwF, 0],
    [hwF, flangeThickness],
    [hwN, flangeThickness],
  ];
  if (bev > 1e-4) {
    pts.push([hwN, totalH - bev], [hwN - bev, totalH], [-hwN + bev, totalH], [-hwN, totalH - bev]);
  } else {
    pts.push([hwN, totalH], [-hwN, totalH]);
  }
  pts.push([-hwN, flangeThickness], [-hwF, flangeThickness]);
  return pts;
}

/**
 * Build an exact watertight analytical B-rep DIN 508 or aluminum extrusion T-slot nut seated on Z = 0 (#2868).
 */
export function buildTSlotNut(
  spec: TSlotNutSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    style,
    flangeWidth,
    flangeThickness,
    neckWidth,
    neckHeight,
    length,
    boreDiameter,
    boreDepth,
    neckBevel,
  } = spec;

  if (style !== 'din-508' && style !== 'extrusion') {
    fail('PARAMETER', `t-slot-nut style must be din-508 or extrusion (got ${String(style)})`);
  }
  assertFinitePartFields(
    't-slot-nut',
    {
      flangeWidth,
      flangeThickness,
      neckWidth,
      neckHeight,
      length,
      boreDiameter,
      boreDepth,
      neckBevel,
    },
    fail,
  );
  if (!(flangeWidth >= 8)) fail('PARAMETER', 't-slot-nut flangeWidth must be at least 8 mm');
  if (!(flangeThickness >= 2)) fail('PARAMETER', 't-slot-nut flangeThickness must be at least 2 mm');
  if (!(neckWidth >= 4)) fail('PARAMETER', 't-slot-nut neckWidth must be at least 4 mm');
  if (!(neckHeight >= 1.5)) fail('PARAMETER', 't-slot-nut neckHeight must be at least 1.5 mm');
  if (!(length >= 8)) fail('PARAMETER', 't-slot-nut length must be at least 8 mm');
  if (neckWidth > flangeWidth - 2) {
    fail('PARAMETER', `t-slot-nut neckWidth (${neckWidth} mm) must be at least 2 mm narrower than flangeWidth (${flangeWidth} mm)`);
  }
  if (boreDiameter < 0) fail('PARAMETER', 't-slot-nut boreDiameter must be non-negative');
  if (boreDiameter > 0) {
    if (boreDiameter < 2) fail('PARAMETER', 't-slot-nut boreDiameter must be at least 2 mm when enabled');
    const maxBore = Math.min(neckWidth, length) - 1.2;
    if (boreDiameter > maxBore) {
      fail('PARAMETER', `t-slot-nut boreDiameter (${boreDiameter} mm) leaves insufficient wall inside neckWidth/length (max ${maxBore.toFixed(1)} mm)`);
    }
  }
  const totalHeight = flangeThickness + neckHeight;
  if (boreDepth < 0) fail('PARAMETER', 't-slot-nut boreDepth must be non-negative');
  if (boreDiameter > 0 && boreDepth > 0 && boreDepth < totalHeight) {
    if (boreDepth < 2) fail('PARAMETER', 't-slot-nut blind boreDepth must be at least 2 mm');
    if (boreDepth > totalHeight - 0.8) {
      fail('PARAMETER', `t-slot-nut blind boreDepth (${boreDepth} mm) must leave at least 0.8 mm bottom stop floor (total height ${totalHeight.toFixed(1)} mm)`);
    }
  }
  if (neckBevel < 0) fail('PARAMETER', 't-slot-nut neckBevel must be non-negative');

  const section = buildSectionPoints(spec);
  const rawPrism = prismaticFromProfile({
    outer: polygonSegments(section),
    from: -length / 2,
    height: length,
    tag: `${at}.body`,
  });
  const rawBrep = brepFromPrismatic(rawPrism, { id: `${at}_body` });

  let body: Brep = transformBrep(rawBrep, UPRIGHT_FROM_XZ_EXTRUSION);

  if (boreDiameter > 0) {
    const isThrough = boreDepth <= 0 || boreDepth >= totalHeight;
    const z0 = isThrough ? -2 : totalHeight - boreDepth;
    const z1 = totalHeight + 2;
    const borePrism = prismaticFromProfile({
      outer: circleProfile(boreDiameter / 2),
      from: z0,
      height: z1 - z0,
      tag: `${at}.bore`,
    });
    const boreBrep = brepFromPrismatic(borePrism, { id: `${at}_bore` });
    body = booleanAnalytic(body, boreBrep, 'difference', { id: `${at}_bore_cut` });
  }

  const check = checkBrep(body, { strict: true });
  if (!check.valid || body.bodies.length !== 1) {
    fail('GEOMETRY', `t-slot-nut geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return body;
}
