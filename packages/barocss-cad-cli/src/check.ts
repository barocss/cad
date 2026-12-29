import {
  CHECK_PROVENANCE_REGISTRY,
  brepMassProperties,
  booleanAnalytic,
  buildEvidenceReport,
  checkOutput,
  transformBrep,
  type Brep,
  type BrepBodyTopology,
  type EvidenceCheckInput,
  type EvidenceReport,
} from '@barocss/cad';
import { interference } from '@barocss/cad-model/analysis/analysis';
import {
  auditAssemblyStructure,
  type AssemblyStructureAuditOptions,
  type AssemblyStructureAuditReport,
} from '@barocss/cad-model/analysis/assemblyStructureAudit';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import { draftWarning, unconfirmed, unitAssumptions } from '@barocss/cad-agent/brief';
import { checkSpec } from '@barocss/cad-agent/spec';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, snapshotOf, type BodyResult, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { matMul, rotationMatrix } from '@barocss/cad-model/engine/placement';
import { drawingInputs } from '@barocss/cad-drawing/issues';
import { drawingIssues, issueContext } from '@barocss/cad-drawing/issues';
import { sheetsIssues } from '@barocss/cad-drawing/sheets';
import { readDrawing } from '@barocss/cad-drawing/sheets';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import {
  ANALYSIS_KINDS,
  verifyAnalysisEvidenceFreshness,
  type AnalysisKind,
} from './analysisEvidence.ts';
import {
  evaluateDocDesignRules,
  type DocDesignRulesOptions,
  type DocDesignRulesReport,
} from './designRules.ts';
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

export interface CheckDocumentOptions {
  /** Strict mode: fails gate (`ok: false`, `exitCode: 1`) if any check has status `NOT_RUN`. */
  readonly strict?: boolean;
  /** Opt-in strict grounding mode: fails gate (`ok: false`, `exitCode: 1`) with `GROUNDING_UNCONFIRMED` if any draft dimension is unconfirmed. */
  readonly strictGrounding?: boolean;
  /** Allow non-zero solid interference without failing the assembly check gate (default `false`). */
  readonly allowInterference?: boolean;
  /** Optional override for the assembly interference probe (primarily for testing). */
  readonly interferenceProbe?: typeof interference;
  /** Checker version string bound into the hash-verified `evidence` report. */
  readonly checkerVersion?: string;
  /** Verification surface recorded on the `evidence` report (default `'cli'`). */
  readonly surface?: 'cli' | 'mcp' | 'validator';
  /** Optional assembly structural audit options (`true` runs with defaults, #4930). */
  readonly audit?: boolean | AssemblyStructureAuditOptions;
  /** Optional CAE analysis evidence checks to include in `checkDocument` (#4443). */
  readonly analysis?: {
    /** Subset of analysis kinds to include (default: all four: fea, dfm, thermal, tolerance). */
    readonly kinds?: readonly AnalysisKind[];
    /** Pre-computed hash-bound `EvidenceReport`s verified for freshness against the current doc/spec. */
    readonly reports?: Partial<Record<AnalysisKind, EvidenceReport>>;
  };
  /** Optional deterministic assembly design-rules validation (#4841): disassembly/interlock, DOF/over-constraint, tolerance interference, fastener access, and sequential state carryover. */
  readonly designRules?: boolean | DocDesignRulesOptions;
}

const DEFAULT_CHECKER_VERSION = 'barocss-cad-check-v1';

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
    interferenceProbeError?: string;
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
  grounding?: {
    unconfirmedCount: number;
    unconfirmedKeys: string[];
    warnings: string[];
    strictBlocked: boolean;
  };
  /** Optional deterministic assembly design-rules validation report (#4841). */
  designRules?: DocDesignRulesReport;
  /** Optional read-only assembly structural audit report when `options.audit` is enabled (#4930). */
  structureAudit?: AssemblyStructureAuditReport;
  /** Canonical 5-state hash-bound evidence report separating Gate (correctness) from Coverage (progress). */
  evidence: EvidenceReport;
  refusals: CliRefusal[];
}

