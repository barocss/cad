import { circleProfileAt as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// DIN 6336 ergonomic star / lobed clamping knob builder (#2820).
//
// Builds an exact watertight analytical B-rep knob from a revolved grip + hub body,
// equally spaced cylindrical perimeter finger-scallop cutouts, optional center shaft bore,
// and an optional coaxial hex-nut capture socket on the top or bottom face.
import { booleanAnalytic } from '@barocss/cad/plugin';
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import { transformBrep } from '@barocss/cad/plugin';
import type { ProfileSegmentInput, XY } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';
import { revolveProfile } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';

export type KnobPocketSide = 'top' | 'bottom' | 'none';

export interface LobedKnobSpec {
  readonly outerDiameter: number;
  readonly gripHeight: number;
  readonly lobeCount: number;
  readonly scallopRadius: number;
  readonly scallopDepth: number;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly boreDiameter: number;
  readonly boreDepth: number;
  readonly pocketSide: KnobPocketSide;
  readonly hexAcrossFlats: number;
  readonly hexDepth: number;
  readonly topChamfer: number;
}

const UPRIGHT_FROM_REVOLVE_Y: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

const ZERO_OFFSET: Point = [0, 0, 0];

function regularHexProfile(acrossFlats: number): ProfileSegmentInput[] {
  const rCirc = acrossFlats / Math.sqrt(3);
  const segs: ProfileSegmentInput[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    segs.push({ kind: 'line', start: [rCirc * Math.cos(a), rCirc * Math.sin(a)] });
  }
  return segs;
}

/**
 * Build an exact watertight analytical B-rep DIN 6336 star / lobed clamping knob along +Z (#2820).
 */
export function buildLobedKnob(
  spec: LobedKnobSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    outerDiameter,
    gripHeight,
    lobeCount,
    scallopRadius,
    scallopDepth,
    hubDiameter,
    hubHeight,
    boreDiameter,
    boreDepth,
    pocketSide,
    hexAcrossFlats,
    hexDepth,
    topChamfer,
  } = spec;

  if (pocketSide !== 'none' && pocketSide !== 'top' && pocketSide !== 'bottom') {
    fail('PARAMETER', `lobed-knob pocketSide must be none, top, or bottom (got ${String(pocketSide)})`);
  }
  assertFinitePartFields(
    'lobed-knob',
    {
      outerDiameter,
      gripHeight,
      lobeCount,
      scallopRadius,
      scallopDepth,
      hubDiameter,
      hubHeight,
      boreDiameter,
      boreDepth,
      hexAcrossFlats,
      hexDepth,
      topChamfer,
    },
    fail,
  );
  if (!(outerDiameter >= 16)) fail('PARAMETER', 'lobed-knob outerDiameter must be at least 16 mm');
  if (!(gripHeight >= 4)) fail('PARAMETER', 'lobed-knob gripHeight must be at least 4 mm');
  if (!Number.isInteger(lobeCount) || lobeCount < 3 || lobeCount > 8) {
    fail('PARAMETER', 'lobed-knob lobeCount must be an integer between 3 and 8');
  }
  if (!(scallopRadius >= 2)) fail('PARAMETER', 'lobed-knob scallopRadius must be at least 2 mm');
  if (!(scallopDepth >= 0.5)) fail('PARAMETER', 'lobed-knob scallopDepth must be at least 0.5 mm');
  if (!(scallopDepth <= scallopRadius * 1.4)) {
    fail('PARAMETER', 'lobed-knob scallopDepth must not exceed 1.4x scallopRadius');
  }
  if (!(hubHeight >= 0)) fail('PARAMETER', 'lobed-knob hubHeight must be non-negative');
  if (!(boreDiameter >= 0)) fail('PARAMETER', 'lobed-knob boreDiameter must be non-negative');
  if (!(boreDepth >= 0)) fail('PARAMETER', 'lobed-knob boreDepth must be non-negative');
  if (!(topChamfer >= 0)) fail('PARAMETER', 'lobed-knob topChamfer must be non-negative');

  const rOD = outerDiameter / 2;
  const rCore = rOD - scallopDepth;
  const hasHub = hubHeight > 1e-4;
  const rHub = hasHub ? hubDiameter / 2 : rCore;
  const totalHeight = (hasHub ? hubHeight : 0) + gripHeight;
  const rBore = boreDiameter / 2;

  if (hasHub) {
    if (!(hubDiameter >= 6)) fail('PARAMETER', 'lobed-knob hubDiameter must be at least 6 mm when hubHeight > 0');
    if (!(rHub <= rCore - 1.0)) {
      fail('PARAMETER', `lobed-knob hubDiameter (${hubDiameter} mm) must stay at least 2 mm inside the scalloped core diameter (${(rCore * 2).toFixed(1)} mm)`);
    }
  }
  if (rBore > 0) {
    const minWallRef = hasHub ? rHub : rCore;
    if (!(rBore <= minWallRef - 1.5)) {
      fail('PARAMETER', 'lobed-knob boreDiameter leaves less than 1.5 mm radial wall thickness');
    }
  }

  // Ensure perimeter finger scallops do not overlap and leave solid lobe tips.
  const rScallopCenter = rOD + scallopRadius - scallopDepth;
  const adjacentCenterChord = 2 * rScallopCenter * Math.sin(Math.PI / lobeCount);
  if (!(adjacentCenterChord >= 2 * scallopRadius + 1.5)) {
    fail('PARAMETER', 'lobed-knob perimeter scallops overlap; reduce scallopRadius, scallopDepth, or lobeCount');
  }

  const hasHex = pocketSide !== 'none' && hexAcrossFlats > 1e-4 && hexDepth > 1e-4;
  if (hasHex) {
    if (!(hexAcrossFlats >= 3)) fail('PARAMETER', 'lobed-knob hexAcrossFlats must be at least 3 mm');
    if (!(hexDepth >= 1)) fail('PARAMETER', 'lobed-knob hexDepth must be at least 1 mm');
    const rHexCirc = hexAcrossFlats / Math.sqrt(3);
    const pocketWallLimit = pocketSide === 'bottom' && hasHub ? rHub : rCore;
    if (!(rHexCirc <= pocketWallLimit - 1.2)) {
      fail('PARAMETER', 'lobed-knob hex pocket corners leave less than 1.2 mm radial wall thickness');
    }
    if (!(hexDepth <= totalHeight - 1.5)) {
      fail('PARAMETER', 'lobed-knob hexDepth must leave at least 1.5 mm solid thickness');
    }
  }

  // Build exact revolved profile in (r, z) plane.
  const maxChamfer = Math.min(gripHeight * 0.35, Math.max(0, rOD - Math.max(rBore, hasHex ? hexAcrossFlats / Math.sqrt(3) : 0) - 1.5));
  const cham = topChamfer > 1e-4 ? Math.min(topChamfer, maxChamfer) : 0;

  const isThroughBore = rBore > 1e-4 && (boreDepth <= 1e-4 || boreDepth >= totalHeight - 1e-4);
  const isBlindBore = rBore > 1e-4 && !isThroughBore;
  if (isBlindBore && !(boreDepth >= 1)) {
    fail('PARAMETER', 'lobed-knob blind boreDepth must be at least 1 mm');
  }

  const pts: XY[] = [];
  if (isThroughBore) {
    pts.push([rBore, 0]);
  } else if (isBlindBore) {
    pts.push([rBore, 0]);
  } else {
    pts.push([0, 0]);
  }

  if (hasHub) {
    pts.push([rHub, 0], [rHub, hubHeight], [rOD, hubHeight]);
  } else {
    pts.push([rOD, 0]);
  }

  if (cham > 1e-4) {
    pts.push([rOD, totalHeight - cham], [rOD - cham, totalHeight]);
  } else {
    pts.push([rOD, totalHeight]);
  }

  if (isThroughBore) {
    pts.push([rBore, totalHeight]);
  } else if (isBlindBore) {
    pts.push([0, totalHeight], [0, boreDepth], [rBore, boreDepth]);
  } else {
    pts.push([0, totalHeight]);
  }

  const revProfile: ProfileSegmentInput[] = pts.map(p => ({ kind: 'line', start: p }));
  const revolved = revolveProfile({
    id: `${at}_rev`,
    profile: revProfile,
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });

  let current = transformBrep(revolved, { matrix: UPRIGHT_FROM_REVOLVE_Y, offset: ZERO_OFFSET });

  // Subtract equally spaced perimeter cylindrical finger-grip scallops around the grip head.
  const zScallopFrom = (hasHub ? hubHeight : 0) - 0.5;
  const zScallopHeight = gripHeight + 1.0;
  for (let i = 0; i < lobeCount; i++) {
    const theta = (i * 2 * Math.PI) / lobeCount;
    const sx = rScallopCenter * Math.cos(theta);
    const sy = rScallopCenter * Math.sin(theta);
    const scallopPrism = prismaticFromProfile({
      outer: circleProfile([sx, sy], scallopRadius),
      from: zScallopFrom,
      height: zScallopHeight,
      tag: `${at}.scallop${i}`,
    });
    const scallopBrep = brepFromPrismatic(scallopPrism, { id: `${at}_scallop_${i}` });
    current = booleanAnalytic(current, scallopBrep, 'difference', { id: `${at}_sub_s${i}` });
  }

  // Subtract optional coaxial hex-nut capture pocket.
  if (hasHex) {
    const hexFrom = pocketSide === 'top' ? totalHeight - hexDepth : -0.5;
    const hexHeight = hexDepth + 0.5;
    const hexPrism = prismaticFromProfile({
      outer: regularHexProfile(hexAcrossFlats),
      from: hexFrom,
      height: hexHeight,
      tag: `${at}.hex`,
    });
    const hexBrep = brepFromPrismatic(hexPrism, { id: `${at}_hex` });
    current = booleanAnalytic(current, hexBrep, 'difference', { id: `${at}_sub_hex` });
  }

  const check = checkBrep(current, { strict: true });
  if (!check.valid) {
    fail('GEOMETRY', `lobed-knob geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return current;
}
