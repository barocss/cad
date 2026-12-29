import type { ModelNode, SketchNode } from '@barocss/cad-model/doc';
import { eulerXYZToMat3, mat3ToEulerXYZ, mulMat3 } from '../compiler/parseHelpers.js';
import {
  emitSketchPrimitiveLines,
  tryDecompileFilletedPolylinePath,
  tryDecompileOpenPlanarSplinePath,
  tryDetectConcentricHoleRadius,
} from './sketchAndLoopDetectors.js';
import { tryDecompileMixedCurveSweepPath } from './sketchChainEmitter.js';
import {
  applyEulerRot3,
  cross3,
  detectRevolveAxis,
  fmtNum,
  fmtVec3,
  isAxisAlignedNormal,
  isZeroVec3,
  numDim,
  transformSuffix,
  vec3Near,
} from './transformFolding.js';

function canonicalizeDecompiledHalfPeriod(raw: number, period: number, tol = 1e-5): number {
  const half = period / 2;
  let d = ((raw % period) + period) % period;
  if (d > half) d -= period;
  if (Math.abs(Math.abs(d) - half) <= tol) return half;
  if (Math.abs(d) <= tol) return 0;
  return d;
}

export function tryFormatArcCollar(
  node: Extract<ModelNode, { kind: 'revolve' }>,
  id: string,
  rot: readonly [number, number, number],
  at: readonly [number, number, number],
  suffix: string,
): string | null {
  if (node.made?.command !== 'arc-collar') return null;
  const v = node.made.values;
  const rIn = Number(v.rIn);
  const rOut = Number(v.rOut);
  const h = Number(v.h);
  const span = Number(v.span);
  const start = v.start !== undefined ? Number(v.start) : 0;
  const axis = v.axis === 'x' || v.axis === 'y' || v.axis === 'z' ? v.axis : 'z';
  if (![rIn, rOut, h, span, start].every(Number.isFinite) || rIn <= 0 || rOut <= rIn || h <= 0 || span <= 0 || span >= 360) {
    return null;
  }
  const axisRot: [number, number, number] = axis === 'x' ? [0, 90, 0] : axis === 'y' ? [-90, 0, 0] : [0, 0, 0];
  const baseMat = mulMat3(eulerXYZToMat3(axisRot), eulerXYZToMat3([0, 0, start]));
  const baseT: typeof baseMat = [
    baseMat[0], baseMat[3], baseMat[6],
    baseMat[1], baseMat[4], baseMat[7],
    baseMat[2], baseMat[5], baseMat[8],
  ];
  const userRot = mat3ToEulerXYZ(mulMat3(eulerXYZToMat3(rot), baseT));
  const startArg = Math.abs(start) > 1e-6 ? ` start=${fmtNum(start)}` : '';
  const axisArg = axis !== 'z' ? ` axis=${axis}` : '';
  return `arc_collar ${id} r_in=${fmtNum(rIn)} r_out=${fmtNum(rOut)} h=${fmtNum(h)} span=${fmtNum(span)}${startArg}${axisArg}${transformSuffix(userRot, [at[0], at[1], at[2]])}${suffix}`;
}

export function tryFormatBellows(
  node: Extract<ModelNode, { kind: 'revolve' }>,
  id: string,
  rot: readonly [number, number, number],
  at: readonly [number, number, number],
  suffix: string,
): string | null {
  if (node.made?.command !== 'bellows') return null;
  const v = node.made.values;
  const rBase = Number(v.rBase);
  const rTip = Number(v.rTip);
  const ribs = Number(v.ribs);
  const length = Number(v.length);
  const wall = v.wall !== undefined ? Number(v.wall) : undefined;
  const amplitude = v.amplitude !== undefined ? Number(v.amplitude) : undefined;
  if (v.profile !== undefined && v.profile !== 'sharp' && v.profile !== 'round') return null;
  const profile = v.profile === 'round' ? 'round' : 'sharp';
  const axis = v.axis === 'x' || v.axis === 'y' || v.axis === 'z' ? v.axis : 'z';
  if (
    ![rBase, rTip, ribs, length].every(Number.isFinite)
    || rBase <= 0 || rTip <= 0 || !Number.isInteger(ribs) || ribs < 1 || ribs > 32 || length <= 0
    || (wall !== undefined && (!Number.isFinite(wall) || wall <= 0))
    || (amplitude !== undefined && (!Number.isFinite(amplitude) || amplitude < 0))
  ) {
    return null;
  }
  const axisRot: [number, number, number] = axis === 'x' ? [0, 90, 0] : axis === 'y' ? [-90, 0, 0] : [0, 0, 0];
  const baseMat = eulerXYZToMat3(axisRot);
  const baseT: typeof baseMat = [
    baseMat[0], baseMat[3], baseMat[6],
    baseMat[1], baseMat[4], baseMat[7],
    baseMat[2], baseMat[5], baseMat[8],
  ];
  const userRot = mat3ToEulerXYZ(mulMat3(eulerXYZToMat3(rot), baseT));
  const wallArg = wall !== undefined ? ` wall=${fmtNum(wall)}` : '';
  const ampArg = amplitude !== undefined ? ` amplitude=${fmtNum(amplitude)}` : '';
  const profileArg = profile === 'round' ? ' profile=round' : '';
  const axisArg = axis !== 'z' ? ` axis=${axis}` : '';
  return `bellows ${id} r_base=${fmtNum(rBase)} r_tip=${fmtNum(rTip)} ribs=${ribs} length=${fmtNum(length)}${wallArg}${ampArg}${profileArg}${axisArg}${transformSuffix(userRot, [at[0], at[1], at[2]])}${suffix}`;
}

