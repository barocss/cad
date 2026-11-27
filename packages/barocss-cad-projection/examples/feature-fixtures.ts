import { evaluateCadPart, reevaluate, type CadPartSnapshot } from '@barocss/cad';
import type { ProjectionCamera, ProjectionFillSelection } from '../src/index.js';
import { featureInput, featureGroup, invalidFeatureInputs, type FeatureCaseId } from './feature-inputs.js';
import { verifyFeatureGeometry, type FeatureStage, type FeatureStageMap } from './feature-oracles.js';

export const featureCamera: ProjectionCamera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };
const qualification: Record<FeatureCaseId, { qualifiedKind: string; qualifiedFeatureId: string }> = {
  mirror: { qualifiedKind: 'mirror', qualifiedFeatureId: 'm' }, scale: { qualifiedKind: 'scale', qualifiedFeatureId: 'k' },
  'linear-pattern-touching': { qualifiedKind: 'linear-pattern', qualifiedFeatureId: 'p' },
  'linear-feature-pattern': { qualifiedKind: 'linear-feature-pattern', qualifiedFeatureId: 'repeat' },
  'rectangular-feature-pattern': { qualifiedKind: 'rectangular-feature-pattern', qualifiedFeatureId: 'repeat' },
  'offset-face': { qualifiedKind: 'offset-face', qualifiedFeatureId: 'offset' },
  'replace-face': { qualifiedKind: 'replace-face', qualifiedFeatureId: 'replace' },
  'delete-face-heal-bore': { qualifiedKind: 'delete-face', qualifiedFeatureId: 'heal' },
};
/** Evaluate cached prefixes in one native context, then check the independent native oracle. */
export function buildFeatureCase(id: FeatureCaseId) {
  const input = featureInput(id), before = JSON.stringify(input), snapshots: FeatureStage[] = [], stageMap = new Map<string, FeatureStage>();
  let previous: CadPartSnapshot | undefined;
  for (let i = 0; i < input.features.length; i++) {
    const document = { ...input, features: input.features.slice(0, i + 1) };
    const previousInputBefore = previous ? { document: JSON.stringify(previous.document), breps: previous.outputs.map(output => JSON.stringify(output.brep)) } : undefined;
    const snapshot = previous ? reevaluate(previous, { document }) : evaluateCadPart(document, undefined, { profile: true });
    const stage = { snapshot, ...(i === 0 ? { authoredInputBefore: before } : {}), ...(previousInputBefore ? { previousInputBefore } : {}) };
    snapshots.push(stage);
    stageMap.set(input.features[i].id, stage); previous = snapshot;
  }
  if (!previous) throw new Error('A feature fixture must contain an authored feature.');
  const final = previous, proof = verifyFeatureGeometry(id, input, stageMap, final);
  const inputUnchanged = JSON.stringify(input) === before;
  if (!inputUnchanged) throw new Error(`${id}: evaluation mutated the authored input.`);
  const invalidControls = invalidFeatureInputs(id).map(control => {
    const before = JSON.stringify(control.input); let caught: unknown;
    try { evaluateCadPart(control.input); } catch (error) { caught = error; }
    if (!(caught instanceof Error)) throw new Error(`${control.id}: the invalid input was accepted.`);
    const error = caught as Error & { code?: string; details?: { category?: string } }, category = error.details?.category ?? error.code;
    if (category !== control.category || !new RegExp(control.messagePattern).test(error.message)) throw new Error(`${control.id}: unexpected refusal ${category}: ${error.message}`);
    if (JSON.stringify(control.input) !== before) throw new Error(`${control.id}: refusal mutated the input.`);
    return { id: control.id, category, message: error.message, inputUnchanged: true };
  });
  const breps = final.outputs.map(output => output.brep);
  // These colors select complete native outputs. They do not identify changed faces.
  const fillSelections: ProjectionFillSelection[] = breps.map((_, bodyIndex) => ({ bodyIndex, color: '#dbeafe' }));
  return { id, group: featureGroup(id), input, snapshots, stages: stageMap as FeatureStageMap, final, breps, camera: featureCamera, fillSelections, metadata: {
    ...qualification[id], evaluationApis: ['evaluateCadPart', 'reevaluate'], finalKind: input.features.at(-1)!.kind, outputIds: final.outputs.map(output => output.id),
    authoredKinds: [...new Set(input.features.filter(feature => feature.kind !== 'sketch').map(feature => feature.kind))],
    nativeOutputs: final.outputs.map(output => ({ id: output.id, representation: output.representation, bodyCount: output.bodyCount })), proof, invalidControls, inputUnchanged,
    profile: final.profile, fillMode: 'whole-native-output', notes: ['Each image uses every actual native output from the complete authored document.', 'Colors select whole native outputs; they are not changed-face claims.', 'Only the literal fixture and its recorded controls are qualified. Other modes and combinations remain untested.'],
  } };
}
