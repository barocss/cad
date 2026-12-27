import { partBreps } from '@barocss/cad-model/engine';
import type { ModelNode } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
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
import type { BodyRecord, GeometryScopeSpec, SketchRecord, SliceBody, SliceEvaluatorContext } from './types.js';

const DIR_VECTORS: Readonly<Record<string, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

const VALID_SHEET_KEYS: ReadonlySet<string> = new Set([
  't', 'thickness', 'r', 'bend_r', 'k', 'reverse', 'at', 'rot', 'color', 'material',
]);
const VALID_SHEET_CONVERT_KEYS: ReadonlySet<string> = new Set([
  't', 'thickness', 'r', 'bend_r', 'k', 'face', 'as',
]);
const VALID_FLANGE_KEYS: ReadonlySet<string> = new Set([
  'edge', 'len', 'length', 'angle', 'r', 'bend_r', 'dir', 'position', 'measure', 'corner', 'gap', 'as',
]);
const VALID_HEM_KEYS: ReadonlySet<string> = new Set([
  'edge', 'len', 'length', 'type', 'gap', 'r', 'radius', 'angle', 'dir', 'as',
]);
const VALID_LOUVER_KEYS: ReadonlySet<string> = new Set([
  'w', 'width', 'h', 'height', 'depth', 'count', 'spacing', 'at', 'face', 'dir', 'angle', 'as',
]);
const VALID_CORNER_RELIEF_KEYS: ReadonlySet<string> = new Set([
  'type', 'shape', 'r', 'w', 'h', 'size', 'edge', 'as',
]);

function splitTargetAndAsAlias(rawHeader: string, construct: string): { targetId: string; aliasId: string; rest: string } {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error(`${construct} requires a target body identifier`);
  const targetId = m[1];
  let rest = m[2].trim();
  let aliasId = targetId;
  const asTrailing = rest.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
  if (asTrailing && asTrailing.index !== undefined) {
    aliasId = asTrailing[1];
    rest = rest.slice(0, asTrailing.index).trim();
  }
  return { targetId, aliasId, rest };
}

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

function finalizeSheetModifier(
  localBodies: Map<string, BodyRecord>,
  targetId: string,
  aliasId: string,
  target: BodyRecord,
  newNodeIdx: number,
): void {
  if (aliasId === targetId) {
    localBodies.set(targetId, { ...target, nodeIdx: newNodeIdx, loftMeta: undefined });
  } else {
    target.consumed = true;
    localBodies.set(aliasId, { ...target, nodeIdx: newNodeIdx, rootIdx: newNodeIdx, consumed: false, loftMeta: undefined });
  }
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

function faceCentroid(body: SliceBody, faceIdx: number): [number, number, number] {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (let v = 0; v < fids.length; v++) {
    if (fids[v] !== faceIdx) continue;
    sx += pos[v * 3];
    sy += pos[v * 3 + 1];
    sz += pos[v * 3 + 2];
    count++;
  }
  return count === 0 ? [0, 0, 0] : [sx / count, sy / count, sz / count];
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
    const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetNodeIdx]);
    const entry = partBreps(subDoc).find((e) => e.key === targetKey) ?? partBreps(subDoc)[0];
    const brepFace = entry?.brep.faces.find((f) => f.name === faceName);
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

function stripEdgeNodePrefixSorted(edgeKey: string): string {
  return edgeKey
    .split('|')
    .map((part) => part.trim().replace(/^n\d+\./, ''))
    .sort()
    .join('|');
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
  if (lower === 'top') {
    let bestName: string | undefined;
    let bestZ = -Infinity;
    let bestLen = -1;
    for (const e of edges) {
      const dz = Math.abs(e.b[2] - e.a[2]);
      const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], dz);
      if (len < 1e-4 || dz / len > 0.1) continue;
      const mz = (e.a[2] + e.b[2]) / 2;
      if (mz > bestZ + 0.05 || (Math.abs(mz - bestZ) <= 0.05 && len > bestLen)) {
        bestZ = mz;
        bestLen = len;
        bestName = e.names![0];
      }
    }
    if (!bestName) throw new Error(`${construct} could not find a horizontal top edge`);
    return bestName;
  }

  const dirVec = DIR_VECTORS[lower];
  if (!dirVec) {
    throw new Error(`${construct} could not find edge "${token}" on target sheet body`);
  }

  // Prefer longest straight edge whose side face aligns with dirVec and second face is top (+Z) skin.
  let bestName: string | undefined;
  let bestScore = -Infinity;
  for (const e of edges) {
    const f0 = body.mesh.faces[e.faces[0]];
    const f1 = body.mesh.faces[e.faces[1]];
    if (!f0?.normal || !f1?.normal) continue;
    const d0 = dot3(f0.normal, dirVec);
    const d1 = dot3(f1.normal, dirVec);
    if (Math.max(d0, d1) < 0.95) continue;
    const other = d0 >= d1 ? f1 : f0;
    const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
    const topBonus = dot3(other.normal!, [0, 0, 1]) > 0.95 ? 1e6 : dot3(other.normal!, [0, 0, -1]) > 0.95 ? -1e6 : 0;
    const midProj = dot3([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2], dirVec);
    const score = topBonus + len * 100 + midProj;
    if (score > bestScore) {
      bestScore = score;
      bestName = e.names![0];
    }
  }
  if (!bestName) {
    throw new Error(`${construct} could not find a "${lower}" sheet edge`);
  }
  return bestName;
}

