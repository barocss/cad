import { parseCommandHead, parseHyphenatedIdHead } from './astDispatch.js';
import { unwrapTransformNodeIndex, type ModelNode } from '@barocss/cad-model/doc';
import type { BarocadMaterialDef } from '../types.js';
import { parseBarocadMaterialDef } from './materialPresets.js';
import { stripCommentWithQuoteCheck } from './parseHelpers.js';

const TOPOLOGY_NODE_REF_RE = /\b(n\d+)(?=\.[A-Za-z0-9_]+)/g;

const TOPOLOGY_STRING_FIELDS: ReadonlySet<string> = new Set([
  'face',
  'faces',
  'edge',
  'edges',
  'seam',
  'seams',
  'targetFace',
  'referenceFace',
]);

/**
 * Shifts node-index prefixes inside topology ref strings (e.g. `"n1.top"` -> `"n3.top"`,
 * `"n1.side1|n1.top"` -> `"n3.side1|n3.top"`) using either an explicit `oldId -> newId` map
 * (for non-contiguous serials) or a uniform `nodeOffset`.
 */
export function rebaseTopologyRefString(
  raw: string,
  nodeOffset: number,
  idMap?: ReadonlyMap<string, string>,
): string {
  if ((nodeOffset === 0 && (!idMap || idMap.size === 0)) || !raw.includes('n')) return raw;
  return raw.replace(TOPOLOGY_NODE_REF_RE, (token) => {
    const mapped = idMap?.get(token);
    if (mapped) return mapped;
    return `n${Number(token.slice(1)) + nodeOffset}`;
  });
}

/**
 * Recursively rebases string topology references on a cloned `ModelNode` after `renumber()`.
 * Only rewrites known topology string fields so free-form text labels/IDs are untouched.
 */
export function rebaseTopologyRefStrings<T>(
  value: T,
  nodeOffset: number,
  idMap?: ReadonlyMap<string, string>,
): T {
  if ((nodeOffset === 0 && (!idMap || idMap.size === 0)) || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => rebaseTopologyRefStrings(item, nodeOffset, idMap)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (TOPOLOGY_STRING_FIELDS.has(k)) {
      if (typeof v === 'string') {
        out[k] = rebaseTopologyRefString(v, nodeOffset, idMap);
      } else if (Array.isArray(v)) {
        out[k] = v.map((item) => (typeof item === 'string' ? rebaseTopologyRefString(item, nodeOffset, idMap) : item));
      } else {
        out[k] = v;
      }
    } else if (v !== null && typeof v === 'object') {
      out[k] = rebaseTopologyRefStrings(v, nodeOffset, idMap);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

/**
 * Resolves a decompiled peer body identifier for a referenced node index even when
 * `targetIdx` points to an intermediate transform node inside a placed `part` instance chain.
 */
export function lookupTargetBodyId(
  nodes: readonly ModelNode[],
  targetIdx: number,
  bodyIdOfNode: ReadonlyMap<number, string>,
): string | undefined {
  const direct = bodyIdOfNode.get(targetIdx);
  if (direct) return direct;

  const baseIdx = unwrapTransformNodeIndex(nodes, targetIdx);
  if (baseIdx !== targetIdx) {
    const baseId = bodyIdOfNode.get(baseIdx);
    if (baseId) return baseId;
  }

  let cur = targetIdx;
  const visited = new Set<number>();
  while (!visited.has(cur)) {
    visited.add(cur);
    const node = nodes[cur];
    if (!node) break;
    if (node.kind === 'translate' || node.kind === 'rotate' || node.kind === 'mirror') {
      cur = node.parent.node;
      const id = bodyIdOfNode.get(cur);
      if (id) return id;
      continue;
    }
    break;
  }
  return undefined;
}

export interface SubpartMaterialBindings {
  readonly defs: Map<string, BarocadMaterialDef>;
  readonly bodyMaterial: Map<string, string>;
}

const SUBPART_BODY_VERBS: ReadonlySet<string> = new Set([
  'box', 'cylinder', 'sphere', 'cone', 'torus', 'capsule', 'prism', 'extrude', 'revolve',
  'loft', 'sweep', 'sheet', 'gear', 'rack', 'spur_gear', 'helical_gear', 'bevel_gear',
  'worm', 'worm_wheel', 'shaft', 'bearing', 'bolt', 'nut', 'washer', 'cam', 'spring',
  'oring', 'pipe', 'strut', 'retaining_ring', 'pin',
]);

function serializeMaterialDef(def: BarocadMaterialDef): string {
  return JSON.stringify({
    base: def.base,
    metalness: def.metalness,
    roughness: def.roughness,
    opacity: def.opacity,
    clearcoat: def.clearcoat,
    clearcoatRoughness: def.clearcoatRoughness,
    emissive: def.emissive,
    emissiveStrength: def.emissiveStrength,
    transmission: def.transmission,
    ior: def.ior,
    film: def.film,
    alphaCutoff: def.alphaCutoff,
    finish: def.finish,
    finishScale: def.finishScale,
    finishStrength: def.finishStrength,
    finishAxis: def.finishAxis,
    brushDir: def.brushDir,
    mapping: def.mapping,
  });
}

const MATERIAL_ATTR_RE = /\bmaterial\s*=\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z_][A-Za-z0-9_-]*))/i;

