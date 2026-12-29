/**
 * Studio style, lighting, and HTML harness configuration shared by `barocad-gpu-verify.mjs`
 * and `barocad-motion-verify.mjs` for `cad` (default) and `product` (photo-studio PBR) modes.
 */

export const ALLOWED_RENDER_STYLES = Object.freeze(['cad', 'product', 'studio-warm']);
export const DEFAULT_RENDER_STYLE = 'cad';

export function parseRenderStyle(raw) {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!ALLOWED_RENDER_STYLES.includes(val)) {
    throw new Error(`Invalid --render-style "${raw}". Expected ${ALLOWED_RENDER_STYLES.join(', ')}.`);
  }
  return val;
}

export function resolveStudioStyle(renderSpec, renderStyle = DEFAULT_RENDER_STYLE, bgOverride) {
  const style = parseRenderStyle(renderStyle);
  const bg = bgOverride ? String(bgOverride).trim().toLowerCase() : '';
  const isWarm = style === 'studio-warm';
  const isProduct = style === 'product' || isWarm;
  const look = renderSpec?.look ?? (isProduct ? 'studio-white' : 'dark-rim');
  const isBright = bg === 'light' || bg === 'white'
    ? true
    : bg === 'dark'
      ? false
      : (isProduct || look === 'studio-white' || look === 'cad-clay');
  const lookDefaults = (() => {
    switch (look) {
      case 'matte-black':
        return { bg: '#0b0d11', env: 'softbox', edge: '#2a303b', exp: 0.92, groundShadow: false, clay: false };
      case 'warm-hero':
        return { bg: '#241f1a', env: 'studio-warm', edge: '#6b5e50', exp: 1.18, groundShadow: true, clay: false };
      case 'cad-clay':
        return { bg: '#d4d8de', env: 'cyclorama', edge: '#334155', exp: 0.78, groundShadow: true, clay: true };
      case 'studio-white':
        return { bg: '#eef2f6', env: 'cyclorama', edge: '#0f172a', exp: 1.05, groundShadow: true, clay: false };
      default:
        return { bg: '#182234', env: 'softbox', edge: '#475569', exp: 1.24, groundShadow: false, clay: false };
    }
  })();
  const background = bg === 'white'
    ? '#FFFFFF'
    : bg === 'light'
      ? (isWarm ? '#F4F3EF' : '#ECEFF3')
      : bg === 'dark'
        ? '#182234'
        : isWarm
          ? '#F4F3EF'
          : isProduct
            ? '#ECEFF3'
            : (renderSpec?.background ?? lookDefaults.bg);
  const envPreset = isWarm ? 'studio-warm' : isProduct ? 'cyclorama' : lookDefaults.env;
  const edgeColor = isBright && !isProduct && look === 'cad-clay'
    ? lookDefaults.edge
    : (isBright ? '#0f172a' : (isProduct ? '#475569' : lookDefaults.edge));
  const exposure = isWarm ? 1.0 : isProduct ? 0.94 : (renderSpec?.exposure ?? lookDefaults.exp);
  const rimScale = renderSpec?.rim ?? 1.1;
  return {
    renderStyle: style,
    isStudio: isProduct,
    look,
    isBright,
    background,
    envPreset,
    edgeColor,
    edgeOverlay: !isProduct,
    groundShadow: isProduct || lookDefaults.groundShadow,
    clayOverride: !isProduct && lookDefaults.clay,
    exposure,
    rimScale,
  };
}

export const DEFAULT_AO_STRENGTH = 0.55;

