/**
 * CPU rendering strategies (`flat` | `shaded` | `studio`) for `barocad:gpu-verify`.
 * Keeps `barocad-gpu-verify.mjs` under 980 lines while reusing `@barocss/cad-projection`
 * (`renderStudioPreviewRgba`, `encodePng`) and `@barocss/cad-agent/views`.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stitchMotionContactSheetPng } from './barocad-motion-verify.mjs';

export const ALLOWED_CPU_MODES = Object.freeze(['flat', 'shaded', 'studio']);
export const DEFAULT_CPU_MODE = 'flat';
export const ALLOWED_CPU_THEMES = Object.freeze(['light', 'dark']);
export const ALLOWED_BG_MODES = Object.freeze(['light', 'white', 'dark']);

export function parseCpuMode(raw) {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!ALLOWED_CPU_MODES.includes(val)) {
    throw new Error(`Invalid --cpu-mode "${raw}". Expected ${ALLOWED_CPU_MODES.join(', ')}.`);
  }
  return val;
}

export function parseCpuTheme(raw) {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!ALLOWED_CPU_THEMES.includes(val)) {
    throw new Error(`Invalid --cpu-theme "${raw}". Expected ${ALLOWED_CPU_THEMES.join(', ')}.`);
  }
  return val;
}

export function parseBgMode(raw) {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!ALLOWED_BG_MODES.includes(val)) {
    throw new Error(`Invalid --bg "${raw}". Expected ${ALLOWED_BG_MODES.join(', ')}.`);
  }
  return val;
}

/** Converts a white-background raster (`flat`/`shaded`, zero ground shadow) into a binary `{0, 255}` silhouette RGBA buffer. */
export function buildBinaryMaskFromWhiteBg(rgba, width, height, threshold = 252) {
  const out = new Uint8ClampedArray(width * height * 4);
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const isFg = rgba[o] < threshold || rgba[o + 1] < threshold || rgba[o + 2] < threshold;
    const v = isFg ? 255 : 0;
    out[o] = v;
    out[o + 1] = v;
    out[o + 2] = v;
    out[o + 3] = 255;
  }
  return out;
}

/** Computes axis-aligned world bounds center & diagonal across evaluated bodies for unified camera framing. */
function computeBodiesCameraAnchor(bodies) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const body of bodies) {
    const pos = body.mesh?.positions;
    if (!pos) continue;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) return { center: [0, 0, 0], dist: 1000 };
  const cx = 0.5 * (minX + maxX), cy = 0.5 * (minY + maxY), cz = 0.5 * (minZ + maxZ);
  const diag = Math.max(1, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  return { center: [cx, cy, cz], dist: Math.max(100, diag * 4) };
}

function buildUnifiedCameraForViewSpec(viewSpec, anchor) {
  const [dx, dy, dz] = viewSpec.dir;
  const len = Math.hypot(dx, dy, dz) || 1;
  const [cx, cy, cz] = anchor.center;
  return {
    position: [cx + (dx / len) * anchor.dist, cy + (dy / len) * anchor.dist, cz + (dz / len) * anchor.dist],
    target: [cx, cy, cz],
    up: viewSpec.up,
  };
}

