// The v2 `requirements` group's handlers (R3, moved verbatim from chat/tools.ts's runPartTool): the part's
// requirements, set from the brief, and the spec checked against them.
import { saidIn } from '../brief';
import { checkNameOf, checkRequirement, checkSpec, expectedOf, newPolicy, runCheck, updatePolicy, validateSuite } from '../spec';
import type { Requirement } from '../../engine/schema/spec';
import { inspectLocalHeightPlan, isLocalTaskCount } from '../../team/localHeightPlan';
import { digestOf, requirementEvidenceRevision } from '../../util/digest';
import { revisionOf } from '../../util/revision';
import { directInspectionRevision } from '../sweepSource';
import { isThickenWallQuery } from '../thickenWall';
import { type ChatState, type Evaluate, type ToolOutcome, type PartHandler, type PartRun, json, fail } from '../toolKit';
import { isDirectPin, pinnedDirectCandidate } from './directCandidate';

async function setRequirementsTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const list = Array.isArray(args.requirements) ? args.requirements : null;
  if (!list) return fail(state, 'Pass "requirements": a list of {id, source, hard, basis?, subject?, assume?, check: {op, query, value | min, max, tol?, unit?}}.');
  for (const r of list) { const why = checkRequirement(r); if (why) return fail(state, why); }
  const ids = list.map(r => (r as Requirement).id); if (new Set(ids).size !== ids.length) return fail(state, 'Requirement ids repeat.');
  // (The user's say, A6.2: only the user confirms; a stated source is their words, checked against the conversation
  // when there is one; what the user stated or confirmed is not replaced or dropped by an assumption.)
  const given = list as Requirement[], own = (r: Requirement) => !!r.confirmed || r.said === 'verified';
  for (const r of given) {
    if (r.confirmed !== undefined || r.said !== undefined) return fail(state, `[CONFIRM_IS_THE_USERS] ${r.id}: only the user confirms a requirement, in the studio; leave "confirmed" and "said" out.`);
    if ((r.basis ?? 'stated') === 'stated' && state.turns && !saidIn(r.source, state.turns)) return fail(state, `[SOURCE_NOT_SAID] ${r.id}: "${r.source}" is not in what the user wrote this conversation; quote their words exactly, or say it is assumed.`);
  }
  for (const was of state.doc.requirements ?? []) {
    if (!own(was)) continue;
    const next = given.find(r => r.id === was.id);
    if (next ? (next.basis ?? 'stated') !== 'stated' : args.replace === true) return fail(state, `[STATED_KEPT] ${was.id} was ${was.confirmed ? `confirmed by ${was.confirmed.by}` : 'stated by the user'} ("${was.source}"): an assumption does not ${next ? 'replace' : 'drop'} it.`);
  }
  const marked = given.map(r => ((r.basis ?? 'stated') === 'stated' ? { ...r, said: state.turns ? 'verified' as const : 'unverified' as const } : r));
  const kept = args.replace === true ? [] : (state.doc.requirements ?? []).filter(r => !ids.includes(r.id));
  const doc = { ...state.doc, requirements: [...kept, ...marked] };
  return { state: { ...state, doc }, content: json({ ok: true, requirements: doc.requirements.map(r => ({ id: r.id, hard: r.hard, check: `${checkNameOf(r.check)} ${expectedOf(r.check)}` })) }), isError: false, changed: true, summary: `${list.length} requirement${list.length === 1 ? '' : 's'} set` };
}
async function checkCandidateWall(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, dispatch: PartRun): Promise<ToolOutcome> {
  const { requirement, expectedDirectRevision } = args;
  if (typeof requirement !== 'string' || !requirement || !isDirectPin(expectedDirectRevision) || args.validate !== undefined)
    return fail(state, 'Pass the wall requirement ID and both Direct proposal pins.', { code: 'DIRECT_CHECK_INPUT' });
  if (state.partOf || state.doc.instances?.length)
    return fail(state, 'Check an Exact Thicken proposal in a base part without placed parts.', { code: 'DIRECT_CHECK_SCOPE' });
  const baseDirectRevision = directInspectionRevision(state.doc);
  if (expectedDirectRevision !== baseDirectRevision)
    return fail(state, 'The Direct inputs changed. Read query.summary again.', { code: 'DIRECT_CHECK_STALE' });
  const replay = await pinnedDirectCandidate(state, args, baseDirectRevision, evaluate, dispatch, 'CHECK');
  if ('refusal' in replay) return replay.refusal;
  const { candidate, preview, pending } = replay;
  const matches = (preview.doc.requirements ?? []).filter(r => r.id === requirement);
  if (!pending.requirements?.includes(requirement) || matches.length !== 1 || 'kind' in matches[0].check || !isThickenWallQuery(matches[0].check.query.fn))
    return fail(state, 'Choose a radial_wall or planar_wall requirement named by this proposal.', { code: 'DIRECT_CHECK_REQUIREMENT' });
  const { check } = matches[0], result = await runCheck(preview.doc, preview.bodies, evaluate, check);
  return { state, content: json({
    revision: revisionOf(preview.doc), evidenceRevision: requirementEvidenceRevision(preview.doc),
    candidate: { ...candidate, directRevision: directInspectionRevision(preview.doc) },
    requirement, expected: expectedOf(check), unit: 'mm', ...result,
  }), isError: false, changed: false, summary: `${requirement}: ${result.status}` };
}

