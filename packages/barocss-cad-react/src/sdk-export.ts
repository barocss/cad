/**
 * `useCadExport` — SSR-safe React hook and pure artifact builders for exporting
 * STEP, STL (binary & ASCII), 2D HLR SVG, vector engineering PDF, and layered DXF
 * directly from a `@barocss/cad` snapshot, B-rep, or projection item list (#3362).
 */
import * as React from 'react';
import { toError } from './internal-helpers.js';
import { tessellateBrep, type Brep } from '@barocss/cad/brep';
import {
  encodeBinaryStl,
  encodeNamedFaceAsciiStl,
  exportStep,
  sanitizeExportFileStem,
  type StepExportOptions,
} from '@barocss/cad/io';
import type { CadPartSnapshot } from '@barocss/cad';
import {
  applyBreakViewToDocument,
  type BreakViewOptions,
} from '@barocss/cad-projection/break-view';
import {
  projectGeometryFourViewsWireframe,
  projectGeometryWireframe,
  type GeometryProjectionDocument,
  type ProjectionItem,
  type ViewId,
} from '@barocss/cad-projection';
import {
  renderSvgWireframe,
  type RenderOptions,
} from '@barocss/cad-projection/render';
import {
  renderPdfBytesWireframe,
  type DrawingBomRow,
  type DrawingDimension,
  type DrawingProjectionAngle,
  type DrawingTitleBlock,
  type PdfRenderOptions,
  type SheetOrientation,
  type SheetSize,
} from '@barocss/cad-projection/pdf';
import {
  exportDrawingDxf,
  type DxfDrawingExportOptions,
  type DxfDrawingMode,
} from '@barocss/cad-projection/dxf';

export type CadExportFormat = 'step' | 'stl' | 'stl-ascii' | 'svg' | 'pdf' | 'dxf';

export const CAD_EXPORT_FORMATS: readonly CadExportFormat[] = /*#__PURE__*/ Object.freeze([
  'step',
  'stl',
  'stl-ascii',
  'svg',
  'pdf',
  'dxf',
]);

export interface CadExportInput {
  readonly snapshot?: CadPartSnapshot | null;
  readonly brep?: Brep | null;
  readonly breps?: readonly Brep[];
  readonly items?: readonly ProjectionItem[];
}

export interface CadExportOptions {
  /** Base filename stem (sanitized via `sanitizeExportFileStem`). Default: `'cad-part'`. */
  readonly filename?: string;
  /** Projection view for single-view SVG/PDF/DXF. Default: `'iso'`. */
  readonly view?: ViewId;
  /** Project 4-view orthographic + iso layout for SVG/PDF/DXF. Default: `false` for SVG, `true` for PDF/DXF. */
  readonly fourViews?: boolean;
  /** Include dashed hidden edges in 2D exports. Default: `true`. */
  readonly hiddenLines?: boolean;
  /** SVG render options override. */
  readonly svgOptions?: RenderOptions;
  /** Sheet size for PDF/DXF sheet exports. Default: `'A3'`. */
  readonly sheet?: SheetSize;
  /** Sheet orientation for PDF/DXF sheet exports. Default: `'landscape'`. */
  readonly orientation?: SheetOrientation;
  /** Projection angle (`'first-angle'` ISO or `'third-angle'` ANSI). Default: `'third-angle'`. */
  readonly projectionAngle?: DrawingProjectionAngle;
  /** Explicit sheet scale or `'auto'`. */
  readonly scale?: number | 'auto';
  /** Engineering title block metadata for PDF/DXF exports. */
  readonly titleBlock?: DrawingTitleBlock;
  /** Optional 2D dimensions for SVG/PDF/DXF exports. */
  readonly dimensions?: readonly DrawingDimension[];
  /** Default dimension text height in mm (clamped `[1, 50]`, default `3.5`) across SVG/PDF/DXF. */
  readonly dimensionTextHeightMm?: number;
  /** Optional BOM table rows for PDF/DXF exports. */
  readonly bom?: readonly DrawingBomRow[];
  /** DXF mode: `'sheet'` (default) or `'model'` (1:1 CAM). */
  readonly dxfMode?: DxfDrawingMode;
  /** Additional PDF render options. */
  readonly pdfOptions?: PdfRenderOptions;
  /** Additional DXF export options. */
  readonly dxfOptions?: DxfDrawingExportOptions;
  /** Optional ISO/ASME break view applied to 2D SVG, PDF, and DXF exports. */
  readonly breakView?: BreakViewOptions & { readonly viewId?: string };
  /** STEP export options. */
  readonly stepOptions?: StepExportOptions;
  /** STL tessellation segments per quarter turn. Default: `16`. */
  readonly segmentsPerQuarter?: number;
}

