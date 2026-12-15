/**
 * Bidirectional React JSX CAD DSL ↔ parameter binding helpers (#1702 Phase 3).
 *
 * Pure, DOM-free utilities that extract parameter definitions from declarative `<Part>`
 * JSX trees, apply live numeric overrides without mutating the source element, and
 * serialize deterministic parameter snippets for live code ↔ slider editors.
 */
import type * as React from 'react';
import type { CadPartDocument } from '@barocss/cad';
import { compileCadElement } from './dsl-compiler.js';
import type { CadParameterDefinition } from './sdk-controls.js';

export interface DerivedParameterBounds {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export interface ExtractedDslParameters {
  readonly document: CadPartDocument;
  readonly parameters: Readonly<Record<string, number>>;
  readonly definitions: readonly CadParameterDefinition[];
}

export interface BoundDslParametersResult {
  readonly document: CadPartDocument;
  readonly parameters: Readonly<Record<string, number>>;
  readonly changedKeys: readonly string[];
}

export interface SerializeDslParametersOptions {
  /** Decimal precision for floating values. Default: 3. */
  readonly maxDecimals?: number;
  /** Render single-line or multiline JSX `parameters={{ ... }}` snippet. Default: 'multiline'. */
  readonly format?: 'inline' | 'multiline';
}

const COUNT_NAME_RE =
  /^(count|num|qty|teeth|holes|copies|ribs|fins|blades|slots|rows|cols|steps|segments|sides|turns|bolts)\b|_(count|num|qty|teeth|holes|copies|ribs|fins|blades|slots|rows|cols|steps|segments|sides|turns|bolts)$/i;
const ANGLE_NAME_RE = /(^|_)(angle|deg|degrees|tilt|draft|twist|taper|sweep_angle)$/i;
const RATIO_NAME_RE = /(^|_)(ratio|factor|scale)$/i;

/**
 * Infers a sensible engineering display unit (`mm`, `°`, `×`, or `""` for integer counts)
 * from a CAD parameter identifier.
 */
export function inferCadParameterUnit(name: string): string {
  const n = name.trim();
  if (COUNT_NAME_RE.test(n)) return '';
  if (ANGLE_NAME_RE.test(n)) return '°';
  if (RATIO_NAME_RE.test(n)) return '×';
  return 'mm';
}

/**
 * Computes conservative, tactile slider bounds for an arbitrary numeric CAD parameter.
 */
export function deriveCadParameterBounds(name: string, value: number): DerivedParameterBounds {
  const unit = inferCadParameterUnit(name);
  const base = Number.isFinite(value) ? value : 10;
  if (unit === '') {
    const rounded = Math.max(1, Math.round(base));
    return {
      min: 1,
      max: Math.max(rounded * 2, rounded + 8),
      step: 1,
    };
  }
  if (unit === '°') {
    const maxAngle = base > 180 ? 360 : 180;
    return {
      min: base < 0 ? -maxAngle : 0,
      max: maxAngle,
      step: 1,
    };
  }
  if (unit === '×') {
    const span = Math.max(1, Math.abs(base));
    return {
      min: base > 0 ? Number(Math.max(0.1, base * 0.25).toFixed(2)) : Number((base - span).toFixed(2)),
      max: Number((base + span * 1.5).toFixed(2)),
      step: 0.05,
    };
  }
  // Linear millimetre dimensions
  if (base <= 0) {
    const span = Math.max(10, Math.abs(base) * 2);
    return { min: Math.floor(base - span), max: Math.ceil(base + span), step: 0.5 };
  }
  const min = Math.max(0.5, Number((base * 0.25).toFixed(2)));
  const max = Math.max(base + 10, Number((base * 2.5).toFixed(2)));
  const step = base >= 20 ? 1 : base >= 5 ? 0.5 : 0.1;
  return { min, max, step };
}

/**
 * Builds an ordered list of `CadParameterDefinition` entries from a plain numeric
 * `parameters` record, merging optional caller-supplied definition overrides.
 */
export function deriveCadParameterDefinitions(
  parameters: Readonly<Record<string, number>> | undefined,
  overrides?: readonly CadParameterDefinition[],
): readonly CadParameterDefinition[] {
  const overrideMap = new Map<string, CadParameterDefinition>();
  if (overrides) {
    for (const def of overrides) {
      overrideMap.set(def.name, def);
    }
  }
  const seen = new Set<string>();
  const names: string[] = [];
  if (overrides) {
    for (const def of overrides) {
      if (!seen.has(def.name)) {
        seen.add(def.name);
        names.push(def.name);
      }
    }
  }
  for (const key of Object.keys(parameters ?? {})) {
    const raw = parameters?.[key];
    if (typeof raw === 'number' && Number.isFinite(raw) && !seen.has(key)) {
      seen.add(key);
      names.push(key);
    }
  }

  return names.map(name => {
    const override = overrideMap.get(name);
    const rawVal = parameters?.[name];
    const defaultValue =
      override?.defaultValue !== undefined && Number.isFinite(override.defaultValue)
        ? override.defaultValue
        : typeof rawVal === 'number' && Number.isFinite(rawVal)
          ? rawVal
          : 0;
    const inferredBounds = deriveCadParameterBounds(name, defaultValue);
    const inferredUnit = inferCadParameterUnit(name);
    return {
      name,
      label: override?.label ?? name,
      defaultValue,
      min: override?.min ?? inferredBounds.min,
      max: override?.max ?? inferredBounds.max,
      step: override?.step ?? inferredBounds.step,
      ...(override?.unit !== undefined ? { unit: override.unit } : inferredUnit ? { unit: inferredUnit } : {}),
    };
  });
}

function numericParametersOf(doc: CadPartDocument): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(doc.parameters ?? {})) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Compiles a declarative React JSX CAD `<Part>` element and extracts its document,
 * numeric parameter table, and derived `CadParameterDefinition` slider metadata.
 */
