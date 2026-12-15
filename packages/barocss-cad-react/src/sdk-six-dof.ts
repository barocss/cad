/**
 * Headless React hook for 6-DoF 3D mouse navigation (WebHID multi-device + OpenAxis bridge),
 * traced surface pivot indicator state, `resetAxes`, and `restoreDefaults` (#3876).
 *
 * Kept in its own module separate from `sdk-controls.ts` so pure React control bundles
 * (`@barocss/cad-react/sdk#controls`) remain tree-shakeable without pulling `@barocss/viewer`.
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
      setDevices([]);
      setActiveDeviceId(null);
      setPivotIndicator(DEFAULT_HIDDEN_PIVOT);
      return;
    }
    let cancelled = false;
    setDevices([]);
    setActiveDeviceId(null);
    setPivotIndicator(DEFAULT_HIDDEN_PIVOT);
    const ctrl = createSixDofNavigationController({
      host: options.host,
      initialConfig: configRef.current,
      hid: options.hid,
      openAxisUrl: options.openAxisUrl,
      createWebSocket: options.createWebSocket,
      onPivotIndicatorChange: state => {
        if (!cancelled) setPivotIndicator(state);
      },
      onDevicesChange: (nextDevices, nextActive) => {
        if (cancelled) return;
        setDevices(nextDevices);
        setActiveDeviceId(nextActive);
      },
      onError: err => {
        if (!cancelled) onErrorRef.current?.(err);
      },
    });
    controllerRef.current = ctrl;
    setConfig(ctrl.getConfig());
    return () => {
      cancelled = true;
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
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