function collectStrictBrepChecks(
  doc: StudioDoc,
  prefix: string,
  seenRevisions: Set<string>,
  snapByRev: Map<string, ReturnType<typeof snapshotOf>>,
  out: BrepOutputCheck[],
): void {
  if (doc.nodes.length > 0) {
    const rev = revisionOf(doc);
    if (prefix === 'base' || !seenRevisions.has(rev)) {
      if (prefix !== 'base') seenRevisions.add(rev);
      let snap = snapByRev.get(rev);
      if (!snap) {
        snap = snapshotOf(doc);
        snapByRev.set(rev, snap);
      }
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
    collectStrictBrepChecks((inst as PartInstance).doc, childPrefix, seenRevisions, snapByRev, out);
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
export async function checkDocument(
  doc: StudioDoc,
  file?: string,
  options: CheckDocumentOptions = {},
): Promise<CheckReport> {
  const strict = options.strict === true;
  const checkerVersion = options.checkerVersion ?? DEFAULT_CHECKER_VERSION;
  const surface = options.surface ?? 'cli';
  const revision = revisionOf(doc);
  const digest = digestOf(doc);
  const evidenceInputs = {
    docCanonical: `${revision}:${digest}`,
    ...(doc.requirements?.length ? { specCanonical: JSON.stringify(doc.requirements) } : {}),
  };
  const evalFn = async (d: StudioDoc): Promise<EvalResult | null> => evaluateDoc(d, 0, 8, false);
  const evaluated = evaluateDoc(doc, 0, 8, false);
  const refusals: CliRefusal[] = [];

  const stampRegisteredProvenance = (list: readonly EvidenceCheckInput[]): EvidenceCheckInput[] =>
    list.map(c =>
      c.provenance !== undefined
        ? c
        : Object.prototype.hasOwnProperty.call(CHECK_PROVENANCE_REGISTRY, c.id)
          ? { ...c, provenance: CHECK_PROVENANCE_REGISTRY[c.id].provenance }
          : c,
    );

  if (!evaluated.ok) {
    const errRefusal = toCliRefusal(evaluated.error, 'EVALUATION_FAILED');
    refusals.push(errRefusal);
    const hasAssemblyEarly = (doc.instances?.length ?? 0) > 0 || (doc.mates?.length ?? 0) > 0;
    const hasReqsEarly = (doc.requirements?.length ?? 0) > 0;
    const evidence = buildEvidenceReport({
      checkerVersion,
      surface,
      strict,
      inputs: evidenceInputs,
      checks: stampRegisteredProvenance([
        { id: 'evaluation', name: 'Document Evaluation', status: 'ERROR', gap: 'cannot_build', reason: errRefusal.message },
        { id: 'brep', name: 'Strict B-rep Topology', status: 'NOT_RUN', gap: 'cannot_build', reason: 'Skipped because document evaluation failed.' },
        doc.drawing
          ? { id: 'drawing', name: 'Drawing Projection & Rules', status: 'NOT_RUN', gap: 'cannot_build', reason: 'Skipped because document evaluation failed.' }
          : { id: 'drawing', name: 'Drawing Projection & Rules', status: 'SKIP', reason: 'Document has no drawing settings.' },
        hasAssemblyEarly
          ? { id: 'assembly', name: 'Assembly Mates & Interference', status: 'NOT_RUN', gap: 'cannot_build', reason: 'Skipped because document evaluation failed.' }
          : { id: 'assembly', name: 'Assembly Mates & Interference', status: 'SKIP', reason: 'Document has no assembly instances or mates.' },
        hasReqsEarly
          ? { id: 'requirements', name: 'Specification Requirements', status: 'NOT_RUN', gap: 'cannot_build', reason: 'Skipped because document evaluation failed.' }
          : { id: 'requirements', name: 'Specification Requirements', status: 'SKIP', reason: 'Document has no specification requirements.' },
      ]),
    });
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
        present: hasAssemblyEarly,
        ok: true,
        instanceCount: doc.instances?.length ?? 0,
        mateCount: doc.mates?.length ?? 0,
        problems: [],
        interferences: [],
      },
      requirements: {
        present: hasReqsEarly,
        ok: true,
        hardFail: false,
        passCount: 0,
        failCount: 0,
        unknownCount: 0,
        failures: [],
        unknowns: [],
      },
      evidence,
      refusals,
    };
  }

  const bodies: readonly BodyResult[] = evaluated.bodies;

  // 1. Strict B-rep checks across root doc and placed instance definitions
  const brepOutputs: BrepOutputCheck[] = [];
  const snapByRev = new Map<string, ReturnType<typeof snapshotOf>>();
  let brepValid = true;
  let brepIssueCount = 0;
  let brepErrorDetail: string | undefined;
  try {
    collectStrictBrepChecks(doc, 'base', new Set<string>(), snapByRev, brepOutputs);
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
    const r = toCliRefusal(error, 'BREP_INVALID');
    brepErrorDetail = r.message;
    refusals.push(r);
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
  let interferenceProbeError: string | undefined;
  if (hasAssembly) {
    try {
      if (options.interferenceProbe) {
        const pairs = await options.interferenceProbe(solved.doc, bodies, evalFn);
        for (const pair of pairs) {
          if (typeof pair.overlap === 'number' && pair.overlap > 1e-6 && typeof pair.a === 'string' && typeof pair.b === 'string') {
            interferences.push({ a: pair.a, b: pair.b, overlapMm3: roundNum(pair.overlap, 6) });
          }
        }
      } else {
        if (bodies.length > 1) {
          const pairs = await interference(solved.doc, bodies, evalFn);
          for (const pair of pairs) {
            if (typeof pair.overlap === 'number' && pair.overlap > 1e-6 && typeof pair.a === 'string' && typeof pair.b === 'string') {
              interferences.push({ a: pair.a, b: pair.b, overlapMm3: roundNum(pair.overlap, 6) });
            }
          }
        }
        if ((solved.doc.instances?.length ?? 0) > 0) {
          type MutMat3 = [number, number, number, number, number, number, number, number, number];
          type MutVec3 = [number, number, number];
          const IDENTITY: MutMat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
          type PlacedSolid = {
            partId: string;
            brep: Brep;
            R: MutMat3;
            t: MutVec3;
            min: MutVec3;
            max: MutVec3;
            worldBrep?: Brep;
          };
          const placedSolids: PlacedSolid[] = [];
          const getSnap = (d: StudioDoc): ReturnType<typeof snapshotOf> => {
            const rev = revisionOf(d);
            let s = snapByRev.get(rev);
            if (!s) {
              s = snapshotOf(d);
              snapByRev.set(rev, s);
            }
            return s;
          };
          const applyMat3 = (m: MutMat3, v: readonly [number, number, number]): MutVec3 => [
            m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
            m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
            m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
          ];
          const worldBoundsOf = (brep: Brep, R: MutMat3, t: MutVec3): { min: MutVec3; max: MutVec3 } => {
            const min: MutVec3 = [Infinity, Infinity, Infinity];
            const max: MutVec3 = [-Infinity, -Infinity, -Infinity];
            for (const v of brep.vertices) {
              const p = v.point;
              const wx = R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + t[0];
              const wy = R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + t[1];
              const wz = R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2];
              if (wx < min[0]) min[0] = wx;
              if (wy < min[1]) min[1] = wy;
              if (wz < min[2]) min[2] = wz;
              if (wx > max[0]) max[0] = wx;
              if (wy > max[1]) max[1] = wy;
              if (wz > max[2]) max[2] = wz;
            }
            return { min, max };
          };
          const collectSolids = (
            partDoc: StudioDoc,
            partId: string,
            parentR: MutMat3,
            parentT: MutVec3,
          ) => {
            if (partDoc.nodes.length > 0) {
              const snap = getSnap(partDoc);
              for (const out of snap.outputs) {
                if (out.brep.bodies.some(b => b.kind === 'solid') && out.brep.vertices.length > 0) {
                  const { min, max } = worldBoundsOf(out.brep, parentR, parentT);
                  placedSolids.push({ partId, brep: out.brep, R: [...parentR], t: [...parentT], min, max });
                }
              }
            }
            for (const inst of partDoc.instances ?? []) {
              if (inst.hidden) continue;
              const localR = rotationMatrix(inst.rotation);
              const worldR = matMul(parentR, localR);
              const rOff = applyMat3(parentR, inst.position);
              const worldT: MutVec3 = [parentT[0] + rOff[0], parentT[1] + rOff[1], parentT[2] + rOff[2]];
              collectSolids(inst.doc, partId === 'base' ? inst.id : partId, worldR, worldT);
            }
          };
          collectSolids(solved.doc, 'base', IDENTITY, [0, 0, 0]);
          const getWorldBrep = (s: PlacedSolid): Brep => {
            if (!s.worldBrep) {
              const isId =
                s.t[0] === 0 && s.t[1] === 0 && s.t[2] === 0
                && s.R[0] === 1 && s.R[4] === 1 && s.R[8] === 1
                && s.R[1] === 0 && s.R[2] === 0 && s.R[3] === 0 && s.R[5] === 0 && s.R[6] === 0 && s.R[7] === 0;
              s.worldBrep = isId ? s.brep : transformBrep(s.brep, { matrix: [...s.R], offset: [...s.t] });
            }
            return s.worldBrep;
          };
          const pairOverlap = new Map<string, { a: string; b: string; overlap: number }>();
          for (let i = 0; i < placedSolids.length; i++) {
            const A = placedSolids[i];
            for (let j = i + 1; j < placedSolids.length; j++) {
              const B = placedSolids[j];
              if (A.partId === B.partId) continue;
              // Fast O(1) strict-penetration AABB pre-filter (skips disjoint and flush-mated faces)
              if (
                A.max[0] <= B.min[0] + 1e-6 || B.max[0] <= A.min[0] + 1e-6
                || A.max[1] <= B.min[1] + 1e-6 || B.max[1] <= A.min[1] + 1e-6
                || A.max[2] <= B.min[2] + 1e-6 || B.max[2] <= A.min[2] + 1e-6
              ) {
                continue;
              }
              let vol = 0;
              try {
                const inter = booleanAnalytic(getWorldBrep(A), getWorldBrep(B), 'intersection', { id: 'check_inter' });
                if (inter && inter.faces.length > 0) {
                  const mp = brepMassProperties(inter, 1);
                  if (Number.isFinite(mp.volume) && mp.volume > 0) vol = mp.volume;
                }
              } catch {
                vol = 0;
              }
              if (vol > 1e-6) {
                const key = A.partId < B.partId ? `${A.partId}\0${B.partId}` : `${B.partId}\0${A.partId}`;
                const prev = pairOverlap.get(key);
                if (prev) prev.overlap += vol;
                else pairOverlap.set(key, { a: A.partId < B.partId ? A.partId : B.partId, b: A.partId < B.partId ? B.partId : A.partId, overlap: vol });
              }
            }
          }
          for (const rec of pairOverlap.values()) {
            interferences.push({ a: rec.a, b: rec.b, overlapMm3: roundNum(rec.overlap, 6) });
          }
        }
      }
    } catch (error) {
      interferenceProbeError = error instanceof Error ? error.message : String(error);
    }
  }
  const hasBlockingInterference = interferences.length > 0 && options.allowInterference !== true;
  const assemblyOk = assemblyProblems.length === 0 && !hasBlockingInterference;
  if (assemblyProblems.length > 0) {
    refusals.push({
      code: 'ASSEMBLY_SOLVE_FAILED',
      message: assemblyProblems[0]?.reason ?? 'Assembly mate solve failed.',
      details: { problemCount: assemblyProblems.length },
    });
  }
  if (hasBlockingInterference) {
    const totalOverlapMm3 = roundNum(interferences.reduce((s, p) => s + p.overlapMm3, 0), 6);
    refusals.push({
      code: 'ASSEMBLY_INTERFERENCE',
      message: `Assembly has ${interferences.length} solid interference${interferences.length === 1 ? '' : 's'} (total ${totalOverlapMm3} mm³).`,
      details: {
        interferenceCount: interferences.length,
        totalOverlapMm3,
        pairs: interferences,
      },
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
  let hardFailCount = 0;
  let softFailCount = 0;
  if ((doc.requirements?.length ?? 0) > 0) {
    const spec = await checkSpec(doc, bodies, evalFn);
    hardFailCount = spec.summary.hard_failing;
    softFailCount = Math.max(0, spec.summary.fail - spec.summary.hard_failing);
    const hardFail = hardFailCount > 0;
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
        message: `${hardFailCount} hard requirement${hardFailCount === 1 ? '' : 's'} failed.`,
        details: { hardFailing: hardFailCount, fail: spec.summary.fail },
      });
    }
  }

  const evidenceChecks: EvidenceCheckInput[] = [
    {
      id: 'evaluation',
      name: 'Document Evaluation',
      status: 'PASS',
      observation: { metric: 'body_count', observed: bodies.length, unit: 'bodies' },
    },
    brepErrorDetail !== undefined
      ? {
          id: 'brep',
          name: 'Strict B-rep Topology',
          status: 'ERROR',
          gap: 'cannot_measure',
          reason: brepErrorDetail,
        }
      : brepOutputs.length === 0
        ? {
            id: 'brep',
            name: 'Strict B-rep Topology',
            status: 'NOT_RUN',
            gap: 'not_attempted',
            reason: 'No solid B-rep outputs were produced to check.',
          }
        : brepValid
          ? {
              id: 'brep',
              name: 'Strict B-rep Topology',
              status: 'PASS',
              observation: {
                metric: 'brep_outputs_valid',
                observed: brepOutputs.length,
                expected: brepOutputs.length,
                detail: `maxVertexGap=${Math.max(...brepOutputs.map(o => o.maximumVertexGap))}`,
              },
            }
          : {
              id: 'brep',
              name: 'Strict B-rep Topology',
              status: 'FAIL',
              gap: 'failed',
              observation: { metric: 'brep_issue_count', observed: brepIssueCount, expected: 0 },
              reason: `Strict B-rep check failed with ${brepIssueCount} issue(s).`,
            },
    !drawing.present
      ? { id: 'drawing', name: 'Drawing Projection & Rules', status: 'SKIP', reason: 'Document has no drawing settings.' }
      : drawing.error !== undefined
        ? {
            id: 'drawing',
            name: 'Drawing Projection & Rules',
            status: 'ERROR',
            gap: 'cannot_measure',
            reason: drawing.error,
          }
        : drawing.ok
          ? {
              id: 'drawing',
              name: 'Drawing Projection & Rules',
              status: 'PASS',
              observation: { metric: 'drawing_error_count', observed: 0, expected: 0 },
            }
          : {
              id: 'drawing',
              name: 'Drawing Projection & Rules',
              status: 'FAIL',
              gap: 'failed',
              observation: { metric: 'drawing_error_count', observed: drawing.errorCount, expected: 0 },
              reason: `Drawing has ${drawing.errorCount} error(s).`,
            },
    !hasAssembly
      ? { id: 'assembly', name: 'Assembly Mates & Interference', status: 'SKIP', reason: 'Document has no assembly instances or mates.' }
      : assemblyProblems.length > 0
        ? {
            id: 'assembly',
            name: 'Assembly Mates & Interference',
            status: 'FAIL',
            gap: 'failed',
            observation: { metric: 'assembly_problems', observed: assemblyProblems.length, expected: 0 },
            reason: assemblyProblems[0]?.reason ?? 'Assembly mate solve failed.',
          }
        : hasBlockingInterference
          ? {
              id: 'assembly',
              name: 'Assembly Mates & Interference',
              status: 'FAIL',
              gap: 'failed',
              observation: {
                metric: 'interference_count',
                observed: interferences.length,
                expected: 0,
                detail: interferences.map(p => `${p.a}↔${p.b} (${p.overlapMm3} mm³)`).join(', '),
              },
              reason: `Assembly has ${interferences.length} solid interference${interferences.length === 1 ? '' : 's'}.`,
            }
          : interferenceProbeError !== undefined
            ? {
                id: 'assembly',
                name: 'Assembly Mates & Interference',
                status: 'NOT_RUN',
                gap: 'cannot_measure',
                reason: `Assembly interference probe failed: ${interferenceProbeError}`,
              }
            : {
                id: 'assembly',
                name: 'Assembly Mates & Interference',
                status: 'PASS',
                observation: {
                  metric: 'assembly_problems',
                  observed: 0,
                  expected: 0,
                  ...(interferences.length > 0 ? { detail: `${interferences.length} interference(s) allowed by policy` } : {}),
                },
              },
    !requirements.present
      ? { id: 'requirements', name: 'Specification Requirements', status: 'SKIP', reason: 'Document has no specification requirements.' }
      : requirements.hardFail
        ? {
            id: 'requirements',
            name: 'Specification Requirements',
            status: 'FAIL',
            gap: 'failed',
            observation: {
              metric: 'hard_requirements_failed',
              observed: hardFailCount,
              expected: 0,
              ...(softFailCount > 0 ? { detail: `${softFailCount} non-blocking soft requirement(s) also failed.` } : {}),
            },
            reason: `${hardFailCount} hard requirement(s) failed${softFailCount > 0 ? ` (${softFailCount} soft requirement(s) also failed)` : ''}.`,
            meta: {
              hardFailCount,
              softFailCount,
              failCount: requirements.failCount,
              passCount: requirements.passCount,
              unknownCount: requirements.unknownCount,
            },
          }
        : requirements.unknownCount > 0
          ? {
              id: 'requirements',
              name: 'Specification Requirements',
              status: 'NOT_RUN',
              gap: 'cannot_measure',
              reason: `${requirements.unknownCount} requirement(s) could not be measured${softFailCount > 0 ? ` (${softFailCount} non-blocking soft requirement(s) failed)` : ''}.`,
              ...(softFailCount > 0
                ? {
                    meta: {
                      hardFailCount: 0,
                      softFailCount,
                      failCount: requirements.failCount,
                      passCount: requirements.passCount,
                      unknownCount: requirements.unknownCount,
                    },
                  }
                : {}),
            }
          : softFailCount > 0
            ? {
                id: 'requirements',
                name: 'Specification Requirements',
                status: 'PASS',
                observation: {
                  metric: 'hard_requirements_failed',
                  observed: 0,
                  expected: 0,
                  detail: `${softFailCount} non-blocking soft requirement(s) failed (${requirements.passCount} passed).`,
                },
                reason: `All hard requirements passed; ${softFailCount} non-blocking soft requirement(s) failed.`,
                meta: {
                  hardFailCount: 0,
                  softFailCount,
                  failCount: requirements.failCount,
                  passCount: requirements.passCount,
                  unknownCount: 0,
                },
              }
            : {
                id: 'requirements',
                name: 'Specification Requirements',
                status: 'PASS',
                observation: {
                  metric: 'requirements_passed',
                  observed: requirements.passCount,
                  expected: doc.requirements?.length ?? requirements.passCount,
                },
              },
  ];

  if (options.analysis) {
    const selectedKinds = options.analysis.kinds ?? ANALYSIS_KINDS;
    const reports = options.analysis.reports ?? {};
    for (const kind of selectedKinds) {
      const checkId = `analysis:${kind}`;
      const name = `CAE Analysis (${kind.toUpperCase()})`;
      const report = reports[kind];
      if (!report) {
        evidenceChecks.push({
          id: checkId,
          name,
          status: 'NOT_RUN',
          gap: 'not_attempted',
          reason: `Analysis "${kind}" was enabled in check but no evidence report was provided.`,
        });
        continue;
      }
      const freshness = verifyAnalysisEvidenceFreshness(report, doc, {
        docCanonical: evidenceInputs.docCanonical,
        specCanonical: evidenceInputs.specCanonical,
      });
      if (!freshness.fresh) {
        evidenceChecks.push({
          id: checkId,
          name,
          status: 'NOT_RUN',
          gap: 'cannot_measure',
          reason: `Stale ${kind} evidence report: ${freshness.staleReasons.join(' ')}`,
        });
        continue;
      }
      const primary = report.checks.find(c => c.id === checkId) ?? report.checks[0];
      if (!primary) {
        evidenceChecks.push({
          id: checkId,
          name,
          status: 'NOT_RUN',
          gap: 'cannot_measure',
          reason: `Analysis "${kind}" evidence report contained no checks.`,
        });
        continue;
      }
      evidenceChecks.push({
        id: checkId,
        name: primary.name,
        status: primary.status,
        ...(primary.gap ? { gap: primary.gap } : {}),
        ...(primary.reason ? { reason: primary.reason } : {}),
        ...(primary.observation ? { observation: primary.observation } : {}),
      });
    }
  }

  // 5. Optional deterministic assembly design-rules validation (#4841)
  let designRulesReport: DocDesignRulesReport | undefined;
  let designRulesFailed = false;
  if (options.designRules) {
    const drOptions: DocDesignRulesOptions =
      typeof options.designRules === 'object' ? options.designRules : {};
    try {
      designRulesReport = evaluateDocDesignRules(doc, drOptions);
      if (designRulesReport.overallStatus === 'FAIL') {
        designRulesFailed = true;
        const failedChecks = designRulesReport.checks.filter((c) => c.status === 'FAIL');
        refusals.push({
          code: 'DESIGN_RULES_FAILED',
          message: `Assembly design rules failed (${failedChecks.length} rule${failedChecks.length === 1 ? '' : 's'}): ${failedChecks.map((c) => `${c.ruleId}: ${c.summary}`).join('; ')}`,
          details: {
            failCount: designRulesReport.failCount,
            unverifiedCount: designRulesReport.unverifiedCount,
            failedRules: failedChecks.map((c) => ({
              ruleId: c.ruleId,
              verdict: c.verdict,
              summary: c.summary,
              remediation: c.remediation,
              details: c.details,
              evidence: c.evidence,
            })),
          },
        });
        evidenceChecks.push({
          id: 'design_rules',
          name: 'Assembly Design Rules',
          status: 'FAIL',
          gap: 'failed',
          observation: {
            metric: 'design_rules_failed',
            observed: designRulesReport.failCount,
            expected: 0,
            detail: failedChecks.map((c) => `${c.ruleId}(${c.details.join(', ') || c.summary})`).join('; '),
          },
          reason: failedChecks.map((c) => c.remediation ?? c.summary).join(' '),
        });
      } else if (designRulesReport.overallStatus === 'UNKNOWN') {
        const unverifiedChecks = designRulesReport.checks.filter((c) => c.status === 'UNKNOWN');
        evidenceChecks.push({
          id: 'design_rules',
          name: 'Assembly Design Rules',
          status: 'NOT_RUN',
          gap: 'cannot_measure',
          observation: {
            metric: 'design_rules_unverified',
            observed: designRulesReport.unverifiedCount,
            expected: 0,
            detail: unverifiedChecks.map((c) => c.ruleId).join(', '),
          },
          reason: `${unverifiedChecks.length} design rule(s) unverified (${unverifiedChecks.map((c) => c.ruleId).join(', ')}).`,
        });
      } else {
        evidenceChecks.push({
          id: 'design_rules',
          name: 'Assembly Design Rules',
          status: 'PASS',
          observation: {
            metric: 'design_rules_passed',
            observed: designRulesReport.passCount,
            expected: designRulesReport.checks.length,
          },
        });
      }
    } catch (error) {
      designRulesFailed = true;
      const r = toCliRefusal(error, 'DESIGN_RULES_ERROR');
      refusals.push(r);
      evidenceChecks.push({
        id: 'design_rules',
        name: 'Assembly Design Rules',
        status: 'ERROR',
        gap: 'cannot_measure',
        reason: r.message,
      });
    }
  }

  const openDraftDimsForEv = unconfirmed(doc);
  const draftWarnForEv = draftWarning(doc);
  if (openDraftDimsForEv.length > 0) {
    evidenceChecks.push({
      id: 'grounding',
      name: 'Dimension Grounding',
      status: options.strictGrounding === true ? 'FAIL' : 'PASS',
      observation: {
        metric: 'unconfirmed_draft_dimensions',
        observed: openDraftDimsForEv.length,
        expected: 0,
        detail: draftWarnForEv ?? `${openDraftDimsForEv.length} unconfirmed draft dimension(s).`,
      },
      reason: draftWarnForEv ?? `${openDraftDimsForEv.length} unconfirmed draft dimension(s).`,
      meta: {
        unconfirmedCount: openDraftDimsForEv.length,
        unconfirmedKeys: openDraftDimsForEv.map(d => d.key),
        strictGrounding: options.strictGrounding === true,
      },
    });
  }

  let structureAudit: AssemblyStructureAuditReport | undefined;
  if (options.audit) {
    const auditOpts: AssemblyStructureAuditOptions = options.audit === true ? {} : options.audit;
    structureAudit = auditAssemblyStructure(doc, auditOpts);
    evidenceChecks.push({
      id: 'structure_audit',
      name: 'Assembly Structural Audit',
      status: structureAudit.passed ? 'PASS' : 'FAIL',
      observation: {
        metric: 'blocking_structural_findings',
        observed: structureAudit.summary.blockingCount,
        expected: 0,
        detail: `${structureAudit.summary.findingCount} active finding(s), ${structureAudit.summary.suppressedCount} suppressed, failOn=${structureAudit.failOnSeverity}.`,
      },
      ...(structureAudit.passed
        ? {}
        : {
            reason: `Assembly structural audit blocked with ${structureAudit.summary.blockingCount} finding(s) at severity >= ${structureAudit.failOnSeverity}.`,
          }),
      meta: {
        failOnSeverity: structureAudit.failOnSeverity,
        findingCount: structureAudit.summary.findingCount,
        suppressedCount: structureAudit.summary.suppressedCount,
        blockingCount: structureAudit.summary.blockingCount,
        notCheckedAxes: structureAudit.notChecked.map(item => item.axis),
      },
    });
    if (!structureAudit.passed) {
      refusals.push({
        code: 'ASSEMBLY_STRUCTURE_AUDIT_FAILED',
        message: `Assembly structural audit failed with ${structureAudit.summary.blockingCount} blocking finding(s) (threshold: ${structureAudit.failOnSeverity}).`,
        details: {
          failOnSeverity: structureAudit.failOnSeverity,
          blockingCount: structureAudit.summary.blockingCount,
          findingIds: structureAudit.findings.map(f => f.id),
        },
      });
    }
  }

  const evidence = buildEvidenceReport({
    checkerVersion,
    surface,
    strict,
    inputs: evidenceInputs,
    checks: stampRegisteredProvenance(evidenceChecks),
  });

  const strictGrounding = options.strictGrounding === true;
  const openDraftDims = unconfirmed(doc);
  const draftWarn = draftWarning(doc);
  const draftAssumptions = unitAssumptions(doc);
  const groundingWarnings = [
    ...(draftWarn ? [draftWarn] : []),
    ...draftAssumptions,
  ];
  const unconfirmedKeys = openDraftDims.map(d => d.key);
  const strictGroundingFailed = strictGrounding && openDraftDims.length > 0;
  if (strictGroundingFailed) {
    refusals.push({
      code: 'GROUNDING_UNCONFIRMED',
      message: draftWarn ?? 'Unconfirmed draft dimensions block strict grounding check.',
      details: { unconfirmedKeys, warnings: groundingWarnings },
    });
  }
  const grounding = {
    unconfirmedCount: openDraftDims.length,
    unconfirmedKeys,
    warnings: groundingWarnings,
    strictBlocked: strictGroundingFailed,
  };

  const structureAuditOk = !structureAudit || structureAudit.passed;
  const coreOk = brepValid && drawing.ok && assemblyOk && !designRulesFailed && structureAuditOk;
  const strictNotRunFailed = strict && (evidence.gate.counts.NOT_RUN > 0 || evidence.checks.length === 0);
  const ok = coreOk && !requirements.hardFail && !strictNotRunFailed && !strictGroundingFailed;
  const exitCode: 0 | 1 | 3 = !coreOk || strictNotRunFailed || strictGroundingFailed ? 1 : requirements.hardFail ? 3 : 0;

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
      ...(interferenceProbeError !== undefined ? { interferenceProbeError } : {}),
    },
    requirements,
    grounding,
    ...(designRulesReport ? { designRules: designRulesReport } : {}),
    ...(structureAudit ? { structureAudit } : {}),
    evidence,
    refusals,
  };
}
