// Sheet-metal Half-Shear forming tool builder (#2853).
//
// Forms a precision stamped locating dowel (cylindrical `round` or anti-rotation `obround` stadium)
// partially sheared out of a planar sheet-metal face, with an optional matching blind stamped
// recess on the opposite sheet skin face (true volume-conserving half-shear) and an optional
// lead-in chamfer on the protruding round dowel tip.
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import { transformBrep } from '@barocss/cad/plugin';
import {
  frameAffine,
  type EnclosureFaceFrame,
  type EnclosureFail,
} from '@barocss/cad/plugin';
import type { ProfileSegmentInput } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';
import { revolveProfile } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';

export type SheetHalfShearShape = 'round' | 'obround';
export type SheetHalfShearDirection = 'up' | 'down';

export interface SheetHalfShearParams {
  readonly center: readonly [number, number];
  readonly shape: SheetHalfShearShape;
  /** Dowel outer diameter (round) or width across flats (obround) in mm. */
  readonly diameter: number;
  /** Overall length of an obround half-shear in mm (ignored for `round`). */
  readonly slotLength: number;
  /** Sheared protrusion height measured from the outer sheet skin in mm. */
  readonly depth: number;
  /** Lead-in chamfer on the protruding round dowel tip in mm (`0` = crisp sheared edge). */
  readonly chamfer: number;
  /** Whether to stamp the matching opposite-face recess (true = classic half-shear; false = solid projection). */
  readonly recess: boolean;
  /** Protrusion direction relative to the picked skin face normal. */
  readonly direction: SheetHalfShearDirection;
  /** In-plane rotation angle in degrees (orients obround half-shear). */
  readonly angleDeg: number;
  /** Parent sheet thickness in mm. */
  readonly sheetThickness: number;
}

export interface SheetHalfShearBuildResult {
  readonly cutters: readonly Brep[];
  readonly additions: readonly Brep[];
}

// Maps revolveProfile's Y-axis revolution frame (X, Y=axis, Z) -> local (X, Y, Z=axis), det = +1.
const REVOLVE_Y_TO_Z: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];
const ZERO_OFFSET: Point = [0, 0, 0];
const REVOLVE_Y_AXIS = { origin: [0, 0] as [number, number], direction: [0, 1] as [number, number] };

