/**
 * Headless React CAD hooks for parametric controls, section/clipping planes, and 3D measurement (#1702).
 */
import * as React from 'react';
import type { UseCadDocumentResult } from './sdk-hooks.js';

export type CadVec3 = readonly [number, number, number];

// ---------------------------------------------------------------------------
// useCadParameters
// ---------------------------------------------------------------------------

export interface CadParameterDefinition {
  readonly name: string;
  readonly label?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly defaultValue?: number;
}

export interface CadParameterEntry {
  readonly name: string;
  readonly label: string;
  readonly value: number;
  readonly defaultValue: number;
  readonly dirty: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
}

export interface UseCadParametersResult {
  readonly entries: readonly CadParameterEntry[];
  readonly values: Readonly<Record<string, number>>;
  readonly hasChanges: boolean;
  readonly set: (name: string, value: number) => void;
  readonly setMany: (patch: Readonly<Record<string, number>>) => void;
  readonly reset: (name: string) => void;
  readonly resetAll: () => void;
}

function clampParameterValue(value: number, def?: CadParameterDefinition): number | null {
  if (!Number.isFinite(value)) return null;
  let clamped = value;
  if (def?.min !== undefined && Number.isFinite(def.min)) clamped = Math.max(def.min, clamped);
  if (def?.max !== undefined && Number.isFinite(def.max)) clamped = Math.min(def.max, clamped);
  return clamped;
}

/**
 * Headless parameter binding hook built on top of `useCadDocument`.
 * Provides clamped numeric updates, dirty tracking against initial defaults, and per-parameter or full reset.
 */
export function useCadParameters(
  doc: Pick<UseCadDocumentResult, 'document' | 'setParameter' | 'setParameters'>,
  definitions?: readonly CadParameterDefinition[],
): UseCadParametersResult {
  const defaultsRef = React.useRef<Record<string, number> | null>(null);
  if (defaultsRef.current === null) {
    const initial: Record<string, number> = {};
    for (const [k, v] of Object.entries(doc.document.parameters ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v)) initial[k] = v;
    }
    if (definitions) {
      for (const def of definitions) {
        if (def.defaultValue !== undefined && Number.isFinite(def.defaultValue)) {
          initial[def.name] = def.defaultValue;
        }
      }
    }
    defaultsRef.current = initial;
  }

  const defMap = React.useMemo(() => {
    const map = new Map<string, CadParameterDefinition>();
    if (definitions) {
      for (const def of definitions) map.set(def.name, def);
    }
    return map;
  }, [definitions]);

  const rawParams = doc.document.parameters;
  const values = React.useMemo<Readonly<Record<string, number>>>(() => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(rawParams ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  }, [rawParams]);

  const entries = React.useMemo<readonly CadParameterEntry[]>(() => {
    const defaults = defaultsRef.current!;
    const names = definitions && definitions.length > 0
      ? definitions.map(d => d.name)
      : Object.keys(values).sort();
    return names.map(name => {
      const def = defMap.get(name);
      const defaultValue = def?.defaultValue ?? defaults[name] ?? values[name] ?? 0;
      const value = values[name] ?? defaultValue;
      return {
        name,
        label: def?.label ?? name,
        value,
        defaultValue,
        dirty: !Object.is(value, defaultValue),
        ...(def?.min !== undefined ? { min: def.min } : {}),
        ...(def?.max !== undefined ? { max: def.max } : {}),
        ...(def?.step !== undefined ? { step: def.step } : {}),
        ...(def?.unit !== undefined ? { unit: def.unit } : {}),
      };
    });
  }, [definitions, defMap, values]);

  const hasChanges = React.useMemo(() => entries.some(e => e.dirty), [entries]);

  const setParameterRef = React.useRef(doc.setParameter);
  setParameterRef.current = doc.setParameter;
  const setParametersRef = React.useRef(doc.setParameters);
  setParametersRef.current = doc.setParameters;

  const set = React.useCallback((name: string, value: number) => {
    const clamped = clampParameterValue(value, defMap.get(name));
    if (clamped === null) return;
    setParameterRef.current(name, clamped);
  }, [defMap]);

  const setMany = React.useCallback((patch: Readonly<Record<string, number>>) => {
    const filtered: Record<string, number> = {};
    let count = 0;
    for (const [name, value] of Object.entries(patch)) {
      const clamped = clampParameterValue(value, defMap.get(name));
      if (clamped !== null) {
        filtered[name] = clamped;
        count++;
      }
    }
    if (count > 0) setParametersRef.current(filtered);
  }, [defMap]);

  const reset = React.useCallback((name: string) => {
    const def = defMap.get(name);
    const defaultValue = def?.defaultValue ?? defaultsRef.current?.[name];
    if (defaultValue !== undefined && Number.isFinite(defaultValue)) {
      setParameterRef.current(name, defaultValue);
    }
  }, [defMap]);

  const resetAll = React.useCallback(() => {
    const patch: Record<string, number> = {};
    let count = 0;
    const defaults = defaultsRef.current!;
    const names = definitions && definitions.length > 0
      ? definitions.map(d => d.name)
      : Object.keys(defaults);
    for (const name of names) {
      const def = defMap.get(name);
      const defaultValue = def?.defaultValue ?? defaults[name];
      if (defaultValue !== undefined && Number.isFinite(defaultValue)) {
        patch[name] = defaultValue;
        count++;
      }
    }
    if (count > 0) setParametersRef.current(patch);
  }, [definitions, defMap]);

  return { entries, values, hasChanges, set, setMany, reset, resetAll };
}

