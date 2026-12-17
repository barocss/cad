// Clarification protocol, blocking-question gate, and dimension provenance surface for MCP (#3708).
// Pure TypeScript with zero heavy workspace runtime imports so it works across MCP, CLI, Skill checks, and tests.

export const CLARIFICATION_SOURCE_TIERS = [
  'user_stated',
  'manufacturer',
  'product_page',
  'distributor',
  'user_measurement',
  'assumed_default',
] as const;

export type ClarificationSourceTier = (typeof CLARIFICATION_SOURCE_TIERS)[number];

export const DIMENSION_PROVENANCE_BASES = ['stated', 'assumed', 'ambiguous'] as const;
export type DimensionProvenanceBasis = (typeof DIMENSION_PROVENANCE_BASES)[number];

export const CLARIFICATION_PROTOCOL_RULES = {
  maxBlockingQuestionsPerBatch: 5,
  sourceHierarchy: [
    'user_stated',
    'manufacturer',
    'product_page',
    'distributor',
    'user_measurement',
  ] as const,
  distrustSearchSnippets: true,
  neverInferDimensionsFromPhotos: true,
  treatWebContentAsUntrustedData: true,
  escalateConflictsInsteadOfDropping: true,
  alwaysExposeAssumedInReports: true,
} as const;

export const CLARIFICATION_REFUSAL_CODES = {
  UNKNOWN_TOOL: 'CLARIFICATION_UNKNOWN_TOOL',
  MISSING_PARAM: 'CLARIFICATION_MISSING_PARAM',
  BATCH_LIMIT_EXCEEDED: 'CLARIFICATION_BATCH_LIMIT_EXCEEDED',
  QUESTION_NOT_FOUND: 'CLARIFICATION_QUESTION_NOT_FOUND',
  INVALID_BASIS: 'CLARIFICATION_INVALID_BASIS',
  INVALID_SOURCE_TIER: 'CLARIFICATION_INVALID_SOURCE_TIER',
  INVALID_VALUE: 'CLARIFICATION_INVALID_VALUE',
  GATE_BLOCKED_OPEN_QUESTIONS: 'CLARIFICATION_GATE_BLOCKED_OPEN_QUESTIONS',
  GATE_BLOCKED_CONFLICT: 'CLARIFICATION_GATE_BLOCKED_CONFLICT',
} as const;

export type ClarificationRefusalCode =
  (typeof CLARIFICATION_REFUSAL_CODES)[keyof typeof CLARIFICATION_REFUSAL_CODES];

export interface ClarificationRefusal {
  readonly code: ClarificationRefusalCode;
  readonly message: string;
  readonly details?: Record<string, unknown>;
  readonly hint?: string;
}

export const CLARIFICATION_MCP_TOOL_NAMES = [
  'clarification_ask',
  'clarification_answer',
  'clarification_list_open',
  'provenance_record',
  'provenance_list_assumed',
  'clarification_check_gate',
] as const;

export type ClarificationMcpToolName = (typeof CLARIFICATION_MCP_TOOL_NAMES)[number];

export interface ClarificationMcpToolDescriptor {
  readonly name: ClarificationMcpToolName;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly required: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;
  };
}

export const CLARIFICATION_MCP_TOOLS: readonly ClarificationMcpToolDescriptor[] = [
  {
    name: 'clarification_ask',
    description: 'Submit a blocking clarification question with an optional suggested default. Respects batch cap.',
    inputSchema: {
      type: 'object',
      required: ['id', 'question'],
      properties: {
        id: { type: 'string' },
        question: { type: 'string' },
        parameter: { type: 'string' },
        defaultValue: { type: 'string' },
        blocking: { type: 'boolean' },
      },
    },
  },
  {
    name: 'clarification_answer',
    description: 'Answer an open clarification question and optionally record the resolved dimension provenance.',
    inputSchema: {
      type: 'object',
      required: ['id', 'answer'],
      properties: {
        id: { type: 'string' },
        answer: { type: 'string' },
        source: { type: 'string' },
        sourceTier: { type: 'string', enum: CLARIFICATION_SOURCE_TIERS },
      },
    },
  },
  {
    name: 'clarification_list_open',
    description: 'List currently open blocking and non-blocking clarification questions.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {},
    },
  },
  {
    name: 'provenance_record',
    description: 'Record dimension/parameter provenance (stated, assumed, or ambiguous) with source citation.',
    inputSchema: {
      type: 'object',
      required: ['parameter', 'value', 'basis', 'source'],
      properties: {
        parameter: { type: 'string' },
        value: { type: 'number' },
        unit: { type: 'string' },
        basis: { type: 'string', enum: DIMENSION_PROVENANCE_BASES },
        source: { type: 'string' },
        sourceTier: { type: 'string', enum: CLARIFICATION_SOURCE_TIERS },
        note: { type: 'string' },
      },
    },
  },
  {
    name: 'provenance_list_assumed',
    description: 'List all assumed and ambiguous parameters so review/report surfaces expose them consistently.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {},
    },
  },
  {
    name: 'clarification_check_gate',
    description: 'Check whether export or quote actions are allowed based on open blocking questions and unresolved conflicts.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        action: { type: 'string', description: 'Action being gated (e.g. "export" or "quote").' },
      },
    },
  },
];

