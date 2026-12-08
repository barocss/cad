import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type RefObject } from 'react';
import { offsetsAt, type RenderCamera, type RenderSettings } from '@barocss/cad-model/engine/render';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { ViewportHandle } from './Viewport';
import { downloadBytes } from '../ui/files';
import { syncTurntableCamera, turntableDuration, type TurntableAppliedPose, type TurntableSyncState } from './turntableCamera';
interface RenderPlaybackOptions {
  render: RenderSettings;
  rendering: boolean;
  state: { time: number; setTime: Dispatch<SetStateAction<number>>; playing: boolean; setPlaying: Dispatch<SetStateAction<boolean>>; turnFrom: RefObject<RenderCamera | null> };
  viewport: RefObject<ViewportHandle | null>;
  fileName: string;
  onNotice(notice: FriendlyError): void;
}
/** Minimum interval (ms) between React `setTime` commits during pure turntable playback to avoid 60 Hz full-app re-renders. */
export const TURNTABLE_UI_SYNC_INTERVAL_MS = 100;
const MAX_FRAME_DT_SECONDS = 0.1;

export function useRenderPlayback({ render, rendering, state, viewport, fileName, onNotice: setToast }: RenderPlaybackOptions) {
  const { time, setTime, playing, setPlaying, turnFrom } = state;
  const lastApplied = useRef<TurntableAppliedPose | null>(null);
  const timeRef = useRef(time);
  const lastUiSyncTimeRef = useRef(time);
  const { turntable, duration } = render.animation;
  const hasTracks = Object.keys(render.animation.tracks).length > 0;
  const syncTurntable = useCallback((nextTime: number) => {
    const syncState: TurntableSyncState = { base: turnFrom.current, lastApplied: lastApplied.current };
    const applied = syncTurntableCamera(syncState, { rendering, turntable, time: nextTime, duration, viewport: viewport.current });
    turnFrom.current = syncState.base;
    lastApplied.current = syncState.lastApplied;
    return applied;
  }, [duration, rendering, turnFrom, turntable, viewport]);
  // Playing: drive the turntable camera directly inside rAF (interactive shading on) and throttle
  // React state sync during pure turntable playback so the full Studio tree doesn't re-render at 60 Hz.
  useEffect(() => {
    if (!playing || !rendering) return;
    viewport.current?.setAnimating?.(true);
    let raf = 0;
    let last = performance.now();
    let lastUiSync = last;
    const step = (now: number) => {
      const dt = Math.min(Math.max(0, (now - last) / 1000), MAX_FRAME_DT_SECONDS);
      last = now;
      const next = (timeRef.current + dt) % turntableDuration(duration);
      timeRef.current = next;
      syncTurntable(next);
      if (hasTracks || now - lastUiSync >= TURNTABLE_UI_SYNC_INTERVAL_MS) {
        lastUiSync = now;
        lastUiSyncTimeRef.current = next;
        setTime(next);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      viewport.current?.setAnimating?.(false);
      if (Math.abs(timeRef.current - lastUiSyncTimeRef.current) > 1e-9) {
        lastUiSyncTimeRef.current = timeRef.current;
        setTime(timeRef.current);
      }
    };
  }, [playing, rendering, duration, hasTracks, setTime, syncTurntable, viewport]);
  useEffect(() => {
    // External time changes (scrubbing, keyframe jump, reset) update the live clock immediately.
    if (!playing || Math.abs(time - lastUiSyncTimeRef.current) > 1e-9) {
      timeRef.current = time;
      lastUiSyncTimeRef.current = time;
      syncTurntable(time);
    }
  }, [playing, syncTurntable, time]);
  useEffect(() => () => {
    turnFrom.current = null;
    lastApplied.current = null;
  }, [turnFrom]);
  const play = (on: boolean) => {
    if (on) syncTurntable(timeRef.current);
    setPlaying(on);
  };
  // (By body key; put on the bodies shown — in a section the kept ones and the exact section's pieces, each moved as
  // its body is: G19.5 — further down.)
  const animatedAt = useMemo(() => !rendering || !hasTracks ? null : offsetsAt(render.animation, time), [rendering, hasTracks, render.animation, time]);
  // (RS2's recorder: a video of the motion at its own timing, or of the Render workspace's animation over its duration.)
  const [videoBusy, setVideoBusy] = useState(false);
  const recordVideo = async (seconds: number, draw: (t: number) => void, name: string) => {
    if (!viewport.current || !(seconds > 0) || videoBusy) return;
    setVideoBusy(true);
    try {
      const FPS = 30, n = Math.ceil(seconds * FPS) + 1;
      const blob = await viewport.current.recordVideo(n, FPS, i => draw(Math.min(seconds, i / FPS)));
      downloadBytes(new Uint8Array(await blob.arrayBuffer()), name, 'video/webm');
    } catch (e) { setToast({ title: 'Could not record a video', hint: e instanceof Error ? e.message : String(e), detail: '' }); }
    finally { setVideoBusy(false); }
  };
  const exportRenderVideo = () => {
    setPlaying(false);
    viewport.current?.setAnimating?.(false);
    syncTurntable(timeRef.current);
    void recordVideo(duration, t => {
      timeRef.current = t;
      lastUiSyncTimeRef.current = t;
      syncTurntable(t);
      setTime(t);
    }, `${fileName}-render.webm`);
  };
  const exportImage = async () => {
    const png = await viewport.current?.capture();
    if (png) downloadBytes(new Uint8Array(await png.arrayBuffer()), `${fileName}.png`, 'image/png');
    else setToast({ title: 'Could not export an image', hint: 'Rendering needs a browser with WebGPU.', detail: '' });
  };

  return { play, animatedAt, videoBusy, recordVideo, exportRenderVideo, exportImage };
}
