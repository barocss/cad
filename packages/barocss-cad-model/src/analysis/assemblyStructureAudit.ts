// Pure read-only assembly structural auditor (#4930).
// Detects structural document authoring mistakes (duplicate instances, placeholder names,
// origin-abandoned parts, floating root parts, overlapping fixtures, ambiguous motion/program names)
// without mutating the StudioDoc, with severity/exit-code gating, visible allowlist suppression,
// and an explicit `notChecked` declaration so unverified axes never pass silently.

import type { PartInstance, StudioDoc } from '../doc/types';
import { evaluateDoc } from '../engine/evaluate';
import { digestOf } from '../util/digest';
import { revisionOf } from '../util/revision';
import { DEG, matMul, rotationMatrix, type Mat3 } from '../util/rotation';

export type AuditSeverity = 'info' | 'warning' | 'error';

export type AuditRuleCode =
  | 'duplicate_instance'
  | 'placeholder_name'
  | 'origin_abandoned'
  | 'floating_root_part'
  | 'overlapping_fixture'
  | 'ambiguous_motion_name';

export interface AuditAllowlistEntry {
  /** Match a specific finding by its deterministic ID (e.g. `duplicate_instance:p1+p2`). */
  readonly findingId?: string;
  /** Optional rule code filter. */
  readonly rule?: AuditRuleCode;
  /** Optional target IDs/names filter (order-insensitive subset match against `finding.targets`). */
  readonly targets?: readonly string[];
  /** Human-readable rationale recorded in `suppressedFindings` so suppression remains auditable. */
  readonly reason: string;
}

export interface AssemblyStructureAuditOptions {
  /** Minimum severity that causes `passed: false` and `exitCode: 1` (default `'error'`). */
  readonly failOnSeverity?: AuditSeverity;
  /** World-space translation tolerance in mm for duplicate pose and origin checks (default `0.5`). */
  readonly posTolMm?: number;
  /** SO(3) geodesic angular tolerance in degrees for duplicate pose and origin checks (default `1.0`). */
  readonly rotTolDeg?: number;
  /** Minimum AABB overlap on all three axes (mm) to report an overlapping fixture (default `0.1`). */
  readonly fixtureOverlapTolMm?: number;
  /** Additional regex patterns (or strings compiled case-insensitively) treated as placeholder names. */
  readonly placeholderPatterns?: readonly (RegExp | string)[];
  /** Additional regex patterns (or strings compiled case-insensitively) identifying fixture/jig instances. */
  readonly fixturePatterns?: readonly (RegExp | string)[];
  /** Explicit instance IDs treated as fixtures/jigs regardless of name pattern. */
  readonly fixtureIds?: readonly string[];
  /** Declared suppressions (e.g. intentional duplicates); suppressed findings remain visible in `suppressedFindings`. */
  readonly allowlist?: readonly AuditAllowlistEntry[];
}

export interface AssemblyAuditFinding {
  readonly id: string;
  readonly rule: AuditRuleCode;
  readonly severity: AuditSeverity;
  readonly targets: readonly string[];
  readonly evidence: Readonly<Record<string, number | string | boolean | readonly string[]>>;
  readonly message: string;
  readonly suppressed: boolean;
  readonly suppressionReason?: string;
  readonly allowlistMatch?: string;
}

export interface AuditNotCheckedItem {
  readonly axis: string;
  readonly reason: string;
}

export interface AssemblyStructureAuditSummary {
  readonly instanceCount: number;
  readonly mateCount: number;
  readonly motionCount: number;
  readonly findingCount: number;
  readonly suppressedCount: number;
  readonly bySeverity: {
    readonly info: number;
    readonly warning: number;
    readonly error: number;
  };
  readonly blockingCount: number;
}

export interface AssemblyStructureAuditReport {
  readonly schema: 'barocss-assembly-structure-audit';
  readonly version: 1;
  readonly readOnly: true;
  readonly passed: boolean;
  readonly exitCode: 0 | 1;
  readonly failOnSeverity: AuditSeverity;
  readonly revision: string;
  readonly digest: string;
  readonly summary: AssemblyStructureAuditSummary;
  readonly findings: readonly AssemblyAuditFinding[];
  readonly suppressedFindings: readonly AssemblyAuditFinding[];
  readonly notChecked: readonly AuditNotCheckedItem[];
}

