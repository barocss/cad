import { bodyKey, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  eulerXYZToMat3,
  mat3ToEulerXYZ,
  mulMat3,
  mulMat3Vec3,
} from '../compiler/parseHelpers.js';
import type { BarocadInstanceSpec, BarocadFlexPipeSpec } from '../types.js';
import { fmtNum, transformSuffix } from './transformFolding.js';

const instancesByDoc = new WeakMap<StudioDoc, readonly BarocadInstanceSpec[]>();

/**
 * Records compiled `part`/`subassembly` placement instances against their `StudioDoc`
 * so `decompileStudioDocToBarocad(compiled.doc)` can reconstruct `part`, `subassembly`,
 * and `place` hierarchy losslessly without adding fields to the serialized `StudioDoc` schema (#5656).
 */
export function registerCompiledInstances(
  doc: StudioDoc,
  instances: readonly BarocadInstanceSpec[],
): void {
  if (instances.length > 0) {
    instancesByDoc.set(doc, instances);
  }
}

type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

function transposeMat3(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

function relativeTransform(
  parentRot: readonly [number, number, number],
  parentAt: readonly [number, number, number],
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
): { rot: [number, number, number]; at: [number, number, number] } {
  const invR = transposeMat3(eulerXYZToMat3(parentRot));
  const relR = mulMat3(invR, eulerXYZToMat3(childRot));
  const diff: [number, number, number] = [
    childAt[0] - parentAt[0],
    childAt[1] - parentAt[1],
    childAt[2] - parentAt[2],
  ];
  const relAt = mulMat3Vec3(invR, diff);
  const relRot = mat3ToEulerXYZ(relR);
  return {
    rot: relRot.map((v) => (Math.abs(v) < 1e-6 ? 0 : v)) as [number, number, number],
    at: relAt.map((v) => (Math.abs(v) < 1e-6 ? 0 : v)) as [number, number, number],
  };
}

function isBodyRefObj(v: unknown): v is { node: number; side: string } {
  return (
    v !== null &&
    typeof v === 'object' &&
    typeof (v as { node?: unknown }).node === 'number' &&
    typeof (v as { side?: unknown }).side === 'string'
  );
}

const INDEX_FIELDS = new Set([
  'sketch', 'profile', 'path', 'pathNode', 'rail', 'skeleton', 'frame', 'gusset', 'cap', 'opening', 'gland', 'toolSketch',
]);

function collectNodeDeps(node: ModelNode, out: Set<number>): void {
  const rec = node as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (k === 'id' || v === undefined || v === null) continue;
    if (isBodyRefObj(v)) {
      out.add(v.node);
    } else if (INDEX_FIELDS.has(k) && typeof v === 'number') {
      out.add(v);
    } else if (k === 'sections' && Array.isArray(v)) {
      for (const s of v) {
        if (typeof s === 'number') out.add(s);
        else if (s && typeof s === 'object' && typeof (s as { sketch?: unknown }).sketch === 'number') {
          out.add((s as { sketch: number }).sketch);
        }
      }
    } else if (k === 'from' && Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === 'number') out.add(item);
      }
    } else if (k === 'wheels' && Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === 'number') out.add(item);
      }
    } else if ((k === 'targets' || k === 'tools' || k === 'sides') && Array.isArray(v)) {
      for (const item of v) {
        if (isBodyRefObj(item)) out.add(item.node);
        else if (item && typeof item === 'object') {
          const t = (item as { target?: unknown; parent?: unknown }).target ?? (item as { parent?: unknown }).parent;
          if (isBodyRefObj(t)) out.add(t.node);
        }
      }
    }
  }
}

