import { prepareCamera } from '@barocss/gpu';
import type { MeshCamera } from '@barocss/gpu';

type Vec3 = [number, number, number];
interface ScreenTriangleIntersection { fraction: number; barycentric: Vec3 }

function checkRay(value: unknown, errorPrefix: string, message: string): asserts value {
  if (!value) throw new RangeError(errorPrefix + message);
}

function finiteRay(value: number, errorPrefix: string): number {
  checkRay(Number.isFinite(value), errorPrefix, 'numeric intermediate is not finite');
  return value;
}

function subtractVec3(a: Vec3, b: Vec3, errorPrefix: string): Vec3 {
  return [
    finiteRay(a[0] - b[0], errorPrefix),
    finiteRay(a[1] - b[1], errorPrefix),
    finiteRay(a[2] - b[2], errorPrefix),
  ];
}

function crossVec3(a: Vec3, b: Vec3, errorPrefix: string): Vec3 {
  return [
    finiteRay(finiteRay(a[1] * b[2], errorPrefix) - finiteRay(a[2] * b[1], errorPrefix), errorPrefix),
    finiteRay(finiteRay(a[2] * b[0], errorPrefix) - finiteRay(a[0] * b[2], errorPrefix), errorPrefix),
    finiteRay(finiteRay(a[0] * b[1], errorPrefix) - finiteRay(a[1] * b[0], errorPrefix), errorPrefix),
  ];
}

function dotVec3(a: Vec3, b: Vec3, errorPrefix: string): number {
  return finiteRay(
    finiteRay(finiteRay(a[0] * b[0], errorPrefix) + finiteRay(a[1] * b[1], errorPrefix), errorPrefix)
      + finiteRay(a[2] * b[2], errorPrefix),
    errorPrefix,
  );
}

function normVec3(value: Vec3, errorPrefix: string): number {
  return finiteRay(Math.hypot(value[0], value[1], value[2]), errorPrefix);
}

function multiplyMat4(a: ArrayLike<number>, b: ArrayLike<number>, errorPrefix: string): number[] {
  const result = new Array<number>(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let value = 0;
      for (let k = 0; k < 4; k++) {
        value = finiteRay(value + finiteRay(a[k * 4 + row] * b[column * 4 + k], errorPrefix), errorPrefix);
      }
      result[column * 4 + row] = value;
    }
  }
  return result;
}

function inverseMat4(matrix: number[], errorPrefix: string): number[] {
  const rows = Array.from({ length: 4 }, (_, row) => [
    ...[0, 1, 2, 3].map(column => matrix[column * 4 + row]),
    ...[0, 1, 2, 3].map(column => column === row ? 1 : 0),
  ]);
  const scales = rows.map(row => finiteRay(Math.max(...row.slice(0, 4).map(Math.abs)), errorPrefix));
  checkRay(scales.every(scale => scale > 0), errorPrefix, 'camera matrix has a zero row scale');
  for (let column = 0; column < 4; column++) {
    let selected = column;
    let greatest = -1;
    for (let row = column; row < 4; row++) {
      const ratio = finiteRay(Math.abs(rows[row][column]) / scales[row], errorPrefix);
      if (ratio > greatest) { greatest = ratio; selected = row; }
    }
    checkRay(greatest > 1e-12, errorPrefix, 'camera inversion pivot ratio is unsafe');
    [rows[column], rows[selected]] = [rows[selected], rows[column]];
    [scales[column], scales[selected]] = [scales[selected], scales[column]];
    const pivot = rows[column][column];
    for (let index = 0; index < 8; index++) {
      rows[column][index] = finiteRay(rows[column][index] / pivot, errorPrefix);
    }
    for (let row = 0; row < 4; row++) {
      if (row === column) continue;
      const factor = rows[row][column];
      for (let index = 0; index < 8; index++) {
        rows[row][index] = finiteRay(
          rows[row][index] - finiteRay(factor * rows[column][index], errorPrefix),
          errorPrefix,
        );
      }
    }
  }
  const result = Array.from({ length: 16 }, (_, index) => rows[index % 4][4 + Math.floor(index / 4)]);
  const reconstructed = multiplyMat4(matrix, result, errorPrefix);
  const residual = finiteRay(
    Math.max(...reconstructed.map((value, index) => Math.abs(finiteRay(value - (index % 5 === 0 ? 1 : 0), errorPrefix)))),
    errorPrefix,
  );
  checkRay(residual <= 1e-7, errorPrefix, 'camera inverse residual exceeds1e-7');
  return result;
}

