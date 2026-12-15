// Sheet-metal conduit / enclosure knock-out builder (#2790).
//
// Cuts analytical circular arc kerf slots leaving 2, 3, or 4 retaining micro-tabs around a primary
// knockout diameter (e.g. M20 / M25 conduit), with optional staggered dual-size concentric outer ring.
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import { transformBrep } from '@barocss/cad/plugin';
import {
  segReverse,
  type CurveRegion2,
  type CurveSegment2,
  type XY,
} from '@barocss/cad/plugin';
import {
  frameAffine,
  type EnclosureFaceFrame,
  type EnclosureFail,
} from '@barocss/cad/plugin';
import {
  brepFromPrismatic,
  type PrismaticSolid,
} from '@barocss/cad/plugin';

export interface SheetKnockoutParams {
  readonly center: XY;
  readonly diameter: number;
  readonly outerDiameter: number;
  readonly kerfWidth: number;
  readonly tabCount: number;
  readonly tabWidth: number;
  readonly angleDeg: number;
  readonly depth: number | null;
  readonly sheetThickness: number;
}

export interface SheetKnockoutBuildResult {
  readonly upright?: PrismaticSolid;
  readonly general?: readonly Brep[];
}

const TAU = 2 * Math.PI;

function annularSlotRing(
  center: XY,
  rIn: number,
  rOut: number,
  a0: number,
  a1: number,
  tag: string,
): CurveSegment2[] {
  const [cx, cy] = center;
  const pOut1: XY = [cx + rOut * Math.cos(a1), cy + rOut * Math.sin(a1)];
  const pIn1: XY = [cx + rIn * Math.cos(a1), cy + rIn * Math.sin(a1)];
  const pIn0: XY = [cx + rIn * Math.cos(a0), cy + rIn * Math.sin(a0)];
  const pOut0: XY = [cx + rOut * Math.cos(a0), cy + rOut * Math.sin(a0)];
  return [
    { kind: 'arc', c: center, r: rOut, t0: a0, sweep: a1 - a0, tag: `${tag}.out` },
    { kind: 'line', a: pOut1, b: pIn1, tag: `${tag}.e1` },
    { kind: 'arc', c: center, r: rIn, t0: a1, sweep: -(a1 - a0), tag: `${tag}.in` },
    { kind: 'line', a: pIn0, b: pOut0, tag: `${tag}.e0` },
  ];
}

function ringToLocalFrame(ring: readonly CurveSegment2[], vSign: 1 | -1): CurveSegment2[] {
  if (vSign === 1) return [...ring];
  const mapped: CurveSegment2[] = ring.map(s => {
    if (s.kind === 'line') return { ...s, a: [s.a[0], -s.a[1]], b: [s.b[0], -s.b[1]] };
    if (s.kind === 'arc') return { ...s, c: [s.c[0], -s.c[1]], t0: -s.t0, sweep: -s.sweep };
    return s;
  });
  return mapped.reverse().map(segReverse);
}

function prismaticFromRegions(regions: readonly CurveRegion2[], z0: number, z1: number, tag: string): PrismaticSolid {
  const lo = Math.min(z0, z1);
  const hi = Math.max(z0, z1);
  return {
    kind: 'prismatic-solid',
    slabs: [{ z0: lo, z1: hi, regions: [...regions] }],
    caps: [
      { z: lo, regions: [...regions], tag: `${tag}.bottom` },
      { z: hi, regions: [...regions], tag: `${tag}.top` },
    ],
  };
}

function appendRingSlots(
  out: CurveRegion2[],
  center: XY,
  diameter: number,
  kerfWidth: number,
  tabCount: number,
  tabWidth: number,
  baseAngleRad: number,
  tagPrefix: string,
  fail: EnclosureFail,
): void {
  const radius = diameter / 2;
  const rIn = radius - kerfWidth / 2;
  const rOut = radius + kerfWidth / 2;
  if (!(rIn >= 1.0)) {
    fail('PARAMETER', `sheet-knockout diameter (${diameter} mm) is too small for kerfWidth (${kerfWidth} mm)`);
  }
  const halfTabAngle = (tabWidth / 2) / radius;
  const sectorSpan = TAU / tabCount;
  const arcSpan = sectorSpan - 2 * halfTabAngle;
  if (!(arcSpan >= 0.15)) {
    fail('PARAMETER', `sheet-knockout tabWidth (${tabWidth} mm) × ${tabCount} tabs leaves insufficient arc slot span on Ø${diameter} mm`);
  }
  for (let k = 0; k < tabCount; k++) {
    const a0 = baseAngleRad + k * sectorSpan + halfTabAngle;
    const a1 = baseAngleRad + (k + 1) * sectorSpan - halfTabAngle;
    out.push({
      outer: annularSlotRing(center, rIn, rOut, a0, a1, `${tagPrefix}.s${k}`),
      holes: [],
    });
  }
}