function srgbToLinearChannel(u8) {
  const s = Math.max(0, Math.min(1, u8 / 255));
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Resolves studio theme & gutter color matching `barocad-gpu-verify` look settings or `--cpu-theme`. */
export function resolveStudioPreviewTheme(renderSpec, cpuThemeOverride) {
  if (cpuThemeOverride !== undefined && cpuThemeOverride !== null) {
    const theme = parseCpuTheme(cpuThemeOverride);
    return {
      theme,
      bgRgb: theme === 'light' ? [238, 242, 246] : [24, 34, 52],
    };
  }
  const look = renderSpec?.look ?? 'dark-rim';
  const isBright = look === 'studio-white' || look === 'cad-clay';
  return {
    theme: isBright ? 'light' : 'dark',
    bgRgb: isBright ? [238, 242, 246] : [24, 34, 52],
  };
}

function finiteClamp(value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value < min ? min : value > max ? max : value;
}

function sanitizeFinishAxis(axis) {
  if (!Array.isArray(axis) && !ArrayBuffer.isView(axis)) return undefined;
  if (axis.length !== 3) return undefined;
  const x = axis[0];
  const y = axis[1];
  const z = axis[2];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined;
  if (Math.hypot(x, y, z) <= 1e-9) return undefined;
  return [x, y, z];
}

/**
 * Builds `StudioPreviewMesh[]` carrying real compiled `.barocad` body colors (converted
 * sRGB -> linear RGB), metallic, roughness, optical glass (`opacity`/`transmission`/`ior`/`film`),
 * and procedural surface finish (`finish`/`finishScale`/`finishStrength`/`finishAxis`) metadata.
 */
export function buildStudioPreviewMeshes(compiled, bodies, defaultPalette, hexToRgb) {
  const appearances = compiled.render?.bodyAppearances ?? {};
  const docAppearances = compiled.doc?.render?.appearances ?? {};
  const docBodies = compiled.doc?.bodies ?? {};
  return bodies.map((body, idx) => {
    const app = appearances[body.key];
    const docApp = docAppearances[body.key];
    const rawHex = app?.color ?? docBodies[body.key]?.color;
    const hexColor = typeof rawHex === 'string' && /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawHex.trim())
      ? rawHex.trim()
      : defaultPalette[idx % defaultPalette.length];
    const rgb = hexToRgb(hexColor);
    const color = [
      srgbToLinearChannel(rgb[0]),
      srgbToLinearChannel(rgb[1]),
      srgbToLinearChannel(rgb[2]),
    ];
    const metallic = finiteClamp(app?.metallic ?? docApp?.metallic, 0, 1) ?? 0.18;
    const rawRoughness = app?.roughness ?? docApp?.roughness ?? compiled.render?.roughness;
    const roughness = finiteClamp(rawRoughness, 0.08, 1) ?? 0.34;
    const opacity = finiteClamp(app?.opacity ?? docApp?.opacity, 0, 1);
    const transmission = finiteClamp(app?.transmission ?? docApp?.transmission, 0, 1);
    const ior = finiteClamp(app?.ior ?? docApp?.ior, 1, 3);
    const film = finiteClamp(app?.film ?? docApp?.film, 0, 1);
    const docFinish = docApp?.finish && typeof docApp.finish === 'object' ? docApp.finish : undefined;
    const rawFinish = typeof app?.finish === 'string' && app.finish !== 'none'
      ? app.finish
      : typeof docFinish?.kind === 'string' && docFinish.kind !== 'none'
        ? docFinish.kind
        : typeof docApp?.finish === 'string' && docApp.finish !== 'none'
          ? docApp.finish
          : undefined;
    const rawScale = app?.finishScale ?? docFinish?.scale;
    const finishScale = typeof rawScale === 'number' && Number.isFinite(rawScale) && rawScale > 0
      ? rawScale
      : undefined;
    const finishStrength = finiteClamp(app?.finishStrength ?? docFinish?.strength, 0, 1);
    const finishAxis = sanitizeFinishAxis(app?.finishAxis ?? docFinish?.axis);
    const normals = body.mesh.normals && body.mesh.normals.length === body.mesh.positions.length
      ? body.mesh.normals
      : null;
    return {
      positions: body.mesh.positions,
      indices: body.mesh.indices,
      normals,
      faceOfVertex: body.mesh.faceOfVertex,
      color,
      metallic,
      roughness,
      ...(opacity !== undefined ? { opacity } : {}),
      ...(transmission !== undefined ? { transmission } : {}),
      ...(ior !== undefined ? { ior } : {}),
      ...(film !== undefined ? { film } : {}),
      ...(rawFinish ? { finish: rawFinish } : {}),
      ...(finishScale !== undefined ? { finishScale } : {}),
      ...(finishStrength !== undefined ? { finishStrength } : {}),
      ...(finishAxis ? { finishAxis } : {}),
      bodyId: idx + 1,
    };
  });
}