function halfShearProfile(shape: SheetHalfShearShape, diameter: number, slotLength: number): ProfileSegmentInput[] {
  const r = diameter / 2;
  if (shape === 'round') {
    return [{ kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' }];
  }
  const halfSpan = (slotLength - diameter) / 2;
  return [
    { kind: 'line', start: [-halfSpan, -r] },
    { kind: 'arc', start: [halfSpan, -r], center: [halfSpan, 0], direction: 'ccw' },
    { kind: 'line', start: [halfSpan, r] },
    { kind: 'arc', start: [-halfSpan, r], center: [-halfSpan, 0], direction: 'ccw' },
  ];
}

/**
 * Build exact analytical B-rep cutter(s) and protruding dowel solid(s) for a sheet-metal Half-Shear (#2853).
 */
export function buildSheetHalfShearTools(
  frame: EnclosureFaceFrame,
  params: SheetHalfShearParams,
  at: string,
  fail: EnclosureFail,
): SheetHalfShearBuildResult {
  const { center, shape, diameter, slotLength, depth, chamfer, recess, direction, angleDeg, sheetThickness } = params;

  if (shape !== 'round' && shape !== 'obround') {
    fail('PARAMETER', `sheet-half-shear shape must be round or obround (got "${String(shape)}")`);
  }
  if (direction !== 'up' && direction !== 'down') {
    fail('PARAMETER', `sheet-half-shear direction must be up or down (got "${String(direction)}")`);
  }
  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'sheet-half-shear center must be finite [u, v] coordinates');
  }
  if (!Number.isFinite(sheetThickness) || !(sheetThickness > 0)) {
    fail('PARAMETER', 'sheet-half-shear sheetThickness must be finite and positive');
  }
  if (!Number.isFinite(diameter) || !(diameter >= 1.5)) fail('PARAMETER', 'sheet-half-shear diameter must be a finite number at least 1.5 mm');
  if (shape === 'obround' && (!Number.isFinite(slotLength) || !(slotLength >= diameter + 1.0))) {
    fail('PARAMETER', `obround sheet-half-shear slotLength (${slotLength} mm) must be finite and exceed diameter + 1.0 mm (${(diameter + 1.0).toFixed(1)} mm)`);
  }
  if (!Number.isFinite(depth) || !(depth >= 0.2)) fail('PARAMETER', 'sheet-half-shear depth must be a finite number at least 0.2 mm');
  if (!Number.isFinite(chamfer) || !(chamfer >= 0)) fail('PARAMETER', 'sheet-half-shear chamfer must be a finite non-negative number');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'sheet-half-shear angle must be finite');

  const t = Math.max(0.3, sheetThickness);
  const maxShearDepth = t * 0.85;
  if (recess && depth > maxShearDepth + 1e-9) {
    fail(
      'PARAMETER',
      `sheet-half-shear depth (${depth} mm) exceeds 85% of sheet thickness (${maxShearDepth.toFixed(2)} mm); reduce depth so the sheared slug remains attached`,
    );
  }

  const ligament = recess ? Math.max(0.15, t - depth) : t;
  const embed = Math.min(0.25, ligament * 0.45);
  const r = diameter / 2;
  const effectiveChamfer = shape === 'round' ? Math.min(chamfer, r * 0.4, depth * 0.45) : 0;

  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, center[0], center[1], angleRad);
  const profile = halfShearProfile(shape, diameter, slotLength);

  const cutters: Brep[] = [];
  const additions: Brep[] = [];

  const up = direction === 'up';
  const zAddFrom = up ? -embed : -(t + depth);
  const zAddTo = up ? depth : -(t - embed);
  const addHeight = zAddTo - zAddFrom;

  let dowelLocal: Brep;
  if (shape === 'round' && effectiveChamfer > 1e-4 && r - effectiveChamfer >= 0.5) {
    const c = effectiveChamfer;
    const revProfile: ProfileSegmentInput[] = up
      ? [
          { kind: 'line', start: [0, zAddFrom] },
          { kind: 'line', start: [r, zAddFrom] },
          { kind: 'line', start: [r, zAddTo - c] },
          { kind: 'line', start: [r - c, zAddTo] },
          { kind: 'line', start: [0, zAddTo] },
        ]
      : [
          { kind: 'line', start: [0, zAddFrom] },
          { kind: 'line', start: [r - c, zAddFrom] },
          { kind: 'line', start: [r, zAddFrom + c] },
          { kind: 'line', start: [r, zAddTo] },
          { kind: 'line', start: [0, zAddTo] },
        ];
    const revRaw = revolveProfile({
      id: `${at}_hs_dowel_rev`,
      profile: revProfile,
      axis: REVOLVE_Y_AXIS,
      angle: 360,
    });
    dowelLocal = transformBrep(revRaw, { matrix: REVOLVE_Y_TO_Z, offset: ZERO_OFFSET });
  } else {
    const dowelPrism = prismaticFromProfile({
      outer: profile,
      from: zAddFrom,
      height: addHeight,
      tag: `${at}.hs_dowel`,
    });
    dowelLocal = brepFromPrismatic(dowelPrism, { id: `${at}_hs_dowel_raw` });
  }

  const dowelPlaced = transformBrep(dowelLocal, placement);
  const dowelChk = checkBrep(dowelPlaced, { strict: true });
  if (!dowelChk.valid) {
    fail('GEOMETRY', `sheet-half-shear dowel is invalid: ${dowelChk.issues[0]}`);
  }
  additions.push(dowelPlaced);

  if (recess) {
    const overshoot = 0.35;
    const zCutFrom = up ? -(t + overshoot) : -depth;
    const cutHeight = depth + overshoot;
    const cutPrism = prismaticFromProfile({
      outer: profile,
      from: zCutFrom,
      height: cutHeight,
      tag: `${at}.hs_recess`,
    });
    const cutRaw = brepFromPrismatic(cutPrism, { id: `${at}_hs_recess_raw` });
    const cutPlaced = transformBrep(cutRaw, placement);
    const cutChk = checkBrep(cutPlaced, { strict: true });
    if (!cutChk.valid) {
      fail('GEOMETRY', `sheet-half-shear recess cutter is invalid: ${cutChk.issues[0]}`);
    }
    cutters.push(cutPlaced);
  }

  return { cutters, additions };
}