export function tryDecompileCurvedBellowsNode(
  node: Extract<ModelNode, { kind: 'sweep-curve' }>,
  id: string,
  pathId: string,
  rot: readonly [number, number, number],
  at: readonly [number, number, number],
  suffix: string,
  params: Readonly<Record<string, number>>,
  lines: string[],
): boolean {
  const corr = node.corrugation;
  if (!corr) return false;
  const rawPts3 = node.path.controlPoints;
  if (rawPts3.length < 2) return false;
  const filleted = tryDecompileFilletedPolylinePath(node.path);
  const mixedCurve = !filleted ? tryDecompileMixedCurveSweepPath(node.path) : null;
  const openSpline = !filleted && !mixedCurve ? tryDecompileOpenPlanarSplinePath(node.path) : null;
  if (mixedCurve) {
    const pathAtArg = !isZeroVec3(mixedCurve.origin) ? ` at=${fmtVec3(mixedCurve.origin)}` : '';
    const pathRotArg = !isZeroVec3(mixedCurve.rot) ? ` rot=${fmtVec3(mixedCurve.rot)}` : '';
    lines.push(`sketch ${pathId} on ${mixedCurve.planeName}${pathAtArg}${pathRotArg}:`);
    lines.push(...mixedCurve.lines);
  } else if (openSpline) {
    const pathAtArg = !isZeroVec3(openSpline.origin) ? ` at=${fmtVec3(openSpline.origin)}` : '';
    const pathRotArg = !isZeroVec3(openSpline.rot) ? ` rot=${fmtVec3(openSpline.rot)}` : '';
    lines.push(`sketch ${pathId} on ${openSpline.planeName}${pathAtArg}${pathRotArg}:`);
    lines.push(...emitSketchPrimitiveLines(openSpline.sketchNode, params));
  } else {
    const isSmoothCubic =
      !filleted &&
      node.path.degree === 3 &&
      (rawPts3.length - 1) % 3 === 0 &&
      rawPts3.length >= 4 &&
      node.path.weights.every((w) => Math.abs(w - 1) < 1e-6);
    const pts3 = filleted
      ? filleted.points
      : isSmoothCubic
        ? rawPts3.filter((_, idx) => idx % 3 === 0)
        : rawPts3;
    const spanX = Math.max(...pts3.map((p) => p[0])) - Math.min(...pts3.map((p) => p[0]));
    const spanY = Math.max(...pts3.map((p) => p[1])) - Math.min(...pts3.map((p) => p[1]));
    const spanZ = Math.max(...pts3.map((p) => p[2])) - Math.min(...pts3.map((p) => p[2]));
    const pathOptArg = filleted
      ? ` corner_r=${fmtNum(filleted.cornerR)}`
      : isSmoothCubic
        ? ' smooth=true'
        : '';
    if (Math.min(spanX, spanY, spanZ) > 1e-4) {
      lines.push(`sketch ${pathId} on xy:`);
      lines.push(`  path [${pts3.map(([x, y, z]) => `[${fmtNum(x)}, ${fmtNum(y)}, ${fmtNum(z)}]`).join(', ')}]${pathOptArg}`);
    } else {
      let pathPlane: 'xy' | 'xz' | 'yz' = 'xy';
      let pathOrigin: [number, number, number] = [0, 0, 0];
      let pts2: [number, number][];
      if (spanZ <= spanX && spanZ <= spanY) {
        pathPlane = 'xy';
        pathOrigin = [0, 0, pts3[0][2]];
        pts2 = pts3.map((p) => [p[0], p[1]]);
      } else if (spanY <= spanX && spanY <= spanZ) {
        pathPlane = 'xz';
        pathOrigin = [0, pts3[0][1], 0];
        pts2 = pts3.map((p) => [p[0], p[2]]);
      } else {
        pathPlane = 'yz';
        pathOrigin = [pts3[0][0], 0, 0];
        pts2 = pts3.map((p) => [p[1], p[2]]);
      }
      const pathAtArg = !isZeroVec3(pathOrigin) ? ` at=${fmtVec3(pathOrigin)}` : '';
      lines.push(`sketch ${pathId} on ${pathPlane}${pathAtArg}:`);
      lines.push(`  path [${pts2.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]${pathOptArg}`);
    }
  }
  const wallArg = corr.wall !== undefined ? ` wall=${fmtNum(corr.wall)}` : '';
  const ampArg = ` amplitude=${fmtNum(corr.amplitude)}`;
  const profileArg = corr.profile === 'round' ? ' profile=round' : '';
  lines.push(
    `bellows ${id} r_base=${fmtNum(corr.rBase)} r_tip=${fmtNum(corr.rTip)} ribs=${corr.ribs} path=${pathId}${wallArg}${ampArg}${profileArg}${transformSuffix([rot[0], rot[1], rot[2]], [at[0], at[1], at[2]])}${suffix}`,
  );
  return true;
}