/** Maps a `VIEW_SPECS` direction vector onto `studio-preview.ts` Z-up spherical angles. */
export function viewSpecToStudioAngles(viewSpec) {
  const [dx, dy, dz] = viewSpec.dir;
  const len = Math.hypot(dx, dy, dz) || 1;
  const nx = dx / len;
  const ny = dy / len;
  const nz = dz / len;
  const horiz = Math.hypot(nx, ny);
  const maxEl = Math.PI / 2 - 1e-4;
  if (horiz < 1e-6) {
    return { azimuth: 0, elevation: nz >= 0 ? maxEl : -maxEl };
  }
  return {
    azimuth: Math.atan2(ny, nx),
    elevation: Math.max(-maxEl, Math.min(maxEl, Math.atan2(nz, horiz))),
  };
}

/**
 * Renders requested views + 2x2 contact sheet using the selected CPU mode (`flat` | `shaded` | `studio`).
 */
export async function renderWithCpuMode({
  core,
  compiled,
  bodies,
  views,
  width,
  height,
  outDir,
  fallbackReason,
  cpuMode = DEFAULT_CPU_MODE,
  cpuTheme,
  mask = false,
  deps,
}) {
  if (cpuMode === 'studio') {
    const meshes = buildStudioPreviewMeshes(compiled, bodies, deps.defaultPalette, deps.hexToRgb);
    const { theme, bgRgb } = resolveStudioPreviewTheme(compiled.render, cpuTheme);
    const viewReports = [];
    const decodedTiles = [];
    const labels = [];
    for (const name of views) {
      const spec = deps.viewSpecs[name];
      const { azimuth, elevation } = viewSpecToStudioAngles(spec);
      const rendered = core.renderStudioPreviewRgba(meshes, {
        width,
        height,
        ssaa: 2,
        theme,
        azimuth,
        elevation,
        up: spec.up,
        fovDeg: spec.fovY ?? 34,
        groundShadow: true,
        edges: true,
        includeMask: Boolean(mask),
      });
      const png = await core.encodePng(rendered.rgba, rendered.width, rendered.height);
      const outPath = join(outDir, `${name}.png`);
      writeFileSync(outPath, png);
      let maskPath;
      if (mask && rendered.mask) {
        maskPath = join(outDir, `${name}-mask.png`);
        writeFileSync(maskPath, await core.encodePng(rendered.mask, rendered.width, rendered.height));
      }
      const totalPx = Math.max(1, rendered.width * rendered.height);
      const nonBgRatio = rendered.visiblePixels / totalPx;
      viewReports.push({
        name,
        path: outPath,
        ...(maskPath ? { maskPath } : {}),
        width: rendered.width,
        height: rendered.height,
        nonBackgroundRatio: Number(nonBgRatio.toFixed(6)),
        projection: spec.projection,
        dir: spec.dir,
        up: spec.up,
        fovY: spec.fovY,
        ...(spec.fill !== undefined ? { fill: spec.fill } : {}),
      });
      decodedTiles.push({ width: rendered.width, height: rendered.height, rgba: rendered.rgba });
      labels.push(spec.label);
    }
    const contactSheetPath = stitchMotionContactSheetPng(
      decodedTiles,
      labels,
      join(outDir, 'contact-sheet.png'),
      bgRgb,
    );
    return {
      backend: 'cpu-fallback',
      cpuMode: 'studio',
      fallbackReason,
      adapterInfo: null,
      views: viewReports,
      contactSheetPath,
    };
  }

  const shading = cpuMode === 'shaded' ? 'shaded' : 'flat';
  const cellSize = Math.max(64, Math.min(1000, Math.min(width, height)));
  const anchor = computeBodiesCameraAnchor(bodies);
  const viewReports = [];
  const decodedTiles = [];
  const labels = [];
  for (const name of views) {
    const spec = deps.viewSpecs[name];
    const camera = buildUnifiedCameraForViewSpec(spec, anchor);
    const res = await core.renderPictureView(compiled.doc, bodies, {
      camera,
      size: cellSize,
      hiddenLines: false,
      shading,
    });
    if (typeof res === 'string') {
      throw new Error(`CPU fallback (${cpuMode}) failed for view "${name}": ${res}`);
    }
    const outPath = join(outDir, `${name}.png`);
    writeFileSync(outPath, res.png);
    const decoded = deps.decodePngToRgba(res.png);
    let maskPath;
    if (mask) {
      const maskRgba = buildBinaryMaskFromWhiteBg(decoded.rgba, decoded.width, decoded.height);
      maskPath = join(outDir, `${name}-mask.png`);
      writeFileSync(maskPath, await core.encodePng(maskRgba, decoded.width, decoded.height));
    }
    const nonBgRatio = deps.computeNonBackgroundRatio(decoded.rgba, [255, 255, 255], 8);
    viewReports.push({
      name,
      path: outPath,
      ...(maskPath ? { maskPath } : {}),
      width: res.width,
      height: res.height,
      nonBackgroundRatio: Number(nonBgRatio.toFixed(6)),
      projection: spec.projection,
      dir: spec.dir,
      up: spec.up,
      fovY: spec.fovY,
      ...(spec.fill !== undefined ? { fill: spec.fill } : {}),
    });
    decodedTiles.push({ width: decoded.width, height: decoded.height, rgba: decoded.rgba });
    labels.push(spec.label);
  }

  const contactSheetPath = stitchMotionContactSheetPng(
    decodedTiles,
    labels,
    join(outDir, 'contact-sheet.png'),
    [255, 255, 255],
  );

  return {
    backend: 'cpu-fallback',
    cpuMode: shading,
    fallbackReason,
    adapterInfo: null,
    views: viewReports,
    contactSheetPath,
  };
}

