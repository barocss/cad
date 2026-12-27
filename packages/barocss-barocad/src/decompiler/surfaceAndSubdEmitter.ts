import type { ModelNode } from '@barocss/cad-model/doc';
import { emitSketchPrimitiveLines } from './sketchAndLoopDetectors.js';
import {
  detectPlaneSpec,
  fmtNum,
  fmtVec3,
  isZeroVec3,
  numDim,
  transformSuffix,
} from './transformFolding.js';

interface SurfaceAndSubdDecompileContext {
  readonly nodes: readonly ModelNode[];
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => {
    terminalIdx: number;
    rot: [number, number, number];
    at: [number, number, number];
  };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
  readonly nextSketchId: () => string;
}

function emitSketchNode(
  skNode: Extract<ModelNode, { kind: 'sketch' }>,
  skId: string,
  params: Readonly<Record<string, number>>,
  lines: string[],
): boolean {
  const planeSpec = detectPlaneSpec(skNode.plane);
  const origin: [number, number, number] = skNode.plane
    ? [skNode.plane.origin[0], skNode.plane.origin[1], skNode.plane.origin[2]]
    : [0, 0, 0];
  const atArg = !isZeroVec3(origin) ? ` at=${fmtVec3(origin)}` : '';
  const rotArg = !isZeroVec3(planeSpec.rot) ? ` rot=${fmtVec3(planeSpec.rot)}` : '';
  if (skNode.profile === 'polygon' && skNode.closed === false && skNode.points && skNode.points.length >= 2) {
    const ptsStr = skNode.points
      .map(([x, y]) => `[${fmtNum(numDim(x, params))}, ${fmtNum(numDim(y, params))}]`)
      .join(', ');
    lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
    lines.push(`  path [${ptsStr}]`);
    return true;
  }
  const bodyLines = emitSketchPrimitiveLines(skNode, params);
  if (bodyLines.length === 0) return false;
  lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
  lines.push(...bodyLines);
  return true;
}

function tryDetectSubdBoxCage(
  cage: { positions: readonly number[]; faces: readonly (readonly number[])[]; creases?: unknown; weightedCreases?: unknown },
): { size: [number, number, number]; divs: number; center: [number, number, number] } | null {
  if (
    (Array.isArray(cage.creases) && cage.creases.length > 0) ||
    (Array.isArray(cage.weightedCreases) && cage.weightedCreases.length > 0)
  ) {
    return null;
  }
  const faceCount = cage.faces.length;
  if (faceCount < 6 || faceCount % 6 !== 0) return null;
  const divs = Math.round(Math.sqrt(faceCount / 6));
  if (divs < 1 || divs > 6 || 6 * divs * divs !== faceCount) return null;
  const expectedVerts = 6 * divs * divs + 2;
  if (cage.positions.length !== expectedVerts * 3) return null;
  if (!cage.faces.every((f) => f.length === 4)) return null;

  let minX = Infinity; let maxX = -Infinity;
  let minY = Infinity; let maxY = -Infinity;
  let minZ = Infinity; let maxZ = -Infinity;
  for (let i = 0; i < cage.positions.length; i += 3) {
    const x = cage.positions[i];
    const y = cage.positions[i + 1];
    const z = cage.positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const w = maxX - minX;
  const d = maxY - minY;
  const h = maxZ - minZ;
  if (w <= 1e-6 || d <= 1e-6 || h <= 1e-6) return null;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const tol = Math.max(w, d, h) * 1e-5 + 1e-5;
  const gridSet = new Set<string>();
  for (let i = 0; i < cage.positions.length; i += 3) {
    const gx = Math.round(((cage.positions[i] - minX) / w) * divs);
    const gy = Math.round(((cage.positions[i + 1] - minY) / d) * divs);
    const gz = Math.round(((cage.positions[i + 2] - minZ) / h) * divs);
    if (gx < 0 || gx > divs || gy < 0 || gy > divs || gz < 0 || gz > divs) return null;
    if (gx !== 0 && gx !== divs && gy !== 0 && gy !== divs && gz !== 0 && gz !== divs) return null;
    const ex = minX + (gx * w) / divs;
    const ey = minY + (gy * d) / divs;
    const ez = minZ + (gz * h) / divs;
    if (
      Math.abs(cage.positions[i] - ex) > tol ||
      Math.abs(cage.positions[i + 1] - ey) > tol ||
      Math.abs(cage.positions[i + 2] - ez) > tol
    ) {
      return null;
    }
    gridSet.add(`${gx},${gy},${gz}`);
  }
  if (gridSet.size !== expectedVerts) return null;
  return { size: [w, d, h], divs, center: [cx, cy, cz] };
}

function fmtExactNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Object.is(n, -0) ? '0' : String(n);
}

/**
 * Emits BaroCAD Wave-5A/6A statements for native `@barocss/cad-model` surface & SubD nodes
 * (`surface-extrude`, `surface-revolve`, `surface-loft`, `surface-sweep`, `surface-patch`, `thicken`, `cap-surface`, `subd`).
 */
