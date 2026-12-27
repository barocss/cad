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

export function parseCpuMode(raw) {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!ALLOWED_CPU_MODES.includes(val)) {
    throw new Error(`Invalid --cpu-mode "${raw}". Expected ${ALLOWED_CPU_MODES.join(', ')}.`);
  }
  return val;
}

function srgbToLinearChannel(u8) {
  const s = Math.max(0, Math.min(1, u8 / 255));
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Resolves studio theme & gutter color matching `barocad-gpu-verify` look settings. */
export function resolveStudioPreviewTheme(renderSpec) {
  const look = renderSpec?.look ?? 'dark-rim';
  const isBright = look === 'studio-white' || look === 'cad-clay';
  return {
    theme: isBright ? 'light' : 'dark',
    bgRgb: isBright ? [238, 242, 246] : [24, 34, 52],
  };
}

/**
 * Builds `StudioPreviewMesh[]` carrying real compiled `.barocad` body colors (converted
 * sRGB -> linear RGB), metallic, and roughness metadata instead of falling back to defaults.
 */
export function buildStudioPreviewMeshes(compiled, bodies, defaultPalette, hexToRgb) {
  const appearances = compiled.render?.bodyAppearances ?? {};
  const docBodies = compiled.doc?.bodies ?? {};
  return bodies.map((body, idx) => {
    const app = appearances[body.key];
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
    const metallic = Number.isFinite(app?.metallic) ? Math.max(0, Math.min(1, app.metallic)) : 0.18;
    const rawRoughness = app?.roughness ?? compiled.render?.roughness;
    const roughness = Number.isFinite(rawRoughness) ? Math.max(0.08, Math.min(1, rawRoughness)) : 0.34;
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
  deps,
}) {
  if (cpuMode === 'studio') {
    const meshes = buildStudioPreviewMeshes(compiled, bodies, deps.defaultPalette, deps.hexToRgb);
    const { theme, bgRgb } = resolveStudioPreviewTheme(compiled.render);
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
        fovDeg: spec.fovY ?? 34,
        groundShadow: true,
        edges: true,
      });
      const png = await core.encodePng(rendered.rgba, rendered.width, rendered.height);
      const outPath = join(outDir, `${name}.png`);
      writeFileSync(outPath, png);
      const totalPx = Math.max(1, rendered.width * rendered.height);
      const nonBgRatio = rendered.visiblePixels / totalPx;
      viewReports.push({
        name,
        path: outPath,
        width: rendered.width,
        height: rendered.height,
        nonBackgroundRatio: Number(nonBgRatio.toFixed(6)),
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
  const viewReports = [];
  for (const name of views) {
    const spec = deps.viewSpecs[name];
    const res = await core.renderPictureView(compiled.doc, bodies, {
      ...(spec.camera ? { camera: spec.camera } : { view: spec.pictureView }),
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
    const nonBgRatio = deps.computeNonBackgroundRatio(decoded.rgba, [255, 255, 255], 8);
    viewReports.push({
      name,
      path: outPath,
      width: res.width,
      height: res.height,
      nonBackgroundRatio: Number(nonBgRatio.toFixed(6)),
    });
  }

  const sheetRes = await core.renderViews(
    compiled.doc,
    bodies,
    async (doc) => core.evaluateDoc(doc, 1),
    { labels: 'none', shading },
  );
  if (typeof sheetRes === 'string') {
    throw new Error(`CPU fallback (${cpuMode}) contact sheet failed: ${sheetRes}`);
  }
  const contactSheetPath = join(outDir, 'contact-sheet.png');
  writeFileSync(contactSheetPath, Buffer.from(sheetRes.image, 'base64'));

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
    const style = resolveStudioPreviewTheme(entry.compiled.render);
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