export interface CadExportArtifact {
  readonly format: CadExportFormat;
  readonly filename: string;
  readonly mimeType: string;
  readonly data: string | Uint8Array;
  readonly byteLength: number;
  readonly generatedAt: number;
}

export interface UseCadExportOptions extends CadExportOptions {
  readonly onExport?: (artifact: CadExportArtifact) => void;
  readonly onError?: (error: Error) => void;
}

export interface UseCadExportResult {
  readonly busy: boolean;
  readonly lastArtifact: CadExportArtifact | null;
  readonly error: Error | null;
  readonly exportArtifact: (format: CadExportFormat, override?: CadExportOptions) => CadExportArtifact;
  readonly download: (format: CadExportFormat, override?: CadExportOptions) => CadExportArtifact;
  readonly exportStep: (override?: CadExportOptions) => CadExportArtifact;
  readonly exportStl: (override?: CadExportOptions) => CadExportArtifact;
  readonly exportSvg: (override?: CadExportOptions) => CadExportArtifact;
  readonly exportPdf: (override?: CadExportOptions) => CadExportArtifact;
  readonly exportDxf: (override?: CadExportOptions) => CadExportArtifact;
  readonly clearError: () => void;
}

const FORMAT_META: Readonly<Record<CadExportFormat, { readonly ext: string; readonly mimeType: string }>> = /*#__PURE__*/ Object.freeze({
  step: /*#__PURE__*/ Object.freeze({ ext: 'step', mimeType: 'application/step' }),
  stl: /*#__PURE__*/ Object.freeze({ ext: 'stl', mimeType: 'model/stl' }),
  'stl-ascii': /*#__PURE__*/ Object.freeze({ ext: 'stl', mimeType: 'model/stl' }),
  svg: /*#__PURE__*/ Object.freeze({ ext: 'svg', mimeType: 'image/svg+xml;charset=utf-8' }),
  pdf: /*#__PURE__*/ Object.freeze({ ext: 'pdf', mimeType: 'application/pdf' }),
  dxf: /*#__PURE__*/ Object.freeze({ ext: 'dxf', mimeType: 'application/dxf' }),
});

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength;
  }
  return value.length;
}

function collectBreps(input: CadExportInput): Brep[] {
  const out: Brep[] = [];
  if (input.snapshot) {
    for (const output of input.snapshot.outputs) out.push(output.brep);
  }
  if (input.brep) out.push(input.brep);
  if (input.breps) {
    for (const brep of input.breps) out.push(brep);
  }
  if (out.length === 0 && input.items) {
    for (const item of input.items) {
      if (item.kind === 'brep') out.push(item.brep);
    }
  }
  return out;
}

function collectProjectionItems(input: CadExportInput): ProjectionItem[] {
  if (input.items && input.items.length > 0) return [...input.items];
  const items: ProjectionItem[] = [];
  if (input.snapshot) {
    for (const output of input.snapshot.outputs) {
      items.push({ kind: 'brep', id: output.id, brep: output.brep });
    }
  }
  if (input.brep) {
    items.push({ kind: 'brep', id: input.brep.bodies[0]?.id ?? 'body', brep: input.brep });
  }
  if (input.breps) {
    input.breps.forEach((brep, idx) => {
      items.push({ kind: 'brep', id: brep.bodies[0]?.id ?? `body_${idx}`, brep });
    });
  }
  return items;
}

interface StlExportEntry {
  readonly id: string;
  readonly brep: Brep;
}

function collectStlEntries(input: CadExportInput): StlExportEntry[] {
  const out: StlExportEntry[] = [];
  if (input.snapshot) {
    for (const output of input.snapshot.outputs) {
      out.push({ id: output.id, brep: output.brep });
    }
  }
  if (input.brep) {
    out.push({ id: input.brep.bodies[0]?.id ?? 'body', brep: input.brep });
  }
  if (input.breps) {
    input.breps.forEach((brep, idx) => {
      out.push({ id: brep.bodies[0]?.id ?? `body_${idx}`, brep });
    });
  }
  if (out.length === 0 && input.items) {
    input.items.forEach((item, idx) => {
      if (item.kind === 'brep') {
        out.push({ id: item.id ?? item.brep.bodies[0]?.id ?? `body_${idx}`, brep: item.brep });
      }
    });
  }
  return out;
}

