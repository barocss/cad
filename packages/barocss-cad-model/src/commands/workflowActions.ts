/**
 * Named Workflow Unit Actions (`barocss/cad#4850`):
 * Declarative, parameterized end-to-end engineering workflows with execution-layer
 * semantic reference resolution, strict ambiguity refusal (candidate presentation,
 * zero arbitrary selection), per-step receipts, and verifiable completion gates.
 */
import { brepSurfaceArea, checkBrep, transformBrep, type Brep } from '@barocss/cad';
import { wallThickness } from '../analysis/analysis';
import { addMate, addPart } from '../assembly/edit';
import { faceTableOf } from '../assembly/faces';
import { bomPanelDataOf } from '../bom/bom';
import { withNode } from '../doc/graph';
import type { DrawingSettings } from '../doc/drawingTypes';
import type { MateFace } from '../doc/mateFaceTypes';
import type { PartInstance, SketchNode, StudioDoc } from '../doc/types';
import { chooseViews } from '../drawing/layout';
import { projectViews } from '../drawing/project';
import { layoutSheet, scaleLabel } from '../drawing/views';
import { emptyDoc } from '../engine/doc';
import { checkAssemblyInterference, evaluateDoc, partBreps, type BodyResult } from '../engine/evaluate';
import { matMul, rotationMatrix, type Mat3 } from '../engine/placement';
import { cavitiesOf } from '../print/rules';
import { revisionOf } from '../util/revision';
import {
  cadCommandRegistry,
  commandLevenshteinDistance,
  suggestClosestIdentifier,
  type CadCommandRefusal,
  type CadCommandRegistry,
} from './commandRegistry';

// ---------------------------------------------------------------------------
// Public Schema & Receipt Types
// ---------------------------------------------------------------------------

export type WorkflowParamKind =
  | 'number'
  | 'length_mm'
  | 'angle_deg'
  | 'integer'
  | 'boolean'
  | 'string'
  | 'enum';

export interface WorkflowParameterSpec {
  readonly name: string;
  readonly kind: WorkflowParamKind;
  readonly description: string;
  readonly required?: boolean;
  readonly default?: number | boolean | string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly enum?: readonly (string | number)[];
  readonly unit?: string;
}

export type WorkflowSemanticQueryKind =
  | 'largestPlanarFace'
  | 'topPlanarFace'
  | 'bottomPlanarFace'
  | 'mountingFace'
  | 'cylindricalBore'
  | 'boltHolePattern'
  | 'namedFace'
  | 'explicitFace';

export interface WorkflowSemanticInputSpec {
  readonly name: string;
  readonly description: string;
  readonly defaultQuery: WorkflowSemanticQueryKind;
  readonly allowedQueries?: readonly WorkflowSemanticQueryKind[];
  readonly required?: boolean;
}

export interface WorkflowSemanticQueryObject {
  readonly query: WorkflowSemanticQueryKind;
  readonly part?: string;
  readonly faceName?: string;
  readonly minAreaMm2?: number;
  readonly minRadiusMm?: number;
  readonly maxRadiusMm?: number;
  readonly normal?: readonly [number, number, number];
  readonly disambiguateId?: string;
}

export type WorkflowSemanticQueryInput = WorkflowSemanticQueryKind | string | WorkflowSemanticQueryObject;

export interface WorkflowStepSpec {
  readonly id: string;
  readonly commandId: string;
  readonly description: string;
  readonly usesSemanticInputs?: readonly string[];
}

export interface WorkflowCompletionGateSpec {
  readonly id: string;
  readonly description: string;
  readonly required: boolean;
}

export interface WorkflowActionSchema {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: 'assembly' | 'modeling' | 'manufacturing' | 'drawing';
  readonly parameters: readonly WorkflowParameterSpec[];
  readonly semanticInputs: readonly WorkflowSemanticInputSpec[];
  readonly steps: readonly WorkflowStepSpec[];
  readonly completionGates: readonly WorkflowCompletionGateSpec[];
}

export interface WorkflowSemanticCandidate {
  readonly id: string;
  readonly label: string;
  readonly part: string;
  readonly kind: 'plane' | 'cylinder' | 'pattern';
  readonly areaMm2?: number;
  readonly radiusMm?: number;
  readonly count?: number;
  readonly memberFaceIds?: readonly string[];
  readonly position: readonly [number, number, number];
  readonly normal?: readonly [number, number, number];
  readonly axis?: readonly [number, number, number];
  readonly reason: string;
}

export interface WorkflowResolvedSemanticReference {
  readonly inputName: string;
  readonly query: WorkflowSemanticQueryKind;
  readonly part: string;
  readonly faceId: string;
  readonly label: string;
  readonly kind: 'plane' | 'cylinder' | 'pattern';
  readonly areaMm2?: number;
  readonly radiusMm?: number;
  readonly count?: number;
  readonly memberFaceIds?: readonly string[];
  readonly position: readonly [number, number, number];
  readonly normal?: readonly [number, number, number];
  readonly axis?: readonly [number, number, number];
  readonly disambiguated: boolean;
}

export type WorkflowSemanticResolutionResult =
  | {
      readonly ok: true;
      readonly resolved: WorkflowResolvedSemanticReference;
      readonly candidates: readonly WorkflowSemanticCandidate[];
    }
  | {
      readonly ok: false;
      readonly code: 'AMBIGUOUS_SEMANTIC_REF' | 'UNRESOLVED_SEMANTIC_REF' | 'INVALID_SEMANTIC_QUERY';
      readonly message: string;
      readonly candidates: readonly WorkflowSemanticCandidate[];
      readonly suggestions?: readonly string[];
    };

export interface WorkflowStepReceipt {
  readonly stepIndex: number;
  readonly stepId: string;
  readonly commandId: string;
  readonly ok: boolean;
  readonly summary: string;
  readonly metrics?: Readonly<Record<string, unknown>>;
  readonly warnings: readonly string[];
  readonly refusal?: CadCommandRefusal;
}

export interface WorkflowGateResult {
  readonly gateId: string;
  readonly description: string;
  readonly required: boolean;
  readonly passed: boolean;
  readonly detail: string;
  readonly metrics?: Readonly<Record<string, unknown>>;
}

export interface WorkflowActionRefusal extends CadCommandRefusal {
  readonly candidates?: readonly WorkflowSemanticCandidate[];
  readonly suggestions?: readonly string[];
}

export interface WorkflowRunInputs {
  readonly parameters?: Readonly<Record<string, unknown>>;
  readonly semanticInputs?: Readonly<Record<string, WorkflowSemanticQueryInput>>;
  readonly registry?: CadCommandRegistry;
  readonly dryRun?: boolean;
}

export interface WorkflowExecutionReceipt {
  readonly workflowId: string;
  readonly workflowName: string;
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly rolledBack: boolean;
  readonly revisionBefore: string;
  readonly revisionAfter: string;
  readonly parameters: Readonly<Record<string, number | boolean | string>>;
  readonly resolvedReferences: Readonly<Record<string, WorkflowResolvedSemanticReference>>;
  readonly stepReceipts: readonly WorkflowStepReceipt[];
  readonly gateResults: readonly WorkflowGateResult[];
  readonly summary?: Readonly<Record<string, unknown>>;
  readonly doc: StudioDoc;
  readonly refusal: WorkflowActionRefusal | null;
}

export interface WorkflowActionExecutionContext {
  readonly initialDoc: StudioDoc;
  readonly parameters: Readonly<Record<string, number | boolean | string>>;
  readonly semanticInputs: Readonly<Record<string, WorkflowSemanticQueryInput>>;
  readonly commandRegistry: CadCommandRegistry;
  readonly dryRun: boolean;
}

export interface WorkflowActionExecutionOutput {
  readonly ok: boolean;
  readonly doc: StudioDoc;
  readonly resolvedReferences: Readonly<Record<string, WorkflowResolvedSemanticReference>>;
  readonly stepReceipts: readonly WorkflowStepReceipt[];
  readonly gateResults: readonly WorkflowGateResult[];
  readonly summary?: Readonly<Record<string, unknown>>;
  readonly refusal: WorkflowActionRefusal | null;
}

export interface WorkflowRegisterOptions {
  readonly overwrite?: boolean;
  readonly replace?: boolean;
}

export interface WorkflowActionDefinition extends WorkflowActionSchema {
  readonly execute: (ctx: WorkflowActionExecutionContext) => WorkflowActionExecutionOutput;
}

// ---------------------------------------------------------------------------
// Geometry & Semantic Reference Resolution Helpers
// ---------------------------------------------------------------------------

const EMPTY_WARNINGS: readonly string[] = Object.freeze([]);
const KNOWN_SEMANTIC_QUERIES: ReadonlySet<string> = new Set<WorkflowSemanticQueryKind>([
  'largestPlanarFace',
  'topPlanarFace',
  'bottomPlanarFace',
  'mountingFace',
  'cylindricalBore',
  'boltHolePattern',
  'namedFace',
  'explicitFace',
]);

const r6 = (v: number): number => {
  const n = Math.round(v * 1e6) / 1e6;
  return Object.is(n, -0) ? 0 : n;
};
const r3 = (v: number): number => {
  const n = Math.round(v * 1e3) / 1e3;
  return Object.is(n, -0) ? 0 : n;
};
const vec3 = (p: readonly number[]): [number, number, number] => [r6(p[0]), r6(p[1]), r6(p[2])];

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize3(v: readonly number[]): [number, number, number] | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function baseFaceName(raw: string): string {
  const plusIdx = raw.indexOf('+');
  const head = plusIdx >= 0 ? raw.slice(0, plusIdx) : raw;
  const hashIdx = head.indexOf('#');
  return hashIdx >= 0 ? head.slice(0, hashIdx) : head;
}

function resolvePartDoc(doc: StudioDoc, part: string): StudioDoc | null {
  if (part === 'base') return doc;
  const inst = doc.instances?.find((i) => i.id === part || i.name === part);
  return inst ? inst.doc : null;
}

function canonicalPartId(doc: StudioDoc, part: string): string {
  if (part === 'base') return 'base';
  const inst = doc.instances?.find((i) => i.id === part || i.name === part);
  return inst ? inst.id : part;
}

interface ExtractedFaceInfo {
  readonly id: string;
  readonly part: string;
  readonly mateFace: MateFace;
  readonly areaMm2: number;
  readonly position: [number, number, number];
}