export function extractDslParameters(
  element: React.ReactElement,
  overrides?: readonly CadParameterDefinition[],
): ExtractedDslParameters {
  const document = compileCadElement(element);
  const parameters = numericParametersOf(document);
  const definitions = deriveCadParameterDefinitions(parameters, overrides);
  return { document, parameters, definitions };
}

/**
 * Compiles a declarative React JSX CAD `<Part>` element and applies finite numeric
 * parameter overrides without mutating the source JSX tree.
 */
export function bindDslParameters(
  element: React.ReactElement,
  patch: Readonly<Record<string, number>>,
): BoundDslParametersResult {
  const compiled = compileCadElement(element);
  const baseParams = numericParametersOf(compiled);
  const merged: Record<string, number> = { ...baseParams };
  const changedKeys: string[] = [];

  for (const [name, raw] of Object.entries(patch)) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    if (!Object.is(merged[name], raw)) {
      changedKeys.push(name);
    }
    merged[name] = raw;
  }

  const document: CadPartDocument =
    changedKeys.length === 0
      ? compiled
      : {
          ...compiled,
          parameters: {
            ...(compiled.parameters ?? {}),
            ...merged,
          },
        };

  return {
    document,
    parameters: merged,
    changedKeys,
  };
}

function formatSnippetNumber(value: number, maxDecimals: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Number(value.toFixed(maxDecimals));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * Formats a parameter map as a clean, deterministic JSX `parameters={{ ... }}` prop snippet
 * for live code ↔ slider synchronization in sandboxed DSL editors.
 */
export function serializeDslParametersSnippet(
  parameters: Readonly<Record<string, number>>,
  options: SerializeDslParametersOptions = {},
): string {
  const maxDecimals = options.maxDecimals !== undefined && Number.isFinite(options.maxDecimals)
    ? Math.min(12, Math.max(0, Math.trunc(options.maxDecimals)))
    : 3;
  const format = options.format ?? 'multiline';
  const entries = Object.entries(parameters).filter(([, v]) => typeof v === 'number' && Number.isFinite(v));
  if (entries.length === 0) return 'parameters={{}}';

  const parts = entries.map(([k, v]) => {
    const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
    return `${key}: ${formatSnippetNumber(v, maxDecimals)}`;
  });

  if (format === 'inline') {
    return `parameters={{ ${parts.join(', ')} }}`;
  }
  return `parameters={{\n${parts.map(line => `  ${line},`).join('\n')}\n}}`;
}