function buildProjectionDoc(
  input: CadExportInput,
  fourViews: boolean,
  view: ViewId,
  breakView?: BreakViewOptions & { readonly viewId?: string },
): GeometryProjectionDocument {
  const items = collectProjectionItems(input);
  if (items.length === 0) {
    throw new Error('Cannot export 2D drawing: no geometry (snapshot, brep, breps, or items) provided.');
  }
  const base = fourViews
    ? projectGeometryFourViewsWireframe(items)
    : projectGeometryWireframe(items, { view });
  if (!breakView || base.views.length === 0) return base;
  const targetId = breakView.viewId
    ?? (base.views.find(v => v.id === 'front')?.id ?? base.views[0].id);
  const broken = applyBreakViewToDocument(base, targetId, breakView);
  return { ...base, views: broken.views };
}

function mergeSheetOptions(options: CadExportOptions): {
  readonly sheet?: SheetSize;
  readonly orientation?: SheetOrientation;
  readonly projectionAngle?: DrawingProjectionAngle;
  readonly scale?: number | 'auto';
  readonly titleBlock?: DrawingTitleBlock;
  readonly dimensions?: readonly DrawingDimension[];
  readonly dimensionTextHeightMm?: number;
  readonly bom?: readonly DrawingBomRow[];
  readonly hiddenLines: boolean;
} {
  return {
    ...(options.sheet !== undefined ? { sheet: options.sheet } : {}),
    ...(options.orientation !== undefined ? { orientation: options.orientation } : {}),
    ...(options.projectionAngle !== undefined ? { projectionAngle: options.projectionAngle } : {}),
    ...(options.scale !== undefined ? { scale: options.scale } : {}),
    ...(options.titleBlock !== undefined ? { titleBlock: options.titleBlock } : {}),
    ...(options.dimensions !== undefined ? { dimensions: options.dimensions } : {}),
    ...(options.dimensionTextHeightMm !== undefined ? { dimensionTextHeightMm: options.dimensionTextHeightMm } : {}),
    ...(options.bom !== undefined ? { bom: options.bom } : {}),
    hiddenLines: options.hiddenLines ?? true,
  };
}

/**
 * Pure, SSR-safe CAD export artifact builder supporting STEP, STL (binary/ASCII),
 * 2D HLR SVG, vector engineering PDF, and layered CAD DXF.
 */