// ---------------------------------------------------------------------------
// useCadSection
// ---------------------------------------------------------------------------

export type CadSectionAxis = 'x' | 'y' | 'z' | 'custom';

export interface CadClipPlane {
  readonly normal: CadVec3;
  readonly offset: number;
  readonly cap: boolean;
}

export interface UseCadSectionOptions {
  readonly enabled?: boolean;
  readonly axis?: CadSectionAxis;
  readonly normal?: CadVec3;
  readonly offset?: number;
  readonly flipped?: boolean;
  readonly cap?: boolean;
}

export interface UseCadSectionResult {
  readonly enabled: boolean;
  readonly axis: CadSectionAxis;
  readonly normal: CadVec3;
  readonly offset: number;
  readonly flipped: boolean;
  readonly cap: boolean;
  /** Effective normalized clip plane (null when disabled), ready for `@barocss/gpu` / `@barocss/viewer`. */
  readonly clipPlane: CadClipPlane | null;
  readonly setEnabled: (enabled: boolean) => void;
  readonly toggle: () => void;
  readonly setAxis: (axis: 'x' | 'y' | 'z') => void;
  readonly setOffset: (offset: number) => void;
  readonly setNormal: (normal: CadVec3) => void;
  readonly flip: () => void;
  readonly setCap: (cap: boolean) => void;
  readonly reset: () => void;
}

const AXIS_NORMALS: Readonly<Record<'x' | 'y' | 'z', CadVec3>> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

function normalizeVec3(v: CadVec3): CadVec3 | null {
  const [x, y, z] = v;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  const len = Math.hypot(x, y, z);
  if (!(len > 0) || !Number.isFinite(len)) return null;
  return [x / len, y / len, z / len];
}

interface SectionState {
  readonly enabled: boolean;
  readonly axis: CadSectionAxis;
  readonly normal: CadVec3;
  readonly offset: number;
  readonly flipped: boolean;
  readonly cap: boolean;
}

function resolveInitialSection(options: UseCadSectionOptions = {}): SectionState {
  const axis: CadSectionAxis = options.axis ?? (options.normal ? 'custom' : 'z');
  const rawNormal = options.normal ?? (axis === 'custom' ? AXIS_NORMALS.z : AXIS_NORMALS[axis]);
  const normal = normalizeVec3(rawNormal) ?? AXIS_NORMALS.z;
  const offset = options.offset !== undefined && Number.isFinite(options.offset) ? options.offset : 0;
  return {
    enabled: options.enabled ?? false,
    axis,
    normal,
    offset,
    flipped: options.flipped ?? false,
    cap: options.cap ?? true,
  };
}

/**
 * Headless section / clipping plane controller hook for 3D CAD viewports.
 */
export function useCadSection(options: UseCadSectionOptions = {}): UseCadSectionResult {
  const initialRef = React.useRef<SectionState | null>(null);
  if (initialRef.current === null) {
    initialRef.current = resolveInitialSection(options);
  }
  const [state, setState] = React.useState<SectionState>(() => initialRef.current!);

  const setEnabled = React.useCallback((enabled: boolean) => {
    setState(prev => (prev.enabled === enabled ? prev : { ...prev, enabled }));
  }, []);

  const toggle = React.useCallback(() => {
    setState(prev => ({ ...prev, enabled: !prev.enabled }));
  }, []);

  const setAxis = React.useCallback((axis: 'x' | 'y' | 'z') => {
    setState(prev => ({ ...prev, axis, normal: AXIS_NORMALS[axis], flipped: false }));
  }, []);

  const setOffset = React.useCallback((offset: number) => {
    if (!Number.isFinite(offset)) return;
    setState(prev => (Object.is(prev.offset, offset) ? prev : { ...prev, offset }));
  }, []);

  const setNormal = React.useCallback((normal: CadVec3) => {
    const unit = normalizeVec3(normal);
    if (!unit) return;
    setState(prev => ({ ...prev, axis: 'custom', normal: unit, flipped: false }));
  }, []);

  const flip = React.useCallback(() => {
    setState(prev => ({ ...prev, flipped: !prev.flipped }));
  }, []);

  const setCap = React.useCallback((cap: boolean) => {
    setState(prev => (prev.cap === cap ? prev : { ...prev, cap }));
  }, []);

  const reset = React.useCallback(() => {
    setState(initialRef.current!);
  }, []);

  const clipPlane = React.useMemo<CadClipPlane | null>(() => {
    if (!state.enabled) return null;
    const sign = state.flipped ? -1 : 1;
    return {
      normal: [state.normal[0] * sign, state.normal[1] * sign, state.normal[2] * sign],
      offset: state.offset * sign,
      cap: state.cap,
    };
  }, [state.enabled, state.normal, state.offset, state.flipped, state.cap]);

  return {
    enabled: state.enabled,
    axis: state.axis,
    normal: state.normal,
    offset: state.offset,
    flipped: state.flipped,
    cap: state.cap,
    clipPlane,
    setEnabled,
    toggle,
    setAxis,
    setOffset,
    setNormal,
    flip,
    setCap,
    reset,
  };
}

