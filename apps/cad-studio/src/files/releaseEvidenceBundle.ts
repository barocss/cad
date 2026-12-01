// Turnkey One-Click Release Evidence Bundle Export (barocss/cad#938):
// Packages a manufacturing-ready, cryptographically verifiable Release Evidence Pack (`.zip` or
// file map) containing:
//   - source/<name>.bcad               Exact editable CAD source container
//   - cad/<name>.step                  Verified STEP AP214/AP242 solid geometry
//   - drawing/<name>.svg               2D orthographic drawing sheet (SVG, 1:1 mm)
//   - drawing/<name>.pdf               2D orthographic vector drawing (PDF)
//   - bom/<name>-bom.csv               Complete Bill of Materials (bought + made)
//   - evidence/approval-evidence.json  Hard Specs, DFM & TaskRun approval evidence
//   - release-certificate.json         Deterministic SHA-256 signed certificate
import {
  bomPanelData,
  purchaseCsv,
} from '@barocss/cad-model/app';
import {
  isCurrentRequirement,
  requirementEvidenceOf,
  type Evaluate,
  type RequirementEvidence,
} from '@barocss/cad-model/chat';
import {
  canonical,
  digestOf,
  encodeStudioFile,
  readStudioFile,
  requirementEvidenceRevision,
  revisionContent,
  sha256Hex,
  sha256Text,
  writeZip,
  type StudioDoc,
  type ZipEntry,
} from '@barocss/cad-model/doc';
import {
  buildSheet,
  defaultDrawing,
  layoutSheet,
  projectViews,
  sheetSvg,
  sheetsPdf,
} from '@barocss/cad-model/drawing';
import {
  brepsFor,
  evaluateDoc,
  exportStudioStep,
  type BodyResult,
  type EvalResult,
  type StudioStep,
} from '@barocss/cad-model/engine';
import { printability, type PrintabilityReport } from '@barocss/cad-model/mfg';
import { changesOf, type DocChanges } from '@barocss/cad-model/versions';
import { drawingDimensionChanges } from '../storage/drawingDimensionChanges';

export const RELEASE_CERTIFICATE_FORMAT = 'barocss-release-certificate' as const;
export const RELEASE_CERTIFICATE_VERSION = 1 as const;
export const RELEASE_CERTIFICATE_PATH = 'release-certificate.json' as const;

export type ReleaseArtifactRole = 'source-bcad' | 'step-cad' | 'drawing-svg' | 'drawing-pdf' | 'bom-csv' | 'approval-evidence';