export function buildCadExportArtifact(
  input: CadExportInput,
  format: CadExportFormat,
  options: CadExportOptions = {},
): CadExportArtifact {
  if (!Object.prototype.hasOwnProperty.call(FORMAT_META, format)) {
    throw new Error(`Unsupported CAD export format: "${String(format)}".`);
  }
  const meta = FORMAT_META[format];
  const rawStem = options.filename ?? options.titleBlock?.title ?? input.snapshot?.outputs[0]?.id ?? 'cad-part';
  const stem = sanitizeExportFileStem(rawStem);
  const filename = `${stem}.${meta.ext}`;
  const generatedAt = Date.now();

  if (format === 'step') {
    const breps = collectBreps(input);
    if (breps.length === 0) {
      throw new Error('Cannot export STEP: no B-rep geometry available.');
    }
    const data = exportStep(breps.length === 1 ? breps[0] : breps, {
      name: stem,
      ...options.stepOptions,
    });
    return {
      format,
      filename,
      mimeType: meta.mimeType,
      data,
      byteLength: utf8ByteLength(data),
      generatedAt,
    };
  }

  if (format === 'stl' || format === 'stl-ascii') {
    const entries = collectStlEntries(input);
    if (entries.length === 0) {
      throw new Error('Cannot export STL: no B-rep geometry available.');
    }
    if (
      options.segmentsPerQuarter !== undefined
      && (!Number.isFinite(options.segmentsPerQuarter) || options.segmentsPerQuarter < 1)
    ) {
      throw new Error(`Invalid segmentsPerQuarter: ${String(options.segmentsPerQuarter)}. Expected a finite number >= 1.`);
    }
    const tessOptions = options.segmentsPerQuarter !== undefined
      ? { segmentsPerQuarter: options.segmentsPerQuarter }
      : undefined;
    const meshes = entries.map(entry => ({
      entry,
      mesh: tessellateBrep(entry.brep, tessOptions),
    }));

    let positions: Float64Array | Float32Array;
    let indices: Uint32Array;
    const asciiGroups: { name: string; indices: Uint32Array }[] = [];

    if (meshes.length === 1) {
      const { entry, mesh } = meshes[0];
      positions = mesh.positions;
      indices = mesh.indices;
      if (format === 'stl-ascii') {
        const faceNames = new Map(entry.brep.faces.map(f => [f.id, f.name ?? f.id]));
        for (const mf of mesh.faces) {
          asciiGroups.push({
            name: faceNames.get(mf.faceId) ?? mf.faceId,
            indices: mesh.indices.subarray(mf.indexOffset, mf.indexOffset + mf.indexCount),
          });
        }
      }
    } else {
      let totalPosFloats = 0;
      let totalIndices = 0;
      for (const { mesh } of meshes) {
        totalPosFloats += mesh.positions.length;
        totalIndices += mesh.indices.length;
      }
      const mergedPositions = new Float64Array(totalPosFloats);
      const mergedIndices = new Uint32Array(totalIndices);
      let posCursor = 0;
      let idxCursor = 0;

      for (const { entry, mesh } of meshes) {
        const vertexOffset = posCursor / 3;
        mergedPositions.set(mesh.positions, posCursor);
        const bodyIdxStart = idxCursor;
        for (let i = 0; i < mesh.indices.length; i++) {
          mergedIndices[idxCursor++] = mesh.indices[i] + vertexOffset;
        }
        if (format === 'stl-ascii') {
          const faceNames = new Map(entry.brep.faces.map(f => [f.id, f.name ?? f.id]));
          for (const mf of mesh.faces) {
            const rawFaceName = faceNames.get(mf.faceId) ?? mf.faceId;
            asciiGroups.push({
              name: `${entry.id}_${rawFaceName}`,
              indices: mergedIndices.subarray(bodyIdxStart + mf.indexOffset, bodyIdxStart + mf.indexOffset + mf.indexCount),
            });
          }
        }
        posCursor += mesh.positions.length;
      }
      positions = mergedPositions;
      indices = mergedIndices;
    }

    const bytes = format === 'stl-ascii'
      ? encodeNamedFaceAsciiStl(positions, asciiGroups)
      : encodeBinaryStl(positions, indices, stem);
    return {
      format,
      filename,
      mimeType: meta.mimeType,
      data: bytes,
      byteLength: bytes.byteLength,
      generatedAt,
    };
  }

  const view: ViewId = options.view ?? 'iso';

  if (format === 'svg') {
    const doc = buildProjectionDoc(input, options.fourViews ?? false, view, options.breakView);
    const svg = renderSvgWireframe(doc, {
      hiddenLines: options.hiddenLines ?? true,
      ...(options.dimensions !== undefined ? { dimensions: options.dimensions } : {}),
      ...(options.dimensionTextHeightMm !== undefined ? { dimensionTextHeightMm: options.dimensionTextHeightMm } : {}),
      ...options.svgOptions,
    });
    return {
      format,
      filename,
      mimeType: meta.mimeType,
      data: svg,
      byteLength: utf8ByteLength(svg),
      generatedAt,
    };
  }

  if (format === 'pdf') {
    const doc = buildProjectionDoc(input, options.fourViews ?? true, view, options.breakView);
    const bytes = renderPdfBytesWireframe(doc, {
      ...mergeSheetOptions(options),
      ...options.pdfOptions,
    });
    return {
      format,
      filename,
      mimeType: meta.mimeType,
      data: bytes,
      byteLength: bytes.byteLength,
      generatedAt,
    };
  }

  const doc = buildProjectionDoc(input, options.fourViews ?? (options.dxfMode !== 'model'), view, options.breakView);
  const dxfResult = exportDrawingDxf(doc, {
    ...mergeSheetOptions(options),
    ...(options.dxfMode !== undefined ? { mode: options.dxfMode } : {}),
    ...options.dxfOptions,
  });
  return {
    format: 'dxf',
    filename,
    mimeType: meta.mimeType,
    data: dxfResult.text,
    byteLength: dxfResult.bytes.byteLength,
    generatedAt,
  };
}

