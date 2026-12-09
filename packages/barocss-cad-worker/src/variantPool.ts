import { boundsOf } from '@barocss/cad-model/engine/bounds';
import { prefixDoc, type Dim, type ModelNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult, EvalResult } from '@barocss/cad-model/engine/evaluate';
import { withParameters } from '@barocss/cad-model/engine/parameters';
import { wallThickness, materialFact } from '@barocss/cad-model/analysis/analysis';
import { physicalTotalsOf } from '@barocss/cad-model/chat/observe';
import { withHistory } from '@barocss/cad-model/chat/proposals';
import { processProfile } from '@barocss/cad-model/library/materials';
import { EngineClient, type EngineClientOptions } from './client';
import type { CadEnginePort } from './port';

export type VariantPresetKind = 'lightweight' | 'stiff' | 'support-free' | 'balanced' | 'custom';

export interface VariantCandidateInput {
  readonly id: string;
  readonly label: string;
  readonly kind: VariantPresetKind;
  readonly tag?: string;
  /** Parameter overrides applied onto `baseDoc.parameters`. */
  readonly parameters?: Readonly<Record<string, number>>;
  /** Baseline parameter snapshot used to compute human-readable parameter diffs. */
  readonly baselineParameters?: Readonly<Record<string, number>>;
  /** Optional explicit candidate document (for structural edits or synthesized bindings). */
  readonly doc?: StudioDoc;
  /** Optional manufacturing process override for DFM checks (e.g. `'fdm'`). */
  readonly process?: string;
  /** Enable automatic conservative backoff if the candidate fails build or DFM. */
  readonly guardValidity?: boolean;
}

export interface VariantParameterDiff {
  readonly name: string;
  readonly label: string;
  readonly before: number;
  readonly after: number;
  readonly unit: string;
}

export interface VariantSpecSummary {
  readonly pass: number;
  readonly fail: number;
  readonly unknown: number;
  readonly hardFailing: number;
  readonly total: number;
  readonly status: 'pass' | 'fail' | 'unknown' | 'none';
  readonly failingIds: readonly string[];
}

export interface VariantDfmSummary {
  readonly process: string | null;
  readonly pass: number;
  readonly warn: number;
  readonly fail: number;
  readonly unknown: number;
  readonly status: 'pass' | 'warn' | 'fail' | 'unknown';
  readonly overhangAreaMm2?: number;
  readonly minWallMm?: number;
  readonly issues: readonly string[];
}

export interface VariantPhysicsSummary {
  readonly solidCount: number;
  readonly centroid: readonly [number, number, number] | null;
  readonly bbox: readonly [number, number, number] | null;
  /** Height divided by minimum base footprint span (lower is more stable against tipping). */
  readonly stabilityRatio: number | null;
  readonly minWallMm: number | null;
}

export interface VariantThumbnailSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface VariantThumbnail {
  readonly width: number;
  readonly height: number;
  readonly segments: readonly VariantThumbnailSegment[];
}

export interface VariantCandidateResult {
  readonly id: string;
  readonly label: string;
  readonly kind: VariantPresetKind;
  readonly tag?: string;
  readonly laneIndex: number;
  readonly ok: boolean;
  readonly doc: StudioDoc;
  readonly parameters: Readonly<Record<string, number>>;
  readonly paramDiffs: readonly VariantParameterDiff[];
  readonly bodies: readonly BodyResult[];
  readonly massG: number | null;
  readonly massAssumed: boolean;
  readonly massDeltaG: number | null;
  readonly massDeltaPct: number | null;
  readonly volumeMm3: number | null;
  readonly volumeDeltaMm3: number | null;
  readonly volumeDeltaPct: number | null;
  readonly spec: VariantSpecSummary;
  readonly dfm: VariantDfmSummary;
  readonly physics: VariantPhysicsSummary;
  readonly thumbnail: VariantThumbnail | null;
  readonly durationMs: number;
  readonly error?: string;
}

export interface VariantBaselineMetrics {
  readonly massG: number | null;
  readonly volumeMm3: number | null;
}

export interface VariantEvaluationBatch {
  readonly baseline: VariantBaselineMetrics;
  readonly results: readonly VariantCandidateResult[];
  readonly concurrency: number;
  readonly totalDurationMs: number;
  readonly cancelled: boolean;
}

export interface EvaluateVariantsOptions {
  readonly baseDoc: StudioDoc;
  /** Already-evaluated baseline bodies (avoids re-evaluating `baseDoc`). */
  readonly baseBodies?: readonly BodyResult[];
  readonly candidates: readonly VariantCandidateInput[];
  /** Maximum concurrent worker lanes (default: min(candidates.length, 4)). */
  readonly maxConcurrency?: number;
  readonly signal?: AbortSignal;
  /** Custom engine port factory per lane (for parallel Web Workers or tests). */
  readonly createPort?: (laneIndex: number) => CadEnginePort;
  readonly workerOptions?: EngineClientOptions;
  /** Fired progressively as each candidate finishes on its worker lane. */
  readonly onCandidateComplete?: (result: VariantCandidateResult) => void;
  /** Skip printability/DFM evaluation for ultra-fast interactive scrubbing. */
  readonly skipDfm?: boolean;
}

export interface VariantParameterBounds {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly safeMin: number;
  readonly safeMax: number;
  readonly unit: string;
  readonly source: string;
}

export interface VariantParameterEntry {
  readonly name: string;
  readonly value: number;
  readonly bounds: VariantParameterBounds;
}

export interface BuildVariantCandidatesOptions {
  readonly count?: 2 | 3 | 4;
  readonly prompt?: string;
}

interface LaneHandle {
  readonly index: number;
  evaluate(doc: StudioDoc, revision: number, signal?: AbortSignal): Promise<EvalResult | null>;
  dispose(): void;
}

type ColdBootSerializer = <T>(fn: () => Promise<T>) => Promise<T>;

function isWorkerFailure(result: EvalResult | null): boolean {
  return Boolean(result && !result.ok && result.error.title === 'Engine worker failed');
}

const DEFAULT_MAX_LANES = 4;
const THUMBNAIL_WIDTH = 152;
const THUMBNAIL_HEIGHT = 86;
const THUMBNAIL_MAX_SEGMENTS = 420;
const CURVED_EDGE_MAX_SEGMENTS = 16;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

const MIN_SAFE_WALL_MM = 1.5;
const MIN_EDGE_CLEARANCE_MM = 1.5;

function isFilletParam(name: string): boolean {
  return /(fillet|chamfer|round|bevel)/i.test(name);
}

function isCountParam(name: string): boolean {
  return /(count|qty|num_|_num|teeth|blades|copies)/i.test(name);
}

function isSpacingParam(name: string): boolean {
  return /(spacing|pitch|gap|offset|angle)/i.test(name);
}

function isHoleParam(name: string): boolean {
  return /(hole|bore|pilot|bolt|mount|slot|tap|thread|clearance)/i.test(name)
    && !isFilletParam(name)
    && !isCountParam(name);
}

function isWallParam(name: string): boolean {
  if (/(radius|rad|dia|diam|width|depth|length|height|span|spacing|pitch|count)/i.test(name)) return false;
  return /(wall|thick|shell|rib|web|t_)/i.test(name);
}

function isOuterRadiusParam(name: string): boolean {
  return /(radius|rad|dia|diam)/i.test(name)
    && !isHoleParam(name)
    && !isFilletParam(name)
    && !/(bend)/i.test(name);
}

function isEnvelopeParam(name: string): boolean {
  return /(width|depth|height|length|span|plate|size|outer|body|run|riser)/i.test(name) || isOuterRadiusParam(name);
}

export function formatVariantParamLabel(name: string): string {
  return name
    .replace(/_/g, ' ')
    .replace(/\bthickness\b/gi, 'thick')
    .replace(/\bradius\b/gi, 'R')
    .replace(/\bdiameter\b/gi, 'Ø')
    .replace(/\bwidth\b/gi, 'W')
    .replace(/\bdepth\b/gi, 'D')
    .replace(/\bheight\b/gi, 'H')
    .replace(/\blength\b/gi, 'L')
    .replace(/\b\w/g, c => c.toUpperCase())
    .trim();
}

export function computeVariantParameterDiffs(
  baseline: Readonly<Record<string, number>>,
  candidate: Readonly<Record<string, number>>,
  doc?: StudioDoc,
): VariantParameterDiff[] {
  const diffs: (VariantParameterDiff & { rel: number })[] = [];
  for (const [name, after] of Object.entries(candidate)) {
    if (typeof after !== 'number' || !Number.isFinite(after)) continue;
    const before = baseline[name];
    if (typeof before !== 'number' || !Number.isFinite(before)) continue;
    if (Math.abs(after - before) < 1e-4) continue;
    const varInput = doc?.variability?.inputs.find(input => input.name === name && input.type === 'number');
    const unit = varInput?.unit === 'deg' ? '°' : isCountParam(name) ? '' : 'mm';
    const rel = Math.abs(after - before) / Math.max(Math.abs(before), 1);
    diffs.push({
      name,
      label: formatVariantParamLabel(name),
      before: round2(before),
      after: round2(after),
      unit,
      rel,
    });
  }
  diffs.sort((a, b) => b.rel - a.rel || paramPriority(a.name) - paramPriority(b.name) || a.name.localeCompare(b.name));
  return diffs.map(({ rel: _rel, ...rest }) => rest);
}