const SEVERITY_RANK: Readonly<Record<AuditSeverity, number>> = {
  info: 1,
  warning: 2,
  error: 3,
};

const DEFAULT_PLACEHOLDER_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  { label: 'blank_name', re: /^\s*$/ },
  { label: 'default_part_number', re: /^(?:part|body|component|instance|solid|object|item|assembly|subassembly|mesh|box|cylinder|sphere|extrude)[\s_-]*\d*$/i },
  { label: 'untitled_or_new', re: /^(?:untitled|unnamed|new[\s_-]*(?:part|body|component|assembly|document)|default)[\s_-]*\d*$/i },
  { label: 'scratch_or_todo', re: /^(?:temp|tmp|foo|bar|baz|qux|test(?:[\s_-]*part|[\s_-]*body)?|dummy|placeholder|sample|todo|tbd|wip|xxx)[\s_-]*\d*$/i },
  { label: 'scratch_prefix', re: /^(?:temp|tmp|dummy|placeholder|todo|tbd|wip|xxx|test)[\s_-]+\S/i },
  { label: 'copy_prefix', re: /^copy[\s_-]+of[\s_-]+/i },
  { label: 'korean_placeholder', re: /^(?:부품|바디|컴포넌트|임시|테스트|제목[\s_-]*없음|미지정)[\s_-]*\d*$/i },
  { label: 'korean_scratch_prefix', re: /^(?:임시|테스트)[\s_-]+\S/ },
];

const DEFAULT_FIXTURE_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s_.-])(fixture|jig|clamp|vise|vice|pallet|nest|locator|stop_?block|tooling|workholding)(?:$|[\s_.-]|\d)/i,
  /(?:픽스처|지그|클램프|바이스|치구)/,
];

const GENERIC_MOTION_PATTERN = /^(?:motion|program|prog|path|traj|trajectory|step|pose|position|study|seq|sequence|untitled|unnamed|temp|tmp|test|todo|tbd)[\s_-]*\d*$/i;

const DEFAULT_NOT_CHECKED: readonly AuditNotCheckedItem[] = [
  {
    axis: 'reachability',
    reason: 'Kinematic reachability and robot workspace envelopes are not verified by structural audit.',
  },
  {
    axis: 'dynamic_collision',
    reason: 'Swept-path and dynamic motion collision checks are not verified by structural audit.',
  },
  {
    axis: 'cycle_time',
    reason: 'Motion cycle time, velocity, acceleration, and jerk profiles are not verified by structural audit.',
  },
  {
    axis: 'tolerance_stackup',
    reason: 'Dimensional tolerance stack-up and GD&T fit chains are not verified by structural audit.',
  },
  {
    axis: 'exact_brep_interference',
    reason: 'Fixture overlap uses evaluated world-space bounding boxes; exact B-Rep boolean interference is verified by the assembly interference check.',
  },
];

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

