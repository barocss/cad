import type { Point } from '../types.js';
import type { XY } from '../features/extruded-profile-solid.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { rayHit, triangleBvh } from '../mesh/triangle-bvh.js';
import {
  JOINERY_OVERSHOOT,
  add,
  cross,
  dot,
  edgeByName,
  edgeIncidentFaces,
  extrudedPrism,
  faceByName,
  facePoints,
  finalizeJoineryPart,
  len,
  planarOfFace,
  pointInsideMesh,
  scale,
  snapVec,
  straightEdgeEndpoints,
  sub,
  type JoineryFail,
  type JoineryOps,
  type JoineryPart,
} from './joinery.js';

export interface TabAndSlotInput {
  readonly plateA: JoineryPart;
  readonly edge: string;
  readonly plateB: JoineryPart;
  readonly face: string;
  readonly length: number;
  readonly height: number;
  readonly count?: number;
  readonly pitch?: number;
  readonly edgeOffset: number;
  readonly clearance: number;
  readonly through: boolean;
  readonly slotDepth?: number;
  readonly at: string;
}

/** Executes parametric Tab & Slot joinery across two mating plates, returning `[updatedPlateA, updatedPlateB]`. */
export function executeTabAndSlot(
  input: TabAndSlotInput,
  ops: JoineryOps,
  fail: JoineryFail,
): readonly [JoineryPart, JoineryPart] {
  const { plateA, plateB, length, height, edgeOffset, clearance, through, slotDepth, at } = input;
  const brepA = ops.brepOf(plateA, `${at}_a`);
  const brepB = ops.brepOf(plateB, `${at}_b`);

  const edgeA = edgeByName(brepA, input.edge, fail);
  const [p0, p1] = straightEdgeEndpoints(edgeA, `edge ${input.edge}`, fail);
  const faceB = faceByName(brepB, input.face, fail);
  const planeB = planarOfFace(faceB, `face ${input.face}`, fail);

  const incident = edgeIncidentFaces(brepA, edgeA.id);
  if (incident.length !== 2) fail('GEOMETRY', `edge ${input.edge} must belong cleanly to two planar faces`);
  const g0 = planarOfFace(incident[0].face, incident[0].face.name ?? incident[0].face.id, fail);
  const g1 = planarOfFace(incident[1].face, incident[1].face.name ?? incident[1].face.id, fail);

  // Choose the end-wall face on Plate A whose outward normal opposes Plate B's mating face normal.
  const d0 = dot(g0.n, planeB.n), d1 = dot(g1.n, planeB.n);
  const wallIdx = d0 <= d1 ? 0 : 1;
  const wallFace = incident[wallIdx].face;
  const nWall = snapVec(wallIdx === 0 ? g0.n : g1.n);
  if (!(dot(nWall, planeB.n) < -1e-3)) {
    fail('GEOMETRY', `[PLATES_DO_NOT_MATE] plate A's edge wall (${wallFace.name ?? wallFace.id}) does not face plate B's mating face ${input.face}`);
  }

  const edgeVec = sub(p1, p0);
  const Le = len(edgeVec);
  const u = snapVec(edgeVec);
  const m = nWall;
  let wPerp = snapVec(cross(m, u));

  const wallPts = facePoints(brepA, wallFace.id);
  let wMin = Infinity, wMax = -Infinity;
  for (const pt of wallPts) {
    const w = dot(sub(pt, p0), wPerp);
    if (w < wMin) wMin = w;
    if (w > wMax) wMax = w;
  }
  const T_A = wMax - wMin;
  if (!(T_A > 1e-4)) fail('GEOMETRY', 'plate A edge face has zero thickness');
  // Shift origin onto the w = 0 side of the wall so local w spans [0, T_A].
  if (Math.abs(wMin) > 1e-6 && Math.abs(wMax) <= 1e-6) {
    wPerp = scale(wPerp, -1);
    wMin = -wMax;
    wMax = -wMin;
  }
  const edgeOrigin: Point = add(p0, scale(wPerp, wMin));

  // Verify material lies behind wallFace (-m) and compute a safe anchor depth inside Plate A.
  const meshA = tessellateBrep(brepA, { segmentsPerQuarter: 4 });
  const bvhA = triangleBvh(meshA.positions, meshA.indices);
  const probeMid = add(add(edgeOrigin, scale(u, 0.5 * Le)), scale(wPerp, 0.5 * T_A));
  let anchor = Math.min(Math.max(0.5, 0.25 * T_A), 2.0);
  while (anchor > 0.05 && !pointInsideMesh(meshA, bvhA, add(probeMid, scale(m, -anchor)))) {
    anchor *= 0.5;
  }
  if (!pointInsideMesh(meshA, bvhA, add(probeMid, scale(m, -Math.min(anchor, 0.05))))) {
    // Try flipping wPerp if vertex projection had an off-edge chamfer
    fail('GEOMETRY', `[PLATES_DO_NOT_MATE] cannot verify plate A interior behind edge ${input.edge}`);
  }

  // Verify alignment between edgeOrigin and Plate B's mating plane.
  const dPlane = dot(sub(edgeOrigin, planeB.o), planeB.n);
  if (dPlane > height - 1e-4 || dPlane < -height * 2) {
    fail('GEOMETRY', `[PLATES_DO_NOT_MATE] plate A edge is separated from plate B face by ${dPlane.toFixed(2)} mm (tab height ${height} mm)`);
  }

  // Distribute tabs evenly along [edgeOffset, Le - edgeOffset].
  const usable = Le - 2 * edgeOffset;
  if (usable < length - 1e-6) {
    fail('PARAMETER', `[TABS_DO_NOT_FIT] edge length ${Le.toFixed(2)} mm with edgeOffset ${edgeOffset} mm cannot fit a ${length} mm tab`);
  }

  let starts: number[];
  if (input.count !== undefined && input.pitch === undefined) {
    const count = input.count;
    if (count === 1) {
      starts = [(Le - length) / 2];
    } else {
      if (count * length > usable + 1e-6) {
        fail('PARAMETER', `[TABS_DO_NOT_FIT] ${count} tabs of length ${length} mm exceed usable span ${usable.toFixed(2)} mm`);
      }
      const actualPitch = (usable - length) / (count - 1);
      if (actualPitch <= length + 1e-6) {
        fail('PARAMETER', `[TABS_OVERLAP] spacing ${actualPitch.toFixed(2)} mm leaves no gap between ${length} mm tabs`);
      }
      starts = Array.from({ length: count }, (_, i) => edgeOffset + i * actualPitch);
    }
  } else if (input.count === undefined && input.pitch !== undefined) {
    const pitch = input.pitch;
    if (pitch <= length + 1e-6) {
      fail('PARAMETER', `[TABS_OVERLAP] pitch (${pitch} mm) must exceed tab length (${length} mm)`);
    }
    const count = 1 + Math.floor((usable - length + 1e-6) / pitch);
    if (count < 1) {
      fail('PARAMETER', `[TABS_DO_NOT_FIT] no ${length} mm tab fits inside usable span ${usable.toFixed(2)} mm`);
    }
    const span = (count - 1) * pitch + length;
    const s0 = edgeOffset + (usable - span) / 2;
    starts = Array.from({ length: count }, (_, i) => s0 + i * pitch);
  } else if (input.count !== undefined && input.pitch !== undefined) {
    const { count, pitch } = input;
    if (pitch <= length + 1e-6) {
      fail('PARAMETER', `[TABS_OVERLAP] pitch (${pitch} mm) must exceed tab length (${length} mm)`);
    }
    const span = (count - 1) * pitch + length;
    if (span > usable + 1e-6) {
      fail('PARAMETER', `[TABS_DO_NOT_FIT] ${count} tabs at ${pitch} mm pitch (${span.toFixed(2)} mm) exceed usable span ${usable.toFixed(2)} mm`);
    }
    starts = Array.from({ length: count }, (_, i) => edgeOffset + i * pitch);
  } else {
    const pitch = 2 * length;
    const count = Math.max(1, 1 + Math.floor((usable - length + 1e-6) / pitch));
    const span = (count - 1) * pitch + length;
    const s0 = edgeOffset + (usable - span) / 2;
    starts = Array.from({ length: count }, (_, i) => s0 + i * pitch);
  }

  // Frame on Plate B's face for cutting matching normal-wall slots.
  const nB = snapVec(planeB.n);
  const inB = scale(nB, -1);
  const uProj = sub(u, scale(nB, dot(u, nB)));
  const uB = snapVec(len(uProj) > 1e-6 ? uProj : cross(nB, [0, 0, 1]));
  const vB = snapVec(cross(nB, uB));

  // Phase 1: plan all tab/slot footprints and validate every guard before mutating either solid.
  const plans = starts.map((s0, i) => {
    const s1 = s0 + length;
    const tabPoly: XY[] = [
      [s0, 0],
      [s1, 0],
      [s1, T_A],
      [s0, T_A],
    ];

    // Compute slot shadow on face B across the tab portion that enters Plate B.
    const corners: Point[] = [];
    for (const ss of [s0, s1]) {
      for (const ww of [0, T_A]) {
        for (const mm of [Math.max(0, dPlane), height]) {
          corners.push(add(edgeOrigin, add(scale(u, ss), add(scale(wPerp, ww), scale(m, mm)))));
        }
      }
    }
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity, maxDepth = 0;
    for (const c of corners) {
      const rel = sub(c, planeB.o);
      const uu = dot(rel, uB), vv = dot(rel, vB), dd = dot(rel, inB);
      if (uu < uMin) uMin = uu;
      if (uu > uMax) uMax = uu;
      if (vv < vMin) vMin = vv;
      if (vv > vMax) vMax = vv;
      if (dd > maxDepth) maxDepth = dd;
    }

    const slotU0 = uMin - clearance, slotU1 = uMax + clearance;
    const slotV0 = vMin - clearance, slotV1 = vMax + clearance;
    const slotPoly: XY[] = [
      [slotU0, slotV0],
      [slotU1, slotV0],
      [slotU1, slotV1],
      [slotU0, slotV1],
    ];
    const slotCenter = add(planeB.o, add(scale(uB, 0.5 * (uMin + uMax)), scale(vB, 0.5 * (vMin + vMax))));
    return { i, s0, tabPoly, slotPoly, slotU0, slotU1, slotV0, slotV1, maxDepth, slotCenter };
  });

  // Verify clearance-expanded slot cut footprints leave a strictly positive material web between adjacent slots.
  const SLOT_WEB_TOL = 1e-6;
  const fmtMm = (v: number): number => Number((Math.abs(v) <= 1e-9 ? 0 : v).toFixed(4));
  for (let i = 0; i < plans.length - 1; i++) {
    const a = plans[i], b = plans[i + 1];
    const gapU = Math.max(b.slotU0 - a.slotU1, a.slotU0 - b.slotU1);
    const gapV = Math.max(b.slotV0 - a.slotV1, a.slotV0 - b.slotV1);
    const web = Math.max(gapU, gapV);
    if (web <= SLOT_WEB_TOL) {
      const effectivePitch = b.s0 - a.s0;
      const reportedWeb = Math.abs(web) <= SLOT_WEB_TOL ? 0 : web;
      fail(
        'PARAMETER',
        `[SLOTS_OVERLAP] clearance-expanded slots touch or overlap at pitch ${fmtMm(effectivePitch)} mm (tab length ${fmtMm(length)} mm, clearance ${fmtMm(clearance)} mm, remaining web ${fmtMm(reportedWeb)} mm): reduce tab length or clearance, or increase pitch`,
      );
    }
  }

  const meshB = tessellateBrep(brepB, { segmentsPerQuarter: 4 });
  const bvhB = triangleBvh(meshB.positions, meshB.indices);

  const slotDepths: number[] = [];
  for (const plan of plans) {
    const entryHit = rayHit(bvhB, add(plan.slotCenter, scale(nB, 0.5)), inB, 1e-4);
    if (!Number.isFinite(entryHit) || Math.abs(entryHit - 0.5) > 0.05) {
      fail('GEOMETRY', `[SLOT_OUTSIDE_FACE] tab ${plan.i + 1} does not land inside plate B face ${input.face}`);
    }
    // Probe local Plate B thickness along inB from just inside the mating face.
    const stepIn = 0.02;
    const backHit = rayHit(bvhB, add(plan.slotCenter, scale(inB, stepIn)), inB, 1e-4);
    if (!Number.isFinite(backHit)) {
      fail('GEOMETRY', `[SLOT_OUTSIDE_FACE] cannot measure plate B thickness beneath slot ${plan.i + 1}`);
    }
    const T_B = stepIn + backHit;

    if (!through) {
      if (slotDepth! >= T_B - 1e-4) {
        fail('PARAMETER', `[SLOT_TOO_DEEP] blind slotDepth (${slotDepth} mm) must be strictly less than plate B thickness (${T_B.toFixed(2)} mm)`);
      }
      if (plan.maxDepth > slotDepth! + 1e-5) {
        fail('PARAMETER', `[TAB_EXCEEDS_SLOT] tab protrusion (${plan.maxDepth.toFixed(2)} mm) exceeds blind slotDepth (${slotDepth} mm)`);
      }
    }
    slotDepths.push(through ? T_B + JOINERY_OVERSHOOT : slotDepth!);
  }

  // Phase 2: apply tab unions and slot differences only after every slot footprint and depth check succeeds.
  let curA = plateA.solid;
  let curB = plateB.solid;
  const z0 = -JOINERY_OVERSHOOT;

  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    const tabTool = extrudedPrism(plan.tabPoly, -anchor, height, edgeOrigin, u, wPerp, m, `${at}_tab${i}`, ops);
    curA = ops.boolean(curA, tabTool, 'union', `${at}_u${i}`);

    const slotTool = extrudedPrism(plan.slotPoly, z0, slotDepths[i], planeB.o, uB, vB, inB, `${at}_slot${i}`, ops);
    curB = ops.boolean(curB, slotTool, 'difference', `${at}_d${i}`);
  }

  return [
    finalizeJoineryPart(curA, plateA, `${at}/0`, ops, fail),
    finalizeJoineryPart(curB, plateB, `${at}/1`, ops, fail),
  ];
}
