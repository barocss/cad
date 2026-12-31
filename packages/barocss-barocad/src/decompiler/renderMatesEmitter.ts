import { bodyKey, type StudioDoc } from '@barocss/cad-model/doc';
import { UNIT_SPECS } from '../expr.js';
import { emitDecompiledTours } from '../compiler/tourBuilder.js';
import { getCompiledSpecVersion } from '../compiler/versionAndParamOrder.js';
import { fmtNum, fmtVec3 } from './transformFolding.js';

export function emitDecompiledSpecVersionHeader(
  doc: StudioDoc,
  lines: string[],
  explicitSpecVersion?: string,
): void {
  const ver = explicitSpecVersion ?? getCompiledSpecVersion(doc);
  if (ver) {
    lines.push(`version ${ver}`);
    lines.push('');
  }
}

export function emitDecompiledParams(
  doc: StudioDoc,
  lines: string[],
): Record<string, number> {
  const params: Record<string, number> = {};
  if (doc.parameters) {
    const paramEntries = Object.entries(doc.parameters).filter(
      ([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'number' && Number.isFinite(v),
    );
    for (const [k, v] of paramEntries) {
      params[k] = v;
      const meta = doc.parameterMeta?.[k];
      const unitScale = meta?.unit ? (UNIT_SPECS.get(meta.unit)?.scale ?? 1) : 1;
      const parts = [`param ${k} = ${fmtNum(v / unitScale)}`];
      if (
        meta &&
        typeof meta.min === 'number' &&
        typeof meta.max === 'number' &&
        Number.isFinite(meta.min) &&
        Number.isFinite(meta.max) &&
        meta.min <= meta.max
      ) {
        const effMin = Math.min(meta.min, v);
        const effMax = Math.max(meta.max, v);
        parts.push(`[${fmtNum(effMin / unitScale)}..${fmtNum(effMax / unitScale)}]`);
      }
      if (meta?.dimensionType) {
        parts.push(`type=${meta.dimensionType}`);
      }
      if (meta?.unit) {
        parts.push(`unit=${meta.unit}`);
      }
      if (meta?.label) {
        const escapedLabel = meta.label.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        parts.push(`label="${escapedLabel}"`);
      }
      lines.push(parts.join(' '));
    }
    if (paramEntries.length > 0) lines.push('');
  }
  return params;
}

export function emitDecompiledMaterialsAndRender(
  doc: StudioDoc,
  lines: string[],
): Map<string, string> {
  const materialByKey = new Map<string, string>();
  if (!doc.render) return materialByKey;

  const matMeta = doc.render.materials ?? {};
  const faceMatDefPrefix = 'barocad:faceMatDef:';
  const reservedMatNames = new Set<string>();
  for (const mk of Object.keys(matMeta)) {
    if (mk.startsWith(faceMatDefPrefix)) {
      reservedMatNames.add(mk.slice(faceMatDefPrefix.length));
    }
  }
  const matDedupe = new Map<string, string>();
  const emittedMatNames = new Set<string>();
  let matSeq = 1;
  if (doc.render.appearances) {
    for (const [bKey, app] of Object.entries(doc.render.appearances)) {
      if (!app || typeof app.color !== 'string') continue;
      const cc = typeof app.clearcoat === 'number' && Number.isFinite(app.clearcoat) ? app.clearcoat : undefined;
      const rawCcr = matMeta[`barocad:clearcoatRoughness:${bKey}`];
      const ccrNum = rawCcr !== undefined ? Number(rawCcr) : NaN;
      const ccr = Number.isFinite(ccrNum) && ccrNum >= 0.02 && ccrNum <= 1 ? ccrNum : undefined;
      const tr = typeof app.transmission === 'number' && Number.isFinite(app.transmission) ? app.transmission : undefined;
      const ior = typeof app.ior === 'number' && Number.isFinite(app.ior) ? app.ior : undefined;
      const film = typeof app.film === 'number' && Number.isFinite(app.film) ? app.film : undefined;
      const finish = typeof app.finish?.kind === 'string' && app.finish.kind.length > 0 ? app.finish.kind : undefined;
      const fScale = finish && typeof app.finish?.scale === 'number' && Number.isFinite(app.finish.scale) && app.finish.scale > 0 ? app.finish.scale : undefined;
      const fStrength = finish && typeof app.finish?.strength === 'number' && Number.isFinite(app.finish.strength) ? app.finish.strength : undefined;
      const fAxisVec = finish && Array.isArray(app.finish?.axis) && app.finish.axis.length === 3 ? app.finish.axis : undefined;
      const fAxis = fAxisVec
        ? (Math.abs(fAxisVec[0]) > 0.99 ? 'x' : Math.abs(fAxisVec[1]) > 0.99 ? 'y' : Math.abs(fAxisVec[2]) > 0.99 ? 'z' : undefined)
        : undefined;
      const fBrushDir = finish && (app.finish?.brushDir === 'u' || app.finish?.brushDir === 'v') ? app.finish.brushDir : undefined;
      const fMapping = finish && (app.finish?.mapping === 'radial' || app.finish?.mapping === 'triplanar' || app.finish?.mapping === 'axis') ? app.finish.mapping : undefined;
      const emissive = typeof matMeta[`barocad:emissive:${bKey}`] === 'string'
        ? matMeta[`barocad:emissive:${bKey}`]
        : undefined;
      const rawEmStr = matMeta[`barocad:emissiveStrength:${bKey}`];
      const emStrNum = emissive && rawEmStr !== undefined ? Number(rawEmStr) : NaN;
      const emissiveStrength = Number.isFinite(emStrNum) && emStrNum >= 0 && emStrNum <= 20 ? emStrNum : undefined;
      const rawCut = matMeta[`barocad:alphaCutoff:${bKey}`];
      const cutNum = rawCut !== undefined ? Number(rawCut) : NaN;
      const openArea = Number.isFinite(cutNum) && cutNum > 0 && cutNum <= 0.85 ? cutNum : undefined;
      const sig = `${app.color}|${fmtNum(app.metallic)}|${fmtNum(app.roughness)}|${fmtNum(app.opacity)}|${cc !== undefined ? fmtNum(cc) : ''}|${ccr !== undefined ? fmtNum(ccr) : ''}|${tr !== undefined ? fmtNum(tr) : ''}|${ior !== undefined ? fmtNum(ior) : ''}|${film !== undefined ? fmtNum(film) : ''}|${emissive ?? ''}|${emissiveStrength !== undefined ? fmtNum(emissiveStrength) : ''}|${finish ?? ''}|${fScale !== undefined ? fmtNum(fScale) : ''}|${fStrength !== undefined ? fmtNum(fStrength) : ''}|${fAxis ?? ''}|${fBrushDir ?? ''}|${fMapping ?? ''}|${openArea !== undefined ? fmtNum(openArea) : ''}`;
      let matName = matDedupe.get(sig);
      if (!matName) {
        while (reservedMatNames.has(`mat_${matSeq}`) || emittedMatNames.has(`mat_${matSeq}`)) matSeq++;
        matName = `mat_${matSeq++}`;
        matDedupe.set(sig, matName);
        emittedMatNames.add(matName);
        const opacityArg = app.opacity < 0.999 ? ` opacity=${fmtNum(app.opacity)}` : '';
        const clearcoatArg = `${cc !== undefined ? ` clearcoat=${fmtNum(cc)}` : ''}${ccr !== undefined ? ` clearcoat_roughness=${fmtNum(ccr)}` : ''}`;
        const trArg = tr !== undefined ? ` transmission=${fmtNum(tr)}` : '';
        const iorArg = ior !== undefined ? ` ior=${fmtNum(ior)}` : '';
        const filmArg = film !== undefined ? ` film=${fmtNum(film)}` : '';
        const emissiveArg = emissive ? ` emissive="${emissive}"${emissiveStrength !== undefined ? ` emissive_strength=${fmtNum(emissiveStrength)}` : ''}` : '';
        const finishArg = finish
          ? ` finish=${finish}${fScale !== undefined ? ` finish_scale=${fmtNum(fScale)}` : ''}${fStrength !== undefined ? ` finish_strength=${fmtNum(fStrength)}` : ''}${fAxis ? ` finish_axis=${fAxis}` : ''}${fBrushDir ? ` brush_dir=${fBrushDir}` : ''}${fMapping ? ` mapping=${fMapping}` : ''}`
          : '';
        const openAreaArg = openArea !== undefined ? ` open_area=${fmtNum(openArea)}` : '';
        lines.push(
          `material ${matName} base="${app.color}" metalness=${fmtNum(app.metallic)} roughness=${fmtNum(app.roughness)}${opacityArg}${clearcoatArg}${trArg}${iorArg}${filmArg}${emissiveArg}${finishArg}${openAreaArg}`,
        );
      }
      materialByKey.set(bKey, matName);
    }
  }
  let emittedFaceMat = false;
  for (const [mk, mv] of Object.entries(matMeta)) {
    if (!mk.startsWith(faceMatDefPrefix) || typeof mv !== 'string') continue;
    const matName = mk.slice(faceMatDefPrefix.length);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(matName) || emittedMatNames.has(matName)) continue;
    try {
      const def = JSON.parse(mv) as {
        base?: unknown;
        metalness?: unknown;
        roughness?: unknown;
        opacity?: unknown;
        clearcoat?: unknown;
        clearcoat_roughness?: unknown;
        transmission?: unknown;
        ior?: unknown;
        film?: unknown;
        emissive?: unknown;
        emissive_strength?: unknown;
        finish?: unknown;
        finish_scale?: unknown;
        finish_strength?: unknown;
        finish_axis?: unknown;
        brush_dir?: unknown;
        mapping?: unknown;
        open_area?: unknown;
      };
      if (typeof def.base !== 'string') continue;
      const parts = [`material ${matName} base="${def.base}"`];
      if (typeof def.metalness === 'number' && Number.isFinite(def.metalness)) parts.push(`metalness=${fmtNum(def.metalness)}`);
      if (typeof def.roughness === 'number' && Number.isFinite(def.roughness)) parts.push(`roughness=${fmtNum(def.roughness)}`);
      if (typeof def.opacity === 'number' && Number.isFinite(def.opacity) && def.opacity < 0.999) parts.push(`opacity=${fmtNum(def.opacity)}`);
      if (typeof def.clearcoat === 'number' && Number.isFinite(def.clearcoat)) parts.push(`clearcoat=${fmtNum(def.clearcoat)}`);
      if (typeof def.clearcoat_roughness === 'number' && Number.isFinite(def.clearcoat_roughness) && def.clearcoat_roughness >= 0.02 && def.clearcoat_roughness <= 1) {
        parts.push(`clearcoat_roughness=${fmtNum(def.clearcoat_roughness)}`);
      }
      if (typeof def.transmission === 'number' && Number.isFinite(def.transmission)) parts.push(`transmission=${fmtNum(def.transmission)}`);
      if (typeof def.ior === 'number' && Number.isFinite(def.ior)) parts.push(`ior=${fmtNum(def.ior)}`);
      if (typeof def.film === 'number' && Number.isFinite(def.film)) parts.push(`film=${fmtNum(def.film)}`);
      if (typeof def.emissive === 'string') {
        parts.push(`emissive="${def.emissive}"`);
        if (typeof def.emissive_strength === 'number' && Number.isFinite(def.emissive_strength) && def.emissive_strength >= 0 && def.emissive_strength <= 20) {
          parts.push(`emissive_strength=${fmtNum(def.emissive_strength)}`);
        }
      }
      if (typeof def.finish === 'string' && def.finish.length > 0 && def.finish !== 'none') {
        parts.push(`finish=${def.finish}`);
        if (typeof def.finish_scale === 'number' && Number.isFinite(def.finish_scale) && def.finish_scale > 0) parts.push(`finish_scale=${fmtNum(def.finish_scale)}`);
        if (typeof def.finish_strength === 'number' && Number.isFinite(def.finish_strength)) parts.push(`finish_strength=${fmtNum(def.finish_strength)}`);
        if (def.finish_axis === 'x' || def.finish_axis === 'y' || def.finish_axis === 'z') parts.push(`finish_axis=${def.finish_axis}`);
        if (def.brush_dir === 'u' || def.brush_dir === 'v') parts.push(`brush_dir=${def.brush_dir}`);
        if (def.mapping === 'radial' || def.mapping === 'triplanar' || def.mapping === 'axis') parts.push(`mapping=${def.mapping}`);
      }
      if (typeof def.open_area === 'number' && Number.isFinite(def.open_area) && def.open_area > 0 && def.open_area <= 0.85) {
        parts.push(`open_area=${fmtNum(def.open_area)}`);
      }
      lines.push(parts.join(' '));
      emittedMatNames.add(matName);
      emittedFaceMat = true;
    } catch {
      // Ignore malformed metadata entry
    }
  }
  if (matDedupe.size > 0 || emittedFaceMat) lines.push('');

  if (matMeta['barocad:syntheticRender'] === 'true') {
    emitCalloutsFromMeta(matMeta, lines);
    return materialByKey;
  }

  const renderBlock: string[] = [];
  if (typeof matMeta['barocad:look'] === 'string' && matMeta['barocad:look'].length > 0) {
    renderBlock.push(`  look ${matMeta['barocad:look']}`);
  }
  if (doc.render.environment) {
    const env = doc.render.environment;
    if (typeof env.exposure === 'number' && Number.isFinite(env.exposure)) {
      renderBlock.push(`  exposure ${fmtNum(env.exposure)}`);
    }
    if (typeof matMeta['barocad:rim'] === 'string' && Number.isFinite(Number(matMeta['barocad:rim']))) {
      renderBlock.push(`  rim ${fmtNum(Number(matMeta['barocad:rim']))}`);
    }
    if (typeof env.top === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(env.top)) {
      renderBlock.push(`  background "${env.top}"`);
    }
    if (typeof env.ground === 'boolean') {
      renderBlock.push(`  ground_shadow ${env.ground ? 'true' : 'false'}`);
    }
  }
  if (doc.render.defaultAppearance && typeof doc.render.defaultAppearance.roughness === 'number') {
    renderBlock.push(`  roughness ${fmtNum(doc.render.defaultAppearance.roughness)}`);
  }
  if (typeof matMeta['barocad:camera'] === 'string' && matMeta['barocad:camera'].length > 0) {
    const camParts = [`  camera ${matMeta['barocad:camera']}`];
    if (typeof matMeta['barocad:cameraPos'] === 'string') {
      const p = matMeta['barocad:cameraPos'].split(',').map(Number);
      if (p.length === 3 && p.every(Number.isFinite)) camParts.push(`pos=${fmtVec3([p[0], p[1], p[2]])}`);
    }
    if (typeof matMeta['barocad:cameraTarget'] === 'string') {
      const t = matMeta['barocad:cameraTarget'].split(',').map(Number);
      if (t.length === 3 && t.every(Number.isFinite)) camParts.push(`target=${fmtVec3([t[0], t[1], t[2]])}`);
    }
    renderBlock.push(camParts.join(' '));
  }
  if (doc.render.camera && typeof doc.render.camera.fovY === 'number' && Number.isFinite(doc.render.camera.fovY)) {
    renderBlock.push(`  fov ${fmtNum(doc.render.camera.fovY)}`);
  }
  if (doc.sectionViews && doc.sectionViews.length > 0) {
    const secPlane = doc.sectionViews[0]?.planes?.[0];
    if (secPlane && Number.isFinite(secPlane.offset)) {
      const secAxis = secPlane.axis
        ?? (Math.abs(secPlane.normal[0]) > 0.5 ? 'x' : Math.abs(secPlane.normal[1]) > 0.5 ? 'y' : 'z');
      const flipArg = matMeta['barocad:sectionFlip'] === 'true' ? ' flip=true' : '';
      const outHex = typeof matMeta['barocad:sectionOutline'] === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(matMeta['barocad:sectionOutline'])
        ? ` outline="${matMeta['barocad:sectionOutline']}"`
        : '';
      const outW = typeof matMeta['barocad:sectionOutlineWidth'] === 'string' ? Number(matMeta['barocad:sectionOutlineWidth']) : NaN;
      const outWArg = Number.isFinite(outW) && outW >= 0.5 && outW <= 8 ? ` outline_width=${fmtNum(outW)}` : '';
      renderBlock.push(`  section ${secAxis} offset=${fmtNum(secPlane.offset)}${flipArg}${outHex}${outWArg}`);
    }
  }
  if (typeof matMeta['barocad:isolate'] === 'string') {
    try {
      const iso = JSON.parse(matMeta['barocad:isolate']) as { targets?: unknown; ghostOpacity?: unknown };
      if (Array.isArray(iso.targets) && iso.targets.length > 0 && iso.targets.every((t): t is string => typeof t === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(t))) {
        const tgtArg = iso.targets.length === 1 ? iso.targets[0] : `[${iso.targets.join(', ')}]`;
        const goArg = typeof iso.ghostOpacity === 'number' && Number.isFinite(iso.ghostOpacity) && iso.ghostOpacity >= 0.02 && iso.ghostOpacity <= 0.6
          ? ` ghost_opacity=${fmtNum(iso.ghostOpacity)}`
          : '';
        renderBlock.push(`  isolate ${tgtArg}${goArg}`);
      }
    } catch {
      // Ignore malformed metadata entry
    }
  }
  if (matMeta['barocad:floor'] === 'solid' || matMeta['barocad:floor'] === 'dots' || matMeta['barocad:floor'] === 'none') {
    renderBlock.push(`  floor ${matMeta['barocad:floor']}`);
  }
  if (doc.render.animation?.turntable || typeof matMeta['barocad:turntable'] === 'string') {
    const enabled = typeof matMeta['barocad:turntable'] === 'string'
      ? matMeta['barocad:turntable'] === 'true'
      : Boolean(doc.render.animation?.turntable);
    const secRaw = typeof matMeta['barocad:turntableSeconds'] === 'string'
      ? Number(matMeta['barocad:turntableSeconds'])
      : doc.render.animation?.duration;
    const secArg = typeof secRaw === 'number' && Number.isFinite(secRaw) && secRaw >= 1 && secRaw <= 60
      ? ` seconds=${fmtNum(secRaw)}`
      : '';
    renderBlock.push(`  turntable ${enabled ? 'true' : 'false'}${secArg}`);
  }
  if (typeof matMeta['barocad:output'] === 'string' && matMeta['barocad:output'].length > 0) {
    const [res, fmt] = matMeta['barocad:output'].split(':');
    if (res) {
      renderBlock.push(`  output ${res}${fmt ? ` format=${fmt}` : ''}`);
    }
  }
  if (typeof matMeta['barocad:edgeBevelMm'] === 'string') {
    const eb = Number(matMeta['barocad:edgeBevelMm']);
    if (Number.isFinite(eb) && eb >= 0 && eb <= 1.5) {
      renderBlock.push(`  edge_bevel ${fmtNum(eb)}`);
    }
  }
  if (renderBlock.length > 0) {
    lines.push('render:');
    lines.push(...renderBlock);
    lines.push('');
  }
  emitCalloutsFromMeta(matMeta, lines);

  return materialByKey;
}

export function emitDecompiledToursSection(
  doc: StudioDoc,
  bodyIdOfNode: ReadonlyMap<number, string>,
  usedIds: ReadonlySet<string>,
  partPrefixToBodyId: ReadonlyMap<string, string>,
  partPrefixToBodyIds: ReadonlyMap<string, readonly string[]>,
  lines: string[],
): void {
  const matMeta = doc.render?.materials;
  if (!matMeta || typeof matMeta['barocad:tours'] !== 'string') return;
  const origNameToEmitted = new Map<string, string>();
  if (doc.bodies && doc.nodes) {
    const sides = ['solid', 'negative', 'positive'] as const;
    for (const [nodeIdx, emittedId] of bodyIdOfNode) {
      if (nodeIdx < 0 || nodeIdx >= doc.nodes.length) continue;
      for (const side of sides) {
        const bKey = bodyKey({ node: nodeIdx, side }, doc.nodes);
        const origName = doc.bodies[bKey]?.name;
        if (origName && !origNameToEmitted.has(origName)) {
          origNameToEmitted.set(origName, emittedId);
        }
      }
    }
  }
  const remapIsolateTarget = (raw: string): readonly string[] => {
    const trimmed = raw.trim();
    const direct = origNameToEmitted.get(trimmed);
    if (direct) return [direct];
    if (usedIds.has(trimmed)) return [trimmed];
    const multi = partPrefixToBodyIds.get(trimmed);
    if (multi && multi.length > 0) {
      return multi.every((id) => id.startsWith(`${trimmed}_`) || id.startsWith(`${trimmed}.`))
        ? [trimmed]
        : multi;
    }
    const single = partPrefixToBodyId.get(trimmed);
    if (single) return [single];
    const sanitized = trimmed.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (sanitized && usedIds.has(sanitized)) return [sanitized];
    if (!trimmed.includes('.')) {
      const suffixHits: string[] = [];
      for (const [origName, emittedId] of origNameToEmitted) {
        if (origName.endsWith(`.${trimmed}`)) suffixHits.push(emittedId);
      }
      if (suffixHits.length === 1) return [suffixHits[0]];
    }
    return [trimmed];
  };
  const tourLines: string[] = [];
  emitDecompiledTours(matMeta, tourLines, doc.parameterMeta, remapIsolateTarget);
  if (tourLines.length > 0) {
    lines.push('');
    lines.push(...tourLines);
  }
}

function emitCalloutsFromMeta(matMeta: Readonly<Record<string, string>>, lines: string[]): void {
  const raw = matMeta['barocad:callouts'];
  if (typeof raw !== 'string') return;
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list) || list.length === 0) return;
    let emitted = false;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const c = item as { label?: unknown; at?: unknown; offset?: unknown; color?: unknown };
      if (typeof c.label !== 'string' || !c.label.trim()) continue;
      if (!Array.isArray(c.at) || c.at.length !== 3 || !c.at.every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
      const esc = c.label.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const parts = [`callout "${esc}" at=${fmtVec3([c.at[0], c.at[1], c.at[2]])}`];
      if (Array.isArray(c.offset) && c.offset.length === 3 && c.offset.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        parts.push(`offset=${fmtVec3([c.offset[0], c.offset[1], c.offset[2]])}`);
      }
      if (typeof c.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c.color)) {
        parts.push(`color="${c.color}"`);
      }
      lines.push(parts.join(' '));
      emitted = true;
    }
    if (emitted) lines.push('');
  } catch {
    // Ignore malformed metadata entry
  }
}