const checkSpecTool: PartHandler = async (state, args, evaluate, _options, dispatch) => {
  if ([args.requirement, args.proposal, args.expectedProposalRevision, args.expectedDirectRevision].some(value => value !== undefined))
    return checkCandidateWall(state, args, evaluate, dispatch);
  if (!state.doc.requirements?.length) return fail(state, 'There are no requirements yet: set_requirements first, from the brief.');
  const { outcomes, ...report } = await checkSpec(state.doc, state.bodies, evaluate);
  // (validate: the suite against cheap mutants, to catch checks that cannot fail; the policy: best, rounds, hint.)
  const validation = args.validate === true ? await validateSuite(state.doc, state.bodies, evaluate, outcomes) : undefined;
  const turns = typeof process !== 'undefined' && process.env?.CAD_MAX_TURNS ? Number(process.env.CAD_MAX_TURNS) : undefined;
  const { policy, out } = updatePolicy(state.policy ?? newPolicy(), state.doc, report, outcomes, turns);
  return { state: { ...state, policy }, content: json({ ...report, ...(validation ?? {}), policy: out }), isError: false, changed: false, summary: `${report.summary.pass} pass, ${report.summary.fail} fail, ${report.summary.unknown} unknown` };
};

async function inspectLocalTaskPlanTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const { occurrences, expectedRevision } = args;
  if (!Array.isArray(occurrences) || !isLocalTaskCount(occurrences.length) || new Set(occurrences).size !== occurrences.length
    || !Array.from(occurrences).every(id => typeof id === 'string' && !!id && id === id.trim() && id.length <= 128))
    return fail(state, 'Select one to three distinct occurrence IDs.');
  if (expectedRevision !== undefined && (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)))
    return fail(state, 'expectedRevision must be a SHA-256 model revision.');
  const revision = digestOf(state.doc);
  if (expectedRevision !== undefined && revision !== expectedRevision)
    return fail(state, '[OUTPUT_STALE] The model changed. Read the local task plan again.', { revision });
  const inspection = inspectLocalHeightPlan(state.doc, occurrences, { projectId: 'studio', documentId: 'working-model' });
  const issues = 'error' in inspection ? [inspection.error] : inspection.issues;
  const tasks = 'error' in inspection ? [] : inspection.plan.tasks.map(task => task.writes);
  const targets = 'error' in inspection ? [] : inspection.targets;
  const status = issues.length ? 'blocked' : 'ready';
  const dimension = tasks.some(task => task.field !== 'height') ? 'dimension' : 'height';
  return { state, content: json({ revision, status, occurrences, tasks, targets, issues }), isError: false, changed: false,
    summary: status === 'ready' ? `${targets.length} local ${dimension} target${targets.length === 1 ? '' : 's'} ready` : `${issues.length} local planning issue${issues.length === 1 ? '' : 's'}` };
}

/** The requirement group's handlers, by v1 tool name (R3). */
export const REQUIREMENT_HANDLERS: Readonly<Record<string, PartHandler>> = { set_requirements: setRequirementsTool, check_spec: checkSpecTool, inspect_local_task_plan: inspectLocalTaskPlanTool };
