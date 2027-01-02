import { vec3Near, cross3, fmtCurveNum as fmtAngle } from '../sharedHelpers.js';
import {
  bodyKey,
  type Dim,
  type DocPlane,
  type ModelNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { composeAffine } from '../compiler/parseHelpers.js';
import {
  IN_PLACE_MODIFIER_KINDS,
  isIdentitySharedTransform,
  mirrorPlanesEqual,
  resolveDecompiledMirrorAcrossArg,
  type MirrorPlaneSpec,
} from './fixedPointDatumHelpers.js';

export const SHELL_DIR_NAMES: readonly [string, readonly [number, number, number]][] = [
  ['top', [0, 0, 1]],
  ['bottom', [0, 0, -1]],
  ['front', [1, 0, 0]],
  ['back', [-1, 0, 0]],
  ['left', [0, 1, 0]],
  ['right', [0, -1, 0]],
];

export function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 1e6) / 1e6;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** High-precision angle formatter (9 decimals) so compound 3-axis Euler + mirror poses round-trip cleanly (#6215). */
export { fmtAngle };
export const fmtAngleVec3 = (v: readonly [number, number, number]): string =>
  `[${fmtAngle(v[0])}, ${fmtAngle(v[1])}, ${fmtAngle(v[2])}]`;
export const isZeroAngleVec3 = (v: readonly [number, number, number]): boolean =>
  Math.abs(v[0]) < 1e-8 && Math.abs(v[1]) < 1e-8 && Math.abs(v[2]) < 1e-8;

export function numDim(d: Dim | undefined, params: Readonly<Record<string, number>>, fallback = 0): number {
  if (typeof d === 'number') return Number.isFinite(d) ? d : fallback;
  if (d && typeof d === 'object' && 'parameter' in d && typeof d.parameter === 'string') {
    const val = params[d.parameter];
    return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  }
  return fallback;
}

export function fmtVec3(v: readonly [number, number, number]): string {
  return `[${fmtNum(v[0])}, ${fmtNum(v[1])}, ${fmtNum(v[2])}]`;
}

export function isZeroVec3(v: readonly [number, number, number]): boolean {
  return Math.abs(v[0]) < 1e-6 && Math.abs(v[1]) < 1e-6 && Math.abs(v[2]) < 1e-6;
}

export function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export { cross3 };

export { vec3Near };

export function rotateVec3(
  v: readonly [number, number, number],
  axis: 'x' | 'y' | 'z',
  angleDeg: number,
): [number, number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const [x, y, z] = v;
  if (axis === 'x') return [x, y * c - z * s, y * s + z * c];
  if (axis === 'y') return [x * c + z * s, y, -x * s + z * c];
  return [x * c - y * s, x * s + y * c, z];
}

export function applyEulerRot3(
  v: readonly [number, number, number],
  rot: readonly [number, number, number],
): [number, number, number] {
  let out: [number, number, number] = [v[0], v[1], v[2]];
  if (Math.abs(rot[0]) > 1e-6) out = rotateVec3(out, 'x', rot[0]);
  if (Math.abs(rot[1]) > 1e-6) out = rotateVec3(out, 'y', rot[1]);
  if (Math.abs(rot[2]) > 1e-6) out = rotateVec3(out, 'z', rot[2]);
  return out;
}

export function sanitizeId(raw: string | undefined, used: Set<string>, fallback: string): string {
  let base = (raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base) base = fallback;
  if (/^[0-9]/.test(base)) base = `b_${base}`;
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let k = 2;
  while (used.has(`${base}_${k}`)) k++;
  const unique = `${base}_${k}`;
  used.add(unique);
  return unique;
}

export function detectPlaneSpec(
  plane: DocPlane | undefined,
): { planeName: 'xy' | 'xz' | 'yz'; rot: [number, number, number]; isCanonical: boolean } {
  if (!plane) return { planeName: 'xy', rot: [0, 0, 0], isCanonical: true };
  const n = plane.normal;
  const x = plane.xAxis;
  if (vec3Near(n, [0, 0, 1]) && vec3Near(x, [1, 0, 0])) return { planeName: 'xy', rot: [0, 0, 0], isCanonical: true };
  if (vec3Near(n, [0, -1, 0]) && vec3Near(x, [1, 0, 0])) return { planeName: 'xz', rot: [0, 0, 0], isCanonical: true };
  if (vec3Near(n, [1, 0, 0]) && vec3Near(x, [0, 1, 0])) return { planeName: 'yz', rot: [0, 0, 0], isCanonical: true };

  const y = cross3(n, x);
  const sinY = Math.max(-1, Math.min(1, -x[2]));
  const ry = Math.asin(sinY);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(y[2], n[2]);
    rz = Math.atan2(x[1], x[0]);
  } else {
    rz = 0;
    rx = Math.atan2(-n[1], y[1]);
  }
  const toDeg = 180 / Math.PI;
  return {
    planeName: 'xy',
    rot: [rx * toDeg, ry * toDeg, rz * toDeg],
    isCanonical: false,
  };
}

export function isAxisAlignedNormal(plane: DocPlane | undefined): boolean {
  if (!plane) return true;
  const [nx, ny, nz] = plane.normal;
  return (
    (Math.abs(Math.abs(nx) - 1) <= 1e-5 && Math.abs(ny) <= 1e-5 && Math.abs(nz) <= 1e-5) ||
    (Math.abs(Math.abs(ny) - 1) <= 1e-5 && Math.abs(nx) <= 1e-5 && Math.abs(nz) <= 1e-5) ||
    (Math.abs(Math.abs(nz) - 1) <= 1e-5 && Math.abs(nx) <= 1e-5 && Math.abs(ny) <= 1e-5)
  );
}

