// Sheet Metal Stamped Dimple / Emboss (#2594):
// Forms a constant-thickness raised or recessed stamped dimple / standoff on any planar sheet
// skin face via exact analytical B-rep topological surgery (`applyBrepSurgery`), supporting
// `round` (exact rational cones/cylinders), `rectangle`, and `hex` footprints, configurable draft
// angle (`0..60°`), and an optional central circular pilot/clearance through-hole.
import { lineCurve as coreLineCurve, type Brep } from '@barocss/cad/plugin';
import type { AnalyticSurfaceDescriptor } from '@barocss/cad/plugin';
import type { XY } from '@barocss/cad/plugin';
import { add, cross, scale, unit } from '@barocss/cad/plugin';
import type { Curve, Point, Surface } from '@barocss/cad/plugin';
import type { SheetReport } from './sheet-metal.js';
import {
  applyBrepSurgery,
  arcCurve3D,
  orientLoopUses,
  planeSurfaceForPoints,
  resolveSheetSkinPair,
  revolveSectionPatch,
  ruledArcCylinderSurface,
  inspectFace2DContainment,
  to2D,
  to3D,
  VertexPool,
  type Frame3D,
} from './sheet-path-utils.js';

export type DimpleFail = (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY' | 'REFERENCE' | 'CAPABILITY', msg: string) => never;
export type SheetDimpleShape = 'round' | 'rectangle' | 'hex';

export interface SheetDimpleInput {
  readonly id: string;
  readonly targetBrep: Brep;
  readonly targetSheet: SheetReport;
  readonly faceName: string;
  readonly center: XY;
  readonly shape: SheetDimpleShape;
  /** Outer base diameter (round), width (rectangle), or across-flats size (hex) in mm. */
  readonly size: number;
  /** Outer base length in mm (rectangle only; defaults to `size`). */
  readonly length?: number;
  /** Protrusion / recess height D measured from outer skin to outer crown in mm. */
  readonly depth: number;
  /** Sidewall taper draft angle in degrees (`0..60`). */
  readonly draftAngle: number;
  /** Optional central circular pilot / clearance through-hole diameter in mm (`0` = closed dimple). */
  readonly holeDiameter?: number;
  /** In-plane rotation angle in degrees. */
  readonly angleDeg: number;
  readonly direction: 'up' | 'down';
  readonly fail: DimpleFail;
}

export interface SheetDimpleResult {
  readonly brep: Brep;
  readonly sheet: SheetReport;
}

const VALID_SHAPES: ReadonlySet<string> = new Set(['round', 'rectangle', 'hex']);
const MIN_CROWN_HALF = 0.5;

function polygon2D(shape: 'rectangle' | 'hex', halfW: number, halfL: number): XY[] {
  if (shape === 'rectangle') {
    return [[-halfW, -halfL], [halfW, -halfL], [halfW, halfL], [-halfW, halfL]];
  }
  // Regular hexagon with apothem = halfW (across flats = 2 * halfW)
  const R = halfW / Math.cos(Math.PI / 6);
  const pts: XY[] = [];
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 6) + (k * Math.PI) / 3;
    pts.push([R * Math.cos(a), R * Math.sin(a)]);
  }
  return pts;
}

