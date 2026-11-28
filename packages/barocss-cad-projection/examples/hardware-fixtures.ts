import { evaluateCadPart } from '@barocss/cad';
import type { ProjectionCamera, ProjectionFillSelection } from '../src/index.js';
import { hardwareInput, hardwareSources, type HardwareCaseId } from './hardware-inputs.js';
import { verifyHardwareGeometry } from './hardware-oracles.js';

export const hardwareCamera: ProjectionCamera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };
/** One accepted literal document; every rendered B-rep is its actual one-shot native output. */
export function buildHardwareCase(id: HardwareCaseId) {
  const input = hardwareInput(id);
  const authoredInputBefore = JSON.stringify(input);
  const final = evaluateCadPart(input, undefined, { profile: true });
  const proof = verifyHardwareGeometry(id, input, final, authoredInputBefore);
  const breps = final.outputs.map(output => output.brep);
  const fillSelections: ProjectionFillSelection[] = breps.map((_, bodyIndex) => ({ bodyIndex, color: '#dbeafe' }));
  return { id, input, final, breps, camera: hardwareCamera, fillSelections, metadata: {
    source: hardwareSources[id], evaluationApi: 'evaluateCadPart', qualifiedKind: hardwareSources[id].kind,
    qualifiedFeatureId: input.features.at(-1)!.id, finalKind: input.features.at(-1)!.kind,
    actualOutputs: final.outputs.map(output => ({ id: output.id, feature: output.feature, representation: output.representation, bodyCount: output.bodyCount })),
    proof, inputUnchanged: true, fillMode: 'whole-native-output', cachedPriorOperandClaim: false, stepRoundTripPerformed: false,
    notes: ['The direct internal gear has a schematic root; manufacturingValidated remains false.',
      'Independent N/2N mass quadrature and finite native cubic/involute samples are separate numerical checks.',
      'Rational circles retain their actual native representation. Fitted involutes are not exact analytic curves.',
      'Only the literal m2/z40 case is registered. Other hardware generators and modes are not qualified here.',
      'No proxy geometry, kernel projector, cache, runtime evidence loader or launcher certificate is added.'],
  } };
}
