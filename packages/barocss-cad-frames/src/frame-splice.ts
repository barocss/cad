import {
  assertFrameObject,
  assertFramePlacement,
  assertFrameSpecObject,
  circleHoleProfile,
  fmtVal,
  resolveFrameFail,
  resolveFrameTag,
} from './profile-helpers.js';
// Structural weldment bolted splice / fish plate builder (#2837).
//
// Builds an exact analytical B-rep rectangular or corner-chamfered structural splice plate
// with a symmetric two-sided bolt hole array spanning a frame member joint seam (AISC /
// Eurocode 3 / modular extrusion splice plate).
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import { transformBrep } from '@barocss/cad/plugin';
import type { XY } from '@barocss/cad/plugin';
import {
  frameAffine,
  type EnclosureFaceFrame,
  type EnclosureFail,
} from '@barocss/cad/plugin';
import type { ProfileSegmentInput } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';

export type FrameSpliceBoltRows = 1 | 2;

export interface FrameSpliceParams {
  readonly center: XY;
  readonly length: number;
  readonly width: number;
  readonly thickness: number;
  readonly chamfer: number;
  readonly boltDiameter: number;
  readonly boltsPerSide: number;
  readonly boltRows: FrameSpliceBoltRows;
  readonly seamSpan: number;
  readonly boltPitch: number;
  readonly rowGauge: number;
  readonly angleDeg: number;
  readonly embed: number;
}

function chamferedRectProfile(length: number, width: number, chamfer: number): ProfileSegmentInput[] {
  const hl = length / 2;
  const hw = width / 2;
  const c = Math.max(0, chamfer);
  if (c <= 1e-4) {
    return [
      { kind: 'line', start: [-hl, -hw] },
      { kind: 'line', start: [hl, -hw] },
      { kind: 'line', start: [hl, hw] },
      { kind: 'line', start: [-hl, hw] },
    ];
  }
  return [
    { kind: 'line', start: [-hl + c, -hw] },
    { kind: 'line', start: [hl - c, -hw] },
    { kind: 'line', start: [hl, -hw + c] },
    { kind: 'line', start: [hl, hw - c] },
    { kind: 'line', start: [hl - c, hw] },
    { kind: 'line', start: [-hl + c, hw] },
    { kind: 'line', start: [-hl, hw - c] },
    { kind: 'line', start: [-hl, -hw + c] },
  ];
}

/**
 * Compute symmetric bolt hole centers in plate-local `(u, v)` coordinates and validate
 * edge distances, chamfer clearance, and inter-hole ligaments.
 */
