/**
 * Unified `@barocss/cad-cae/dfm` entrypoint combining the 1-call Manufacturing DFM & Quote API
 * (`analyzeDfm`) with the DFM cost estimator & multi-process crossover engine.
 */
export * from './dfm-cost-estimator.js';
export type {
  DfmAdditiveDrivers,
  DfmCncDrivers,
  DfmCost20PartBenchmarkResult,
  DfmCostDriverItem,
  DfmInjectionMoldDrivers,
  DfmMaterialId,
  DfmMaterialSpec,
  DfmPartCostInput,
  DfmSheetMetalDrivers,
  DfmWhatIfRecommendation,
  GeometryFeatureCostProfile,
  ManufacturingCostEstimate,
  ManufacturingProcessKind,
  ProcessComparisonResult,
  ProcessCrossoverPoint,
  QuoteValidationSampleRow,
  ViewportCostDriverTag,
  VolumePriceCurvePoint,
} from './dfm-cost-estimator.js';
export * from './dfm-unified.js';
export type {
  DfmAnalysisReport,
  DfmAnalyzeOptions,
  DfmFinding,
  DfmFindingSeverity,
  DfmGeometryMetrics,
  DfmInput,
  DfmProcess,
  DfmQuote,
  DfmQuoteTier,
} from './dfm-unified.js';
