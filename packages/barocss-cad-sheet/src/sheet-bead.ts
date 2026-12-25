// Sheet Metal Formed Stiffening Bead (issue #1335):
// Presses a formed hollow/embossed stiffening bead of constant wall thickness along an open or closed
// path of lines and tangent arcs (or sharp-cornered polyline/polygon) onto a planar sheet skin face,
// supporting `rounded`, `lance`, and `flat` end conditions and strict-valid B-rep topology.
import { validateCurve } from '@barocss/cad/plugin';
import { add, dot, scale, unit } from '@barocss/cad/plugin';
import type { Brep } from '@barocss/cad/plugin';
import type { Curve, Point, Surface } from '@barocss/cad/plugin';
import type { XY } from '@barocss/cad/plugin';
import type { SheetFormFeature, SheetFormSegment, SheetReport } from './sheet-metal.js';
import {
  applyBrepSurgery,
  arcCurve3D,
  checkSheetFormingClearance,
  dir3D,
  dist2,
  lineCurve as coreLineCurve,
  orientLoopUses,
  perpLeft,
  perpRight,
  planeSurfaceForPoints,
  resolveSheetSkinPair,
  revolveSectionPatch,
  ruledArcCylinderSurface,
  segAt2D,
  to3D,
  unitArcNurbs,
  VertexPool,
  type ConnectedPath2D,
  type Frame3D,
  type PathSeg2D,
} from './sheet-path-utils.js';

export type BeadEndCondition = 'rounded' | 'lance' | 'flat';

interface SectionNode {
  readonly u: number;
  readonly z: number;
}

interface SectionEdgeSpec {
  readonly kind: 'line' | 'arc';
  readonly role: string;
  readonly startIdx: number;
  readonly endIdx: number;
  readonly normal2D: XY;
  readonly centerU?: number;
  readonly centerZ?: number;
  readonly radius?: number;
  readonly phi0?: number;
  readonly sweep?: number;
  readonly outwardSign?: 1 | -1;
}

interface BeadProfileSpec {
  /** Outer profile nodes from left foot (+w or -w: ordered left foot u=-w -> crest -> right foot u=+w). */
  readonly outerNodes: readonly SectionNode[];
  readonly outerEdges: readonly SectionEdgeSpec[];
  /** Inner cavity nodes from left bottom (-w_in, -T) -> ceiling -> right bottom (+w_in, -T). */
  readonly innerNodes: readonly SectionNode[];
  readonly innerEdges: readonly SectionEdgeSpec[];
  readonly outerFootU: number;
  readonly innerFootU: number;
  readonly outerCrestU: number;
  readonly innerCrestU: number;
}

function buildBeadProfile(params: {
  readonly width: number;
  readonly depth: number;
  readonly thickness: number;
  readonly draftDeg: number;
  readonly filletRadius: number;
  readonly embossSign: 1 | -1;
  readonly fail: (code: 'PARAMETER' | 'GEOMETRY', msg: string) => never;
}): BeadProfileSpec {
  const { width, depth, thickness: T, draftDeg, filletRadius: rf, embossSign, fail } = params;
  if (!Number.isFinite(T) || !(T > 0)) fail('PARAMETER', 'sheet thickness must be finite and positive');
  if (!Number.isFinite(width) || !Number.isFinite(depth) || !(width > 0 && depth > 0)) {
    fail('PARAMETER', 'bead width and depth must be finite and positive');
  }
  if (!Number.isFinite(draftDeg) || !(draftDeg >= 0 && draftDeg < 75)) fail('PARAMETER', 'bead draftAngle must be finite and in [0, 75)');
  if (!Number.isFinite(rf) || !(rf >= 0)) fail('PARAMETER', 'bead filletRadius must be finite and non-negative');

  const w = width / 2;
  const alpha = (draftDeg * Math.PI) / 180;
  const sinA = Math.sin(alpha), cosA = Math.cos(alpha), tanA = Math.tan(alpha);
  const tanQuarterHalf = Math.tan(Math.PI / 4 - alpha / 2);

  // Outer right half points from foot (w, 0) up to top centerline crest.
  type HalfSeg =
    | { kind: 'line'; p0: SectionNode; p1: SectionNode; n2D: XY; role: string }
    | { kind: 'arc'; p0: SectionNode; p1: SectionNode; cU: number; cZ: number; r: number; phi0: number; sweep: number; outSign: 1 | -1; nMid: XY; role: string };

  const outerHalf: HalfSeg[] = [];
  let outerCrestU: number;

  if (rf <= 1e-6) {
    outerCrestU = w - depth * tanA;
    if (!(outerCrestU > 0.05)) {
      fail('PARAMETER', `[BEAD_TOO_NARROW] bead width ${width} mm is too narrow for depth ${depth} mm at ${draftDeg}° draft`);
    }
    outerHalf.push({
      kind: 'line',
      p0: { u: w, z: 0 },
      p1: { u: outerCrestU, z: depth },
      n2D: [cosA, sinA],
      role: 'wall',
    });
  } else {
    const hFillets = 2 * rf * (1 - sinA);
    if (depth < hFillets - 1e-5) {
      fail(
        'PARAMETER',
        `[BEAD_TOO_NARROW] bead depth ${depth} mm is too shallow for filletRadius ${rf} mm at ${draftDeg}° (minimum depth ${+hFillets.toFixed(3)} mm)`,
      );
    }
    const zWall = Math.max(0, depth - hFillets);
    const u1 = w - rf * cosA;
    const z1 = rf * (1 - sinA);
    const u2 = u1 - zWall * tanA;
    const z2 = depth - z1;
    outerCrestU = u2 - rf * cosA;
    if (!(outerCrestU > 0.05)) {
      fail('PARAMETER', `[BEAD_TOO_NARROW] bead width ${width} mm is too narrow for fillets (${rf} mm) and depth (${depth} mm)`);
    }
    const beta = Math.PI / 2 - alpha;
    // Root fillet: concave from air, center at (w, rf), arc from -pi/2 (-pi/2 - beta)
    outerHalf.push({
      kind: 'arc',
      p0: { u: w, z: 0 },
      p1: { u: u1, z: z1 },
      cU: w,
      cZ: rf,
      r: rf,
      phi0: -Math.PI / 2,
      sweep: -beta,
      outSign: -1,
      nMid: [Math.cos(-Math.PI / 2 - beta / 2) * -1, Math.sin(-Math.PI / 2 - beta / 2) * -1],
      role: 'rootFillet',
    });
    if (zWall > 1e-5) {
      outerHalf.push({
        kind: 'line',
        p0: { u: u1, z: z1 },
        p1: { u: u2, z: z2 },
        n2D: [cosA, sinA],
        role: 'wall',
      });
    }
    // Crest fillet: convex into air, center at (outerCrestU, depth - rf), arc from alpha to pi/2
    outerHalf.push({
      kind: 'arc',
      p0: { u: u2, z: z2 },
      p1: { u: outerCrestU, z: depth },
      cU: outerCrestU,
      cZ: depth - rf,
      r: rf,
      phi0: alpha,
      sweep: beta,
      outSign: 1,
      nMid: [Math.cos(alpha + beta / 2), Math.sin(alpha + beta / 2)],
      role: 'crestFillet',
    });
  }

  // Inner cavity right half points from foot (innerFootU, -T) up to ceiling (innerCrestU, depth - T).
  // Remember cavity faces INWARD into the cavity interior (normal points opposite to outer bead!).
  const innerHalf: HalfSeg[] = [];
  let innerFootU: number;
  let innerCrestU: number;

  if (rf <= 1e-6) {
    const setbackT = T * tanQuarterHalf;
    innerFootU = w - setbackT;
    innerCrestU = outerCrestU - setbackT;
    if (!(innerFootU > 0.1 && innerCrestU > 0.05)) {
      fail('PARAMETER', `[BEAD_TOO_NARROW] bead width ${width} mm cannot accommodate wall thickness ${T} mm`);
    }
    innerHalf.push({
      kind: 'line',
      p0: { u: innerFootU, z: -T },
      p1: { u: innerCrestU, z: depth - T },
      n2D: [-cosA, -sinA],
      role: 'cavityWall',
    });
  } else {
    // Inner root fillet center at (w, rf) with radius rf + T meets F_bot at z = -T smoothly!
    const rRootIn = rf + T;
    const beta = Math.PI / 2 - alpha;
    innerFootU = w;
    const iu1 = w - rRootIn * cosA;
    const iz1 = rf - rRootIn * sinA;
    if (rf > T + 0.05) {
      const rCrestIn = rf - T;
      const iu2 = outerCrestU + rCrestIn * cosA;
      const iz2 = depth - rf + rCrestIn * sinA;
      innerCrestU = outerCrestU;
      if (!(innerCrestU > 0.05)) {
        fail('PARAMETER', `[BEAD_TOO_NARROW] bead width ${width} mm is too narrow for cavity ceiling`);
      }
      innerHalf.push({
        kind: 'arc',
        p0: { u: innerFootU, z: -T },
        p1: { u: iu1, z: iz1 },
        cU: w,
        cZ: rf,
        r: rRootIn,
        phi0: -Math.PI / 2,
        sweep: -beta,
        outSign: 1,
        nMid: [Math.cos(-Math.PI / 2 - beta / 2), Math.sin(-Math.PI / 2 - beta / 2)],
        role: 'cavityRootFillet',
      });
      if (iz2 - iz1 > 1e-5) {
        innerHalf.push({
          kind: 'line',
          p0: { u: iu1, z: iz1 },
          p1: { u: iu2, z: iz2 },
          n2D: [-cosA, -sinA],
          role: 'cavityWall',
        });
      }
      innerHalf.push({
        kind: 'arc',
        p0: { u: iu2, z: iz2 },
        p1: { u: innerCrestU, z: depth - T },
        cU: outerCrestU,
        cZ: depth - rf,
        r: rCrestIn,
        phi0: alpha,
        sweep: beta,
        outSign: -1,
        nMid: [-Math.cos(alpha + beta / 2), -Math.sin(alpha + beta / 2)],
        role: 'cavityCrestFillet',
      });
    } else {
      // Sharp inner crest corner at ceiling z = depth - T!
      const riseIn = (depth - T) - iz1;
      if (!(riseIn > 1e-4)) {
        fail('PARAMETER', `[BEAD_TOO_NARROW] bead depth ${depth} mm is too shallow relative to filletRadius ${rf} mm and thickness ${T} mm`);
      }
      innerCrestU = iu1 - riseIn * tanA;
      if (!(innerCrestU > 0.05)) {
        fail('PARAMETER', `[BEAD_TOO_NARROW] bead width ${width} mm is too narrow for thickness ${T} mm`);
      }
      innerHalf.push({
        kind: 'arc',
        p0: { u: innerFootU, z: -T },
        p1: { u: iu1, z: iz1 },
        cU: w,
        cZ: rf,
        r: rRootIn,
        phi0: -Math.PI / 2,
        sweep: -beta,
        outSign: 1,
        nMid: [Math.cos(-Math.PI / 2 - beta / 2), Math.sin(-Math.PI / 2 - beta / 2)],
        role: 'cavityRootFillet',
      });
      innerHalf.push({
        kind: 'line',
        p0: { u: iu1, z: iz1 },
        p1: { u: innerCrestU, z: depth - T },
        n2D: [-cosA, -sinA],
        role: 'cavityWall',
      });
    }
  }

  // Convert half-section (+u side from bottom to top) into full symmetric cross-section left -> top -> right,
  // applying embossSign (+1 upward on F_top, -1 downward mirrored cleanly about sheet midplane).
  const mapZ = (z: number) => (embossSign > 0 ? z : -T - z);
  const mirrorXAndSign = (segs: readonly HalfSeg[], crestZ: number, crestNormal: XY, isCavity: boolean) => {
    const nodes: SectionNode[] = [];
    const edges: SectionEdgeSpec[] = [];

    // Left side ascending: mirror u -> -u of right side!
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      nodes.push({ u: -s.p0.u, z: mapZ(s.p0.z) });
    }
    const leftTop = segs[segs.length - 1].p1;
    nodes.push({ u: -leftTop.u, z: mapZ(leftTop.z) });

    // Top crest goes from (-leftTop.u, crestZ) to (+leftTop.u, crestZ).
    const topRightIdx = nodes.length;
    nodes.push({ u: leftTop.u, z: mapZ(leftTop.z) });

    // Right side descending:
    for (let i = segs.length - 1; i >= 0; i--) {
      nodes.push({ u: segs[i].p0.u, z: mapZ(segs[i].p0.z) });
    }

    const fixZNorm = (n: XY): XY => [n[0], n[1] * embossSign];
    // Add left edges (ascending)
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.kind === 'line') {
        edges.push({
          kind: 'line',
          role: `left.${s.role}`,
          startIdx: i,
          endIdx: i + 1,
          normal2D: fixZNorm([-s.n2D[0], s.n2D[1]]),
        });
      } else {
        // Mirrored u -> -u and maybe z mirrored:
        // Original arc center (+cU, +cZ), phi0 -> phi0 + sweep in (u, z).
        // Under u -> -u (phi -> pi - phi), if embossSign < 0 additionally z -> -T - z:
        const basePhi0 = Math.PI - s.phi0;
        const rawSweep = -s.sweep;
        edges.push({
          kind: 'arc',
          role: `left.${s.role}`,
          startIdx: i,
          endIdx: i + 1,
          normal2D: fixZNorm([-s.nMid[0], s.nMid[1]]),
          centerU: -s.cU,
          centerZ: mapZ(s.cZ),
          radius: s.r,
          phi0: embossSign > 0 ? basePhi0 : -basePhi0,
          sweep: embossSign > 0 ? rawSweep : -rawSweep,
          outwardSign: s.outSign,
        });
      }
    }
    // Crest horizontal edge
    edges.push({
      kind: 'line',
      role: isCavity ? 'cavityCeiling' : 'crest',
      startIdx: segs.length,
      endIdx: topRightIdx,
      normal2D: fixZNorm(crestNormal),
    });
    // Right edges (descending)
    for (let i = segs.length - 1, idx = topRightIdx; i >= 0; i--, idx++) {
      const s = segs[i];
      if (s.kind === 'line') {
        edges.push({
          kind: 'line',
          role: `right.${s.role}`,
          startIdx: idx,
          endIdx: idx + 1,
          normal2D: fixZNorm(s.n2D),
        });
      } else {
        const endPhi = s.phi0 + s.sweep;
        const descSweep = -s.sweep;
        edges.push({
          kind: 'arc',
          role: `right.${s.role}`,
          startIdx: idx,
          endIdx: idx + 1,
          normal2D: fixZNorm(s.nMid),
          centerU: s.cU,
          centerZ: mapZ(s.cZ),
          radius: s.r,
          phi0: embossSign > 0 ? endPhi : -endPhi,
          sweep: embossSign > 0 ? descSweep : -descSweep,
          outwardSign: s.outSign,
        });
      }
    }
    void crestZ;
    return { nodes, edges };
  };

  const outer = mirrorXAndSign(outerHalf, depth, [0, 1], false);
  const inner = mirrorXAndSign(innerHalf, depth - T, [0, -1], true);

  return {
    outerNodes: outer.nodes,
    outerEdges: outer.edges,
    innerNodes: inner.nodes,
    innerEdges: inner.edges,
    outerFootU: w,
    innerFootU,
    outerCrestU,
    innerCrestU,
  };
}

