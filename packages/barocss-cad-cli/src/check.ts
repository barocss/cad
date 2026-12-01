import { checkOutput, type BrepBodyTopology } from '@barocss/cad';
import { interference } from '@barocss/cad-model/analysis/analysis';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import { checkSpec } from '@barocss/cad-model/chat/spec';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, snapshotOf, type BodyResult, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { drawingInputs } from '@barocss/cad-model/drawing/inputs';
import { drawingIssues, issueContext } from '@barocss/cad-model/drawing/issues';
import { sheetsIssues } from '@barocss/cad-model/drawing/sheetSet';
import { readDrawing } from '@barocss/cad-model/drawing/types';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { roundNum, toCliRefusal, type CliRefusal } from './refusal.ts';

export interface BrepOutputCheck {
  scope: string;
  outputId: string;
  key: string;
  valid: boolean;
  counts: {
    bodies: number;
    shells: number;
    faces: number;
    loops: number;
    coedges: number;
    edges: number;
    vertices: number;
  };
  topology: readonly BrepBodyTopology[];
  maximumVertexGap: number;
  maximumPcurveGap: number;
  maximumEdgeSurfaceGap: number;
  issues: readonly string[];
}

export interface CheckReport {
  schema: 'barocss-cad-check';
  version: 1;
  ok: boolean;
  exitCode: 0 | 1 | 3;
  file?: string;
  revision: string;
  digest: string;
  evaluation: {
    ok: boolean;
    bodyCount: number;
    error?: CliRefusal;
  };
  brep: {
    valid: boolean;
    checkedOutputs: number;
    issueCount: number;
    outputs: BrepOutputCheck[];
  };
  drawing: {
    present: boolean;
    ok: boolean;
    errorCount: number;
    warningCount: number;
    issues: Array<{ sheet?: number; code: string; severity: string; message: string }>;
    error?: string;
  };
  assembly: {
    present: boolean;
    ok: boolean;
    instanceCount: number;
    mateCount: number;
    problems: Array<{ mate?: string; code?: string; reason: string }>;
    interferences: Array<{ a: string; b: string; overlapMm3: number }>;
  };
  requirements: {
    present: boolean;
    ok: boolean;
    hardFail: boolean;
    passCount: number;
    failCount: number;
    unknownCount: number;
    failures: unknown[];
    unknowns: unknown[];
  };
  refusals: CliRefusal[];
}

function collectStrictBrepChecks(
  doc: StudioDoc,
  prefix: string,
  seenRevisions: Set<string>,
  out: BrepOutputCheck[],
): void {
  if (doc.nodes.length > 0) {
    const rev = revisionOf(doc);
    if (prefix === 'base' || !seenRevisions.has(rev)) {
      if (prefix !== 'base') seenRevisions.add(rev);
      const snap = snapshotOf(doc);
      for (const output of snap.outputs) {
        const rep = checkOutput(output);
        out.push({
          scope: prefix,
          outputId: output.id,
          key: output.id,
          valid: rep.valid,
          counts: rep.counts,
          topology: rep.topology,
          maximumVertexGap: roundNum(rep.maximumVertexGap, 9),
          maximumPcurveGap: roundNum(rep.maximumPcurveGap, 9),
          maximumEdgeSurfaceGap: roundNum(rep.maximumEdgeSurfaceGap, 9),
          issues: rep.issues,
        });
      }
    }
  }

  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    const childPrefix = prefix === 'base' ? inst.id : `${prefix}/${inst.id}`;
    collectStrictBrepChecks((inst as PartInstance).doc, childPrefix, seenRevisions, out);
  }
}