export function tryDetectDomeLoop(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): { r: number; h?: number; wall?: number } | null {
  if (sk.profile !== 'loop' || sk.holes?.length || sk.regions?.length) return null;
  const plane = sk.plane;
  if (detectRevolveAxis(plane) !== 'z') return null;
  if (plane && !isZeroVec3(plane.origin)) return null;
  const segs = sk.segments;
  if (segs.length === 3) {
    const [s0, s1, s2] = segs;
    if (s0.kind !== 'line' || s1.kind !== 'arc' || s2.kind !== 'line' || s1.direction !== 'ccw') return null;
    const p0: [number, number] = [numDim(s0.start[0], params), numDim(s0.start[1], params)];
    const p1: [number, number] = [numDim(s1.start[0], params), numDim(s1.start[1], params)];
    const p2: [number, number] = [numDim(s2.start[0], params), numDim(s2.start[1], params)];
    const c1: [number, number] = [numDim(s1.center[0], params), numDim(s1.center[1], params)];
    const r = p1[0];
    const h = p2[1];
    if (r <= 0 || h <= 0 || h > r + 1e-4) return null;
    const expectedCz = (h * h - r * r) / (2 * h);
    if (
      Math.hypot(p0[0], p0[1]) < 1e-5 &&
      Math.abs(p1[1]) < 1e-5 &&
      Math.abs(p2[0]) < 1e-5 &&
      Math.abs(c1[0]) < 1e-4 &&
      Math.abs(c1[1] - expectedCz) < 1e-3
    ) {
      return Math.abs(h - r) > 1e-4 ? { r, h } : { r };
    }
  } else if (segs.length === 4) {
    const [s0, s1, s2, s3] = segs;
    if (
      s0.kind !== 'line' ||
      s1.kind !== 'arc' ||
      s2.kind !== 'line' ||
      s3.kind !== 'arc' ||
      s1.direction !== 'ccw' ||
      s3.direction !== 'cw'
    ) {
      return null;
    }
    const p0: [number, number] = [numDim(s0.start[0], params), numDim(s0.start[1], params)];
    const p1: [number, number] = [numDim(s1.start[0], params), numDim(s1.start[1], params)];
    const p2: [number, number] = [numDim(s2.start[0], params), numDim(s2.start[1], params)];
    const p3: [number, number] = [numDim(s3.start[0], params), numDim(s3.start[1], params)];
    const c1: [number, number] = [numDim(s1.center[0], params), numDim(s1.center[1], params)];
    const c3: [number, number] = [numDim(s3.center[0], params), numDim(s3.center[1], params)];
    const ri = p0[0];
    const r = p1[0];
    const h = p2[1];
    const hi = p3[1];
    const wall = h - hi;
    if (r <= ri || ri <= 0.2 - 1e-4 || h <= 0 || h > r + 1e-4 || wall <= 0) return null;
    const sphereR = (r * r + h * h) / (2 * h);
    const expectedCz = h - sphereR;
    const expectedRi = Math.sqrt(Math.max(0, (sphereR - wall) * (sphereR - wall) - expectedCz * expectedCz));
    if (
      Math.abs(p0[1]) < 1e-5 &&
      Math.abs(p1[1]) < 1e-5 &&
      Math.abs(p2[0]) < 1e-5 &&
      Math.abs(p3[0]) < 1e-5 &&
      Math.abs(ri - expectedRi) < 1e-3 &&
      Math.abs(c1[0]) < 1e-4 &&
      Math.abs(c3[0]) < 1e-4 &&
      Math.abs(c1[1] - expectedCz) < 1e-3 &&
      Math.abs(c3[1] - expectedCz) < 1e-3
    ) {
      return Math.abs(h - r) > 1e-4 ? { r, h, wall } : { r, wall };
    }
  }
  return null;
}

export function tryDetectSphereLoop(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): number | null {
  if (sk.profile !== 'loop' || sk.holes?.length || sk.regions?.length) return null;
  if (detectRevolveAxis(sk.plane) !== 'z') return null;
  const segs = sk.segments;
  if (segs.length !== 2) return null;
  const [s0, s1] = segs;
  if (s0.kind !== 'arc' || s0.direction !== 'ccw' || s1.kind !== 'line') return null;
  const p0x = numDim(s0.start[0], params);
  const p0y = numDim(s0.start[1], params);
  const cx = numDim(s0.center[0], params);
  const cy = numDim(s0.center[1], params);
  const p1x = numDim(s1.start[0], params);
  const p1y = numDim(s1.start[1], params);
  const r = p1y;
  if (!(r > 0)) return null;
  if (
    Math.abs(p0x) < 1e-5 &&
    Math.abs(p1x) < 1e-5 &&
    Math.abs(cx) < 1e-5 &&
    Math.abs(cy) < 1e-5 &&
    Math.abs(p0y + r) < 1e-4
  ) {
    return r;
  }
  return null;
}

