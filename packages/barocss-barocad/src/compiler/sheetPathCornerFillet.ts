import type { DocPlane, ModelNode } from '@barocss/cad-model/doc';
import { clamp } from './parseHelpers.js';
import { buildRoundedPolygonFromPoints } from './sketchBuilders.js';

export type SheetPathSegmentLike = NonNullable<Extract<ModelNode, { kind: 'sheet-path-flange' }>['segments']>[number];

const XY_PLANE: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

export function computeFilletedClosedPolylineSegments(
  rawPts: readonly [number, number][],
  pathPlane: DocPlane | undefined,
  userCornerR: number | undefined,
  params: {
    readonly thickness: number;
    readonly bendRadius: number;
    readonly effAngle: number;
    readonly effSide: 'left' | 'right';
    readonly resolvedLength: number;
    readonly lenOffset: number;
    readonly refU: number;
    readonly initialWidth: number | undefined;
    readonly pickDefaultWidth: (segments?: readonly SheetPathSegmentLike[], maxCornerCapR?: number) => number;
    readonly computeProfileMaxOutwardU: (thickness: number, bendRadius: number, effAngle: number, straightLeg: number) => number;
    readonly loopSketchToPathSegments: (node: Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }>) => SheetPathSegmentLike[];
  },
): { segments: SheetPathSegmentLike[]; resolvedWidth: number | undefined } {
  const dedup: [number, number][] = rawPts.map(([x, y]) => [x, y]);
  if (
    dedup.length >= 4 &&
    Math.hypot(dedup[dedup.length - 1][0] - dedup[0][0], dedup[dedup.length - 1][1] - dedup[0][1]) <= 1e-6
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) {
    throw new Error('sheet_path_flange closed path requires at least 3 distinct vertices');
  }
  const pts2: [number, number][] = [];
  for (let i = 0; i < dedup.length; i++) {
    const prev = dedup[(i - 1 + dedup.length) % dedup.length];
    const cur = dedup[i];
    const next = dedup[(i + 1) % dedup.length];
    const dx1 = cur[0] - prev[0];
    const dy1 = cur[1] - prev[1];
    const dx2 = next[0] - cur[0];
    const dy2 = next[1] - cur[1];
    const l1 = Math.hypot(dx1, dy1);
    const l2 = Math.hypot(dx2, dy2);
    if (!(l1 > 1e-6) || !(l2 > 1e-6)) {
      throw new Error(`sheet_path_flange path requires distinct consecutive vertices (segment ${i})`);
    }
    const crossZ = (dx1 * dy2 - dy1 * dx2) / (l1 * l2);
    const dotXY = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
    if (Math.abs(crossZ) <= 1e-6 && dotXY > 0) continue;
    pts2.push(cur);
  }
  const m = pts2.length;
  if (m < 3) {
    throw new Error('sheet_path_flange closed path must enclose non-zero area');
  }
  const segLens: number[] = new Array(m);
  const segDirs: [number, number][] = new Array(m);
  for (let i = 0; i < m; i++) {
    const p0 = pts2[i];
    const p1 = pts2[(i + 1) % m];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const d = Math.hypot(dx, dy);
    if (!(d > 1e-6)) {
      throw new Error(`sheet_path_flange path requires distinct consecutive vertices (segment ${i})`);
    }
    segLens[i] = d;
    segDirs[i] = [dx / d, dy / d];
  }
  const turns: number[] = new Array(m).fill(0);
  for (let i = 0; i < m; i++) {
    const uIn = segDirs[(i - 1 + m) % m];
    const uOut = segDirs[i];
    const crossZ = uIn[0] * uOut[1] - uIn[1] * uOut[0];
    const dotXY = clamp(uIn[0] * uOut[0] + uIn[1] * uOut[1], -1, 1);
    turns[i] = Math.atan2(crossZ, dotXY);
  }
  let maxFeasibleR = Infinity;
  for (let i = 0; i < m; i++) {
    const tA = Math.tan(Math.abs(turns[i]) / 2);
    const tB = Math.tan(Math.abs(turns[(i + 1) % m]) / 2);
    const denom = tA + tB;
    if (denom > 1e-9) {
      const lim = (segLens[i] - 0.5) / denom;
      if (lim < maxFeasibleR) maxFeasibleR = lim;
    }
  }
  let nextWidth = params.initialWidth;
  let effCornerR: number;
  if (userCornerR !== undefined) {
    effCornerR = userCornerR;
  } else {
    const straightLeg = Math.max(1, params.resolvedLength - params.lenOffset);
    const maxU = params.computeProfileMaxOutwardU(params.thickness, params.bendRadius, params.effAngle, straightLeg);
    const widthForClearance = nextWidth ?? params.pickDefaultWidth(undefined, maxFeasibleR);
    if (nextWidth === undefined) nextWidth = widthForClearance;
    const minU = params.refU - widthForClearance;
    let neededR = params.bendRadius;
    for (const turn of turns) {
      if (Math.abs(turn) <= 1e-4) continue;
      const radialSign = turn > 0
        ? (params.effSide === 'left' ? 1 : -1)
        : (params.effSide === 'left' ? -1 : 1);
      const req = radialSign > 0 ? Math.max(0, -minU) + 1.0 : Math.max(0, maxU) + 1.0;
      if (req > neededR) neededR = req;
    }
    effCornerR = neededR <= maxFeasibleR
      ? neededR
      : maxFeasibleR > 0.5
        ? Math.max(Math.min(params.bendRadius, maxFeasibleR), Math.min(neededR, maxFeasibleR))
        : params.bendRadius;
  }
  const loopNode = buildRoundedPolygonFromPoints(pts2, effCornerR, pathPlane ?? XY_PLANE);
  const outSegs = params.loopSketchToPathSegments(loopNode);
  if (nextWidth === undefined) nextWidth = params.pickDefaultWidth(outSegs);
  return { segments: outSegs, resolvedWidth: nextWidth };
}
