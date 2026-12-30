// Native Part & Assembly Configurations + Design Tables (#3445):
// - Per-configuration parameter/dimension overrides, feature suppression states, material/appearance swaps
// - Assembly occurrence configuration selection, suppression, pose, and BOM part-number propagation
// - Deterministic evaluation and fingerprint-keyed caching across configurations
// - Clean .bcad JSON serialization and Design Table CSV round-trip

export type {
  ConfigurationTableValidationIssue,
  ConfigurationTableValidationResult,
  ResolvedConfigurationRow,
  ConfigurationBomLine,
  ConfigurationBomSummary,
  ConfigurationEvaluationResult,
  ConfigurationCacheStats,
} from './configurations/types';
export {
  migrateLegacyConfigurations,
  findConfigurationRow,
} from './configurations/helpers';
export {
  validateConfigurationTable,
  resolveConfigurationRow,
} from './configurations/resolve';
export {
  applyConfigurationToDoc,
  configurationFingerprint,
} from './configurations/apply';
export {
  buildConfigurationBom,
  ConfigurationEvaluationCache,
  type EvaluateConfigurationOptions,
  evaluateConfiguration,
  evaluateAllConfigurations,
} from './configurations/evaluate-bom';
export {
  serializeConfigurationTableBcad,
  parseConfigurationTableBcad,
  addConfigurationRow,
  deleteConfigurationRow,
  type RenameConfigurationRowOptions,
  renameConfigurationRow,
} from './configurations/mutations';
export {
  type ImportConfigurationTableCsvOptions,
  exportConfigurationTableCsv,
  importConfigurationTableCsv,
  exportConfigurationTableJson,
  importConfigurationTableJson,
} from './configurations/table-io';
