// Sheet Metal Path Flange (issue #1335): sweeps a sheet-metal bend + flange profile
// along a connected G1 path of lines and tangent circular arcs, returning strict-valid B-rep
// with analytic descriptors and exact SheetReport metadata for unfolding.
import {
  curveDomain,
  evaluateCurve,
  validateCurve,
} from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub, unit } from '@barocss/cad/plugin';
import type { Brep, BrepEdge, BrepFace } from '@barocss/cad/plugin';
import type { Curve, Point, Surface } from '@barocss/cad/plugin';
import type { AnalyticSurfaceDescriptor } from '@barocss/cad/plugin';
import { faceGeometry } from '@barocss/cad/plugin';
import { circleOf } from '@barocss/cad/plugin';
import { prismaticFromProfile } from '@barocss/cad/plugin';
import type { XY } from '@barocss/cad/plugin';
import {
  bendAllowance,
  bendDeduction,
  bendTableProblem,
  lookupBend,
  outsideSetback,
  type BendTable,
  type BendTableUse,
  type SheetBendReport,
  type SheetCurvedBendReport,
  type SheetReport,
} from './sheet-metal.js';
import {
  arcCurve3D,
  applyBrepSurgery,
  buildBrep,
  checkBrep,
  dir3D,
  dist2,
  lineCurve as coreLineCurve,
  normalizeConnectedPath,
  orientLoopUses,
  pathFromCurveSegments2,
  pathFromPoints,
  perpLeft,
  perpRight,
  planeSurfaceForPoints,
  revolveSectionPatch,
  ruledArcCylinderSurface,
  to2D,
  to3D,
  VertexPool,
  WORLD_XY_FRAME,
  type ConnectedPath2D,
  type Frame3D,
  type PathSeg2D,
} from './sheet-path-utils.js';

export type PathFlangeMeasure = 'outer' | 'inner' | 'tangent';
export type PathFlangePosition = 'material-inside' | 'material-outside' | 'bend-outside';

export interface SectionVertexRZ {
  readonly u: number;
  readonly z: number;
}

interface CrossSectionProfile {
  /** Ordered boundary vertices along outer loop in section (u along wOut, z along skin normal). */
  readonly pts: readonly SectionVertexRZ[];
  /** For each edge i (pts[i] -> pts[(i+1)%n]), either 'line' or 'arc' bend segment. */
  readonly segs: readonly (
    | { readonly kind: 'line'; readonly role: string; readonly normal2D: XY }
    | {
        readonly kind: 'arc';
        readonly role: 'bend.inner' | 'bend.outer';
        readonly centerU: number;
        readonly centerZ: number;
        readonly radius: number;
        readonly phi0: number;
        readonly sweep: number;
        readonly outwardSign: 1 | -1;
      }
  )[];
  readonly setback: number;
  readonly straightLeg: number;
  readonly minU: number;
  readonly maxU: number;
  readonly hasBaseWeb: boolean;
}

/** Build the closed 2D cross-section polygon in (u, z) where u = 0 is the bend start / wall join plane. */
function buildFlangeCrossSection(params: {
  readonly thickness: number;
  readonly bendRadius: number;
  readonly angleDeg: number;
  readonly height: number;
  readonly measure: PathFlangeMeasure;
  readonly position: PathFlangePosition;
  readonly direction: 'up' | 'down';
  readonly webWidth?: number; // present for standalone swept flange; absent for attached flange
  readonly fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', msg: string) => never;
}): CrossSectionProfile {
  const { thickness: T, bendRadius: R, angleDeg, height: H, measure, position, direction, webWidth, fail } = params;
  if (!(angleDeg > 0 && angleDeg < 180)) {
    fail('PARAMETER', `[BEND_ANGLE] bend angle must be strictly between 0° and 180° (got ${angleDeg})`);
  }
  const theta = (angleDeg * Math.PI) / 180;
  const tanHalf = Math.tan(theta / 2);
  const ossb = outsideSetback(theta, R, T);
  const issb = R * tanHalf;

  let straightLeg: number;
  if (measure === 'tangent') straightLeg = H;
  else if (measure === 'outer') straightLeg = H - ossb;
  else straightLeg = H - issb;

  if (!(straightLeg > 1e-3)) {
    fail(
      'PARAMETER',
      `[BEND_DOES_NOT_FIT] flange height ${H} mm with ${measure} measure is too small for R ${R} + T ${T} at ${angleDeg}°`,
    );
  }

  let setback = 0;
  if (position === 'material-inside') setback = ossb;
  else if (position === 'material-outside') setback = issb;
  else setback = 0;

  let webStartU = 0;
  const hasBaseWeb = webWidth !== undefined;
  if (webWidth !== undefined) {
    // Web extends inward toward negative u; outer reference sharp is at u = setback.
    const refU = position === 'bend-outside' ? 0 : setback;
    webStartU = refU - webWidth;
    if (!(webStartU < -1e-3)) {
      fail(
        'PARAMETER',
        `[BEND_DOES_NOT_FIT] flange width ${webWidth} mm is too narrow to clear the bend setback (${+refU.toFixed(3)} mm)`,
      );
    }
  }

  // Canonical +Z upward frame; flip Z sign cleanly at end if direction === 'down'.
  const zSign = direction === 'down' ? -1 : 1;
  const mapZ = (z: number) => z * zSign;
  const sinT = Math.sin(theta), cosT = Math.cos(theta);
  const cu = 0, cz = T + R;
  const pIn1U = R * sinT, pIn1Z = T + R * (1 - cosT);
  const pOut1U = (R + T) * sinT, pOut1Z = T + R - (R + T) * cosT;
  const dLegU = cosT, dLegZ = sinT;
  const pIn2U = pIn1U + straightLeg * dLegU, pIn2Z = pIn1Z + straightLeg * dLegZ;
  const pOut2U = pOut1U + straightLeg * dLegU, pOut2Z = pOut1Z + straightLeg * dLegZ;

  // Inner leg normal points toward (-sinT, cosT); outer leg normal points toward (sinT, -cosT).
  const nInnerLeg: XY = [-sinT, cosT * zSign];
  const nOuterLeg: XY = [sinT, -cosT * zSign];
  const nTip: XY = [cosT, sinT * zSign];

  const ptsRaw: SectionVertexRZ[] = hasBaseWeb
    ? [
        { u: webStartU, z: mapZ(0) },
        { u: 0, z: mapZ(0) },
        { u: pOut1U, z: mapZ(pOut1Z) },
        { u: pOut2U, z: mapZ(pOut2Z) },
        { u: pIn2U, z: mapZ(pIn2Z) },
        { u: pIn1U, z: mapZ(pIn1Z) },
        { u: 0, z: mapZ(T) },
        { u: webStartU, z: mapZ(T) },
      ]
    : [
        { u: 0, z: mapZ(0) },
        { u: pOut1U, z: mapZ(pOut1Z) },
        { u: pOut2U, z: mapZ(pOut2Z) },
        { u: pIn2U, z: mapZ(pIn2Z) },
        { u: pIn1U, z: mapZ(pIn1Z) },
        { u: 0, z: mapZ(T) },
      ];

  // Note orientation in (u, z): when zSign = +1, CCW order goes (u_web,0)->(0,0)->out1->out2->in2->in1->(0,T)->(u_web,T).
  // Arc phi in (u, z) when zSign = +1 goes from -pi/2 to -pi/2 + theta (CCW);
  // when zSign = -1, z is mirrored so centerZ = -cz, phi0 = +pi/2, sweep = -theta.
  const arcCenterZ = mapZ(cz);
  const arcPhi0 = zSign > 0 ? -Math.PI / 2 : Math.PI / 2;
  const arcSweepOut = zSign > 0 ? theta : -theta;
  const arcSweepIn = -arcSweepOut;

  const segs: CrossSectionProfile['segs'][number][] = hasBaseWeb
    ? [
        { kind: 'line', role: 'web.outer', normal2D: [0, -zSign] },
        { kind: 'arc', role: 'bend.outer', centerU: cu, centerZ: arcCenterZ, radius: R + T, phi0: arcPhi0, sweep: arcSweepOut, outwardSign: 1 },
        { kind: 'line', role: 'leg.outer', normal2D: nOuterLeg },
        { kind: 'line', role: 'tip', normal2D: nTip },
        { kind: 'line', role: 'leg.inner', normal2D: nInnerLeg },
        { kind: 'arc', role: 'bend.inner', centerU: cu, centerZ: arcCenterZ, radius: R, phi0: arcPhi0 + arcSweepOut, sweep: arcSweepIn, outwardSign: -1 },
        { kind: 'line', role: 'web.inner', normal2D: [0, zSign] },
        { kind: 'line', role: 'web.end', normal2D: [-1, 0] },
      ]
    : [
        { kind: 'arc', role: 'bend.outer', centerU: cu, centerZ: arcCenterZ, radius: R + T, phi0: arcPhi0, sweep: arcSweepOut, outwardSign: 1 },
        { kind: 'line', role: 'leg.outer', normal2D: nOuterLeg },
        { kind: 'line', role: 'tip', normal2D: nTip },
        { kind: 'line', role: 'leg.inner', normal2D: nInnerLeg },
        { kind: 'arc', role: 'bend.inner', centerU: cu, centerZ: arcCenterZ, radius: R, phi0: arcPhi0 + arcSweepOut, sweep: arcSweepIn, outwardSign: -1 },
        { kind: 'line', role: 'attach', normal2D: [-1, 0] },
      ];

  let minU = Infinity, maxU = -Infinity;
  for (const p of ptsRaw) {
    if (p.u < minU) minU = p.u;
    if (p.u > maxU) maxU = p.u;
  }
  return { pts: ptsRaw, segs, setback, straightLeg, minU, maxU, hasBaseWeb };
}

