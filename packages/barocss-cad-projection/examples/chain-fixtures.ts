import {
  brepMassProperties, checkBrep, evaluateCadPart, evaluateSurface, evaluateSurfaceCurvature, faceGeometry, massPropertiesOf, surfaceDomain, tessellateBrep,
  type Brep, type CadPartFeature, type Point,
} from '@barocss/cad';
import type { ProjectionCamera, ProjectionFillSelection } from '../src/index.js';

export const chainCaseIds = ['extrude-hole-fillet', 'boolean-fillet', 'loft-rotate', 'sweep-rotate'] as const;
export type ChainCaseId = typeof chainCaseIds[number];
export interface ChainInvalidCase { id: string; features: CadPartFeature[]; expectedCategory: 'PARAMETER' | 'INPUT'; messagePattern: string }
interface CylinderProof { face: string; name: string; radius: number; axis: Point; center: Point }
interface SurfaceProof { face: string; point: Point; residual: number; principalMagnitudes?: number[] }
export interface ChainCase {
  id: ChainCaseId; brep: Brep; camera: ProjectionCamera; fillSelections: ProjectionFillSelection[];
  metadata: {
    features: CadPartFeature[]; route: { api: 'evaluateCadPart'; authoredKinds: string[]; finalKind: string; representation: string };
    nativeCheck: ReturnType<typeof checkBrep>; expectedVolume: number; volumeFormula: string; actualVolume: number; volumeTolerance: number; massMethod: string; featureVolume: number; featureMassMethod: string;
    expectedGenus: 0 | 1; actualNames: { faces: string[]; edges: string[] }; changedFaceIds: string[]; changedFaceNames: string[]; fillMode: 'changed-native-faces' | 'whole-result';
    bounds: { expectedMin: Point; expectedMax: Point; actualMin: Point; actualMax: Point; measurementQuality: 32; oracle: string };
    geometryProof: {
      cylinders: CylinderProof[];
      torus?: { center: Point; majorRadius: 4; minorRadius: 2; samples: SurfaceProof[] };
      placement?: { matrix: readonly number[]; offset: Point; pivot: Point; namesPreserved: true; idsPreserved: true; beforeBrep: Brep; samples: { face: string; u: number; v: number; before: Point; actual: Point; expected: Point }[] };
      loft?: { face: string; before: Point; after: Point }[];
      sweep?: { solidCrossSection: true; radius: 2; bendRadius: 8; bendCenter: Point; samples: SurfaceProof[] };
    };
    profile: NonNullable<ReturnType<typeof evaluateCadPart>['profile']>; inputUnchanged: boolean; invalidCases: ChainInvalidCase[]; notes: string[];
  };
}
const doc = (features: CadPartFeature[]) => ({ format: 'barocss-cad-part' as const, version: 1 as const, units: 'mm' as const, parameters: {}, features });
const camera = (): ProjectionCamera => ({ position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
const placement: Extract<CadPartFeature, { kind: 'rotate' }> = { id: 'r', kind: 'rotate', target: 'L', axis: 'x', angle: 90, pivot: [1, 2, 3] };
const T = (point: Point): Point => [point[0], 5 - point[2], point[1] + 1];
export function chainFeatures(id: ChainCaseId): CadPartFeature[] {
  if (id === 'extrude-hole-fillet') return [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] }, { id: 'plate', kind: 'extrude', sketch: 's', height: 8 },
    { id: 'bore', kind: 'hole', target: 'plate', center: [15, 20], radius: 4 }, { id: 'round', kind: 'fillet', target: 'bore', edges: ['plate.side0|plate.side1'], radius: 5 },
  ];
  if (id === 'boolean-fillet') return [
    { id: 'p', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] }, { id: 'e', kind: 'extrude', sketch: 'p', height: 8 },
    { id: 'c', kind: 'sketch', profile: 'circle', center: [20, 20], radius: 6 }, { id: 'b', kind: 'extrude', sketch: 'c', from: 8, height: 10 },
    { id: 'u', kind: 'union', target: 'e', tool: 'b' }, { id: 'f', kind: 'fillet', target: 'u', edges: ['b.side0#1|b.top'], radius: 2 },
  ];
  if (id === 'loft-rotate') return [
    { id: 'a', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] }, { id: 'b', kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] },
    { id: 'L', kind: 'loft', sections: [{ sketch: 'a', z: 0 }, { sketch: 'b', z: 12 }] }, placement,
  ];
  if (id === 'sweep-rotate') return [
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2 }, { id: 'w', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 10 }, { kind: 'bend', radius: 8, angle: 90, toward: 'x' }, { kind: 'straight', length: 10 }] }, { ...placement, target: 'w' },
  ];
  throw new Error(`Unknown native chain ${String(id)}.`);
}
export function chainInvalidCases(id: ChainCaseId): ChainInvalidCase[] {
  const features = chainFeatures(id);
  if (id === 'extrude-hole-fillet' || id === 'boolean-fillet') return [{ id: `${id}-zero-radius`, features: features.map(feature => feature.kind === 'fillet' ? { ...feature, radius: 0 } : feature), expectedCategory: 'PARAMETER', messagePattern: 'radius must be positive' }];
  if (id === 'loft-rotate') return [{ id: 'loft-one-section-before-rotate', features: features.map(feature => feature.kind === 'loft' ? { ...feature, sections: feature.sections.slice(0, 1) } : feature), expectedCategory: 'INPUT', messagePattern: 'sections must list 2 to 512' }];
  return [{ id: 'sweep-axis-crossing-before-rotate', features: features.map(feature => feature.kind === 'sweep' ? { ...feature, path: [{ kind: 'straight', length: 10 }, { kind: 'bend', radius: 1, angle: 90, toward: 'x' }, { kind: 'straight', length: 10 }] } : feature), expectedCategory: 'PARAMETER', messagePattern: 'crosses or touches the bend.s axis' }];
}
const pointError = (a: Point, b: Point) => Math.hypot(...a.map((value, k) => value - b[k]));
function cylinderProof(brep: Brep): CylinderProof[] {
  return brep.faces.flatMap(face => { const geometry = faceGeometry(face); return geometry.kind === 'cylinder' ? [{ face: face.id, name: face.name ?? face.id, radius: geometry.r, axis: geometry.a, center: geometry.c }] : []; });
}
function requireCylinder(proofs: CylinderProof[], radius: number, axis: Point, line: Point, names: RegExp): void {
  const selected = proofs.filter(proof => names.test(proof.name));
  if (!selected.length) throw new Error('The actual native cylinder support is missing.');
  for (const proof of selected) {
    const delta = proof.center.map((value, k) => value - line[k]), along = delta.reduce((sum, value, k) => sum + value * axis[k], 0);
    if (Math.abs(proof.radius - radius) > 1e-8 || Math.abs(Math.abs(proof.axis.reduce((sum, value, k) => sum + value * axis[k], 0)) - 1) > 1e-8 || Math.hypot(...delta.map((value, k) => value - along * axis[k])) > 1e-8) throw new Error('Actual native cylinder parameters differ from the analytic chain oracle.');
  }
}

