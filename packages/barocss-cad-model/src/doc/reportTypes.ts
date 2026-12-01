// Pure manufacturability report rule types shared across print/, casting/, machining/, and mould/.
export type RuleStatus = 'pass' | 'warn' | 'fail' | 'unknown' | 'n/a';

export interface PrintRule {
  readonly id: string;
  readonly level: 'feasible' | 'recommended';
  readonly status: RuleStatus;
  readonly message: string;
  readonly value?: number;
  readonly limit?: number;
  readonly unit?: string;
  readonly source?: string;
  readonly entities?: readonly string[];
  readonly why?: string;
}

export interface ManufacturingReportBase {
  readonly process: string | null;
  readonly printer?: string;
  readonly direction: readonly [number, number, number] | null;
  readonly rules: readonly PrintRule[];
}