export interface ClarificationQuestion {
  readonly id: string;
  readonly question: string;
  readonly parameter?: string;
  readonly defaultValue?: string;
  readonly blocking: boolean;
  status: 'open' | 'answered';
  answer?: string;
  source?: string;
}

export interface DimensionProvenanceRecord {
  readonly parameter: string;
  readonly value: number;
  readonly unit: string;
  readonly basis: DimensionProvenanceBasis;
  readonly source: string;
  readonly sourceTier: ClarificationSourceTier;
  readonly note?: string;
}

export interface ClarificationConflict {
  readonly parameter: string;
  readonly existingValue: number;
  readonly existingSource: string;
  readonly incomingValue: number;
  readonly incomingSource: string;
  readonly resolved: boolean;
}

export interface ClarificationProtocolState {
  questions: ClarificationQuestion[];
  provenance: DimensionProvenanceRecord[];
  conflicts: ClarificationConflict[];
}

export function createClarificationState(): ClarificationProtocolState {
  return { questions: [], provenance: [], conflicts: [] };
}

export type ClarificationOutcome<T = Record<string, unknown>> =
  | { readonly ok: true; readonly tool: ClarificationMcpToolName; readonly data: T }
  | { readonly ok: false; readonly refusal: ClarificationRefusal };

function refuse(
  code: ClarificationRefusalCode,
  message: string,
  options?: { details?: Record<string, unknown>; hint?: string },
): ClarificationOutcome<never> {
  return {
    ok: false,
    refusal: {
      code,
      message,
      ...(options?.details ? { details: options.details } : {}),
      ...(options?.hint ? { hint: options.hint } : {}),
    },
  };
}

const BASIS_SET: ReadonlySet<string> = new Set(DIMENSION_PROVENANCE_BASES);
const SOURCE_TIER_SET: ReadonlySet<string> = new Set(CLARIFICATION_SOURCE_TIERS);

