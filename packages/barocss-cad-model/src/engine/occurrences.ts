// Occurrence path mapping facade (shares the runtime instance bound in engine/placedDoc.ts).
import { assemblyRuntime } from './placedDoc';

export { hostOf, occurrenceProblem, splitPart } from '../doc/occurrencePath';
export const {
  flatOf,
  flatFaceOf,
  faceOriginOf,
  stableNames,
  nestedParts,
  bodyOriginOf,
  serialOriginOf,
  pathWithin,
  bodiesWithin,
  pathTable,
  roundTrips,
} = assemblyRuntime.occurrencesCore;
