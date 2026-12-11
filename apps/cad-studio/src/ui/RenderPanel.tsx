import { renderRangeHint } from './renderRangeHint';
import { useEffect, useLayoutEffect, useRef, useState, useId, type RefObject } from 'react';
import { compileGpu, materialShader } from '@barocss/gpu';
import { APPEARANCES, MATERIAL_TEMPLATE, SCENE_TEMPLATE, anglesOf, directionFrom, validateRenderShadowLights, type Appearance, type Hex, type RenderLight, type RenderPost, type RenderSettings, FINISH_KINDS, type AppearanceFinish, type FinishKind, type StudioKind } from '@barocss/cad-model/engine/render';
import { pointShadowConflict, shadowRadiusHint } from './renderShadowHint';
import { Icon } from './atoms';
import type { RenderPathTraceSession } from '../viewport/renderer';
import { CONTROL, FIELD, NUM, TICK } from './panelStyles';
import { Button } from '@/components/ui/button';
import { CheckboxField, ColorField, SliderField } from '@/components/ui/fields';
import { Input } from '@/components/ui/input';
import { DockTab, DockTabs } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import { StatusBanner } from '@/components/ui/panel';
import { Textarea } from '@/components/ui/textarea';

import { ToolIconButton } from '@/components/ui/tool-button';
/** Validate the complete candidate before the document's undoable render change. */
export function changeRenderLights(render: RenderSettings, lights: readonly RenderLight[], onChange: (next: RenderSettings) => void): void {
  validateRenderShadowLights(lights);
  onChange({ ...render, lights: [...lights] });
}

export interface EngineeringMaterialSwatch {
  readonly id: string;
  readonly label: string;
  readonly swatchBg: string;
  readonly appearance: Omit<Appearance, 'twoSided' | 'texture' | 'cutout' | 'shader'>;
}

export const ENGINEERING_MATERIAL_SWATCHES: readonly EngineeringMaterialSwatch[] = [
  {
    id: 'brushed-aluminum',
    label: 'Brushed Al',
    swatchBg: 'linear-gradient(135deg, #e5eaf0 0%, #aeb6c2 55%, #d6dce3 100%)',
    appearance: {
      color: '#cdd3da',
      metallic: 0.92,
      roughness: 0.28,
      opacity: 1,
      finish: { kind: 'brushed', scale: 0.5, strength: 0.45, axis: [1, 0, 0] },
    },
  },
  {
    id: 'black-anodized',
    label: 'Black Anodized',
    swatchBg: 'linear-gradient(135deg, #3c434f 0%, #171b22 65%, #2b313c 100%)',
    appearance: {
      color: '#1f242c',
      metallic: 0.85,
      roughness: 0.34,
      opacity: 1,
      finish: { kind: 'blasted', scale: 0.4, strength: 0.35 },
    },
  },
  {
    id: 'stainless-steel',
    label: 'Stainless',
    swatchBg: 'linear-gradient(135deg, #edf1f5 0%, #99a3b0 50%, #dce2e8 100%)',
    appearance: {
      color: '#c5cbd3',
      metallic: 0.96,
      roughness: 0.2,
      opacity: 1,
      finish: { kind: 'machined', scale: 0.45, strength: 0.3, axis: [0, 0, 1] },
    },
  },
  {
    id: 'titanium',
    label: 'Titanium',
    swatchBg: 'linear-gradient(135deg, #b5bac4 0%, #6d737e 55%, #9ca2ad 100%)',
    appearance: {
      color: '#8c919b',
      metallic: 0.9,
      roughness: 0.32,
      opacity: 1,
      finish: { kind: 'blasted', scale: 0.5, strength: 0.4 },
    },
  },
  {
    id: 'matte-abs',
    label: 'Matte ABS',
    swatchBg: 'linear-gradient(135deg, #525965 0%, #343a44 100%)',
    appearance: {
      color: '#3b414c',
      metallic: 0,
      roughness: 0.62,
      opacity: 1,
    },
  },
  {
    id: 'clear-acrylic',
    label: 'Clear Acrylic',
    swatchBg: 'linear-gradient(135deg, rgba(230,244,255,0.92) 0%, rgba(154,206,238,0.45) 55%, rgba(255,255,255,0.85) 100%)',
    appearance: {
      color: '#e6f2fa',
      metallic: 0,
      roughness: 0.06,
      opacity: 0.35,
      clearcoat: 0.9,
    },
  },
];

export type StudioLightingPresetId = 'studio-soft' | 'high-contrast-metallic' | 'warm-product';

export interface StudioLightingPreset {
  readonly id: StudioLightingPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly lights: readonly RenderLight[];
  readonly environment: {
    readonly top: Hex;
    readonly bottom: Hex;
    readonly ambient: number;
    readonly exposure: number;
    readonly toneMapping: RenderSettings['environment']['toneMapping'];
    readonly studio: { readonly kind: StudioKind; readonly intensity: number };
    readonly post: RenderPost;
  };
}

export const STUDIO_LIGHTING_PRESETS: readonly StudioLightingPreset[] = [
  {
    id: 'studio-soft',
    label: 'Studio Soft',
    shortLabel: 'Studio Soft',
    description: 'Balanced 3-point softbox lighting with neutral filmic highlights',
    lights: [
      { kind: 'directional', direction: directionFrom(42, 48), color: '#ffffff', intensity: 1.35, castShadow: true },
      { kind: 'directional', direction: directionFrom(-125, 28), color: '#eef4ff', intensity: 0.72, castShadow: false },
      { kind: 'directional', direction: directionFrom(165, 35), color: '#f8fbff', intensity: 0.55, castShadow: false },
    ],
    environment: {
      top: '#f4f6fa',
      bottom: '#cfd5df',
      ambient: 0.45,
      exposure: 1.05,
      toneMapping: 'agx',
      studio: { kind: 'softbox', intensity: 1.1 },
      post: { grade: 'neutral', contrast: 1.0, saturation: 1.0, vignette: 0.08 },
    },
  },
  {
    id: 'high-contrast-metallic',
    label: 'High-Contrast Metallic',
    shortLabel: 'Metallic',
    description: 'Crisp raking key and cool rim highlights tuned for CNC metals',
    lights: [
      { kind: 'directional', direction: directionFrom(58, 34), color: '#ffffff', intensity: 1.85, castShadow: true },
      { kind: 'directional', direction: directionFrom(-140, 22), color: '#cce0ff', intensity: 0.95, castShadow: false },
      { kind: 'directional', direction: directionFrom(-35, 62), color: '#e8f0ff', intensity: 0.4, castShadow: false },
    ],
    environment: {
      top: '#d9e3f0',
      bottom: '#1f2530',
      ambient: 0.24,
      exposure: 1.12,
      toneMapping: 'aces',
      studio: { kind: 'cyclorama', intensity: 1.35 },
      post: { grade: 'cool', contrast: 1.18, saturation: 1.04, vignette: 0.16 },
    },
  },
  {
    id: 'warm-product',
    label: 'Warm Product',
    shortLabel: 'Warm',
    description: 'Editorial warm key light with soft cool fill for hero product shots',
    lights: [
      { kind: 'directional', direction: directionFrom(32, 44), color: '#fff0db', intensity: 1.55, castShadow: true },
      { kind: 'directional', direction: directionFrom(-118, 30), color: '#dbe8ff', intensity: 0.68, castShadow: false },
      { kind: 'directional', direction: directionFrom(155, 25), color: '#ffe6c4', intensity: 0.62, castShadow: false },
    ],
    environment: {
      top: '#faf2e8',
      bottom: '#d6cdc2',
      ambient: 0.4,
      exposure: 1.08,
      toneMapping: 'agx',
      studio: { kind: 'softbox', intensity: 1.0 },
      post: { grade: 'warm', contrast: 1.05, saturation: 1.08, vignette: 0.12 },
    },
  },
];