/** Subdivide arc segments larger than 180° so every arc surface keeps rational knots valid without closed seams. */
function splitArcSegmentsForNurbs(path: ConnectedPath2D): PathSeg2D[] {
  const out: PathSeg2D[] = [];
  for (const s of path.segments) {
    if (s.kind === 'line') {
      out.push(s);
      continue;
    }
    const parts = Math.max(1, Math.ceil(Math.abs(s.sweep) / Math.PI - 1e-12));
    if (parts === 1) {
      out.push(s);
      continue;
    }
    const ds = s.sweep / parts;
    const sign = s.ccw ? 1 : -1;
    let prevStart = s.start;
    for (let k = 0; k < parts; k++) {
      const a0 = s.startAngle + k * ds;
      const a1 = s.startAngle + (k + 1) * ds;
      const end: XY = k === parts - 1 ? s.end : [s.center[0] + s.radius * Math.cos(a1), s.center[1] + s.radius * Math.sin(a1)];
      out.push({
        kind: 'arc',
        start: prevStart,
        end,
        center: s.center,
        radius: s.radius,
        startAngle: a0,
        sweep: ds,
        ccw: s.ccw,
        length: Math.abs(ds) * s.radius,
        t0: [-Math.sin(a0) * sign, Math.cos(a0) * sign],
        t1: [-Math.sin(a1) * sign, Math.cos(a1) * sign],
      });
      prevStart = end;
    }
  }
  return out;
}

interface SweptBuildResult {
  readonly vertices: VertexPool;
  readonly edges: { readonly id: string; readonly name?: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly tolerance?: number }[];
  readonly faces: Parameters<typeof buildBrep>[0]['bodies'][0]['shells'][0]['faces'][number][];
  readonly attachmentUses: readonly { readonly spanIdx: number; readonly topEdge: string; readonly botEdge: string; readonly startEdge: string; readonly endEdge: string }[];
  readonly bendReports: SheetBendReport[];
  readonly curvedBends: SheetCurvedBendReport[];
  readonly fixedFaceName: string;
}

