/**
 * General Draft Engine (#3491) — Parting-line perimeter vertices, edges, and split/step wall faces.
 */
import { BrepError, lineCurve, type BrepFaceInput } from '../../brep/brep-core.js';
import { planeDescriptorFromBilinear } from '../../brep/analytic-descriptor.js';
import { validateCurve } from '../../core/math.js';
import { addScaled, dist, dot2, neg, scale } from '../../core/vec3.js';
import type { Curve, Point } from '../../types.js';
import type {
  ExtractedWallLoopItem,
  PartingGridLayout,
  Sampled3DPartingCurve,
  UnselectedStepWallPlan,
  XY,
} from './types.js';
import { evalPartingSFromSamples, liftTo3D, surfaceSenseForOutward } from './common.js';
import { dist2XY } from './loop-2d.js';
import { makePlanarWallSurface, makePolylineCurve, makeRuledSurface } from './parting-curve.js';

export interface PartingWallMeshBuild {
  readonly vertices: { id: string; point: Point; tolerance?: number }[];
  readonly edges: { id: string; name?: string; curve: Curve; vertices: [string, string]; tolerance?: number }[];
  readonly faces: BrepFaceInput[];
  readonly curveOf: Map<string, Curve>;
  readonly partingEdgeNames: string[];
  readonly splitFaceNames: string[];
  readonly stepFaceNames: string[];
}

