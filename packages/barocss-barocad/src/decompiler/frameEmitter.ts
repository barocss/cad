import { bodyKey, frameSegmentEnds, type MemberSection, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateNodeParentBodyCached } from '../compiler/sliceEvalCache.js';
import {
  SHELL_DIR_NAMES,
  composePlacementSuffix,
  dot3,
  fmtNum,
  fmtVec3,
  isZeroVec3,
  numDim,
  sanitizeId,
  transformSuffix,
  vec3Near,
} from './transformFolding.js';

export interface DeferredFrameTransform {
  readonly frameId: string;
  readonly rot: [number, number, number];
  readonly at: [number, number, number];
  readonly pendingChildren: Set<number>;
}

export interface DeferredGussetTransform {
  readonly gussetId: string;
  readonly rot: [number, number, number];
  readonly at: [number, number, number];
  readonly pendingBeads: Set<number>;
}

export interface FrameDecompileState {
  readonly bakedFrameOffsets: Map<number, [number, number, number]>;
  readonly deferredFrameTransforms: Map<number, DeferredFrameTransform>;
  readonly deferredGussetTransforms: Map<number, DeferredGussetTransform>;
}

export function createFrameDecompileState(): FrameDecompileState {
  return {
    bakedFrameOffsets: new Map(),
    deferredFrameTransforms: new Map(),
    deferredGussetTransforms: new Map(),
  };
}

export function flushDeferredFrameTransforms(state: FrameDecompileState, lines: string[]): void {
  for (const [, entry] of state.deferredGussetTransforms) {
    const tSuffix = transformSuffix(entry.rot, entry.at);
    if (tSuffix) lines.push(`transform ${entry.gussetId}${tSuffix}`);
  }
  state.deferredGussetTransforms.clear();
  for (const [, entry] of state.deferredFrameTransforms) {
    const tSuffix = transformSuffix(entry.rot, entry.at);
    if (tSuffix) lines.push(`transform ${entry.frameId}${tSuffix}`);
  }
  state.deferredFrameTransforms.clear();
}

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
  readonly peekTransformChain?: (idx: number) => {
    terminalIdx: number;
    rot: [number, number, number];
    at: [number, number, number];
  };
  readonly mirroredCloneSources?: ReadonlySet<number>;
  readonly emitTrailingTransformIfNeeded?: (targetId: string, nodeIdx: number, lines: string[]) => void;
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly appearanceSuffixFor?: (idx: number, side?: 'solid' | `part${number}`) => string;
  readonly frameState?: FrameDecompileState;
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