export function detectRevolveAxis(plane: DocPlane | undefined): 'x' | 'y' | 'z' {
  if (!plane) return 'z';
  const [nx, ny, nz] = plane.normal;
  const [xx, xy] = plane.xAxis;
  if (Math.abs(ny + 1) < 1e-4 && Math.abs(nx) < 1e-4 && Math.abs(nz) < 1e-4) return 'z';
  if (Math.abs(nz - 1) < 1e-4 && Math.abs(xx) < 1e-4 && Math.abs(xy + 1) < 1e-4) return 'x';
  return 'y';
}

export function composeEulerWithAxisRot(
  prevRotDeg: readonly [number, number, number],
  axis: 'x' | 'y' | 'z',
  angleDeg: number,
): [number, number, number] {
  if (axis === 'z') {
    return [prevRotDeg[0], prevRotDeg[1], prevRotDeg[2] + angleDeg];
  }
  if (axis === 'y' && Math.abs(prevRotDeg[2]) < 1e-6) {
    return [prevRotDeg[0], prevRotDeg[1] + angleDeg, prevRotDeg[2]];
  }
  if (axis === 'x' && Math.abs(prevRotDeg[1]) < 1e-6 && Math.abs(prevRotDeg[2]) < 1e-6) {
    return [prevRotDeg[0] + angleDeg, prevRotDeg[1], prevRotDeg[2]];
  }
  const applyPrev = (v: [number, number, number]): [number, number, number] => {
    let out = v;
    if (Math.abs(prevRotDeg[0]) > 1e-6) out = rotateVec3(out, 'x', prevRotDeg[0]);
    if (Math.abs(prevRotDeg[1]) > 1e-6) out = rotateVec3(out, 'y', prevRotDeg[1]);
    if (Math.abs(prevRotDeg[2]) > 1e-6) out = rotateVec3(out, 'z', prevRotDeg[2]);
    return out;
  };
  const c0 = rotateVec3(applyPrev([1, 0, 0]), axis, angleDeg);
  const c1 = rotateVec3(applyPrev([0, 1, 0]), axis, angleDeg);
  const c2 = rotateVec3(applyPrev([0, 0, 1]), axis, angleDeg);
  const sinY = Math.max(-1, Math.min(1, -c0[2]));
  const ry = Math.asin(sinY);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(c1[2], c2[2]);
    rz = Math.atan2(c0[1], c0[0]);
  } else {
    rz = 0;
    rx = sinY > 0 ? Math.atan2(c1[0], c1[1]) : Math.atan2(-c1[0], c1[1]);
  }
  const toDeg = 180 / Math.PI;
  const clean = (d: number): number => (Math.abs(d) < 1e-9 ? 0 : d);
  return [clean(rx * toDeg), clean(ry * toDeg), clean(rz * toDeg)];
}

export function parentIndicesOf(node: ModelNode): number[] {
  const out: number[] = [];
  if ('parent' in node && node.parent && typeof node.parent === 'object' && 'node' in node.parent) {
    out.push((node.parent as { node: number }).node);
  }
  if ('left' in node && node.left && typeof node.left === 'object' && 'node' in node.left) {
    out.push((node.left as { node: number }).node);
  }
  if ('right' in node && node.right && typeof node.right === 'object' && 'node' in node.right) {
    out.push((node.right as { node: number }).node);
  }
  if ('tool' in node && node.tool && typeof node.tool === 'object') {
    if ('node' in node.tool) {
      out.push((node.tool as { node: number }).node);
    } else if ('kind' in node.tool && node.tool.kind === 'body' && 'target' in node.tool && node.tool.target && typeof node.tool.target === 'object' && 'node' in node.tool.target) {
      out.push((node.tool.target as { node: number }).node);
    }
  }
  if ('targets' in node && Array.isArray(node.targets)) {
    for (const t of node.targets) {
      if (t && typeof t === 'object' && 'node' in t && typeof t.node === 'number') out.push(t.node);
    }
  }
  for (const refKey of ['sheet', 'target'] as const) {
    if (refKey in node) {
      const refVal = (node as Record<string, unknown>)[refKey];
      if (refVal && typeof refVal === 'object' && 'node' in refVal && typeof (refVal as { node: unknown }).node === 'number') {
        out.push((refVal as { node: number }).node);
      }
    }
  }
  if ('tools' in node && Array.isArray(node.tools)) {
    for (const item of node.tools) {
      if (item && typeof item === 'object' && (item as { kind?: unknown }).kind === 'body') {
        const tgt = (item as { target?: unknown }).target;
        if (tgt && typeof tgt === 'object' && 'node' in tgt && typeof (tgt as { node: unknown }).node === 'number') {
          out.push((tgt as { node: number }).node);
        }
      }
    }
  }
  for (const sideKey of ['a', 'b'] as const) {
    if (sideKey in node) {
      const s = (node as Record<string, unknown>)[sideKey];
      const p = s && typeof s === 'object' ? (s as { parent?: unknown }).parent : undefined;
      if (p && typeof p === 'object' && 'node' in p && typeof (p as { node: unknown }).node === 'number') {
        out.push((p as { node: number }).node);
      }
    }
  }
  for (const listKey of ['uSides', 'vSides', 'sides'] as const) {
    if (listKey in node) {
      const list = (node as Record<string, unknown>)[listKey];
      if (Array.isArray(list)) {
        for (const item of list) {
          const p = item && typeof item === 'object' ? (item as { parent?: unknown }).parent : undefined;
          if (p && typeof p === 'object' && 'node' in p && typeof (p as { node: unknown }).node === 'number') {
            out.push((p as { node: number }).node);
          }
        }
      }
    }
  }
  const rec = node as unknown as Record<string, unknown>;
  for (const subKey of ['source', 'path', 'axis', 'referencePlane', 'parallelPlane', 'referencePoint'] as const) {
    const sub = rec[subKey];
    if (!sub || typeof sub !== 'object' || Array.isArray(sub)) continue;
    const subRec = sub as Record<string, unknown>;
    if (typeof subRec.node === 'number') out.push(subRec.node);
    for (const refKey of ['parent', 'body'] as const) {
      const refObj = subRec[refKey];
      if (refObj && typeof refObj === 'object' && typeof (refObj as { node?: unknown }).node === 'number') {
        out.push((refObj as { node: number }).node);
      }
    }
  }
  if (Array.isArray(rec.points)) {
    for (const pt of rec.points) {
      if (!pt || typeof pt !== 'object') continue;
      const pRef = (pt as Record<string, unknown>).parent;
      if (pRef && typeof pRef === 'object' && typeof (pRef as { node?: unknown }).node === 'number') {
        out.push((pRef as { node: number }).node);
      }
    }
  }
  return out;
}