/**
 * Build exact analytical annular-arc knockout cutters on a sheet-metal planar skin face (#2790).
 */
export function buildSheetKnockoutTools(
  targetIsUpright: boolean,
  frame: EnclosureFaceFrame,
  params: SheetKnockoutParams,
  at: string,
  fail: EnclosureFail,
): SheetKnockoutBuildResult {
  const {
    center,
    diameter,
    outerDiameter,
    kerfWidth,
    tabCount,
    tabWidth,
    angleDeg,
    depth,
    sheetThickness,
  } = params;

  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'sheet-knockout center must be finite [u, v] coordinates');
  }
  if (!Number.isFinite(sheetThickness) || !(sheetThickness > 0)) {
    fail('PARAMETER', 'sheet-knockout sheetThickness must be finite and positive');
  }
  if (!Number.isFinite(diameter) || !(diameter >= 6)) fail('PARAMETER', 'sheet-knockout diameter must be a finite number at least 6 mm');
  if (!Number.isFinite(kerfWidth) || !(kerfWidth >= 0.3)) fail('PARAMETER', 'sheet-knockout kerfWidth must be a finite number at least 0.3 mm');
  if (!Number.isInteger(tabCount) || tabCount < 2 || tabCount > 4) {
    fail('PARAMETER', 'sheet-knockout tabCount must be an integer between 2 and 4');
  }
  if (!Number.isFinite(tabWidth) || !(tabWidth >= 0.6)) fail('PARAMETER', 'sheet-knockout tabWidth must be a finite number at least 0.6 mm');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'sheet-knockout angle must be a finite number');
  if (depth !== null && (!Number.isFinite(depth) || !(depth >= 0.1))) {
    fail('PARAMETER', 'sheet-knockout depth must be a finite number at least 0.1 mm when specified');
  }
  if (!Number.isFinite(outerDiameter) || outerDiameter < 0) {
    fail('PARAMETER', 'sheet-knockout outerDiameter must be a finite non-negative number');
  }
  if (outerDiameter > 0 && outerDiameter < diameter + 2 * kerfWidth + 2.0) {
    fail('PARAMETER', `sheet-knockout outerDiameter (${outerDiameter} mm) must exceed inner diameter (${diameter} mm) by at least ${(2 * kerfWidth + 2).toFixed(1)} mm`);
  }

  const baseAngleRad = (angleDeg * Math.PI) / 180;
  const cutoutRegions: CurveRegion2[] = [];
  appendRingSlots(cutoutRegions, center, diameter, kerfWidth, tabCount, tabWidth, baseAngleRad, `${at}.ko.in`, fail);

  if (outerDiameter > 0) {
    // Stagger outer ring tabs halfway between inner ring tabs so knocking out the inner disc preserves the outer tabs.
    const staggerRad = baseAngleRad + Math.PI / tabCount;
    appendRingSlots(cutoutRegions, center, outerDiameter, kerfWidth, tabCount, tabWidth, staggerRad, `${at}.ko.out`, fail);
  }

  const cutDepth = depth !== null ? depth : sheetThickness + 0.25;
  const over = 0.25;

  if (targetIsUpright && frame.cardinalAxis === 'z') {
    const zFace = frame.origin[2];
    const sign = frame.cardinalSign;
    const z0 = sign > 0 ? zFace - cutDepth : zFace - over;
    const z1 = sign > 0 ? zFace + over : zFace + cutDepth;
    return { upright: prismaticFromRegions(cutoutRegions, z0, z1, `${at}.ko`) };
  }

  const placement = frameAffine(frame, 0, 0, 0);
  const cutters: Brep[] = cutoutRegions.map((region, idx) => {
    const localReg: CurveRegion2 = { outer: ringToLocalFrame(region.outer, frame.vSign), holes: [] };
    const prism = prismaticFromRegions([localReg], -cutDepth, over, `${at}.ko${idx}`);
    const localBrep = brepFromPrismatic(prism, { id: `${at}_ko_${idx}` });
    const placed = transformBrep(localBrep, placement);
    const check = checkBrep(placed, { strict: true });
    if (!check.valid) fail('GEOMETRY', `sheet-knockout cutter ${idx} is invalid: ${check.issues[0]}`);
    return placed;
  });
  return { general: cutters };
}
