/**
 * Pure CLI parsers, isolate target matching, 3D->2D projection, bounding-box label overlap
 * avoidance, and canvas leader-line callout drawing for `scripts/barocad-gpu-verify.mjs`.
 */

import {
  computeAdaptiveNonBackgroundRatio,
  computeNonBackgroundRatio,
  estimateCornerBackgroundRgb,
} from './barocad-png-decode.mjs';

export const DEFAULT_GHOST_OPACITY = 0.14;
export const ALLOWED_FLOOR_MODES = Object.freeze(['solid', 'dots', 'none']);

export function parseIsolateTargets(raw) {
  const list = String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length === 0 || list.some((t) => !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(t))) {
    throw new Error(`Invalid --isolate "${raw}". Expected comma-separated body/part identifiers.`);
  }
  return list;
}

export function parseGhostOpacity(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) throw new Error(`Invalid --ghost-opacity "${raw}". Expected finite number in 0.02..0.6.`);
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0.02 || n > 0.6) {
    throw new Error(`Invalid --ghost-opacity "${raw}". Expected finite number in 0.02..0.6.`);
  }
  return n;
}

export function parseFloorMode(raw) {
  const mode = String(raw ?? '').trim().toLowerCase();
  if (!ALLOWED_FLOOR_MODES.includes(mode)) {
    throw new Error(`Invalid --floor "${raw}". Expected solid, dots, or none.`);
  }
  return mode;
}

export function parseSectionOutline(raw) {
  const s = String(raw ?? '').trim();
  if (!/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) {
    throw new Error(`Invalid --section-outline "${raw}". Expected #hex color (e.g. #3b82f6).`);
  }
  return s;
}

/**
 * Matches an evaluated body ID against isolate target prefixes (exact match or `${target}_`/`${target}.`).
 */
export function matchesIsolateTarget(bodyId, targets) {
  if (!bodyId || !Array.isArray(targets) || targets.length === 0) return false;
  const id = String(bodyId);
  return targets.some((t) => id === t || id.startsWith(`${t}_`) || id.startsWith(`${t}.`));
}

/**
 * Resolves isolate targets against actual scene bodies: supports exact IDs, part prefixes
 * (`part.*`/`part_*`), and unique short body suffixes (`.<name>`). Returns only targets that
 * match at least one body plus unmatched target names so 0-match isolate never ghosts the scene (#6000).
 */