const REVOKE_OBJECT_URL_DELAY_MS = 1000;

/**
 * Triggers a client-side file download for a `CadExportArtifact`.
 * Safe to invoke in SSR / Node.js environments (returns `false` without throwing).
 */
export function triggerCadExportDownload(artifact: CadExportArtifact): boolean {
  if (
    typeof document === 'undefined'
    || typeof Blob === 'undefined'
    || typeof URL === 'undefined'
    || typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }
  const part: BlobPart = typeof artifact.data === 'string'
    ? artifact.data
    : new Uint8Array(artifact.data);
  const blob = new Blob([part], { type: artifact.mimeType });
  const href = URL.createObjectURL(blob);
  let anchor: HTMLAnchorElement | null = null;
  let downloadTriggered = false;
  try {
    anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = artifact.filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body?.appendChild(anchor);
    anchor.click();
    downloadTriggered = true;
    return true;
  } finally {
    anchor?.remove();
    if (typeof URL.revokeObjectURL === 'function') {
      if (downloadTriggered && typeof setTimeout === 'function') {
        // Defer object URL revocation asynchronously so browsers begin reading the Blob before invalidation (#3796).
        const timer: unknown = setTimeout(() => {
          URL.revokeObjectURL(href);
        }, REVOKE_OBJECT_URL_DELAY_MS);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof (timer as { unref?: unknown }).unref === 'function') {
          (timer as { unref(): void }).unref();
        }
      } else {
        URL.revokeObjectURL(href);
      }
    }
  }
}

/**
 * Headless React hook for generating and downloading CAD exchange & 2D drawing artifacts
 * (`STEP`, `STL`, `SVG`, `PDF`, `DXF`) directly from a `CadPartSnapshot` or B-rep.
 */
export function useCadExport(
  input: CadExportInput,
  options: UseCadExportOptions = {},
): UseCadExportResult {
  const [busy, setBusy] = React.useState(false);
  const [lastArtifact, setLastArtifact] = React.useState<CadExportArtifact | null>(null);
  const [error, setError] = React.useState<Error | null>(null);

  const inputRef = React.useRef(input);
  inputRef.current = input;
  const optionsRef = React.useRef(options);
  optionsRef.current = options;

  const exportArtifact = React.useCallback(
    (format: CadExportFormat, override?: CadExportOptions): CadExportArtifact => {
      setBusy(true);
      try {
        const merged: CadExportOptions = { ...optionsRef.current, ...override };
        const artifact = buildCadExportArtifact(inputRef.current, format, merged);
        setLastArtifact(artifact);
        setError(null);
        optionsRef.current.onExport?.(artifact);
        return artifact;
      } catch (cause) {
        const err = toError(cause);
        setError(err);
        optionsRef.current.onError?.(err);
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const download = React.useCallback(
    (format: CadExportFormat, override?: CadExportOptions): CadExportArtifact => {
      const artifact = exportArtifact(format, override);
      try {
        triggerCadExportDownload(artifact);
      } catch (cause) {
        const err = toError(cause);
        setError(err);
        optionsRef.current.onError?.(err);
        throw err;
      }
      return artifact;
    },
    [exportArtifact],
  );

  const exportStepFn = React.useCallback(
    (override?: CadExportOptions): CadExportArtifact => exportArtifact('step', override),
    [exportArtifact],
  );
  const exportStlFn = React.useCallback(
    (override?: CadExportOptions): CadExportArtifact => exportArtifact('stl', override),
    [exportArtifact],
  );
  const exportSvgFn = React.useCallback(
    (override?: CadExportOptions): CadExportArtifact => exportArtifact('svg', override),
    [exportArtifact],
  );
  const exportPdfFn = React.useCallback(
    (override?: CadExportOptions): CadExportArtifact => exportArtifact('pdf', override),
    [exportArtifact],
  );
  const exportDxfFn = React.useCallback(
    (override?: CadExportOptions): CadExportArtifact => exportArtifact('dxf', override),
    [exportArtifact],
  );
  const clearError = React.useCallback((): void => {
    setError(null);
  }, []);

  return {
    busy,
    lastArtifact,
    error,
    exportArtifact,
    download,
    exportStep: exportStepFn,
    exportStl: exportStlFn,
    exportSvg: exportSvgFn,
    exportPdf: exportPdfFn,
    exportDxf: exportDxfFn,
    clearError,
  };
}