export function matchEngineeringSwatch(appearance: Appearance): string | null {
  const matched = ENGINEERING_MATERIAL_SWATCHES.find(swatch =>
    PRESET_KEYS.every(k => JSON.stringify(swatch.appearance[k]) === JSON.stringify(appearance[k])),
  );
  return matched?.id ?? null;
}

export function matchStudioLightingPreset(render: RenderSettings): StudioLightingPresetId | null {
  const env = render.environment;
  const grade = env.post?.grade ?? 'neutral';
  const found = STUDIO_LIGHTING_PRESETS.find(preset =>
    !env.map
    && env.studio?.kind === preset.environment.studio.kind
    && Math.abs((env.studio?.intensity ?? 0) - preset.environment.studio.intensity) < 0.02
    && env.toneMapping === preset.environment.toneMapping
    && grade === preset.environment.post.grade
    && render.lights.length === preset.lights.length
    && Math.abs(env.exposure - preset.environment.exposure) < 0.02,
  );
  return found?.id ?? null;
}

export function applyStudioLightingPreset(render: RenderSettings, presetId: StudioLightingPresetId): RenderSettings {
  const preset = STUDIO_LIGHTING_PRESETS.find(p => p.id === presetId);
  if (!preset) return render;
  validateRenderShadowLights(preset.lights);
  const nextEnv: RenderSettings['environment'] = {
    ...render.environment,
    top: preset.environment.top,
    bottom: preset.environment.bottom,
    ambient: preset.environment.ambient,
    exposure: preset.environment.exposure,
    toneMapping: preset.environment.toneMapping,
    studio: { ...preset.environment.studio },
    post: {
      ...(render.environment.post ?? NO_POST),
      ...preset.environment.post,
    },
  };
  delete nextEnv.map;
  return {
    ...render,
    lights: preset.lights.map(l => ({ ...l })),
    environment: nextEnv,
  };
}

export interface RenderPanelShotsActions {
  count: number;
  max: number;
  capturing: boolean;
  compareActive: boolean;
  onCapture(): void;
  onRecordShot(blob: Blob, options: { method: 'raster' | 'path-tracing'; width?: number; height?: number; samples?: number; denoised?: boolean }): Promise<unknown> | void;
  onToggleCompare(): void;
}

/**
 * The Render workspace's panel: the appearance of the selected bodies (or of every body without one),
 * the lights, the environment and the saved camera. Every change is one undoable edit of the settings. O16: the
 * contents on shadcn (Button, Input, NativeSelect, FIELD / NUM / SLIDER rows); the shell (its title and Export image),
 * the tabs, the colour and range inputs and the source editors are the studio's.
 */
