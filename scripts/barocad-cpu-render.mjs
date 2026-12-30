/**
 * CPU rendering strategies (`flat` | `shaded` | `studio`) for `barocad:gpu-verify`.
 * Keeps `barocad-gpu-verify.mjs` under 980 lines while reusing `@barocss/cad-projection`
 * (`renderStudioPreviewRgba`, `encodePng`) and `@barocss/cad-agent/views`.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSectionClipPlane, expandBodyMaterialGroups, selectRenderMeshBuffers } from './barocad-gpu-verify-helpers.mjs';
import { matchesIsolateTarget, resolveIsolateTargetsAgainstBodies, resolveVerifySceneExtras } from './barocad-callout-overlay.mjs';
import { resolveViewFill } from './barocad-gpu-view-specs.mjs';
import { stitchMotionContactSheetPng } from './barocad-motion-verify.mjs';

/** Clips triangle meshes of evaluated bodies to half-space `dot(normal, p) >= offset` while preserving `faceOfVertex`. */
export function clipMeshByPlane(mesh, section) {
  const srcBuf = selectRenderMeshBuffers(mesh);
  const pos = srcBuf?.positions ?? mesh.positions;
  const idx = srcBuf?.indices ?? mesh.indices;
  const nrm = srcBuf?.normals && srcBuf.normals.length === pos.length ? srcBuf.normals : null;
  const fov = srcBuf?.faceOfVertex && srcBuf.faceOfVertex.length * 3 >= pos.length ? srcBuf.faceOfVertex : null;
  if (!pos || !idx || idx.length < 3) return mesh;
  const [nx, ny, nz] = section.normal;
  const off = section.offset;
  const outPos = [];
  const outNrm = nrm ? [] : null;
  const outFov = [];
  const outIdx = [];
  const distOf = (vi) => pos[vi * 3] * nx + pos[vi * 3 + 1] * ny + pos[vi * 3 + 2] * nz - off;
  const readV = (vi) => ({
    p: [pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]],
    n: nrm ? [nrm[vi * 3], nrm[vi * 3 + 1], nrm[vi * 3 + 2]] : null,
    f: fov ? Math.round(fov[vi]) : 0,
  });
  const norm3 = (v, fallback) => {
    const len = Math.hypot(v[0], v[1], v[2]);
    if (len > 1e-9) return [v[0] / len, v[1] / len, v[2] / len];
    if (fallback) {
      const fl = Math.hypot(fallback[0], fallback[1], fallback[2]);
      if (fl > 1e-9) return [fallback[0] / fl, fallback[1] / fl, fallback[2] / fl];
    }
    return [0, 0, 1];
  };
  const lerpV = (a, b, t, triFaceId) => ({
    p: [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t],
    n: a.n && b.n
      ? norm3(
          [a.n[0] + (b.n[0] - a.n[0]) * t, a.n[1] + (b.n[1] - a.n[1]) * t, a.n[2] + (b.n[2] - a.n[2]) * t],
          a.n,
        )
      : null,
    f: triFaceId,
  });
  const samePos = (u, v) => {
    const dx = u.p[0] - v.p[0];
    const dy = u.p[1] - v.p[1];
    const dz = u.p[2] - v.p[2];
    return dx * dx + dy * dy + dz * dz <= 1e-14;
  };
  const pushV = (v) => {
    const k = outPos.length / 3;
    outPos.push(v.p[0], v.p[1], v.p[2]);
    if (outNrm && v.n) outNrm.push(v.n[0], v.n[1], v.n[2]);
    outFov.push(v.f);
    return k;
  };
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    const v0 = readV(i0);
    const triFaceId = v0.f;
    const verts = [
      { v: v0, d: distOf(i0) },
      { v: readV(i1), d: distOf(i1) },
      { v: readV(i2), d: distOf(i2) },
    ];
    const poly = [];
    const pushPoly = (v) => {
      if (poly.length === 0 || !samePos(poly[poly.length - 1], v)) poly.push(v);
    };
    for (let e = 0; e < 3; e++) {
      const a = verts[e];
      const b = verts[(e + 1) % 3];
      const aIn = a.d >= -1e-6;
      const bIn = b.d >= -1e-6;
      if (aIn) pushPoly(a.v);
      if (aIn !== bIn) {
        const denom = a.d - b.d;
        const frac = Math.abs(denom) > 1e-12 ? a.d / denom : 0.5;
        pushPoly(lerpV(a.v, b.v, Math.max(0, Math.min(1, frac)), triFaceId));
      }
    }
    while (poly.length > 1 && samePos(poly[0], poly[poly.length - 1])) {
      poly.pop();
    }
    if (poly.length >= 3) {
      let k0 = -1;
      const p0 = poly[0].p;
      for (let k = 1; k + 1 < poly.length; k++) {
        const p1 = poly[k].p;
        const p2 = poly[k + 1].p;
        const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
        const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
        const cx = e1y * e2z - e1z * e2y;
        const cy = e1z * e2x - e1x * e2z;
        const cz = e1x * e2y - e1y * e2x;
        if (cx * cx + cy * cy + cz * cz <= 1e-12) continue;
        if (k0 < 0) k0 = pushV(poly[0]);
        outIdx.push(k0, pushV(poly[k]), pushV(poly[k + 1]));
      }
    }
  }
  const clippedLines = [];
  const srcEdgeLines = srcBuf?.edgeLines ?? mesh.edgeLines;
  if (srcEdgeLines && srcEdgeLines.length >= 6) {
    for (let e = 0; e + 5 < srcEdgeLines.length; e += 6) {
      const ax = srcEdgeLines[e], ay = srcEdgeLines[e + 1], az = srcEdgeLines[e + 2];
      const bx = srcEdgeLines[e + 3], by = srcEdgeLines[e + 4], bz = srcEdgeLines[e + 5];
      const da = ax * nx + ay * ny + az * nz - off;
      const db = bx * nx + by * ny + bz * nz - off;
      if (da < -1e-6 && db < -1e-6) continue;
      if (da >= -1e-6 && db >= -1e-6) { clippedLines.push(ax, ay, az, bx, by, bz); continue; }
      const frac = Math.max(0, Math.min(1, da / (da - db)));
      const mx = ax + (bx - ax) * frac, my = ay + (by - ay) * frac, mz = az + (bz - az) * frac;
      if (da >= -1e-6) clippedLines.push(ax, ay, az, mx, my, mz);
      else clippedLines.push(mx, my, mz, bx, by, bz);
    }
  }
  return {
    ...mesh,
    smoothDetail: undefined,
    loftDetail: undefined,
    arcSweepDetail: undefined,
    arcSweepExteriorDetail: undefined,
    cylinderDetail: undefined,
    positions: new Float32Array(outPos),
    indices: new Uint32Array(outIdx),
    ...(outNrm ? { normals: new Float32Array(outNrm) } : {}),
    faceOfVertex: new Int32Array(outFov),
    ...(srcEdgeLines ? { edgeLines: new Float32Array(clippedLines) } : {}),
  };
}

