import { evaluateCadPart, reevaluate, type Brep, type CadPartDocument, type CadPartSnapshot } from '@barocss/cad';
import type { ProjectionCamera, ProjectionFillSelection } from '../src/index.js';
import { bodyOperationInput, bodyOperationSources, type BodyOperationCaseId } from './body-operation-inputs.js';
import { verifyBodyOperationGeometry, type BodyOperationNativeProof } from './body-operation-oracles.js';

export const bodyOperationCamera: ProjectionCamera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };
export interface BodyOperationCachedCapture {
  prefix: CadPartSnapshot;
  sourceBreps: readonly Brep[];
  sourceDocumentBefore: string;
  sourceBrepBytesBefore: readonly string[];
  appendInput: CadPartDocument;
  appendInputBefore: string;
  appended: CadPartSnapshot;
}
export function verifyBodyOperationCachedCapture(capture: BodyOperationCachedCapture, oneShot: CadPartSnapshot, oneShotProof: BodyOperationNativeProof) {
  const { prefix, sourceBreps, sourceDocumentBefore, sourceBrepBytesBefore, appendInput, appendInputBefore, appended } = capture;
  if (JSON.stringify(prefix.document) !== sourceDocumentBefore || sourceBreps.length !== prefix.outputs.length || sourceBreps.some((brep, i) => brep !== prefix.outputs[i].brep || JSON.stringify(brep) !== sourceBrepBytesBefore[i])) throw new Error('The cached append changed its actual previous document or B-rep objects.');
  // The public recomputation list reports non-sketch features only; sketches are cached without a report entry.
  if (!prefix.document.features.filter(feature => feature.kind !== 'sketch').every(feature => appended.recomputation.reused.includes(feature.id))) throw new Error('The control must reuse its actual prefix evaluation.');
  if (JSON.stringify(appendInput) !== appendInputBefore || JSON.stringify(oneShot.document) !== appendInputBefore) throw new Error('The cached append changed its actual authored input or differs from the rendered document.');
  const cachedProof = verifyBodyOperationGeometry(oneShotProof.id, appendInput, appended, appendInputBefore);
  if (appended.outputs.length !== oneShot.outputs.length || Math.abs(cachedProof.volume.actual - oneShotProof.volume.actual) > oneShotProof.volume.tolerance || Math.hypot(...cachedProof.centroid.actual.map((v, k) => v - oneShotProof.centroid.actual[k])) > oneShotProof.centroid.tolerance) throw new Error('The cached append differs from the one-shot material contract.');
  if (JSON.stringify([...cachedProof.actualNames.faces].sort()) !== JSON.stringify([...oneShotProof.actualNames.faces].sort())) throw new Error('The cached append differs from the one-shot native naming contract.');
  return { performed: true as const, route: ['evaluateCadPart(prefix)', 'reevaluate(actualPrefix,{document:fullInput})'], actualPrefixReused: true, sourceDocumentUnchanged: true, sameActualSourceBrepsUnchanged: true, appendAuthoredInputUnchanged: true, independentlyVerifiedSameMaterialGeometryAndNames: true, actualResultBytesEqual: JSON.stringify(appended.outputs.map(output => output.brep)) === JSON.stringify(oneShot.outputs.map(output => output.brep)), universalIdentityRetentionClaim: false };
}
/** Render one-shot native outputs; cached append is a separate, explicitly scoped control. */
export function buildBodyOperationCase(id: BodyOperationCaseId) {
  const input = bodyOperationInput(id);
  const authoredInputBefore = JSON.stringify(input);
  const final = evaluateCadPart(input, undefined, { profile: true });
  const proof = verifyBodyOperationGeometry(id, input, final, authoredInputBefore);
  let cachedCapture: BodyOperationCachedCapture | undefined;
  let cachedAppendControl: ReturnType<typeof verifyBodyOperationCachedCapture> | { performed: false; priorNativeOperandClaim: false } = { performed: false, priorNativeOperandClaim: false };
  if (id === 'prep-shell-open-box' || id === 'prep-draft-one-wall') {
    const prefix = evaluateCadPart({ ...input, features: input.features.slice(0, -1) }, undefined, { profile: true });
    const sourceBreps = prefix.outputs.map(output => output.brep);
    const sourceDocumentBefore = JSON.stringify(prefix.document);
    const sourceBrepBytesBefore = sourceBreps.map(brep => JSON.stringify(brep));
    const appendInput = input;
    const appendInputBefore = JSON.stringify(appendInput);
    const appended = reevaluate(prefix, { document: appendInput });
    cachedCapture = { prefix, sourceBreps, sourceDocumentBefore, sourceBrepBytesBefore, appendInput, appendInputBefore, appended };
    cachedAppendControl = verifyBodyOperationCachedCapture(cachedCapture, final, proof);
  }
  if (JSON.stringify(input) !== authoredInputBefore) throw new Error(`${id}: the authored input changed.`);
  const breps = final.outputs.map(output => output.brep), fillSelections: ProjectionFillSelection[] = breps.map((_, bodyIndex) => ({ bodyIndex, color: '#dbeafe' }));
  return { id, input, final, breps, camera: bodyOperationCamera, fillSelections, cachedCapture, metadata: {
    source: bodyOperationSources[id], evaluationApi: 'evaluateCadPart', qualifiedKind: bodyOperationSources[id].kind,
    qualifiedFeatureId: input.features.at(-1)!.id, finalKind: input.features.at(-1)!.kind,
    actualOutputs: final.outputs.map(output => ({ id: output.id, feature: output.feature, representation: output.representation, bodyCount: output.bodyCount })),
    proof, cachedAppendControl, inputUnchanged: true, fillMode: 'whole-native-output', stepRoundTripPerformed: false,
    notes: ['All rendered B-reps are the actual one-shot output objects. No display proxy or replacement box is constructed.', 'Only shell and draft run the separate cached append control. Its actual previous objects are checked before and after the append.', 'Whole-output blue colors are not changed-face claims.', 'The literal test-helper inputs for shell, thicken and draft are not conformance JSON cases.', 'No generalized operation, STEP round-trip or universal identity-retention claim is made.'],
  } };
}
