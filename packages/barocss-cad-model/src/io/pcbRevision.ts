/**
 * KiCad PCB Stage 3: Revision Diff, Ambiguity Safety Guard, Non-Destructive Replacement,
 * and Stale Fit Inspection Ledger (`@barocss/cad-model/io/pcbRevision`).
 *
 * Builds directly on Stage 1 (`pcbStepCheck`) and Stage 2 (`pcbEnclosureFit`):
 * - Compares revision A vs revision B sharing the same board origin, distinguishing:
 *   (a) moved mounting hole, (b) moved connector/component, (c) changed component height, vs unchanged items.
 * - Enforces an ambiguity safety guard: NEVER auto-applies when board origin, board identity,
 *   target PCB instance, or component identity is ambiguous/unclear; requires explicit resolution.
 * - Enforces stale-result safety via `PcbFitInspectionLedger`: invalidates prior Stage 2 enclosure fit
 *   results whenever the board content changes until fresh Stage 2 fit re-inspection completes.
 * - Strictly read-only toward enclosure geometry & PCB traces/circuits (never mutates enclosures or routes).
 */
import { boardOutline, sameBoardOutline, type PcbOutlineOverlay } from './pcbBoardOutline';
import type { PartInstance, StudioDoc } from '../doc/types';
import { solveDoc, type SolveProblem } from '../assembly/edit';
import { tableOf } from '../assembly/faces';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import { rotationMatrix } from '../engine/placement';
import { sha256Text } from '../util/digest';
import { canonical, revisionContent } from '../util/revision';
import {
  collectStepOccurrenceDetails,
  evaluateStepAssemblyBodies,
  hasImportedStepAssembly,
  pcbPopulationManifestProblem,
  type ExtractedCircularBore,
  type PcbStepBoundsMM,
  type PcbStepManifest,
  type StepOccurrenceDetail,
} from './pcbStepCheck';
import type { PcbEnclosureFitReport, PcbEnclosureFitSpec, PcbFitCheckStatus } from './pcbEnclosureFit';

export type PcbRevisionAmbiguityCode =
  | 'target_pcb_missing'
  | 'target_pcb_ambiguous'
  | 'target_pcb_mixed_root'
  | 'candidate_manifest_incompatible'
  | 'board_identity_missing'
  | 'board_identity_ambiguous'
  | 'board_outline_unverified'
  | 'board_origin_mismatch'
  | 'board_orientation_mismatch'
  | 'board_units_mismatch'
  | 'component_identity_duplicate'
  | 'component_identity_unresolved'
  | 'hole_identity_ambiguous';

export interface PcbRevisionAmbiguity {
  readonly code: PcbRevisionAmbiguityCode;
  readonly severity: 'blocker';
  readonly message: string;
  readonly detail?: string;
  readonly candidateIds?: readonly string[];
  readonly occurrencePaths?: readonly string[];
  readonly originDeltaMM?: readonly [number, number, number];
  readonly suggestedOffsetMM?: readonly [number, number, number];
  readonly canResolveWithTargetSelection?: boolean;
  readonly canResolveWithOriginOffset?: boolean;
  readonly canResolveWithComponentMap?: boolean;
}

export interface PcbRevisionResolution {
  /** Explicit top-level instance ID when the outer assembly holds multiple PCB sub-assemblies. */
  readonly targetInstanceId?: string;
  /** Explicit rigid translation [dx, dy, dz] mm confirmed by the user to align Rev B origin to Rev A. */
  readonly originAlignmentOffsetMM?: readonly [number, number, number];
  /** Explicit occurrence-path -> canonical refdes mapping to resolve duplicate/unnamed components. */
  readonly componentIdentityMap?: Readonly<Record<string, string>>;
}

export interface PcbRevisionBoardDiff {
  readonly boardName: string;
  readonly originAligned: boolean;
  readonly originTolMM: number;
  readonly revABoundsMM: PcbStepBoundsMM | null;
  readonly revBBoundsMM: PcbStepBoundsMM | null;
  readonly revASizeMM: readonly [number, number, number] | null;
  readonly revBSizeMM: readonly [number, number, number] | null;
  readonly originDeltaMM: readonly [number, number, number] | null;
  readonly thicknessDeltaMM: number | null;
  readonly outlineChanged: boolean;
  readonly outlineOverlay?: PcbOutlineOverlay;
}

export type PcbRevisionHoleChangeKind =
  | 'unchanged'
  | 'moved'
  | 'diameter_changed'
  | 'moved_and_diameter_changed'
  | 'added'
  | 'removed';

export interface PcbRevisionHoleDiff {
  readonly id: string;
  readonly kind: PcbRevisionHoleChangeKind;
  readonly revACenterMM?: readonly [number, number];
  readonly revBCenterMM?: readonly [number, number];
  readonly revADiameterMM?: number;
  readonly revBDiameterMM?: number;
  readonly deltaBoardMM?: readonly [number, number];
  readonly deltaWorldMM?: readonly [number, number];
  readonly offsetMM?: number;
  readonly diameterDeltaMM?: number;
  readonly revAWorldCenterMM?: readonly [number, number];
  readonly revBWorldCenterMM?: readonly [number, number];
  readonly reason: string;
}

export type PcbRevisionComponentChangeKind =
  | 'unchanged'
  | 'moved'
  | 'height_changed'
  | 'moved_and_height_changed'
  | 'footprint_changed'
  | 'added'
  | 'removed';

export interface PcbRevisionComponentDiff {
  readonly refdes: string;
  readonly role: 'connector' | 'component';
  readonly isConnector: boolean;
  readonly kind: PcbRevisionComponentChangeKind;
  readonly revAOccurrencePath?: string;
  readonly revBOccurrencePath?: string;
  readonly revABoundsMM?: PcbStepBoundsMM | null;
  readonly revBBoundsMM?: PcbStepBoundsMM | null;
  readonly revAWorldBoundsMM?: PcbStepBoundsMM | null;
  readonly revBWorldBoundsMM?: PcbStepBoundsMM | null;
  readonly revASizeMM?: readonly [number, number, number] | null;
  readonly revBSizeMM?: readonly [number, number, number] | null;
  readonly deltaBoardMM?: readonly [number, number, number];
  readonly deltaWorldMM?: readonly [number, number, number];
  readonly moveDistanceMM?: number;
  readonly heightDeltaMM?: number;
  readonly rotationChanged?: boolean;
  readonly reason: string;
}

export interface PcbRevisionDiffReport {
  readonly status: 'ready' | 'no_changes' | 'ambiguous';
  readonly blocked: boolean;
  readonly canApply: boolean;
  readonly hasChanges: boolean;
  readonly targetMode: 'root-pcb-assembly' | 'nested-pcb-instance' | 'unresolved';
  readonly targetInstanceId?: string;
  readonly targetInstancePlacement?: {
    readonly position: readonly [number, number, number];
    readonly rotation: readonly [number, number, number];
  };
  readonly candidateTargetIds: readonly string[];
  /**
   * Root-assembly mode only: top-level occurrences proven unrelated to the board (absent from the board manifest).
   * They are excluded from the preview and kept verbatim (ID, document, transform, visibility, references) on Apply.
   */
  readonly preservedOccurrenceIds?: readonly string[];
  readonly revisionFrom: string;
  readonly revisionTo: string;
  readonly candidateBoardProduct?: string;
  readonly previousManifestId?: string;
  readonly revABoardDigest: string;
  readonly revBBoardDigest: string;
  readonly ambiguities: readonly PcbRevisionAmbiguity[];
  readonly board: PcbRevisionBoardDiff | null;
  readonly holes: readonly PcbRevisionHoleDiff[];
  readonly components: readonly PcbRevisionComponentDiff[];
  readonly summary: {
    readonly holesMoved: number;
    readonly holesDiameterChanged: number;
    readonly holesAdded: number;
    readonly holesRemoved: number;
    readonly holesUnchanged: number;
    readonly connectorsMoved: number;
    readonly componentsMoved: number;
    readonly componentsHeightChanged: number;
    readonly componentsFootprintChanged: number;
    readonly componentsAdded: number;
    readonly componentsRemoved: number;
    readonly componentsUnchanged: number;
    readonly ambiguityCount: number;
  };
}

export interface ComparePcbRevisionsInput {
  readonly currentDoc: StudioDoc;
  readonly currentEvaluated?: {
    readonly rootBodies?: readonly BodyResult[];
    readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  };
  readonly candidateDoc: StudioDoc;
  readonly candidateEvaluated?: {
    readonly rootBodies?: readonly BodyResult[];
    readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  };
  readonly manifest?: PcbStepManifest | null;
  readonly candidateManifest?: PcbStepManifest | null;
  readonly fitSpec?: PcbEnclosureFitSpec | null;
  readonly currentRevision?: string;
  readonly candidateRevision?: string;
  readonly resolution?: PcbRevisionResolution;
  readonly toleranceMM?: number;
}

export interface ApplyPcbRevisionOptions extends ComparePcbRevisionsInput {
  readonly candidateSourceName?: string;
}

export interface ApplyPcbRevisionResult {
  readonly doc: StudioDoc;
  readonly targetMode: 'root-pcb-assembly' | 'nested-pcb-instance';
  readonly targetInstanceId?: string;
  readonly diff: PcbRevisionDiffReport;
  readonly previousBoardDigest: string;
  readonly nextBoardDigest: string;
  readonly brokenMateReferences: readonly string[];
  readonly solveProblems: readonly SolveProblem[];
}

