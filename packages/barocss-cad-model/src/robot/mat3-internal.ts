/** Internal 3x3 rotation/transform matrix helpers shared across `@barocss/cad-model` robot & assembly modules. */
export type RobotMat3 = [number, number, number, number, number, number, number, number, number];
export type RobotV3 = [number, number, number];

export function mulMat3(a: readonly number[], b: readonly number[]): RobotMat3 {
  const r = new Array<number>(9).fill(0) as RobotMat3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) {
        r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
      }
    }
  }
  return r;
}

export function applyMat3(m: readonly number[], v: readonly number[]): RobotV3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function unitV3(v: readonly [number, number, number]): RobotV3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}