export function clipBodiesForSection(compiled, bodies) {
  const section = buildSectionClipPlane(compiled?.render, compiled?.doc);
  if (!section) return bodies;
  return bodies.map((b) => ({ ...b, mesh: clipMeshByPlane(b.mesh, section) }));
}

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
  const [cx, cy, cz] = Array.isArray(viewSpec.target) ? viewSpec.target : anchor.center;
  const dist = typeof viewSpec.dist === 'number' && Number.isFinite(viewSpec.dist) && viewSpec.dist > 0 ? viewSpec.dist : anchor.dist;
  return {
    position: [cx + (dx / len) * dist, cy + (dy / len) * dist, cz + (dz / len) * dist],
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
export function buildStudioPreviewMeshes(compiled, bodies, defaultPalette, hexToRgb, isolate = null) {
  const appearances = compiled.render?.bodyAppearances ?? {};
  const docAppearances = compiled.doc?.render?.appearances ?? {};
  const docMaterials = compiled.doc?.render?.materials ?? {};
  const docBodies = compiled.doc?.bodies ?? {};
  const isolateTargets = isolate?.targets?.length > 0 ? isolate.targets : null;
  const ghostOpacity = finiteClamp(isolate?.ghostOpacity, 0.02, 0.6) ?? 0.14;
  const ghostColor = [srgbToLinearChannel(0xcb), srgbToLinearChannel(0xd5), srgbToLinearChannel(0xe1)];
  const out = [];
  for (let idx = 0; idx < bodies.length; idx++) {
    const body = bodies[idx];
    const bodyId = docBodies[body.key]?.name ?? body.key;
    const isGhost = Boolean(isolateTargets && !matchesIsolateTarget(bodyId, isolateTargets) && !matchesIsolateTarget(body.key, isolateTargets));
    const renderBuf = selectRenderMeshBuffers(body.mesh);
    if (isGhost) {
      out.push({
        positions: renderBuf.positions,
        indices: renderBuf.indices,
        normals: renderBuf.normals && renderBuf.normals.length === renderBuf.positions.length ? renderBuf.normals : null,
        faceOfVertex: renderBuf.faceOfVertex,
        color: ghostColor,
        metallic: 0,
        roughness: 0.4,
        opacity: ghostOpacity,
        ghost: true,
        bodyId: idx + 1,
      });
      continue;
    }
    const app = appearances[body.key];
    const docApp = docAppearances[body.key];
    const rawHex = app?.color ?? docBodies[body.key]?.color;
    const baseHex = typeof rawHex === 'string' && /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawHex.trim())
      ? rawHex.trim()
      : defaultPalette[idx % defaultPalette.length];
    const baseFinishObj = docApp?.finish && typeof docApp.finish === 'object' ? docApp.finish : undefined;
    const baseFinishKind = typeof app?.finish === 'string' && app.finish !== 'none'
      ? app.finish
      : typeof baseFinishObj?.kind === 'string' && baseFinishObj.kind !== 'none'
        ? baseFinishObj.kind
        : typeof docApp?.finish === 'string' && docApp.finish !== 'none'
          ? docApp.finish
          : undefined;
    const baseFinishScale = app?.finishScale ?? baseFinishObj?.scale;
    const baseFinishStrength = app?.finishStrength ?? baseFinishObj?.strength;
    const baseFinishAxis = sanitizeFinishAxis(app?.finishAxis ?? baseFinishObj?.axis);
    const baseEmColor = app?.emissive ?? docApp?.emissive ?? docMaterials[`barocad:emissive:${body.key}`];
    const baseEmStrMeta = docMaterials[`barocad:emissiveStrength:${body.key}`];
    const baseEmStr = app?.emissiveStrength ?? docApp?.emissiveStrength ?? (baseEmStrMeta !== undefined ? Number(baseEmStrMeta) : undefined);
    const baseCcrMeta = docMaterials[`barocad:clearcoatRoughness:${body.key}`];
    const baseCcr = baseCcrMeta !== undefined ? Number(baseCcrMeta) : (app?.clearcoatRoughness ?? docApp?.clearcoatRoughness);
    const baseMat = {
      color: baseHex,
      metallic: finiteClamp(app?.metallic ?? docApp?.metallic, 0, 1) ?? 0.18,
      roughness: finiteClamp(app?.roughness ?? docApp?.roughness ?? compiled.render?.roughness, 0.02, 1) ?? 0.34,
      opacity: finiteClamp(app?.opacity ?? docApp?.opacity, 0, 1),
      clearcoat: finiteClamp(app?.clearcoat ?? docApp?.clearcoat, 0, 1),
      clearcoatRoughness: finiteClamp(baseCcr, 0.02, 1),
      transmission: finiteClamp(app?.transmission ?? docApp?.transmission, 0, 1),
      ior: finiteClamp(app?.ior ?? docApp?.ior, 1, 3),
      film: finiteClamp(app?.film ?? docApp?.film, 0, 1),
      ...(typeof baseEmColor === 'string' && baseEmColor.trim() ? { emissiveColor: baseEmColor.trim() } : {}),
      ...(baseEmStr !== undefined ? { emissive: baseEmStr } : {}),
      ...(baseFinishKind
        ? {
            finish: {
              kind: baseFinishKind,
              ...(typeof baseFinishScale === 'number' && Number.isFinite(baseFinishScale) && baseFinishScale > 0 ? { scale: baseFinishScale } : {}),
              ...(baseFinishStrength !== undefined ? { strength: baseFinishStrength } : {}),
              ...(baseFinishAxis ? { axis: baseFinishAxis } : {}),
            },
          }
        : {}),
    };
    const groups = expandBodyMaterialGroups(body, baseMat, docBodies, docMaterials);
    for (const grp of groups) {
      const m = grp.mat;
      const hexColor = typeof m.color === 'string' && /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(m.color.trim())
        ? m.color.trim()
        : baseHex;
      const rgb = hexToRgb(hexColor);
      const color = [
        srgbToLinearChannel(rgb[0]),
        srgbToLinearChannel(rgb[1]),
        srgbToLinearChannel(rgb[2]),
      ];
      const metallic = finiteClamp(m.metallic, 0, 1) ?? 0.18;
      const roughness = finiteClamp(m.roughness, 0.02, 1) ?? 0.34;
      const clearcoat = finiteClamp(m.clearcoat, 0, 1);
      const clearcoatRoughness = finiteClamp(m.clearcoatRoughness, 0.02, 1);
      const rawEmHex = m.emissiveColor;
      let emissive;
      if (typeof rawEmHex === 'string' && /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawEmHex.trim())) {
        const emRgb = hexToRgb(rawEmHex.trim());
        emissive = [
          srgbToLinearChannel(emRgb[0]),
          srgbToLinearChannel(emRgb[1]),
          srgbToLinearChannel(emRgb[2]),
        ];
      }
      const emissiveStrength = emissive ? (finiteClamp(m.emissive, 0, 20) ?? 1) : undefined;
      const opacity = finiteClamp(m.opacity, 0, 1);
      const transmission = finiteClamp(m.transmission, 0, 1);
      const ior = finiteClamp(m.ior, 1, 3);
      const film = finiteClamp(m.film, 0, 1);
      const finObj = m.finish && typeof m.finish === 'object' ? m.finish : undefined;
      const rawFinish = typeof finObj?.kind === 'string' && finObj.kind !== 'none'
        ? finObj.kind
        : typeof m.finish === 'string' && m.finish !== 'none'
          ? m.finish
          : undefined;
      const rawScale = finObj?.scale;
      const finishScale = typeof rawScale === 'number' && Number.isFinite(rawScale) && rawScale > 0 ? rawScale : undefined;
      const finishStrength = finiteClamp(finObj?.strength, 0, 1);
      const finishAxis = sanitizeFinishAxis(finObj?.axis);
      const subMesh = grp.mesh;
      const positions = subMesh ? new Float32Array(subMesh.positions) : renderBuf.positions;
      const indices = subMesh ? new Uint32Array(subMesh.indices) : renderBuf.indices;
      const normals = subMesh
        ? (subMesh.normals ? new Float32Array(subMesh.normals) : null)
        : (renderBuf.normals && renderBuf.normals.length === renderBuf.positions.length ? renderBuf.normals : null);
      const faceOfVertex = subMesh
        ? (subMesh.faceOfVertex ? new Float32Array(subMesh.faceOfVertex) : new Float32Array(positions.length / 3))
        : renderBuf.faceOfVertex;
      out.push({
        positions,
        indices,
        normals,
        faceOfVertex,
        color,
        metallic,
        roughness,
        ...(clearcoat !== undefined ? { clearcoat } : {}),
        ...(clearcoatRoughness !== undefined ? { clearcoatRoughness } : {}),
        ...(emissive !== undefined ? { emissive, emissiveStrength } : {}),
        ...(opacity !== undefined ? { opacity } : {}),
        ...(transmission !== undefined ? { transmission } : {}),
        ...(ior !== undefined ? { ior } : {}),
        ...(film !== undefined ? { film } : {}),
        ...(rawFinish ? { finish: rawFinish } : {}),
        ...(finishScale !== undefined ? { finishScale } : {}),
        ...(finishStrength !== undefined ? { finishStrength } : {}),
        ...(finishAxis ? { finishAxis } : {}),
        bodyId: idx + 1,
      });
    }
  }
  return out;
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