export function emitDecompiledFacePaints(
  doc: StudioDoc,
  bodyIdOfNode: ReadonlyMap<number, string>,
  lines: string[],
  forcedFaceMaterialsByKey?: ReadonlyMap<string, ReadonlyMap<string, string>>,
): void {
  if (!doc.bodies || !doc.nodes) return;
  const matMeta = doc.render?.materials ?? {};
  const emittedKeys = new Set<string>();
  const paintLines: string[] = [];
  const candidateSides = ['solid', 'negative', 'positive'] as const;
  for (const [nodeIdx, bodyId] of bodyIdOfNode) {
    if (nodeIdx < 0 || nodeIdx >= doc.nodes.length) continue;
    for (const side of candidateSides) {
      const bKey = bodyKey({ node: nodeIdx, side }, doc.nodes);
      if (emittedKeys.has(bKey)) continue;
      const faces = doc.bodies[bKey]?.faces;
      if (!faces) continue;
      const entries = Object.entries(faces);
      if (entries.length === 0) continue;
      emittedKeys.add(bKey);
      const forcedForKey = forcedFaceMaterialsByKey?.get(bKey);
      const groups = new Map<string, { paintArg: string; faces: string[] }>();
      for (const [fName, hex] of entries) {
        const metaKey = `barocad:faceMaterial:${bKey}:${fName}`;
        const matName = forcedForKey?.get(fName)
          ?? (typeof matMeta[metaKey] === 'string' ? matMeta[metaKey] : undefined);
        const validMat = matName && /^[A-Za-z_][A-Za-z0-9_]*$/.test(matName) ? matName : undefined;
        const gKey = validMat ? `mat:${validMat}` : `col:${hex.toLowerCase()}`;
        const paintArg = validMat ? `material=${validMat}` : `color="${hex.toLowerCase()}"`;
        let g = groups.get(gKey);
        if (!g) {
          g = { paintArg, faces: [] };
          groups.set(gKey, g);
        }
        g.faces.push(fName);
      }
      const rawBodyName = (side === 'negative' || side === 'positive') ? doc.bodies[bKey]?.name : undefined;
      const effectiveBodyId = rawBodyName
        ? (rawBodyName.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || bodyId)
        : bodyId;
      for (const g of groups.values()) {
        const targetArg = g.faces.length === 1
          ? `face=${JSON.stringify(g.faces[0])}`
          : `faces=[${g.faces.map((f) => JSON.stringify(f)).join(', ')}]`;
        paintLines.push(`paint_face ${effectiveBodyId} ${targetArg} ${g.paintArg}`);
      }
    }
  }
  if (paintLines.length > 0) {
    lines.push(...paintLines);
  }
}