/** Check bead path doesn't come closer than bead width to itself on non-adjacent segments. */
function checkBeadSelfIntersection(
  path: ConnectedPath2D,
  halfWidth: number,
  fail: (code: 'PARAMETER' | 'GEOMETRY', msg: string) => never,
): void {
  const segs = path.segments;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.kind === 'arc' && s.radius <= halfWidth + 0.05) {
      fail('GEOMETRY', `[BEAD_TOO_NARROW] path arc radius ${+s.radius.toFixed(3)} mm must exceed bead half-width ${halfWidth} mm`);
    }
  }
  // Sample non-adjacent segments for coarse collision guard.
  const samples = segs.map(s => [0.25, 0.5, 0.75].map(t => segAt2D(s, t)));
  const minSep = 2 * halfWidth + 0.05;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 2; j < segs.length; j++) {
      if (path.closed && i === 0 && j === segs.length - 1) continue;
      for (const a of samples[i]) {
        for (const b of samples[j]) {
          if (dist2(a, b) < minSep) {
            fail('GEOMETRY', '[SHEET_CROSSES_ITSELF] bead centerline folds over itself within its own width');
          }
        }
      }
    }
  }
}

export interface SheetBeadInput {
  readonly id: string;
  readonly targetBrep: Brep;
  readonly targetSheet: SheetReport;
  readonly faceName: string;
  readonly path: ConnectedPath2D;
  /** True if path was authored in a world sketch frame that needs mapping onto `faceName`'s local 2D plane. */
  readonly sketchFrame?: Frame3D;
  readonly width: number;
  readonly depth: number;
  readonly draftDeg: number;
  readonly filletRadius: number;
  readonly endCondition: BeadEndCondition;
  readonly direction: 'up' | 'down';
  readonly fail: (code: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY' | 'CAPABILITY', msg: string) => never;
}

export function buildSheetBead(input: SheetBeadInput): { readonly brep: Brep; readonly sheet: SheetReport } {
  const { id, targetBrep, targetSheet, faceName, width, depth, draftDeg, filletRadius, endCondition, direction, fail } = input;
  if (direction !== 'up' && direction !== 'down') {
    fail('PARAMETER', `bead direction must be up or down (got "${String(direction)}")`);
  }
  if (endCondition !== 'rounded' && endCondition !== 'lance' && endCondition !== 'flat') {
    fail('PARAMETER', `bead endCondition must be rounded, lance, or flat (got "${String(endCondition)}")`);
  }
  const T = targetSheet.thickness;
  if (!Number.isFinite(T) || !(T > 0)) fail('PARAMETER', 'sheet thickness must be finite and positive');
  const { face: fTop, opposite: fBot, frame: fTopFrame } = resolveSheetSkinPair(targetBrep, faceName, T, fail);

  // If sketch had its own 3D plane, project all path points/centers onto fTopFrame 2D!
  let path = input.path;
  if (input.sketchFrame) {
    const mapPt = (p2: XY): XY => {
      const p3 = to3D(input.sketchFrame!, p2, 0);
      const d = add(p3, scale(fTopFrame.origin, -1));
      return [dot(d, fTopFrame.xAxis), dot(d, fTopFrame.yAxis)];
    };
    const flipOrient = dot(input.sketchFrame.normal, fTopFrame.normal) < 0;
    const mappedSegs: PathSeg2D[] = path.segments.map(s => {
      if (s.kind === 'line') {
        const a = mapPt(s.start), b = mapPt(s.end);
        const len2 = dist2(a, b);
        const t: XY = [(b[0] - a[0]) / len2, (b[1] - a[1]) / len2];
        return { kind: 'line', start: a, end: b, length: len2, t0: t, t1: t };
      }
      const a = mapPt(s.start), b = mapPt(s.end), c = mapPt(s.center);
      const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
      const ccw = flipOrient ? !s.ccw : s.ccw;
      const sign = ccw ? 1 : -1;
      const sweep = flipOrient ? -s.sweep : s.sweep;
      const a1 = a0 + sweep;
      return {
        kind: 'arc',
        start: a,
        end: b,
        center: c,
        radius: dist2(c, a),
        startAngle: a0,
        sweep,
        ccw,
        length: Math.abs(sweep) * dist2(c, a),
        t0: [-Math.sin(a0) * sign, Math.cos(a0) * sign],
        t1: [-Math.sin(a1) * sign, Math.cos(a1) * sign],
      };
    });
    path = { ...path, segments: mappedSegs };
  }

  // Ensure arc-adjacent corners stay G1 tangent (line-to-line sharp corners miter cleanly!).
  for (let i = 0; i < (path.closed ? path.segments.length : path.segments.length - 1); i++) {
    const a = path.segments[i], b = path.segments[(i + 1) % path.segments.length];
    const cosAng = a.t1[0] * b.t0[0] + a.t1[1] * b.t0[1];
    if (cosAng < Math.cos((0.5 * Math.PI) / 180) && (a.kind === 'arc' || b.kind === 'arc')) {
      fail('GEOMETRY', '[PATH_NOT_TANGENT] bead arc segments must join tangentially; use tangent arcs or line polylines');
    }
    if (cosAng < -0.95) {
      fail('GEOMETRY', '[SHEET_CROSSES_ITSELF] sharp bead corner folds back 180° onto itself');
    }
  }

  const embossSign: 1 | -1 = direction === 'up' ? 1 : -1;
  const prof = buildBeadProfile({ width, depth, thickness: T, draftDeg, filletRadius, embossSign, fail });
  checkBeadSelfIntersection(path, width / 2, fail);

  // Split arcs > 90° cleanly for NURBS.
  const subSegs: PathSeg2D[] = [];
  for (const s of path.segments) {
    if (s.kind === 'line') { subSegs.push(s); continue; }
    const parts = Math.max(1, Math.ceil(Math.abs(s.sweep) / (Math.PI / 2) - 1e-12));
    const ds = s.sweep / parts, sign = s.ccw ? 1 : -1;
    let prev = s.start;
    for (let k = 0; k < parts; k++) {
      const a0 = s.startAngle + k * ds, a1 = s.startAngle + (k + 1) * ds;
      const end: XY = k === parts - 1 ? s.end : [s.center[0] + s.radius * Math.cos(a1), s.center[1] + s.radius * Math.sin(a1)];
      subSegs.push({ kind: 'arc', start: prev, end, center: s.center, radius: s.radius, startAngle: a0, sweep: ds, ccw: s.ccw, length: Math.abs(ds) * s.radius, t0: [-Math.sin(a0) * sign, Math.cos(a0) * sign], t1: [-Math.sin(a1) * sign, Math.cos(a1) * sign] });
      prev = end;
    }
  }

  // Containment check: sample entire outer footprint perimeter on BOTH fTop and fBot!
  const endExtend = endCondition === 'rounded' ? prof.outerFootU : endCondition === 'lance' ? Math.max(0.25, Math.min(0.6, 0.3 * T)) : 0;
  const sampleBoundary: XY[] = [];
  for (const s of subSegs) {
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const p = segAt2D(s, f);
      const t = s.kind === 'line' ? s.t0 : (() => { const a = s.startAngle + s.sweep * f; const sg = s.ccw ? 1 : -1; return [-Math.sin(a) * sg, Math.cos(a) * sg] as XY; })();
      const nr = perpRight(t);
      sampleBoundary.push(
        [p[0] + prof.outerFootU * nr[0], p[1] + prof.outerFootU * nr[1]],
        [p[0] - prof.outerFootU * nr[0], p[1] - prof.outerFootU * nr[1]],
      );
    }
  }
  if (!path.closed) {
    const s0 = subSegs[0], sLast = subSegs[subSegs.length - 1];
    sampleBoundary.push(
      [s0.start[0] - endExtend * s0.t0[0], s0.start[1] - endExtend * s0.t0[1]],
      [sLast.end[0] + endExtend * sLast.t1[0], sLast.end[1] + endExtend * sLast.t1[1]],
    );
  }
  checkSheetFormingClearance({
    brep: targetBrep,
    face: fTop,
    opposite: fBot,
    frame: fTopFrame,
    samples: sampleBoundary,
    thickness: T,
    edgeMargin: 0.05,
    featureLabel: 'bead',
    outOfFaceMessage: `[BEAD_OUT_OF_FACE] formed bead exceeds ${faceName} or its opposite sheet skin boundary`,
    fail,
  });