export function RenderPanel({ render, note, lookDisabled, selectedKeys, inheritedAppearance, onChange, onSaveCamera, onUseCamera, onExport, available, geometryReady, fov, onFov, onPickFocus, onCreatePathTrace, onSyncPathTraceCamera, imageName, onError, shots }: {
  render: RenderSettings;
  /** Body keys the appearance edits apply to; empty: the default appearance. */
  selectedKeys: string[];
  /** Optional inherited Render appearance (from part definition, engineering material PBR default, or Design colour) when the selected body has no explicit Render override yet. */
  inheritedAppearance?: Appearance;
  /** A short hint under the selection line (a nested part has no appearance of its own). */
  note?: string;
  /** Only nested parts are selected: the appearance controls would have no target. */
  lookDisabled?: boolean;
  onChange(next: RenderSettings): void;
  onSaveCamera(): void;
  onUseCamera(): void;
  onExport(): void;
  /** False when the viewport draws without WebGPU (no rendering). */
  available: boolean;
  geometryReady: boolean;
  /** The view's vertical field of view (degrees), and setting it. */
  fov: number; onFov(degrees: number): void;
  /** Arm a one-shot viewport surface pick; null cancels without changing the document. */
  onPickFocus(done: (focus: number | null) => void): (() => void) | undefined;
  onCreatePathTrace(options?: { temporalReprojection?: boolean }): Promise<RenderPathTraceSession>;
  onSyncPathTraceCamera?(session: RenderPathTraceSession): Promise<void> | undefined;
  imageName: string;
  onError?(message: string): void;
  shots?: RenderPanelShotsActions;
}) {
  const [method, setMethod] = useState<'raster' | 'path-tracing'>('raster');
  const [traceSamples, setTraceSamples] = useState(0), [tracePreviewSamples, setTracePreviewSamples] = useState(0), [traceRunning, setTraceRunning] = useState(false), [traceBusy, setTraceBusy] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null), [denoise, setDenoise] = useState(true), [temporalReprojection, setTemporalReprojection] = useState(true);
  const trace = useRef<RenderPathTraceSession | null>(null), traceEpoch = useRef(0), tracePreview = useRef<HTMLCanvasElement | null>(null);
  const queuedCapture = useRef<RenderPathTraceSession | null>(null);
  const denoiseRef = useRef(true), temporalRef = useRef(true), captureInFlight = useRef<RenderPathTraceSession | null>(null), lastPreview = useRef(0);
  const lastRecordedTrace = useRef<{ session: RenderPathTraceSession; samples: number } | null>(null);
  const disposeTrace = () => {
    traceEpoch.current++;
    const session = trace.current; trace.current = null;
    lastRecordedTrace.current = null;
    if (session) { session.stop(); session.dispose(); }
  };
  useEffect(() => () => { disposeTrace(); }, []);
  const showTrace = async (session: RenderPathTraceSession, epoch: number) => {
    if (captureInFlight.current === session) { queuedCapture.current = session; return; }
    captureInFlight.current = session;
    try {
      const frame = await session.capture(denoiseRef.current);
      if (traceEpoch.current !== epoch || trace.current !== session || !tracePreview.current) return;
      const canvas = tracePreview.current; canvas.width = frame.width; canvas.height = frame.height;
      canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height), 0, 0);
      canvas.dataset.samples = String(frame.samples); setTracePreviewSamples(frame.samples);
    } catch (error) {
      if (traceEpoch.current === epoch && trace.current === session) setTraceError(error instanceof Error ? error.message : String(error));
    } finally {
      if (captureInFlight.current === session) captureInFlight.current = null;
      if (queuedCapture.current === session) {
        queuedCapture.current = null;
        if (traceEpoch.current === epoch && trace.current === session) void showTrace(session, epoch);
      }
    }
  };
  const saveTraceShot = async (dedupeStop = false) => {
    const session = trace.current, epoch = traceEpoch.current;
    if (!session || !session.samples || !shots?.onRecordShot) return;
    if (dedupeStop && lastRecordedTrace.current?.session === session && lastRecordedTrace.current.samples === session.samples) return;
    try {
      const captured = await captureTracePng(session, denoiseRef.current);
      if (traceEpoch.current !== epoch || trace.current !== session) return;
      lastRecordedTrace.current = { session, samples: captured.samples };
      await shots.onRecordShot(captured.blob, {
        method: 'path-tracing',
        width: captured.width,
        height: captured.height,
        samples: captured.samples,
        denoised: denoiseRef.current,
      });
    } catch (error) {
      if (traceEpoch.current === epoch && trace.current === session) setTraceError(error instanceof Error ? error.message : String(error));
    }
  };
  const startTrace = async () => {
    disposeTrace(); const epoch = traceEpoch.current;
    setTraceSamples(0); setTracePreviewSamples(0); setTraceError(null); setTraceBusy(true); setTraceRunning(false);
    if (tracePreview.current) { tracePreview.current.width = 0; delete tracePreview.current.dataset.samples; }
    try {
      const session = await onCreatePathTrace({ temporalReprojection: temporalRef.current });
      if (traceEpoch.current !== epoch) { session.stop(); session.dispose(); return; }
      trace.current = session; setTraceBusy(false); setTraceRunning(true); lastPreview.current = 0;
      await session.start(samples => {
        if (traceEpoch.current !== epoch || trace.current !== session) return;
        setTraceSamples(samples);
        if (performance.now() - lastPreview.current > 500 || samples === 1) { lastPreview.current = performance.now(); void showTrace(session, epoch); }
      });
      if (traceEpoch.current === epoch && trace.current === session) { setTraceRunning(false); setTraceSamples(session.samples); if (session.samples) void showTrace(session, epoch); }
    } catch (error) {
      if (traceEpoch.current === epoch) { setTraceBusy(false); setTraceRunning(false); setTraceError(error instanceof Error ? error.message : String(error)); }
    }
  };
  const syncTraceCamera = async () => {
    const session = trace.current, epoch = traceEpoch.current;
    if (!session || !onSyncPathTraceCamera) return;
    try {
      await onSyncPathTraceCamera(session);
      if (traceEpoch.current === epoch && trace.current === session) {
        setTraceSamples(session.samples);
        lastPreview.current = 0;
      }
    } catch (error) {
      if (traceEpoch.current === epoch && trace.current === session) {
        setTraceError(error instanceof Error ? error.message : String(error));
      }
    }
  };
  const stopTrace = () => {
    if (!trace.current) { disposeTrace(); setTraceBusy(false); }
    else {
      trace.current.stop();
      if (trace.current.samples > 0) void saveTraceShot(true);
    }
    setTraceRunning(false);
  };
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const exportNoticeTimer = useRef<number | null>(null);
  const showExportNotice = (message: string) => {
    setExportNotice(message);
    if (exportNoticeTimer.current !== null && typeof window !== 'undefined') window.clearTimeout(exportNoticeTimer.current);
    if (typeof window !== 'undefined') {
      exportNoticeTimer.current = window.setTimeout(() => { setExportNotice(null); exportNoticeTimer.current = null; }, 4500);
    }
  };
  useEffect(() => () => {
    if (exportNoticeTimer.current !== null && typeof window !== 'undefined') window.clearTimeout(exportNoticeTimer.current);
  }, []);
  const exportStill = async () => {
    const session = trace.current, epoch = traceEpoch.current;
    if (!session || !session.samples) return;
    try {
      const captured = await captureTracePng(session, denoiseRef.current);
      if (traceEpoch.current !== epoch || trace.current !== session) return;
      const url = URL.createObjectURL(captured.blob), link = document.createElement('a'); link.href = url; link.download = imageName; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showExportNotice(`Saved ${imageName} (${captured.width}×${captured.height})`);
    } catch (error) { if (traceEpoch.current === epoch) setTraceError(error instanceof Error ? error.message : String(error)); }
  };
  const unavailableId = useId();
  const [tab, setTab] = useState<'look' | 'lights' | 'scene' | 'source'>('look');
  const [shadowErrors, setShadowErrors] = useState<Record<number, string>>({});
  const [lightError, setLightError] = useState<string | null>(null);
  const [radiusDrafts, setRadiusDrafts] = useState<Record<number, string>>({});
  const [radiusErrors, setRadiusErrors] = useState<Record<number, string>>({});
  // Light indices can change on removal or Undo. Do not carry a draft onto another light.
  useEffect(() => { setRadiusDrafts({}); setRadiusErrors({}); setShadowErrors({}); setLightError(null); }, [render.lights]);
  const fallbackAppearance: Appearance = inheritedAppearance ?? render.defaultAppearance;
  const current: Appearance = selectedKeys.length ? render.appearances[selectedKeys[0]] ?? fallbackAppearance : render.defaultAppearance;
  const setLook = (patch: Partial<Appearance>) => {
    if (lookDisabled) return;
    const next = { ...current, ...patch };
    if (!selectedKeys.length) onChange({ ...render, defaultAppearance: next });
    else onChange({ ...render, appearances: { ...render.appearances, ...Object.fromEntries(selectedKeys.map(k => [k, next])) } });
  };
  const clearLook = () => {
    const appearances = { ...render.appearances };
    for (const k of selectedKeys) delete appearances[k];
    onChange({ ...render, appearances });
  };
  const changeLights = (lights: readonly RenderLight[], radiusIndex?: number, shadowIndex?: number) => {
    try { changeRenderLights(render, lights, onChange); setShadowErrors({}); setLightError(null); setRadiusDrafts({}); setRadiusErrors({}); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (shadowIndex !== undefined) {
        const conflict = lights[shadowIndex]?.castShadow ? pointShadowConflict(render.lights, shadowIndex) : null;
        setShadowErrors(errors => ({ ...errors, [shadowIndex]: conflict ?? message })); setLightError(null);
      } else if (radiusIndex === undefined) setLightError(message);
      else setRadiusErrors(errors => ({ ...errors, [radiusIndex]: message }));
    }
  };
  const setLight = (i: number, l: RenderLight, radiusEdit = false) => changeLights(render.lights.map((x, k) => k === i ? l : x), radiusEdit ? i : undefined);
  const env = render.environment, setEnv = (patch: Partial<RenderSettings['environment']>) => onChange({ ...render, environment: { ...env, ...patch } });
  const textureRequest = useRef<object | null>(null), environmentRequest = useRef<object | null>(null);
  const textureTarget = JSON.stringify([!!lookDisabled, selectedKeys]);
  // The original change callback retains the document and work owner. A new owner cancels both inputs.
  useLayoutEffect(() => () => { textureRequest.current = null; environmentRequest.current = null; }, [onChange]);
  useLayoutEffect(() => () => { textureRequest.current = null; }, [textureTarget]);
  const importImage = async (file: File, request: RefObject<object | null>, apply: (image: string) => void, most = 1024) => {
    const token = {};
    request.current = token;
    try {
      const image = await textureImage(file, most);
      if (request.current === token) apply(image);
    } catch {
      if (request.current === token) onError?.('That file is not an image the browser can read.');
    }
  };
  // (G15d.1: the post, neutral until set; set back to neutral, it is dropped from the settings.)
  const post: RenderPost = env.post ?? NO_POST;
  const setPost = (patch: Partial<RenderPost>) => {
    const next = { ...post, ...patch }, neutral = next.grade === 'neutral' && next.contrast === 1 && next.saturation === 1 && next.vignette === 0 && !next.bloom && !next.depthOfField;
    if (!next.bloom) delete next.bloom;
    const rest = { ...env }; delete rest.post;
    onChange({ ...render, environment: neutral ? rest : { ...rest, post: next } });
  };
  const [pickingFocus, setPickingFocus] = useState(false);
  const cancelFocus = useRef<(() => void) | undefined>(undefined);
  const latestPost = useRef({ post, setPost }); latestPost.current = { post, setPost };
  useEffect(() => () => { cancelFocus.current?.(); }, []);
  const pickFocus = () => {
    if (pickingFocus) { cancelFocus.current?.(); cancelFocus.current = undefined; setPickingFocus(false); return; }
    setPickingFocus(true);
    const cancel = onPickFocus(focus => {
      cancelFocus.current = undefined; setPickingFocus(false);
      if (focus !== null) latestPost.current.setPost({ depthOfField: { focus, blur: latestPost.current.post.depthOfField?.blur ?? 6 } });
    });
    cancelFocus.current = cancel;
    if (!cancel) setPickingFocus(false);
  };
  // (A preset is the look's material — colour, metal, roughness, opacity and G15a's finish, coat and film; a texture or
  // a shader on top leaves it chosen. Choosing one replaces all of those, so a finish never carries over to one without.)
  const preset = APPEARANCES.find(p => PRESET_KEYS.every(k => JSON.stringify(p.appearance[k]) === JSON.stringify(current[k])))?.id ?? '';
  const activeSwatchId = matchEngineeringSwatch(current);
  const activeLightingPresetId = matchStudioLightingPreset(render);
  const applyLightingPreset = (presetId: StudioLightingPresetId) => {
    setShadowErrors({});
    setLightError(null);
    setRadiusDrafts({});
    setRadiusErrors({});
    onChange(applyStudioLightingPreset(render, presetId));
  };
  const lightingPresetStrip = (
    <div className="flex flex-col gap-1" data-render-lighting-presets>
      <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Studio Lighting</div>
      <div className="grid grid-cols-3 gap-1" role="group" aria-label="Studio lighting presets">
        {STUDIO_LIGHTING_PRESETS.map(item => {
          const active = activeLightingPresetId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-lighting-preset={item.id}
              aria-label={item.label}
              aria-pressed={active}
              title={`${item.label} — ${item.description}`}
              onClick={() => applyLightingPreset(item.id)}
              className={
                'flex h-7 items-center justify-center rounded-md border px-2 text-[11.5px] font-medium transition-colors cursor-pointer '
                + (active
                  ? 'border-[var(--studio-accent-border)] bg-[var(--studio-accent-soft)] text-[var(--studio-accent-text)] font-semibold'
                  : 'border-border bg-[var(--studio-field)] text-foreground/85 hover:border-[var(--studio-border-strong)] hover:bg-accent hover:text-foreground')
              }
            >
              {item.shortLabel}
            </button>
          );
        })}
      </div>
    </div>
  );

  const slider = (label: string, value: number, set: (v: number) => void, min = 0, max = 1, step = 0.01, help?: { unit: string; text: string }) => (
    <SliderField
      key={label}
      label={label}
      value={value}
      onValueChange={set}
      min={min}
      max={max}
      step={step}
      unit={help?.unit}
      tooltip={help ? `${label} (${help.unit})` : undefined}
      tooltipDesc={help?.text}
      tooltipFocus={Boolean(help)}
    />
  );
  const color = (label: string, value: Hex, set: (v: Hex) => void) => (
    <ColorField key={label} label={label} value={full(value)} onValueChange={v => set(v as Hex)} />
  );
  const check = (label: string, value: boolean, set: (v: boolean) => void, name = label) => (
    <CheckboxField key={label} label={label} aria-label={name} checked={value} onChange={e => set(e.target.checked)} />
  );

  return (
    <aside className="card props render-panel" aria-label="Render">
      <div className="card-title">RENDER
        <span className="flex items-center gap-1">
          {shots && <>
            <ToolIconButton type="button" size="tiny" aria-label="Save render shot" title="Capture shot into session history" disabled={!available || !geometryReady || shots.capturing || (method === 'path-tracing' && !traceSamples)} onClick={() => { if (method === 'path-tracing') void saveTraceShot(false); else shots.onCapture(); }}><Icon name="add_to_photos" small /></ToolIconButton>
            <button type="button" className={'tool tiny' + (shots.compareActive ? ' on' : '')} aria-label="Toggle render compare" aria-pressed={shots.compareActive} title="Compare shots with wipe slider" disabled={shots.count === 0 && !shots.compareActive} onClick={shots.onToggleCompare}><Icon name="compare" small /></button>
          </>}
          <ToolIconButton size="tiny" aria-label="Export image" title={`Export the view as ${imageName}`} aria-describedby={!available ? unavailableId : undefined} disabled={!available || !geometryReady || (method === 'path-tracing' && !traceSamples)} onClick={() => { if (method === 'path-tracing') void exportStill(); else { onExport(); showExportNotice(`Saved ${imageName}`); } }}><Icon name="photo_camera" small /></ToolIconButton>
        </span>
      </div>
      {exportNotice && <StatusBanner tone="ok" data-render-export-status>{exportNotice}</StatusBanner>}
      {!available && <div id={unavailableId} tabIndex={0} role="status" className="empty">Rendering, image export and picking focus need WebGPU. The modelling viewport stays interactive. You can still edit and save render settings.</div>}
      <label className={FIELD}><span>Render method</span><NativeSelect className={CONTROL} aria-label="Render method" value={method} onChange={event => {
        disposeTrace(); setTraceRunning(false); setTraceBusy(false); setTraceSamples(0); setTracePreviewSamples(0); setTraceError(null); setMethod(event.target.value as typeof method);
      }}><option value="raster">Raster</option><option value="path-tracing">Path tracing</option></NativeSelect></label>
      {method === 'path-tracing' && <div className="render-section" aria-label="Path tracing" data-trace-running={traceRunning}>
        {available && <div className="muted small">{temporalReprojection
          ? 'Temporal reprojection blends history across live camera updates. Click Sync view after orbiting.'
          : 'A frozen still. Camera and scene changes stay in the live view. Start again to use them.'}</div>}
        {available && <div className="muted small">The still includes surfaces, materials, tone mapping and colour grading. Bloom, depth of field, outlines, overlays and shadow catchers stay in the live view.</div>}
        <div className="flex flex-wrap gap-1.5">
          <Button variant="default" size="xs" aria-label="Start path tracing" aria-describedby={!available ? unavailableId : undefined} disabled={!available || !geometryReady || traceRunning || traceBusy} onClick={() => { void startTrace(); }}>Start</Button>
          <Button variant="outline" size="xs" aria-label="Stop path tracing" disabled={!traceRunning && !traceBusy} onClick={stopTrace}>Stop</Button>
          {available && onSyncPathTraceCamera && <Button variant="outline" size="xs" aria-label="Sync path trace camera" title="Reproject path trace to the current viewport camera without rebuilding BVH" disabled={!trace.current || traceBusy} onClick={() => { void syncTraceCamera(); }}>Sync view</Button>}
          {shots && available && <Button variant="secondary" size="xs" aria-label="Save path trace shot" disabled={!geometryReady || !traceSamples} onClick={() => { void saveTraceShot(false); }}>Save shot</Button>}
        </div>
        {available && <output aria-label="Path trace samples">{traceBusy ? 'Preparing still…' : `${traceSamples} samples`}</output>}
        {available && <label className={FIELD}><span>Denoise still</span><input type="checkbox" className={TICK} aria-label="Denoise still" checked={denoise} onChange={event => {
          denoiseRef.current = event.target.checked; setDenoise(event.target.checked);
          if (trace.current?.samples) void showTrace(trace.current, traceEpoch.current);
        }} /></label>}
        {available && <label className={FIELD}><span>Temporal reprojection</span><input type="checkbox" className={TICK} aria-label="Temporal reprojection" checked={temporalReprojection} onChange={event => {
          temporalRef.current = event.target.checked; setTemporalReprojection(event.target.checked);
        }} /></label>}
        <canvas ref={tracePreview} aria-label="Path trace preview" width={0} height={0} style={{ width: '100%', height: 'auto' }} />
        {tracePreviewSamples > 0 && <div className="muted small">{trace.current?.width} × {trace.current?.height} px · preview {tracePreviewSamples} samples · {trace.current?.interactiveStats?.().temporalEnabled ? 'temporal WebGPU' : 'frozen still'}</div>}
        {traceError && <div role="alert" className="diag">{traceError}</div>}
      </div>}
      <DockTabs aria-label="Render settings sections" className="mb-2">
        {(['look', 'lights', 'scene', 'source'] as const).map(t => (
          <DockTab
            key={t}
            active={tab === t}
            cadTabId={`render-${t}`}
            className="px-1.5 text-[11.5px]"
            onClick={() => setTab(t)}
          >
            {t === 'look' ? 'Appearance' : t === 'lights' ? 'Lights' : t === 'scene' ? 'Scene' : 'Source'}
          </DockTab>
        ))}
      </DockTabs>

      {/* (A part inside a sub-assembly has no appearance of its own: with only such parts selected the controls are off, not editing the default.) */}
      {tab === 'look' && <fieldset disabled={lookDisabled} className="render-section m-0 min-w-0 border-0 p-0 [&>[data-slot=button]]:self-start">
        <div className="muted small">{selectedKeys.length ? `${selectedKeys.length} selected bod${selectedKeys.length > 1 ? 'ies' : 'y'}` : 'Every body without its own appearance'}</div>
        {note && <div className="muted small" role="status">{note}</div>}
        <div className="flex flex-col gap-1" data-render-material-swatches>
          <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Quick Materials</div>
          <div className="grid grid-cols-2 gap-1" role="group" aria-label="Engineering material swatches">
            {ENGINEERING_MATERIAL_SWATCHES.map(swatch => {
              const active = activeSwatchId === swatch.id;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  data-material-swatch={swatch.id}
                  aria-pressed={active}
                  title={`Apply ${swatch.label} PBR material (undoable)`}
                  onClick={() => setLook({ finish: undefined, clearcoat: undefined, film: undefined, ...swatch.appearance })}
                  className={
                    'flex h-7 items-center gap-1.5 rounded-md border px-2 text-left text-[11.5px] font-medium transition-colors cursor-pointer '
                    + (active
                      ? 'border-[var(--studio-accent-border)] bg-[var(--studio-accent-soft)] text-[var(--studio-accent-text)] font-semibold'
                      : 'border-border bg-[var(--studio-field)] text-foreground/85 hover:border-[var(--studio-border-strong)] hover:bg-accent hover:text-foreground')
                  }
                >
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 shrink-0 rounded-full border border-white/25 shadow-xs"
                    style={{ background: swatch.swatchBg }}
                  />
                  <span className="truncate">{swatch.label}</span>
                </button>
              );
            })}
          </div>
        </div>
        {lightingPresetStrip}
        <label className={FIELD}><span>Preset</span>
          <NativeSelect className={CONTROL} aria-label="Appearance preset" value={preset} onChange={e => { const p = APPEARANCES.find(x => x.id === e.target.value); if (p) setLook({ finish: undefined, clearcoat: undefined, film: undefined, ...p.appearance }); }}>
            <option value="">Custom</option>
            {APPEARANCES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </NativeSelect></label>
        {color('Colour', current.color, v => setLook({ color: v }))}
        {slider('Metallic', current.metallic, v => setLook({ metallic: v }))}
        {slider('Roughness', current.roughness, v => setLook({ roughness: v }))}
        {slider('Opacity', current.opacity, v => setLook({ opacity: v }), 0.05)}
        {check('Two-sided', !!current.twoSided, v => setLook({ twoSided: v || undefined }))}
        <div className={FIELD}><span>Texture</span>
          <span className="texture-row">
            {current.texture && <img className="texture-thumb" src={current.texture.image} alt="" />}
            <Button variant="outline" size="xs" asChild><label className="file-button">{current.texture ? 'Replace…' : 'Image…'}
              <input type="file" accept="image/*" aria-label="Texture image" hidden onChange={e => {
                const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
                void importImage(file, textureRequest, image => setLook({ texture: { image, scale: current.texture?.scale ?? 20 } }));
              }} /></label></Button>
            {current.texture && <Button variant="ghost" size="xs" aria-label="Remove texture" onClick={() => setLook({ texture: undefined })}><Icon name="close" small /></Button>}
          </span></div>
        {current.texture && slider('Cut out below', current.cutout ?? 0, v => setLook({ cutout: v > 0 ? v : undefined }))}
        {current.texture && <label className={FIELD}><span>Repeat every</span><span className={NUM}><Input type="number" aria-label="Texture repeat" min={0.1} step="any" value={current.texture.scale}
          onChange={e => { const v = Number(e.target.value); if (v > 0) setLook({ texture: { ...current.texture!, scale: v } }); }} onKeyDown={e => e.stopPropagation()} /><em>mm</em></span></label>}
        <label className={FIELD}><span>Finish</span>
          <NativeSelect className={CONTROL} aria-label="Surface finish" value={current.finish?.kind ?? ''} onChange={e => {
            const kind = e.target.value as FinishKind | '';
            setLook({ finish: kind ? { ...(current.finish ?? FINISH_START), kind } : undefined });
          }}>
            <option value="">None</option>
            {FINISH_KINDS.map(k => <option key={k} value={k}>{FINISH_LABEL[k]}</option>)}
          </NativeSelect></label>
        {current.finish && <>
          {slider('Marks', current.finish.scale, v => setLook({ finish: { ...current.finish!, scale: v } }), 0.05, 3, 0.05)}
          {slider('Depth', current.finish.strength, v => setLook({ finish: { ...current.finish!, strength: v } }))}
          {current.finish.kind !== 'cast' && current.finish.kind !== 'sand-cast' && current.finish.kind !== 'blasted' && <label className={FIELD}><span>Along</span>
            <NativeSelect className={CONTROL} aria-label="Finish direction" value={axisName(current.finish.axis)} onChange={e => setLook({ finish: { ...current.finish!, axis: AXES[e.target.value as keyof typeof AXES] } })}>
              <option value="x">X</option><option value="y">Y</option><option value="z">Z</option></NativeSelect></label>}
        </>}
        {slider('Clear coat', current.clearcoat ?? 0, v => setLook({ clearcoat: v > 0 ? v : undefined }))}
        {slider('Oil film', current.film ?? 0, v => setLook({ film: v > 0 ? v : undefined }))}
        <label className={FIELD}><span>Shader</span>
          <NativeSelect className={CONTROL} aria-label="Shader material" value={current.shader ?? ''} onChange={e => setLook({ shader: e.target.value || undefined })}>
            <option value="">None</option>
            {Object.keys(render.materials).map(n => <option key={n} value={n}>{n}</option>)}
          </NativeSelect></label>
        {selectedKeys.some(k => render.appearances[k]) && <Button variant="ghost" onClick={clearLook}>Use the default appearance</Button>}
      </fieldset>}

      {tab === 'lights' && <div className="render-section [&>[data-slot=button]]:self-start">
        {lightingPresetStrip}
        <details className="muted small"><summary>Shadow limits</summary>First 4 sun lights, first 4 spot lights, and one of the first 8 point lights.</details>
        {lightError && <div className="diag sticky top-0 z-10 bg-card" role="alert">{lightError}</div>}
        {render.lights.map((l, i) => {
          const [az, el] = anglesOf(l.kind === 'point' ? [0, 0, -1] : l.direction);
          return <div className="light" key={i}>
            <div className="card-title">{l.kind === 'directional' ? 'SUN' : l.kind === 'point' ? 'POINT' : 'SPOT'} {i + 1}
              <Button variant="ghost" size="xs" aria-label={`Remove light ${i + 1}`} onClick={() => changeLights(render.lights.filter((_, k) => k !== i))}><Icon name="close" small /></Button></div>
            {l.kind !== 'point' && <>
              {slider('Azimuth', az, v => setLight(i, { ...l, direction: directionFrom(v, el) }), -180, 180, 1)}
              {slider('Elevation', el, v => setLight(i, { ...l, direction: directionFrom(az, v) }), -89, 89, 1)}
            </>}
            {l.kind !== 'directional' && ['X', 'Y', 'Z'].map((a, k) => (
              <label className={FIELD} key={a}><span>{a}</span><span className={NUM}><Input type="number" step="any" aria-label={`Light ${i + 1} ${a}`} value={l.position[k]}
                onChange={e => { const v = Number(e.target.value); if (Number.isFinite(v)) { const p = [...l.position] as [number, number, number]; p[k] = v; setLight(i, { ...l, position: p }); } }} /><em>mm</em></span></label>))}
            {l.kind === 'spot' && slider('Cone', l.angle, v => setLight(i, { ...l, angle: v }), 5, 80, 1)}
            {l.kind !== 'directional' && slider('Range', l.range, v => setLight(i, { ...l, range: v }), 0, 1000, 5, { unit: 'mm', text: renderRangeHint })}
            {slider('Intensity', l.intensity, v => setLight(i, { ...l, intensity: v }), 0, 5)}
            {color('Colour', l.color, v => setLight(i, { ...l, color: v }))}
            <label className={FIELD}><span>Shadow</span><input type="checkbox" className={TICK} aria-label={`Light ${i + 1} shadow`} checked={!!l.castShadow}
              aria-invalid={!!shadowErrors[i]} aria-describedby={shadowErrors[i] ? `light-shadow-error-${i}` : undefined}
              onChange={e => changeLights(render.lights.map((light, k) => k === i ? { ...light, castShadow: e.target.checked } : light), undefined, i)} /></label>
            {shadowErrors[i] && <div className="diag" role="alert" id={`light-shadow-error-${i}`}>{shadowErrors[i]}</div>}
            {l.kind !== 'directional' && <>
              <label className={FIELD}><span>Shadow radius</span><span className={NUM}><Input type="number" min={0} step="any" aria-label={`Light ${i + 1} shadow radius mm`}
                aria-invalid={!!radiusErrors[i]} aria-describedby={`light-shadow-radius-${i}${radiusErrors[i] ? ` light-shadow-radius-error-${i}` : ''}`} placeholder="Default (0 mm)" value={radiusDrafts[i] ?? (l.shadowRadius === undefined ? '' : String(l.shadowRadius))}
                onChange={e => {
                  const text = e.target.value;
                  setRadiusDrafts(drafts => ({ ...drafts, [i]: text }));
                  if (!text.trim()) { setRadiusErrors(errors => ({ ...errors, [i]: `Enter a radius for light ${i + 1} in mm, or press Esc to keep the saved value.` })); return; }
                  setLight(i, { ...l, shadowRadius: Number(text) }, true);
                }} onKeyDown={e => {
                  e.stopPropagation();
                  if (e.key === 'Escape') {
                    setRadiusDrafts(drafts => { const next = { ...drafts }; delete next[i]; return next; });
                    setRadiusErrors(errors => { const next = { ...errors }; delete next[i]; return next; });
                  }
                }} /><em>mm</em></span></label>
              <div className="muted small" id={`light-shadow-radius-${i}`}>{shadowRadiusHint(l)}</div>
              {radiusErrors[i] && <div className="diag" role="alert" id={`light-shadow-radius-error-${i}`}>{radiusErrors[i]}</div>}
            </>}
          </div>;
        })}
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" onClick={() => changeLights([...render.lights, { kind: 'directional', direction: directionFrom(45, 45), color: '#ffffff', intensity: 1, castShadow: false }])}>Add sun</Button>
          <Button variant="ghost" onClick={() => changeLights([...render.lights, { kind: 'point', position: [0, 0, 80], color: '#ffffff', intensity: 1, range: 0 }])}>Add point</Button>
          <Button variant="ghost" onClick={() => changeLights([...render.lights, { kind: 'spot', position: [0, -80, 80], direction: [0, 0.7, -0.7], color: '#ffffff', intensity: 1.5, range: 0, angle: 30, penumbra: 0.3 }])}>Add spot</Button>
        </div>
      </div>}

      {tab === 'source' && <SourceTab render={render} onChange={onChange} />}

      {tab === 'scene' && <div className="render-section [&>[data-slot=button]]:self-start">
        {color('Top', env.top, v => setEnv({ top: v }))}
        {color('Bottom', env.bottom, v => setEnv({ bottom: v }))}
        {slider('Ambient', env.ambient, v => setEnv({ ambient: v }), 0, 2)}
        <label className={FIELD}><span>Studio</span>
          <NativeSelect className={CONTROL} aria-label="Studio environment" value={env.map ? 'image' : env.studio?.kind ?? ''} onChange={e => {
            const kind = e.target.value as StudioKind | '' | 'image';
            if (kind === 'image') return;
            const rest = { ...env }; delete rest.map; delete rest.studio;
            onChange({ ...render, environment: kind ? { ...rest, studio: { kind, intensity: env.studio?.intensity ?? 1 } } : rest });
          }}>
            <option value="">Sky and ground</option><option value="softbox">Softboxes</option><option value="cyclorama">Cyclorama</option>
            {env.map && <option value="image">Image</option>}
          </NativeSelect></label>
        <div className={FIELD}><span>Environment</span>
          <span className="texture-row">
            {env.map && <img className="texture-thumb" src={env.map.image} alt="" />}
            <Button variant="ghost" asChild><label className="file-button" title="An equirectangular image (its top row overhead) that lights the part in place of the sky and ground">{env.map ? 'Replace…' : 'Image…'}
              <input type="file" accept="image/*" aria-label="Environment image" hidden onChange={e => {
                const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
                void importImage(file, environmentRequest, image => {
                  const rest = { ...env }; delete rest.studio;
                  onChange({ ...render, environment: { ...rest, map: { image, intensity: env.map?.intensity ?? env.studio?.intensity ?? 1 } } });
                }, 2048);
              }} /></label></Button>
            {env.map && <Button variant="ghost" size="xs" aria-label="Remove environment" onClick={() => setEnv({ map: undefined })}><Icon name="close" small /></Button>}
          </span></div>
        {env.map && slider('Environment strength', env.map.intensity, v => setEnv({ map: { ...env.map!, intensity: v } }), 0, 4)}
        {!env.map && env.studio && slider('Environment strength', env.studio.intensity, v => setEnv({ studio: { ...env.studio!, intensity: v } }), 0, 4)}
        {check('Occlusion', env.occlusion, v => setEnv({ occlusion: v }))}
        {check('Ground', env.ground, v => setEnv({ ground: v }))}
        {check('Grid', env.grid, v => setEnv({ grid: v }))}
        {check('Edges', env.edges, v => setEnv({ edges: v }))}
        <div className="card-title" style={{ marginTop: 10 }}>POST</div>
        {slider('Exposure', env.exposure, v => setEnv({ exposure: v }), 0.1, 4)}
        <label className={FIELD}><span>Tone map</span>
          <NativeSelect className={CONTROL} aria-label="Tone mapping" value={env.toneMapping} onChange={e => setEnv({ toneMapping: e.target.value as RenderSettings['environment']['toneMapping'] })}>
            <option value="aces">Filmic (ACES)</option><option value="agx">Soft highlights (AgX)</option><option value="none">None</option></NativeSelect></label>
        <label className={FIELD}><span>Grade</span>
          <NativeSelect className={CONTROL} aria-label="Colour grade" value={post.grade} onChange={e => setPost({ grade: e.target.value as RenderPost['grade'] })}>
            <option value="neutral">Neutral</option><option value="warm">Warm studio</option><option value="cool">Cool daylight</option></NativeSelect></label>
        {slider('Contrast', post.contrast, v => setPost({ contrast: v }), 0.5, 1.5)}
        {slider('Saturation', post.saturation, v => setPost({ saturation: v }), 0, 2)}
        {slider('Vignette', post.vignette, v => setPost({ vignette: v }))}
        {slider('Bloom', post.bloom ?? 0, v => setPost({ bloom: v > 0 ? v : undefined }))}
        <div className="card-title" style={{ marginTop: 10 }}>CAMERA</div>
        {slider('Field of view', fov, onFov, 10, 90, 1)}
        <label className={FIELD}><span>Focus distance</span><span className={NUM}><Input type="number" aria-label="Focus distance" min={0.001} step="any" value={post.depthOfField?.focus ?? render.camera?.distance ?? 160}
          onChange={e => { const focus = Number(e.target.value); if (Number.isFinite(focus) && focus > 0) setPost({ depthOfField: { focus, blur: post.depthOfField?.blur ?? 0 } }); }} onKeyDown={e => e.stopPropagation()} /><em>mm</em></span></label>
        <label className={FIELD}><span>Blur radius</span><span className={NUM}><Input type="number" aria-label="Blur radius" min={0} max={24} step={0.5} value={post.depthOfField?.blur ?? 0}
          onChange={e => { const blur = Number(e.target.value); if (Number.isFinite(blur) && blur >= 0 && blur <= 24) setPost({ depthOfField: { focus: post.depthOfField?.focus ?? render.camera?.distance ?? 160, blur } }); }} onKeyDown={e => e.stopPropagation()} /><em>px</em></span></label>
        <Button variant="ghost" disabled={!available} aria-describedby={!available ? unavailableId : undefined} aria-pressed={pickingFocus} onClick={pickFocus}>{pickingFocus ? 'Cancel focus pick' : 'Pick focus on part'}</Button>
        {pickingFocus && <div role="status" className="muted small">Click a surface to set focus. A background click cancels.</div>}
        {!available && <div role="status" className="muted small">Focus and blur values can still be edited and saved; they do not change this modelling preview.</div>}
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" onClick={onSaveCamera}>Save this view</Button>
          <Button variant="ghost" disabled={!render.camera} onClick={onUseCamera}>Go to saved view</Button>
        </div>
      </div>}
    </aside>
  );
}