export function tryDetectGearLoop(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): { teeth: number; mod: number; bore: number; pressureAngleDeg: number; phaseDeg: number } | null {
  if (sk.profile !== 'loop' || sk.regions?.length) return null;
  if (sk.holes && sk.holes.length > 1) return null;
  let bore = 0;
  if (sk.holes && sk.holes.length === 1) {
    const boreR = tryDetectConcentricHoleRadius(sk, params);
    if (boreR === null) return null;
    bore = boreR * 2;
  }

  const segs = sk.segments;
  if (segs.length < 24) return null;
  let arcCount = 0;
  for (const s of segs) {
    if (s.kind === 'nurbs') return null;
    if (s.kind === 'arc') {
      if (s.direction !== 'ccw') return null;
      const cx = numDim(s.center[0], params);
      const cy = numDim(s.center[1], params);
      if (Math.hypot(cx, cy) > 1e-5) return null;
      arcCount++;
    }
  }
  if (arcCount < 12 || arcCount % 2 !== 0) return null;
  const teeth = arcCount / 2;
  if (teeth < 6 || teeth > 200) return null;
  const stride = teeth <= 170 ? 6 : 4;
  if (segs.length !== teeth * stride) return null;
  const tipOffset = stride === 6 ? 2 : 1;
  const rootOffset = stride === 6 ? 5 : 3;

  const firstTip = segs[tipOffset];
  const firstRoot = segs[rootOffset];
  if (firstTip.kind !== 'arc' || firstRoot.kind !== 'arc') return null;
  const outerR = Math.hypot(numDim(firstTip.start[0], params), numDim(firstTip.start[1], params));
  const rootR = Math.hypot(numDim(firstRoot.start[0], params), numDim(firstRoot.start[1], params));
  if (!(outerR > rootR && rootR > 0)) return null;

  const modFromOuter = outerR / (teeth / 2 + 1);
  const modFromSpan = (outerR - rootR) / 2.25;
  if (modFromOuter < 0.05 - 1e-6) return null;
  if (Math.abs(modFromOuter - modFromSpan) > 1e-4 * Math.max(1, modFromOuter)) return null;
  const mod = modFromOuter;
  const radTol = 1e-4 * Math.max(1, outerR);

  for (let k = 0; k < teeth; k++) {
    const base = k * stride;
    for (let j = 0; j < stride; j++) {
      const seg = segs[base + j];
      if (j === tipOffset) {
        if (seg.kind !== 'arc') return null;
        const r = Math.hypot(numDim(seg.start[0], params), numDim(seg.start[1], params));
        if (Math.abs(r - outerR) > radTol) return null;
      } else if (j === rootOffset) {
        if (seg.kind !== 'arc') return null;
        const r = Math.hypot(numDim(seg.start[0], params), numDim(seg.start[1], params));
        if (Math.abs(r - rootR) > radTol) return null;
      } else if (seg.kind !== 'line') {
        return null;
      }
    }
  }

  const firstTipEnd = segs[(tipOffset + 1) % segs.length];
  const tipMidX = numDim(firstTip.start[0], params) + numDim(firstTipEnd.start[0], params);
  const tipMidY = numDim(firstTip.start[1], params) + numDim(firstTipEnd.start[1], params);
  if (Math.hypot(tipMidX, tipMidY) <= 1e-6) return null;
  const theta0 = Math.atan2(tipMidY, tipMidX);

  const pitchR = (teeth * mod) / 2;
  const dTheta = (2 * Math.PI) / teeth;

  for (let k = 1; k < teeth; k++) {
    const tSeg = segs[k * stride + tipOffset];
    const tNext = segs[(k * stride + tipOffset + 1) % segs.length];
    const mx = numDim(tSeg.start[0], params) + numDim(tNext.start[0], params);
    const my = numDim(tSeg.start[1], params) + numDim(tNext.start[1], params);
    if (Math.hypot(mx, my) <= 1e-6) return null;
    const angK = Math.atan2(my, mx);
    const expectedK = theta0 + k * dTheta;
    const angDiff = Math.atan2(Math.sin(angK - expectedK), Math.cos(angK - expectedK));
    if (Math.abs(angDiff) > 1e-3) return null;
  }

  const cos0 = Math.cos(theta0);
  const sin0 = Math.sin(theta0);
  const actualTooth0: [number, number][] = [];
  for (let j = 0; j < stride; j++) {
    const px = numDim(segs[j].start[0], params);
    const py = numDim(segs[j].start[1], params);
    actualTooth0.push([px * cos0 + py * sin0, -px * sin0 + py * cos0]);
  }

  const psiPitch = Math.PI / (2 * teeth);
  const inv = (phi: number): number => Math.tan(phi) - phi;
  const clampVal = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

  const tooth0ResidualSq = (alphaDeg: number): number => {
    const alpha = (alphaDeg * Math.PI) / 180;
    const baseR = pitchR * Math.cos(alpha);
    const invAlpha = inv(alpha);
    const psiAt = (r: number): number => {
      const rc = Math.max(baseR, r);
      const phi = Math.acos(clampVal(baseR / rc, -1, 1));
      return psiPitch + invAlpha - inv(phi);
    };
    const midR = 0.5 * (Math.max(rootR, baseR) + outerR);
    const psiRoot = clampVal(psiAt(Math.max(rootR, baseR)), 0.18 * dTheta, 0.38 * dTheta);
    const psiMid = clampVal(psiAt(midR), 0.1 * dTheta, psiRoot - 0.02 * dTheta);
    const psiTip = clampVal(psiAt(outerR), 0.04 * dTheta, psiMid - 0.02 * dTheta);
    const cand: [number, number][] = stride === 6
      ? [
          [rootR * Math.cos(-psiRoot), rootR * Math.sin(-psiRoot)],
          [midR * Math.cos(-psiMid), midR * Math.sin(-psiMid)],
          [outerR * Math.cos(-psiTip), outerR * Math.sin(-psiTip)],
          [outerR * Math.cos(psiTip), outerR * Math.sin(psiTip)],
          [midR * Math.cos(psiMid), midR * Math.sin(psiMid)],
          [rootR * Math.cos(psiRoot), rootR * Math.sin(psiRoot)],
        ]
      : [
          [rootR * Math.cos(-psiRoot), rootR * Math.sin(-psiRoot)],
          [outerR * Math.cos(-psiTip), outerR * Math.sin(-psiTip)],
          [outerR * Math.cos(psiTip), outerR * Math.sin(psiTip)],
          [rootR * Math.cos(psiRoot), rootR * Math.sin(psiRoot)],
        ];
    let errSq = 0;
    for (let j = 0; j < stride; j++) {
      const dx = cand[j][0] - actualTooth0[j][0];
      const dy = cand[j][1] - actualTooth0[j][1];
      errSq += dx * dx + dy * dy;
    }
    return errSq;
  };

  let pressureAngleDeg = 20;
  if (Math.sqrt(tooth0ResidualSq(20)) > 1e-5 * Math.max(1, outerR)) {
    let bestGridAlpha = 20;
    let bestGridErr = Infinity;
    for (let s = 0; s <= 120; s++) {
      const a = 5 + s * 0.25;
      const e = tooth0ResidualSq(a);
      if (e < bestGridErr) {
        bestGridErr = e;
        bestGridAlpha = a;
      }
    }
    let lo = Math.max(5, bestGridAlpha - 0.5);
    let hi = Math.min(35, bestGridAlpha + 0.5);
    const gr = (Math.sqrt(5) - 1) / 2;
    let c = hi - gr * (hi - lo);
    let d = lo + gr * (hi - lo);
    let fc = tooth0ResidualSq(c);
    let fd = tooth0ResidualSq(d);
    for (let iter = 0; iter < 50; iter++) {
      if (fc < fd) {
        hi = d;
        d = c;
        fd = fc;
        c = hi - gr * (hi - lo);
        fc = tooth0ResidualSq(c);
      } else {
        lo = c;
        c = d;
        fc = fd;
        d = lo + gr * (hi - lo);
        fd = tooth0ResidualSq(d);
      }
    }
    const fitAlpha = (lo + hi) / 2;
    if (Math.sqrt(tooth0ResidualSq(fitAlpha)) > 1e-3 * Math.max(1, outerR)) {
      return null;
    }
    pressureAngleDeg = fitAlpha;
  }

  const rawPhaseDeg = (theta0 * 180) / Math.PI;
  const phaseDeg = canonicalizeDecompiledHalfPeriod(rawPhaseDeg, 360 / teeth, 1e-5);

  return { teeth, mod, bore, pressureAngleDeg, phaseDeg };
}

