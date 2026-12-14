import { circleProfileAt as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields, assertOptionalFinitePartFields } from './part-validation.js';
// Parametric External Geneva Wheel (Maltese-cross intermittent indexing wheel) builder (#2830).
//
// Builds an exact watertight analytical B-rep Geneva wheel using radial straight-flanked drive slots
// with semicircular slot bottoms, outer cylindrical rim arcs, exact concave locking-disc crescents,
// an optional coaxial mounting hub, and an optional keyed shaft bore.
import { booleanAnalytic } from '@barocss/cad/plugin';
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import type { ProfileSegmentInput, XY } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';

export interface GenevaWheelSpec {
  readonly slotCount: number;
  readonly centerDistance: number;
  readonly pinDiameter: number;
  readonly slotClearance: number;
  readonly thickness: number;
  readonly lockingRadius?: number;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly boreDiameter: number;
  readonly keywayWidth: number;
  readonly keywayDepth: number;
}

const TAU = 2 * Math.PI;

function boreWithKeywayProfile(rBore: number, kwW: number, kwD: number): ProfileSegmentInput[] {
  const halfW = kwW / 2;
  const yIntercept = Math.sqrt(Math.max(1e-6, rBore * rBore - halfW * halfW));
  const yTop = rBore + kwD;
  return [
    { kind: 'arc', start: [-halfW, yIntercept], center: [0, 0], direction: 'ccw' },
    { kind: 'line', start: [halfW, yIntercept] },
    { kind: 'line', start: [halfW, yTop] },
    { kind: 'line', start: [-halfW, yTop] },
  ];
}

/**
 * Build an exact watertight analytical B-rep External Geneva Wheel centered at the origin along +Z (#2830).
 */
