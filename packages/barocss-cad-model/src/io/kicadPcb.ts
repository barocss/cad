/**
 * Linked KiCad PCB document builder, layer visibility/drill controllers,
 * and associative ECAD-MCAD reloader (`@barocss/cad-model/io/kicadPcb`).
 */
import { exportStep, transformBrep, type Brep } from '@barocss/cad';
import {
  importKicadPcb,
  importKicadPcbAsync,
  type KicadDrillSelectionOptions,
  type KicadLayerOverlayData,
  type KicadLoopSegment,
  type KicadPcbHole,
  type KicadPcbImportOptions,
  type KicadPcbImportResult,
} from '@barocss/cad-interop/kicad-pcb';
import {
  emptyDoc,
  type BodyLook,
  type BodyRef,
  type LoopSegment,
  type ModelNode,
  type PartInstance,
  type StudioDoc,
} from '../doc/types';
import { bodyKeyFor, withIds } from '../doc/ids';
import type { KicadPcbComponentState, KicadPcbDocState, KicadPcbHoleState, KicadPcbKeepoutState, KicadPcbLayerState } from '../doc/kicadPcbTypes';
import { sha256Text } from '../util/digest';
import { solveDoc, type SolveProblem } from '../assembly/edit';
import { tableOf } from '../assembly/faces';
import type { FaceTable, Mate } from '../assembly/mates';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import { signaturesOf } from '../engine/rematch';
import { toSig } from '../doc/refTypes';

export interface KicadPcbDocumentOptions extends KicadPcbImportOptions {
  /** Retain `.kicad_pcb` text inside `doc.pcb.linkedSource` (default: `true`) for offline layer/drill inspection & reloads. */
  readonly storeSource?: boolean;
  /** Initial FR4 substrate hex color (default `'#186b42'`). */
  readonly boardColor?: string;
}

export interface KicadPcbDocumentBuildResult {
  readonly doc: StudioDoc;
  readonly parsed: KicadPcbImportResult;
}

export interface KicadPcbReloadReport {
  readonly doc: StudioDoc;
  readonly parsed: KicadPcbImportResult;
  readonly changed: boolean;
  readonly thicknessChanged: boolean;
  readonly revisionFrom?: string;
  readonly revisionTo?: string;
  readonly holes: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
    readonly moved: readonly {
      readonly id: string;
      readonly deltaMM: readonly [number, number];
      readonly diameterDeltaMM: number;
    }[];
    readonly preservedCount: number;
  };
  readonly components: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
    readonly moved: readonly string[];
    readonly unchanged: readonly string[];
  };
  readonly preservedReferences: readonly string[];
  readonly brokenReferences: readonly string[];
  readonly solveProblems: readonly SolveProblem[];
}

export interface KicadPcbInstanceReloadReport extends KicadPcbReloadReport {
  readonly assemblyDoc: StudioDoc;
  readonly pcbInstanceId: string;
}

const MAX_SKETCH_LOOPS = 64;
const DEFAULT_BOARD_COLOR = '#186b42';
const overlayCache = new Map<string, readonly KicadLayerOverlayData[]>();

