import type { Dim, ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import { composePlacementSuffix, fmtNum, numDim } from './transformFolding.js';

export interface SharedDecompileContext {
  readonly doc: StudioDoc;
  readonly nodes: readonly ModelNode[];
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
  readonly nextSketchId: () => string;
}

export function optDimArg(key: string, val: Dim | undefined, params: Readonly<Record<string, number>>): string {
  return val !== undefined ? `${key}=${fmtNum(numDim(val, params, 0))}` : '';
}

export function placementSuffix(
  center: readonly [Dim, Dim] | undefined,
  from: Dim | undefined,
  rotation: number | undefined,
  rot: [number, number, number],
  at: [number, number, number],
  params: Readonly<Record<string, number>>,
): string {
  const localAt: [number, number, number] = [
    center ? numDim(center[0], params, 0) : 0,
    center ? numDim(center[1], params, 0) : 0,
    from !== undefined ? numDim(from, params, 0) : 0,
  ];
  const localRot: [number, number, number] = [0, 0, rotation ?? 0];
  return composePlacementSuffix(rot, at, localRot, localAt);
}
