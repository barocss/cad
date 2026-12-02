import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { RenderCamera, RenderSettings } from '@barocss/cad-model/doc';
import { downloadBytes } from '../ui/files';
import type { ViewportHandle } from '../viewport/Viewport';
import {
  DEFAULT_COMPARE_SPLIT,
  DEFAULT_URL_LIFECYCLE,
  MAX_RENDER_SHOTS,
  appendRenderShot,
  buildRenderShotMetadata,
  copyShotBlobToClipboard,
  createInitialRenderShotsState,
  createShotImageResources,
  deleteRenderShot,
  enterCompareMode,
  exitCompareMode,
  exportShotFilename,
  resetRenderShots,
  revokeShotResources,
  selectRenderShot,
  setCompareShotA,
  setCompareSplit,
  setCompareTargetB,
  swapCompareSides,
  toggleCompareMode,
  type CompareTargetB,
  type RenderCompareState,
  type RenderShot,
  type RenderShotMethod,
  type RenderShotsState,
} from './renderShots';

export interface UseRenderShotsOptions {
  docGeneration: number;
  rendering: boolean;
  render: RenderSettings;
  viewport: RefObject<ViewportHandle | null>;
  fileName: string;
  setFov(degrees: number): void;
  onNotice(notice: { title: string; hint: string; detail: string }): void;
}

export interface RecordShotOptions {
  method: RenderShotMethod;
  width?: number;
  height?: number;
  samples?: number;
  denoised?: boolean;
  camera?: RenderCamera;
}

export interface RenderShotsController {
  readonly shots: readonly RenderShot[];
  readonly maxShots: number;
  readonly selectedShotId: string | null;
  readonly selectedShot: RenderShot | null;
  readonly compare: RenderCompareState;
  readonly capturing: boolean;
  readonly copiedShotId: string | null;
  captureLiveShot(): Promise<RenderShot | null>;
  recordRenderedShot(blob: Blob, options: RecordShotOptions): Promise<RenderShot | null>;
  selectShot(shotId: string | null): void;
  deleteShot(shotId: string): void;
  clearShots(): void;
  exportShot(shotId: string): Promise<void>;
  copyShot(shotId: string): Promise<boolean>;
  applyShotCamera(shotId: string): void;
  toggleCompare(active?: boolean): void;
  compareShotVsLive(shotId: string): void;
  setCompareShotA(shotId: string): void;
  setCompareTargetB(targetB: CompareTargetB): void;
  swapCompareSides(): void;
  setCompareSplit(split: number): void;
  resetCompareSplit(): void;
}

/**
 * Session-scoped Render Shots history (FIFO ring buffer up to 8 shots per open design)
 * and interactive A/B Compare Wipe Slider controller.
 */
