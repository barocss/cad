/**
 * Studio style, lighting, and HTML harness configuration shared by `barocad-gpu-verify.mjs`
 * and `barocad-motion-verify.mjs` for `cad` (default) and `product` (photo-studio PBR) modes.
 */

export const ALLOWED_RENDER_STYLES = Object.freeze(['cad', 'product']);
export const DEFAULT_RENDER_STYLE = 'cad';

export function parseRenderStyle(raw) {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!ALLOWED_RENDER_STYLES.includes(val)) {
    throw new Error(`Invalid --render-style "${raw}". Expected ${ALLOWED_RENDER_STYLES.join(' or ')}.`);
  }
  return val;
}

export function resolveStudioStyle(renderSpec, renderStyle = DEFAULT_RENDER_STYLE, bgOverride) {
  const style = parseRenderStyle(renderStyle);
  const bg = bgOverride ? String(bgOverride).trim().toLowerCase() : '';
  const look = renderSpec?.look ?? (style === 'product' ? 'studio-white' : 'dark-rim');
  const isProduct = style === 'product';
  const isBright = bg === 'light' || bg === 'white'
    ? true
    : bg === 'dark'
      ? false
      : (isProduct || look === 'studio-white' || look === 'cad-clay');
  const background = bg === 'white'
    ? '#FFFFFF'
    : bg === 'light'
      ? '#ECEFF3'
      : bg === 'dark'
        ? '#182234'
        : isProduct
          ? '#ECEFF3'
          : (renderSpec?.background ?? (isBright ? '#eef2f6' : '#182234'));
  const envPreset = isBright ? 'cyclorama' : 'softbox';
  const edgeColor = isBright ? '#0f172a' : '#475569';
  const exposure = isProduct ? 0.94 : (renderSpec?.exposure ?? (isBright ? 1.05 : 1.24));
  const rimScale = renderSpec?.rim ?? 1.1;
  return {
    renderStyle: style,
    look,
    isBright,
    background,
    envPreset,
    edgeColor,
    edgeOverlay: !isProduct,
    groundShadow: isProduct,
    exposure,
    rimScale,
  };
}

export const DEFAULT_AO_STRENGTH = 0.55;

export function buildViewerRigConfig(studio, opts = {}) {
  const isProduct = studio.renderStyle === 'product';
  const aoStrength = opts.aoStrength !== undefined ? opts.aoStrength : (isProduct ? DEFAULT_AO_STRENGTH : 1.0);
  const aoRadius = opts.aoRadius;
  const aoConfig = aoStrength > 0
    ? (aoRadius !== undefined ? { radius: aoRadius, strength: aoStrength } : { strength: aoStrength })
    : false;
  return {
    environment: isProduct
      ? {
          renderStyle: 'product',
          exposure: studio.exposure,
          toneMapping: 'agx',
          softShadows: 10,
          ambientOcclusion: aoConfig,
          contactShadows: { strength: 0.35 },
          vignette: { amount: 0.06, size: 0.48, softness: 0.72 },
        }
      : {
          sky: studio.isBright ? [0.96, 0.97, 0.99] : [0.22, 0.27, 0.36],
          ground: studio.isBright ? [0.76, 0.80, 0.86] : [0.06, 0.08, 0.12],
          ambient: studio.isBright ? 0.36 : 0.28,
          exposure: studio.exposure,
          toneMapping: 'aces',
          ambientOcclusion: aoConfig,
        },
    lights: isProduct
      ? [
          { kind: 'directional', direction: [-0.24, 0.22, -0.94], intensity: 0.58, color: '#fff9f0', castShadow: true },
          { kind: 'directional', direction: [0.72, -0.34, -0.56], intensity: 0.14, color: '#dce8ff' },
          { kind: 'directional', direction: [-0.66, -0.45, -0.38], intensity: 0.08, color: '#ffefd6' },
          { kind: 'directional', direction: [0.24, 0.78, 0.34], intensity: 0.28, color: '#d8e8ff' },
        ]
      : [
          { kind: 'directional', direction: [-0.52, 0.58, -0.78], intensity: 2.35, color: '#ffffff', castShadow: true },
          { kind: 'directional', direction: [0.78, -0.32, -0.45], intensity: 0.85, color: '#dbeafe' },
          { kind: 'directional', direction: [0.18, 0.82, 0.48], intensity: 1.35 * studio.rimScale, color: '#fef3c7' },
          { kind: 'directional', direction: [-0.25, -0.75, 0.35], intensity: 0.55 * studio.rimScale, color: '#cbd5e1' },
        ],
    shadowCatcher: isProduct ? { opacity: 0.22, color: '#1b2230' } : null,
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