const NON_CORNER_FACE_RE = /\.(?:tip|trim|louver\d*|boss\d*|rib\d*|vent\d*|hole\d*|cut\d*|emboss\d*|engrave\d*|snap\d*)(?:\.|$)/;

function sheetCornerEdgeTier(
  e: SliceBody['mesh']['edges'][number],
  f0: SliceBody['mesh']['faces'][number] | undefined,
  f1: SliceBody['mesh']['faces'][number] | undefined,
  sheetT: number | undefined,
): number | null {
  const f0Name = f0?.name;
  const f1Name = f1?.name;
  if (!f0Name || !f1Name) return null;
  const a = f0Name.split('#')[0];
  const b = f1Name.split('#')[0];
  if (NON_CORNER_FACE_RE.test(a) || NON_CORNER_FACE_RE.test(b)) return null;
  const isLeg = (n: string) => /\.leg\.(?:outer|inner)$/.test(n);
  const isMiter = (n: string) => /\.miter$/.test(n);
  const isCutSide = (n: string) => /\.f\d+[lb]cut\.side\d+$/.test(n);
  const isCapEnd = (n: string) => /\.(?:start|end)$/.test(n);
  const isPlateSide = (n: string) => /\.side\d+$/.test(n) && !isCutSide(n);
  const dz = e.b[2] - e.a[2];
  const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], dz);
  const edgeDir: readonly [number, number, number] = len > 1e-9
    ? [(e.b[0] - e.a[0]) / len, (e.b[1] - e.a[1]) / len, dz / len]
    : [0, 0, 1];
  const isOrthogonalPlanar = Boolean(
    f0?.normal
    && f1?.normal
    && Math.abs(dot3(f0.normal, f1.normal)) <= 1e-3
    && Math.abs(dot3(f0.normal, edgeDir)) <= 1e-3
    && Math.abs(dot3(f1.normal, edgeDir)) <= 1e-3,
  );
  const isThicknessLen = sheetT === undefined || Math.abs(len - sheetT) <= 1e-2 * Math.max(1, sheetT);
  // Tier 0/1: Folded/mitered 2-bend flange corner edge (leg|miter, leg|lcut, or leg|leg), preferring outer faces.
  if (
    (isLeg(a) && (isMiter(b) || isCutSide(b) || isLeg(b)))
    || (isLeg(b) && (isMiter(a) || isCutSide(a) || isLeg(a)))
  ) {
    return /\.leg\.outer$/.test(a) || /\.leg\.outer$/.test(b) ? 0 : 1;
  }
  // Tier 2: Flat-plate thickness corner edge between two orthogonal base-plate side faces.
  if (isPlateSide(a) && isPlateSide(b) && isOrthogonalPlanar && isThicknessLen) return 2;
  // Tier 3: Orthogonal thickness corner where a base-plate side meets a hem/flange end cap (e.g. n1.side2#1|n4.start).
  if (
    ((isPlateSide(a) && isCapEnd(b)) || (isPlateSide(b) && isCapEnd(a)))
    && isOrthogonalPlanar
    && isThicknessLen
  ) {
    return 3;
  }
  // Tier 4: Plate-side meeting a flange leg — invalid at unbent ends, valid only near an orthogonal bend intersection.
  // Never returned blindly without kernel validation.
  if ((isPlateSide(a) && isLeg(b)) || (isPlateSide(b) && isLeg(a))) return 4;
  return null;
}

export interface RankedSheetCornerCandidate {
  readonly name: string;
  readonly tier: number;
  readonly hasHash: number;
  readonly score: number;
}

