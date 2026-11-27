import { evaluateCadPart } from '@barocss/cad';
import type { ProjectionCamera, ProjectionFillSelection } from '../src/index.js';
import { generatorInput, generatorSources, type GeneratorCaseId } from './generator-inputs.js';
import { verifyGeneratorGeometry } from './generator-oracles.js';

export const generatorCamera: ProjectionCamera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };
/** Evaluate the literal authored input once, and qualify its actual native outputs before projection. */
export function buildGeneratorCase(id: GeneratorCaseId) {
  const input = generatorInput(id);
  const authoredInputBefore = JSON.stringify(input);
  const final = evaluateCadPart(input, undefined, { profile: true });
  const proof = verifyGeneratorGeometry(id, input, final, authoredInputBefore);
  const breps = final.outputs.map(output => output.brep);
  const inputUnchanged = JSON.stringify(input) === authoredInputBefore;
  if (!inputUnchanged) throw new Error(`${id}: native generation mutated the authored input.`);
  const fillSelections: ProjectionFillSelection[] = breps.map((_, bodyIndex) => ({ bodyIndex, color: '#dbeafe' }));
  return { id, input, final, breps, camera: generatorCamera, fillSelections, metadata: {
    source: generatorSources[id], evaluationApi: 'evaluateCadPart', qualifiedKind: generatorSources[id].kind,
    qualifiedFeatureId: input.features[0].id, finalKind: input.features.at(-1)!.kind,
    outputIds: final.outputs.map(output => output.id), nativeOutputs: final.outputs.map(output => ({ id: output.id, representation: output.representation, bodyCount: output.bodyCount })),
    proof, inputUnchanged, profile: final.profile, fillMode: 'whole-native-output',
    notes: ['Every image retains every actual native output from the literal authored document.', 'Colors select complete native outputs; they do not identify changed faces.', 'The source generator fit and numerical oracle limits remain in the native proof.', 'This one-shot document has no prior cached native operand and no cross-operation identity claim.', 'Only this source-selected standalone variant is qualified. Assemblies and other generator modes remain separate.'],
  } };
}