function remapNodeIndices(node: ModelNode, map: ReadonlyMap<number, number>, newId: string): ModelNode {
  const clone = JSON.parse(JSON.stringify(node)) as Record<string, unknown>;
  clone.id = newId;
  for (const [k, v] of Object.entries(clone)) {
    if (k === 'id' || v === undefined || v === null) continue;
    if (isBodyRefObj(v)) {
      const m = map.get(v.node);
      if (m !== undefined) v.node = m;
    } else if (INDEX_FIELDS.has(k) && typeof v === 'number') {
      const m = map.get(v);
      if (m !== undefined) clone[k] = m;
    } else if (k === 'sections' && Array.isArray(v)) {
      for (let idx = 0; idx < v.length; idx++) {
        const s = v[idx];
        if (typeof s === 'number') {
          const m = map.get(s);
          if (m !== undefined) v[idx] = m;
        } else if (s && typeof s === 'object' && typeof (s as { sketch?: unknown }).sketch === 'number') {
          const m = map.get((s as { sketch: number }).sketch);
          if (m !== undefined) (s as { sketch: number }).sketch = m;
        }
      }
    } else if (k === 'from' && Array.isArray(v)) {
      for (let idx = 0; idx < v.length; idx++) {
        const item = v[idx];
        if (typeof item === 'number') {
          const m = map.get(item);
          if (m !== undefined) v[idx] = m;
        }
      }
    } else if (k === 'wheels' && Array.isArray(v)) {
      for (let idx = 0; idx < v.length; idx++) {
        const item = v[idx];
        if (typeof item === 'number') {
          const m = map.get(item);
          if (m !== undefined) v[idx] = m;
        }
      }
    } else if ((k === 'targets' || k === 'tools' || k === 'sides') && Array.isArray(v)) {
      for (const item of v) {
        if (isBodyRefObj(item)) {
          const m = map.get(item.node);
          if (m !== undefined) item.node = m;
        } else if (item && typeof item === 'object') {
          const obj = item as { target?: unknown; parent?: unknown };
          if (isBodyRefObj(obj.target)) {
            const m = map.get(obj.target.node);
            if (m !== undefined) obj.target.node = m;
          }
          if (isBodyRefObj(obj.parent)) {
            const m = map.get(obj.parent.node);
            if (m !== undefined) obj.parent.node = m;
          }
        }
      }
    }
  }
  return clone as unknown as ModelNode;
}