// ---------------------------------------------------------------------------
// useCadMeasure
// ---------------------------------------------------------------------------

export type CadMeasureUnit = 'mm' | 'in';

export interface CadMeasurementPoint {
  readonly pointMM: CadVec3;
  readonly label?: string;
  readonly entityId?: string;
}

export interface CadMeasurementResult {
  readonly pointA: CadMeasurementPoint;
  readonly pointB: CadMeasurementPoint;
  readonly distanceMM: number;
  readonly deltaMM: CadVec3;
  readonly midpointMM: CadVec3;
  readonly unit: CadMeasureUnit;
  readonly formatted: string;
}

export interface UseCadMeasureOptions {
  readonly active?: boolean;
  readonly unit?: CadMeasureUnit;
  readonly precision?: number;
}

export interface UseCadMeasureResult {
  readonly active: boolean;
  readonly unit: CadMeasureUnit;
  readonly pointA: CadMeasurementPoint | null;
  readonly pointB: CadMeasurementPoint | null;
  readonly result: CadMeasurementResult | null;
  readonly setActive: (active: boolean) => void;
  readonly setUnit: (unit: CadMeasureUnit) => void;
  readonly pickPoint: (point: CadMeasurementPoint) => void;
  readonly setPointA: (point: CadMeasurementPoint | null) => void;
  readonly setPointB: (point: CadMeasurementPoint | null) => void;
  readonly clear: () => void;
}

function isFinitePoint(p: CadMeasurementPoint): boolean {
  return p.pointMM.length === 3 && p.pointMM.every(Number.isFinite);
}

/**
 * Headless two-point 3D CAD distance measurement hook.
 * Calling `pickPoint` alternates A → B → start-new-A, computing exact distance, axis deltas, and midpoint.
 */
export function useCadMeasure(options: UseCadMeasureOptions = {}): UseCadMeasureResult {
  const precision = options.precision ?? 3;
  const [active, setActive] = React.useState(options.active ?? false);
  const [unit, setUnit] = React.useState<CadMeasureUnit>(options.unit ?? 'mm');
  const [pair, setPair] = React.useState<{
    readonly a: CadMeasurementPoint | null;
    readonly b: CadMeasurementPoint | null;
  }>({ a: null, b: null });

  const pickPoint = React.useCallback((point: CadMeasurementPoint) => {
    if (!isFinitePoint(point)) return;
    setPair(prev => {
      if (prev.a === null || prev.b !== null) {
        return { a: point, b: null };
      }
      return { a: prev.a, b: point };
    });
  }, []);

  const setPointA = React.useCallback((point: CadMeasurementPoint | null) => {
    if (point !== null && !isFinitePoint(point)) return;
    setPair(prev => ({ a: point, b: prev.b }));
  }, []);

  const setPointB = React.useCallback((point: CadMeasurementPoint | null) => {
    if (point !== null && !isFinitePoint(point)) return;
    setPair(prev => ({ a: prev.a, b: point }));
  }, []);

  const clear = React.useCallback(() => {
    setPair(prev => (prev.a === null && prev.b === null ? prev : { a: null, b: null }));
  }, []);

  const result = React.useMemo<CadMeasurementResult | null>(() => {
    if (!pair.a || !pair.b) return null;
    const dx = pair.b.pointMM[0] - pair.a.pointMM[0];
    const dy = pair.b.pointMM[1] - pair.a.pointMM[1];
    const dz = pair.b.pointMM[2] - pair.a.pointMM[2];
    const distanceMM = Math.hypot(dx, dy, dz);
    const midpointMM: CadVec3 = [
      (pair.a.pointMM[0] + pair.b.pointMM[0]) / 2,
      (pair.a.pointMM[1] + pair.b.pointMM[1]) / 2,
      (pair.a.pointMM[2] + pair.b.pointMM[2]) / 2,
    ];
    const displayValue = unit === 'in' ? distanceMM / 25.4 : distanceMM;
    return {
      pointA: pair.a,
      pointB: pair.b,
      distanceMM,
      deltaMM: [dx, dy, dz],
      midpointMM,
      unit,
      formatted: `${displayValue.toFixed(precision)} ${unit}`,
    };
  }, [pair.a, pair.b, unit, precision]);

  return {
    active,
    unit,
    pointA: pair.a,
    pointB: pair.b,
    result,
    setActive,
    setUnit,
    pickPoint,
    setPointA,
    setPointB,
    clear,
  };
}
