import { evaluateCadPart } from '@barocss/cad';
import type { ProjectionCamera, ProjectionFillSelection } from '../src/index.js';
import { hardwareInput, hardwareSources, type HardwareCaseId } from './hardware-inputs.js';
import { verifyHardwareGeometry } from './hardware-oracles.js';

export const hardwareCamera: ProjectionCamera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };
/** A specified literal document; every rendered B-rep is its actual one-shot native output. */
export function buildHardwareCase<T extends HardwareCaseId>(id:T) {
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
    notes: id==='r12c-bearing-6204-seat' ? [
      'All seven authored features and all three native outputs are retained, opaque and together.',
      'The four chamfer1 corners are circular rounds, not conical bevels.',
      'Live public mass and direct q12 B-rep observations remain separate.',
      'The housing has no locating outer shoulder; no ring or cover is added.',
      'notForStructuralCalculation remains true; shaft manufacturingValidated remains false.',
      'No fit, load, STEP, manufacturing or all-mode qualification.',
    ] : id==='r12c-shaft-steps-fillets' ? [
      'The complete original shaft literal retains actual native fillets, chamfers and all reports.',
      'The source Simpson mass reference is numerical; manufacturingValidated remains false.',
      'RIGHT generated silhouettes are sampled. Measured full-chain envelopes are separate quality metadata.',
      'Corner spurs, microgaps and terminal backtrack remain; exact RIGHT continuity is unqualified.',
      'Small upper-chamfer CPU probes are aggregate-only. No optional machining or STEP qualification.',
    ] : id==='r12c-connector-usb-c-opening' ? [
      'The full panel, blind pocket and seated envelope are retained as two native outputs.',
      'The insert touches the pocket floor at Z3.8; lateral gaps are .045/.08mm. No white-pixel gap claim.',
      'This is a row-defined envelope, with no electrical, manufacturing or fit certification.',
    ] : [
      'The direct internal gear has a schematic root; manufacturingValidated remains false.',
      'Independent N/2N mass quadrature and finite native cubic/involute samples are separate numerical checks.',
      'Rational circles retain their actual native representation. Fitted involutes are not exact analytic curves.',
    ],
  } };
}
