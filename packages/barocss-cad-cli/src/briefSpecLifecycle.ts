// Structured MCP/CLI lifecycle helpers for recording/reading design briefs,
// setting requirements, and running check_spec by reusing chat implementations (#4447).
import { briefGaps, patchBrief, saidIn } from '@barocss/cad-model/chat/brief';
import { checkSpec } from '@barocss/cad-model/chat/spec';
import { checkNameOf, checkRequirement, expectedOf, modelHash } from '@barocss/cad-model/chat/specMeta';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import type { Requirement } from '@barocss/cad-model/engine/schema/spec';
import type { CliRefusal } from './refusal.ts';

export const BRIEF_SPEC_LIFECYCLE_TOOL_NAMES = [
  'brief_set',
  'brief_get',
  'requirements_set',
  'check_spec',
] as const;

export type BriefSpecLifecycleToolName = (typeof BRIEF_SPEC_LIFECYCLE_TOOL_NAMES)[number];

export interface BriefSpecMcpToolDescriptor {
  readonly name: BriefSpecLifecycleToolName;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly required: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;
  };
}

export const BRIEF_SPEC_LIFECYCLE_TOOLS: readonly BriefSpecMcpToolDescriptor[] = [
  {
    name: 'brief_set',
    description: 'Record or update design brief fields (purpose, process, material, quantity, envelope, interfaces, loads, finish, notes) using chat patchBrief validation.',
    inputSchema: {
      type: 'object',
      required: ['doc', 'fields'],
      properties: {
        doc: { type: 'object', description: 'Current StudioDoc.' },
        fields: { type: 'object', description: 'Patch map of { field: { value, basis, source?, why? } | null }.' },
        turns: { type: 'array', description: 'Optional user message transcripts to verify stated quotes.' },
      },
    },
  },
  {
    name: 'brief_get',
    description: 'Read the recorded design brief and list missing, assumed, or ambiguous gaps.',
    inputSchema: {
      type: 'object',
      required: ['doc'],
      properties: {
        doc: { type: 'object', description: 'Current StudioDoc.' },
      },
    },
  },
  {
    name: 'requirements_set',
    description: 'Validate and record specification requirements on a StudioDoc, preserving stated/confirmed user entries.',
    inputSchema: {
      type: 'object',
      required: ['doc', 'requirements'],
      properties: {
        doc: { type: 'object', description: 'Current StudioDoc.' },
        requirements: { type: 'array', description: 'List of Requirement objects.' },
        replace: { type: 'boolean', description: 'When true, replace existing non-confirmed requirements.' },
        turns: { type: 'array', description: 'Optional user message transcripts to verify stated sources.' },
      },
    },
  },
  {
    name: 'check_spec',
    description: 'Evaluate a StudioDoc and verify all recorded requirements via checkSpec, surfacing pass, fail, and unknown counts.',
    inputSchema: {
      type: 'object',
      required: ['doc'],
      properties: {
        doc: { type: 'object', description: 'Current StudioDoc.' },
      },
    },
  },
];

export type BriefSpecRefusalResult = {
  readonly ok: false;
  readonly refusal: CliRefusal;
};

export type BriefSetResult = {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly brief: StudioDoc['brief'];
  readonly changed: readonly string[];
  readonly gaps: ReturnType<typeof briefGaps>;
};

export type BriefGetResult = {
  readonly ok: true;
  readonly brief: StudioDoc['brief'] | null;
  readonly gaps: ReturnType<typeof briefGaps>;
};

export type RequirementsSetResult = {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly requirements: readonly { id: string; hard: boolean; check: string }[];
};

export type CheckSpecLifecycleResult = {
  readonly ok: true;
  readonly model_hash: string;
  readonly summary: {
    readonly pass: number;
    readonly fail: number;
    readonly unknown: number;
    readonly hard_failing: number;
  };
  readonly failures: readonly unknown[];
  readonly unknowns: readonly { req_id: string; why: string }[];
};

type EvalFn = (doc: StudioDoc) => Promise<EvalResult | null>;

function refusal(code: string, message: string, details?: Record<string, unknown>): BriefSpecRefusalResult {
  return { ok: false, refusal: { code, message, ...(details ? { details } : {}) } };
}

/** Record or update design brief fields on a StudioDoc via chat `patchBrief`. */
export function setBriefFields(
  doc: StudioDoc,
  fields: unknown,
  turns?: readonly string[],
): BriefSetResult | BriefSpecRefusalResult {
  const res = patchBrief(doc.brief, fields, turns);
  if ('error' in res) {
    return refusal(res.error.code, res.error.message);
  }
  const nextDoc: StudioDoc = res.brief ? { ...doc, brief: res.brief } : (() => {
    const copy = { ...doc };
    delete copy.brief;
    return copy;
  })();
  return {
    ok: true,
    doc: nextDoc,
    brief: res.brief,
    changed: res.changed,
    gaps: briefGaps(res.brief),
  };
}

/** Return the document's recorded brief and any missing, assumed, or ambiguous gaps. */
export function getBriefState(doc: StudioDoc): BriefGetResult {
  return {
    ok: true,
    brief: doc.brief ?? null,
    gaps: briefGaps(doc.brief),
  };
}

