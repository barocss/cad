/**
 * General Draft Engine (#3491) — Parting-line 2D offset layout, 3D lifting, and clearance validation.
 */
import { BrepError, type Brep } from '../../brep/brep-core.js';
import { pointInPolygon2D } from '../../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../../numeric-policy.js';
import type { Point } from '../../types.js';
import type {
  ExtractedWallLoopItem,
  PartingGridLayout,
  PreservedThroughHole,
  Sampled3DPartingCurve,
  XY,
} from './types.js';
import { evalPartingSFromSamples, liftTo3D } from './common.js';
import {
  computeMitredCorner2D,
  flattenClosedRows2D,
  minDistPointToPolygon2D,
  reparameterizeOffsetRow2D,
  validateClosedLoop2D,
} from './loop-2d.js';

export function computePartingGridLayout(
  working: Brep,
  items: readonly ExtractedWallLoopItem[],
  holes: readonly PreservedThroughHole[],
  heightField: Sampled3DPartingCurve,
  o3: Point,
  e1: Point,
  e2: Point,
  d: Point,
  sMin: number,
  sMax: number,
  slopeUp: number,
  slopeDn: number,
  stepOffset: number,
  hasStep: boolean,
): PartingGridLayout {
  const nSeg = items.length;
  const partSBySeg: number[][] = items.map(it => it.points2D.map(xy => evalPartingSFromSamples(heightField.samples2D, xy)));
  for (let i = 0; i < nSeg; i++) {
    const next = (i + 1) % nSeg;
    const sAvg = 0.5 * (partSBySeg[i][partSBySeg[i].length - 1] + partSBySeg[next][0]);
    partSBySeg[i][partSBySeg[i].length - 1] = sAvg;
    partSBySeg[next][0] = sAvg;
  }

  const rawScaleMM = geometryScaleMM(working.vertices.map(v => v.point));
  const rawTol = linearToleranceMM(rawScaleMM);

  // 1. Compute exact 2D miter corners at every corner j = 0..nSeg-1 BEFORE reparameterizing interior samples.
  const botCorners2D: XY[] = new Array(nSeg);
  const stepCorners2D: XY[] = new Array(nSeg);
  const topCorners2D: XY[] = new Array(nSeg);
  for (let i = 0; i < nSeg; i++) {
    const j = (i + 1) % nSeg;
    const sCorner = partSBySeg[j][0];
    const selI = items[i].selected;
    const selJ = items[j].selected;
    botCorners2D[j] = computeMitredCorner2D(
      items,
      i,
      j,
      selI ? (sCorner - sMin) * slopeDn : 0,
      selJ ? (sCorner - sMin) * slopeDn : 0,
    );
    stepCorners2D[j] = computeMitredCorner2D(
      items,
      i,
      j,
      selI ? stepOffset : 0,
      selJ ? stepOffset : 0,
    );
    topCorners2D[j] = computeMitredCorner2D(
      items,
      i,
      j,
      selI ? stepOffset + (sMax - sCorner) * slopeUp : 0,
      selJ ? stepOffset + (sMax - sCorner) * slopeUp : 0,
    );
  }

  // 2. Reparameterize interior samples monotonically between mitered corners (no fold-back or self-intersection).
  const botRows2D: XY[][] = [];
  const partLoRows2D: XY[][] = [];
  const partHiRows2D: XY[][] = [];
  const topRows2D: XY[][] = [];
  const botPts3: Point[][] = [];
  const partLoPts3: Point[][] = [];
  const partHiPts3: Point[][] = [];
  const topPts3: Point[][] = [];

  for (let i = 0; i < nSeg; i++) {
    const j = (i + 1) % nSeg;
    const it = items[i];
    const m = it.points2D.length;
    const sArr = partSBySeg[i];

    const rawBot2D: XY[] = [];
    const rawStep2D: XY[] = [];
    const rawTop2D: XY[] = [];
    const botShifts: number[] = [];
    const stepShifts: number[] = [];
    const topShifts: number[] = [];

    for (let k = 0; k < m; k++) {
      const sP = sArr[k];
      const p2 = it.points2D[k];
      const n2 = it.normals2D[k];
      const shiftBot = it.selected ? (sP - sMin) * slopeDn : 0;
      const shiftStep = it.selected ? stepOffset : 0;
      const shiftTop = it.selected ? shiftStep + (sMax - sP) * slopeUp : 0;
      botShifts.push(shiftBot);
      stepShifts.push(shiftStep);
      topShifts.push(shiftTop);
      rawBot2D.push([p2[0] - shiftBot * n2[0], p2[1] - shiftBot * n2[1]]);
      rawStep2D.push([p2[0] - shiftStep * n2[0], p2[1] - shiftStep * n2[1]]);
      rawTop2D.push([p2[0] - shiftTop * n2[0], p2[1] - shiftTop * n2[1]]);
    }

    const bot2D = reparameterizeOffsetRow2D(it, rawBot2D, botCorners2D[i], botCorners2D[j], botShifts, 'bottom cap', rawTol);
    const step2D = hasStep
      ? reparameterizeOffsetRow2D(it, rawStep2D, stepCorners2D[i], stepCorners2D[j], stepShifts, 'step parting', rawTol)
      : it.points2D.map(p => [p[0], p[1]] as XY);
    const top2D = reparameterizeOffsetRow2D(it, rawTop2D, topCorners2D[i], topCorners2D[j], topShifts, 'top cap', rawTol);
    const partLo2D = it.points2D.map(p => [p[0], p[1]] as XY);

    botRows2D.push(bot2D);
    partLoRows2D.push(partLo2D);
    partHiRows2D.push(step2D);
    topRows2D.push(top2D);

    const bRow: Point[] = [];
    const plRow: Point[] = [];
    const phRow: Point[] = [];
    const tRow: Point[] = [];
    for (let k = 0; k < m; k++) {
      const sP = sArr[k];
      bRow.push(liftTo3D(bot2D[k], sMin, o3, e1, e2, d));
      plRow.push(liftTo3D(partLo2D[k], sP, o3, e1, e2, d));
      phRow.push(liftTo3D(step2D[k], sP, o3, e1, e2, d));
      tRow.push(liftTo3D(top2D[k], sMax, o3, e1, e2, d));
    }
    // Enforce exact corner height agreement across neighboring walls.
    plRow[0] = liftTo3D(partLo2D[0], partSBySeg[i][0], o3, e1, e2, d);
    plRow[m - 1] = liftTo3D(partLo2D[m - 1], partSBySeg[j][0], o3, e1, e2, d);
    phRow[0] = liftTo3D(stepCorners2D[i], partSBySeg[i][0], o3, e1, e2, d);
    phRow[m - 1] = liftTo3D(stepCorners2D[j], partSBySeg[j][0], o3, e1, e2, d);

    botPts3.push(bRow);
    partLoPts3.push(plRow);
    partHiPts3.push(phRow);
    topPts3.push(tRow);
  }

  const scaleMM = geometryScaleMM([...botPts3.flat(), ...topPts3.flat()]);
  const tol = linearToleranceMM(scaleMM);

  // Validate closed outer loops have positive signed area and zero self-intersections.
  const botRing2D = flattenClosedRows2D(botRows2D);
  const stepRing2D = hasStep ? flattenClosedRows2D(partHiRows2D) : null;
  const topRing2D = flattenClosedRows2D(topRows2D);
  validateClosedLoop2D(botRing2D, 'bottom cap', tol);
  if (stepRing2D) validateClosedLoop2D(stepRing2D, 'step parting', tol);
  validateClosedLoop2D(topRing2D, 'top cap', tol);

  // Verify every preserved through-hole stays strictly inside the drafted outer perimeter at all levels.
  if (holes.length > 0) {
    const holeClearance = tol * 10;
    const checkLoopClearance = (pts: readonly XY[], outerRing: readonly XY[], label: string): void => {
      for (const pt of pts) {
        if (!pointInPolygon2D(pt, outerRing) || minDistPointToPolygon2D(pt, outerRing) <= holeClearance) {
          throw new BrepError(
            'GEOMETRY',
            `Parting-line draft intrudes on an existing through-hole inner loop at ${label} boundary.`,
          );
        }
      }
    };
    for (const h of holes) {
      checkLoopClearance(h.botSample2D, botRing2D, 'bottom cap');
      if (stepRing2D) checkLoopClearance(h.botSample2D, stepRing2D, 'step parting');
      checkLoopClearance(h.topSample2D, topRing2D, 'top cap');
    }
  }

  return {
    partSBySeg,
    stepCorners2D,
    botPts3,
    partLoPts3,
    partHiPts3,
    topPts3,
    tol,
  };
}
