/**
 * Headless React CAD hooks for parametric controls, section/clipping planes, and 3D measurement (#1702).
 */
import * as React from 'react';
import {
  createDefaultSixDofConfig,
  createSixDofNavigationController,
  mergeSixDofConfig,
  resetSixDofAxes,
  restoreDefaultSixDofConfig,
  type SixDofAxisBinding,
  type SixDofAxisName,
  type SixDofConnectedDeviceInfo,
  type SixDofNavigationConfig,
  type SixDofNavigationConfigPatch,
  type SixDofNavigationController,
  type SixDofNavigationHost,
  type ViewerPivotIndicatorState,
  type WebHidNavigatorLike,
  type WebSocketLike,
} from '@barocss/viewer';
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

function finiteOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}

function normalizeBounds(def?: CadParameterDefinition): { readonly min?: number; readonly max?: number } {
  const rawMin = finiteOrUndefined(def?.min);
  const rawMax = finiteOrUndefined(def?.max);
  if (rawMin !== undefined && rawMax !== undefined && rawMin > rawMax) {
    return { min: rawMax, max: rawMin };
  }
  return {
    ...(rawMin !== undefined ? { min: rawMin } : {}),
    ...(rawMax !== undefined ? { max: rawMax } : {}),
  };
}

function clampParameterValue(value: number, def?: CadParameterDefinition): number | null {
  if (!Number.isFinite(value)) return null;
  const { min, max } = normalizeBounds(def);
  let clamped = value;
  if (min !== undefined) clamped = Math.max(min, clamped);
  if (max !== undefined) clamped = Math.min(max, clamped);
  return clamped;
}

function extractFeatureIds(document: UseCadDocumentResult['document']): readonly string[] {
  const features = (document as { readonly features?: readonly { readonly id?: unknown }[] } | undefined)?.features;
  if (!Array.isArray(features) || features.length === 0) return [];
  const ids: string[] = [];
  for (const f of features) {
    if (f && typeof f.id === 'string' && f.id.length > 0) ids.push(f.id);
  }
  return ids;
}

function hasDisjointNonEmptyIds(prev: readonly string[], next: readonly string[]): boolean {
  if (prev.length === 0 || next.length === 0) return false;
  const prevSet = new Set(prev);
  for (const id of next) {
    if (prevSet.has(id)) return false;
  }
  return true;
}

/**
 * Headless parameter binding hook built on top of `useCadDocument`.
 * Provides clamped numeric updates, dirty tracking against initial defaults, and per-parameter or full reset.
 */