export function tryDetectInternalGearSketch(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): { teeth: number; mod: number; rim: number; pressureAngleDeg: number; phaseDeg: number } | null {
  if (sk.profile !== 'circle' || sk.regions?.length || !sk.holes || sk.holes.length !== 1) {
    return null;
  }
  const cxOuter = numDim(sk.center[0], params);
  const cyOuter = numDim(sk.center[1], params);
  if (Math.hypot(cxOuter, cyOuter) > 1e-5) return null;
  const outerHousingR = numDim(sk.radius, params);
  if (!(outerHousingR > 0)) return null;

  const segs = sk.holes[0];
  if (segs.length < 48) return null;
  let arcCount = 0;
  for (const s of segs) {
    if (s.kind === 'nurbs') return null;
    if (s.kind === 'arc') {
      if (s.direction !== 'ccw') return null;
      const cx = numDim(s.center[0], params);
      const cy = numDim(s.center[1], params);
      if (Math.hypot(cx, cy) > 1e-5) return null;
      arcCount++;
    }
  }
  if (arcCount < 24 || arcCount % 2 !== 0) return null;
  const teeth = arcCount / 2;
  if (teeth < 12 || teeth > 200) return null;
  const stride = teeth <= 170 ? 6 : 4;
  if (segs.length !== teeth * stride) return null;
  const tipOffset = stride === 6 ? 2 : 1;
  const rootOffset = stride === 6 ? 5 : 3;

  const firstTip = segs[tipOffset];
  const firstRoot = segs[rootOffset];
  if (firstTip.kind !== 'arc' || firstRoot.kind !== 'arc') return null;
  const tipInR = Math.hypot(numDim(firstTip.start[0], params), numDim(firstTip.start[1], params));
  const rootOutR = Math.hypot(numDim(firstRoot.start[0], params), numDim(firstRoot.start[1], params));
  if (!(outerHousingR > rootOutR && rootOutR > tipInR && tipInR > 0)) return null;

  const modFromTip = tipInR / (teeth / 2 - 1);
  const modFromSpan = (rootOutR - tipInR) / 2.25;
  if (modFromTip < 0.05 - 1e-6) return null;
  if (Math.abs(modFromTip - modFromSpan) > 1e-4 * Math.max(1, modFromTip)) return null;
  const mod = modFromTip;
  const rim = outerHousingR - rootOutR;
  if (rim < Math.min(0.8, 0.8 * mod) - 1e-4) return null;
  const radTol = 1e-4 * Math.max(1, rootOutR);

  for (let k = 0; k < teeth; k++) {
    const base = k * stride;
    for (let j = 0; j < stride; j++) {
      const seg = segs[base + j];
      if (j === tipOffset) {
        if (seg.kind !== 'arc') return null;
        const r = Math.hypot(numDim(seg.start[0], params), numDim(seg.start[1], params));
        if (Math.abs(r - tipInR) > radTol) return null;
      } else if (j === rootOffset) {
        if (seg.kind !== 'arc') return null;
        const r = Math.hypot(numDim(seg.start[0], params), numDim(seg.start[1], params));
        if (Math.abs(r - rootOutR) > radTol) return null;
      } else if (seg.kind !== 'line') {
        return null;
      }
    }
  }

  const firstTipEnd = segs[(tipOffset + 1) % segs.length];
  const tipMidX = numDim(firstTip.start[0], params) + numDim(firstTipEnd.start[0], params);
  const tipMidY = numDim(firstTip.start[1], params) + numDim(firstTipEnd.start[1], params);
  if (Math.hypot(tipMidX, tipMidY) <= 1e-6) return null;
  const theta0 = Math.atan2(tipMidY, tipMidX);

  const pitchR = (teeth * mod) / 2;
  const dTheta = (2 * Math.PI) / teeth;
  for (let k = 1; k < teeth; k++) {
    const tSeg = segs[k * stride + tipOffset];
    const tNext = segs[(k * stride + tipOffset + 1) % segs.length];
    const mx = numDim(tSeg.start[0], params) + numDim(tNext.start[0], params);
    const my = numDim(tSeg.start[1], params) + numDim(tNext.start[1], params);
    if (Math.hypot(mx, my) <= 1e-6) return null;
    const angK = Math.atan2(my, mx);
    const expectedK = theta0 + k * dTheta;
    const angDiff = Math.atan2(Math.sin(angK - expectedK), Math.cos(angK - expectedK));
    if (Math.abs(angDiff) > 1e-3) return null;
  }

  const cos0 = Math.cos(theta0);
  const sin0 = Math.sin(theta0);
  const actualTooth0: [number, number][] = [];
  for (let j = 0; j < stride; j++) {
    const px = numDim(segs[j].start[0], params);
    const py = numDim(segs[j].start[1], params);
    actualTooth0.push([px * cos0 + py * sin0, -px * sin0 + py * cos0]);
  }

  const psiPitch = (0.48 * Math.PI) / teeth;
  const inv = (phi: number): number => Math.tan(phi) - phi;
  const clampVal = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

  const tooth0ResidualSq = (alphaDeg: number): number => {
    const alpha = (alphaDeg * Math.PI) / 180;
    const baseR = pitchR * Math.cos(alpha);
    const invAlpha = inv(alpha);
    const psiAt = (r: number): number => {
      const rc = Math.max(baseR, r);
      const phi = Math.acos(clampVal(baseR / rc, -1, 1));
      return psiPitch - invAlpha + inv(phi);
    };
    const midR = 0.5 * (Math.max(tipInR, baseR) + rootOutR);
    const psiRootOut = clampVal(psiAt(rootOutR), 0.16 * dTheta, 0.46 * dTheta);
    const psiMid = clampVal(psiAt(midR), 0.08 * dTheta, psiRootOut - 0.015 * dTheta);
    const psiTipIn = clampVal(psiAt(tipInR), 0.03 * dTheta, psiMid - 0.015 * dTheta);
    const cand: [number, number][] = stride === 6
      ? [
          [rootOutR * Math.cos(-psiRootOut), rootOutR * Math.sin(-psiRootOut)],
          [midR * Math.cos(-psiMid), midR * Math.sin(-psiMid)],
          [tipInR * Math.cos(-psiTipIn), tipInR * Math.sin(-psiTipIn)],
          [tipInR * Math.cos(psiTipIn), tipInR * Math.sin(psiTipIn)],
          [midR * Math.cos(psiMid), midR * Math.sin(psiMid)],
          [rootOutR * Math.cos(psiRootOut), rootOutR * Math.sin(psiRootOut)],
        ]
      : [
          [rootOutR * Math.cos(-psiRootOut), rootOutR * Math.sin(-psiRootOut)],
          [tipInR * Math.cos(-psiTipIn), tipInR * Math.sin(-psiTipIn)],
          [tipInR * Math.cos(psiTipIn), tipInR * Math.sin(psiTipIn)],
          [rootOutR * Math.cos(psiRootOut), rootOutR * Math.sin(psiRootOut)],
        ];
    let errSq = 0;
    for (let j = 0; j < stride; j++) {
      const dx = cand[j][0] - actualTooth0[j][0];
      const dy = cand[j][1] - actualTooth0[j][1];
      errSq += dx * dx + dy * dy;
    }
    return errSq;
  };

  let pressureAngleDeg = 20;
  if (Math.sqrt(tooth0ResidualSq(20)) > 1e-5 * Math.max(1, rootOutR)) {
    let bestGridAlpha = 20;
    let bestGridErr = Infinity;
    for (let s = 0; s <= 120; s++) {
      const a = 5 + s * 0.25;
      const e = tooth0ResidualSq(a);
      if (e < bestGridErr) {
        bestGridErr = e;
        bestGridAlpha = a;
      }
    }
    let lo = Math.max(5, bestGridAlpha - 0.5);
    let hi = Math.min(35, bestGridAlpha + 0.5);
    const gr = (Math.sqrt(5) - 1) / 2;
    let c = hi - gr * (hi - lo);
    let d = lo + gr * (hi - lo);
    let fc = tooth0ResidualSq(c);
    let fd = tooth0ResidualSq(d);
    for (let iter = 0; iter < 50; iter++) {
      if (fc < fd) {
        hi = d;
        d = c;
        fd = fc;
        c = hi - gr * (hi - lo);
        fc = tooth0ResidualSq(c);
      } else {
        lo = c;
        c = d;
        fc = fd;
        d = lo + gr * (hi - lo);
        fd = tooth0ResidualSq(d);
      }
    }
    const fitAlpha = (lo + hi) / 2;
    if (Math.sqrt(tooth0ResidualSq(fitAlpha)) > 1e-3 * Math.max(1, rootOutR)) {
      return null;
    }
    pressureAngleDeg = fitAlpha;
  }

  const rawPhaseDeg = (theta0 * 180) / Math.PI;
  const phaseDeg = canonicalizeDecompiledHalfPeriod(rawPhaseDeg, 360 / teeth, 1e-5);

  return { teeth, mod, rim, pressureAngleDeg, phaseDeg };
}

