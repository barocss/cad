// Browser-safe 3D printing slicer handoff configuration & URI formatting (SolidCraft Print Face / Send to Slicer).

export type SlicerId = 'bambu-studio' | 'orca-slicer' | 'prusa-slicer' | 'cura';
export type SlicerHandoffFormat = '3mf' | 'stl';

export interface SlicerPreset {
  readonly id: SlicerId;
  readonly label: string;
  readonly scheme: string;
  readonly recommendedFormat: SlicerHandoffFormat;
  readonly note: string;
}

export const SLICER_PRESETS: readonly SlicerPreset[] = [
  {
    id: 'bambu-studio',
    label: 'Bambu Studio',
    scheme: 'bambustudio://open',
    recommendedFormat: '3mf',
    note: 'Supports multi-material component 3MF, filament colours, and thumbnail',
  },
  {
    id: 'orca-slicer',
    label: 'OrcaSlicer',
    scheme: 'orcaslicer://open',
    recommendedFormat: '3mf',
    note: 'Supports multi-material component 3MF and Z=0 print-bed orientation',
  },
  {
    id: 'prusa-slicer',
    label: 'PrusaSlicer',
    scheme: 'prusaslicer://open',
    recommendedFormat: '3mf',
    note: 'Supports 3MF component parts, materials, and print-bed orientation',
  },
  {
    id: 'cura',
    label: 'UltiMaker Cura',
    scheme: 'cura://open',
    recommendedFormat: 'stl',
    note: 'Supports Z=0 oriented STL mesh or 3MF component import',
  },
] as const;

export interface SlicerHandoffConfig {
  readonly slicer: SlicerId;
  readonly format: SlicerHandoffFormat;
  readonly autoLaunchUri: boolean;
  readonly customScheme?: string;
}

export interface SlicerHandoffRecord {
  readonly slicer: SlicerId;
  readonly slicerLabel: string;
  readonly format: SlicerHandoffFormat;
  readonly fileName: string;
  readonly uri: string;
  readonly orientedToBed: boolean;
  readonly objectCount: number;
  readonly launchedUri: boolean;
  readonly timestamp: number;
}

export const SLICER_HANDOFF_STORAGE_KEY = 'studio.slicerHandoff';

export const DEFAULT_SLICER_HANDOFF_CONFIG: SlicerHandoffConfig = {
  slicer: 'bambu-studio',
  format: '3mf',
  autoLaunchUri: false,
};

export function slicerPresetOf(id: string): SlicerPreset {
  return SLICER_PRESETS.find(p => p.id === id) ?? SLICER_PRESETS[0];
}

export function loadSlicerHandoffConfig(): SlicerHandoffConfig {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SLICER_HANDOFF_STORAGE_KEY) : null;
    if (!raw) return DEFAULT_SLICER_HANDOFF_CONFIG;
    const parsed = JSON.parse(raw) as Partial<SlicerHandoffConfig>;
    const preset = slicerPresetOf(typeof parsed.slicer === 'string' ? parsed.slicer : '');
    const format: SlicerHandoffFormat = parsed.format === 'stl' || parsed.format === '3mf' ? parsed.format : preset.recommendedFormat;
    const autoLaunchUri = parsed.autoLaunchUri === true;
    const customScheme = typeof parsed.customScheme === 'string' && parsed.customScheme.trim().length > 0
      ? parsed.customScheme.trim()
      : undefined;
    return { slicer: preset.id, format, autoLaunchUri, ...(customScheme ? { customScheme } : {}) };
  } catch {
    return DEFAULT_SLICER_HANDOFF_CONFIG;
  }
}

export function saveSlicerHandoffConfig(config: SlicerHandoffConfig): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SLICER_HANDOFF_STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* private mode / quota */
  }
}

const VALID_CUSTOM_PROTOCOL = /^[a-z][a-z0-9+.-]*:\/\//i;
const BLOCKED_SCHEMES = /^(?:javascript|data|vbscript|file):/i;

/** Build a safe custom-protocol handoff URI such as `bambustudio://open?file=bracket.3mf`. */
export function buildSlicerHandoffUri(config: Pick<SlicerHandoffConfig, 'slicer' | 'customScheme'>, fileName: string): string {
  const preset = slicerPresetOf(config.slicer);
  const rawBase = (config.customScheme?.trim() || preset.scheme);
  const base = VALID_CUSTOM_PROTOCOL.test(rawBase) && !BLOCKED_SCHEMES.test(rawBase)
    ? rawBase
    : preset.scheme;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}file=${encodeURIComponent(fileName)}`;
}

/**
 * Trigger an external slicer URI without navigating away or throwing on missing desktop handlers.
 * Only invoke when the user explicitly requests URI launch (`autoLaunchUri`), so passive downloads never trigger browser console protocol warnings.
 */
export function triggerSlicerProtocolUri(
  uri: string,
  launcher?: (uri: string) => void,
): boolean {
  if (!VALID_CUSTOM_PROTOCOL.test(uri) || BLOCKED_SCHEMES.test(uri)) return false;
  if (launcher) {
    launcher(uri);
    return true;
  }
  if (typeof document === 'undefined' || !document.body) return false;
  try {
    const a = document.createElement('a');
    a.href = uri;
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch {
    return false;
  }
}