function paramPriority(name: string): number {
  const lower = name.toLowerCase();
  if (lower === 'width' || lower === 'plate_width') return 0;
  if (lower === 'wall_thickness' || lower === 'wall' || lower === 'thickness') return 1;
  if (lower === 'fillet_radius' || lower === 'fillet') return 2;
  if (lower === 'hole_diameter' || lower === 'pilot_radius' || lower === 'hole_radius') return 3;
  if (isWallParam(lower)) return 4;
  if (isEnvelopeParam(lower)) return 5;
  if (isFilletParam(lower)) return 6;
  if (isHoleParam(lower)) return 7;
  return 10;
}

/**
 * Computes interactive slider bounds and safe-bound indicators (`safeMin` / `safeMax`)
 * derived from document requirements (`StudioDoc.requirements`), variability inputs,
 * active manufacturing process thresholds, and kernel safety floors.
 */
export function computeSafeParameterBounds(
  doc: StudioDoc,
  name: string,
  currentValue: number,
): VariantParameterBounds {
  const value = Number.isFinite(currentValue) ? currentValue : 10;
  const lower = name.toLowerCase();

  let min: number;
  let max: number;
  let step: number;
  let safeMin: number;
  let safeMax: number;
  let source = 'Kernel bounds';
  let unit = 'mm';

  if (isWallParam(lower) || isFilletParam(lower)) {
    min = Math.max(0.4, round2(value * 0.35));
    max = round2(Math.max(value * 2.5, value + 4));
    step = value <= 6 ? 0.25 : 0.5;
    safeMin = Math.max(min, isWallParam(lower) ? Math.min(value, MIN_SAFE_WALL_MM) : 0.5);
    safeMax = round2(Math.min(max, Math.max(value * 1.8, value + 2)));
  } else if (isCountParam(lower)) {
    min = Math.max(1, Math.floor(value));
    max = Math.max(min + 2, Math.ceil(value));
    step = 1;
    safeMin = Math.round(value);
    safeMax = Math.round(value);
    unit = '';
  } else if (isHoleParam(lower)) {
    min = Math.max(0.5, round2(value * 0.45));
    max = round2(Math.max(value * 2.0, value + 4));
    step = value < 6 ? 0.25 : 0.5;
    safeMin = Math.max(min, round2(value * 0.7));
    safeMax = round2(Math.min(max, value * 1.35));
  } else if (value > 0) {
    min = Math.max(1, Math.round(value * 0.4));
    max = Math.max(min + 10, Math.round(value * 2.2));
    step = value >= 20 ? 1 : 0.5;
    safeMin = Math.max(min, Math.round(value * 0.65));
    safeMax = Math.min(max, Math.round(value * 1.5));
  } else {
    const span = Math.max(10, Math.abs(value));
    min = round2(value - span);
    max = round2(value + span);
    step = 1;
    safeMin = round2(value - span * 0.5);
    safeMax = round2(value + span * 0.5);
  }

  // 1. Respect explicit variability input bounds if present.
  const varInput = doc.variability?.inputs.find(input => input.name === name && input.type === 'number');
  if (varInput) {
    if (varInput.unit === 'deg') unit = '°';
    if (typeof varInput.min === 'number' && Number.isFinite(varInput.min)) {
      safeMin = varInput.min;
      min = Math.min(min, varInput.min);
      source = 'Input range';
    }
    if (typeof varInput.max === 'number' && Number.isFinite(varInput.max)) {
      safeMax = varInput.max;
      max = Math.max(max, varInput.max);
      source = 'Input range';
    }
  }

  // 2. Respect manufacturing process minimum wall / hole thresholds when applicable.
  const profile = processProfile(doc.process);
  if (profile) {
    if (isWallParam(lower) && profile.thresholds.minWall) {
      const procMin = profile.thresholds.minWall.value;
      if (Number.isFinite(procMin) && procMin > 0) {
        safeMin = Math.max(safeMin, procMin);
        min = Math.min(min, round2(procMin * 0.6));
        source = `${profile.label} min wall`;
      }
    } else if (isHoleParam(lower) && profile.thresholds.minHoleMM) {
      const procHole = profile.thresholds.minHoleMM.value;
      const limit = lower.includes('radius') ? procHole / 2 : procHole;
      if (Number.isFinite(limit) && limit > 0) {
        safeMin = Math.max(safeMin, round2(limit));
        source = `${profile.label} min hole`;
      }
    }
  }

  // 3. Tighten safe bounds from Hard/Soft requirements (`StudioDoc.requirements`).
  for (const req of doc.requirements ?? []) {
    if ('kind' in req.check) continue;
    const { query, op, value: reqVal, min: reqMin, max: reqMax, tol } = req.check;
    const matchesWall = (query.fn === 'min_wall' || query.fn === 'radial_wall' || query.fn === 'planar_wall') && isWallParam(lower);
    const matchesX = query.fn === 'bbox' && query.axis === 'x' && /(width|length|x)/i.test(lower);
    const matchesY = query.fn === 'bbox' && query.axis === 'y' && /(depth|plate_height|y)/i.test(lower);
    const matchesZ = query.fn === 'bbox' && query.axis === 'z' && /(height|thickness|z)/i.test(lower);
    const matchesHole = query.fn === 'hole_diameter' && isHoleParam(lower);
    if (!matchesWall && !matchesX && !matchesY && !matchesZ && !matchesHole) continue;

    const scale = matchesHole && lower.includes('radius') ? 0.5 : 1;
    const t = (tol ?? 0) * scale;
    if (op === '>=' && typeof reqVal === 'number') {
      safeMin = Math.max(safeMin, round2(reqVal * scale - t));
      source = `Spec ${req.id}`;
    } else if (op === '<=' && typeof reqVal === 'number') {
      safeMax = Math.min(safeMax, round2(reqVal * scale + t));
      source = `Spec ${req.id}`;
    } else if (op === 'between' && typeof reqMin === 'number' && typeof reqMax === 'number') {
      safeMin = Math.max(safeMin, round2(reqMin * scale));
      safeMax = Math.min(safeMax, round2(reqMax * scale));
      source = `Spec ${req.id}`;
    } else if (op === '==' && typeof reqVal === 'number') {
      const target = reqVal * scale;
      const band = Math.max(t, step);
      safeMin = round2(Math.max(min, target - band));
      safeMax = round2(Math.min(max, target + band));
      source = `Spec ${req.id}`;
    }
  }

  // Ensure valid ordering: min <= safeMin <= safeMax <= max and current value stays reachable.
  min = Math.min(min, value, safeMin);
  max = Math.max(max, value, safeMax);
  if (safeMin > safeMax) {
    const mid = round2((safeMin + safeMax) / 2);
    safeMin = mid;
    safeMax = mid;
  }
  if (min === max) max = round2(min + Math.max(step * 4, 2));

  return {
    min: round2(min),
    max: round2(max),
    step,
    safeMin: round2(Math.max(min, safeMin)),
    safeMax: round2(Math.min(max, safeMax)),
    unit,
    source,
  };
}

export function isWithinSafeBounds(value: number, bounds: VariantParameterBounds): boolean {
  return Number.isFinite(value) && value >= bounds.safeMin - 1e-6 && value <= bounds.safeMax + 1e-6;
}

/**
 * Extracts prioritized parametric variables (`width`, `wall_thickness`, `fillet_radius`, `hole_diameter`, etc.)
 * from a document for canvas-native scrubbing.
 */
export function extractVariantParameters(doc: StudioDoc, limit = 6): VariantParameterEntry[] {
  const entries = Object.entries(doc.parameters ?? {})
    .filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
    .sort(([a], [b]) => paramPriority(a) - paramPriority(b) || a.localeCompare(b))
    .slice(0, Math.max(1, limit));

  return entries.map(([name, value]) => ({
    name,
    value,
    bounds: computeSafeParameterBounds(doc, name, value),
  }));
}

/**
 * If a document has no named top-level parameters yet (e.g. `starterDoc()`),
 * binds its primary numeric feature dimensions into clean top-level parameters
 * (`width`, `depth`, `thickness`, `wall_thickness`, `fillet_radius`, `hole_radius`)
 * so variants and live parameter sliders work on every CAD model.
 */