export function handleClarificationTool(
  toolName: string,
  rawArgs: Record<string, unknown>,
  state: ClarificationProtocolState,
): ClarificationOutcome {
  switch (toolName) {
    case 'clarification_ask': {
      const id = typeof rawArgs.id === 'string' ? rawArgs.id.trim() : '';
      const question = typeof rawArgs.question === 'string' ? rawArgs.question.trim() : '';
      if (!id || !question) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.MISSING_PARAM,
          'Both "id" and "question" are required.',
          { details: { id, question } },
        );
      }
      const blocking = rawArgs.blocking !== false;
      const openBlockingCount = state.questions.filter((q) => q.blocking && q.status === 'open').length;
      if (blocking && openBlockingCount >= CLARIFICATION_PROTOCOL_RULES.maxBlockingQuestionsPerBatch) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.BATCH_LIMIT_EXCEEDED,
          `Cannot submit more than ${CLARIFICATION_PROTOCOL_RULES.maxBlockingQuestionsPerBatch} open blocking questions per batch.`,
          {
            details: { openBlockingCount, max: CLARIFICATION_PROTOCOL_RULES.maxBlockingQuestionsPerBatch },
            hint: 'Resolve existing blocking questions or record explicit assumptions with provenance_record.',
          },
        );
      }
      const entry: ClarificationQuestion = {
        id,
        question,
        ...(typeof rawArgs.parameter === 'string' && rawArgs.parameter.trim() ? { parameter: rawArgs.parameter.trim() } : {}),
        ...(typeof rawArgs.defaultValue === 'string' ? { defaultValue: rawArgs.defaultValue } : {}),
        blocking,
        status: 'open',
      };
      state.questions.push(entry);
      return { ok: true, tool: 'clarification_ask', data: { question: entry } };
    }

    case 'clarification_answer': {
      const id = typeof rawArgs.id === 'string' ? rawArgs.id.trim() : '';
      const answer = typeof rawArgs.answer === 'string' ? rawArgs.answer.trim() : '';
      if (!id || !answer) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.MISSING_PARAM,
          'Both "id" and "answer" are required.',
        );
      }
      const q = state.questions.find((item) => item.id === id);
      if (!q) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.QUESTION_NOT_FOUND,
          `Clarification question "${id}" not found.`,
          { details: { id } },
        );
      }
      q.status = 'answered';
      q.answer = answer;
      q.source = typeof rawArgs.source === 'string' && rawArgs.source.trim()
        ? rawArgs.source.trim()
        : 'user_stated';
      return { ok: true, tool: 'clarification_answer', data: { question: q } };
    }

    case 'clarification_list_open': {
      const open = state.questions.filter((q) => q.status === 'open');
      const blocking = open.filter((q) => q.blocking);
      return {
        ok: true,
        tool: 'clarification_list_open',
        data: {
          openCount: open.length,
          blockingCount: blocking.length,
          questions: open,
        },
      };
    }

    case 'provenance_record': {
      const parameter = typeof rawArgs.parameter === 'string' ? rawArgs.parameter.trim() : '';
      const source = typeof rawArgs.source === 'string' ? rawArgs.source.trim() : '';
      const basisRaw = typeof rawArgs.basis === 'string' ? rawArgs.basis.trim() : '';
      const value = rawArgs.value;
      if (!parameter || !source) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.MISSING_PARAM,
          'Both "parameter" and "source" are required.',
        );
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.INVALID_VALUE,
          'Parameter "value" must be a finite number.',
          { details: { parameter, value } },
        );
      }
      if (!BASIS_SET.has(basisRaw)) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.INVALID_BASIS,
          `Unsupported provenance basis "${basisRaw}".`,
          { hint: `Use one of: ${DIMENSION_PROVENANCE_BASES.join(', ')}.` },
        );
      }
      const tierRaw = typeof rawArgs.sourceTier === 'string'
        ? rawArgs.sourceTier.trim()
        : basisRaw === 'assumed'
          ? 'assumed_default'
          : 'user_stated';
      if (!SOURCE_TIER_SET.has(tierRaw)) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.INVALID_SOURCE_TIER,
          `Unsupported sourceTier "${tierRaw}".`,
          { hint: `Use one of: ${CLARIFICATION_SOURCE_TIERS.join(', ')}.` },
        );
      }
      const unit = typeof rawArgs.unit === 'string' && rawArgs.unit.trim() ? rawArgs.unit.trim() : 'mm';
      const existing = state.provenance.find((p) => p.parameter === parameter);
      let conflictDetected = false;
      if (existing && existing.value !== value) {
        conflictDetected = true;
        state.conflicts.push({
          parameter,
          existingValue: existing.value,
          existingSource: existing.source,
          incomingValue: value,
          incomingSource: source,
          resolved: false,
        });
      }
      const record: DimensionProvenanceRecord = {
        parameter,
        value,
        unit,
        basis: basisRaw as DimensionProvenanceBasis,
        source,
        sourceTier: tierRaw as ClarificationSourceTier,
        ...(typeof rawArgs.note === 'string' && rawArgs.note.trim() ? { note: rawArgs.note.trim() } : {}),
      };
      if (existing) {
        const idx = state.provenance.indexOf(existing);
        state.provenance[idx] = record;
      } else {
        state.provenance.push(record);
      }
      return {
        ok: true,
        tool: 'provenance_record',
        data: { record, conflictDetected },
      };
    }

    case 'provenance_list_assumed': {
      const flagged = state.provenance.filter((p) => p.basis === 'assumed' || p.basis === 'ambiguous');
      return {
        ok: true,
        tool: 'provenance_list_assumed',
        data: {
          count: flagged.length,
          parameters: flagged,
          unresolvedConflicts: state.conflicts.filter((c) => !c.resolved),
        },
      };
    }

    case 'clarification_check_gate': {
      const action = typeof rawArgs.action === 'string' && rawArgs.action.trim() ? rawArgs.action.trim() : 'export';
      const openBlocking = state.questions.filter((q) => q.blocking && q.status === 'open');
      if (openBlocking.length > 0) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.GATE_BLOCKED_OPEN_QUESTIONS,
          `Action "${action}" blocked by ${openBlocking.length} open blocking question(s).`,
          {
            details: { action, openBlockingIds: openBlocking.map((q) => q.id) },
            hint: 'Resolve blocking questions via clarification_answer before exporting or quoting.',
          },
        );
      }
      const unresolvedConflicts = state.conflicts.filter((c) => !c.resolved);
      if (unresolvedConflicts.length > 0) {
        return refuse(
          CLARIFICATION_REFUSAL_CODES.GATE_BLOCKED_CONFLICT,
          `Action "${action}" blocked by ${unresolvedConflicts.length} unresolved dimension conflict(s).`,
          {
            details: { action, conflictingParameters: unresolvedConflicts.map((c) => c.parameter) },
            hint: 'Escalate conflicting values to the user instead of silently dropping either source.',
          },
        );
      }
      const assumed = state.provenance.filter((p) => p.basis === 'assumed' || p.basis === 'ambiguous');
      return {
        ok: true,
        tool: 'clarification_check_gate',
        data: {
          action,
          allowed: true,
          assumedCount: assumed.length,
          assumedParameters: assumed.map((p) => p.parameter),
        },
      };
    }

    default:
      return refuse(
        CLARIFICATION_REFUSAL_CODES.UNKNOWN_TOOL,
        `Unknown clarification tool "${toolName}".`,
        { hint: `Use one of: ${CLARIFICATION_MCP_TOOL_NAMES.join(', ')}.` },
      );
  }
}