export function buildReferenceRackPoints(
  teeth: number,
  mod: number,
  baseH: number,
  pressureAngleDeg: number,
  phaseMm: number,
): [number, number][] {
  const p = Math.PI * mod;
  const L = teeth * p;
  const xMin = -L / 2;
  const xMax = L / 2;
  const alpha = (pressureAngleDeg * Math.PI) / 180;
  const tanA = Math.tan(alpha);
  const halfPitch = 0.24 * p;
  const yTip = mod;
  const halfTip = Math.max(0.01 * p, halfPitch - mod * tanA);
  const yValley = Math.max(-1.25 * mod, -(0.47 * p - halfPitch) / tanA);
  const halfRoot = halfPitch - yValley * tanA;
  const yFloor = -1.25 * mod - baseH;
  const tooth0Origin = xMin + 0.5 * p + phaseMm;

  const yAt = (x: number): number => {
    let u = (((x - tooth0Origin) % p) + p) % p;
    if (u > p / 2) u -= p;
    const au = Math.abs(u);
    if (au <= halfTip) return yTip;
    if (au >= halfRoot) return yValley;
    const t = (au - halfTip) / (halfRoot - halfTip);
    return yTip + t * (yValley - yTip);
  };

  const kStart = Math.floor((xMin - tooth0Origin) / p) - 1;
  const kEnd = Math.ceil((xMax - tooth0Origin) / p) + 1;
  const breaks: [number, number][] = [];
  for (let k = kStart; k <= kEnd; k++) {
    const xc = tooth0Origin + k * p;
    breaks.push(
      [xc - halfRoot, yValley],
      [xc - halfTip, yTip],
      [xc + halfTip, yTip],
      [xc + halfRoot, yValley],
    );
  }
  breaks.sort((a, b) => a[0] - b[0]);
  const upper: [number, number][] = [[xMin, yAt(xMin)]];
  for (const [bx, by] of breaks) {
    if (bx <= xMin + 1e-6 || bx >= xMax - 1e-6) continue;
    if (bx - upper[upper.length - 1][0] <= 1e-6) continue;
    upper.push([bx, by]);
  }
  upper.push([xMax, yAt(xMax)]);

  const pts: [number, number][] = [[xMin, yFloor], [xMax, yFloor]];
  for (let i = upper.length - 1; i >= 0; i--) {
    pts.push(upper[i]);
  }
  return pts;
}

