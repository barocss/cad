// Non-Destructive B-Rep Face Imprinting (imprintCurvesOnFace Cellular Co-Refinement, #3473).
// Partitions planar, cylindrical, and NURBS B-Rep faces along projected curves or mating contact
// footprints without altering solid volume, while preserving persistent sub-face IDs, lineage,
// and strict B-Rep manifold validity for FEA loads, thermal pads, decals, and two-tone appearances.

export type {
  ImprintProjectionMode,
  ImprintRegionPurpose,
  ImprintRegionRole,
  ImprintFaceOptions,
  ImprintSubFaceRecord,
  ImprintFaceResult,
  ImprintMultiFaceOptions,
  ImprintMultiFaceResult,
  ImprintContactFootprintOptions,
  ImprintContactPairRecord,
  ImprintContactFootprintResult,
} from './face-imprint/types.js';
export {
  imprintCurvesOnFace,
  imprintCurvesOnFaces,
} from './face-imprint/imprint-curves.js';
export {
  imprintContactFootprint,
} from './face-imprint/contact-footprint.js';