function unprojectPoint(matrix: number[], x: number, y: number, z: number, errorPrefix: string): Vec3 {
  const clip = [x, y, z, 1];
  const homogeneous = [0, 1, 2, 3].map(row => {
    let value = 0;
    for (let column = 0; column < 4; column++) {
      value = finiteRay(value + finiteRay(matrix[column * 4 + row] * clip[column], errorPrefix), errorPrefix);
    }
    return value;
  });
  const scale = finiteRay(Math.max(...homogeneous.map(Math.abs)), errorPrefix);
  checkRay(
    scale > 0 && Math.abs(homogeneous[3]) > finiteRay(1e-12 * scale, errorPrefix),
    errorPrefix,
    'unprojection homogeneous divisor is unsafe',
  );
  return homogeneous.slice(0, 3).map(value => finiteRay(value / homogeneous[3], errorPrefix)) as Vec3;
}

function intersectRayTriangleDetail(
  origin: Vec3,
  direction: Vec3,
  directionNorm: number,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  errorPrefix: string,
): ScreenTriangleIntersection | null {
  const edge1 = subtractVec3(b, a, errorPrefix);
  const edge2 = subtractVec3(c, a, errorPrefix);
  const firstNorm = normVec3(edge1, errorPrefix);
  const secondNorm = normVec3(edge2, errorPrefix);
  if (firstNorm === 0 || secondNorm === 0) return null;
  const p = crossVec3(direction, edge2, errorPrefix);
  const determinant = dotVec3(edge1, p, errorPrefix);
  const parallelLimit = finiteRay(
    finiteRay(finiteRay(1e-12 * firstNorm, errorPrefix) * secondNorm, errorPrefix) * directionNorm,
    errorPrefix,
  );
  if (Math.abs(determinant) <= parallelLimit) return null;
  const offset = subtractVec3(origin, a, errorPrefix);
  const u = finiteRay(dotVec3(offset, p, errorPrefix) / determinant, errorPrefix);
  if (u < 0 || u > 1) return null;
  const q = crossVec3(offset, edge1, errorPrefix);
  const v = finiteRay(dotVec3(direction, q, errorPrefix) / determinant, errorPrefix);
  if (v < 0 || finiteRay(u + v, errorPrefix) > 1) return null;
  const fraction = finiteRay(dotVec3(edge2, q, errorPrefix) / determinant, errorPrefix);
  if (fraction < 0 || fraction > 1) return null;
  return { fraction, barycentric: [finiteRay(1 - finiteRay(u + v, errorPrefix), errorPrefix), u, v] };
}

/** Shared1063 arithmetic; callers retain their own input and candidate policies. */
export function prepareScreenTriangleRay(query: { xCss: number; yCss: number }, camera: MeshCamera,
  backingWidth: number, backingHeight: number, cssWidth: number, cssHeight: number,
  errorPrefix: string): {
    finite(value: number): number;
    intersection(a: Vec3, b: Vec3, c: Vec3): number | null;
    intersectionDetail(a: Vec3, b: Vec3, c: Vec3): ScreenTriangleIntersection | null;
    observation(fraction: number): { displayPositionScene: Vec3; depthScene: number };
  } {
  const finite = (value: number): number => finiteRay(value, errorPrefix);
  const prepared = prepareCamera(camera, finite(backingWidth / backingHeight));
  const inverted = inverseMat4(multiplyMat4(prepared.projection, prepared.view, errorPrefix), errorPrefix);
  const x = finite(finite(2 * query.xCss / cssWidth) - 1);
  const y = finite(1 - finite(2 * query.yCss / cssHeight));
  const near = unprojectPoint(inverted, x, y, -1, errorPrefix);
  const far = unprojectPoint(inverted, x, y, 1, errorPrefix);
  const direction = subtractVec3(far, near, errorPrefix);
  const directionNorm = normVec3(direction, errorPrefix);
  checkRay(directionNorm > 0, errorPrefix, 'near/far segment has represented zero norm');
  return {
    finite,
    intersection: (a, b, c) => intersectRayTriangleDetail(near, direction, directionNorm, a, b, c, errorPrefix)?.fraction ?? null,
    intersectionDetail: (a, b, c) => intersectRayTriangleDetail(near, direction, directionNorm, a, b, c, errorPrefix),
    observation: fraction => {
      const displayPositionScene = near.map((value, axis) => finite(value + finite(fraction * direction[axis]))) as Vec3;
      const view = prepared.view;
      const depthScene = finite(-finite(finite(finite(finite(view[2] * displayPositionScene[0])
        + finite(view[6] * displayPositionScene[1])) + finite(view[10] * displayPositionScene[2])) + view[14]));
      return { displayPositionScene, depthScene };
    },
  };
}
