/**
 * Evidence-Based Single-Part Integrity & Detail Inspector (`cad_inspect_part` /
 * MCP `query` action `inspect_part` / CLI `inspect-part` — `barocss/cad#6220`).
 *
 * Evaluates per-part manifold topology, bounding box, fillet/chamfer skipped-edge diagnostics,
 * coplanar overlap checks, compile/decompile round-trip volume error (`volRelErr`, `degradedOps`),
 * matched kernel limits, and explicit Gate G0 (Integrity) & Gate G2 (Detail) verdicts.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  booleanAnalytic,
  brepEnclosingBounds,
  brepMassProperties,
  checkOutput,
  type Brep,
  type EvidenceReport,
} from '@barocss/cad';
import {
  exportDocumentToCommandScript,
  runCommandScript,
} from '@barocss/cad-model/commands/commandScript';
import type { ModelNode, PartInstance, StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, snapshotOf, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { buildAnalysisEvidenceReport } from './analysisEvidence.ts';
import { matchLimitsForFeatures, type KernelLimitEntry } from './kernelLimits.ts';
import { CliRefusalError, roundNum, roundVec3, toCliRefusal } from './refusal.ts';

export const INSPECT_PART_SCHEMA = 'barocss-cad-inspect-part' as const;
export const INSPECT_PART_VERSION = 1 as const;
export const DEFAULT_G0_VOL_REL_ERR_MAX = 1e-6;

export interface BarocadSkippedBlendInfo {
  readonly kind?: string;
  readonly op?: string;
  readonly radius?: number;
  readonly reason?: string;
  readonly message?: string;
}

export interface BarocadRoundTripRuntime {
  readonly compileBarocad: (source: string) => {
    readonly ok: boolean;
    readonly doc?: StudioDoc;
    readonly errors?: readonly string[];
    readonly skippedBlends?: readonly BarocadSkippedBlendInfo[];
  };
  readonly decompileStudioDocToBarocad: (doc: StudioDoc) =>
    | string
    | { readonly source?: string; readonly code?: string; readonly degradedOps?: readonly string[] };
}

export interface InspectPartInput {
  readonly doc?: StudioDoc;
  readonly source?: string;
  readonly partName?: string;
  readonly bodyId?: string;
  readonly volRelErrMax?: number;
  readonly surface?: 'cli' | 'mcp' | 'validator';
  readonly barocadRuntime?: BarocadRoundTripRuntime;
}

export interface PartRoundTripResult {
  readonly ok: boolean;
  readonly engine: 'barocad' | 'command-script';
  readonly volRelErr: number | null;
  readonly baselineVolumeMm3: number | null;
  readonly roundTripVolumeMm3: number | null;
  readonly degradedOps: readonly string[];
  readonly errors: readonly string[];
}

export interface PartFilletChamferDiagnostics {
  readonly totalOps: number;
  readonly filletCount: number;
  readonly chamferCount: number;
  readonly skipped: number;
  readonly partialApply: boolean;
  readonly diagnostics: readonly string[];
}

export interface InspectedPartEntry {
  readonly partName: string;
  readonly scope: string;
  readonly bodyId: string;
  readonly valid: boolean;
  readonly manifold: boolean;
  readonly openShells: number;
  readonly boundaryEdges: number;
  readonly shells: number;
  readonly faces: number;
  readonly edges: number;
  readonly vertices: number;
  readonly volumeMm3: number | null;
  readonly bboxMm: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
    readonly size: readonly [number, number, number];
  };
  readonly filletChamfer: PartFilletChamferDiagnostics;
  readonly coplanarOverlap: number;
  readonly roundTrip: PartRoundTripResult;
  readonly limits: readonly KernelLimitEntry[];
  readonly issues: readonly string[];
  readonly gates: {
    readonly G0: {
      readonly passed: boolean;
      readonly manifold: boolean;
      readonly roundTripOk: boolean;
      readonly volRelErr: number | null;
      readonly volRelErrLimit: number;
      readonly degradedOpsCount: number;
      readonly reasons: readonly string[];
    };
    readonly G2: {
      readonly passed: boolean;
      readonly skipped: number;
      readonly coplanarOverlap: number;
      readonly reasons: readonly string[];
    };
  };
}

export interface InspectPartReport {
  readonly schema: typeof INSPECT_PART_SCHEMA;
  readonly version: typeof INSPECT_PART_VERSION;
  readonly ok: true;
  readonly passed: boolean;
  readonly sourceKind: 'doc' | 'barocad';
  readonly revision: string;
  readonly digest: string;
  readonly partCount: number;
  readonly parts: readonly InspectedPartEntry[];
  readonly gates: {
    readonly G0: {
      readonly passed: boolean;
      readonly failingParts: readonly string[];
      readonly volRelErrLimit: number;
    };
    readonly G2: {
      readonly passed: boolean;
      readonly failingParts: readonly string[];
      readonly totalSkipped: number;
      readonly totalCoplanarOverlap: number;
    };
  };
  readonly evidence: EvidenceReport;
}

let cachedBarocadRuntime: BarocadRoundTripRuntime | null | undefined;

async function tryLoadBarocadRuntime(): Promise<BarocadRoundTripRuntime | null> {
  if (cachedBarocadRuntime !== undefined) return cachedBarocadRuntime;
  const candidates: string[] = [
    '@barocss/' + 'barocad',
  ];
  const distPath = resolve(process.cwd(), 'packages/barocss-barocad/dist/index.js');
  if (existsSync(distPath)) {
    candidates.push(pathToFileURL(distPath).href);
  }
  const srcPath = resolve(process.cwd(), 'packages/barocss-barocad/src/index.ts');
  if (existsSync(srcPath)) {
    candidates.push(pathToFileURL(srcPath).href);
  }

  for (const specifier of candidates) {
    try {
      const mod = (await import(specifier)) as Partial<BarocadRoundTripRuntime>;
      if (
        typeof mod.compileBarocad === 'function' &&
        typeof mod.decompileStudioDocToBarocad === 'function'
      ) {
        cachedBarocadRuntime = {
          compileBarocad: mod.compileBarocad,
          decompileStudioDocToBarocad: mod.decompileStudioDocToBarocad,
        };
        return cachedBarocadRuntime;
      }
    } catch {
      // Try next candidate
    }
  }
  cachedBarocadRuntime = null;
  return null;
}

function totalDocVolumeMm3(doc: StudioDoc, evaluated?: EvalResult): number | null {
  const ev = evaluated ?? evaluateDoc(doc, 0, 8, false);
  if (!ev.ok || ev.bodies.length === 0) return null;
  let sum = 0;
  let found = false;
  for (const body of ev.bodies) {
    if (typeof body.volume === 'number' && Number.isFinite(body.volume) && body.volume > 0) {
      sum += body.volume;
      found = true;
    }
  }
  return found ? sum : null;
}

function extractDegradedOps(source: string): string[] {
  const degraded: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^#\s*(DEGRADED|FALLBACK|UNSUPPORTED|OMITTED)\b/i.test(trimmed)) {
      degraded.push(trimmed);
    }
  }
  return degraded;
}

function runSingleDocRoundTrip(
  partDoc: StudioDoc,
  baselineVolumeMm3: number | null,
  volRelErrMax: number,
  barocadRuntime: BarocadRoundTripRuntime | null,
): PartRoundTripResult {
  // 1. Prefer real @barocss/barocad decompile -> compile round-trip when available
  if (barocadRuntime) {
    try {
      const dec = barocadRuntime.decompileStudioDocToBarocad(partDoc);
      const decompiledSource = typeof dec === 'string' ? dec : (dec.source ?? dec.code ?? '');
      const explicitDegraded =
        typeof dec === 'object' && dec !== null && Array.isArray(dec.degradedOps)
          ? [...dec.degradedOps]
          : [];
      const degradedOps = Array.from(new Set([...explicitDegraded, ...extractDegradedOps(decompiledSource)]));

      if (!decompiledSource.trim()) {
        return {
          ok: false,
          engine: 'barocad',
          volRelErr: null,
          baselineVolumeMm3: baselineVolumeMm3 !== null ? roundNum(baselineVolumeMm3, 6) : null,
          roundTripVolumeMm3: null,
          degradedOps,
          errors: ['BaroCAD decompile returned empty source.'],
        };
      }
      const recompiled = barocadRuntime.compileBarocad(decompiledSource);
      if (!recompiled.ok || !recompiled.doc) {
        return {
          ok: false,
          engine: 'barocad',
          volRelErr: null,
          baselineVolumeMm3: baselineVolumeMm3 !== null ? roundNum(baselineVolumeMm3, 6) : null,
          roundTripVolumeMm3: null,
          degradedOps,
          errors: recompiled.errors && recompiled.errors.length > 0
            ? [...recompiled.errors]
            : ['BaroCAD recompile failed during round-trip verification.'],
        };
      }
      const rtVol = totalDocVolumeMm3(recompiled.doc);
      const volRelErr =
        baselineVolumeMm3 !== null && rtVol !== null && baselineVolumeMm3 > 1e-12
          ? Math.abs(rtVol - baselineVolumeMm3) / baselineVolumeMm3
          : baselineVolumeMm3 === null && rtVol === null
            ? 0
            : null;
      const ok = volRelErr !== null && volRelErr <= volRelErrMax && degradedOps.length === 0;
      return {
        ok,
        engine: 'barocad',
        volRelErr: volRelErr !== null ? Number(volRelErr.toExponential(6)) : null,
        baselineVolumeMm3: baselineVolumeMm3 !== null ? roundNum(baselineVolumeMm3, 6) : null,
        roundTripVolumeMm3: rtVol !== null ? roundNum(rtVol, 6) : null,
        degradedOps,
        errors: [],
      };
    } catch (err) {
      return {
        ok: false,
        engine: 'barocad',
        volRelErr: null,
        baselineVolumeMm3: baselineVolumeMm3 !== null ? roundNum(baselineVolumeMm3, 6) : null,
        roundTripVolumeMm3: null,
        degradedOps: [],
        errors: [err instanceof Error ? err.message : String(err)],
      };
    }
  }

  // 2. Deterministic fallback: @barocss/cad-model Command Script export -> replay round-trip
  try {
    const exported = exportDocumentToCommandScript(partDoc);
    const replayed = runCommandScript(exported.script);
    if (!replayed.ok) {
      return {
        ok: false,
        engine: 'command-script',
        volRelErr: null,
        baselineVolumeMm3: baselineVolumeMm3 !== null ? roundNum(baselineVolumeMm3, 6) : null,
        roundTripVolumeMm3: null,
        degradedOps: [...exported.warnings],
        errors: replayed.refusal ? [replayed.refusal.message] : ['Command script round-trip replay failed.'],
      };
    }
    const rtVol = totalDocVolumeMm3(replayed.doc);
    const volRelErr =
      baselineVolumeMm3 !== null && rtVol !== null && baselineVolumeMm3 > 1e-12
        ? Math.abs(rtVol - baselineVolumeMm3) / baselineVolumeMm3
        : baselineVolumeMm3 === null && rtVol === null
          ? 0
          : null;
    const degradedOps = [...exported.warnings];
    const ok = volRelErr !== null && volRelErr <= volRelErrMax && degradedOps.length === 0;
    return {
      ok,
      engine: 'command-script',
      volRelErr: volRelErr !== null ? Number(volRelErr.toExponential(6)) : null,
      baselineVolumeMm3: baselineVolumeMm3 !== null ? roundNum(baselineVolumeMm3, 6) : null,
      roundTripVolumeMm3: rtVol !== null ? roundNum(rtVol, 6) : null,
      degradedOps,
      errors: [],
    };
  } catch (err) {
    return {
      ok: false,
      engine: 'command-script',
      volRelErr: null,
      baselineVolumeMm3: baselineVolumeMm3 !== null ? roundNum(baselineVolumeMm3, 6) : null,
      roundTripVolumeMm3: null,
      degradedOps: [],
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
}

function collectFilletChamferDiagnostics(
  nodes: readonly ModelNode[],
  skippedBlends: readonly BarocadSkippedBlendInfo[],
  brepIssues: readonly string[],
): PartFilletChamferDiagnostics {
  let filletCount = 0;
  let chamferCount = 0;
  let skipped = 0;
  const diagnostics: string[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i] as ModelNode & {
      readonly skippedEdges?: readonly string[];
      readonly partial?: boolean;
      readonly warnings?: readonly string[];
    };
    if (node.kind === 'fillet' || node.kind === 'chamfer') {
      if (node.kind === 'fillet') filletCount++;
      else chamferCount++;
      if (node.suppressed) {
        skipped++;
        diagnostics.push(`${node.kind} node #${i} (${node.id ?? `n${i}`}) is suppressed.`);
      }
      if (Array.isArray(node.skippedEdges) && node.skippedEdges.length > 0) {
        skipped += node.skippedEdges.length;
        diagnostics.push(
          `${node.kind} node #${i} skipped ${node.skippedEdges.length} edge(s): ${node.skippedEdges.slice(0, 4).join(', ')}.`,
        );
      } else if (node.partial === true) {
        skipped++;
        diagnostics.push(`${node.kind} node #${i} partially applied.`);
      }
    }
  }

  for (const sb of skippedBlends) {
    skipped++;
    const label = sb.kind ?? sb.op ?? 'blend';
    const reason = sb.reason ?? sb.message ?? 'edge blend skipped by compiler';
    diagnostics.push(`${label}${sb.radius !== undefined ? ` r=${sb.radius}` : ''}: ${reason}`);
  }

  for (const issue of brepIssues) {
    if (/\b(fillet|chamfer|blend).*(skip|partial|fail)/i.test(issue)) {
      skipped++;
      diagnostics.push(issue);
    }
  }

  return {
    totalOps: filletCount + chamferCount,
    filletCount,
    chamferCount,
    skipped,
    partialApply: skipped > 0,
    diagnostics,
  };
}

function countCoplanarOverlapIssues(
  brepIssues: readonly string[],
  siblingBreps: readonly Brep[],
): number {
  let count = 0;
  for (const issue of brepIssues) {
    if (/\b(coplanar|self[- ]?intersect|sliver|overlapping face|duplicate face)\b/i.test(issue)) {
      count++;
    }
  }
  if (siblingBreps.length > 1) {
    for (let i = 0; i < siblingBreps.length; i++) {
      for (let j = i + 1; j < siblingBreps.length; j++) {
        try {
          const inter = booleanAnalytic(siblingBreps[i], siblingBreps[j], 'intersection', { allowEmpty: true });
          if (inter.faces.length > 0) {
            const mp = brepMassProperties(inter, 1.0);
            if (Number.isFinite(mp.volume) && mp.volume > 1e-6) {
              count++;
            }
          }
        } catch {
          // Ignore boolean refusal on disjoint/degenerate solids
        }
      }
    }
  }
  return count;
}

/**
 * Inspects one or all parts in a `StudioDoc` or `.barocad` script and returns
 * structured topology, bbox, fillet/chamfer skip diagnostics, round-trip checks,
 * matched kernel limits, and Gate G0 / G2 verdicts.
 */