export function emitDecompiledMates(
  doc: StudioDoc,
  usedIds: ReadonlySet<string>,
  partPrefixToBodyId: ReadonlyMap<string, string>,
  lines: string[],
): void {
  if (!doc.mates || doc.mates.length === 0) return;
  const resolvePartId = (raw: string): string | undefined => {
    if (usedIds.has(raw)) return raw;
    const mapped = partPrefixToBodyId.get(raw);
    if (mapped) return mapped;
    const sanitized = raw
      .trim()
      .replace(/[^A-Za-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (sanitized && usedIds.has(sanitized)) return sanitized;
    return undefined;
  };
  const mateLines: string[] = [];
  for (const m of doc.mates) {
    const partA = resolvePartId(m.a.part);
    const partB = resolvePartId(m.b.part);
    if (!partA || !partB || partA === partB) continue;
    const barocadKind = m.expressions?.barocadKind
      ?? (m.kind === 'fastened'
        ? 'fastened'
        : m.kind === 'cylindrical'
          ? 'cylindrical'
          : m.kind === 'gear'
            ? 'gear'
            : m.kind === 'concentric'
              ? 'revolute'
              : 'slider');
    const parts = [`mate ${m.id} ${barocadKind} ${partA} ${partB}`];
    if (barocadKind === 'gear') {
      const rawRatio = m.expressions?.ratio !== undefined
        ? Number(m.expressions.ratio)
        : m.ratio !== undefined
          ? (m.reverse ? 1 : -1) * m.ratio
          : undefined;
      if (rawRatio !== undefined && Number.isFinite(rawRatio) && Math.abs(rawRatio) > 1e-9) {
        parts.push(`ratio=${fmtNum(rawRatio)}`);
      }
    }
    const axisMatch = m.a.face.match(/^axis:(x|y|z)$/);
    if (axisMatch) parts.push(`axis=${axisMatch[1]}`);
    if (m.a.at?.offset) parts.push(`at=${fmtVec3(m.a.at.offset)}`);
    if (m.expressions?.limitsMin !== undefined && m.expressions?.limitsMax !== undefined) {
      parts.push(`limits=[${fmtNum(Number(m.expressions.limitsMin))}, ${fmtNum(Number(m.expressions.limitsMax))}]`);
    }
    if (m.expressions?.effort !== undefined) {
      parts.push(`effort=${fmtNum(Number(m.expressions.effort))}`);
    }
    if (m.expressions?.velocity !== undefined) {
      parts.push(`velocity=${fmtNum(Number(m.expressions.velocity))}`);
    }
    if (m.expressions?.damping !== undefined) {
      parts.push(`damping=${fmtNum(Number(m.expressions.damping))}`);
    }
    mateLines.push(parts.join(' '));
  }
  if (mateLines.length > 0) {
    lines.push('');
    lines.push(...mateLines);
  }
}

const letVarsByDoc = new WeakMap<StudioDoc, Readonly<Record<string, number>>>();

const BUILTIN_CHECK_IDENTS: ReadonlySet<string> = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan2', 'sqrt', 'pow', 'abs', 'min', 'max',
  'floor', 'ceil', 'round', 'rad', 'deg', 'PI',
  'clearance', 'interference', 'min_wall',
  'floating_parts', 'max_air_gap', 'min_z', 'grounded',
  'true', 'false',
]);

