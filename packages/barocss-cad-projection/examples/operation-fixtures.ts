import {
  brepMassProperties, checkBrep, evaluateCadPart, evaluateSurface, faceGeometry, massPropertiesOf, surfaceDomain,
  type Brep, type CadPartFeature, type Point,
} from '@barocss/cad';
import type { ProjectionCamera, ProjectionFillSelection } from '../src/index.js';

export const operationKinds = ['fillet', 'chamfer', 'loft'] as const;
export type OperationKind = typeof operationKinds[number];
export interface OperationInvalidCase { id: string; features: CadPartFeature[]; expectedCategory: 'PARAMETER' | 'INPUT'; messagePattern: string }
export interface OperationCase {
  id: OperationKind; brep: Brep; camera: ProjectionCamera; fillSelections?: ProjectionFillSelection[];
  metadata: {
    operation: OperationKind; featureId: string; features: CadPartFeature[];
    reference: { file: string; test: string; line: number };
    expectedVolume: number; volumeFormula: string; actualVolume: number; featureVolume: number; volumeTolerance: number;
    massMethod: string; featureMassMethod: string; sourceFamily: string;
    nativeCheck: ReturnType<typeof checkBrep>;
    changedFaceIds: string[]; changedFaceNames: string[];
    changedFaces: { id: string; name: string; kind: 'plane' | 'cylinder' | 'other'; radius?: number; axis?: Point; center?: Point; normal?: Point }[];
    sectionSamples?: { face: string; point: Point; expectedZ: 6; expectedHalfWidth: 7.5 }[];
    invalidCases: OperationInvalidCase[]; notes: string[];
  };
}
const camera = (): ProjectionCamera => ({ position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
function boxFeatures(): CadPartFeature[] {
  return [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] }, { id: 'e', kind: 'extrude', sketch: 's', height: 5 }];
}
export function operationFeatures(kind: OperationKind): CadPartFeature[] {
  if (kind === 'fillet') return [...boxFeatures(), { id: 'f', kind: 'fillet', target: 'e', edges: ['e.side0|e.side1'], radius: 3 }];
  if (kind === 'chamfer') return [...boxFeatures(), { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.side1', 'e.side1|e.side2', 'e.side3|e.top'], distance: 1 }];
  if (kind === 'loft') return [
    { id: 'a', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
    { id: 'b', kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] },
    { id: 'L', kind: 'loft', sections: [{ sketch: 'a', z: 0 }, { sketch: 'b', z: 12 }] },
  ];
  throw new Error(`Unknown operation ${String(kind)}.`);
}
/** Invalid authored operations are evaluated as failures, never as a fallback body. */
export function operationInvalidCases(kind: OperationKind): OperationInvalidCase[] {
  if (kind === 'fillet') return [{ id: 'fillet-zero-radius', features: [...boxFeatures(), { id: 'f', kind: 'fillet', target: 'e', edges: ['e.side0|e.side1'], radius: 0 }], expectedCategory: 'PARAMETER', messagePattern: 'radius' }];
  if (kind === 'chamfer') return [{ id: 'chamfer-zero-distance', features: [...boxFeatures(), { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.side1'], distance: 0 }], expectedCategory: 'PARAMETER', messagePattern: 'distance' }];
  if (kind === 'loft') return [{ id: 'loft-one-section', features: [
    { id: 'a', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] }, { id: 'L', kind: 'loft', sections: [{ sketch: 'a', z: 0 }] },
  ], expectedCategory: 'INPUT', messagePattern: 'sections must list 2 to 512' }];
  throw new Error(`Unknown operation ${String(kind)}.`);
}

/** Actual part-model operations, with independent analytic volume and shape oracles.
 * The fixed orthographic camera is shared with the robot examples; only auto-fit changes.
 */
export function buildOperationCase(kind: OperationKind): OperationCase {
  const features = operationFeatures(kind), snapshot = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  if (snapshot.outputs.length !== 1) throw new Error(`${kind} must produce exactly one native solid.`);
  const output = snapshot.outputs[0], brep = output.brep, nativeCheck = checkBrep(brep);
  if (!nativeCheck.valid || nativeCheck.topology.length !== 1 || nativeCheck.topology[0].genus !== 0 || brep.bodies.some(body => body.kind !== 'solid') || brep.shells.some(shell => !shell.closed)) throw new Error(`${kind}: invalid or open native operation output: ${nativeCheck.issues.join('; ')}`);
  const featureId = kind === 'fillet' ? 'f' : kind === 'chamfer' ? 'c' : 'L';
  const changed = brep.faces.filter(face => kind === 'loft' ? face.name?.startsWith('L.') && face.name.includes('.side') : face.name?.startsWith(`${featureId}.`));
  if (!changed.length) throw new Error(`${kind}: the real operation produced no named changed faces.`);
  const changedFaces = changed.map(face => {
    const geometry = faceGeometry(face);
    return { id: face.id, name: face.name!, kind: geometry.kind,
      ...(geometry.kind === 'cylinder' ? { radius: geometry.r, axis: geometry.a, center: geometry.c } : {}),
      ...(geometry.kind === 'plane' ? { normal: geometry.n } : {}) };
  });
  const expectedVolume = kind === 'fillet' ? 1000 - (9 - 9 * Math.PI / 4) * 5 : kind === 'chamfer' ? 990 : 2800;
  const volumeFormula = kind === 'fillet' ? '20*10*5 - (3^2 - pi*3^2/4)*5'
    : kind === 'chamfer' ? '20*10*5 - 2*(1*1/2)*5 - (1*1/2)*10'
      : '12/3 * (20^2 + 10^2 + sqrt(20^2*10^2))';
  const mass = brepMassProperties(brep, 1), featureMass = massPropertiesOf(output, 1), volumeTolerance = 1e-7;
  if (!(mass.volume > 0) || Math.abs(mass.volume - expectedVolume) > volumeTolerance || Math.abs(featureMass.volume - expectedVolume) > volumeTolerance) throw new Error(`${kind}: actual native volume does not match its independent analytic oracle.`);
  if (kind === 'fillet' && !changedFaces.some(face => face.kind === 'cylinder' && Math.abs(face.radius! - 3) < 1e-10
    && Math.abs(Math.abs(face.axis![2]) - 1) < 1e-10 && Math.hypot(face.center![0] - 17, face.center![1] - 3) < 1e-10)) throw new Error('The fillet must contain its real radius 3 cylindrical surface at the rounded corner.');
  if (kind === 'chamfer' && (changedFaces.length !== 3 || changedFaces.some(face => face.kind !== 'plane'))) throw new Error('The chamfer must contain three real planar bevel faces.');
  const sectionSamples = kind === 'loft' ? changed.map(face => {
    if (face.surface.kind !== 'surface') throw new Error('This native loft must contain parametric side surfaces.');
    const domain = surfaceDomain(face.surface), point = evaluateSurface(face.surface, (domain.u[0] + domain.u[1]) / 2, (domain.v[0] + domain.v[1]) / 2);
    if (Math.abs(point[2] - 6) > 1e-10 || Math.abs(Math.max(Math.abs(point[0]), Math.abs(point[1])) - 7.5) > 1e-10) throw new Error('The actual loft side does not interpolate the expected middle section.');
    return { face: face.id, point, expectedZ: 6 as const, expectedHalfWidth: 7.5 as const };
  }) : undefined;
  const color = kind === 'fillet' ? '#fed7aa' : kind === 'chamfer' ? '#dbeafe' : '#dcfce7';
  return { id: kind, brep, camera: camera(), fillSelections: changed.map(face => ({ bodyIndex: 0, face: face.id, color })), metadata: {
    operation: kind, featureId, features, reference: { file: 'packages/barocss-cad/test/part-model.test.mjs', test: kind === 'loft' ? 'a square frustum' : kind === 'fillet' ? 'fillet of a convex corner' : 'chamfers: two vertical edges and a top edge', line: kind === 'loft' ? 410 : kind === 'fillet' ? 20 : 22 },
    expectedVolume, volumeFormula, actualVolume: mass.volume, featureVolume: featureMass.volume, volumeTolerance,
    massMethod: mass.method, featureMassMethod: featureMass.method, sourceFamily: brep.source.family, nativeCheck,
    changedFaceIds: changed.map(face => face.id), changedFaceNames: changed.map(face => face.name!), changedFaces,
    ...(sectionSamples ? { sectionSamples } : {}), invalidCases: operationInvalidCases(kind),
    notes: ['The native part-model operation is evaluated before projection; no display geometry substitutes for it.',
      'Volume and named-surface checks apply to this admitted fixture only, not every combination of CAD operations.',
      'The camera is unchanged. Hidden-line display is disabled by the example runner. Color selects actual changed native faces.'],
  } };
}