function parameterizeRawDoc(doc: StudioDoc): StudioDoc {
  if (Object.keys(doc.parameters ?? {}).length > 0) return doc;
  const parameters: Record<string, number> = {};
  const nodes: ModelNode[] = doc.nodes.map(node => {
    if (node.kind === 'sketch' && node.profile === 'rectangle' && !('width' in parameters)) {
      const [minX, minY] = node.min;
      const [maxX, maxY] = node.max;
      if (typeof minX === 'number' && typeof minY === 'number' && typeof maxX === 'number' && typeof maxY === 'number' && minX === 0 && minY === 0 && maxX > 0 && maxY > 0) {
        parameters.width = maxX;
        parameters.depth = maxY;
        return { ...node, max: [{ parameter: 'width' } as Dim, { parameter: 'depth' } as Dim] };
      }
    }
    if (node.kind === 'extrude' && typeof node.height === 'number' && node.height > 0 && !('thickness' in parameters)) {
      parameters.thickness = node.height;
      return { ...node, height: { parameter: 'thickness' } };
    }
    if (node.kind === 'shell' && typeof node.thickness === 'number' && node.thickness > 0 && !('wall_thickness' in parameters)) {
      parameters.wall_thickness = node.thickness;
      return { ...node, thickness: { parameter: 'wall_thickness' } };
    }
    if (node.kind === 'fillet' && typeof node.radius === 'number' && node.radius > 0 && !('fillet_radius' in parameters)) {
      parameters.fillet_radius = node.radius;
      return { ...node, radius: { parameter: 'fillet_radius' } };
    }
    if (node.kind === 'hole' && typeof node.radius === 'number' && node.radius > 0 && !('hole_radius' in parameters)) {
      parameters.hole_radius = node.radius;
      return { ...node, radius: { parameter: 'hole_radius' } };
    }
    return node;
  });
  if (Object.keys(parameters).length === 0) return doc;
  return prefixDoc({ ...doc, parameters, nodes }, nodes.length);
}

function clampToStep(value: number, min: number, max: number, step: number): number {
  const clamped = Math.min(max, Math.max(min, value));
  if (step <= 0) return round2(clamped);
  const snapped = Math.round(clamped / step) * step;
  return round2(Math.min(max, Math.max(min, snapped)));
}

function resolveDimRef(
  dim: Dim | undefined,
  params: Readonly<Record<string, number>>,
): { value: number; param?: string } | null {
  if (typeof dim === 'number' && Number.isFinite(dim)) return { value: dim };
  if (dim && typeof dim === 'object' && 'parameter' in dim && typeof dim.parameter === 'string') {
    const val = params[dim.parameter];
    if (typeof val === 'number' && Number.isFinite(val)) return { value: val, param: dim.parameter };
  }
  return null;
}

/**
 * Clamps a candidate parameter set against geometric clearances extracted directly from
 * `doc.nodes` (wall thickness >= 1.5 mm, concentric bore radial wall, off-center bolt-circle
 * outer flange & inner hub clearances, rectangular hole/rib containment, sweep bend ratio,
 * linear-pattern spacing clearances, and fillet/chamfer safety caps).
 */