/** Validate and attach specification requirements on a StudioDoc (mirrors chat `set_requirements`). */
export function setDocumentRequirements(
  doc: StudioDoc,
  rawList: unknown,
  options: { readonly replace?: boolean; readonly turns?: readonly string[] } = {},
): RequirementsSetResult | BriefSpecRefusalResult {
  if (!Array.isArray(rawList)) {
    return refusal('BAD_REQUIREMENT', 'Pass "requirements": a list of {id, source, hard, basis?, subject?, assume?, check}.');
  }
  for (const r of rawList) {
    const why = checkRequirement(r);
    if (why) return refusal('BAD_REQUIREMENT', why);
  }
  const given = rawList as Requirement[];
  const ids = given.map(r => r.id);
  if (new Set(ids).size !== ids.length) {
    return refusal('DUPLICATE_REQUIREMENT_ID', 'Requirement ids repeat.');
  }
  const turns = options.turns;
  const own = (r: Requirement) => !!r.confirmed || r.said === 'verified';
  for (const r of given) {
    if (r.confirmed !== undefined || r.said !== undefined) {
      return refusal(
        'CONFIRM_IS_THE_USERS',
        `${r.id}: only the user confirms a requirement, in the studio; leave "confirmed" and "said" out.`,
      );
    }
    if ((r.basis ?? 'stated') === 'stated' && turns && !saidIn(r.source, turns)) {
      return refusal(
        'SOURCE_NOT_SAID',
        `${r.id}: "${r.source}" is not in what the user wrote this conversation; quote their words exactly, or say it is assumed.`,
      );
    }
  }
  for (const was of doc.requirements ?? []) {
    if (!own(was)) continue;
    const next = given.find(r => r.id === was.id);
    if (next ? (next.basis ?? 'stated') !== 'stated' : options.replace === true) {
      return refusal(
        'STATED_KEPT',
        `${was.id} was ${was.confirmed ? `confirmed by ${was.confirmed.by}` : 'stated by the user'} ("${was.source}"): an assumption does not ${next ? 'replace' : 'drop'} it.`,
      );
    }
  }
  const marked = given.map(r =>
    (r.basis ?? 'stated') === 'stated'
      ? { ...r, said: turns ? ('verified' as const) : ('unverified' as const) }
      : r,
  );
  const kept = options.replace === true ? [] : (doc.requirements ?? []).filter(r => !ids.includes(r.id));
  const nextDoc: StudioDoc = { ...doc, requirements: [...kept, ...marked] };
  return {
    ok: true,
    doc: nextDoc,
    requirements: (nextDoc.requirements ?? []).map(r => ({
      id: r.id,
      hard: r.hard,
      check: `${checkNameOf(r.check)} ${expectedOf(r.check)}`,
    })),
  };
}

/** Evaluate a StudioDoc and run `checkSpec`, surfacing pass, fail, and unknown outcomes. */
export async function checkDocumentSpec(
  doc: StudioDoc,
  evaluate: EvalFn = async (d: StudioDoc) => evaluateDoc(d, 0, 8, false),
): Promise<CheckSpecLifecycleResult | BriefSpecRefusalResult> {
  if (!doc.requirements?.length) {
    return refusal('NO_REQUIREMENTS', 'There are no requirements yet: set requirements first, from the brief.');
  }
  const evaluated = await evaluate(doc);
  if (!evaluated || !evaluated.ok) {
    return refusal(
      'EVALUATION_FAILED',
      evaluated && !evaluated.ok ? String(evaluated.error) : 'Document failed to evaluate.',
    );
  }
  const report = await checkSpec(doc, evaluated.bodies, evaluate);
  return {
    ok: true,
    model_hash: report.model_hash || modelHash(doc),
    summary: report.summary,
    failures: report.failures,
    unknowns: report.unknowns,
  };
}

/** Dispatch structured MCP tool invocations for the brief/requirements/check_spec family. */
export async function handleBriefSpecLifecycleTool(
  name: string,
  args: Record<string, unknown>,
  evaluate?: EvalFn,
): Promise<
  BriefSetResult | BriefGetResult | RequirementsSetResult | CheckSpecLifecycleResult | BriefSpecRefusalResult
> {
  const doc = args.doc as StudioDoc | undefined;
  if (!doc || typeof doc !== 'object') {
    return refusal('INVALID_INPUT', 'A valid StudioDoc is required in "doc".');
  }
  const turns = Array.isArray(args.turns)
    ? args.turns.filter((t): t is string => typeof t === 'string')
    : undefined;

  switch (name) {
    case 'brief_set':
      return setBriefFields(doc, args.fields, turns);
    case 'brief_get':
      return getBriefState(doc);
    case 'requirements_set':
      return setDocumentRequirements(doc, args.requirements, {
        replace: args.replace === true,
        turns,
      });
    case 'check_spec':
      return checkDocumentSpec(doc, evaluate);
    default:
      return refusal('TOOL_UNKNOWN', `Unknown brief/spec lifecycle tool: ${name}`);
  }
}