function extractMaterialAttr(raw: string): string | undefined {
  const m = raw.match(MATERIAL_ATTR_RE);
  return m ? (m[1] ?? m[2] ?? m[3])?.trim() : undefined;
}

/**
 * Extracts `material <id> ...` definitions and body-level `material=<id>` assignments
 * from an imported `.barocad` source so PBR/finish properties survive import boundaries.
 */
export function extractSubpartMaterialBindings(source: string): SubpartMaterialBindings {
  const defs = new Map<string, BarocadMaterialDef>();
  const bodyMaterial = new Map<string, string>();
  const rawLines = source.split(/\r?\n/);
  let currentPartMaterial: string | undefined;

  for (const rawLine of rawLines) {
    const { text: uncommented, unterminatedCol } = stripCommentWithQuoteCheck(rawLine);
    if (unterminatedCol !== undefined) continue;
    const text = uncommented.trim();
    if (!text) continue;
    const indent = uncommented.length - uncommented.trimStart().length;
    if (indent === 0) currentPartMaterial = undefined;

    const head = parseCommandHead(text);
    if (head.verb === 'material' && head.rest) {
      const matHead = parseHyphenatedIdHead(head.rest);
      if (matHead) {
        try {
          defs.set(matHead.name, parseBarocadMaterialDef(matHead.name, matHead.rest.trim(), {}));
        } catch {
          // Skip materials requiring parent expression context.
        }
        continue;
      }
    }

    if (head.verb === 'part' && head.id !== undefined && text.endsWith(':')) {
      const matName = extractMaterialAttr((head.afterId ?? '').slice(0, -1));
      if (matName) currentPartMaterial = matName;
      continue;
    }

    if (SUBPART_BODY_VERBS.has(head.verb) && head.id !== undefined) {
      const matName = extractMaterialAttr(head.afterId ?? '') ?? currentPartMaterial;
      if (matName) {
        bodyMaterial.set(head.id, matName);
      }
    }
  }

  return { defs, bodyMaterial };
}

/**
 * Merges a child material definition into the parent `materialsMap` without clobbering
 * distinct definitions that share the same local material name.
 */
export function mergeSubpartMaterialDef(
  materialsMap: Map<string, BarocadMaterialDef>,
  preferredName: string,
  def: BarocadMaterialDef,
  aliasPrefix: string,
): BarocadMaterialDef {
  const sig = serializeMaterialDef(def);
  const existing = materialsMap.get(preferredName);
  if (existing && serializeMaterialDef(existing) === sig) {
    return existing;
  }
  // Always namespace imported child materials so subsequent top-level parent `material <name>`
  // declarations never fail with "Duplicate material name".
  const baseCandidate = `${aliasPrefix}_${preferredName}`.replace(/[^A-Za-z0-9_-]/g, '_');
  let candidate = baseCandidate;
  let seq = 2;
  while (materialsMap.has(candidate)) {
    const cur = materialsMap.get(candidate)!;
    if (serializeMaterialDef(cur) === sig) return cur;
    candidate = `${baseCandidate}_${seq++}`;
  }
  const renamed: BarocadMaterialDef = { ...def, name: candidate };
  materialsMap.set(candidate, renamed);
  return renamed;
}