interface WorldAabb {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

interface FlattenedInstance {
  readonly path: string;
  readonly id: string;
  readonly name: string;
  readonly depth: number;
  readonly parentPath: string | null;
  readonly inst: PartInstance;
  readonly defKey: string;
  readonly worldPos: readonly [number, number, number];
  readonly worldRot: Mat3;
  readonly localPosDist: number;
  readonly localRotDeg: number;
  readonly isFixture: boolean;
}

function round4(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : 0;
}

function compilePatterns(extra?: readonly (RegExp | string)[]): readonly { readonly label: string; readonly re: RegExp }[] {
  if (!extra || extra.length === 0) return [];
  const out: { readonly label: string; readonly re: RegExp }[] = [];
  for (const item of extra) {
    if (item instanceof RegExp) {
      out.push({ label: item.source, re: item });
    } else if (typeof item === 'string' && item.trim().length > 0) {
      out.push({ label: item, re: new RegExp(item, 'i') });
    }
  }
  return out;
}

function safeVec3(v: readonly number[] | undefined): [number, number, number] {
  const x = v && Number.isFinite(v[0]) ? v[0] : 0;
  const y = v && Number.isFinite(v[1]) ? v[1] : 0;
  const z = v && Number.isFinite(v[2]) ? v[2] : 0;
  return [x, y, z];
}

function matVec(m: Mat3, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** Exact geodesic SO(3) angle in degrees between two proper rotation matrices (gimbal-wrap safe). */
function rotationDeltaDeg(a: Mat3, b: Mat3): number {
  const trace =
    a[0] * b[0] + a[3] * b[3] + a[6] * b[6]
    + a[1] * b[1] + a[4] * b[4] + a[7] * b[7]
    + a[2] * b[2] + a[5] * b[5] + a[8] * b[8];
  const cosTheta = Math.max(-1, Math.min(1, (trace - 1) * 0.5));
  return Math.acos(cosTheta) / DEG;
}

function canonicalOverridesKey(
  instOverrides?: Readonly<Record<string, number>>,
  linkedOverrides?: Readonly<Record<string, number>>,
): string {
  const merged: Record<string, number> = {
    ...(linkedOverrides ?? {}),
    ...(instOverrides ?? {}),
  };
  const keys = Object.keys(merged).sort();
  if (keys.length === 0) return '';
  return `|ov:${keys.map(k => `${k}=${merged[k]}`).join(',')}`;
}

function definitionKeyOf(inst: PartInstance): string {
  const ov = canonicalOverridesKey(inst.parameterOverrides, inst.linkedDesign?.parameterOverrides);
  if (inst.linkedDesign?.sourceId) {
    const cfg = inst.configuration ?? inst.configurationRowId ?? inst.linkedDesign.configurationId ?? '';
    return `linked:${inst.linkedDesign.sourceId}@${cfg}${ov}`;
  }
  if (inst.part?.id) {
    const cfg = inst.configuration ?? inst.configurationRowId ?? '';
    return `part:${inst.part.id}@${inst.part.rev}@${cfg}${ov}`;
  }
  return `doc:${revisionOf(inst.doc)}${ov}`;
}

function splitCamelCase(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
}

function matchesFixture(
  inst: PartInstance,
  path: string,
  fixtureIds: ReadonlySet<string>,
  fixtureRegexes: readonly RegExp[],
): boolean {
  if (fixtureIds.has(inst.id) || fixtureIds.has(path)) return true;
  const haystacks = [inst.name, inst.id, inst.partNumber ?? '', inst.part?.id ?? ''];
  for (const text of haystacks) {
    if (!text) continue;
    const expanded = splitCamelCase(text);
    for (const re of fixtureRegexes) {
      if (re.test(text) || re.test(expanded)) return true;
    }
  }
  return false;
}

function flattenInstances(
  doc: StudioDoc,
  parentPath: string | null,
  parentPos: readonly [number, number, number],
  parentRot: Mat3,
  depth: number,
  fixtureIds: ReadonlySet<string>,
  fixtureRegexes: readonly RegExp[],
  out: FlattenedInstance[],
): void {
  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    const path = parentPath ? `${parentPath}/${inst.id}` : inst.id;
    const localPos = safeVec3(inst.position);
    const localRotVec = safeVec3(inst.rotation);
    const localRotMat = rotationMatrix(localRotVec);
    const rotatedOffset = matVec(parentRot, localPos);
    const worldPos: [number, number, number] = [
      parentPos[0] + rotatedOffset[0],
      parentPos[1] + rotatedOffset[1],
      parentPos[2] + rotatedOffset[2],
    ];
    const worldRot = matMul(parentRot, localRotMat);
    out.push({
      path,
      id: inst.id,
      name: inst.name ?? '',
      depth,
      parentPath,
      inst,
      defKey: definitionKeyOf(inst),
      worldPos,
      worldRot,
      localPosDist: Math.hypot(localPos[0], localPos[1], localPos[2]),
      localRotDeg: rotationDeltaDeg(IDENTITY_MAT3, localRotMat),
      isFixture: matchesFixture(inst, path, fixtureIds, fixtureRegexes),
    });
    if (inst.doc.instances && inst.doc.instances.length > 0) {
      flattenInstances(inst.doc, path, worldPos, worldRot, depth + 1, fixtureIds, fixtureRegexes, out);
    }
  }
}

function matchPlaceholder(
  name: string,
  patterns: readonly { readonly label: string; readonly re: RegExp }[],
): string | null {
  const trimmed = name.trim();
  for (const p of patterns) {
    if (p.re.test(trimmed)) return p.label;
  }
  return null;
}

function evaluateLocalAabb(
  doc: StudioDoc,
  cache: Map<string, WorldAabb | null>,
): WorldAabb | null {
  const rev = revisionOf(doc);
  if (cache.has(rev)) return cache.get(rev) ?? null;
  if (doc.nodes.length === 0) {
    cache.set(rev, null);
    return null;
  }
  try {
    const ev = evaluateDoc(doc, 1);
    if (!ev.ok || ev.bodies.length === 0) {
      cache.set(rev, null);
      return null;
    }
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const body of ev.bodies) {
      const b = body.mesh.bounds;
      if (
        !b
        || !Number.isFinite(b.min[0]) || !Number.isFinite(b.min[1]) || !Number.isFinite(b.min[2])
        || !Number.isFinite(b.max[0]) || !Number.isFinite(b.max[1]) || !Number.isFinite(b.max[2])
      ) {
        continue;
      }
      if (b.min[0] < minX) minX = b.min[0];
      if (b.min[1] < minY) minY = b.min[1];
      if (b.min[2] < minZ) minZ = b.min[2];
      if (b.max[0] > maxX) maxX = b.max[0];
      if (b.max[1] > maxY) maxY = b.max[1];
      if (b.max[2] > maxZ) maxZ = b.max[2];
    }
    const result = Number.isFinite(minX) ? { minX, minY, minZ, maxX, maxY, maxZ } : null;
    cache.set(rev, result);
    return result;
  } catch {
    cache.set(rev, null);
    return null;
  }
}