function extractPartFaceInfos(doc: StudioDoc, part: string): ExtractedFaceInfo[] {
  const targetDoc = resolvePartDoc(doc, part);
  if (!targetDoc) return [];
  const partId = canonicalPartId(doc, part);
  const table = faceTableOf(targetDoc);

  // Aggregate exact face areas per canonical persistent face name from evaluated display faces
  const areaByFace = new Map<string, number>();
  const ev = evaluateDoc(targetDoc, 0, 8, false);
  if (ev.ok) {
    for (const body of ev.bodies) {
      for (const f of body.mesh.faces) {
        const key = baseFaceName(f.name);
        areaByFace.set(key, (areaByFace.get(key) ?? 0) + f.area);
      }
    }
  }

  const out: ExtractedFaceInfo[] = [];
  for (const [id, mf] of Object.entries(table)) {
    if (id.startsWith('origin:')) continue;
    if (mf.kind !== 'plane' && mf.kind !== 'cylinder') continue;
    const areaMm2 = r6(areaByFace.get(id) ?? 0);
    const position = mf.kind === 'plane'
      ? vec3(mf.centre ?? mf.point)
      : vec3(mf.point);
    out.push({ id, part: partId, mateFace: mf, areaMm2, position });
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

function normalizeSemanticQuery(
  raw: WorkflowSemanticQueryInput | undefined,
  defaultQuery: WorkflowSemanticQueryKind,
  defaultPart: string,
): { ok: true; spec: WorkflowSemanticQueryObject & { readonly part: string } } | { ok: false; message: string } {
  if (raw === undefined) {
    return { ok: true, spec: { query: defaultQuery, part: defaultPart } };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: false, message: 'Semantic reference query string must be non-empty.' };
    }
    if (KNOWN_SEMANTIC_QUERIES.has(trimmed)) {
      return { ok: true, spec: { query: trimmed as WorkflowSemanticQueryKind, part: defaultPart } };
    }
    // Support "<part>/<faceId>" or explicit persistent face name
    const slash = trimmed.indexOf('/');
    if (slash > 0 && slash < trimmed.length - 1) {
      return {
        ok: true,
        spec: {
          query: 'explicitFace',
          part: trimmed.slice(0, slash),
          faceName: trimmed.slice(slash + 1),
        },
      };
    }
    return { ok: true, spec: { query: 'namedFace', part: defaultPart, faceName: trimmed } };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'Semantic reference input must be a query string or query object.' };
  }
  if (!KNOWN_SEMANTIC_QUERIES.has(raw.query)) {
    const suggestion = suggestClosestIdentifier(String(raw.query ?? ''), [...KNOWN_SEMANTIC_QUERIES]);
    return {
      ok: false,
      message: `Unknown semantic query "${String(raw.query)}"${suggestion ? ` (did you mean "${suggestion}"?)` : ''}.`,
    };
  }
  if (raw.minAreaMm2 !== undefined && (typeof raw.minAreaMm2 !== 'number' || !Number.isFinite(raw.minAreaMm2) || raw.minAreaMm2 < 0)) {
    return { ok: false, message: `Semantic query minAreaMm2 must be a finite number >= 0 (got ${String(raw.minAreaMm2)}).` };
  }
  if (raw.minRadiusMm !== undefined && (typeof raw.minRadiusMm !== 'number' || !Number.isFinite(raw.minRadiusMm) || raw.minRadiusMm < 0)) {
    return { ok: false, message: `Semantic query minRadiusMm must be a finite number >= 0 (got ${String(raw.minRadiusMm)}).` };
  }
  if (raw.maxRadiusMm !== undefined && (typeof raw.maxRadiusMm !== 'number' || !Number.isFinite(raw.maxRadiusMm) || raw.maxRadiusMm <= 0)) {
    return { ok: false, message: `Semantic query maxRadiusMm must be a finite number > 0 (got ${String(raw.maxRadiusMm)}).` };
  }
  if (raw.minRadiusMm !== undefined && raw.maxRadiusMm !== undefined && raw.minRadiusMm > raw.maxRadiusMm) {
    return { ok: false, message: `Semantic query minRadiusMm (${raw.minRadiusMm}) must be <= maxRadiusMm (${raw.maxRadiusMm}).` };
  }
  if (raw.normal !== undefined) {
    if (
      !Array.isArray(raw.normal) ||
      raw.normal.length !== 3 ||
      raw.normal.some((c) => typeof c !== 'number' || !Number.isFinite(c))
    ) {
      return {
        ok: false,
        message: `Semantic query normal must be a 3-element array of finite numbers (got ${JSON.stringify(raw.normal)}).`,
      };
    }
    if (!normalize3(raw.normal)) {
      return { ok: false, message: 'Semantic query normal must be a non-zero 3D vector.' };
    }
  }
  if (raw.disambiguateId !== undefined && (typeof raw.disambiguateId !== 'string' || !raw.disambiguateId.trim())) {
    return { ok: false, message: 'Semantic query disambiguateId must be a non-empty string when provided.' };
  }
  return {
    ok: true,
    spec: {
      ...raw,
      ...(raw.disambiguateId !== undefined ? { disambiguateId: raw.disambiguateId.trim() } : {}),
      part: raw.part && raw.part.trim() ? raw.part.trim() : defaultPart,
    },
  };
}

function toPlaneCandidate(f: ExtractedFaceInfo, reason: string): WorkflowSemanticCandidate {
  const mf = f.mateFace as Extract<MateFace, { kind: 'plane' }>;
  return {
    id: f.id,
    label: `${f.part}:${f.id} (plane, ${r3(f.areaMm2)} mm²)`,
    part: f.part,
    kind: 'plane',
    areaMm2: f.areaMm2,
    position: f.position,
    normal: vec3(mf.normal),
    reason,
  };
}

function toCylinderCandidate(f: ExtractedFaceInfo, reason: string): WorkflowSemanticCandidate {
  const mf = f.mateFace as Extract<MateFace, { kind: 'cylinder' }>;
  return {
    id: f.id,
    label: `${f.part}:${f.id} (cylinder R=${r3(mf.radius)} mm)`,
    part: f.part,
    kind: 'cylinder',
    areaMm2: f.areaMm2,
    radiusMm: r6(mf.radius),
    position: f.position,
    axis: vec3(mf.axis),
    reason,
  };
}

function finalizeUniqueCandidate(
  inputName: string,
  query: WorkflowSemanticQueryKind,
  cand: WorkflowSemanticCandidate,
  disambiguateId: string | undefined,
): WorkflowSemanticResolutionResult {
  if (disambiguateId !== undefined && disambiguateId !== cand.id) {
    return {
      ok: false,
      code: 'UNRESOLVED_SEMANTIC_REF',
      message: `Disambiguation id "${disambiguateId}" for "${inputName}" does not match resolved candidate "${cand.id}".`,
      candidates: [cand],
      suggestions: [cand.id],
    };
  }
  return {
    ok: true,
    resolved: {
      inputName,
      query,
      part: cand.part,
      faceId: cand.id,
      label: cand.label,
      kind: cand.kind,
      ...(cand.areaMm2 !== undefined ? { areaMm2: cand.areaMm2 } : {}),
      ...(cand.radiusMm !== undefined ? { radiusMm: cand.radiusMm } : {}),
      ...(cand.count !== undefined ? { count: cand.count } : {}),
      ...(cand.memberFaceIds ? { memberFaceIds: cand.memberFaceIds } : {}),
      position: cand.position,
      ...(cand.normal ? { normal: cand.normal } : {}),
      ...(cand.axis ? { axis: cand.axis } : {}),
      disambiguated: disambiguateId !== undefined,
    },
    candidates: [cand],
  };
}

function applyDisambiguation(
  inputName: string,
  query: WorkflowSemanticQueryKind,
  candidates: readonly WorkflowSemanticCandidate[],
  disambiguateId: string | undefined,
  ambiguityMessage: string,
): WorkflowSemanticResolutionResult {
  if (disambiguateId !== undefined) {
    const hit = candidates.find((c) => c.id === disambiguateId);
    if (!hit) {
      return {
        ok: false,
        code: 'UNRESOLVED_SEMANTIC_REF',
        message: `Disambiguation id "${disambiguateId}" for "${inputName}" does not match any candidate (${candidates.map((c) => c.id).join(', ')}).`,
        candidates,
        suggestions: candidates.map((c) => c.id),
      };
    }
    return {
      ok: true,
      resolved: {
        inputName,
        query,
        part: hit.part,
        faceId: hit.id,
        label: hit.label,
        kind: hit.kind,
        ...(hit.areaMm2 !== undefined ? { areaMm2: hit.areaMm2 } : {}),
        ...(hit.radiusMm !== undefined ? { radiusMm: hit.radiusMm } : {}),
        ...(hit.count !== undefined ? { count: hit.count } : {}),
        ...(hit.memberFaceIds ? { memberFaceIds: hit.memberFaceIds } : {}),
        position: hit.position,
        ...(hit.normal ? { normal: hit.normal } : {}),
        ...(hit.axis ? { axis: hit.axis } : {}),
        disambiguated: true,
      },
      candidates,
    };
  }
  return {
    ok: false,
    code: 'AMBIGUOUS_SEMANTIC_REF',
    message: ambiguityMessage,
    candidates,
    suggestions: candidates.map((c) => c.id),
  };
}

/**
 * Execution-layer semantic reference resolver against a live `StudioDoc` B-Rep.
 * Refuses deterministically with `AMBIGUOUS_SEMANTIC_REF` + ranked candidates whenever
 * more than one candidate ties, and `UNRESOLVED_SEMANTIC_REF` + suggestions when none match.
 */
