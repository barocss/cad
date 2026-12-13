// Public entrypoint for `@barocss/cad-frames` (#2821 Phase 2).

export {
  frameSection,
  anchorPoint,
  loopBox,
  frameSectionError,
  isFrameSectionError,
  FRAME_ANCHORS,
  type FrameSection,
  type FrameSectionSpec,
  type FrameAnchor,
  type FrameMemberReport,
  type FrameEndReport,
  type FrameNotchReport,
} from './frame-section.js';

export {
  cutPiece,
  cutList,
  cutListCsv,
  cutListToReport,
  exportCutListCsv,
  exportCutListJson,
  CutListError,
  type CutPiece,
  type CutRow,
  type CutList,
  type CutEnd,
  type CutListMemberEntry,
  type CutListBomEntry,
  type CutListJsonReport,
  type CutListExportOptions,
} from './frame-cutlist.js';

export {
  loopArea,
  loopPerimeter,
  type GussetReport,
  type EndCapReport,
  type WeldmentSeam,
  type BeadReport,
  type BeadJointRef,
  type BeadSharedComponent,
  type BeadSharedSeam,
} from './frame-weldment.js';

export {
  sectionTableProblem,
  lookupSection,
  type SectionTable,
  type SectionTableRow,
  type SectionTableKind,
} from './section-table.js';

export {
  EN_IPE_SECTIONS,
  EN_HEA_SECTIONS,
  EN_SHS_SECTIONS,
  EN_RHS_SECTIONS,
  EN_CHS_SECTIONS,
  AISC_W_SECTIONS,
  AISC_HSS_RECT_SECTIONS,
  AISC_HSS_ROUND_SECTIONS,
  STANDARD_SECTION_TABLES,
  lookupStandardSection,
  listStandardSectionCodes,
  type StandardSectionCatalogId,
  type StandardSectionLookupHit,
} from './standard-sections.js';

export {
  buildFrameBasePlate,
  type FrameBasePlateBoltPattern,
  type FrameBasePlateParams,
} from './frame-base-plate.js';

export {
  buildFrameLugSolids,
  type FrameLugStyle,
  type FrameLugParams,
  type FrameLugBuildResult,
} from './frame-lug.js';

export {
  buildFrameClampSolid,
  type FrameClampStyle,
  type FrameClampParams,
} from './frame-clamp.js';

export {
  computeFrameSpliceBoltCenters,
  buildFrameSplicePlate,
  type FrameSpliceBoltRows,
  type FrameSpliceParams,
} from './frame-splice.js';

export {
  buildFrameCornerBracket,
  type FrameCornerBracketGussetStyle,
  type FrameCornerBracketSpec,
} from './frame-corner-bracket.js';

export {
  CAD_FRAMES_OPERATION_KINDS,
  registerCadFramesOperations,
} from './registry.js';
export { cadFramesPluginV3 } from './plugin-v3.js';
