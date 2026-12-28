import type { ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import type { BarocadFlexPipeSpec } from '../types.js';
import { fmtNum, fmtVec3, isZeroVec3, transformSuffix } from './transformFolding.js';

const flexPipesByDoc = new WeakMap<StudioDoc, readonly BarocadFlexPipeSpec[]>();

/**
 * Records compiled `flex_pipe` specs against their `StudioDoc` instance so
 * `decompileStudioDocToBarocad(compiled.doc)` can emit lossless `flex_pipe` statements
 * without adding non-standard fields to the serialized `StudioDoc` JSON schema (#5625).
 */
export function registerCompiledFlexPipes(
  doc: StudioDoc,
  flexPipes: readonly BarocadFlexPipeSpec[],
): void {
  if (flexPipes.length > 0) {
    flexPipesByDoc.set(doc, flexPipes);
  }
}

export function buildFlexPipeIndexMap(
  doc: StudioDoc,
  explicit?: readonly BarocadFlexPipeSpec[],
): Map<number, BarocadFlexPipeSpec> {
  const list = explicit ?? flexPipesByDoc.get(doc) ?? [];
  const map = new Map<number, BarocadFlexPipeSpec>();
  for (const fp of list) {
    map.set(fp.nodeIndex, fp);
  }
  return map;
}

function isDefaultDirFrom(
  anchorA: readonly [number, number, number],
  anchorB: readonly [number, number, number],
  dirFrom: readonly [number, number, number],
): boolean {
  const dx = anchorB[0] - anchorA[0];
  const dy = anchorB[1] - anchorA[1];
  const dz = anchorB[2] - anchorA[2];
  const chord = Math.hypot(dx, dy, dz) || 1;
  const def: readonly [number, number, number] = Math.abs(dz / chord) > 0.99 ? [1, 0, 0] : [0, 0, 1];
  return (
    Math.abs(dirFrom[0] - def[0]) < 1e-5
    && Math.abs(dirFrom[1] - def[1]) < 1e-5
    && Math.abs(dirFrom[2] - def[2]) < 1e-5
  );
}

function isDefaultDirTo(
  dirFrom: readonly [number, number, number],
  dirTo: readonly [number, number, number],
): boolean {
  return (
    Math.abs(dirTo[0] + dirFrom[0]) < 1e-5
    && Math.abs(dirTo[1] + dirFrom[1]) < 1e-5
    && Math.abs(dirTo[2] + dirFrom[2]) < 1e-5
  );
}

export function tryDecompileFlexPipeNode(
  node: ModelNode,
  nodeIdx: number,
  terminalIdx: number,
  flexPipeByNode: ReadonlyMap<number, BarocadFlexPipeSpec>,
  id: string,
  suffix: string,
  lines: string[],
): boolean {
  if (node.kind !== 'sweep-curve') return false;
  const fp = flexPipeByNode.get(terminalIdx) ?? flexPipeByNode.get(nodeIdx);
  if (!fp) return false;
  const useLocal = Boolean(fp.localAnchorA && fp.localAnchorB && fp.localDirFrom && fp.localDirTo && fp.worldRot && fp.worldAt);
  const anchorA = useLocal ? fp.localAnchorA! : fp.anchorA;
  const anchorB = useLocal ? fp.localAnchorB! : fp.anchorB;
  const dirFrom = useLocal ? fp.localDirFrom! : fp.dirFrom;
  const dirTo = useLocal ? fp.localDirTo! : fp.dirTo;
  const fromPrefix = fp.partA ? `${fp.partA}` : '';
  const toPrefix = fp.partB ? `${fp.partB}` : '';
  const wallArg = fp.wall !== undefined ? ` wall=${fmtNum(fp.wall)}` : '';
  const lenArg = fp.length !== undefined ? ` length=${fmtNum(fp.length)}` : '';
  const sagArg = fp.sag > 0 ? ` sag=${fmtNum(fp.sag)}` : '';
  const dirFromArg = !isDefaultDirFrom(anchorA, anchorB, dirFrom) && !isZeroVec3(dirFrom)
    ? ` dir_from=${fmtVec3(dirFrom)}`
    : '';
  const dirToArg = !isDefaultDirTo(dirFrom, dirTo) && !isZeroVec3(dirTo)
    ? ` dir_to=${fmtVec3(dirTo)}`
    : '';
  const minBendArg = fp.minBendR !== undefined ? ` min_bend_r=${fmtNum(fp.minBendR)}` : '';
  lines.push(
    `flex_pipe ${id} from=${fromPrefix}${fmtVec3(anchorA)} to=${toPrefix}${fmtVec3(anchorB)} r=${fmtNum(fp.r)}${wallArg}${lenArg}${sagArg}${dirFromArg}${dirToArg}${minBendArg}${suffix}`,
  );
  if (useLocal) {
    const tSuffix = transformSuffix([fp.worldRot![0], fp.worldRot![1], fp.worldRot![2]], [fp.worldAt![0], fp.worldAt![1], fp.worldAt![2]]);
    if (tSuffix) lines.push(`transform ${id}${tSuffix}`);
  }
  return true;
}