function transformAabb(local: WorldAabb, rot: Mat3, pos: readonly [number, number, number]): WorldAabb {
  const xs = [local.minX, local.maxX];
  const ys = [local.minY, local.maxY];
  const zs = [local.minZ, local.maxZ];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const wx = rot[0] * x + rot[1] * y + rot[2] * z + pos[0];
        const wy = rot[3] * x + rot[4] * y + rot[5] * z + pos[1];
        const wz = rot[6] * x + rot[7] * y + rot[8] * z + pos[2];
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wz < minZ) minZ = wz;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
        if (wz > maxZ) maxZ = wz;
      }
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function computeAabbOverlap(a: WorldAabb, b: WorldAabb): { ox: number; oy: number; oz: number } {
  return {
    ox: Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX),
    oy: Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY),
    oz: Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ),
  };
}

function matchAllowlist(
  finding: Omit<AssemblyAuditFinding, 'suppressed' | 'suppressionReason' | 'allowlistMatch'>,
  allowlist: readonly AuditAllowlistEntry[],
): { entry: AuditAllowlistEntry; descriptor: string } | null {
  for (let i = 0; i < allowlist.length; i++) {
    const entry = allowlist[i];
    if (!entry.findingId && !entry.rule && (!entry.targets || entry.targets.length === 0)) {
      continue;
    }
    if (entry.findingId && entry.findingId !== finding.id) continue;
    if (entry.rule && entry.rule !== finding.rule) continue;
    if (entry.targets && entry.targets.length > 0) {
      const targetSet = new Set(finding.targets);
      if (!entry.targets.every(t => targetSet.has(t))) continue;
    }
    const desc = entry.findingId
      ? `findingId=${entry.findingId}`
      : `${entry.rule ?? '*'}:${(entry.targets ?? ['*']).join('+')}`;
    return { entry, descriptor: desc };
  }
  return null;
}