export function resolveWorkflowSemanticReference(
  doc: StudioDoc,
  inputName: string,
  rawQuery: WorkflowSemanticQueryInput | undefined,
  options: {
    readonly defaultQuery?: WorkflowSemanticQueryKind;
    readonly part?: string;
    readonly allowedQueries?: readonly WorkflowSemanticQueryKind[];
  } = {},
): WorkflowSemanticResolutionResult {
  const defaultQuery = options.defaultQuery ?? 'largestPlanarFace';
  const defaultPart = options.part ?? 'base';
  const norm = normalizeSemanticQuery(rawQuery, defaultQuery, defaultPart);
  if (!norm.ok) {
    return { ok: false, code: 'INVALID_SEMANTIC_QUERY', message: norm.message, candidates: [] };
  }
  const spec = norm.spec;
  if (options.allowedQueries && options.allowedQueries.length > 0 && !options.allowedQueries.includes(spec.query)) {
    return {
      ok: false,
      code: 'INVALID_SEMANTIC_QUERY',
      message: `Semantic query "${spec.query}" is not allowed for input "${inputName}" (allowed: ${options.allowedQueries.join(', ')}).`,
      candidates: [],
      suggestions: options.allowedQueries,
    };
  }
  const partDoc = resolvePartDoc(doc, spec.part);
  if (!partDoc) {
    const parts = ['base', ...(doc.instances ?? []).map((i) => i.id)];
    return {
      ok: false,
      code: 'UNRESOLVED_SEMANTIC_REF',
      message: `Part "${spec.part}" not found while resolving "${inputName}" (available: ${parts.join(', ')}).`,
      candidates: [],
      suggestions: parts,
    };
  }

  const allFaces = extractPartFaceInfos(doc, spec.part);
  const planarFaces = allFaces.filter((f) => f.mateFace.kind === 'plane');
  const cylFaces = allFaces.filter((f) => f.mateFace.kind === 'cylinder');

  if (spec.query === 'namedFace' || spec.query === 'explicitFace') {
    const needle = (spec.faceName ?? '').trim();
    if (!needle) {
      return {
        ok: false,
        code: 'INVALID_SEMANTIC_QUERY',
        message: `Semantic query "${spec.query}" for "${inputName}" requires a non-empty faceName.`,
        candidates: [],
      };
    }
    const exact = allFaces.find((f) => f.id === needle);
    if (exact) {
      const cand = exact.mateFace.kind === 'plane'
        ? toPlaneCandidate(exact, 'Exact persistent face name match')
        : toCylinderCandidate(exact, 'Exact persistent face name match');
      return finalizeUniqueCandidate(inputName, spec.query, cand, spec.disambiguateId);
    }
    // Suffix match (e.g. "top" matching "n1.top") if unique; refuse if >1 suffix matches
    const suffixMatches = allFaces.filter((f) => f.id.endsWith(`.${needle}`));
    if (suffixMatches.length === 1) {
      const m = suffixMatches[0];
      const cand = m.mateFace.kind === 'plane'
        ? toPlaneCandidate(m, `Unique persistent face suffix ".${needle}"`)
        : toCylinderCandidate(m, `Unique persistent face suffix ".${needle}"`);
      return finalizeUniqueCandidate(inputName, spec.query, cand, spec.disambiguateId);
    }
    if (suffixMatches.length > 1) {
      const cands = suffixMatches.map((m) =>
        m.mateFace.kind === 'plane'
          ? toPlaneCandidate(m, `Matches suffix ".${needle}"`)
          : toCylinderCandidate(m, `Matches suffix ".${needle}"`),
      );
      return applyDisambiguation(
        inputName,
        spec.query,
        cands,
        spec.disambiguateId,
        `Ambiguous face name "${needle}" on part "${spec.part}": matches ${cands.length} faces (${cands.map((c) => c.id).join(', ')}). Specify an explicit persistent face ID or disambiguateId.`,
      );
    }
    const rankedSuggestions = [...allFaces]
      .sort((a, b) => commandLevenshteinDistance(needle, a.id) - commandLevenshteinDistance(needle, b.id))
      .slice(0, 6)
      .map((f) => f.id);
    return {
      ok: false,
      code: 'UNRESOLVED_SEMANTIC_REF',
      message: `Face "${needle}" was not found on part "${spec.part}".`,
      candidates: [],
      suggestions: rankedSuggestions,
    };
  }

  if (spec.query === 'largestPlanarFace') {
    const filtered = spec.minAreaMm2 !== undefined
      ? planarFaces.filter((f) => f.areaMm2 >= spec.minAreaMm2!)
      : planarFaces;
    if (filtered.length === 0) {
      return {
        ok: false,
        code: 'UNRESOLVED_SEMANTIC_REF',
        message: `No planar faces found on part "${spec.part}" for "${inputName}".`,
        candidates: [],
        suggestions: allFaces.slice(0, 6).map((f) => f.id),
      };
    }
    const sorted = [...filtered].sort((a, b) => b.areaMm2 - a.areaMm2 || (a.id < b.id ? -1 : 1));
    const maxArea = sorted[0].areaMm2;
    const areaTol = Math.max(1e-3, maxArea * 1e-3);
    const tied = sorted.filter((f) => Math.abs(f.areaMm2 - maxArea) <= areaTol);
    const cands = tied.map((f) =>
      toPlaneCandidate(f, `Tied maximum planar area (${r3(f.areaMm2)} mm²)`),
    );
    if (tied.length > 1) {
      return applyDisambiguation(
        inputName,
        spec.query,
        cands,
        spec.disambiguateId,
        `Ambiguous semantic reference "${inputName}" (largestPlanarFace) on part "${spec.part}": ${tied.length} planar faces tie at ${r3(maxArea)} mm². Provide disambiguateId or a directional query (e.g. topPlanarFace / mountingFace).`,
      );
    }
    const best = toPlaneCandidate(sorted[0], `Unique largest planar face (${r3(sorted[0].areaMm2)} mm²)`);
    return finalizeUniqueCandidate(inputName, spec.query, best, spec.disambiguateId);
  }

  if (spec.query === 'topPlanarFace' || spec.query === 'bottomPlanarFace' || spec.query === 'mountingFace') {
    const targetDir = spec.normal
      ? normalize3(spec.normal)
      : spec.query === 'topPlanarFace'
        ? ([0, 0, 1] as const)
        : ([0, 0, -1] as const);
    if (!targetDir) {
      return {
        ok: false,
        code: 'INVALID_SEMANTIC_QUERY',
        message: `Invalid zero normal vector on semantic query "${inputName}".`,
        candidates: [],
      };
    }
    const aligned = planarFaces.filter((f) => {
      const mf = f.mateFace as Extract<MateFace, { kind: 'plane' }>;
      return dot3(mf.normal, targetDir) >= 1 - 1e-4;
    });
    if (aligned.length === 0) {
      return {
        ok: false,
        code: 'UNRESOLVED_SEMANTIC_REF',
        message: `No planar face aligned with [${targetDir.map(r3).join(', ')}] on part "${spec.part}" for "${inputName}".`,
        candidates: [],
        suggestions: planarFaces.slice(0, 6).map((f) => f.id),
      };
    }
    // Extreme face along targetDir (highest projection along targetDir: max +Z for top, max -Z = min Z for bottom/mounting)
    const scored = aligned
      .map((f) => ({ f, proj: dot3(f.position, targetDir) }))
      .sort((a, b) => b.proj - a.proj || b.f.areaMm2 - a.f.areaMm2 || (a.f.id < b.f.id ? -1 : 1));
    const maxProj = scored[0].proj;
    const tied = scored.filter((s) => Math.abs(s.proj - maxProj) <= 1e-3);
    if (tied.length > 1) {
      const cands = tied.map((s) =>
        toPlaneCandidate(s.f, `Coplanar extreme face at offset ${r3(s.proj)} mm (${r3(s.f.areaMm2)} mm²)`),
      );
      return applyDisambiguation(
        inputName,
        spec.query,
        cands,
        spec.disambiguateId,
        `Ambiguous semantic reference "${inputName}" (${spec.query}) on part "${spec.part}": ${tied.length} coplanar faces tie at offset ${r3(maxProj)} mm. Provide disambiguateId.`,
      );
    }
    const best = toPlaneCandidate(
      scored[0].f,
      `Unique extreme planar face along [${targetDir.map(r3).join(', ')}] (${r3(scored[0].f.areaMm2)} mm²)`,
    );
    return finalizeUniqueCandidate(inputName, spec.query, best, spec.disambiguateId);
  }

  if (spec.query === 'cylindricalBore') {
    let bores = cylFaces.filter((f) => !(f.mateFace as Extract<MateFace, { kind: 'cylinder' }>).outer);
    if (spec.minRadiusMm !== undefined) {
      bores = bores.filter((f) => (f.mateFace as Extract<MateFace, { kind: 'cylinder' }>).radius >= spec.minRadiusMm! - 1e-6);
    }
    if (spec.maxRadiusMm !== undefined) {
      bores = bores.filter((f) => (f.mateFace as Extract<MateFace, { kind: 'cylinder' }>).radius <= spec.maxRadiusMm! + 1e-6);
    }
    if (bores.length === 0) {
      return {
        ok: false,
        code: 'UNRESOLVED_SEMANTIC_REF',
        message: `No cylindrical bores found on part "${spec.part}" for "${inputName}".`,
        candidates: [],
        suggestions: cylFaces.slice(0, 6).map((f) => f.id),
      };
    }
    if (bores.length > 1) {
      const cands = bores.map((f) =>
        toCylinderCandidate(f, `Inner cylindrical bore (R=${r3((f.mateFace as Extract<MateFace, { kind: 'cylinder' }>).radius)} mm)`),
      );
      return applyDisambiguation(
        inputName,
        spec.query,
        cands,
        spec.disambiguateId,
        `Ambiguous semantic reference "${inputName}" (cylindricalBore) on part "${spec.part}": ${bores.length} matching bores found. Provide disambiguateId or radius bounds.`,
      );
    }
    const best = toCylinderCandidate(bores[0], 'Unique cylindrical bore');
    return finalizeUniqueCandidate(inputName, spec.query, best, spec.disambiguateId);
  }

  // boltHolePattern: cluster parallel equal-radius inner cylindrical bores (count >= 2)
  let bores = cylFaces.filter((f) => !(f.mateFace as Extract<MateFace, { kind: 'cylinder' }>).outer);
  if (spec.minRadiusMm !== undefined) {
    bores = bores.filter((f) => (f.mateFace as Extract<MateFace, { kind: 'cylinder' }>).radius >= spec.minRadiusMm! - 1e-6);
  }
  if (spec.maxRadiusMm !== undefined) {
    bores = bores.filter((f) => (f.mateFace as Extract<MateFace, { kind: 'cylinder' }>).radius <= spec.maxRadiusMm! + 1e-6);
  }
  interface BoreGroup {
    radius: number;
    axis: [number, number, number];
    members: ExtractedFaceInfo[];
  }
  const groups: BoreGroup[] = [];
  for (const bore of bores) {
    const mf = bore.mateFace as Extract<MateFace, { kind: 'cylinder' }>;
    const hit = groups.find(
      (g) => Math.abs(g.radius - mf.radius) <= 1e-2 && Math.abs(dot3(g.axis, mf.axis)) >= 1 - 1e-4,
    );
    if (hit) hit.members.push(bore);
    else groups.push({ radius: mf.radius, axis: vec3(mf.axis), members: [bore] });
  }
  const patternGroups = groups
    .filter((g) => g.members.length >= 2)
    .sort((a, b) => b.members.length - a.members.length || a.radius - b.radius);
  if (patternGroups.length === 0) {
    return {
      ok: false,
      code: 'UNRESOLVED_SEMANTIC_REF',
      message: `No bolt hole pattern (>= 2 equal-radius parallel bores) found on part "${spec.part}" for "${inputName}".`,
      candidates: [],
      suggestions: bores.map((b) => b.id),
    };
  }
  const patternCandidates: WorkflowSemanticCandidate[] = patternGroups.map((g, idx) => {
    const cx = g.members.reduce((s, m) => s + m.position[0], 0) / g.members.length;
    const cy = g.members.reduce((s, m) => s + m.position[1], 0) / g.members.length;
    const cz = g.members.reduce((s, m) => s + m.position[2], 0) / g.members.length;
    const pid = `pattern:d${r3(g.radius * 2)}x${g.members.length}#${idx + 1}`;
    return {
      id: pid,
      label: `${spec.part}:${pid} (${g.members.length}x Ø${r3(g.radius * 2)} mm)`,
      part: canonicalPartId(doc, spec.part),
      kind: 'pattern',
      radiusMm: r6(g.radius),
      count: g.members.length,
      memberFaceIds: g.members.map((m) => m.id),
      position: [r6(cx), r6(cy), r6(cz)],
      axis: g.axis,
      reason: `${g.members.length} parallel bores of diameter ${r3(g.radius * 2)} mm`,
    };
  });
  if (patternCandidates.length > 1) {
    return applyDisambiguation(
      inputName,
      spec.query,
      patternCandidates,
      spec.disambiguateId,
      `Ambiguous boltHolePattern for "${inputName}" on part "${spec.part}": ${patternCandidates.length} distinct hole-size groups found (${patternCandidates.map((c) => c.id).join(', ')}). Provide disambiguateId or radius bounds.`,
    );
  }
  const pat = patternCandidates[0];
  return finalizeUniqueCandidate(inputName, 'boltHolePattern', pat, spec.disambiguateId);
}

// ---------------------------------------------------------------------------
// Parameter Validation & Helpers
// ---------------------------------------------------------------------------

function validateWorkflowParameters(
  schema: WorkflowActionSchema,
  rawParams: Readonly<Record<string, unknown>> | undefined,
): { ok: true; values: Record<string, number | boolean | string> } | { ok: false; refusal: WorkflowActionRefusal } {
  const input = rawParams ?? {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      refusal: { code: 'INVALID_WORKFLOW_PARAMS', message: 'Workflow parameters must be a JSON object.' },
    };
  }
  const specByName = new Map(schema.parameters.map((p) => [p.name, p]));
  const knownNames = schema.parameters.map((p) => p.name);
  for (const key of Object.keys(input)) {
    if (!specByName.has(key)) {
      const suggestion = suggestClosestIdentifier(key, knownNames);
      return {
        ok: false,
        refusal: {
          code: 'INVALID_WORKFLOW_PARAMS',
          message: `Unknown parameter "${key}" on workflow "${schema.id}"${suggestion ? ` (did you mean "${suggestion}"?)` : ''}.`,
          suggestions: suggestion ? [suggestion] : knownNames,
        },
      };
    }
  }
  const values: Record<string, number | boolean | string> = {};
  for (const spec of schema.parameters) {
    const raw = input[spec.name];
    if (raw === undefined) {
      if (spec.default !== undefined) {
        values[spec.name] = spec.default;
        continue;
      }
      if (spec.required) {
        return {
          ok: false,
          refusal: {
            code: 'INVALID_WORKFLOW_PARAMS',
            message: `Missing required parameter "${spec.name}" on workflow "${schema.id}".`,
          },
        };
      }
      continue;
    }
    if (spec.kind === 'boolean') {
      if (typeof raw !== 'boolean') {
        return {
          ok: false,
          refusal: {
            code: 'INVALID_WORKFLOW_PARAMS',
            message: `Parameter "${spec.name}" must be a boolean (got ${typeof raw}).`,
          },
        };
      }
      values[spec.name] = raw;
      continue;
    }
    if (spec.kind === 'string') {
      if (typeof raw !== 'string' || !raw.trim()) {
        return {
          ok: false,
          refusal: {
            code: 'INVALID_WORKFLOW_PARAMS',
            message: `Parameter "${spec.name}" must be a non-empty string.`,
          },
        };
      }
      values[spec.name] = raw.trim();
      continue;
    }
    if (spec.kind === 'enum') {
      if (!spec.enum || !spec.enum.includes(raw as string | number)) {
        return {
          ok: false,
          refusal: {
            code: 'INVALID_WORKFLOW_PARAMS',
            message: `Parameter "${spec.name}" must be one of [${(spec.enum ?? []).join(', ')}] (got ${JSON.stringify(raw)}).`,
            suggestions: (spec.enum ?? []).map(String),
          },
        };
      }
      values[spec.name] = raw as string | number;
      continue;
    }
    // Numeric kinds: number | length_mm | angle_deg | integer
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_WORKFLOW_PARAMS',
          message: `Parameter "${spec.name}" must be a finite number (got ${String(raw)}).`,
        },
      };
    }
    if (spec.kind === 'integer' && !Number.isInteger(raw)) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_WORKFLOW_PARAMS',
          message: `Parameter "${spec.name}" must be an integer (got ${raw}).`,
        },
      };
    }
    if (spec.exclusiveMinimum !== undefined && !(raw > spec.exclusiveMinimum)) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_WORKFLOW_PARAMS',
          message: `Parameter "${spec.name}" (${raw}) must be > ${spec.exclusiveMinimum}.`,
        },
      };
    }
    if (spec.minimum !== undefined && raw < spec.minimum) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_WORKFLOW_PARAMS',
          message: `Parameter "${spec.name}" (${raw}) must be >= ${spec.minimum}.`,
        },
      };
    }
    if (spec.maximum !== undefined && raw > spec.maximum) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_WORKFLOW_PARAMS',
          message: `Parameter "${spec.name}" (${raw}) must be <= ${spec.maximum}.`,
        },
      };
    }
    values[spec.name] = raw;
  }
  return { ok: true, values };
}