export function rankSheetCornerEdgeCandidates(
  body: SliceBody,
  sheetT: number | undefined,
  signs?: readonly [number, number],
  maxTier = 3,
): RankedSheetCornerCandidate[] {
  const edges = body.mesh.edges.filter((e) => e.straight && e.names && e.names.length > 0 && e.faces.length >= 2);
  let cx = 0;
  let cy = 0;
  if (signs) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const pos = body.mesh.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const x = pos[i];
      const y = pos[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (Number.isFinite(minX) && Number.isFinite(maxX)) cx = 0.5 * (minX + maxX);
    if (Number.isFinite(minY) && Number.isFinite(maxY)) cy = 0.5 * (minY + maxY);
  }
  const out: RankedSheetCornerCandidate[] = [];
  for (const e of edges) {
    const dz = Math.abs(e.b[2] - e.a[2]);
    const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], dz);
    if (len < 1e-4 || dz / len < 0.95) continue;
    const tier = sheetCornerEdgeTier(e, body.mesh.faces[e.faces[0]], body.mesh.faces[e.faces[1]], sheetT);
    if (tier === null || tier > maxTier) continue;
    const mx = (e.a[0] + e.b[0]) / 2;
    const my = (e.a[1] + e.b[1]) / 2;
    // Never spill across the plate into another quadrant when an explicit semantic corner is requested.
    if (signs && !((mx - cx) * signs[0] > 0 && (my - cy) * signs[1] > 0)) continue;
    const name = e.names![0];
    const hasHash = name.includes('#') ? 1 : 0;
    const score = signs ? mx * signs[0] + my * signs[1] : 0;
    out.push({ name, tier, hasHash, score });
  }
  if (!signs) {
    out.sort((a, b) => a.tier - b.tier || a.hasHash - b.hasHash);
    return out;
  }
  if (out.length === 0) return out;
  const maxScore = Math.max(...out.map((c) => c.score));
  const clusterTol = Math.max(0.5, 2 * (sheetT ?? 2));
  const clustered = out.filter((c) => maxScore - c.score <= clusterTol);
  clustered.sort((a, b) => a.tier - b.tier || a.hasHash - b.hasHash || b.score - a.score);
  return clustered;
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
    const cornerSigns: Readonly<Record<string, [number, number]>> = {
      front_left: [1, 1],
      front_right: [1, -1],
      back_left: [-1, 1],
      back_right: [-1, -1],
    };
    const signs = cornerSigns[lower];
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
  const dirVec = DIR_VECTORS[lower];
  if (!dirVec) {
    const idx = body.mesh.faces.findIndex((f) => f.kind === 'plane' && f.normal && f.name === token);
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
): boolean {
  let m: RegExpMatchArray | null;

  if ((m = text.match(/^sheet\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, id, skName, rest] = m;
    if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    const skRec = sketches.get(skName);
    if (!skRec || skRec.isPath) {
      throw new Error(`sheet "${id}" requires a closed sketch "${skName}"`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_KEYS, 'sheet');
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

  if ((m = text.match(/^sheet_convert\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'sheet_convert');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in sheet_convert`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_CONVERT_KEYS, 'sheet_convert');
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

  if ((m = text.match(/^flange\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'flange');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in flange`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_FLANGE_KEYS, 'flange');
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

  if ((m = text.match(/^hem\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'hem');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in hem`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_HEM_KEYS, 'hem');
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

  if ((m = text.match(/^louver\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'louver');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in louver`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_LOUVER_KEYS, 'louver');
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
    const parsedAt = kv.at !== undefined ? parsePoint2Or3(kv.at, env, 'louver at') : { pt: [0, 0, 0] as [number, number, number], hasZ: false };

    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for louver: ${slice.errorMessage}`);
    const face = resolveSheetPlanarFace(slice.body, kv.face, 'top', parsedAt.hasZ ? parsedAt.pt : undefined, 'louver');
    const faceOrigin = getBrepFacePlaneOrigin(ctx, target.nodeIdx, face.name) ?? face.centroid;
    const uv = projectToSheetSkinUV(parsedAt.pt, faceOrigin, face.normal);
    const lvIdx = ctx.pushNode({
      kind: 'sheet-louver',
      parent: { node: target.nodeIdx, side: 'solid' },
      face: face.name,
      center: uv,
      length: louverLen,
      width: louverWidth,
      height: louverDepth,
      ...(count > 1 ? { count, spacing } : {}),
      ...(Math.abs(angle) > 1e-9 ? { angle } : {}),
      direction: dirRaw,
    });
    finalizeSheetModifier(localBodies, targetId, aliasId, target, lvIdx);
    return true;
  }

  if ((m = text.match(/^corner_relief\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'corner_relief');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in corner_relief`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_CORNER_RELIEF_KEYS, 'corner_relief');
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