/**
 * Renders `--motion` keyframe PNGs and `motion-contact-sheet.png` via `renderStudioPreviewRgba`
 * carrying real compiled `.barocad` material colors, metallic, and roughness.
 */
export async function renderMotionWithCpuStudio({
  core,
  sceneEntries,
  labels,
  viewSpec,
  width,
  height,
  outDir,
  deps,
}) {
  const { azimuth, elevation } = viewSpecToStudioAngles(viewSpec);
  const imagePaths = [];
  const ratios = [];
  const decodedTiles = [];
  let bgRgb = [24, 34, 52];
  for (let i = 0; i < sceneEntries.length; i++) {
    const entry = sceneEntries[i];
    if (!entry || entry.bodies.length === 0) {
      imagePaths.push(null);
      ratios.push(0);
      decodedTiles.push(null);
      continue;
    }
    const meshes = buildStudioPreviewMeshes(entry.compiled, entry.bodies, deps.defaultPalette, deps.hexToRgb);
    const style = resolveStudioPreviewTheme(entry.compiled.render, deps.cpuTheme);
    bgRgb = style.bgRgb;
    const rendered = core.renderStudioPreviewRgba(meshes, {
      width,
      height,
      ssaa: 2,
      theme: style.theme,
      azimuth,
      elevation,
      fovDeg: viewSpec.fovY ?? 34,
      groundShadow: true,
      edges: true,
    });
    const png = await core.encodePng(rendered.rgba, rendered.width, rendered.height);
    const outPath = join(outDir, `motion-${i}.png`);
    writeFileSync(outPath, png);
    imagePaths.push(outPath);
    ratios.push(Number((rendered.visiblePixels / Math.max(1, rendered.width * rendered.height)).toFixed(6)));
    decodedTiles.push({ width: rendered.width, height: rendered.height, rgba: rendered.rgba });
  }
  const contactSheetPath = stitchMotionContactSheetPng(
    decodedTiles,
    labels,
    join(outDir, 'motion-contact-sheet.png'),
    bgRgb,
  );
  return { backend: 'cpu-fallback', imagePaths, ratios, contactSheetPath };
}