export function transformSuffix(rot: [number, number, number], at: [number, number, number]): string {
  const parts: string[] = [];
  if (!isZeroAngleVec3(rot)) parts.push(`rot=${fmtAngleVec3(rot)}`);
  if (!isZeroVec3(at)) parts.push(`at=${fmtVec3(at)}`);
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

/**
 * Emits the transform suffix for `extrude` / `revolve` taking the default `pivot=sketch`
 * behavior into account so non-origin rotated sketches round-trip with zero drift (#6179).
 */
export function formatSketchOpTransformSuffix(
  rot: [number, number, number],
  atWorld: [number, number, number],
  skOrigin: readonly [number, number, number],
  hasPlaneRef: boolean,
): string {
  if (isZeroVec3(rot)) {
    return transformSuffix(rot, atWorld);
  }
  if (hasPlaneRef) {
    return `${transformSuffix(rot, atWorld)} pivot=origin`;
  }
  if (isZeroVec3(skOrigin)) {
    return transformSuffix(rot, atWorld);
  }
  if (isZeroVec3(atWorld)) {
    return `${transformSuffix(rot, [0, 0, 0])} pivot=origin`;
  }
  const rp = applyEulerRot3(skOrigin, rot);
  const atSketch: [number, number, number] = [
    atWorld[0] + rp[0] - skOrigin[0],
    atWorld[1] + rp[1] - skOrigin[1],
    atWorld[2] + rp[2] - skOrigin[2],
  ];
  if (isZeroVec3(atSketch)) {
    return transformSuffix(rot, [0, 0, 0]);
  }
  const round6Err = (v: readonly [number, number, number]): number =>
    Math.max(
      Math.abs(v[0] - Math.round(v[0] * 1e6) / 1e6),
      Math.abs(v[1] - Math.round(v[1] * 1e6) / 1e6),
      Math.abs(v[2] - Math.round(v[2] * 1e6) / 1e6),
    );
  // Preserve bit-exact world-origin translations (e.g. rotated boxes whose internal sketch sits at z=-h/2)
  // when converting to sketch-pivot coordinates would introduce 6-decimal rounding noise.
  if (round6Err(atWorld) <= 1e-11 && round6Err(atSketch) > 1e-11) {
    return `${transformSuffix(rot, atWorld)} pivot=origin`;
  }
  return transformSuffix(rot, atSketch);
}

export function composePlacementSuffix(
  parentRot: readonly [number, number, number],
  parentAt: readonly [number, number, number],
  localRot: readonly [number, number, number],
  localAt: readonly [number, number, number],
): string {
  const composed = composeAffine(parentRot, parentAt, localRot, localAt);
  return transformSuffix(composed.rot, composed.at);
}

export interface DecompiledThreadOpSpec {
  readonly d: number;
  readonly pitch: number;
  readonly length: number;
  readonly internal: boolean;
  readonly axis: 'x' | 'y' | 'z';
  readonly at?: readonly [number, number, number];
  readonly spec?: string;
  readonly toolNodeIndices: readonly number[];
}

export interface DecompileTransformContext {
  readonly folded: Set<number>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly partPrefixToBodyId: Map<string, string>;
  readonly partPrefixToBodyIds: Map<string, string[]>;
  readonly threadOpByBoolNodeIdx: ReadonlyMap<number, DecompiledThreadOpSpec>;
  readonly mirroredCloneOrigin: ReadonlyMap<number, number>;
  readonly mirroredCloneSources: ReadonlySet<number>;
  readonly flushDeferredPatternTransforms: (lines: string[]) => void;
  foldTransformChain(startIdx: number): {
    terminalIdx: number;
    rot: [number, number, number];
    at: [number, number, number];
  };
  peekTransformChain(startIdx: number): {
    terminalIdx: number;
    rot: [number, number, number];
    at: [number, number, number];
  };
  resolveBranchAlias(parentIdx: number, nodeIdx: number, parentId: string): {
    outId: string;
    asArg: string;
  };
  appearanceSuffixFor(terminalIdx: number, side?: 'solid' | 'negative' | 'positive' | `part${number}`): string;
  lookSuffixFor(terminalIdx: number): { id: string; suffix: string };
  emitTrailingTransformIfNeeded(targetId: string, nodeIdx: number, lines: string[], side?: 'solid' | 'negative' | 'positive'): void;
  consumeOrCloneRef(ref: { readonly node: number; readonly side?: string }, origId: string, consumerIdx: number, lines: string[]): string;
  tryEmitSharedTransformClone(nodeIdx: number, node: Extract<ModelNode, { kind: 'translate' | 'rotate' }>, parentId: string, lines: string[]): boolean;
  findKeptMirrorOriginal(parentNodeIdx: number, side: string): number | undefined;
}

export function createDecompileTransformContext(
  doc: StudioDoc,
  params: Readonly<Record<string, number>>,
  usedIds: Set<string>,
  materialByKey: ReadonlyMap<string, string>,
): DecompileTransformContext {
  const nodes = doc.nodes ?? [];
  const consumers = new Map<number, number[]>();
  for (let i = 0; i < nodes.length; i++) {
    if (!nodes[i] || nodes[i].suppressed) continue;
    for (const pIdx of parentIndicesOf(nodes[i])) {
      const arr = consumers.get(pIdx);
      if (arr) arr.push(i);
      else consumers.set(pIdx, [i]);
    }
  }

  const folded = new Set<number>();
  const bodyIdOfNode = new Map<number, string>();
  const partPrefixToBodyId = new Map<string, string>();
  const partPrefixToBodyIds = new Map<string, string[]>();
  const pushPrefixBodyId = (prefix: string, id: string): void => {
    const existing = partPrefixToBodyIds.get(prefix);
    if (!existing) {
      partPrefixToBodyIds.set(prefix, [id]);
    } else if (!existing.includes(id)) {
      existing.push(id);
    }
  };
  const threadOpByBoolNodeIdx = new Map<number, DecompiledThreadOpSpec>();

  const tryExtractThreadTool = (
    toolStartIdx: number,
    boolKind: 'union' | 'difference',
  ): DecompiledThreadOpSpec | null => {
    const chain: number[] = [];
    let cur = toolStartIdx;
    let tx = 0;
    let ty = 0;
    let tz = 0;
    let hasTranslate = false;
    let inferredAxis: 'x' | 'y' | 'z' = 'z';
    const seen = new Set<number>();
    while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
      seen.add(cur);
      const n = nodes[cur];
      if (!n) return null;
      if (n.kind === 'translate' && n.parent.side === 'solid') {
        chain.push(cur);
        tx += numDim(n.offset[0], params);
        ty += numDim(n.offset[1], params);
        tz += numDim(n.offset[2], params);
        hasTranslate = true;
        cur = n.parent.node;
        continue;
      }
      if (n.kind === 'rotate' && !n.axisVector && n.parent.side === 'solid') {
        chain.push(cur);
        if (n.axis === 'y' && Math.abs(n.angle - 90) < 1e-3) inferredAxis = 'x';
        else if (n.axis === 'x' && Math.abs(n.angle + 90) < 1e-3) inferredAxis = 'y';
        cur = n.parent.node;
        continue;
      }
      if (n.kind === 'revolve' && n.made?.command === 'thread') {
        const vals = n.made.values ?? {};
        const d = Number(vals.d);
        const pitch = Number(vals.pitch);
        const length = Number(vals.length);
        if (!Number.isFinite(d) || !Number.isFinite(pitch) || !Number.isFinite(length)) return null;
        const internal = Number(vals.internal) === 1 || boolKind === 'difference';
        const axis = vals.axis === 'x' || vals.axis === 'y' || vals.axis === 'z' ? vals.axis : 'z';
        const hasExplicitAt =
          vals.atX !== undefined && vals.atY !== undefined && vals.atZ !== undefined;
        const at: readonly [number, number, number] | undefined = hasExplicitAt
          ? [Number(vals.atX), Number(vals.atY), Number(vals.atZ)]
          : undefined;
        const spec = typeof vals.spec === 'string' && vals.spec.trim() ? vals.spec.trim() : undefined;
        return {
          d,
          pitch,
          length,
          internal,
          axis,
          ...(at ? { at } : {}),
          ...(spec ? { spec } : {}),
          toolNodeIndices: [n.sketch, cur, ...chain],
        };
      }
      if (n.kind === 'thread') {
        const d = numDim(n.diameter, params, 10);
        const pitch = numDim(n.pitch, params, 1.5);
        const length = numDim(n.length, params, 10);
        const at: readonly [number, number, number] | undefined =
          hasTranslate && !isZeroVec3([tx, ty, tz]) ? [tx, ty, tz] : undefined;
        return {
          d,
          pitch,
          length,
          internal: boolKind === 'difference',
          axis: inferredAxis,
          ...(at ? { at } : {}),
          toolNodeIndices: [cur, ...chain],
        };
      }
      return null;
    }
    return null;
  };

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n?.kind === 'union' && n.left.side === 'solid' && n.right.side === 'solid') {
      const spec = tryExtractThreadTool(n.right.node, 'union');
      if (spec) {
        threadOpByBoolNodeIdx.set(i, spec);
        for (const tIdx of spec.toolNodeIndices) folded.add(tIdx);
      }
    } else if (n?.kind === 'difference' && n.parent.side === 'solid' && n.tool.side === 'solid') {
      const spec = tryExtractThreadTool(n.tool.node, 'difference');
      if (spec) {
        threadOpByBoolNodeIdx.set(i, spec);
        for (const tIdx of spec.toolNodeIndices) folded.add(tIdx);
      }
    }
  }

  const findModifierTerminalIdx = (startIdx: number): number => {
    let cur = startIdx;
    const seen = new Set<number>([cur]);
    while (true) {
      const nextList = consumers.get(cur);
      if (!nextList || nextList.length !== 1) break;
      const nextIdx = nextList[0];
      if (seen.has(nextIdx)) break;
      const nextNode = nodes[nextIdx];
      if (!nextNode) break;
      const isThreadModifier =
        threadOpByBoolNodeIdx.has(nextIdx) &&
        ((nextNode.kind === 'union' && nextNode.left.node === cur) ||
          (nextNode.kind === 'difference' && nextNode.parent.node === cur));
      if (!IN_PLACE_MODIFIER_KINDS.has(nextNode.kind) && !isThreadModifier) break;
      seen.add(nextIdx);
      cur = nextIdx;
    }
    return cur;
  };

  const walkTransformChain = (
    startIdx: number,
    markFolded: boolean,
  ): { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] } => {
    let cur = startIdx;
    let rot: [number, number, number] = [0, 0, 0];
    let at: [number, number, number] = [0, 0, 0];
    while (true) {
      const nextList = consumers.get(cur);
      if (!nextList || nextList.length !== 1) break;
      const nextIdx = nextList[0];
      const nextNode = nodes[nextIdx];
      if (!nextNode) break;
      if (nextNode.kind === 'translate') {
        const dx = numDim(nextNode.offset[0], params);
        const dy = numDim(nextNode.offset[1], params);
        const dz = numDim(nextNode.offset[2], params);
        at = [at[0] + dx, at[1] + dy, at[2] + dz];
        if (markFolded) folded.add(nextIdx);
        cur = nextIdx;
        continue;
      }
      if (nextNode.kind === 'rotate' && !nextNode.axisVector) {
        const pivot: [number, number, number] = nextNode.pivot
          ? [numDim(nextNode.pivot[0], params), numDim(nextNode.pivot[1], params), numDim(nextNode.pivot[2], params)]
          : [0, 0, 0];
        const axis = nextNode.axis;
        const angle = nextNode.angle;
        if (isZeroVec3(pivot)) {
          if (!isZeroVec3(at)) {
            at = rotateVec3(at, axis, angle);
          }
        } else {
          const shifted: [number, number, number] = [at[0] - pivot[0], at[1] - pivot[1], at[2] - pivot[2]];
          const rotShifted = rotateVec3(shifted, axis, angle);
          at = [rotShifted[0] + pivot[0], rotShifted[1] + pivot[1], rotShifted[2] + pivot[2]];
        }
        rot = composeEulerWithAxisRot(rot, axis, angle);
        if (markFolded) folded.add(nextIdx);
        cur = nextIdx;
        continue;
      }
      break;
    }
    return { terminalIdx: cur, rot, at };
  };

  const peekTransformChain = (startIdx: number) => walkTransformChain(startIdx, false);
  const foldTransformChain = (startIdx: number) => walkTransformChain(startIdx, true);

  const appearanceSuffixFor = (terminalIdx: number, side: 'solid' | 'negative' | 'positive' | `part${number}` = 'solid'): string => {
    let key = bodyKey({ node: terminalIdx, side }, nodes);
    if (side === 'solid' && !doc.bodies?.[key]) {
      const p0Key = bodyKey({ node: terminalIdx, side: 'part0' }, nodes);
      if (doc.bodies?.[p0Key]) key = p0Key;
    }
    const bodyMeta = doc.bodies?.[key];
    const matName = materialByKey.get(key);
    const parts: string[] = [];
    if (matName) {
      parts.push(`material=${matName}`);
    } else if (bodyMeta?.color && /^#[0-9a-fA-F]{3,8}$/.test(bodyMeta.color)) {
      parts.push(`color="${bodyMeta.color}"`);
    }
    return parts.length > 0 ? ` ${parts.join(' ')}` : '';
  };

  const findKeptMirrorOriginal = (parentNodeIdx: number, side: string): number | undefined => {
    const cons = consumers.get(parentNodeIdx);
    if (!cons || cons.length < 2) return undefined;
    let hasReflectedMirror = false;
    let keepBranchIdx: number | undefined;
    for (const cIdx of cons) {
      const cn = nodes[cIdx];
      if (!cn) continue;
      if (cn.kind === 'mirror' && cn.keep === false && cn.parent.node === parentNodeIdx && cn.parent.side === side) {
        hasReflectedMirror = true;
      } else if (
        cn.kind === 'translate' &&
        cn.parent.node === parentNodeIdx &&
        cn.parent.side === side &&
        isZeroVec3([numDim(cn.offset[0], params), numDim(cn.offset[1], params), numDim(cn.offset[2], params)])
      ) {
        keepBranchIdx = cIdx;
      }
    }
    return hasReflectedMirror ? keepBranchIdx : undefined;
  };

  const findKeptMirrorOriginalTerminal = (startIdx: number): number | undefined => {
    let cur = startIdx;
    let found: number | undefined;
    const seen = new Set<number>();
    while (!seen.has(cur)) {
      seen.add(cur);
      const next = findKeptMirrorOriginal(cur, 'solid');
      if (next === undefined) break;
      found = next;
      cur = next;
    }
    return found;
  };

  const lookSuffixFor = (terminalIdx: number): { id: string; suffix: string } => {
    const key = bodyKey({ node: terminalIdx, side: 'solid' }, nodes);
    let bodyMeta = doc.bodies?.[key];
    let appearanceIdx = terminalIdx;
    let suffixSide: 'solid' | `part${number}` = 'solid';
    let stripPartSuffix = false;
    if (!bodyMeta?.name) {
      const p0Key = bodyKey({ node: terminalIdx, side: 'part0' }, nodes);
      if (doc.bodies?.[p0Key]) {
        bodyMeta = doc.bodies[p0Key];
        suffixSide = 'part0';
        stripPartSuffix = true;
      }
    }
    if (!bodyMeta?.name) {
      const keptIdx = findKeptMirrorOriginalTerminal(terminalIdx);
      if (keptIdx !== undefined) {
        const keptKey = bodyKey({ node: keptIdx, side: 'solid' }, nodes);
        if (doc.bodies?.[keptKey]) {
          bodyMeta = doc.bodies[keptKey];
          appearanceIdx = keptIdx;
        }
      }
    }
    if (!bodyMeta?.name) {
      const modTerminalIdx = findModifierTerminalIdx(terminalIdx);
      if (modTerminalIdx !== terminalIdx) {
        const modKey = bodyKey({ node: modTerminalIdx, side: 'solid' }, nodes);
        bodyMeta = doc.bodies?.[modKey] ?? bodyMeta;
      }
    }
    const rawName = stripPartSuffix && bodyMeta?.name?.endsWith('_1')
      ? bodyMeta.name.slice(0, -2)
      : bodyMeta?.name;
    const id = sanitizeId(rawName, usedIds, `body_${terminalIdx}`);
    if (bodyMeta?.name) {
      if (!partPrefixToBodyId.has(bodyMeta.name)) {
        partPrefixToBodyId.set(bodyMeta.name, id);
      }
      pushPrefixBodyId(bodyMeta.name, id);
      let searchFrom = 0;
      while (true) {
        const dotIdx = bodyMeta.name.indexOf('.', searchFrom);
        if (dotIdx <= 0) break;
        const prefix = bodyMeta.name.slice(0, dotIdx);
        if (!partPrefixToBodyId.has(prefix)) {
          partPrefixToBodyId.set(prefix, id);
        }
        pushPrefixBodyId(prefix, id);
        searchFrom = dotIdx + 1;
      }
    }
    return { id, suffix: appearanceSuffixFor(appearanceIdx, suffixSide) };
  };

  const resolveBranchAlias = (
    parentIdx: number,
    nodeIdx: number,
    parentId: string,
  ): { outId: string; asArg: string } => {
    const parentConsumers = consumers.get(parentIdx);
    const parentKey = bodyKey({ node: parentIdx, side: 'solid' }, nodes);
    const parentIsLive = Boolean(doc.bodies?.[parentKey]);
    const isBranched = (parentConsumers !== undefined && parentConsumers.length > 1) || parentIsLive;
    if (!isBranched) {
      return { outId: parentId, asArg: '' };
    }
    const { terminalIdx } = peekTransformChain(nodeIdx);
    const { id } = lookSuffixFor(terminalIdx);
    return { outId: id, asArg: ` as ${id}` };
  };

  const mirroredCloneOrigin = new Map<number, number>();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n || (n.kind !== 'linear-pattern' && n.kind !== 'circular-pattern' && n.kind !== 'curve-body-pattern') || n.result !== 'separate') continue;
    const isLive = Boolean(doc.bodies?.[bodyKey({ node: peekTransformChain(i).terminalIdx, side: 'part0' }, nodes)]);
    if (isLive) continue;
    const cons = consumers.get(i) ?? [];
    if (cons.length === 0 || cons.some((c) => nodes[c]?.kind !== 'mirror' || (nodes[c] as { keep?: boolean }).keep !== false)) continue;
    const origIdx = nodes.findIndex((cand, j) => {
      if (j >= i || !cand || cand.kind !== n.kind || (cand as { result?: string }).result !== 'separate') return false;
      if (!doc.bodies?.[bodyKey({ node: peekTransformChain(j).terminalIdx, side: 'part0' }, nodes)]) return false;
      if (n.kind === 'linear-pattern' && cand.kind === 'linear-pattern') {
        return cand.parent.node === n.parent.node && cand.parent.side === n.parent.side &&
          cand.axis === n.axis && cand.spacing === n.spacing && cand.count === n.count &&
          JSON.stringify(cand.direction ?? null) === JSON.stringify(n.direction ?? null);
      }
      if (n.kind === 'circular-pattern' && cand.kind === 'circular-pattern') {
        return cand.parent.node === n.parent.node && cand.parent.side === n.parent.side &&
          cand.axis === n.axis && cand.angle === n.angle && cand.count === n.count &&
          cand.span === n.span && JSON.stringify(cand.pivot ?? null) === JSON.stringify(n.pivot ?? null);
      }
      if (n.kind === 'curve-body-pattern' && cand.kind === 'curve-body-pattern') {
        return cand.parent.node === n.parent.node && cand.parent.side === n.parent.side &&
          JSON.stringify(cand.path) === JSON.stringify(n.path) &&
          cand.spacingMode === n.spacingMode && cand.count === n.count && cand.spacing === n.spacing &&
          JSON.stringify(cand.ratios ?? null) === JSON.stringify(n.ratios ?? null) &&
          cand.startOffset === n.startOffset && cand.endOffset === n.endOffset &&
          cand.orientation === n.orientation && cand.bankDeg === n.bankDeg && cand.anchor === n.anchor;
      }
      return false;
    });
    if (origIdx >= 0) {
      mirroredCloneOrigin.set(i, origIdx);
      folded.add(i);
    }
  }
  const mirroredCloneSources = new Set<number>(mirroredCloneOrigin.values());
  const deferredPatternTransforms: string[] = [];
  const flushDeferredPatternTransforms = (outLines: string[]): void => {
    if (deferredPatternTransforms.length > 0) {
      outLines.push(...deferredPatternTransforms);
      deferredPatternTransforms.length = 0;
    }
  };

  const emitTrailingTransformIfNeeded = (
    targetId: string,
    nodeIdx: number,
    lines: string[],
    side: 'solid' | 'negative' | 'positive' = 'solid',
  ): void => {
    const { terminalIdx, rot, at } = foldTransformChain(nodeIdx);
    bodyIdOfNode.set(nodeIdx, targetId);
    bodyIdOfNode.set(terminalIdx, targetId);
    const tSuffix = transformSuffix(rot, at);
    const aSuffix = appearanceSuffixFor(terminalIdx, terminalIdx === nodeIdx ? side : 'solid');
    if (tSuffix || aSuffix) {
      const stmt = `transform ${targetId}${tSuffix}${aSuffix}`;
      if (mirroredCloneSources.has(nodeIdx)) deferredPatternTransforms.push(stmt);
      else lines.push(stmt);
    }
  };

  let cloneSeq = 1;
  const identityAliasRoot = new Map<number, number>();
  const identityAliasMembers = new Map<number, Set<number>>();
  const identityAliasNodes = new Set<number>();

  const recordIdentityAlias = (aliasIdx: number, parentNodeIdx: number): void => {
    const root = identityAliasRoot.get(parentNodeIdx) ?? parentNodeIdx;
    identityAliasRoot.set(aliasIdx, root);
    identityAliasNodes.add(aliasIdx);
    let members = identityAliasMembers.get(root);
    if (!members) {
      members = new Set<number>([root]);
      identityAliasMembers.set(root, members);
    }
    members.add(aliasIdx);
  };

  const isLiveSolid = (idx: number): boolean =>
    Boolean(doc.bodies?.[bodyKey({ node: idx, side: 'solid' }, nodes)]);

  const needsPreserveParent = (parentIdx: number, currentIdx: number): boolean => {
    const root = identityAliasRoot.get(parentIdx) ?? parentIdx;
    const group = identityAliasMembers.get(root);
    if (group) {
      for (const memberIdx of group) {
        if (isLiveSolid(memberIdx)) return true;
        const cons = consumers.get(memberIdx);
        if (cons && cons.some((c) => c > currentIdx && !folded.has(c) && !identityAliasNodes.has(c))) {
          return true;
        }
      }
      return false;
    }
    const cons = consumers.get(parentIdx);
    return Boolean(cons && cons.some((c) => c > currentIdx && !folded.has(c)));
  };

  const consumeOrCloneRef = (
    ref: { readonly node: number; readonly side?: string },
    origId: string,
    consumerIdx: number,
    lines: string[],
  ): string => {
    if (ref.side && ref.side !== 'solid') return origId;
    if (!needsPreserveParent(ref.node, consumerIdx)) return origId;
    let cloneId = `cl_${cloneSeq++}`;
    while (usedIds.has(cloneId)) cloneId = `cl_${cloneSeq++}`;
    usedIds.add(cloneId);
    lines.push(`clone ${cloneId} from ${origId}`);
    return cloneId;
  };

  const tryEmitSharedTransformClone = (
    nodeIdx: number,
    node: Extract<ModelNode, { kind: 'translate' | 'rotate' }>,
    parentId: string,
    lines: string[],
  ): boolean => {
    if (node.parent.side !== 'solid' || !needsPreserveParent(node.parent.node, nodeIdx)) return false;
    let rot: [number, number, number] = [0, 0, 0];
    let at: [number, number, number] = [0, 0, 0];
    if (node.kind === 'translate') {
      at = [numDim(node.offset[0], params), numDim(node.offset[1], params), numDim(node.offset[2], params)];
    } else if (!node.axisVector) {
      rot = [
        node.axis === 'x' ? node.angle : 0,
        node.axis === 'y' ? node.angle : 0,
        node.axis === 'z' ? node.angle : 0,
      ];
    } else {
      return false;
    }
    const tail = foldTransformChain(nodeIdx);
    const combined = composeAffine(tail.rot, tail.at, rot, at);
    const isMirrorKeepOriginal =
      node.kind === 'translate' &&
      isZeroVec3(combined.at) &&
      isZeroAngleVec3(combined.rot) &&
      findKeptMirrorOriginal(node.parent.node, node.parent.side) === nodeIdx;
    if (isMirrorKeepOriginal) {
      recordIdentityAlias(nodeIdx, node.parent.node);
      if (tail.terminalIdx !== nodeIdx) {
        recordIdentityAlias(tail.terminalIdx, node.parent.node);
      }
      bodyIdOfNode.set(nodeIdx, parentId);
      bodyIdOfNode.set(tail.terminalIdx, parentId);
      return true;
    }
    const { id, suffix } = lookSuffixFor(tail.terminalIdx);
    if (isIdentitySharedTransform(combined.rot, combined.at, suffix) && !isLiveSolid(tail.terminalIdx)) {
      recordIdentityAlias(nodeIdx, node.parent.node);
      if (tail.terminalIdx !== nodeIdx) {
        recordIdentityAlias(tail.terminalIdx, node.parent.node);
      }
      bodyIdOfNode.set(nodeIdx, parentId);
      bodyIdOfNode.set(tail.terminalIdx, parentId);
      return true;
    }
    bodyIdOfNode.set(nodeIdx, id);
    bodyIdOfNode.set(tail.terminalIdx, id);
    lines.push(`clone ${id} from ${parentId}${transformSuffix(combined.rot, combined.at)}${suffix}`);
    return true;
  };

  return {
    folded,
    bodyIdOfNode,
    partPrefixToBodyId,
    partPrefixToBodyIds,
    threadOpByBoolNodeIdx,
    mirroredCloneOrigin,
    mirroredCloneSources,
    flushDeferredPatternTransforms,
    foldTransformChain,
    peekTransformChain,
    resolveBranchAlias,
    appearanceSuffixFor,
    lookSuffixFor,
    emitTrailingTransformIfNeeded,
    consumeOrCloneRef,
    tryEmitSharedTransformClone,
    findKeptMirrorOriginal,
  };
}

