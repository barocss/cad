import type { ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import type { BarocadFlexPipeSpec } from '../types.js';
import { fmtNum, fmtVec3, isZeroVec3 } from './transformFolding.js';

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
  fp: BarocadFlexPipeSpec,
): boolean {
  const dx = fp.anchorB[0] - fp.anchorA[0];
  const dy = fp.anchorB[1] - fp.anchorA[1];
  const dz = fp.anchorB[2] - fp.anchorA[2];
  const chord = Math.hypot(dx, dy, dz) || 1;
  const def: readonly [number, number, number] = Math.abs(dz / chord) > 0.99 ? [1, 0, 0] : [0, 0, 1];
  return (
    Math.abs(fp.dirFrom[0] - def[0]) < 1e-5
    && Math.abs(fp.dirFrom[1] - def[1]) < 1e-5
    && Math.abs(fp.dirFrom[2] - def[2]) < 1e-5
  );
}

function isDefaultDirTo(fp: BarocadFlexPipeSpec): boolean {
  return (
    Math.abs(fp.dirTo[0] + fp.dirFrom[0]) < 1e-5
    && Math.abs(fp.dirTo[1] + fp.dirFrom[1]) < 1e-5
    && Math.abs(fp.dirTo[2] + fp.dirFrom[2]) < 1e-5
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
  const fromPrefix = fp.partA ? `${fp.partA}` : '';
  const toPrefix = fp.partB ? `${fp.partB}` : '';
  const wallArg = fp.wall !== undefined ? ` wall=${fmtNum(fp.wall)}` : '';
  const lenArg = fp.length !== undefined ? ` length=${fmtNum(fp.length)}` : '';
  const sagArg = fp.sag > 0 ? ` sag=${fmtNum(fp.sag)}` : '';
  const dirFromArg = !isDefaultDirFrom(fp) && !isZeroVec3(fp.dirFrom)
    ? ` dir_from=${fmtVec3(fp.dirFrom)}`
    : '';
  const dirToArg = !isDefaultDirTo(fp) && !isZeroVec3(fp.dirTo)
    ? ` dir_to=${fmtVec3(fp.dirTo)}`
    : '';
  const minBendArg = fp.minBendR !== undefined ? ` min_bend_r=${fmtNum(fp.minBendR)}` : '';
  lines.push(
    `flex_pipe ${id} from=${fromPrefix}${fmtVec3(fp.anchorA)} to=${toPrefix}${fmtVec3(fp.anchorB)} r=${fmtNum(fp.r)}${wallArg}${lenArg}${sagArg}${dirFromArg}${dirToArg}${minBendArg}${suffix}`,
  );
  return true;
}