export function buildViewerRigConfig(studio, opts = {}) {
  const isWarm = studio.renderStyle === 'studio-warm';
  const isProduct = studio.renderStyle === 'product' || isWarm;
  const look = studio.look ?? (isProduct ? 'studio-white' : 'dark-rim');
  const defaultAo = isProduct ? DEFAULT_AO_STRENGTH : (look === 'cad-clay' ? 1.15 : 1.0);
  const aoStrength = opts.aoStrength !== undefined ? opts.aoStrength : defaultAo;
  const aoRadius = opts.aoRadius;
  const aoConfig = aoStrength > 0
    ? (aoRadius !== undefined ? { radius: aoRadius, strength: aoStrength } : { strength: aoStrength })
    : false;
  const rawBevel = typeof opts.edgeBevelMm === 'number' && Number.isFinite(opts.edgeBevelMm) ? Math.min(1.5, Math.max(0, opts.edgeBevelMm)) : 0;
  const bevelField = rawBevel > 0 ? { edgeBevelMm: rawBevel } : {};
  if (isProduct) {
    return {
      environment: {
        renderStyle: studio.renderStyle,
        exposure: studio.exposure,
        toneMapping: 'agx',
        softShadows: isWarm ? 14 : 10,
        ambientOcclusion: aoConfig,
        contactShadows: { strength: isWarm ? 0.30 : 0.35 },
        vignette: { amount: isWarm ? 0.04 : 0.06, size: 0.48, softness: 0.72 },
        ...bevelField,
      },
      lights: isWarm
        ? [
            { kind: 'directional', direction: [-0.26, 0.24, -0.93], intensity: 0.86, color: '#fffaf2', castShadow: true },
            { kind: 'directional', direction: [0.72, -0.32, -0.58], intensity: 0.15, color: '#f4f1ea' },
            { kind: 'directional', direction: [-0.66, -0.44, -0.40], intensity: 0.14, color: '#f8f4ec' },
            { kind: 'directional', direction: [0.22, 0.78, 0.36], intensity: 0.32, color: '#eeede9' },
          ]
        : [
            { kind: 'directional', direction: [-0.24, 0.22, -0.94], intensity: 0.58, color: '#fff9f0', castShadow: true },
            { kind: 'directional', direction: [0.72, -0.34, -0.56], intensity: 0.14, color: '#dce8ff' },
            { kind: 'directional', direction: [-0.66, -0.45, -0.38], intensity: 0.08, color: '#ffefd6' },
            { kind: 'directional', direction: [0.24, 0.78, 0.34], intensity: 0.28, color: '#d8e8ff' },
          ],
      shadowCatcher: isWarm
        ? { opacity: 0.22, color: '#24221e' }
        : { opacity: 0.22, color: '#1b2230' },
    };
  }
  if (look === 'matte-black') {
    return {
      environment: {
        sky: [0.12, 0.13, 0.16],
        ground: [0.03, 0.035, 0.045],
        ambient: 0.14,
        exposure: studio.exposure,
        toneMapping: 'agx',
        ambientOcclusion: aoConfig,
        vignette: { amount: 0.18, size: 0.42, softness: 0.65 },
        ...bevelField,
      },
      lights: [
        { kind: 'directional', direction: [-0.42, 0.52, -0.74], intensity: 1.45, color: '#e2e8f0', castShadow: true },
        { kind: 'directional', direction: [0.80, -0.25, -0.54], intensity: 0.32, color: '#94a3b8' },
        { kind: 'directional', direction: [0.15, 0.88, 0.45], intensity: 0.62 * studio.rimScale, color: '#cbd5e1' },
      ],
      shadowCatcher: null,
    };
  }
  if (look === 'warm-hero') {
    return {
      environment: {
        sky: [0.46, 0.38, 0.30],
        ground: [0.12, 0.10, 0.08],
        ambient: 0.28,
        exposure: studio.exposure,
        toneMapping: 'agx',
        softShadows: 12,
        ambientOcclusion: aoConfig,
        vignette: { amount: 0.14, size: 0.45, softness: 0.70 },
        ...bevelField,
      },
      lights: [
        { kind: 'directional', direction: [-0.46, 0.44, -0.77], intensity: 2.05, color: '#ffe8c2', castShadow: true },
        { kind: 'directional', direction: [0.76, -0.30, -0.58], intensity: 0.55, color: '#fed7aa' },
        { kind: 'directional', direction: [0.22, 0.82, 0.52], intensity: 1.25 * studio.rimScale, color: '#fde68a' },
        { kind: 'directional', direction: [-0.28, -0.72, 0.40], intensity: 0.42 * studio.rimScale, color: '#cbd5e1' },
      ],
      shadowCatcher: { opacity: 0.28, color: '#14110e' },
    };
  }
  if (look === 'cad-clay') {
    return {
      environment: {
        sky: [0.76, 0.78, 0.82],
        ground: [0.46, 0.48, 0.52],
        ambient: 0.42,
        exposure: studio.exposure,
        toneMapping: 'aces',
        softShadows: 12,
        ambientOcclusion: aoConfig,
        ...bevelField,
      },
      lights: [
        { kind: 'directional', direction: [-0.48, 0.52, -0.71], intensity: 1.55, color: '#f8fafc', castShadow: true },
        { kind: 'directional', direction: [0.74, -0.34, -0.58], intensity: 0.55, color: '#e2e8f0' },
        { kind: 'directional', direction: [0.16, 0.80, 0.58], intensity: 0.45, color: '#cbd5e1' },
      ],
      shadowCatcher: { opacity: 0.28, color: '#27272a' },
    };
  }
  if (look === 'studio-white') {
    return {
      environment: {
        sky: [0.96, 0.97, 0.99],
        ground: [0.76, 0.80, 0.86],
        ambient: 0.36,
        exposure: studio.exposure,
        toneMapping: 'aces',
        ambientOcclusion: aoConfig,
        ...bevelField,
      },
      lights: [
        { kind: 'directional', direction: [-0.52, 0.58, -0.78], intensity: 2.35, color: '#ffffff', castShadow: true },
        { kind: 'directional', direction: [0.78, -0.32, -0.45], intensity: 0.85, color: '#dbeafe' },
        { kind: 'directional', direction: [0.18, 0.82, 0.48], intensity: 1.35 * studio.rimScale, color: '#fef3c7' },
        { kind: 'directional', direction: [-0.25, -0.75, 0.35], intensity: 0.55 * studio.rimScale, color: '#cbd5e1' },
      ],
      shadowCatcher: { opacity: 0.20, color: '#1b2230' },
    };
  }
  return {
    environment: {
      sky: [0.22, 0.27, 0.36],
      ground: [0.06, 0.08, 0.12],
      ambient: 0.28,
      exposure: studio.exposure,
      toneMapping: 'aces',
      ambientOcclusion: aoConfig,
      ...bevelField,
    },
    lights: [
      { kind: 'directional', direction: [-0.52, 0.58, -0.78], intensity: 2.35, color: '#ffffff', castShadow: true },
      { kind: 'directional', direction: [0.78, -0.32, -0.45], intensity: 0.85, color: '#dbeafe' },
      { kind: 'directional', direction: [0.18, 0.82, 0.48], intensity: 1.35 * studio.rimScale, color: '#fef3c7' },
      { kind: 'directional', direction: [-0.25, -0.75, 0.35], intensity: 0.55 * studio.rimScale, color: '#cbd5e1' },
    ],
    shadowCatcher: null,
  };
}

export function buildHarnessHtml(width, height, background) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${background}; }
  canvas { display: block; width: ${width}px; height: ${height}px; }
</style>
</head>
<body>
  <canvas id="viewport" width="${width}" height="${height}"></canvas>
</body>
</html>`;
}
