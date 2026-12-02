export { runCli, CLI_USAGE } from './cli.ts';
export { checkDocument, type BrepOutputCheck, type CheckReport } from './check.ts';
export {
  comparePictureAgainstModel,
  extractForegroundSilhouette,
  type ComparePictureOptions,
  type ComparePictureReport,
  type PictureAlignMode,
  type PixelBoundingBox,
} from './comparePicture.ts';
export { decodeJpeg, decodePng, decodeReferenceImage, detectImageFormat, type DecodedRgbaImage } from './imageCodec.ts';
export { exportDocument, EXPORT_FORMATS, type ExportFormat, type ExportOptions, type ExportResult } from './export.ts';
export { encodeBodiesGlb } from './glb.ts';
export { serveStructuredMcp, type McpOptions } from './mcp.ts';
export { buildCommandsSchemas, STRUCTURED_MCP_TOOLS, type CommandSchemasCatalog, type StructuredMcpToolSpec } from './schemas.ts';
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