export function tryDecompileSurfaceOrSubdNode(
  node: ModelNode,
  i: number,
  ctx: SurfaceAndSubdDecompileContext,
  lines: string[],
): boolean {
  const { nodes, params, bodyIdOfNode, foldTransformChain, lookSuffixFor, emitTrailingTransformIfNeeded, nextSketchId } = ctx;

  if (node.kind === 'surface-extrude') {
    if (node.sketch === undefined || node.parent || node.edgeIndices?.length) return false;
    const skNode = nodes[node.sketch];
    if (!skNode || skNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const skId = nextSketchId();
    if (!emitSketchNode(skNode, skId, params, lines)) return false;
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const depth = numDim(node.distance, params, 10);
    const symArg = node.direction === 'symmetric' ? ' symmetric=true' : '';
    const draftArg = node.draftAngle && Math.abs(node.draftAngle) > 1e-6 ? ` draft=${fmtNum(node.draftAngle)}` : '';
    const flipArg = node.flip ? ' flip=true' : '';
    lines.push(
      `surface_extrude ${id} from ${skId} depth=${fmtNum(depth)}${symArg}${draftArg}${flipArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'surface-revolve') {
    const skNode = nodes[node.sketch];
    if (!skNode || skNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const skId = nextSketchId();
    if (!emitSketchNode(skNode, skId, params, lines)) return false;
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const axisDir = node.axis?.direction === 'x' ? 'x' : 'y';
    const angle = node.angle ?? 360;
    const angleArg = Math.abs(angle - 360) > 1e-4 ? ` angle=${fmtNum(angle)}` : '';
    const symArg = node.direction === 'symmetric' ? ' symmetric=true' : '';
    const flipArg = node.flip ? ' flip=true' : '';
    lines.push(
      `surface_revolve ${id} from ${skId} axis=${axisDir}${angleArg}${symArg}${flipArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'surface-loft') {
    const sectionNodes = node.sections.map((idx) => nodes[idx]);
    if (sectionNodes.length < 2 || !sectionNodes.every((n) => n && n.kind === 'sketch')) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const skIds: string[] = [];
    const stagedLines: string[] = [];
    for (const skNode of sectionNodes) {
      const skId = nextSketchId();
      if (!emitSketchNode(skNode as Extract<ModelNode, { kind: 'sketch' }>, skId, params, stagedLines)) {
        return false;
      }
      skIds.push(skId);
    }
    lines.push(...stagedLines);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const smoothArg = node.smooth ? ' smooth=true' : '';
    const closedArg = node.closed ? ' closed=true' : '';
    lines.push(
      `surface_loft ${id} from [${skIds.join(', ')}]${smoothArg}${closedArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'surface-sweep') {
    const profNode = nodes[node.profile];
    const pathNode = nodes[node.path];
    if (!profNode || profNode.kind !== 'sketch' || !pathNode || pathNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const stagedLines: string[] = [];
    const profId = nextSketchId();
    if (!emitSketchNode(profNode, profId, params, stagedLines)) return false;
    const pathId = nextSketchId();
    if (!emitSketchNode(pathNode, pathId, params, stagedLines)) return false;
    lines.push(...stagedLines);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const orientArg = node.orientation === 'parallel' ? ' orientation=parallel' : '';
    const twistArg = node.twistAngle !== undefined && Math.abs(node.twistAngle) > 1e-6
      ? ` twist=${fmtExactNum(node.twistAngle)}`
      : '';
    const scaleArg = node.endScale !== undefined && Math.abs(node.endScale - 1) > 1e-6
      ? ` scale=${fmtExactNum(node.endScale)}`
      : '';
    lines.push(
      `surface_sweep ${id} profile=${profId} path=${pathId}${orientArg}${twistArg}${scaleArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'surface-patch') {
    if (node.sketch === undefined || node.sides?.length || node.curves?.length || node.skeleton !== undefined) {
      return false;
    }
    const skNode = nodes[node.sketch];
    if (!skNode || skNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const skId = nextSketchId();
    if (!emitSketchNode(skNode, skId, params, lines)) return false;
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const contArg = node.continuity === 'G1' ? ' continuity=G1' : '';
    const bulgeArg = node.bulge !== undefined ? ` bulge=${fmtNum(node.bulge)}` : '';
    lines.push(`surface_patch ${id} from ${skId}${contArg}${bulgeArg}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'thicken') {
    if (!node.parent) return false;
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const thickness = numDim(node.thickness, params, 1);
    const dirArg = node.side === 'both' ? ' dir=both' : node.side === 'reverse' ? ' dir=in' : '';
    lines.push(`thicken ${parentId} t=${fmtNum(thickness)}${dirArg}`);
    bodyIdOfNode.set(i, parentId);
    emitTrailingTransformIfNeeded(parentId, i, lines);
    return true;
  }

  if (node.kind === 'cap-surface') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const modeArg = node.mode === 'sheet' ? ' mode=sheet' : '';
    lines.push(`cap ${parentId}${modeArg}`);
    bodyIdOfNode.set(i, parentId);
    emitTrailingTransformIfNeeded(parentId, i, lines);
    return true;
  }

  if (node.kind === 'subd') {
    if (node.mirror) return false;
    const detected = tryDetectSubdBoxCage(node.cage);
    if (!detected) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const finalAt: [number, number, number] = [
      at[0] + detected.center[0],
      at[1] + detected.center[1],
      at[2] + detected.center[2],
    ];
    const divsArg = detected.divs !== 1 ? ` divs=${detected.divs}` : '';
    const levelArg = node.steps === 2 || node.steps === 3 ? ` level=${node.steps}` : '';
    lines.push(
      `subd_box ${id} size=${fmtVec3(detected.size)}${divsArg}${levelArg}${transformSuffix(rot, finalAt)}${suffix}`,
    );
    return true;
  }

  return false;
}