const CASE_INSENSITIVE_CHECK_IDENTS: ReadonlySet<string> = new Set([
  'clearance', 'interference', 'min_wall',
  'floating_parts', 'max_air_gap', 'min_z', 'grounded',
  'true', 'false',
]);

function isBuiltinCheckIdent(name: string): boolean {
  return BUILTIN_CHECK_IDENTS.has(name) || CASE_INSENSITIVE_CHECK_IDENTS.has(name.toLowerCase());
}

/** Records evaluated top-level `let` variables so mixed `check` expressions round-trip cleanly (#5655). */
export function registerCompiledLetVars(
  doc: StudioDoc,
  letVars: Readonly<Record<string, number>>,
): void {
  if (Object.keys(letVars).length > 0) {
    letVarsByDoc.set(doc, { ...letVars });
  }
}

function fmtCheckNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const clean = Object.is(n, -0) ? 0 : n;
  const rounded = Math.round(clean * 1e6) / 1e6;
  return Math.abs(clean - rounded) <= 1e-12 ? String(rounded) : String(clean);
}

function splitTopLevelComparison(expr: string): [string, string, string] | null {
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0) {
      const two = expr.slice(i, i + 2);
      if (two === '<=' || two === '>=' || two === '==' || two === '!=') {
        return [expr.slice(0, i).trim(), two, expr.slice(i + 2).trim()];
      }
      if (ch === '<' || ch === '>') {
        return [expr.slice(0, i).trim(), ch, expr.slice(i + 1).trim()];
      }
    }
  }
  return null;
}

