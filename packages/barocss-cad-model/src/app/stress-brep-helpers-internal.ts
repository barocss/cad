import { evaluateCadPart, type Brep } from '@barocss/cad';

/** Shared prismatic box builder for `@barocss/cad-model` stress-suite benchmarks. */
export function makeStressBoxBrep(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z0: number,
  z1: number,
): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

/** Shared cylindrical solid builder for `@barocss/cad-model` stress-suite benchmarks. */
export function makeStressCylBrep(
  id: string,
  cx: number,
  cy: number,
  r: number,
  z0: number,
  z1: number,
): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}