export function useRenderShots({
  docGeneration,
  rendering,
  render,
  viewport,
  fileName,
  setFov,
  onNotice,
}: UseRenderShotsOptions): RenderShotsController {
  const [state, setState] = useState<RenderShotsState>(() => createInitialRenderShotsState());
  const stateRef = useRef<RenderShotsState>(state);
  const [capturing, setCapturing] = useState(false);
  const capturingRef = useRef(false);
  const [copiedShotId, setCopiedShotId] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const sessionEpochRef = useRef(0);
  const prevDocGenRef = useRef(docGeneration);
  const renderRef = useRef(render);
  renderRef.current = render;
  const fileNameRef = useRef(fileName);
  fileNameRef.current = fileName;

  const commitState = useCallback((next: RenderShotsState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const disposeAllShots = useCallback((shots: readonly RenderShot[]) => {
    for (const shot of shots) revokeShotResources(shot, DEFAULT_URL_LIFECYCLE);
  }, []);

  // Clear and revoke all shot object URLs whenever switching/resetting the open design.
  useEffect(() => {
    if (prevDocGenRef.current === docGeneration) return;
    prevDocGenRef.current = docGeneration;
    sessionEpochRef.current += 1;
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    setCopiedShotId(null);
    setCapturing(false);
    capturingRef.current = false;
    const { state: clearedState, cleared } = resetRenderShots(stateRef.current);
    commitState(clearedState);
    disposeAllShots(cleared);
  }, [commitState, disposeAllShots, docGeneration]);

  // Automatically exit Compare overlay when leaving the Render workspace while keeping shots for this design.
  useEffect(() => {
    if (!rendering && stateRef.current.compare.active) {
      commitState(exitCompareMode(stateRef.current));
    }
  }, [commitState, rendering]);

  // Revoke any retained shot URLs and timers on unmount.
  useEffect(() => () => {
    sessionEpochRef.current += 1;
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    const { state: clearedState, cleared } = resetRenderShots(stateRef.current);
    stateRef.current = clearedState;
    disposeAllShots(cleared);
  }, [disposeAllShots]);

  const recordRenderedShot = useCallback(async (blob: Blob, options: RecordShotOptions): Promise<RenderShot | null> => {
    const epoch = sessionEpochRef.current;
    const camera = options.camera ?? viewport.current?.getCamera() ?? renderRef.current.camera ?? {
      target: [0, 0, 0],
      distance: 160,
      yaw: 0.6,
      pitch: 0.45,
      fovY: 32 * Math.PI / 180,
      ortho: false,
    };
    const renderSnapshot = renderRef.current;
    let resources: { imageUrl: string; thumbnailUrl: string; width: number; height: number } | null = null;
    try {
      resources = await createShotImageResources(blob, DEFAULT_URL_LIFECYCLE, {
        width: options.width ?? 0,
        height: options.height ?? 0,
      });
      if (sessionEpochRef.current !== epoch) {
        revokeShotResources(resources, DEFAULT_URL_LIFECYCLE);
        return null;
      }
      const metadata = buildRenderShotMetadata(renderSnapshot, camera, {
        method: options.method,
        width: options.width || resources.width,
        height: options.height || resources.height,
        samples: options.samples,
        denoised: options.denoised,
      });
      const { state: next, shot, evicted } = appendRenderShot(stateRef.current, {
        timestamp: Date.now(),
        blob,
        imageUrl: resources.imageUrl,
        thumbnailUrl: resources.thumbnailUrl,
        metadata,
      }, MAX_RENDER_SHOTS);
      commitState(next);
      disposeAllShots(evicted);
      return shot;
    } catch (error) {
      if (resources) revokeShotResources(resources, DEFAULT_URL_LIFECYCLE);
      onNotice({
        title: 'Could not save render shot',
        hint: error instanceof Error ? error.message : String(error),
        detail: '',
      });
      return null;
    }
  }, [commitState, disposeAllShots, onNotice, viewport]);

  const captureLiveShot = useCallback(async (): Promise<RenderShot | null> => {
    const vp = viewport.current;
    if (!vp || vp.backend !== 'webgpu') {
      onNotice({ title: 'Could not capture render shot', hint: 'Capturing render shots needs WebGPU.', detail: '' });
      return null;
    }
    if (capturingRef.current) return null;
    const epoch = sessionEpochRef.current;
    capturingRef.current = true;
    setCapturing(true);
    try {
      const camera = vp.getCamera();
      const blob = await vp.capture();
      if (!blob || sessionEpochRef.current !== epoch) return null;
      return await recordRenderedShot(blob, { method: 'raster', camera });
    } catch (error) {
      if (sessionEpochRef.current === epoch) {
        onNotice({
          title: 'Could not capture render shot',
          hint: error instanceof Error ? error.message : String(error),
          detail: '',
        });
      }
      return null;
    } finally {
      capturingRef.current = false;
      setCapturing(false);
    }
  }, [onNotice, recordRenderedShot, viewport]);

  const selectShot = useCallback((shotId: string | null) => {
    commitState(selectRenderShot(stateRef.current, shotId));
  }, [commitState]);

  const deleteShot = useCallback((shotId: string) => {
    const { state: next, removed } = deleteRenderShot(stateRef.current, shotId);
    commitState(next);
    if (removed) revokeShotResources(removed, DEFAULT_URL_LIFECYCLE);
    if (copiedShotId === shotId) setCopiedShotId(null);
  }, [commitState, copiedShotId]);

  const clearShots = useCallback(() => {
    sessionEpochRef.current += 1;
    const { state: next, cleared } = resetRenderShots(stateRef.current);
    commitState(next);
    disposeAllShots(cleared);
    setCopiedShotId(null);
  }, [commitState, disposeAllShots]);

  const exportShot = useCallback(async (shotId: string) => {
    const shot = stateRef.current.shots.find(s => s.id === shotId);
    if (!shot) return;
    try {
      const bytes = new Uint8Array(await shot.blob.arrayBuffer());
      downloadBytes(bytes, exportShotFilename(fileNameRef.current, shot), 'image/png');
    } catch (error) {
      onNotice({
        title: 'Could not export render shot',
        hint: error instanceof Error ? error.message : String(error),
        detail: '',
      });
    }
  }, [onNotice]);

  const copyShot = useCallback(async (shotId: string): Promise<boolean> => {
    const shot = stateRef.current.shots.find(s => s.id === shotId);
    if (!shot) return false;
    const res = await copyShotBlobToClipboard(shot.blob);
    if (!res.ok) {
      onNotice({ title: 'Could not copy render shot', hint: res.reason, detail: '' });
      return false;
    }
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    setCopiedShotId(shot.id);
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedShotId(curr => (curr === shot.id ? null : curr));
    }, 1600);
    return true;
  }, [onNotice]);

  const applyShotCamera = useCallback((shotId: string) => {
    const shot = stateRef.current.shots.find(s => s.id === shotId);
    if (!shot || !viewport.current) return;
    viewport.current.setCamera(shot.metadata.camera);
    setFov(Math.round(shot.metadata.camera.fovY * 180 / Math.PI));
  }, [setFov, viewport]);

  const toggleCompare = useCallback((active?: boolean) => {
    const current = stateRef.current;
    if (active === true) commitState(enterCompareMode(current));
    else if (active === false) commitState(exitCompareMode(current));
    else commitState(toggleCompareMode(current));
  }, [commitState]);

  const compareShotVsLive = useCallback((shotId: string) => {
    commitState(enterCompareMode(stateRef.current, { shotAId: shotId, targetB: { kind: 'live' } }));
  }, [commitState]);

  const setCompareShotAHandler = useCallback((shotId: string) => {
    commitState(setCompareShotA(stateRef.current, shotId));
  }, [commitState]);

  const setCompareTargetBHandler = useCallback((targetB: CompareTargetB) => {
    commitState(setCompareTargetB(stateRef.current, targetB));
  }, [commitState]);

  const swapCompareSidesHandler = useCallback(() => {
    commitState(swapCompareSides(stateRef.current));
  }, [commitState]);

  const setCompareSplitHandler = useCallback((split: number) => {
    commitState(setCompareSplit(stateRef.current, split));
  }, [commitState]);

  const resetCompareSplit = useCallback(() => {
    commitState(setCompareSplit(stateRef.current, DEFAULT_COMPARE_SPLIT));
  }, [commitState]);

  const selectedShot = useMemo(
    () => state.shots.find(s => s.id === state.selectedShotId) ?? null,
    [state.selectedShotId, state.shots],
  );

  return useMemo<RenderShotsController>(() => ({
    shots: state.shots,
    maxShots: MAX_RENDER_SHOTS,
    selectedShotId: state.selectedShotId,
    selectedShot,
    compare: state.compare,
    capturing,
    copiedShotId,
    captureLiveShot,
    recordRenderedShot,
    selectShot,
    deleteShot,
    clearShots,
    exportShot,
    copyShot,
    applyShotCamera,
    toggleCompare,
    compareShotVsLive,
    setCompareShotA: setCompareShotAHandler,
    setCompareTargetB: setCompareTargetBHandler,
    swapCompareSides: swapCompareSidesHandler,
    setCompareSplit: setCompareSplitHandler,
    resetCompareSplit,
  }), [
    applyShotCamera,
    captureLiveShot,
    capturing,
    clearShots,
    compareShotVsLive,
    copiedShotId,
    copyShot,
    deleteShot,
    exportShot,
    recordRenderedShot,
    resetCompareSplit,
    selectShot,
    selectedShot,
    setCompareShotAHandler,
    setCompareSplitHandler,
    setCompareTargetBHandler,
    state.compare,
    state.selectedShotId,
    state.shots,
    swapCompareSidesHandler,
    toggleCompare,
  ]);
}
