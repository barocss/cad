/**
 * Evidence-Based Single-Part Integrity & Detail Inspector (`cad_inspect_part` /
 * MCP `query` action `inspect_part` / CLI `inspect-part` — `barocss/cad#6220`).
 *
 * Evaluates per-part manifold topology, bounding box, fillet/chamfer skipped-edge diagnostics,
 * coplanar overlap checks, compile/decompile round-trip volume error (`volRelErr`, `degradedOps`),
 * matched kernel limits, and explicit Gate G0 (Integrity) & Gate G2 (Detail) verdicts.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  readonly line?: number;
  readonly kind?: string;
  readonly op?: string;
  readonly bodyId?: string;
  readonly targetName?: string;
  readonly featureName?: string;
  readonly requestedValue?: number;
  readonly radius?: number;
  readonly edgeFilter?: string;
  readonly status?: 'skipped' | 'partial';
  readonly appliedCount?: number;
  readonly skippedCount?: number;
  readonly totalCount?: number;
  readonly reason?: string;
  readonly message?: string;
  readonly code?: string;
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
  if (cachedBarocadRuntime) return cachedBarocadRuntime;
  const candidates: string[] = [
    '@barocss/' + 'barocad',
  ];
  const seenPaths = new Set<string>();
  const addFileCandidate = (absPath: string) => {
    if (seenPaths.has(absPath)) return;
    seenPaths.add(absPath);
    if (existsSync(absPath)) {
      candidates.push(pathToFileURL(absPath).href);
    }
  };

  // Resolve relative to this module first (works regardless of process.cwd(), e.g. /tmp)
  try {
    const hereDir = dirname(fileURLToPath(import.meta.url));
    for (const rel of [
      '../../barocss-barocad/dist/index.js',
      '../../barocss-barocad/src/index.ts',
      '../../../barocss-barocad/dist/index.js',
      '../../../barocss-barocad/src/index.ts',
      '../../../packages/barocss-barocad/dist/index.js',
      '../../../packages/barocss-barocad/src/index.ts',
    ]) {
      addFileCandidate(resolve(hereDir, rel));
    }
  } catch {
    // Fallback to process.cwd() below
  }

  addFileCandidate(resolve(process.cwd(), 'packages/barocss-barocad/dist/index.js'));
  addFileCandidate(resolve(process.cwd(), 'packages/barocss-barocad/src/index.ts'));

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

function skippedBlendRefId(sb: BarocadSkippedBlendInfo): string | null {
  for (const cand of [sb.bodyId, sb.targetName, sb.featureName]) {
    if (typeof cand === 'string' && cand.trim().length > 0) return cand.trim();
  }
  return null;
}

function doesSkippedBlendMatchBody(
  sb: BarocadSkippedBlendInfo,
  bodyId: string,
  outputId: string,
  bodyMetaName: string | undefined,
  partName: string,
  scope: string,
  bodyIndex: number,
  allBodyMetaNames: readonly (string | undefined)[],
  allBodyIds: readonly string[],
): boolean {
  const ref = skippedBlendRefId(sb);
  if (!ref) {
    // Unscoped synthetic entry: attribute only to the first body (never duplicate onto unrelated siblings)
    return bodyIndex === 0;
  }

  // 1. Direct exact match against bodyId, outputId, bodyMetaName, partName, or scope
  const directCandidates = new Set<string>([bodyId, outputId, partName, scope]);
  if (bodyMetaName) directCandidates.add(bodyMetaName);
  if (directCandidates.has(ref)) return true;

  // 2. If another body in this target has an exact match for `ref`, do not fuzzy-match this body
  const hasExactElsewhere = allBodyIds.some((id, idx) => id === ref || allBodyMetaNames[idx] === ref);
  if (hasExactElsewhere) return false;

  // 3. Scoped BaroCAD body name match (e.g. bodyMetaName = "brk.body" or "brk.body_1" matching ref = "body")
  if (bodyMetaName) {
    const stripped = bodyMetaName.replace(/_\d+$/, '');
    if (stripped === ref) return true;
    if (stripped.endsWith(`.${ref}`) || stripped.endsWith(`/${ref}`)) return true;
  }

  return false;
}

function collectFilletChamferDiagnostics(
  nodes: readonly ModelNode[],
  skippedBlends: readonly BarocadSkippedBlendInfo[],
  brepIssues: readonly string[],
  lineageNodeIndices?: ReadonlySet<number>,
): PartFilletChamferDiagnostics {
  let filletCount = 0;
  let chamferCount = 0;
  let skipped = 0;
  const diagnostics: string[] = [];

  for (let i = 0; i < nodes.length; i++) {
    if (lineageNodeIndices && !lineageNodeIndices.has(i)) continue;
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
    const rawCount =
      typeof sb.skippedCount === 'number' && Number.isFinite(sb.skippedCount) && sb.skippedCount >= 0
        ? Math.floor(sb.skippedCount)
        : 1;
    // A completely skipped blend whose edge filter matched 0 edges still represents 1 skipped op
    const count = rawCount > 0 ? rawCount : 1;
    skipped += count;
    const label = sb.op ?? sb.kind ?? 'blend';
    const val = sb.requestedValue ?? sb.radius;
    const reason = sb.reason ?? sb.message ?? 'edge blend skipped by compiler';
    const countSuffix =
      sb.skippedCount !== undefined
        ? ` (skipped=${sb.skippedCount}${sb.totalCount !== undefined ? `/${sb.totalCount}` : ''})`
        : '';
    diagnostics.push(
      `${label}${val !== undefined ? ` r=${val}` : ''}${countSuffix}: ${reason}`,
    );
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

function collectLineageNodeIndices(nodes: readonly ModelNode[], terminalNodeIdx: number | undefined): ReadonlySet<number> | undefined {
  if (terminalNodeIdx === undefined || terminalNodeIdx < 0 || terminalNodeIdx >= nodes.length) return undefined;
  const visited = new Set<number>();
  const stack: number[] = [terminalNodeIdx];
  while (stack.length > 0) {
    const idx = stack.pop()!;
    if (idx < 0 || idx >= nodes.length || visited.has(idx)) continue;
    visited.add(idx);
    const n = nodes[idx] as unknown as Record<string, unknown>;
    for (const key of ['target', 'source', 'body', 'tool', 'a', 'b', 'sketch', 'input', 'base', 'solid']) {
      const ref = n[key];
      if (typeof ref === 'number' && Number.isInteger(ref)) {
        stack.push(ref);
      } else if (ref && typeof ref === 'object' && typeof (ref as { node?: unknown }).node === 'number') {
        stack.push((ref as { node: number }).node);
      }
    }
  }
  return visited;
}

function countIssueCoplanarOverlaps(brepIssues: readonly string[]): number {
  let count = 0;
  for (const issue of brepIssues) {
    if (/\b(coplanar|self[- ]?intersect|sliver|overlapping face|duplicate face)\b/i.test(issue)) {
      count++;
    }
  }
  return count;
}

function computeSiblingOverlapCounts(
  breps: readonly (Brep | undefined)[],
): readonly number[] {
  const counts = new Array<number>(breps.length).fill(0);
  if (breps.length <= 1) return counts;

  const bounds = breps.map((b) => (b ? brepEnclosingBounds(b) : null));
  for (let i = 0; i < breps.length; i++) {
    const bi = breps[i];
    const boxI = bounds[i];
    if (!bi || !boxI) continue;
    for (let j = i + 1; j < breps.length; j++) {
      const bj = breps[j];
      const boxJ = bounds[j];
      if (!bj || !boxJ) continue;
      // Fast AABB disjoint check — never attribute overlap to disjoint bodies
      const gapX = Math.max(0, Math.max(boxI.min[0] - boxJ.max[0], boxJ.min[0] - boxI.max[0]));
      const gapY = Math.max(0, Math.max(boxI.min[1] - boxJ.max[1], boxJ.min[1] - boxI.max[1]));
      const gapZ = Math.max(0, Math.max(boxI.min[2] - boxJ.max[2], boxJ.min[2] - boxI.max[2]));
      if (gapX > 1e-3 || gapY > 1e-3 || gapZ > 1e-3) continue;

      try {
        const inter = booleanAnalytic(bi, bj, 'intersection', { allowEmpty: true });
        if (inter.faces.length > 0) {
          const mp = brepMassProperties(inter, 1.0);
          if (Number.isFinite(mp.volume) && mp.volume > 1e-6) {
            counts[i]++;
            counts[j]++;
          }
        }
      } catch {
        // Ignore boolean refusal on disjoint/tangent/degenerate solids
      }
    }
  }
  return counts;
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
  const collectScopeTargets = (
    curDoc: StudioDoc,
    partName: string,
    scope: string,
    blends: readonly BarocadSkippedBlendInfo[],
  ) => {
    if (curDoc.nodes.length > 0) {
      targets.push({ partName, scope, doc: curDoc, skippedBlends: blends });
    }
    for (const inst of curDoc.instances ?? []) {
      if (inst.hidden) continue;
      const pInst = inst as PartInstance;
      const childScope = scope === 'base' ? pInst.id : `${scope}/${pInst.id}`;
      const childName = pInst.name || pInst.id;
      collectScopeTargets(pInst.doc, childName, childScope, blends);
    }
  };
  collectScopeTargets(rootDoc, 'base', 'base', compilerSkippedBlends);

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
    const outputBreps = snap.outputs.map((o) => o.brep);
    const siblingOverlapCounts = computeSiblingOverlapCounts(outputBreps);
    const bodyMetaRecord = (target.doc as StudioDoc & { readonly bodies?: Readonly<Record<string, { readonly name?: string }>> }).bodies;
    const allBodyIds = snap.outputs.map((o, i) => ev.bodies[i]?.key ?? o.id);
    const allBodyMetaNames = allBodyIds.map((id) => bodyMetaRecord?.[id]?.name);

    for (let idx = 0; idx < snap.outputs.length; idx++) {
      const output = snap.outputs[idx];
      const body = ev.bodies[idx];
      const bodyId = body?.key ?? output.id;
      const bodyMetaName = allBodyMetaNames[idx];
      if (bodyFilter && bodyId !== bodyFilter && output.id !== bodyFilter && bodyMetaName !== bodyFilter) continue;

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

      const bodySkippedBlends = target.skippedBlends.filter((sb) =>
        doesSkippedBlendMatchBody(
          sb,
          bodyId,
          output.id,
          bodyMetaName,
          target.partName,
          target.scope,
          idx,
          allBodyMetaNames,
          allBodyIds,
        ),
      );
      const lineageNodes =
        snap.outputs.length > 1
          ? collectLineageNodeIndices(target.doc.nodes, body?.ref?.node)
          : undefined;
      const filletChamfer = collectFilletChamferDiagnostics(
        target.doc.nodes,
        bodySkippedBlends,
        rep.issues,
        lineageNodes,
      );
      const coplanarOverlap = countIssueCoplanarOverlaps(rep.issues) + siblingOverlapCounts[idx];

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
