import type { StudioNotice } from '../app/studioNotice';

/** Formats a byte count into a concise human-readable file size (`420 B`, `18.4 KB`, `2.35 MB`). */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
  const mb = kb / 1024;
  return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(2))} MB`;
}

export function formatSolidCount(count: number): string {
  const n = Math.max(0, Math.round(count));
  return `${n} solid${n === 1 ? '' : 's'}`;
}

export function formatStepExportToast(params: {
  fileName: string;
  bytes: number;
  solidCount: number;
  draftWarning?: string | null;
}): StudioNotice {
  const size = formatByteSize(params.bytes);
  const solids = formatSolidCount(params.solidCount);
  if (params.draftWarning) {
    return {
      title: 'STEP written as a draft',
      hint: `${params.fileName} · ${size} · ${solids}. ${params.draftWarning}`,
      detail: '',
    };
  }
  return {
    title: `STEP written: ${params.fileName}`,
    hint: `${size} · ${solids} · Exact B-Rep geometry (STEP).`,
    detail: '',
  };
}

export function formatBcadSaveToast(params: {
  fileName: string;
  bytes: number;
  solidCount: number;
}): StudioNotice {
  const displayName = params.fileName.endsWith('.bcad') ? params.fileName : `${params.fileName}.bcad`;
  return {
    title: `Saved ${displayName}`,
    hint: `${formatByteSize(params.bytes)} · ${formatSolidCount(params.solidCount)} · BaroCSS CAD (.bcad).`,
    detail: '',
  };
}