export function clampGeometricParameterSet(
  doc: StudioDoc,
  candidateParams: Readonly<Record<string, number>>,
): Record<string, number> {
  const baseParams = doc.parameters ?? {};
  const out: Record<string, number> = { ...candidateParams };
  const boundsMap = new Map<string, VariantParameterBounds>();
  for (const [name, baseVal] of Object.entries(baseParams)) {
    if (typeof baseVal === 'number' && Number.isFinite(baseVal)) {
      boundsMap.set(name, computeSafeParameterBounds(doc, name, baseVal));
    }
  }

  const snap = (name: string, val: number): number => {
    const b = boundsMap.get(name);
    if (!b) return round2(val);
    return clampToStep(val, b.safeMin, b.safeMax, b.step);
  };

  // 1. Enforce safe bounds and minimum wall floor (>= 1.5 mm unless baseline is already thinner).
  for (const [name, rawVal] of Object.entries(out)) {
    const baseVal = baseParams[name];
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) continue;
    const isUnchangedBase = typeof baseVal === 'number' && Math.abs(rawVal - baseVal) < 1e-6;
    let clamped = isUnchangedBase ? rawVal : snap(name, rawVal);
    if (isWallParam(name) && typeof baseVal === 'number' && Number.isFinite(baseVal)) {
      const wallFloor = Math.min(baseVal, MIN_SAFE_WALL_MM);
      if (clamped < wallFloor) clamped = snap(name, wallFloor);
    }
    out[name] = clamped;
  }

  // 2. Gather circle sketches, rectangle sketches, holes, ribs, shells, sweeps, and patterns.
  type CircleRef = { nodeIndex: number; cx: number; cy: number; baseR: number; rParam?: string };
  type RectRef = { nodeIndex: number; x0: number; y0: number; baseX1: number; baseY1: number; x1Param?: string; y1Param?: string };
  type HoleRef = { cx: number; cy: number; baseR: number; rParam?: string };

  const circles: CircleRef[] = [];
  const rects: RectRef[] = [];
  const holes: HoleRef[] = [];

  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (node.kind === 'sketch' && node.profile === 'circle') {
      const cx = resolveDimRef(node.center[0], baseParams);
      const cy = resolveDimRef(node.center[1], baseParams);
      const rad = resolveDimRef(node.radius, baseParams);
      if (cx && cy && rad) {
        circles.push({ nodeIndex: i, cx: cx.value, cy: cy.value, baseR: rad.value, rParam: rad.param });
      }
    } else if (node.kind === 'sketch' && node.profile === 'rectangle') {
      const x0 = resolveDimRef(node.min[0], baseParams);
      const y0 = resolveDimRef(node.min[1], baseParams);
      const x1 = resolveDimRef(node.max[0], baseParams);
      const y1 = resolveDimRef(node.max[1], baseParams);
      if (x0 && y0 && x1 && y1) {
        rects.push({
          nodeIndex: i,
          x0: x0.value,
          y0: y0.value,
          baseX1: x1.value,
          baseY1: y1.value,
          x1Param: x1.param,
          y1Param: y1.param,
        });
      }
    } else if (node.kind === 'hole') {
      const cx = resolveDimRef(node.center[0], baseParams);
      const cy = resolveDimRef(node.center[1], baseParams);
      const rad = resolveDimRef(node.radius, baseParams);
      if (cx && cy && rad) {
        holes.push({ cx: cx.value, cy: cy.value, baseR: rad.value, rParam: rad.param });
      }
    }
  }

  // 3. Circle sketch vs hole clearances (coaxial bore radial wall & off-center bolt circle).
  for (const circle of circles) {
    const getCircleR = () => (circle.rParam && out[circle.rParam] !== undefined ? out[circle.rParam] : circle.baseR);
    for (const hole of holes) {
      const dist = Math.hypot(hole.cx - circle.cx, hole.cy - circle.cy);
      const getHoleR = () => (hole.rParam && out[hole.rParam] !== undefined ? out[hole.rParam] : hole.baseR);

      if (dist <= 1e-3) {
        // Coaxial bore inside circle (e.g. bearing bore inside hub/flange).
        if (circle.baseR > hole.baseR + 0.5) {
          const baseWall = circle.baseR - hole.baseR;
          const minRadialWall = Math.max(MIN_SAFE_WALL_MM, Math.min(baseWall, 2.5));
          const curCircleR = getCircleR();
          const curHoleR = getHoleR();
          if (curCircleR - curHoleR < minRadialWall) {
            if (hole.rParam && out[hole.rParam] !== undefined) {
              out[hole.rParam] = snap(hole.rParam, Math.min(curHoleR, curCircleR - minRadialWall));
            }
            if (circle.rParam && out[circle.rParam] !== undefined) {
              const adjustedHoleR = getHoleR();
              if (out[circle.rParam] - adjustedHoleR < minRadialWall) {
                out[circle.rParam] = snap(circle.rParam, adjustedHoleR + minRadialWall);
              }
            }
          }
        }
      } else {
        // Off-center bolt hole relative to circular flange or inner boss/hub.
        if (circle.baseR >= dist + hole.baseR + 0.5) {
          // Outer flange enclosing bolt circle: flange_radius >= dist + bolt_radius + minLigament.
          const baseLigament = circle.baseR - (dist + hole.baseR);
          const minLigament = Math.max(MIN_EDGE_CLEARANCE_MM, Math.min(baseLigament, Math.max(2.0, hole.baseR * 0.75)));
          const reqOuter = dist + getHoleR() + minLigament;
          if (circle.rParam && out[circle.rParam] !== undefined && out[circle.rParam] < reqOuter) {
            out[circle.rParam] = snap(circle.rParam, Math.min(circle.baseR, reqOuter));
          }
          const finalOuter = getCircleR();
          if (hole.rParam && out[hole.rParam] !== undefined && finalOuter - dist - out[hole.rParam] < minLigament) {
            out[hole.rParam] = snap(hole.rParam, Math.max(0.75, finalOuter - dist - minLigament));
          }
        } else if (circle.baseR <= dist - hole.baseR - 0.5) {
          // Inner hub/boss inside bolt circle: hub_radius <= dist - bolt_radius - minGap.
          const baseGap = (dist - hole.baseR) - circle.baseR;
          const minGap = Math.max(MIN_EDGE_CLEARANCE_MM, Math.min(baseGap, 2.0));
          const maxInner = dist - getHoleR() - minGap;
          if (circle.rParam && out[circle.rParam] !== undefined && out[circle.rParam] > maxInner) {
            out[circle.rParam] = snap(circle.rParam, Math.max(circle.baseR * 0.85, maxInner));
          }
          const finalInner = getCircleR();
          if (hole.rParam && out[hole.rParam] !== undefined && dist - out[hole.rParam] - finalInner < minGap) {
            out[hole.rParam] = snap(hole.rParam, Math.max(0.75, dist - finalInner - minGap));
          }
        }
      }
    }
  }

  // 4. Keep concentric outer/inner circles in baseline nesting order (e.g. flange_radius > hub_radius).
  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      const a = circles[i], b = circles[j];
      if (Math.hypot(a.cx - b.cx, a.cy - b.cy) > 1e-3) continue;
      if (Math.abs(a.baseR - b.baseR) < 1.0) continue;
      const outer = a.baseR > b.baseR ? a : b;
      const inner = a.baseR > b.baseR ? b : a;
      const minStep = Math.max(MIN_SAFE_WALL_MM, Math.min(outer.baseR - inner.baseR, 3.0));
      const curOuter = outer.rParam && out[outer.rParam] !== undefined ? out[outer.rParam] : outer.baseR;
      const curInner = inner.rParam && out[inner.rParam] !== undefined ? out[inner.rParam] : inner.baseR;
      if (curOuter - curInner < minStep) {
        if (inner.rParam && out[inner.rParam] !== undefined) {
          out[inner.rParam] = snap(inner.rParam, Math.min(curInner, curOuter - minStep));
        }
        const adjInner = inner.rParam && out[inner.rParam] !== undefined ? out[inner.rParam] : inner.baseR;
        if (outer.rParam && out[outer.rParam] !== undefined && out[outer.rParam] - adjInner < minStep) {
          out[outer.rParam] = snap(outer.rParam, adjInner + minStep);
        }
      }
    }
  }

  // 5. Rectangle sketches vs holes & internal ribs.
  for (const rect of rects) {
    const getX1 = () => (rect.x1Param && out[rect.x1Param] !== undefined ? out[rect.x1Param] : rect.baseX1);
    const getY1 = () => (rect.y1Param && out[rect.y1Param] !== undefined ? out[rect.y1Param] : rect.baseY1);

    for (const hole of holes) {
      const insideBase =
        hole.cx - hole.baseR >= rect.x0 + 0.25 &&
        hole.cx + hole.baseR <= rect.baseX1 - 0.25 &&
        hole.cy - hole.baseR >= rect.y0 + 0.25 &&
        hole.cy + hole.baseR <= rect.baseY1 - 0.25;
      if (!insideBase) continue;

      const curHoleR = hole.rParam && out[hole.rParam] !== undefined ? out[hole.rParam] : hole.baseR;
      const minMarginX = Math.max(MIN_EDGE_CLEARANCE_MM, Math.min(rect.baseX1 - (hole.cx + hole.baseR), Math.max(1.8, hole.baseR * 0.75)));
      const minMarginY = Math.max(MIN_EDGE_CLEARANCE_MM, Math.min(rect.baseY1 - (hole.cy + hole.baseR), Math.max(1.8, hole.baseR * 0.75)));
      const minLeftX = Math.min(hole.cx - hole.baseR - rect.x0, MIN_EDGE_CLEARANCE_MM);
      const minBotY = Math.min(hole.cy - hole.baseR - rect.y0, MIN_EDGE_CLEARANCE_MM);

      if (hole.rParam && out[hole.rParam] !== undefined) {
        const maxHoleFromOrigin = Math.min(hole.cx - rect.x0 - minLeftX, hole.cy - rect.y0 - minBotY);
        if (maxHoleFromOrigin > 0.5 && out[hole.rParam] > maxHoleFromOrigin) {
          out[hole.rParam] = snap(hole.rParam, maxHoleFromOrigin);
        }
      }
      const adjHoleR = hole.rParam && out[hole.rParam] !== undefined ? out[hole.rParam] : hole.baseR;
      if (rect.x1Param && out[rect.x1Param] !== undefined && getX1() < hole.cx + adjHoleR + minMarginX) {
        out[rect.x1Param] = snap(rect.x1Param, Math.max(getX1(), hole.cx + adjHoleR + minMarginX));
      }
      if (rect.y1Param && out[rect.y1Param] !== undefined && getY1() < hole.cy + adjHoleR + minMarginY) {
        out[rect.y1Param] = snap(rect.y1Param, Math.max(getY1(), hole.cy + adjHoleR + minMarginY));
      }
    }

    // Internal ribs must stay contained inside the outer rectangle.
    for (const node of doc.nodes) {
      if (node.kind !== 'rib') continue;
      const rx = resolveDimRef(node.max[0], baseParams);
      const ry = resolveDimRef(node.max[1], baseParams);
      if (rx && rx.value <= rect.baseX1 + 1e-3 && rect.x1Param && out[rect.x1Param] !== undefined) {
        const reqX = rx.value + Math.max(MIN_SAFE_WALL_MM, rect.baseX1 - rx.value);
        if (out[rect.x1Param] < reqX) out[rect.x1Param] = snap(rect.x1Param, Math.min(rect.baseX1, reqX));
      }
      if (ry && ry.value <= rect.baseY1 + 1e-3 && rect.y1Param && out[rect.y1Param] !== undefined) {
        const reqY = ry.value + Math.max(MIN_SAFE_WALL_MM, rect.baseY1 - ry.value);
        if (out[rect.y1Param] < reqY) out[rect.y1Param] = snap(rect.y1Param, Math.min(rect.baseY1, reqY));
      }
    }
  }

  // 6. Shell wall thickness vs enclosing dimensions, and rib Z-height vs extrude height.
  for (const node of doc.nodes) {
    if (node.kind === 'shell') {
      const tRef = resolveDimRef(node.thickness, baseParams);
      if (tRef?.param && out[tRef.param] !== undefined) {
        const minWall = Math.min(tRef.value, MIN_SAFE_WALL_MM);
        if (out[tRef.param] < minWall) out[tRef.param] = snap(tRef.param, minWall);
        const spans = rects.flatMap(r => [
          (r.x1Param && out[r.x1Param] !== undefined ? out[r.x1Param] : r.baseX1) - r.x0,
          (r.y1Param && out[r.y1Param] !== undefined ? out[r.y1Param] : r.baseY1) - r.y0,
        ]).filter(s => s > 0);
        if (spans.length > 0) {
          const maxWall = Math.max(minWall, Math.min(...spans) * 0.22);
          if (out[tRef.param] > maxWall) out[tRef.param] = snap(tRef.param, maxWall);
        }
      }
    } else if (node.kind === 'sweep') {
      const sk = doc.nodes[node.sketch];
      const pipeRef = sk?.kind === 'sketch' && sk.profile === 'circle' ? resolveDimRef(sk.radius, baseParams) : null;
      const curPipeR = pipeRef ? (pipeRef.param && out[pipeRef.param] !== undefined ? out[pipeRef.param] : pipeRef.value) : null;
      if (curPipeR !== null) {
        for (const seg of node.path) {
          if (seg.kind !== 'bend') continue;
          const bendRef = resolveDimRef(seg.radius, baseParams);
          if (bendRef?.param && out[bendRef.param] !== undefined) {
            const minBend = curPipeR * 1.4;
            if (out[bendRef.param] < minBend) out[bendRef.param] = snap(bendRef.param, minBend);
          }
        }
      }
    } else if (node.kind === 'linear-pattern') {
      const spRef = resolveDimRef(node.spacing, baseParams);
      if (spRef?.param && out[spRef.param] !== undefined && typeof node.count === 'number' && node.count > 1) {
        // Keep patterned members within safe clearance of their baseline spacing so fins/ribs never collide or overhang baseplates.
        const lo = spRef.value * 0.92;
        const hi = spRef.value * 1.04;
        if (out[spRef.param] < lo || out[spRef.param] > hi) {
          out[spRef.param] = snap(spRef.param, Math.min(hi, Math.max(lo, out[spRef.param])));
        }
      }
    } else if (node.kind === 'fillet' || node.kind === 'chamfer') {
      const dim = node.kind === 'fillet'
        ? ('radius' in node ? node.radius : undefined)
        : ('distance' in node ? node.distance : undefined);
      const rRef = resolveDimRef(dim, baseParams);
      if (rRef?.param && out[rRef.param] !== undefined) {
        const wallVals = Object.entries(out)
          .filter(([k, v]) => isWallParam(k) && typeof v === 'number' && v > 0)
          .map(([, v]) => v);
        if (wallVals.length > 0) {
          const cap = Math.max(0.5, Math.min(...wallVals) * 0.45);
          if (out[rRef.param] > cap) out[rRef.param] = snap(rRef.param, cap);
        }
      }
    }
  }

  return out;
}

