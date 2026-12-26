import {
  bodyKey,
  type Dim,
  type DocPlane,
  type ModelNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';

export const SHELL_DIR_NAMES: readonly [string, readonly [number, number, number]][] = [
  ['top', [0, 0, 1]],
  ['bottom', [0, 0, -1]],
  ['front', [1, 0, 0]],
  ['back', [-1, 0, 0]],
  ['left', [0, 1, 0]],
  ['right', [0, -1, 0]],
];

const IN_PLACE_MODIFIER_KINDS = new Set([
  'draft',
  'fillet',
  'chamfer',
  'shell',
  'hole',
  'translate',
  'rotate',
]);

export function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 1e6) / 1e6;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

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

export function cross3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function vec3Near(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  eps = 1e-5,
): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps && Math.abs(a[2] - b[2]) <= eps;
}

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
  if ('tool' in node && node.tool && typeof node.tool === 'object' && 'node' in node.tool) {
    out.push((node.tool as { node: number }).node);
  }
  return out;
}

export function transformSuffix(rot: [number, number, number], at: [number, number, number]): string {
  const parts: string[] = [];
  if (!isZeroVec3(rot)) parts.push(`rot=${fmtVec3(rot)}`);
  if (!isZeroVec3(at)) parts.push(`at=${fmtVec3(at)}`);
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

export interface DecompileTransformContext {
  readonly folded: Set<number>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly partPrefixToBodyId: Map<string, string>;
  foldTransformChain(startIdx: number): {
    terminalIdx: number;
    rot: [number, number, number];
    at: [number, number, number];
  };
  appearanceSuffixFor(terminalIdx: number): string;
  lookSuffixFor(terminalIdx: number): { id: string; suffix: string };
  emitTrailingTransformIfNeeded(targetId: string, nodeIdx: number, lines: string[]): void;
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
    for (const pIdx of parentIndicesOf(nodes[i])) {
      const arr = consumers.get(pIdx);
      if (arr) arr.push(i);
      else consumers.set(pIdx, [i]);
    }
  }

  const folded = new Set<number>();
  const bodyIdOfNode = new Map<number, string>();
  const partPrefixToBodyId = new Map<string, string>();

  const findModifierTerminalIdx = (startIdx: number): number => {
    let cur = startIdx;
    const seen = new Set<number>([cur]);
    while (true) {
      const nextList = consumers.get(cur);
      if (!nextList || nextList.length !== 1) break;
      const nextIdx = nextList[0];
      if (seen.has(nextIdx)) break;
      const nextNode = nodes[nextIdx];
      if (!nextNode || !IN_PLACE_MODIFIER_KINDS.has(nextNode.kind)) break;
      seen.add(nextIdx);
      cur = nextIdx;
    }
    return cur;
  };

  const foldTransformChain = (
    startIdx: number,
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
        folded.add(nextIdx);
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
        folded.add(nextIdx);
        cur = nextIdx;
        continue;
      }
      break;
    }
    return { terminalIdx: cur, rot, at };
  };

  const appearanceSuffixFor = (terminalIdx: number): string => {
    const key = bodyKey({ node: terminalIdx, side: 'solid' }, nodes);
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

  const lookSuffixFor = (terminalIdx: number): { id: string; suffix: string } => {
    const key = bodyKey({ node: terminalIdx, side: 'solid' }, nodes);
    let bodyMeta = doc.bodies?.[key];
    if (!bodyMeta?.name) {
      const modTerminalIdx = findModifierTerminalIdx(terminalIdx);
      if (modTerminalIdx !== terminalIdx) {
        const modKey = bodyKey({ node: modTerminalIdx, side: 'solid' }, nodes);
        bodyMeta = doc.bodies?.[modKey] ?? bodyMeta;
      }
    }
    const id = sanitizeId(bodyMeta?.name, usedIds, `body_${terminalIdx}`);
    if (bodyMeta?.name) {
      const dotIdx = bodyMeta.name.indexOf('.');
      if (dotIdx > 0) {
        const prefix = bodyMeta.name.slice(0, dotIdx);
        if (!partPrefixToBodyId.has(prefix)) {
          partPrefixToBodyId.set(prefix, id);
        }
      }
    }
    return { id, suffix: appearanceSuffixFor(terminalIdx) };
  };

  const emitTrailingTransformIfNeeded = (
    targetId: string,
    nodeIdx: number,
    lines: string[],
  ): void => {
    const { terminalIdx, rot, at } = foldTransformChain(nodeIdx);
    bodyIdOfNode.set(nodeIdx, targetId);
    bodyIdOfNode.set(terminalIdx, targetId);
    const tSuffix = transformSuffix(rot, at);
    const aSuffix = appearanceSuffixFor(terminalIdx);
    if (tSuffix || aSuffix) {
      lines.push(`transform ${targetId}${tSuffix}${aSuffix}`);
    }
  };

  return {
    folded,
    bodyIdOfNode,
    partPrefixToBodyId,
    foldTransformChain,
    appearanceSuffixFor,
    lookSuffixFor,
    emitTrailingTransformIfNeeded,
  };
}
