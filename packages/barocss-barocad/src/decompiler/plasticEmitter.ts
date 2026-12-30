import { bodyKey, prefixDoc, type BodyRef, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { cross3, dot3 } from '../compiler/parseHelpers.js';
import { SHEET_DIR_VECTORS } from '../compiler/sheetEdgeFrame.js';
import { evaluateBarocadDocCached } from '../compiler/sliceEvalCache.js';
import type { SliceBody } from '../compiler/types.js';
import { fmtNum, numDim } from './transformFolding.js';

interface PlasticDecompileContext {
  readonly doc: StudioDoc;
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
}

const PLASTIC_CARDINAL_DIRS: readonly (readonly [string, readonly [number, number, number]])[] = [
  ['top', SHEET_DIR_VECTORS.top],
  ['bottom', SHEET_DIR_VECTORS.bottom],
  ['front', SHEET_DIR_VECTORS.front],
  ['back', SHEET_DIR_VECTORS.back],
  ['left', SHEET_DIR_VECTORS.left],
  ['right', SHEET_DIR_VECTORS.right],
];

interface PlanarCandidate {
  readonly name: string;
  readonly normal: readonly [number, number, number];
  readonly centroid: readonly [number, number, number];
  readonly proj: number;
}

interface PlasticFaceEmission {
  readonly faceArg: string;
  readonly worldAt?: readonly [number, number, number];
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

function projectWorldToEnclosureUV(
  world: readonly [number, number, number],
  normal: readonly [number, number, number],
): [number, number] {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (az >= 1 - 1e-6) return [world[0], world[1]];
  if (ax >= 1 - 1e-6) return [world[1], world[2]];
  if (ay >= 1 - 1e-6) return [world[0], world[2]];
  const h = Math.hypot(normal[0], normal[1]);
  const uAxis: [number, number, number] = h > 1e-9 ? [-normal[1] / h, normal[0] / h, 0] : [1, 0, 0];
  const vAxis = cross3(normal, uAxis);
  return [dot3(world, uAxis), dot3(world, vAxis)];
}

function unprojectEnclosureUVToWorld(
  uv: readonly [number, number],
  normal: readonly [number, number, number],
  centroid: readonly [number, number, number],
): [number, number, number] {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (az >= 1 - 1e-6) return [uv[0], uv[1], centroid[2]];
  if (ax >= 1 - 1e-6) return [centroid[0], uv[0], uv[1]];
  if (ay >= 1 - 1e-6) return [uv[0], centroid[1], uv[1]];
  const h = Math.hypot(normal[0], normal[1]);
  const uAxis: [number, number, number] = h > 1e-9 ? [-normal[1] / h, normal[0] / h, 0] : [1, 0, 0];
  const vAxis = cross3(normal, uAxis);
  const d = dot3(centroid, normal);
  return [
    uv[0] * uAxis[0] + uv[1] * vAxis[0] + d * normal[0],
    uv[0] * uAxis[1] + uv[1] * vAxis[1] + d * normal[1],
    uv[0] * uAxis[2] + uv[1] * vAxis[2] + d * normal[2],
  ];
}

function pickCandidateByExtreme(candidates: readonly PlanarCandidate[], extreme: 'outer' | 'inner'): PlanarCandidate {
  let best = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (extreme === 'outer' ? candidates[i].proj > best.proj : candidates[i].proj < best.proj) {
      best = candidates[i];
    }
  }
  return best;
}

function pickCandidateByWorldAt(
  candidates: readonly PlanarCandidate[],
  dirVec: readonly [number, number, number],
  worldAt: readonly [number, number, number],
): PlanarCandidate {
  const targetProj = dot3(worldAt, dirVec);
  let best = candidates[0];
  let bestDist = Math.abs(best.proj - targetProj);
  for (let i = 1; i < candidates.length; i++) {
    const d = Math.abs(candidates[i].proj - targetProj);
    if (d < bestDist - 1e-5) {
      best = candidates[i];
      bestDist = d;
    }
  }
  return best;
}

function isFloorFaceName(faceName: string): boolean {
  return /(?:^|\.)floor(?:\.|#|$)/i.test(faceName);
}

function tryDisambiguateWithWorldAt(
  candidates: readonly PlanarCandidate[],
  dirVec: readonly [number, number, number],
  target: PlanarCandidate,
  uv: readonly [number, number] | undefined,
  token: string,
): PlasticFaceEmission | null {
  if (!uv) return null;
  const worldAt = unprojectEnclosureUVToWorld(uv, target.normal, target.centroid);
  const rounded: [number, number, number] = [
    Number(fmtNum(worldAt[0])),
    Number(fmtNum(worldAt[1])),
    Number(fmtNum(worldAt[2])),
  ];
  const picked = pickCandidateByWorldAt(candidates, dirVec, rounded);
  if (picked.name !== target.name) return null;
  const rtUv = projectWorldToEnclosureUV(rounded, picked.normal);
  if (Math.abs(rtUv[0] - uv[0]) > 5e-4 || Math.abs(rtUv[1] - uv[1]) > 5e-4) return null;
  return { faceArg: `face=${token}`, worldAt: rounded };
}

function resolvePlasticFaceEmission(
  doc: StudioDoc,
  parent: BodyRef,
  rawFace: string,
  preferExtreme: 'outer' | 'inner',
  uv?: readonly [number, number],
): PlasticFaceEmission {
  try {
    const subDoc = prefixDoc(doc, parent.node + 1);
    const ev = evaluateBarocadDocCached(subDoc);
    if (ev.ok) {
      const targetKey = bodyKey(parent, subDoc.nodes);
      const body = ev.bodies.find((b) => b.key === targetKey);
      if (body) {
        for (const [token, dirVec] of PLASTIC_CARDINAL_DIRS) {
          const candidates: PlanarCandidate[] = [];
          let target: PlanarCandidate | undefined;
          for (let idx = 0; idx < body.mesh.faces.length; idx++) {
            const f = body.mesh.faces[idx];
            if (f.kind !== 'plane' || !f.name || !f.normal) continue;
            if (dot3(f.normal, dirVec) < 0.99) continue;
            const centroid = faceCentroid(body, idx);
            const cand: PlanarCandidate = {
              name: f.name,
              normal: f.normal,
              centroid,
              proj: dot3(centroid, dirVec),
            };
            candidates.push(cand);
            if (f.name === rawFace && target === undefined) target = cand;
          }
          if (!target || candidates.length === 0) continue;

          const innerBest = pickCandidateByExtreme(candidates, 'inner');
          const outerBest = pickCandidateByExtreme(candidates, 'outer');

          if (token === 'top') {
            if (rawFace === innerBest.name) {
              const semantic = innerBest.name !== outerBest.name || isFloorFaceName(rawFace) ? 'floor' : 'top';
              return { faceArg: `face=${semantic}` };
            }
            if (rawFace === outerBest.name && preferExtreme === 'outer') {
              return { faceArg: 'face=top' };
            }
            const preferredToken = rawFace === outerBest.name
              ? 'top'
              : isFloorFaceName(rawFace) ? 'floor' : 'top';
            const disambig = tryDisambiguateWithWorldAt(candidates, dirVec, target, uv, preferredToken);
            if (disambig) return disambig;
            return { faceArg: `face=${JSON.stringify(rawFace)}` };
          }

          const defaultBest = preferExtreme === 'outer' ? outerBest : innerBest;
          if (rawFace === defaultBest.name) {
            return { faceArg: `face=${token}` };
          }
          const disambig = tryDisambiguateWithWorldAt(candidates, dirVec, target, uv, token);
          if (disambig) return disambig;
          return { faceArg: `face=${JSON.stringify(rawFace)}` };
        }
      }
    }
  } catch { /* Fall back to raw face ref. */ }
  return { faceArg: `face=${JSON.stringify(rawFace)}` };
}

function formatPlasticAtArg(
  uv: readonly [number, number],
  worldAt: readonly [number, number, number] | undefined,
): string {
  if (worldAt) {
    return `at=[${fmtNum(worldAt[0])}, ${fmtNum(worldAt[1])}, ${fmtNum(worldAt[2])}]`;
  }
  return `at=[${fmtNum(uv[0])}, ${fmtNum(uv[1])}]`;
}

/**
 * Emits BaroCAD Wave-2 plastic/enclosure statements for native `@barocss/cad-model` nodes
 * (`rib`, `mounting-boss`, `lip-groove`, `snap-fit`, `vent`).
 */
export function tryDecompilePlasticNode(
  node: ModelNode,
  i: number,
  ctx: PlasticDecompileContext,
  lines: string[],
): boolean {
  const { doc, params, bodyIdOfNode, resolveBranchAlias, emitTrailingTransformIfNeeded } = ctx;

  if (node.kind === 'rib') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    if (node.from && node.to && node.thickness !== undefined && node.height !== undefined) {
      const f0 = numDim(node.from[0], params, 0);
      const f1 = numDim(node.from[1], params, 0);
      const f2 = numDim(node.from[2], params, 0);
      const t0 = numDim(node.to[0], params, 0);
      const t1 = numDim(node.to[1], params, 0);
      const t2 = numDim(node.to[2], params, 0);
      const thickness = numDim(node.thickness, params, 1.5);
      const totalH = numDim(node.height, params, 5);
      const rawN: readonly [number, number, number] = node.normal ?? [0, 0, 1];
      const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]) || 1;
      const n: readonly [number, number, number] = [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen];
      const embed = Math.min(0.5, Math.max(0.1, thickness * 0.25));
      const shift = totalH > embed + 1e-3 ? embed : 0;
      const bf: [number, number, number] = [f0 + n[0] * shift, f1 + n[1] * shift, f2 + n[2] * shift];
      const bt: [number, number, number] = [t0 + n[0] * shift, t1 + n[1] * shift, t2 + n[2] * shift];
      const h = totalH - shift;
      // Preserve oriented 3D rib semantics so recompile never downgrades it to a legacy AABB-only rib.
      lines.push(
        `rib ${parentId} from=[${fmtNum(bf[0])}, ${fmtNum(bf[1])}, ${fmtNum(bf[2])}] to=[${fmtNum(bt[0])}, ${fmtNum(bt[1])}, ${fmtNum(bt[2])}] t=${fmtNum(thickness)} h=${fmtNum(h)} dir=[${fmtNum(n[0])}, ${fmtNum(n[1])}, ${fmtNum(n[2])}]${asArg}`,
      );
      bodyIdOfNode.set(i, outId);
      emitTrailingTransformIfNeeded(outId, i, lines);
      return true;
    }
    const x0 = numDim(node.min[0], params, 0);
    const y0 = numDim(node.min[1], params, 0);
    const z0 = numDim(node.min[2], params, 0);
    const x1 = numDim(node.max[0], params, 0);
    const y1 = numDim(node.max[1], params, 0);
    const z1 = numDim(node.max[2], params, 0);
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const alongX = dx >= dy;
    const t = alongX ? dy : dx;
    const embed = Math.min(0.5, Math.max(0.1, t * 0.25));
    const zBase = z0 + embed;
    const h = z1 - zBase;
    const from: [number, number] = alongX ? [x0, (y0 + y1) / 2] : [(x0 + x1) / 2, y0];
    const to: [number, number] = alongX ? [x1, (y0 + y1) / 2] : [(x0 + x1) / 2, y1];
    lines.push(
      `rib ${parentId} from=[${fmtNum(from[0])}, ${fmtNum(from[1])}] to=[${fmtNum(to[0])}, ${fmtNum(to[1])}] t=${fmtNum(t)} h=${fmtNum(h)} at_z=${fmtNum(zBase)}${asArg}`,
    );
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'mounting-boss') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const cx = numDim(node.center[0], params, 0);
    const cy = numDim(node.center[1], params, 0);
    const uv: readonly [number, number] = [cx, cy];
    const faceEmission = resolvePlasticFaceEmission(doc, node.parent, node.face, 'inner', uv);
    const parts = [
      `boss ${parentId} od=${fmtNum(numDim(node.outerDiameter, params, 8))}`,
      `h=${fmtNum(numDim(node.height, params, 10))}`,
      formatPlasticAtArg(uv, faceEmission.worldAt),
      faceEmission.faceArg,
    ];
    if (node.holeDiameter !== undefined) parts.push(`id=${fmtNum(numDim(node.holeDiameter, params, 0))}`);
    if (node.holeDepth !== undefined) parts.push(`hole_depth=${fmtNum(numDim(node.holeDepth, params, 0))}`);
    if (node.draft !== undefined && node.draft > 0) parts.push(`draft=${fmtNum(node.draft)}`);
    if (node.ribCount !== undefined && node.ribCount > 0) parts.push(`ribs=${node.ribCount}`);
    if (node.ribThickness !== undefined) parts.push(`rib_t=${fmtNum(numDim(node.ribThickness, params, 0))}`);
    if (node.ribHeight !== undefined) parts.push(`rib_h=${fmtNum(numDim(node.ribHeight, params, 0))}`);
    if (node.ribLength !== undefined) parts.push(`rib_len=${fmtNum(numDim(node.ribLength, params, 0))}`);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'lip-groove') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `lip_groove ${parentId} kind=${node.mode ?? 'lip'}`,
      `h=${fmtNum(numDim(node.lipHeight, params, 2))}`,
      `t=${fmtNum(numDim(node.lipThickness, params, 1))}`,
    ];
    if (node.clearance !== undefined && numDim(node.clearance, params, 0) > 0) {
      parts.push(`clearance=${fmtNum(numDim(node.clearance, params, 0))}`);
    }
    if (node.side) parts.push(`side=${node.side}`);
    parts.push(resolvePlasticFaceEmission(doc, node.parent, node.face, 'outer').faceArg);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'snap-fit') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const px = numDim(node.position[0], params, 0);
    const py = numDim(node.position[1], params, 0);
    const uv: readonly [number, number] = [px, py];
    const faceEmission = resolvePlasticFaceEmission(doc, node.parent, node.face, 'outer', uv);
    const parts = [
      `snap_fit ${parentId} ${formatPlasticAtArg(uv, faceEmission.worldAt)}`,
      `len=${fmtNum(numDim(node.beamLength, params, 8))}`,
      `w=${fmtNum(numDim(node.width, params, 5))}`,
      `t=${fmtNum(numDim(node.baseThickness, params, 1.6))}`,
      `tip_t=${fmtNum(numDim(node.tipThickness, params, 1.1))}`,
      `hook=${fmtNum(numDim(node.hookUndercut, params, 1))}`,
    ];
    if (node.direction !== undefined && Math.abs(node.direction) > 1e-4) parts.push(`dir=${fmtNum(node.direction)}`);
    if (node.entryAngle !== undefined) parts.push(`entry=${fmtNum(node.entryAngle)}`);
    if (node.retentionAngle !== undefined) parts.push(`retention=${fmtNum(node.retentionAngle)}`);
    parts.push(faceEmission.faceArg);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'vent') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const cx = node.center ? numDim(node.center[0], params, 0) : 0;
    const cy = node.center ? numDim(node.center[1], params, 0) : 0;
    const uv: readonly [number, number] = [cx, cy];
    const faceEmission = resolvePlasticFaceEmission(doc, node.parent, node.face, 'outer', uv);
    const pat = node.pattern === 'linear' ? 'slots' : node.pattern;
    const parts = [
      `vent ${parentId} pattern=${pat}`,
      `w=${fmtNum(numDim(node.width ?? 20, params, 20))}`,
      ...(node.boundary === 'circle' ? [] : [`h=${fmtNum(numDim(node.height ?? 10, params, 10))}`]),
      `rib_w=${fmtNum(numDim(node.sparWidth, params, 1.5))}`,
      `slot_w=${fmtNum(numDim(node.slotWidth, params, 2))}`,
    ];
    if (node.rimWidth !== undefined) parts.push(`rim=${fmtNum(numDim(node.rimWidth, params, 1.5))}`);
    if (node.depth !== undefined) parts.push(`depth=${fmtNum(numDim(node.depth, params, 0))}`);
    if (node.angle !== undefined && Math.abs(node.angle) > 1e-4) parts.push(`angle=${fmtNum(node.angle)}`);
    if (node.spokeCount !== undefined) parts.push(`count=${node.spokeCount}`);
    parts.push(formatPlasticAtArg(uv, faceEmission.worldAt));
    parts.push(faceEmission.faceArg);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  return false;
}