/** Construct exact B-rep topology & surfaces for a swept cross-section along an ordered G1 path of lines & arcs. */
function buildSweptPathFlangeGeometry(params: {
  readonly id: string;
  readonly frame: Frame3D;
  readonly path: ConnectedPath2D;
  readonly flangeSide: 'left' | 'right'; // direction of +u (toward bent flange) looking along path
  readonly profile: CrossSectionProfile;
  readonly thickness: number;
  readonly bendRadius: number;
  readonly angleDeg: number;
  readonly kFactor?: number;
  readonly bendTable?: BendTable;
  readonly direction: 'up' | 'down';
  readonly attachMode: boolean;
  readonly existingFixedFace?: string;
  readonly fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', msg: string) => never;
}): SweptBuildResult {
  const { id, frame, path, flangeSide, profile, thickness: T, bendRadius: R, angleDeg, kFactor, bendTable, direction, attachMode, existingFixedFace, fail } = params;
  const subSegs = splitArcSegmentsForNurbs(path);
  const wOutOf = (t: XY): XY => (flangeSide === 'right' ? perpRight(t) : perpLeft(t));

  // Verify curved spans never fold past axis of curvature (minimum radius > tol).
  for (const s of subSegs) {
    if (s.kind !== 'arc') continue;
    const w0 = wOutOf(s.t0);
    const e0: XY = [(s.start[0] - s.center[0]) / s.radius, (s.start[1] - s.center[1]) / s.radius];
    const radialSign: 1 | -1 = w0[0] * e0[0] + w0[1] * e0[1] >= 0 ? 1 : -1;
    const minR = radialSign > 0 ? s.radius + profile.minU : s.radius - profile.maxU;
    if (!(minR > 1e-2)) {
      fail(
        'GEOMETRY',
        `[BEND_DOES_NOT_FIT] arc radius ${+s.radius.toFixed(3)} mm is too tight for the swept flange cross-section (minimum clearance ${+minR.toFixed(3)} mm)`,
      );
    }
  }

  const vPool = new VertexPool(`${id}_pf`, 1e-6);
  const edges: { id: string; name?: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  const faces: Parameters<typeof buildBrep>[0]['bodies'][0]['shells'][0]['faces'][number][] = [];

  const nPts = profile.pts.length;
  const nSeg = subSegs.length;
  const nStations = path.closed ? nSeg : nSeg + 1;

  // Build vertex ids and cross-section edges at every station.
  const stationVIds: string[][] = [];
  const stationSecEdgeIds: string[][] = []; // [station][secIdx]: p[secIdx] -> p[(secIdx+1)%nPts]
  const stationPos3D = (stIdx: number, pt: SectionVertexRZ): Point => {
    const segIdx = stIdx < nSeg ? stIdx : nSeg - 1;
    const seg = subSegs[segIdx];
    const xyBase = stIdx === nSeg && !path.closed ? seg.end : seg.start;
    const tan = stIdx === nSeg && !path.closed ? seg.t1 : seg.t0;
    const wOut = wOutOf(tan);
    const p2: XY = [xyBase[0] + pt.u * wOut[0], xyBase[1] + pt.u * wOut[1]];
    return to3D(frame, p2, pt.z);
  };

  for (let k = 0; k < nStations; k++) {
    const segIdx = k < nSeg ? k : nSeg - 1;
    const seg = subSegs[segIdx];
    const xyBase = k === nSeg && !path.closed ? seg.end : seg.start;
    const tan = k === nSeg && !path.closed ? seg.t1 : seg.t0;
    const wOut = wOutOf(tan);
    const wDir3 = dir3D(frame, wOut);
    const zDir3 = frame.normal;

    const vRow: string[] = [];
    for (let j = 0; j < nPts; j++) {
      vRow.push(vPool.getOrAdd(stationPos3D(k, profile.pts[j])));
    }
    stationVIds.push(vRow);

    const eRow: string[] = [];
    for (let j = 0; j < nPts; j++) {
      const s = profile.segs[j];
      const nextJ = (j + 1) % nPts;
      const eid = `${id}_st${k}_s${j}`;
      let curve: Curve;
      if (s.kind === 'line') {
        curve = coreLineCurve(eid, stationPos3D(k, profile.pts[j]), stationPos3D(k, profile.pts[nextJ]));
      } else {
        const c2: XY = [xyBase[0] + s.centerU * wOut[0], xyBase[1] + s.centerU * wOut[1]];
        const c3 = to3D(frame, c2, s.centerZ);
        const uA: Point = [
          wDir3[0] * Math.cos(s.phi0) + zDir3[0] * Math.sin(s.phi0),
          wDir3[1] * Math.cos(s.phi0) + zDir3[1] * Math.sin(s.phi0),
          wDir3[2] * Math.cos(s.phi0) + zDir3[2] * Math.sin(s.phi0),
        ];
        const vA: Point = [
          -wDir3[0] * Math.sin(s.phi0) + zDir3[0] * Math.cos(s.phi0),
          -wDir3[1] * Math.sin(s.phi0) + zDir3[1] * Math.cos(s.phi0),
          -wDir3[2] * Math.sin(s.phi0) + zDir3[2] * Math.cos(s.phi0),
        ];
        curve = arcCurve3D(eid, c3, uA, vA, s.radius, s.sweep);
      }
      validateCurve(curve);
      edges.push({ id: eid, curve, vertices: [vRow[j], vRow[nextJ]], tolerance: 1e-6 });
      eRow.push(eid);
    }
    stationSecEdgeIds.push(eRow);
  }

  // Track long edges between stations [segIdx][ptIdx].
  const longEdgeIds: string[][] = [];
  const curveById = new Map(edges.map(e => [e.id, e.curve]));
  const attachmentUses: { spanIdx: number; topEdge: string; botEdge: string; startEdge: string; endEdge: string }[] = [];

  // Resolve bend rules once for reporting.
  let usedK = kFactor;
  let tableUse: BendTableUse | undefined;
  const thetaRad = (angleDeg * Math.PI) / 180;
  if (bendTable) {
    const why = bendTableProblem(bendTable);
    if (why) fail('PARAMETER', why);
    const l = lookupBend(bendTable, T, R, thetaRad);
    if ('miss' in l) return fail('PARAMETER', `[BEND_TABLE_MISS] ${l.miss}`);
    usedK = l.kFactor;
    tableUse = l.use;
  }
  const ba = bendAllowance(thetaRad, R, T, usedK!);
  const ossb = outsideSetback(thetaRad, R, T);
  const bd = bendDeduction(thetaRad, R, T, usedK!);
  const bendReports: SheetBendReport[] = [];
  const curvedBends: SheetCurvedBendReport[] = [];

  for (let i = 0; i < nSeg; i++) {
    const seg = subSegs[i];
    const nextK = (i + 1) % nStations;
    const rowLong: string[] = [];
    const w0 = wOutOf(seg.t0);
    const e0: XY = seg.kind === 'arc' ? [(seg.start[0] - seg.center[0]) / seg.radius, (seg.start[1] - seg.center[1]) / seg.radius] : [0, 0];
    const radialSign: 1 | -1 = seg.kind === 'arc' && w0[0] * e0[0] + w0[1] * e0[1] < 0 ? -1 : 1;

    for (let j = 0; j < nPts; j++) {
      const pt = profile.pts[j];
      const eid = `${id}_sg${i}_l${j}`;
      let curve: Curve;
      if (seg.kind === 'line') {
        curve = coreLineCurve(eid, stationPos3D(i, pt), stationPos3D(nextK, pt));
      } else {
        const rPt = seg.radius + radialSign * pt.u;
        const c3 = to3D(frame, seg.center, pt.z);
        const aBase = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
        const u2: XY = [Math.cos(aBase), Math.sin(aBase)];
        const v2: XY = [-Math.sin(aBase), Math.cos(aBase)];
        curve = arcCurve3D(eid, c3, dir3D(frame, u2), dir3D(frame, v2), rPt, seg.sweep);
      }
      validateCurve(curve);
      edges.push({ id: eid, curve, vertices: [stationVIds[i][j], stationVIds[nextK][j]], tolerance: 1e-6 });
      curveById.set(eid, curve);
      rowLong.push(eid);
    }
    longEdgeIds.push(rowLong);

    // Record attachment info on the inner closure edge (the 'attach' segment).
    if (attachMode) {
      const attachSecIdx = profile.segs.findIndex(s => s.role === 'attach');
      attachmentUses.push({
        spanIdx: i,
        botEdge: rowLong[0], // pt 0 is (0, 0)
        topEdge: rowLong[attachSecIdx], // pt 5 is (0, T)
        startEdge: stationSecEdgeIds[i][attachSecIdx],
        endEdge: stationSecEdgeIds[nextK][attachSecIdx],
      });
    }

    // Build all side faces along segment i (skip 'attach' when attachMode === true).
    const tanMidXY = seg.kind === 'line' ? seg.t0 : [-Math.sin(seg.startAngle + seg.sweep / 2) * (seg.ccw ? 1 : -1), Math.cos(seg.startAngle + seg.sweep / 2) * (seg.ccw ? 1 : -1)] as XY;
    const wMidXY = wOutOf(tanMidXY);
    const spanTag = nSeg > 1 ? `s${i}.` : '';
    const legNames: string[] = [];
    let bendInnerName = '';
    let bendOuterName = '';

    for (let j = 0; j < nPts; j++) {
      const sec = profile.segs[j];
      if (attachMode && sec.role === 'attach') continue;
      const nextJ = (j + 1) % nPts;
      const fName = `${id}.${spanTag}${sec.role}`;
      if (sec.role === 'bend.inner') bendInnerName = fName;
      if (sec.role === 'bend.outer') bendOuterName = fName;
      if (sec.role === 'leg.inner' || sec.role === 'leg.outer' || sec.role === 'tip') legNames.push(fName);

      const n2D = sec.kind === 'line'
        ? sec.normal2D
        : [Math.cos(sec.phi0 + sec.sweep / 2) * sec.outwardSign, Math.sin(sec.phi0 + sec.sweep / 2) * sec.outwardSign] as XY;
      const wantOut = unit(add(scale(dir3D(frame, wMidXY), n2D[0]), scale(frame.normal, n2D[1])));

      let surface: Surface;
      let analytic: AnalyticSurfaceDescriptor | undefined;
      let sense: 'forward' | 'reversed';

      if (seg.kind === 'line') {
        const edgeUses = [
          { edge: stationSecEdgeIds[i][j], sense: 'forward' as const },
          { edge: rowLong[nextJ], sense: 'forward' as const },
          { edge: stationSecEdgeIds[nextK][j], sense: 'reversed' as const },
          { edge: rowLong[j], sense: 'reversed' as const },
        ];
        if (sec.kind === 'line') {
          const pts = [
            stationPos3D(i, profile.pts[j]),
            stationPos3D(i, profile.pts[nextJ]),
            stationPos3D(nextK, profile.pts[nextJ]),
            stationPos3D(nextK, profile.pts[j]),
          ];
          const pl = planeSurfaceForPoints(`${id}_f${i}_${j}`, pts, wantOut);
          surface = pl.surface;
          analytic = pl.analytic;
          sense = pl.sense;
        } else {
          const arcEnd = curveById.get(stationSecEdgeIds[nextK][j])!;
          const arcStart = curveById.get(stationSecEdgeIds[i][j])!;
          const c3 = to3D(frame, [seg.start[0] + sec.centerU * wMidXY[0], seg.start[1] + sec.centerU * wMidXY[1]], sec.centerZ);
          const rc = ruledArcCylinderSurface(
            `${id}_f${i}_${j}`,
            arcStart,
            arcEnd,
            c3,
            dir3D(frame, seg.t0),
            sec.radius,
            sec.outwardSign,
          );
          surface = rc.surface;
          analytic = rc.analytic;
          sense = rc.sense;
        }
        const uses = orientLoopUses(edgeUses, curveById, wantOut);
        faces.push({
          id: `${id}_f${i}_${j}`,
          name: fName,
          surface,
          sense,
          ...(analytic ? { analytic } : {}),
          loops: [{ kind: 'outer', uses }],
        });
      } else {
        // Arc sweep segment: revolve profile segment around center (to3D(frame, seg.center, 0), frame.normal).
        const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
        const phi0 = a0, phi1 = a0 + seg.sweep;
        const pA = profile.pts[j], pB = profile.pts[nextJ];
        const rA = seg.radius + radialSign * pA.u, rB = seg.radius + radialSign * pB.u;
        const mCurveId = `${id}_mer${i}_${j}`;
        let meridianCurve: Curve;
        let secArcRZ: { centerR: number; centerZ: number; minorR: number } | undefined;
        if (sec.kind === 'line') {
          meridianCurve = coreLineCurve(mCurveId, [rA, pA.z, 0], [rB, pB.z, 0]);
        } else {
          const centerR = seg.radius + radialSign * sec.centerU;
          const centerZ = sec.centerZ;
          const uVec: Point = [radialSign * Math.cos(sec.phi0), Math.sin(sec.phi0), 0];
          const vVec: Point = [-radialSign * Math.sin(sec.phi0), Math.cos(sec.phi0), 0];
          meridianCurve = arcCurve3D(mCurveId, [centerR, centerZ, 0], uVec, vVec, sec.radius, sec.sweep);
          secArcRZ = { centerR, centerZ, minorR: sec.radius };
        }
        const nRZMid: XY = [radialSign * n2D[0], n2D[1]];
        const rev = revolveSectionPatch(
          `${id}_f${i}_${j}`,
          to3D(frame, seg.center, 0),
          frame.normal,
          frame.xAxis,
          frame.yAxis,
          phi0,
          phi1,
          meridianCurve,
          sec.kind,
          secArcRZ,
          nRZMid,
        );
        const edgeUses = [
          { edge: stationSecEdgeIds[i][j], sense: 'forward' as const },
          { edge: rowLong[nextJ], sense: 'forward' as const },
          { edge: stationSecEdgeIds[nextK][j], sense: 'reversed' as const },
          { edge: rowLong[j], sense: 'reversed' as const },
        ];
        const uses = orientLoopUses(edgeUses, curveById, wantOut);
        faces.push({
          id: `${id}_f${i}_${j}`,
          name: fName,
          surface: rev.surface,
          sense: rev.sense,
          ...(rev.analytic ? { analytic: rev.analytic } : {}),
          loops: [{ kind: 'outer', uses }],
        });
      }
    }

    // Record SheetBendReport (for straight & curved bends!).
    const bendName = nSeg > 1 ? `${id}.bend${i + 1}` : `${id}.bend`;
    const bendDir: 'up' | 'down' = direction;
    if (seg.kind === 'line') {
      const tDir = dir3D(frame, seg.t0);
      const axisDir = bendDir === 'up' ? (flangeSide === 'right' ? scale(tDir, -1) : tDir) : (flangeSide === 'right' ? tDir : scale(tDir, -1));
      bendReports.push({
        name: bendName,
        inner: bendInnerName,
        outer: bendOuterName,
        radius: R,
        angle: angleDeg,
        axis: { origin: to3D(frame, seg.start, bendDir === 'up' ? T + R : -(R)), direction: unit(axisDir) },
        kFactor: usedK!,
        allowance: ba,
        setback: ossb,
        deduction: bd,
        ...(tableUse ? { table: tableUse } : {}),
      });
    } else {
      const c3 = to3D(frame, seg.center, 0);
      bendReports.push({
        name: bendName,
        inner: bendInnerName,
        outer: bendOuterName,
        radius: R,
        angle: angleDeg,
        axis: { origin: to3D(frame, seg.start, 0), direction: unit(dir3D(frame, seg.t0)) },
        kFactor: usedK!,
        allowance: ba,
        setback: ossb,
        deduction: bd,
        ...(tableUse ? { table: tableUse } : {}),
      });
      curvedBends.push({
        name: bendName,
        center: c3,
        axis: frame.normal,
        spanStart: to3D(frame, seg.start, bendDir === 'up' ? T : 0),
        spanEnd: to3D(frame, seg.end, bendDir === 'up' ? T : 0),
        baseRadius: seg.radius,
        radialSign,
        sweepRad: seg.sweep,
        straightLength: profile.straightLeg,
        legFaces: legNames,
        direction: bendDir,
      });
    }
  }

  // Planar start & end caps for open paths.
  if (!path.closed) {
    for (const [stIdx, role, tanDir] of [
      [0, 'start', scale(dir3D(frame, subSegs[0].t0), -1)],
      [nStations - 1, 'end', dir3D(frame, subSegs[nSeg - 1].t1)],
    ] as const) {
      const pts = profile.pts.map(pt => stationPos3D(stIdx, pt));
      const pl = planeSurfaceForPoints(`${id}_${role}`, pts, tanDir);
      const capUses = stationSecEdgeIds[stIdx].map(edge => ({ edge, sense: 'forward' as const }));
      faces.push({
        id: `${id}_${role}`,
        name: `${id}.${role}`,
        surface: pl.surface,
        sense: pl.sense,
        analytic: pl.analytic,
        loops: [{ kind: 'outer', uses: orientLoopUses(capUses, curveById, tanDir) }],
      });
    }
  }

  const fixedFaceName = existingFixedFace
    ?? (nSeg > 1 ? `${id}.s0.web.inner` : `${id}.web.inner`);

  return {
    vertices: vPool,
    edges,
    faces,
    attachmentUses,
    bendReports,
    curvedBends,
    fixedFaceName,
  };
}

/** Extract ordered connected chain of straight & arc edges from target sheet B-rep. */
interface ExtractedChain {
  readonly frame: Frame3D;
  readonly baseFace: BrepFace;
  readonly wallFaces: readonly BrepFace[];
  readonly edgeIds: readonly string[];
  readonly path: ConnectedPath2D;
  readonly flangeSide: 'left' | 'right';
  readonly skinDirection: 'up' | 'down';
}

function extractSheetEdgeChain(
  brep: Brep,
  edgeNames: readonly string[],
  sheet: SheetReport,
  fail: (code: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY' | 'CAPABILITY', msg: string) => never,
): ExtractedChain {
  if (!edgeNames.length) fail('INPUT', 'edges must list at least one sheet edge');
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const facesById = new Map(brep.faces.map(f => [f.id, f]));

  interface RawEdgeInfo {
    readonly edge: BrepEdge;
    readonly skinFace: BrepFace;
    readonly wallFace: BrepFace;
    readonly start3: Point;
    readonly end3: Point;
    readonly kind: 'line' | 'arc';
    readonly center3?: Point;
    readonly normal3?: Point;
    readonly wallOutward: Point;
  }

  const rawInfos: RawEdgeInfo[] = [];
  for (const name of edgeNames) {
    const matches = brep.edges.filter(e => e.name === name);
    if (!matches.length) fail('REFERENCE', `[EDGE_NOT_SHEET] no edge named ${name}`);
    if (matches.length > 1) fail('REFERENCE', `[EDGE_NOT_SHEET] edge name ${name} is ambiguous`);
    const e = matches[0];
    const incFaceIds = [...new Set(
      brep.coedges.filter(c => c.edge === e.id).map(c => loops.get(c.loop)!.face),
    )];
    if (incFaceIds.length !== 2) fail('GEOMETRY', `[EDGE_NOT_SHEET] edge ${name} must belong to two faces`);
    const fA = facesById.get(incFaceIds[0])!, fB = facesById.get(incFaceIds[1])!;
    const gA = faceGeometry(fA), gB = faceGeometry(fB);

    let skinFace: BrepFace, wallFace: BrepFace;
    if (gA.kind === 'plane' && (gB.kind === 'plane' || gB.kind === 'cylinder')) {
      // Distinguish skin face vs thickness wall face using normal dot & opposing skin check.
      const isBWall = gB.kind === 'cylinder'
        ? Math.abs(dot(gB.a, gA.n)) > 0.9999
        : Math.abs(dot(gB.n, gA.n)) < 1e-3;
      const isAWall = gB.kind === 'plane' && Math.abs(dot(gA.n, gB.n)) < 1e-3;
      if (!isBWall && !isAWall) {
        fail('GEOMETRY', `[EDGE_NOT_SHEET] edge ${name} does not lie between a planar skin and a thickness wall`);
      }
      // Check which face has an opposing parallel skin T away.
      const hasOpp = (f: BrepFace, n: Point, o: Point) =>
        brep.faces.some(of => {
          if (of.id === f.id) return false;
          const og = faceGeometry(of);
          return og.kind === 'plane' && dot(og.n, n) < -0.9999 && Math.abs(dot(sub(o, og.o), n) - sheet.thickness) <= 1e-2;
        });
      if (hasOpp(fA, gA.n, gA.o)) {
        skinFace = fA; wallFace = fB;
      } else if (gB.kind === 'plane' && hasOpp(fB, gB.n, gB.o)) {
        skinFace = fB; wallFace = fA;
      } else {
        fail('CAPABILITY', `[EDGE_NOT_SHEET] edge ${name} is not adjacent to a thickness-${sheet.thickness} skin face`);
      }
    } else if (gB.kind === 'plane' && gA.kind === 'cylinder') {
      skinFace = fB; wallFace = fA;
    } else {
      fail('GEOMETRY', `[EDGE_NOT_SHEET] edge ${name} must lie between a planar skin and a planar or cylindrical thickness wall`);
    }

    const skinGeo = faceGeometry(skinFace);
    if (skinGeo.kind !== 'plane') fail('GEOMETRY', `[EDGE_NOT_SHEET] edge ${name} skin must be planar`);

    const [t0, t1] = curveDomain(e.curve);
    const pStart = evaluateCurve(e.curve, t0);
    const pEnd = evaluateCurve(e.curve, t1);
    const pMid = evaluateCurve(e.curve, (t0 + t1) / 2);

    const wg = faceGeometry(wallFace);
    let wallOutward: Point;
    if (wg.kind === 'plane') {
      wallOutward = unit(wg.n);
    } else if (wg.kind === 'cylinder') {
      const off = sub(pMid, wg.c);
      const rad = unit(sub(off, scale(wg.a, dot(off, wg.a))));
      wallOutward = scale(rad, wg.out);
    } else {
      fail('GEOMETRY', `[EDGE_NOT_SHEET] wall face ${wallFace.id} must be planar or cylindrical`);
    }

    if (e.curve.degree === 1 && e.curve.controlPoints.length === 2) {
      rawInfos.push({ edge: e, skinFace, wallFace, start3: pStart, end3: pEnd, kind: 'line', wallOutward });
    } else {
      const cInfo = circleOf(e.curve);
      if (!cInfo) fail('GEOMETRY', `[EDGE_NOT_SHEET] edge ${name} must be a straight line or circular arc`);
      rawInfos.push({
        edge: e,
        skinFace,
        wallFace,
        start3: pStart,
        end3: pEnd,
        kind: 'arc',
        center3: cInfo.c,
        normal3: scale(cross(cInfo.e1, cInfo.e2), cInfo.sign),
        wallOutward,
      });
    }
  }

  // Ensure all edges share the same planar skin face.
  const baseFace = rawInfos[0].skinFace;
  if (rawInfos.some(r => r.skinFace.id !== baseFace.id)) {
    fail('GEOMETRY', '[EDGE_NOT_SHEET] all selected path edges must lie on the same planar skin face');
  }
  const skinGeo = faceGeometry(baseFace) as { kind: 'plane'; o: Point; n: Point };
  const n = unit(skinGeo.n);
  const seed: Point = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const xAxis = unit(sub(seed, scale(n, dot(seed, n))));
  const yAxis = unit(cross(n, xAxis));
  // Anchor origin on the opposite bottom skin plane (shifted -T * n) so local z=0..T matches bottom..top!
  const frame: Frame3D = {
    origin: sub(skinGeo.o, scale(n, sheet.thickness)),
    xAxis,
    yAxis,
    normal: n,
  };

  // Orient first edge so base skin lies on one consistent side, then greedily chain remaining edges!
  const remaining = [...rawInfos];
  const ordered: { info: RawEdgeInfo; flipped: boolean }[] = [];
  ordered.push({ info: remaining.shift()!, flipped: false });

  while (remaining.length > 0) {
    const last = ordered[ordered.length - 1];
    const tailPt = last.flipped ? last.info.start3 : last.info.end3;
    const headPt = ordered[0].flipped ? ordered[0].info.end3 : ordered[0].info.start3;
    const nextIdx = remaining.findIndex(r => len(sub(r.start3, tailPt)) <= 1e-4 || len(sub(r.end3, tailPt)) <= 1e-4);
    if (nextIdx >= 0) {
      const r = remaining.splice(nextIdx, 1)[0];
      const flip = len(sub(r.start3, tailPt)) > 1e-4;
      ordered.push({ info: r, flipped: flip });
      continue;
    }
    const prevIdx = remaining.findIndex(r => len(sub(r.end3, headPt)) <= 1e-4 || len(sub(r.start3, headPt)) <= 1e-4);
    if (prevIdx >= 0) {
      const r = remaining.splice(prevIdx, 1)[0];
      const flip = len(sub(r.end3, headPt)) > 1e-4;
      ordered.unshift({ info: r, flipped: flip });
      continue;
    }
    fail('GEOMETRY', '[EDGE_NOT_SHEET] selected edges do not form a connected continuous path');
  }

  const segInputs: (
    | { kind: 'line'; start: XY; end: XY }
    | { kind: 'arc'; start: XY; end: XY; center: XY; direction: 'ccw' | 'cw' }
  )[] = [];
  for (const item of ordered) {
    const { info, flipped } = item;
    const pA = to2D(frame, flipped ? info.end3 : info.start3);
    const pB = to2D(frame, flipped ? info.start3 : info.end3);
    if (info.kind === 'line') {
      segInputs.push({ kind: 'line', start: pA, end: pB });
    } else {
      const c2 = to2D(frame, info.center3!);
      const nArc = flipped ? scale(info.normal3!, -1) : info.normal3!;
      const ccw = dot(nArc, frame.normal) >= 0;
      segInputs.push({ kind: 'arc', start: pA, end: pB, center: c2, direction: ccw ? 'ccw' : 'cw' });
    }
  }

  const path = normalizeConnectedPath(segInputs, { requireTangent: true, fail });
  const firstOut2D = to2D(frame, add(frame.origin, ordered[0].info.wallOutward));
  const wLeft = perpLeft(path.segments[0].t0);
  const flangeSide: 'left' | 'right' = firstOut2D[0] * wLeft[0] + firstOut2D[1] * wLeft[1] >= 0 ? 'left' : 'right';

  return {
    frame,
    baseFace,
    wallFaces: ordered.map(o => o.info.wallFace),
    edgeIds: ordered.map(o => o.info.edge.id),
    path,
    flangeSide,
    skinDirection: 'up',
  };
}

export interface SheetPathFlangeInput {
  readonly id: string;
  readonly sketchPath?: ConnectedPath2D;
  readonly sketchFrame?: Frame3D;
  readonly segmentsPath?: ConnectedPath2D;
  readonly targetBrep?: Brep;
  readonly targetSheet?: SheetReport;
  readonly edges?: readonly string[];
  readonly trimWithCutter?: (cutter: import('@barocss/cad/plugin').PrismaticSolid, frame: Frame3D, setback: number) => Brep;
  readonly width?: number;
  readonly height: number;
  readonly angleDeg: number;
  readonly thickness: number;
  readonly bendRadius: number;
  readonly measure: PathFlangeMeasure;
  readonly position: PathFlangePosition;
  readonly side: 'left' | 'right';
  readonly direction: 'up' | 'down';
  readonly kFactor?: number;
  readonly bendTable?: BendTable;
  readonly fail: (code: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY' | 'CAPABILITY', msg: string) => never;
}

/** Build B-rep and SheetReport for `sheet-path-flange` (standalone swept profile OR attached edge-chain flange). */
export function buildSheetPathFlange(input: SheetPathFlangeInput): { readonly brep: Brep; readonly sheet: SheetReport } {
  const { id, height, angleDeg, thickness, bendRadius, measure, position, side, direction, kFactor, bendTable, fail } = input;

  if (input.targetBrep && input.targetSheet && input.edges) {
    const chain = extractSheetEdgeChain(input.targetBrep, input.edges, input.targetSheet, fail);
    const T = input.targetSheet.thickness;
    const profile = buildFlangeCrossSection({
      thickness: T,
      bendRadius,
      angleDeg,
      height,
      measure,
      position,
      direction: 'up',
      fail,
    });

    let activeBrep = input.targetBrep;
    let activeWallFaces = chain.wallFaces;
    let effectivePath = chain.path;

    if (profile.setback > 1e-6) {
      if (!input.trimWithCutter) {
        return fail('CAPABILITY', '[BEND_DOES_NOT_FIT] setback trim helper unavailable for attached path flange');
      }
      const trimFn = input.trimWithCutter;
      const { frame, flangeSide } = chain;
      const wOutOf = (t: XY): XY => (flangeSide === 'right' ? perpRight(t) : perpLeft(t));
      const extOut = Math.max(profile.setback + 4, 4);
      const subSegs = splitArcSegmentsForNurbs(chain.path);

      // Compute inward trimmed path at offset -profile.setback along wOut.
      const shiftedInputs: (
        | { kind: 'line'; start: XY; end: XY }
        | { kind: 'arc'; start: XY; end: XY; center: XY; direction: 'ccw' | 'cw' }
      )[] = [];
      const outerInputs: (
        | { kind: 'line'; start: XY; end: XY }
        | { kind: 'arc'; start: XY; end: XY; center: XY; direction: 'ccw' | 'cw' }
      )[] = [];

      for (const s of subSegs) {
        const w0 = wOutOf(s.t0), w1 = wOutOf(s.t1);
        const in0: XY = [s.start[0] - profile.setback * w0[0], s.start[1] - profile.setback * w0[1]];
        const in1: XY = [s.end[0] - profile.setback * w1[0], s.end[1] - profile.setback * w1[1]];
        const out0: XY = [s.start[0] + extOut * w0[0], s.start[1] + extOut * w0[1]];
        const out1: XY = [s.end[0] + extOut * w1[0], s.end[1] + extOut * w1[1]];
        if (s.kind === 'line') {
          shiftedInputs.push({ kind: 'line', start: in0, end: in1 });
          outerInputs.push({ kind: 'line', start: out0, end: out1 });
        } else {
          const e0: XY = [(s.start[0] - s.center[0]) / s.radius, (s.start[1] - s.center[1]) / s.radius];
          const radSign = w0[0] * e0[0] + w0[1] * e0[1] >= 0 ? 1 : -1;
          const newR = s.radius - radSign * profile.setback;
          if (!(newR > 1e-2)) return fail('GEOMETRY', '[BEND_DOES_NOT_FIT] setback trim exceeds arc radius');
          shiftedInputs.push({ kind: 'arc', start: in0, end: in1, center: s.center, direction: s.ccw ? 'ccw' : 'cw' });
          outerInputs.push({ kind: 'arc', start: out0, end: out1, center: s.center, direction: s.ccw ? 'ccw' : 'cw' });
        }
      }
      effectivePath = normalizeConnectedPath(shiftedInputs, { closed: chain.path.closed, requireTangent: true, fail });

      // Build cutter prism solid covering the setback band [in .. out] in frame XY, Z in [-1, T + 1].
      type ProfSeg = { kind: 'line'; start: XY } | { kind: 'arc'; start: XY; center: XY; direction: 'ccw' | 'cw' };
      let outerSegs: ProfSeg[];
      let holes: ProfSeg[][] | undefined;
      if (chain.path.closed) {
        const outerRing: ProfSeg[] = outerInputs.map(s =>
          s.kind === 'line' ? { kind: 'line', start: s.start } : { kind: 'arc', start: s.start, center: s.center, direction: s.direction! },
        );
        const innerRing: ProfSeg[] = shiftedInputs.map(s =>
          s.kind === 'line' ? { kind: 'line', start: s.start } : { kind: 'arc', start: s.start, center: s.center, direction: s.direction! },
        );
        outerSegs = outerRing;
        holes = [innerRing];
      } else {
        const revShifted = [...shiftedInputs].reverse().map(s =>
          s.kind === 'line'
            ? { kind: 'line' as const, start: s.end }
            : { kind: 'arc' as const, start: s.end, center: s.center, direction: (s.direction === 'ccw' ? 'cw' : 'ccw') as 'ccw' | 'cw' },
        );
        const firstSeg = subSegs[0];
        const lastSeg = subSegs[subSegs.length - 1];
        const t0 = firstSeg.t0;
        const t1 = lastSeg.t1;
        const w0 = wOutOf(t0);
        const w1 = wOutOf(t1);
        // Add physical rectangular bend-relief ears at open chain ends when setback > 0 so the
        // trimmed base step sidewalls sit clear of the flange start/end caps (preventing coplanar
        // shell self-touch while preserving exact attachment corner vertices on effectivePath).
        const reliefW = Math.min(0.5, Math.max(0.2, 0.25 * T));
        const reliefD = Math.min(0.5, Math.max(0.2, 0.25 * T));
        const firstOuterStart = outerInputs[0].start;
        const lastOuterEnd = outerInputs[outerInputs.length - 1].end;
        const firstInnerStart = shiftedInputs[0].start;
        const lastInnerEnd = shiftedInputs[shiftedInputs.length - 1].end;

        const endOuterRel: XY = [lastOuterEnd[0] + reliefW * t1[0], lastOuterEnd[1] + reliefW * t1[1]];
        const endDeepRel: XY = [
          lastInnerEnd[0] + reliefW * t1[0] - reliefD * w1[0],
          lastInnerEnd[1] + reliefW * t1[1] - reliefD * w1[1],
        ];
        const endDeepCorner: XY = [lastInnerEnd[0] - reliefD * w1[0], lastInnerEnd[1] - reliefD * w1[1]];

        const startDeepCorner: XY = [firstInnerStart[0] - reliefD * w0[0], firstInnerStart[1] - reliefD * w0[1]];
        const startDeepRel: XY = [
          firstInnerStart[0] - reliefW * t0[0] - reliefD * w0[0],
          firstInnerStart[1] - reliefW * t0[1] - reliefD * w0[1],
        ];
        const startOuterRel: XY = [firstOuterStart[0] - reliefW * t0[0], firstOuterStart[1] - reliefW * t0[1]];

        outerSegs = [
          ...outerInputs.map(s => s.kind === 'line' ? { kind: 'line' as const, start: s.start } : { kind: 'arc' as const, start: s.start, center: s.center, direction: s.direction! }),
          { kind: 'line' as const, start: lastOuterEnd },
          { kind: 'line' as const, start: endOuterRel },
          { kind: 'line' as const, start: endDeepRel },
          { kind: 'line' as const, start: endDeepCorner },
          ...revShifted,
          { kind: 'line' as const, start: firstInnerStart },
          { kind: 'line' as const, start: startDeepCorner },
          { kind: 'line' as const, start: startDeepRel },
          { kind: 'line' as const, start: startOuterRel },
        ];
      }
      // Compute exact signed polygon area of sampled ring to ensure CCW before passing to prismaticFromProfile!
      const ringPts: XY[] = [];
      for (let k = 0; k < outerSegs.length; k++) {
        const cur = outerSegs[k], nxt = outerSegs[(k + 1) % outerSegs.length];
        ringPts.push(cur.start);
        if (cur.kind === 'arc') {
          const a0 = Math.atan2(cur.start[1] - cur.center[1], cur.start[0] - cur.center[0]);
          const a1 = Math.atan2(nxt.start[1] - cur.center[1], nxt.start[0] - cur.center[0]);
          const r = dist2(cur.center, cur.start);
          let sw = a1 - a0;
          if (cur.direction === 'ccw') { while (sw <= 1e-7) sw += 2 * Math.PI; }
          else { while (sw >= -1e-7) sw -= 2 * Math.PI; }
          ringPts.push([cur.center[0] + r * Math.cos(a0 + sw / 2), cur.center[1] + r * Math.sin(a0 + sw / 2)]);
        }
      }
      let area2 = 0;
      for (let k = 0; k < ringPts.length; k++) {
        const a = ringPts[k], b = ringPts[(k + 1) % ringPts.length];
        area2 += a[0] * b[1] - b[0] * a[1];
      }
      if (area2 < 0) {
        const rev: ProfSeg[] = [];
        for (let k = outerSegs.length - 1; k >= 0; k--) {
          const s = outerSegs[k];
          const nextPt = outerSegs[(k + 1) % outerSegs.length].start;
          rev.push(
            s.kind === 'line'
              ? { kind: 'line', start: nextPt }
              : { kind: 'arc', start: nextPt, center: s.center, direction: s.direction === 'ccw' ? 'cw' : 'ccw' },
          );
        }
        outerSegs = rev;
      }
      const cutterSolid = prismaticFromProfile({ outer: outerSegs, ...(holes ? { holes } : {}), height: T + 2, from: -1, tag: `${id}_trim` });
      activeBrep = trimFn(cutterSolid, frame, profile.setback);

      // Find newly trimmed wall faces matching shifted segments!
      const matchedWalls: BrepFace[] = [];
      for (const s of effectivePath.segments) {
        const mid2 = s.kind === 'line'
          ? [(s.start[0] + s.end[0]) / 2, (s.start[1] + s.end[1]) / 2] as XY
          : (() => { const a = s.startAngle + s.sweep / 2; return [s.center[0] + s.radius * Math.cos(a), s.center[1] + s.radius * Math.sin(a)] as XY; })();
        const targetPt = to3D(frame, mid2, T / 2);
        const found = activeBrep.faces.find(f => {
          const g = faceGeometry(f);
          if (g.kind === 'plane') {
            if (Math.abs(dot(g.n, frame.normal)) > 1e-3) return false;
            const distPlane = Math.abs(dot(sub(targetPt, g.o), g.n));
            if (distPlane > 1e-3) return false;
            const fBoxVerts = activeBrep.edges
              .filter(e => activeBrep.coedges.some(ce => ce.edge === e.id && activeBrep.loops.find(l => l.id === ce.loop)?.face === f.id))
              .flatMap(e => [e.curve.controlPoints[0], e.curve.controlPoints[e.curve.controlPoints.length - 1]]);
            return fBoxVerts.some(v => len(sub(v, to3D(frame, s.start, T / 2))) <= T + 1e-1) &&
                   fBoxVerts.some(v => len(sub(v, to3D(frame, s.end, T / 2))) <= T + 1e-1);
          }
          if (g.kind === 'cylinder' && s.kind === 'arc') {
            if (Math.abs(dot(g.a, frame.normal)) < 0.999) return false;
            const rad = len(sub(targetPt, add(g.c, scale(g.a, dot(sub(targetPt, g.c), g.a)))));
            return Math.abs(rad - g.r) <= 1e-3;
          }
          return false;
        });
        if (!found) {
          return fail('GEOMETRY', '[BEND_DOES_NOT_FIT] setback trim removed or split target edge beyond sheet boundary');
        }
        if (!matchedWalls.includes(found)) matchedWalls.push(found);
      }
      activeWallFaces = matchedWalls;
    }

    const flangeSide = chain.flangeSide;
    const builtFlange = buildSweptPathFlangeGeometry({
      id,
      frame: chain.frame,
      path: effectivePath,
      flangeSide,
      profile,
      thickness: T,
      bendRadius,
      angleDeg,
      kFactor: input.targetSheet.kFactor,
      bendTable: input.targetSheet.bendTable,
      direction: 'up',
      attachMode: true,
      existingFixedFace: input.targetSheet.fixedFace,
      fail,
    });

    // Surgical face-chain stitch onto activeBrep: remove activeWallFaces, merge attach top/bot/end edges!
    const baseBrep = activeBrep;
    const loops = new Map(baseBrep.loops.map(l => [l.id, l]));
    const coedges = new Map(baseBrep.coedges.map(c => [c.id, c]));
    const edges = new Map(baseBrep.edges.map(e => [e.id, e]));
    const removedFaceIds = new Set(activeWallFaces.map(f => f.id));

    // Map newly created attachment vertices & edges directly to existing vertices & edges on baseBrep!
    const remapVertex = new Map<string, string>();
    const remapEdge = new Map<string, string>();
    const baseVerts = baseBrep.vertices;
    for (const nv of builtFlange.vertices.vertices) {
      const match = baseVerts.find(bv => len(sub(bv.point, nv.point)) <= 1e-4);
      if (match) remapVertex.set(nv.id, match.id);
    }

    const baseWallEdges = new Set<string>();
    for (const wf of activeWallFaces) {
      for (const lid of wf.loops) {
        for (const cid of loops.get(lid)!.coedges) baseWallEdges.add(coedges.get(cid)!.edge);
      }
    }
    for (const ne of builtFlange.edges) {
      const [t0, t1] = curveDomain(ne.curve);
      const nMid = evaluateCurve(ne.curve, (t0 + t1) / 2);
      const na = evaluateCurve(ne.curve, t0);
      const nb = evaluateCurve(ne.curve, t1);
      for (const beId of baseWallEdges) {
        const be = edges.get(beId)!;
        const [bt0, bt1] = curveDomain(be.curve);
        const bMid = evaluateCurve(be.curve, (bt0 + bt1) / 2);
        const baPt = evaluateCurve(be.curve, bt0);
        const bbPt = evaluateCurve(be.curve, bt1);
        if (
          len(sub(bMid, nMid)) <= 1e-4 &&
          ((len(sub(baPt, na)) <= 1e-4 && len(sub(bbPt, nb)) <= 1e-4) ||
            (len(sub(baPt, nb)) <= 1e-4 && len(sub(bbPt, na)) <= 1e-4))
        ) {
          remapEdge.set(ne.id, beId);
          break;
        }
      }
    }

    const mapEdgeId = (eid: string) => remapEdge.get(eid) ?? eid;
    const mapEdgeSense = (eid: string, sense: 'forward' | 'reversed'): 'forward' | 'reversed' => {
      const beId = remapEdge.get(eid);
      if (!beId) return sense;
      const ne = builtFlange.edges.find(e => e.id === eid)!;
      const be = edges.get(beId)!;
      const [nt0, nt1] = curveDomain(ne.curve);
      const [bt0, bt1] = curveDomain(be.curve);
      const sameDir =
        len(sub(evaluateCurve(ne.curve, nt0), evaluateCurve(be.curve, bt0))) <= 1e-4 &&
        len(sub(evaluateCurve(ne.curve, nt1), evaluateCurve(be.curve, bt1))) <= 1e-4;
      if (sameDir) return sense;
      return sense === 'forward' ? 'reversed' : 'forward';
    };

    const newVerts = builtFlange.vertices.vertices.filter(v => !remapVertex.has(v.id));
    const newEdges = builtFlange.edges
      .filter(e => !remapEdge.has(e.id))
      .map(e => ({
        ...e,
        vertices: [
          remapVertex.get(e.vertices[0]) ?? e.vertices[0],
          remapVertex.get(e.vertices[1]) ?? e.vertices[1],
        ] as [string, string],
      }));
    const remappedFaces = builtFlange.faces.map(f => ({
      ...f,
      loops: f.loops.map(l => ({
        ...l,
        uses: l.uses.map(u => ({
          edge: mapEdgeId(u.edge),
          sense: mapEdgeSense(u.edge, u.sense),
        })),
      })),
    }));

    const stitched = applyBrepSurgery({
      baseBrep,
      removedFaceIds,
      addedFaces: remappedFaces,
      newVertices: newVerts,
      newEdges,
      source: { family: 'sheet-path-flange', id },
    });

    const sheet: SheetReport = {
      ...input.targetSheet,
      bends: [...input.targetSheet.bends, ...builtFlange.bendReports],
      ...(input.targetSheet.curvedBends || builtFlange.curvedBends.length
        ? { curvedBends: [...(input.targetSheet.curvedBends ?? []), ...builtFlange.curvedBends] }
        : {}),
    };
    return { brep: stitched, sheet };
  }

  // Standalone swept flange mode: path + horizontal web width + vertical flange height.
  const path = input.segmentsPath ?? input.sketchPath;
  if (!path) return fail('INPUT', 'sheet-path-flange requires sketch, segments, path, or target with edges');
  const frame = input.sketchFrame ?? WORLD_XY_FRAME;
  if (!(input.width !== undefined && input.width > 0)) {
    fail('PARAMETER', 'sheet-path-flange requires positive flange base width');
  }
  // In standalone mode: `side` indicates which side of path the sheet web lies ('left' = base to left, flange bends toward right!).
  const flangeSide: 'left' | 'right' = side === 'left' ? 'right' : 'left';
  const profile = buildFlangeCrossSection({
    thickness,
    bendRadius,
    angleDeg,
    height,
    measure,
    position,
    direction,
    webWidth: input.width,
    fail,
  });

  const built = buildSweptPathFlangeGeometry({
    id,
    frame,
    path,
    flangeSide,
    profile,
    thickness,
    bendRadius,
    angleDeg,
    kFactor,
    bendTable,
    direction,
    attachMode: false,
    fail,
  });

  const brepRaw = buildBrep({
    source: { family: 'sheet-path-flange', id },
    vertices: built.vertices.vertices,
    edges: built.edges,
    bodies: [{ id: `${id}_body`, kind: 'solid', shells: [{ id: 's', closed: true, faces: built.faces }] }],
  });

  // Name edges systematically from incident face names.
  const faceName = new Map(brepRaw.faces.map(f => [f.id, f.name!]));
  const loopFace = new Map(brepRaw.loops.map(l => [l.id, l.face]));
  const owners = new Map<string, string[]>();
  for (const ce of brepRaw.coedges) {
    const fn = faceName.get(loopFace.get(ce.loop)!)!;
    const list = owners.get(ce.edge) ?? [];
    list.push(fn);
    owners.set(ce.edge, list);
  }
  const counts = new Map<string, number>(), seen = new Map<string, number>();
  const baseNames = new Map<string, string>();
  for (const e of brepRaw.edges) {
    const bn = [...new Set(owners.get(e.id) ?? [])].sort().join('|');
    baseNames.set(e.id, bn);
    counts.set(bn, (counts.get(bn) ?? 0) + 1);
  }
  const namedEdges: BrepEdge[] = brepRaw.edges.map(e => {
    const bn = baseNames.get(e.id)!;
    const idx = (seen.get(bn) ?? 0) + 1;
    seen.set(bn, idx);
    return { ...e, name: counts.get(bn)! > 1 ? `${bn}#${idx}` : bn };
  });
  const brep: Brep = { ...brepRaw, edges: namedEdges };
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    fail('GEOMETRY', `[BEND_DOES_NOT_FIT] strict B-rep check failed: ${check.issues[0]}`);
  }

  const sheet: SheetReport = {
    thickness,
    bendRadius,
    ...(kFactor !== undefined ? { kFactor } : { bendTable: bendTable! }),
    fixedFace: built.fixedFaceName,
    bends: built.bendReports,
    ...(built.curvedBends.length ? { curvedBends: built.curvedBends } : {}),
  };

  return { brep, sheet };
}

/** Build ConnectedPath2D helper exported for part-sheet dispatch. */
export { normalizeConnectedPath, pathFromCurveSegments2, pathFromPoints };
