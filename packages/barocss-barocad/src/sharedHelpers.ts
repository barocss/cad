import type { StudioDoc } from '@barocss/cad-model/doc';
import type { evaluateDoc } from '@barocss/cad-model/engine';

export interface FaceMeshBody {
  readonly mesh: {
    readonly positions: ArrayLike<number>;
    readonly indices: ArrayLike<number>;
    readonly faceOfVertex: ArrayLike<number>;
  };
}

export type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

export type EvaluatedBodies = Extract<ReturnType<typeof evaluateDoc>, { ok: true }>['bodies'];

export type BoundsBox = {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
};

export type BarocadDriveRow = NonNullable<StudioDoc['drives']>['rows'][number];

export function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

export function cross3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function matMul3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export function buildStrutXAxis(u: readonly [number, number, number]): [number, number, number] {
  const xy = Math.hypot(u[0], u[1]);
  if (xy > 1e-6) {
    return [-u[1] / xy, u[0] / xy, 0];
  }
  return [1, 0, 0];
}

export function vec3Near(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  eps = 1e-5,
): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps && Math.abs(a[2] - b[2]) <= eps;
}

export function fmtCurveNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * 1e9) / 1e9;
  return Object.is(r, -0) ? '0' : String(r);
}

export function faceCentroidOfMesh(body: FaceMeshBody, faceIdx: number): [number, number, number] {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (let v = 0; v < fids.length; v++) {
    if (fids[v] !== faceIdx) continue;
    sx += pos[v * 3];
    sy += pos[v * 3 + 1];
    sz += pos[v * 3 + 2];
    count++;
  }
  return count === 0 ? [0, 0, 0] : [sx / count, sy / count, sz / count];
}

export function faceMeshArea(body: FaceMeshBody, faceIdx: number): number {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  const idx = body.mesh.indices;
  let area = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t];
    if (fids[a] !== faceIdx) continue;
    const b = idx[t + 1];
    const c = idx[t + 2];
    const abx = pos[b * 3] - pos[a * 3];
    const aby = pos[b * 3 + 1] - pos[a * 3 + 1];
    const abz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const acx = pos[c * 3] - pos[a * 3];
    const acy = pos[c * 3 + 1] - pos[a * 3 + 1];
    const acz = pos[c * 3 + 2] - pos[a * 3 + 2];
    area += 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
  }
  return area;
}

export function unprojectEnclosureUVToWorld(
  uv: readonly [number, number],
  normal: readonly [number, number, number],
  centroid: readonly [number, number, number],
): [number, number, number] {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (az >= 1 - 1e-6) return [uv[0], uv[1], centroid[2]];
  if (ax >= 1 - 1e-6) return [centroid[0], uv[0], uv[1]];
  if (ay >= 1 - 1e-6) return [uv[0], centroid[1], uv[1]];
  const h = Math.hypot(normal[0], normal[1]);
  const uAxis: [number, number, number] = h > 1e-9 ? [-normal[1] / h, normal[0] / h, 0] : [1, 0, 0];
  const vAxis = cross3(normal, uAxis);
  const d = centroid[0] * normal[0] + centroid[1] * normal[1] + centroid[2] * normal[2];
  return [
    uv[0] * uAxis[0] + uv[1] * vAxis[0] + d * normal[0],
    uv[0] * uAxis[1] + uv[1] * vAxis[1] + d * normal[1],
    uv[0] * uAxis[2] + uv[1] * vAxis[2] + d * normal[2],
  ];
}

export function boxLInfDiff(a: BoundsBox, b: BoundsBox): number {
  return Math.max(
    Math.abs(a.min[0] - b.min[0]),
    Math.abs(a.min[1] - b.min[1]),
    Math.abs(a.min[2] - b.min[2]),
    Math.abs(a.max[0] - b.max[0]),
    Math.abs(a.max[1] - b.max[1]),
    Math.abs(a.max[2] - b.max[2]),
  );
}

/**
 * Splits a top-level comparison expression into `[lhs, op, rhs]`,
 * while rejecting chained or compound expressions.
 */
export function splitTopLevelComparison(raw: string): readonly [string, string, string] | null {
  let paren = 0;
  let bracket = 0;
  const ops: { idx: number; op: string; len: number }[] = [];
  let hasCompoundOrTernary = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (paren === 0 && bracket === 0) {
      const two = raw.slice(i, i + 2);
      if (two === '<=' || two === '>=' || two === '==' || two === '!=') {
        ops.push({ idx: i, op: two, len: 2 });
        i++;
      } else if (two === '&&' || two === '||') {
        hasCompoundOrTernary = true;
        i++;
      } else if (ch === '<' || ch === '>') {
        ops.push({ idx: i, op: ch, len: 1 });
      } else if (ch === '?' || ch === ':' || ch === '=') {
        hasCompoundOrTernary = true;
      }
    }
  }
  if (ops.length > 1 || (ops.length > 0 && hasCompoundOrTernary)) {
    throw new Error(
      `Chained or compound comparison in check "${raw}" is not supported; parenthesize sub-expressions into a single <lhs> <op> <rhs>`,
    );
  }
  if (ops.length === 0) {
    if (hasCompoundOrTernary) {
      throw new Error(
        `Chained or compound comparison in check "${raw}" is not supported; parenthesize sub-expressions into a single <lhs> <op> <rhs>`,
      );
    }
    return null;
  }
  const { idx, op, len } = ops[0];
  const lhs = raw.slice(0, idx).trim();
  const rhs = raw.slice(idx + len).trim();
  return lhs && rhs ? [lhs, op, rhs] : null;
}
