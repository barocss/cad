// Public sketch rules barrel preserving all exports while breaking the rules <-> referenceDimensions runtime SCC (#4852).
export * from './rulesCore';
export {
  addReferenceDimension,
  convertDrivingToReference,
  convertReferenceToDriving,
  isConvertibleToReference,
  isValidReferenceDimension,
  removeReferenceDimension,
  renameReferenceDimension,
  resolveReferenceDimension,
  type ReferenceDimensionKind,
  type ReferenceEditResult,
  type ResolvedReferenceDimension,
  type SketchReferenceDimension,
} from './referenceDimensions';