export function buildPartingVerticesEdgesAndWalls(
  opId: string,
  items: readonly ExtractedWallLoopItem[],
  layout: PartingGridLayout,
  heightField: Sampled3DPartingCurve,
  o3: Point,
  e1: Point,
  e2: Point,
  d: Point,
  sMin: number,
  sMax: number,
  stepOffset: number,
  hasStep: boolean,
): PartingWallMeshBuild {
  const nSeg = items.length;
  const H = sMax - sMin;
  const { partSBySeg, stepCorners2D, botPts3, partLoPts3, partHiPts3, topPts3, tol } = layout;

  const vertices: { id: string; point: Point; tolerance?: number }[] = [];
  const edges: { id: string; name?: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  const faces: BrepFaceInput[] = [];
  const curveOf = new Map<string, Curve>();

  const hasStepCorner: boolean[] = Array.from(
    { length: nSeg },
    (_, k) => hasStep && dist(partLoPts3[k][0], partHiPts3[k][0]) > tol * 2,
  );
  const upperCornerVid = (k: number): string => (hasStepCorner[k] ? `${opId}_phv${k}` : `${opId}_plv${k}`);
  const upperCornerPt = (k: number): Point => (hasStepCorner[k] ? partHiPts3[k][0] : partLoPts3[k][0]);

  for (let k = 0; k < nSeg; k++) {
    vertices.push({ id: `${opId}_bv${k}`, point: botPts3[k][0], tolerance: 1e-6 });
    vertices.push({ id: `${opId}_plv${k}`, point: partLoPts3[k][0], tolerance: 1e-6 });
    if (hasStepCorner[k]) {
      vertices.push({ id: `${opId}_phv${k}`, point: partHiPts3[k][0], tolerance: 1e-6 });
    }
    vertices.push({ id: `${opId}_tv${k}`, point: topPts3[k][0], tolerance: 1e-6 });
  }

  const unselectedStepPlans = new Map<number, UnselectedStepWallPlan>();
  const partingEdgeNames: string[] = [];
  const splitFaceNames: string[] = [];
  const stepFaceNames: string[] = [];

  for (let k = 0; k < nSeg; k++) {
    const kn = (k + 1) % nSeg;
    const it = items[k];
    const cBot = makePolylineCurve(`${opId}_bc${k}`, botPts3[k]);
    const cTop = makePolylineCurve(`${opId}_tc${k}`, topPts3[k]);
    const cSeamLo = lineCurve(`${opId}_slo${k}`, botPts3[k][0], partLoPts3[k][0]);
    const cSeamHi = lineCurve(`${opId}_shi${k}`, upperCornerPt(k), topPts3[k][0]);

    validateCurve(cBot);
    curveOf.set(`${opId}_be${k}`, cBot);
    edges.push({ id: `${opId}_be${k}`, vertices: [`${opId}_bv${k}`, `${opId}_bv${kn}`], curve: cBot, tolerance: 1e-6 });

    validateCurve(cTop);
    curveOf.set(`${opId}_te${k}`, cTop);
    edges.push({ id: `${opId}_te${k}`, vertices: [`${opId}_tv${k}`, `${opId}_tv${kn}`], curve: cTop, tolerance: 1e-6 });

    validateCurve(cSeamLo);
    curveOf.set(`${opId}_selo${k}`, cSeamLo);
    edges.push({ id: `${opId}_selo${k}`, vertices: [`${opId}_bv${k}`, `${opId}_plv${k}`], curve: cSeamLo, tolerance: 1e-6 });

    validateCurve(cSeamHi);
    curveOf.set(`${opId}_sehi${k}`, cSeamHi);
    edges.push({ id: `${opId}_sehi${k}`, vertices: [upperCornerVid(k), `${opId}_tv${k}`], curve: cSeamHi, tolerance: 1e-6 });

    if (hasStepCorner[k]) {
      const cStepSeam = lineCurve(`${opId}_sstep${k}`, partLoPts3[k][0], partHiPts3[k][0]);
      validateCurve(cStepSeam);
      curveOf.set(`${opId}_sest${k}`, cStepSeam);
      edges.push({ id: `${opId}_sest${k}`, vertices: [`${opId}_plv${k}`, `${opId}_phv${k}`], curve: cStepSeam, tolerance: 1e-6 });
    }

    const peName = `parting_${it.faceName}`;

    if (!hasStep) {
      const cPartLo = makePolylineCurve(`${opId}_plc${k}`, partLoPts3[k]);
      validateCurve(cPartLo);
      curveOf.set(`${opId}_ple${k}`, cPartLo);
      edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [`${opId}_plv${k}`, `${opId}_plv${kn}`], curve: cPartLo, tolerance: 1e-6 });
      partingEdgeNames.push(peName);
    } else if (it.selected) {
      if (!hasStepCorner[k] || !hasStepCorner[kn]) {
        throw new BrepError(
          'GEOMETRY',
          `Step draft produced a degenerate zero-length step corner on selected wall '${it.faceName}'.`,
        );
      }
      const cPartLo = makePolylineCurve(`${opId}_plc${k}`, partLoPts3[k]);
      const cPartHi = makePolylineCurve(`${opId}_phc${k}`, partHiPts3[k]);
      validateCurve(cPartLo);
      curveOf.set(`${opId}_ple${k}`, cPartLo);
      edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [`${opId}_plv${k}`, `${opId}_plv${kn}`], curve: cPartLo, tolerance: 1e-6 });
      partingEdgeNames.push(peName);

      validateCurve(cPartHi);
      curveOf.set(`${opId}_phe${k}`, cPartHi);
      edges.push({ id: `${opId}_phe${k}`, vertices: [`${opId}_phv${k}`, `${opId}_phv${kn}`], curve: cPartHi, tolerance: 1e-6 });
    } else {
      // Unselected wall in step mode: NEVER emit a zero-area step face or zero-length step seam.
      const stepAtStart = hasStepCorner[k];
      const stepAtEnd = hasStepCorner[kn];
      if (!stepAtStart && !stepAtEnd) {
        const cPartLo = makePolylineCurve(`${opId}_plc${k}`, partLoPts3[k]);
        validateCurve(cPartLo);
        curveOf.set(`${opId}_ple${k}`, cPartLo);
        edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [`${opId}_plv${k}`, `${opId}_plv${kn}`], curve: cPartLo, tolerance: 1e-6 });
        partingEdgeNames.push(peName);
      } else {
        if (!it.isStraight) {
          throw new BrepError(
            'GEOMETRY',
            `Step draft partial selection adjacent to unselected curved wall '${it.faceName}' requires selecting the adjacent curved wall or enabling tangent propagation.`,
          );
        }
        const p0 = it.points2D[0];
        const p1 = it.points2D[it.points2D.length - 1];
        const L0 = dist2XY(p0, p1);
        const t2: XY = [(p1[0] - p0[0]) / L0, (p1[1] - p0[1]) / L0];
        const n2: XY = it.normals2D[0];
        const dStart = stepAtStart ? dot2([stepCorners2D[k][0] - p0[0], stepCorners2D[k][1] - p0[1]], n2) : 0;
        const dEnd = stepAtEnd ? dot2([stepCorners2D[kn][0] - p0[0], stepCorners2D[kn][1] - p0[1]], n2) : 0;
        if (Math.abs(dStart) > tol * 10 || Math.abs(dEnd) > tol * 10) {
          throw new BrepError(
            'GEOMETRY',
            `Step draft transition at unselected wall '${it.faceName}' is non-coplanar (enable tangentPropagation or select adjacent tangent walls together).`,
          );
        }
        const b0 = stepAtStart ? dot2([stepCorners2D[k][0] - p0[0], stepCorners2D[k][1] - p0[1]], t2) : 0;
        const b1 = stepAtEnd ? dot2([stepCorners2D[kn][0] - p0[0], stepCorners2D[kn][1] - p0[1]], t2) : L0;
        const mid0 = Math.max(0, b0);
        const mid1 = Math.min(L0, b1);
        if (!(mid1 - mid0 > tol * 10)) {
          throw new BrepError(
            'GEOMETRY',
            `Step draft offset collapsed unselected wall '${it.faceName}' at parting boundary.`,
          );
        }
        const startInward = stepAtStart && b0 > tol * 2;
        const startOutward = stepAtStart && b0 < -tol * 2;
        const endInward = stepAtEnd && b1 < L0 - tol * 2;
        const endOutward = stepAtEnd && b1 > L0 + tol * 2;
        const midStartVid = startInward ? `${opId}_phv${k}` : `${opId}_plv${k}`;
        const midEndVid = endInward ? `${opId}_phv${kn}` : `${opId}_plv${kn}`;
        const midStartPt = startInward ? partHiPts3[k][0] : partLoPts3[k][0];
        const midEndPt = endInward ? partHiPts3[kn][0] : partLoPts3[kn][0];

        const mPts = it.points2D.length;
        const midPts3: Point[] = [];
        for (let idx = 0; idx < mPts; idx++) {
          if (idx === 0) {
            midPts3.push(midStartPt);
          } else if (idx === mPts - 1) {
            midPts3.push(midEndPt);
          } else {
            const frac = idx / (mPts - 1);
            const u = mid0 + (mid1 - mid0) * frac;
            const xy: XY = [p0[0] + u * t2[0], p0[1] + u * t2[1]];
            const sMid = heightField.isNonPlanar
              ? evalPartingSFromSamples(heightField.samples2D, xy)
              : partSBySeg[k][0];
            midPts3.push(liftTo3D(xy, sMid, o3, e1, e2, d));
          }
        }
        const cMid = heightField.isNonPlanar
          ? makePolylineCurve(`${opId}_plc${k}`, midPts3)
          : lineCurve(`${opId}_plc${k}`, midStartPt, midEndPt);
        validateCurve(cMid);
        curveOf.set(`${opId}_ple${k}`, cMid);
        edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [midStartVid, midEndVid], curve: cMid, tolerance: 1e-6 });
        partingEdgeNames.push(peName);

        unselectedStepPlans.set(k, {
          isPlanarSurface: true,
          p0,
          t2,
          uMin: Math.min(0, b0, b1) - Math.max(1, 0.1 * L0),
          uMax: Math.max(L0, b0, b1) + Math.max(1, 0.1 * L0),
          startInward,
          startOutward,
          endInward,
          endOutward,
        });
      }
    }
  }

  for (let k = 0; k < nSeg; k++) {
    const kn = (k + 1) % nSeg;
    const it = items[k];
    const midN2 = it.normals2D[Math.floor(it.normals2D.length / 2)];
    const outW3 = addScaled(scale(e1, midN2[0]), e2, midN2[1]);

    const cBot = curveOf.get(`${opId}_be${k}`)!;
    const cPartLo = curveOf.get(`${opId}_ple${k}`)!;
    const cTop = curveOf.get(`${opId}_te${k}`)!;

    if (hasStep && it.selected) {
      const surfLo = makeRuledSurface(`${opId}_flo_${k}`, cBot, cPartLo);
      const loName = `${it.faceName}.lo`;
      splitFaceNames.push(loName);
      faces.push({
        id: `${opId}_flo_${k}`,
        name: loName,
        surface: surfLo,
        sense: surfaceSenseForOutward(surfLo, outW3),
        loops: [{
          kind: 'outer',
          uses: [
            { edge: `${opId}_be${k}`, sense: 'forward' },
            { edge: `${opId}_selo${kn}`, sense: 'forward' },
            { edge: `${opId}_ple${k}`, sense: 'reversed' },
            { edge: `${opId}_selo${k}`, sense: 'reversed' },
          ],
        }],
      });

      const cPartHi = curveOf.get(`${opId}_phe${k}`)!;
      const surfStep = makeRuledSurface(`${opId}_fst_${k}`, cPartLo, cPartHi);
      const stepOutward = stepOffset > 0 ? d : neg(d);
      const stepName = `${it.faceName}.step`;
      stepFaceNames.push(stepName);
      faces.push({
        id: `${opId}_fst_${k}`,
        name: stepName,
        surface: surfStep,
        sense: surfaceSenseForOutward(surfStep, stepOutward),
        loops: [{
          kind: 'outer',
          uses: [
            { edge: `${opId}_ple${k}`, sense: 'forward' },
            { edge: `${opId}_sest${kn}`, sense: 'forward' },
            { edge: `${opId}_phe${k}`, sense: 'reversed' },
            { edge: `${opId}_sest${k}`, sense: 'reversed' },
          ],
        }],
      });

      const surfHi = makeRuledSurface(`${opId}_fhi_${k}`, cPartHi, cTop);
      const hiName = `${it.faceName}.hi`;
      splitFaceNames.push(hiName);
      faces.push({
        id: `${opId}_fhi_${k}`,
        name: hiName,
        surface: surfHi,
        sense: surfaceSenseForOutward(surfHi, outW3),
        loops: [{
          kind: 'outer',
          uses: [
            { edge: `${opId}_phe${k}`, sense: 'forward' },
            { edge: `${opId}_sehi${kn}`, sense: 'forward' },
            { edge: `${opId}_te${k}`, sense: 'reversed' },
            { edge: `${opId}_sehi${k}`, sense: 'reversed' },
          ],
        }],
      });
    } else if (hasStep && unselectedStepPlans.has(k)) {
      const plan = unselectedStepPlans.get(k)!;
      const padH = Math.max(1, 0.1 * H);
      const surfLo = makePlanarWallSurface(
        `${opId}_flo_${k}`,
        plan.p0,
        plan.t2,
        plan.uMin,
        plan.uMax,
        sMin - padH,
        sMax + padH,
        o3,
        e1,
        e2,
        d,
      );
      const senseLo = surfaceSenseForOutward(surfLo, outW3);
      const loUses: { edge: string; sense: 'forward' | 'reversed' }[] = [
        { edge: `${opId}_be${k}`, sense: 'forward' },
        { edge: `${opId}_selo${kn}`, sense: 'forward' },
      ];
      if (plan.endInward) loUses.push({ edge: `${opId}_sest${kn}`, sense: 'forward' });
      loUses.push({ edge: `${opId}_ple${k}`, sense: 'reversed' });
      if (plan.startInward) loUses.push({ edge: `${opId}_sest${k}`, sense: 'reversed' });
      loUses.push({ edge: `${opId}_selo${k}`, sense: 'reversed' });

      const loName = `${it.faceName}.lo`;
      splitFaceNames.push(loName);
      faces.push({
        id: `${opId}_flo_${k}`,
        name: loName,
        surface: surfLo,
        sense: senseLo,
        analytic: planeDescriptorFromBilinear(surfLo, senseLo) ?? undefined,
        loops: [{ kind: 'outer', uses: loUses }],
      });

      const surfHi = makePlanarWallSurface(
        `${opId}_fhi_${k}`,
        plan.p0,
        plan.t2,
        plan.uMin,
        plan.uMax,
        sMin - padH,
        sMax + padH,
        o3,
        e1,
        e2,
        d,
      );
      const senseHi = surfaceSenseForOutward(surfHi, outW3);
      const hiUses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
      if (plan.startOutward) hiUses.push({ edge: `${opId}_sest${k}`, sense: 'reversed' });
      hiUses.push({ edge: `${opId}_ple${k}`, sense: 'forward' });
      if (plan.endOutward) hiUses.push({ edge: `${opId}_sest${kn}`, sense: 'forward' });
      hiUses.push(
        { edge: `${opId}_sehi${kn}`, sense: 'forward' },
        { edge: `${opId}_te${k}`, sense: 'reversed' },
        { edge: `${opId}_sehi${k}`, sense: 'reversed' },
      );

      const hiName = `${it.faceName}.hi`;
      splitFaceNames.push(hiName);
      faces.push({
        id: `${opId}_fhi_${k}`,
        name: hiName,
        surface: surfHi,
        sense: senseHi,
        analytic: planeDescriptorFromBilinear(surfHi, senseHi) ?? undefined,
        loops: [{ kind: 'outer', uses: hiUses }],
      });
    } else {
      // Standard one-sided / two-sided OR unselected wall in step mode with neither neighbor stepped.
      const surfLo = makeRuledSurface(`${opId}_flo_${k}`, cBot, cPartLo);
      const loName = `${it.faceName}.lo`;
      splitFaceNames.push(loName);
      faces.push({
        id: `${opId}_flo_${k}`,
        name: loName,
        surface: surfLo,
        sense: surfaceSenseForOutward(surfLo, outW3),
        loops: [{
          kind: 'outer',
          uses: [
            { edge: `${opId}_be${k}`, sense: 'forward' },
            { edge: `${opId}_selo${kn}`, sense: 'forward' },
            { edge: `${opId}_ple${k}`, sense: 'reversed' },
            { edge: `${opId}_selo${k}`, sense: 'reversed' },
          ],
        }],
      });

      const surfHi = makeRuledSurface(`${opId}_fhi_${k}`, cPartLo, cTop);
      const hiName = `${it.faceName}.hi`;
      splitFaceNames.push(hiName);
      faces.push({
        id: `${opId}_fhi_${k}`,
        name: hiName,
        surface: surfHi,
        sense: surfaceSenseForOutward(surfHi, outW3),
        loops: [{
          kind: 'outer',
          uses: [
            { edge: `${opId}_ple${k}`, sense: 'forward' },
            { edge: `${opId}_sehi${kn}`, sense: 'forward' },
            { edge: `${opId}_te${k}`, sense: 'reversed' },
            { edge: `${opId}_sehi${k}`, sense: 'reversed' },
          ],
        }],
      });
    }
  }

  return {
    vertices,
    edges,
    faces,
    curveOf,
    partingEdgeNames,
    splitFaceNames,
    stepFaceNames,
  };
}