export interface ReleaseArtifactDigest {
  readonly path: string;
  readonly role: ReleaseArtifactRole;
  readonly mediaType: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface HardSpecCheckRecord {
  readonly part: string;
  readonly id: string;
  readonly description: string;
  readonly hard: boolean;
  readonly verdict: 'pass' | 'fail' | 'unknown';
  readonly value: number | null;
  readonly unit?: string;
  readonly why?: string;
  readonly current: boolean;
}

export interface DfmCheckRecord {
  readonly id: string;
  readonly status: string;
  readonly title?: string;
  readonly detail?: string;
}

export interface ReleaseApprover {
  readonly kind: 'human' | 'ai';
  readonly id: string;
  readonly name?: string;
  readonly role?: string;
  readonly approvedAt: string;
  readonly decision: 'approved' | 'accepted' | 'verified';
  readonly proposal?: string;
  readonly note?: string;
}

export interface ReleaseTaskRunProvenance {
  readonly runId?: string;
  readonly attemptId?: string;
  readonly proposalId?: string;
  readonly baselineDigest?: string;
  readonly candidateDigest?: string;
  readonly decision?: 'approved' | 'accepted' | 'rejected' | 'pending';
  readonly decidedAt?: string;
}

export interface ReleaseDiffSummary {
  readonly hasBaseline: boolean;
  readonly same: boolean;
  readonly featuresChanged: number;
  readonly parametersChanged: number;
  readonly matesChanged: number;
  readonly instancesChanged: number;
  readonly lines: readonly string[];
  readonly drawingDimensionChanges: number;
}

export interface ReleaseCertificateUnsigned {
  readonly format: typeof RELEASE_CERTIFICATE_FORMAT;
  readonly version: typeof RELEASE_CERTIFICATE_VERSION;
  readonly generatedAt: string;
  readonly release: {
    readonly name: string;
    readonly documentRevision: string;
    readonly requirementRevision: string;
    readonly branch?: string;
    readonly versionId?: string;
    readonly versionName?: string;
  };
  readonly artifacts: readonly ReleaseArtifactDigest[];
  readonly hardSpecs: {
    readonly total: number;
    readonly passed: number;
    readonly failed: number;
    readonly unknown: number;
    readonly allPassed: boolean;
    readonly checks: readonly HardSpecCheckRecord[];
  };
  readonly dfm: {
    readonly process: string | null;
    readonly printer?: string;
    readonly passed: number;
    readonly warned: number;
    readonly failed: number;
    readonly unknown: number;
    readonly allFeasible: boolean;
    readonly rules: readonly DfmCheckRecord[];
  };
  readonly stepReport: {
    readonly included: boolean;
    readonly profile?: string;
    readonly omitted: readonly string[];
    readonly error?: string;
  };
  readonly diffSummary: ReleaseDiffSummary;
  readonly provenance: {
    readonly approvers: readonly ReleaseApprover[];
    readonly taskRun?: ReleaseTaskRunProvenance;
    readonly savedApprovalDigest?: string;
  };
  readonly complete: boolean;
  readonly issues: readonly string[];
}

export interface ReleaseCertificate extends ReleaseCertificateUnsigned {
  readonly signature: {
    readonly algorithm: 'SHA-256';
    readonly certificateSha256: string;
    readonly merkleRootSha256: string;
  };
}

export interface ReleaseEvidenceBundleInput {
  readonly doc: StudioDoc;
  readonly name: string;
  /** Optional evaluated bodies to avoid redundant kernel evaluation. */
  readonly bodies?: readonly BodyResult[];
  /** Optional async evaluator (defaults to synchronous `evaluateDoc(d, 0)`). */
  readonly evaluate?: Evaluate;
  /** Optional custom STEP exporter (e.g. Studio worker `engine.step`). */
  readonly stepExporter?: (
    doc: StudioDoc,
    name: string,
  ) => Promise<Pick<StudioStep, 'text' | 'omitted' | 'omittedRootDatums'> | { error: string }>;
  /** Optional previous version / base branch document for 3D diff summary. */
  readonly baselineDoc?: StudioDoc;
  /** Optional pre-collected approval/requirement evidence records. */
  readonly approvalEvidence?: readonly RequirementEvidence[];
  /** Optional saved approval evidence digest to pin in provenance. */
  readonly savedApprovalDigest?: string;
  /** Optional TaskRun provenance record. */
  readonly taskRun?: ReleaseTaskRunProvenance;
  /** Optional explicit human/AI approver list (merged with `doc.history` accept decisions). */
  readonly approvers?: readonly ReleaseApprover[];
  readonly branch?: string;
  readonly versionId?: string;
  readonly versionName?: string;
  /** Include 2D vector PDF alongside SVG (default: true). */
  readonly includePdf?: boolean;
  /** Include made items in BOM CSV alongside bought items (default: true). */
  readonly includeMadeInBom?: boolean;
  /** Deterministic ISO-8601 timestamp (default: `new Date().toISOString()`). */
  readonly timestamp?: string;
}

export interface ReleaseEvidenceBundleResult {
  readonly fileName: string;
  readonly zip: Uint8Array;
  readonly files: Map<string, Uint8Array>;
  readonly certificate: ReleaseCertificate;
}

export interface ReleaseBundleVerification {
  readonly valid: boolean;
  readonly intact: boolean;
  readonly complete: boolean;
  readonly certificate: ReleaseCertificate | null;
  readonly missing: readonly string[];
  readonly tampered: readonly string[];
  readonly errors: readonly string[];
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: false });

function safeBaseName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/\.bcad$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'part';
}

