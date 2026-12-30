// Public direct modeling, face-editing, defeature, live-rules, and split subpath (`@barocss/cad/direct-edit`).

export {
  recognizeDirectFeatures,
  deleteFacesAndHeal,
  resizeCylindricalFeature,
  directMoveFaces,
  directMoveFacesWithAutoReblend,
  classifyEdgeDrag,
  directMoveEdges,
  type DirectFeatureKind,
  type RecognizedDirectFeature,
  type DirectFeatureRecognitionResult,
  type DeleteFaceHealOptions,
  type DirectMoveFaceSpec,
  type DirectModelingResult,
  type ReblendBlendRecord,
  type DirectAutoReblendOptions,
  type DirectAutoReblendResult,
  type EdgeDragIntent,
  type ClassifyEdgeDragOptions,
  type EdgeDragClassification,
  type EdgeSelectionPropagation,
  type DirectMoveEdgeSpec,
  type DirectMoveEdgeResult,
} from '../features/direct-modeling.js';

export {
  detectSmartDirectEditGroups,
  expandSmartDirectEditSelection,
  applySmartMultiFaceDirectEdit,
  oneClickDeleteAndPatch,
  type SmartFaceGroupKind,
  type SmartSymmetryPlaneSpec,
  type SmartFaceGroupMatch,
  type SmartDirectEditDetectionOptions,
  type SmartDirectEditDetectionResult,
  type SmartMultiFaceEditAction,
  type SmartMultiFaceDirectEditRequest,
  type SmartMultiFaceDirectEditResult,
  type OneClickDeleteAndPatchOptions,
  type OneClickDeleteAndPatchResult,
} from '../features/smart-direct-edit.js';

export {
  applyTopologyDirectFaceEdit,
  previewTopologyDirectFaceEdit,
  type TopologyDirectFaceSpec,
  type TopologyChangeKind,
  type TopologyDirectEditOptions,
  type ReblendFailureRecord,
  type TopologyDirectEditResult,
  type TopologyDirectPreviewResult,
} from '../features/topology-direct-edit.js';

export {
  recognizeStepDirectFeatures,
  removeStepDirectFeature,
  resizeStepDirectFeature,
  defeatureStepBrep,
  type StepDirectFeatureKind,
  type StepDirectFeature,
  type StepDirectRecognitionResult,
  type StepDirectResizeSpec,
  type StepDirectEditResult,
  type StepDefeatureOptions,
  type StepDefeatureSkippedItem,
  type StepDefeatureRemovedItem,
  type StepDefeatureReport,
} from '../features/step-direct-edit.js';

export {
  defeatureBrep,
  previewDefeature,
  type DefeatureOptions,
  type DefeaturedItem,
  type DefeatureSkipReason,
  type DefeatureSkippedItem,
  type DefeatureReport,
} from '../features/defeature.js';

export {
  recognizeLiveRules,
  expandFaceSelectionByLiveRules,
  type LiveRuleKind,
  type LiveRuleRelation,
  type LiveRulesReport,
  type LiveRuleFilter,
} from '../features/live-rules.js';

export { transformFaceBrep, type TransformFaceSpec } from '../features/transform-face.js';

export { replaceFaceWithSheet, type ReplaceFaceWithSheetOptions } from '../features/replace-face-sheet.js';

export {
  offsetToolBodyForCut,
  booleanCutWithClearance,
  validateCombineCutClearanceOptions,
  type CombineCutClearanceOptions,
  type CombineCutOffsetFaces,
  type CombineCutOffsetEdges,
  type CombineOffsetRefusalCode,
  type OffsetToolBodyResult,
} from '../features/combine-cut-offset.js';

export {
  imprintCurvesOnFace,
  imprintCurvesOnFaces,
  imprintContactFootprint,
  type ImprintProjectionMode,
  type ImprintRegionPurpose,
  type ImprintRegionRole,
  type ImprintFaceOptions,
  type ImprintSubFaceRecord,
  type ImprintFaceResult,
  type ImprintMultiFaceOptions,
  type ImprintMultiFaceResult,
  type ImprintContactFootprintOptions,
  type ImprintContactPairRecord,
  type ImprintContactFootprintResult,
} from '../features/face-imprint.js';

export {
  splitSolidWithCurve,
  splitSolidWithSheet,
  type SplitOutputSide,
  type SplitSketchPlane,
  type SplitProfile2D,
  type SplitByToolOptions,
  type SplitByToolMethod,
  type SplitByToolResult,
} from '../features/split-by-tool.js';

export {
  buildDomeOnFace,
  applySplitLine,
  extrudeWithBounds,
  type DomeShape,
  type DomeDirection,
  type DomeOnFaceInput,
  type DomeOnFaceResult,
  type SplitLineFrame,
  type SplitLineSpec,
  type SplitLineResult,
  type ExtrudeStartCondition,
  type ExtrudeEndCondition,
  type ExtrudeBoundedInput,
  type ExtrudeBoundedResult,
} from '../features/feature-expressiveness.js';

export {
  admitDirectManipulationTarget,
  runDirectManipulationQualificationSuite,
  type DirectManipulationOperationKind,
  type DirectManipulationSurfaceKind,
  type DirectManipulationAdmissionCode,
  type DirectManipulationFaceTarget,
  type DirectManipulationAdmissionRequest,
  type DirectManipulationAdmissionResult,
  type DirectManipulationCaseReport,
  type DirectManipulationQualificationReport,
} from '../part/direct-manipulation-qualification.js';

export {
  queryFaceEditCapabilities,
  applyExactSemicylinderFaceEdit,
  queryClosedLShellWallLimit,
  queryScrewAxisClearance,
  inspectTwoThroughBorePlate,
  inspectPerpendicularAnnularSweep,
  type FaceEditFamily,
  type FaceEditFrame,
  type FaceEditCapabilities,
  type FaceEditCapabilityOptions,
  type FaceReplacementPlane,
  type ExactSemicylinderSourceContext,
  type ExactSemicylinderFaceEdit,
  type ExactSweepSourceContext,
  type ScrewAxisClearance,
  type TwoThroughBorePlateOpening,
  type TwoThroughBorePlateBore,
  type TwoThroughBorePlateReceipt,
  type ExactPerpendicularAnnularCapReceipt,
  type ExactPerpendicularAnnularSweepReceipt,
} from '../brep/face-edit-capabilities.js';
