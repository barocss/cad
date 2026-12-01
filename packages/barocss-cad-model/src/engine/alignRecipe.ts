import { CadPartLimits } from '@barocss/cad';
import { NODE_EXTRA_FIELDS } from '../doc/types';

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const recipeFields = new Set(['kind', 'version', 'parent', 'source', 'target', 'gap', 'lineUp', 'orientation', 'spinDeg']);
const faceFields = new Set(['feature', 'face', 'axis', 'sign']);
const targetFields = new Set([...faceFields, 'body']);

function bodyIndex(value: unknown, index: number): number | null {
  if (!record(value) || Object.keys(value).length !== 2 || value.side !== 'solid') return null;
  const node = value.node;
  return typeof node === 'number' && Number.isSafeInteger(node) && node >= 0 && node < index ? node : null;
}

function faceValid(value: unknown, fields: Set<string>, producer: unknown): boolean {
  return record(value) && Object.keys(value).length === fields.size && Object.keys(value).every(key => fields.has(key))
    && record(producer) && typeof value.feature === 'string' && /^n\d+$/.test(value.feature) && producer.id === value.feature
    && typeof value.face === 'string' && value.face.length > 0 && value.face.length <= 256 && !value.face.includes('+')
    && (value.axis === 'x' || value.axis === 'y' || value.axis === 'z') && (value.sign === -1 || value.sign === 1);
}

export function alignRecipeProblem(node: Record<string, unknown>, index: number, nodes: readonly unknown[]): string | null {
  if (node.version !== 1 || Object.keys(node).some(key => !recipeFields.has(key) && !(NODE_EXTRA_FIELDS as readonly string[]).includes(key))) return 'Align: the saved recipe is invalid.';
  if (typeof node.gap !== 'number' || !Number.isFinite(node.gap) || Math.abs(node.gap) > CadPartLimits.length
    || (node.lineUp !== 'touch' && node.lineUp !== 'centre')) return 'Align: enter a bounded Gap and a Line up option.';
  if (node.orientation !== undefined && node.orientation !== 'flush' && node.orientation !== 'coplanar') {
    return 'Align: choose orientation flush or coplanar.';
  }
  if (node.spinDeg !== undefined && (typeof node.spinDeg !== 'number' || !Number.isFinite(node.spinDeg) || Math.abs(node.spinDeg) > 360)) {
    return 'Align: enter a Spin angle from −360° to 360°.';
  }
  const parent = bodyIndex(node.parent, index);
  if (parent === null || !faceValid(node.source, faceFields, nodes[parent])) return 'Align: select a named native source face on a preceding solid.';
  if (record(node.target) && Object.keys(node.target).length === 1 && Object.hasOwn(node.target, 'plane')) {
    const planeIdx = node.target.plane;
    if (typeof planeIdx !== 'number' || !Number.isSafeInteger(planeIdx) || planeIdx < 0 || planeIdx >= index) {
      return 'Align: target plane must reference an earlier construction plane.';
    }
    const targetNode = nodes[planeIdx];
    if (!record(targetNode) || (
      targetNode.kind !== 'plane-along-path'
      && targetNode.kind !== 'tangent-plane'
      && targetNode.kind !== 'plane-at-angle'
      && targetNode.kind !== 'three-point-plane'
      && targetNode.kind !== 'midplane'
    )) {
      return 'Align: target plane must be a construction plane.';
    }
    return null;
  }
  const target = record(node.target) ? bodyIndex(node.target.body, index) : null;
  if (target === null || parent === target || !faceValid(node.target, targetFields, nodes[target])) {
    return 'Align: select named native faces on two preceding solids.';
  }
  return null;
}

export function alignDocumentProblem(input: unknown): string | null {
  const pending: unknown[] = [input], seen = new Set<object>();
  while (pending.length) {
    const doc = pending.pop();
    if (!record(doc) || seen.has(doc)) continue;
    seen.add(doc);
    if (Array.isArray(doc.nodes)) {
      for (const [index, node] of doc.nodes.entries()) {
        if (record(node) && node.kind === 'align') {
          const problem = alignRecipeProblem(node, index, doc.nodes);
          if (problem) return problem;
        }
      }
    }
    if (Array.isArray(doc.instances)) for (const instance of doc.instances) if (record(instance)) pending.push(instance.doc);
    if (record(doc.pendingParts)) for (const part of Object.values(doc.pendingParts)) if (record(part)) pending.push(part.doc);
  }
  return null;
}
