import { canvasMimeFromFile, putBlob, type CanvasMimeType } from '@barocss/cad-model/doc';

export interface DecodedCanvasRaster {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly source: ImageBitmap | HTMLCanvasElement;
  readonly pixels: Uint8ClampedArray;
}

const rasterCache = new Map<string, Promise<DecodedCanvasRaster>>();

function makeOffscreenCanvas(width: number, height: number): HTMLCanvasElement {
  const el = document.createElement('canvas');
  el.width = Math.max(1, Math.round(width));
  el.height = Math.max(1, Math.round(height));
  return el;
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode reference canvas image.'));
    img.src = url;
  });
}

function readSvgViewBoxAspect(svgBytes: Uint8Array): { width: number; height: number } {
  try {
    const text = new TextDecoder().decode(svgBytes.subarray(0, 4096));
    const viewBox = text.match(/viewBox\s*=\s*["']\s*[-+]?[\d.]+\s+[-+]?[\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
    const wAttr = text.match(/\bwidth\s*=\s*["']\s*([\d.]+)\s*(px)?\s*["']/i);
    const hAttr = text.match(/\bheight\s*=\s*["']\s*([\d.]+)\s*(px)?\s*["']/i);
    const w = wAttr ? Number(wAttr[1]) : viewBox ? Number(viewBox[1]) : 512;
    const h = hAttr ? Number(hAttr[1]) : viewBox ? Number(viewBox[2]) : 512;
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) return { width: w, height: h };
  } catch { /* fall back to default dimensions */ }
  return { width: 512, height: 512 };
}

async function decodeBytesToRaster(key: string, bytes: Uint8Array, mimeType: CanvasMimeType): Promise<DecodedCanvasRaster> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImageElement(url);
    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (mimeType === 'image/svg+xml') {
      const vb = readSvgViewBoxAspect(bytes);
      const rawW = width > 0 ? width : vb.width;
      const rawH = height > 0 ? height : vb.height;
      // Rasterize SVGs at a crisp working resolution (min max-side 512 px, max 2048 px) for sharp textures and contours.
      const maxRaw = Math.max(1, rawW, rawH);
      const scale = maxRaw < 512 ? 512 / maxRaw : maxRaw > 2048 ? 2048 / maxRaw : 1;
      width = Math.max(1, Math.round(rawW * scale));
      height = Math.max(1, Math.round(rawH * scale));
    } else {
      width = Math.max(1, Math.round(width));
      height = Math.max(1, Math.round(height));
    }

    const canvas = makeOffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas context unavailable for reference canvas decoding.');
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const source = typeof createImageBitmap === 'function' ? await createImageBitmap(canvas) : canvas;
    return { key, width, height, source, pixels: imageData.data };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Decode and cache RGBA pixel data + GPU-ready ImageBitmap/Canvas for a stored reference canvas blob. */
export function loadCanvasRaster(blobHash: string, bytes: Uint8Array, mimeType: CanvasMimeType): Promise<DecodedCanvasRaster> {
  const key = `${blobHash}:${mimeType}`;
  const cached = rasterCache.get(key);
  if (cached) return cached;
  const pending = decodeBytesToRaster(key, bytes, mimeType).catch(error => {
    rasterCache.delete(key);
    throw error;
  });
  rasterCache.set(key, pending);
  return pending;
}

export interface ImportedCanvasFile {
  readonly name: string;
  readonly blob: string;
  readonly mimeType: CanvasMimeType;
  readonly widthPx: number;
  readonly heightPx: number;
}

/** Read a dropped/picked PNG, JPEG, or SVG File into the blob store and measure its intrinsic pixel dimensions. */
export async function importReferenceCanvasFile(file: File): Promise<ImportedCanvasFile> {
  const mimeType = canvasMimeFromFile(file.name, file.type);
  if (!mimeType) {
    throw new Error(`Unsupported file "${file.name}". Drop a PNG, JPEG, or SVG image.`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = await putBlob(bytes);
  const raster = await loadCanvasRaster(hash, bytes, mimeType);
  return {
    name: file.name || 'Reference Canvas',
    blob: hash,
    mimeType,
    widthPx: raster.width,
    heightPx: raster.height,
  };
}