export async function inspectPart(input: InspectPartInput): Promise<InspectPartReport> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'inspect_part requires an input object with `doc` or `source`.',
    });
  }

  const volRelErrMax = input.volRelErrMax ?? DEFAULT_G0_VOL_REL_ERR_MAX;
  if (typeof volRelErrMax !== 'number' || !Number.isFinite(volRelErrMax) || volRelErrMax < 0) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'volRelErrMax must be a finite non-negative number.',
    });
  }

  const barocadRuntime = input.barocadRuntime ?? (await tryLoadBarocadRuntime());
  let rootDoc: StudioDoc;
  let sourceKind: 'doc' | 'barocad' = 'doc';
  let compilerSkippedBlends: readonly BarocadSkippedBlendInfo[] = [];

  if (typeof input.source === 'string' && input.source.trim().length > 0) {
    sourceKind = 'barocad';
    if (!barocadRuntime) {
      throw new CliRefusalError({
        code: 'BAROCAD_UNAVAILABLE',
        message: 'BaroCAD compiler runtime is not available to compile `source`.',
      });
    }
    const compiled = barocadRuntime.compileBarocad(input.source);
    if (!compiled.ok || !compiled.doc) {
      throw new CliRefusalError({
        code: 'BAROCAD_COMPILE_FAILED',
        message: compiled.errors?.join('; ') || 'Failed to compile BaroCAD script for inspect_part.',
      });
    }
    rootDoc = compiled.doc;
    compilerSkippedBlends = compiled.skippedBlends ?? [];
  } else if (input.doc && typeof input.doc === 'object') {
    rootDoc = input.doc;
  } else {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'inspect_part requires either `doc` (StudioDoc) or `source` (.barocad script).',
    });
  }

  const partFilter = typeof input.partName === 'string' && input.partName.trim() ? input.partName.trim() : null;
  const bodyFilter = typeof input.bodyId === 'string' && input.bodyId.trim() ? input.bodyId.trim() : null;

  interface ScopeTarget {
    readonly partName: string;
    readonly scope: string;
    readonly doc: StudioDoc;
    readonly skippedBlends: readonly BarocadSkippedBlendInfo[];
  }
  const targets: ScopeTarget[] = [];
  if (rootDoc.nodes.length > 0) {
    targets.push({ partName: 'base', scope: 'base', doc: rootDoc, skippedBlends: compilerSkippedBlends });
  }
  for (const inst of rootDoc.instances ?? []) {
    if (inst.hidden) continue;
    targets.push({
      partName: inst.name || inst.id,
      scope: inst.id,
      doc: (inst as PartInstance).doc,
      skippedBlends: [],
    });
  }

  const matchedTargets = partFilter
    ? targets.filter((t) => t.partName === partFilter || t.scope === partFilter)
    : targets;

  if (partFilter && matchedTargets.length === 0) {
    throw new CliRefusalError({
      code: 'PART_NOT_FOUND',
      message: `Part "${partFilter}" was not found. Available parts: ${targets.map((t) => `${t.partName} (${t.scope})`).join(', ') || 'none'}.`,
    });
  }

  const inspectedParts: InspectedPartEntry[] = [];

  for (const target of matchedTargets) {
    const ev = evaluateDoc(target.doc, 0, 8, false);
    if (!ev.ok) {
      throw new CliRefusalError(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
    }
    const snap = snapshotOf(target.doc);
    const baselineVol = totalDocVolumeMm3(target.doc, ev);
    const roundTrip = runSingleDocRoundTrip(target.doc, baselineVol, volRelErrMax, barocadRuntime);
    const featureKinds = target.doc.nodes.map((n) => n.kind);
    const limits = matchLimitsForFeatures(featureKinds);
    const siblingBreps = snap.outputs.map((o) => o.brep).filter((b): b is Brep => Boolean(b));

    for (let idx = 0; idx < snap.outputs.length; idx++) {
      const output = snap.outputs[idx];
      const body = ev.bodies[idx];
      const bodyId = body?.key ?? output.id;
      if (bodyFilter && bodyId !== bodyFilter && output.id !== bodyFilter) continue;

      const rep = checkOutput(output);
      const brep = output.brep;
      const openShells = brep
        ? brep.shells.filter((s) => !s.closed).length
        : 0;
      let boundaryEdges = 0;
      let nonManifoldEdges = 0;
      if (brep) {
        const edgeUses = new Map<string, number>();
        for (const ce of brep.coedges) {
          edgeUses.set(ce.edge, (edgeUses.get(ce.edge) ?? 0) + 1);
        }
        for (const uses of edgeUses.values()) {
          if (uses === 1) boundaryEdges++;
          else if (uses > 2) nonManifoldEdges++;
        }
      }
      const manifold = rep.valid && openShells === 0 && boundaryEdges === 0 && nonManifoldEdges === 0;

      const rawBounds = brep
        ? brepEnclosingBounds(brep)
        : body
          ? { min: body.mesh.bounds.min, max: body.mesh.bounds.max }
          : { min: [0, 0, 0] as const, max: [0, 0, 0] as const };
      const bMin = roundVec3([rawBounds.min[0], rawBounds.min[1], rawBounds.min[2]]);
      const bMax = roundVec3([rawBounds.max[0], rawBounds.max[1], rawBounds.max[2]]);
      const bSize: readonly [number, number, number] = [
        roundNum(bMax[0] - bMin[0], 4),
        roundNum(bMax[1] - bMin[1], 4),
        roundNum(bMax[2] - bMin[2], 4),
      ];

      const filletChamfer = collectFilletChamferDiagnostics(
        target.doc.nodes,
        target.skippedBlends,
        rep.issues,
      );
      const coplanarOverlap = countCoplanarOverlapIssues(rep.issues, siblingBreps);

      const g0Reasons: string[] = [];
      if (!manifold) g0Reasons.push(`Body "${bodyId}" is not closed manifold (valid=${rep.valid}, openShells=${openShells}, boundaryEdges=${boundaryEdges}).`);
      if (!roundTrip.ok) g0Reasons.push(`Round-trip verification failed (${roundTrip.errors[0] ?? `volRelErr=${String(roundTrip.volRelErr)}`}).`);
      if (roundTrip.volRelErr !== null && roundTrip.volRelErr > volRelErrMax) {
        g0Reasons.push(`Round-trip volRelErr (${roundTrip.volRelErr}) exceeds ${volRelErrMax}.`);
      }
      if (roundTrip.degradedOps.length > 0) {
        g0Reasons.push(`Round-trip degraded ${roundTrip.degradedOps.length} op(s).`);
      }
      const g0Passed =
        manifold &&
        roundTrip.ok &&
        roundTrip.volRelErr !== null &&
        roundTrip.volRelErr <= volRelErrMax &&
        roundTrip.degradedOps.length === 0;

      const g2Reasons: string[] = [];
      if (filletChamfer.skipped > 0) {
        g2Reasons.push(`Fillet/chamfer skipped ${filletChamfer.skipped} edge(s)/op(s).`);
      }
      if (coplanarOverlap > 0) {
        g2Reasons.push(`Detected ${coplanarOverlap} coplanar/solid overlap issue(s).`);
      }
      const g2Passed = filletChamfer.skipped === 0 && coplanarOverlap === 0;

      inspectedParts.push({
        partName: target.partName,
        scope: target.scope,
        bodyId,
        valid: rep.valid,
        manifold,
        openShells,
        boundaryEdges,
        shells: rep.counts.shells,
        faces: rep.counts.faces,
        edges: rep.counts.edges,
        vertices: rep.counts.vertices,
        volumeMm3: typeof body?.volume === 'number' && Number.isFinite(body.volume) ? roundNum(body.volume, 4) : null,
        bboxMm: { min: bMin, max: bMax, size: bSize },
        filletChamfer,
        coplanarOverlap,
        roundTrip,
        limits,
        issues: [...rep.issues],
        gates: {
          G0: {
            passed: g0Passed,
            manifold,
            roundTripOk: roundTrip.ok,
            volRelErr: roundTrip.volRelErr,
            volRelErrLimit: volRelErrMax,
            degradedOpsCount: roundTrip.degradedOps.length,
            reasons: g0Reasons,
          },
          G2: {
            passed: g2Passed,
            skipped: filletChamfer.skipped,
            coplanarOverlap,
            reasons: g2Reasons,
          },
        },
      });
    }
  }

  if (bodyFilter && inspectedParts.length === 0) {
    throw new CliRefusalError({
      code: 'BODY_NOT_FOUND',
      message: `Body "${bodyFilter}" was not found in the inspected part(s).`,
    });
  }

  const g0Failing = inspectedParts.filter((p) => !p.gates.G0.passed).map((p) => `${p.scope}:${p.bodyId}`);
  const g2Failing = inspectedParts.filter((p) => !p.gates.G2.passed).map((p) => `${p.scope}:${p.bodyId}`);
  const totalSkipped = inspectedParts.reduce((s, p) => s + p.filletChamfer.skipped, 0);
  const totalCoplanarOverlap = inspectedParts.reduce((s, p) => s + p.coplanarOverlap, 0);
  const g0Passed = inspectedParts.length > 0 && g0Failing.length === 0;
  const g2Passed = inspectedParts.length > 0 && g2Failing.length === 0;
  const passed = g0Passed && g2Passed;

  const evidence = buildAnalysisEvidenceReport({
    kind: 'dfm',
    passed,
    doc: rootDoc,
    surface: input.surface ?? 'mcp',
    checkerVersion: 'barocss-cad-inspect-part-v1',
    observation: {
      metric: 'inspect_part_gates',
      observed: passed,
      expected: true,
      unit: 'bool',
    },
    reason: passed
      ? `All ${inspectedParts.length} inspected part(s) passed Gate G0 and Gate G2.`
      : `Failed gates: G0=[${g0Failing.join(', ')}], G2=[${g2Failing.join(', ')}].`,
  });

  return {
    schema: INSPECT_PART_SCHEMA,
    version: INSPECT_PART_VERSION,
    ok: true,
    passed,
    sourceKind,
    revision: revisionOf(rootDoc),
    digest: digestOf(rootDoc),
    partCount: inspectedParts.length,
    parts: inspectedParts,
    gates: {
      G0: {
        passed: g0Passed,
        failingParts: g0Failing,
        volRelErrLimit: volRelErrMax,
      },
      G2: {
        passed: g2Passed,
        failingParts: g2Failing,
        totalSkipped,
        totalCoplanarOverlap,
      },
    },
    evidence,
  };
}
