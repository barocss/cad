// Sheet Metal Extruded Hole / Burring Collar (#2795):
// Punches a pre-pierced hole and draws a flanged cylindrical burring collar (for M3-M10 tapped
// holes, shaft bushings, or wire pass-throughs) on any planar sheet-metal skin face via exact
// analytical B-rep topological surgery (`applyBrepSurgery`), producing a strict watertight
// 2-manifold solid (`checkBrep({ strict: true })`).
import { lineCurve as coreLineCurve, type Brep } from '@barocss/cad/plugin';
import type { AnalyticSurfaceDescriptor } from '@barocss/cad/plugin';
import type { XY } from '@barocss/cad/plugin';
import { add, scale, unit } from '@barocss/cad/plugin';
import type { Curve, Point, Surface } from '@barocss/cad/plugin';
import type { SheetReport } from './sheet-metal.js';
import {
  applyBrepSurgery,
  arcCurve3D,
  orientLoopUses,
  planeSurfaceForPoints,
  resolveSheetSkinPair,
  revolveSectionPatch,
  sampleFace2DContains,
  to2D,
  to3D,
  VertexPool,
  type Frame3D,
} from './sheet-path-utils.js';

export type ExtrudedHoleFail = (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY' | 'REFERENCE' | 'CAPABILITY', msg: string) => never;

export interface SheetExtrudedHoleInput {
  readonly id: string;
  readonly targetBrep: Brep;
  readonly targetSheet: SheetReport;
  readonly faceName: string;
  readonly center: XY;
  /** Finished collar bore inner diameter in mm. */
  readonly innerDiameter: number;
  /** Collar protrusion height measured above the outer sheet skin in mm. */
  readonly height: number;
  /** Drawn collar wall thickness in mm (defaults to 0.75 * sheet thickness for realistic thinning). */
  readonly wallThickness?: number;
  /** Optional root transition bevel / flare size in mm (0 = sharp 90° collar root). */
  readonly flare?: number;
  /** Linear array collar count (1..12). */
  readonly count: number;
  /** Center-to-center pitch along array axis in mm when count > 1. */
  readonly spacing: number;
  /** In-plane array direction angle in degrees. */
  readonly angleDeg: number;
  /** Extrude direction relative to the picked face normal. */
  readonly direction: 'up' | 'down';
  readonly fail: ExtrudedHoleFail;
}

export interface SheetExtrudedHoleResult {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly collarCount: number;
  readonly outerDiameter: number;
  readonly pilotHoleDiameter: number;
}

const INV_SQRT2 = Math.SQRT1_2;

export function buildSheetExtrudedHole(input: SheetExtrudedHoleInput): SheetExtrudedHoleResult {
  const {
    id, targetBrep, targetSheet, faceName, center,
    innerDiameter, height: H, count, spacing, angleDeg, direction, fail,
  } = input;

  const T = targetSheet.thickness;
  if (!Number.isFinite(T) || !(T > 0)) fail('PARAMETER', 'sheet thickness must be finite and positive');
  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'extruded hole center must be finite [u, v] coordinates');
  }
  if (direction !== 'up' && direction !== 'down') {
    fail('PARAMETER', `extruded hole direction must be up or down (got "${String(direction)}")`);
  }
  if (!Number.isFinite(innerDiameter) || !(innerDiameter >= 1.2 && innerDiameter <= 500)) {
    fail('PARAMETER', 'extruded hole inner diameter must be between 1.2 and 500 mm');
  }
  if (!Number.isFinite(H) || !(H >= 0.5 && H <= Math.max(40, T * 12))) {
    fail('PARAMETER', `extruded hole collar height (${H} mm) must be between 0.5 and ${Math.max(40, T * 12).toFixed(1)} mm`);
  }
  const wallT = input.wallThickness ?? Math.max(0.35, Number((T * 0.75).toFixed(4)));
  const minWallT = Math.max(0.25, T * 0.35);
  if (!Number.isFinite(wallT) || !(wallT >= minWallT && wallT <= T + 1e-6)) {
    fail('PARAMETER', `extruded hole wall thickness (${wallT} mm) must be between ${minWallT.toFixed(2)} and ${T.toFixed(2)} mm`);
  }
  const flare = input.flare ?? Number((T * 0.45).toFixed(4));
  const maxFlare = Math.min(T * 1.5, H * 0.65);
  if (!Number.isFinite(flare) || !(flare >= 0 && flare <= maxFlare + 1e-6)) {
    fail('PARAMETER', `extruded hole root flare (${flare} mm) must be between 0 and ${maxFlare.toFixed(2)} mm`);
  }
  if (!Number.isInteger(count) || count < 1 || count > 12) {
    fail('PARAMETER', 'extruded hole count must be an integer between 1 and 12');
  }
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'extruded hole angle must be finite');

  const rIn = innerDiameter / 2;
  const rOut = rIn + wallT;
  const useFlare = flare > 0.05;
  const cOut = useFlare ? flare : 0;
  const cIn = useFlare ? Math.min(flare, T * 0.85) : 0;
  const rOutBase = rOut + cOut;
  const rInBase = rIn + cIn;
  const outerDiameter = Number((rOut * 2).toFixed(4));

  if (count > 1 && (!Number.isFinite(spacing) || !(spacing >= rOutBase * 2 + 0.8))) {
    fail('PARAMETER', `extruded hole spacing (${spacing} mm) must be finite and at least ${(rOutBase * 2 + 0.8).toFixed(1)} mm so collars do not overlap`);
  }

  // Industrial constant-volume pre-pierced pilot hole diameter estimate for sheet burring.
  const annularVol = Math.PI * (rOut * rOut - rIn * rIn) * (H + T);
  const blankR2 = Math.max(0.09, rOut * rOut - annularVol / (Math.PI * T));
  const pilotHoleDiameter = Number(
    Math.min(innerDiameter * 0.94, Math.max(innerDiameter * 0.25, 2 * Math.sqrt(blankR2))).toFixed(3),
  );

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

  const baseCenterWorld = to3D(pair.frame, center, up ? 0 : -T);
  const angleRad = (angleDeg * Math.PI) / 180;
  const cA = Math.cos(angleRad), sA = Math.sin(angleRad);
  const x3 = unit(add(scale(workFrame.xAxis, cA), scale(workFrame.yAxis, sA)));
  const y3 = unit(add(scale(workFrame.xAxis, -sA), scale(workFrame.yAxis, cA)));
  const z3 = workFrame.normal;

  // Compute centers of all `count` collars centered symmetrically around `center`.
  const collarCenters: Point[] = [];
  for (let k = 0; k < count; k++) {
    const offsetAlongX = count > 1 ? (k - (count - 1) / 2) * spacing : 0;
    collarCenters.push(add(baseCenterWorld, scale(x3, offsetAlongX)));
  }

  // Validate every collar outer footprint sits strictly inside the selected sheet face.
  const footprintSamples: XY[] = [];
  for (const ctr of collarCenters) {
    footprintSamples.push(to2D(pair.frame, ctr));
    const localF: Frame3D = { origin: ctr, xAxis: x3, yAxis: y3, normal: z3 };
    for (let i = 0; i < 16; i++) {
      const phi = (2 * Math.PI * i) / 16;
      const pt3 = to3D(localF, [rOutBase * Math.cos(phi), rOutBase * Math.sin(phi)], 0);
      footprintSamples.push(to2D(pair.frame, pt3));
    }
  }
  const margin = Math.max(0.25, T * 0.25);
  if (!sampleFace2DContains(targetBrep, pair.face, pair.frame, footprintSamples, margin)) {
    fail('GEOMETRY', 'extruded hole footprint extends outside the selected sheet face or too close to a bend/edge');
  }

  const vPool = new VertexPool(`${id}_ehv`, 1e-6);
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
    const eid = `${id}_ehe${edgeCounter++}`;
    const curve = coreLineCurve(eid, p0, p1);
    newEdges.push({ id: eid, curve, vertices: [v0, v1], tolerance: 1e-6 });
    curvesByEdgeId.set(eid, curve);
    edgeByPair.set(keyFwd, { id: eid, v0, v1 });
    return { edge: eid, sense: 'forward' };
  };

  const addedFaces: {
    readonly id: string;
    readonly name?: string;
    readonly surface: Surface;
    readonly analytic?: AnalyticSurfaceDescriptor;
    readonly sense: 'forward' | 'reversed';
    readonly loops: readonly { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] }[];
  }[] = [];

  const outerHoles: (readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[])[] = [];
  const innerHoles: (readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[])[] = [];

  for (let k = 0; k < count; k++) {
    const ctrWorld = collarCenters[k];
    const localFrame: Frame3D = { origin: ctrWorld, xAxis: x3, yAxis: y3, normal: z3 };
    const tag = count > 1 ? `${id}_c${k}` : id;

    const addArcRing = (radius: number, z: number) => {
      const pPos = to3D(localFrame, [radius, 0], z);
      const pNeg = to3D(localFrame, [-radius, 0], z);
      const vPos = vPool.getOrAdd(pPos);
      const vNeg = vPool.getOrAdd(pNeg);
      const ctr = to3D(localFrame, [0, 0], z);
      const eTop = `${id}_ehe${edgeCounter++}`;
      const cTop = arcCurve3D(eTop, ctr, x3, y3, radius, Math.PI);
      newEdges.push({ id: eTop, curve: cTop, vertices: [vPos, vNeg], tolerance: 1e-6 });
      curvesByEdgeId.set(eTop, cTop);

      const eBot = `${id}_ehe${edgeCounter++}`;
      const cBot = arcCurve3D(eBot, ctr, scale(x3, -1), scale(y3, -1), radius, Math.PI);
      newEdges.push({ id: eBot, curve: cBot, vertices: [vNeg, vPos], tolerance: 1e-6 });
      curvesByEdgeId.set(eBot, cBot);
      return { vPos, vNeg, eTop, eBot };
    };

    const addRevolvedPair = (
      namePrefix: string,
      r0: number,
      z0: number,
      r1: number,
      z1: number,
      ring0: { vPos: string; vNeg: string; eTop: string; eBot: string },
      ring1: { vPos: string; vNeg: string; eTop: string; eBot: string },
      outwardRZ: XY,
      outwardSign: 1 | -1,
    ) => {
      const seamPos = getLineEdge(ring0.vPos, ring1.vPos);
      const seamNeg = getLineEdge(ring0.vNeg, ring1.vNeg);
      const revPos = { edge: seamPos.edge, sense: (seamPos.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' };
      const revNeg = { edge: seamNeg.edge, sense: (seamNeg.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' };

      const halves = [
        { suffix: '0', phi0: 0, phi1: Math.PI, e0: ring0.eTop, e1: ring1.eTop, sStart: seamPos, sEnd: seamNeg, rStart: revPos, rEnd: revNeg },
        { suffix: '1', phi0: Math.PI, phi1: 2 * Math.PI, e0: ring0.eBot, e1: ring1.eBot, sStart: seamNeg, sEnd: seamPos, rStart: revNeg, rEnd: revPos },
      ] as const;

      for (const h of halves) {
        const fid = `${id}_ehf${faceCounter++}`;
        const meridian = coreLineCurve(`${fid}_m`, [r0, z0, 0], [r1, z1, 0]);
        const patch = revolveSectionPatch(
          `${fid}_s`,
          ctrWorld,
          z3,
          x3,
          y3,
          h.phi0,
          h.phi1,
          meridian,
          'line',
          undefined,
          outwardRZ,
        );
        const uses = outwardSign === 1
          ? [
              { edge: h.e0, sense: 'forward' as const },
              h.sEnd,
              { edge: h.e1, sense: 'reversed' as const },
              h.rStart,
            ]
          : [
              { edge: h.e0, sense: 'reversed' as const },
              h.sStart,
              { edge: h.e1, sense: 'forward' as const },
              h.rEnd,
            ];
        addedFaces.push({
          id: fid,
          name: `${namePrefix}${h.suffix}`,
          surface: patch.surface,
          analytic: patch.analytic,
          sense: patch.sense,
          loops: [{ kind: 'outer', uses }],
        });
      }
    };

    const ob = addArcRing(rOutBase, 0);
    const ot = addArcRing(rOut, H);
    const it = addArcRing(rIn, H);
    const ib = addArcRing(rInBase, -T);

    if (useFlare) {
      const om = addArcRing(rOut, cOut);
      const im = addArcRing(rIn, -T + cIn);
      // Outer bevel flare cone + outer cylindrical collar
      addRevolvedPair(`${tag}.outer_flare`, rOutBase, 0, rOut, cOut, ob, om, [INV_SQRT2, INV_SQRT2], 1);
      addRevolvedPair(`${tag}.outer_collar`, rOut, cOut, rOut, H, om, ot, [1, 0], 1);
      // Inner entry funnel cone + inner cylindrical bore
      addRevolvedPair(`${tag}.inner_funnel`, rInBase, -T, rIn, -T + cIn, ib, im, [-INV_SQRT2, -INV_SQRT2], -1);
      addRevolvedPair(`${tag}.inner_bore`, rIn, -T + cIn, rIn, H, im, it, [-1, 0], -1);
    } else {
      addRevolvedPair(`${tag}.outer_collar`, rOut, 0, rOut, H, ob, ot, [1, 0], 1);
      addRevolvedPair(`${tag}.inner_bore`, rIn, -T, rIn, H, ib, it, [-1, 0], -1);
    }

    // Flat annular top rim at z = H (+z3 normal)
    const rimOuter = orientLoopUses(
      [{ edge: ot.eTop, sense: 'forward' }, { edge: ot.eBot, sense: 'forward' }],
      curvesByEdgeId,
      z3,
      false,
    );
    const rimInner = orientLoopUses(
      [{ edge: it.eTop, sense: 'forward' }, { edge: it.eBot, sense: 'forward' }],
      curvesByEdgeId,
      z3,
      true,
    );
    const rimPts: Point[] = [];
    for (const u of rimOuter) {
      const c = curvesByEdgeId.get(u.edge)!;
      for (const p of c.controlPoints) rimPts.push(p);
    }
    const rimId = `${id}_ehf${faceCounter++}`;
    const rimPlane = planeSurfaceForPoints(`${rimId}_s`, rimPts, z3);
    addedFaces.push({
      id: rimId,
      name: `${tag}.collar_rim`,
      surface: rimPlane.surface,
      analytic: rimPlane.analytic,
      sense: rimPlane.sense,
      loops: [
        { kind: 'outer', uses: rimOuter },
        { kind: 'inner', uses: rimInner },
      ],
    });

    outerHoles.push(
      orientLoopUses(
        [{ edge: ob.eTop, sense: 'forward' }, { edge: ob.eBot, sense: 'forward' }],
        curvesByEdgeId,
        z3,
        true,
      ),
    );
    innerHoles.push(
      orientLoopUses(
        [{ edge: ib.eTop, sense: 'forward' }, { edge: ib.eBot, sense: 'forward' }],
        curvesByEdgeId,
        scale(z3, -1),
        true,
      ),
    );
  }

  const addedHoles = new Map<string, (readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[])[]>();
  addedHoles.set(outerFace.id, outerHoles);
  addedHoles.set(innerFace.id, innerHoles);

  const brep = applyBrepSurgery({
    baseBrep: targetBrep,
    addedHoles,
    addedFaces,
    newVertices: vPool.vertices,
    newEdges,
    source: { family: 'sheet-extruded-hole', id },
  });

  return {
    brep,
    sheet: targetSheet,
    collarCount: count,
    outerDiameter,
    pilotHoleDiameter,
  };
}
