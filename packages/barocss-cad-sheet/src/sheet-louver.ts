// Sheet Metal Stamped Directional Louver (#2535):
// Forms one or a linear stack of constant-thickness directional ventilation louvers on any planar
// sheet skin face via exact analytical B-rep topological surgery, yielding a strict watertight
// manifold solid (`checkBrep({ strict: true })`) with a real see-through front mouth.
import { lineCurve as coreLineCurve, type Brep } from '@barocss/cad/plugin';
import type { XY } from '@barocss/cad/plugin';
import { add, cross, scale, unit } from '@barocss/cad/plugin';
import type { Curve, Point } from '@barocss/cad/plugin';
import type { SheetReport } from './sheet-metal.js';
import {
  applyBrepSurgery,
  checkSheetFormingClearance,
  orientLoopUses,
  planeSurfaceForPoints,
  resolveSheetSkinPair,
  to2D,
  to3D,
  VertexPool,
  type Frame3D,
} from './sheet-path-utils.js';

export type LouverFail = (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY' | 'REFERENCE' | 'CAPABILITY', msg: string) => never;

export interface SheetLouverInput {
  readonly id: string;
  readonly targetBrep: Brep;
  readonly targetSheet: SheetReport;
  readonly faceName: string;
  readonly center: XY;
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly count: number;
  readonly spacing: number;
  readonly angleDeg: number;
  readonly direction: 'up' | 'down';
  readonly fail: LouverFail;
}

export interface SheetLouverResult {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly louverCount: number;
  readonly frame: Frame3D;
}

export function buildSheetLouver(input: SheetLouverInput): SheetLouverResult {
  const {
    id, targetBrep, targetSheet, faceName, center,
    length: L, width: W, height: H, count, spacing, angleDeg, direction, fail,
  } = input;

  const T = targetSheet.thickness;
  if (!Number.isFinite(T) || !(T > 0)) fail('PARAMETER', 'sheet thickness must be finite and positive');
  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'louver center must be finite [u, v] coordinates');
  }
  if (direction !== 'up' && direction !== 'down') {
    fail('PARAMETER', `louver direction must be up or down (got "${String(direction)}")`);
  }
  if (!Number.isFinite(L) || !(L > 2 * T + 0.5)) {
    fail('PARAMETER', `louver length (${L} mm) must be finite and exceed 2 × sheet thickness + 0.5 mm (minimum ${(2 * T + 0.5).toFixed(1)} mm)`);
  }
  if (!Number.isFinite(W) || !(W >= 1)) fail('PARAMETER', 'louver width must be a finite number at least 1 mm');
  if (!Number.isFinite(H) || !(H > T + 0.1)) {
    fail('PARAMETER', `louver height (${H} mm) must be finite and exceed sheet thickness + 0.1 mm (minimum ${(T + 0.1).toFixed(1)} mm) for an open mouth`);
  }
  if (!Number.isInteger(count) || count < 1 || count > 12) {
    fail('PARAMETER', 'louver count must be an integer between 1 and 12');
  }
  if (count > 1 && (!Number.isFinite(spacing) || !(spacing >= W + 0.5))) {
    fail('PARAMETER', `louver spacing (${spacing} mm) must be finite and at least width + 0.5 mm (${(W + 0.5).toFixed(1)} mm) so hoods do not overlap`);
  }
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'louver angle must be finite');

  const pair = resolveSheetSkinPair(targetBrep, faceName, T, fail);
  const up = direction === 'up';
  const outerFace = up ? pair.face : pair.opposite;
  const innerFace = up ? pair.opposite : pair.face;

  // Build right-handed working frame on outerFace (origin at face plane, normal outward from outerFace).
  const workFrame: Frame3D = up
    ? pair.frame
    : {
        origin: add(pair.frame.origin, scale(pair.frame.normal, -T)),
        xAxis: pair.frame.xAxis,
        yAxis: scale(pair.frame.yAxis, -1),
        normal: scale(pair.frame.normal, -1),
      };

  // Convert user center [u, v] given in pair.frame (picked face coordinates) into workFrame 2D coordinates.
  const centerWorld = to3D(pair.frame, center, up ? 0 : -T);
  const centerWork = to2D(workFrame, centerWorld);

  const angleRad = (angleDeg * Math.PI) / 180;
  const cA = Math.cos(angleRad), sA = Math.sin(angleRad);
  // Local louver basis in workFrame 2D: lx along louver length, ly from back hinge (-W/2) to front mouth (+W/2).
  const lx: XY = [cA, sA];
  const ly: XY = [-sA, cA];
  const x3 = unit(add(scale(workFrame.xAxis, lx[0]), scale(workFrame.yAxis, lx[1])));
  const y3 = unit(add(scale(workFrame.xAxis, ly[0]), scale(workFrame.yAxis, ly[1])));
  const z3 = workFrame.normal;

  const halfL = L / 2;
  const halfW = W / 2;
  const innerHalfL = halfL - T;

  // Validate every louver footprint lies cleanly inside both outer and inner skin faces
  // and clears all adjacent cylindrical bend tangent lines by at least max(2*T, R_inner + T).
  const outerSamples: XY[] = [];
  for (let idx = 0; idx < count; idx++) {
    const shiftY = count > 1 ? (idx - (count - 1) / 2) * spacing : 0;
    const c2: XY = [centerWork[0] + ly[0] * shiftY, centerWork[1] + ly[1] * shiftY];
    const ptsLocal: XY[] = [
      [-halfL, -halfW], [halfL, -halfW], [halfL, halfW], [-halfL, halfW],
      [0, -halfW], [0, halfW], [-halfL, 0], [halfL, 0], [0, 0],
    ];
    for (const [lu, lv] of ptsLocal) {
      const pWork: XY = [c2[0] + lx[0] * lu + ly[0] * lv, c2[1] + lx[1] * lu + ly[1] * lv];
      const pWorldOuter = to3D(workFrame, pWork, 0);
      outerSamples.push(to2D(pair.frame, pWorldOuter));
    }
  }
  const margin = Math.max(0.25, T * 0.25);
  checkSheetFormingClearance({
    brep: targetBrep,
    face: pair.face,
    opposite: pair.opposite,
    frame: pair.frame,
    samples: outerSamples,
    thickness: T,
    edgeMargin: margin,
    featureLabel: 'louver',
    outOfFaceMessage: 'louver footprint extends outside the selected sheet face or too close to a bend/edge',
    fail,
  });

  const vPool = new VertexPool(`${id}_lv`, 1e-6);
  const newEdges: { readonly id: string; readonly name?: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly tolerance?: number }[] = [];
  const edgeByPair = new Map<string, { id: string; v0: string; v1: string }>();
  const curvesByEdgeId = new Map<string, Curve>();
  let edgeCounter = 0;

  const getEdge = (v0: string, v1: string): { edge: string; sense: 'forward' | 'reversed' } => {
    const keyFwd = `${v0}>${v1}`;
    const fwd = edgeByPair.get(keyFwd);
    if (fwd) return { edge: fwd.id, sense: 'forward' };
    const keyRev = `${v1}>${v0}`;
    const rev = edgeByPair.get(keyRev);
    if (rev) return { edge: rev.id, sense: 'reversed' };
    const p0 = vPool.vertices.find(v => v.id === v0)!.point;
    const p1 = vPool.vertices.find(v => v.id === v1)!.point;
    const eid = `${id}_le${edgeCounter++}`;
    const curve = coreLineCurve(eid, p0, p1);
    newEdges.push({ id: eid, curve, vertices: [v0, v1], tolerance: 1e-6 });
    edgeByPair.set(keyFwd, { id: eid, v0, v1 });
    curvesByEdgeId.set(eid, curve);
    return { edge: eid, sense: 'forward' };
  };

  const loopUses = (verts: readonly string[]) => {
    const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
    for (let i = 0; i < verts.length; i++) {
      uses.push(getEdge(verts[i], verts[(i + 1) % verts.length]));
    }
    return uses;
  };

  const outerHoles: { edge: string; sense: 'forward' | 'reversed' }[][] = [];
  const innerHoles: { edge: string; sense: 'forward' | 'reversed' }[][] = [];
  const addedFaces: {
    readonly id: string;
    readonly name?: string;
    readonly surface: import('@barocss/cad/plugin').Surface;
    readonly sense: 'forward' | 'reversed';
    readonly analytic: import('@barocss/cad/plugin').AnalyticSurfaceDescriptor;
    readonly loops: readonly { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] }[];
  }[] = [];

  const addPlanarFace = (faceId: string, name: string, verts: readonly string[], outwardNormal: Point) => {
    const pts = verts.map(vid => vPool.vertices.find(v => v.id === vid)!.point);
    const nOut = unit(outwardNormal);
    const surf = planeSurfaceForPoints(`${faceId}_s`, pts, nOut, 1);
    const uses = orientLoopUses(loopUses(verts), curvesByEdgeId, nOut, false);
    addedFaces.push({
      id: faceId,
      name,
      surface: surf.surface,
      sense: surf.sense,
      analytic: surf.analytic,
      loops: [{ kind: 'outer', uses }],
    });
  };

  // Sloped roof outward normal: roof vector along +Y is (0, W, H), so (+X) × (0, W, H) = (0, -H, W) -> unit!
  const roofOutNormal = unit(add(scale(y3, -H), scale(z3, W)));
  const ceilingOutNormal = scale(roofOutNormal, -1);

  for (let idx = 0; idx < count; idx++) {
    const shiftY = count > 1 ? (idx - (count - 1) / 2) * spacing : 0;
    const c2: XY = [centerWork[0] + ly[0] * shiftY, centerWork[1] + ly[1] * shiftY];
    const pt = (lu: number, lv: number, lz: number): string => {
      const pWork: XY = [c2[0] + lx[0] * lu + ly[0] * lv, c2[1] + lx[1] * lu + ly[1] * lv];
      return vPool.getOrAdd(to3D(workFrame, pWork, lz));
    };

    // 14 exact vertices per louver (0 curved intersections, 100% 2-manifold planar topology):
    const T0 = pt(-halfL, -halfW, 0);
    const T1 = pt(halfL, -halfW, 0);
    const T2 = pt(halfL, halfW, 0);
    const Ti2 = pt(innerHalfL, halfW, 0);
    const Ti3 = pt(-innerHalfL, halfW, 0);
    const T3 = pt(-halfL, halfW, 0);

    const U2 = pt(halfL, halfW, H);
    const U3 = pt(-halfL, halfW, H);
    const V2 = pt(innerHalfL, halfW, H - T);
    const V3 = pt(-innerHalfL, halfW, H - T);

    const Bi0 = pt(-innerHalfL, -halfW, -T);
    const Bi1 = pt(innerHalfL, -halfW, -T);
    const Bi2 = pt(innerHalfL, halfW, -T);
    const Bi3 = pt(-innerHalfL, halfW, -T);

    // Outer skin hole loop & Inner skin hole loop
    outerHoles.push(orientLoopUses(loopUses([T0, T1, T2, Ti2, Ti3, T3]), curvesByEdgeId, z3, true));
    innerHoles.push(orientLoopUses(loopUses([Bi0, Bi1, Bi2, Bi3]), curvesByEdgeId, scale(z3, -1), true));

    const pfx = `${id}_l${idx}`;
    // 1. Outer sloped roof
    addPlanarFace(`${pfx}_roof`, `${id}.louver${idx}.roof`, [T0, T1, U2, U3], roofOutNormal);
    // 2. Outer right cheek (+X)
    addPlanarFace(`${pfx}_cheek_r`, `${id}.louver${idx}.cheekR`, [T1, T2, U2], x3);
    // 3. Outer left cheek (-X)
    addPlanarFace(`${pfx}_cheek_l`, `${id}.louver${idx}.cheekL`, [T0, U3, T3], scale(x3, -1));
    // 4. Front sheared mouth arch (+Y, 8-vertex U-frame)
    addPlanarFace(`${pfx}_mouth`, `${id}.louver${idx}.mouth`, [T3, Ti3, V3, V2, Ti2, T2, U2, U3], y3);
    // 5. Inner sloped ceiling
    addPlanarFace(`${pfx}_ceil`, `${id}.louver${idx}.ceiling`, [Bi0, V3, V2, Bi1], ceilingOutNormal);
    // 6. Inner right cheek (-X inside mouth)
    addPlanarFace(`${pfx}_icheek_r`, `${id}.louver${idx}.innerCheekR`, [Bi1, V2, Ti2, Bi2], scale(x3, -1));
    // 7. Inner left cheek (+X inside mouth)
    addPlanarFace(`${pfx}_icheek_l`, `${id}.louver${idx}.innerCheekL`, [Bi0, Bi3, Ti3, V3], x3);
    // 8. Front lower sheared sill (-Y inside slot)
    addPlanarFace(`${pfx}_sill`, `${id}.louver${idx}.sill`, [Ti2, Bi2, Bi3, Ti3], scale(y3, -1));
  }

  const addedHoles = new Map<string, { edge: string; sense: 'forward' | 'reversed' }[][]>();
  addedHoles.set(outerFace.id, outerHoles);
  addedHoles.set(innerFace.id, innerHoles);

  // Verify right-handed normal sanity before surgery
  const checkN = cross(x3, y3);
  if (checkN[0] * z3[0] + checkN[1] * z3[1] + checkN[2] * z3[2] < 0.99) {
    fail('GEOMETRY', 'louver frame failed right-hand orientation check');
  }

  const brep = applyBrepSurgery({
    baseBrep: targetBrep,
    addedHoles,
    addedFaces,
    newVertices: vPool.vertices,
    newEdges,
    source: { family: 'sheet-louver', id },
  });

  return {
    brep,
    sheet: { ...targetSheet },
    louverCount: count,
    frame: pair.frame,
  };
}