function scaleParameterSet(
  doc: StudioDoc,
  kind: VariantPresetKind,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(doc.parameters ?? {})) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const bounds = computeSafeParameterBounds(doc, name, value);
    let target = value;
    if (isCountParam(name)) {
      target = Math.round(value);
    } else if (isSpacingParam(name)) {
      target = value;
    } else if (kind === 'lightweight') {
      if (isWallParam(name)) target = Math.max(Math.min(value, MIN_SAFE_WALL_MM), bounds.safeMin, value * 0.78);
      else if (isEnvelopeParam(name)) target = Math.max(bounds.safeMin, value * 0.9);
      else if (isFilletParam(name)) target = Math.max(bounds.safeMin, value * 0.85);
      else if (isHoleParam(name)) target = Math.min(bounds.safeMax, value * 1.06);
      else target = Math.max(bounds.safeMin, value * 0.92);
    } else if (kind === 'stiff') {
      if (isWallParam(name)) target = Math.min(bounds.safeMax, value * 1.35);
      else if (isFilletParam(name)) target = Math.min(bounds.safeMax, value * 1.25);
      else if (isEnvelopeParam(name)) target = Math.min(bounds.safeMax, value * 1.08);
      else if (isHoleParam(name)) target = Math.max(bounds.safeMin, value * 0.94);
      else target = Math.min(bounds.safeMax, value * 1.08);
    } else if (kind === 'support-free') {
      if (isWallParam(name)) target = Math.max(Math.min(value, 2.0), Math.min(bounds.safeMax, value * 1.12));
      else if (isFilletParam(name)) target = Math.max(1.0, Math.min(bounds.safeMax, value * 1.15));
      else if (isEnvelopeParam(name)) target = value;
      else if (isHoleParam(name)) target = Math.max(bounds.safeMin, value);
      else target = Math.min(bounds.safeMax, value * 1.04);
    } else if (kind === 'balanced') {
      if (isWallParam(name)) target = Math.max(Math.min(value, MIN_SAFE_WALL_MM), bounds.safeMin, value * 0.9);
      else if (isEnvelopeParam(name)) target = Math.max(bounds.safeMin, value * 0.92);
      else if (isFilletParam(name)) target = Math.min(bounds.safeMax, value * 1.08);
      else target = Math.max(bounds.safeMin, value * 0.95);
    }
    out[name] = Math.abs(target - value) < 1e-6
      ? value
      : clampToStep(target, bounds.safeMin, bounds.safeMax, bounds.step);
  }
  return clampGeometricParameterSet(doc, out);
}

/**
 * Builds 2–4 distinct parametric design candidates (`Lightweight`, `Max Stiffness`,
 * `Support-Free`, and optional `Compact`) from the active `StudioDoc`.
 */