export function resolveIsolateTargetsAgainstBodies(targets, sceneBodies) {
  if (!Array.isArray(targets) || targets.length === 0) return { targets: [], unmatched: [] };
  const baseIds = [];
  const seenBase = new Set();
  for (const b of (Array.isArray(sceneBodies) ? sceneBodies : [])) {
    const raw = typeof b === 'string' ? b : b?.id;
    if (!raw) continue;
    const base = String(raw).split('__')[0];
    if (!seenBase.has(base)) {
      seenBase.add(base);
      baseIds.push(base);
    }
  }
  const resolved = [];
  const unmatched = [];
  for (const rawTarget of targets) {
    const t = String(rawTarget ?? '').trim();
    if (!t) continue;
    const direct = baseIds.some((id) => id === t || id.startsWith(`${t}_`) || id.startsWith(`${t}.`));
    if (direct) {
      if (!resolved.includes(t)) resolved.push(t);
      continue;
    }
    if (!t.includes('.')) {
      const suffixHits = baseIds.filter((id) => id.endsWith(`.${t}`));
      if (suffixHits.length === 1) {
        if (!resolved.includes(suffixHits[0])) resolved.push(suffixHits[0]);
        continue;
      }
    }
    unmatched.push(t);
  }
  return { targets: resolved, unmatched };
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Projects a 3D world point onto 2D backing canvas pixels for either perspective or orthographic cameras.
 */
export function projectPointToScreen(worldPt, cameraState, width, height) {
  if (!Array.isArray(worldPt) || worldPt.length !== 3 || !worldPt.every(Number.isFinite)) return null;
  const pos = cameraState.position;
  const tgt = cameraState.target;
  const upHint = normalize3(cameraState.up ?? [0, 0, 1]);
  const forward = normalize3([tgt[0] - pos[0], tgt[1] - pos[1], tgt[2] - pos[2]]);
  const rightRaw = cross3(forward, upHint);
  const rightLen = Math.hypot(rightRaw[0], rightRaw[1], rightRaw[2]);
  const right = rightLen > 1e-6 ? [rightRaw[0] / rightLen, rightRaw[1] / rightLen, rightRaw[2] / rightLen] : [1, 0, 0];
  const up = cross3(right, forward);
  const rel = [worldPt[0] - pos[0], worldPt[1] - pos[1], worldPt[2] - pos[2]];
  const vx = dot3(rel, right);
  const vy = dot3(rel, up);
  const vz = dot3(rel, forward);
  const aspect = width / Math.max(1, height);
  let ndcX;
  let ndcY;
  if (cameraState.projection === 'orthographic') {
    const halfH = Math.max(1e-4, cameraState.orthoHalfHeight ?? cameraState.halfHeight ?? 1);
    ndcX = vx / (halfH * aspect);
    ndcY = vy / halfH;
  } else {
    if (vz <= 1e-4) return null;
    const tanY = Math.tan(((cameraState.fovY ?? 45) * Math.PI) / 360);
    const halfH = vz * tanY;
    ndcX = vx / (halfH * aspect);
    ndcY = vy / halfH;
  }
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    depth: vz,
  };
}

/**
 * Computes deterministic non-overlapping rounded-pill label rectangles around projected 3D anchors.
 */
