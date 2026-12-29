import { eulerXYZToMat3, mulMat3, mulMat3Vec3 } from '../compiler/parseHelpers.js';
import { reflectEulerXYZ, reflectVec3, type MirrorPlane } from '../compiler/placeTransforms.js';
import type { Mat3 } from '../compiler/types.js';
import { fmtAngle, fmtVec3, transformSuffix, vec3Near } from './transformFolding.js';

export interface DecompilePlaceItem {
  readonly templateName: string;
  readonly alias: string;
  readonly at: readonly [number, number, number];
  readonly rot: readonly [number, number, number];
  readonly mirrored?: MirrorPlane;
}

interface LogicalPlaceItem {
  readonly templateName: string;
  readonly baseAlias: string;
  readonly at: [number, number, number];
  readonly rot: [number, number, number];
  readonly mirror?: MirrorPlane;
  readonly mirrorKeep?: boolean;
}

function mat3MaxDiff(a: Mat3, b: Mat3): number {
  let max = 0;
  for (let i = 0; i < 9; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > max) max = d;
  }
  return max;
}

function rotEqual(a: readonly [number, number, number], b: readonly [number, number, number], eps = 1e-4): boolean {
  return mat3MaxDiff(eulerXYZToMat3(a), eulerXYZToMat3(b)) <= eps;
}

function axisRotDeg(axis: 'x' | 'y' | 'z', deg: number): [number, number, number] {
  return axis === 'x' ? [deg, 0, 0] : axis === 'y' ? [0, deg, 0] : [0, 0, deg];
}

function extractNumberedPrefix(alias: string): { prefix: string; index: number } | null {
  const m = alias.match(/^(.+)_([1-9]\d*)$/);
  if (!m) return null;
  return { prefix: m[1], index: Number(m[2]) };
}

function mirrorSuffix(mirror?: MirrorPlane, mirrorKeep?: boolean): string {
  if (!mirror) return '';
  return mirrorKeep === false ? ` mirror=${mirror} mirror_keep=false` : ` mirror=${mirror}`;
}

function foldMirroredPairs(items: readonly DecompilePlaceItem[]): LogicalPlaceItem[] {
  const used = new Set<number>();
  const out: LogicalPlaceItem[] = [];
  for (let i = 0; i < items.length; i++) {
    if (used.has(i)) continue;
    const cur = items[i];
    if (!cur.mirrored) {
      let pairIdx = -1;
      for (let j = i + 1; j < items.length; j++) {
        if (used.has(j)) continue;
        const cand = items[j];
        if (!cand.mirrored || cand.templateName !== cur.templateName) continue;
        if (cand.alias !== `${cur.alias}_mirror`) continue;
        const expAt = reflectVec3(cur.at, cand.mirrored);
        const expRot = reflectEulerXYZ(cur.rot, cand.mirrored);
        if (vec3Near(cand.at, expAt, 1e-5) && rotEqual(cand.rot, expRot, 1e-5)) {
          pairIdx = j;
          break;
        }
      }
      if (pairIdx >= 0) {
        const pair = items[pairIdx];
        used.add(i);
        used.add(pairIdx);
        out.push({
          templateName: cur.templateName,
          baseAlias: cur.alias,
          at: [cur.at[0], cur.at[1], cur.at[2]],
          rot: [cur.rot[0], cur.rot[1], cur.rot[2]],
          mirror: pair.mirrored,
          mirrorKeep: true,
        });
        continue;
      }
      used.add(i);
      out.push({
        templateName: cur.templateName,
        baseAlias: cur.alias,
        at: [cur.at[0], cur.at[1], cur.at[2]],
        rot: [cur.rot[0], cur.rot[1], cur.rot[2]],
      });
    } else {
      used.add(i);
      out.push({
        templateName: cur.templateName,
        baseAlias: cur.alias,
        at: reflectVec3(cur.at, cur.mirrored),
        rot: reflectEulerXYZ(cur.rot, cur.mirrored),
        mirror: cur.mirrored,
        mirrorKeep: false,
      });
    }
  }
  return out;
}

function tryDetectLinearRun(run: readonly LogicalPlaceItem[]): string | null {
  if (run.length < 2) return null;
  const p0 = run[0];
  const step: [number, number, number] = [
    run[1].at[0] - p0.at[0],
    run[1].at[1] - p0.at[1],
    run[1].at[2] - p0.at[2],
  ];
  if (Math.hypot(step[0], step[1], step[2]) <= 1e-6) return null;
  for (let k = 0; k < run.length; k++) {
    const expAt: [number, number, number] = [
      p0.at[0] + k * step[0],
      p0.at[1] + k * step[1],
      p0.at[2] + k * step[2],
    ];
    if (!vec3Near(run[k].at, expAt, 1e-5) || !rotEqual(run[k].rot, p0.rot, 1e-5)) return null;
  }
  const head = extractNumberedPrefix(p0.baseAlias)!;
  return `place ${p0.templateName} as ${head.prefix}${transformSuffix([...p0.rot], [...p0.at])} pattern=linear(count=${run.length}, step=${fmtVec3(step)})${mirrorSuffix(p0.mirror, p0.mirrorKeep)}`;
}

function solveCircleCenter2D(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
): [number, number] | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return Number.isFinite(ux) && Number.isFinite(uy) ? [ux, uy] : null;
}