  // Build swept outer & inner geometry!
  // Base coordinate mapping: z=0 is F_top, z=-T is F_bot, +normal is OUTWARD from F_top.
  const nSeg = subSegs.length;
  const nSt = path.closed ? nSeg : nSeg + 1;
  const miterVecs: XY[] = [];
  for (let k = 0; k < nSt; k++) {
    if (!path.closed && (k === 0 || k === nSt - 1)) {
      const s = subSegs[k === 0 ? 0 : nSeg - 1];
      miterVecs.push(perpRight(k === 0 ? s.t0 : s.t1));
    } else {
      const prev = subSegs[(k - 1 + nSeg) % nSeg], next = subSegs[k % nSeg];
      const n0 = perpRight(prev.t1), n1 = perpRight(next.t0);
      const denom = 1 + n0[0] * n1[0] + n0[1] * n1[1];
      miterVecs.push([(n0[0] + n1[0]) / denom, (n0[1] + n1[1]) / denom]);
    }
  }

  const vPool = new VertexPool(`${id}_bd`, 1e-6);
  const newEdges: { id: string; name?: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  const curveMap = new Map<string, Curve>();
  const addEdge = (eid: string, curve: Curve, va: string, vb: string, name?: string) => {
    validateCurve(curve);
    newEdges.push({ id: eid, ...(name ? { name } : {}), curve, vertices: [va, vb], tolerance: 1e-6 });
    curveMap.set(eid, curve);
    return eid;
  };

  const addedFaces: Parameters<typeof applyBrepSurgery>[0]['addedFaces'][number][] = [];
  const beadFaceNames: string[] = [];
  const pushFace = (f: Parameters<typeof applyBrepSurgery>[0]['addedFaces'][number]) => {
    addedFaces.push(f);
    if (f.name) beadFaceNames.push(f.name);
  };

  // Determine which skin face receives outer emboss hole vs inner cavity hole!
  // If embossSign > 0: outer footprint at z=0 lies on fTop; inner cavity footprint at z=-T lies on fBot.
  // If embossSign < 0: outer emboss pushes OUT of fBot (z=-T); inner cavity opens into fTop (z=0).
  const embossSkinFace = embossSign > 0 ? fTop : fBot;
  const embossSkinOutNormal = embossSign > 0 ? fTopFrame.normal : scale(fTopFrame.normal, -1);
  const cavitySkinFace = embossSign > 0 ? fBot : fTop;
  const cavitySkinOutNormal = embossSign > 0 ? scale(fTopFrame.normal, -1) : fTopFrame.normal;

  const trimSegStart = (seg: PathSeg2D, d: number): PathSeg2D => {
    if (seg.kind === 'line') {
      const start: XY = [seg.start[0] + d * seg.t0[0], seg.start[1] + d * seg.t0[1]];
      return { ...seg, start, length: seg.length - d };
    }
    const sign = seg.ccw ? 1 : -1;
    const dAng = (d / seg.radius) * sign;
    const startAngle = seg.startAngle + dAng;
    const start: XY = [
      seg.center[0] + seg.radius * Math.cos(startAngle),
      seg.center[1] + seg.radius * Math.sin(startAngle),
    ];
    const t0: XY = [-Math.sin(startAngle) * sign, Math.cos(startAngle) * sign];
    return { ...seg, start, startAngle, sweep: seg.sweep - dAng, t0, length: seg.length - d };
  };
  const trimSegEnd = (seg: PathSeg2D, d: number): PathSeg2D => {
    if (seg.kind === 'line') {
      const end: XY = [seg.end[0] - d * seg.t1[0], seg.end[1] - d * seg.t1[1]];
      return { ...seg, end, length: seg.length - d };
    }
    const sign = seg.ccw ? 1 : -1;
    const dAng = (d / seg.radius) * sign;
    const sweep = seg.sweep - dAng;
    const endAngle = seg.startAngle + sweep;
    const end: XY = [
      seg.center[0] + seg.radius * Math.cos(endAngle),
      seg.center[1] + seg.radius * Math.sin(endAngle),
    ];
    const t1: XY = [-Math.sin(endAngle) * sign, Math.cos(endAngle) * sign];
    return { ...seg, end, sweep, t1, length: seg.length - d };
  };

  // For flat open ends, inset the inner cavity by sheet thickness T so flat end walls have real
  // solid thickness instead of zero-thickness coplanar outer/inner caps (which self-touch).
  let inSubSegs: readonly PathSeg2D[] = subSegs;
  let inMiterVecs: readonly XY[] = miterVecs;
  if (endCondition === 'flat' && !path.closed && nSeg > 0) {
    const trimmed = [...subSegs];
    const mTrim = [...miterVecs];
    const d0 = Math.min(T, 0.25 * trimmed[0].length);
    if (d0 > 1e-3) {
      trimmed[0] = trimSegStart(trimmed[0], d0);
      mTrim[0] = perpRight(trimmed[0].t0);
    }
    const lastIdx = nSeg - 1;
    const d1 = Math.min(T, 0.25 * trimmed[lastIdx].length);
    if (d1 > 1e-3) {
      trimmed[lastIdx] = trimSegEnd(trimmed[lastIdx], d1);
      mTrim[nSt - 1] = perpRight(trimmed[lastIdx].t1);
    }
    inSubSegs = trimmed;
    inMiterVecs = mTrim;
  }

  const stPosFor = (
    layerSegs: readonly PathSeg2D[],
    layerMiters: readonly XY[],
    stIdx: number,
    node: SectionNode,
  ): Point => {
    const seg = stIdx < nSeg ? layerSegs[stIdx] : layerSegs[nSeg - 1];
    const baseXY = stIdx === nSeg && !path.closed ? seg.end : seg.start;
    const mv = layerMiters[stIdx];
    return to3D(fTopFrame, [baseXY[0] + node.u * mv[0], baseXY[1] + node.u * mv[1]], node.z);
  };
  const stPos = (stIdx: number, node: SectionNode): Point => stPosFor(subSegs, miterVecs, stIdx, node);
  const inStPos = (stIdx: number, node: SectionNode): Point => stPosFor(inSubSegs, inMiterVecs, stIdx, node);

  const buildShellLayer = (
    layerTag: 'out' | 'in',
    nodes: readonly SectionNode[],
    edgeSpecs: readonly SectionEdgeSpec[],
    layerSegs: readonly PathSeg2D[],
    layerMiters: readonly XY[],
  ) => {
    const posAt = (k: number, nd: SectionNode): Point => stPosFor(layerSegs, layerMiters, k, nd);
    const stV: string[][] = [];
    const stE: string[][] = [];
    const nN = nodes.length;
    for (let k = 0; k < nSt; k++) {
      const vRow = nodes.map(nd => vPool.getOrAdd(posAt(k, nd)));
      stV.push(vRow);
      const eRow: string[] = [];
      const segIdx = k < nSeg ? k : nSeg - 1;
      const seg = layerSegs[segIdx];
      const baseXY = k === nSeg && !path.closed ? seg.end : seg.start;
      const mv = layerMiters[k];
      const uLen = Math.hypot(mv[0], mv[1]);
      const mvUnit: XY = [mv[0] / uLen, mv[1] / uLen];
      const mvDir3 = dir3D(fTopFrame, mvUnit);

      for (let j = 0; j < edgeSpecs.length; j++) {
        const es = edgeSpecs[j];
        const eid = `${id}_${layerTag}_st${k}_e${j}`;
        let c: Curve;
        if (es.kind === 'line') {
          c = coreLineCurve(eid, posAt(k, nodes[es.startIdx]), posAt(k, nodes[es.endIdx]));
        } else {
          // Oblique elliptical/circular arc in (mv * u, z): transform standard circle points linearly by u -> mv * u!
          const { knots, pts, w } = unitArcNurbs(es.sweep!);
          const ctrlPts = pts.map(([ax, ay]): Point => {
            const ang = Math.atan2(ay, ax);
            void ang;
            const cPhi = Math.cos(es.phi0!), sPhi = Math.sin(es.phi0!);
            const lx = ax * cPhi - ay * sPhi;
            const ly = ax * sPhi + ay * cPhi;
            const uCoord = es.centerU! + es.radius! * lx;
            const zCoord = es.centerZ! + es.radius! * ly;
            return to3D(fTopFrame, [baseXY[0] + uCoord * mv[0], baseXY[1] + uCoord * mv[1]], zCoord);
          });
          c = { kind: 'curve', id: eid, degree: 2, knots, controlPoints: ctrlPts, weights: w };
        }
        eRow.push(addEdge(eid, c, vRow[es.startIdx], vRow[es.endIdx]));
      }
      stE.push(eRow);
      void mvDir3;
    }

    const longE: string[][] = [];
    for (let i = 0; i < nSeg; i++) {
      const seg = layerSegs[i];
      const nextK = (i + 1) % nSt;
      const row: string[] = [];
      for (let j = 0; j < nN; j++) {
        const nd = nodes[j];
        const eid = `${id}_${layerTag}_sg${i}_l${j}`;
        let c: Curve;
        if (seg.kind === 'line') {
          c = coreLineCurve(eid, posAt(i, nd), posAt(nextK, nd));
        } else {
          const e0: XY = [(seg.start[0] - seg.center[0]) / seg.radius, (seg.start[1] - seg.center[1]) / seg.radius];
          const w0 = perpRight(seg.t0);
          const radSign = w0[0] * e0[0] + w0[1] * e0[1] >= 0 ? 1 : -1;
          const rNode = seg.radius + radSign * nd.u;
          const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
          c = arcCurve3D(
            eid,
            to3D(fTopFrame, seg.center, nd.z),
            dir3D(fTopFrame, [Math.cos(a0), Math.sin(a0)]),
            dir3D(fTopFrame, [-Math.sin(a0), Math.cos(a0)]),
            rNode,
            seg.sweep,
          );
        }
        row.push(addEdge(eid, c, stV[i][j], stV[nextK][j]));
      }
      longE.push(row);

      // Faces along segment i
      for (let j = 0; j < edgeSpecs.length; j++) {
        const es = edgeSpecs[j];
        const fName = `${id}.${layerTag}${nSeg > 1 ? `.s${i}` : ''}.${es.role}`;
        const tanMid = seg.kind === 'line'
          ? seg.t0
          : (() => { const a = seg.startAngle + seg.sweep / 2; const sg = seg.ccw ? 1 : -1; return [-Math.sin(a) * sg, Math.cos(a) * sg] as XY; })();
        const wMid = perpRight(tanMid);
        const wantOut = unit(add(scale(dir3D(fTopFrame, wMid), es.normal2D[0]), scale(fTopFrame.normal, es.normal2D[1])));
        const edgeUses = [
          { edge: stE[i][j], sense: 'forward' as const },
          { edge: row[es.endIdx], sense: 'forward' as const },
          { edge: stE[nextK][j], sense: 'reversed' as const },
          { edge: row[es.startIdx], sense: 'reversed' as const },
        ];

        let surface: Surface;
        let analytic: ReturnType<typeof planeSurfaceForPoints>['analytic'] | undefined;
        let sense: 'forward' | 'reversed';

        if (seg.kind === 'line') {
          if (es.kind === 'line') {
            const pl = planeSurfaceForPoints(
              `${id}_${layerTag}_f${i}_${j}`,
              [posAt(i, nodes[es.startIdx]), posAt(i, nodes[es.endIdx]), posAt(nextK, nodes[es.endIdx]), posAt(nextK, nodes[es.startIdx])],
              wantOut,
            );
            surface = pl.surface; analytic = pl.analytic; sense = pl.sense;
          } else {
            const c0 = curveMap.get(stE[i][j])!, c1 = curveMap.get(stE[nextK][j])!;
            const c3 = to3D(fTopFrame, [seg.start[0] + es.centerU! * wMid[0], seg.start[1] + es.centerU! * wMid[1]], es.centerZ!);
            const rc = ruledArcCylinderSurface(
              `${id}_${layerTag}_f${i}_${j}`,
              c0,
              c1,
              c3,
              dir3D(fTopFrame, seg.t0),
              es.radius!,
              es.outwardSign!,
            );
            surface = rc.surface; analytic = rc.analytic; sense = rc.sense;
          }
        } else {
          const e0: XY = [(seg.start[0] - seg.center[0]) / seg.radius, (seg.start[1] - seg.center[1]) / seg.radius];
          const w0 = perpRight(seg.t0);
          const radSign = w0[0] * e0[0] + w0[1] * e0[1] >= 0 ? 1 : -1;
          const phi0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
          const phi1 = phi0 + seg.sweep;
          const nA = nodes[es.startIdx], nB = nodes[es.endIdx];
          const rA = seg.radius + radSign * nA.u, rB = seg.radius + radSign * nB.u;
          const mcId = `${id}_${layerTag}_mc${i}_${j}`;
          let mCurve: Curve;
          let secArcRZ: { centerR: number; centerZ: number; minorR: number } | undefined;
          if (es.kind === 'line') {
            mCurve = coreLineCurve(mcId, [rA, nA.z, 0], [rB, nB.z, 0]);
          } else {
            const centerR = seg.radius + radSign * es.centerU!;
            const centerZ = es.centerZ!;
            const uVec: Point = [radSign * Math.cos(es.phi0!), Math.sin(es.phi0!), 0];
            const vVec: Point = [-radSign * Math.sin(es.phi0!), Math.cos(es.phi0!), 0];
            mCurve = arcCurve3D(mcId, [centerR, centerZ, 0], uVec, vVec, es.radius!, es.sweep!);
            secArcRZ = { centerR, centerZ, minorR: es.radius! };
          }
          const nRZMid: XY = [radSign * es.normal2D[0], es.normal2D[1]];
          const rev = revolveSectionPatch(
            `${id}_${layerTag}_f${i}_${j}`,
            to3D(fTopFrame, seg.center, 0),
            fTopFrame.normal,
            fTopFrame.xAxis,
            fTopFrame.yAxis,
            phi0,
            phi1,
            mCurve,
            es.kind,
            secArcRZ,
            nRZMid,
          );
          surface = rev.surface; analytic = rev.analytic; sense = rev.sense;
        }

        pushFace({
          id: `${id}_${layerTag}_f${i}_${j}`,
          name: fName,
          surface,
          sense,
          ...(analytic ? { analytic } : {}),
          loops: [{ kind: 'outer', uses: orientLoopUses(edgeUses, curveMap, wantOut) }],
        });
      }
    }
    return { stV, stE, longE };
  };

  const outLayer = buildShellLayer('out', prof.outerNodes, prof.outerEdges, subSegs, miterVecs);
  const inLayer = buildShellLayer('in', prof.innerNodes, prof.innerEdges, inSubSegs, inMiterVecs);

  // Now close BOTH ends (or keep closed if path.closed)!
  const embossHoles: { edge: string; sense: 'forward' | 'reversed' }[][] = [];
  const cavityHoles: { edge: string; sense: 'forward' | 'reversed' }[][] = [];
  const lanceCuts3D: SheetFormSegment[][] = [];
  const zEmbossFoot = embossSign > 0 ? 0 : -T;
  const zCavityFoot = embossSign > 0 ? -T : 0;

  if (path.closed) {
    // Two concentric closed loops on embossSkinFace: outer foot loop (nN-1 side) and inner foot island loop (0 side)!
    // NOTE: on right half (idx nN-1) vs left half (idx 0): along a closed CCW loop, right foot (+w) is outer, left foot (-w) is inner island!
    // Wait: we determine which of idx 0 / idx nN-1 encloses more area via loopVectorArea!
    const usesA = outLayer.longE.map(row => ({ edge: row[0], sense: 'forward' as const }));
    const usesB = outLayer.longE.map(row => ({ edge: row[prof.outerNodes.length - 1], sense: 'forward' as const }));
    const areaA = Math.abs(loopAreaZ(usesA, curveMap, fTopFrame.normal));
    const areaB = Math.abs(loopAreaZ(usesB, curveMap, fTopFrame.normal));
    const [outOuterUses, outInnerUses] = areaA >= areaB ? [usesA, usesB] : [usesB, usesA];

    // Hole in embossSkinFace = outer loop (CW around outward normal).
    embossHoles.push(orientLoopUses(outOuterUses, curveMap, embossSkinOutNormal, true));
    // Untouched island flat planar face inside outInnerUses!
    const islandPts = outInnerUses.flatMap(u => {
      const c = curveMap.get(u.edge)!;
      return [c.controlPoints[0], c.controlPoints[c.controlPoints.length - 1]] as Point[];
    });
    const islandPl = planeSurfaceForPoints(`${id}_out_island`, islandPts, embossSkinOutNormal);
    pushFace({
      id: `${id}_out_island`,
      name: `${id}.island`,
      surface: islandPl.surface,
      sense: islandPl.sense,
      analytic: islandPl.analytic,
      loops: [{ kind: 'outer', uses: orientLoopUses(outInnerUses, curveMap, embossSkinOutNormal, false) }],
    });

    // Same for cavitySkinFace!
    const inUsesA = inLayer.longE.map(row => ({ edge: row[0], sense: 'forward' as const }));
    const inUsesB = inLayer.longE.map(row => ({ edge: row[prof.innerNodes.length - 1], sense: 'forward' as const }));
    const inAreaA = Math.abs(loopAreaZ(inUsesA, curveMap, fTopFrame.normal));
    const inAreaB = Math.abs(loopAreaZ(inUsesB, curveMap, fTopFrame.normal));
    const [inOuterUses, inInnerUses] = inAreaA >= inAreaB ? [inUsesA, inUsesB] : [inUsesB, inUsesA];

    cavityHoles.push(orientLoopUses(inOuterUses, curveMap, cavitySkinOutNormal, true));
    const cavIslandPts = inInnerUses.flatMap(u => {
      const c = curveMap.get(u.edge)!;
      return [c.controlPoints[0], c.controlPoints[c.controlPoints.length - 1]] as Point[];
    });
    const cavIslandPl = planeSurfaceForPoints(`${id}_in_island`, cavIslandPts, cavitySkinOutNormal);
    pushFace({
      id: `${id}_in_island`,
      name: `${id}.cavityIsland`,
      surface: cavIslandPl.surface,
      sense: cavIslandPl.sense,
      analytic: cavIslandPl.analytic,
      loops: [{ kind: 'outer', uses: orientLoopUses(inInnerUses, curveMap, cavitySkinOutNormal, false) }],
    });
  } else {
    // Open path: close ends according to `endCondition` ('rounded' | 'flat' | 'lance')!
    const endLoopEmboss: { edge: string; sense: 'forward' | 'reversed' }[] = [];
    const endLoopCavity: { edge: string; sense: 'forward' | 'reversed' }[] = [];

    // Helper for rounded end: revolve left half (ascending from u = -w to crest, including top crest half-line up to u=0?
    // Wait: revolve only right half from center (endpoint) with radial distance r(u) = |u| over [phiRight, phiLeft] (180°, split in 2x90°)!).
    const buildRoundedEndCap = (
      endIdx: 0 | 1, // 0 = start (P_0, sweeps from +right across -t0 to +left), 1 = end (P_m, sweeps from +left across +t1 to +right)
      tag: 'start' | 'end',
      layerTag: 'out' | 'in',
      nodes: readonly SectionNode[],
      edgeSpecs: readonly SectionEdgeSpec[],
      stVRow: readonly string[],
      stERow: readonly string[],
      isCavity: boolean,
    ): { edge: string; sense: 'forward' | 'reversed' }[] => {
      const seg = subSegs[endIdx === 0 ? 0 : nSeg - 1];
      const ptXY = endIdx === 0 ? seg.start : seg.end;
      const tan = endIdx === 0 ? seg.t0 : seg.t1;
      const center3 = to3D(fTopFrame, ptXY, 0);
      // Right normal angle in frame XY:
      const nr = perpRight(tan);
      const nl = perpLeft(tan);
      // Both ends revolve CCW if start angle is nl at start and nr at end.
      const phiStartVec = endIdx === 0 ? nl : nr;
      const phiMidVec = endIdx === 0 ? ([-tan[0], -tan[1]] as XY) : tan;
      const phiEndVec = endIdx === 0 ? nr : nl;
      const phi0 = Math.atan2(phiStartVec[1], phiStartVec[0]);
      const sweepTotal = Math.PI;
      const halfCount = (nodes.length - 2) / 2; // edges from base idx 0 up to topLeft idx halfCount!
      const crestTopIdx = halfCount;
      const crestRightIdx = halfCount + 1;
      const nRightBase = nodes.length - 1;

      // Vertices at midpoint phiMidVec (angle phi0 + pi/2)
      const midV = [];
      for (let j = 0; j <= crestTopIdx; j++) {
        // Right side edge in (r = -nodes[j].u > 0, z = nodes[j].z) corresponds to positive radius along radial angle!
        const rNode = -nodes[j].u; // note nodes[0..crestTopIdx] have u < 0, so rNode = |u| > 0!
        const pMid3 = to3D(fTopFrame, [ptXY[0] + rNode * phiMidVec[0], ptXY[1] + rNode * phiMidVec[1]], nodes[j].z);
        midV.push(vPool.getOrAdd(pMid3));
      }

      // Build edges along midpoint meridian (midV[0..crestTopIdx]) and two 90° arcs for each node j!
      const midE: string[] = [];
      for (let j = 0; j < halfCount; j++) {
        const es = edgeSpecs[j];
        const eid = `${id}_${layerTag}_${tag}_m_e${j}`;
        const aNode = nodes[es.startIdx], bNode = nodes[es.endIdx];
        if (es.kind === 'line') {
          const pA = to3D(fTopFrame, [ptXY[0] + Math.abs(aNode.u) * phiMidVec[0], ptXY[1] + Math.abs(aNode.u) * phiMidVec[1]], aNode.z);
          const pB = to3D(fTopFrame, [ptXY[0] + Math.abs(bNode.u) * phiMidVec[0], ptXY[1] + Math.abs(bNode.u) * phiMidVec[1]], bNode.z);
          midE.push(addEdge(eid, coreLineCurve(eid, pA, pB), midV[j], midV[j + 1]));
        } else {
          const rCenter = Math.abs(es.centerU!);
          const c3 = to3D(fTopFrame, [ptXY[0] + rCenter * phiMidVec[0], ptXY[1] + rCenter * phiMidVec[1]], es.centerZ!);
          const rDir3 = dir3D(fTopFrame, phiMidVec);
          const zDir3 = fTopFrame.normal;
          // In meridian (r, z): rotated angle matches -es.phi0 when u was negative (r = -u):
          const phiSec0 = Math.PI - (embossSign > 0 ? es.phi0! : -es.phi0!);
          void phiSec0;
          // Evaluate exact 2D NURBS arc on right half then revolve along phiMidVec!
          const pStartL = evaluatePointOnLeftCurve(es, nodes[j], ptXY, phiMidVec, fTopFrame);
          void pStartL;
          const arcU0 = dir3D(fTopFrame, phiMidVec);
          const uVec: Point = [
            arcU0[0] * Math.cos(Math.PI - es.phi0!) + zDir3[0] * Math.sin(Math.PI - es.phi0!),
            arcU0[1] * Math.cos(Math.PI - es.phi0!) + zDir3[1] * Math.sin(Math.PI - es.phi0!),
            arcU0[2] * Math.cos(Math.PI - es.phi0!) + zDir3[2] * Math.sin(Math.PI - es.phi0!),
          ];
          const vVec: Point = [
            -arcU0[0] * Math.sin(Math.PI - es.phi0!) + zDir3[0] * Math.cos(Math.PI - es.phi0!),
            -arcU0[1] * Math.sin(Math.PI - es.phi0!) + zDir3[1] * Math.cos(Math.PI - es.phi0!),
            -arcU0[2] * Math.sin(Math.PI - es.phi0!) + zDir3[2] * Math.cos(Math.PI - es.phi0!),
          ];
          // Wait: simpler! Re-use exact symmetric half profile arc angle around r = |centerU|!
          void rDir3; void uVec; void vVec;
          const esRight = edgeSpecs[edgeSpecs.length - 1 - j];
          const ePhi = esRight.phi0! + esRight.sweep!; // radial end angle on +r half
          const dPhi = -esRight.sweep!; // from base upward (+r, z)!
          const rightBaseAngle = esRight.phi0! + esRight.sweep!;
          const cRad = Math.abs(esRight.centerU!);
          const uA: Point = [arcU0[0] * Math.cos(rightBaseAngle) + zDir3[0] * Math.sin(rightBaseAngle), arcU0[1] * Math.cos(rightBaseAngle) + zDir3[1] * Math.sin(rightBaseAngle), arcU0[2] * Math.cos(rightBaseAngle) + zDir3[2] * Math.sin(rightBaseAngle)];
          const vA: Point = [-arcU0[0] * Math.sin(rightBaseAngle) + zDir3[0] * Math.cos(rightBaseAngle), -arcU0[1] * Math.sin(rightBaseAngle) + zDir3[1] * Math.cos(rightBaseAngle), -arcU0[2] * Math.sin(rightBaseAngle) + zDir3[2] * Math.cos(rightBaseAngle)];
          void ePhi;
          midE.push(addEdge(eid, arcCurve3D(eid, to3D(fTopFrame, [ptXY[0] + cRad * phiMidVec[0], ptXY[1] + cRad * phiMidVec[1]], esRight.centerZ!), uA, vA, esRight.radius!, dPhi), midV[j], midV[j + 1]));
          void c3;
        }
      }

      // Station vertices at start of 180° turn (phiStartVec) and end (phiEndVec):
      // At endIdx === 0 (start P_0): phiStartVec is nl (left side = idx 0..crestTopIdx), phiEndVec is nr (right side = idx nRightBase..crestRightIdx).
      // At endIdx === 1 (end P_m): phiStartVec is nr (right side = idx nRightBase..crestRightIdx), phiEndVec is nl (left side = idx 0..crestTopIdx).
      const startVerts = endIdx === 0
        ? Array.from({ length: crestTopIdx + 1 }, (_, j) => stVRow[j])
        : Array.from({ length: crestTopIdx + 1 }, (_, j) => stVRow[nRightBase - j]);
      const endVerts = endIdx === 0
        ? Array.from({ length: crestTopIdx + 1 }, (_, j) => stVRow[nRightBase - j])
        : Array.from({ length: crestTopIdx + 1 }, (_, j) => stVRow[j]);
      const startSecEdges = endIdx === 0
        ? Array.from({ length: halfCount }, (_, j) => ({ edge: stERow[j], sense: 'forward' as const }))
        : Array.from({ length: halfCount }, (_, j) => ({ edge: stERow[edgeSpecs.length - 1 - j], sense: 'reversed' as const }));
      const endSecEdges = endIdx === 0
        ? Array.from({ length: halfCount }, (_, j) => ({ edge: stERow[edgeSpecs.length - 1 - j], sense: 'reversed' as const }))
        : Array.from({ length: halfCount }, (_, j) => ({ edge: stERow[j], sense: 'forward' as const }));

      const uAxis0 = dir3D(fTopFrame, phiStartVec), vAxis0 = dir3D(fTopFrame, phiMidVec);
      const uAxis1 = dir3D(fTopFrame, phiMidVec), vAxis1 = dir3D(fTopFrame, phiEndVec);

      const q1ArcEdges: string[] = [];
      const q2ArcEdges: string[] = [];
      for (let j = 0; j <= crestTopIdx; j++) {
        const nd = nodes[j];
        const rNd = Math.abs(nd.u);
        const c3 = to3D(fTopFrame, ptXY, nd.z);
        const e1 = `${id}_${layerTag}_${tag}_q1_l${j}`;
        q1ArcEdges.push(addEdge(e1, arcCurve3D(e1, c3, uAxis0, vAxis0, rNd, sweepTotal / 2), startVerts[j], midV[j]));
        const e2 = `${id}_${layerTag}_${tag}_q2_l${j}`;
        q2ArcEdges.push(addEdge(e2, arcCurve3D(e2, c3, uAxis1, vAxis1, rNd, sweepTotal / 2), midV[j], endVerts[j]));
      }

      // Build two 90° revolved sectors for each wall edge j = 0..halfCount-1!
      for (const [qIdx, qArcs, qPhi0, qPhi1, secStart, secEnd] of [
        [0, q1ArcEdges, phi0, phi0 + Math.PI / 2, startSecEdges, midE.map(e => ({ edge: e, sense: 'forward' as const }))],
        [1, q2ArcEdges, phi0 + Math.PI / 2, phi0 + Math.PI, midE.map(e => ({ edge: e, sense: 'forward' as const })), endSecEdges],
      ] as const) {
        const qPhiMid = (qPhi0 + qPhi1) / 2;
        const radDirMid: XY = [Math.cos(qPhiMid), Math.sin(qPhiMid)];
        for (let j = 0; j < halfCount; j++) {
          const esRight = edgeSpecs[edgeSpecs.length - 1 - j];
          const nA = nodes[j], nB = nodes[j + 1];
          const rA = Math.abs(nA.u), rB = Math.abs(nB.u);
          const nRZ: XY = [esRight.normal2D[0], esRight.normal2D[1]];
          const wantOut = unit(add(scale(dir3D(fTopFrame, radDirMid), nRZ[0]), scale(fTopFrame.normal, nRZ[1])));
          const mcId = `${id}_${layerTag}_${tag}_q${qIdx}_mc${j}`;
          let mCurve: Curve;
          let secArcRZ: { centerR: number; centerZ: number; minorR: number } | undefined;
          if (esRight.kind === 'line') {
            mCurve = coreLineCurve(mcId, [rA, nA.z, 0], [rB, nB.z, 0]);
          } else {
            const cRad = Math.abs(esRight.centerU!);
            const rightBaseAngle = esRight.phi0! + esRight.sweep!;
            const dPhi = -esRight.sweep!;
            const uA: Point = [Math.cos(rightBaseAngle), Math.sin(rightBaseAngle), 0];
            const vA: Point = [-Math.sin(rightBaseAngle), Math.cos(rightBaseAngle), 0];
            mCurve = arcCurve3D(mcId, [cRad, esRight.centerZ!, 0], uA, vA, esRight.radius!, dPhi);
            secArcRZ = { centerR: cRad, centerZ: esRight.centerZ!, minorR: esRight.radius! };
          }
          const rev = revolveSectionPatch(
            `${id}_${layerTag}_${tag}_q${qIdx}_f${j}`,
            center3,
            fTopFrame.normal,
            fTopFrame.xAxis,
            fTopFrame.yAxis,
            qPhi0,
            qPhi1,
            mCurve,
            esRight.kind,
            secArcRZ,
            nRZ,
          );
          const fUses = [
            secStart[j],
            { edge: qArcs[j + 1], sense: 'forward' as const },
            { edge: secEnd[j].edge, sense: secEnd[j].sense === 'forward' ? 'reversed' as const : 'forward' as const },
            { edge: qArcs[j], sense: 'reversed' as const },
          ];
          pushFace({
            id: `${id}_${layerTag}_${tag}_q${qIdx}_f${j}`,
            name: `${id}.${layerTag}.${tag}.${esRight.role.replace(/^right\./, '')}#${qIdx + 1}`,
            surface: rev.surface,
            sense: rev.sense,
            ...(rev.analytic ? { analytic: rev.analytic } : {}),
            loops: [{ kind: 'outer', uses: orientLoopUses(fUses, curveMap, wantOut) }],
          });
        }
      }

      // Semicircular flat crest / ceiling cap!
      const crestZ = nodes[crestTopIdx].z;
      const crestN: XY = edgeSpecs[halfCount].normal2D; // [0, +embossSign] or [0, -embossSign]
      const wantCrestOut = scale(fTopFrame.normal, crestN[1]);
      const capUses = [
        { edge: q1ArcEdges[crestTopIdx], sense: 'forward' as const },
        { edge: q2ArcEdges[crestTopIdx], sense: 'forward' as const },
        { edge: stERow[halfCount], sense: endIdx === 0 ? 'reversed' as const : 'forward' as const },
      ];
      const capPts = [
        stPos(endIdx === 0 ? 0 : nSeg, nodes[crestTopIdx]),
        stPos(endIdx === 0 ? 0 : nSeg, nodes[crestRightIdx]),
        to3D(fTopFrame, [ptXY[0] + Math.abs(nodes[crestTopIdx].u) * phiMidVec[0], ptXY[1] + Math.abs(nodes[crestTopIdx].u) * phiMidVec[1]], crestZ),
      ];
      const capPl = planeSurfaceForPoints(`${id}_${layerTag}_${tag}_crest`, capPts, wantCrestOut);
      pushFace({
        id: `${id}_${layerTag}_${tag}_crest`,
        name: `${id}.${layerTag}.${tag}.${isCavity ? 'cavityCeiling' : 'crest'}`,
        surface: capPl.surface,
        sense: capPl.sense,
        analytic: capPl.analytic,
        loops: [{ kind: 'outer', uses: orientLoopUses(capUses, curveMap, wantCrestOut) }],
      });

      return [
        { edge: q1ArcEdges[0], sense: 'forward' as const },
        { edge: q2ArcEdges[0], sense: 'forward' as const },
      ];
    };

    const startUsesOut = buildEndLoop('start', 0);
    const endUsesOut = buildEndLoop('end', 1);

    function buildEndLoop(tag: 'start' | 'end', endIdx: 0 | 1): {
      embossLoopEdges: { edge: string; sense: 'forward' | 'reversed' }[];
      cavityLoopEdges: { edge: string; sense: 'forward' | 'reversed' }[];
    } {
      const stIdx = endIdx === 0 ? 0 : nSt - 1;
      const seg = subSegs[endIdx === 0 ? 0 : nSeg - 1];
      const tan = endIdx === 0 ? seg.t0 : seg.t1;
      const outDirXY: XY = endIdx === 0 ? [-tan[0], -tan[1]] : tan;
      const outEndNormal = dir3D(fTopFrame, outDirXY);

      if (endCondition === 'rounded') {
        const embFoot = buildRoundedEndCap(endIdx, tag, 'out', prof.outerNodes, prof.outerEdges, outLayer.stV[stIdx], outLayer.stE[stIdx], false);
        const cavFoot = buildRoundedEndCap(endIdx, tag, 'in', prof.innerNodes, prof.innerEdges, inLayer.stV[stIdx], inLayer.stE[stIdx], true);
        return { embossLoopEdges: embFoot, cavityLoopEdges: cavFoot };
      }

      if (endCondition === 'flat') {
        // Perpendicular vertical planar closure cap on outer & inner!
        const outBaseEid = `${id}_out_${tag}_base`;
        const outNL = prof.outerNodes[0], outNR = prof.outerNodes[prof.outerNodes.length - 1];
        const vOutL = outLayer.stV[stIdx][0], vOutR = outLayer.stV[stIdx][prof.outerNodes.length - 1];
        addEdge(outBaseEid, coreLineCurve(outBaseEid, stPos(stIdx, outNR), stPos(stIdx, outNL)), vOutR, vOutL);
        const outPts = prof.outerNodes.map(nd => stPos(stIdx, nd));
        const outCapPl = planeSurfaceForPoints(`${id}_out_${tag}_cap`, outPts, outEndNormal);
        const outUses = [
          ...outLayer.stE[stIdx].map(edge => ({ edge, sense: 'forward' as const })),
          { edge: outBaseEid, sense: 'forward' as const },
        ];
        pushFace({
          id: `${id}_out_${tag}_cap`,
          name: `${id}.out.${tag}`,
          surface: outCapPl.surface,
          sense: outCapPl.sense,
          analytic: outCapPl.analytic,
          loops: [{ kind: 'outer', uses: orientLoopUses(outUses, curveMap, outEndNormal) }],
        });

        const inBaseEid = `${id}_in_${tag}_base`;
        const inSeg = inSubSegs[endIdx === 0 ? 0 : nSeg - 1];
        const inTan = endIdx === 0 ? inSeg.t0 : inSeg.t1;
        const inOutDirXY: XY = endIdx === 0 ? [-inTan[0], -inTan[1]] : inTan;
        const inCapOut = scale(dir3D(fTopFrame, inOutDirXY), -1);
        const inNL = prof.innerNodes[0], inNR = prof.innerNodes[prof.innerNodes.length - 1];
        const vInL = inLayer.stV[stIdx][0], vInR = inLayer.stV[stIdx][prof.innerNodes.length - 1];
        addEdge(inBaseEid, coreLineCurve(inBaseEid, inStPos(stIdx, inNR), inStPos(stIdx, inNL)), vInR, vInL);
        const inPts = prof.innerNodes.map(nd => inStPos(stIdx, nd));
        const inCapPl = planeSurfaceForPoints(`${id}_in_${tag}_cap`, inPts, inCapOut);
        const inUses = [
          ...inLayer.stE[stIdx].map(edge => ({ edge, sense: 'forward' as const })),
          { edge: inBaseEid, sense: 'forward' as const },
        ];
        pushFace({
          id: `${id}_in_${tag}_cap`,
          name: `${id}.in.${tag}`,
          surface: inCapPl.surface,
          sense: inCapPl.sense,
          analytic: inCapPl.analytic,
          loops: [{ kind: 'outer', uses: orientLoopUses(inUses, curveMap, inCapOut) }],
        });

        return {
          embossLoopEdges: [{ edge: outBaseEid, sense: 'forward' }],
          cavityLoopEdges: [{ edge: inBaseEid, sense: 'forward' }],
        };
      }

      // endCondition === 'lance':
      // Sheared perpendicular bridge end wall connecting outer arch & inner arch + through-slit walls!
      const slitLen = Math.max(0.25, Math.min(0.6, 0.3 * T));
      const baseXY = endIdx === 0 ? seg.start : seg.end;
      const mv = miterVecs[stIdx];
      // Slit rectangle spans u in [-innerFootU, +innerFootU] along perpendicular nr, and outDirXY in [0, slitLen].
      const uInL = prof.innerNodes[0].u, uInR = prof.innerNodes[prof.innerNodes.length - 1].u;
      const inFootPtsXY: [XY, XY] = [
        [baseXY[0] + uInL * mv[0], baseXY[1] + uInL * mv[1]],
        [baseXY[0] + uInR * mv[0], baseXY[1] + uInR * mv[1]],
      ];
      const slitOutL: XY = [inFootPtsXY[0][0] + slitLen * outDirXY[0], inFootPtsXY[0][1] + slitLen * outDirXY[1]];
      const slitOutR: XY = [inFootPtsXY[1][0] + slitLen * outDirXY[0], inFootPtsXY[1][1] + slitLen * outDirXY[1]];

      // 4 slit front/back corners on embossSkin (zEmbossFoot) and cavitySkin (zCavityFoot):
      const hasTopJoin = Math.abs(prof.outerFootU - prof.innerFootU) > 1e-4;
      const pTopL = hasTopJoin ? to3D(fTopFrame, inFootPtsXY[0], zEmbossFoot) : stPos(stIdx, prof.outerNodes[0]);
      const pTopR = hasTopJoin ? to3D(fTopFrame, inFootPtsXY[1], zEmbossFoot) : stPos(stIdx, prof.outerNodes[prof.outerNodes.length - 1]);
      const pBotL = to3D(fTopFrame, inFootPtsXY[0], zCavityFoot);
      const pBotR = to3D(fTopFrame, inFootPtsXY[1], zCavityFoot);
      const pFrontTopL = to3D(fTopFrame, slitOutL, zEmbossFoot);
      const pFrontTopR = to3D(fTopFrame, slitOutR, zEmbossFoot);
      const pFrontBotL = to3D(fTopFrame, slitOutL, zCavityFoot);
      const pFrontBotR = to3D(fTopFrame, slitOutR, zCavityFoot);

      const vOutFootL = outLayer.stV[stIdx][0], vOutFootR = outLayer.stV[stIdx][prof.outerNodes.length - 1];
      const vTopL = hasTopJoin ? vPool.getOrAdd(pTopL) : vOutFootL;
      const vTopR = hasTopJoin ? vPool.getOrAdd(pTopR) : vOutFootR;
      const vBotL = inLayer.stV[stIdx][0], vBotR = inLayer.stV[stIdx][prof.innerNodes.length - 1];
      const vFTL = vPool.getOrAdd(pFrontTopL), vFTR = vPool.getOrAdd(pFrontTopR);
      const vFBL = vPool.getOrAdd(pFrontBotL), vFBR = vPool.getOrAdd(pFrontBotR);

      const eTopJoinR = hasTopJoin ? addEdge(`${id}_lance_${tag}_tjR`, coreLineCurve(`${id}_lance_${tag}_tjR`, stPos(stIdx, prof.outerNodes[prof.outerNodes.length - 1]), pTopR), vOutFootR, vTopR) : null;
      const eTopJoinL = hasTopJoin ? addEdge(`${id}_lance_${tag}_tjL`, coreLineCurve(`${id}_lance_${tag}_tjL`, pTopL, stPos(stIdx, prof.outerNodes[0])), vTopL, vOutFootL) : null;
      const eShearVR = addEdge(`${id}_lance_${tag}_shVR`, coreLineCurve(`${id}_lance_${tag}_shVR`, pTopR, pBotR), vTopR, vBotR);
      const eShearVL = addEdge(`${id}_lance_${tag}_shVL`, coreLineCurve(`${id}_lance_${tag}_shVL`, pBotL, pTopL), vBotL, vTopL);

      // Sheared end face polygon:
      const shearPts = [
        ...prof.outerNodes.map(nd => stPos(stIdx, nd)),
        pTopR, pBotR, pBotL, pTopL,
        ...prof.innerNodes.map(nd => stPos(stIdx, nd)),
      ];
      const shearPl = planeSurfaceForPoints(`${id}_lance_${tag}_shear`, shearPts, outEndNormal);
      const shearUses = [
        ...outLayer.stE[stIdx].map(edge => ({ edge, sense: 'forward' as const })),
        ...(eTopJoinR ? [{ edge: eTopJoinR, sense: 'forward' as const }] : []),
        { edge: eShearVR, sense: 'forward' as const },
        ...[...inLayer.stE[stIdx]].reverse().map(edge => ({ edge, sense: 'reversed' as const })),
        { edge: eShearVL, sense: 'forward' as const },
        ...(eTopJoinL ? [{ edge: eTopJoinL, sense: 'forward' as const }] : []),
      ];
      pushFace({
        id: `${id}_lance_${tag}_shear`,
        name: `${id}.lance.${tag}.shear`,
        surface: shearPl.surface,
        sense: shearPl.sense,
        analytic: shearPl.analytic,
        loops: [{ kind: 'outer', uses: orientLoopUses(shearUses, curveMap, outEndNormal) }],
      });

      // 3 slit vertical walls (left, front, right):
      const eTopSlitR = addEdge(`${id}_lance_${tag}_stR`, coreLineCurve(`${id}_lance_${tag}_stR`, pTopR, pFrontTopR), vTopR, vFTR);
      const eTopSlitFront = addEdge(`${id}_lance_${tag}_stF`, coreLineCurve(`${id}_lance_${tag}_stF`, pFrontTopR, pFrontTopL), vFTR, vFTL);
      const eTopSlitL = addEdge(`${id}_lance_${tag}_stL`, coreLineCurve(`${id}_lance_${tag}_stL`, pFrontTopL, pTopL), vFTL, vTopL);

      const eBotSlitR = addEdge(`${id}_lance_${tag}_sbR`, coreLineCurve(`${id}_lance_${tag}_sbR`, pBotR, pFrontBotR), vBotR, vFBR);
      const eBotSlitFront = addEdge(`${id}_lance_${tag}_sbF`, coreLineCurve(`${id}_lance_${tag}_sbF`, pFrontBotR, pFrontBotL), vFBR, vFBL);
      const eBotSlitL = addEdge(`${id}_lance_${tag}_sbL`, coreLineCurve(`${id}_lance_${tag}_sbL`, pFrontBotL, pBotL), vFBL, vBotL);

      const eSlitFVR = addEdge(`${id}_lance_${tag}_fvR`, coreLineCurve(`${id}_lance_${tag}_fvR`, pFrontTopR, pFrontBotR), vFTR, vFBR);
      const eSlitFVL = addEdge(`${id}_lance_${tag}_fvL`, coreLineCurve(`${id}_lance_${tag}_fvL`, pFrontTopL, pFrontBotL), vFTL, vFBL);

      const nSlitR = dir3D(fTopFrame, [-mv[0] / Math.hypot(mv[0], mv[1]), -mv[1] / Math.hypot(mv[0], mv[1])]); // inward into slit!
      const nSlitL = scale(nSlitR, -1);
      const nSlitFront = scale(outEndNormal, -1); // pointing back toward bead inside slit!

      const slitFacesData: readonly [string, Point, Point[], { edge: string; sense: 'forward' | 'reversed' }[]][] = [
        [`${id}_lance_${tag}_wR`, nSlitR, [pTopR, pFrontTopR, pFrontBotR, pBotR], [{ edge: eTopSlitR, sense: 'forward' }, { edge: eSlitFVR, sense: 'forward' }, { edge: eBotSlitR, sense: 'reversed' }, { edge: eShearVR, sense: 'reversed' }]],
        [`${id}_lance_${tag}_wF`, nSlitFront, [pFrontTopR, pFrontTopL, pFrontBotL, pFrontBotR], [{ edge: eTopSlitFront, sense: 'forward' }, { edge: eSlitFVL, sense: 'forward' }, { edge: eBotSlitFront, sense: 'reversed' }, { edge: eSlitFVR, sense: 'reversed' }]],
        [`${id}_lance_${tag}_wL`, nSlitL, [pFrontTopL, pTopL, pBotL, pFrontBotL], [{ edge: eTopSlitL, sense: 'forward' }, { edge: eShearVL, sense: 'reversed' }, { edge: eBotSlitL, sense: 'reversed' }, { edge: eSlitFVL, sense: 'reversed' }]],
      ];
      for (const [fid, nOut, pts, uses] of slitFacesData) {
        const pl = planeSurfaceForPoints(fid, pts, nOut);
        pushFace({
          id: fid,
          name: `${id}.lance.${tag}.${fid.slice(-2)}`,
          surface: pl.surface,
          sense: pl.sense,
          analytic: pl.analytic,
          loops: [{ kind: 'outer', uses: orientLoopUses(uses, curveMap, nOut) }],
        });
      }

      // Record pierced slit loop in 3D for flat pattern cutter!
      lanceCuts3D.push([
        { kind: 'line', from: pTopR, to: pFrontTopR },
        { kind: 'line', from: pFrontTopR, to: pFrontTopL },
        { kind: 'line', from: pFrontTopL, to: pTopL },
        { kind: 'line', from: pTopL, to: pTopR },
      ]);

      return {
        embossLoopEdges: [
          ...(eTopJoinR ? [{ edge: eTopJoinR, sense: 'forward' as const }] : []),
          { edge: eTopSlitR, sense: 'forward' as const },
          { edge: eTopSlitFront, sense: 'forward' as const },
          { edge: eTopSlitL, sense: 'forward' as const },
          ...(eTopJoinL ? [{ edge: eTopJoinL, sense: 'forward' as const }] : []),
        ],
        cavityLoopEdges: [
          { edge: eBotSlitR, sense: 'forward' as const },
          { edge: eBotSlitFront, sense: 'forward' as const },
          { edge: eBotSlitL, sense: 'forward' as const },
        ],
      };
    }

    // Chain the complete hole loop around embossSkinFace and cavitySkinFace!
    const buildOpenHole = (
      skinOut: Point,
      layerLongE: readonly (readonly string[])[],
      nNodes: number,
      startE: readonly { edge: string; sense: 'forward' | 'reversed' }[],
      endE: readonly { edge: string; sense: 'forward' | 'reversed' }[],
    ) => {
      const rightUses = layerLongE.map(r => ({ edge: r[nNodes - 1], sense: 'forward' as const }));
      const leftUsesRev = [...layerLongE].reverse().map(r => ({ edge: r[0], sense: 'reversed' as const }));
      // Note edge directions around polygon: chain endpoints continuously!
      const ordered = chainEndToEnd([
        ...rightUses,
        ...endE,
        ...leftUsesRev,
        ...startE,
      ], curveMap);
      return orientLoopUses(ordered, curveMap, skinOut, true);
    };

    embossHoles.push(
      buildOpenHole(embossSkinOutNormal, outLayer.longE, prof.outerNodes.length, startUsesOut.embossLoopEdges, endUsesOut.embossLoopEdges),
    );
    cavityHoles.push(
      buildOpenHole(cavitySkinOutNormal, inLayer.longE, prof.innerNodes.length, startUsesOut.cavityLoopEdges, endUsesOut.cavityLoopEdges),
    );
    void endLoopEmboss; void endLoopCavity;
  }

  const addedHoles = new Map<string, typeof embossHoles>();
  addedHoles.set(embossSkinFace.id, embossHoles);
  addedHoles.set(cavitySkinFace.id, cavityHoles);

  const stitched = applyBrepSurgery({
    baseBrep: targetBrep,
    addedHoles,
    addedFaces,
    newVertices: vPool.vertices,
    newEdges,
    source: { family: 'sheet-bead', id },
  });

  // Record Form Feature provenance in 3D model space for flatPattern / DXF!
  const centerline3D: SheetFormSegment[] = path.segments.map(s =>
    s.kind === 'line'
      ? { kind: 'line', from: to3D(fTopFrame, s.start, 0), to: to3D(fTopFrame, s.end, 0) }
      : {
          kind: 'arc',
          from: to3D(fTopFrame, s.start, 0),
          to: to3D(fTopFrame, s.end, 0),
          center: to3D(fTopFrame, s.center, 0),
          normal: fTopFrame.normal,
          radius: s.radius,
          ccw: s.ccw,
        },
  );
  const footprint3D: SheetFormSegment[][] = [];
  // Build approximate/exact footprint outlines along left & right outer edges on face plane z=0:
  const fpLeft: SheetFormSegment[] = subSegs.map(s => {
    const w0 = perpLeft(s.t0), w1 = perpLeft(s.t1);
    const a: XY = [s.start[0] + prof.outerFootU * w0[0], s.start[1] + prof.outerFootU * w0[1]];
    const b: XY = [s.end[0] + prof.outerFootU * w1[0], s.end[1] + prof.outerFootU * w1[1]];
    if (s.kind === 'line') return { kind: 'line', from: to3D(fTopFrame, a, 0), to: to3D(fTopFrame, b, 0) };
    const r = dist2(s.center, a);
    return { kind: 'arc', from: to3D(fTopFrame, a, 0), to: to3D(fTopFrame, b, 0), center: to3D(fTopFrame, s.center, 0), normal: fTopFrame.normal, radius: r, ccw: s.ccw };
  });
  footprint3D.push(fpLeft);

  const formFeature: SheetFormFeature = {
    id,
    kind: 'bead',
    face: faceName,
    endCondition,
    width,
    depth,
    direction,
    closed: path.closed,
    centerline3D,
    footprint3D,
    ...(lanceCuts3D.length ? { lanceCuts3D } : {}),
    faceNames: [...new Set(beadFaceNames)],
  };

  const sheet: SheetReport = {
    ...targetSheet,
    forms: [...(targetSheet.forms ?? []), formFeature],
  };

  return { brep: stitched, sheet };
}

function chainEndToEnd(
  uses: readonly { edge: string; sense: 'forward' | 'reversed' }[],
  curves: ReadonlyMap<string, Curve>,
): { edge: string; sense: 'forward' | 'reversed' }[] {
  const remaining = [...uses];
  const out: { edge: string; sense: 'forward' | 'reversed' }[] = [remaining.shift()!];
  const endpoints = (u: { edge: string; sense: 'forward' | 'reversed' }) => {
    const c = curves.get(u.edge)!;
    const p0 = c.controlPoints[0], p1 = c.controlPoints[c.controlPoints.length - 1];
    return u.sense === 'forward' ? [p0, p1] as const : [p1, p0] as const;
  };
  while (remaining.length) {
    const tail = endpoints(out[out.length - 1])[1];
    let bestIdx = -1, flip = false, bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const [s, e] = endpoints(remaining[i]);
      const dS = Math.hypot(s[0] - tail[0], s[1] - tail[1], s[2] - tail[2]);
      const dE = Math.hypot(e[0] - tail[0], e[1] - tail[1], e[2] - tail[2]);
      if (dS < bestDist) { bestDist = dS; bestIdx = i; flip = false; }
      if (dE < bestDist) { bestDist = dE; bestIdx = i; flip = true; }
    }
    const picked = remaining.splice(bestIdx, 1)[0];
    out.push(flip ? { edge: picked.edge, sense: picked.sense === 'forward' ? 'reversed' : 'forward' } : picked);
  }
  return out;
}

function loopAreaZ(uses: readonly { edge: string; sense: 'forward' | 'reversed' }[], curves: ReadonlyMap<string, Curve>, normal: Point): number {
  const pts: Point[] = [];
  for (const u of uses) {
    const c = curves.get(u.edge)!;
    pts.push(u.sense === 'forward' ? c.controlPoints[0] : c.controlPoints[c.controlPoints.length - 1]);
  }
  let sum: Point = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    sum = [sum[0] + (a[1] * b[2] - a[2] * b[1]), sum[1] + (a[2] * b[0] - a[0] * b[2]), sum[2] + (a[0] * b[1] - a[1] * b[0])];
  }
  return 0.5 * dot(sum, normal);
}

function evaluatePointOnLeftCurve(
  es: SectionEdgeSpec,
  nd: SectionNode,
  ptXY: XY,
  phiMidVec: XY,
  frame: Frame3D,
): Point {
  void es;
  return to3D(frame, [ptXY[0] + Math.abs(nd.u) * phiMidVec[0], ptXY[1] + Math.abs(nd.u) * phiMidVec[1]], nd.z);
}
