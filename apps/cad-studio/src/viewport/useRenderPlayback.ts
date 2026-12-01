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
export function useRenderPlayback({ render, rendering, state, viewport, fileName, onNotice: setToast }: RenderPlaybackOptions) {
  const { time, setTime, playing, setPlaying, turnFrom } = state;
  const lastApplied = useRef<TurntableAppliedPose | null>(null);
  const { turntable, duration } = render.animation;
  const syncTurntable = useCallback((nextTime: number) => {
    const syncState: TurntableSyncState = { base: turnFrom.current, lastApplied: lastApplied.current };
    const applied = syncTurntableCamera(syncState, { rendering, turntable, time: nextTime, duration, viewport: viewport.current });
    turnFrom.current = syncState.base;
    lastApplied.current = syncState.lastApplied;
    return applied;
  }, [duration, rendering, turnFrom, turntable, viewport]);
  // Playing: time runs (looping), the bodies follow their keys and a turntable turns the camera.
  useEffect(() => {
    if (!playing || !rendering) return;
    let raf = 0, last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      setTime(t => (t + dt) % turntableDuration(duration));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, rendering, duration, setTime]);
  useEffect(() => {
    syncTurntable(time);
  }, [syncTurntable, time]);
  useEffect(() => () => {
    turnFrom.current = null;
    lastApplied.current = null;
  }, [turnFrom]);
  const play = (on: boolean) => {
    if (on) syncTurntable(time);
    setPlaying(on);
  };
  // (By body key; put on the bodies shown — in a section the kept ones and the exact section's pieces, each moved as
  // its body is: G19.5 — further down.)
  const animatedAt = useMemo(() => !rendering || !Object.keys(render.animation.tracks).length ? null : offsetsAt(render.animation, time), [rendering, render.animation, time]);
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
    syncTurntable(time);
    void recordVideo(duration, setTime, `${fileName}-render.webm`);
  };
  const exportImage = async () => {
    const png = await viewport.current?.capture();
    if (png) downloadBytes(new Uint8Array(await png.arrayBuffer()), `${fileName}.png`, 'image/png');
    else setToast({ title: 'Could not export an image', hint: 'Rendering needs a browser with WebGPU.', detail: '' });
  };

  return { play, animatedAt, videoBusy, recordVideo, exportRenderVideo, exportImage };
}
