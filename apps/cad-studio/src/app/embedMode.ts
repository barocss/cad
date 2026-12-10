import { appendQuickFitParamOverrides, isNamedQuickFitPreset, type QuickFitPresetId } from './quickFitMode';

export const EMBED_CHANNEL = 'barocss-embed-v1' as const;

export type EmbedChrome = 'none' | 'minimal';
export type EmbedDemoId = 'spatial-pin' | 'variants' | 'health';
export type EmbedTheme = 'dark' | 'light';

export interface ParsedEmbedUrl {
  readonly embed: boolean;
  readonly chrome: EmbedChrome;
  readonly demo: EmbedDemoId | null;
  readonly theme: EmbedTheme;
  readonly renderer: 'auto' | 'webgl2';
}

export type EmbedHostToChild =
  | { channel: typeof EMBED_CHANNEL; type: 'setParam'; name: string; value: number }
  | { channel: typeof EMBED_CHANNEL; type: 'setPreset'; preset: Exclude<QuickFitPresetId, 'current'> }
  | { channel: typeof EMBED_CHANNEL; type: 'runDemoStep'; stepId: string }
  | { channel: typeof EMBED_CHANNEL; type: 'setTheme'; theme: EmbedTheme }
  | { channel: typeof EMBED_CHANNEL; type: 'fitCamera' };

export type EmbedChildToHost =
  | { channel: typeof EMBED_CHANNEL; type: 'ready'; renderer: 'webgpu' | 'webgl2'; preset: string }
  | {
      channel: typeof EMBED_CHANNEL;
      type: 'metrics';
      volumeMm3: number | null;
      massG: number | null;
      boundsMm: [number, number, number] | null;
      health: 'healthy' | 'warning' | 'error';
      parameters: Record<string, number>;
    }
  | { channel: typeof EMBED_CHANNEL; type: 'error'; code: string; message: string };

const VALID_DEMOS = new Set<string>(['spatial-pin', 'variants', 'health']);
const VALID_PRESETS = new Set<string>(['enclosure', 'nema17', 'adapter']);
const FIT_CAMERA_HOST_MESSAGE: EmbedHostToChild = { channel: EMBED_CHANNEL, type: 'fitCamera' };

/** Parses `?embed=1` query options for iframe embedding inside documentation or partner pages. */
export function parseEmbedUrl(search: string): ParsedEmbedUrl {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const rawEmbed = params.get('embed')?.trim().toLowerCase();
  const embed = rawEmbed === '1' || rawEmbed === 'true';
  const rawChrome = params.get('chrome')?.trim().toLowerCase();
  const chrome: EmbedChrome = rawChrome === 'minimal' ? 'minimal' : 'none';
  const rawDemo = params.get('demo')?.trim().toLowerCase() ?? '';
  const demo = VALID_DEMOS.has(rawDemo) ? (rawDemo as EmbedDemoId) : null;
  const rawTheme = params.get('theme')?.trim().toLowerCase();
  const theme: EmbedTheme = rawTheme === 'light' ? 'light' : 'dark';
  const rawRenderer = params.get('renderer')?.trim().toLowerCase();
  const renderer = rawRenderer === 'webgl2' ? 'webgl2' : 'auto';
  return { embed, chrome, demo, theme, renderer };
}

/** Validates postMessage origins against same-origin, localhost, and official static host domains. */
export function isAllowedEmbedOrigin(origin: string, currentOrigin?: string): boolean {
  if (!origin || origin === 'null') return false;
  if (currentOrigin && origin === currentOrigin) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') return true;
    if (url.protocol !== 'https:') return false;
    return host === 'barocss.dev'
      || host.endsWith('.barocss.dev')
      || host === 'barocss.com'
      || host.endsWith('.barocss.com')
      || host.endsWith('.pages.dev')
      || host.endsWith('.vercel.app');
  } catch {
    return false;
  }
}

/** Runtime-validates incoming postMessage payloads from an embed host. */
export function parseHostMessage(data: unknown): EmbedHostToChild | null {
  if (!data || typeof data !== 'object') return null;
  const msg = data as Record<string, unknown>;
  if (msg.channel !== EMBED_CHANNEL || typeof msg.type !== 'string') return null;
  if (msg.type === 'setParam') {
    if (typeof msg.name !== 'string' || !msg.name.trim()) return null;
    if (typeof msg.value !== 'number' || !Number.isFinite(msg.value)) return null;
    return { channel: EMBED_CHANNEL, type: 'setParam', name: msg.name.trim(), value: msg.value };
  }
  if (msg.type === 'setPreset') {
    if (typeof msg.preset !== 'string' || !VALID_PRESETS.has(msg.preset)) return null;
    return { channel: EMBED_CHANNEL, type: 'setPreset', preset: msg.preset as Exclude<QuickFitPresetId, 'current'> };
  }
  if (msg.type === 'runDemoStep') {
    if (typeof msg.stepId !== 'string' || !msg.stepId.trim()) return null;
    return { channel: EMBED_CHANNEL, type: 'runDemoStep', stepId: msg.stepId.trim() };
  }
  if (msg.type === 'setTheme') {
    if (msg.theme !== 'dark' && msg.theme !== 'light') return null;
    return { channel: EMBED_CHANNEL, type: 'setTheme', theme: msg.theme };
  }
  if (msg.type === 'fitCamera') {
    return FIT_CAMERA_HOST_MESSAGE;
  }
  return null;
}

/** Builds a clean non-embed Studio URL for the "Open in Studio" handoff button. */
export function buildFullStudioUrl(currentHref: string, preset: QuickFitPresetId | null, parameters: Readonly<Record<string, number>>): string {
  const [originPath] = currentHref.split(/[?#]/);
  const params = new URLSearchParams();
  params.set('mode', 'quickfit');
  if (isNamedQuickFitPreset(preset)) {
    params.set('preset', preset);
    appendQuickFitParamOverrides(params, parameters);
  }
  return `${originPath}?${params.toString()}`;
}