function inferCircularAxisCenter(
  run: readonly LogicalPlaceItem[],
  axis: 'x' | 'y' | 'z',
): { center: [number, number, number]; stepDeg: number } | null {
  if (run.length < 2) return null;
  const p0 = run[0];
  const r0 = eulerXYZToMat3(p0.rot);
  const r1 = eulerXYZToMat3(run[1].rot);
  // Relative rotation dR = R1 * R0^T about `axis`
  const r0T: Mat3 = [r0[0], r0[3], r0[6], r0[1], r0[4], r0[7], r0[2], r0[5], r0[8]];
  const dR = mulMat3(r1, r0T);
  const rawAngleRad =
    axis === 'z'
      ? Math.atan2(dR[3], dR[0])
      : axis === 'y'
        ? Math.atan2(dR[2], dR[0])
        : Math.atan2(dR[7], dR[4]);
  const stepDeg = (rawAngleRad * 180) / Math.PI;
  if (!Number.isFinite(stepDeg) || Math.abs(stepDeg) <= 1e-3 || Math.abs(stepDeg) >= 359.999) return null;
  const expectedDR = eulerXYZToMat3(axisRotDeg(axis, stepDeg));
  if (mat3MaxDiff(dR, expectedDR) > 1e-3) return null;

  const project2 = (p: readonly [number, number, number]): [number, number] =>
    axis === 'z' ? [p[0], p[1]] : axis === 'y' ? [p[0], p[2]] : [p[1], p[2]];
  const candidateCenters: [number, number, number][] = [[0, 0, 0]];
  if (run.length >= 3) {
    const c2 = solveCircleCenter2D(project2(run[0].at), project2(run[1].at), project2(run[2].at));
    if (c2) {
      const c3: [number, number, number] =
        axis === 'z' ? [c2[0], c2[1], 0] : axis === 'y' ? [c2[0], 0, c2[1]] : [0, c2[0], c2[1]];
      if (Math.hypot(c3[0], c3[1], c3[2]) > 1e-4) candidateCenters.push(c3);
    }
  }
  for (const center of candidateCenters) {
    let ok = true;
    for (let k = 0; k < run.length; k++) {
      const aMat = eulerXYZToMat3(axisRotDeg(axis, k * stepDeg));
      const rel0: [number, number, number] = [
        p0.at[0] - center[0],
        p0.at[1] - center[1],
        p0.at[2] - center[2],
      ];
      const rotRel = mulMat3Vec3(aMat, rel0);
      const expAt: [number, number, number] = [
        center[0] + rotRel[0],
        center[1] + rotRel[1],
        center[2] + rotRel[2],
      ];
      if (!vec3Near(run[k].at, expAt, 1e-3) || mat3MaxDiff(eulerXYZToMat3(run[k].rot), mulMat3(aMat, r0)) > 1e-3) {
        ok = false;
        break;
      }
    }
    if (ok) return { center, stepDeg };
  }
  return null;
}

function tryDetectCircularRun(run: readonly LogicalPlaceItem[]): string | null {
  if (run.length < 2) return null;
  const p0 = run[0];
  for (const axis of ['z', 'x', 'y'] as const) {
    const fit = inferCircularAxisCenter(run, axis);
    if (!fit) continue;
    const isFull = Math.abs(Math.abs(fit.stepDeg * run.length) - 360) <= 1e-3;
    const span = isFull ? (fit.stepDeg >= 0 ? 360 : -360) : Math.round(fit.stepDeg * (run.length - 1) * 1e6) / 1e6;
    const args = [`count=${run.length}`];
    if (axis !== 'z') args.push(`axis=${axis}`);
    if (Math.abs(span - 360) > 1e-6) args.push(`span=${fmtAngle(span)}`);
    if (Math.hypot(fit.center[0], fit.center[1], fit.center[2]) > 1e-4) args.push(`center=${fmtVec3(fit.center)}`);
    const head = extractNumberedPrefix(p0.baseAlias)!;
    return `place ${p0.templateName} as ${head.prefix}${transformSuffix([...p0.rot], [...p0.at])} pattern=circular(${args.join(', ')})${mirrorSuffix(p0.mirror, p0.mirrorKeep)}`;
  }
  return null;
}

/**
 * Formats sibling `place` instances cleanly, collapsing mirrored pairs and linear/circular
 * progressions into idiomatic `place ... pattern=... mirror=...` statements for lossless round-trip.
 */
export function formatDecompiledPlacements(items: readonly DecompilePlaceItem[]): string[] {
  const logical = foldMirroredPairs(items);
  const lines: string[] = [];
  let i = 0;
  while (i < logical.length) {
    const head = logical[i];
    const parsed = extractNumberedPrefix(head.baseAlias);
    if (parsed && parsed.index === 1) {
      let j = i + 1;
      while (j < logical.length) {
        const next = logical[j];
        const nextParsed = extractNumberedPrefix(next.baseAlias);
        if (
          !nextParsed ||
          nextParsed.prefix !== parsed.prefix ||
          nextParsed.index !== j - i + 1 ||
          next.templateName !== head.templateName ||
          next.mirror !== head.mirror ||
          next.mirrorKeep !== head.mirrorKeep
        ) {
          break;
        }
        j++;
      }
      const run = logical.slice(i, j);
      const compact = tryDetectLinearRun(run) ?? tryDetectCircularRun(run);
      if (compact) {
        lines.push(compact);
        i = j;
        continue;
      }
    }
    lines.push(
      `place ${head.templateName} as ${head.baseAlias}${transformSuffix([...head.rot], [...head.at])}${mirrorSuffix(head.mirror, head.mirrorKeep)}`,
    );
    i++;
  }
  return lines;
}