function buildStudioSectionOption(compiled, hexToRgb, sectionOutline) {
  const sec = buildSectionClipPlane(compiled?.render, compiled?.doc, sectionOutline);
  if (!sec) return undefined;
  const rgb = hexToRgb(sec.cap ?? '#f5b938');
  const outRgb = sec.outline ? hexToRgb(sec.outline) : null;
  return {
    normal: sec.normal,
    offset: sec.offset,
    capColor: [
      srgbToLinearChannel(rgb[0]),
      srgbToLinearChannel(rgb[1]),
      srgbToLinearChannel(rgb[2]),
    ],
    ...(outRgb
      ? {
          outlineColor: [
            srgbToLinearChannel(outRgb[0]),
            srgbToLinearChannel(outRgb[1]),
            srgbToLinearChannel(outRgb[2]),
          ],
          outlineWidth: sec.outlineWidth ?? 1.8,
        }
      : {}),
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
  isolateTargets,
  ghostOpacity,
  sectionOutline,
  deps,
}) {
  const docBodies = compiled.doc?.bodies ?? {};
  const sceneBodies = bodies.map((b) => ({ id: docBodies[b.key]?.name ?? b.key }));
  const rawExtras = resolveVerifySceneExtras(compiled, { isolateTargets, ghostOpacity });
  const existingWarnings = new Set(Array.isArray(compiled.warnings) ? compiled.warnings : []);
  const cpuWarnings = [];
  let isolate = null;
  if (rawExtras.isolate && rawExtras.isolate.targets.length > 0) {
    const res = resolveIsolateTargetsAgainstBodies(rawExtras.isolate.targets, sceneBodies);
    if (res.targets.length > 0) {
      isolate = { ...rawExtras.isolate, targets: res.targets };
    }
    const baseIds = [...new Set(sceneBodies.map((b) => String(b.id).split('__')[0]).filter(Boolean))];
    const candStr = baseIds.length > 0 ? ` (available: ${baseIds.slice(0, 8).join(', ')})` : '';
    for (const u of res.unmatched) {
      const suffixHits = !u.includes('.') ? baseIds.filter((id) => id.endsWith(`.${u}`)) : [];
      const msg = suffixHits.length > 1
        ? `render: isolate target "${u}" is ambiguous across multiple parts (candidates: ${suffixHits.slice(0, 8).join(', ')}); use a qualified body ID`
        : `render: isolate target "${u}" matched no body in scene${candStr}`;
      if (!existingWarnings.has(msg)) cpuWarnings.push(msg);
    }
  }
  if (cpuMode === 'studio') {
    const section = buildStudioSectionOption(compiled, deps.hexToRgb, sectionOutline);
    const meshes = buildStudioPreviewMeshes(compiled, bodies, deps.defaultPalette, deps.hexToRgb, isolate);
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
        projection: spec.projection === 'orthographic' ? 'orthographic' : 'perspective',
        fovDeg: spec.fovY ?? 34,
        fill: resolveViewFill(spec),
        ...(Array.isArray(spec.target) ? { target: spec.target } : {}),
        ...(typeof spec.dist === 'number' ? { distance: spec.dist } : {}),
        groundShadow: true,
        edges: true,
        ...(section ? { section } : {}),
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
        ...(spec.target !== undefined ? { target: spec.target } : {}),
        ...(spec.dist !== undefined ? { dist: spec.dist } : {}),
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
      ...(cpuWarnings.length > 0 ? { warnings: cpuWarnings } : {}),
    };
  }

  if (isolate) {
    cpuWarnings.push(`--isolate ignored on cpu ${cpuMode} backend (use --cpu-mode studio or --backend webgpu for ghost isolation).`);
  }
  const renderBodies = clipBodiesForSection(compiled, bodies);
  const shading = cpuMode === 'shaded' ? 'shaded' : 'flat';
  const cellW = Math.max(64, Math.min(4096, Math.round(width)));
  const cellH = Math.max(64, Math.min(4096, Math.round(height)));
  const anchor = computeBodiesCameraAnchor(renderBodies);
  const viewReports = [];
  const decodedTiles = [];
  const labels = [];
  for (const name of views) {
    const spec = deps.viewSpecs[name];
    const camera = buildUnifiedCameraForViewSpec(spec, anchor);
    const res = await core.renderPictureView(compiled.doc, renderBodies, {
      camera,
      width: cellW,
      height: cellH,
      fill: resolveViewFill(spec),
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
      ...(spec.target !== undefined ? { target: spec.target } : {}),
      ...(spec.dist !== undefined ? { dist: spec.dist } : {}),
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
    ...(cpuWarnings.length > 0 ? { warnings: cpuWarnings } : {}),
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
    const section = buildStudioSectionOption(entry.compiled, deps.hexToRgb);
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
      up: viewSpec.up,
      projection: viewSpec.projection === 'orthographic' ? 'orthographic' : 'perspective',
      fovDeg: viewSpec.fovY ?? 34,
      fill: resolveViewFill(viewSpec),
      groundShadow: true,
      edges: true,
      ...(section ? { section } : {}),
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