export function computeFrameSpliceBoltCenters(
  params: Pick<
    FrameSpliceParams,
    'length' | 'width' | 'chamfer' | 'boltDiameter' | 'boltsPerSide' | 'boltRows' | 'seamSpan' | 'boltPitch' | 'rowGauge'
  >,
  fail: EnclosureFail,
): XY[] {
  fail = resolveFrameFail(fail, 'frame-splice');
  assertFrameSpecObject(params, 'frame-splice', fail);
  const {
    length,
    width,
    chamfer,
    boltDiameter,
    boltsPerSide,
    boltRows,
    seamSpan,
    boltPitch,
    rowGauge,
  } = params;

  if (!Number.isFinite(length) || length < 16) fail('PARAMETER', 'frame-splice length must be a finite number at least 16 mm');
  if (!Number.isFinite(width) || width < 8) fail('PARAMETER', 'frame-splice width must be a finite number at least 8 mm');
  if (!Number.isFinite(chamfer) || chamfer < 0) fail('PARAMETER', 'frame-splice chamfer must be a finite non-negative number');
  if (chamfer >= Math.min(length, width) / 2 - 0.5) {
    fail('PARAMETER', `frame-splice chamfer (${chamfer} mm) is too large for plate (${length} × ${width} mm)`);
  }
  if (!Number.isFinite(boltDiameter) || boltDiameter < 1) fail('PARAMETER', 'frame-splice boltDiameter must be a finite number at least 1 mm');
  if (!Number.isInteger(boltsPerSide) || boltsPerSide < 1 || boltsPerSide > 4) {
    fail('PARAMETER', `frame-splice boltsPerSide must be an integer between 1 and 4 (got ${fmtVal(boltsPerSide)})`);
  }
  if (boltRows !== 1 && boltRows !== 2) {
    fail('PARAMETER', `frame-splice boltRows must be 1 or 2 (got ${fmtVal(boltRows)})`);
  }

  const r = boltDiameter / 2;
  const minLigament = 1.0;
  const minEdge = 1.0;

  if (!Number.isFinite(seamSpan) || seamSpan < boltDiameter + minLigament) {
    fail('PARAMETER', `frame-splice seamSpan (${seamSpan} mm) must leave at least 1 mm between inner bolt holes (Ø${boltDiameter} mm)`);
  }
  if (boltsPerSide > 1 && (!Number.isFinite(boltPitch) || boltPitch < boltDiameter + minLigament)) {
    fail('PARAMETER', `frame-splice boltPitch (${boltPitch} mm) must leave at least 1 mm between adjacent bolt holes (Ø${boltDiameter} mm)`);
  }
  if (boltRows === 2 && (!Number.isFinite(rowGauge) || rowGauge < boltDiameter + minLigament)) {
    fail('PARAMETER', `frame-splice rowGauge (${rowGauge} mm) must leave at least 1 mm between bolt rows (Ø${boltDiameter} mm)`);
  }

  const hl = length / 2;
  const hw = width / 2;
  const maxU = seamSpan / 2 + (boltsPerSide > 1 ? (boltsPerSide - 1) * boltPitch : 0);
  if (maxU + r + minEdge > hl) {
    fail('PARAMETER', `frame-splice bolt array exceeds plate length (${length} mm); reduce boltsPerSide, seamSpan, or boltPitch`);
  }
  const maxV = boltRows === 2 ? rowGauge / 2 : 0;
  if (maxV + r + minEdge > hw) {
    fail('PARAMETER', `frame-splice bolt rows exceed plate width (${width} mm); reduce rowGauge or increase width`);
  }

  // Verify corner chamfer diagonal clearance for outermost corner bolts: (hl - |u|) + (hw - |v|) >= c + (r + minEdge)*sqrt(2)
  if (chamfer > 1e-4) {
    const diagClearance = (hl - maxU) + (hw - maxV);
    const required = chamfer + (r + minEdge) * Math.SQRT2;
    if (diagClearance < required) {
      fail('PARAMETER', `frame-splice corner chamfer (${chamfer} mm) interferes with corner bolt holes`);
    }
  }

  const vCoords: number[] = boltRows === 2 ? [-rowGauge / 2, rowGauge / 2] : [0];
  const centers: XY[] = [];
  for (let side = -1; side <= 1; side += 2) {
    for (let col = 0; col < boltsPerSide; col++) {
      const u = side * (seamSpan / 2 + (col > 0 ? col * boltPitch : 0));
      for (const v of vCoords) {
        centers.push([u, v]);
      }
    }
  }
  return centers;
}

/**
 * Build an exact watertight B-rep structural splice plate on `frame` (#2837).
 */
export function buildFrameSplicePlate(
  frame: EnclosureFaceFrame,
  params: FrameSpliceParams,
  at: string,
  fail: EnclosureFail,
): Brep {
  fail = resolveFrameFail(fail, 'frame-splice');
  assertFrameObject(frame, 'frame-splice', fail);
  assertFrameSpecObject<FrameSpliceParams>(params, 'frame-splice', fail);
  at = resolveFrameTag(at, 'splice', 'frame-splice', fail);
  const { center, length, width, thickness, chamfer, boltDiameter, angleDeg, embed } = params;
  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'frame-splice center must be finite [u, v] coordinates');
  }
  if (!Number.isFinite(thickness) || thickness < 1) fail('PARAMETER', 'frame-splice thickness must be a finite number at least 1 mm');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'frame-splice angle must be a finite number');
  if (!Number.isFinite(embed) || embed < 0) fail('PARAMETER', 'frame-splice embed must be a finite non-negative number');

  const boltCenters = computeFrameSpliceBoltCenters(params, fail);
  const r = boltDiameter / 2;
  const outer = chamferedRectProfile(length, width, chamfer);
  const holes = boltCenters.map(c => circleHoleProfile(c, r));

  const prism = prismaticFromProfile({
    outer,
    holes,
    from: -embed,
    height: thickness + embed,
    tag: `${at}.splice`,
  });
  assertFramePlacement(frame, 'frame-splice', fail);
  const local = brepFromPrismatic(prism, { id: `${at}_splice` });
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placed = transformBrep(local, frameAffine(frame, center[0], center[1], angleRad));
  const check = checkBrep(placed, { strict: true });
  if (!check.valid) {
    fail('GEOMETRY', `frame-splice geometry is invalid: ${check.issues[0]}`);
  }
  return placed;
}