export function useCadParameters(
  doc: Pick<UseCadDocumentResult, 'document' | 'setParameter' | 'setParameters'>,
  definitions?: readonly CadParameterDefinition[],
): UseCadParametersResult {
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

  const defaultsRef = React.useRef<Record<string, number> | null>(null);
  const prevRawParamsRef = React.useRef<Readonly<Record<string, number>> | undefined>(rawParams);
  const prevFeatureIdsRef = React.useRef<readonly string[]>(extractFeatureIds(doc.document));

  const currentFeatureIds = extractFeatureIds(doc.document);
  if (defaultsRef.current === null) {
    const initial: Record<string, number> = Object.create(null) as Record<string, number>;
    for (const [k, v] of Object.entries(values)) {
      initial[k] = v;
    }
    if (definitions) {
      for (const def of definitions) {
        const defDefault = finiteOrUndefined(def.defaultValue);
        if (defDefault !== undefined) initial[def.name] = defDefault;
      }
    }
    defaultsRef.current = initial;
  } else {
    const rawParamsChanged = prevRawParamsRef.current !== rawParams;
    const swappedDistinctDocument =
      rawParamsChanged && hasDisjointNonEmptyIds(prevFeatureIdsRef.current, currentFeatureIds);

    if (swappedDistinctDocument) {
      const resetDefaults: Record<string, number> = Object.create(null) as Record<string, number>;
      for (const [k, v] of Object.entries(values)) {
        resetDefaults[k] = v;
      }
      if (definitions) {
        for (const def of definitions) {
          const defDefault = finiteOrUndefined(def.defaultValue);
          if (defDefault !== undefined) resetDefaults[def.name] = defDefault;
        }
      }
      defaultsRef.current = resetDefaults;
    } else {
      const defaults = defaultsRef.current;
      // Prune stale parameter keys that no longer belong to the current document or definitions
      for (const k of Object.keys(defaults)) {
        if (!Object.prototype.hasOwnProperty.call(values, k) && !defMap.has(k)) {
          delete defaults[k];
        }
      }
      // Seed first-seen defaults for newly appearing document parameter keys without overwriting existing edits
      for (const [k, v] of Object.entries(values)) {
        if (defaults[k] === undefined) {
          defaults[k] = v;
        }
      }
      // Synchronize explicit finite definition defaults
      if (definitions) {
        for (const def of definitions) {
          const defDefault = finiteOrUndefined(def.defaultValue);
          if (defDefault !== undefined) defaults[def.name] = defDefault;
        }
      }
    }
  }
  prevRawParamsRef.current = rawParams;
  prevFeatureIdsRef.current = currentFeatureIds;

  const valuesRef = React.useRef<Readonly<Record<string, number>>>(values);
  valuesRef.current = values;

  const entries = React.useMemo<readonly CadParameterEntry[]>(() => {
    const defaults = defaultsRef.current!;
    const names = definitions && definitions.length > 0
      ? definitions.map(d => d.name)
      : Object.keys(values).sort();
    return names.map(name => {
      const def = defMap.get(name);
      const bounds = normalizeBounds(def);
      const hasOwnVal = Object.prototype.hasOwnProperty.call(values, name);
      const ownVal = hasOwnVal ? values[name] : undefined;
      const defaultValue = finiteOrUndefined(def?.defaultValue) ?? defaults[name] ?? ownVal ?? 0;
      const value = ownVal ?? defaultValue;
      const validStep = def?.step !== undefined && Number.isFinite(def.step) && def.step > 0 ? def.step : undefined;
      return {
        name,
        label: def?.label ?? name,
        value,
        defaultValue,
        dirty: !Object.is(value, defaultValue),
        ...(bounds.min !== undefined ? { min: bounds.min } : {}),
        ...(bounds.max !== undefined ? { max: bounds.max } : {}),
        ...(validStep !== undefined ? { step: validStep } : {}),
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
    if (!def && !Object.prototype.hasOwnProperty.call(valuesRef.current, name)) return;
    const defaultValue = finiteOrUndefined(def?.defaultValue) ?? defaultsRef.current?.[name];
    if (defaultValue !== undefined && Number.isFinite(defaultValue)) {
      setParameterRef.current(name, defaultValue);
    }
  }, [defMap]);

  const resetAll = React.useCallback(() => {
    const patch: Record<string, number> = {};
    let count = 0;
    const defaults = defaultsRef.current!;
    const currentValues = valuesRef.current;
    const names = definitions && definitions.length > 0
      ? definitions.map(d => d.name)
      : Object.keys(currentValues);
    for (const name of names) {
      const def = defMap.get(name);
      const defaultValue = finiteOrUndefined(def?.defaultValue) ?? defaults[name];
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

function normalizeMeasurePrecision(precision?: number): number {
  if (precision === undefined || !Number.isFinite(precision)) return 3;
  return Math.min(20, Math.max(0, Math.trunc(precision)));
}

/**
 * Headless two-point 3D CAD distance measurement hook.
 * Calling `pickPoint` alternates A → B → start-new-A, computing exact distance, axis deltas, and midpoint.
 */
export function useCadMeasure(options: UseCadMeasureOptions = {}): UseCadMeasureResult {
  const precision = normalizeMeasurePrecision(options.precision);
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

// ---------------------------------------------------------------------------
// useSixDofNavigation (#3876)
// ---------------------------------------------------------------------------

export interface UseSixDofNavigationOptions {
  readonly host?: SixDofNavigationHost | null;
  readonly initialConfig?: SixDofNavigationConfigPatch;
  readonly hid?: WebHidNavigatorLike | null;
  readonly openAxisUrl?: string;
  readonly createWebSocket?: (url: string) => WebSocketLike;
  readonly onError?: (error: unknown) => void;
}

export interface UseSixDofNavigationResult {
  readonly config: SixDofNavigationConfig;
  readonly devices: readonly SixDofConnectedDeviceInfo[];
  readonly activeDeviceId: string | null;
  readonly pivotIndicator: ViewerPivotIndicatorState;
  readonly updateConfig: (patch: SixDofNavigationConfigPatch) => void;
  readonly setAxisBinding: (axis: SixDofAxisName, patch: Partial<SixDofAxisBinding>) => void;
  /** Reset ONLY axis source mappings while preserving user gains, inversions, and flags (#3876 AC4). */
  readonly resetAxes: () => void;
  /** Restore ALL 6-DoF settings to factory defaults (#3876 AC4). */
  readonly restoreDefaults: () => void;
  readonly connectWebHid: () => Promise<readonly SixDofConnectedDeviceInfo[]>;
  readonly requestWebHidDevice: () => Promise<readonly SixDofConnectedDeviceInfo[]>;
  readonly connectOpenAxis: (url?: string) => void;
  readonly disconnectOpenAxis: () => void;
}

const DEFAULT_HIDDEN_PIVOT: ViewerPivotIndicatorState = Object.freeze({
  visible: false,
  positionScene: null,
  source: null,
  opacity: 0,
});

/**
 * Headless React hook for 6-DoF 3D mouse navigation (WebHID multi-device + OpenAxis bridge),
 * traced surface pivot indicator state, `resetAxes`, and `restoreDefaults` (#3876).
 */
export function useSixDofNavigation(options: UseSixDofNavigationOptions = {}): UseSixDofNavigationResult {
  const [config, setConfig] = React.useState<SixDofNavigationConfig>(() =>
    mergeSixDofConfig(createDefaultSixDofConfig(), options.initialConfig),
  );
  const [devices, setDevices] = React.useState<readonly SixDofConnectedDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = React.useState<string | null>(null);
  const [pivotIndicator, setPivotIndicator] = React.useState<ViewerPivotIndicatorState>(DEFAULT_HIDDEN_PIVOT);

  const controllerRef = React.useRef<SixDofNavigationController | null>(null);
  const configRef = React.useRef(config);
  configRef.current = config;
  const onErrorRef = React.useRef(options.onError);
  onErrorRef.current = options.onError;

  React.useEffect(() => {
    if (!options.host) {
      controllerRef.current = null;
      return;
    }
    const ctrl = createSixDofNavigationController({
      host: options.host,
      initialConfig: configRef.current,
      hid: options.hid,
      openAxisUrl: options.openAxisUrl,
      createWebSocket: options.createWebSocket,
      onPivotIndicatorChange: setPivotIndicator,
      onDevicesChange: (nextDevices, nextActive) => {
        setDevices(nextDevices);
        setActiveDeviceId(nextActive);
      },
      onError: err => onErrorRef.current?.(err),
    });
    controllerRef.current = ctrl;
    setConfig(ctrl.getConfig());
    return () => {
      controllerRef.current = null;
      void ctrl.dispose();
    };
  }, [options.host, options.hid, options.openAxisUrl, options.createWebSocket]);

  const updateConfig = React.useCallback((patch: SixDofNavigationConfigPatch) => {
    const ctrl = controllerRef.current;
    if (ctrl) {
      setConfig(ctrl.updateConfig(patch));
    } else {
      setConfig(prev => mergeSixDofConfig(prev, patch));
    }
  }, []);

  const setAxisBinding = React.useCallback((axis: SixDofAxisName, patch: Partial<SixDofAxisBinding>) => {
    const ctrl = controllerRef.current;
    if (ctrl) {
      setConfig(ctrl.updateConfig({ axes: { [axis]: patch } }));
    } else {
      setConfig(prev => mergeSixDofConfig(prev, { axes: { [axis]: patch } }));
    }
  }, []);

  const resetAxes = React.useCallback(() => {
    const ctrl = controllerRef.current;
    if (ctrl) {
      setConfig(ctrl.resetAxes());
    } else {
      setConfig(prev => resetSixDofAxes(prev));
    }
  }, []);

  const restoreDefaults = React.useCallback(() => {
    const ctrl = controllerRef.current;
    if (ctrl) {
      setConfig(ctrl.restoreDefaults());
    } else {
      setConfig(restoreDefaultSixDofConfig());
    }
  }, []);

  const connectWebHid = React.useCallback(async () => {
    const ctrl = controllerRef.current;
    return ctrl ? ctrl.connectWebHid() : [];
  }, []);

  const requestWebHidDevice = React.useCallback(async () => {
    const ctrl = controllerRef.current;
    return ctrl ? ctrl.requestWebHidDevice() : [];
  }, []);

  const connectOpenAxis = React.useCallback((url?: string) => {
    controllerRef.current?.connectOpenAxis(url);
  }, []);

  const disconnectOpenAxis = React.useCallback(() => {
    controllerRef.current?.disconnectOpenAxis();
  }, []);

  return {
    config,
    devices,
    activeDeviceId,
    pivotIndicator,
    updateConfig,
    setAxisBinding,
    resetAxes,
    restoreDefaults,
    connectWebHid,
    requestWebHidDevice,
    connectOpenAxis,
    disconnectOpenAxis,
  };
}