function stepProfileLabel(text: string): string {
  const schema = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/.exec(text)?.[1] ?? '';
  if (schema.startsWith('AP242_')) return 'STEP AP242 · mm';
  if (schema.startsWith('AUTOMOTIVE_DESIGN')) return 'STEP AP214 · B-rep · mm';
  return 'STEP · mm';
}

function summarizeChanges(changes: DocChanges): string[] {
  const lines: string[] = [];
  for (const f of changes.features) {
    lines.push(`${f.kind} ${f.feature} ${f.id}${f.fields?.length ? `: ${f.fields.map(x => x.path).join(', ')}` : ''}`);
  }
  for (const p of changes.parameters) {
    lines.push(`parameter ${p.name} ${p.kind}${p.kind === 'edited' ? ` ${String(p.from)} → ${String(p.to)}` : ''}`);
  }
  for (const c of changes.configurations) lines.push(`configuration ${c.name} ${c.kind}`);
  for (const m of changes.mates) lines.push(`mate ${m.id} ${m.kind}`);
  for (const i of changes.instances) {
    lines.push(`placed part ${i.id} ${i.kind}${i.fields?.length ? `: ${i.fields.map(x => x.path).join(', ')}` : ''}`);
  }
  for (const f of changes.fields) lines.push(`${f} changed`);
  return lines;
}

function extractHistoryApprovers(doc: StudioDoc): ReleaseApprover[] {
  const out: ReleaseApprover[] = [];
  for (const entry of doc.history ?? []) {
    if (entry.kind !== 'accept') continue;
    const agent = entry.by?.agent ?? 'user';
    const isHuman = agent === 'user' || agent === 'human';
    const reason = 'reason' in entry && typeof entry.reason === 'string' ? entry.reason : undefined;
    out.push({
      kind: isHuman ? 'human' : 'ai',
      id: entry.by?.model ? `${agent}:${entry.by.model}` : agent,
      name: isHuman ? 'User' : agent,
      role: isHuman ? 'approver' : 'ai-agent',
      approvedAt: entry.at,
      decision: 'accepted',
      ...(entry.proposal ? { proposal: entry.proposal } : {}),
      ...(reason ? { note: reason } : {}),
    });
  }
  return out;
}

