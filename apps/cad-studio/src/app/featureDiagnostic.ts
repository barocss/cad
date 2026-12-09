// Structured 3D kernel diagnostic resolution, deterministic zero-token safe-limit repair,
// and structured AI chat handoff (#930).
// Consumes #907 `KernelDiagnostic` payloads directly when present on `FriendlyError`,
// and falls back to deterministic extraction for the top kernel refusal families
// (Shell, Fillet/Chamfer, Draft, Sew, Frame butt-joint) so Studio always highlights
// offending 3D entities/locations with actionable 1-click recovery.
import type { Selection, Values } from '@barocss/cad-model/app/commands';
import type { ModelNode, StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import { isShellNode } from '@barocss/cad-model/engine';
import type { FeatureFailure } from './failedFeature';
import type { ChatOutboxMessage } from '../ui/ChatPanel';

/** Unit for numeric bounds carried by a structured `KernelDiagnostic` (compatible with #907). */
export type KernelDiagnosticUnit = 'mm' | 'deg' | 'count' | 'ratio';

/**
 * Structured diagnostic payload matching #907 (`@barocss/cad` `KernelDiagnostic`).
 */
export interface KernelDiagnostic {
  readonly diagnosticCode: string;
  readonly entityIds?: readonly string[];
  readonly measured?: number;
  readonly limit?: number;
  readonly unit?: KernelDiagnosticUnit;
  readonly location?: readonly [number, number, number];
  readonly recoveryHint?: string;
  readonly context?: Readonly<Record<string, unknown>>;
}

export type DiagnosticFamily = 'shell' | 'fillet' | 'chamfer' | 'draft' | 'sew' | 'frame' | 'generic';

export interface SafeLimitRepair {
  /** HUD value key or edited node field key (e.g. 't', 'r', 'd', 'deg', 'tolerance'). */
  readonly fieldKey: string;
  /** Human-readable primary action button label (e.g. "Apply safe value (2.8 mm)"). */
  readonly label: string;
  /** Safe numeric value to apply without an LLM round-trip. */
  readonly value: number;
  readonly unit: KernelDiagnosticUnit;
  readonly measured?: number;
  readonly limit: number;
  readonly source: 'kernel-diagnostic' | 'detail-parse' | 'geometry-bound';
}

export interface ResolvedDiagnosticEntity {
  readonly id: string;
  readonly kind: 'face' | 'edge' | 'body' | 'point';
  readonly centroid?: readonly [number, number, number];
  readonly segments?: readonly (readonly [Vec3, Vec3])[];
  readonly faceRef?: { readonly body: number; readonly face: number };
  readonly edgeRef?: { readonly body: number; readonly edge: number };
  readonly bodyIndex?: number;
}

export interface ResolvedFeatureDiagnostic {
  readonly failure: FeatureFailure;
  readonly diagnostic: KernelDiagnostic;
  readonly family: DiagnosticFamily;
  readonly severity: 'error' | 'warning';
  /** Compact one-line summary shown on the 3D canvas callout (measured vs limit + offending entity). */
  readonly summary: string;
  readonly entities: readonly ResolvedDiagnosticEntity[];
  /** 3D point where the on-canvas diagnostic callout and beacon anchor. */
  readonly anchorPoint: readonly [number, number, number] | null;
  /** Optional zero-token deterministic numeric repair when a safe bound is available. */
  readonly safeRepair: SafeLimitRepair | null;
  /** Pre-built context chips for offending entities when handing off to AI Chat. */
  readonly aiChips: readonly { readonly kind: 'face' | 'edge' | 'body'; readonly name: string }[];
  /** Origin of the failure (live command HUD vs committed history editor). */
  readonly origin: 'hud' | 'history' | 'model';
  readonly commandId?: string;
  readonly featureIndex?: number;
}

export interface ResolveFeatureDiagnosticInput {
  readonly error: FeatureFailure;
  readonly bodies: readonly BodyResult[];
  readonly doc?: StudioDoc;
  readonly selection?: Selection;
  readonly commandId?: string;
  readonly values?: Values;
  readonly featureIndex?: number;
  readonly node?: ModelNode;
  readonly origin?: 'hud' | 'history' | 'model';
}

/** Runtime guard for #907 `KernelDiagnostic` payloads. */
export function isKernelDiagnostic(value: unknown): value is KernelDiagnostic {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  if (typeof d.diagnosticCode !== 'string' || !d.diagnosticCode) return false;
  if (d.entityIds !== undefined && (!Array.isArray(d.entityIds) || !d.entityIds.every(x => typeof x === 'string'))) return false;
  if (d.measured !== undefined && (typeof d.measured !== 'number' || !Number.isFinite(d.measured))) return false;
  if (d.limit !== undefined && (typeof d.limit !== 'number' || !Number.isFinite(d.limit))) return false;
  if (d.unit !== undefined && d.unit !== 'mm' && d.unit !== 'deg' && d.unit !== 'count' && d.unit !== 'ratio') return false;
  if (d.location !== undefined && (!Array.isArray(d.location) || d.location.length !== 3 || !d.location.every(x => typeof x === 'number' && Number.isFinite(x)))) return false;
  if (d.recoveryHint !== undefined && typeof d.recoveryHint !== 'string') return false;
  if (d.context !== undefined && (typeof d.context !== 'object' || d.context === null || Array.isArray(d.context))) return false;
  return true;
}

/** Extracts an attached #907 `KernelDiagnostic` from a `FeatureFailure` if present. */
export function readNativeDiagnostic(error: FeatureFailure): KernelDiagnostic | undefined {
  const maybe = (error as FeatureFailure & { diagnostic?: unknown }).diagnostic;
  return isKernelDiagnostic(maybe) ? maybe : undefined;
}

function roundSafe(value: number, unit: KernelDiagnosticUnit): number {
  if (!Number.isFinite(value)) return value;
  const decimals = unit === 'deg' ? 1 : value >= 10 ? 1 : value >= 1 ? 2 : 3;
  const scale = 10 ** decimals;
  return Math.floor(value * scale) / scale;
}

export function formatDiagnosticValue(value: number, unit: KernelDiagnosticUnit = 'mm'): string {
  const rounded = Math.abs(value) >= 100
    ? value.toFixed(1)
    : Math.abs(value) >= 1
      ? Number(value.toFixed(2)).toString()
      : Number(value.toFixed(3)).toString();
  if (unit === 'deg') return `${rounded}°`;
  if (unit === 'ratio') return `${rounded}×`;
  if (unit === 'count') return `${Math.round(value)}`;
  return `${rounded} mm`;
}

const isSewUnmatchedCount = (diagnostic: KernelDiagnostic): boolean =>
  diagnostic.diagnosticCode === 'SEW_UNMATCHED_EDGES' && diagnostic.unit === 'count';

export function diagnosticMetricLabels(diagnostic: KernelDiagnostic, measurementDefault: 'Requested' | 'Measured') {
  if (isSewUnmatchedCount(diagnostic)) return { measured: 'Unmatched edges', limit: 'Required unmatched edges' };
  if (isIndeterminateSewCorner(diagnostic)) return { measured: 'Estimated gap', limit: 'Weld tolerance' };
  return { measured: measurementDefault, limit: 'Safe max' };
}

export const isIndeterminateSewCorner = (diagnostic: KernelDiagnostic): boolean => diagnostic.diagnosticCode === 'SEW_INDETERMINATE_CORNER';

/** Classifies a feature refusal into one of the top CAD diagnostic families. */
export function classifyDiagnosticFamily(
  error: FeatureFailure,
  native?: KernelDiagnostic,
  commandId?: string,
  node?: ModelNode,
): DiagnosticFamily {
  const code = (native?.diagnosticCode ?? error.code ?? '').toUpperCase();
  const text = `${error.title} ${error.detail} ${error.hint}`.toLowerCase();
  const cmd = (commandId ?? node?.kind ?? '').toLowerCase();

  // 1. Explicit diagnostic codes take highest priority (native #907 or mapped error codes).
  if (code === 'SEW_UNMATCHED_EDGES' || code.startsWith('SEW')) return 'sew';
  if (code.startsWith('SHELL')) return 'shell';
  if (code.startsWith('CHAMFER')) return 'chamfer';
  if (code.startsWith('FILLET') || code.includes('RADIUS_EXCEEDS')) return 'fillet';
  if (code.startsWith('DRAFT')) return 'draft';
  if (code.startsWith('BEAD') || code.startsWith('FRAME')) return 'frame';

  // 2. Explicit active command or edited feature node kind wins over generic prose words
  //    (e.g. a Split/Draft/Boolean error mentioning "closed shell" must not be misclassified as 'shell').
  if (cmd) {
    if (cmd === 'shell') return 'shell';
    if (cmd === 'chamfer') return 'chamfer';
    if (cmd.includes('fillet') || cmd === 'full-round') return 'fillet';
    if (cmd === 'draft' || cmd === 'pivot-face') return 'draft';
    if (cmd === 'sew') return 'sew';
    if (cmd.startsWith('frame')) return 'frame';
    return 'generic';
  }

  // 3. Prose fallback only when neither diagnostic code nor command/node kind identifies the family.
  if (/\bshell\b/.test(text)) return 'shell';
  if (/\bchamfer\b/.test(text)) return 'chamfer';
  if (/\bfillet\b/.test(text)) return 'fillet';
  if (/\bdraft\b/.test(text)) return 'draft';
  if (/\bsew(?:ing)?\b/.test(text)) return 'sew';
  if (/\b(?:butt[- ]joint|weld bead|frame member)\b/.test(text)) return 'frame';
  return 'generic';
}

const ENTITY_ID_RE = /\b(?:n\d+\.[a-z0-9_[\]-]+(?:\|n\d+\.[a-z0-9_[\]-]+)?|b\d+)\b/gi;
const COORD_RE = /\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/;

function parseEntityIdsFromText(text: string): string[] {
  const matches = text.match(ENTITY_ID_RE) ?? [];
  return [...new Set(matches)];
}

function parseLocationFromText(text: string): readonly [number, number, number] | undefined {
  const m = COORD_RE.exec(text);
  if (!m) return undefined;
  const coords: [number, number, number] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return coords.every(Number.isFinite) ? coords : undefined;
}

function parseNumericBoundsFromText(
  family: DiagnosticFamily,
  text: string,
  values?: Values,
  node?: ModelNode,
): { measured?: number; limit?: number; unit?: KernelDiagnosticUnit } {
  const unit: KernelDiagnosticUnit = family === 'draft' ? 'deg' : 'mm';

  // Pattern 1: explicit "measured ... > / exceeds / max ... limit"
  const pairMm = /(-?\d+(?:\.\d+)?)\s*mm\b[^.\n]{0,60}?\b(?:exceeds?|over|greater than|larger than|max(?:imum)?|limit|<=|at most|must be (?:under|below|less than))\s*(?:of\s*)?(-?\d+(?:\.\d+)?)\s*mm/i.exec(text);
  if (pairMm) {
    return { measured: Number(pairMm[1]), limit: Number(pairMm[2]), unit: 'mm' };
  }

  // Pattern 2: "safe max: 2.8 mm" / "max 2.8 mm" / "limit 2.8 mm" / "at most 2.8 mm"
  const maxMm = /\b(?:safe\s+max|maximum|max|limit|at\s+most|must\s+be\s+(?:under|below|less\s+than))\s*:?\s*(-?\d+(?:\.\d+)?)\s*mm\b/i.exec(text);
  const maxDeg = /\b(?:below|under|less\s+than|max(?:imum)?|limit)\s*:?\s*(-?\d+(?:\.\d+)?)\s*(?:°|deg)/i.exec(text);

  // Extract currently requested value from HUD values or edited feature node.
  let measured: number | undefined;
  if (family === 'shell') {
    const raw = values?.t ?? (isShellNode(node) ? node.thickness : undefined);
    if (typeof raw === 'number' || (typeof raw === 'string' && raw !== '')) {
      const n = Number(raw);
      if (Number.isFinite(n)) measured = n;
    }
  } else if (family === 'fillet') {
    const raw = values?.r ?? values?.radius ?? (node?.kind === 'fillet' ? (node as { radius?: unknown }).radius : undefined);
    if (typeof raw === 'number' || (typeof raw === 'string' && raw !== '')) {
      const n = Number(raw);
      if (Number.isFinite(n)) measured = n;
    }
  } else if (family === 'chamfer') {
    const raw1 = values?.d ?? values?.distance ?? (node?.kind === 'chamfer' ? (node as { distance?: unknown }).distance : undefined);
    const raw2 = values?.d2 ?? values?.distance2 ?? (node?.kind === 'chamfer' ? (node as { distance2?: unknown }).distance2 : undefined);
    const n1 = typeof raw1 === 'number' || (typeof raw1 === 'string' && raw1 !== '') ? Number(raw1) : NaN;
    const n2 = typeof raw2 === 'number' || (typeof raw2 === 'string' && raw2 !== '') ? Number(raw2) : NaN;
    const picked = Number.isFinite(n2) && (!Number.isFinite(n1) || n2 > n1) ? n2 : n1;
    if (Number.isFinite(picked)) measured = picked;
  } else if (family === 'draft') {
    const raw = values?.deg ?? values?.angle ?? (node?.kind === 'draft' ? (node as { angle?: unknown }).angle : undefined);
    if (typeof raw === 'number' || (typeof raw === 'string' && raw !== '')) {
      const n = Number(raw);
      if (Number.isFinite(n)) measured = n;
    }
  } else if (family === 'sew') {
    const gap = /\bgap\s*(?:of\s*)?(-?\d+(?:\.\d+)?)\s*mm\b/i.exec(text);
    if (gap) measured = Number(gap[1]);
  }

  if (maxMm) return { measured, limit: Number(maxMm[1]), unit: 'mm' };
  if (maxDeg) return { measured, limit: Number(maxDeg[1]), unit: 'deg' };

  // Pattern 3: Draft 45° hard limit
  if (family === 'draft' && measured !== undefined && Math.abs(measured) >= 45) {
    return { measured, limit: 44, unit: 'deg' };
  }

  return { ...(measured !== undefined ? { measured, unit } : {}) };
}

/** Collects entity IDs from the active viewport selection as fallback when kernel text omits explicit names. */
function selectionEntityIds(selection: Selection | undefined, bodies: readonly BodyResult[]): string[] {
  if (!selection) return [];
  const ids: string[] = [];
  for (const ref of selection.edges) {
    const name = bodies[ref.body]?.mesh.edges[ref.edge]?.names[0];
    if (name) ids.push(name);
  }
  for (const ref of selection.faces) {
    const face = bodies[ref.body]?.mesh.faces[ref.face];
    const name = face?.nativePlaneName ?? face?.name.split('+')[0];
    if (name) ids.push(name);
  }
  for (const bodyIndex of selection.bodies) {
    const key = bodies[bodyIndex]?.key;
    if (key) ids.push(key);
  }
  return [...new Set(ids)];
}

/** Resolves persistent face/edge/body IDs against evaluated bodies to obtain 3D centroids and edge segments. */
export function resolveDiagnosticEntities(
  entityIds: readonly string[],
  bodies: readonly BodyResult[],
): ResolvedDiagnosticEntity[] {
  const out: ResolvedDiagnosticEntity[] = [];
  const seen = new Set<string>();

  for (const rawId of entityIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    let matched = false;
    for (let bIdx = 0; bIdx < bodies.length; bIdx++) {
      const body = bodies[bIdx];
      const mesh = body.mesh;

      // 1. Edge match (e.g. "n1.side0|n1.top")
      const eIdx = mesh.edges.findIndex(e => e.names.includes(id));
      if (eIdx >= 0) {
        const edge = mesh.edges[eIdx];
        const mid: [number, number, number] = [
          (edge.a[0] + edge.b[0]) / 2,
          (edge.a[1] + edge.b[1]) / 2,
          (edge.a[2] + edge.b[2]) / 2,
        ];
        const segments: Array<readonly [Vec3, Vec3]> = [[edge.a, edge.b] as const];
        out.push({
          id,
          kind: 'edge',
          centroid: mid,
          segments,
          edgeRef: { body: bIdx, edge: eIdx },
          bodyIndex: bIdx,
        });
        matched = true;
        break;
      }

      // 2. Face match (e.g. "n2.side3" or "n1.top")
      const fIdx = mesh.faces.findIndex(f =>
        f.name === id || f.nativePlaneName === id || f.name.split('+').includes(id),
      );
      if (fIdx >= 0) {
        const face = mesh.faces[fIdx];
        // Collect boundary edges touching this face for crisp 3D outline highlighting.
        const faceNames = new Set([id, face.name, ...(face.nativePlaneName ? [face.nativePlaneName] : []), ...face.name.split('+')]);
        const segments: Array<readonly [Vec3, Vec3]> = [];
        for (const edge of mesh.edges) {
          const touches = edge.names.some(en => en.split('|').some(part => faceNames.has(part)));
          if (!touches) continue;
          segments.push([edge.a, edge.b] as const);
        }
        out.push({
          id,
          kind: 'face',
          centroid: [face.centroid[0], face.centroid[1], face.centroid[2]],
          ...(segments.length > 0 ? { segments } : {}),
          faceRef: { body: bIdx, face: fIdx },
          bodyIndex: bIdx,
        });
        matched = true;
        break;
      }

      // 3. Body key match (e.g. "b1")
      if (body.key === id) {
        const { min, max } = mesh.bounds;
        out.push({
          id,
          kind: 'body',
          centroid: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
          bodyIndex: bIdx,
        });
        matched = true;
        break;
      }
    }

    if (!matched) {
      out.push({ id, kind: id.includes('|') ? 'edge' : id.startsWith('b') && /^b\d+$/.test(id) ? 'body' : 'face' });
    }
  }
  return out;
}

/** Estimates a conservative safe geometric upper bound when the kernel error did not carry an explicit numeric limit. */
function estimateGeometrySafeLimit(
  family: DiagnosticFamily,
  measured: number | undefined,
  entities: readonly ResolvedDiagnosticEntity[],
  bodies: readonly BodyResult[],
): { limit: number; unit: KernelDiagnosticUnit } | null {
  const targetBody = bodies[entities[0]?.bodyIndex ?? 0];
  if (targetBody?.topology?.kind === 'sheet') return null;

  if (family === 'shell') {
    const body = targetBody;
    if (!body) return null;
    const { min, max } = body.mesh.bounds;
    const minDim = Math.min(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    if (!Number.isFinite(minDim) || minDim <= 0) return null;
    // Safe wall thickness leaves a non-degenerate cavity (< 40% of thinnest span).
    const safe = roundSafe(minDim * 0.35, 'mm');
    if (safe > 0 && (measured === undefined || safe < measured)) {
      return { limit: safe, unit: 'mm' };
    }
  }

  if (family === 'fillet' || family === 'chamfer') {
    const edgeEntity = entities.find(e => e.kind === 'edge' && e.segments?.length);
    if (edgeEntity?.segments?.length) {
      let edgeLen = 0;
      for (const [a, b] of edgeEntity.segments) {
        edgeLen += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      }
      // Also check body minimum dimension so the radius fits adjacent faces.
      const body = bodies[edgeEntity.bodyIndex ?? 0];
      const minDim = body
        ? Math.min(
            body.mesh.bounds.max[0] - body.mesh.bounds.min[0],
            body.mesh.bounds.max[1] - body.mesh.bounds.min[1],
            body.mesh.bounds.max[2] - body.mesh.bounds.min[2],
          )
        : edgeLen;
      const bound = Math.min(edgeLen * 0.4, minDim * 0.35);
      const safe = roundSafe(bound, 'mm');
      if (safe > 0 && (measured === undefined || safe < measured)) {
        return { limit: safe, unit: 'mm' };
      }
    }
  }

  if (family === 'draft' && measured !== undefined) {
    const abs = Math.abs(measured);
    if (abs >= 45) {
      return { limit: measured < 0 ? -40 : 40, unit: 'deg' };
    }
    if (abs > 1) {
      const reduced = roundSafe(abs * 0.5, 'deg');
      if (reduced > 0) return { limit: measured < 0 ? -reduced : reduced, unit: 'deg' };
    }
  }

  return null;
}

function fieldKeyForFamily(family: DiagnosticFamily, values?: Values, node?: ModelNode): string | null {
  if (family === 'shell') {
    if (values) return 't' in values ? 't' : null;
    if (node) return isShellNode(node) ? 'thickness' : null;
    return 't';
  }
  if (family === 'fillet') {
    if (values) return 'r' in values ? 'r' : 'radius' in values ? 'radius' : null;
    if (node) return node.kind === 'fillet' ? 'radius' : null;
    return 'r';
  }
  if (family === 'chamfer') {
    if (values) return 'd' in values ? 'd' : 'distance' in values ? 'distance' : null;
    if (node) return node.kind === 'chamfer' ? 'distance' : null;
    return 'd';
  }
  if (family === 'draft') {
    if (values) return 'deg' in values ? 'deg' : 'angle' in values ? 'angle' : null;
    if (node) return node.kind === 'draft' ? 'angle' : null;
    return 'deg';
  }
  if (family === 'sew') {
    if (values && 'tolerance' in values) return 'tolerance';
    return null;
  }
  return null;
}

function buildDiagnosticSummary(
  family: DiagnosticFamily,
  diagnostic: KernelDiagnostic,
  failure: FeatureFailure,
  safeRepair: SafeLimitRepair | null,
): string {
  const familyLabel = family === 'generic'
    ? failure.title
    : family[0].toUpperCase() + family.slice(1);
  const entityLabel = diagnostic.entityIds?.[0];
  const unit = diagnostic.unit ?? (family === 'draft' ? 'deg' : 'mm');

  if (family === 'shell' && diagnostic.measured !== undefined && safeRepair) {
    return `Shell ${formatDiagnosticValue(diagnostic.measured, unit)} collapses wall${entityLabel ? ` at ${entityLabel}` : ''} — safe max: ${formatDiagnosticValue(safeRepair.value, safeRepair.unit)}`;
  }
  if ((family === 'fillet' || family === 'chamfer') && diagnostic.measured !== undefined && safeRepair) {
    return `${familyLabel} ${formatDiagnosticValue(diagnostic.measured, unit)} exceeds geometry${entityLabel ? ` at ${entityLabel}` : ''} — safe max: ${formatDiagnosticValue(safeRepair.value, safeRepair.unit)}`;
  }
  if (family === 'draft' && diagnostic.measured !== undefined && safeRepair) {
    return `Draft ${formatDiagnosticValue(diagnostic.measured, unit)} fails${entityLabel ? ` at ${entityLabel}` : ''} — safe angle: ${formatDiagnosticValue(safeRepair.value, safeRepair.unit)}`;
  }
  if (family === 'sew') {
    if (isIndeterminateSewCorner(diagnostic)) return failure.title;
    if (isSewUnmatchedCount(diagnostic)) {
      const n = diagnostic.measured;
      return n === undefined ? 'Sew has unmatched edges' : `Sew: ${formatDiagnosticValue(n, 'count')} unmatched ${n === 1 ? 'edge' : 'edges'}`;
    }
    const gapText = diagnostic.measured !== undefined ? ` ${formatDiagnosticValue(diagnostic.measured, 'mm')} gap` : ' open gap';
    const locText = diagnostic.location
      ? ` at (${diagnostic.location.map(n => Number(n.toFixed(2))).join(', ')}) mm`
      : entityLabel ? ` at ${entityLabel}` : '';
    return `Sew${gapText}${locText}${safeRepair ? ` — safe limit: ${formatDiagnosticValue(safeRepair.value, safeRepair.unit)}` : ''}`;
  }
  if (family === 'frame') {
    const limitText = safeRepair ? ` — safe max: ${formatDiagnosticValue(safeRepair.value, safeRepair.unit)}` : '';
    return `${failure.title}${entityLabel ? ` (${entityLabel})` : ''}${limitText}`;
  }
  if (diagnostic.measured !== undefined && diagnostic.limit !== undefined) {
    return `${failure.title}: ${formatDiagnosticValue(diagnostic.measured, unit)} vs limit ${formatDiagnosticValue(diagnostic.limit, unit)}${entityLabel ? ` at ${entityLabel}` : ''}`;
  }
  return entityLabel ? `${failure.title} · ${entityLabel}` : failure.title;
}

/**
 * Resolves any `FeatureFailure` (with or without a #907 native `KernelDiagnostic`) into a complete
 * 3D-anchored `ResolvedFeatureDiagnostic` ready for viewport overlay, 1-click safe repair, and AI handoff.
 */
export function resolveFeatureDiagnostic(input: ResolveFeatureDiagnosticInput): ResolvedFeatureDiagnostic {
  const { error, bodies, selection, commandId, values, featureIndex, node, origin = 'hud' } = input;
  const native = readNativeDiagnostic(error);
  const family = classifyDiagnosticFamily(error, native, commandId, node);
  const fullText = `${error.title}. ${error.detail} ${error.hint}`;

  const parsedIds = parseEntityIdsFromText(fullText);
  const selIds = selectionEntityIds(selection, bodies);
  const entityIds = native?.entityIds?.length
    ? [...native.entityIds]
    : parsedIds.length > 0
      ? parsedIds
      : selIds;

  const entities = resolveDiagnosticEntities(entityIds, bodies);
  const parsedBounds = parseNumericBoundsFromText(family, fullText, values, node);
  const measured = native?.measured ?? parsedBounds.measured;
  let limit = native?.limit ?? parsedBounds.limit;
  let unit: KernelDiagnosticUnit | undefined = native?.unit ?? parsedBounds.unit;
  let repairSource: SafeLimitRepair['source'] = native?.limit !== undefined
    ? 'kernel-diagnostic'
    : parsedBounds.limit !== undefined
      ? 'detail-parse'
      : 'geometry-bound';

  const nonNumericRefusal = error.code === 'CAPABILITY'
    || error.code === 'REFERENCE'
    || error.code === 'BAD_REFERENCE'
    || error.code === 'INPUT'
    || error.code === 'NO_TARGET'
    || error.code === 'SELECTION';

  if (limit === undefined && !nonNumericRefusal) {
    const estimated = estimateGeometrySafeLimit(family, measured, entities, bodies);
    if (estimated) {
      limit = estimated.limit;
      unit = estimated.unit;
      repairSource = 'geometry-bound';
    }
  }

  const location = native?.location ?? parseLocationFromText(fullText);
  const diagnostic: KernelDiagnostic = {
    diagnosticCode: native?.diagnosticCode ?? error.code ?? `${family.toUpperCase()}_REFUSAL`,
    ...(entityIds.length > 0 ? { entityIds } : {}),
    ...(measured !== undefined ? { measured } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(unit ? { unit } : {}),
    ...(location ? { location } : {}),
    ...(native?.recoveryHint || error.hint ? { recoveryHint: native?.recoveryHint ?? error.hint } : {}),
    ...(native?.context ? { context: native.context } : {}),
  };

  // Compute 1-click deterministic safe-limit repair when a finite safe numeric bound exists.
  let safeRepair: SafeLimitRepair | null = null;
  const fieldKey = fieldKeyForFamily(family, values, node);
  const unitMatchesFamily = family === 'draft'
    ? unit === 'deg'
    : family === 'shell' || family === 'fillet' || family === 'chamfer' || family === 'sew'
      ? unit === 'mm'
      : false;
  if (fieldKey && limit !== undefined && Number.isFinite(limit) && unit && unitMatchesFamily && !isIndeterminateSewCorner(diagnostic) && !isSewUnmatchedCount(diagnostic)) {
    let candidate = limit;
    if (unit === 'deg' && family === 'draft') {
      const sign = measured !== undefined && measured < 0 && candidate > 0 ? -1 : 1;
      const mag = Math.abs(candidate) >= 45 ? 44 : Math.abs(candidate);
      candidate = (candidate < 0 ? -1 : sign) * mag;
    }
    const safeVal = roundSafe(candidate, unit);
    const valid = unit === 'deg' ? safeVal !== 0 && Math.abs(safeVal) < 45 : safeVal > 0;
    const distinct = measured === undefined || Math.abs(safeVal - measured) > 1e-6;
    if (valid && distinct) {
      safeRepair = {
        fieldKey,
        label: `Apply safe value (${formatDiagnosticValue(safeVal, unit)})`,
        value: safeVal,
        unit,
        ...(measured !== undefined ? { measured } : {}),
        limit,
        source: repairSource,
      };
    }
  }

  // Anchor 3D callout at diagnostic.location -> primary entity centroid -> midpoint of first segment -> body center.
  const firstSegment = entities.find(e => e.segments?.length)?.segments?.[0];
  const segmentMid: readonly [number, number, number] | null = firstSegment
    ? [
        (firstSegment[0][0] + firstSegment[1][0]) / 2,
        (firstSegment[0][1] + firstSegment[1][1]) / 2,
        (firstSegment[0][2] + firstSegment[1][2]) / 2,
      ]
    : null;
  const fallbackBodyCenter: readonly [number, number, number] | null = bodies[0]
    ? [
        (bodies[0].mesh.bounds.min[0] + bodies[0].mesh.bounds.max[0]) / 2,
        (bodies[0].mesh.bounds.min[1] + bodies[0].mesh.bounds.max[1]) / 2,
        (bodies[0].mesh.bounds.min[2] + bodies[0].mesh.bounds.max[2]) / 2,
      ]
    : null;
  const anchorPoint = diagnostic.location
    ?? entities.find(e => e.centroid)?.centroid
    ?? segmentMid
    ?? fallbackBodyCenter;

  const summary = buildDiagnosticSummary(family, diagnostic, error, safeRepair);
  const aiChips = entities
    .filter((e): e is ResolvedDiagnosticEntity & { kind: 'face' | 'edge' | 'body' } => e.kind !== 'point')
    .slice(0, 6)
    .map(e => ({ kind: e.kind, name: e.id }));

  return {
    failure: error,
    diagnostic,
    family,
    severity: 'error',
    summary,
    entities,
    anchorPoint,
    safeRepair,
    aiChips,
    origin,
    ...(commandId ? { commandId } : {}),
    ...(featureIndex !== undefined ? { featureIndex } : {}),
  };
}

/**
 * Applies a deterministic safe-limit repair directly to a committed `ModelNode` (zero LLM round-trip).
 * Returns `null` if the node kind does not match the repair field.
 */
export function applyDiagnosticSafeRepairToNode(node: ModelNode, repair: SafeLimitRepair): ModelNode | null {
  if (isShellNode(node) && (repair.fieldKey === 't' || repair.fieldKey === 'thickness')) {
    return { ...node, thickness: repair.value };
  }
  if (node.kind === 'fillet' && (repair.fieldKey === 'r' || repair.fieldKey === 'radius')) {
    return { ...node, radius: repair.value };
  }
  if (node.kind === 'chamfer' && (repair.fieldKey === 'd' || repair.fieldKey === 'distance')) {
    return { ...node, distance: repair.value };
  }
  if (node.kind === 'chamfer' && (repair.fieldKey === 'd2' || repair.fieldKey === 'distance2')) {
    return { ...node, distance2: repair.value };
  }
  if (node.kind === 'draft' && (repair.fieldKey === 'deg' || repair.fieldKey === 'angle')) {
    return { ...node, angle: repair.value };
  }
  return null;
}

/**
 * Builds a `Selection` targeting the resolved offending faces/edges/bodies so Studio can highlight
 * and attach them to the AI Chat turn context (#908).
 */
export function selectionFromDiagnostic(resolved: ResolvedFeatureDiagnostic): Selection | null {
  const faces = resolved.entities.flatMap(e => (e.faceRef ? [{ body: e.faceRef.body, face: e.faceRef.face }] : []));
  const edges = resolved.entities.flatMap(e => (e.edgeRef ? [{ body: e.edgeRef.body, edge: e.edgeRef.edge }] : []));
  const bodies = resolved.entities
    .filter(e => e.kind === 'body' && e.bodyIndex !== undefined)
    .map(e => e.bodyIndex!);
  if (!faces.length && !edges.length && !bodies.length) return null;
  return { faces, edges, bodies };
}

/**
 * Builds a structured AI Chat outbox payload carrying the exact `KernelDiagnostic` JSON,
 * offending entity chips, and live viewport capture flag (#908) for 1-click AI repair handoff.
 */
export function buildDiagnosticAiHandoff(resolved: ResolvedFeatureDiagnostic): ChatOutboxMessage {
  const target = resolved.failure.failedFeature
    ?? (resolved.commandId ? `${resolved.commandId} command` : 'the failing feature');
  const payload = {
    ...resolved.diagnostic,
    title: resolved.failure.title,
    ...(resolved.failure.failedFeature ? { failedFeature: resolved.failure.failedFeature } : {}),
    ...(resolved.commandId ? { command: resolved.commandId } : {}),
    ...(resolved.featureIndex !== undefined ? { featureIndex: resolved.featureIndex } : {}),
  };
  const text = [
    `Fix the kernel refusal on ${target}: ${resolved.summary}.`,
    'Propose the minimal geometry or parameter adjustment that preserves design intent and clears the refusal.',
    `[KernelDiagnostic]\n${JSON.stringify(payload)}`,
  ].join('\n\n');

  return {
    id: Date.now(),
    text,
    includeViewport: true,
    ...(resolved.aiChips.length > 0 ? { chips: resolved.aiChips } : {}),
  };
}
