// #1610: Real 3D B-Rep Sleeve Fit-Test Coupon Builder & Independent STEP Reopen Dimension Measurer
// Placed in `part/` layer (above `brep/` and `document/`) to preserve strict downward layer dependencies.
import { checkBrep, type Brep } from '../brep/brep-core.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { evaluateCadPart } from './part-model.js';
import type { CadPartDocument } from './part-types.js';
import type { MeasuredSleeveCoupon, SleeveFitCouponVariant } from '../document/fit-coupon.js';
import { dot } from '../core/vec3.js';

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function normalizeAxis(axis: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  return len > 1e-9 ? [axis[0] / len, axis[1] / len, axis[2] / len] : [0, 0, 1];
}

/**
 * Builds a real native 3D B-Rep solid for a single local sleeve fit-test coupon (revolved annular section
 * preserving exact bore diameter, wall thickness, engagement depth, and entry chamfer bevel).
 */
export function buildSleeveCouponBrep(variant: SleeveFitCouponVariant): { readonly brep: Brep; readonly valid: boolean; readonly volumeMM3: number } {
  const innerR = variant.boreDiameterMM * 0.5;
  const outerR = variant.outerDiameterMM * 0.5;
  const depth = variant.engagementDepthMM;

  const points: [number, number][] = [];
  if (variant.entryGeometry.kind === 'chamfer' && variant.entryGeometry.distanceMM > 0) {
    const cH = variant.entryGeometry.distanceMM;
    const cR = variant.entryGeometry.distanceMM / Math.tan((variant.entryGeometry.angleDeg * Math.PI) / 180);
    points.push(
      [innerR, 0],
      [outerR, 0],
      [outerR, depth],
      [innerR + cR, depth],
      [innerR, depth - cH],
    );
  } else {
    points.push(
      [innerR, 0],
      [outerR, 0],
      [outerR, depth],
      [innerR, depth],
    );
  }

  const partDoc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'profile',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'polygon',
        points,
      },
      {
        id: 'coupon',
        kind: 'revolve',
        sketch: 'profile',
        axis: { origin: [0, 0], direction: 'y' },
        angle: 360,
      },
    ],
  };

  const snapshot = evaluateCadPart(partDoc);
  const out = snapshot.outputs.find(o => o.id === 'coupon') ?? snapshot.outputs[snapshot.outputs.length - 1];
  if (!out) throw new Error(`Failed to build B-Rep for coupon ${variant.couponId}`);
  const report = checkBrep(out.brep, { strict: true });
  const mass = brepMassProperties(out.brep, 1);
  return { brep: out.brep, valid: report.valid, volumeMM3: mass.volume };
}

/**
 * Independently measures bore diameter, outer diameter, wall thickness, engagement depth,
 * entry chamfer, and axis directly from a coupon B-Rep (e.g., after STEP export/reopen).
 */
export function measureSleeveCouponBrep(brep: Brep, insertionAxis: readonly [number, number, number] = [0, 0, 1]): MeasuredSleeveCoupon {
  const report = checkBrep(brep, { strict: true });
  const mass = brepMassProperties(brep, 1);
  const axis = normalizeAxis(insertionAxis);

  const radiiAtZ = new Map<number, number[]>();
  let zMin = Infinity;
  let zMax = -Infinity;
  let rMinAll = Infinity;
  let rMaxAll = 0;

  for (const v of brep.vertices) {
    const p = v.point;
    const z = dot(p, axis);
    const px = p[0] - z * axis[0];
    const py = p[1] - z * axis[1];
    const pz = p[2] - z * axis[2];
    const r = Math.hypot(px, py, pz);
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
    if (r < rMinAll) rMinAll = r;
    if (r > rMaxAll) rMaxAll = r;
    const zKey = Math.round(z * 1e4) / 1e4;
    const list = radiiAtZ.get(zKey) ?? [];
    list.push(r);
    radiiAtZ.set(zKey, list);
  }

  const zTopKey = Math.round(zMax * 1e4) / 1e4;
  const topRadii = radiiAtZ.get(zTopKey) ?? [];
  const topInnerR = topRadii.length ? Math.min(...topRadii) : rMinAll;
  const entryChamferWidthMM = Math.max(0, topInnerR - rMinAll);
  const interiorZLevels = [...radiiAtZ.keys()].filter(z => z > zMin + 1e-3 && z < zMax - 1e-3).sort((a, b) => b - a);
  const entryChamferDepthMM = entryChamferWidthMM > 1e-5 && interiorZLevels.length > 0
    ? zMax - interiorZLevels[0]
    : 0;

  return {
    validBrep: report.valid,
    boreDiameterMM: round6(rMinAll * 2),
    outerDiameterMM: round6(rMaxAll * 2),
    wallThicknessMM: round6(rMaxAll - rMinAll),
    engagementDepthMM: round6(zMax - zMin),
    entryChamferWidthMM: round6(entryChamferWidthMM),
    entryChamferDepthMM: round6(entryChamferDepthMM),
    insertionAxis: axis,
    volumeMM3: mass.volume,
  };
}
