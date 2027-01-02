import { parseCommandHead, parsePrepositionIdTail, type ParsedCommandHead } from './astDispatch.js';
import { finalizeModifierBody as finalizeSheetModifier, splitTargetAndAsAlias } from './builderSharedHelpers.js';
import { assertCommandSpecKeys } from './commandSpec.js';
import { faceCentroidOfMesh as faceCentroid } from '../sharedHelpers.js';
import { edgeStructuralKey as stripEdgeNodePrefixSorted } from './edgeKeyMatching.js';
import { partBreps } from '@barocss/cad-model/engine';
import type { ModelNode } from '@barocss/cad-model/doc';
import {
  cross3,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  normalize3,
  parseAngleVec3,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import {
  pickSemanticSheetEdge,
  rankSheetCornerEdgeCandidates,
  SHEET_CORNER_SIGNS,
  SHEET_DIR_VECTORS,
} from './sheetEdgeFrame.js';
import type { BodyRecord, GeometryScopeSpec, SketchRecord, SliceBody, SliceEvaluatorContext } from './types.js';

export { rankSheetCornerEdgeCandidates } from './sheetEdgeFrame.js';

function parseOptionalAsId(
  kv: Record<string, string>,
  fallbackAlias: string,
  targetId: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
): string {
  if (kv.as !== undefined && fallbackAlias !== targetId) {
    throw new Error('Specify alias either with trailing "as <id>" or "as=<id>", not both');
  }
  const rawAs = kv.as !== undefined ? (parseQuotedString(kv.as) ?? kv.as).trim() : fallbackAlias;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawAs)) throw new Error(`Invalid alias identifier "${rawAs}"`);
  if (rawAs !== targetId && localBodies.has(rawAs)) {
    throw new Error(`Duplicate body identifier "${rawAs}" in the same scope`);
  }
  return rawAs;
}