export function buildGenevaWheel(
  spec: GenevaWheelSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    slotCount,
    centerDistance,
    pinDiameter,
    slotClearance,
    thickness,
    lockingRadius: lockingRadiusInput,
    hubDiameter,
    hubHeight,
    boreDiameter,
    keywayWidth,
    keywayDepth,
  } = spec;

  assertFinitePartFields(
    'geneva-wheel',
    {
      slotCount,
      centerDistance,
      pinDiameter,
      slotClearance,
      thickness,
      hubDiameter,
      hubHeight,
      boreDiameter,
      keywayWidth,
      keywayDepth,
    },
    fail,
  );
  assertOptionalFinitePartFields('geneva-wheel', { lockingRadius: lockingRadiusInput }, fail);
  if (lockingRadiusInput !== undefined && lockingRadiusInput < 0) {
    fail('PARAMETER', 'geneva-wheel lockingRadius must be non-negative');
  }
  if (!Number.isInteger(slotCount) || slotCount < 3 || slotCount > 12) {
    fail('PARAMETER', 'geneva-wheel slotCount must be an integer between 3 and 12');
  }
  if (!(centerDistance >= 24)) {
    fail('PARAMETER', 'geneva-wheel centerDistance must be at least 24 mm');
  }
  if (!(pinDiameter >= 2)) {
    fail('PARAMETER', 'geneva-wheel pinDiameter must be at least 2 mm');
  }
  if (!(slotClearance >= 0)) {
    fail('PARAMETER', 'geneva-wheel slotClearance must be non-negative');
  }
  if (!(thickness >= 1.5)) {
    fail('PARAMETER', 'geneva-wheel thickness must be at least 1.5 mm');
  }
  if (!(hubHeight >= 0)) {
    fail('PARAMETER', 'geneva-wheel hubHeight must be non-negative');
  }
  if (!(boreDiameter >= 0)) {
    fail('PARAMETER', 'geneva-wheel boreDiameter must be non-negative');
  }
  if (!(keywayWidth >= 0) || !(keywayDepth >= 0)) {
    fail('PARAMETER', 'geneva-wheel keywayWidth and keywayDepth must be non-negative');
  }

  const alpha = Math.PI / slotCount;
  const crankRadius = centerDistance * Math.sin(alpha);
  const nominalWheelR = centerDistance * Math.cos(alpha);
  const halfSlot = pinDiameter / 2 + slotClearance;
  const rOut = Math.hypot(nominalWheelR, halfSlot);

  const endClearance = Math.max(1.0, 2 * slotClearance);
  const rBottomCenter = centerDistance - crankRadius - endClearance;
  const rInner = rBottomCenter - halfSlot;
  if (!(rInner >= 3.5)) {
    fail('PARAMETER', `geneva-wheel geometry leaves too little center web (${(rInner * 2).toFixed(1)} mm) — increase centerDistance, add more slots, or reduce pinDiameter`);
  }

  const defaultLockR = crankRadius - halfSlot - 1.5;
  const rLock = lockingRadiusInput !== undefined && lockingRadiusInput > 0
    ? lockingRadiusInput
    : defaultLockR;
  if (!(rLock >= 3)) {
    fail('PARAMETER', 'geneva-wheel lockingRadius must be at least 3 mm (increase centerDistance or reduce slotCount/pinDiameter)');
  }
  if (!(centerDistance - rLock < rOut - 0.5)) {
    fail('PARAMETER', 'geneva-wheel lockingRadius is too small to engage the wheel outer rim');
  }
  if (!(centerDistance - rLock > rInner + 1.5)) {
    fail('PARAMETER', 'geneva-wheel lockingRadius cuts too deep into the central web');
  }

  const cosBeta = (centerDistance * centerDistance + rOut * rOut - rLock * rLock) / (2 * centerDistance * rOut);
  if (!(cosBeta > -1 && cosBeta < 1)) {
    fail('PARAMETER', 'geneva-wheel locking crescent does not cleanly intersect the outer wheel circle');
  }
  const beta = Math.acos(cosBeta);
  const gamma = Math.asin(halfSlot / rOut);
  if (!(beta < alpha - gamma - 0.012)) {
    fail('PARAMETER', 'geneva-wheel locking crescent overlaps the slot mouth — reduce lockingRadius or pinDiameter');
  }

  const hasHub = hubHeight > 1e-4;
  const rHub = hasHub ? hubDiameter / 2 : rInner;
  if (hasHub) {
    if (!(hubDiameter >= 6)) {
      fail('PARAMETER', 'geneva-wheel hubDiameter must be at least 6 mm when hubHeight > 0');
    }
    if (!(rHub <= rInner - 0.8)) {
      fail('PARAMETER', `geneva-wheel hubDiameter (${hubDiameter} mm) must stay clear of slot bottoms (max ${(Math.max(0, (rInner - 0.8) * 2)).toFixed(1)} mm)`);
    }
  }

  const rBore = boreDiameter / 2;
  const hasBore = rBore > 1e-4;
  const hasKeyway = hasBore && keywayWidth > 1e-4 && keywayDepth > 1e-4;
  if (hasBore) {
    const wallLimit = hasHub ? rHub : rInner;
    if (!(rBore <= wallLimit - 1.5)) {
      fail('PARAMETER', 'geneva-wheel boreDiameter leaves less than 1.5 mm radial wall thickness');
    }
    if (hasKeyway) {
      if (!(keywayWidth < boreDiameter - 0.5)) {
        fail('PARAMETER', 'geneva-wheel keywayWidth must be narrower than boreDiameter');
      }
      if (!(rBore + keywayDepth <= wallLimit - 1.0)) {
        fail('PARAMETER', 'geneva-wheel keywayDepth leaves less than 1.0 mm radial wall thickness');
      }
    }
  }

  const outer: ProfileSegmentInput[] = [];
  for (let k = 0; k < slotCount; k++) {
    const theta = (TAU * k) / slotCount;
    const phi = theta + alpha;
    const nextTheta = (TAU * (k + 1)) / slotCount;

    const ux = Math.cos(theta);
    const uy = Math.sin(theta);
    const tx = -uy;
    const ty = ux;

    const botCenter: XY = [rBottomCenter * ux, rBottomCenter * uy];
    const slotIn: XY = [botCenter[0] - halfSlot * tx, botCenter[1] - halfSlot * ty];
    const slotOut: XY = [botCenter[0] + halfSlot * tx, botCenter[1] + halfSlot * ty];

    const mouthPlus: XY = [rOut * Math.cos(theta + gamma), rOut * Math.sin(theta + gamma)];
    const crescentStart: XY = [rOut * Math.cos(phi - beta), rOut * Math.sin(phi - beta)];
    const crescentEnd: XY = [rOut * Math.cos(phi + beta), rOut * Math.sin(phi + beta)];
    const crescentCenter: XY = [centerDistance * Math.cos(phi), centerDistance * Math.sin(phi)];
    const nextMouthMinus: XY = [rOut * Math.cos(nextTheta - gamma), rOut * Math.sin(nextTheta - gamma)];

    // 1. Semicircular slot bottom (CW inward concavity around botCenter)
    outer.push({ kind: 'arc', start: slotIn, center: botCenter, direction: 'cw' });
    // 2. Straight upper slot flank outward to outer wheel rim
    outer.push({ kind: 'line', start: slotOut });
    // 3. Outer rim CCW arc from slot mouth to locking crescent start
    outer.push({ kind: 'arc', start: mouthPlus, center: [0, 0], direction: 'ccw' });
    // 4. Concave locking crescent CW arc centered at dwell driver axis
    outer.push({ kind: 'arc', start: crescentStart, center: crescentCenter, direction: 'cw' });
    // 5. Outer rim CCW arc from locking crescent end to next slot mouth
    outer.push({ kind: 'arc', start: crescentEnd, center: [0, 0], direction: 'ccw' });
    // 6. Straight lower flank inward to next slot bottom
    outer.push({ kind: 'line', start: nextMouthMinus });
  }

  const wheelPrism = prismaticFromProfile({
    outer,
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
    current = booleanAnalytic(current, hubBrep, 'union', { id: `${at}_hub_union` });
  }

  if (hasBore) {
    const boreOuter = hasKeyway
      ? boreWithKeywayProfile(rBore, keywayWidth, keywayDepth)
      : circleProfile([0, 0], rBore);
    const borePrism = prismaticFromProfile({
      outer: boreOuter,
      from: -1,
      height: totalHeight + 2,
      tag: `${at}.bore`,
    });
    const boreBrep = brepFromPrismatic(borePrism, { id: `${at}_bore` });
    current = booleanAnalytic(current, boreBrep, 'difference', { id: `${at}_bore_cut` });
  }

  const check = checkBrep(current, { strict: true });
  if (!check.valid || current.bodies.length !== 1) {
    fail('GEOMETRY', `geneva-wheel geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return current;
}