function buildBoxDoc(
  registry: CadCommandRegistry,
  width: number,
  depth: number,
  height: number,
): { ok: true; doc: StudioDoc } | { ok: false; refusal: CadCommandRefusal } {
  const sk = registry.execute(
    { doc: emptyDoc() },
    'sketch.rectangle',
    { min: [-width / 2, -depth / 2], max: [width / 2, depth / 2], plane: 'xy' },
  );
  if (!sk.ok) return { ok: false, refusal: sk.refusal };
  const ext = registry.execute({ doc: sk.doc }, 'extrude', { sketch: 0, height });
  if (!ext.ok) return { ok: false, refusal: ext.refusal };
  return { ok: true, doc: ext.doc };
}

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function applyMat3Vec3(m: Mat3, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function isNonEmptyDocument(doc: StudioDoc): boolean {
  return (
    doc.nodes.length > 0 ||
    (doc.instances?.length ?? 0) > 0 ||
    (doc.direct?.objects?.length ?? 0) > 0
  );
}

function collectWorldAssemblyBreps(doc: StudioDoc): { readonly id: string; readonly brep: Brep }[] {
  const out: { id: string; brep: Brep }[] = [];
  for (const entry of partBreps(doc)) {
    out.push({ id: `base:${entry.key}`, brep: entry.brep });
  }
  const visitInstances = (
    instances: readonly PartInstance[] | undefined,
    prefix: string,
    parentMat: Mat3,
    parentOffset: readonly [number, number, number],
  ): void => {
    for (const inst of instances ?? []) {
      if (inst.hidden) continue;
      const localMat = rotationMatrix(inst.rotation);
      const localOffset: [number, number, number] = [inst.position[0], inst.position[1], inst.position[2]];
      const worldMat = matMul(parentMat, localMat);
      const rotatedLocalOffset = applyMat3Vec3(parentMat, localOffset);
      const worldOffset: [number, number, number] = [
        parentOffset[0] + rotatedLocalOffset[0],
        parentOffset[1] + rotatedLocalOffset[1],
        parentOffset[2] + rotatedLocalOffset[2],
      ];
      const pathId = prefix ? `${prefix}/${inst.id}` : inst.id;
      for (const entry of partBreps(inst.doc)) {
        const worldBrep = transformBrep(entry.brep, { matrix: worldMat, offset: worldOffset });
        out.push({ id: `${pathId}:${entry.key}`, brep: worldBrep });
      }
      visitInstances(inst.doc.instances, pathId, worldMat, worldOffset);
    }
  };
  visitInstances(doc.instances, '', IDENTITY_MAT3, [0, 0, 0]);
  return out;
}

function countOpenBoundaryEdges(body: BodyResult): number {
  let count = 0;
  for (const e of body.mesh.edges) {
    if (e.boundary) count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Built-In End-to-End Workflows (3)
// ---------------------------------------------------------------------------

const ASSEMBLY_INSERT_MATE_CHECK_WORKFLOW: WorkflowActionDefinition = {
  id: 'assembly_insert_mate_check',
  name: 'Assembly Insert, Mate & Interference/BOM Check',
  description:
    'Insert a parameterized component into an assembly, resolve semantic mating faces (refusing on ambiguity), solve the assembly mate, and verify zero interference with a BOM summary.',
  category: 'assembly',
  parameters: [
    { name: 'componentName', kind: 'string', description: 'Display name for the inserted component.', default: 'mounting_plate' },
    { name: 'componentWidth', kind: 'length_mm', description: 'Component X width in mm.', default: 40, minimum: 5, maximum: 500, unit: 'mm' },
    { name: 'componentDepth', kind: 'length_mm', description: 'Component Y depth in mm.', default: 30, minimum: 5, maximum: 500, unit: 'mm' },
    { name: 'componentHeight', kind: 'length_mm', description: 'Component Z height in mm.', default: 10, minimum: 1, maximum: 200, unit: 'mm' },
    { name: 'mateKind', kind: 'enum', description: 'Assembly mate type.', default: 'coincident', enum: ['coincident', 'fastened', 'distance'] },
    { name: 'mateDistance', kind: 'length_mm', description: 'Separation distance in mm when mateKind="distance".', default: 0, minimum: 0, maximum: 500, unit: 'mm' },
    { name: 'initialOffsetZ', kind: 'length_mm', description: 'Initial pre-mate Z placement offset in mm.', default: 25, minimum: -500, maximum: 500, unit: 'mm' },
    { name: 'createBaseIfEmpty', kind: 'boolean', description: 'Build a default 80x50x12 mm base block if the document is empty.', default: true },
  ],
  semanticInputs: [
    {
      name: 'targetFace',
      description: 'Mating face on the host/base part (e.g. topPlanarFace, largestPlanarFace, mountingFace, or persistent face ID).',
      defaultQuery: 'topPlanarFace',
      allowedQueries: ['topPlanarFace', 'bottomPlanarFace', 'largestPlanarFace', 'mountingFace', 'namedFace', 'explicitFace'],
    },
    {
      name: 'componentFace',
      description: 'Mating face on the newly inserted component (default bottomPlanarFace).',
      defaultQuery: 'bottomPlanarFace',
      allowedQueries: ['bottomPlanarFace', 'topPlanarFace', 'largestPlanarFace', 'mountingFace', 'namedFace', 'explicitFace'],
    },
  ],
  steps: [
    { id: 'prepare_base', commandId: 'sketch.rectangle+extrude', description: 'Ensure host base solid exists in the document.' },
    { id: 'insert_component', commandId: 'assembly.add_part', description: 'Create and insert the parameterized component occurrence.' },
    {
      id: 'resolve_semantic_refs',
      commandId: 'semantic.resolve',
      description: 'Resolve targetFace on base and componentFace on the inserted component with strict ambiguity refusal.',
      usesSemanticInputs: ['targetFace', 'componentFace'],
    },
    { id: 'apply_mate', commandId: 'assembly.add_mate', description: 'Apply and solve the assembly mate between resolved faces.' },
    { id: 'interference_and_bom', commandId: 'assembly.check_interference_bom', description: 'Run exact B-Rep interference check and generate BOM summary.' },
  ],
  completionGates: [
    { id: 'mate_solved', description: 'Assembly mate solved cleanly with 0 solver problems.', required: true },
    { id: 'zero_interference', description: 'Zero volumetric interference between all assembly occurrences.', required: true },
    { id: 'bom_complete', description: 'BOM generated containing base and inserted component lines.', required: true },
  ],
  execute: ({ initialDoc, parameters, semanticInputs, commandRegistry }) => {
    const stepReceipts: WorkflowStepReceipt[] = [];
    const resolvedReferences: Record<string, WorkflowResolvedSemanticReference> = {};
    const gateResults: WorkflowGateResult[] = [];

    const componentName = String(parameters.componentName);
    const compW = Number(parameters.componentWidth);
    const compD = Number(parameters.componentDepth);
    const compH = Number(parameters.componentHeight);
    const mateKind = String(parameters.mateKind) as 'coincident' | 'fastened' | 'distance';
    const mateDistance = Number(parameters.mateDistance);
    const initialOffsetZ = Number(parameters.initialOffsetZ);
    const createBaseIfEmpty = Boolean(parameters.createBaseIfEmpty);

    let doc = initialDoc;

    // Step 1: prepare_base
    if (doc.nodes.length === 0) {
      if (!createBaseIfEmpty) {
        const refusal: WorkflowActionRefusal = {
          code: 'EMPTY_DOCUMENT',
          message: 'Document has no base solid and createBaseIfEmpty=false.',
        };
        stepReceipts.push({
          stepIndex: 0,
          stepId: 'prepare_base',
          commandId: 'sketch.rectangle+extrude',
          ok: false,
          summary: refusal.message,
          warnings: EMPTY_WARNINGS,
          refusal,
        });
        return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
      }
      const baseBuilt = buildBoxDoc(commandRegistry, 80, 50, 12);
      if (!baseBuilt.ok) {
        stepReceipts.push({
          stepIndex: 0,
          stepId: 'prepare_base',
          commandId: 'sketch.rectangle+extrude',
          ok: false,
          summary: baseBuilt.refusal.message,
          warnings: EMPTY_WARNINGS,
          refusal: baseBuilt.refusal,
        });
        return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal: baseBuilt.refusal };
      }
      doc = baseBuilt.doc;
      stepReceipts.push({
        stepIndex: 0,
        stepId: 'prepare_base',
        commandId: 'sketch.rectangle+extrude',
        ok: true,
        summary: 'Created default 80x50x12 mm base block.',
        metrics: { createdDefaultBase: true, nodeCount: doc.nodes.length },
        warnings: EMPTY_WARNINGS,
      });
    } else {
      stepReceipts.push({
        stepIndex: 0,
        stepId: 'prepare_base',
        commandId: 'sketch.rectangle+extrude',
        ok: true,
        summary: `Reused existing host base document (${doc.nodes.length} nodes).`,
        metrics: { createdDefaultBase: false, nodeCount: doc.nodes.length },
        warnings: EMPTY_WARNINGS,
      });
    }

    // Step 2: insert_component
    const compBuilt = buildBoxDoc(commandRegistry, compW, compD, compH);
    if (!compBuilt.ok) {
      stepReceipts.push({
        stepIndex: 1,
        stepId: 'insert_component',
        commandId: 'assembly.add_part',
        ok: false,
        summary: compBuilt.refusal.message,
        warnings: EMPTY_WARNINGS,
        refusal: compBuilt.refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal: compBuilt.refusal };
    }
    let insertedId: string;
    try {
      const added = addPart(doc, {
        name: componentName,
        doc: compBuilt.doc,
        position: [0, 0, initialOffsetZ],
      });
      doc = added.doc;
      insertedId = added.id;
    } catch (err) {
      const refusal: WorkflowActionRefusal = {
        code: 'INSERT_COMPONENT_FAILED',
        message: err instanceof Error ? err.message : String(err),
      };
      stepReceipts.push({
        stepIndex: 1,
        stepId: 'insert_component',
        commandId: 'assembly.add_part',
        ok: false,
        summary: refusal.message,
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    stepReceipts.push({
      stepIndex: 1,
      stepId: 'insert_component',
      commandId: 'assembly.add_part',
      ok: true,
      summary: `Inserted component "${componentName}" as occurrence "${insertedId}" (${compW}x${compD}x${compH} mm).`,
      metrics: { occurrenceId: insertedId, name: componentName, dimsMm: [compW, compD, compH] },
      warnings: EMPTY_WARNINGS,
    });

    // Step 3: resolve_semantic_refs
    const targetRes = resolveWorkflowSemanticReference(doc, 'targetFace', semanticInputs.targetFace, {
      defaultQuery: 'topPlanarFace',
      part: 'base',
      allowedQueries: ASSEMBLY_INSERT_MATE_CHECK_WORKFLOW.semanticInputs[0].allowedQueries,
    });
    if (!targetRes.ok) {
      const refusal: WorkflowActionRefusal = {
        code: targetRes.code,
        message: targetRes.message,
        candidates: targetRes.candidates,
        ...(targetRes.suggestions ? { suggestions: targetRes.suggestions } : {}),
      };
      stepReceipts.push({
        stepIndex: 2,
        stepId: 'resolve_semantic_refs',
        commandId: 'semantic.resolve',
        ok: false,
        summary: targetRes.message,
        metrics: { inputName: 'targetFace', candidateCount: targetRes.candidates.length },
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    resolvedReferences.targetFace = targetRes.resolved;

    const compRes = resolveWorkflowSemanticReference(doc, 'componentFace', semanticInputs.componentFace, {
      defaultQuery: 'bottomPlanarFace',
      part: insertedId,
      allowedQueries: ASSEMBLY_INSERT_MATE_CHECK_WORKFLOW.semanticInputs[1].allowedQueries,
    });
    if (!compRes.ok) {
      const refusal: WorkflowActionRefusal = {
        code: compRes.code,
        message: compRes.message,
        candidates: compRes.candidates,
        ...(compRes.suggestions ? { suggestions: compRes.suggestions } : {}),
      };
      stepReceipts.push({
        stepIndex: 2,
        stepId: 'resolve_semantic_refs',
        commandId: 'semantic.resolve',
        ok: false,
        summary: compRes.message,
        metrics: { inputName: 'componentFace', candidateCount: compRes.candidates.length },
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    resolvedReferences.componentFace = compRes.resolved;
    stepReceipts.push({
      stepIndex: 2,
      stepId: 'resolve_semantic_refs',
      commandId: 'semantic.resolve',
      ok: true,
      summary: `Resolved targetFace=${targetRes.resolved.part}:${targetRes.resolved.faceId}, componentFace=${compRes.resolved.part}:${compRes.resolved.faceId}.`,
      metrics: {
        targetFace: `${targetRes.resolved.part}:${targetRes.resolved.faceId}`,
        componentFace: `${compRes.resolved.part}:${compRes.resolved.faceId}`,
      },
      warnings: EMPTY_WARNINGS,
    });

    // Step 4: apply_mate
    let mateId: string;
    let mateProblems: readonly { mate: string; reason: string }[] = [];
    try {
      const mated = addMate(doc, {
        kind: mateKind,
        a: { part: targetRes.resolved.part, face: targetRes.resolved.faceId },
        b: { part: compRes.resolved.part, face: compRes.resolved.faceId },
        ...(mateKind === 'distance' ? { distance: mateDistance } : {}),
      });
      doc = mated.doc;
      mateId = mated.mate.id;
      mateProblems = mated.problems;
    } catch (err) {
      const refusal: WorkflowActionRefusal = {
        code: 'MATE_FAILED',
        message: err instanceof Error ? err.message : String(err),
      };
      stepReceipts.push({
        stepIndex: 3,
        stepId: 'apply_mate',
        commandId: 'assembly.add_mate',
        ok: false,
        summary: refusal.message,
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    const placedInst = doc.instances?.find((i) => i.id === insertedId);
    stepReceipts.push({
      stepIndex: 3,
      stepId: 'apply_mate',
      commandId: 'assembly.add_mate',
      ok: mateProblems.length === 0,
      summary: `Applied ${mateKind} mate "${mateId}" (${mateProblems.length} solver problems).`,
      metrics: {
        mateId,
        mateKind,
        problemCount: mateProblems.length,
        solvedPosition: placedInst ? vec3(placedInst.position) : null,
        solvedRotation: placedInst ? vec3(placedInst.rotation) : null,
      },
      warnings: mateProblems.map((p) => `${p.mate}: ${p.reason}`),
    });

    // Step 5: interference_and_bom
    const worldBreps = collectWorldAssemblyBreps(doc);
    const interferenceReport = checkAssemblyInterference(worldBreps, { touchToleranceMm: 1e-3 });
    const bomData = bomPanelDataOf(doc, (d) => evaluateDoc(d, 0, 8, false), 'base_part');
    const bomLines = bomData.bom.lines.map((l) => ({ item: l.item, qty: l.qty, kind: l.kind ?? 'part' }));
    const totalBomQty = bomLines.reduce((acc, l) => acc + l.qty, 0);
    stepReceipts.push({
      stepIndex: 4,
      stepId: 'interference_and_bom',
      commandId: 'assembly.check_interference_bom',
      ok: true,
      summary: `Checked ${worldBreps.length} occurrences (${interferenceReport.interferingPairCount} interfering pairs, minClearance=${r3(interferenceReport.minClearanceMm)} mm); BOM has ${bomLines.length} lines (total qty=${totalBomQty}).`,
      metrics: {
        occurrenceCount: worldBreps.length,
        hasInterference: interferenceReport.hasInterference,
        interferingPairCount: interferenceReport.interferingPairCount,
        minClearanceMm: Number.isFinite(interferenceReport.minClearanceMm) ? r6(interferenceReport.minClearanceMm) : null,
        bomLineCount: bomLines.length,
        bomTotalQty: totalBomQty,
        bomLines,
      },
      warnings: EMPTY_WARNINGS,
    });

    // Completion Gates
    const mateSolvedOk = mateProblems.length === 0 && (doc.mates?.length ?? 0) >= 1;
    gateResults.push({
      gateId: 'mate_solved',
      description: 'Assembly mate solved cleanly with 0 solver problems.',
      required: true,
      passed: mateSolvedOk,
      detail: mateSolvedOk ? `Mate ${mateId} solved cleanly.` : `Mate solver reported ${mateProblems.length} problem(s).`,
      metrics: { mateId, problemCount: mateProblems.length },
    });

    const zeroInterfOk = !interferenceReport.hasInterference && interferenceReport.interferingPairCount === 0;
    gateResults.push({
      gateId: 'zero_interference',
      description: 'Zero volumetric interference between all assembly occurrences.',
      required: true,
      passed: zeroInterfOk,
      detail: zeroInterfOk
        ? `0 interfering pairs across ${worldBreps.length} occurrences.`
        : `Detected ${interferenceReport.interferingPairCount} interfering pair(s).`,
      metrics: { interferingPairCount: interferenceReport.interferingPairCount },
    });

    const bomOk = bomLines.length >= 1 && totalBomQty >= 1;
    gateResults.push({
      gateId: 'bom_complete',
      description: 'BOM generated containing assembly component lines.',
      required: true,
      passed: bomOk,
      detail: `BOM generated with ${bomLines.length} line(s), total qty=${totalBomQty}.`,
      metrics: { bomLineCount: bomLines.length, bomTotalQty: totalBomQty },
    });

    const failedGate = gateResults.find((g) => g.required && !g.passed);
    if (failedGate) {
      return {
        ok: false,
        doc: initialDoc,
        resolvedReferences,
        stepReceipts,
        gateResults,
        refusal: {
          code: 'COMPLETION_GATE_FAILED',
          message: `Completion gate "${failedGate.gateId}" failed: ${failedGate.detail}`,
          details: { gateId: failedGate.gateId, metrics: failedGate.metrics },
        },
      };
    }

    return {
      ok: true,
      doc,
      resolvedReferences,
      stepReceipts,
      gateResults,
      summary: {
        insertedOccurrenceId: insertedId,
        mateId,
        interferingPairCount: interferenceReport.interferingPairCount,
        bomLineCount: bomLines.length,
        bomTotalQty: totalBomQty,
      },
      refusal: null,
    };
  },
};

const BRACKET_CREATE_AND_DRAWING_WORKFLOW: WorkflowActionDefinition = {
  id: 'bracket_create_and_drawing',
  name: 'Parameterized Bracket Create & Manufacturing Drawing',
  description:
    'Create a parameterized mounting plate or L-bracket with corner bolt holes, validate strict B-Rep topology, resolve semantic mounting/bolt features, and generate an orthographic drawing sheet layout.',
  category: 'drawing',
  parameters: [
    { name: 'style', kind: 'enum', description: 'Bracket geometry style.', default: 'l_bracket', enum: ['l_bracket', 'plate'] },
    { name: 'width', kind: 'length_mm', description: 'Base plate width (X) in mm.', default: 80, minimum: 20, maximum: 500, unit: 'mm' },
    { name: 'depth', kind: 'length_mm', description: 'Base plate depth (Y) in mm.', default: 50, minimum: 20, maximum: 500, unit: 'mm' },
    { name: 'thickness', kind: 'length_mm', description: 'Wall/plate thickness in mm.', default: 8, minimum: 2, maximum: 50, unit: 'mm' },
    { name: 'flangeHeight', kind: 'length_mm', description: 'Vertical flange height (Z) in mm for l_bracket.', default: 40, minimum: 12, maximum: 300, unit: 'mm' },
    { name: 'holeDiameter', kind: 'length_mm', description: 'Mounting bolt hole diameter in mm.', default: 6, minimum: 2, maximum: 30, unit: 'mm' },
    { name: 'holeInset', kind: 'length_mm', description: 'Center inset from bracket outer edges in mm.', default: 12, minimum: 4, maximum: 100, unit: 'mm' },
    { name: 'sheetSize', kind: 'enum', description: 'Drawing sheet size.', default: 'A4', enum: ['A4', 'A3'] },
    { name: 'replaceDocument', kind: 'boolean', description: 'Explicit opt-in to replace an existing non-empty document (default false).', default: false },
  ],
  semanticInputs: [
    {
      name: 'mountingFace',
      description: 'Primary bracket mounting datum face (default mountingFace / -Z base face).',
      defaultQuery: 'mountingFace',
      allowedQueries: ['mountingFace', 'bottomPlanarFace', 'topPlanarFace', 'largestPlanarFace', 'namedFace', 'explicitFace'],
    },
    {
      name: 'boltHoles',
      description: 'Mounting bolt hole pattern on the bracket (default boltHolePattern).',
      defaultQuery: 'boltHolePattern',
      allowedQueries: ['boltHolePattern', 'cylindricalBore', 'namedFace'],
    },
  ],
  steps: [
    { id: 'create_bracket_solid', commandId: 'sketch.rectangle+extrude+hole', description: 'Create parameterized bracket solid with mounting holes.' },
    { id: 'validate_geometry', commandId: 'engine.check_brep', description: 'Validate strict manifold B-Rep topology and mass properties.' },
    {
      id: 'resolve_semantic_features',
      commandId: 'semantic.resolve',
      description: 'Resolve mountingFace and boltHoles semantic references against the bracket B-Rep.',
      usesSemanticInputs: ['mountingFace', 'boltHoles'],
    },
    { id: 'generate_drawing_sheet', commandId: 'drawing.project_and_layout', description: 'Project orthographic/iso views and compute drawing sheet layout.' },
  ],
  completionGates: [
    { id: 'geometry_valid', description: 'Bracket B-Rep passes strict manifold check with positive volume.', required: true },
    { id: 'semantic_features_resolved', description: 'Mounting face and bolt hole pattern resolved unambiguously.', required: true },
    { id: 'drawing_sheet_ready', description: 'Orthographic views projected and laid out cleanly on sheet.', required: true },
  ],
  execute: ({ initialDoc, parameters, semanticInputs, commandRegistry }) => {
    const stepReceipts: WorkflowStepReceipt[] = [];
    const resolvedReferences: Record<string, WorkflowResolvedSemanticReference> = {};
    const gateResults: WorkflowGateResult[] = [];

    const style = String(parameters.style) as 'l_bracket' | 'plate';
    const width = Number(parameters.width);
    const depth = Number(parameters.depth);
    const thickness = Number(parameters.thickness);
    const flangeHeight = Number(parameters.flangeHeight);
    const holeD = Number(parameters.holeDiameter);
    const holeInset = Number(parameters.holeInset);
    const sheetSize = String(parameters.sheetSize) as 'A4' | 'A3';
    const replaceDocument = Boolean(parameters.replaceDocument);

    if (isNonEmptyDocument(initialDoc) && !replaceDocument) {
      const refusal: WorkflowActionRefusal = {
        code: 'NON_EMPTY_DOCUMENT',
        message: `Workflow "bracket_create_and_drawing" creates a new root solid and refuses to overwrite a non-empty document (${initialDoc.nodes.length} nodes, ${initialDoc.instances?.length ?? 0} instances). Pass parameters.replaceDocument=true to replace explicitly.`,
        details: { nodeCount: initialDoc.nodes.length, instanceCount: initialDoc.instances?.length ?? 0 },
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }

    // Cross-parameter geometric domain checks
    if (holeInset < holeD / 2 + 1) {
      const refusal: WorkflowActionRefusal = {
        code: 'INVALID_WORKFLOW_PARAMS',
        message: `holeInset (${holeInset} mm) must be >= holeDiameter/2 + 1 (${r3(holeD / 2 + 1)} mm) so holes do not break outer edges.`,
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    if (holeInset * 2 + holeD > width - 2) {
      const refusal: WorkflowActionRefusal = {
        code: 'INVALID_WORKFLOW_PARAMS',
        message: `holeInset (${holeInset} mm) and holeDiameter (${holeD} mm) do not fit across bracket width=${width} mm.`,
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    if (style === 'plate' && holeInset * 2 + holeD > depth - 2) {
      const refusal: WorkflowActionRefusal = {
        code: 'INVALID_WORKFLOW_PARAMS',
        message: `holeInset (${holeInset} mm) and holeDiameter (${holeD} mm) do not fit across plate depth=${depth} mm.`,
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    if (style === 'l_bracket' && (flangeHeight <= thickness + 2 || holeInset + holeD / 2 > depth - thickness - 1)) {
      const refusal: WorkflowActionRefusal = {
        code: 'INVALID_WORKFLOW_PARAMS',
        message: `L-bracket flangeHeight (${flangeHeight} mm) must exceed thickness+2 and base holes must clear the vertical flange (depth - thickness - 1 = ${r3(depth - thickness - 1)} mm).`,
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }

    // Step 1: create_bracket_solid
    const baseBuilt = buildBoxDoc(commandRegistry, width, depth, thickness);
    if (!baseBuilt.ok) {
      stepReceipts.push({
        stepIndex: 0,
        stepId: 'create_bracket_solid',
        commandId: 'sketch.rectangle+extrude+hole',
        ok: false,
        summary: baseBuilt.refusal.message,
        warnings: EMPTY_WARNINGS,
        refusal: baseBuilt.refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal: baseBuilt.refusal };
    }
    let doc = baseBuilt.doc;
    let bodyNodeIdx = doc.nodes.length - 1;

    if (style === 'l_bracket') {
      // Vertical flange along +Y back edge: y in [depth/2 - thickness, depth/2], z in [thickness/2, flangeHeight]
      const flangeSk: SketchNode = {
        kind: 'sketch',
        profile: 'rectangle',
        min: [-width / 2, depth / 2 - thickness],
        max: [width / 2, depth / 2],
        plane: { origin: [0, 0, thickness * 0.5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      };
      const withFlangeSk = withNode(doc, flangeSk);
      const flangeSkIdx = withFlangeSk.nodes.length - 1;
      const withFlangeExt = withNode(withFlangeSk, {
        kind: 'extrude',
        sketch: flangeSkIdx,
        height: flangeHeight - thickness * 0.5,
      });
      const flangeExtIdx = withFlangeExt.nodes.length - 1;
      doc = withNode(withFlangeExt, {
        kind: 'union',
        left: { node: bodyNodeIdx, side: 'solid' },
        right: { node: flangeExtIdx, side: 'solid' },
      });
      bodyNodeIdx = doc.nodes.length - 1;
    }

    // Drill 2 mounting holes (front row for L-bracket; 4 corners for flat plate)
    const holeCoords: readonly [number, number][] = style === 'l_bracket'
      ? [
          [-width / 2 + holeInset, -depth / 2 + holeInset],
          [width / 2 - holeInset, -depth / 2 + holeInset],
        ]
      : [
          [-width / 2 + holeInset, -depth / 2 + holeInset],
          [width / 2 - holeInset, -depth / 2 + holeInset],
          [-width / 2 + holeInset, depth / 2 - holeInset],
          [width / 2 - holeInset, depth / 2 - holeInset],
        ];
    for (const [hx, hy] of holeCoords) {
      const holeSk: SketchNode = {
        kind: 'sketch',
        profile: 'circle',
        center: [hx, hy],
        radius: holeD / 2,
        plane: { origin: [0, 0, -1], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      };
      const withSk = withNode(doc, holeSk);
      const skIdx = withSk.nodes.length - 1;
      const withCyl = withNode(withSk, { kind: 'extrude', sketch: skIdx, height: thickness + 2 });
      const cylIdx = withCyl.nodes.length - 1;
      doc = withNode(withCyl, {
        kind: 'difference',
        parent: { node: bodyNodeIdx, side: 'solid' },
        tool: { node: cylIdx, side: 'solid' },
      });
      bodyNodeIdx = doc.nodes.length - 1;
    }

    stepReceipts.push({
      stepIndex: 0,
      stepId: 'create_bracket_solid',
      commandId: 'sketch.rectangle+extrude+hole',
      ok: true,
      summary: `Created ${style} bracket (${width}x${depth}x${style === 'l_bracket' ? flangeHeight : thickness} mm, t=${thickness} mm, ${holeCoords.length}x Ø${holeD} mm holes).`,
      metrics: { style, width, depth, thickness, holeCount: holeCoords.length, holeDiameter: holeD },
      warnings: EMPTY_WARNINGS,
    });

    // Step 2: validate_geometry
    const ev = evaluateDoc(doc, 0, 8, false);
    const breps = partBreps(doc);
    const brepChecks = breps.map((e) => checkBrep(e.brep, { strict: true }));
    const strictValid = ev.ok && breps.length === 1 && brepChecks.every((c) => c.valid);
    const body = ev.ok ? ev.bodies[0] : undefined;
    const volumeMm3 = body?.volume ?? 0;
    const surfaceAreaMm2 = breps[0] ? r3(brepSurfaceArea(breps[0].brep)) : 0;
    const boundaryEdges = body ? countOpenBoundaryEdges(body) : -1;
    stepReceipts.push({
      stepIndex: 1,
      stepId: 'validate_geometry',
      commandId: 'engine.check_brep',
      ok: strictValid && volumeMm3 > 0 && boundaryEdges === 0,
      summary: strictValid
        ? `Strict B-Rep valid (volume=${r3(volumeMm3)} mm³, area=${surfaceAreaMm2} mm², 0 boundary edges).`
        : 'Bracket B-Rep failed strict topology validation.',
      metrics: { strictValid, bodyCount: breps.length, volumeMm3: r3(volumeMm3), surfaceAreaMm2, boundaryEdges },
      warnings: EMPTY_WARNINGS,
    });

    // Step 3: resolve_semantic_features
    const mountRes = resolveWorkflowSemanticReference(doc, 'mountingFace', semanticInputs.mountingFace, {
      defaultQuery: 'mountingFace',
      part: 'base',
      allowedQueries: BRACKET_CREATE_AND_DRAWING_WORKFLOW.semanticInputs[0].allowedQueries,
    });
    if (!mountRes.ok) {
      const refusal: WorkflowActionRefusal = {
        code: mountRes.code,
        message: mountRes.message,
        candidates: mountRes.candidates,
        ...(mountRes.suggestions ? { suggestions: mountRes.suggestions } : {}),
      };
      stepReceipts.push({
        stepIndex: 2,
        stepId: 'resolve_semantic_features',
        commandId: 'semantic.resolve',
        ok: false,
        summary: mountRes.message,
        metrics: { inputName: 'mountingFace', candidateCount: mountRes.candidates.length },
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    resolvedReferences.mountingFace = mountRes.resolved;

    const holesRes = resolveWorkflowSemanticReference(doc, 'boltHoles', semanticInputs.boltHoles, {
      defaultQuery: 'boltHolePattern',
      part: 'base',
      allowedQueries: BRACKET_CREATE_AND_DRAWING_WORKFLOW.semanticInputs[1].allowedQueries,
    });
    if (!holesRes.ok) {
      const refusal: WorkflowActionRefusal = {
        code: holesRes.code,
        message: holesRes.message,
        candidates: holesRes.candidates,
        ...(holesRes.suggestions ? { suggestions: holesRes.suggestions } : {}),
      };
      stepReceipts.push({
        stepIndex: 2,
        stepId: 'resolve_semantic_features',
        commandId: 'semantic.resolve',
        ok: false,
        summary: holesRes.message,
        metrics: { inputName: 'boltHoles', candidateCount: holesRes.candidates.length },
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    resolvedReferences.boltHoles = holesRes.resolved;
    stepReceipts.push({
      stepIndex: 2,
      stepId: 'resolve_semantic_features',
      commandId: 'semantic.resolve',
      ok: true,
      summary: `Resolved mountingFace=${mountRes.resolved.faceId} and boltHoles=${holesRes.resolved.faceId}.`,
      metrics: {
        mountingFace: mountRes.resolved.faceId,
        boltHoles: holesRes.resolved.faceId,
        boltHoleCount: holesRes.resolved.count ?? 1,
      },
      warnings: EMPTY_WARNINGS,
    });

    // Step 4: generate_drawing_sheet
    const projected = projectViews(breps.map((b) => b.brep), undefined, { views: ['front', 'top', 'right', 'iso'] });
    if (!projected.ok) {
      const refusal: WorkflowActionRefusal = {
        code: 'DRAWING_PROJECTION_FAILED',
        message: projected.error,
      };
      stepReceipts.push({
        stepIndex: 3,
        stepId: 'generate_drawing_sheet',
        commandId: 'drawing.project_and_layout',
        ok: false,
        summary: projected.error,
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    const baseSettings: DrawingSettings = {
      sheet: sheetSize,
      projection: 'third',
      hidden: true,
      dimensions: [],
      views: ['front', 'top', 'right', 'iso'],
      title: `${style === 'l_bracket' ? 'L-Bracket' : 'Mounting Plate'} ${width}x${depth}`,
    };
    const chosen = chooseViews(projected.views, baseSettings);
    const drawingSettings: DrawingSettings = {
      ...baseSettings,
      views: chosen.views,
    };
    const sheetLayout = layoutSheet(projected.views, drawingSettings);
    doc = {
      ...doc,
      drawing: {
        ...drawingSettings,
        scale: sheetLayout.scale,
      },
    };
    stepReceipts.push({
      stepIndex: 3,
      stepId: 'generate_drawing_sheet',
      commandId: 'drawing.project_and_layout',
      ok: sheetLayout.fits,
      summary: `Projected ${chosen.views.length} views (${chosen.views.join(', ')}) on ${sheetSize} at scale ${scaleLabel(sheetLayout.scale)} (fits=${sheetLayout.fits}).`,
      metrics: {
        sheetSize,
        views: chosen.views,
        droppedViews: chosen.dropped,
        scale: sheetLayout.scale,
        scaleLabel: scaleLabel(sheetLayout.scale),
        fits: sheetLayout.fits,
      },
      warnings: EMPTY_WARNINGS,
    });

    // Completion Gates
    const geomOk = strictValid && volumeMm3 > 0 && boundaryEdges === 0;
    gateResults.push({
      gateId: 'geometry_valid',
      description: 'Bracket B-Rep passes strict manifold check with positive volume.',
      required: true,
      passed: geomOk,
      detail: geomOk ? `Watertight manifold solid (${r3(volumeMm3)} mm³).` : 'Invalid bracket geometry.',
      metrics: { volumeMm3: r3(volumeMm3), boundaryEdges },
    });
    gateResults.push({
      gateId: 'semantic_features_resolved',
      description: 'Mounting face and bolt hole pattern resolved unambiguously.',
      required: true,
      passed: true,
      detail: `mountingFace=${mountRes.resolved.faceId}, boltHoles=${holesRes.resolved.faceId}.`,
    });
    const drawingOk = chosen.views.length >= 2 && sheetLayout.fits;
    gateResults.push({
      gateId: 'drawing_sheet_ready',
      description: 'Orthographic views projected and laid out cleanly on sheet.',
      required: true,
      passed: drawingOk,
      detail: `${chosen.views.length} views on ${sheetSize} (${scaleLabel(sheetLayout.scale)}), fits=${sheetLayout.fits}.`,
      metrics: { viewCount: chosen.views.length, scale: sheetLayout.scale, fits: sheetLayout.fits },
    });

    const failedGate = gateResults.find((g) => g.required && !g.passed);
    if (failedGate) {
      return {
        ok: false,
        doc: initialDoc,
        resolvedReferences,
        stepReceipts,
        gateResults,
        refusal: {
          code: 'COMPLETION_GATE_FAILED',
          message: `Completion gate "${failedGate.gateId}" failed: ${failedGate.detail}`,
        },
      };
    }

    return {
      ok: true,
      doc,
      resolvedReferences,
      stepReceipts,
      gateResults,
      summary: {
        style,
        volumeMm3: r3(volumeMm3),
        holeCount: holeCoords.length,
        drawingSheet: sheetSize,
        drawingScale: scaleLabel(sheetLayout.scale),
        drawingViews: chosen.views,
      },
      refusal: null,
    };
  },
};

const ENCLOSURE_PRINT_READY_WORKFLOW: WorkflowActionDefinition = {
  id: 'enclosure_print_ready',
  name: 'Shelled Enclosure with Bosses & Print Readiness Check',
  description:
    'Create a parameterized open-top shelled electronics enclosure with 4 internal mounting bosses, verify strict watertight B-Rep topology and minimum wall thickness, and emit a print-readiness report.',
  category: 'manufacturing',
  parameters: [
    { name: 'width', kind: 'length_mm', description: 'Outer enclosure X width in mm.', default: 90, minimum: 25, maximum: 300, unit: 'mm' },
    { name: 'depth', kind: 'length_mm', description: 'Outer enclosure Y depth in mm.', default: 60, minimum: 25, maximum: 300, unit: 'mm' },
    { name: 'height', kind: 'length_mm', description: 'Outer enclosure Z height in mm.', default: 32, minimum: 10, maximum: 200, unit: 'mm' },
    { name: 'wallThickness', kind: 'length_mm', description: 'Floor and perimeter wall thickness in mm.', default: 2.5, minimum: 1.0, maximum: 15, unit: 'mm' },
    { name: 'bossOuterDiameter', kind: 'length_mm', description: 'Internal mounting boss outer diameter in mm.', default: 8, minimum: 4, maximum: 24, unit: 'mm' },
    { name: 'bossHoleDiameter', kind: 'length_mm', description: 'Mounting boss screw pilot bore diameter in mm.', default: 3.2, minimum: 1.5, maximum: 16, unit: 'mm' },
    { name: 'bossHeight', kind: 'length_mm', description: 'Internal boss height above inner floor in mm.', default: 12, minimum: 3, maximum: 150, unit: 'mm' },
    { name: 'minPrintableWallMm', kind: 'length_mm', description: 'Minimum printable wall thickness threshold in mm.', default: 1.2, minimum: 0.4, maximum: 10, unit: 'mm' },
    { name: 'bedSizeMm', kind: 'length_mm', description: '3D printer build-plate XY/Z envelope limit in mm.', default: 220, minimum: 50, maximum: 600, unit: 'mm' },
    { name: 'replaceDocument', kind: 'boolean', description: 'Explicit opt-in to replace an existing non-empty document (default false).', default: false },
  ],
  semanticInputs: [
    {
      name: 'printBedFace',
      description: 'Flat bottom build-plate contact face (default bottomPlanarFace).',
      defaultQuery: 'bottomPlanarFace',
      allowedQueries: ['bottomPlanarFace', 'mountingFace', 'largestPlanarFace', 'namedFace', 'explicitFace'],
    },
    {
      name: 'bossBores',
      description: 'Internal corner mounting-boss pilot hole pattern (default boltHolePattern).',
      defaultQuery: 'boltHolePattern',
      allowedQueries: ['boltHolePattern', 'cylindricalBore', 'namedFace'],
    },
  ],
  steps: [
    { id: 'create_shelled_enclosure', commandId: 'sketch.rectangle+extrude+boolean', description: 'Create hollowed enclosure shell with 4 internal mounting bosses.' },
    {
      id: 'resolve_semantic_features',
      commandId: 'semantic.resolve',
      description: 'Resolve printBedFace and bossBores semantic references.',
      usesSemanticInputs: ['printBedFace', 'bossBores'],
    },
    { id: 'verify_watertight_and_walls', commandId: 'analysis.wall_thickness', description: 'Verify strict manifold B-Rep, 0 boundary edges, wall thickness, and 0 trapped cavities.' },
    { id: 'print_readiness_summary', commandId: 'print.readiness_summary', description: 'Evaluate build-plate fit and assemble print-readiness verdict.' },
  ],
  completionGates: [
    { id: 'watertight_manifold', description: 'Enclosure is a strict watertight closed manifold solid with 0 boundary edges.', required: true },
    { id: 'wall_thickness_ok', description: 'Measured thinnest wall meets or exceeds minPrintableWallMm.', required: true },
    { id: 'build_plate_fit', description: 'Enclosure bounding box fits inside the printer build envelope.', required: true },
    { id: 'no_trapped_cavities', description: 'Zero enclosed unvented trapped cavities.', required: true },
  ],
  execute: ({ initialDoc, parameters, semanticInputs, commandRegistry }) => {
    const stepReceipts: WorkflowStepReceipt[] = [];
    const resolvedReferences: Record<string, WorkflowResolvedSemanticReference> = {};
    const gateResults: WorkflowGateResult[] = [];

    const width = Number(parameters.width);
    const depth = Number(parameters.depth);
    const height = Number(parameters.height);
    const wall = Number(parameters.wallThickness);
    const bossOd = Number(parameters.bossOuterDiameter);
    const bossId = Number(parameters.bossHoleDiameter);
    const bossH = Number(parameters.bossHeight);
    const minWall = Number(parameters.minPrintableWallMm);
    const bedSize = Number(parameters.bedSizeMm);
    const replaceDocument = Boolean(parameters.replaceDocument);

    if (isNonEmptyDocument(initialDoc) && !replaceDocument) {
      const refusal: WorkflowActionRefusal = {
        code: 'NON_EMPTY_DOCUMENT',
        message: `Workflow "enclosure_print_ready" creates a new root solid and refuses to overwrite a non-empty document (${initialDoc.nodes.length} nodes, ${initialDoc.instances?.length ?? 0} instances). Pass parameters.replaceDocument=true to replace explicitly.`,
        details: { nodeCount: initialDoc.nodes.length, instanceCount: initialDoc.instances?.length ?? 0 },
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }

    // Cross-parameter geometric domain checks
    const bossClear = 2.0;
    const bossR = bossOd / 2;
    const innerW = width - 2 * wall;
    const innerD = depth - 2 * wall;
    if (innerW <= bossOd * 2 + bossClear * 3 || innerD <= bossOd * 2 + bossClear * 3) {
      const refusal: WorkflowActionRefusal = {
        code: 'INVALID_WORKFLOW_PARAMS',
        message: `Inner cavity (${r3(innerW)}x${r3(innerD)} mm) is too small to fit 4 mounting bosses of OD=${bossOd} mm.`,
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    if (bossId >= bossOd * 0.8) {
      const refusal: WorkflowActionRefusal = {
        code: 'INVALID_WORKFLOW_PARAMS',
        message: `bossHoleDiameter (${bossId} mm) must be < 0.8 * bossOuterDiameter (${r3(bossOd * 0.8)} mm) to leave printable boss wall.`,
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    if (bossH > height - wall) {
      const refusal: WorkflowActionRefusal = {
        code: 'INVALID_WORKFLOW_PARAMS',
        message: `bossHeight (${bossH} mm) must be <= inner enclosure height (${r3(height - wall)} mm).`,
      };
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }

    // Step 1: create_shelled_enclosure (outer solid - open-top cavity + 4 hollow bosses seated into floor)
    const outerBuilt = buildBoxDoc(commandRegistry, width, depth, height);
    if (!outerBuilt.ok) {
      stepReceipts.push({
        stepIndex: 0,
        stepId: 'create_shelled_enclosure',
        commandId: 'sketch.rectangle+extrude+boolean',
        ok: false,
        summary: outerBuilt.refusal.message,
        warnings: EMPTY_WARNINGS,
        refusal: outerBuilt.refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal: outerBuilt.refusal };
    }
    let doc = outerBuilt.doc;
    let bodyIdx = doc.nodes.length - 1;

    const cavSk: SketchNode = {
      kind: 'sketch',
      profile: 'rectangle',
      min: [-innerW / 2, -innerD / 2],
      max: [innerW / 2, innerD / 2],
      plane: { origin: [0, 0, wall], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    };
    const withCavSk = withNode(doc, cavSk);
    const cavSkIdx = withCavSk.nodes.length - 1;
    const withCavExt = withNode(withCavSk, { kind: 'extrude', sketch: cavSkIdx, height: height - wall + 2 });
    const cavExtIdx = withCavExt.nodes.length - 1;
    doc = withNode(withCavExt, {
      kind: 'difference',
      parent: { node: bodyIdx, side: 'solid' },
      tool: { node: cavExtIdx, side: 'solid' },
    });
    bodyIdx = doc.nodes.length - 1;

    // 4 internal corner bosses embedded cleanly into the inner floor (z0 = wall * 0.5, never piercing z=0)
    const bx = innerW / 2 - bossR - bossClear;
    const by = innerD / 2 - bossR - bossClear;
    const bossCoords: readonly [number, number][] = [
      [-bx, -by],
      [bx, -by],
      [-bx, by],
      [bx, by],
    ];
    const bossZ0 = wall * 0.5;
    const bossTotalH = bossH + (wall - bossZ0);
    for (const [cx, cy] of bossCoords) {
      const bossSk: SketchNode = {
        kind: 'sketch',
        profile: 'circle',
        center: [cx, cy],
        radius: bossR,
        holes: [[{ kind: 'arc', start: [cx + bossId / 2, cy], center: [cx, cy], direction: 'ccw' }]],
        plane: { origin: [0, 0, bossZ0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      };
      const withBSk = withNode(doc, bossSk);
      const bSkIdx = withBSk.nodes.length - 1;
      const withBExt = withNode(withBSk, { kind: 'extrude', sketch: bSkIdx, height: bossTotalH });
      const bExtIdx = withBExt.nodes.length - 1;
      doc = withNode(withBExt, {
        kind: 'union',
        left: { node: bodyIdx, side: 'solid' },
        right: { node: bExtIdx, side: 'solid' },
      });
      bodyIdx = doc.nodes.length - 1;
    }

    stepReceipts.push({
      stepIndex: 0,
      stepId: 'create_shelled_enclosure',
      commandId: 'sketch.rectangle+extrude+boolean',
      ok: true,
      summary: `Created ${width}x${depth}x${height} mm shelled enclosure (wall=${wall} mm, 4 bosses OD=${bossOd} mm / ID=${bossId} mm / H=${bossH} mm).`,
      metrics: { width, depth, height, wallThickness: wall, bossCount: 4, bossOuterDiameter: bossOd, bossHoleDiameter: bossId },
      warnings: EMPTY_WARNINGS,
    });

    // Step 2: resolve_semantic_features
    const bedFaceRes = resolveWorkflowSemanticReference(doc, 'printBedFace', semanticInputs.printBedFace, {
      defaultQuery: 'bottomPlanarFace',
      part: 'base',
      allowedQueries: ENCLOSURE_PRINT_READY_WORKFLOW.semanticInputs[0].allowedQueries,
    });
    if (!bedFaceRes.ok) {
      const refusal: WorkflowActionRefusal = {
        code: bedFaceRes.code,
        message: bedFaceRes.message,
        candidates: bedFaceRes.candidates,
        ...(bedFaceRes.suggestions ? { suggestions: bedFaceRes.suggestions } : {}),
      };
      stepReceipts.push({
        stepIndex: 1,
        stepId: 'resolve_semantic_features',
        commandId: 'semantic.resolve',
        ok: false,
        summary: bedFaceRes.message,
        metrics: { inputName: 'printBedFace', candidateCount: bedFaceRes.candidates.length },
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    resolvedReferences.printBedFace = bedFaceRes.resolved;

    const bossBoresRes = resolveWorkflowSemanticReference(doc, 'bossBores', semanticInputs.bossBores, {
      defaultQuery: 'boltHolePattern',
      part: 'base',
      allowedQueries: ENCLOSURE_PRINT_READY_WORKFLOW.semanticInputs[1].allowedQueries,
    });
    if (!bossBoresRes.ok) {
      const refusal: WorkflowActionRefusal = {
        code: bossBoresRes.code,
        message: bossBoresRes.message,
        candidates: bossBoresRes.candidates,
        ...(bossBoresRes.suggestions ? { suggestions: bossBoresRes.suggestions } : {}),
      };
      stepReceipts.push({
        stepIndex: 1,
        stepId: 'resolve_semantic_features',
        commandId: 'semantic.resolve',
        ok: false,
        summary: bossBoresRes.message,
        metrics: { inputName: 'bossBores', candidateCount: bossBoresRes.candidates.length },
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      return { ok: false, doc: initialDoc, resolvedReferences, stepReceipts, gateResults, refusal };
    }
    resolvedReferences.bossBores = bossBoresRes.resolved;
    stepReceipts.push({
      stepIndex: 1,
      stepId: 'resolve_semantic_features',
      commandId: 'semantic.resolve',
      ok: true,
      summary: `Resolved printBedFace=${bedFaceRes.resolved.faceId} (${r3(bedFaceRes.resolved.areaMm2 ?? 0)} mm²) and bossBores=${bossBoresRes.resolved.faceId}.`,
      metrics: {
        printBedFace: bedFaceRes.resolved.faceId,
        bedContactAreaMm2: r3(bedFaceRes.resolved.areaMm2 ?? 0),
        bossBores: bossBoresRes.resolved.faceId,
      },
      warnings: EMPTY_WARNINGS,
    });

    // Step 3: verify_watertight_and_walls
    const ev = evaluateDoc(doc, 0, 8, false);
    const breps = partBreps(doc);
    const strictValid = ev.ok && breps.length === 1 && breps.every((e) => checkBrep(e.brep, { strict: true }).valid);
    const openShells = breps.reduce((acc, e) => acc + e.brep.shells.filter((s) => !s.closed).length, 0);
    const body = ev.ok ? ev.bodies[0] : undefined;
    const boundaryEdges = body ? countOpenBoundaryEdges(body) : -1;
    const wallReport = body ? wallThickness(body, minWall) : { thinnest: null };
    const thinnestWallMm = typeof wallReport.thinnest === 'number' ? wallReport.thinnest : null;
    const trappedCavities = body ? cavitiesOf(body.mesh) : -1;
    const volumeMm3 = body?.volume ?? 0;

    stepReceipts.push({
      stepIndex: 2,
      stepId: 'verify_watertight_and_walls',
      commandId: 'analysis.wall_thickness',
      ok: strictValid && boundaryEdges === 0 && openShells === 0,
      summary: `Watertight=${strictValid && boundaryEdges === 0}, openShells=${openShells}, thinnestWall=${thinnestWallMm ?? 'n/a'} mm (min ${minWall} mm), trappedCavities=${trappedCavities}.`,
      metrics: {
        strictValid,
        boundaryEdges,
        openShells,
        thinnestWallMm,
        minPrintableWallMm: minWall,
        trappedCavities,
        volumeMm3: r3(volumeMm3),
      },
      warnings: EMPTY_WARNINGS,
    });

    // Step 4: print_readiness_summary
    const bmin = body?.mesh.bounds.min ?? [0, 0, 0];
    const bmax = body?.mesh.bounds.max ?? [0, 0, 0];
    const extX = r3(bmax[0] - bmin[0]);
    const extY = r3(bmax[1] - bmin[1]);
    const extZ = r3(bmax[2] - bmin[2]);
    const fitsBed = extX <= bedSize && extY <= bedSize && extZ <= bedSize;
    const printReady =
      strictValid &&
      boundaryEdges === 0 &&
      openShells === 0 &&
      thinnestWallMm !== null &&
      thinnestWallMm >= minWall - 1e-3 &&
      fitsBed &&
      trappedCavities === 0;
    stepReceipts.push({
      stepIndex: 3,
      stepId: 'print_readiness_summary',
      commandId: 'print.readiness_summary',
      ok: printReady,
      summary: `Print ready=${printReady}; bbox=${extX}x${extY}x${extZ} mm (bed <= ${bedSize} mm), bedContact=${r3(bedFaceRes.resolved.areaMm2 ?? 0)} mm².`,
      metrics: {
        printReady,
        extentsMm: [extX, extY, extZ],
        bedSizeMm: bedSize,
        fitsBed,
        bedContactAreaMm2: r3(bedFaceRes.resolved.areaMm2 ?? 0),
      },
      warnings: EMPTY_WARNINGS,
    });

    // Completion Gates
    const watertightOk = strictValid && boundaryEdges === 0 && openShells === 0;
    gateResults.push({
      gateId: 'watertight_manifold',
      description: 'Enclosure is a strict watertight closed manifold solid with 0 boundary edges.',
      required: true,
      passed: watertightOk,
      detail: watertightOk ? 'Strict watertight manifold solid (0 open shells, 0 boundary edges).' : 'Not watertight.',
      metrics: { strictValid, openShells, boundaryEdges },
    });

    const wallOk = thinnestWallMm !== null && thinnestWallMm >= minWall - 1e-3;
    gateResults.push({
      gateId: 'wall_thickness_ok',
      description: 'Measured thinnest wall meets or exceeds minPrintableWallMm.',
      required: true,
      passed: wallOk,
      detail: `Thinnest wall ${thinnestWallMm ?? 'null'} mm vs min ${minWall} mm.`,
      metrics: { thinnestWallMm, minPrintableWallMm: minWall },
    });

    gateResults.push({
      gateId: 'build_plate_fit',
      description: 'Enclosure bounding box fits inside the printer build envelope.',
      required: true,
      passed: fitsBed,
      detail: `Extents ${extX}x${extY}x${extZ} mm vs ${bedSize} mm build cube.`,
      metrics: { extentsMm: [extX, extY, extZ], bedSizeMm: bedSize },
    });

    const cavityOk = trappedCavities === 0;
    gateResults.push({
      gateId: 'no_trapped_cavities',
      description: 'Zero enclosed unvented trapped cavities.',
      required: true,
      passed: cavityOk,
      detail: `Trapped cavities: ${trappedCavities}.`,
      metrics: { trappedCavities },
    });

    const failedGate = gateResults.find((g) => g.required && !g.passed);
    if (failedGate) {
      return {
        ok: false,
        doc: initialDoc,
        resolvedReferences,
        stepReceipts,
        gateResults,
        refusal: {
          code: 'COMPLETION_GATE_FAILED',
          message: `Completion gate "${failedGate.gateId}" failed: ${failedGate.detail}`,
          details: { gateId: failedGate.gateId, metrics: failedGate.metrics },
        },
      };
    }

    return {
      ok: true,
      doc,
      resolvedReferences,
      stepReceipts,
      gateResults,
      summary: {
        printReady: true,
        volumeMm3: r3(volumeMm3),
        thinnestWallMm,
        extentsMm: [extX, extY, extZ],
        bedContactAreaMm2: r3(bedFaceRes.resolved.areaMm2 ?? 0),
        trappedCavities,
      },
      refusal: null,
    };
  },
};

// ---------------------------------------------------------------------------
// Workflow Action Registry & Top-Level Entrypoints
// ---------------------------------------------------------------------------

function toSchema(def: WorkflowActionDefinition): WorkflowActionSchema {
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    category: def.category,
    parameters: def.parameters,
    semanticInputs: def.semanticInputs,
    steps: def.steps,
    completionGates: def.completionGates,
  };
}

/** Registry for named, parameterized end-to-end CAD workflow actions. */
export class WorkflowActionRegistry {
  private readonly workflows = new Map<string, WorkflowActionDefinition>();

  register(def: WorkflowActionDefinition, options: WorkflowRegisterOptions = {}): void {
    const id = def.id.trim();
    if (!id) throw new Error('WorkflowActionDefinition requires a non-empty id.');
    const allowOverwrite = options.overwrite === true || options.replace === true;
    if (this.workflows.has(id) && !allowOverwrite) {
      throw new Error(
        `Workflow action "${id}" is already registered. Pass { overwrite: true } to replace it explicitly.`,
      );
    }
    this.workflows.set(id, def);
  }

  has(id: string): boolean {
    return this.workflows.has(id);
  }

  get(id: string): WorkflowActionDefinition | undefined {
    return this.workflows.get(id);
  }

  list(): readonly WorkflowActionSchema[] {
    return [...this.workflows.values()].map(toSchema);
  }

  getSchema(id: string): WorkflowActionSchema | null {
    const def = this.workflows.get(id);
    return def ? toSchema(def) : null;
  }

  run(doc: StudioDoc, workflowId: string, inputs: WorkflowRunInputs = {}): WorkflowExecutionReceipt {
    const initialDoc = doc ?? emptyDoc();
    const dryRun = inputs.dryRun === true;
    const revisionBefore = revisionOf(initialDoc);
    const def = this.workflows.get(workflowId);
    if (!def) {
      const known = [...this.workflows.keys()];
      const suggestion = suggestClosestIdentifier(workflowId, known);
      return {
        workflowId,
        workflowName: workflowId,
        ok: false,
        dryRun,
        rolledBack: true,
        revisionBefore,
        revisionAfter: revisionBefore,
        parameters: {},
        resolvedReferences: {},
        stepReceipts: [],
        gateResults: [],
        doc: initialDoc,
        refusal: {
          code: 'UNKNOWN_WORKFLOW',
          message: `Unknown workflow action "${workflowId}"${suggestion ? ` (did you mean "${suggestion}"?)` : ''}.`,
          suggestions: suggestion ? [suggestion] : known,
        },
      };
    }

    const validatedParams = validateWorkflowParameters(def, inputs.parameters);
    if (!validatedParams.ok) {
      return {
        workflowId: def.id,
        workflowName: def.name,
        ok: false,
        dryRun,
        rolledBack: true,
        revisionBefore,
        revisionAfter: revisionBefore,
        parameters: {},
        resolvedReferences: {},
        stepReceipts: [],
        gateResults: [],
        doc: initialDoc,
        refusal: validatedParams.refusal,
      };
    }

    // Validate semantic input keys against workflow schema
    const knownSemanticKeys = def.semanticInputs.map((s) => s.name);
    const semanticInputMap = inputs.semanticInputs ?? {};
    for (const key of Object.keys(semanticInputMap)) {
      if (!knownSemanticKeys.includes(key)) {
        const suggestion = suggestClosestIdentifier(key, knownSemanticKeys);
        return {
          workflowId: def.id,
          workflowName: def.name,
          ok: false,
          dryRun,
          rolledBack: true,
          revisionBefore,
          revisionAfter: revisionBefore,
          parameters: validatedParams.values,
          resolvedReferences: {},
          stepReceipts: [],
          gateResults: [],
          doc: initialDoc,
          refusal: {
            code: 'INVALID_SEMANTIC_INPUT_KEY',
            message: `Unknown semantic input "${key}" on workflow "${def.id}"${suggestion ? ` (did you mean "${suggestion}"?)` : ''}.`,
            suggestions: suggestion ? [suggestion] : knownSemanticKeys,
          },
        };
      }
    }

    const commandRegistry = inputs.registry ?? cadCommandRegistry;
    const out = def.execute({
      initialDoc,
      parameters: validatedParams.values,
      semanticInputs: semanticInputMap,
      commandRegistry,
      dryRun,
    });

    if (!out.ok) {
      return {
        workflowId: def.id,
        workflowName: def.name,
        ok: false,
        dryRun,
        rolledBack: true,
        revisionBefore,
        revisionAfter: revisionBefore,
        parameters: validatedParams.values,
        resolvedReferences: out.resolvedReferences,
        stepReceipts: out.stepReceipts,
        gateResults: out.gateResults,
        doc: initialDoc,
        refusal: out.refusal,
      };
    }

    const finalDoc = dryRun ? initialDoc : out.doc;
    return {
      workflowId: def.id,
      workflowName: def.name,
      ok: true,
      dryRun,
      rolledBack: false,
      revisionBefore,
      revisionAfter: revisionOf(finalDoc),
      parameters: validatedParams.values,
      resolvedReferences: out.resolvedReferences,
      stepReceipts: out.stepReceipts,
      gateResults: out.gateResults,
      ...(out.summary ? { summary: out.summary } : {}),
      doc: finalDoc,
      refusal: null,
    };
  }
}

/** Create a fresh `WorkflowActionRegistry` preloaded with all built-in end-to-end workflows. */
export function createDefaultWorkflowActionRegistry(): WorkflowActionRegistry {
  const reg = new WorkflowActionRegistry();
  reg.register(ASSEMBLY_INSERT_MATE_CHECK_WORKFLOW);
  reg.register(BRACKET_CREATE_AND_DRAWING_WORKFLOW);
  reg.register(ENCLOSURE_PRINT_READY_WORKFLOW);
  return reg;
}

/** Shared singleton `WorkflowActionRegistry` used across SDK, CLI, and MCP agent surfaces. */
export const workflowActionRegistry: WorkflowActionRegistry = createDefaultWorkflowActionRegistry();

/** List all registered named workflow actions with their full declarative schemas. */
export function listWorkflowActions(
  registry: WorkflowActionRegistry = workflowActionRegistry,
): readonly WorkflowActionSchema[] {
  return registry.list();
}

/** Retrieve the full declarative schema of a named workflow action, or `null` if unknown. */
export function getWorkflowActionSchema(
  workflowId: string,
  registry: WorkflowActionRegistry = workflowActionRegistry,
): WorkflowActionSchema | null {
  return registry.getSchema(workflowId);
}

/** Execute a named workflow action in a single call and return its full structured execution receipt. */
export function runWorkflowAction(
  doc: StudioDoc,
  workflowId: string,
  inputs: WorkflowRunInputs = {},
  registry: WorkflowActionRegistry = workflowActionRegistry,
): WorkflowExecutionReceipt {
  return registry.run(doc, workflowId, inputs);
}