function summarizeDrawing(doc: StudioDoc): CheckReport['drawing'] {
  if (!doc.drawing) {
    return { present: false, ok: true, errorCount: 0, warningCount: 0, issues: [] };
  }
  const settings = readDrawing(doc.drawing);
  const inputs = drawingInputs(doc, settings);
  if (typeof inputs === 'string') {
    return {
      present: true,
      ok: false,
      errorCount: 1,
      warningCount: 0,
      issues: [{ code: 'DRAWING_PROJECTION_FAILED', severity: 'error', message: inputs }],
      error: inputs,
    };
  }
  const rawIssues = settings.sheets?.length
    ? sheetsIssues(inputs).map(item => ({
        sheet: item.sheet,
        code: item.issue.code,
        severity: item.issue.severity,
        message: item.issue.message,
      }))
    : drawingIssues(issueContext(inputs)).map(issue => ({
        code: issue.code,
        severity: issue.severity,
        message: issue.message,
      }));
  const errorCount = rawIssues.filter(i => i.severity === 'error').length;
  const warningCount = rawIssues.filter(i => i.severity === 'warning').length;
  return {
    present: true,
    ok: errorCount === 0,
    errorCount,
    warningCount,
    issues: rawIssues,
  };
}

/** Runs strict B-rep, drawing, assembly, and requirement diagnostics on a document. */
export async function checkDocument(doc: StudioDoc, file?: string): Promise<CheckReport> {
  const revision = revisionOf(doc);
  const digest = digestOf(doc);
  const evalFn = async (d: StudioDoc): Promise<EvalResult | null> => evaluateDoc(d, 0, 8, false);
  const evaluated = evaluateDoc(doc, 0, 8, false);
  const refusals: CliRefusal[] = [];

  if (!evaluated.ok) {
    const errRefusal = toCliRefusal(evaluated.error, 'EVALUATION_FAILED');
    refusals.push(errRefusal);
    return {
      schema: 'barocss-cad-check',
      version: 1,
      ok: false,
      exitCode: 1,
      ...(file ? { file } : {}),
      revision,
      digest,
      evaluation: { ok: false, bodyCount: 0, error: errRefusal },
      brep: { valid: false, checkedOutputs: 0, issueCount: 1, outputs: [] },
      drawing: { present: Boolean(doc.drawing), ok: !doc.drawing, errorCount: doc.drawing ? 1 : 0, warningCount: 0, issues: [] },
      assembly: {
        present: (doc.instances?.length ?? 0) > 0 || (doc.mates?.length ?? 0) > 0,
        ok: true,
        instanceCount: doc.instances?.length ?? 0,
        mateCount: doc.mates?.length ?? 0,
        problems: [],
        interferences: [],
      },
      requirements: {
        present: (doc.requirements?.length ?? 0) > 0,
        ok: true,
        hardFail: false,
        passCount: 0,
        failCount: 0,
        unknownCount: 0,
        failures: [],
        unknowns: [],
      },
      refusals,
    };
  }

  const bodies: readonly BodyResult[] = evaluated.bodies;

  // 1. Strict B-rep checks across root doc and placed instance definitions
  const brepOutputs: BrepOutputCheck[] = [];
  let brepValid = true;
  let brepIssueCount = 0;
  try {
    collectStrictBrepChecks(doc, 'base', new Set<string>(), brepOutputs);
    for (const o of brepOutputs) {
      if (!o.valid) {
        brepValid = false;
        brepIssueCount += Math.max(1, o.issues.length);
      }
    }
    if (!brepValid) {
      const firstInvalid = brepOutputs.find(o => !o.valid);
      refusals.push({
        code: 'BREP_INVALID',
        message: `Strict B-rep check failed on ${firstInvalid?.scope ?? 'part'} (${brepIssueCount} issue${brepIssueCount === 1 ? '' : 's'}).`,
        details: { issueCount: brepIssueCount },
      });
    }
  } catch (error) {
    brepValid = false;
    brepIssueCount += 1;
    refusals.push(toCliRefusal(error, 'BREP_INVALID'));
  }

  // 2. Drawing checks
  let drawing: CheckReport['drawing'];
  try {
    drawing = summarizeDrawing(doc);
    if (!drawing.ok) {
      refusals.push({
        code: 'DRAWING_INVALID',
        message: `Drawing has ${drawing.errorCount} error${drawing.errorCount === 1 ? '' : 's'}.`,
        details: { errorCount: drawing.errorCount, warningCount: drawing.warningCount },
      });
    }
  } catch (error) {
    const r = toCliRefusal(error, 'DRAWING_INVALID');
    drawing = {
      present: Boolean(doc.drawing),
      ok: false,
      errorCount: 1,
      warningCount: 0,
      issues: [{ code: r.code, severity: 'error', message: r.message }],
      error: r.message,
    };
    refusals.push(r);
  }

  // 3. Assembly checks (mate solve + solid interference when instances exist)
  const hasAssembly = (doc.instances?.length ?? 0) > 0 || (doc.mates?.length ?? 0) > 0;
  const solved = hasAssembly ? solveDoc(doc) : { doc, problems: [] };
  const assemblyProblems = solved.problems.map(p => ({
    mate: p.mate,
    reason: p.reason,
    ...(p.pattern ? { pattern: p.pattern } : {}),
  }));
  const interferences: Array<{ a: string; b: string; overlapMm3: number }> = [];
  if (hasAssembly && bodies.length > 1) {
    try {
      const pairs = await interference(doc, bodies, evalFn);
      for (const pair of pairs) {
        if (typeof pair.overlap === 'number' && pair.overlap > 1e-6 && typeof pair.a === 'string' && typeof pair.b === 'string') {
          interferences.push({ a: pair.a, b: pair.b, overlapMm3: roundNum(pair.overlap, 6) });
        }
      }
    } catch {
      // Non-fatal if interference probe cannot run on special body types; solve problems remain authoritative.
    }
  }
  const assemblyOk = assemblyProblems.length === 0;
  if (!assemblyOk) {
    refusals.push({
      code: 'ASSEMBLY_SOLVE_FAILED',
      message: assemblyProblems[0]?.reason ?? 'Assembly mate solve failed.',
      details: { problemCount: assemblyProblems.length },
    });
  }

  // 4. Specification / Requirement checks
  let requirements: CheckReport['requirements'] = {
    present: false,
    ok: true,
    hardFail: false,
    passCount: 0,
    failCount: 0,
    unknownCount: 0,
    failures: [],
    unknowns: [],
  };
  if ((doc.requirements?.length ?? 0) > 0) {
    const spec = await checkSpec(doc, bodies, evalFn);
    const hardFail = spec.summary.hard_failing > 0;
    requirements = {
      present: true,
      ok: !hardFail && spec.summary.fail === 0,
      hardFail,
      passCount: spec.summary.pass,
      failCount: spec.summary.fail,
      unknownCount: spec.summary.unknown,
      failures: spec.failures,
      unknowns: spec.unknowns,
    };
    if (hardFail) {
      refusals.push({
        code: 'REQUIREMENT_FAILED',
        message: `${spec.summary.hard_failing} hard requirement${spec.summary.hard_failing === 1 ? '' : 's'} failed.`,
        details: { hardFailing: spec.summary.hard_failing, fail: spec.summary.fail },
      });
    }
  }

  const coreOk = brepValid && drawing.ok && assemblyOk;
  const ok = coreOk && !requirements.hardFail;
  const exitCode: 0 | 1 | 3 = !coreOk ? 1 : requirements.hardFail ? 3 : 0;

  return {
    schema: 'barocss-cad-check',
    version: 1,
    ok,
    exitCode,
    ...(file ? { file } : {}),
    revision,
    digest,
    evaluation: { ok: true, bodyCount: bodies.length },
    brep: {
      valid: brepValid,
      checkedOutputs: brepOutputs.length,
      issueCount: brepIssueCount,
      outputs: brepOutputs,
    },
    drawing,
    assembly: {
      present: hasAssembly,
      ok: assemblyOk,
      instanceCount: doc.instances?.length ?? 0,
      mateCount: doc.mates?.length ?? 0,
      problems: assemblyProblems,
      interferences,
    },
    requirements,
    refusals,
  };
}