export function tryDetectRackPolygon(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): { teeth: number; mod: number; baseH: number; pressureAngleDeg: number; phaseMm: number } | null {
  if (sk.profile !== 'polygon' || sk.closed === false || sk.holes?.length || sk.regions?.length) {
    return null;
  }
  if (sk.points.length < 18) return null;
  const pts: [number, number][] = sk.points.map(([x, y]) => [numDim(x, params), numDim(y, params)]);
  const xMin = pts[0][0];
  const yFloor = pts[0][1];
  const xMax = pts[1][0];
  if (!(xMax > 0 && Math.abs(xMin + xMax) <= 1e-4 && Math.abs(pts[1][1] - yFloor) <= 1e-5)) {
    return null;
  }
  if (Math.abs(pts[2][0] - xMax) > 1e-4 || Math.abs(pts[pts.length - 1][0] - xMin) > 1e-4) {
    return null;
  }
  const upper: [number, number][] = [];
  for (let k = pts.length - 1; k >= 2; k--) {
    upper.push(pts[k]);
  }
  let yTip = -Infinity;
  let yValley = Infinity;
  for (let k = 0; k < upper.length; k++) {
    if (k > 0 && !(upper[k][0] > upper[k - 1][0] + 1e-7)) return null;
    if (upper[k][1] > yTip) yTip = upper[k][1];
    if (upper[k][1] < yValley) yValley = upper[k][1];
  }
  if (!(yTip > 0.05 - 1e-6 && yValley < 0 && yValley > yFloor + 1e-4)) return null;

  const L = xMax - xMin;
  const teeth = Math.round(L / (Math.PI * yTip));
  if (teeth < 4 || teeth > 200) return null;
  const mod = L / (teeth * Math.PI);
  if (mod < 0.05 - 1e-6 || Math.abs(mod - yTip) > 1e-4 * Math.max(1, mod)) return null;

  const baseH = -1.25 * mod - yFloor;
  if (baseH < 0.5 * mod - 1e-4) return null;

  let tanSum = 0;
  let flankCount = 0;
  let fullTipMidX: number | null = null;
  const yTol = 1e-4 * Math.max(1, mod);
  for (let k = 0; k < upper.length - 1; k++) {
    const [x0, y0] = upper[k];
    const [x1, y1] = upper[k + 1];
    const dy = y1 - y0;
    if (Math.abs(y0 - yTip) <= yTol && Math.abs(y1 - yTip) <= yTol && k > 0 && k + 1 < upper.length - 1) {
      if (fullTipMidX === null) fullTipMidX = 0.5 * (x0 + x1);
    } else if (
      (Math.abs(y0 - yValley) <= yTol && Math.abs(y1 - yTip) <= yTol) ||
      (Math.abs(y0 - yTip) <= yTol && Math.abs(y1 - yValley) <= yTol)
    ) {
      tanSum += Math.abs((x1 - x0) / dy);
      flankCount++;
    }
  }
  if (flankCount < 2 || fullTipMidX === null) return null;
  const pressureAngleDeg = (Math.atan(tanSum / flankCount) * 180) / Math.PI;
  if (!(pressureAngleDeg >= 5 - 1e-3 && pressureAngleDeg <= 35 + 1e-3)) return null;
  const cleanPa = Math.abs(pressureAngleDeg - 20) <= 1e-3 ? 20 : pressureAngleDeg;

  const p = Math.PI * mod;
  const rawPhase = fullTipMidX - (xMin + 0.5 * p);
  const phaseMm = canonicalizeDecompiledHalfPeriod(rawPhase, p, 1e-5);

  const candPts = buildReferenceRackPoints(teeth, mod, baseH, cleanPa, phaseMm);
  if (candPts.length !== pts.length) return null;
  const ptTol = 1e-3 * Math.max(1, mod);
  for (let k = 0; k < pts.length; k++) {
    if (Math.hypot(candPts[k][0] - pts[k][0], candPts[k][1] - pts[k][1]) > ptTol) {
      return null;
    }
  }
  return { teeth, mod, baseH, pressureAngleDeg: cleanPa, phaseMm };
}

export function buildStrutXAxisDecomp(u: readonly [number, number, number]): [number, number, number] {
  const xy = Math.hypot(u[0], u[1]);
  if (xy > 1e-6) {
    return [-u[1] / xy, u[0] / xy, 0];
  }
  return [1, 0, 0];
}

export function tryDetectRectHoleWall(
  sk: Extract<SketchNode, { profile: 'rectangle' }>,
  w: number,
  h: number,
  params: Readonly<Record<string, number>>,
): number | null {
  if (!sk.holes || sk.holes.length !== 1 || sk.holes[0].length !== 4) return null;
  const hole = sk.holes[0];
  if (hole.some((s) => s.kind !== 'line')) return null;
  const xs = hole.map((s) => numDim(s.start[0], params));
  const ys = hole.map((s) => numDim(s.start[1], params));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  if (Math.abs(minX + maxX) > 1e-4 || Math.abs(minY + maxY) > 1e-4) return null;
  const wallX = (w - (maxX - minX)) / 2;
  const wallY = (h - (maxY - minY)) / 2;
  if (!(wallX > 0 && Math.abs(wallX - wallY) <= 1e-4)) return null;
  const tol = 1e-4;
  for (const s of hole) {
    const px = numDim(s.start[0], params);
    const py = numDim(s.start[1], params);
    if (
      (Math.abs(px - minX) > tol && Math.abs(px - maxX) > tol) ||
      (Math.abs(py - minY) > tol && Math.abs(py - maxY) > tol)
    ) {
      return null;
    }
  }
  return (wallX + wallY) / 2;
}

