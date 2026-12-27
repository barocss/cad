import { bodyKey, type MemberSection, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { fmtNum, fmtVec3, numDim, sanitizeId, transformSuffix } from './transformFolding.js';

interface FrameDecompileContext {
  readonly doc?: StudioDoc;
  readonly nodes?: readonly ModelNode[];
  readonly usedIds?: Set<string>;
  readonly partPrefixToBodyId?: Map<string, string>;
  readonly partPrefixToBodyIds?: Map<string, string[]>;
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => {
    terminalIdx: number;
    rot: [number, number, number];
    at: [number, number, number];
  };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly appearanceSuffixFor?: (idx: number, side?: 'solid' | `part${number}`) => string;
}

function formatFrameSectionArgs(section: MemberSection, params: Readonly<Record<string, number>>): string | null {
  if (section.kind === 'rect-tube') {
    const w = numDim(section.width, params, 40);
    const h = numDim(section.height, params, 40);
    const wall = numDim(section.wall, params, 3);
    const r = numDim(section.outerRadius, params, 0);
    const rArg = r > 1e-6 ? ` r=${fmtNum(r)}` : '';
    return `profile=rect size=[${fmtNum(w)}, ${fmtNum(h)}] wall=${fmtNum(wall)}${rArg}`;
  }
  if (section.kind === 'round-tube') {
    const od = numDim(section.diameter, params, 40);
    const wall = numDim(section.wall, params, 3);
    return `profile=round od=${fmtNum(od)} wall=${fmtNum(wall)}`;
  }
  if (section.kind === 'i-beam') {
    const h = numDim(section.height, params, 60);
    const w = numDim(section.width, params, 40);
    const web = numDim(section.web, params, 4);
    const flange = numDim(section.flange, params, 6);
    const r = numDim(section.rootRadius, params, 0);
    const rArg = r > 1e-6 ? ` r=${fmtNum(r)}` : '';
    return `profile=ibeam size=[${fmtNum(h)}, ${fmtNum(w)}] web=${fmtNum(web)} flange=${fmtNum(flange)}${rArg}`;
  }
  if (section.kind === 'channel') {
    const h = numDim(section.height, params, 60);
    const w = numDim(section.width, params, 30);
    const web = numDim(section.web, params, 4);
    const flange = numDim(section.flange, params, 6);
    const r = numDim(section.rootRadius, params, 0);
    const rArg = r > 1e-6 ? ` r=${fmtNum(r)}` : '';
    return `profile=channel size=[${fmtNum(h)}, ${fmtNum(w)}] web=${fmtNum(web)} flange=${fmtNum(flange)}${rArg}`;
  }
  if (section.kind === 'angle') {
    const lx = numDim(section.legX, params, 40);
    const ly = numDim(section.legY, params, 40);
    const t = numDim(section.thickness, params, 4);
    const r = numDim(section.rootRadius, params, 0);
    const rArg = r > 1e-6 ? ` r=${fmtNum(r)}` : '';
    return `profile=angle size=[${fmtNum(lx)}, ${fmtNum(ly)}] wall=${fmtNum(t)}${rArg}`;
  }
  return null;
}

function isSequentialSegments(segments: readonly (readonly [number, number])[], pointCount: number): boolean {
  if (segments.length !== pointCount - 1) return false;
  return segments.every(([a, b], i) => a === i && b === i + 1);
}

function isClosedLoopSegments(segments: readonly (readonly [number, number])[], pointCount: number): boolean {
  if (pointCount < 3 || segments.length !== pointCount) return false;
  for (let i = 0; i < pointCount - 1; i++) {
    if (segments[i][0] !== i || segments[i][1] !== i + 1) return false;
  }
  return segments[pointCount - 1][0] === pointCount - 1 && segments[pointCount - 1][1] === 0;
}

/**
 * Emits BaroCAD Wave-5B structural frame statements for native `@barocss/cad-model` nodes
 * (`frame`, `gusset`, `end-cap`).
 */
export function tryDecompileFrameNode(
  node: ModelNode,
  i: number,
  ctx: FrameDecompileContext,
  lines: string[],
): boolean {
  const { doc, nodes, usedIds, partPrefixToBodyId, partPrefixToBodyIds, params, bodyIdOfNode, foldTransformChain, lookSuffixFor, appearanceSuffixFor } = ctx;

  if (node.kind === 'frame') {
    if (node.follows || node.bends?.length || node.overrides?.length || node.trims?.length) {
      return false;
    }
    const secArgs = formatFrameSectionArgs(node.section, params);
    if (!secArgs) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    let id: string;
    let suffix: string;
    if (node.segments.length > 1 && doc && nodes && usedIds) {
      const part0Key = bodyKey({ node: terminalIdx, side: 'part0' }, nodes);
      const part0Meta = doc.bodies?.[part0Key];
      const baseName = part0Meta?.name ? part0Meta.name.replace(/_1$/, '') : undefined;
      id = sanitizeId(baseName, usedIds, `body_${terminalIdx}`);
      suffix = appearanceSuffixFor
        ? appearanceSuffixFor(terminalIdx, 'part0')
        : (part0Meta?.color && /^#[0-9a-fA-F]{3,8}$/.test(part0Meta.color) ? ` color="${part0Meta.color}"` : '');
      if (baseName) {
        const pushId = (prefix: string): void => {
          if (partPrefixToBodyId && !partPrefixToBodyId.has(prefix)) partPrefixToBodyId.set(prefix, id);
          if (partPrefixToBodyIds) {
            const arr = partPrefixToBodyIds.get(prefix);
            if (!arr) partPrefixToBodyIds.set(prefix, [id]);
            else if (!arr.includes(id)) arr.push(id);
          }
        };
        pushId(baseName);
        let searchFrom = 0;
        while (true) {
          const dotIdx = baseName.indexOf('.', searchFrom);
          if (dotIdx <= 0) break;
          pushId(baseName.slice(0, dotIdx));
          searchFrom = dotIdx + 1;
        }
      }
    } else {
      const look = lookSuffixFor(terminalIdx);
      id = look.id;
      suffix = look.suffix;
    }
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const straightSegs: [number, number][] = [];
    for (const seg of node.segments) {
      if (!Array.isArray(seg) || seg.length !== 2) return false;
      straightSegs.push([seg[0], seg[1]]);
    }
    const ptsStr = node.points
      .map((p) => fmtVec3([numDim(p[0], params), numDim(p[1], params), numDim(p[2], params)]))
      .join(', ');
    let segArg = '';
    if (isClosedLoopSegments(straightSegs, node.points.length)) {
      segArg = ' closed=true';
    } else if (!isSequentialSegments(straightSegs, node.points.length)) {
      const segStr = straightSegs.map(([a, b]) => `[${a}, ${b}]`).join(', ');
      segArg = ` segments=[${segStr}]`;
    }
    const cornerKind = node.corners?.default === 'mitre' ? 'miter' : node.corners?.default;
    const cornerArg = cornerKind && cornerKind !== 'miter' ? ` corner=${cornerKind}` : '';
    const teeArg = node.corners?.tee ? ` tee=${node.corners.tee}` : '';
    const gapArg = node.corners?.gap !== undefined ? ` gap=${fmtNum(numDim(node.corners.gap, params, 0))}` : '';
    lines.push(
      `frame ${id} path=[${ptsStr}]${segArg} ${secArgs}${cornerArg}${teeArg}${gapArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'gusset') {
    const frameId = bodyIdOfNode.get(node.frame);
    if (!frameId) return false;
    const { id, suffix } = lookSuffixFor(i);
    bodyIdOfNode.set(i, id);
    const membersArg = node.members ? ` members=[${node.members[0]}, ${node.members[1]}]` : '';
    const clipArg = node.clip !== undefined && node.clip > 0 ? ` clip=${fmtNum(node.clip)}` : '';
    const offsetArg = node.offset !== undefined && Math.abs(node.offset) > 1e-9 ? ` offset=${fmtNum(node.offset)}` : '';
    const alongArg = node.along !== undefined ? ` along=${node.along}` : '';
    lines.push(
      `gusset ${id} on ${frameId} point=${node.point}${membersArg} legs=[${fmtNum(node.legs[0])}, ${fmtNum(node.legs[1])}] t=${fmtNum(node.thickness)}${clipArg}${offsetArg}${alongArg}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'end-cap') {
    const frameId = bodyIdOfNode.get(node.frame);
    if (!frameId) return false;
    const { id, suffix } = lookSuffixFor(i);
    bodyIdOfNode.set(i, id);
    lines.push(
      `end_cap ${id} on ${frameId} member=${node.member} end=${node.end} fit=${node.fit} t=${fmtNum(node.thickness)}${suffix}`,
    );
    return true;
  }

  return false;
}