export function buildParametricVariantCandidates(
  baseDoc: StudioDoc,
  options: BuildVariantCandidatesOptions = {},
): VariantCandidateInput[] {
  const paramDoc = parameterizeRawDoc(baseDoc);
  const synthesized = paramDoc !== baseDoc;
  const prompt = options.prompt ?? '';
  const requestedCount = options.count ?? (/\b4\b|\bfour\b/i.test(prompt) ? 4 : /\b2\b|\btwo\b/i.test(prompt) ? 2 : 3);

  const presets: { id: string; label: string; kind: VariantPresetKind; tag: string; process?: string }[] = [
    { id: 'lightweight', label: 'Lightweight', kind: 'lightweight', tag: 'Min mass' },
    { id: 'max-stiffness', label: 'Max Stiffness', kind: 'stiff', tag: 'High rigidity' },
    { id: 'support-free', label: 'Support-Free', kind: 'support-free', tag: 'FDM ready', process: 'fdm' },
    { id: 'compact-fit', label: 'Compact Fit', kind: 'balanced', tag: 'Low envelope' },
  ];

  // If the document already has named configurations, surface up to 2 alongside generated trade-offs.
  const configEntries = Object.entries(baseDoc.configurations ?? {});
  const selected = presets.slice(0, requestedCount);

  const baselineParameters = { ...paramDoc.parameters };
  const candidates: VariantCandidateInput[] = selected.map(preset => {
    const parameters = scaleParameterSet(paramDoc, preset.kind);
    return {
      id: preset.id,
      label: preset.label,
      kind: preset.kind,
      tag: preset.tag,
      parameters,
      baselineParameters,
      guardValidity: true,
      ...(synthesized ? { doc: applyParameterOverrides(paramDoc, parameters) } : {}),
      ...(preset.process ? { process: preset.process } : {}),
    };
  });

  if (configEntries.length > 0 && candidates.length < 4 && !options.count) {
    const [configName, values] = configEntries[0];
    const merged = { ...paramDoc.parameters, ...values };
    candidates.push({
      id: `config-${configName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      label: configName,
      kind: 'custom',
      tag: 'Config',
      parameters: merged,
      baselineParameters,
    });
  }

  return candidates.slice(0, 4);
}

function applyParameterOverrides(doc: StudioDoc, overrides: Readonly<Record<string, number>>): StudioDoc {
  const knownEdits: Record<string, number> = {};
  let hasUnknown = false;
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (Object.hasOwn(doc.parameters, k)) knownEdits[k] = v;
    else hasUnknown = true;
  }
  let next = Object.keys(knownEdits).length > 0 ? withParameters(doc, knownEdits) : doc;
  if (hasUnknown) {
    const merged = { ...next.parameters };
    for (const [k, v] of Object.entries(overrides)) {
      if (typeof v === 'number' && Number.isFinite(v)) merged[k] = v;
    }
    next = { ...next, parameters: merged };
  }
  return next;
}

/** Applies a candidate's overrides onto `baseDoc` without mutating `baseDoc`. */
export function applyCandidateToDoc(baseDoc: StudioDoc, candidate: VariantCandidateInput): StudioDoc {
  let doc = candidate.doc ?? baseDoc;
  if (candidate.parameters && Object.keys(candidate.parameters).length > 0) {
    doc = applyParameterOverrides(doc, candidate.parameters);
  }
  if (candidate.process && doc.process !== candidate.process) {
    doc = { ...doc, process: candidate.process };
  }
  return doc;
}

/** Appends a standard design-history entry when committing a variant directly. */
export function appendVariantHistory(
  candidateDoc: StudioDoc,
  summary: string,
  agent = 'user',
): StudioDoc {
  return withHistory(candidateDoc, {
    kind: 'change',
    by: { agent },
    summary,
  });
}

/**
 * Projects evaluated B-Rep display mesh edges onto a crisp isometric 2D SVG viewport
 * so comparison cards render visual CAD thumbnails with zero extra GPU contexts.
 */
export function projectVariantThumbnail(
  bodies: readonly BodyResult[],
  width = THUMBNAIL_WIDTH,
  height = THUMBNAIL_HEIGHT,
): VariantThumbnail | null {
  if (!bodies.length) return null;

  // Isometric basis vectors (yaw = 35 deg, pitch = 28 deg).
  const yaw = (35 * Math.PI) / 180;
  const pitch = (28 * Math.PI) / 180;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);

  const project = (p: readonly [number, number, number]): [number, number] => {
    const rx = cy * p[0] - sy * p[1];
    const ry = sy * p[0] + cy * p[1];
    const rz = p[2];
    const u = rx;
    const v = -(sp * ry + cp * rz);
    return [u, v];
  };

  interface RawSeg {
    u1: number;
    v1: number;
    u2: number;
    v2: number;
    len2: number;
    curved: boolean;
  }

  const straightRaw: RawSeg[] = [];
  const curvedRaw: RawSeg[] = [];
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;

  const pushSeg = (a: readonly [number, number, number], b: readonly [number, number, number], curved: boolean) => {
    const [u1, v1] = project(a);
    const [u2, v2] = project(b);
    if (!Number.isFinite(u1) || !Number.isFinite(v1) || !Number.isFinite(u2) || !Number.isFinite(v2)) return;
    const du = u2 - u1, dv = v2 - v1;
    const len2 = du * du + dv * dv;
    if (len2 < 1e-8) return;
    (curved ? curvedRaw : straightRaw).push({ u1, v1, u2, v2, len2, curved });
    if (u1 < minU) minU = u1; if (u1 > maxU) maxU = u1;
    if (u2 < minU) minU = u2; if (u2 > maxU) maxU = u2;
    if (v1 < minV) minV = v1; if (v1 > maxV) maxV = v1;
    if (v2 < minV) minV = v2; if (v2 > maxV) maxV = v2;
  };

  for (const body of bodies) {
    const edgeLines = body.mesh.edgeLines;
    const edgeOfSegment = body.mesh.edgeOfSegment;
    const segCount = edgeLines ? Math.floor(edgeLines.length / 6) : 0;

    if (segCount > 0) {
      // Group tessellated edgeLines by DisplayEdge so closed curved loops (holes, fillets, bores)
      // are uniformly decimated into smooth closed ellipses instead of being dropped when a === b.
      const byEdge = new Map<number, [readonly [number, number, number], readonly [number, number, number]][]>();
      for (let s = 0; s < segCount; s++) {
        const off = s * 6;
        const a: [number, number, number] = [edgeLines[off], edgeLines[off + 1], edgeLines[off + 2]];
        const b: [number, number, number] = [edgeLines[off + 3], edgeLines[off + 4], edgeLines[off + 5]];
        const edgeIdx = edgeOfSegment && s < edgeOfSegment.length ? Math.round(edgeOfSegment[s]) : -1;
        let list = byEdge.get(edgeIdx);
        if (!list) {
          list = [];
          byEdge.set(edgeIdx, list);
        }
        list.push([a, b]);
      }

      for (const [edgeIdx, segs] of byEdge) {
        const edgeMeta = edgeIdx >= 0 ? body.mesh.edges[edgeIdx] : undefined;
        const isCurved = edgeMeta ? !edgeMeta.straight : segs.length > 2;
        if (!isCurved || segs.length <= CURVED_EDGE_MAX_SEGMENTS) {
          for (const [a, b] of segs) pushSeg(a, b, isCurved);
          continue;
        }
        // Walk connected chains and downsample each chain uniformly to preserve watertight hole rims.
        const chains: [number, number, number][][] = [];
        for (const [a, b] of segs) {
          const prev = chains.at(-1);
          const last = prev?.at(-1);
          if (
            prev && last &&
            Math.abs(last[0] - a[0]) < 1e-3 &&
            Math.abs(last[1] - a[1]) < 1e-3 &&
            Math.abs(last[2] - a[2]) < 1e-3
          ) {
            prev.push([b[0], b[1], b[2]]);
          } else {
            chains.push([[a[0], a[1], a[2]], [b[0], b[1], b[2]]]);
          }
        }
        for (const pts of chains) {
          const nSeg = pts.length - 1;
          if (nSeg <= CURVED_EDGE_MAX_SEGMENTS) {
            for (let i = 0; i < nSeg; i++) pushSeg(pts[i], pts[i + 1], true);
          } else {
            let prevIdx = 0;
            for (let k = 1; k <= CURVED_EDGE_MAX_SEGMENTS; k++) {
              const nextIdx = Math.min(nSeg, Math.round((k * nSeg) / CURVED_EDGE_MAX_SEGMENTS));
              if (nextIdx > prevIdx) {
                pushSeg(pts[prevIdx], pts[nextIdx], true);
                prevIdx = nextIdx;
              }
            }
          }
        }
      }
    } else {
      for (const edge of body.mesh.edges) {
        pushSeg(edge.a, edge.b, !edge.straight);
      }
    }
  }

  const raw: RawSeg[] = [...straightRaw, ...curvedRaw];

  if (!raw.length || !Number.isFinite(minU)) {
    // Fallback to bounding-box wireframe if a body has no explicit feature edges.
    const box = boundsOf(bodies);
    const { min, max } = box;
    if (!Number.isFinite(min[0]) || !Number.isFinite(max[0])) return null;
    const corners: [number, number, number][] = [
      [min[0], min[1], min[2]], [max[0], min[1], min[2]],
      [max[0], max[1], min[2]], [min[0], max[1], min[2]],
      [min[0], min[1], max[2]], [max[0], min[1], max[2]],
      [max[0], max[1], max[2]], [min[0], max[1], max[2]],
    ];
    const pairs: [number, number][] = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    for (const [i, j] of pairs) {
      const [u1, v1] = project(corners[i]);
      const [u2, v2] = project(corners[j]);
      raw.push({ u1, v1, u2, v2, len2: (u2 - u1) ** 2 + (v2 - v1) ** 2, curved: false });
      minU = Math.min(minU, u1, u2); maxU = Math.max(maxU, u1, u2);
      minV = Math.min(minV, v1, v2); maxV = Math.max(maxV, v1, v2);
    }
  }

  const spanU = Math.max(1e-6, maxU - minU);
  const spanV = Math.max(1e-6, maxV - minV);
  const pad = 10;
  const scale = Math.min((width - pad * 2) / spanU, (height - pad * 2) / spanV);
  const offsetX = (width - spanU * scale) / 2 - minU * scale;
  const offsetY = (height - spanV * scale) / 2 - minV * scale;

  // Keep straight structural edges first, then preserve curved feature edges uniformly (so small holes are never dropped).
  let picked: RawSeg[];
  if (raw.length <= THUMBNAIL_MAX_SEGMENTS) {
    picked = raw;
  } else {
    const keepStraight = straightRaw.length > Math.floor(THUMBNAIL_MAX_SEGMENTS * 0.5)
      ? [...straightRaw].sort((a, b) => b.len2 - a.len2).slice(0, Math.floor(THUMBNAIL_MAX_SEGMENTS * 0.5))
      : straightRaw;
    const budget = Math.max(0, THUMBNAIL_MAX_SEGMENTS - keepStraight.length);
    const keepCurved: RawSeg[] = [];
    if (budget > 0 && curvedRaw.length > 0) {
      if (curvedRaw.length <= budget) {
        keepCurved.push(...curvedRaw);
      } else {
        for (let k = 0; k < budget; k++) {
          keepCurved.push(curvedRaw[Math.floor((k * curvedRaw.length) / budget)]);
        }
      }
    }
    picked = [...keepStraight, ...keepCurved];
  }

  const segments: VariantThumbnailSegment[] = picked.map(s => ({
    x1: round2(s.u1 * scale + offsetX),
    y1: round2(s.v1 * scale + offsetY),
    x2: round2(s.u2 * scale + offsetX),
    y2: round2(s.v2 * scale + offsetY),
  }));

  return { width, height, segments };
}

function emptySpecSummary(): VariantSpecSummary {
  return { pass: 0, fail: 0, unknown: 0, hardFailing: 0, total: 0, status: 'none', failingIds: [] };
}

function emptyDfmSummary(process: string | null): VariantDfmSummary {
  return { process, pass: 0, warn: 0, fail: 0, unknown: 0, status: 'unknown', issues: [] };
}

function emptyPhysicsSummary(): VariantPhysicsSummary {
  return { solidCount: 0, centroid: null, bbox: null, stabilityRatio: null, minWallMm: null };
}

function computePhysicsSummary(doc: StudioDoc, bodies: readonly BodyResult[]): VariantPhysicsSummary {
  if (!bodies.length) return emptyPhysicsSummary();
  const totals = physicalTotalsOf(doc, bodies);
  const { min, max } = boundsOf(bodies);
  const dx = Number.isFinite(max[0] - min[0]) ? round2(max[0] - min[0]) : 0;
  const dy = Number.isFinite(max[1] - min[1]) ? round2(max[1] - min[1]) : 0;
  const dz = Number.isFinite(max[2] - min[2]) ? round2(max[2] - min[2]) : 0;
  const baseMin = Math.min(dx, dy);
  const stabilityRatio = baseMin > 1e-3 ? round2(dz / baseMin) : null;

  let minWallMm: number | null = null;
  for (const body of bodies) {
    try {
      const w = (wallThickness(body) as { thinnest: number | null }).thinnest;
      if (typeof w === 'number' && Number.isFinite(w) && (minWallMm === null || w < minWallMm)) {
        minWallMm = round2(w);
      }
    } catch {
      // Ignore bodies whose wall thickness cannot be sampled.
    }
  }

  return {
    solidCount: bodies.length,
    centroid: totals.centroid ? [round2(totals.centroid[0]), round2(totals.centroid[1]), round2(totals.centroid[2])] : null,
    bbox: [dx, dy, dz],
    stabilityRatio,
    minWallMm,
  };
}

function createDefaultLane(
  index: number,
  workerOptions: EngineClientOptions | undefined,
  serializeColdBoot: ColdBootSerializer,
): LaneHandle {
  if (workerOptions?.createWorker || typeof Worker === 'function') {
    const client = new EngineClient(workerOptions);
    let warmed = false;
    let needsRestart = false;
    let disposed = false;
    const stopFailure = client.onFailure(() => {
      needsRestart = true;
      warmed = false;
    });

    const runOnce = async (doc: StudioDoc, revision: number, signal?: AbortSignal): Promise<EvalResult | null> => {
      if (disposed || signal?.aborted) return null;
      if (needsRestart) {
        needsRestart = false;
        warmed = false;
        if (!client.restart()) return null;
      }
      const res = await client.part(doc, revision, 'check');
      if (isWorkerFailure(res)) {
        needsRestart = true;
        warmed = false;
      } else {
        warmed = true;
      }
      return res;
    };

    return {
      index,
      // `part(..., 'check')` computes exact non-deferred B-Rep mass & volume immediately in the worker.
      // Serialize cold module-worker boots so launching 3–4 lanes does not stampede concurrent script
      // fetches (`ERR_INSUFFICIENT_RESOURCES`), while warmed lanes execute fully in parallel.
      evaluate: async (doc, revision, signal) => {
        if (disposed || signal?.aborted) return null;
        let res = warmed
          ? await runOnce(doc, revision, signal)
          : await serializeColdBoot(() => runOnce(doc, revision, signal));
        if (isWorkerFailure(res) && !disposed && !signal?.aborted) {
          // One serialized restart so a transient worker failure never permanently wedges a lane.
          needsRestart = true;
          warmed = false;
          res = await serializeColdBoot(() => runOnce(doc, revision, signal));
        }
        return res;
      },
      dispose: () => {
        disposed = true;
        stopFailure();
        client.dispose();
      },
    };
  }
  let syncPortPromise: Promise<CadEnginePort> | null = null;
  const getSyncPort = () => (syncPortPromise ??= import('./port').then(m => m.createSyncEnginePort()));
  return {
    index,
    evaluate: async (doc, revision) => (await getSyncPort()).evaluate(doc, revision),
    dispose: () => {
      if (syncPortPromise) void syncPortPromise.then(p => p.dispose());
    },
  };
}

function wrapPortAsLane(index: number, port: CadEnginePort): LaneHandle {
  return {
    index,
    evaluate: (doc, revision) => port.evaluate(doc, revision),
    dispose: () => port.dispose(),
  };
}

/**
 * Reusable parallel worker-lane pool for evaluating multiple parametric CAD variants
 * concurrently without blocking the main UI thread.
 */
export class VariantWorkerPool {
  private readonly maxLanes: number;
  private readonly workerOptions?: EngineClientOptions;
  private readonly createPort?: (laneIndex: number) => CadEnginePort;
  private lanes: LaneHandle[] = [];
  private coldBootTail: Promise<void> = Promise.resolve();
  private revision = 1;
  private disposed = false;

  constructor(options?: {
    maxLanes?: number;
    workerOptions?: EngineClientOptions;
    createPort?: (laneIndex: number) => CadEnginePort;
  }) {
    this.maxLanes = Math.max(1, Math.min(8, options?.maxLanes ?? DEFAULT_MAX_LANES));
    this.workerOptions = options?.workerOptions;
    this.createPort = options?.createPort;
  }

  private serializeColdBoot<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.coldBootTail;
    let release!: () => void;
    this.coldBootTail = new Promise<void>(resolve => { release = resolve; });
    return prev.then(fn).finally(release);
  }

  private ensureLanes(count: number): LaneHandle[] {
    const wanted = Math.max(1, Math.min(this.maxLanes, count));
    while (this.lanes.length < wanted) {
      const idx = this.lanes.length;
      const lane = this.createPort
        ? wrapPortAsLane(idx, this.createPort(idx))
        : createDefaultLane(idx, this.workerOptions, fn => this.serializeColdBoot(fn));
      this.lanes.push(lane);
    }
    return this.lanes.slice(0, wanted);
  }

  /** Evaluate one candidate on a specific worker lane with mass, spec, DFM, physics, and thumbnail. */
  private async runCandidateOnLane(
    lane: LaneHandle,
    baseDoc: StudioDoc,
    candidate: VariantCandidateInput,
    baseline: VariantBaselineMetrics,
    options: { skipDfm?: boolean; signal?: AbortSignal },
  ): Promise<VariantCandidateResult> {
    const primary = await this.evaluateAttemptOnLane(lane, baseDoc, candidate, baseline, options);
    if (
      !candidate.guardValidity ||
      options.signal?.aborted ||
      this.disposed ||
      (!primary.ok && primary.error?.startsWith('Engine worker failed')) ||
      (primary.ok && (options.skipDfm || primary.dfm.status !== 'fail'))
    ) {
      return primary;
    }

    const baseParams = candidate.baselineParameters ?? baseDoc.parameters ?? {};
    const targetParams = candidate.parameters ?? primary.parameters;
    let best = primary;

    // Conservative backoff toward baseline parameters to recover build/DFM validity on valid parts.
    for (const blend of [0.5, 0.25, 0]) {
      if (options.signal?.aborted || this.disposed) break;
      const blended: Record<string, number> = {};
      for (const [key, baseVal] of Object.entries(baseParams)) {
        if (typeof baseVal !== 'number' || !Number.isFinite(baseVal)) continue;
        const targetVal = targetParams[key];
        if (typeof targetVal !== 'number' || !Number.isFinite(targetVal)) {
          blended[key] = baseVal;
          continue;
        }
        const bounds = computeSafeParameterBounds(baseDoc, key, baseVal);
        const interp = baseVal + (targetVal - baseVal) * blend;
        blended[key] = clampToStep(interp, bounds.safeMin, bounds.safeMax, bounds.step);
      }
      const clamped = clampGeometricParameterSet(candidate.doc ?? baseDoc, blended);
      const retryCandidate: VariantCandidateInput = {
        ...candidate,
        parameters: clamped,
        ...(candidate.doc ? { doc: applyParameterOverrides(candidate.doc, clamped) } : {}),
        guardValidity: false,
      };
      const attempt = await this.evaluateAttemptOnLane(lane, baseDoc, retryCandidate, baseline, options);
      if (attempt.ok && (options.skipDfm || attempt.dfm.status !== 'fail')) {
        return attempt;
      }
      if (attempt.ok && !best.ok) {
        best = attempt;
      }
    }

    return best;
  }

  private async evaluateAttemptOnLane(
    lane: LaneHandle,
    baseDoc: StudioDoc,
    candidate: VariantCandidateInput,
    baseline: VariantBaselineMetrics,
    options: { skipDfm?: boolean; signal?: AbortSignal },
  ): Promise<VariantCandidateResult> {
    const startedAt = performance.now();
    const candidateDoc = applyCandidateToDoc(baseDoc, candidate);
    const parameters = { ...candidateDoc.parameters };
    const baselineParams = candidate.baselineParameters ?? baseDoc.parameters ?? {};
    const paramDiffs = computeVariantParameterDiffs(baselineParams, parameters, candidateDoc);

    if (options.signal?.aborted || this.disposed) {
      return {
        id: candidate.id,
        label: candidate.label,
        kind: candidate.kind,
        tag: candidate.tag,
        laneIndex: lane.index,
        ok: false,
        doc: candidateDoc,
        parameters,
        paramDiffs,
        bodies: [],
        massG: null,
        massAssumed: true,
        massDeltaG: null,
        massDeltaPct: null,
        volumeMm3: null,
        volumeDeltaMm3: null,
        volumeDeltaPct: null,
        spec: emptySpecSummary(),
        dfm: emptyDfmSummary(candidateDoc.process ?? null),
        physics: emptyPhysicsSummary(),
        thumbnail: null,
        durationMs: round2(performance.now() - startedAt),
        error: 'Cancelled',
      };
    }

    let activeLane = lane;
    let evalResult: EvalResult | null;
    try {
      evalResult = await activeLane.evaluate(candidateDoc, this.revision++, options.signal);
      if (isWorkerFailure(evalResult) && !options.signal?.aborted && !this.disposed) {
        const fallbackLane = this.lanes.find(l => l.index !== activeLane.index);
        if (fallbackLane) {
          activeLane = fallbackLane;
          evalResult = await activeLane.evaluate(candidateDoc, this.revision++, options.signal);
        }
      }
    } catch (cause) {
      evalResult = {
        ok: false,
        revision: this.revision,
        error: {
          title: 'Variant evaluation failed',
          hint: 'Adjust the candidate parameters and retry.',
          detail: cause instanceof Error ? cause.message : String(cause),
        },
        wallTime: 0,
      };
    }

    if (!evalResult || !evalResult.ok) {
      const errorMsg = evalResult && !evalResult.ok
        ? (isWorkerFailure(evalResult) && evalResult.error.detail
          ? `${evalResult.error.title}: ${evalResult.error.detail}`
          : (evalResult.error.hint || evalResult.error.title || evalResult.error.detail))
        : 'Evaluation cancelled';
      return {
        id: candidate.id,
        label: candidate.label,
        kind: candidate.kind,
        tag: candidate.tag,
        laneIndex: lane.index,
        ok: false,
        doc: candidateDoc,
        parameters,
        paramDiffs,
        bodies: [],
        massG: null,
        massAssumed: true,
        massDeltaG: null,
        massDeltaPct: null,
        volumeMm3: null,
        volumeDeltaMm3: null,
        volumeDeltaPct: null,
        spec: emptySpecSummary(),
        dfm: emptyDfmSummary(candidateDoc.process ?? null),
        physics: emptyPhysicsSummary(),
        thumbnail: null,
        durationMs: round2(performance.now() - startedAt),
        error: errorMsg,
      };
    }

    const bodies = evalResult.bodies;
    const totals = physicalTotalsOf(candidateDoc, bodies);
    const massAssumed = bodies.some(b => materialFact(candidateDoc, b).assumed);
    const massG = Number.isFinite(totals.mass) ? round2(totals.mass) : null;
    const volumeMm3 = Number.isFinite(totals.volume) ? round3(totals.volume) : null;

    const massDeltaG = massG !== null && baseline.massG !== null ? round2(massG - baseline.massG) : null;
    const massDeltaPct = massDeltaG !== null && baseline.massG && baseline.massG > 1e-6
      ? round2((massDeltaG / baseline.massG) * 100)
      : null;
    const volumeDeltaMm3 = volumeMm3 !== null && baseline.volumeMm3 !== null ? round3(volumeMm3 - baseline.volumeMm3) : null;
    const volumeDeltaPct = volumeDeltaMm3 !== null && baseline.volumeMm3 && baseline.volumeMm3 > 1e-6
      ? round2((volumeDeltaMm3 / baseline.volumeMm3) * 100)
      : null;

    const evalAdapter = async (probeDoc: StudioDoc) => {
      const r = await activeLane.evaluate(probeDoc, this.revision++, options.signal);
      return r ?? { ok: false as const, revision: this.revision, error: { title: 'Stopped', hint: '', detail: '' }, wallTime: 0 };
    };

    // Hard & soft specification verification (`checkSpec`).
    let spec: VariantSpecSummary = emptySpecSummary();
    if ((candidateDoc.requirements?.length ?? 0) > 0 && !options.signal?.aborted) {
      try {
        const { checkSpec } = await import('@barocss/cad-model/chat/spec');
        const report = await checkSpec(candidateDoc, bodies, evalAdapter);
        const total = report.summary.pass + report.summary.fail + report.summary.unknown;
        const status: VariantSpecSummary['status'] = report.summary.fail > 0
          ? 'fail'
          : report.summary.unknown > 0
            ? 'unknown'
            : total > 0
              ? 'pass'
              : 'none';
        spec = {
          pass: report.summary.pass,
          fail: report.summary.fail,
          unknown: report.summary.unknown,
          hardFailing: report.summary.hard_failing,
          total,
          status,
          failingIds: report.failures.map(f => f.req_id),
        };
      } catch {
        spec = { pass: 0, fail: 0, unknown: candidateDoc.requirements?.length ?? 0, hardFailing: 0, total: candidateDoc.requirements?.length ?? 0, status: 'unknown', failingIds: [] };
      }
    }

    // Manufacturability / printability DFM summary (`printability`).
    let dfm: VariantDfmSummary = emptyDfmSummary(candidateDoc.process ?? null);
    if (!options.skipDfm && !options.signal?.aborted) {
      try {
        const effectiveProcess = candidate.process ?? candidateDoc.process ?? 'fdm';
        const dfmDoc: StudioDoc = {
          ...candidateDoc,
          process: effectiveProcess,
          print: candidateDoc.print ?? { direction: [0, 0, 1] },
        };
        const { printability } = await import('@barocss/cad-model/print/rules');
        const report = await printability(dfmDoc, bodies, evalAdapter);
        let pass = 0, warn = 0, fail = 0, unknown = 0;
        const issues: string[] = [];
        let overhangAreaMm2: number | undefined;
        let minWallMm: number | undefined;

        for (const r of report.rules) {
          if (r.status === 'pass') pass++;
          else if (r.status === 'warn') { warn++; issues.push(r.id); }
          else if (r.status === 'fail') { fail++; issues.push(r.id); }
          else if (r.status === 'unknown') unknown++;
          if (r.id === 'overhang' && typeof r.value === 'number' && Number.isFinite(r.value)) {
            overhangAreaMm2 = round2(r.value);
          }
          if (r.id === 'wall' && typeof r.value === 'number' && Number.isFinite(r.value)) {
            minWallMm = round2(r.value);
          }
        }
        const status: VariantDfmSummary['status'] = fail > 0
          ? 'fail'
          : warn > 0
            ? 'warn'
            : pass > 0
              ? 'pass'
              : 'unknown';
        dfm = {
          process: report.process,
          pass,
          warn,
          fail,
          unknown,
          status,
          ...(overhangAreaMm2 !== undefined ? { overhangAreaMm2 } : {}),
          ...(minWallMm !== undefined ? { minWallMm } : {}),
          issues,
        };
      } catch {
        dfm = emptyDfmSummary(candidate.process ?? candidateDoc.process ?? 'fdm');
      }
    }

    const physics = computePhysicsSummary(candidateDoc, bodies);
    const thumbnail = projectVariantThumbnail(bodies);

    return {
      id: candidate.id,
      label: candidate.label,
      kind: candidate.kind,
      tag: candidate.tag,
      laneIndex: lane.index,
      ok: true,
      doc: candidateDoc,
      parameters,
      paramDiffs,
      bodies,
      massG,
      massAssumed,
      massDeltaG,
      massDeltaPct,
      volumeMm3,
      volumeDeltaMm3,
      volumeDeltaPct,
      spec,
      dfm,
      physics,
      thumbnail,
      durationMs: round2(performance.now() - startedAt),
    };
  }

  /** Evaluates 2–4 candidates concurrently across pooled worker lanes. */
  async evaluateVariants(options: EvaluateVariantsOptions): Promise<VariantEvaluationBatch> {
    const batchStart = performance.now();
    const { baseDoc, baseBodies, candidates, signal, onCandidateComplete, skipDfm } = options;

    if (!candidates.length || this.disposed || signal?.aborted) {
      return {
        baseline: { massG: null, volumeMm3: null },
        results: [],
        concurrency: 0,
        totalDurationMs: round2(performance.now() - batchStart),
        cancelled: Boolean(signal?.aborted || this.disposed),
      };
    }

    const laneCount = Math.max(1, Math.min(options.maxConcurrency ?? this.maxLanes, candidates.length));
    const activeLanes = this.ensureLanes(laneCount);

    // Compute baseline metrics once (reusing already-evaluated `baseBodies` when provided).
    let baseline: VariantBaselineMetrics = { massG: null, volumeMm3: null };
    if (baseBodies && baseBodies.length > 0 && !baseBodies.some(b => b.volume === null || b.volume === undefined)) {
      const totals = physicalTotalsOf(baseDoc, baseBodies);
      baseline = {
        massG: Number.isFinite(totals.mass) ? round2(totals.mass) : null,
        volumeMm3: Number.isFinite(totals.volume) ? round3(totals.volume) : null,
      };
    } else if (!signal?.aborted) {
      const baseEval = await activeLanes[0].evaluate(baseDoc, this.revision++, signal);
      if (baseEval?.ok) {
        const totals = physicalTotalsOf(baseDoc, baseEval.bodies);
        baseline = {
          massG: Number.isFinite(totals.mass) ? round2(totals.mass) : null,
          volumeMm3: Number.isFinite(totals.volume) ? round3(totals.volume) : null,
        };
      }
    }

    const results: VariantCandidateResult[] = new Array(candidates.length);
    let cursor = 0;

    const workerLoop = async (lane: LaneHandle) => {
      while (!signal?.aborted && !this.disposed) {
        const nextIndex = cursor++;
        if (nextIndex >= candidates.length) break;
        const candidate = candidates[nextIndex];
        const result = await this.runCandidateOnLane(lane, baseDoc, candidate, baseline, { skipDfm, signal });
        results[nextIndex] = result;
        if (!signal?.aborted && !this.disposed) {
          onCandidateComplete?.(result);
        }
      }
    };

    await Promise.all(activeLanes.map(lane => workerLoop(lane)));

    return {
      baseline,
      results: results.filter((entry): entry is VariantCandidateResult => Boolean(entry)),
      concurrency: activeLanes.length,
      totalDurationMs: round2(performance.now() - batchStart),
      cancelled: Boolean(signal?.aborted || this.disposed),
    };
  }

  /** Fast single-candidate evaluation for live parameter slider scrubbing. */
  async evaluateSingle(
    baseDoc: StudioDoc,
    candidate: VariantCandidateInput,
    baseline: VariantBaselineMetrics,
    options: { skipDfm?: boolean; signal?: AbortSignal } = {},
  ): Promise<VariantCandidateResult> {
    const [lane] = this.ensureLanes(1);
    return this.runCandidateOnLane(lane, baseDoc, candidate, baseline, options);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const lane of this.lanes) lane.dispose();
    this.lanes = [];
  }
}

/**
 * Convenience coordinator to evaluate 2–4 parametric CAD design candidates concurrently
 * across parallel worker lanes, collecting mass (g), volume delta, Hard Spec (`checkSpec`),
 * printability/DFM, physics stability, and isometric SVG thumbnails.
 */
export async function evaluateVariants(options: EvaluateVariantsOptions): Promise<VariantEvaluationBatch> {
  const pool = new VariantWorkerPool({
    maxLanes: options.maxConcurrency ?? Math.min(DEFAULT_MAX_LANES, Math.max(1, options.candidates.length)),
    createPort: options.createPort,
    workerOptions: options.workerOptions,
  });
  try {
    return await pool.evaluateVariants(options);
  } finally {
    pool.dispose();
  }
}
