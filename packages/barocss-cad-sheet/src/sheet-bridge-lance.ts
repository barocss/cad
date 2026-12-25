// Sheet Metal Stamped Bridge Lance (#2760):
// Punches a cable-tie / wire-harness U-bridge loop out of any planar sheet-metal skin face
// via exact analytical B-rep topological surgery, producing a strict watertight 2-manifold
// solid (`checkBrep({ strict: true })`) with constant wall thickness and a real see-through tunnel.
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

export type BridgeLanceFail = (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY' | 'REFERENCE' | 'CAPABILITY', msg: string) => never;

export interface SheetBridgeLanceInput {
  readonly id: string;
  readonly targetBrep: Brep;
  readonly targetSheet: SheetReport;
  readonly faceName: string;
  readonly center: XY;
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly legAngleDeg: number;
  readonly count: number;
  readonly spacing: number;
  readonly angleDeg: number;
  readonly direction: 'up' | 'down';
  readonly fail: BridgeLanceFail;
}

export interface SheetBridgeLanceResult {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly bridgeCount: number;
}

export function buildSheetBridgeLance(input: SheetBridgeLanceInput): SheetBridgeLanceResult {
  const {
    id, targetBrep, targetSheet, faceName, center,
    length: L, width: W, height: H, legAngleDeg, count, spacing, angleDeg, direction, fail,
  } = input;

  const T = targetSheet.thickness;
  if (!Number.isFinite(T) || !(T > 0)) fail('PARAMETER', 'sheet thickness must be finite and positive');
  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'bridge lance center must be finite [u, v] coordinates');
  }
  if (direction !== 'up' && direction !== 'down') {
    fail('PARAMETER', `bridge lance direction must be up or down (got "${String(direction)}")`);
  }
  if (!Number.isFinite(L) || !(L > 0)) fail('PARAMETER', 'bridge lance length must be finite and positive');
  if (!Number.isFinite(W) || !(W >= 1.5)) fail('PARAMETER', 'bridge lance width must be a finite number at least 1.5 mm');
  if (!Number.isFinite(H) || !(H > T + 0.2)) {
    fail('PARAMETER', `bridge lance height (${H} mm) must be finite and exceed sheet thickness + 0.2 mm (minimum ${(T + 0.2).toFixed(1)} mm) for a through tunnel`);
  }
  if (!Number.isFinite(legAngleDeg) || !(legAngleDeg >= 30 && legAngleDeg <= 85)) {
    fail('PARAMETER', 'bridge lance leg angle must be between 30° and 85°');
  }
  const theta = (legAngleDeg * Math.PI) / 180;
  const legRun = H / Math.tan(theta);
  const k = T * Math.tan(theta / 2);
  const topLen = L - 2 * legRun;
  if (!(topLen >= Math.max(1.5, 2 * k + 0.6))) {
    fail('PARAMETER', `bridge lance length (${L} mm) is too short for height ${H} mm at ${legAngleDeg}° leg angle`);
  }
  if (!Number.isInteger(count) || count < 1 || count > 12) {
    fail('PARAMETER', 'bridge lance count must be an integer between 1 and 12');
  }
  const slit = Math.max(0.25, Math.min(0.8, T * 0.25));
  const totalWidth = W + 2 * slit;
  if (count > 1 && (!Number.isFinite(spacing) || !(spacing >= totalWidth + 0.8))) {
    fail('PARAMETER', `bridge lance spacing (${spacing} mm) must be finite and at least ${(totalWidth + 0.8).toFixed(1)} mm so cutouts do not overlap`);
  }
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'bridge lance angle must be finite');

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
  const centerWork = to2D(workFrame, centerWorld);

  const angleRad = (angleDeg * Math.PI) / 180;
  const cA = Math.cos(angleRad), sA = Math.sin(angleRad);
  const lx: XY = [cA, sA];
  const ly: XY = [-sA, cA];
  const x3 = unit(add(scale(workFrame.xAxis, lx[0]), scale(workFrame.yAxis, lx[1])));
  const y3 = unit(add(scale(workFrame.xAxis, ly[0]), scale(workFrame.yAxis, ly[1])));
  const z3 = workFrame.normal;

  const halfL = L / 2;
  const topHalfL = halfL - legRun;
  const halfW = W / 2;
  const cutHalfW = halfW + slit;

  // Validate every bridge footprint lies cleanly inside the selected sheet skin face.
  const outerSamples: XY[] = [];
  for (let idx = 0; idx < count; idx++) {
    const shiftY = count > 1 ? (idx - (count - 1) / 2) * spacing : 0;
    const c2: XY = [centerWork[0] + ly[0] * shiftY, centerWork[1] + ly[1] * shiftY];
    const ptsLocal: XY[] = [
      [-halfL, -cutHalfW], [halfL, -cutHalfW], [halfL, cutHalfW], [-halfL, cutHalfW],
      [0, -cutHalfW], [0, cutHalfW], [-halfL, 0], [halfL, 0], [0, 0],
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
    featureLabel: 'bridge lance',
    outOfFaceMessage: 'bridge lance footprint extends outside the selected sheet face or too close to a bend/edge',
    fail,
  });

  const vPool = new VertexPool(`${id}_blv`, 1e-6);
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
    const eid = `${id}_ble${edgeCounter++}`;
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

  const leftRampOut = unit(add(scale(x3, -H), scale(z3, legRun)));
  const rightRampOut = unit(add(scale(x3, H), scale(z3, legRun)));
  const leftKerfOut = unit(add(scale(x3, T), scale(z3, k)));
  const rightKerfOut = unit(add(scale(x3, -T), scale(z3, k)));

  for (let idx = 0; idx < count; idx++) {
    const shiftY = count > 1 ? (idx - (count - 1) / 2) * spacing : 0;
    const c2: XY = [centerWork[0] + ly[0] * shiftY, centerWork[1] + ly[1] * shiftY];
    const pt = (lu: number, lv: number, lz: number): string => {
      const pWork: XY = [c2[0] + lx[0] * lu + ly[0] * lv, c2[1] + lx[1] * lu + ly[1] * lv];
      return vPool.getOrAdd(to3D(workFrame, pWork, lz));
    };

    // 8 outer-skin opening vertices (z = 0)
    const A0 = pt(-halfL, -halfW, 0);
    const A1 = pt(-halfL, -cutHalfW, 0);
    const B1 = pt(halfL, -cutHalfW, 0);
    const B0 = pt(halfL, -halfW, 0);
    const B3 = pt(halfL, halfW, 0);
    const B2 = pt(halfL, cutHalfW, 0);
    const A2 = pt(-halfL, cutHalfW, 0);
    const A3 = pt(-halfL, halfW, 0);

    // 8 inner-skin opening vertices (z = -T)
    const C0 = pt(-halfL + k, -halfW, -T);
    const C1 = pt(-halfL + k, -cutHalfW, -T);
    const D1 = pt(halfL - k, -cutHalfW, -T);
    const D0 = pt(halfL - k, -halfW, -T);
    const D3 = pt(halfL - k, halfW, -T);
    const D2 = pt(halfL - k, cutHalfW, -T);
    const C2 = pt(-halfL + k, cutHalfW, -T);
    const C3 = pt(-halfL + k, halfW, -T);

    // 4 outer bridge deck corners (z = H)
    const U0 = pt(-topHalfL, -halfW, H);
    const U1 = pt(topHalfL, -halfW, H);
    const U2 = pt(topHalfL, halfW, H);
    const U3 = pt(-topHalfL, halfW, H);

    // 4 inner bridge ceiling corners (z = H - T)
    const V0 = pt(-topHalfL + k, -halfW, H - T);
    const V1 = pt(topHalfL - k, -halfW, H - T);
    const V2 = pt(topHalfL - k, halfW, H - T);
    const V3 = pt(-topHalfL + k, halfW, H - T);

    outerHoles.push(orientLoopUses(loopUses([A0, A1, B1, B0, B3, B2, A2, A3]), curvesByEdgeId, z3, true));
    innerHoles.push(orientLoopUses(loopUses([C0, C1, D1, D0, D3, D2, C2, C3]), curvesByEdgeId, scale(z3, -1), true));

    const pfx = `${id}_b${idx}`;
    // 1-3: Outer bridge skin (left ramp, top deck, right ramp)
    addPlanarFace(`${pfx}_ramp_l`, `${id}.bridge${idx}.rampL`, [A3, A0, U0, U3], leftRampOut);
    addPlanarFace(`${pfx}_deck`, `${id}.bridge${idx}.deck`, [U3, U0, U1, U2], z3);
    addPlanarFace(`${pfx}_ramp_r`, `${id}.bridge${idx}.rampR`, [U2, U1, B0, B3], rightRampOut);
    // 4-6: Inner bridge underside (left inner ramp, inner ceiling, right inner ramp)
    addPlanarFace(`${pfx}_iramp_l`, `${id}.bridge${idx}.innerRampL`, [C0, C3, V3, V0], scale(leftRampOut, -1));
    addPlanarFace(`${pfx}_ceil`, `${id}.bridge${idx}.ceiling`, [V0, V3, V2, V1], scale(z3, -1));
    addPlanarFace(`${pfx}_iramp_r`, `${id}.bridge${idx}.innerRampR`, [V1, V2, D3, D0], scale(rightRampOut, -1));
    // 7-8: Sheared strap side faces (-Y front arch, +Y back arch)
    addPlanarFace(`${pfx}_side_f`, `${id}.bridge${idx}.sideF`, [A0, U0, U1, B0, D0, V1, V0, C0], scale(y3, -1));
    addPlanarFace(`${pfx}_side_b`, `${id}.bridge${idx}.sideB`, [B3, U2, U3, A3, C3, V3, V2, D3], y3);
    // 9-10: Outer cutout walls (facing inward into the tunnel)
    addPlanarFace(`${pfx}_wall_f`, `${id}.bridge${idx}.cutWallF`, [A1, B1, D1, C1], y3);
    addPlanarFace(`${pfx}_wall_b`, `${id}.bridge${idx}.cutWallB`, [B2, A2, C2, D2], scale(y3, -1));
    // 11-14: Four kerf end-step walls
    addPlanarFace(`${pfx}_kerf_lf`, `${id}.bridge${idx}.kerfLF`, [A0, A1, C1, C0], leftKerfOut);
    addPlanarFace(`${pfx}_kerf_lb`, `${id}.bridge${idx}.kerfLB`, [A2, A3, C3, C2], leftKerfOut);
    addPlanarFace(`${pfx}_kerf_rf`, `${id}.bridge${idx}.kerfRF`, [B1, B0, D0, D1], rightKerfOut);
    addPlanarFace(`${pfx}_kerf_rb`, `${id}.bridge${idx}.kerfRB`, [B3, B2, D2, D3], rightKerfOut);
  }

  const addedHoles = new Map<string, { edge: string; sense: 'forward' | 'reversed' }[][]>();
  addedHoles.set(outerFace.id, outerHoles);
  addedHoles.set(innerFace.id, innerHoles);

  const checkN = cross(x3, y3);
  if (checkN[0] * z3[0] + checkN[1] * z3[1] + checkN[2] * z3[2] < 0.99) {
    fail('GEOMETRY', 'bridge lance frame failed right-hand orientation check');
  }

  const brep = applyBrepSurgery({
    baseBrep: targetBrep,
    addedHoles,
    addedFaces,
    newVertices: vPool.vertices,
    newEdges,
    source: { family: 'sheet-bridge-lance', id },
  });

  return {
    brep,
    sheet: { ...targetSheet },
    bridgeCount: count,
  };
}