export function layoutCalloutLabels(items, width, height, opts = {}) {
  const padX = opts.padX ?? 10;
  const pillH = opts.pillH ?? 24;
  const margin = opts.margin ?? 14;
  const gap = opts.gap ?? 6;
  const placed = [];
  const cx = width * 0.5;
  const cy = height * 0.5;

  const prepared = items
    .filter((it) => it && it.anchor && Number.isFinite(it.anchor.x) && Number.isFinite(it.anchor.y))
    .map((it, idx) => {
      const text = String(it.label ?? '');
      const textW = typeof opts.measureWidth === 'function' ? opts.measureWidth(text) : text.length * 7.5;
      const w = Math.max(44, Math.ceil(textW) + padX * 2);
      const h = pillH;
      let lx;
      let ly;
      if (it.preferred) {
        lx = it.preferred.x - w * 0.5;
        ly = it.preferred.y;
      } else if (it.side === 'left') {
        lx = it.anchor.x - (44 + w);
        ly = it.anchor.y - h * 0.5;
      } else if (it.side === 'right') {
        lx = it.anchor.x + 44;
        ly = it.anchor.y - h * 0.5;
      } else if (it.side === 'top') {
        lx = it.anchor.x - w * 0.5;
        ly = it.anchor.y - (32 + h);
      } else if (it.side === 'bottom') {
        lx = it.anchor.x - w * 0.5;
        ly = it.anchor.y + 32;
      } else {
        lx = it.anchor.x + (it.anchor.x >= cx ? 44 : -(44 + w));
        ly = it.anchor.y + (it.anchor.y >= cy ? 28 : -(28 + h));
      }
      lx = Math.min(Math.max(margin, lx), Math.max(margin, width - margin - w));
      ly = Math.min(Math.max(margin, ly), Math.max(margin, height - margin - h));
      return { idx, label: text, color: it.color ?? '#3b82f6', anchor: it.anchor, x: lx, y: ly, w, h };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x || a.idx - b.idx);

  for (let i = 0; i < prepared.length; i++) {
    const cur = prepared[i];
    const maxX = Math.max(margin, width - margin - cur.w);
    const maxY = Math.max(margin, height - margin - cur.h);
    const collides = (cx0, cy0) => placed.some(
      (o) => cx0 < o.x + o.w + gap && cx0 + cur.w + gap > o.x && cy0 < o.y + o.h + gap && cy0 + cur.h + gap > o.y,
    );
    if (collides(cur.x, cur.y)) {
      const stepY = cur.h + gap;
      const stepX = cur.w + gap;
      let best = null;
      let bestDist = Infinity;
      const tryCandidate = (nx, ny) => {
        const cx0 = Math.min(Math.max(margin, nx), maxX);
        const cy0 = Math.min(Math.max(margin, ny), maxY);
        if (collides(cx0, cy0)) return;
        const d = (cx0 - cur.x) ** 2 + (cy0 - cur.y) ** 2;
        if (d < bestDist) {
          bestDist = d;
          best = [cx0, cy0];
        }
      };
      for (let rx = 0; rx <= 4; rx++) {
        const dxList = rx === 0 ? [0] : [-rx * stepX, rx * stepX];
        for (const dx of dxList) {
          for (let ry = 0; ry <= 8; ry++) {
            const dyList = ry === 0 ? [0] : [ry * stepY, -ry * stepY];
            for (const dy of dyList) tryCandidate(cur.x + dx, cur.y + dy);
          }
        }
        if (best) break;
      }
      if (!best) {
        for (let gy = margin; gy <= maxY + 1e-6; gy += Math.max(8, Math.floor(stepY * 0.5))) {
          for (let gx = margin; gx <= maxX + 1e-6; gx += Math.max(12, Math.floor(stepX * 0.5))) {
            tryCandidate(gx, gy);
          }
        }
      }
      if (best) {
        cur.x = best[0];
        cur.y = best[1];
      }
    }
    cur.x = Math.min(Math.max(margin, cur.x), maxX);
    cur.y = Math.min(Math.max(margin, cur.y), maxY);
    placed.push(cur);
  }
  return placed.sort((a, b) => a.idx - b.idx);
}

function fitBoxToCamera(camera, box, unitDir, up, aspect, fill = 0.8, explicitTarget = null, explicitDist = null) {
  const hasTarget = Array.isArray(explicitTarget) && explicitTarget.length === 3 && explicitTarget.every(Number.isFinite);
  const hasDist = typeof explicitDist === 'number' && Number.isFinite(explicitDist) && explicitDist > 0;
  const cx = hasTarget ? explicitTarget[0] : 0.5 * (box.min[0] + box.max[0]);
  const cy = hasTarget ? explicitTarget[1] : 0.5 * (box.min[1] + box.max[1]);
  const cz = hasTarget ? explicitTarget[2] : 0.5 * (box.min[2] + box.max[2]);
  const dx = Math.max(1e-3, box.max[0] - box.min[0]);
  const dy = Math.max(1e-3, box.max[1] - box.min[1]);
  const dz = Math.max(1e-3, box.max[2] - box.min[2]);
  const diag = Math.hypot(dx, dy, dz);
  const ux = unitDir[0], uy = unitDir[1], uz = unitDir[2];
  camera.up = up;
  camera.target = [cx, cy, cz];
  const probeDist = hasDist ? explicitDist : diag * 2;
  camera.position = [cx + ux * probeDist, cy + uy * probeDist, cz + uz * probeDist];
  if (hasDist) {
    if (camera.projection === 'orthographic') {
      camera.orthoHalfHeight = explicitDist * Math.tan((camera.fovY * Math.PI) / 360);
    } else {
      camera.orthoHalfHeight = undefined;
    }
    return;
  }
  const b = camera.basis();
  let halfW = 1e-3, halfH = 1e-3, halfD = 1e-3;
  for (const bx of [box.min[0], box.max[0]]) {
    for (const by of [box.min[1], box.max[1]]) {
      for (const bz of [box.min[2], box.max[2]]) {
        const px = bx - cx, py = by - cy, pz = bz - cz;
        halfW = Math.max(halfW, Math.abs(px * b.right[0] + py * b.right[1] + pz * b.right[2]));
        halfH = Math.max(halfH, Math.abs(px * b.up[0] + py * b.up[1] + pz * b.up[2]));
        halfD = Math.max(halfD, Math.abs(px * b.forward[0] + py * b.forward[1] + pz * b.forward[2]));
      }
    }
  }
  if (camera.projection === 'orthographic') {
    const reqHalfH = Math.max(halfH, halfW / Math.max(1e-3, aspect)) / fill;
    const dist = Math.max(diag * 2.5, halfD + 10);
    camera.position = [cx + ux * dist, cy + uy * dist, cz + uz * dist];
    camera.orthoHalfHeight = reqHalfH;
  } else {
    const tanY = Math.tan((camera.fovY * Math.PI) / 360);
    const tanX = tanY * Math.max(1e-3, aspect);
    const dist = Math.max(halfH / (tanY * fill), halfW / (tanX * fill)) + halfD * 0.55;
    camera.position = [cx + ux * dist, cy + uy * dist, cz + uz * dist];
    camera.orthoHalfHeight = undefined;
  }
}

/**
 * Self-contained ES module source serving browser-side isolate matching, camera framing,
 * 3D->2D callout projection, overlap avoidance, and leader-line pill rendering.
 */
export function serializeCalloutOverlaySource() {
  return `export ${matchesIsolateTarget.toString()}
export ${fitBoxToCamera.toString()}
${computeNonBackgroundRatio.toString()}
${estimateCornerBackgroundRgb.toString()}
export ${computeAdaptiveNonBackgroundRatio.toString()}
${normalize3.toString()}
${cross3.toString()}
${dot3.toString()}
${projectPointToScreen.toString()}
${layoutCalloutLabels.toString()}
export function drawCalloutOverlay(ctx, callouts, cameraState, width, height, isBright) {
  if (!Array.isArray(callouts) || callouts.length === 0) return;
  ctx.save();
  ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const items = [];
  for (const c of callouts) {
    const anchor = projectPointToScreen(c.at, cameraState, width, height);
    if (!anchor) continue;
    let preferred = null;
    if (Array.isArray(c.offset) && c.offset.length === 3) {
      const tip = projectPointToScreen([c.at[0] + c.offset[0], c.at[1] + c.offset[1], c.at[2] + c.offset[2]], cameraState, width, height);
      if (tip) preferred = { x: tip.x, y: tip.y - 12 };
    }
    items.push({ label: c.label, color: c.color || (isBright ? '#2563eb' : '#60a5fa'), anchor, preferred, side: c.side });
  }
  const placed = layoutCalloutLabels(items, width, height, { measureWidth: (t) => ctx.measureText(t).width });
  for (const p of placed) {
    const pillMidY = p.y + p.h * 0.5;
    const attachX = p.anchor.x < p.x ? p.x : (p.anchor.x > p.x + p.w ? p.x + p.w : p.x + p.w * 0.5);
    const elbowX = p.anchor.x + (attachX - p.anchor.x) * 0.5;
    ctx.strokeStyle = isBright ? 'rgba(15, 23, 42, 0.25)' : 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(p.anchor.x, p.anchor.y);
    ctx.lineTo(elbowX, pillMidY);
    ctx.lineTo(attachX, pillMidY);
    ctx.stroke();

    ctx.strokeStyle = p.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(p.anchor.x, p.anchor.y);
    ctx.lineTo(elbowX, pillMidY);
    ctx.lineTo(attachX, pillMidY);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(p.anchor.x, p.anchor.y, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.anchor.x, p.anchor.y, 2.8, 0, Math.PI * 2);
    ctx.fill();

    const r = 6;
    ctx.fillStyle = isBright ? 'rgba(255, 255, 255, 0.92)' : 'rgba(15, 23, 42, 0.88)';
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(p.x + r, p.y);
    ctx.lineTo(p.x + p.w - r, p.y);
    ctx.quadraticCurveTo(p.x + p.w, p.y, p.x + p.w, p.y + r);
    ctx.lineTo(p.x + p.w, p.y + p.h - r);
    ctx.quadraticCurveTo(p.x + p.w, p.y + p.h, p.x + p.w - r, p.y + p.h);
    ctx.lineTo(p.x + r, p.y + p.h);
    ctx.quadraticCurveTo(p.x, p.y + p.h, p.x, p.y + p.h - r);
    ctx.lineTo(p.x, p.y + r);
    ctx.quadraticCurveTo(p.x, p.y, p.x + r, p.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isBright ? '#0f172a' : '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.label, p.x + 10, pillMidY + 0.5);
  }
  ctx.restore();
}`;
}

export function resolveVerifySceneExtras(compiled, overrides = {}) {
  const matMeta = compiled.doc?.render?.materials ?? {};
  let isolate = null;
  if (overrides.isolate === 'none') {
    isolate = null;
  } else if (overrides.isolate && typeof overrides.isolate === 'object' && Array.isArray(overrides.isolate.targets) && overrides.isolate.targets.length > 0) {
    isolate = {
      targets: [...overrides.isolate.targets],
      ghostOpacity: overrides.ghostOpacity ?? overrides.isolate.ghostOpacity ?? DEFAULT_GHOST_OPACITY,
    };
  } else if (overrides.isolateTargets && overrides.isolateTargets.length > 0) {
    isolate = { targets: overrides.isolateTargets, ghostOpacity: overrides.ghostOpacity ?? DEFAULT_GHOST_OPACITY };
  } else if (compiled.render?.isolate?.targets?.length > 0) {
    isolate = {
      targets: [...compiled.render.isolate.targets],
      ghostOpacity: overrides.ghostOpacity ?? compiled.render.isolate.ghostOpacity ?? DEFAULT_GHOST_OPACITY,
    };
  } else if (typeof matMeta['barocad:isolate'] === 'string') {
    try {
      const parsed = JSON.parse(matMeta['barocad:isolate']);
      if (Array.isArray(parsed?.targets) && parsed.targets.length > 0) {
        isolate = {
          targets: parsed.targets.filter((t) => typeof t === 'string'),
          ghostOpacity: overrides.ghostOpacity ?? (Number.isFinite(parsed.ghostOpacity) ? parsed.ghostOpacity : DEFAULT_GHOST_OPACITY),
        };
      }
    } catch { /* ignore malformed metadata */ }
  }
  const floor = overrides.floor
    ?? compiled.render?.floor
    ?? (ALLOWED_FLOOR_MODES.includes(matMeta['barocad:floor']) ? matMeta['barocad:floor'] : undefined);
  let callouts = Array.isArray(overrides.callouts)
    ? [...overrides.callouts]
    : (Array.isArray(compiled.callouts) && compiled.callouts.length > 0 ? [...compiled.callouts] : []);
  if (!Array.isArray(overrides.callouts) && callouts.length === 0 && typeof matMeta['barocad:callouts'] === 'string') {
    try {
      const parsed = JSON.parse(matMeta['barocad:callouts']);
      if (Array.isArray(parsed)) callouts = parsed;
    } catch { /* ignore malformed metadata */ }
  }
  if (isolate && isolate.targets.length > 0 && Array.isArray(overrides.sceneBodies) && overrides.sceneBodies.length > 0) {
    const res = resolveIsolateTargetsAgainstBodies(isolate.targets, overrides.sceneBodies);
    isolate = res.targets.length > 0 ? { ...isolate, targets: res.targets } : null;
  }
  return {
    ...(isolate && isolate.targets.length > 0 ? { isolate } : {}),
    ...(floor ? { floor } : {}),
    ...(callouts.length > 0 ? { callouts } : {}),
  };
}