/** Validates an external JSON allowlist payload (e.g. from `--allowlist <file.json>`). */
export function parseAuditAllowlistJson(raw: unknown): readonly AuditAllowlistEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { allowlist?: unknown }).allowlist)
      ? (raw as { allowlist: unknown[] }).allowlist
      : null;
  if (!list) {
    throw new Error('Allowlist JSON must be an array or an object with an "allowlist" array.');
  }
  const validRules = new Set<string>([
    'duplicate_instance',
    'placeholder_name',
    'origin_abandoned',
    'floating_root_part',
    'overlapping_fixture',
    'ambiguous_motion_name',
  ]);
  const out: AuditAllowlistEntry[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') {
      throw new Error(`Allowlist entry [${i}] must be an object.`);
    }
    const rec = item as Record<string, unknown>;
    const reason = typeof rec.reason === 'string' ? rec.reason.trim() : '';
    if (!reason) {
      throw new Error(`Allowlist entry [${i}] requires a non-empty string "reason".`);
    }
    const findingId = typeof rec.findingId === 'string' && rec.findingId.trim() ? rec.findingId.trim() : undefined;
    const ruleRaw = typeof rec.rule === 'string' && rec.rule.trim() ? rec.rule.trim() : undefined;
    if (ruleRaw && !validRules.has(ruleRaw)) {
      throw new Error(`Allowlist entry [${i}] has unknown rule "${ruleRaw}".`);
    }
    let targets: string[] | undefined;
    if (rec.targets !== undefined) {
      if (!Array.isArray(rec.targets) || !rec.targets.every((t): t is string => typeof t === 'string' && t.trim().length > 0)) {
        throw new Error(`Allowlist entry [${i}] "targets" must be an array of non-empty strings.`);
      }
      targets = rec.targets.map(t => t.trim());
    }
    if (!findingId && !ruleRaw && (!targets || targets.length === 0)) {
      throw new Error(`Allowlist entry [${i}] must specify at least one of "findingId", "rule", or "targets".`);
    }
    out.push({
      ...(findingId ? { findingId } : {}),
      ...(ruleRaw ? { rule: ruleRaw as AuditRuleCode } : {}),
      ...(targets ? { targets } : {}),
      reason,
    });
  }
  return out;
}

/**
 * Pure read-only structural audit of a StudioDoc assembly (#4930).
 * Never mutates the document. Returns structured findings, visible suppressions,
 * explicit `notChecked` axes, and severity-gated `passed` / `exitCode`.
 */