function cacheKeyOf(sourceDigest: string, origin: readonly [number, number], drills: KicadDrillSelectionOptions): string {
  const sel = drills.selectedHoleIds
    ? [...(drills.selectedHoleIds instanceof Set ? drills.selectedHoleIds : drills.selectedHoleIds)].sort()
    : undefined;
  const desel = drills.deselectedHoleIds
    ? [...(drills.deselectedHoleIds instanceof Set ? drills.deselectedHoleIds : drills.deselectedHoleIds)].sort()
    : undefined;
  return JSON.stringify([
    sourceDigest,
    origin[0],
    origin[1],
    drills.includeCutouts ?? true,
    drills.includeCastellations ?? true,
    drills.includeNpThruHoles ?? true,
    drills.includeThruHoles ?? true,
    drills.includeVias ?? false,
    sel,
    desel,
  ]);
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const c = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255))).toString(16).padStart(2, '0');
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`;
}

function toModelLoopSegments(segs: readonly KicadLoopSegment[]): LoopSegment[] {
  return segs.map(s =>
    s.kind === 'line'
      ? { kind: 'line', start: [s.start[0], s.start[1]] }
      : { kind: 'arc', start: [s.start[0], s.start[1]], center: [s.center[0], s.center[1]], direction: s.direction },
  );
}

function normalizeDrillOptions(drills?: KicadDrillSelectionOptions): {
  includeCutouts: boolean;
  includeCastellations: boolean;
  includeNpThruHoles: boolean;
  includeThruHoles: boolean;
  includeVias: boolean;
  selectedHoleIds?: string[];
  deselectedHoleIds?: string[];
} {
  return {
    includeCutouts: drills?.includeCutouts !== false,
    includeCastellations: drills?.includeCastellations !== false,
    includeNpThruHoles: drills?.includeNpThruHoles !== false,
    includeThruHoles: drills?.includeThruHoles !== false,
    includeVias: drills?.includeVias === true,
    ...(drills?.selectedHoleIds
      ? { selectedHoleIds: [...(drills.selectedHoleIds instanceof Set ? drills.selectedHoleIds : drills.selectedHoleIds)] }
      : {}),
    ...(drills?.deselectedHoleIds
      ? { deselectedHoleIds: [...(drills.deselectedHoleIds instanceof Set ? drills.deselectedHoleIds : drills.deselectedHoleIds)] }
      : {}),
  };
}

function buildBoardNodes(parsed: KicadPcbImportResult): {
  nodes: ModelNode[];
  boardSketchNodeIndex: number;
  boardEndNodeIndex: number;
} {
  const regions = parsed.profileRegions;
  const primary = regions[0];
  if (!primary) throw new Error('KiCad PCB document build failed: no primary board profile region');

  const nodes: ModelNode[] = [];
  const baseHoles = primary.holes.slice(0, MAX_SKETCH_LOOPS);
  const baseHoleTags = primary.sideTags.holes ? primary.sideTags.holes.slice(0, MAX_SKETCH_LOOPS) : [];
  const extraHoles: (readonly KicadLoopSegment[])[] = [...primary.holes.slice(MAX_SKETCH_LOOPS)];

  // Collect extra disjoint regions as direct secondary extrudes unioned afterward
  const sketchNode: ModelNode = {
    kind: 'sketch',
    profile: 'loop',
    segments: toModelLoopSegments(primary.outer),
    ...(baseHoles.length ? { holes: baseHoles.map(toModelLoopSegments) } : {}),
    sideTags: {
      outer: [...primary.sideTags.outer],
      ...(baseHoleTags.length ? { holes: baseHoleTags.map(t => [...t]) } : {}),
    },
  };
  const boardSketchNodeIndex = nodes.length;
  nodes.push(sketchNode);

  let boardEndNodeIndex = nodes.length;
  nodes.push({
    kind: 'extrude',
    sketch: boardSketchNodeIndex,
    height: parsed.thicknessMM,
  });

  // Panelized secondary board regions
  for (let ri = 1; ri < regions.length; ri++) {
    const reg = regions[ri];
    const rHoles = reg.holes.slice(0, MAX_SKETCH_LOOPS);
    const rHoleTags = reg.sideTags.holes ? reg.sideTags.holes.slice(0, MAX_SKETCH_LOOPS) : [];
    extraHoles.push(...reg.holes.slice(MAX_SKETCH_LOOPS));
    const sIdx = nodes.length;
    nodes.push({
      kind: 'sketch',
      profile: 'loop',
      segments: toModelLoopSegments(reg.outer),
      ...(rHoles.length ? { holes: rHoles.map(toModelLoopSegments) } : {}),
      sideTags: {
        outer: [...reg.sideTags.outer],
        ...(rHoleTags.length ? { holes: rHoleTags.map(t => [...t]) } : {}),
      },
    });
    const eIdx = nodes.length;
    nodes.push({
      kind: 'extrude',
      sketch: sIdx,
      height: parsed.thicknessMM,
    });
    const uIdx = nodes.length;
    nodes.push({
      kind: 'union',
      left: { node: boardEndNodeIndex, side: 'solid' },
      right: { node: eIdx, side: 'solid' },
    });
    boardEndNodeIndex = uIdx;
  }

  // Overflow drills beyond 64 per sketch -> batched sketch-regions + extrude + difference
  for (let offset = 0; offset < extraHoles.length; offset += MAX_SKETCH_LOOPS) {
    const chunk = extraHoles.slice(offset, offset + MAX_SKETCH_LOOPS);
    const toolSketchIdx = nodes.length;
    nodes.push({
      kind: 'sketch',
      profile: 'loop',
      segments: toModelLoopSegments(chunk[0]),
      ...(chunk.length > 1 ? { regions: chunk.slice(1).map(toModelLoopSegments) } : {}),
    });
    const toolExtrudeIdx = nodes.length;
    nodes.push({
      kind: 'extrude',
      sketch: toolSketchIdx,
      height: parsed.thicknessMM + 0.2,
      from: -0.1,
    });
    const diffIdx = nodes.length;
    nodes.push({
      kind: 'difference',
      parent: { node: boardEndNodeIndex, side: 'solid' },
      tool: { node: toolExtrudeIdx, side: 'solid' },
    });
    boardEndNodeIndex = diffIdx;
  }

  return { nodes, boardSketchNodeIndex, boardEndNodeIndex };
}

function buildComponentInstances(
  parsed: KicadPcbImportResult,
  existingInstancesById?: ReadonlyMap<string, PartInstance>,
): {
  instances: PartInstance[];
  components: KicadPcbComponentState[];
} {
  const instances: PartInstance[] = [];
  const components: KicadPcbComponentState[] = [];

  for (const comp of parsed.components) {
    const instanceId = `pcb_comp_${comp.id}`;
    const existing = existingInstancesById?.get(instanceId);
    let compDoc = emptyDoc();
    const position: [number, number, number] = [comp.positionMM[0], comp.positionMM[1], comp.positionMM[2]];
    let rotation: [number, number, number] = [0, 0, 0];

    if (comp.breps.length > 0 && comp.sourceKind !== 'parametric') {
      const shifted: Brep[] = comp.breps.map(b =>
        transformBrep(b, {
          matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          offset: [-position[0], -position[1], -position[2]],
        }),
      );
      const partStep = exportStep(shifted, {
        name: comp.refdes || comp.id,
        timestamp: '2026-01-01T00:00:00',
        validationProperties: false,
      });
      const solidCount = shifted.reduce((s, b) => s + b.bodies.length, 0);
      compDoc = withIds({
        ...compDoc,
        nodes: [{
          kind: 'import',
          name: `${comp.refdes} (${comp.value || comp.footprint})`,
          step: partStep,
          ...(solidCount > 1 ? { solids: solidCount } : {}),
        }],
        bodies: { b0: { name: comp.refdes, color: rgbToHex(comp.color) } },
      });
    } else if (comp.fallbackMesh) {
      const m = comp.fallbackMesh;
      const localPos = new Array<number>(m.positions.length);
      for (let i = 0; i < m.positions.length; i += 3) {
        localPos[i] = m.positions[i] - position[0];
        localPos[i + 1] = m.positions[i + 1] - position[1];
        localPos[i + 2] = m.positions[i + 2] - position[2];
      }
      compDoc = withIds({
        ...compDoc,
        nodes: [{
          kind: 'mesh',
          name: `${comp.refdes} (${comp.value || comp.footprint})`,
          unit: 'mm',
          positions: localPos,
          indices: Array.from(m.indices),
          representation: 'facets',
        }],
        bodies: { b0: { name: comp.refdes, color: rgbToHex(comp.color) } },
      });
    } else {
      rotation = [comp.side === 'B.Cu' ? 180 : 0, 0, comp.angleDeg];
      const { min, max } = comp.bounds2D;
      compDoc = withIds({
        ...compDoc,
        nodes: [
          {
            kind: 'sketch',
            profile: 'rectangle',
            min: [min[0], min[1]],
            max: [max[0], max[1]],
          },
          {
            kind: 'extrude',
            sketch: 0,
            height: comp.heightMM,
            name: `${comp.refdes} (${comp.value || comp.footprint})`,
          },
        ],
        bodies: { b1: { name: comp.refdes, color: rgbToHex(comp.color) } },
      });
    }

    instances.push({
      id: instanceId,
      name: `${comp.refdes} · ${comp.value || comp.footprint}`,
      doc: compDoc,
      position,
      rotation,
      ...(existing?.looks ? { looks: existing.looks } : {}),
      ...(existing?.hidden ? { hidden: existing.hidden } : {}),
    });

    components.push({
      id: comp.id,
      instanceId,
      refdes: comp.refdes,
      value: comp.value,
      footprint: comp.footprint,
      side: comp.side,
      positionMM: [comp.positionMM[0], comp.positionMM[1], comp.positionMM[2]],
      angleDeg: comp.angleDeg,
      heightMM: comp.heightMM,
      sourceKind: comp.sourceKind,
      ...(comp.modelPath ? { modelPath: comp.modelPath } : {}),
    });
  }

  return { instances, components };
}

function holeFaceNameOf(
  hole: KicadPcbHole,
  boardExtrudeNodeName: string,
  primarySideTags?: KicadPcbImportResult['profileRegions'][number]['sideTags'],
): string | undefined {
  if (!hole.selected || !primarySideTags) return undefined;
  const tagSet = new Set([
    ...primarySideTags.outer,
    ...(primarySideTags.holes ? primarySideTags.holes.flat() : []),
  ]);
  for (const cand of [`${hole.tag}_0`, `${hole.tag}_1`, hole.tag]) {
    if (tagSet.has(cand)) return `${boardExtrudeNodeName}.side[${cand}]`;
  }
  const prefixMatch = [...tagSet].find(t => t.startsWith(hole.tag));
  return prefixMatch ? `${boardExtrudeNodeName}.side[${prefixMatch}]` : undefined;
}

function buildPcbState(
  source: string,
  parsed: KicadPcbImportResult,
  fileName: string,
  boardSketchNodeIndex: number,
  boardEndNodeIndex: number,
  boardBodyKey: string,
  components: readonly KicadPcbComponentState[],
  drills: KicadDrillSelectionOptions,
  options: {
    storeSource?: boolean;
    prevLayers?: readonly KicadPcbLayerState[];
    xRaySubstrate?: boolean;
    lastReloadedAt?: string;
  } = {},
): KicadPcbDocState {
  const sourceDigest = sha256Text(source);
  const normDrills = normalizeDrillOptions(drills);
  const cKey = cacheKeyOf(sourceDigest, parsed.originOffsetMM, normDrills);
  overlayCache.set(cKey, parsed.layers);

  const prevVis = new Map<string, boolean>();
  if (options.prevLayers) {
    for (const l of options.prevLayers) prevVis.set(l.name, l.visible);
  }

  const layers: KicadPcbLayerState[] = parsed.layers.map(l => ({
    name: l.name,
    kind: l.kind,
    zMM: l.zMM,
    color: [...l.color],
    opacity: l.opacity,
    visible: prevVis.get(l.name) ?? l.defaultVisible,
  }));

  const primaryTags = parsed.profileRegions[0]?.sideTags;
  const baseBoardFeatId = `n${boardSketchNodeIndex + 1}`;
  const holes: KicadPcbHoleState[] = parsed.holes.map(h => {
    const faceName = holeFaceNameOf(h, baseBoardFeatId, primaryTags);
    return {
      id: h.id,
      kind: h.kind,
      shape: h.shape,
      centerMM: [h.centerMM[0], h.centerMM[1]],
      diameterMM: h.diameterMM,
      sizeMM: [h.sizeMM[0], h.sizeMM[1]],
      angleDeg: h.angleDeg,
      castellated: h.castellated,
      selected: h.selected,
      ...(h.refdes ? { refdes: h.refdes } : {}),
      ...(h.padNumber ? { padNumber: h.padNumber } : {}),
      ...(h.footprint ? { footprint: h.footprint } : {}),
      ...(h.net ? { net: h.net } : {}),
      tag: h.tag,
      ...(faceName ? { faceName } : {}),
    };
  });

  const keepouts: KicadPcbKeepoutState[] = parsed.keepouts.map(k => ({
    id: k.id,
    ...(k.name ? { name: k.name } : {}),
    layers: [...k.layers],
    outlineMM: k.outlineMM.map(([x, y]) => [x, y] as const),
    rules: { ...k.rules },
    ...(k.maxHeightMM !== undefined ? { maxHeightMM: k.maxHeightMM } : {}),
  }));

  return {
    version: 1,
    fileName,
    sourceDigest,
    ...(options.storeSource !== false ? { linkedSource: source } : {}),
    originOffsetMM: [parsed.originOffsetMM[0], parsed.originOffsetMM[1]],
    thicknessMM: parsed.thicknessMM,
    boardBoundsMM: {
      min: [...parsed.boundsMM.min],
      max: [...parsed.boundsMM.max],
    },
    titleBlock: {
      ...(parsed.raw.titleBlock.title !== undefined ? { title: parsed.raw.titleBlock.title } : {}),
      ...(parsed.raw.titleBlock.date !== undefined ? { date: parsed.raw.titleBlock.date } : {}),
      ...(parsed.raw.titleBlock.revision !== undefined ? { revision: parsed.raw.titleBlock.revision } : {}),
      ...(parsed.raw.titleBlock.company !== undefined ? { company: parsed.raw.titleBlock.company } : {}),
      comments: { ...parsed.raw.titleBlock.comments },
    },
    textVariables: { ...parsed.raw.textVariables },
    drills: normDrills,
    holes,
    ...(keepouts.length ? { keepouts } : {}),
    layers,
    components: [...components],
    boardSketchNodeIndex,
    boardEndNodeIndex,
    boardBodyKey,
    ...(options.xRaySubstrate !== undefined ? { xRaySubstrate: options.xRaySubstrate } : {}),
    ...(options.lastReloadedAt !== undefined ? { lastReloadedAt: options.lastReloadedAt } : {}),
  };
}

function finalizePcbDocFromParsed(
  source: string,
  parsed: KicadPcbImportResult,
  options: KicadPcbDocumentOptions = {},
): KicadPcbDocumentBuildResult {
  const fileName = options.fileName ?? 'board.kicad_pcb';
  const boardTitle = parsed.raw.titleBlock.title?.trim() || fileName.replace(/\.kicad_pcb$/i, '');
  const { nodes, boardSketchNodeIndex, boardEndNodeIndex } = buildBoardNodes(parsed);
  const baseWithNodes = withIds({ ...emptyDoc(), nodes });
  const boardBodyKey = bodyKeyFor(baseWithNodes.nodes, boardEndNodeIndex) ?? 'b1';
  const boardLook: BodyLook = {
    name: boardTitle,
    color: options.boardColor ?? DEFAULT_BOARD_COLOR,
  };
  const { instances, components } = buildComponentInstances(parsed);
  const pcb = buildPcbState(
    source,
    parsed,
    fileName,
    boardSketchNodeIndex,
    boardEndNodeIndex,
    boardBodyKey,
    components,
    options.drills ?? {},
    { storeSource: options.storeSource },
  );

  const doc: StudioDoc = withIds({
    ...baseWithNodes,
    bodies: { [boardBodyKey]: boardLook },
    instances,
    pcb,
  });
  return { doc, parsed };
}

/**
 * Import a `.kicad_pcb` text into an editable parametric `StudioDoc` assembly synchronously.
 */
export function importKicadPcbDocument(
  source: string,
  options: KicadPcbDocumentOptions = {},
): KicadPcbDocumentBuildResult {
  const parsed = importKicadPcb(source, options);
  return finalizePcbDocFromParsed(source, parsed, options);
}

/**
 * Import a `.kicad_pcb` text asynchronously (supporting compressed KiCad 9 embedded models).
 */
export async function importKicadPcbDocumentAsync(
  source: string,
  options: KicadPcbDocumentOptions = {},
): Promise<KicadPcbDocumentBuildResult> {
  const parsed = await importKicadPcbAsync(source, options);
  return finalizePcbDocFromParsed(source, parsed, options);
}

function shiftNodeIndex(idx: number, afterOldEnd: number, delta: number, remapEndTo: number, oldEnd: number): number {
  if (idx === oldEnd) return remapEndTo;
  return idx > afterOldEnd ? idx + delta : idx;
}

function shiftBodyRef(ref: BodyRef, afterOldEnd: number, delta: number, remapEndTo: number, oldEnd: number): BodyRef {
  return { ...ref, node: shiftNodeIndex(ref.node, afterOldEnd, delta, remapEndTo, oldEnd) };
}

function remapNodeReferences(
  node: ModelNode,
  oldBoardEnd: number,
  newBoardEnd: number,
  delta: number,
  oldBoardPrefix: string,
  newBoardPrefix: string,
): ModelNode {
  const rec = structuredClone(node) as Record<string, unknown>;
  const remapFaceName = (name: string): string =>
    oldBoardPrefix !== newBoardPrefix && name.startsWith(oldBoardPrefix)
      ? `${newBoardPrefix}${name.slice(oldBoardPrefix.length)}`
      : name;

  const visit = (v: unknown) => {
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        if (typeof v[i] === 'string') v[i] = remapFaceName(v[i]);
        else visit(v[i]);
      }
      return;
    }
    if (!v || typeof v !== 'object') return;
    const obj = v as Record<string, unknown>;
    if (typeof obj.node === 'number' && typeof obj.side === 'string') {
      const shifted = shiftBodyRef(obj as unknown as BodyRef, oldBoardEnd, delta, newBoardEnd, oldBoardEnd);
      obj.node = shifted.node;
      return;
    }
    for (const k of Object.keys(obj)) {
      const val = obj[k];
      if ((k === 'sketch' || k === 'skeleton' || k === 'planeRef' || k === 'targetPlaneRef' || k === 'constructPoint' || k === 'childSweepNode' || k === 'sweepNode' || k === 'frame' || k === 'cellSketch' || k === 'boundarySketch') && typeof val === 'number') {
        obj[k] = shiftNodeIndex(val, oldBoardEnd, delta, newBoardEnd, oldBoardEnd);
      } else if (k === 'constructPoint' && val && typeof val === 'object' && !Array.isArray(val) && typeof (val as { node?: unknown }).node === 'number') {
        const cp = val as Record<string, unknown>;
        cp.node = shiftNodeIndex(cp.node as number, oldBoardEnd, delta, newBoardEnd, oldBoardEnd);
      } else if (obj.kind === 'rail-revolve' && (k === 'profile' || k === 'rail') && typeof val === 'number') {
        obj[k] = shiftNodeIndex(val, oldBoardEnd, delta, newBoardEnd, oldBoardEnd);
      } else if (obj.kind === 'surface-sweep' && (k === 'profile' || k === 'path') && typeof val === 'number') {
        obj[k] = shiftNodeIndex(val, oldBoardEnd, delta, newBoardEnd, oldBoardEnd);
      } else if (((k === 'views' && obj.kind === 'carve-views') || (k === 'sections' && obj.kind === 'surface-loft')) && Array.isArray(val)) {
        obj[k] = val.map(x => (typeof x === 'number' ? shiftNodeIndex(x, oldBoardEnd, delta, newBoardEnd, oldBoardEnd) : x));
      } else if ((k === 'face' || k === 'targetFaceName') && typeof val === 'string') {
        obj[k] = remapFaceName(val);
      } else if (k === 'faces' && Array.isArray(val)) {
        obj[k] = val.map(x => (typeof x === 'string' ? remapFaceName(x) : x));
      } else if (k === 'sigs' && val && typeof val === 'object' && !Array.isArray(val)) {
        const nextSigs: Record<string, unknown> = {};
        for (const [sk, sv] of Object.entries(val as Record<string, unknown>)) {
          nextSigs[remapFaceName(sk)] = sv;
        }
        obj[k] = nextSigs;
      } else if (typeof val === 'object' && val !== null) {
        visit(val);
      }
    }
  };
  visit(rec);
  return rec as unknown as ModelNode;
}

function refreshDownstreamSignaturesAndCollectRefs(
  nodes: ModelNode[],
  mates: readonly Mate[] | undefined,
  boardEndIdx: number,
  faceTable: FaceTable | undefined,
  boardBody: BodyResult | undefined,
): { nodes: ModelNode[]; preservedReferences: string[]; brokenReferences: string[] } {
  const preserved = new Set<string>();
  const broken = new Set<string>();
  const oldPrefix = `n${boardEndIdx}.`;
  const bodyFaceSigs = boardBody ? signaturesOf(boardBody, 'individual').faces : undefined;

  const checkFace = (faceName: string, sigTarget?: Record<string, unknown>) => {
    if (!faceName) return;
    const inTable = Boolean(faceTable && Object.prototype.hasOwnProperty.call(faceTable, faceName));
    const faceSig = bodyFaceSigs?.get(faceName);
    if (inTable || faceSig) {
      preserved.add(faceName);
      if (sigTarget && faceSig) {
        sigTarget[faceName] = toSig(faceSig);
      }
    } else if (faceName.startsWith(oldPrefix) || faceName.includes('.side[hole_') || faceName.includes('.side[cast_')) {
      broken.add(faceName);
    }
  };

  for (let i = boardEndIdx + 1; i < nodes.length; i++) {
    const n = nodes[i] as Record<string, unknown>;
    const sigs = (n.sigs && typeof n.sigs === 'object' && !Array.isArray(n.sigs) ? n.sigs : undefined) as Record<string, unknown> | undefined;
    if (typeof n.face === 'string') checkFace(n.face, sigs);
    if (Array.isArray(n.faces)) {
      for (const f of n.faces) if (typeof f === 'string') checkFace(f, sigs);
    }
  }
  for (const m of mates ?? []) {
    if (m.a.part === 'base') checkFace(m.a.face);
    if (m.b.part === 'base') checkFace(m.b.face);
  }

  return {
    nodes,
    preservedReferences: [...preserved],
    brokenReferences: [...broken],
  };
}

function diffKicadReload(
  prevPcb: KicadPcbDocState | undefined,
  nextPcb: KicadPcbDocState,
): {
  thicknessChanged: boolean;
  revisionFrom?: string;
  revisionTo?: string;
  holes: KicadPcbReloadReport['holes'];
  components: KicadPcbReloadReport['components'];
} {
  const prevHoleMap = new Map((prevPcb?.holes ?? []).map(h => [h.id, h]));
  const nextHoleMap = new Map(nextPcb.holes.map(h => [h.id, h]));

  const addedHoles: string[] = [];
  const removedHoles: string[] = [];
  const movedHoles: { id: string; deltaMM: [number, number]; diameterDeltaMM: number }[] = [];
  let preservedCount = 0;

  for (const [id, nh] of nextHoleMap.entries()) {
    const ph = prevHoleMap.get(id);
    if (!ph) { addedHoles.push(id); continue; }
    const dx = nh.centerMM[0] - ph.centerMM[0];
    const dy = nh.centerMM[1] - ph.centerMM[1];
    const dd = nh.diameterMM - ph.diameterMM;
    if (Math.hypot(dx, dy) > 1e-4 || Math.abs(dd) > 1e-4) {
      movedHoles.push({ id, deltaMM: [dx, dy], diameterDeltaMM: dd });
    } else {
      preservedCount++;
    }
  }
  for (const id of prevHoleMap.keys()) {
    if (!nextHoleMap.has(id)) removedHoles.push(id);
  }

  const prevCompMap = new Map((prevPcb?.components ?? []).map(c => [c.id, c]));
  const nextCompMap = new Map(nextPcb.components.map(c => [c.id, c]));
  const addedComps: string[] = [];
  const removedComps: string[] = [];
  const movedComps: string[] = [];
  const unchangedComps: string[] = [];

  for (const [id, nc] of nextCompMap.entries()) {
    const pc = prevCompMap.get(id);
    if (!pc) { addedComps.push(id); continue; }
    const dist = Math.hypot(
      nc.positionMM[0] - pc.positionMM[0],
      nc.positionMM[1] - pc.positionMM[1],
      nc.positionMM[2] - pc.positionMM[2],
    );
    if (dist > 1e-4 || Math.abs(nc.angleDeg - pc.angleDeg) > 1e-3 || nc.side !== pc.side) {
      movedComps.push(id);
    } else {
      unchangedComps.push(id);
    }
  }
  for (const id of prevCompMap.keys()) {
    if (!nextCompMap.has(id)) removedComps.push(id);
  }

  return {
    thicknessChanged: prevPcb ? Math.abs(prevPcb.thicknessMM - nextPcb.thicknessMM) > 1e-6 : true,
    ...(prevPcb?.titleBlock.revision !== undefined ? { revisionFrom: prevPcb.titleBlock.revision } : {}),
    ...(nextPcb.titleBlock.revision !== undefined ? { revisionTo: nextPcb.titleBlock.revision } : {}),
    holes: { added: addedHoles, removed: removedHoles, moved: movedHoles, preservedCount },
    components: { added: addedComps, removed: removedComps, moved: movedComps, unchanged: unchangedComps },
  };
}

function applyLinkedReload(
  doc: StudioDoc,
  source: string,
  parsed: KicadPcbImportResult,
  options: KicadPcbDocumentOptions = {},
): KicadPcbReloadReport {
  const prevPcb = doc.pcb;
  if (!prevPcb) {
    const built = finalizePcbDocFromParsed(source, parsed, options);
    const diff = diffKicadReload(undefined, built.doc.pcb!);
    return {
      doc: built.doc,
      parsed,
      changed: true,
      ...diff,
      preservedReferences: [],
      brokenReferences: [],
      solveProblems: [],
    };
  }

  const fileName = options.fileName ?? prevPcb.fileName;
  const boardTitle = parsed.raw.titleBlock.title?.trim() || fileName.replace(/\.kicad_pcb$/i, '');
  const oldSketchIdx = prevPcb.boardSketchNodeIndex;
  const oldEndIdx = prevPcb.boardEndNodeIndex;
  const oldSpan = oldEndIdx - oldSketchIdx + 1;

  const { nodes: newBoardNodes, boardEndNodeIndex: relEndIdx } = buildBoardNodes(parsed);
  const newBoardNodesCount = newBoardNodes.length;
  const newSketchIdx = oldSketchIdx;
  const newEndIdx = newSketchIdx + relEndIdx;
  const delta = newBoardNodesCount - oldSpan;

  // Preserve original feature ids cleanly when board node count matches
  const existingBoardSlice = doc.nodes.slice(oldSketchIdx, oldEndIdx + 1);
  const normalizedBoardNodes = newBoardNodes.map((n, i) => {
    const prevId = existingBoardSlice[i]?.id;
    return prevId ? { ...n, id: prevId } : n;
  });

  const beforeNodes = doc.nodes.slice(0, oldSketchIdx);
  const oldBoardPrefix = `${existingBoardSlice[existingBoardSlice.length - 1]?.id ?? `n${oldEndIdx}`}.`;
  const newBoardPrefix = `${normalizedBoardNodes[relEndIdx]?.id ?? `n${newEndIdx}`}.`;

  const downstreamNodes = doc.nodes.slice(oldEndIdx + 1).map(n =>
    remapNodeReferences(n, oldEndIdx, newEndIdx, delta, oldBoardPrefix, newBoardPrefix),
  );

  // Remap mates referencing `base` when board feature ID prefix shifted
  const updatedMates = doc.mates?.map(m => {
    const remapMateEnd = (end: Mate['a']) =>
      end.part === 'base' && oldBoardPrefix !== newBoardPrefix && end.face.startsWith(oldBoardPrefix)
        ? { ...end, face: `${newBoardPrefix}${end.face.slice(oldBoardPrefix.length)}` }
        : end;
    return { ...m, a: remapMateEnd(m.a), b: remapMateEnd(m.b) };
  });

  // Update PCB component instances while preserving user looks and ALL non-PCB instances (enclosure parts!)
  const prevPcbInstIds = new Set(prevPcb.components.map(c => c.instanceId));
  const prevInstMap = new Map((doc.instances ?? []).map(inst => [inst.id, inst]));
  const nonPcbInstances = (doc.instances ?? []).filter(inst => !prevPcbInstIds.has(inst.id));
  const { instances: nextPcbInstances, components: nextComponents } = buildComponentInstances(parsed, prevInstMap);
  const mergedInstances = [...nextPcbInstances, ...nonPcbInstances];

  const mergedWithNodes = withIds({
    ...doc,
    nodes: [...beforeNodes, ...normalizedBoardNodes, ...downstreamNodes],
    instances: mergedInstances,
    ...(updatedMates ? { mates: updatedMates } : {}),
  });

  const newBodyKey = bodyKeyFor(mergedWithNodes.nodes, newEndIdx) ?? prevPcb.boardBodyKey;
  const oldBodyLook = doc.bodies?.[prevPcb.boardBodyKey];
  const nextBodies = { ...(doc.bodies ?? {}) };
  if (prevPcb.boardBodyKey !== newBodyKey) delete nextBodies[prevPcb.boardBodyKey];
  nextBodies[newBodyKey] = {
    ...(oldBodyLook ?? { color: options.boardColor ?? DEFAULT_BOARD_COLOR }),
    name: boardTitle,
    ...(prevPcb.xRaySubstrate ? { opacity: 0.25 } : {}),
  };

  const nextPcb = buildPcbState(
    source,
    parsed,
    fileName,
    newSketchIdx,
    newEndIdx,
    newBodyKey,
    nextComponents,
    options.drills ?? prevPcb.drills,
    {
      storeSource: options.storeSource,
      prevLayers: prevPcb.layers,
      xRaySubstrate: prevPcb.xRaySubstrate,
      lastReloadedAt: new Date().toISOString(),
    },
  );

  let nextDoc: StudioDoc = withIds({
    ...mergedWithNodes,
    bodies: nextBodies,
    pcb: nextPcb,
  });

  // Evaluate board face table to refresh persistent face sigs + re-solve any mated enclosures/standoffs!
  const evalBoardOnly = evaluateDoc({ ...nextDoc, nodes: nextDoc.nodes.slice(0, newEndIdx + 1), instances: undefined, mates: undefined }, 0);
  const boardFaceTable = evalBoardOnly.ok ? evalBoardOnly.faceTable : undefined;
  const boardBody = evalBoardOnly.ok ? evalBoardOnly.bodies.find(b => b.key === newBodyKey) ?? evalBoardOnly.bodies[0] : undefined;

  const refReport = refreshDownstreamSignaturesAndCollectRefs(
    [...nextDoc.nodes],
    nextDoc.mates,
    newEndIdx,
    boardFaceTable,
    boardBody,
  );
  nextDoc = { ...nextDoc, nodes: refReport.nodes };

  let solveProblems: SolveProblem[] = [];
  if (nextDoc.mates?.length && nextDoc.instances?.length) {
    const solved = solveDoc(nextDoc);
    nextDoc = solved.doc;
    solveProblems = solved.problems;
  }

  const diff = diffKicadReload(prevPcb, nextPcb);
  const changed = prevPcb.sourceDigest !== nextPcb.sourceDigest
    || diff.holes.added.length > 0
    || diff.holes.removed.length > 0
    || diff.holes.moved.length > 0
    || diff.components.added.length > 0
    || diff.components.removed.length > 0
    || diff.components.moved.length > 0
    || diff.thicknessChanged;

  return {
    doc: nextDoc,
    parsed,
    changed,
    ...diff,
    preservedReferences: refReport.preservedReferences,
    brokenReferences: refReport.brokenReferences,
    solveProblems,
  };
}

/**
 * Re-read an updated `.kicad_pcb` into an existing KiCad PCB `StudioDoc`, refreshing board geometry,
 * holes, layers, and components while preserving initial CAD datum offset, downstream features,
 * non-PCB instances, and mates.
 */
export function reloadKicadPcbDocument(
  doc: StudioDoc,
  updatedSource: string,
  options: KicadPcbDocumentOptions = {},
): KicadPcbReloadReport {
  const prevPcb = doc.pcb;
  const parsed = importKicadPcb(updatedSource, {
    ...options,
    origin: options.origin ?? prevPcb?.originOffsetMM ?? 'board-center',
    drills: options.drills ?? prevPcb?.drills,
    fileName: options.fileName ?? prevPcb?.fileName,
  });
  return applyLinkedReload(doc, updatedSource, parsed, options);
}

/** Async counterpart to `reloadKicadPcbDocument`. */
export async function reloadKicadPcbDocumentAsync(
  doc: StudioDoc,
  updatedSource: string,
  options: KicadPcbDocumentOptions = {},
): Promise<KicadPcbReloadReport> {
  const prevPcb = doc.pcb;
  const parsed = await importKicadPcbAsync(updatedSource, {
    ...options,
    origin: options.origin ?? prevPcb?.originOffsetMM ?? 'board-center',
    drills: options.drills ?? prevPcb?.drills,
    fileName: options.fileName ?? prevPcb?.fileName,
  });
  return applyLinkedReload(doc, updatedSource, parsed, options);
}

/**
 * Reload a linked KiCad PCB stored inside an outer enclosure `assemblyDoc` (`PartInstance`),
 * preserving instance identity, looks, and mates, then re-solving the outer assembly so
 * enclosures/standoffs snap automatically to updated mounting holes and thickness.
 */
export function reloadKicadPcbInstance(
  assemblyDoc: StudioDoc,
  pcbInstanceId: string,
  updatedSource: string,
  options: KicadPcbDocumentOptions = {},
): KicadPcbInstanceReloadReport {
  const idx = (assemblyDoc.instances ?? []).findIndex(i => i.id === pcbInstanceId);
  if (idx < 0) throw new Error(`Assembly instance "${pcbInstanceId}" not found`);
  const inst = assemblyDoc.instances![idx];
  const subReport = reloadKicadPcbDocument(inst.doc, updatedSource, options);

  const nextInstances = assemblyDoc.instances!.map((candidate, i) =>
    i === idx ? { ...candidate, doc: subReport.doc } : candidate,
  );
  let nextAssembly: StudioDoc = { ...assemblyDoc, instances: nextInstances };

  const evalSub = evaluateDoc(subReport.doc, 0);
  const subFaceTable = (evalSub.ok ? evalSub.faceTable : undefined) ?? tableOf(subReport.doc);
  const preserved = new Set<string>(subReport.preservedReferences);
  const broken = new Set<string>(subReport.brokenReferences);

  for (const m of nextAssembly.mates ?? []) {
    if (m.a.part === pcbInstanceId) {
      if (subFaceTable[m.a.face]) preserved.add(m.a.face);
      else broken.add(m.a.face);
    }
    if (m.b.part === pcbInstanceId) {
      if (subFaceTable[m.b.face]) preserved.add(m.b.face);
      else broken.add(m.b.face);
    }
  }

  let solveProblems: SolveProblem[] = [...subReport.solveProblems];
  if (nextAssembly.mates?.length) {
    const solved = solveDoc(nextAssembly);
    nextAssembly = solved.doc;
    solveProblems = solved.problems;
  }

  return {
    ...subReport,
    doc: subReport.doc,
    assemblyDoc: nextAssembly,
    pcbInstanceId,
    preservedReferences: [...preserved],
    brokenReferences: [...broken],
    solveProblems,
  };
}

/** Toggle visibility of one layer in `doc.pcb.layers`. */
export function setKicadPcbLayerVisibility(doc: StudioDoc, layerName: string, visible: boolean): StudioDoc {
  if (!doc.pcb) return doc;
  const layers = doc.pcb.layers.map(l => (l.name === layerName ? { ...l, visible } : l));
  return { ...doc, pcb: { ...doc.pcb, layers } };
}

/** Toggle X-Ray translucent substrate mode on the PCB body so inner copper layers (`In*.Cu`) are clearly visible. */
export function setKicadPcbXRay(doc: StudioDoc, enabled: boolean): StudioDoc {
  if (!doc.pcb) return doc;
  const bodyKey = doc.pcb.boardBodyKey;
  const prevLook = doc.bodies?.[bodyKey] ?? { color: DEFAULT_BOARD_COLOR };
  const nextLook: BodyLook = enabled
    ? { ...prevLook, opacity: 0.24 }
    : { ...prevLook, opacity: 1 };
  return {
    ...doc,
    bodies: { ...(doc.bodies ?? {}), [bodyKey]: nextLook },
    pcb: { ...doc.pcb, xRaySubstrate: enabled },
  };
}

/** Re-evaluate selective drill hole configuration (`thru_hole`, `np_thru_hole`, `via`, `castellations`, or individual ids). */
export function updateKicadPcbDrills(
  doc: StudioDoc,
  drills: KicadDrillSelectionOptions,
  options: Omit<KicadPcbDocumentOptions, 'drills'> = {},
): KicadPcbReloadReport {
  if (!doc.pcb?.linkedSource) {
    throw new Error('Cannot update drills: linked .kicad_pcb source is not present on this document');
  }
  return reloadKicadPcbDocument(doc, doc.pcb.linkedSource, { ...options, drills });
}

/** Return pre-built or lazily reconstructed layer meshes & stroke lines paired with current layer visibility. */
export function kicadPcbLayerOverlays(
  doc: StudioDoc,
  options?: { readonly includeHidden?: boolean },
): readonly (KicadLayerOverlayData & { readonly visible: boolean })[] {
  const pcb = doc.pcb;
  if (!pcb) return [];
  const key = cacheKeyOf(pcb.sourceDigest, pcb.originOffsetMM, pcb.drills);
  let layers = overlayCache.get(key);
  if (!layers && pcb.linkedSource) {
    const parsed = importKicadPcb(pcb.linkedSource, {
      origin: pcb.originOffsetMM,
      drills: pcb.drills,
      fileName: pcb.fileName,
      includeParametricComponents: false,
    });
    layers = parsed.layers;
    overlayCache.set(key, layers);
  }
  if (!layers) return [];
  const visMap = new Map(pcb.layers.map(l => [l.name, l.visible]));
  return layers
    .map(l => ({ ...l, visible: visMap.get(l.name) ?? l.defaultVisible }))
    .filter(l => options?.includeHidden || l.visible);
}
