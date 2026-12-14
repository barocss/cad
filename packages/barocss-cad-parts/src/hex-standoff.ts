import { circleOriginProfile as circleProfile } from './profile-helpers.js';
// Hexagonal PCB & enclosure standoff spacer generator (DIN/ISO M2.5–M10, #2821 Stage 2).
// Built purely on `@barocss/cad` public APIs and registered via `PartOperationRegistry`.
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad';

export type HexStandoffStyle = 'female-female' | 'male-female';

export interface HexStandoffSpec {
  readonly id?: string;
  readonly style?: HexStandoffStyle;
  /** Width across hex flats (mm, e.g. 5.5 for M3, 7 for M4, 8 for M5). */
  readonly acrossFlats: number;
  /** Hex body height (mm). */
  readonly bodyHeight: number;
  /** Internal tapped/clearance bore diameter (mm). */
  readonly boreDiameter: number;
  /** Blind bore depth from bottom face (mm, male-female only; defaults to 65% of bodyHeight). */
  readonly boreDepth?: number;
  /** External male stud outer diameter (mm, male-female only). */
  readonly studDiameter?: number;
  /** External male stud protrusion length above hex body (mm, male-female only). */
  readonly studLength?: number;
  /** Optional XY placement center (mm, default `[0, 0]`). */
  readonly center?: XY;
  /** Optional base Z offset (mm, default `0`). */
  readonly from?: number;
}

export interface HexStandoffResult {
  readonly brep: Brep;
  readonly style: HexStandoffStyle;
  readonly acrossFlats: number;
  readonly acrossCorners: number;
  readonly totalHeight: number;
}

function hexOuterProfile(acrossFlats: number): ProfileSegmentInput[] {
  const radius = acrossFlats / Math.sqrt(3);
  return Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3;
    return { kind: 'line', start: [radius * Math.cos(a), radius * Math.sin(a)] as XY };
  });
}

/**
 * Build a strict watertight B-rep hexagonal PCB/enclosure standoff spacer (`female-female` or `male-female`).
 */
export function buildHexStandoff(spec: HexStandoffSpec): HexStandoffResult {
  const id = spec.id?.trim() || 'hex_standoff';
  const style: HexStandoffStyle = spec.style === 'male-female' ? 'male-female' : 'female-female';
  const acrossFlats = spec.acrossFlats;
  const bodyHeight = spec.bodyHeight;
  const boreDiameter = spec.boreDiameter;
  const center: XY = spec.center === undefined ? [0, 0] : spec.center;
  const from = spec.from === undefined ? 0 : spec.from;

  if (!(Number.isFinite(acrossFlats) && acrossFlats >= 3)) {
    throw new RangeError('hex-standoff acrossFlats must be at least 3 mm');
  }
  if (!(Number.isFinite(bodyHeight) && bodyHeight >= 2)) {
    throw new RangeError('hex-standoff bodyHeight must be at least 2 mm');
  }
  if (!(Number.isFinite(boreDiameter) && boreDiameter >= 1)) {
    throw new RangeError('hex-standoff boreDiameter must be at least 1 mm');
  }
  if (!(boreDiameter <= acrossFlats - 1.0)) {
    throw new RangeError(`hex-standoff boreDiameter (${boreDiameter} mm) leaves less than 0.5 mm wall inside acrossFlats (${acrossFlats} mm)`);
  }
  if (!Array.isArray(center) || center.length !== 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    throw new RangeError('hex-standoff center must be a finite [x, y] tuple');
  }
  if (!Number.isFinite(from)) {
    throw new RangeError(`hex-standoff from (${from} mm) must be a finite number`);
  }

  const hexOuter = hexOuterProfile(acrossFlats);
  const boreR = boreDiameter / 2;
  let brep: Brep;
  let totalHeight = bodyHeight;

  if (style === 'female-female') {
    const prism = prismaticFromProfile({
      outer: hexOuter,
      holes: [circleProfile(boreR)],
      from: 0,
      height: bodyHeight,
      tag: `${id}.body`,
    });
    brep = brepFromPrismatic(prism, { id });
  } else {
    const studDiameter = spec.studDiameter ?? boreDiameter;
    const studLength = spec.studLength ?? Math.max(4, Math.min(10, bodyHeight * 0.5));
    const boreDepth = spec.boreDepth ?? Math.min(bodyHeight - 1.0, Math.max(1.0, bodyHeight * 0.65));

    if (!(Number.isFinite(studDiameter) && studDiameter >= 1 && studDiameter <= acrossFlats - 0.6)) {
      throw new RangeError(`hex-standoff studDiameter (${studDiameter} mm) must lie within [1, acrossFlats - 0.6] mm`);
    }
    if (!(Number.isFinite(studLength) && studLength >= 1.5)) {
      throw new RangeError('hex-standoff studLength must be at least 1.5 mm');
    }
    if (!(Number.isFinite(boreDepth) && boreDepth >= 1 && boreDepth <= bodyHeight - 1.0)) {
      throw new RangeError(`hex-standoff boreDepth (${boreDepth} mm) must leave at least 1 mm web below the stud shoulder`);
    }

    const bodyBrep = brepFromPrismatic(
      prismaticFromProfile({ outer: hexOuter, from: 0, height: bodyHeight, tag: `${id}.body` }),
      { id: `${id}_body` },
    );
    const embed = Math.min(0.5, bodyHeight * 0.15);
    const studBrep = brepFromPrismatic(
      prismaticFromProfile({
        outer: circleProfile(studDiameter / 2),
        from: bodyHeight - embed,
        height: studLength + embed,
        tag: `${id}.stud`,
      }),
      { id: `${id}_stud` },
    );
    const united = booleanAnalytic(bodyBrep, studBrep, 'union', { id: `${id}_with_stud` });
    const boreCutter = brepFromPrismatic(
      prismaticFromProfile({
        outer: circleProfile(boreR),
        from: -0.5,
        height: boreDepth + 0.5,
        tag: `${id}.bore`,
      }),
      { id: `${id}_bore` },
    );
    brep = booleanAnalytic(united, boreCutter, 'difference', { id });
    totalHeight = bodyHeight + studLength;
  }

  if (center[0] !== 0 || center[1] !== 0 || from !== 0) {
    brep = transformBrep(brep, {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [center[0], center[1], from],
    });
  }

  const report = checkBrep(brep, { strict: true });
  if (!report.valid) {
    throw new Error(`hex-standoff geometry check failed: ${report.issues[0]}`);
  }

  return {
    brep,
    style,
    acrossFlats,
    acrossCorners: (2 * acrossFlats) / Math.sqrt(3),
    totalHeight,
  };
}