export function tryDetectStrutExtrude(
  skNode: SketchNode,
  extNode: Extract<ModelNode, { kind: 'extrude' }>,
  height: number,
  rot: readonly [number, number, number],
  at: readonly [number, number, number],
  params: Readonly<Record<string, number>>,
): {
  from: [number, number, number];
  to: [number, number, number];
  r?: number;
  size?: [number, number];
  wall?: number;
  needsTrailingTransform: boolean;
} | null {
  const plane = skNode.plane;
  if (!plane || !(height >= 1e-3) || skNode.regions?.length) return null;
  const nLen = Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]);
  if (!(nLen > 1e-9)) return null;
  const uLocal: [number, number, number] = [
    plane.normal[0] / nLen,
    plane.normal[1] / nLen,
    plane.normal[2] / nLen,
  ];
  const expectedLocalX = buildStrutXAxisDecomp(uLocal);
  const hasStrutTag = extNode.made?.command === 'strut';
  const matchesStrutBasis = vec3Near(plane.xAxis, expectedLocalX, 1e-4);
  if (!matchesStrutBasis) return null;

  let r: number | undefined;
  let size: [number, number] | undefined;
  let wall: number | undefined;

  if (skNode.profile === 'circle') {
    const cx = numDim(skNode.center[0], params);
    const cy = numDim(skNode.center[1], params);
    if (Math.hypot(cx, cy) > 1e-5) return null;
    const outerR = numDim(skNode.radius, params);
    if (!(outerR > 0)) return null;
    if (skNode.holes && skNode.holes.length > 0) {
      const innerR = tryDetectConcentricHoleRadius(skNode, params);
      if (innerR === null || !(outerR - innerR > 0 && innerR >= 0.1 - 1e-4)) return null;
      wall = outerR - innerR;
    } else if (!hasStrutTag && isAxisAlignedNormal(plane)) {
      return null;
    }
    r = outerR;
  } else if (skNode.profile === 'rectangle') {
    const x0 = numDim(skNode.min[0], params);
    const y0 = numDim(skNode.min[1], params);
    const x1 = numDim(skNode.max[0], params);
    const y1 = numDim(skNode.max[1], params);
    if (Math.abs(x0 + x1) > 1e-4 || Math.abs(y0 + y1) > 1e-4) return null;
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    if (!(w > 0 && h > 0)) return null;
    if (skNode.holes && skNode.holes.length > 0) {
      const rectWall = tryDetectRectHoleWall(skNode, w, h, params);
      if (rectWall === null || !(0.5 * Math.min(w, h) - rectWall >= 0.1 - 1e-4)) return null;
      wall = rectWall;
    } else if (!hasStrutTag && isAxisAlignedNormal(plane)) {
      return null;
    }
    size = [w, h];
  } else {
    return null;
  }

  const fromOffset = extNode.from !== undefined ? numDim(extNode.from, params, 0) : 0;
  const fromLocal: [number, number, number] = [
    plane.origin[0] + uLocal[0] * fromOffset,
    plane.origin[1] + uLocal[1] * fromOffset,
    plane.origin[2] + uLocal[2] * fromOffset,
  ];
  const toLocal: [number, number, number] = [
    fromLocal[0] + uLocal[0] * height,
    fromLocal[1] + uLocal[1] * height,
    fromLocal[2] + uLocal[2] * height,
  ];
  const rotFrom = applyEulerRot3(fromLocal, rot);
  const rotTo = applyEulerRot3(toLocal, rot);
  const fromWorld: [number, number, number] = [rotFrom[0] + at[0], rotFrom[1] + at[1], rotFrom[2] + at[2]];
  const toWorld: [number, number, number] = [rotTo[0] + at[0], rotTo[1] + at[1], rotTo[2] + at[2]];

  if (r !== undefined) {
    return { from: fromWorld, to: toWorld, r, ...(wall !== undefined ? { wall } : {}), needsTrailingTransform: false };
  }

  const uWorld = applyEulerRot3(uLocal, rot);
  const xWorld = applyEulerRot3(plane.xAxis, rot);
  const expectedWorldX = buildStrutXAxisDecomp(uWorld);
  const expectedWorldY = cross3(uWorld, expectedWorldX);
  const [w, h] = size!;
  if (
    vec3Near(xWorld, expectedWorldX, 1e-4) ||
    vec3Near(xWorld, [-expectedWorldX[0], -expectedWorldX[1], -expectedWorldX[2]], 1e-4)
  ) {
    return {
      from: fromWorld,
      to: toWorld,
      size: [w, h],
      ...(wall !== undefined ? { wall } : {}),
      needsTrailingTransform: false,
    };
  }
  if (
    vec3Near(xWorld, expectedWorldY, 1e-4) ||
    vec3Near(xWorld, [-expectedWorldY[0], -expectedWorldY[1], -expectedWorldY[2]], 1e-4)
  ) {
    return {
      from: fromWorld,
      to: toWorld,
      size: [h, w],
      ...(wall !== undefined ? { wall } : {}),
      needsTrailingTransform: false,
    };
  }
  return {
    from: fromLocal,
    to: toLocal,
    size: [w, h],
    ...(wall !== undefined ? { wall } : {}),
    needsTrailingTransform: !isZeroVec3(rot) || !isZeroVec3(at),
  };
}