export interface PcbFitInspectionLedger {
  readonly inspectedKeys: ReadonlySet<string>;
  readonly lastInspectedBoardDigest?: string;
  readonly lastInspectedFitLabel?: 'FIT PASS' | 'FIT FAIL' | 'UNTESTED · 미검사';
  readonly lastInspectedFitStatus?: PcbFitCheckStatus;
  readonly lastInspectedRevision?: string;
}

export type PcbFitValidityStatus =
  | {
      readonly valid: true;
      readonly stale: false;
      readonly boardDigest: string;
      readonly specKey: string;
    }
  | {
      readonly valid: false;
      readonly stale: true;
      readonly boardDigest: string;
      readonly specKey: string;
      readonly reason: string;
      readonly previousFitLabel?: 'FIT PASS' | 'FIT FAIL' | 'UNTESTED · 미검사';
      readonly previousRevision?: string;
    };

export interface PcbTargetResolution {
  readonly mode: 'root-pcb-assembly' | 'nested-pcb-instance' | 'ambiguous' | 'missing';
  readonly targetInstance?: PartInstance;
  readonly boardDoc: StudioDoc | null;
  readonly candidateTargetIds: readonly string[];
}

const XCAF_INTERNAL_LABEL = /^=>\[\d+(?::\d+)*\]$/;
const SYNTHETIC_FALLBACK_ID = /^(?:part|occ)_\d+$/i;

function isUnresolvedIdentity(name: string): boolean {
  const trimmed = name.trim();
  return !trimmed
    || XCAF_INTERNAL_LABEL.test(trimmed)
    || SYNTHETIC_FALLBACK_ID.test(trimmed)
    || /^unnamed/i.test(trimmed);
}