function stripTrailingInstanceTransform(
  nodes: readonly ModelNode[],
  terminalIdx: number,
  instRot: readonly [number, number, number],
  instAt: readonly [number, number, number],
  consumerCount: ReadonlyMap<number, number>,
): { localRootIdx: number; residualRot: [number, number, number]; residualAt: [number, number, number] } {
  let cur = terminalIdx;
  let rot: [number, number, number] = [0, 0, 0];
  let at: [number, number, number] = [0, 0, 0];
  const matRot = (v: [number, number, number], axis: 'x' | 'y' | 'z', angle: number): [number, number, number] => {
    const r = (angle * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    if (axis === 'x') return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
    if (axis === 'y') return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
    return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
  };
  let accumR: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  while (true) {
    const n = nodes[cur];
    if (!n) break;
    if (n.kind === 'translate' && (consumerCount.get(n.parent.node) ?? 0) === 1) {
      const ox = typeof n.offset[0] === 'number' ? n.offset[0] : 0;
      const oy = typeof n.offset[1] === 'number' ? n.offset[1] : 0;
      const oz = typeof n.offset[2] === 'number' ? n.offset[2] : 0;
      at = [at[0] + ox, at[1] + oy, at[2] + oz];
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'rotate' && !n.axisVector && !n.pivot && (consumerCount.get(n.parent.node) ?? 0) === 1) {
      at = matRot(at, n.axis, n.angle);
      accumR = mulMat3(eulerXYZToMat3(n.axis === 'x' ? [n.angle, 0, 0] : n.axis === 'y' ? [0, n.angle, 0] : [0, 0, n.angle]), accumR);
      rot = mat3ToEulerXYZ(accumR);
      cur = n.parent.node;
      continue;
    }
    break;
  }
  const rel = relativeTransform(instRot, instAt, rot, at);
  return { localRootIdx: cur, residualRot: rel.rot, residualAt: rel.at };
}

function buildPartSubDoc(
  doc: StudioDoc,
  leaf: BarocadInstanceSpec,
  terminalByBodyName: ReadonlyMap<string, number>,
  consumerCount: ReadonlyMap<number, number>,
  materialByKey: ReadonlyMap<string, string>,
  forcedMaterials: Map<string, string>,
): { subDoc: StudioDoc; usedOrigIndices: Set<number> } | null {
  const nodes = doc.nodes ?? [];
  const usedOrigIndices = new Set<number>();
  const bodySpecs: { origTerminal: number; localRoot: number; localName: string; residualRot: [number, number, number]; residualAt: [number, number, number]; origKey: string }[] = [];
  const queue: number[] = [];

  for (const bid of leaf.bodyIds) {
    const termIdx = terminalByBodyName.get(bid);
    if (termIdx === undefined) return null;
    const stripped = stripTrailingInstanceTransform(nodes, termIdx, leaf.rot, leaf.at, consumerCount);
    const prefix = `${leaf.instanceName}.`;
    const localName = bid.startsWith(prefix) ? bid.slice(prefix.length) : bid;
    bodySpecs.push({
      origTerminal: termIdx,
      localRoot: stripped.localRootIdx,
      localName,
      residualRot: stripped.residualRot,
      residualAt: stripped.residualAt,
      origKey: bodyKey({ node: termIdx, side: 'solid' }, nodes),
    });
    if (!usedOrigIndices.has(stripped.localRootIdx)) {
      usedOrigIndices.add(stripped.localRootIdx);
      queue.push(stripped.localRootIdx);
    }
  }
  // Collect all ancestor nodes reachable from local roots (plus outer wrapper nodes for claiming).
  while (queue.length > 0) {
    const cur = queue.pop()!;
    const n = nodes[cur];
    if (!n) continue;
    const deps = new Set<number>();
    collectNodeDeps(n, deps);
    for (const d of deps) {
      if (!usedOrigIndices.has(d)) {
        usedOrigIndices.add(d);
        queue.push(d);
      }
    }
  }
  const ordered = [...usedOrigIndices].sort((a, b) => a - b);
  const remap = new Map<number, number>();
  ordered.forEach((orig, idx) => remap.set(orig, idx));
  const subNodes: ModelNode[] = ordered.map((orig, idx) => remapNodeIndices(nodes[orig], remap, `n${idx}`));
  const subBodies: Record<string, { name?: string; color?: string }> = {};
  for (const spec of bodySpecs) {
    let finalIdx = remap.get(spec.localRoot)!;
    const hasResidual = spec.residualRot.some((v) => Math.abs(v) > 1e-4) || spec.residualAt.some((v) => Math.abs(v) > 1e-4);
    if (hasResidual) {
      const [rx, ry, rz] = spec.residualRot;
      for (const [axis, angle] of [['x', rx], ['y', ry], ['z', rz]] as const) {
        if (Math.abs(angle) > 1e-4) {
          subNodes.push({ kind: 'rotate', parent: { node: finalIdx, side: 'solid' }, axis, angle, pivot: [0, 0, 0], id: `n${subNodes.length}` });
          finalIdx = subNodes.length - 1;
        }
      }
      if (spec.residualAt.some((v) => Math.abs(v) > 1e-4)) {
        subNodes.push({ kind: 'translate', parent: { node: finalIdx, side: 'solid' }, offset: [...spec.residualAt], id: `n${subNodes.length}` });
        finalIdx = subNodes.length - 1;
      }
    }
    const origMeta = doc.bodies?.[spec.origKey];
    const newKey = bodyKey({ node: finalIdx, side: 'solid' }, subNodes);
    const matName = materialByKey.get(spec.origKey);
    if (matName) forcedMaterials.set(newKey, matName);
    subBodies[newKey] = { ...(origMeta?.color ? { color: origMeta.color } : {}), name: spec.localName };
  }
  // Claim trailing outer transform nodes too so flat loop skips them.
  for (const spec of bodySpecs) {
    let cur = spec.origTerminal;
    while (cur !== spec.localRoot && nodes[cur]) {
      usedOrigIndices.add(cur);
      const n = nodes[cur];
      if (n.kind === 'translate' || n.kind === 'rotate') cur = n.parent.node;
      else break;
    }
  }
  return {
    subDoc: {
      format: doc.format,
      schema: doc.schema,
      nextId: subNodes.length,
      units: doc.units,
      parameters: {},
      outputs: {},
      nodes: subNodes,
      bodies: subBodies,
    },
    usedOrigIndices,
  };
}

/**
 * Reconstructs `part`, `subassembly`, and `place` blocks from registered compiled `instances`
 * so `decompile -> recompile` preserves `res.instances` metadata (#5656).
 * Returns null if no instances are registered or if any instance no longer matches `doc.bodies`.
 */
export function tryDecompileInstancesSection(
  doc: StudioDoc,
  decompileSubDoc: (subDoc: StudioDoc, forcedMaterials: ReadonlyMap<string, string>) => string,
  usedIds: Set<string>,
  partPrefixToBodyId: Map<string, string>,
  partPrefixToBodyIds: Map<string, string[]>,
  materialByKey: ReadonlyMap<string, string>,
  flexPipeByNode: ReadonlyMap<number, BarocadFlexPipeSpec>,
): { lines: string[]; claimedNodes: Set<number> } | null {
  const instances = instancesByDoc.get(doc);
  if (!instances || instances.length === 0 || !doc.nodes || !doc.bodies) return null;
  // Require every instance bodyId to exist in doc.bodies (protects against post-compile doc mutation).
  const terminalByBodyName = new Map<string, number>();
  for (let i = 0; i < doc.nodes.length; i++) {
    const key = bodyKey({ node: i, side: 'solid' }, doc.nodes);
    const meta = doc.bodies[key];
    if (meta?.name) terminalByBodyName.set(meta.name, i);
  }
  for (const inst of instances) {
    if (inst.bodyIds.length === 0) return null;
    for (const bid of inst.bodyIds) {
      if (!terminalByBodyName.has(bid)) return null;
    }
  }

  const consumerCount = new Map<number, number>();
  for (const n of doc.nodes) {
    if (!n) continue;
    const deps = new Set<number>();
    collectNodeDeps(n, deps);
    for (const d of deps) consumerCount.set(d, (consumerCount.get(d) ?? 0) + 1);
  }

  const byName = new Map<string, BarocadInstanceSpec>();
  for (const inst of instances) byName.set(inst.instanceName, inst);
  const directChildren = new Map<string, BarocadInstanceSpec[]>();
  const roots: BarocadInstanceSpec[] = [];
  for (const inst of instances) {
    let parentName: string | undefined;
    for (const cand of instances) {
      if (cand.instanceName === inst.instanceName) continue;
      if (inst.instanceName.startsWith(`${cand.instanceName}.`)) {
        if (!parentName || cand.instanceName.length > parentName.length) parentName = cand.instanceName;
      }
    }
    if (parentName) {
      const list = directChildren.get(parentName) ?? [];
      list.push(inst);
      directChildren.set(parentName, list);
    } else {
      roots.push(inst);
    }
  }

  const subTemplates = new Map<string, { sample: BarocadInstanceSpec; children: BarocadInstanceSpec[] }>();
  for (const inst of instances) {
    const kids = directChildren.get(inst.instanceName);
    if (kids && kids.length > 0 && !subTemplates.has(inst.templateName)) {
      subTemplates.set(inst.templateName, { sample: inst, children: kids });
    }
  }
  if (subTemplates.size === 0) return null;

  const partBodyLines = new Map<string, string[]>();
  const partBodyCount = new Map<string, number>();
  const partAppearanceSig = new Map<string, string>();
  const claimedNodes = new Set<number>();

  for (const inst of instances) {
    const kids = directChildren.get(inst.instanceName);
    if (kids && kids.length > 0) {
      continue;
    }
    const appSigParts: string[] = [];
    const forcedMaterials = new Map<string, string>();
    for (const bid of inst.bodyIds) {
      const termIdx = terminalByBodyName.get(bid);
      if (termIdx === undefined) return null;
      if (flexPipeByNode.has(termIdx)) return null;
      const origKey = bodyKey({ node: termIdx, side: 'solid' }, doc.nodes);
      const matName = materialByKey.get(origKey);
      const col = doc.bodies?.[origKey]?.color;
      appSigParts.push(`${matName ?? ''}|${col ?? ''}`);
    }
    const appSig = appSigParts.join(';');
    const built = buildPartSubDoc(doc, inst, terminalByBodyName, consumerCount, materialByKey, forcedMaterials);
    if (!built) return null;
    for (const idx of built.usedOrigIndices) {
      if (flexPipeByNode.has(idx)) return null;
      claimedNodes.add(idx);
    }
    if (!partBodyLines.has(inst.templateName)) {
      const text = decompileSubDoc(built.subDoc, forcedMaterials).trim();
      if (!text) return null;
      partBodyLines.set(inst.templateName, text.split('\n').map((l) => `  ${l}`));
      partBodyCount.set(inst.templateName, inst.bodyIds.length);
      partAppearanceSig.set(inst.templateName, appSig);
    } else if (
      partBodyCount.get(inst.templateName) !== inst.bodyIds.length ||
      partAppearanceSig.get(inst.templateName) !== appSig
    ) {
      return null;
    }
  }

  const out: string[] = [];
  for (const [tpl, bodyLines] of partBodyLines) {
    out.push(`part ${tpl}:`);
    out.push(...bodyLines);
    out.push('');
  }
  for (const [subTpl, { sample, children }] of subTemplates) {
    out.push(`subassembly ${subTpl}:`);
    for (const child of children) {
      const alias = child.instanceName.slice(sample.instanceName.length + 1);
      const rel = relativeTransform(sample.rot, sample.at, child.rot, child.at);
      out.push(`  place ${child.templateName} as ${alias}${transformSuffix(rel.rot, rel.at)}`);
    }
    out.push('');
  }
  for (const root of roots) {
    out.push(`place ${root.templateName} as ${root.instanceName}${transformSuffix([...root.rot], [...root.at])}`);
  }

  for (const inst of instances) {
    for (const bid of inst.bodyIds) {
      const sanitized = bid.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
      usedIds.add(bid);
      if (sanitized) usedIds.add(sanitized);
      if (!partPrefixToBodyId.has(inst.instanceName)) partPrefixToBodyId.set(inst.instanceName, bid);
      const list = partPrefixToBodyIds.get(inst.instanceName) ?? [];
      if (!list.includes(bid)) list.push(bid);
      partPrefixToBodyIds.set(inst.instanceName, list);
    }
  }
  return { lines: out, claimedNodes };
}

export { fmtNum };