function inferSemanticFaceName(
  doc: StudioDoc | undefined,
  node: Extract<ModelNode, { kind: 'frame-base-plate' }>,
): string {
  if (!doc) return JSON.stringify(node.face);
  const parentBody = evaluateNodeParentBodyCached(doc, node.parent);
  if (!parentBody) return JSON.stringify(node.face);
  for (const [dirName, dirVec] of SHELL_DIR_NAMES) {
    let bestName: string | undefined;
    let bestProj = -Infinity;
    for (const f of parentBody.mesh.faces) {
      if (!f.name || !f.normal || !f.centroid) continue;
      if (dot3(f.normal, dirVec) > 0.85) {
        const proj = dot3(f.centroid, dirVec);
        if (proj > bestProj) {
          bestProj = proj;
          bestName = f.name;
        }
      }
    }
    if (bestName && (bestName === node.face || bestName.replace(/#\d+$/, '') === node.face.replace(/#\d+$/, ''))) {
      return dirName;
    }
  }
  return JSON.stringify(node.face);
}

/**
 * Emits BaroCAD structural frame statements for native `@barocss/cad-model` nodes
 * (`frame`, `gusset`, `end-cap`, `frame-base-plate`, `frame-corner-bracket`, `weld-bead`).
 */
export function tryDecompileFrameNode(
  node: ModelNode,
  i: number,
  ctx: FrameDecompileContext,
  lines: string[],
): boolean {
  const {
    doc,
    nodes,
    usedIds,
    partPrefixToBodyId,
    partPrefixToBodyIds,
    params,
    bodyIdOfNode,
    foldTransformChain,
    peekTransformChain,
    mirroredCloneSources,
    emitTrailingTransformIfNeeded,
    lookSuffixFor,
    appearanceSuffixFor,
    frameState,
  } = ctx;

  const finalizeFrameChild = (
    frameIdx: number,
    childIdx: number,
    statement: string,
    gussetBeadParentIdx?: number,
  ): void => {
    const bakedAt = frameState?.bakedFrameOffsets.get(frameIdx);
    const { terminalIdx, rot, at } = foldTransformChain(childIdx);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(childIdx, id);
    bodyIdOfNode.set(terminalIdx, id);
    lines.push(statement.replace('__ID__', id) + suffix);
    const matchesBakedAt = bakedAt !== undefined && isZeroVec3(rot) && vec3Near(at, bakedAt, 1e-6);
    if (!matchesBakedAt) {
      const tSuffix = transformSuffix(rot, at);
      if (tSuffix) {
        const beadChildren: number[] = [];
        if (nodes && frameState && nodes[childIdx]?.kind === 'gusset') {
          for (let j = 0; j < nodes.length; j++) {
            const ch = nodes[j];
            if (ch?.kind === 'weld-bead' && 'gusset' in ch.on && ch.on.gusset === childIdx) {
              beadChildren.push(j);
            }
          }
        }
        if (beadChildren.length > 0 && frameState) {
          frameState.deferredGussetTransforms.set(childIdx, {
            gussetId: id,
            rot,
            at,
            pendingBeads: new Set(beadChildren),
          });
        } else {
          lines.push(`transform ${id}${tSuffix}`);
        }
      }
    }
    if (gussetBeadParentIdx !== undefined && frameState) {
      const defG = frameState.deferredGussetTransforms.get(gussetBeadParentIdx);
      if (defG) {
        defG.pendingBeads.delete(childIdx);
        if (defG.pendingBeads.size === 0) {
          const gt = transformSuffix(defG.rot, defG.at);
          if (gt) lines.push(`transform ${defG.gussetId}${gt}`);
          frameState.deferredGussetTransforms.delete(gussetBeadParentIdx);
        }
      }
    }
    const deferred = frameState?.deferredFrameTransforms.get(frameIdx);
    if (deferred) {
      deferred.pendingChildren.delete(childIdx);
      if (deferred.pendingChildren.size === 0) {
        const dt = transformSuffix(deferred.rot, deferred.at);
        if (dt) lines.push(`transform ${deferred.frameId}${dt}`);
        frameState!.deferredFrameTransforms.delete(frameIdx);
      }
    }
  };

  if (node.kind === 'frame') {
    const deferMirrorTf = Boolean(mirroredCloneSources?.has(i) && peekTransformChain && emitTrailingTransformIfNeeded);
    if (node.section.kind === 'tslot') {
      const { terminalIdx, rot, at } = deferMirrorTf
        ? { terminalIdx: peekTransformChain!(i).terminalIdx, rot: [0, 0, 0] as [number, number, number], at: [0, 0, 0] as [number, number, number] }
        : foldTransformChain(i);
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
        }
      } else {
        const look = lookSuffixFor(terminalIdx);
        id = look.id;
        suffix = look.suffix;
      }
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      const tslotChildren: number[] = [];
      if (nodes && frameState) {
        for (let j = 0; j < nodes.length; j++) {
          const ch = nodes[j];
          if ((ch.kind === 'gusset' || ch.kind === 'end-cap' || ch.kind === 'weld-bead') && ch.frame === i) {
            tslotChildren.push(j);
          }
        }
      }
      const hasTransform = !isZeroVec3(rot) || !isZeroVec3(at);
      const canBakePureTranslation =
        tslotChildren.length > 0 &&
        isZeroVec3(rot) &&
        !isZeroVec3(at) &&
        peekTransformChain !== undefined &&
        tslotChildren.every((chIdx) => {
          const chTf = peekTransformChain(chIdx);
          return isZeroVec3(chTf.rot) && vec3Near(chTf.at, at, 1e-6);
        });
      const deferTransform = tslotChildren.length > 0 && hasTransform && !canBakePureTranslation;
      const bakedOffset: [number, number, number] = canBakePureTranslation ? at : [0, 0, 0];
      if (canBakePureTranslation && frameState) {
        frameState.bakedFrameOffsets.set(i, at);
      } else if (deferTransform && frameState) {
        frameState.deferredFrameTransforms.set(i, {
          frameId: id,
          rot,
          at,
          pendingChildren: new Set(tslotChildren),
        });
      }
      const sec = node.section;
      const ptsStr = node.points
        .map((p) => `[${fmtNum(numDim(p[0], params) + bakedOffset[0])}, ${fmtNum(numDim(p[1], params) + bakedOffset[1])}, ${fmtNum(numDim(p[2], params) + bakedOffset[2])}]`)
        .join(', ');
      const segsStr = node.segments.map((s) => {
        const [a, b] = frameSegmentEnds(s);
        return `[${a}, ${b}]`;
      }).join(', ');
      const corner = node.corners?.default === 'mitre' ? 'miter' : node.corners?.default ?? 'butt';
      const parts = [
        `tslot ${id}`,
        `path=[${ptsStr}]`,
        `segments=[${segsStr}]`,
        `size=${fmtNum(numDim(sec.size, params))}`,
        `cells=${sec.cells}`,
        sec.cells === 1 && sec.openSlots !== undefined ? `open_slots=${sec.openSlots}` : '',
        `opening=${fmtNum(numDim(sec.opening, params))}`,
        `lip=${fmtNum(numDim(sec.lip, params))}`,
        `undercut=${fmtNum(numDim(sec.undercut, params))}`,
        `depth=${fmtNum(numDim(sec.depth, params))}`,
        `bore=${fmtNum(numDim(sec.bore, params))}`,
        `corner=${corner}`,
      ].filter(Boolean);
      const tfSuffix = deferMirrorTf || tslotChildren.length > 0 ? '' : transformSuffix(rot, at);
      lines.push(`${parts.join(' ')}${tfSuffix}${suffix}`);
      if (deferMirrorTf) emitTrailingTransformIfNeeded!(id, i, lines);
      return true;
    }
    if (node.follows || node.bends?.length || node.overrides?.length || node.trims?.length) {
      return false;
    }
    const secArgs = formatFrameSectionArgs(node.section, params);
    if (!secArgs) return false;
    const { terminalIdx, rot, at } = deferMirrorTf
      ? { terminalIdx: peekTransformChain!(i).terminalIdx, rot: [0, 0, 0] as [number, number, number], at: [0, 0, 0] as [number, number, number] }
      : foldTransformChain(i);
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
    const frameChildren: number[] = [];
    if (nodes && frameState) {
      for (let j = 0; j < nodes.length; j++) {
        const ch = nodes[j];
        if ((ch.kind === 'gusset' || ch.kind === 'end-cap' || ch.kind === 'weld-bead') && ch.frame === i) {
          frameChildren.push(j);
        }
      }
    }
    const hasTransform = !isZeroVec3(rot) || !isZeroVec3(at);
    const canBakePureTranslation =
      frameChildren.length > 0 &&
      isZeroVec3(rot) &&
      !isZeroVec3(at) &&
      peekTransformChain !== undefined &&
      frameChildren.every((chIdx) => {
        const chTf = peekTransformChain(chIdx);
        return isZeroVec3(chTf.rot) && vec3Near(chTf.at, at, 1e-6);
      });
    const deferTransform = frameChildren.length > 0 && hasTransform && !canBakePureTranslation;
    const bakedOffset: [number, number, number] = canBakePureTranslation ? at : [0, 0, 0];
    if (canBakePureTranslation && frameState) {
      frameState.bakedFrameOffsets.set(i, at);
    } else if (deferTransform && frameState) {
      frameState.deferredFrameTransforms.set(i, {
        frameId: id,
        rot,
        at,
        pendingChildren: new Set(frameChildren),
      });
    }
    const ptsStr = node.points
      .map((p) => fmtVec3([
        numDim(p[0], params) + bakedOffset[0],
        numDim(p[1], params) + bakedOffset[1],
        numDim(p[2], params) + bakedOffset[2],
      ]))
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
    const tfSuffix = deferMirrorTf || frameChildren.length > 0 ? '' : transformSuffix(rot, at);
    lines.push(
      `frame ${id} path=[${ptsStr}]${segArg} ${secArgs}${cornerArg}${teeArg}${gapArg}${tfSuffix}${suffix}`,
    );
    if (deferMirrorTf) emitTrailingTransformIfNeeded!(id, i, lines);
    return true;
  }

  if (node.kind === 'gusset') {
    const frameId = bodyIdOfNode.get(node.frame);
    if (!frameId) return false;
    const membersArg = node.members ? ` members=[${node.members[0]}, ${node.members[1]}]` : '';
    const clipArg = node.clip !== undefined && node.clip > 0 ? ` clip=${fmtNum(node.clip)}` : '';
    const offsetArg = node.offset !== undefined && Math.abs(node.offset) > 1e-9 ? ` offset=${fmtNum(node.offset)}` : '';
    const alongArg = node.along !== undefined ? ` along=${node.along}` : '';
    finalizeFrameChild(
      node.frame,
      i,
      `gusset __ID__ on ${frameId} point=${node.point}${membersArg} legs=[${fmtNum(node.legs[0])}, ${fmtNum(node.legs[1])}] t=${fmtNum(node.thickness)}${clipArg}${offsetArg}${alongArg}`,
    );
    return true;
  }

  if (node.kind === 'end-cap') {
    const frameId = bodyIdOfNode.get(node.frame);
    if (!frameId) return false;
    finalizeFrameChild(
      node.frame,
      i,
      `end_cap __ID__ on ${frameId} member=${node.member} end=${node.end} fit=${node.fit} t=${fmtNum(node.thickness)}`,
    );
    return true;
  }

  if (node.kind === 'frame-base-plate') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const sideMatch = node.parent.side.match(/^part(\d+)$/);
    const memberArg = sideMatch ? ` member=${sideMatch[1]}` : '';
    const faceToken = inferSemanticFaceName(doc, node);
    const faceArg = faceToken !== 'bottom' ? ` face=${faceToken}` : '';
    const cx = numDim(node.center[0], params, 0);
    const cy = numDim(node.center[1], params, 0);
    const centerArg = Math.abs(cx) > 1e-6 || Math.abs(cy) > 1e-6 ? ` center=[${fmtNum(cx)}, ${fmtNum(cy)}]` : '';
    const rVal = node.cornerRadius !== undefined ? numDim(node.cornerRadius, params, 0) : 0;
    const rArg = rVal > 1e-6 ? ` r=${fmtNum(rVal)}` : '';
    const boltsArg = node.boltPattern && node.boltPattern !== '4-bolt' ? ` bolts=${node.boltPattern}` : '';
    const boltDArg = node.boltHoleDiameter !== undefined ? ` bolt_d=${fmtNum(numDim(node.boltHoleDiameter, params, 10))}` : '';
    const marginArg = node.boltMargin !== undefined ? ` margin=${fmtNum(numDim(node.boltMargin, params, 12))}` : '';
    const angleArg = node.angle !== undefined && Math.abs(node.angle) > 1e-6 ? ` angle=${fmtNum(node.angle)}` : '';
    const joinArg = node.join === true ? ' join=true' : '';
    lines.push(
      `frame_base_plate ${id} on ${parentId}${memberArg}${faceArg}${centerArg} w=${fmtNum(numDim(node.width, params, 0))} len=${fmtNum(numDim(node.length, params, 0))} t=${fmtNum(numDim(node.thickness, params, 0))}${rArg}${boltsArg}${boltDArg}${marginArg}${angleArg}${joinArg}${suffix}`,
    );
    const tSuffix = transformSuffix(rot, at);
    if (tSuffix) lines.push(`transform ${id}${tSuffix}`);
    return true;
  }

  if (node.kind === 'frame-corner-bracket') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const localAt: [number, number, number] = [
      node.center ? numDim(node.center[0], params, 0) : 0,
      node.center ? numDim(node.center[1], params, 0) : 0,
      node.from !== undefined ? numDim(node.from, params, 0) : 0,
    ];
    const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
    const parts = [
      `frame_corner_bracket ${id}`,
      node.gussetStyle && node.gussetStyle !== 'twin-side' ? `style=${node.gussetStyle}` : '',
      `leg_len=${fmtNum(numDim(node.legLength, params, 0))}`,
      `leg_h=${fmtNum(numDim(node.legHeight, params, 0))}`,
      `w=${fmtNum(numDim(node.width, params, 0))}`,
      `t=${fmtNum(numDim(node.wallThickness, params, 0))}`,
      node.gussetThickness !== undefined ? `gusset_t=${fmtNum(numDim(node.gussetThickness, params, 0))}` : '',
      node.boltDiameter !== undefined ? `bolt_d=${fmtNum(numDim(node.boltDiameter, params, 0))}` : '',
      node.slotLength !== undefined ? `slot_len=${fmtNum(numDim(node.slotLength, params, 0))}` : '',
      node.holesPerLeg !== undefined ? `holes=${node.holesPerLeg}` : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
    return true;
  }

  if (node.kind === 'weld-bead') {
    const frameId = bodyIdOfNode.get(node.frame);
    if (!frameId) return false;
    let targetArg: string;
    if ('member' in node.on) {
      targetArg = `member=${node.on.member} end=${node.on.end}`;
    } else if ('gusset' in node.on) {
      const gussetId = bodyIdOfNode.get(node.on.gusset);
      if (!gussetId) return false;
      targetArg = `gusset=${gussetId}`;
    } else {
      const capId = bodyIdOfNode.get(node.on.cap);
      if (!capId) return false;
      targetArg = `cap=${capId}`;
    }
    const legVal = numDim(node.leg, params, 0);
    const innerArg = node.inner === true ? ' inner=true' : '';
    finalizeFrameChild(
      node.frame,
      i,
      `weld_bead __ID__ on ${frameId} ${targetArg} leg=${fmtNum(legVal)}${innerArg}`,
      'gusset' in node.on ? node.on.gusset : undefined,
    );
    return true;
  }

  return false;
}