function collectBoardCandidateNames(manifest?: PcbStepManifest | null, fitSpec?: PcbEnclosureFitSpec | null): string[] {
  const raw = [
    manifest?.board.id,
    manifest?.board.name,
    manifest?.board.productId,
    fitSpec?.datum.boardTargetName,
    'RefBoard_PCB',
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of raw) {
    const t = s?.trim().toLowerCase();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

function instanceMatchesBoardName(inst: PartInstance, candidates: readonly string[]): boolean {
  const names = [inst.id, inst.name, inst.part?.id, inst.part?.source]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map(s => s.trim().toLowerCase());
  return candidates.some(c => names.includes(c));
}

function isNestedPcbContainer(inst: PartInstance, boardNames: readonly string[]): boolean {
  if (inst.doc.pcb) return true;
  const children = inst.doc.instances ?? [];
  if (!children.length) return false;
  if (children.some(c => instanceMatchesBoardName(c, boardNames))) return true;
  // A multi-child nested sub-assembly (not a single-footprint wrapper like J1 -> body) with board-like naming or sub-instances
  if (children.length >= 2 && hasImportedStepAssembly(inst.doc)) return true;
  return children.length >= 2 && (/\bpcb\b|board|kicad/i.test(inst.name) || /\bpcb\b|board|kicad/i.test(inst.id));
}

/**
 * Resolve whether `doc` holds a standalone PCB assembly at root or a PCB sub-assembly `PartInstance`
 * inside an outer enclosure assembly (refusing to guess if multiple candidate PCB instances exist).
 */
export function resolvePcbTargetInDoc(
  doc: StudioDoc,
  options: {
    readonly manifest?: PcbStepManifest | null;
    readonly fitSpec?: PcbEnclosureFitSpec | null;
    readonly targetInstanceId?: string;
  } = {},
): PcbTargetResolution {
  const boardNames = collectBoardCandidateNames(options.manifest, options.fitSpec);
  // Visibility is not an ownership signal (#1441): hidden and visible occurrences are classified alike.
  const topLevel = doc.instances ?? [];
  // A named substrate at the root takes precedence over the multi-child STEP container heuristic.
  const rootHasSubstrate = topLevel.some(i => !i.doc.instances?.length && instanceMatchesBoardName(i, boardNames));
  const nestedCandidates = rootHasSubstrate && !options.targetInstanceId
    ? []
    : topLevel.filter(i => isNestedPcbContainer(i, boardNames));

  if (nestedCandidates.length === 1) {
    const chosen = nestedCandidates[0];
    if (options.targetInstanceId && options.targetInstanceId !== chosen.id) {
      return {
        mode: 'missing',
        boardDoc: null,
        candidateTargetIds: nestedCandidates.map(c => c.id),
      };
    }
    return {
      mode: 'nested-pcb-instance',
      targetInstance: chosen,
      boardDoc: chosen.doc,
      candidateTargetIds: [chosen.id],
    };
  }

  if (nestedCandidates.length > 1) {
    if (options.targetInstanceId) {
      const explicit = nestedCandidates.find(c => c.id === options.targetInstanceId);
      if (explicit) {
        return {
          mode: 'nested-pcb-instance',
          targetInstance: explicit,
          boardDoc: explicit.doc,
          candidateTargetIds: nestedCandidates.map(c => c.id),
        };
      }
    }
    return {
      mode: 'ambiguous',
      boardDoc: null,
      candidateTargetIds: nestedCandidates.map(c => c.id),
    };
  }

  const rootHasBoard = Boolean(
    doc.pcb
    || rootHasSubstrate
    || hasImportedStepAssembly(doc),
  );
  if (rootHasBoard) {
    return {
      mode: 'root-pcb-assembly',
      boardDoc: doc,
      candidateTargetIds: [],
    };
  }

  return {
    mode: 'missing',
    boardDoc: null,
    candidateTargetIds: [],
  };
}

/** Split root occurrences before geometry inspection, which omits hidden instances. */
function classifyRootPcbOccurrences(input: ComparePcbRevisionsInput) {
  const { currentDoc, candidateDoc, manifest } = input;
  const current = currentDoc.instances ?? [];
  const incoming = candidateDoc.instances ?? [];
  const incomingById = new Map(incoming.map(i => [i.id, i]));
  const boardNames = collectBoardCandidateNames(manifest, input.fitSpec);
  const components = new Map(manifest?.components.filter(c => c.populated && !c.dnp)
    .map(c => [c.refdes.toLowerCase(), c]));
  const owned = new Set<string>();
  const preserved = new Set<string>();
  const unresolved = new Set<string>();
  const seen = new Map<string, string>();
  for (const inst of current) {
    const name = inst.name.trim().toLowerCase();
    const component = components.get(name);
    const substrate = instanceMatchesBoardName(inst, boardNames);
    const productId = substrate ? manifest?.board.productId : component?.productId;
    if (manifest && !substrate && !component && !isUnresolvedIdentity(name)) {
      preserved.add(inst.id);
      continue;
    }
    // With no Rev A manifest require the same occurrence and product on both sides.
    // A new Rev B designator alone cannot claim an existing fixture.
    const counterpart = incomingById.get(inst.id);
    const known = !manifest || substrate || component !== undefined;
    const productMatches = productId
      ? [inst, ...(inst.doc.instances ?? [])].some(i => i.part?.id === productId || i.part?.source === productId)
      : inst.part && counterpart?.name.trim().toLowerCase() === name && counterpart.part?.id === inst.part.id;
    if (!known || !productMatches) {
      unresolved.add(inst.id);
      continue;
    }
    const key = substrate ? 'board:' : 'ref:' + name;
    const previous = seen.get(key);
    if (previous !== undefined) {
      unresolved.add(previous);
      unresolved.add(inst.id);
    }
    seen.set(key, inst.id);
    owned.add(inst.id);
  }
  // Renaming an incoming occurrence or taking an existing ID could redirect references.
  for (const inst of incoming) if (preserved.has(inst.id)) unresolved.add(inst.id);
  for (const mate of currentDoc.mates ?? []) {
    if (owned.has(mate.a.part) && preserved.has(mate.b.part)) unresolved.add(mate.b.part);
    if (owned.has(mate.b.part) && preserved.has(mate.a.part)) unresolved.add(mate.a.part);
  }
  const boardParts = current.filter(inst => owned.has(inst.id));
  return {
    boardDoc: { ...currentDoc, instances: boardParts.map(inst => inst.hidden ? { ...inst, hidden: false } : inst) },
    hasHiddenBoardPart: boardParts.some(inst => inst.hidden),
    preservedIds: [...preserved],
    unresolvedIds: [...unresolved],
  };
}

/**
 * Deterministic digest of the PCB sub-assembly geometry & part revision inside `doc`
 * (independent of outer enclosure transforms so placement nudges do not falsify board identity,
 * while board revision replacements immediately change the digest).
 */
export function computePcbBoardContentKey(
  doc: StudioDoc,
  options: {
    readonly manifest?: PcbStepManifest | null;
    readonly fitSpec?: PcbEnclosureFitSpec | null;
    readonly targetInstanceId?: string;
  } = {},
): string {
  const target = resolvePcbTargetInDoc(doc, options);
  if (target.mode === 'nested-pcb-instance' && target.targetInstance) {
    return sha256Text(canonical({
      mode: 'nested',
      id: target.targetInstance.id,
      part: target.targetInstance.part ?? null,
      doc: revisionContent(target.targetInstance.doc),
    }));
  }
  if (target.mode === 'root-pcb-assembly') {
    return sha256Text(canonical({
      mode: 'root',
      doc: revisionContent(doc),
    }));
  }
  return sha256Text(canonical({
    mode: target.mode,
    candidates: target.candidateTargetIds,
    doc: revisionContent(doc),
  }));
}

export function computePcbFitBoardKey(boardDigest: string, manifest?: PcbStepManifest | null): string {
  return `${boardDigest}|${sha256Text(canonical(manifest ?? null))}`;
}

export function computePcbFitSpecKey(fitSpec: PcbEnclosureFitSpec): string {
  return sha256Text(canonical(fitSpec));
}

/** Create an empty Stage 2 fit inspection ledger. */
export function createPcbFitInspectionLedger(): PcbFitInspectionLedger {
  return { inspectedKeys: new Set<string>() };
}

/** Record a freshly completed Stage 2 fit inspection for the current board content + fit spec. */
export function recordPcbFitInspection(
  ledger: PcbFitInspectionLedger,
  doc: StudioDoc,
  fitSpec: PcbEnclosureFitSpec,
  report: PcbEnclosureFitReport,
  options: {
    readonly manifest?: PcbStepManifest | null;
    readonly targetInstanceId?: string;
    readonly revisionLabel?: string;
  } = {},
): PcbFitInspectionLedger {
  const manifest = doc.pcbFitBinding ? doc.pcbFitBinding.manifest : options.manifest;
  const boardDigest = computePcbBoardContentKey(doc, {
    manifest, fitSpec, targetInstanceId: options.targetInstanceId ?? doc.pcbFitBinding?.targetInstanceId,
  });
  const boardKey = computePcbFitBoardKey(boardDigest, manifest);
  const specKey = computePcbFitSpecKey(fitSpec);
  const nextKeys = new Set(ledger.inspectedKeys);
  nextKeys.add(`${boardKey}|${specKey}`);
  return {
    inspectedKeys: nextKeys,
    lastInspectedBoardDigest: boardDigest,
    lastInspectedFitLabel: report.fitLabel,
    lastInspectedFitStatus: report.fitStatus,
    ...(options.revisionLabel ? { lastInspectedRevision: options.revisionLabel } : {}),
  };
}

/** Check whether Stage 2 fit inspection results are valid for the current board or invalidated (stale). */
export function resolvePcbFitValidity(
  ledger: PcbFitInspectionLedger,
  doc: StudioDoc,
  fitSpec: PcbEnclosureFitSpec,
  options: {
    readonly manifest?: PcbStepManifest | null;
    readonly targetInstanceId?: string;
    readonly currentRevision?: string;
  } = {},
): PcbFitValidityStatus {
  const manifest = doc.pcbFitBinding ? doc.pcbFitBinding.manifest : options.manifest;
  const boardDigest = computePcbBoardContentKey(doc, {
    manifest, fitSpec, targetInstanceId: options.targetInstanceId ?? doc.pcbFitBinding?.targetInstanceId,
  });
  const boardKey = computePcbFitBoardKey(boardDigest, manifest);
  const specKey = computePcbFitSpecKey(fitSpec);
  if (ledger.inspectedKeys.has(`${boardKey}|${specKey}`)) {
    return { valid: true, stale: false, boardDigest, specKey };
  }
  const prevLabel = ledger.lastInspectedFitLabel;
  const prevRev = ledger.lastInspectedRevision;
  const curRev = options.currentRevision;
  const revNote = prevRev && curRev && prevRev !== curRev ? ` (Rev ${prevRev} → ${curRev})` : '';
  return {
    valid: false,
    stale: true,
    boardDigest,
    specKey,
    reason: prevLabel
      ? `Previous fit result (${prevLabel}${revNote}) is invalidated for this board revision. Re-run Stage 2 fit inspection to obtain current results.`
      : 'Stage 2 fit inspection has not been executed on this board revision yet.',
    ...(prevLabel ? { previousFitLabel: prevLabel } : {}),
    ...(prevRev ? { previousRevision: prevRev } : {}),
  };
}

function shiftBounds(b: PcbStepBoundsMM | null, offset: readonly [number, number, number]): PcbStepBoundsMM | null {
  if (!b) return null;
  return {
    min: [b.min[0] + offset[0], b.min[1] + offset[1], b.min[2] + offset[2]],
    max: [b.max[0] + offset[0], b.max[1] + offset[1], b.max[2] + offset[2]],
  };
}

function shiftBores(bores: readonly ExtractedCircularBore[], offset: readonly [number, number, number]): ExtractedCircularBore[] {
  if (offset[0] === 0 && offset[1] === 0 && offset[2] === 0) return [...bores];
  return bores.map(b => ({
    ...b,
    centerMM: [b.centerMM[0] + offset[0], b.centerMM[1] + offset[1]] as const,
  }));
}

function transformPoint3(
  p: readonly [number, number, number],
  pos: readonly [number, number, number],
  rot: readonly [number, number, number],
): [number, number, number] {
  const m = rotationMatrix(rot);
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + pos[0],
    m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + pos[1],
    m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + pos[2],
  ];
}

function transformVector3(
  v: readonly [number, number, number],
  rot: readonly [number, number, number],
): [number, number, number] {
  const m = rotationMatrix(rot);
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function worldBoundsOfBoardBounds(
  b: PcbStepBoundsMM | null,
  pos: readonly [number, number, number],
  rot: readonly [number, number, number],
): PcbStepBoundsMM | null {
  if (!b) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const x of [b.min[0], b.max[0]]) {
    for (const y of [b.min[1], b.max[1]]) {
      for (const z of [b.min[2], b.max[2]]) {
        const w = transformPoint3([x, y, z], pos, rot);
        for (let k = 0; k < 3; k++) {
          if (w[k] < min[k]) min[k] = w[k];
          if (w[k] > max[k]) max[k] = w[k];
        }
      }
    }
  }
  return { min, max };
}

function inverseTransformPoint2(
  worldXY: readonly [number, number],
  boardLocalZ: number,
  pos: readonly [number, number, number],
  rot: readonly [number, number, number],
): [number, number] {
  const m = rotationMatrix(rot);
  // Solve R * [x, y, boardLocalZ] + pos = [worldX, worldY, worldZ] using R^T on XY (valid for planar Z rotations / flips).
  const dx = worldXY[0] - pos[0];
  const dy = worldXY[1] - pos[1];
  // Estimate worldZ from R row 2 and boardLocalZ assuming planar board (m[8] != 0)
  const dz = Math.abs(m[8]) > 1e-6 ? (m[6] * (m[0] * dx + m[3] * dy) + m[7] * (m[1] * dx + m[4] * dy) + boardLocalZ / m[8]) : 0;
  return [
    m[0] * dx + m[3] * dy + m[6] * dz,
    m[1] * dx + m[4] * dy + m[7] * dz,
  ];
}

function findBoardDetails(
  details: readonly StepOccurrenceDetail[],
  boardNames: readonly string[],
): { match?: StepOccurrenceDetail; multiple: StepOccurrenceDetail[] } {
  const explicitMatches = details.filter(d => {
    const o = d.occurrence;
    const names = [o.id, o.name, o.partId, o.partSource, ...o.productIds]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map(s => s.trim().toLowerCase());
    return boardNames.some(c => names.includes(c));
  });
  if (explicitMatches.length === 1) return { match: explicitMatches[0], multiple: [] };
  if (explicitMatches.length > 1) return { multiple: explicitMatches };

  const heuristicMatches = details.filter(d => {
    const o = d.occurrence;
    const isBoardNamed = /pcb|board/i.test(o.name) || o.productIds.some(p => /pcb|board/i.test(p));
    return isBoardNamed && o.bores.length > 0;
  });
  if (heuristicMatches.length === 1) return { match: heuristicMatches[0], multiple: [] };
  if (heuristicMatches.length > 1) return { multiple: heuristicMatches };

  const boreFallback = details.filter(d => d.occurrence.bores.length >= 2);
  if (boreFallback.length === 1) return { match: boreFallback[0], multiple: [] };
  return { multiple: boreFallback.length > 1 ? boreFallback : [] };
}

function matchHolesPatternTransform(
  aBores: readonly ExtractedCircularBore[],
  bBores: readonly ExtractedCircularBore[],
  transform: (pt: readonly [number, number]) => readonly [number, number],
  tol: number,
): boolean {
  if (!aBores.length || bBores.length < aBores.length) return false;
  const used = new Set<number>();
  for (const a of aBores) {
    const target = transform(a.centerMM);
    const idx = bBores.findIndex(
      (b, i) => !used.has(i)
        && Math.hypot(b.centerMM[0] - target[0], b.centerMM[1] - target[1]) <= tol
        && Math.abs(b.diameterMM - a.diameterMM) <= tol,
    );
    if (idx < 0) return false;
    used.add(idx);
  }
  return true;
}

interface LabeledBore {
  readonly id: string;
  readonly centerMM: readonly [number, number];
  readonly diameterMM: number;
}

function labelRevAHoles(
  bores: readonly ExtractedCircularBore[],
  boardBounds: PcbStepBoundsMM | null,
  manifest: PcbStepManifest | null | undefined,
  fitSpec: PcbEnclosureFitSpec | null | undefined,
  placement: { readonly position: readonly [number, number, number]; readonly rotation: readonly [number, number, number] } | undefined,
  tol: number,
): LabeledBore[] {
  const labels = new Array<string | null>(bores.length).fill(null);
  const usedLabels = new Set<string>();

  if (manifest?.board.mountingHoles.length) {
    for (const h of manifest.board.mountingHoles) {
      let bestIdx = -1;
      let bestDist = Infinity;
      bores.forEach((b, i) => {
        if (labels[i] !== null) return;
        const d = Math.hypot(b.centerMM[0] - h.centerMM[0], b.centerMM[1] - h.centerMM[1]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      });
      if (bestIdx >= 0 && bestDist <= Math.max(tol, h.toleranceMM ?? tol)) {
        labels[bestIdx] = h.id;
        usedLabels.add(h.id);
      }
    }
  } else if (fitSpec?.mountingHoles.length) {
    const pos = placement?.position ?? [0, 0, 0];
    const rot = placement?.rotation ?? [0, 0, 0];
    const zLocal = boardBounds?.min[2] ?? 0;
    for (const h of fitSpec.mountingHoles) {
      const expectedLocal = placement
        ? inverseTransformPoint2(h.enclosureDatumCenterMM, zLocal, pos, rot)
        : h.enclosureDatumCenterMM;
      let bestIdx = -1;
      let bestDist = Infinity;
      bores.forEach((b, i) => {
        if (labels[i] !== null) return;
        const d = Math.hypot(b.centerMM[0] - expectedLocal[0], b.centerMM[1] - expectedLocal[1]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      });
      if (bestIdx >= 0 && bestDist <= Math.max(0.25, h.toleranceMM ?? tol)) {
        labels[bestIdx] = h.id;
        usedLabels.add(h.id);
      }
    }
  }

  let seq = 1;
  return bores.map((b, i) => {
    let id = labels[i];
    if (!id) {
      while (usedLabels.has(`MH${seq}`)) seq++;
      id = `MH${seq++}`;
      usedLabels.add(id);
    }
    return {
      id,
      centerMM: b.centerMM,
      diameterMM: b.diameterMM,
    };
  });
}

function optimalHoleAssignment(
  remA: readonly LabeledBore[],
  remB: readonly ExtractedCircularBore[],
): { pairs: readonly [number, number][]; ambiguous: boolean } {
  const n = Math.min(remA.length, remB.length);
  if (n === 0) return { pairs: [], ambiguous: false };
  if (remA.length === 1 && remB.length === 1) {
    return { pairs: [[0, 0]], ambiguous: false };
  }
  if (remA.length <= 7 && remB.length <= 7) {
    // Exact backtracking over permutations of B assigned to A.
    const usedB = new Array<boolean>(remB.length).fill(false);
    const current: [number, number][] = [];
    let bestCost = Infinity;
    let secondBestCost = Infinity;
    let bestPairs: [number, number][] = [];

    const search = (ai: number, cost: number) => {
      if (cost >= secondBestCost) return;
      if (ai === remA.length) {
        if (cost < bestCost) {
          secondBestCost = bestCost;
          bestCost = cost;
          bestPairs = current.map(p => [p[0], p[1]]);
        } else if (cost < secondBestCost) {
          secondBestCost = cost;
        }
        return;
      }
      if (current.length === n) {
        search(remA.length, cost);
        return;
      }
      for (let bi = 0; bi < remB.length; bi++) {
        if (usedB[bi]) continue;
        usedB[bi] = true;
        current.push([ai, bi]);
        const d = Math.hypot(remB[bi].centerMM[0] - remA[ai].centerMM[0], remB[bi].centerMM[1] - remA[ai].centerMM[1]);
        search(ai + 1, cost + d);
        current.pop();
        usedB[bi] = false;
      }
      if (remA.length > n && (remA.length - ai) > (n - current.length)) {
        search(ai + 1, cost);
      }
    };
    search(0, 0);
    const ambiguous = Number.isFinite(secondBestCost) && Math.abs(secondBestCost - bestCost) < 0.5;
    return { pairs: bestPairs, ambiguous };
  }

  // Greedy fallback for large hole counts
  const usedB = new Set<number>();
  const pairs: [number, number][] = [];
  for (let ai = 0; ai < remA.length; ai++) {
    let bestBi = -1;
    let bestD = Infinity;
    let secondD = Infinity;
    for (let bi = 0; bi < remB.length; bi++) {
      if (usedB.has(bi)) continue;
      const d = Math.hypot(remB[bi].centerMM[0] - remA[ai].centerMM[0], remB[bi].centerMM[1] - remA[ai].centerMM[1]);
      if (d < bestD) {
        secondD = bestD;
        bestD = d;
        bestBi = bi;
      } else if (d < secondD) {
        secondD = d;
      }
    }
    if (bestBi >= 0) {
      usedB.add(bestBi);
      pairs.push([ai, bestBi]);
      if (Math.abs(secondD - bestD) < 0.2) {
        return { pairs, ambiguous: true };
      }
    }
  }
  return { pairs, ambiguous: false };
}

function inspectComponentIdentities(
  details: readonly StepOccurrenceDetail[],
  boardPath: string | undefined,
  sideLabel: 'Rev A' | 'Rev B',
  identityMap: Readonly<Record<string, string>> | undefined,
): {
  entries: Map<string, { refdes: string; detail: StepOccurrenceDetail }>;
  ambiguities: PcbRevisionAmbiguity[];
} {
  const ambiguities: PcbRevisionAmbiguity[] = [];
  const entries = new Map<string, { refdes: string; detail: StepOccurrenceDetail }>();
  const byCanonical = new Map<string, { refdes: string; detail: StepOccurrenceDetail }[]>();

  for (const d of details) {
    if (d.occurrence.path === boardPath) continue;
    const mapped = identityMap?.[d.occurrence.path]?.trim();
    const raw = mapped || d.occurrence.name.trim() || d.occurrence.id.trim();
    if (!mapped && isUnresolvedIdentity(raw)) {
      ambiguities.push({
        code: 'component_identity_unresolved',
        severity: 'blocker',
        message: `${sideLabel} has unresolved component identity "${raw || '(unnamed)'}" at ${d.occurrence.path}.`,
        detail: 'Assign an explicit reference designator or re-export STEP with unique component names.',
        occurrencePaths: [d.occurrence.path],
        canResolveWithComponentMap: true,
      });
      continue;
    }
    const key = raw.toLowerCase();
    const list = byCanonical.get(key) ?? [];
    list.push({ refdes: raw, detail: d });
    byCanonical.set(key, list);
  }

  for (const [, list] of byCanonical) {
    if (list.length > 1) {
      ambiguities.push({
        code: 'component_identity_duplicate',
        severity: 'blocker',
        message: `${sideLabel} has duplicate component identity "${list[0].refdes}" (${list.length} occurrences: ${list.map(x => x.detail.occurrence.path).join(', ')}).`,
        detail: 'Component correspondence is ambiguous; assign distinct reference designators before replacing.',
        occurrencePaths: list.map(x => x.detail.occurrence.path),
        canResolveWithComponentMap: true,
      });
    } else {
      const item = list[0];
      entries.set(item.refdes.toLowerCase(), item);
    }
  }

  return { entries, ambiguities };
}

function isConnectorComponent(
  refdes: string,
  detailA: StepOccurrenceDetail | undefined,
  detailB: StepOccurrenceDetail | undefined,
  manifest: PcbStepManifest | null | undefined,
  fitSpec: PcbEnclosureFitSpec | null | undefined,
): boolean {
  const lower = refdes.toLowerCase();
  if (fitSpec?.connectorPorts.some(p => p.connectorRefdes.trim().toLowerCase() === lower)) return true;
  const mComp = manifest?.components.find(c => c.refdes.trim().toLowerCase() === lower);
  if (mComp?.role && /conn|usb|port|jack|header|plug|receptacle/i.test(mComp.role)) return true;
  if (/^J\d+$/i.test(refdes.trim())) return true;
  const meta = [
    detailA?.occurrence.partSource,
    detailB?.occurrence.partSource,
    ...(detailA?.occurrence.productIds ?? []),
    ...(detailB?.occurrence.productIds ?? []),
  ].filter(Boolean).join(' ');
  return /usb|conn|receptacle|header|jack|plug/i.test(meta);
}

function normalizeDeg(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
}

function rotationChanged(
  rotA: readonly [number, number, number] | undefined,
  rotB: readonly [number, number, number] | undefined,
  tolDeg = 0.1,
): boolean {
  if (!rotA || !rotB) return false;
  for (let k = 0; k < 3; k++) {
    const diff = Math.abs(normalizeDeg(rotB[k] - rotA[k]));
    if (diff > tolDeg) return true;
  }
  return false;
}

function findInstanceForOccurrence(doc: StudioDoc, path: string): PartInstance | undefined {
  const topId = path.split('/')[0];
  return (doc.instances ?? []).find(i => i.id === topId);
}

function inferBoardRevisionLabel(
  boardDoc: StudioDoc | null,
  targetInst: PartInstance | undefined,
  explicit: string | undefined,
  manifest: PcbStepManifest | null | undefined,
  fallback: string,
): string {
  if (explicit?.trim()) return explicit.trim();
  if (targetInst?.part?.rev?.trim()) return targetInst.part.rev.trim();
  if (boardDoc?.pcb?.titleBlock.revision?.trim()) return boardDoc.pcb.titleBlock.revision.trim();
  const firstRev = (boardDoc?.instances ?? []).find(i => i.part?.rev?.trim())?.part?.rev?.trim();
  if (firstRev) return firstRev;
  if (manifest?.specimen.id) return manifest.specimen.id;
  return fallback;
}

function shiftBoardDocInstances(doc: StudioDoc, offset: readonly [number, number, number]): StudioDoc {
  if (offset[0] === 0 && offset[1] === 0 && offset[2] === 0) return doc;
  if (doc.instances?.length) {
    return {
      ...doc,
      instances: doc.instances.map(inst => ({
        ...inst,
        position: [
          inst.position[0] + offset[0],
          inst.position[1] + offset[1],
          inst.position[2] + offset[2],
        ] as [number, number, number],
      })),
    };
  }
  return doc;
}

function applyIdentityMapToDoc(doc: StudioDoc, map: Readonly<Record<string, string>> | undefined): StudioDoc {
  if (!map || !Object.keys(map).length || !doc.instances?.length) return doc;
  return {
    ...doc,
    instances: doc.instances.map(inst => {
      const mapped = map[inst.id]?.trim();
      if (!mapped) return inst;
      return { ...inst, name: mapped };
    }),
  };
}

/**
 * Compare revision A (`currentDoc`'s active PCB) against revision B (`candidateDoc`),
 * detecting moved mounting holes, moved connectors/components, changed component heights,
 * unchanged items, and enforcing origin/identity ambiguity safety guards.
 */
export function comparePcbRevisions(input: ComparePcbRevisionsInput): PcbRevisionDiffReport {
  if (input.currentDoc.pcbFitBinding) {
    input = { ...input, manifest: input.currentDoc.pcbFitBinding.manifest };
  }
  const tol = input.toleranceMM ?? input.manifest?.board.toleranceMM ?? input.fitSpec?.datum.toleranceMM ?? 0.02;
  const originTol = Math.max(tol, input.fitSpec?.datum.toleranceMM ?? 0.05);
  const res = input.resolution;
  const originOffset: readonly [number, number, number] = res?.originAlignmentOffsetMM ?? [0, 0, 0];

  const target = resolvePcbTargetInDoc(input.currentDoc, {
    manifest: input.manifest,
    fitSpec: input.fitSpec,
    targetInstanceId: res?.targetInstanceId,
  });

  const revABoardDigest = computePcbBoardContentKey(input.currentDoc, {
    manifest: input.manifest,
    fitSpec: input.fitSpec,
    targetInstanceId: res?.targetInstanceId,
  });
  const revBBoardDigest = sha256Text(canonical({
    doc: revisionContent(input.candidateDoc),
    originOffset,
    componentIdentityMap: res?.componentIdentityMap ?? null,
  }));

  const rootOwnership = target.mode === 'root-pcb-assembly' ? classifyRootPcbOccurrences(input) : null;
  const boardDocA = rootOwnership?.boardDoc ?? target.boardDoc;
  const revFrom = inferBoardRevisionLabel(boardDocA, target.targetInstance, input.currentRevision ?? input.currentDoc.pcbFitBinding?.revision, input.manifest, 'A');
  const revTo = inferBoardRevisionLabel(input.candidateDoc, undefined, input.candidateRevision, input.candidateManifest, 'B');

  const emptySummary = {
    holesMoved: 0,
    holesDiameterChanged: 0,
    holesAdded: 0,
    holesRemoved: 0,
    holesUnchanged: 0,
    connectorsMoved: 0,
    componentsMoved: 0,
    componentsHeightChanged: 0,
    componentsFootprintChanged: 0,
    componentsAdded: 0,
    componentsRemoved: 0,
    componentsUnchanged: 0,
  };

  if (target.mode === 'missing' || target.mode === 'ambiguous' || !boardDocA || rootOwnership?.unresolvedIds.length) {
    const amb: PcbRevisionAmbiguity = rootOwnership?.unresolvedIds.length
      ? {
          code: 'target_pcb_mixed_root',
          severity: 'blocker',
          message: `Cannot safely replace these root occurrences: ${rootOwnership.unresolvedIds.join(', ')}. Isolate the PCB in its own sub-assembly before replacing it.`,
          candidateIds: rootOwnership.unresolvedIds,
        }
      : target.mode === 'ambiguous'
      ? {
          code: 'target_pcb_ambiguous',
          severity: 'blocker',
          message: `Multiple PCB sub-assemblies found (${target.candidateTargetIds.join(', ')}). Select the target board instance explicitly before comparing or replacing.`,
          candidateIds: target.candidateTargetIds,
          canResolveWithTargetSelection: true,
        }
      : {
          code: 'target_pcb_missing',
          severity: 'blocker',
          message: 'No imported PCB assembly found in the current document.',
        };
    return {
      status: 'ambiguous',
      blocked: true,
      canApply: false,
      hasChanges: false,
      targetMode: 'unresolved',
      candidateTargetIds: target.candidateTargetIds,
      revisionFrom: revFrom,
      revisionTo: revTo,
      revABoardDigest,
      revBBoardDigest,
      ambiguities: [amb],
      board: null,
      holes: [],
      components: [],
      summary: { ...emptySummary, ambiguityCount: 1 },
    };
  }

  const ambiguities: PcbRevisionAmbiguity[] = [];
  if (boardDocA.units !== 'mm' || input.candidateDoc.units !== 'mm') {
    ambiguities.push({
      code: 'board_units_mismatch',
      severity: 'blocker',
      message: `Units must be "mm" on both revisions (Rev A: ${boardDocA.units}, Rev B: ${input.candidateDoc.units}).`,
    });
  }

  // Evaluate both boards in board-local coordinates so origin & height comparisons are exact.
  const evalA = target.mode === 'root-pcb-assembly' && input.currentEvaluated && !rootOwnership?.hasHiddenBoardPart
    ? { rootBodies: input.currentEvaluated.rootBodies ?? [], instanceBodies: input.currentEvaluated.instanceBodies ?? new Map() }
    : evaluateStepAssemblyBodies(boardDocA);
  const evalB = input.candidateEvaluated
    ? { rootBodies: input.candidateEvaluated.rootBodies ?? [], instanceBodies: input.candidateEvaluated.instanceBodies ?? new Map() }
    : evaluateStepAssemblyBodies(input.candidateDoc);

  // Filtering fixtures must not make unrelated root geometry appear to be a standalone board.
  const rootBodiesA = rootOwnership?.preservedIds.length ? [] : evalA.rootBodies;
  const detailsA = collectStepOccurrenceDetails(boardDocA, rootBodiesA, evalA.instanceBodies);
  const detailsB = collectStepOccurrenceDetails(input.candidateDoc, evalB.rootBodies, evalB.instanceBodies);
  const boardNames = collectBoardCandidateNames(input.manifest, input.fitSpec);
  const candBoardNames = input.candidateManifest
    ? collectBoardCandidateNames(input.candidateManifest, input.fitSpec)
    : boardNames;

  const foundBoardA = findBoardDetails(detailsA, boardNames);
  const foundBoardB = findBoardDetails(detailsB, candBoardNames);

  if (foundBoardA.multiple.length > 1) {
    ambiguities.push({
      code: 'board_identity_ambiguous',
      severity: 'blocker',
      message: `Current revision has multiple candidate board occurrences (${foundBoardA.multiple.map(d => d.occurrence.name).join(', ')}).`,
      occurrencePaths: foundBoardA.multiple.map(d => d.occurrence.path),
    });
  } else if (!foundBoardA.match) {
    ambiguities.push({
      code: 'board_identity_missing',
      severity: 'blocker',
      message: 'Could not uniquely identify the PCB substrate body in the current revision.',
    });
  }

  if (foundBoardB.multiple.length > 1) {
    ambiguities.push({
      code: 'board_identity_ambiguous',
      severity: 'blocker',
      message: `Revision B has multiple candidate board occurrences (${foundBoardB.multiple.map(d => d.occurrence.name).join(', ')}).`,
      occurrencePaths: foundBoardB.multiple.map(d => d.occurrence.path),
    });
  } else if (!foundBoardB.match) {
    ambiguities.push({
      code: 'board_identity_missing',
      severity: 'blocker',
      message: 'Could not identify a PCB substrate body in Revision B (single-solid STEP without assembly/board identity is refused).',
    });
  }

  const boardA = foundBoardA.match;
  const boardB = foundBoardB.match;

  const candidateBoardProduct = boardB?.occurrence.partId ?? boardB?.occurrence.name;
  const previousManifestId = revFrom !== revTo
    ? input.manifest?.specimen.id ?? input.currentDoc.pcbFitBinding?.previousManifestId
    : input.currentDoc.pcbFitBinding?.previousManifestId;
  if (input.candidateManifest && candidateBoardProduct) {
    const message = pcbPopulationManifestProblem(input.candidateManifest, revTo, candidateBoardProduct, previousManifestId);
    if (message) ambiguities.push({ code: 'candidate_manifest_incompatible', severity: 'blocker', message });
  }

  // Component identity ambiguity checks
  const compIdentA = inspectComponentIdentities(detailsA, boardA?.occurrence.path, 'Rev A', undefined);
  const compIdentB = inspectComponentIdentities(detailsB, boardB?.occurrence.path, 'Rev B', res?.componentIdentityMap);
  ambiguities.push(...compIdentA.ambiguities, ...compIdentB.ambiguities);

  let boardDiff: PcbRevisionBoardDiff | null = null;
  const holeDiffs: PcbRevisionHoleDiff[] = [];

  if (boardA && boardB) {
    const bA = boardA.occurrence.worldBoundsMM;
    const bBRaw = boardB.occurrence.worldBoundsMM;
    const bB = shiftBounds(bBRaw, originOffset);
    const sA = boardA.occurrence.sizeMM;
    const sB = boardB.occurrence.sizeMM;

    const rawDelta: [number, number, number] | null = bA && bBRaw
      ? [bBRaw.min[0] - bA.min[0], bBRaw.min[1] - bA.min[1], bBRaw.min[2] - bA.min[2]]
      : null;
    const effDelta: [number, number, number] | null = bA && bB
      ? [bB.min[0] - bA.min[0], bB.min[1] - bA.min[1], bB.min[2] - bA.min[2]]
      : null;

    const boresA = boardA.occurrence.bores;
    const boresBRaw = boardB.occurrence.bores;
    const boresB = shiftBores(boresBRaw, originOffset);

    // Check orientation swaps / flips before evaluating origin shift
    let orientationFlipped = false;
    if (sA && sB && Math.abs(sA[0] - sA[1]) > 1.0 && Math.abs(sB[0] - sA[1]) <= originTol && Math.abs(sB[1] - sA[0]) <= originTol) {
      orientationFlipped = true;
      ambiguities.push({
        code: 'board_orientation_mismatch',
        severity: 'blocker',
        message: `Board XY dimensions swapped (${sA[0].toFixed(1)}×${sA[1].toFixed(1)} mm → ${sB[0].toFixed(1)}×${sB[1].toFixed(1)} mm): 90° rotation detected. Re-export Revision B with matching orientation.`,
      });
    } else if (bA && bB && bB.max[2] <= bA.min[2] + originTol) {
      orientationFlipped = true;
      ambiguities.push({
        code: 'board_orientation_mismatch',
        severity: 'blocker',
        message: 'Revision B board Z-polarity is inverted below the seating plane. Re-export with matching board orientation.',
      });
    } else if (bA && bB && boresA.length >= 3 && boresB.length >= boresA.length) {
      const directMatches = boresA.filter(a =>
        boresB.some(b => Math.hypot(b.centerMM[0] - a.centerMM[0], b.centerMM[1] - a.centerMM[1]) <= originTol && Math.abs(b.diameterMM - a.diameterMM) <= originTol),
      ).length;
      if (directMatches < Math.min(2, boresA.length)) {
        const sumX = bA.min[0] + bA.max[0];
        const sumY = bA.min[1] + bA.max[1];
        const xFlip = matchHolesPatternTransform(boresA, boresB, ([x, y]) => [sumX - x, y], originTol);
        const yFlip = matchHolesPatternTransform(boresA, boresB, ([x, y]) => [x, sumY - y], originTol);
        const r180 = matchHolesPatternTransform(boresA, boresB, ([x, y]) => [sumX - x, sumY - y], originTol);
        if (xFlip || yFlip || r180) {
          orientationFlipped = true;
          const kind = r180 ? '180° XY rotation' : xFlip ? 'X-axis inversion' : 'Y-axis inversion';
          ambiguities.push({
            code: 'board_orientation_mismatch',
            severity: 'blocker',
            message: `Board orientation mismatch (${kind} detected from asymmetric mounting holes). Ambiguous placement refused.`,
          });
        }
      }
    }

    const originAligned = Boolean(
      effDelta
      && Math.abs(effDelta[0]) <= originTol
      && Math.abs(effDelta[1]) <= originTol
      && Math.abs(effDelta[2]) <= originTol,
    );

    if (!orientationFlipped && effDelta && !originAligned) {
      const sameBoardExtent = Boolean(
        sA && sB
        && Math.abs(sB[0] - sA[0]) <= originTol
        && Math.abs(sB[1] - sA[1]) <= originTol
        && Math.abs(sB[2] - sA[2]) <= originTol,
      );
      ambiguities.push({
        code: 'board_origin_mismatch',
        severity: 'blocker',
        message: `Board origin mismatch: Rev A min [${bA!.min.map(v => v.toFixed(2)).join(', ')}] mm vs Rev B min [${bB!.min.map(v => v.toFixed(2)).join(', ')}] mm (Δ [${effDelta.map(v => v.toFixed(2)).join(', ')}] mm). Ambiguous placement will not be auto-applied.`,
        detail: sameBoardExtent
          ? `Revision B appears rigidly shifted (suggested corrective offset: [${(-rawDelta![0]).toFixed(2)}, ${(-rawDelta![1]).toFixed(2)}, ${(-rawDelta![2]).toFixed(2)}] mm). Confirm explicit offset or re-export with matching origin.`
          : 'Re-export Revision B using the same STEP export origin as Revision A.',
        originDeltaMM: rawDelta ?? effDelta,
        ...(sameBoardExtent && rawDelta
          ? { suggestedOffsetMM: [-rawDelta[0], -rawDelta[1], -rawDelta[2]] as const, canResolveWithOriginOffset: true }
          : { canResolveWithOriginOffset: false }),
      });
    }

    const thicknessDeltaMM = sA && sB ? sB[2] - sA[2] : null;
    const outlineA = boardOutline(boardA.bodies, [0, 0, 0]);
    const outlineB = boardOutline(boardB.bodies, originOffset);
    const extentChanged = Boolean(sA && sB && sA.some((v, axis) => Math.abs(sB[axis] - v) > tol));
    const perimeterChanged = Boolean(outlineA && outlineB && !sameBoardOutline(outlineA, outlineB, tol));
    const { volumeMM3: volumeA } = boardA.occurrence;
    const { volumeMM3: volumeB } = boardB.occurrence;
    const volumeChanged = volumeA !== null && volumeB !== null && boresA.length === boresB.length && Math.abs(volumeB - volumeA) > 0.25;
    const outlineChanged = extentChanged || perimeterChanged || volumeChanged;
    if (!extentChanged && (!outlineA || !outlineB)) {
      ambiguities.push({
        code: 'board_outline_unverified',
        severity: 'blocker',
        message: 'Could not establish outline equivalence. Comparison requires a flat board with a straight-sided exterior.',
      });
    }

    boardDiff = {
      boardName: boardA.occurrence.name,
      originAligned,
      originTolMM: originTol,
      revABoundsMM: bA,
      revBBoundsMM: bB,
      revASizeMM: sA,
      revBSizeMM: sB,
      originDeltaMM: effDelta,
      thicknessDeltaMM,
      outlineChanged,
      ...(perimeterChanged && outlineA && outlineB ? { outlineOverlay: { revA: outlineA, revB: outlineB } } : {}),
    };

    // Mounting hole comparison
    const labeledA = labelRevAHoles(
      boresA,
      bA,
      input.manifest,
      input.fitSpec,
      target.targetInstance ? { position: target.targetInstance.position, rotation: target.targetInstance.rotation } : undefined,
      tol,
    );
    const usedA = new Set<number>();
    const usedB = new Set<number>();
    const zLocal = bA?.min[2] ?? 0;
    const toWorld2 = (pt: readonly [number, number]): [number, number] | undefined => {
      if (!target.targetInstance) return undefined;
      const w = transformPoint3([pt[0], pt[1], zLocal], target.targetInstance.position, target.targetInstance.rotation);
      return [w[0], w[1]];
    };
    const toWorldDelta2 = (d: readonly [number, number]): [number, number] | undefined => {
      if (!target.targetInstance) return undefined;
      const w = transformVector3([d[0], d[1], 0], target.targetInstance.rotation);
      return [w[0], w[1]];
    };

    // Pass 1: exact unchanged holes
    labeledA.forEach((ha, ai) => {
      const bi = boresB.findIndex((hb, idx) =>
        !usedB.has(idx)
        && Math.hypot(hb.centerMM[0] - ha.centerMM[0], hb.centerMM[1] - ha.centerMM[1]) <= tol
        && Math.abs(hb.diameterMM - ha.diameterMM) <= tol,
      );
      if (bi >= 0) {
        usedA.add(ai);
        usedB.add(bi);
        const hb = boresB[bi];
        holeDiffs.push({
          id: ha.id,
          kind: 'unchanged',
          revACenterMM: ha.centerMM,
          revBCenterMM: hb.centerMM,
          revADiameterMM: ha.diameterMM,
          revBDiameterMM: hb.diameterMM,
          deltaBoardMM: [0, 0],
          offsetMM: 0,
          diameterDeltaMM: 0,
          ...(toWorld2(ha.centerMM) ? { revAWorldCenterMM: toWorld2(ha.centerMM), revBWorldCenterMM: toWorld2(hb.centerMM) } : {}),
          reason: `Unchanged at (${ha.centerMM[0].toFixed(2)}, ${ha.centerMM[1].toFixed(2)}) mm, Ø${ha.diameterMM.toFixed(2)} mm`,
        });
      }
    });

    // Pass 2: diameter changed at same center
    labeledA.forEach((ha, ai) => {
      if (usedA.has(ai)) return;
      const bi = boresB.findIndex((hb, idx) =>
        !usedB.has(idx)
        && Math.hypot(hb.centerMM[0] - ha.centerMM[0], hb.centerMM[1] - ha.centerMM[1]) <= tol,
      );
      if (bi >= 0) {
        usedA.add(ai);
        usedB.add(bi);
        const hb = boresB[bi];
        const dd = hb.diameterMM - ha.diameterMM;
        holeDiffs.push({
          id: ha.id,
          kind: 'diameter_changed',
          revACenterMM: ha.centerMM,
          revBCenterMM: hb.centerMM,
          revADiameterMM: ha.diameterMM,
          revBDiameterMM: hb.diameterMM,
          deltaBoardMM: [0, 0],
          offsetMM: 0,
          diameterDeltaMM: dd,
          ...(toWorld2(ha.centerMM) ? { revAWorldCenterMM: toWorld2(ha.centerMM), revBWorldCenterMM: toWorld2(hb.centerMM) } : {}),
          reason: `Diameter changed Ø${ha.diameterMM.toFixed(2)} → Ø${hb.diameterMM.toFixed(2)} mm`,
        });
      }
    });

    // Pass 3: moved holes among remaining unmatched bores
    const remAIdx = labeledA.map((_, i) => i).filter(i => !usedA.has(i));
    const remBIdx = boresB.map((_, i) => i).filter(i => !usedB.has(i));
    if (remAIdx.length > 0 && remBIdx.length > 0) {
      const remA = remAIdx.map(i => labeledA[i]);
      const remB = remBIdx.map(i => boresB[i]);
      const assignment = optimalHoleAssignment(remA, remB);
      if (assignment.ambiguous && !orientationFlipped) {
        ambiguities.push({
          code: 'hole_identity_ambiguous',
          severity: 'blocker',
          message: `Multiple mounting holes moved simultaneously (${remA.map(h => h.id).join(', ')}) with near-tied correspondence.`,
        });
      }
      for (const [ra, rb] of assignment.pairs) {
        const ai = remAIdx[ra];
        const bi = remBIdx[rb];
        usedA.add(ai);
        usedB.add(bi);
        const ha = labeledA[ai];
        const hb = boresB[bi];
        const dx = hb.centerMM[0] - ha.centerMM[0];
        const dy = hb.centerMM[1] - ha.centerMM[1];
        const offsetMM = Math.hypot(dx, dy);
        const dd = hb.diameterMM - ha.diameterMM;
        const diamChanged = Math.abs(dd) > tol;
        const wDelta = toWorldDelta2([dx, dy]);
        holeDiffs.push({
          id: ha.id,
          kind: diamChanged ? 'moved_and_diameter_changed' : 'moved',
          revACenterMM: ha.centerMM,
          revBCenterMM: hb.centerMM,
          revADiameterMM: ha.diameterMM,
          revBDiameterMM: hb.diameterMM,
          deltaBoardMM: [dx, dy],
          ...(wDelta ? { deltaWorldMM: wDelta } : {}),
          offsetMM,
          diameterDeltaMM: dd,
          ...(toWorld2(ha.centerMM) ? { revAWorldCenterMM: toWorld2(ha.centerMM) } : {}),
          ...(toWorld2(hb.centerMM) ? { revBWorldCenterMM: toWorld2(hb.centerMM) } : {}),
          reason: `Hole ${ha.id} moved (${ha.centerMM[0].toFixed(2)}, ${ha.centerMM[1].toFixed(2)}) → (${hb.centerMM[0].toFixed(2)}, ${hb.centerMM[1].toFixed(2)}) mm (Δ ${offsetMM.toFixed(2)} mm${diamChanged ? `, Ø${ha.diameterMM.toFixed(2)} → Ø${hb.diameterMM.toFixed(2)} mm` : ''})`,
        });
      }
    }

    labeledA.forEach((ha, ai) => {
      if (usedA.has(ai)) return;
      holeDiffs.push({
        id: ha.id,
        kind: 'removed',
        revACenterMM: ha.centerMM,
        revADiameterMM: ha.diameterMM,
        ...(toWorld2(ha.centerMM) ? { revAWorldCenterMM: toWorld2(ha.centerMM) } : {}),
        reason: `Removed mounting hole at (${ha.centerMM[0].toFixed(2)}, ${ha.centerMM[1].toFixed(2)}) mm`,
      });
    });

    let addedSeq = 1;
    boresB.forEach((hb, bi) => {
      if (usedB.has(bi)) return;
      const newId = `MH_NEW_${addedSeq++}`;
      holeDiffs.push({
        id: newId,
        kind: 'added',
        revBCenterMM: hb.centerMM,
        revBDiameterMM: hb.diameterMM,
        ...(toWorld2(hb.centerMM) ? { revBWorldCenterMM: toWorld2(hb.centerMM) } : {}),
        reason: `Added mounting hole Ø${hb.diameterMM.toFixed(2)} mm at (${hb.centerMM[0].toFixed(2)}, ${hb.centerMM[1].toFixed(2)}) mm`,
      });
    });

    holeDiffs.sort((a, b) => a.id.localeCompare(b.id));
  }

  // Component comparison
  const allCompKeys = [...new Set([...compIdentA.entries.keys(), ...compIdentB.entries.keys()])].sort();
  const componentDiffs: PcbRevisionComponentDiff[] = [];
  const boardMinZ = boardA?.occurrence.worldBoundsMM?.min[2] ?? 0;
  const boardMaxZ = boardA?.occurrence.worldBoundsMM?.max[2] ?? 1.6;
  const targetPos = target.targetInstance?.position;
  const targetRot = target.targetInstance?.rotation;

  for (const key of allCompKeys) {
    const aEntry = compIdentA.entries.get(key);
    const bEntry = compIdentB.entries.get(key);
    const refdes = aEntry?.refdes ?? bEntry!.refdes;
    const isConn = isConnectorComponent(refdes, aEntry?.detail, bEntry?.detail, input.manifest, input.fitSpec);
    const role = isConn ? 'connector' : 'component';

    if (!aEntry && bEntry) {
      const bB = shiftBounds(bEntry.detail.occurrence.worldBoundsMM, originOffset);
      const bW = targetPos && targetRot ? worldBoundsOfBoardBounds(bB, targetPos, targetRot) : bB;
      componentDiffs.push({
        refdes,
        role,
        isConnector: isConn,
        kind: 'added',
        revBOccurrencePath: bEntry.detail.occurrence.path,
        revBBoundsMM: bB,
        revBWorldBoundsMM: bW,
        revBSizeMM: bEntry.detail.occurrence.sizeMM,
        reason: `Added ${role} ${refdes}`,
      });
      continue;
    }
    if (aEntry && !bEntry) {
      const bA = aEntry.detail.occurrence.worldBoundsMM;
      const aW = targetPos && targetRot ? worldBoundsOfBoardBounds(bA, targetPos, targetRot) : bA;
      componentDiffs.push({
        refdes,
        role,
        isConnector: isConn,
        kind: 'removed',
        revAOccurrencePath: aEntry.detail.occurrence.path,
        revABoundsMM: bA,
        revAWorldBoundsMM: aW,
        revASizeMM: aEntry.detail.occurrence.sizeMM,
        reason: `Removed ${role} ${refdes}`,
      });
      continue;
    }

    const occA = aEntry!.detail.occurrence;
    const occB = bEntry!.detail.occurrence;
    const bA = occA.worldBoundsMM;
    const bB = shiftBounds(occB.worldBoundsMM, originOffset);
    const aW = targetPos && targetRot ? worldBoundsOfBoardBounds(bA, targetPos, targetRot) : bA;
    const bW = targetPos && targetRot ? worldBoundsOfBoardBounds(bB, targetPos, targetRot) : bB;
    const sA = occA.sizeMM;
    const sB = occB.sizeMM;
    const instA = findInstanceForOccurrence(boardDocA, occA.path);
    const instB = findInstanceForOccurrence(input.candidateDoc, occB.path);

    let dx = 0, dy = 0, dzBase = 0;
    if (bA && bB) {
      const cAx = (bA.min[0] + bA.max[0]) / 2;
      const cAy = (bA.min[1] + bA.max[1]) / 2;
      const cBx = (bB.min[0] + bB.max[0]) / 2;
      const cBy = (bB.min[1] + bB.max[1]) / 2;
      dx = cBx - cAx;
      dy = cBy - cAy;
      const isTopMounted = bA.max[2] > boardMaxZ - 0.1 || bA.min[2] >= boardMinZ - 0.1;
      dzBase = isTopMounted ? (bB.min[2] - bA.min[2]) : (bB.max[2] - bA.max[2]);
    }
    const rotChanged = rotationChanged(instA?.rotation, instB?.rotation);
    const heightDeltaMM = sA && sB ? sB[2] - sA[2] : 0;
    const dSizeX = sA && sB ? sB[0] - sA[0] : 0;
    const dSizeY = sA && sB ? sB[1] - sA[1] : 0;

    const xyMoved = Math.hypot(dx, dy) > tol;
    const zMoved = Math.abs(dzBase) > tol;
    const moved = xyMoved || zMoved || rotChanged;
    const heightChanged = Math.abs(heightDeltaMM) > tol;
    const footprintXYChanged = Math.abs(dSizeX) > tol || Math.abs(dSizeY) > tol;
    const moveDistanceMM = Math.hypot(dx, dy, dzBase);
    const deltaBoardMM: [number, number, number] = [dx, dy, dzBase];
    const deltaWorldMM = targetRot ? transformVector3(deltaBoardMM, targetRot) : deltaBoardMM;

    let kind: PcbRevisionComponentChangeKind;
    let reason: string;
    if (!moved && !heightChanged && !footprintXYChanged) {
      kind = 'unchanged';
      reason = `Unchanged (${sA ? sA.map(v => v.toFixed(2)).join('×') + ' mm' : 'verified'})`;
    } else if (moved && !heightChanged && !footprintXYChanged) {
      kind = 'moved';
      reason = `${isConn ? 'Connector' : 'Component'} ${refdes} moved Δ(${dx >= 0 ? '+' : ''}${dx.toFixed(2)}, ${dy >= 0 ? '+' : ''}${dy.toFixed(2)}, ${dzBase >= 0 ? '+' : ''}${dzBase.toFixed(2)}) mm (${moveDistanceMM.toFixed(2)} mm)`;
    } else if (!moved && heightChanged && !footprintXYChanged) {
      kind = 'height_changed';
      reason = `${refdes} height changed ${sA![2].toFixed(2)} → ${sB![2].toFixed(2)} mm (${heightDeltaMM >= 0 ? '+' : ''}${heightDeltaMM.toFixed(2)} mm)`;
    } else if (moved && heightChanged && !footprintXYChanged) {
      kind = 'moved_and_height_changed';
      reason = `${refdes} moved (${moveDistanceMM.toFixed(2)} mm) & height ${sA![2].toFixed(2)} → ${sB![2].toFixed(2)} mm (${heightDeltaMM >= 0 ? '+' : ''}${heightDeltaMM.toFixed(2)} mm)`;
    } else {
      kind = 'footprint_changed';
      reason = `${refdes} footprint changed ${sA?.map(v => v.toFixed(2)).join('×') ?? '?'} → ${sB?.map(v => v.toFixed(2)).join('×') ?? '?'} mm`;
    }

    componentDiffs.push({
      refdes,
      role,
      isConnector: isConn,
      kind,
      revAOccurrencePath: occA.path,
      revBOccurrencePath: occB.path,
      revABoundsMM: bA,
      revBBoundsMM: bB,
      revAWorldBoundsMM: aW,
      revBWorldBoundsMM: bW,
      revASizeMM: sA,
      revBSizeMM: sB,
      deltaBoardMM,
      deltaWorldMM,
      moveDistanceMM,
      heightDeltaMM,
      rotationChanged: rotChanged,
      reason,
    });
  }

  const holesMoved = holeDiffs.filter(h => h.kind === 'moved' || h.kind === 'moved_and_diameter_changed').length;
  const holesDiameterChanged = holeDiffs.filter(h => h.kind === 'diameter_changed' || h.kind === 'moved_and_diameter_changed').length;
  const holesAdded = holeDiffs.filter(h => h.kind === 'added').length;
  const holesRemoved = holeDiffs.filter(h => h.kind === 'removed').length;
  const holesUnchanged = holeDiffs.filter(h => h.kind === 'unchanged').length;

  const connectorsMoved = componentDiffs.filter(c => c.isConnector && (c.kind === 'moved' || c.kind === 'moved_and_height_changed')).length;
  const componentsMoved = componentDiffs.filter(c => c.kind === 'moved' || c.kind === 'moved_and_height_changed').length;
  const componentsHeightChanged = componentDiffs.filter(c => c.kind === 'height_changed' || c.kind === 'moved_and_height_changed').length;
  const componentsFootprintChanged = componentDiffs.filter(c => c.kind === 'footprint_changed').length;
  const componentsAdded = componentDiffs.filter(c => c.kind === 'added').length;
  const componentsRemoved = componentDiffs.filter(c => c.kind === 'removed').length;
  const componentsUnchanged = componentDiffs.filter(c => c.kind === 'unchanged').length;

  const blocked = ambiguities.length > 0;
  const hasChanges = Boolean(
    boardDiff?.outlineChanged
    || holesMoved > 0
    || holesDiameterChanged > 0
    || holesAdded > 0
    || holesRemoved > 0
    || componentsMoved > 0
    || componentsHeightChanged > 0
    || componentsFootprintChanged > 0
    || componentsAdded > 0
    || componentsRemoved > 0,
  );
  const status: PcbRevisionDiffReport['status'] = blocked ? 'ambiguous' : hasChanges ? 'ready' : 'no_changes';

  return {
    status,
    blocked,
    canApply: !blocked,
    hasChanges,
    targetMode: target.mode,
    ...(target.targetInstance ? {
      targetInstanceId: target.targetInstance.id,
      targetInstancePlacement: {
        position: target.targetInstance.position,
        rotation: target.targetInstance.rotation,
      },
    } : {}),
    candidateTargetIds: target.candidateTargetIds,
    ...(rootOwnership ? { preservedOccurrenceIds: rootOwnership.preservedIds } : {}),
    revisionFrom: revFrom,
    revisionTo: revTo,
    candidateBoardProduct,
    previousManifestId,
    revABoardDigest,
    revBBoardDigest,
    ambiguities,
    board: boardDiff,
    holes: holeDiffs,
    components: componentDiffs,
    summary: {
      holesMoved,
      holesDiameterChanged,
      holesAdded,
      holesRemoved,
      holesUnchanged,
      connectorsMoved,
      componentsMoved,
      componentsHeightChanged,
      componentsFootprintChanged,
      componentsAdded,
      componentsRemoved,
      componentsUnchanged,
      ambiguityCount: ambiguities.length,
    },
  };
}

/**
 * Explicitly replace the active PCB board revision in `currentDoc` with `candidateDoc`,
 * refusing any ambiguous origin, target, or component identity without explicit resolution.
 * Never modifies enclosure geometry or PCB circuits/traces.
 */
export function applyPcbRevisionReplacement(options: ApplyPcbRevisionOptions): ApplyPcbRevisionResult {
  const diff = comparePcbRevisions(options);
  if (diff.blocked || !diff.canApply || diff.targetMode === 'unresolved') {
    const reasons = diff.ambiguities.map(a => a.message).join('; ') || 'Board revision replacement refused.';
    throw new Error(`PCB revision replacement refused: ${reasons}`);
  }

  const res = options.resolution;
  const offset = res?.originAlignmentOffsetMM ?? [0, 0, 0];
  let normalizedCandidate = applyIdentityMapToDoc(options.candidateDoc, res?.componentIdentityMap);
  normalizedCandidate = shiftBoardDocInstances(normalizedCandidate, offset);

  const previousBoardDigest = diff.revABoardDigest;
  let nextDoc: StudioDoc;
  let brokenMateReferences: string[] = [];
  let solveProblems: SolveProblem[] = [];

  if (diff.targetMode === 'nested-pcb-instance' && diff.targetInstanceId) {
    const targetId = diff.targetInstanceId;
    const nextInstances = (options.currentDoc.instances ?? []).map(inst => {
      if (inst.id !== targetId) return inst;
      const nextPart = {
        id: inst.part?.id ?? options.candidateManifest?.specimen.id ?? inst.id,
        rev: diff.revisionTo,
        ...(options.candidateSourceName
          ? { source: options.candidateSourceName }
          : inst.part?.source
            ? { source: inst.part.source }
            : {}),
      };
      return {
        ...inst,
        doc: normalizedCandidate,
        part: nextPart,
      };
    });
    nextDoc = {
      ...options.currentDoc,
      instances: nextInstances,
    };

    if (nextDoc.mates?.length) {
      const evalSub = evaluateDoc(normalizedCandidate, 0);
      const faceTable = (evalSub.ok ? evalSub.faceTable : undefined) ?? tableOf(normalizedCandidate);
      const broken = new Set<string>();
      for (const m of nextDoc.mates) {
        if (m.a.part === targetId && !faceTable[m.a.face]) broken.add(m.a.face);
        if (m.b.part === targetId && !faceTable[m.b.face]) broken.add(m.b.face);
      }
      brokenMateReferences = [...broken];
      if (brokenMateReferences.length === 0) {
        const solved = solveDoc(nextDoc);
        nextDoc = solved.doc;
        solveProblems = solved.problems;
      }
    }
  } else {
    const preserved = new Set(diff.preservedOccurrenceIds);
    const current = options.currentDoc.instances ?? [];
    const fixtures = current.filter(i => preserved.has(i.id));
    const firstBoard = current.findIndex(i => !preserved.has(i.id));
    const insertAt = firstBoard < 0 ? fixtures.length : firstBoard;
    nextDoc = {
      ...options.currentDoc,
      instances: [...fixtures.slice(0, insertAt), ...(normalizedCandidate.instances ?? []), ...fixtures.slice(insertAt)],
    };
  }

  nextDoc.pcbFitBinding = {
    revision: diff.revisionTo,
    boardProduct: diff.candidateBoardProduct!,
    ...(diff.previousManifestId ? { previousManifestId: diff.previousManifestId } : {}),
    ...(diff.targetInstanceId ? { targetInstanceId: diff.targetInstanceId } : {}),
    manifest: options.candidateManifest ?? null,
  };
  const nextBoardDigest = computePcbBoardContentKey(nextDoc, {
    manifest: options.candidateManifest,
    fitSpec: options.fitSpec,
    targetInstanceId: diff.targetInstanceId,
  });

  return {
    doc: nextDoc,
    targetMode: diff.targetMode,
    ...(diff.targetInstanceId ? { targetInstanceId: diff.targetInstanceId } : {}),
    diff,
    previousBoardDigest,
    nextBoardDigest,
    brokenMateReferences,
    solveProblems,
  };
}