const PRESET_KEYS = ['color', 'metallic', 'roughness', 'opacity', 'finish', 'clearcoat', 'film'] as const;
/** G15a: the finishes' names, a new finish's start, and its direction by axis. */
const FINISH_LABEL: Record<FinishKind, string> = { cast: 'Cast', 'sand-cast': 'Sand-cast', machined: 'Machined', turned: 'Turned', brushed: 'Brushed', knurled: 'Knurled', blasted: 'Bead-blasted' };
const FINISH_START: AppearanceFinish = { kind: 'cast', scale: 0.5, strength: 0.6 };
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as const satisfies Record<string, [number, number, number]>;
const axisName = (a: AppearanceFinish['axis']): keyof typeof AXES => {
  if (!a) return 'z';
  const m = [Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2])];
  return m[0] >= m[1] && m[0] >= m[2] ? 'x' : m[1] >= m[2] ? 'y' : 'z';
};

const NO_POST: RenderPost = { grade: 'neutral', contrast: 1, saturation: 1, vignette: 0 };

/** #rgb as #rrggbb (the colour input wants six digits). */
const full = (h: Hex) => h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;

/** The scene's sources: props as a CSS-shaped scene, and authored @shader materials by name. Drafts apply when they compile. */
function SourceTab({ render, onChange }: { render: RenderSettings; onChange(next: RenderSettings): void }) {
  const [scene, setScene] = useState(render.scene);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>(render.materials);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => { setScene(render.scene); setDrafts(render.materials); }, [render.scene, render.materials]);
  const applyScene = () => {
    if (!scene.trim()) { setSceneError(null); onChange({ ...render, scene: '' }); return; }
    const r = compileGpu({ kind: 'scene', source: scene, ...(/\bversion\s*:\s*1\s*;/.test(scene) ? { sourceVersion: 1 as const } : {}) });
    if (!r.ok) { setSceneError(r.diagnostics.map(d => d.message).join('\n')); return; }
    setSceneError(null); onChange({ ...render, scene });
  };
  const applyMaterial = (name: string) => {
    const r = materialShader(drafts[name] ?? '');
    if (!r.ok) { setErrors(e => ({ ...e, [name]: r.diagnostics.map(d => d.message).join('\n') })); return; }
    setErrors(e => { const n = { ...e }; delete n[name]; return n; });
    onChange({ ...render, materials: { ...render.materials, [name]: drafts[name] } });
  };
  const addMaterial = () => {
    let n = 1; while (render.materials[`material${n}`]) n++;
    onChange({ ...render, materials: { ...render.materials, [`material${n}`]: MATERIAL_TEMPLATE } });
  };
  const removeMaterial = (name: string) => {
    const materials = { ...render.materials }; delete materials[name];
    // Bodies that used it go back to no shader.
    const strip = (a: Appearance) => a.shader === name ? { ...a, shader: undefined } : a;
    onChange({ ...render, materials, defaultAppearance: strip(render.defaultAppearance), appearances: Object.fromEntries(Object.entries(render.appearances).map(([k, a]) => [k, strip(a)])) });
  };
  return <div className="render-section [&>[data-slot=button]]:self-start">
    <div className="card-title">PROPS · CSS SCENE</div>
    <Textarea variant="code" className="code" aria-label="Props source" spellCheck={false} rows={7} value={scene} placeholder="@scene props { version: 0; box #plinth; }" onChange={e => setScene(e.target.value)} />
    {sceneError && <StatusBanner tone="danger">{sceneError}</StatusBanner>}
    <label className={FIELD}><span>Unit</span><span className={NUM}><Input type="number" step="any" min={0.001} aria-label="Props scale" value={render.sceneScale}
      onChange={e => { const v = Number(e.target.value); if (v > 0) onChange({ ...render, sceneScale: v }); }} /><em>mm</em></span></label>
    <div className="flex flex-wrap gap-1">
      <Button variant="default" disabled={scene === render.scene} onClick={applyScene}>Apply props</Button>
      {!scene && <Button variant="ghost" onClick={() => setScene(SCENE_TEMPLATE)}>Example</Button>}
    </div>
    <div className="card-title" style={{ marginTop: 10 }}>MATERIALS · @SHADER</div>
    {Object.keys(render.materials).map(name => <div className="light" key={name}>
      <div className="card-title">{name}<Button variant="ghost" size="xs" aria-label={`Remove material ${name}`} onClick={() => removeMaterial(name)}><Icon name="close" small /></Button></div>
      <Textarea variant="code" className="code" aria-label={`Material ${name} source`} spellCheck={false} rows={5} value={drafts[name] ?? ''} onChange={e => setDrafts(d => ({ ...d, [name]: e.target.value }))} />
      {errors[name] && <StatusBanner tone="danger">{errors[name]}</StatusBanner>}
      <Button variant="ghost" disabled={drafts[name] === render.materials[name]} onClick={() => applyMaterial(name)}>Apply {name}</Button>
    </div>)}
    <Button variant="ghost" onClick={addMaterial}>Add material</Button>
  </div>;
}

/** Capture a PNG blob from an active PathTraceSession and immediately zero out its temporary canvas. */
async function captureTracePng(
  session: RenderPathTraceSession,
  denoise: boolean,
): Promise<{ blob: Blob; width: number; height: number; samples: number }> {
  const frame = await session.capture(denoise);
  const canvas = new OffscreenCanvas(frame.width, frame.height);
  try {
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return { blob, width: frame.width, height: frame.height, samples: frame.samples };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** An image file as a data URL for a texture, at most `most` (1024) pixels across (PNG keeps transparency; others JPEG). */
async function textureImage(file: File, most: number): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const k = Math.min(1, most / Math.max(bitmap.width, bitmap.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bitmap.width * k));
    c.height = Math.max(1, Math.round(bitmap.height * k));
    c.getContext('2d')!.drawImage(bitmap, 0, 0, c.width, c.height);
    return c.toDataURL(file.type === 'image/png' || file.type === 'image/gif' ? 'image/png' : 'image/jpeg', 0.9);
  } finally { bitmap.close(); }
}