function computeChainedSeparatePartCount(
  nodes: readonly ModelNode[],
  startIdx: number,
  depth = 0,
): number | null {
  if (depth > 32 || startIdx < 0 || startIdx >= nodes.length) return null;
  let cur = startIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length) {
    if (seen.has(cur)) return null;
    seen.add(cur);
    const n = nodes[cur];
    if (!n) return null;
    if (n.kind === 'translate' || n.kind === 'rotate') {
      if (n.parent.side !== 'solid') return 1;
      cur = n.parent.node;
      continue;
    }
    if ((n.kind === 'linear-pattern' || n.kind === 'circular-pattern') && n.result === 'separate') {
      const base = n.parent.side === 'solid' ? computeChainedSeparatePartCount(nodes, n.parent.node, depth + 1) : 1;
      return base === null ? null : base * n.count;
    }
    if (n.kind === 'curve-body-pattern' && n.result === 'separate') {
      const own = n.spacingMode === 'count' && typeof n.count === 'number'
        ? n.count
        : n.spacingMode === 'ratios' && Array.isArray(n.ratios)
          ? n.ratios.length
          : null;
      if (own === null) return null;
      const base = n.parent.side === 'solid' ? computeChainedSeparatePartCount(nodes, n.parent.node, depth + 1) : 1;
      return base === null ? null : base * own;
    }
    return 1;
  }
  return null;
}