function dedupeApprovers(list: readonly ReleaseApprover[]): ReleaseApprover[] {
  const seen = new Set<string>();
  const out: ReleaseApprover[] = [];
  for (const item of list) {
    const key = canonical([item.kind, item.id, item.approvedAt, item.decision, item.proposal ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function summarizeDfm(report: PrintabilityReport | null) {
  if (!report) {
    return {
      process: null,
      passed: 0,
      warned: 0,
      failed: 0,
      unknown: 0,
      allFeasible: true,
      rules: [] as DfmCheckRecord[],
    };
  }
  let passed = 0;
  let warned = 0;
  let failed = 0;
  let unknown = 0;
  const rules: DfmCheckRecord[] = report.rules.map(rule => {
    const status = rule.status;
    if (status === 'pass') passed++;
    else if (status === 'warn') warned++;
    else if (status === 'fail') failed++;
    else if (status === 'unknown') unknown++;
    const rec = rule as unknown as Record<string, unknown>;
    return {
      id: String(rec.id ?? rec.name ?? 'rule'),
      status,
      ...(typeof rec.title === 'string' ? { title: rec.title } : {}),
      ...(typeof rec.why === 'string' ? { detail: rec.why } : typeof rec.message === 'string' ? { detail: rec.message } : {}),
    };
  });
  return {
    process: report.process,
    ...(report.printer ? { printer: report.printer } : {}),
    passed,
    warned,
    failed,
    unknown,
    allFeasible: failed === 0,
    rules,
  };
}

/**
 * Build a turnkey Release Evidence Pack containing `.bcad`, verified `STEP`, 2D `SVG`/`PDF` drawing,
 * `BOM CSV`, approval evidence JSON, and a deterministic SHA-256 signed `release-certificate.json`,
 * packaged as both a `.zip` archive and a raw `Map<string, Uint8Array>`.
 */
export async function buildReleaseEvidenceBundle(
  input: ReleaseEvidenceBundleInput,
): Promise<ReleaseEvidenceBundleResult> {
  const baseName = safeBaseName(input.name);
  const generatedAt = input.timestamp ?? new Date().toISOString();
  const doc = input.doc;
  const issues: string[] = [];

  const evalCache = new Map<StudioDoc, EvalResult | null>();
  const rawEvaluate: Evaluate = input.evaluate ?? (async d => evaluateDoc(d, 0));
  const evaluate: Evaluate = async d => {
    if (evalCache.has(d)) return evalCache.get(d)!;
    const res = await rawEvaluate(d);
    evalCache.set(d, res);
    return res;
  };

  let bodies: readonly BodyResult[] = input.bodies ?? [];
  if (!bodies.length && doc.nodes.length) {
    const ev = await evaluate(doc);
    if (ev?.ok) bodies = ev.bodies;
  }

  const files = new Map<string, Uint8Array>();
  const artifactMeta: Array<{ path: string; role: ReleaseArtifactRole; mediaType: string }> = [];

  const addArtifact = (path: string, role: ReleaseArtifactRole, mediaType: string, data: Uint8Array) => {
    files.set(path, data);
    artifactMeta.push({ path, role, mediaType });
  };

  // 1. Source `.bcad` container
  const bcadBytes = encodeStudioFile(doc);
  addArtifact(`source/${baseName}.bcad`, 'source-bcad', 'application/octet-stream', bcadBytes);

  // 2. Verified STEP export
  let stepReport: ReleaseCertificateUnsigned['stepReport'] = { included: false, omitted: [] };
  try {
    const stepRes = input.stepExporter
      ? await input.stepExporter(doc, baseName)
      : exportStudioStep(doc, { name: baseName });
    if ('error' in stepRes) {
      stepReport = { included: false, omitted: [], error: stepRes.error };
      issues.push(`STEP export failed: ${stepRes.error}`);
    } else {
      const stepBytes = enc.encode(stepRes.text);
      addArtifact(`cad/${baseName}.step`, 'step-cad', 'model/step', stepBytes);
      stepReport = {
        included: true,
        profile: stepProfileLabel(stepRes.text),
        omitted: [...(stepRes.omitted ?? [])],
      };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stepReport = { included: false, omitted: [], error: message };
    issues.push(`STEP export failed: ${message}`);
  }

  // 3. 2D Drawing SVG & PDF
  try {
    const breps = brepsFor(doc);
    if ('error' in breps) {
      issues.push(`2D drawing projection skipped: ${breps.error}`);
    } else if (breps.breps.length > 0) {
      const projected = projectViews(breps.breps, breps.prefixes);
      if (!projected.ok) {
        issues.push(`2D drawing projection failed: ${projected.error}`);
      } else {
        const settings = doc.drawing ?? defaultDrawing();
        const layout = layoutSheet(projected.views, settings);
        const sheet = buildSheet(projected.views, layout, settings, {
          title: baseName,
          date: generatedAt.slice(0, 10),
        });
        const svgText = sheetSvg(sheet, baseName);
        addArtifact(`drawing/${baseName}.svg`, 'drawing-svg', 'image/svg+xml', enc.encode(svgText));
        if (input.includePdf !== false) {
          const pdfBytes = sheetsPdf([sheet], baseName);
          addArtifact(`drawing/${baseName}.pdf`, 'drawing-pdf', 'application/pdf', pdfBytes);
        }
      }
    } else {
      issues.push('2D drawing skipped: no solid bodies in document.');
    }
  } catch (error) {
    issues.push(`2D drawing generation failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  // 4. BOM CSV
  try {
    const bomData = await bomPanelData(doc, evaluate, baseName);
    const csv = purchaseCsv(bomData, input.includeMadeInBom !== false);
    addArtifact(`bom/${baseName}-bom.csv`, 'bom-csv', 'text/csv', enc.encode(csv));
  } catch (error) {
    issues.push(`BOM CSV generation failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  // 5. Hard Specs / Requirement Evidence
  const collectedEvidence: RequirementEvidence[] = [...(input.approvalEvidence ?? [])];
  const seenParts = new Set(collectedEvidence.map(e => e.part));
  if (!seenParts.has('base') && (doc.requirements?.length ?? 0) > 0) {
    const ev = await requirementEvidenceOf(doc, 'base', evaluate);
    if (!('error' in ev)) collectedEvidence.push(ev);
    else issues.push(`Base requirement check: ${ev.error}`);
  }
  for (const inst of doc.instances ?? []) {
    if (seenParts.has(inst.id) || !(inst.doc.requirements?.length ?? 0)) continue;
    const ev = await requirementEvidenceOf(doc, inst.id, evaluate);
    if (!('error' in ev)) collectedEvidence.push(ev);
    else issues.push(`Placed part ${inst.id} requirement check: ${ev.error}`);
  }

  const hardSpecChecks: HardSpecCheckRecord[] = [];
  for (const report of collectedEvidence) {
    for (const row of report.evidence) {
      if (!row.requirement) continue;
      const req = row.requirement;
      const current = isCurrentRequirement(row, report.part, report.revision);
      const verdict = row.result.verdict === 'pass' ? 'pass' : row.result.verdict === 'fail' ? 'fail' : 'unknown';
      hardSpecChecks.push({
        part: report.part,
        id: req.id,
        description: req.source ?? req.id,
        hard: Boolean(req.hard),
        verdict,
        value: typeof row.result.number === 'number' ? row.result.number : null,
        ...(req.check ? ('kind' in req.check && req.check.kind === 'stability' ? { unit: 'mm' } : 'unit' in req.check && req.check.unit ? { unit: req.check.unit } : {}) : {}),
        ...(row.result.why ? { why: row.result.why } : {}),
        current,
      });
    }
  }
  const hardOnly = hardSpecChecks.filter(c => c.hard);
  const hardPassed = hardOnly.filter(c => c.verdict === 'pass' && c.current).length;
  const hardFailed = hardOnly.filter(c => c.verdict === 'fail').length;
  const hardUnknown = hardOnly.length - hardPassed - hardFailed;
  const hardSpecs = {
    total: hardOnly.length,
    passed: hardPassed,
    failed: hardFailed,
    unknown: hardUnknown,
    allPassed: hardFailed === 0 && hardUnknown === 0,
    checks: hardSpecChecks,
  };
  if (hardFailed > 0) issues.push(`${hardFailed} hard specification(s) failed.`);

  // 6. DFM / Printability checks
  let dfmReport: PrintabilityReport | null = null;
  try {
    dfmReport = await printability(doc, [...bodies], evaluate);
  } catch (error) {
    issues.push(`DFM check could not complete: ${error instanceof Error ? error.message : String(error)}`);
  }
  const dfm = summarizeDfm(dfmReport);
  if (dfm.failed > 0) issues.push(`${dfm.failed} DFM rule(s) failed.`);

  // 7. 3D Diff Summary against baseline (when supplied)
  let diffSummary: ReleaseDiffSummary = {
    hasBaseline: false,
    same: true,
    featuresChanged: 0,
    parametersChanged: 0,
    matesChanged: 0,
    instancesChanged: 0,
    lines: [],
    drawingDimensionChanges: 0,
  };
  if (input.baselineDoc) {
    const changes = changesOf(input.baselineDoc, doc);
    const dimChanges = drawingDimensionChanges(input.baselineDoc, doc);
    diffSummary = {
      hasBaseline: true,
      same: changes.same,
      featuresChanged: changes.features.length,
      parametersChanged: changes.parameters.length,
      matesChanged: changes.mates.length,
      instancesChanged: changes.instances.length,
      lines: summarizeChanges(changes),
      drawingDimensionChanges: dimChanges.changes.length,
    };
  }

  // 8. Human & AI approver provenance
  const approvers = dedupeApprovers([
    ...extractHistoryApprovers(doc),
    ...(input.approvers ?? []),
  ]);

  // 9. Structured Approval Evidence artifact
  const evidenceDoc = {
    format: 'barocss-release-approval-evidence',
    version: 1,
    generatedAt,
    hardSpecs,
    dfm,
    requirementEvidence: collectedEvidence,
    provenance: {
      approvers,
      ...(input.taskRun ? { taskRun: input.taskRun } : {}),
      ...(input.savedApprovalDigest ? { savedApprovalDigest: input.savedApprovalDigest } : {}),
    },
  };
  addArtifact(
    'evidence/approval-evidence.json',
    'approval-evidence',
    'application/json',
    enc.encode(JSON.stringify(evidenceDoc, null, 2) + '\n'),
  );

  // 10. Compute per-artifact SHA-256 digests and sign `release-certificate.json`
  const artifacts: ReleaseArtifactDigest[] = artifactMeta
    .map(meta => {
      const data = files.get(meta.path)!;
      return {
        path: meta.path,
        role: meta.role,
        mediaType: meta.mediaType,
        bytes: data.byteLength,
        sha256: sha256Hex(data),
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const documentRevision = digestOf(revisionContent(doc));
  const requirementRevision = requirementEvidenceRevision(doc);

  const unsignedCertificate: ReleaseCertificateUnsigned = {
    format: RELEASE_CERTIFICATE_FORMAT,
    version: RELEASE_CERTIFICATE_VERSION,
    generatedAt,
    release: {
      name: baseName,
      documentRevision,
      requirementRevision,
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.versionId ? { versionId: input.versionId } : {}),
      ...(input.versionName ? { versionName: input.versionName } : {}),
    },
    artifacts,
    hardSpecs,
    dfm,
    stepReport,
    diffSummary,
    provenance: {
      approvers,
      ...(input.taskRun ? { taskRun: input.taskRun } : {}),
      ...(input.savedApprovalDigest ? { savedApprovalDigest: input.savedApprovalDigest } : {}),
    },
    complete: issues.length === 0,
    issues,
  };

  const merkleRootSha256 = sha256Text(canonical(artifacts));
  const certificateSha256 = sha256Text(canonical(unsignedCertificate));
  const certificate: ReleaseCertificate = {
    ...unsignedCertificate,
    signature: {
      algorithm: 'SHA-256',
      certificateSha256,
      merkleRootSha256,
    },
  };

  files.set(RELEASE_CERTIFICATE_PATH, enc.encode(JSON.stringify(certificate, null, 2) + '\n'));

  // 11. Package deterministic ZIP archive (entries sorted by path)
  const zipDate = new Date(generatedAt);
  const zipEntries: ZipEntry[] = [...files.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, data]) => ({
      name: path,
      data,
      deflate: !path.endsWith('.bcad') && !path.endsWith('.pdf'),
    }));
  const zip = await writeZip(zipEntries, Number.isNaN(zipDate.getTime()) ? new Date() : zipDate);

  return {
    fileName: `${baseName}-release-evidence.zip`,
    zip,
    files,
    certificate,
  };
}

// ——— Zero-dependency ZIP reader (stored & deflate-raw) + cryptographic bundle verifier ———

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Read all files from a standard ZIP archive produced by `writeZip` (stored or deflate-raw). */
export async function readZipEntries(zipBytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const out = new Map<string, Uint8Array>();

  // Locate End of Central Directory signature (0x06054b50) from the tail.
  let eocdOffset = -1;
  for (let i = zipBytes.byteLength - 22; i >= Math.max(0, zipBytes.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP archive: missing End of Central Directory.');

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory header at entry ${i}.`);
    }
    const method = view.getUint16(cdOffset + 10, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const name = dec.decode(zipBytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local file header for ${name}.`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = zipBytes.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) {
      out.set(name, raw.slice());
    } else if (method === 8) {
      out.set(name, await inflateRaw(raw));
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}.`);
    }
  }
  return out;
}

/**
 * Cryptographically verify a Release Evidence Bundle (either raw `.zip` bytes or an extracted file map).
 * Checks certificate SHA-256 signature, artifact Merkle root, every artifact's exact byte size and
 * SHA-256 digest, and the `.bcad` source document's revision digest.
 */
export async function verifyReleaseEvidenceBundle(
  input: Uint8Array | ReadonlyMap<string, Uint8Array>,
): Promise<ReleaseBundleVerification> {
  const missing: string[] = [];
  const tampered: string[] = [];
  const errors: string[] = [];

  let files: ReadonlyMap<string, Uint8Array>;
  try {
    files = input instanceof Uint8Array ? await readZipEntries(input) : input;
  } catch (error) {
    return {
      valid: false,
      intact: false,
      complete: false,
      certificate: null,
      missing: [RELEASE_CERTIFICATE_PATH],
      tampered: [],
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }

  const certBytes = files.get(RELEASE_CERTIFICATE_PATH);
  if (!certBytes) {
    return {
      valid: false,
      intact: false,
      complete: false,
      certificate: null,
      missing: [RELEASE_CERTIFICATE_PATH],
      tampered: [],
      errors: [`Missing ${RELEASE_CERTIFICATE_PATH}.`],
    };
  }

  let cert: ReleaseCertificate;
  try {
    cert = JSON.parse(dec.decode(certBytes)) as ReleaseCertificate;
  } catch {
    return {
      valid: false,
      intact: false,
      complete: false,
      certificate: null,
      missing: [],
      tampered: [RELEASE_CERTIFICATE_PATH],
      errors: [`${RELEASE_CERTIFICATE_PATH} is not valid JSON.`],
    };
  }

  if (cert.format !== RELEASE_CERTIFICATE_FORMAT || cert.version !== RELEASE_CERTIFICATE_VERSION) {
    errors.push(`Unsupported certificate format/version: ${String(cert.format)} v${String(cert.version)}.`);
  }

  // 1. Verify certificate SHA-256 signature over unsigned fields
  const { signature, ...unsigned } = cert;
  const expectedCertSha = sha256Text(canonical(unsigned));
  if (!signature || signature.algorithm !== 'SHA-256' || signature.certificateSha256 !== expectedCertSha) {
    tampered.push(RELEASE_CERTIFICATE_PATH);
    errors.push('Certificate SHA-256 signature does not match unsigned payload.');
  }

  // 2. Verify artifact Merkle root
  const expectedMerkle = sha256Text(canonical(cert.artifacts ?? []));
  if (!signature || signature.merkleRootSha256 !== expectedMerkle) {
    tampered.push(RELEASE_CERTIFICATE_PATH);
    errors.push('Artifact Merkle root SHA-256 does not match artifact list.');
  }

  // 3. Verify every listed artifact's presence, byte count, and SHA-256
  let bcadArtifactPath: string | undefined;
  for (const artifact of cert.artifacts ?? []) {
    if (artifact.role === 'source-bcad') bcadArtifactPath = artifact.path;
    const bytes = files.get(artifact.path);
    if (!bytes) {
      missing.push(artifact.path);
      continue;
    }
    if (bytes.byteLength !== artifact.bytes || sha256Hex(bytes) !== artifact.sha256) {
      tampered.push(artifact.path);
      errors.push(`${artifact.path}: SHA-256 or byte length mismatch.`);
    }
  }

  // 4. Verify `.bcad` source revision matches `certificate.release.documentRevision`
  if (bcadArtifactPath && !missing.includes(bcadArtifactPath) && !tampered.includes(bcadArtifactPath)) {
    const bcadBytes = files.get(bcadArtifactPath)!;
    const decoded = await readStudioFile(bcadBytes);
    if ('error' in decoded) {
      tampered.push(bcadArtifactPath);
      errors.push(`${bcadArtifactPath}: ${decoded.error}`);
    } else if (digestOf(revisionContent(decoded.doc)) !== cert.release.documentRevision) {
      tampered.push(bcadArtifactPath);
      errors.push(`${bcadArtifactPath}: document revision does not match certificate.`);
    }
  }

  const intact = missing.length === 0 && tampered.length === 0 && errors.length === 0;
  return {
    valid: intact,
    intact,
    complete: intact && Boolean(cert.complete),
    certificate: cert,
    missing,
    tampered,
    errors,
  };
}
