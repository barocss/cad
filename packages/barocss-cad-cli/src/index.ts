export { runCli, CLI_USAGE } from './cli.ts';
export {
  analyzeFeaForDoc,
  analyzeThermalForDoc,
  analyzeDfmForDoc,
  analyzeToleranceStackUp,
  type AxisFaceId,
  type AnalyzeFeaInput,
  type AnalyzeFeaReport,
  type AnalyzeThermalInput,
  type AnalyzeThermalReport,
  type AnalyzeDfmInput,
  type AnalyzeDfmReport,
  type AnalyzeToleranceInput,
  type AnalyzeToleranceReport,
} from './cae.ts';
export { checkDocument, type BrepOutputCheck, type CheckReport } from './check.ts';
export {
  comparePictureAgainstModel,
  decodePreAlignmentMask,
  extractForegroundSilhouette,
  type BinaryMaskInput,
  type ComparePictureOptions,
  type ComparePictureReport,
  type ExtractedMask,
  type ExtractSilhouetteOptions,
  type PictureAlignMode,
  type PixelBoundingBox,
  type PreAlignmentMask,
  type PreAlignmentSegmentationProvenance,
  type SegmentationBackgroundStats,
  type SegmentationConfidence,
  type SegmentationMode,
  type SegmentationProvenance,
  type SilhouetteComparisonFraming,
} from './comparePicture.ts';
export { decodeJpeg, decodePng, decodeReferenceImage, detectImageFormat, type DecodedRgbaImage } from './imageCodec.ts';
export {
  DRAWING_EXPORT_FORMATS,
  EXPORT_FORMATS,
  exportDocument,
  isValidDrawingView,
  isValidSheetSizeName,
  parseBreakViewOptions,
  type DrawingExportFormat,
  type ExportBreakViewOptions,
  type ExportFormat,
  type ExportOptions,
  type ExportResult,
} from './export.ts';
export { encodeBodiesGlb } from './glb.ts';
export {
  createMcpDispatcher,
  serveStructuredMcp,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpDispatcher,
  type McpOptions,
  type McpStepLogEntry,
} from './mcp.ts';
export {
  FALLBACK_SKILL_MD,
  installCadSkillAndMcp,
  parseInitClients,
  readBundledSkillMarkdown,
  upsertClaudeMcpJson,
  upsertCodexMcpToml,
  type InitClient,
  type InitFileChange,
  type InitOptions,
  type InitReport,
  type InitScope,
} from './init.ts';
export {
  defaultSelectionSidecarPath,
  normalizeSelectionPayload,
  readSidecarSelection,
  startStudioBridgeServer,
  type StudioBridgeHandle,
  type StudioBridgeOptions,
  type StudioBridgeStatus,
  type StudioSelectionSnapshot,
} from './studioBridge.ts';
export { buildCommandsSchemas, STRUCTURED_MCP_TOOLS, type CommandSchemasCatalog, type StructuredMcpToolSpec } from './schemas.ts';
export {
  DOMAIN_SKILL_CATALOG,
  DOMAIN_SKILL_TOPICS,
  buildMcpPrintConfig,
  listDomainSkills,
  readDomainSkill,
  readMasterSkillIndex,
  resolveSkillFilePath,
  type DomainSkillMeta,
  type DomainSkillTopic,
  type McpConfigClient,
  type McpPrintConfigOptions,
  type McpPrintConfigReport,
  type ReadDomainSkillResult,
} from './skills.ts';
export { buildDocSnapshot, type BodySnapshot, type DocSnapshot } from './snapshot.ts';
export {
  CliRefusalError,
  loadBcadDocument,
  saveBcadDocument,
  saveBcadDocumentSafe,
  toCliRefusal,
  writeAtomicBytes,
  type CliRefusal,
  type SavedBcadDocument,
} from './refusal.ts';