export function tryFoldMirroredMultiBody(
  doc: StudioDoc,
  nodeIdx: number,
  node: Extract<ModelNode, { kind: 'mirror' }>,
  parentId: string,
  tf: DecompileTransformContext,
  lines: string[],
): boolean {
  const nodes = doc.nodes ?? [];
  const sideMatch = /^part(\d+)$/.exec(node.parent.side);
  if (!sideMatch) {
    if (node.keep !== false) return false;
    if (tf.findKeptMirrorOriginal(node.parent.node, node.parent.side) === undefined) return false;
    const { terminalIdx, rot, at } = tf.foldTransformChain(nodeIdx);
    const { id, suffix } = tf.lookSuffixFor(terminalIdx);
    tf.folded.add(nodeIdx);
    tf.bodyIdOfNode.set(nodeIdx, id);
    tf.bodyIdOfNode.set(terminalIdx, id);
    const acrossArg = resolveDecompiledMirrorAcrossArg(doc, node, fmtNum);
    lines.push(`mirror ${id} from ${parentId} across ${acrossArg} keep=true${transformSuffix(rot, at)}${suffix}`);
    return true;
  }
  if (node.keep !== false) return false;
  if (sideMatch[1] !== '0') return tf.folded.has(nodeIdx);
  const parentNode = nodes[node.parent.node];
  if (!parentNode || (parentNode.kind !== 'linear-pattern' && parentNode.kind !== 'circular-pattern' && parentNode.kind !== 'curve-body-pattern') || parentNode.result !== 'separate') return false;
  let expectedCount: number;
  const chainedCount = computeChainedSeparatePartCount(nodes, node.parent.node);
  if (chainedCount !== null && chainedCount > 0) {
    expectedCount = chainedCount;
  } else {
    // spacing mode: derive contiguous mirrored part count from sibling mirror nodes matching this plane.
    expectedCount = 0;
    while (
      nodes.some((cand) =>
        cand && cand.kind === 'mirror' &&
        cand.parent.node === node.parent.node &&
        cand.parent.side === `part${expectedCount}` &&
        mirrorPlanesEqual(cand.plane as MirrorPlaneSpec, node.plane as MirrorPlaneSpec) &&
        cand.keep === false,
      )
    ) {
      expectedCount++;
    }
    if (expectedCount === 0) return false;
  }
  const origNodeIdx = tf.mirroredCloneOrigin.get(node.parent.node);
  if (origNodeIdx !== undefined) {
    const origTermIdx = tf.peekTransformChain(origNodeIdx).terminalIdx;
    let liveCount = 0;
    while (doc.bodies?.[bodyKey({ node: origTermIdx, side: `part${liveCount}` }, nodes)]) liveCount++;
    if (liveCount !== expectedCount) return false;
  }
  const firstChain = tf.peekTransformChain(nodeIdx);
  const firstSuffix = tf.appearanceSuffixFor(firstChain.terminalIdx);
  const matched: { idx: number; terminalIdx: number }[] = [];
  for (let k = 0; k < expectedCount; k++) {
    const side = `part${k}`;
    const sibIdx = nodes.findIndex((cand) =>
      cand && cand.kind === 'mirror' &&
      cand.parent.node === node.parent.node &&
      cand.parent.side === side &&
      mirrorPlanesEqual(cand.plane as MirrorPlaneSpec, node.plane as MirrorPlaneSpec) &&
      cand.keep === false,
    );
    if (sibIdx < 0) return false;
    const ch = tf.peekTransformChain(sibIdx);
    if (!vec3Near(ch.rot, firstChain.rot) || !vec3Near(ch.at, firstChain.at)) return false;
    if (tf.appearanceSuffixFor(ch.terminalIdx) !== firstSuffix) return false;
    matched.push({ idx: sibIdx, terminalIdx: ch.terminalIdx });
  }
  const firstMeta = doc.bodies?.[bodyKey({ node: firstChain.terminalIdx, side: 'solid' }, nodes)];
  const baseName = firstMeta?.name?.endsWith('_1') ? firstMeta.name.slice(0, -2) : undefined;
  const outId = baseName && /^[A-Za-z_][A-Za-z0-9_]*$/.test(baseName)
    ? baseName
    : tf.lookSuffixFor(firstChain.terminalIdx).id.replace(/_1$/, '');
  const hasKeptOriginal = tf.mirroredCloneOrigin.has(node.parent.node) ||
    Boolean(doc.bodies?.[bodyKey({ node: tf.peekTransformChain(node.parent.node).terminalIdx, side: 'part0' }, nodes)]);
  for (const m of matched) {
    tf.foldTransformChain(m.idx);
    tf.folded.add(m.idx);
    tf.bodyIdOfNode.set(m.idx, outId);
    tf.bodyIdOfNode.set(m.terminalIdx, outId);
  }
  const keepArg = hasKeptOriginal ? '' : ' keep=false';
  const acrossArg = resolveDecompiledMirrorAcrossArg(doc, node, fmtNum);
  lines.push(`mirror ${outId} from ${parentId} across ${acrossArg}${keepArg}${transformSuffix(firstChain.rot, firstChain.at)}${firstSuffix}`);
  return true;
}