function parsePoint2Or3(raw: string, env: Readonly<Record<string, number>>, label: string): { pt: [number, number, number]; hasZ: boolean } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [x, y] or [x, y, z])`);
  }
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length === 2) {
    return {
      pt: [
        evalLengthExpr(parts[0].trim(), env, `${label} x`),
        evalLengthExpr(parts[1].trim(), env, `${label} y`),
        0,
      ],
      hasZ: false,
    };
  }
  if (parts.length === 3) {
    return { pt: parseVec3(raw, env, [0, 0, 0], 'length', label), hasZ: true };
  }
  throw new Error(`Invalid ${label} "${raw}" (expected 2 or 3 coordinates)`);
}

function faceArea(body: SliceBody, faceIdx: number): number {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  const idx = body.mesh.indices;
  let area = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t];
    if (fids[a] !== faceIdx) continue;
    const b = idx[t + 1];
    const c = idx[t + 2];
    const abx = pos[b * 3] - pos[a * 3];
    const aby = pos[b * 3 + 1] - pos[a * 3 + 1];
    const abz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const acx = pos[c * 3] - pos[a * 3];
    const acy = pos[c * 3 + 1] - pos[a * 3 + 1];
    const acz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    area += 0.5 * Math.hypot(cx, cy, cz);
  }
  return area;
}

function getBrepFacePlaneOrigin(
  ctx: SliceEvaluatorContext,
  targetNodeIdx: number,
  faceName: string,
): [number, number, number] | null {
  try {
    let brep = ctx.getTargetBrep?.(targetNodeIdx);
    if (!brep) {
      const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetNodeIdx]);
      const breps = partBreps(subDoc);
      brep = (breps.find((e) => e.key === targetKey) ?? breps[0])?.brep;
    }
    const brepFace = brep?.faces.find((f) => f.name === faceName);
    const surf = brepFace?.surface as { kind?: string; origin?: readonly [number, number, number] } | undefined;
    if (surf?.kind === 'plane' && surf.origin) {
      return [surf.origin[0], surf.origin[1], surf.origin[2]];
    }
    const g = brepFace as { surface?: { controlPoints?: readonly (readonly (readonly [number, number, number])[])[] } } | undefined;
    const p00 = g?.surface?.controlPoints?.[0]?.[0];
    if (p00) return [p00[0], p00[1], p00[2]];
  } catch { /* Fall back to face centroid when plane origin is unavailable. */ }
  return null;
}

function findUniqueStructuralEdgeName(
  edges: readonly SliceBody['mesh']['edges'][number][],
  token: string,
): string | undefined {
  if (!token.includes('|') && !/^n\d+\./.test(token)) return undefined;
  const targetSig = stripEdgeNodePrefixSorted(token);
  const matches: string[] = [];
  for (const e of edges) {
    if (!e.names) continue;
    if (e.names.some((nm) => stripEdgeNodePrefixSorted(nm) === targetSig)) {
      matches.push(e.names[0]);
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function resolveSheetEdgeKey(body: SliceBody, edgeRaw: string | undefined, construct: string): string {
  if (!edgeRaw) throw new Error(`${construct} requires edge=front|back|left|right|top|<edgeKey>`);
  const token = (parseQuotedString(edgeRaw) ?? edgeRaw).trim();
  const lower = token.toLowerCase();

  // Exact persistent edge name match
  for (const e of body.mesh.edges) {
    if (e.names?.includes(token)) return token;
  }
  const structuralMatch = findUniqueStructuralEdgeName(body.mesh.edges, token);
  if (structuralMatch) return structuralMatch;

  const edges = body.mesh.edges.filter((e) => e.straight && e.names && e.names.length > 0 && e.faces.length >= 2);
  if (lower !== 'top' && !SHEET_DIR_VECTORS[lower]) {
    throw new Error(`${construct} could not find edge "${token}" on target sheet body`);
  }
  const picked = pickSemanticSheetEdge(body, edges, lower);
  if (!picked?.names?.length) {
    if (lower === 'top') throw new Error(`${construct} could not find a horizontal top edge`);
    throw new Error(`${construct} could not find a "${lower}" sheet edge`);
  }
  return picked.names[0];
}

function resolveSheetCornerEdgeKey(
  ctx: SliceEvaluatorContext,
  targetNodeIdx: number,
  body: SliceBody,
  edgeRaw: string | undefined,
  shape: 'round' | 'square' | 'obround' | 'tear',
  size: number,
  sheetT: number | undefined,
): string {
  const edges = body.mesh.edges.filter((e) => e.straight && e.names && e.names.length > 0 && e.faces.length >= 2);
  let lastError: string | undefined;
  const canApplyCornerRelief = (edgeName: string): boolean => {
    const probe = ctx.tryExtraNodeSlice({
      kind: 'sheet-corner-relief',
      parent: { node: targetNodeIdx, side: 'solid' },
      edges: [edgeName],
      shape,
      size,
    });
    if (!probe.ok && probe.errorMessage) {
      const isNotSheet = /\[NOT_A_SHEET\]/.test(probe.errorMessage);
      const isEdgeNotSheet = /\[EDGE_NOT_SHEET\]/.test(probe.errorMessage);
      const prevNotSheet = lastError !== undefined && /\[NOT_A_SHEET\]/.test(lastError);
      const prevEdgeNotSheet = lastError !== undefined && /\[EDGE_NOT_SHEET\]/.test(lastError);
      if (isNotSheet || !lastError || (!prevNotSheet && prevEdgeNotSheet && !isEdgeNotSheet)) {
        lastError = probe.errorMessage;
      }
    }
    return probe.ok;
  };
  if (edgeRaw !== undefined) {
    const token = (parseQuotedString(edgeRaw) ?? edgeRaw).trim();
    for (const e of edges) {
      if (e.names?.includes(token)) return token;
    }
    const structuralCorner = findUniqueStructuralEdgeName(edges, token);
    if (structuralCorner) return structuralCorner;
    const lower = token.toLowerCase();
    const signs = SHEET_CORNER_SIGNS[lower];
    if (!signs) {
      throw new Error(`corner_relief could not find corner edge "${token}" (use front_left|front_right|back_left|back_right or edge key)`);
    }
    const primary = rankSheetCornerEdgeCandidates(body, sheetT, signs, 3);
    for (const c of primary) {
      if (canApplyCornerRelief(c.name)) return c.name;
    }
    const fallback = rankSheetCornerEdgeCandidates(body, sheetT, signs, 4).filter((c) => c.tier === 4);
    for (const c of fallback) {
      if (canApplyCornerRelief(c.name)) return c.name;
    }
    const detail = lastError ? `: ${lastError}` : '';
    throw new Error(`corner_relief could not find valid sheet corner "${token}"${detail}`);
  }

  const primary = rankSheetCornerEdgeCandidates(body, sheetT, undefined, 3);
  for (const c of primary) {
    if (canApplyCornerRelief(c.name)) return c.name;
  }
  const fallback = rankSheetCornerEdgeCandidates(body, sheetT, undefined, 4).filter((c) => c.tier === 4);
  for (const c of fallback) {
    if (canApplyCornerRelief(c.name)) return c.name;
  }
  const detail = lastError && !/\[EDGE_NOT_SHEET\]/.test(lastError) ? `: ${lastError}` : '';
  throw new Error(`corner_relief could not find a valid sheet corner edge (flat plate corner or two-bend corner intersection); specify edge=<key> explicitly${detail}`);
}

function resolveSheetPlanarFace(
  body: SliceBody,
  faceRaw: string | undefined,
  defaultDir: string,
  worldAt: readonly [number, number, number] | undefined,
  construct: string,
): { name: string; normal: readonly [number, number, number]; centroid: [number, number, number] } {
  const token = (parseQuotedString(faceRaw) ?? faceRaw ?? defaultDir).trim();
  const lower = token.toLowerCase();
  const dirVec = SHEET_DIR_VECTORS[lower];
  if (!dirVec) {
    let idx = body.mesh.faces.findIndex((f) => f.kind === 'plane' && f.normal && f.name === token);
    if (idx < 0) {
      const structKey = (nm: string): string => nm.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
      const targetKey = structKey(token);
      const uniqueBases = new Map<string, number>();
      for (let i = 0; i < body.mesh.faces.length; i++) {
        const f = body.mesh.faces[i];
        if (f.kind !== 'plane' || !f.normal || !f.name) continue;
        if (structKey(f.name) === targetKey) {
          const base = f.name.replace(/#\d+$/, '');
          if (!uniqueBases.has(base)) uniqueBases.set(base, i);
        }
      }
      if (uniqueBases.size === 1) idx = [...uniqueBases.values()][0];
    }
    if (idx < 0) throw new Error(`${construct} could not find planar face "${token}" on target sheet body`);
    const f = body.mesh.faces[idx];
    return { name: f.name!, normal: f.normal!, centroid: faceCentroid(body, idx) };
  }
  const cands: { name: string; normal: readonly [number, number, number]; centroid: [number, number, number]; proj: number; area: number }[] = [];
  for (let idx = 0; idx < body.mesh.faces.length; idx++) {
    const f = body.mesh.faces[idx];
    if (f.kind !== 'plane' || !f.name || !f.normal) continue;
    if (dot3(f.normal, dirVec) < 0.99) continue;
    const centroid = faceCentroid(body, idx);
    cands.push({ name: f.name, normal: f.normal, centroid, proj: dot3(centroid, dirVec), area: faceArea(body, idx) });
  }
  if (cands.length === 0) throw new Error(`${construct} could not find a planar "${lower}" face on target sheet body`);
  if (worldAt && cands.length > 1) {
    const targetProj = dot3(worldAt, dirVec);
    cands.sort((a, b) => Math.abs(a.proj - targetProj) - Math.abs(b.proj - targetProj) || b.area - a.area);
    return cands[0];
  }
  cands.sort((a, b) => b.area - a.area || b.proj - a.proj);
  return cands[0];
}

function projectToSheetSkinUV(
  world: readonly [number, number, number],
  origin: readonly [number, number, number],
  normal: readonly [number, number, number],
): [number, number] {
  const n = normalize3([normal[0], normal[1], normal[2]]);
  const seed: [number, number, number] = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const nds = dot3(seed, n);
  const xAxis = normalize3([seed[0] - n[0] * nds, seed[1] - n[1] * nds, seed[2] - n[2] * nds]);
  const yAxis = normalize3(cross3(n, xAxis));
  const rel: [number, number, number] = [world[0] - origin[0], world[1] - origin[1], world[2] - origin[2]];
  return [dot3(rel, xAxis), dot3(rel, yAxis)];
}

function applySheetAncestryTransforms(
  nodes: readonly ModelNode[],
  startIdx: number,
  localPt: readonly [number, number, number],
): { pt: [number, number, number]; transformed: boolean } {
  const chain: ModelNode[] = [];
  let idx = startIdx;
  const visited = new Set<number>();
  while (Number.isInteger(idx) && idx >= 0 && idx < nodes.length && !visited.has(idx)) {
    visited.add(idx);
    const node = nodes[idx];
    if (!node) break;
    if (node.kind === 'translate' || node.kind === 'rotate') {
      chain.push(node);
    }
    if (node.kind === 'sheet-base' || node.kind === 'sheet-convert') {
      if (node.kind === 'sheet-base') {
        const sk = nodes[node.sketch];
        if (sk && sk.kind === 'sketch' && sk.plane) {
          const o = sk.plane.origin;
          if (Math.hypot(o[0], o[1], o[2]) > 1e-9) {
            chain.push({
              kind: 'translate',
              parent: { node: -1, side: 'solid' },
              offset: [o[0], o[1], o[2]],
            } as ModelNode);
          }
        }
      }
      break;
    }
    const parent = (node as { parent?: { node?: unknown } }).parent;
    if (parent && typeof parent.node === 'number') {
      idx = parent.node;
      continue;
    }
    break;
  }
  if (chain.length === 0) return { pt: [localPt[0], localPt[1], localPt[2]], transformed: false };
  let pt: [number, number, number] = [localPt[0], localPt[1], localPt[2]];
  let transformed = false;
  for (let i = chain.length - 1; i >= 0; i--) {
    const n = chain[i];
    if (n.kind === 'translate') {
      const dx = typeof n.offset[0] === 'number' ? n.offset[0] : 0;
      const dy = typeof n.offset[1] === 'number' ? n.offset[1] : 0;
      const dz = typeof n.offset[2] === 'number' ? n.offset[2] : 0;
      if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9 || Math.abs(dz) > 1e-9) {
        pt = [pt[0] + dx, pt[1] + dy, pt[2] + dz];
        transformed = true;
      }
    } else if (n.kind === 'rotate' && !n.axisVector) {
      const ang = typeof n.angle === 'number' ? n.angle : 0;
      if (Math.abs(ang) > 1e-9) {
        const px = n.pivot && typeof n.pivot[0] === 'number' ? n.pivot[0] : 0;
        const py = n.pivot && typeof n.pivot[1] === 'number' ? n.pivot[1] : 0;
        const pz = n.pivot && typeof n.pivot[2] === 'number' ? n.pivot[2] : 0;
        const rad = (ang * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const rx = pt[0] - px;
        const ry = pt[1] - py;
        const rz = pt[2] - pz;
        if (n.axis === 'x') pt = [rx + px, ry * c - rz * s + py, ry * s + rz * c + pz];
        else if (n.axis === 'y') pt = [rx * c + rz * s + px, ry + py, -rx * s + rz * c + pz];
        else pt = [rx * c - ry * s + px, rx * s + ry * c + py, rz + pz];
        transformed = true;
      }
    }
  }
  return { pt, transformed };
}

export function resolveSheetThickness(nodes: readonly ModelNode[], startIdx: number): number | undefined {
  let idx = startIdx;
  const visited = new Set<number>();
  while (Number.isInteger(idx) && idx >= 0 && idx < nodes.length && !visited.has(idx)) {
    visited.add(idx);
    const node = nodes[idx] as unknown as Record<string, unknown> | undefined;
    if (!node || typeof node !== 'object') return undefined;
    if (
      (node.kind === 'sheet-base' || node.kind === 'sheet-convert')
      && typeof node.thickness === 'number'
      && Number.isFinite(node.thickness)
      && node.thickness > 0
    ) {
      return node.thickness;
    }
    const parent = node.parent as { node?: unknown } | undefined;
    if (parent && typeof parent.node === 'number') {
      idx = parent.node;
      continue;
    }
    if (typeof node.target === 'number') {
      idx = node.target;
      continue;
    }
    if (typeof node.source === 'number') {
      idx = node.source;
      continue;
    }
    break;
  }
  return undefined;
}

export function tryEmitSheetMetalStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  head: ParsedCommandHead = parseCommandHead(text),
): boolean {
  if (head.verb === 'sheet' && head.id !== undefined) {
    const tail = parsePrepositionIdTail(head.afterId ?? '', 'from');
    if (tail) {
      const id = head.id;
      const skName = tail.refId;
      const rest = tail.rest;
      if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
      const skRec = sketches.get(skName);
      if (!skRec || skRec.isPath) {
        throw new Error(`sheet "${id}" requires a closed sketch "${skName}"`);
      }
      const kv = parseKvArgs(rest);
      assertCommandSpecKeys(kv, 'sheet');
      const tRaw = kv.t ?? kv.thickness;
      if (tRaw === undefined) throw new Error('sheet requires thickness t=<mm>');
      const thickness = evalLengthExpr(tRaw, env, 'sheet t');
      if (!Number.isFinite(thickness) || thickness <= 0) throw new Error('sheet t must be > 0 mm');
      const rRaw = kv.r ?? kv.bend_r;
      const bendRadius = rRaw !== undefined ? evalLengthExpr(rRaw, env, 'sheet r') : thickness;
      if (!Number.isFinite(bendRadius) || bendRadius <= 0) throw new Error('sheet r must be > 0 mm');
      const kFactor = kv.k !== undefined ? evalScalarExpr(kv.k, env, 'sheet k') : 0.5;
      if (!Number.isFinite(kFactor) || kFactor <= 0 || kFactor >= 1) {
        throw new Error('sheet k (K-factor) must be strictly between 0 and 1');
      }
      const reverse = parseStrictBool(kv.reverse, 'reverse', false);
      const skIdx = ctx.pushNode(skRec.profileNode);
      const sheetIdx = ctx.pushNode({
        kind: 'sheet-base',
        sketch: skIdx,
        thickness,
        bendRadius,
        kFactor,
        ...(reverse ? { reverse: true } : {}),
      });
      const finalIdx = ctx.applyTransforms(
        sheetIdx,
        parseAngleVec3(kv.rot, env, [0, 0, 0], 'sheet rot'),
        parseVec3(kv.at, env, [0, 0, 0], 'length', 'sheet at'),
      );
      const look = ctx.resolveAppearance(kv, scope);
      localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sheetIdx, color: look.color, material: look.material });
      return true;
    }
  }

  if (!head.rest) return false;
  if (head.verb === 'sheet_convert') {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(head.rest, 'sheet_convert');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in sheet_convert`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'sheet_convert');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const tRaw = kv.t ?? kv.thickness;
    const thickness = tRaw !== undefined ? evalLengthExpr(tRaw, env, 'sheet_convert t') : undefined;
    if (thickness !== undefined && (!Number.isFinite(thickness) || thickness <= 0)) {
      throw new Error('sheet_convert t must be > 0 mm');
    }
    const rRaw = kv.r ?? kv.bend_r;
    const bendRadius = rRaw !== undefined ? evalLengthExpr(rRaw, env, 'sheet_convert r') : (thickness ?? 2);
    if (!Number.isFinite(bendRadius) || bendRadius <= 0) throw new Error('sheet_convert r must be > 0 mm');
    const kFactor = kv.k !== undefined ? evalScalarExpr(kv.k, env, 'sheet_convert k') : 0.5;
    if (!Number.isFinite(kFactor) || kFactor <= 0 || kFactor >= 1) {
      throw new Error('sheet_convert k must be strictly between 0 and 1');
    }
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for sheet_convert: ${slice.errorMessage}`);
    const face = resolveSheetPlanarFace(slice.body, kv.face, 'top', undefined, 'sheet_convert');
    const cvtIdx = ctx.pushNode({
      kind: 'sheet-convert',
      parent: { node: target.nodeIdx, side: 'solid' },
      face: face.name,
      ...(thickness !== undefined ? { thickness } : {}),
      bendRadius,
      kFactor,
    });
    finalizeSheetModifier(localBodies, targetId, aliasId, target, cvtIdx);
    return true;
  }

  if (head.verb === 'flange') {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(head.rest, 'flange');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in flange`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'flange');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const lenRaw = kv.len ?? kv.length;
    if (lenRaw === undefined) throw new Error('flange requires len=<mm>');
    const length = evalLengthExpr(lenRaw, env, 'flange len');
    if (!Number.isFinite(length) || length <= 0) throw new Error('flange len must be > 0 mm');
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'flange angle') : 90;
    if (!Number.isFinite(angle) || Math.abs(angle) < 1 || Math.abs(angle) > 179) {
      throw new Error('flange angle must be in [1, 179] degrees');
    }
    const rRaw = kv.r ?? kv.bend_r;
    const bendRadius = rRaw !== undefined ? evalLengthExpr(rRaw, env, 'flange r') : undefined;
    if (bendRadius !== undefined && (!Number.isFinite(bendRadius) || bendRadius <= 0)) {
      throw new Error('flange r must be > 0 mm');
    }
    const dirRaw = (parseQuotedString(kv.dir) ?? kv.dir ?? 'up').trim().toLowerCase();
    if (dirRaw !== 'up' && dirRaw !== 'down') throw new Error(`Invalid flange dir "${dirRaw}" (expected up | down)`);
    const posRaw = (parseQuotedString(kv.position) ?? kv.position ?? 'inside').trim().toLowerCase();
    let position: 'material-inside' | 'material-outside' | 'bend-outside';
    if (posRaw === 'inside' || posRaw === 'material-inside') position = 'material-inside';
    else if (posRaw === 'outside' || posRaw === 'material-outside') position = 'material-outside';
    else if (posRaw === 'bend-outside') position = 'bend-outside';
    else throw new Error(`Invalid flange position "${posRaw}" (expected inside | outside | bend-outside)`);
    let measure: 'outer' | 'inner' | 'tangent' | undefined;
    if (kv.measure !== undefined) {
      const mr = (parseQuotedString(kv.measure) ?? kv.measure).trim().toLowerCase();
      if (mr !== 'outer' && mr !== 'inner' && mr !== 'tangent') {
        throw new Error(`Invalid flange measure "${mr}" (expected outer | inner | tangent)`);
      }
      measure = mr;
    }
    let cornerOverlap: 'butt' | 'partial' | 'full' | 'miter' | undefined;
    if (kv.corner !== undefined) {
      const cr = (parseQuotedString(kv.corner) ?? kv.corner).trim().toLowerCase();
      if (cr !== 'butt' && cr !== 'partial' && cr !== 'full' && cr !== 'miter') {
        throw new Error(`Invalid flange corner "${cr}" (expected butt | partial | full | miter)`);
      }
      cornerOverlap = cr;
    }
    const gap = kv.gap !== undefined ? evalLengthExpr(kv.gap, env, 'flange gap') : undefined;
    if (gap !== undefined && (!Number.isFinite(gap) || gap < 0)) throw new Error('flange gap must be >= 0 mm');

    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for flange: ${slice.errorMessage}`);
    const edgeKey = resolveSheetEdgeKey(slice.body, kv.edge, 'flange');
    const flIdx = ctx.pushNode({
      kind: 'sheet-flange',
      parent: { node: target.nodeIdx, side: 'solid' },
      edges: [edgeKey],
      length,
      angle,
      ...(bendRadius !== undefined ? { bendRadius } : {}),
      ...(measure !== undefined ? { measure } : {}),
      position,
      ...(cornerOverlap !== undefined ? { cornerOverlap } : {}),
      ...(gap !== undefined ? { cornerGap: gap } : {}),
      ...(dirRaw === 'down' ? { flip: true } : {}),
    });
    finalizeSheetModifier(localBodies, targetId, aliasId, target, flIdx);
    return true;
  }

  if (head.verb === 'hem') {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(head.rest, 'hem');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in hem`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'hem');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const hemTypeRaw = (parseQuotedString(kv.type) ?? kv.type ?? 'open').trim().toLowerCase();
    if (hemTypeRaw !== 'closed' && hemTypeRaw !== 'open' && hemTypeRaw !== 'teardrop' && hemTypeRaw !== 'rolled') {
      throw new Error(`Invalid hem type "${hemTypeRaw}" (expected closed | open | teardrop | rolled)`);
    }
    const lenRaw = kv.len ?? kv.length;
    const length = lenRaw !== undefined ? evalLengthExpr(lenRaw, env, 'hem len') : undefined;
    if (length !== undefined && (!Number.isFinite(length) || length <= 0)) throw new Error('hem len must be > 0 mm');
    const gap = kv.gap !== undefined ? evalLengthExpr(kv.gap, env, 'hem gap') : undefined;
    if (gap !== undefined && (!Number.isFinite(gap) || gap <= 0)) throw new Error('hem gap must be > 0 mm');
    const rRaw = kv.r ?? kv.radius;
    const radius = rRaw !== undefined ? evalLengthExpr(rRaw, env, 'hem r') : undefined;
    if (radius !== undefined && (!Number.isFinite(radius) || radius <= 0)) throw new Error('hem r must be > 0 mm');
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'hem angle') : undefined;
    if (angle !== undefined && (!Number.isFinite(angle) || angle < 185 || angle > 270)) {
      throw new Error('hem angle must be in [185, 270] degrees');
    }
    const dirRaw = (parseQuotedString(kv.dir) ?? kv.dir ?? 'up').trim().toLowerCase();
    if (dirRaw !== 'up' && dirRaw !== 'down') throw new Error(`Invalid hem dir "${dirRaw}" (expected up | down)`);

    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for hem: ${slice.errorMessage}`);
    const edgeKey = resolveSheetEdgeKey(slice.body, kv.edge, 'hem');
    const hemIdx = ctx.pushNode({
      kind: 'sheet-hem',
      parent: { node: target.nodeIdx, side: 'solid' },
      edges: [edgeKey],
      hemType: hemTypeRaw,
      ...(length !== undefined ? { length } : {}),
      ...(gap !== undefined ? { gap } : {}),
      ...(radius !== undefined ? { radius } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(dirRaw === 'down' ? { flip: true } : {}),
    });
    finalizeSheetModifier(localBodies, targetId, aliasId, target, hemIdx);
    return true;
  }

  if (head.verb === 'louver') {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(head.rest, 'louver');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in louver`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'louver');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const wRaw = kv.w ?? kv.width;
    const hRaw = kv.h ?? kv.height;
    if (wRaw === undefined || hRaw === undefined) throw new Error('louver requires w=<mm> and h=<mm>');
    const louverLen = evalLengthExpr(wRaw, env, 'louver w');
    const louverWidth = evalLengthExpr(hRaw, env, 'louver h');
    const sheetT = resolveSheetThickness(ctx.nodes, target.nodeIdx);
    const defaultDepth = sheetT !== undefined ? Math.max(3.5, Number((sheetT + 1.0).toFixed(4))) : 3.5;
    const louverDepth = kv.depth !== undefined ? evalLengthExpr(kv.depth, env, 'louver depth') : defaultDepth;
    if (!Number.isFinite(louverLen) || louverLen <= 0) throw new Error('louver w must be > 0 mm');
    if (sheetT !== undefined && !(louverLen > 2 * sheetT + 0.5)) {
      throw new Error(
        `louver w (${louverLen} mm) must exceed 2 × sheet thickness + 0.5 mm (minimum ${(2 * sheetT + 0.5).toFixed(2)} mm)`,
      );
    }
    if (!Number.isFinite(louverWidth) || louverWidth < 1) throw new Error('louver h must be >= 1 mm');
    if (!Number.isFinite(louverDepth) || louverDepth <= 0) throw new Error('louver depth must be > 0 mm');
    if (sheetT !== undefined && !(louverDepth > sheetT + 0.1)) {
      throw new Error(
        `louver depth (${louverDepth} mm) must exceed sheet thickness + 0.1 mm (minimum ${(sheetT + 0.1).toFixed(2)} mm)`,
      );
    }
    const countRaw = kv.count !== undefined ? evalScalarExpr(kv.count, env, 'louver count') : 1;
    const count = Math.round(countRaw);
    if (!Number.isFinite(countRaw) || Math.abs(countRaw - count) > 1e-6 || count < 1 || count > 12) {
      throw new Error('louver count must be an integer in [1, 12]');
    }
    const spacing = kv.spacing !== undefined
      ? evalLengthExpr(kv.spacing, env, 'louver spacing')
      : count > 1 ? louverWidth + 1.5 : undefined;
    if (spacing !== undefined && count > 1 && (!Number.isFinite(spacing) || spacing < louverWidth + 0.5)) {
      throw new Error(`louver spacing (${spacing} mm) must be >= h + 0.5 mm (${(louverWidth + 0.5).toFixed(2)} mm)`);
    }
    const dirRaw = (parseQuotedString(kv.dir) ?? kv.dir ?? 'up').trim().toLowerCase();
    if (dirRaw !== 'up' && dirRaw !== 'down') throw new Error(`Invalid louver dir "${dirRaw}" (expected up | down)`);
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'louver angle') : 0;
    const hasExplicitAt = kv.at !== undefined;
    const parsedAt = hasExplicitAt
      ? parsePoint2Or3(kv.at!, env, 'louver at')
      : { pt: [0, 0, 0] as [number, number, number], hasZ: false };

    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for louver: ${slice.errorMessage}`);
    const face = resolveSheetPlanarFace(slice.body, kv.face, 'top', parsedAt.hasZ ? parsedAt.pt : undefined, 'louver');
    const faceOrigin = getBrepFacePlaneOrigin(ctx, target.nodeIdx, face.name) ?? face.centroid;
    const primaryWorldPt = hasExplicitAt ? parsedAt.pt : face.centroid;
    const makeLouverNode = (
      faceName: string,
      centerUV: [number, number],
    ): Extract<ModelNode, { kind: 'sheet-louver' }> => ({
      kind: 'sheet-louver',
      parent: { node: target.nodeIdx, side: 'solid' },
      face: faceName,
      center: centerUV,
      length: louverLen,
      width: louverWidth,
      height: louverDepth,
      ...(count > 1 ? { count, spacing } : {}),
      ...(Math.abs(angle) > 1e-9 ? { angle } : {}),
      direction: dirRaw,
    });
    let chosenNode = makeLouverNode(face.name, projectToSheetSkinUV(primaryWorldPt, faceOrigin, face.normal));
    const probe = ctx.tryExtraNodeSlice(chosenNode);
    if (!probe.ok) {
      let resolvedViaLocal = false;
      if (hasExplicitAt && /louver footprint extends outside/i.test(probe.errorMessage)) {
        const mapped = applySheetAncestryTransforms(ctx.nodes, target.nodeIdx, parsedAt.pt);
        if (mapped.transformed) {
          const localFace = resolveSheetPlanarFace(
            slice.body,
            kv.face,
            'top',
            parsedAt.hasZ ? mapped.pt : undefined,
            'louver',
          );
          const localFaceOrigin = getBrepFacePlaneOrigin(ctx, target.nodeIdx, localFace.name) ?? localFace.centroid;
          const localNode = makeLouverNode(
            localFace.name,
            projectToSheetSkinUV(mapped.pt, localFaceOrigin, localFace.normal),
          );
          if (ctx.tryExtraNodeSlice(localNode).ok) {
            chosenNode = localNode;
            resolvedViaLocal = true;
          }
        }
      }
      if (!resolvedViaLocal) {
        throw new Error(`louver failed on "${targetId}": ${probe.errorMessage}`);
      }
    }
    const lvIdx = ctx.pushNode(chosenNode);
    finalizeSheetModifier(localBodies, targetId, aliasId, target, lvIdx);
    return true;
  }

  if (head.verb === 'corner_relief') {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(head.rest, 'corner_relief');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in corner_relief`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'corner_relief');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const shapeRaw = (parseQuotedString(kv.type ?? kv.shape) ?? (kv.type ?? kv.shape) ?? 'circular').trim().toLowerCase();
    let shape: 'round' | 'square' | 'obround' | 'tear';
    if (shapeRaw === 'circular' || shapeRaw === 'round') shape = 'round';
    else if (shapeRaw === 'rectangular' || shapeRaw === 'square') shape = 'square';
    else if (shapeRaw === 'obround') shape = 'obround';
    else if (shapeRaw === 'tear') shape = 'tear';
    else {
      throw new Error(`Invalid corner_relief type "${shapeRaw}" (expected circular | rectangular | obround | tear)`);
    }
    const hasSize = kv.size !== undefined;
    const hasR = kv.r !== undefined;
    const hasW = kv.w !== undefined;
    const hasH = kv.h !== undefined;
    const sizeGroupCount = (hasSize ? 1 : 0) + (hasR ? 1 : 0) + (hasW || hasH ? 1 : 0);
    if (sizeGroupCount > 1) {
      throw new Error('corner_relief accepts only one of size, r, or w/h at a time');
    }
    let size: number;
    let sizeLabel = 'corner_relief size';
    if (hasSize) {
      sizeLabel = 'corner_relief size';
      size = evalLengthExpr(kv.size!, env, sizeLabel);
    } else if (hasR) {
      sizeLabel = 'corner_relief r';
      size = evalLengthExpr(kv.r!, env, sizeLabel);
    } else if (hasW && hasH) {
      const wVal = evalLengthExpr(kv.w!, env, 'corner_relief w');
      const hVal = evalLengthExpr(kv.h!, env, 'corner_relief h');
      if (!Number.isFinite(wVal) || wVal <= 0) throw new Error('corner_relief w must be > 0 mm');
      if (!Number.isFinite(hVal) || hVal <= 0) throw new Error('corner_relief h must be > 0 mm');
      if (Math.abs(wVal - hVal) > 1e-6) {
        throw new Error(
          `corner_relief w (${wVal} mm) and h (${hVal} mm) must match; non-square corner relief is not supported`,
        );
      }
      size = wVal;
    } else if (hasW) {
      sizeLabel = 'corner_relief w';
      size = evalLengthExpr(kv.w!, env, sizeLabel);
    } else if (hasH) {
      sizeLabel = 'corner_relief h';
      size = evalLengthExpr(kv.h!, env, sizeLabel);
    } else {
      size = 2;
    }
    if (!Number.isFinite(size) || size <= 0) throw new Error(`${sizeLabel} must be > 0 mm`);
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for corner_relief: ${slice.errorMessage}`);
    const sheetT = resolveSheetThickness(ctx.nodes, target.nodeIdx);
    const edgeKey = resolveSheetCornerEdgeKey(ctx, target.nodeIdx, slice.body, kv.edge, shape, size, sheetT);
    const crNode: Extract<ModelNode, { kind: 'sheet-corner-relief' }> = {
      kind: 'sheet-corner-relief',
      parent: { node: target.nodeIdx, side: 'solid' },
      edges: [edgeKey],
      shape,
      size,
    };
    const crIdx = ctx.pushNode(crNode);
    finalizeSheetModifier(localBodies, targetId, aliasId, target, crIdx);
    return true;
  }

  return false;
}
