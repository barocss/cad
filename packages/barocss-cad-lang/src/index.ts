// Official @barocss/cad-lang entrypoint: zero-eval bidirectional Code-CAD (.codecad) language package.
export {
  CODECAD_DEFAULT_UNIT,
  CODECAD_FILE_EXTENSION,
  CODECAD_FORMAT_SPEC,
  CODECAD_FORMAT_VERSION,
  CODECAD_MEDIA_TYPE,
  CodeCadSyntaxError,
  SUPPORTED_CODECAD_UNITS,
  SUPPORTED_CODECAD_VERSIONS,
  formatCodeCadHeader,
  parseCodeCadHeader,
  type CodeCadErrorCode,
  type CodeCadHeader,
  type CodeCadUnit,
  type ParseCodeCadHeaderOptions,
} from './format.js';

export {
  CODECAD_CORE_DOC_FIELDS,
  FALLBACK_BOUNDARY_KINDS,
  FIRST_CLASS_BUILDERS,
  FORBIDDEN_DSL_KEYS,
  MAX_PARSE_DEPTH,
  extractDocumentMetadata,
  listDocumentMetadataFields,
  type CodeCadBuilderSpec,
  type CodeCadDocumentFieldsMode,
  type CodeCadToken,
  type CodeCadTokenKind,
} from './ast.js';

export { tokenizeCodeCad } from './lexer.js';
export { codeCadToStudioDoc, type CodeCadParseOptions } from './parser.js';
export { studioDocToCodeCad, type CodeCadEmitOptions } from './emitter.js';
export { MAX_LCS_DIFF_CELLS, diffCodeCadDocs, type CodeCadDiffReport } from './diff.js';
