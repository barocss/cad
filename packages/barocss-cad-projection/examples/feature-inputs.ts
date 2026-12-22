import type { CadPartDocument, CadPartFeature } from '@barocss/cad';

export const featureCaseIds = ['mirror', 'scale', 'linear-pattern-touching', 'linear-feature-pattern', 'rectangular-feature-pattern', 'offset-face', 'replace-face', 'delete-face-heal-bore'] as const;
export type FeatureCaseId = typeof featureCaseIds[number];
export const featureGroups = ['placement', 'pattern', 'face-edit'] as const;
export type FeatureGroup = typeof featureGroups[number];
export function featureGroup(id: FeatureCaseId): FeatureGroup { return id === 'mirror' || id === 'scale' ? 'placement' : id.includes('pattern') ? 'pattern' : 'face-edit'; }
/** Literal authored inputs copied from the admitted kernel test fixtures. */
export function featureInput(id: FeatureCaseId): CadPartDocument {
  const features: CadPartFeature[] = id === 'mirror' ? [
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[0, 0], [10, 0], [10, 5], [5, 10], [0, 10]] },
    { id: 'a', kind: 'extrude', sketch: 's', height: 3 },
    { id: 'm', kind: 'mirror', target: 'a', plane: 'yz', keep: true },
  ] : id === 'scale' ? [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'a', kind: 'extrude', sketch: 's', height: 5 },
    { id: 'k', kind: 'scale', target: 'a', factor: 2 },
    { id: 't', kind: 'translate', target: 'k', offset: [1, 2, 3] },
    { id: 'r', kind: 'rotate', target: 't', axis: 'z', angle: 30 },
  ] : id === 'linear-pattern-touching' ? [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 2 },
    { id: 'h', kind: 'hole', target: 'e', center: [5, 5], radius: 1 },
    { id: 'p', kind: 'linear-pattern', target: 'h', axis: 'x', spacing: 10, count: 3 },
  ] : id === 'linear-feature-pattern' ? [
    { id: 'baseSketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 30] },
    { id: 'base', kind: 'extrude', sketch: 'baseSketch', height: 10 },
    { id: 'toolSketch', kind: 'sketch', profile: 'rectangle', min: [0, 8], max: [4, 12] },
    { id: 'tool', kind: 'extrude', sketch: 'toolSketch', height: 10 },
    { id: 'seedPosition', kind: 'translate', target: 'tool', offset: [{ parameter: 'seedX' }, 0, 0] },
    { id: 'seed', kind: 'difference', target: 'base', tool: 'seedPosition' },
    { id: 'repeat', kind: 'linear-feature-pattern', target: 'seed', axis: 'x', spacing: { parameter: 'spacing' }, count: 3 },
  ] : id === 'rectangular-feature-pattern' ? [
    { id: 'baseSketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'base', kind: 'extrude', sketch: 'baseSketch', height: 10 },
    { id: 'toolSketch', kind: 'sketch', profile: 'rectangle', min: [0, 8], max: [{ parameter: 'width' }, 12] },
    { id: 'tool', kind: 'extrude', sketch: 'toolSketch', height: 10 },
    { id: 'seedPosition', kind: 'translate', target: 'tool', offset: [{ parameter: 'seedX' }, 0, 0] },
    { id: 'seed', kind: 'difference', target: 'base', tool: 'seedPosition' },
    { id: 'repeat', kind: 'rectangular-feature-pattern', target: 'seed', axis: 'x', spacing: { parameter: 'spacing' }, count: 3, axis2: 'y', spacing2: { parameter: 'spacing2' }, count2: 2 },
  ] : id === 'offset-face' ? [
    { id: 'sketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 20] },
    { id: 'b', kind: 'extrude', sketch: 'sketch', height: 30, from: 0 },
    { id: 'offset', kind: 'offset-face', target: 'b', face: 'b.top', distance: 5 },
  ] : id === 'replace-face' ? [
    { id: 'sketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 'sketch', height: 10, from: 0 },
    { id: 'replace', kind: 'replace-face', target: 'b', face: 'b.side1', plane: { origin: [37, 60, 0], normal: [2, 0, -1] } },
  ] : id === 'delete-face-heal-bore' ? [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10, from: 0 },
    { id: 'h', kind: 'hole', target: 'b', center: [11, 9], radius: 3 },
    { id: 'heal', kind: 'delete-face', target: 'h', face: 'h.side0#1' },
  ] : (() => { throw new Error(`Unknown feature case ${String(id)}.`); })();
  const parameters: Record<string, number> = id === 'linear-feature-pattern' ? { seedX: 8, spacing: 16 } : id === 'rectangular-feature-pattern' ? { seedX: 8, width: 4, spacing: 16, spacing2: 16 } : {};
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features };
}
export interface FeatureInvalidCase { id: string; input: CadPartDocument; category: string; messagePattern: string }
export function invalidFeatureInputs(id: FeatureCaseId): FeatureInvalidCase[] {
  const input = featureInput(id);
  const invalid: Record<FeatureCaseId, { feature: string; patch: Record<string, unknown>; category: string; messagePattern: string }> = {
    mirror: { feature: 'm', patch: { plane: 'invalid' }, category: 'INPUT', messagePattern: 'plane must be xy, xz, yz, \\{ origin, normal \\}, planeFace, or planeRef' },
    scale: { feature: 'k', patch: { factor: 0 }, category: 'INPUT', messagePattern: 'factor must be a positive number at most 1000' },
    'linear-pattern-touching': { feature: 'p', patch: { spacing: 0 }, category: 'PARAMETER', messagePattern: 'spacing must not be zero' },
    'linear-feature-pattern': { feature: 'repeat', patch: { spacing: 0 }, category: 'PARAMETER', messagePattern: 'spacing must not be zero' },
    'rectangular-feature-pattern': { feature: 'repeat', patch: { spacing2: 0 }, category: 'PARAMETER', messagePattern: 'rectangular feature pattern spacing must not be zero' },
    'offset-face': { feature: 'offset', patch: { face: '' }, category: 'INPUT', messagePattern: 'one exact native face name' },
    'replace-face': { feature: 'replace', patch: { face: '' }, category: 'INPUT', messagePattern: 'one exact native face name' },
    'delete-face-heal-bore': { feature: 'heal', patch: { face: 'b.top' }, category: 'CAPABILITY', messagePattern: 'Select its cylindrical wall' },
  };
  const control = invalid[id];
  return [{ id: `${id}-invalid-input`, input: { ...input, features: input.features.map(feature => feature.id === control.feature ? { ...feature, ...control.patch } as CadPartFeature : feature) }, category: control.category, messagePattern: control.messagePattern }];
}
