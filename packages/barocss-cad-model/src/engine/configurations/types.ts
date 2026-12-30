import type {
  ConfigurationAppearanceOverride,
  ConfigurationOccurrenceOverride,
  StudioDoc,
} from '../../doc/types';
import type { EvalResult } from '../evaluate';

export interface ConfigurationTableValidationIssue {
  readonly code:
    | 'CONFIG_DUPLICATE_ID'
    | 'CONFIG_EMPTY_ID'
    | 'CONFIG_DUPLICATE_ROW_ID'
    | 'CONFIG_RETIRED_ROW_ID'
    | 'CONFIG_UNKNOWN_PARENT'
    | 'CONFIG_INHERITANCE_CYCLE'
    | 'CONFIG_UNKNOWN_DEFAULT'
    | 'CONFIG_UNKNOWN_ACTIVE'
    | 'CONFIG_INVALID_PARAMETER'
    | 'CONFIG_INVALID_EXPRESSION'
    | 'CONFIG_UNKNOWN_FEATURE'
    | 'CONFIG_UNKNOWN_OCCURRENCE'
    | 'CONFIG_UNKNOWN_CHILD_CONFIG';
  readonly configurationId?: string;
  readonly field?: string;
  readonly message: string;
}

export interface ConfigurationTableValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ConfigurationTableValidationIssue[];
}

export interface ResolvedConfigurationRow {
  readonly rowId?: string;
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly partNumber?: string;
  readonly inheritanceChain: readonly string[];
  readonly parameters: Readonly<Record<string, number>>;
  readonly parameterExpressions: Readonly<Record<string, string>>;
  readonly suppressedFeatures: Readonly<Record<string, boolean>>;
  readonly bodyLooks: Readonly<Record<string, ConfigurationAppearanceOverride>>;
  readonly occurrences: Readonly<Record<string, ConfigurationOccurrenceOverride>>;
  readonly displayStateId?: string;
  readonly displayStateIds?: readonly string[];
  readonly properties: Readonly<Record<string, string | number | boolean>>;
}

export interface ConfigurationBomLine {
  readonly partNumber: string;
  readonly name: string;
  readonly configurationId: string | null;
  readonly material: string | null;
  readonly qty: number;
  readonly occurrenceIds: readonly string[];
  readonly properties: Readonly<Record<string, string | number | boolean>>;
}

export interface ConfigurationBomSummary {
  readonly rootConfigurationId: string | null;
  readonly rootPartNumber: string | null;
  readonly totalInstances: number;
  readonly lines: readonly ConfigurationBomLine[];
}

export interface ConfigurationEvaluationResult {
  readonly configurationId: string | null;
  readonly fingerprint: string;
  readonly cached: boolean;
  readonly resolvedRow: ResolvedConfigurationRow | null;
  readonly doc: StudioDoc;
  readonly evaluation: EvalResult;
  readonly occurrenceEvaluations: Readonly<Record<string, EvalResult>>;
  readonly bom: ConfigurationBomSummary;
}

export interface ConfigurationCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly size: number;
}