export function buildSheetDimple(input: SheetDimpleInput): SheetDimpleResult {
  const {
    id, targetBrep, targetSheet, faceName, center, shape, size, depth: D,
    draftAngle, angleDeg, direction, fail,
  } = input;

  if (!VALID_SHAPES.has(shape)) {
    fail('PARAMETER', `dimple shape must be "round", "rectangle", or "hex" (got "${String(shape)}")`);
  }
  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'dimple center must be finite [u, v] coordinates');
  }
  if (direction !== 'up' && direction !== 'down') {
    fail('PARAMETER', `dimple direction must be up or down (got "${String(direction)}")`);
  }
  const T = targetSheet.thickness;
  if (!Number.isFinite(T) || !(T > 0)) fail('PARAMETER', 'sheet thickness must be finite and positive');
  if (!Number.isFinite(size) || !(size > 2 * T + 1)) {
    fail('PARAMETER', `dimple size (${size} mm) must be finite and exceed 2 × sheet thickness + 1 mm (minimum ${(2 * T + 1).toFixed(1)} mm)`);
  }
  const L = shape === 'rectangle' ? (input.length ?? size) : size;
  if (!Number.isFinite(L) || !(L > 2 * T + 1)) {
    fail('PARAMETER', `dimple length (${L} mm) must be finite and exceed 2 × sheet thickness + 1 mm (minimum ${(2 * T + 1).toFixed(1)} mm)`);
  }
  if (!Number.isFinite(D) || !(D >= 0.3)) fail('PARAMETER', 'dimple depth must be a finite number at least 0.3 mm');
  if (!Number.isFinite(draftAngle) || !(draftAngle >= 0 && draftAngle <= 60)) {
    fail('PARAMETER', 'dimple draft angle must be between 0° and 60°');
  }
  const holeD = input.holeDiameter ?? 0;
  if (!Number.isFinite(holeD) || !(holeD >= 0)) fail('PARAMETER', 'dimple pilot hole diameter must be a finite number 0 or greater');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'dimple angle must be finite');

  const alphaRad = (draftAngle * Math.PI) / 180;
  const sinA = Math.sin(alphaRad);
  const cosA = Math.cos(alphaRad);
  const tanA = Math.tan(alphaRad);
  // Exact constant-thickness inward horizontal shift of sloped wall: T * (1 - sinA) / cosA
  const innerInset = (T * (1 - sinA)) / cosA;
  const topInset = D * tanA;

  const halfW = size / 2;
  const halfL = L / 2;
  const innerTopHalfW = halfW - topInset - innerInset;
  const innerTopHalfL = halfL - topInset - innerInset;

  if (Math.min(innerTopHalfW, innerTopHalfL) < MIN_CROWN_HALF) {
    fail(
      'PARAMETER',
      'dimple depth or draft angle closes the inner crown; increase size or reduce depth / draft angle',
    );
  }
  const holeR = holeD / 2;
  if (holeR > 0) {
    const maxHoleR = Math.min(innerTopHalfW, innerTopHalfL) - 0.35;
    if (holeR > maxHoleR) {
      fail(
        'PARAMETER',
        `pilot hole diameter (${holeD} mm) exceeds inner crown clearance (maximum ${(Math.max(0, maxHoleR * 2)).toFixed(1)} mm)`,
      );
    }
  }

  const pair = resolveSheetSkinPair(targetBrep, faceName, T, fail);
  const up = direction === 'up';
  const outerFace = up ? pair.face : pair.opposite;
  const innerFace = up ? pair.opposite : pair.face;

  const workFrame: Frame3D = up
    ? pair.frame
    : {
        origin: add(pair.frame.origin, scale(pair.frame.normal, -T)),
        xAxis: pair.frame.xAxis,
        yAxis: scale(pair.frame.yAxis, -1),
        normal: scale(pair.frame.normal, -1),
      };

  const centerWorld = to3D(pair.frame, center, up ? 0 : -T);

  const angleRad = (angleDeg * Math.PI) / 180;
  const cA = Math.cos(angleRad), sA = Math.sin(angleRad);
  const lx: XY = [cA, sA];
  const ly: XY = [-sA, cA];
  const x3 = unit(add(scale(workFrame.xAxis, lx[0]), scale(workFrame.yAxis, lx[1])));
  const y3 = unit(add(scale(workFrame.xAxis, ly[0]), scale(workFrame.yAxis, ly[1])));
  const z3 = workFrame.normal;

  const localFrame: Frame3D = {
    origin: centerWorld,
    xAxis: x3,
    yAxis: y3,
    normal: z3,
  };

  // Validate outer footprint sits cleanly inside the selected sheet face.
  const footprintSamples: XY[] = [to2D(pair.frame, centerWorld)];
  const sampleCount = shape === 'round' ? 16 : (shape === 'hex' ? 6 : 4);
  if (shape === 'round') {
    for (let i = 0; i < sampleCount; i++) {
      const phi = (2 * Math.PI * i) / sampleCount;
      const pt3 = to3D(localFrame, [halfW * Math.cos(phi), halfW * Math.sin(phi)], 0);
      footprintSamples.push(to2D(pair.frame, pt3));
    }
  } else {
    const poly = polygon2D(shape, halfW, halfL);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      footprintSamples.push(to2D(pair.frame, to3D(localFrame, a, 0)));
      footprintSamples.push(to2D(pair.frame, to3D(localFrame, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 0)));
    }
  }
  const margin = Math.max(0.25, T * 0.25);
  const fpReport = inspectFace2DContainment(targetBrep, pair.face, pair.frame, footprintSamples, margin);
  if (!fpReport.ok) {
    const centerReport = inspectFace2DContainment(targetBrep, pair.face, pair.frame, [footprintSamples[0]], margin);
    const centerAvail = Math.min(centerReport.minOuterClearanceMM, centerReport.minHoleClearanceMM);
    const maxRecommendedSize = Number.isFinite(centerAvail) ? Math.max(0, 2 * (centerAvail - margin)) : 0;
    const isHoleViolation = fpReport.violation === 'inside-hole' || fpReport.violation === 'hole-margin';
    const worstClearance = isHoleViolation ? fpReport.minHoleClearanceMM : fpReport.minOuterClearanceMM;
    const kindDesc =
      fpReport.violation === 'inside-hole'
        ? 'overlaps an interior cutout/louver opening'
        : fpReport.violation === 'hole-margin'
          ? 'within margin of an interior cutout/louver opening'
          : fpReport.violation === 'outside-outer'
            ? 'protrudes past outer face/bend boundary'
            : 'within margin of outer face/bend boundary';
    const sizeHint = maxRecommendedSize > 0.5
      ? `; max size at current at=[u,v] is ~${maxRecommendedSize.toFixed(2)} mm or move at=[u,v] to a clear region`
      : '; move at=[u,v] to a clear region away from cutouts and bends';
    fail(
      'GEOMETRY',
      `dimple footprint extends outside the selected sheet face or too close to a bend/edge (${kindDesc}: clearance ${worstClearance.toFixed(2)} mm < required ${margin.toFixed(2)} mm${sizeHint})`,
    );
  }

  const vPool = new VertexPool(`${id}_dv`, 1e-6);
  const newEdges: { readonly id: string; readonly name?: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly tolerance?: number }[] = [];
  const edgeByPair = new Map<string, { id: string; v0: string; v1: string }>();
  const curvesByEdgeId = new Map<string, Curve>();
  let edgeCounter = 0;
  let faceCounter = 0;

  const getLineEdge = (v0: string, v1: string): { edge: string; sense: 'forward' | 'reversed' } => {
    const keyFwd = `${v0}>${v1}`;
    const fwd = edgeByPair.get(keyFwd);
    if (fwd) return { edge: fwd.id, sense: 'forward' };
    const keyRev = `${v1}>${v0}`;
    const rev = edgeByPair.get(keyRev);
    if (rev) return { edge: rev.id, sense: 'reversed' };
    const p0 = vPool.vertices.find(v => v.id === v0)!.point;
    const p1 = vPool.vertices.find(v => v.id === v1)!.point;
    const eid = `${id}_de${edgeCounter++}`;
    const curve = coreLineCurve(eid, p0, p1);
    newEdges.push({ id: eid, curve, vertices: [v0, v1], tolerance: 1e-6 });
    curvesByEdgeId.set(eid, curve);
    edgeByPair.set(keyFwd, { id: eid, v0, v1 });
    return { edge: eid, sense: 'forward' };
  };

  const addArcRing = (radius: number, z: number): {
    readonly vPos: string;
    readonly vNeg: string;
    readonly eTop: string;
    readonly eBot: string;
    readonly cTop: Curve;
    readonly cBot: Curve;
  } => {
    const pPos = to3D(localFrame, [radius, 0], z);
    const pNeg = to3D(localFrame, [-radius, 0], z);
    const vPos = vPool.getOrAdd(pPos);
    const vNeg = vPool.getOrAdd(pNeg);
    const ctr = to3D(localFrame, [0, 0], z);
    const eTop = `${id}_de${edgeCounter++}`;
    const cTop = arcCurve3D(eTop, ctr, x3, y3, radius, Math.PI);
    newEdges.push({ id: eTop, curve: cTop, vertices: [vPos, vNeg], tolerance: 1e-6 });
    curvesByEdgeId.set(eTop, cTop);

    const eBot = `${id}_de${edgeCounter++}`;
    const cBot = arcCurve3D(eBot, ctr, scale(x3, -1), scale(y3, -1), radius, Math.PI);
    newEdges.push({ id: eBot, curve: cBot, vertices: [vNeg, vPos], tolerance: 1e-6 });
    curvesByEdgeId.set(eBot, cBot);
    return { vPos, vNeg, eTop, eBot, cTop, cBot };
  };

  const addedFaces: {
    readonly id: string;
    readonly name?: string;
    readonly surface: Surface;
    readonly analytic?: AnalyticSurfaceDescriptor;
    readonly sense: 'forward' | 'reversed';
    readonly loops: readonly { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] }[];
  }[] = [];

  const addPlanarFace = (
    name: string,
    outerUses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[],
    outwardNormal: Point,
    innerLoops: readonly (readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[])[] = [],
  ) => {
    const fid = `${id}_df${faceCounter++}`;
    const outerOriented = orientLoopUses(outerUses, curvesByEdgeId, outwardNormal, false);
    const samplePts: Point[] = [];
    for (const u of outerOriented) {
      const c = curvesByEdgeId.get(u.edge)!;
      for (const p of c.controlPoints) samplePts.push(p);
    }
    const { surface, analytic, sense } = planeSurfaceForPoints(`${fid}_s`, samplePts, outwardNormal);
    const loops: { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] }[] = [
      { kind: 'outer', uses: outerOriented },
      ...innerLoops.map(il => ({ kind: 'inner' as const, uses: orientLoopUses(il, curvesByEdgeId, outwardNormal, true) })),
    ];
    addedFaces.push({ id: fid, name, surface, analytic, sense, loops });
  };

  // Optional central circular pilot / clearance hole through the crown (z = D - T .. z = D)
  let holeOuterLoop: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] | null = null;
  let holeInnerLoop: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] | null = null;
  if (holeR > 0) {
    const hTop = addArcRing(holeR, D);
    const hBot = addArcRing(holeR, D - T);
    const sPos = getLineEdge(hBot.vPos, hTop.vPos);
    const sNeg = getLineEdge(hBot.vNeg, hTop.vNeg);
    const ctrMid = to3D(localFrame, [0, 0], D - T / 2);

    const cyl0 = ruledArcCylinderSurface(`${id}_dh0_s`, hBot.cTop, hTop.cTop, ctrMid, z3, holeR, -1);
    const cyl1 = ruledArcCylinderSurface(`${id}_dh1_s`, hBot.cBot, hTop.cBot, ctrMid, z3, holeR, -1);
    // Outward normal of hole wall points INWARD (-radial).
    // Loop for half 0 (y > 0, outward -Y): hBot.eTop (rev: neg->pos) -> sPos (fwd: bot->top) -> hTop.eTop (fwd: pos->neg) -> sNeg (rev: top->bot)
    addedFaces.push({
      id: `${id}_df${faceCounter++}`,
      name: `${id}.hole0`,
      surface: cyl0.surface,
      analytic: cyl0.analytic,
      sense: cyl0.sense,
      loops: [{
        kind: 'outer',
        uses: [
          { edge: hBot.eTop, sense: 'reversed' },
          sPos,
          { edge: hTop.eTop, sense: 'forward' },
          { edge: sNeg.edge, sense: sNeg.sense === 'forward' ? 'reversed' : 'forward' },
        ],
      }],
    });
    addedFaces.push({
      id: `${id}_df${faceCounter++}`,
      name: `${id}.hole1`,
      surface: cyl1.surface,
      analytic: cyl1.analytic,
      sense: cyl1.sense,
      loops: [{
        kind: 'outer',
        uses: [
          { edge: hBot.eBot, sense: 'reversed' },
          sNeg,
          { edge: hTop.eBot, sense: 'forward' },
          { edge: sPos.edge, sense: sPos.sense === 'forward' ? 'reversed' : 'forward' },
        ],
      }],
    });

    holeOuterLoop = [{ edge: hTop.eTop, sense: 'forward' }, { edge: hTop.eBot, sense: 'forward' }];
    holeInnerLoop = [{ edge: hBot.eTop, sense: 'forward' }, { edge: hBot.eBot, sense: 'forward' }];
  }

  let outerSkinInnerUses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[];
  let innerSkinInnerUses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[];

  if (shape === 'round') {
    const rOutBase = halfW;
    const rOutTop = halfW - topInset;
    const rInBase = halfW - innerInset;
    const rInTop = halfW - topInset - innerInset;

    const ob = addArcRing(rOutBase, 0);
    const ot = addArcRing(rOutTop, D);
    const ib = addArcRing(rInBase, -T);
    const it = addArcRing(rInTop, D - T);

    const outSeamPos = getLineEdge(ob.vPos, ot.vPos);
    const outSeamNeg = getLineEdge(ob.vNeg, ot.vNeg);
    const inSeamPos = getLineEdge(ib.vPos, it.vPos);
    const inSeamNeg = getLineEdge(ib.vNeg, it.vNeg);

    const addRevolvedHalfWall = (
      name: string,
      r0: number,
      z0: number,
      r1: number,
      z1: number,
      phi0: number,
      phi1: number,
      outwardRZ: XY,
      ring0Edge: string,
      ring1Edge: string,
      seamStart: { edge: string; sense: 'forward' | 'reversed' },
      seamEnd: { edge: string; sense: 'forward' | 'reversed' },
      outwardSign: 1 | -1,
    ) => {
      const fid = `${id}_df${faceCounter++}`;
      const meridian = coreLineCurve(`${fid}_m`, [r0, z0, 0], [r1, z1, 0]);
      const patch = revolveSectionPatch(
        `${fid}_s`,
        centerWorld,
        z3,
        x3,
        y3,
        phi0,
        phi1,
        meridian,
        'line',
        undefined,
        outwardRZ,
      );
      const revEnd = { edge: seamEnd.edge, sense: (seamEnd.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' };
      const revStart = { edge: seamStart.edge, sense: (seamStart.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' };
      // Outward = +radial (+1): ring0 (fwd: start->end) -> seamEnd (fwd: 0->1) -> ring1 (rev: end->start) -> seamStart (rev: 1->0)
      // Outward = -radial (-1): ring0 (rev: end->start) -> seamStart (fwd: 0->1) -> ring1 (fwd: start->end) -> seamEnd (rev: 1->0)
      const uses = outwardSign === 1
        ? [
            { edge: ring0Edge, sense: 'forward' as const },
            seamEnd,
            { edge: ring1Edge, sense: 'reversed' as const },
            revStart,
          ]
        : [
            { edge: ring0Edge, sense: 'reversed' as const },
            seamStart,
            { edge: ring1Edge, sense: 'forward' as const },
            revEnd,
          ];
      addedFaces.push({
        id: fid,
        name,
        surface: patch.surface,
        analytic: patch.analytic,
        sense: patch.sense,
        loops: [{ kind: 'outer', uses }],
      });
    };

    // Outer conical/cylindrical sidewall (outward normal = (+cosA, +sinA) in RZ)
    addRevolvedHalfWall(`${id}.outer_wall0`, rOutBase, 0, rOutTop, D, 0, Math.PI, [cosA, sinA], ob.eTop, ot.eTop, outSeamPos, outSeamNeg, 1);
    addRevolvedHalfWall(`${id}.outer_wall1`, rOutBase, 0, rOutTop, D, Math.PI, 2 * Math.PI, [cosA, sinA], ob.eBot, ot.eBot, outSeamNeg, outSeamPos, 1);

    // Inner cavity conical/cylindrical sidewall (outward normal = (-cosA, -sinA) in RZ)
    addRevolvedHalfWall(`${id}.inner_wall0`, rInBase, -T, rInTop, D - T, 0, Math.PI, [-cosA, -sinA], ib.eTop, it.eTop, inSeamPos, inSeamNeg, -1);
    addRevolvedHalfWall(`${id}.inner_wall1`, rInBase, -T, rInTop, D - T, Math.PI, 2 * Math.PI, [-cosA, -sinA], ib.eBot, it.eBot, inSeamNeg, inSeamPos, -1);

    // Flat circular outer crown (+z3) & inner crown (-z3)
    addPlanarFace(
      `${id}.outer_crown`,
      [{ edge: ot.eTop, sense: 'forward' }, { edge: ot.eBot, sense: 'forward' }],
      z3,
      holeOuterLoop ? [holeOuterLoop] : [],
    );
    addPlanarFace(
      `${id}.inner_crown`,
      [{ edge: it.eTop, sense: 'forward' }, { edge: it.eBot, sense: 'forward' }],
      scale(z3, -1),
      holeInnerLoop ? [holeInnerLoop] : [],
    );

    outerSkinInnerUses = [{ edge: ob.eTop, sense: 'forward' }, { edge: ob.eBot, sense: 'forward' }];
    innerSkinInnerUses = [{ edge: ib.eTop, sense: 'forward' }, { edge: ib.eBot, sense: 'forward' }];
  } else {
    const outBase2 = polygon2D(shape, halfW, halfL);
    const outTop2 = polygon2D(shape, halfW - topInset, halfL - topInset);
    const inBase2 = polygon2D(shape, halfW - innerInset, halfL - innerInset);
    const inTop2 = polygon2D(shape, halfW - topInset - innerInset, halfL - topInset - innerInset);

    const vOB = outBase2.map(p => vPool.getOrAdd(to3D(localFrame, p, 0)));
    const vOT = outTop2.map(p => vPool.getOrAdd(to3D(localFrame, p, D)));
    const vIB = inBase2.map(p => vPool.getOrAdd(to3D(localFrame, p, -T)));
    const vIT = inTop2.map(p => vPool.getOrAdd(to3D(localFrame, p, D - T)));
    const N = outBase2.length;

    const addPolyQuadWall = (
      name: string,
      a: string, b: string, c: string, d: string,
      outwardHint: Point,
    ) => {
      addPlanarFace(name, [getLineEdge(a, b), getLineEdge(b, c), getLineEdge(c, d), getLineEdge(d, a)], outwardHint);
    };

    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      const pA = to3D(localFrame, outBase2[i], 0);
      const pB = to3D(localFrame, outBase2[j], 0);
      const pC = to3D(localFrame, outTop2[j], D);
      const outNorm = unit(cross([pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]], [pC[0] - pB[0], pC[1] - pB[1], pC[2] - pB[2]]));
      addPolyQuadWall(`${id}.outer_wall${i}`, vOB[i], vOB[j], vOT[j], vOT[i], outNorm);
      addPolyQuadWall(`${id}.inner_wall${i}`, vIB[j], vIB[i], vIT[i], vIT[j], scale(outNorm, -1));
    }

    const outCrownUses = Array.from({ length: N }, (_, i) => getLineEdge(vOT[i], vOT[(i + 1) % N]));
    const inCrownUses = Array.from({ length: N }, (_, i) => getLineEdge(vIT[i], vIT[(i + 1) % N]));
    addPlanarFace(`${id}.outer_crown`, outCrownUses, z3, holeOuterLoop ? [holeOuterLoop] : []);
    addPlanarFace(`${id}.inner_crown`, inCrownUses, scale(z3, -1), holeInnerLoop ? [holeInnerLoop] : []);

    outerSkinInnerUses = Array.from({ length: N }, (_, i) => getLineEdge(vOB[i], vOB[(i + 1) % N]));
    innerSkinInnerUses = Array.from({ length: N }, (_, i) => getLineEdge(vIB[i], vIB[(i + 1) % N]));
  }

  const addedHoles = new Map<string, (readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[])[]>();
  addedHoles.set(outerFace.id, [
    orientLoopUses(outerSkinInnerUses, curvesByEdgeId, z3, true),
  ]);
  addedHoles.set(innerFace.id, [
    orientLoopUses(innerSkinInnerUses, curvesByEdgeId, scale(z3, -1), true),
  ]);

  const brep = applyBrepSurgery({
    baseBrep: targetBrep,
    addedHoles,
    addedFaces,
    newVertices: vPool.vertices,
    newEdges,
    source: { family: 'sheet-dimple', id },
  });

  return {
    brep,
    sheet: targetSheet,
  };
}