/** Four admitted authored chains. Native material is checked before projection. */
export function buildChainCase(id: ChainCaseId): ChainCase {
  const features = chainFeatures(id), beforeFeatures = JSON.stringify(features), prefix = evaluateCadPart(doc(features.slice(0, -1))), snapshot = evaluateCadPart(doc(features), undefined, { profile: true });
  if (prefix.outputs.length !== 1 || snapshot.outputs.length !== 1) throw new Error(`${id}: expected one actual source and final solid.`);
  const previous = prefix.outputs[0].brep, beforeBrep = JSON.stringify(previous), output = snapshot.outputs[0], brep = output.brep, nativeCheck = checkBrep(brep), expectedGenus = id === 'extrude-hole-fillet' ? 1 : 0;
  if (!nativeCheck.valid || brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.shells.length !== 1 || !brep.shells[0].closed || nativeCheck.topology[0]?.genus !== expectedGenus) throw new Error(`${id}: native material or topology differs from the chain oracle.`);
  const expectedVolume = id === 'extrude-hole-fillet' ? 19000 - 78 * Math.PI : id === 'boolean-fillet' ? 12800 + 360 * Math.PI - 2 * Math.PI * (4 * (4 - Math.PI) + 8 / 6) : id === 'loft-rotate' ? 2800 : 4 * Math.PI * (20 + 4 * Math.PI);
  const volumeFormula = id === 'extrude-hole-fillet' ? '60*40*8-pi*4^2*8-(5^2-pi*5^2/4)*8' : id === 'boolean-fillet' ? '12800+360*pi-2*pi*(4*(4-pi)+8/6)' : id === 'loft-rotate' ? '12/3*(400+100+200)' : '4*pi*(20+4*pi)';
  const mass = brepMassProperties(brep, 1), featureMass = massPropertiesOf(output, 1), volumeTolerance = id === 'boolean-fillet' ? expectedVolume * 1e-4 : 1e-7;
  if (![mass.volume, featureMass.volume].every(value => Number.isFinite(value) && value > 0 && Math.abs(value - expectedVolume) <= volumeTolerance)) throw new Error(`${id}: native volume differs from its independent analytic oracle.`);
  const actualNames = { faces: brep.faces.map(face => face.name ?? ''), edges: brep.edges.map(edge => edge.name ?? '') };
  if (Object.values(actualNames).some(names => names.some(name => !name) || new Set(names).size !== names.length)) throw new Error(`${id}: native names are missing or ambiguous.`);
  const changed = brep.faces.filter(face => id === 'extrude-hole-fillet' ? face.name?.startsWith('round.') : id === 'boolean-fillet' ? face.name?.startsWith('f.face') : false);
  const geometryProof: ChainCase['metadata']['geometryProof'] = { cylinders: cylinderProof(brep) };
  if (id === 'extrude-hole-fillet') {
    requireCylinder(geometryProof.cylinders, 5, [0, 0, 1], [55, 5, 0], /^round\./);
    requireCylinder(geometryProof.cylinders, 4, [0, 0, 1], [15, 20, 0], /^bore\./);
    if (!changed.length) throw new Error('The actual corner finish has no selectable native face.');
  } else if (id === 'boolean-fillet') {
    if (previous.edges.filter(edge => edge.name === 'b.side0#1|b.top').length !== 1 || !changed.length) throw new Error('The actual authored boss rim or finish face is missing.');
    const samples: SurfaceProof[] = [];
    for (const face of changed) {
      if (face.surface.kind !== 'surface') throw new Error('The native boss round must have parametric support.');
      const domain = surfaceDomain(face.surface);
      for (const u of [.23, .47, .71]) for (const v of [.19, .43, .79]) {
        const U = domain.u[0] + u * (domain.u[1] - domain.u[0]), V = domain.v[0] + v * (domain.v[1] - domain.v[0]), point = evaluateSurface(face.surface, U, V), rho = Math.hypot(point[0] - 20, point[1] - 20), residual = (rho - 4) ** 2 + (point[2] - 16) ** 2 - 4;
        if (!Number.isFinite(residual) || Math.abs(residual) > 1e-8 || rho < 4 - 1e-8 || rho > 6 + 1e-8 || point[2] < 16 - 1e-8 || point[2] > 18 + 1e-8) throw new Error('The actual finish support is not the expected radius-2 quarter torus.');
        const principalMagnitudes = evaluateSurfaceCurvature(face.surface, U, V).principalCurvaturesPer.map(Math.abs).sort((a, b) => a - b), expected = [(rho - 4) / (2 * rho), .5];
        if (principalMagnitudes.some((value, k) => Math.abs(value - expected[k]) > 1e-6)) throw new Error('The native finishing curvature differs from the quarter-torus oracle.');
        samples.push({ face: face.id, point, residual, principalMagnitudes });
      }
    }
    geometryProof.torus = { center: [20, 20, 16], majorRadius: 4, minorRadius: 2, samples };
  } else {
    const samples: NonNullable<ChainCase['metadata']['geometryProof']['placement']>['samples'] = [];
    for (const face of previous.faces) {
      const moved = brep.faces.find(candidate => candidate.id === face.id);
      if (!moved || moved.name !== face.name || face.surface.kind !== 'surface' || moved.surface.kind !== 'surface') throw new Error('The actual rigid placement lost a native surface identity.');
      const domain = surfaceDomain(face.surface);
      for (const [u, v] of [[.23, .37], [.61, .73]]) {
        const U = domain.u[0] + u * (domain.u[1] - domain.u[0]), V = domain.v[0] + v * (domain.v[1] - domain.v[0]), point = evaluateSurface(face.surface, U, V), actual = evaluateSurface(moved.surface, U, V), expected = T(point);
        if (pointError(actual, expected) > 1e-9) throw new Error('The native surface does not follow the exact pivoted X-quarter-turn.');
        samples.push({ face: face.id, u: U, v: V, before: point, actual, expected });
      }
    }
    if (previous.edges.some(edge => !brep.edges.some(candidate => candidate.id === edge.id && candidate.name === edge.name))) throw new Error('The rigid placement lost an actual native edge identity.');
    geometryProof.placement = { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [0, 5, 1], pivot: [1, 2, 3], namesPreserved: true, idsPreserved: true, beforeBrep: previous, samples };
    if (id === 'loft-rotate') geometryProof.loft = previous.faces.filter(face => face.name?.includes('.side')).map(face => {
      if (face.surface.kind !== 'surface') throw new Error('Expected the native loft side surface.');
      const d = surfaceDomain(face.surface), point = evaluateSurface(face.surface, (d.u[0] + d.u[1]) / 2, (d.v[0] + d.v[1]) / 2);
      if (Math.abs(point[2] - 6) > 1e-9 || Math.abs(Math.max(Math.abs(point[0]), Math.abs(point[1])) - 7.5) > 1e-9) throw new Error('Actual loft middle section differs from the frustum oracle.');
      return { face: face.id, before: point, after: T(point) };
    });
    else {
      const cylinders = cylinderProof(previous); requireCylinder(cylinders, 2, [0, 0, 1], [0, 0, 0], /^w\.s0\./); requireCylinder(cylinders, 2, [1, 0, 0], [0, 0, 18], /^w\.s2\./);
      const bendSamples: SurfaceProof[] = [];
      for (const face of previous.faces.filter(face => face.name?.startsWith('w.s1.'))) {
        if (face.surface.kind !== 'surface') throw new Error('Expected the actual native bend support.');
        const d = surfaceDomain(face.surface);
        for (const u of [.23, .67]) for (const v of [.31, .79]) {
          const point = evaluateSurface(face.surface, d.u[0] + u * (d.u[1] - d.u[0]), d.v[0] + v * (d.v[1] - d.v[0])), residual = (Math.hypot(point[0] - 8, point[2] - 10) - 8) ** 2 + point[1] ** 2 - 4;
          if (!Number.isFinite(residual) || Math.abs(residual) > 1e-8 || point[0] > 8 + 1e-8 || point[2] < 10 - 1e-8) throw new Error('The native swept bend differs from its radius-8/radius-2 torus oracle.');
          bendSamples.push({ face: face.id, point, residual });
        }
      }
      if (!bendSamples.length) throw new Error('The native sweep has no actual curved bend support.');
      geometryProof.sweep = { solidCrossSection: true, radius: 2, bendRadius: 8, bendCenter: [8, 0, 10], samples: bendSamples };
    }
  }
  const expectedMin: Point = id === 'loft-rotate' ? [-10, -7, -9] : id === 'sweep-rotate' ? [-2, -15, -1] : [0, 0, 0], expectedMax: Point = id === 'extrude-hole-fillet' ? [60, 40, 8] : id === 'boolean-fillet' ? [40, 40, 18] : id === 'loft-rotate' ? [10, 5, 11] : [18, 5, 3];
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 32 }), actualMin: Point = [Infinity, Infinity, Infinity], actualMax: Point = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) { const k = i % 3; actualMin[k] = Math.min(actualMin[k], mesh.positions[i]); actualMax[k] = Math.max(actualMax[k], mesh.positions[i]); }
  if (pointError(actualMin, expectedMin) > 1e-8 || pointError(actualMax, expectedMax) > 1e-8) throw new Error(`${id}: native bounds differ from the analytic supports and flat-cap oracle.`);
  const inputUnchanged = JSON.stringify(features) === beforeFeatures && JSON.stringify(previous) === beforeBrep;
  if (!inputUnchanged) throw new Error(`${id}: native evaluation mutated its source.`);
  const fillSelections = changed.length ? changed.map(face => ({ bodyIndex: 0, face: face.id, color: '#fed7aa' })) : [{ bodyIndex: 0, color: id === 'loft-rotate' ? '#dcfce7' : '#dbeafe' }];
  return { id, brep, camera: camera(), fillSelections, metadata: {
    features, route: { api: 'evaluateCadPart', authoredKinds: [...new Set(features.filter(feature => feature.kind !== 'sketch').map(feature => feature.kind))], finalKind: features.at(-1)!.kind, representation: output.representation }, nativeCheck, expectedVolume, volumeFormula, actualVolume: mass.volume, volumeTolerance, massMethod: mass.method, featureVolume: featureMass.volume, featureMassMethod: featureMass.method, expectedGenus, actualNames,
    changedFaceIds: changed.map(face => face.id), changedFaceNames: changed.map(face => face.name!), fillMode: changed.length ? 'changed-native-faces' : 'whole-result', bounds: { expectedMin, expectedMax, actualMin, actualMax, measurementQuality: 32, oracle: 'Analytic native supports and flat caps; tessellation bounds are a cross-check.' }, geometryProof, profile: snapshot.profile!, inputUnchanged, invalidCases: chainInvalidCases(id),
    notes: ['Each result is evaluated from the complete authored native chain; no display or lower-level proxy body replaces it.', 'Native names, topology, material, support parameters and the independent volume are checked before projection.', 'Only verified finishing faces are called changed; rigid placements use an explicitly selected whole-result fill.', 'The sweep case has a solid circular section, not a hollow tube. Surface samples and display tessellation are not a global exactness certificate.', 'The camera is unchanged; the example runner hides hidden lines. These four cases do not qualify arbitrary feature combinations.'],
  } };
}
