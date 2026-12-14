import { circleProfileAt as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric asymmetric Ratchet Wheel (escapement / pawl gear) builder (#2828).
//
// Builds an exact watertight analytical B-rep ratchet wheel with configurable tooth count,
// tooth depth, tip land, pawl-catching rake angle, CW/CCW hand, optional coaxial mounting hub,
// and optional keyed shaft bore.
import { booleanAnalytic } from '@barocss/cad/plugin';
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import type { ProfileSegmentInput, XY } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';

export type RatchetHand = 'ccw' | 'cw';

export interface RatchetWheelSpec {
  readonly outerDiameter: number;
  readonly toothCount: number;
  readonly toothDepth: number;
  readonly thickness: number;
  readonly tipLand: number;
  readonly rakeAngle: number;
  readonly hand: RatchetHand;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly boreDiameter: number;
  readonly keywayWidth: number;
  readonly keywayDepth: number;
}

const TAU = 2 * Math.PI;

function ratchetOuterProfile(
  rOut: number,
  rRoot: number,
  toothCount: number,
  tipLand: number,
  rakeAngleDeg: number,
  hand: RatchetHand,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): ProfileSegmentInput[] {
  const dTheta = TAU / toothCount;
  const toothDepth = rOut - rRoot;
  const rakeRad = (rakeAngleDeg * Math.PI) / 180;
  const rawRakeDelta = Math.atan2(toothDepth * Math.tan(rakeRad), rOut);
  const rakeDelta = Math.max(-dTheta * 0.25, Math.min(dTheta * 0.35, rawRakeDelta));
  const landDelta = tipLand > 1e-3 ? tipLand / rOut : 0;

  if (rakeDelta + landDelta >= dTheta * 0.72) {
    fail('PARAMETER', 'ratchet-wheel tooth pitch is too narrow for the given tipLand and rakeAngle');
  }

  const pts: XY[] = [];
  for (let i = 0; i < toothCount; i++) {
    const theta0 = i * dTheta;
    const thetaTip0 = theta0 + rakeDelta;
    pts.push([rRoot * Math.cos(theta0), rRoot * Math.sin(theta0)]);
    pts.push([rOut * Math.cos(thetaTip0), rOut * Math.sin(thetaTip0)]);
    if (landDelta > 1e-4) {
      const thetaTip1 = thetaTip0 + landDelta;
      pts.push([rOut * Math.cos(thetaTip1), rOut * Math.sin(thetaTip1)]);
    }
  }

  const ordered = hand === 'cw'
    ? pts.map(([x, y]): XY => [x, -y]).reverse()
    : pts;
  return ordered.map(start => ({ kind: 'line', start }));
}

/**
 * Build an exact watertight analytical B-rep ratchet wheel centered at the origin along +Z (#2828).
 */
export function buildRatchetWheel(
  spec: RatchetWheelSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    outerDiameter,
    toothCount,
    toothDepth,
    thickness,
    tipLand,
    rakeAngle,
    hand,
    hubDiameter,
    hubHeight,
    boreDiameter,
    keywayWidth,
    keywayDepth,
  } = spec;

  if (hand !== 'cw' && hand !== 'ccw') {
    fail('PARAMETER', `ratchet-wheel hand must be cw or ccw (got ${String(hand)})`);
  }
  assertFinitePartFields(
    'ratchet-wheel',
    {
      outerDiameter,
      toothCount,
      toothDepth,
      thickness,
      tipLand,
      rakeAngle,
      hubDiameter,
      hubHeight,
      boreDiameter,
      keywayWidth,
      keywayDepth,
    },
    fail,
  );
  if (!(outerDiameter >= 16)) fail('PARAMETER', 'ratchet-wheel outerDiameter must be at least 16 mm');
  if (!Number.isInteger(toothCount) || toothCount < 6 || toothCount > 60) {
    fail('PARAMETER', 'ratchet-wheel toothCount must be an integer between 6 and 60');
  }
  if (!(toothDepth >= 0.8)) fail('PARAMETER', 'ratchet-wheel toothDepth must be at least 0.8 mm');
  if (!(thickness >= 1.5)) fail('PARAMETER', 'ratchet-wheel thickness must be at least 1.5 mm');
  if (!(tipLand >= 0)) fail('PARAMETER', 'ratchet-wheel tipLand must be non-negative');
  if (!Number.isFinite(rakeAngle) || rakeAngle < -15 || rakeAngle > 35) {
    fail('PARAMETER', 'ratchet-wheel rakeAngle must lie between -15° and 35°');
  }
  if (!(hubHeight >= 0)) fail('PARAMETER', 'ratchet-wheel hubHeight must be non-negative');
  if (!(boreDiameter >= 0)) fail('PARAMETER', 'ratchet-wheel boreDiameter must be non-negative');
  if (!(keywayWidth >= 0) || !(keywayDepth >= 0)) {
    fail('PARAMETER', 'ratchet-wheel keywayWidth and keywayDepth must be non-negative');
  }

  const rOut = outerDiameter / 2;
  const rRoot = rOut - toothDepth;
  if (!(rRoot >= 4)) {
    fail('PARAMETER', 'ratchet-wheel toothDepth leaves less than 8 mm root diameter');
  }

  const hasHub = hubHeight > 1e-4;
  const rHub = hasHub ? hubDiameter / 2 : rRoot;
  if (hasHub) {
    if (!(hubDiameter >= 6)) fail('PARAMETER', 'ratchet-wheel hubDiameter must be at least 6 mm when hubHeight > 0');
    if (!(rHub <= rRoot - 1.0)) {
      fail('PARAMETER', `ratchet-wheel hubDiameter (${hubDiameter} mm) must stay at least 2 mm inside root diameter (${(rRoot * 2).toFixed(1)} mm)`);
    }
  }

  const rBore = boreDiameter / 2;
  const hasBore = rBore > 1e-4;
  const hasKeyway = hasBore && keywayWidth > 1e-4 && keywayDepth > 1e-4;
  if (hasBore) {
    const wallLimit = hasHub ? rHub : rRoot;
    if (!(rBore <= wallLimit - 1.5)) {
      fail('PARAMETER', 'ratchet-wheel boreDiameter leaves less than 1.5 mm radial wall thickness');
    }
    if (hasKeyway) {
      if (!(keywayWidth < boreDiameter - 0.5)) {
        fail('PARAMETER', 'ratchet-wheel keywayWidth must be narrower than boreDiameter');
      }
      if (!(rBore + keywayDepth <= wallLimit - 1.2)) {
        fail('PARAMETER', 'ratchet-wheel keywayDepth leaves less than 1.2 mm wall thickness');
      }
    }
  }

  const outerProfile = ratchetOuterProfile(rOut, rRoot, toothCount, tipLand, rakeAngle, hand, fail);
  const wheelPrism = prismaticFromProfile({
    outer: outerProfile,
    from: 0,
    height: thickness,
    tag: `${at}.wheel`,
  });
  let current = brepFromPrismatic(wheelPrism, { id: `${at}_wheel` });

  const totalHeight = thickness + (hasHub ? hubHeight : 0);
  if (hasHub) {
    const embed = Math.min(0.5, thickness * 0.35);
    const hubPrism = prismaticFromProfile({
      outer: circleProfile([0, 0], rHub),
      from: thickness - embed,
      height: hubHeight + embed,
      tag: `${at}.hub`,
    });
    const hubBrep = brepFromPrismatic(hubPrism, { id: `${at}_hub` });
    current = booleanAnalytic(current, hubBrep, 'union', { id: `${at}_union_hub` });
  }

  if (hasBore) {
    const borePrism = prismaticFromProfile({
      outer: circleProfile([0, 0], rBore),
      from: -0.5,
      height: totalHeight + 1.0,
      tag: `${at}.bore`,
    });
    const boreBrep = brepFromPrismatic(borePrism, { id: `${at}_bore` });
    current = booleanAnalytic(current, boreBrep, 'difference', { id: `${at}_sub_bore` });

    if (hasKeyway) {
      const halfKw = keywayWidth / 2;
      const kwProfile: ProfileSegmentInput[] = [
        { kind: 'line', start: [0, -halfKw] },
        { kind: 'line', start: [rBore + keywayDepth, -halfKw] },
        { kind: 'line', start: [rBore + keywayDepth, halfKw] },
        { kind: 'line', start: [0, halfKw] },
      ];
      const kwPrism = prismaticFromProfile({
        outer: kwProfile,
        from: -0.5,
        height: totalHeight + 1.0,
        tag: `${at}.keyway`,
      });
      const kwBrep = brepFromPrismatic(kwPrism, { id: `${at}_keyway` });
      current = booleanAnalytic(current, kwBrep, 'difference', { id: `${at}_sub_kw` });
    }
  }

  const check = checkBrep(current, { strict: true });
  if (!check.valid) {
    fail('GEOMETRY', `ratchet-wheel geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return current;
}