function hasUndeclaredCheckIdent(side: string, declaredParams: ReadonlySet<string>): boolean {
  const re = /\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(side)) !== null) {
    const name = m[1];
    if (isBuiltinCheckIdent(name) || declaredParams.has(name)) continue;
    return true;
  }
  return false;
}

function substituteLetVarsOutsideAssemblyCalls(
  expr: string,
  letVars: Readonly<Record<string, number>>,
  declaredParams: ReadonlySet<string>,
): string {
  // Mask clearance(...), interference(...), and min_wall(...) spans so body/part names inside them stay untouched.
  const masked: string[] = [];
  const placeholderExpr = expr.replace(
    /\b(clearance|interference|min_wall)\s*\([^()]*\)/gi,
    (full) => {
      const idx = masked.length;
      masked.push(full);
      return `__ASM_CALL_${idx}__`;
    },
  );
  const replaced = placeholderExpr.replace(/\b([A-Za-z_][A-Za-z0-9_]*)\b(\s*\()?/g, (full, name: string, openParen: string | undefined) => {
    if (openParen || isBuiltinCheckIdent(name) || declaredParams.has(name) || name.startsWith('__ASM_CALL_')) {
      return full;
    }
    if (Object.hasOwn(letVars, name) && Number.isFinite(letVars[name])) {
      return fmtCheckNumber(letVars[name]);
    }
    return full;
  });
  return replaced.replace(/__ASM_CALL_(\d+)__/g, (_m, idx: string) => masked[Number(idx)] ?? _m);
}

export function emitDecompiledChecks(
  doc: StudioDoc,
  lines: string[],
  usedIds?: ReadonlySet<string>,
  partPrefixToBodyId?: ReadonlyMap<string, string>,
  partPrefixToBodyIds?: ReadonlyMap<string, readonly string[]>,
): void {
  if (!doc.checks || doc.checks.length === 0) return;
  const declaredParams = new Set(Object.keys(doc.parameters ?? {}));
  const letVars = letVarsByDoc.get(doc) ?? {};
  const resolveRefs = (raw: string): readonly string[] => {
    const trimmed = raw.trim();
    if (usedIds?.has(trimmed)) return [trimmed];
    const multi = partPrefixToBodyIds?.get(trimmed);
    if (multi && multi.length > 0) return multi;
    const mapped = partPrefixToBodyId?.get(trimmed);
    if (mapped) return [mapped];
    const sanitized = trimmed
      .replace(/[^A-Za-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (sanitized && usedIds?.has(sanitized)) return [sanitized];
    return [trimmed];
  };
  const remapAssemblyCalls = (expr: string): string =>
    expr
      .replace(/\bmin_wall\s*\(\s*([^,()]+?)\s*\)/gi, (_m, a: string) => {
        const refsA = resolveRefs(a);
        if (refsA.length <= 1) return `min_wall(${refsA[0]})`;
        return refsA.reduce((acc, ra) => (acc ? `min(${acc}, min_wall(${ra}))` : `min_wall(${ra})`), '');
      })
      .replace(/\b(clearance|interference)\s*\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*\)/gi, (_m, fn: string, a: string, b: string) => {
        const fnLower = fn.toLowerCase();
        const refsA = resolveRefs(a);
        const refsB = resolveRefs(b);
        const pairs: [string, string][] = [];
        for (const ra of refsA) {
          for (const rb of refsB) {
            if (ra !== rb) pairs.push([ra, rb]);
          }
        }
        if (pairs.length === 0) return `${fnLower}(${refsA[0]}, ${refsB[0]})`;
        if (pairs.length === 1) return `${fnLower}(${pairs[0][0]}, ${pairs[0][1]})`;
        if (fnLower === 'clearance') {
          return pairs.reduce((acc, [ra, rb]) => (acc ? `min(${acc}, clearance(${ra}, ${rb}))` : `clearance(${ra}, ${rb})`), '');
        }
        return `(${pairs.map(([ra, rb]) => `interference(${ra}, ${rb})`).join(' + ')})`;
      });
  const asmCallRe = /\b(clearance|interference|min_wall)\s*\(/i;
  const symbolicAsmQueryRe = /\b(floating_parts|max_air_gap|min_z|grounded)(?![A-Za-z0-9_.])/i;
  const formatSide = (sideRaw: string, sideVal: number | undefined): string => {
    if (asmCallRe.test(sideRaw) || symbolicAsmQueryRe.test(sideRaw)) {
      const sub = Object.keys(letVars).length > 0
        ? substituteLetVarsOutsideAssemblyCalls(sideRaw, letVars, declaredParams)
        : sideRaw;
      return remapAssemblyCalls(sub);
    }
    if (hasUndeclaredCheckIdent(sideRaw, declaredParams) && typeof sideVal === 'number' && Number.isFinite(sideVal)) {
      return fmtCheckNumber(sideVal);
    }
    return Object.keys(letVars).length > 0
      ? substituteLetVarsOutsideAssemblyCalls(sideRaw, letVars, declaredParams)
      : sideRaw;
  };
  const checkLines: string[] = [];
  for (const chk of doc.checks) {
    if (typeof chk.expr === 'string' && chk.expr.trim().length > 0) {
      let expr = chk.expr.trim();
      const cmp = splitTopLevelComparison(expr);
      if (cmp) {
        const [lhsRaw, op, rhsRaw] = cmp;
        expr = `${formatSide(lhsRaw, chk.lhs)} ${op} ${formatSide(rhsRaw, chk.rhs)}`;
      } else if (asmCallRe.test(expr)) {
        if (Object.keys(letVars).length > 0) {
          expr = substituteLetVarsOutsideAssemblyCalls(expr, letVars, declaredParams);
        }
        expr = remapAssemblyCalls(expr);
      }
      checkLines.push(`check ${expr}`);
    }
  }
  if (checkLines.length > 0) {
    lines.push('');
    lines.push(...checkLines);
  }
}

export function emitDecompiledSimulationStudy(
  doc: StudioDoc,
  lines: string[],
): void {
  if (doc.barocadStudies && doc.barocadStudies.length > 0) {
    for (const st of doc.barocadStudies) {
      const studyLines: string[] = [];
      if (st.material) studyLines.push(`  material ${st.material}`);
      for (const fix of st.fixes) {
        studyLines.push(`  fix ${fix}`);
      }
      for (const ld of st.loads) {
        const dirArg = ld.dir ? ` dir=${fmtVec3([ld.dir[0], ld.dir[1], ld.dir[2]])}` : '';
        studyLines.push(`  load ${fmtNum(ld.forceN)} on ${ld.on}${dirArg}`);
      }
      if (studyLines.length > 0) {
        lines.push('');
        lines.push(`study ${st.name}:`);
        lines.push(...studyLines);
      }
    }
    return;
  }
  if (!doc.simulation) return;
  const sim = doc.simulation;
  const matMap: Record<string, string> = {
    'steel-a36': 'steel',
    'stainless-304': 'steel',
    'aluminum-6061': 'aluminum',
    'titanium-ti6al4v': 'titanium',
    abs: 'abs',
  };
  const validFaces = new Set(['top', 'bottom', 'front', 'back', 'left', 'right']);
  const studyLines: string[] = [];
  if (matMap[sim.material]) studyLines.push(`  material ${matMap[sim.material]}`);
  for (const fix of sim.fixedFaces) {
    if (validFaces.has(fix.face)) studyLines.push(`  fix ${fix.face}`);
  }
  const dirVecMap: Record<string, [number, number, number]> = {
    '+x': [1, 0, 0],
    '-x': [-1, 0, 0],
    '+y': [0, 1, 0],
    '-y': [0, -1, 0],
    '+z': [0, 0, 1],
    '-z': [0, 0, -1],
  };
  for (const ld of sim.loads) {
    if (validFaces.has(ld.target.face) && Number.isFinite(ld.magnitudeN) && ld.magnitudeN > 0) {
      const dirVec = dirVecMap[ld.direction];
      const dirArg = dirVec ? ` dir=${fmtVec3(dirVec)}` : '';
      studyLines.push(`  load ${fmtNum(ld.magnitudeN)} on ${ld.target.face}${dirArg}`);
    }
  }
  if (studyLines.length > 0) {
    lines.push('');
    lines.push('study primary:');
    lines.push(...studyLines);
  }
}