export function auditAssemblyStructure(
  doc: StudioDoc,
  options: AssemblyStructureAuditOptions = {},
): AssemblyStructureAuditReport {
  const failOnSeverity: AuditSeverity = options.failOnSeverity ?? 'error';
  const posTolMm = Number.isFinite(options.posTolMm) && (options.posTolMm as number) >= 0 ? (options.posTolMm as number) : 0.5;
  const rotTolDeg = Number.isFinite(options.rotTolDeg) && (options.rotTolDeg as number) >= 0 ? (options.rotTolDeg as number) : 1.0;
  const fixtureOverlapTolMm = Number.isFinite(options.fixtureOverlapTolMm) && (options.fixtureOverlapTolMm as number) >= 0
    ? (options.fixtureOverlapTolMm as number)
    : 0.1;

  const placeholderPatterns = [...DEFAULT_PLACEHOLDER_PATTERNS, ...compilePatterns(options.placeholderPatterns)];
  const fixtureRegexes = [
    ...DEFAULT_FIXTURE_PATTERNS,
    ...compilePatterns(options.fixturePatterns).map(p => p.re),
  ];
  const fixtureIds = new Set(options.fixtureIds ?? []);
  const allowlist = options.allowlist ?? [];

  const flat: FlattenedInstance[] = [];
  flattenInstances(doc, null, [0, 0, 0], IDENTITY_MAT3, 0, fixtureIds, fixtureRegexes, flat);

  const rawFindings: Array<Omit<AssemblyAuditFinding, 'suppressed' | 'suppressionReason' | 'allowlistMatch'>> = [];
  const notChecked: AuditNotCheckedItem[] = [...DEFAULT_NOT_CHECKED];

  // Collect mated, patterned, mirrored, and robot-base instance IDs at root scope.
  const rootMatedIds = new Set<string>();
  for (const mate of doc.mates ?? []) {
    if (mate.a?.part) rootMatedIds.add(mate.a.part);
    if (mate.b?.part) rootMatedIds.add(mate.b.part);
  }
  const rootPatternedOrMirrored = new Set<string>();
  for (const pat of doc.instancePatterns ?? []) {
    if (pat.seed) rootPatternedOrMirrored.add(pat.seed);
  }
  for (const mir of doc.instanceMirrors ?? []) {
    if (mir.seed) rootPatternedOrMirrored.add(mir.seed);
  }
  const robotBase = doc.robot?.base;

  // 1. Duplicate instances: same part/component definition at identical world pose within (posTolMm, rotTolDeg).
  for (let i = 0; i < flat.length; i++) {
    for (let j = i + 1; j < flat.length; j++) {
      const a = flat[i];
      const b = flat[j];
      if (a.defKey !== b.defKey) continue;
      const posDeltaMm = Math.hypot(
        a.worldPos[0] - b.worldPos[0],
        a.worldPos[1] - b.worldPos[1],
        a.worldPos[2] - b.worldPos[2],
      );
      if (posDeltaMm > posTolMm) continue;
      const rotDeltaDeg = rotationDeltaDeg(a.worldRot, b.worldRot);
      if (rotDeltaDeg > rotTolDeg) continue;
      const targets = [a.path, b.path].sort();
      rawFindings.push({
        id: `duplicate_instance:${targets.join('+')}`,
        rule: 'duplicate_instance',
        severity: 'error',
        targets,
        evidence: {
          definitionKey: a.defKey,
          posDeltaMm: round4(posDeltaMm),
          rotDeltaDeg: round4(rotDeltaDeg),
          posTolMm,
          rotTolDeg,
        },
        message: `Duplicate instance of "${a.name || a.id}" at identical pose (${targets[0]} and ${targets[1]}; Δpos=${round4(posDeltaMm)} mm, Δrot=${round4(rotDeltaDeg)}°).`,
      });
    }
  }

  // 2. Placeholder / default names on instances and named root bodies.
  for (const item of flat) {
    const displayName = item.name;
    const matched = matchPlaceholder(displayName, placeholderPatterns);
    if (matched) {
      rawFindings.push({
        id: `placeholder_name:${item.path}`,
        rule: 'placeholder_name',
        severity: 'warning',
        targets: [item.path],
        evidence: {
          name: displayName,
          matchedPattern: matched,
          targetKind: 'instance',
        },
        message: `Instance "${item.path}" has placeholder/default name "${displayName}" (matched rule "${matched}").`,
      });
    }
  }
  if (doc.bodies) {
    for (const [bodyKey, look] of Object.entries(doc.bodies)) {
      const bName = look?.name;
      if (typeof bName !== 'string') continue;
      const matched = matchPlaceholder(bName, placeholderPatterns);
      if (matched) {
        rawFindings.push({
          id: `placeholder_name:body/${bodyKey}`,
          rule: 'placeholder_name',
          severity: 'warning',
          targets: [`body/${bodyKey}`],
          evidence: {
            name: bName,
            bodyKey,
            matchedPattern: matched,
            targetKind: 'body',
          },
          message: `Body "${bodyKey}" has placeholder/default name "${bName}" (matched rule "${matched}").`,
        });
      }
    }
  }

  // 3. Origin-abandoned instances & 4. Floating root parts (root assembly occurrences).
  const rootInstances = flat.filter(f => f.depth === 0);
  const hasBaseSolid = doc.nodes.length > 0 && Object.keys(doc.outputs ?? {}).length > 0;
  const hasPlacedOrGroundedSibling = hasBaseSolid || rootInstances.some(
    r => r.inst.grounded === true
      || r.id === robotBase
      || rootMatedIds.has(r.id)
      || r.localPosDist > posTolMm
      || r.localRotDeg > rotTolDeg,
  );

  for (const item of rootInstances) {
    const isGrounded = item.inst.grounded === true || item.id === robotBase;
    const isMated = rootMatedIds.has(item.id);
    const isDerived = Boolean(item.inst.pattern || item.inst.mirror || rootPatternedOrMirrored.has(item.id));
    const atOrigin = item.localPosDist <= posTolMm && item.localRotDeg <= rotTolDeg;

    if (!isGrounded && !isMated && !isDerived) {
      rawFindings.push({
        id: `floating_root_part:${item.path}`,
        rule: 'floating_root_part',
        severity: 'warning',
        targets: [item.path],
        evidence: {
          grounded: false,
          mateCount: 0,
          positionDistMm: round4(item.localPosDist),
        },
        message: `Root instance "${item.path}" ("${item.name || item.id}") is floating with neither grounding nor mates.`,
      });
    }

    if (atOrigin && !isGrounded && !isMated && !isDerived && hasPlacedOrGroundedSibling && (rootInstances.length >= 2 || hasBaseSolid)) {
      rawFindings.push({
        id: `origin_abandoned:${item.path}`,
        rule: 'origin_abandoned',
        severity: 'warning',
        targets: [item.path],
        evidence: {
          posDistFromOriginMm: round4(item.localPosDist),
          rotDegFromIdentity: round4(item.localRotDeg),
          posTolMm,
          rotTolDeg,
          grounded: false,
          mated: false,
        },
        message: `Instance "${item.path}" ("${item.name || item.id}") appears abandoned at origin [0,0,0] (Δpos=${round4(item.localPosDist)} mm, Δrot=${round4(item.localRotDeg)}°) without grounding or mates.`,
      });
    }
  }

  // 5. Overlapping fixtures: fixture/jig-tagged instances overlapping any other instance or base solid by AABB.
  const fixtureItems = flat.filter(f => f.isFixture);
  if (fixtureItems.length > 0) {
    const aabbCache = new Map<string, WorldAabb | null>();
    const evaluatedBoxes: Array<{ path: string; name: string; isFixture: boolean; box: WorldAabb }> = [];
    const unevaluatedFixtures: string[] = [];

    if (hasBaseSolid) {
      const baseBox = evaluateLocalAabb(doc, aabbCache);
      if (baseBox) {
        evaluatedBoxes.push({ path: 'base', name: 'base', isFixture: false, box: baseBox });
      }
    }
    for (const item of flat) {
      const localBox = evaluateLocalAabb(item.inst.doc, aabbCache);
      if (!localBox) {
        if (item.isFixture) unevaluatedFixtures.push(item.path);
        continue;
      }
      evaluatedBoxes.push({
        path: item.path,
        name: item.name || item.id,
        isFixture: item.isFixture,
        box: transformAabb(localBox, item.worldRot, item.worldPos),
      });
    }
    if (unevaluatedFixtures.length > 0) {
      notChecked.push({
        axis: 'overlapping_fixture_geometry',
        reason: `Could not evaluate geometry bounds for fixture(s): ${unevaluatedFixtures.join(', ')}.`,
      });
    }
    for (let i = 0; i < evaluatedBoxes.length; i++) {
      for (let j = i + 1; j < evaluatedBoxes.length; j++) {
        const a = evaluatedBoxes[i];
        const b = evaluatedBoxes[j];
        if (!a.isFixture && !b.isFixture) continue;
        // Skip ancestor/descendant nesting
        if (a.path.startsWith(`${b.path}/`) || b.path.startsWith(`${a.path}/`)) continue;
        const ov = computeAabbOverlap(a.box, b.box);
        if (ov.ox > fixtureOverlapTolMm && ov.oy > fixtureOverlapTolMm && ov.oz > fixtureOverlapTolMm) {
          const minAxisMm = Math.min(ov.ox, ov.oy, ov.oz);
          const overlapVolumeMm3 = ov.ox * ov.oy * ov.oz;
          const targets = [a.path, b.path].sort();
          rawFindings.push({
            id: `overlapping_fixture:${targets.join('+')}`,
            rule: 'overlapping_fixture',
            severity: 'error',
            targets,
            evidence: {
              overlapXmm: round4(ov.ox),
              overlapYmm: round4(ov.oy),
              overlapZmm: round4(ov.oz),
              minAxisOverlapMm: round4(minAxisMm),
              aabbOverlapVolumeMm3: round4(overlapVolumeMm3),
              fixtureOverlapTolMm,
            },
            message: `Fixture "${a.isFixture ? a.path : b.path}" overlaps "${a.isFixture ? b.path : a.path}" by AABB (${round4(ov.ox)}×${round4(ov.oy)}×${round4(ov.oz)} mm, vol=${round4(overlapVolumeMm3)} mm³).`,
          });
        }
      }
    }
  }

  // 6. Ambiguous or duplicate motion / program / sequence names.
  const namedSequences: Array<{ kind: string; ref: string; name: string }> = [];
  for (let i = 0; i < (doc.robot?.motions?.length ?? 0); i++) {
    const m = doc.robot!.motions![i];
    namedSequences.push({ kind: 'motion', ref: `robot.motions[${i}]`, name: m.name ?? '' });
  }
  for (let i = 0; i < (doc.assemblySteps?.length ?? 0); i++) {
    const st = doc.assemblySteps![i];
    namedSequences.push({ kind: 'assembly_step', ref: `assemblySteps/${st.id || i}`, name: st.name ?? '' });
  }
  for (let i = 0; i < (doc.assemblyPositions?.length ?? 0); i++) {
    const pos = doc.assemblyPositions![i];
    namedSequences.push({ kind: 'assembly_position', ref: `assemblyPositions/${pos.id || i}`, name: pos.name ?? '' });
  }
  for (let i = 0; i < (doc.barocadStudies?.length ?? 0); i++) {
    const study = doc.barocadStudies![i];
    namedSequences.push({ kind: 'study', ref: `barocadStudies[${i}]`, name: study.name ?? '' });
  }

  const byKindAndNorm = new Map<string, Array<{ ref: string; name: string; kind: string }>>();
  for (const seq of namedSequences) {
    const trimmed = seq.name.trim();
    if (!trimmed) {
      rawFindings.push({
        id: `ambiguous_motion_name:${seq.ref}`,
        rule: 'ambiguous_motion_name',
        severity: 'error',
        targets: [seq.ref],
        evidence: { kind: seq.kind, name: seq.name, reason: 'blank_name' },
        message: `${seq.kind} "${seq.ref}" has an empty/blank name.`,
      });
      continue;
    }
    const key = `${seq.kind}:${trimmed.toLowerCase()}`;
    const list = byKindAndNorm.get(key) ?? [];
    list.push(seq);
    byKindAndNorm.set(key, list);

    if (GENERIC_MOTION_PATTERN.test(trimmed)) {
      rawFindings.push({
        id: `ambiguous_motion_name:${seq.ref}`,
        rule: 'ambiguous_motion_name',
        severity: 'warning',
        targets: [seq.ref],
        evidence: { kind: seq.kind, name: trimmed, reason: 'generic_name' },
        message: `${seq.kind} "${seq.ref}" uses generic/ambiguous name "${trimmed}".`,
      });
    }
  }
  for (const [, group] of byKindAndNorm) {
    if (group.length < 2) continue;
    const targets = group.map(g => g.ref).sort();
    rawFindings.push({
      id: `ambiguous_motion_name:dup:${targets.join('+')}`,
      rule: 'ambiguous_motion_name',
      severity: 'error',
      targets,
      evidence: {
        kind: group[0].kind,
        duplicateName: group[0].name.trim(),
        occurrences: group.length,
      },
      message: `Duplicate ${group[0].kind} name "${group[0].name.trim()}" appears ${group.length} times (${targets.join(', ')}).`,
    });
  }

  // Apply allowlist suppressions while keeping suppressed findings visible in the report.
  const findings: AssemblyAuditFinding[] = [];
  const suppressedFindings: AssemblyAuditFinding[] = [];
  for (const f of rawFindings) {
    const hit = matchAllowlist(f, allowlist);
    if (hit) {
      suppressedFindings.push({
        ...f,
        suppressed: true,
        suppressionReason: hit.entry.reason,
        allowlistMatch: hit.descriptor,
      });
    } else {
      findings.push({ ...f, suppressed: false });
    }
  }

  const cmpFindings = (a: AssemblyAuditFinding, b: AssemblyAuditFinding): number =>
    (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
    || a.rule.localeCompare(b.rule)
    || a.id.localeCompare(b.id);
  findings.sort(cmpFindings);
  suppressedFindings.sort(cmpFindings);

  const bySeverity = { info: 0, warning: 0, error: 0 };
  const threshold = SEVERITY_RANK[failOnSeverity];
  let blockingCount = 0;
  for (const f of findings) {
    bySeverity[f.severity]++;
    if (SEVERITY_RANK[f.severity] >= threshold) blockingCount++;
  }
  const passed = blockingCount === 0;

  return {
    schema: 'barocss-assembly-structure-audit',
    version: 1,
    readOnly: true,
    passed,
    exitCode: passed ? 0 : 1,
    failOnSeverity,
    revision: revisionOf(doc),
    digest: digestOf(doc),
    summary: {
      instanceCount: flat.length,
      mateCount: doc.mates?.length ?? 0,
      motionCount: doc.robot?.motions?.length ?? 0,
      findingCount: findings.length,
      suppressedCount: suppressedFindings.length,
      bySeverity,
      blockingCount,
    },
    findings,
    suppressedFindings,
    notChecked,
  };
}
