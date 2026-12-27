import { bodyKey, emptyDoc, prefixDoc, type BodyRef, type ModelNode, type Side, type StudioDoc } from '@barocss/cad-model/doc';
import {
  evaluateDoc, partBreps, type BoundedDisplayMesh, type CylinderDisplayTier, type DisplayBuffers,
  type DisplayEdge, type DisplayFace, type DisplayMesh, type EvalResult, type LoftDisplayMesh,
} from '@barocss/cad-model/engine';
import type { BarocadMaterialDef } from '../types.js';
import { formatKernelEvalError, parseColor, parseIdent } from './parseHelpers.js';
import { collectBearingsForNodes, collectDrivesForNodes, collectOringsForNodes, getUpstreamNodeRefs, remapNodeRefs } from './pathAndSweepBuilders.js';
import {
  GRAZING_MICRO_SHIFTS_MM, GRAZING_SUBTRACT_ERROR_RE,
  type SliceBody, type SliceEvaluatorContext, type SliceResult,
} from './types.js';

const MAX_STRUCTURAL_CACHE_ENTRIES = 512;

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

interface CachedCanonicalComponent {
  readonly bodies: readonly SliceBody[];
  readonly canonicalFaceNames?: ReadonlySet<string>;
}

const COMPONENT_EVAL_LRU = new Map<string, CachedCanonicalComponent>();
const SLICE_PROBE_LRU = new Map<string, { readonly ok: true } | { readonly ok: false; readonly errorMessage: string }>();

function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function lruSet<V>(cache: Map<string, V>, key: string, val: V): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  while (cache.size > MAX_STRUCTURAL_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function remapFeatureToken(token: string, idMap: ReadonlyMap<string, string>): string {
  const direct = idMap.get(token);
  if (direct !== undefined) return direct;
  const pMatch = /^(.+)(_p\d+)$/.exec(token);
  if (pMatch) {
    const base = idMap.get(pMatch[1]);
    if (base !== undefined) return `${base}${pMatch[2]}`;
  }
  return token;
}

function renameFaceAtom(atom: string, idMap: ReadonlyMap<string, string>): string {
  return atom
    .split('+')
    .map((piece) => {
      const dot = piece.indexOf('.');
      const head = dot > 0 ? remapFeatureToken(piece.slice(0, dot), idMap) + piece.slice(dot) : piece;
      return head.replace(/@([A-Za-z][A-Za-z0-9]*)_/g, (_, scope: string) => `@${remapFeatureToken(scope, idMap)}_`);
    })
    .join('+');
}

function renamePersistentName(name: string, idMap: ReadonlyMap<string, string>, knownSourceFaces?: ReadonlySet<string>): string {
  if (!name.includes('|')) return renameFaceAtom(name, idMap);
  const segments = name.split('|');
  const lastIdx = segments.length - 1;
  let lastSeg = segments[lastIdx];
  let edgeSuffix = '';
  const doubleHash = /^(.*#\d+)(#\d+)$/.exec(lastSeg);
  if (doubleHash) {
    lastSeg = doubleHash[1];
    edgeSuffix = doubleHash[2];
  } else {
    const singleHash = /^(.*?)(#\d+)$/.exec(lastSeg);
    if (singleHash && knownSourceFaces && knownSourceFaces.size > 0 && !knownSourceFaces.has(lastSeg) && knownSourceFaces.has(singleHash[1])) {
      lastSeg = singleHash[1];
      edgeSuffix = singleHash[2];
    }
  }
  const remappedCoFaces = segments.map((seg, i) => renameFaceAtom(i === lastIdx ? lastSeg : seg, idMap));
  remappedCoFaces.sort();
  return `${remappedCoFaces.join('|')}${edgeSuffix}`;
}

function renameNodePersistentRefs(node: ModelNode, idMap: ReadonlyMap<string, string>, knownSourceFaces?: ReadonlySet<string>): ModelNode {
  if (node.kind === 'fillet' || node.kind === 'chamfer') {
    return { ...node, edges: node.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) };
  }
  if (node.kind === 'draft') return { ...node, faces: node.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) };
  if (node.kind === 'shell' && node.open) return { ...node, open: node.open.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) };
  if (node.kind === 'mounting-boss' || node.kind === 'lip-groove' || node.kind === 'snap-fit' || node.kind === 'vent' || node.kind === 'sheet-louver' || node.kind === 'sheet-convert' || node.kind === 'keyway' || node.kind === 'oring-gland') {
    return { ...node, face: renamePersistentName(node.face, idMap, knownSourceFaces) };
  }
  if (node.kind === 'sheet-flange' || node.kind === 'sheet-hem' || node.kind === 'sheet-corner-relief') {
    return { ...node, edges: [renamePersistentName(node.edges[0], idMap, knownSourceFaces)] };
  }
  return node;
}

function collectBrepFaceNamesByBodyKey(doc: StudioDoc): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  try {
    for (const entry of partBreps(doc)) {
      let set = out.get(entry.key);
      if (!set) { set = new Set<string>(); out.set(entry.key, set); }
      for (const f of entry.brep.faces) if (f.name) set.add(f.name);
    }
  } catch { /* Non-B-Rep fallback bodies carry no kernel Brep snapshot. */ }
  return out;
}

function collectAllBrepFaceNames(doc: StudioDoc): Set<string> {
  const out = new Set<string>();
  for (const faces of collectBrepFaceNamesByBodyKey(doc).values()) for (const fn of faces) out.add(fn);
  return out;
}

function collectReferencedParams(value: unknown, out: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectReferencedParams(item, out);
    return;
  }
  const rec = value as Record<string, unknown>;
  if (typeof rec.parameter === 'string' && Object.keys(rec).length === 1) {
    out.add(rec.parameter);
    return;
  }
  for (const v of Object.values(rec)) collectReferencedParams(v, out);
}

function shiftPositionsBuffer<T extends Float32Array | Float64Array>(
  buf: T,
  dx: number,
  dy: number,
  dz: number,
): T {
  const out = (buf instanceof Float64Array
    ? new Float64Array(buf.length)
    : new Float32Array(buf.length)) as T;
  for (let i = 0; i + 2 < buf.length; i += 3) {
    out[i] = buf[i] + dx;
    out[i + 1] = buf[i + 1] + dy;
    out[i + 2] = buf[i + 2] + dz;
  }
  return out;
}

type Vec3Tuple = [number, number, number];
const copy3 = (v: readonly [number, number, number]): Vec3Tuple => [v[0], v[1], v[2]];
const shift3 = (v: readonly [number, number, number], dx: number, dy: number, dz: number): Vec3Tuple => [
  v[0] + dx,
  v[1] + dy,
  v[2] + dz,
];

function cloneAndShiftBuffers(buf: DisplayBuffers, hasShift: boolean, dx: number, dy: number, dz: number): DisplayBuffers {
  return {
    positions: hasShift ? shiftPositionsBuffer(buf.positions, dx, dy, dz) : buf.positions.slice(),
    normals: buf.normals.slice(),
    faceOfVertex: buf.faceOfVertex.slice(),
    indices: buf.indices.slice(),
    edgeLines: hasShift ? shiftPositionsBuffer(buf.edgeLines, dx, dy, dz) : buf.edgeLines.slice(),
    edgeOfSegment: buf.edgeOfSegment.slice(),
  };
}

const cloneAndShiftBounds = (b: DisplayMesh['bounds'], dx: number, dy: number, dz: number): DisplayMesh['bounds'] => ({
  min: shift3(b.min, dx, dy, dz),
  max: shift3(b.max, dx, dy, dz),
});

const cloneAndShiftTiers = (
  tiers: readonly CylinderDisplayTier[],
  hasShift: boolean,
  dx: number,
  dy: number,
  dz: number,
): CylinderDisplayTier[] => tiers.map((t) => ({ ...cloneAndShiftBuffers(t, hasShift, dx, dy, dz), chordErrorMM: t.chordErrorMM }));

const cloneAndShiftBoundedDetail = (
  detail: BoundedDisplayMesh,
  hasShift: boolean,
  dx: number,
  dy: number,
  dz: number,
): BoundedDisplayMesh => ({
  ...cloneAndShiftBuffers(detail, hasShift, dx, dy, dz),
  error: detail.error,
  bounds: cloneAndShiftBounds(detail.bounds, dx, dy, dz),
});

function cloneAndShiftLoftDetail(detail: LoftDisplayMesh, hasShift: boolean, dx: number, dy: number, dz: number): LoftDisplayMesh {
  if ('kind' in detail && detail.kind === 'smooth-turn') {
    return {
      ...cloneAndShiftBuffers(detail, hasShift, dx, dy, dz),
      bounds: cloneAndShiftBounds(detail.bounds, dx, dy, dz),
      kind: 'smooth-turn',
      ...(detail.screwGrid ? { screwGrid: true } : {}),
    };
  }
  return cloneAndShiftBoundedDetail(detail as BoundedDisplayMesh, hasShift, dx, dy, dz);
}

function remapAndTranslateFace(
  f: DisplayFace,
  idMap: ReadonlyMap<string, string>,
  knownFaces: ReadonlySet<string> | undefined,
  dx: number,
  dy: number,
  dz: number,
): DisplayFace {
  return {
    ...f,
    ...(f.name ? { name: renamePersistentName(f.name, idMap, knownFaces) } : {}),
    normal: copy3(f.normal),
    centroid: shift3(f.centroid, dx, dy, dz),
    ...(f.nativePlaneName ? { nativePlaneName: renamePersistentName(f.nativePlaneName, idMap, knownFaces) } : {}),
    ...(f.nativeAxisPlane
      ? {
          nativeAxisPlane: {
            axis: f.nativeAxisPlane.axis,
            at: f.nativeAxisPlane.at + (f.nativeAxisPlane.axis === 'x' ? dx : f.nativeAxisPlane.axis === 'y' ? dy : dz),
          },
        }
      : {}),
    ...(f.nativeAlignFace ? { nativeAlignFace: { ...f.nativeAlignFace } } : {}),
    ...(f.nativeFaces
      ? {
          nativeFaces: f.nativeFaces.map((nf) => ({
            ...nf,
            name: renamePersistentName(nf.name, idMap, knownFaces),
            normal: copy3(nf.normal),
            centroid: shift3(nf.centroid, dx, dy, dz),
          })),
        }
      : {}),
    ...(f.exact
      ? {
          exact:
            f.exact.kind === 'plane'
              ? { kind: 'plane', o: shift3(f.exact.o, dx, dy, dz), n: copy3(f.exact.n) }
              : {
                  kind: 'cylinder',
                  c: shift3(f.exact.c, dx, dy, dz),
                  a: copy3(f.exact.a),
                  r: f.exact.r,
                  ...(f.exact.out !== undefined ? { out: f.exact.out } : {}),
                },
        }
      : {}),
    ...(f.revolutionAxis ? { revolutionAxis: { c: shift3(f.revolutionAxis.c, dx, dy, dz), a: copy3(f.revolutionAxis.a) } } : {}),
    ...(f.rulingAxis ? { rulingAxis: copy3(f.rulingAxis) } : {}),
    ...(f.freeform ? { freeform: [...f.freeform] } : {}),
  };
}

function remapAndTranslateEdge(
  e: DisplayEdge,
  idMap: ReadonlyMap<string, string>,
  knownFaces: ReadonlySet<string> | undefined,
  dx: number,
  dy: number,
  dz: number,
): DisplayEdge {
  return {
    ...e,
    faces: [e.faces[0], e.faces[1]],
    a: shift3(e.a, dx, dy, dz),
    b: shift3(e.b, dx, dy, dz),
    names: e.names ? e.names.map((nm) => renamePersistentName(nm, idMap, knownFaces)) : [],
    ...(e.nativeJoint ? { nativeJoint: { edgeId: e.nativeJoint.edgeId, faces: [e.nativeJoint.faces[0], e.nativeJoint.faces[1]] } } : {}),
    ...(e.nativeVertices ? { nativeVertices: [e.nativeVertices[0], e.nativeVertices[1]] } : {}),
    ...(e.meshVertices ? { meshVertices: [e.meshVertices[0], e.meshVertices[1]] } : {}),
    ...(e.nativeCircle
      ? { nativeCircle: { centre: shift3(e.nativeCircle.centre, dx, dy, dz), normal: copy3(e.nativeCircle.normal), radius: e.nativeCircle.radius } }
      : {}),
    ...(e.nativeFilletRim
      ? { nativeFilletRim: { ...e.nativeFilletRim, midpoint: shift3(e.nativeFilletRim.midpoint, dx, dy, dz), direction: copy3(e.nativeFilletRim.direction) } }
      : {}),
  };
}

function remapAndTranslateMesh(
  mesh: DisplayMesh,
  idMap: ReadonlyMap<string, string>,
  offset?: readonly [number, number, number],
  knownFaces?: ReadonlySet<string>,
): DisplayMesh {
  const hasShift = Boolean(offset && (offset[0] !== 0 || offset[1] !== 0 || offset[2] !== 0));
  const dx = hasShift ? offset![0] : 0;
  const dy = hasShift ? offset![1] : 0;
  const dz = hasShift ? offset![2] : 0;
  const shiftBoundary = (sb: { point: Vec3Tuple; outDir: Vec3Tuple }) => ({
    point: shift3(sb.point, dx, dy, dz),
    outDir: copy3(sb.outDir),
  });

  return {
    ...mesh,
    ...cloneAndShiftBuffers(mesh, hasShift, dx, dy, dz),
    bounds: cloneAndShiftBounds(mesh.bounds, dx, dy, dz),
    faces: mesh.faces.map((f) => remapAndTranslateFace(f, idMap, knownFaces, dx, dy, dz)),
    edges: mesh.edges.map((e) => remapAndTranslateEdge(e, idMap, knownFaces, dx, dy, dz)),
    ...(mesh.smoothDetail ? { smoothDetail: cloneAndShiftBuffers(mesh.smoothDetail, hasShift, dx, dy, dz) } : {}),
    ...(mesh.loftDetail ? { loftDetail: cloneAndShiftLoftDetail(mesh.loftDetail, hasShift, dx, dy, dz) } : {}),
    ...(mesh.arcSweepDetail ? { arcSweepDetail: cloneAndShiftBoundedDetail(mesh.arcSweepDetail, hasShift, dx, dy, dz) } : {}),
    ...(mesh.arcSweepExteriorDetail
      ? { arcSweepExteriorDetail: cloneAndShiftBoundedDetail(mesh.arcSweepExteriorDetail, hasShift, dx, dy, dz) }
      : {}),
    ...(mesh.cylinderDetail
      ? {
          cylinderDetail: {
            baseChordErrorMM: mesh.cylinderDetail.baseChordErrorMM,
            tiers: cloneAndShiftTiers(mesh.cylinderDetail.tiers, hasShift, dx, dy, dz),
            ...(mesh.cylinderDetail.sweep
              ? {
                  sweep: {
                    centres: [
                      shift3(mesh.cylinderDetail.sweep.centres[0], dx, dy, dz),
                      shift3(mesh.cylinderDetail.sweep.centres[1], dx, dy, dz),
                    ],
                    radius: mesh.cylinderDetail.sweep.radius,
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(mesh.bandDetail
      ? {
          bandDetail: {
            rails: mesh.bandDetail.rails.map((r) => ({ name: renamePersistentName(r.name, idMap, knownFaces), face: r.face })),
            tiers: cloneAndShiftTiers(mesh.bandDetail.tiers, hasShift, dx, dy, dz),
          },
        }
      : {}),
    ...(mesh.sheetBoundaries
      ? {
          sheetBoundaries: {
            'u-min': shiftBoundary(mesh.sheetBoundaries['u-min']),
            'u-max': shiftBoundary(mesh.sheetBoundaries['u-max']),
            'v-min': shiftBoundary(mesh.sheetBoundaries['v-min']),
            'v-max': shiftBoundary(mesh.sheetBoundaries['v-max']),
          },
        }
      : {}),
  };
}

function remapSliceBody(
  body: SliceBody,
  idMap: ReadonlyMap<string, string>,
  newRef: BodyRef | undefined,
  targetNodes: readonly ModelNode[],
  offset?: readonly [number, number, number],
  knownSourceFaces?: ReadonlySet<string>,
): SliceBody {
  const hasShift = Boolean(offset && (offset[0] !== 0 || offset[1] !== 0 || offset[2] !== 0));
  const dx = hasShift ? offset![0] : 0;
  const dy = hasShift ? offset![1] : 0;
  const dz = hasShift ? offset![2] : 0;
  const resolvedRef = newRef
    ? { node: newRef.node, side: newRef.side }
    : body.ref
      ? { node: body.ref.node, side: body.ref.side }
      : undefined;
  return {
    ...body,
    key: newRef ? bodyKey(newRef, targetNodes) : body.key,
    ...(resolvedRef ? { ref: resolvedRef } : {}),
    mesh: remapAndTranslateMesh(body.mesh, idMap, offset, knownSourceFaces),
    ...(body.nativeBounds ? { nativeBounds: cloneAndShiftBounds(body.nativeBounds, dx, dy, dz) } : {}),
    ...(body.centroid ? { centroid: shift3(body.centroid, dx, dy, dz) } : {}),
    ...(body.inertia ? { inertia: body.inertia.map((row) => [...row]) } : {}),
    ...(body.lumpTouch ? { lumpTouch: body.lumpTouch.map((p) => [p[0], p[1]] as [number, number]) } : {}),
    ...(body.notes ? { notes: body.notes.map((n) => ({ ...n })) } : {}),
    ...(body.filletTargets
      ? { filletTargets: body.filletTargets.map((nm) => renamePersistentName(nm, idMap, knownSourceFaces)) }
      : {}),
    ...(body.chamferTargets
      ? { chamferTargets: body.chamferTargets.map((nm) => renamePersistentName(nm, idMap, knownSourceFaces)) }
      : {}),
  };
}

function collectUpstreamIndicesInNodes(allNodes: readonly ModelNode[], rootIdx: number): number[] {
  const visited = new Set<number>();
  const stack: number[] = [rootIdx];
  while (stack.length > 0) {
    const idx = stack.pop()!;
    if (idx < 0 || idx >= allNodes.length || visited.has(idx)) continue;
    visited.add(idx);
    for (const ref of getUpstreamNodeRefs(allNodes[idx])) {
      if (!visited.has(ref)) stack.push(ref);
    }
  }
  return [...visited].sort((a, b) => a - b);
}

function lookupKnownActualFacesForParent(
  allNodes: readonly ModelNode[],
  parentActualIdx: number,
  paramEnv: Readonly<Record<string, number>>,
): ReadonlySet<string> | undefined {
  if (parentActualIdx < 0 || parentActualIdx >= allNodes.length) return undefined;
  const parentSorted = collectUpstreamIndicesInNodes(allNodes, parentActualIdx);
  if (parentSorted.length === 0) return undefined;
  const parentSpec = buildCanonicalSubgraph(allNodes, parentSorted, paramEnv, true);
  const cached = COMPONENT_EVAL_LRU.get(parentSpec.cacheKey);
  if (!cached?.canonicalFaceNames || cached.canonicalFaceNames.size === 0) return undefined;
  const actualFaces = new Set<string>();
  for (const fn of cached.canonicalFaceNames) {
    actualFaces.add(renameFaceAtom(fn, parentSpec.canonToActualId));
  }
  return actualFaces;
}

interface CanonicalSubgraphSpec {
  readonly sortedIndices: readonly number[];
  readonly canonNodes: ModelNode[];
  readonly canonParams: Record<string, number>;
  readonly canonBearings?: StudioDoc['bearings'];
  readonly canonDrives?: StudioDoc['drives'];
  readonly canonOrings?: StudioDoc['orings'];
  readonly cacheKey: string;
  readonly actualToCanonId: Map<string, string>;
  readonly canonToActualId: Map<string, string>;
  readonly terminalShift?: {
    readonly translateCanonIdx: number;
    readonly parentCanonIdx: number;
    readonly offset: [number, number, number];
  };
}

function buildCanonicalSubgraph(
  allNodes: readonly ModelNode[],
  sortedIndices: readonly number[],
  paramEnv: Readonly<Record<string, number>>,
  allowTerminalTranslateFactor: boolean,
  docBearings?: StudioDoc['bearings'],
  docDrives?: StudioDoc['drives'],
  docOrings?: StudioDoc['orings'],
): CanonicalSubgraphSpec {
  let effectiveIndices = sortedIndices;
  let terminalShift: CanonicalSubgraphSpec['terminalShift'];

  if (allowTerminalTranslateFactor && sortedIndices.length >= 2) {
    const lastActualIdx = sortedIndices[sortedIndices.length - 1];
    const lastNode = allNodes[lastActualIdx];
    if (
      lastNode?.kind === 'translate' &&
      !lastNode.suppressed &&
      !lastNode.made &&
      lastNode.parent.side === 'solid' &&
      typeof lastNode.offset[0] === 'number' &&
      typeof lastNode.offset[1] === 'number' &&
      typeof lastNode.offset[2] === 'number' &&
      Number.isFinite(lastNode.offset[0]) &&
      Number.isFinite(lastNode.offset[1]) &&
      Number.isFinite(lastNode.offset[2])
    ) {
      const parentActualIdx = lastNode.parent.node;
      const parentPos = sortedIndices.indexOf(parentActualIdx);
      const parentNode = allNodes[parentActualIdx];
      if (parentPos >= 0 && parentNode?.kind !== 'linear-pattern') {
        // Verify no other unconsumed solid sink exists in sortedIndices[:-1]
        const consumedInBase = new Set<number>();
        for (let k = 0; k < sortedIndices.length - 1; k++) {
          const n = allNodes[sortedIndices[k]];
          for (const u of getUpstreamNodeRefs(n)) consumedInBase.add(u);
        }
        let otherSolidSinks = 0;
        for (let k = 0; k < sortedIndices.length - 1; k++) {
          const idx = sortedIndices[k];
          if (idx === parentActualIdx) continue;
          if (allNodes[idx].kind !== 'sketch' && !consumedInBase.has(idx)) {
            otherSolidSinks++;
          }
        }
        if (otherSolidSinks === 0) {
          effectiveIndices = sortedIndices.slice(0, -1);
          terminalShift = {
            translateCanonIdx: effectiveIndices.length,
            parentCanonIdx: parentPos,
            offset: [lastNode.offset[0], lastNode.offset[1], lastNode.offset[2]],
          };
        }
      }
    }
  }

  const oldToNew = new Map<number, number>();
  const actualToCanonId = new Map<string, string>();
  const canonToActualId = new Map<string, string>();

  for (let j = 0; j < effectiveIndices.length; j++) {
    const oldIdx = effectiveIndices[j];
    oldToNew.set(oldIdx, j);
    const actualId = allNodes[oldIdx]?.id ?? `n${oldIdx}`;
    const canonId = `n${j}`;
    actualToCanonId.set(actualId, canonId);
    canonToActualId.set(canonId, actualId);
  }
  if (terminalShift) {
    const trActualIdx = sortedIndices[sortedIndices.length - 1];
    const trActualId = allNodes[trActualIdx]?.id ?? `n${trActualIdx}`;
    const trCanonId = `n${terminalShift.translateCanonIdx}`;
    actualToCanonId.set(trActualId, trCanonId);
    canonToActualId.set(trCanonId, trActualId);
  }

  const canonNodes: ModelNode[] = [];
  for (let j = 0; j < effectiveIndices.length; j++) {
    const oldIdx = effectiveIndices[j];
    const origNode = allNodes[oldIdx];
    const knownParentFaces =
      origNode.kind === 'fillet' || origNode.kind === 'chamfer'
        ? lookupKnownActualFacesForParent(allNodes, origNode.parent.node, paramEnv)
        : undefined;
    const remapped = renameNodePersistentRefs(
      remapNodeRefs(origNode, oldToNew),
      actualToCanonId,
      knownParentFaces,
    );
    canonNodes.push({ ...(remapped as Record<string, unknown>), id: `n${j}` } as ModelNode);
  }

  const refParams = new Set<string>();
  collectReferencedParams(canonNodes, refParams);
  const canonParams: Record<string, number> = {};
  const paramParts: string[] = [];
  if (refParams.size > 0) {
    for (const k of [...refParams].sort()) {
      if (Object.prototype.hasOwnProperty.call(paramEnv, k)) {
        canonParams[k] = paramEnv[k];
        paramParts.push(`${k}=${paramEnv[k]}`);
      }
    }
  }

  const canonBearings = collectBearingsForNodes(canonNodes, docBearings?.rows);
  const canonDrives = collectDrivesForNodes(canonNodes, docDrives?.rows);
  const canonOrings = collectOringsForNodes(canonNodes, docOrings?.rows);
  const cacheKey = (paramParts.length > 0 ? `${JSON.stringify(canonNodes)}|${paramParts.join('&')}` : JSON.stringify(canonNodes))
    + (canonBearings ? `|brg=${JSON.stringify(canonBearings.rows)}` : '') + (canonDrives ? `|drv=${JSON.stringify(canonDrives.rows)}` : '') + (canonOrings ? `|org=${JSON.stringify(canonOrings.rows)}` : '');
  return {
    sortedIndices, canonNodes, canonParams, cacheKey, actualToCanonId, canonToActualId,
    ...(canonBearings ? { canonBearings } : {}), ...(canonDrives ? { canonDrives } : {}), ...(canonOrings ? { canonOrings } : {}), ...(terminalShift ? { terminalShift } : {}),
  };
}

function instantiateComponentBodies(cached: CachedCanonicalComponent, spec: CanonicalSubgraphSpec, docNodes: readonly ModelNode[]): SliceBody[] {
  const effectiveIndices = spec.terminalShift ? spec.sortedIndices.slice(0, -1) : spec.sortedIndices;
  return cached.bodies.map((cb) => {
    const canonNodeIdx = cb.ref?.node;
    const side: Side = cb.ref?.side ?? 'solid';
    if (spec.terminalShift && canonNodeIdx === spec.terminalShift.parentCanonIdx) {
      const trActualIdx = spec.sortedIndices[spec.sortedIndices.length - 1];
      return remapSliceBody(cb, spec.canonToActualId, { node: trActualIdx, side }, docNodes, spec.terminalShift.offset, cached.canonicalFaceNames);
    }
    const actualIdx = canonNodeIdx !== undefined ? effectiveIndices[canonNodeIdx] : undefined;
    return remapSliceBody(cb, spec.canonToActualId, actualIdx !== undefined ? { node: actualIdx, side } : undefined, docNodes, undefined, cached.canonicalFaceNames);
  });
}

function normalizeEvaluatedBodiesToCanonical(
  bodies: readonly SliceBody[],
  spec: CanonicalSubgraphSpec,
  actualNodeToCanonIdx: ReadonlyMap<number, number>,
  actualFaceNames: ReadonlySet<string>,
): CachedCanonicalComponent {
  const canonicalFaceNames = new Set<string>();
  for (const fn of actualFaceNames) canonicalFaceNames.add(renameFaceAtom(fn, spec.actualToCanonId));
  const canonBodies = bodies.map((b) => {
    const actualIdx = b.ref?.node;
    const side: Side = b.ref?.side ?? 'solid';
    if (spec.terminalShift && actualIdx === spec.sortedIndices[spec.sortedIndices.length - 1]) {
      const negOffset: [number, number, number] = [-spec.terminalShift.offset[0], -spec.terminalShift.offset[1], -spec.terminalShift.offset[2]];
      return remapSliceBody(b, spec.actualToCanonId, { node: spec.terminalShift.parentCanonIdx, side }, spec.canonNodes, negOffset, actualFaceNames);
    }
    const canonIdx = actualIdx !== undefined ? actualNodeToCanonIdx.get(actualIdx) : undefined;
    return remapSliceBody(b, spec.actualToCanonId, canonIdx !== undefined ? { node: canonIdx, side } : undefined, spec.canonNodes, undefined, actualFaceNames);
  });
  return { bodies: canonBodies, canonicalFaceNames };
}

/**
 * Evaluates a BaroCAD-compiled `StudioDoc` by partitioning its independent node DAG components
 * and reusing structurally identical components from `COMPONENT_EVAL_LRU` (#5553).
 */
export function evaluateBarocadDocCached(doc: StudioDoc): EvalResult {
  const t0 = nowMs();
  const n = doc.nodes.length;
  if (n === 0) return evaluateDoc(doc, 1);

  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (c !== r) {
      const nxt = parent[c];
      parent[c] = r;
      c = nxt;
    }
    return r;
  };
  for (let i = 0; i < n; i++) {
    for (const u of getUpstreamNodeRefs(doc.nodes[i])) {
      if (u >= 0 && u < n) {
        const ri = find(i);
        const ru = find(u);
        if (ri !== ru) parent[Math.max(ri, ru)] = Math.min(ri, ru);
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let arr = groups.get(r);
    if (!arr) {
      arr = [];
      groups.set(r, arr);
    }
    arr.push(i);
  }

  const specs: CanonicalSubgraphSpec[] = [];
  for (const indices of groups.values()) {
    if (!indices.some((idx) => doc.nodes[idx].kind !== 'sketch')) continue;
    specs.push(buildCanonicalSubgraph(doc.nodes, indices, doc.parameters ?? {}, true, doc.bearings, doc.drives, doc.orings));
  }
  if (specs.length === 0) return evaluateDoc(doc, 1);

  const hits = new Array<CachedCanonicalComponent | undefined>(specs.length);
  let hitCount = 0;
  const uniqueMissByKey = new Map<string, number>();
  for (let c = 0; c < specs.length; c++) {
    const cached = lruGet(COMPONENT_EVAL_LRU, specs[c].cacheKey);
    if (cached) {
      hits[c] = cached;
      hitCount++;
    } else if (!uniqueMissByKey.has(specs[c].cacheKey)) {
      uniqueMissByKey.set(specs[c].cacheKey, c);
    }
  }

  // Fast-path 1: 100% cache hit -> zero kernel evaluations
  if (hitCount === specs.length) {
    const allBodies: SliceBody[] = [];
    for (let c = 0; c < specs.length; c++) {
      allBodies.push(...instantiateComponentBodies(hits[c]!, specs[c], doc.nodes));
    }
    allBodies.sort((a, b) => (a.ref?.node ?? 0) - (b.ref?.node ?? 0));
    return {
      ok: true,
      revision: 1,
      bodies: allBodies,
      wallTime: (nowMs() - t0) / 1000,
    };
  }

  // Fast-path 2: 0% cache hit AND no duplicate components -> run 1 direct evaluateDoc(doc, 1) and seed LRU
  if (hitCount === 0 && uniqueMissByKey.size === specs.length) {
    const fullRes = evaluateDoc(doc, 1);
    if (!fullRes.ok) return fullRes;
    const brepFacesByBodyKey = collectBrepFaceNamesByBodyKey(doc);
    const compOfNode = new Int32Array(n).fill(-1);
    const actualToCanonPerComp: Map<number, number>[] = specs.map((sp, cIdx) => {
      const m = new Map<number, number>();
      const eff = sp.terminalShift ? sp.sortedIndices.slice(0, -1) : sp.sortedIndices;
      for (let j = 0; j < eff.length; j++) {
        compOfNode[eff[j]] = cIdx;
        m.set(eff[j], j);
      }
      if (sp.terminalShift) {
        compOfNode[sp.sortedIndices[sp.sortedIndices.length - 1]] = cIdx;
      }
      return m;
    });
    const bodiesPerComp: SliceBody[][] = Array.from({ length: specs.length }, () => []);
    for (const b of fullRes.bodies) {
      const cIdx = b.ref !== undefined && b.ref.node >= 0 && b.ref.node < n ? compOfNode[b.ref.node] : -1;
      if (cIdx >= 0) bodiesPerComp[cIdx].push(b);
    }
    for (let c = 0; c < specs.length; c++) {
      if (bodiesPerComp[c].length > 0) {
        const compActualFaces = new Set<string>();
        for (const b of bodiesPerComp[c]) {
          const bf = brepFacesByBodyKey.get(b.key);
          if (bf) {
            for (const fn of bf) compActualFaces.add(fn);
          }
        }
        lruSet(
          COMPONENT_EVAL_LRU,
          specs[c].cacheKey,
          normalizeEvaluatedBodiesToCanonical(
            bodiesPerComp[c],
            specs[c],
            actualToCanonPerComp[c],
            compActualFaces,
          ),
        );
      }
    }
    return fullRes;
  }

  // Fast-path 3: Partial cache hit OR duplicate components -> evaluate each unique missing canonical subgraph once in its canonical namespace
  for (const repCompIdx of uniqueMissByKey.values()) {
    const sp = specs[repCompIdx];
    const canonSubDoc = prefixDoc(
      { ...emptyDoc(), parameters: sp.canonParams, nodes: sp.canonNodes, ...(sp.canonBearings ? { bearings: sp.canonBearings } : {}), ...(sp.canonDrives ? { drives: sp.canonDrives } : {}), ...(sp.canonOrings ? { orings: sp.canonOrings } : {}) },
      sp.canonNodes.length,
    );
    const missRes = evaluateDoc(canonSubDoc, 1);
    if (!missRes.ok) return missRes;
    const canonicalFaceNames = collectAllBrepFaceNames(canonSubDoc);
    lruSet(COMPONENT_EVAL_LRU, sp.cacheKey, {
      bodies: missRes.bodies,
      canonicalFaceNames,
    });
  }

  const allBodies: SliceBody[] = [];
  for (let c = 0; c < specs.length; c++) {
    const cached = hits[c] ?? COMPONENT_EVAL_LRU.get(specs[c].cacheKey);
    if (cached) {
      allBodies.push(...instantiateComponentBodies(cached, specs[c], doc.nodes));
    }
  }
  allBodies.sort((a, b) => (a.ref?.node ?? 0) - (b.ref?.node ?? 0));
  return {
    ok: true,
    revision: 1,
    bodies: allBodies,
    wallTime: (nowMs() - t0) / 1000,
  };
}

export function createSliceEvaluatorContext(
  nodes: ModelNode[],
  paramEnv: Record<string, number>,
  warnings: string[],
  materialsMap: Map<string, BarocadMaterialDef>,
  bearingRowsMap?: ReadonlyMap<string, NonNullable<StudioDoc['bearings']>['rows'][number]>,
  driveRowsMap?: ReadonlyMap<string, NonNullable<StudioDoc['drives']>['rows'][number]>,
  oringRowsMap?: ReadonlyMap<string, NonNullable<StudioDoc['orings']>['rows'][number]>,
): SliceEvaluatorContext {
  const pushNode = (node: ModelNode): number => {
    nodes.push(node);
    return nodes.length - 1;
  };

  const sliceCache = new Map<number, SliceResult>();

  const collectUpstreamSorted = (rootIndices: readonly number[], extraNode?: ModelNode): number[] => {
    const visited = new Set<number>();
    const stack: number[] = [...rootIndices];
    if (extraNode) {
      for (const ref of getUpstreamNodeRefs(extraNode)) stack.push(ref);
    }
    while (stack.length > 0) {
      const idx = stack.pop()!;
      if (idx < 0 || idx >= nodes.length || visited.has(idx)) continue;
      visited.add(idx);
      for (const ref of getUpstreamNodeRefs(nodes[idx])) {
        if (!visited.has(ref)) stack.push(ref);
      }
    }
    return [...visited].sort((a, b) => a - b);
  };

  const buildNodeSliceDoc = (
    rootIndices: readonly number[],
    extraNode?: ModelNode,
  ): { subDoc: StudioDoc; targetIdx: number; targetKey: string } => {
    const sorted = collectUpstreamSorted(rootIndices, extraNode);
    const oldToNew = new Map<number, number>();
    const subNodes: ModelNode[] = [];
    for (const oldIdx of sorted) {
      oldToNew.set(oldIdx, subNodes.length);
      const remapped = remapNodeRefs(nodes[oldIdx], oldToNew);
      const id = nodes[oldIdx]?.id ?? `n${oldIdx}`;
      subNodes.push({ ...(remapped as Record<string, unknown>), id } as ModelNode);
    }
    let targetIdx: number;
    if (extraNode) {
      const remappedExtra = remapNodeRefs(extraNode, oldToNew);
      const id = extraNode.id ?? `n${nodes.length}`;
      subNodes.push({ ...(remappedExtra as Record<string, unknown>), id } as ModelNode);
      targetIdx = subNodes.length - 1;
    } else {
      targetIdx = oldToNew.get(rootIndices[0])!;
    }
    const subBearings = collectBearingsForNodes(subNodes, bearingRowsMap), subDrives = collectDrivesForNodes(subNodes, driveRowsMap), subOrings = collectOringsForNodes(subNodes, oringRowsMap);
    const subDoc = prefixDoc({ ...emptyDoc(), parameters: { ...paramEnv }, nodes: subNodes, ...(subBearings ? { bearings: subBearings } : {}), ...(subDrives ? { drives: subDrives } : {}), ...(subOrings ? { orings: subOrings } : {}) }, subNodes.length);
    const targetKey = bodyKey({ node: targetIdx, side: 'solid' }, subDoc.nodes);
    return { subDoc, targetIdx, targetKey };
  };

  const evaluateCanonicalSlice = (
    sorted: readonly number[],
    targetOldIdx: number,
    tempNodes: readonly ModelNode[],
  ): SliceResult => {
    const sliceNodes = sorted.map((idx) => tempNodes[idx]);
    const spec = buildCanonicalSubgraph(tempNodes, sorted, paramEnv, true, collectBearingsForNodes(sliceNodes, bearingRowsMap), collectDrivesForNodes(sliceNodes, driveRowsMap), collectOringsForNodes(sliceNodes, oringRowsMap));
    const cachedProbe = lruGet(SLICE_PROBE_LRU, spec.cacheKey);
    if (cachedProbe) {
      if (!cachedProbe.ok) return cachedProbe;
      const compCached = lruGet(COMPONENT_EVAL_LRU, spec.cacheKey);
      if (compCached) {
        const bodies = instantiateComponentBodies(compCached, spec, tempNodes);
        const expectedKey = bodyKey({ node: targetOldIdx, side: 'solid' }, tempNodes);
        const hitBody = bodies.find((b) => b.key === expectedKey) ?? bodies[0];
        if (hitBody) return { ok: true, body: hitBody };
      }
    }

    const canonSubDoc = prefixDoc(
      { ...emptyDoc(), parameters: spec.canonParams, nodes: spec.canonNodes, ...(spec.canonBearings ? { bearings: spec.canonBearings } : {}), ...(spec.canonDrives ? { drives: spec.canonDrives } : {}), ...(spec.canonOrings ? { orings: spec.canonOrings } : {}) },
      spec.canonNodes.length,
    );
    const probeEval = evaluateDoc(canonSubDoc, 1);
    if (!probeEval.ok) {
      const fail: SliceResult = { ok: false, errorMessage: formatKernelEvalError(probeEval.error) };
      lruSet(SLICE_PROBE_LRU, spec.cacheKey, fail);
      return fail;
    }
    if (probeEval.bodies.length === 0) {
      const emptyFail: SliceResult = { ok: false, errorMessage: 'Operation produced 0 solid bodies' };
      lruSet(SLICE_PROBE_LRU, spec.cacheKey, emptyFail);
      return emptyFail;
    }

    const canonicalFaceNames = collectAllBrepFaceNames(canonSubDoc);
    const canonComp: CachedCanonicalComponent = { bodies: probeEval.bodies, canonicalFaceNames };
    lruSet(COMPONENT_EVAL_LRU, spec.cacheKey, canonComp);
    lruSet(SLICE_PROBE_LRU, spec.cacheKey, { ok: true });

    const bodies = instantiateComponentBodies(canonComp, spec, tempNodes);
    const expectedKey = bodyKey({ node: targetOldIdx, side: 'solid' }, tempNodes);
    const targetBody = bodies.find((b) => b.key === expectedKey) ?? bodies[0];
    return targetBody
      ? { ok: true, body: targetBody }
      : { ok: false, errorMessage: 'Target body produced 0 solid bodies' };
  };

  const evaluateTargetSlice = (targetNodeIdx: number): SliceResult => {
    const cached = sliceCache.get(targetNodeIdx);
    if (cached) return cached;
    const sorted = collectUpstreamSorted([targetNodeIdx]);
    const result = evaluateCanonicalSlice(sorted, targetNodeIdx, nodes);
    sliceCache.set(targetNodeIdx, result);
    return result;
  };

  const tryExtraNodeSlice = (extraNode: ModelNode): SliceResult => {
    const extraIdx = nodes.length;
    const sorted = [...collectUpstreamSorted([], extraNode), extraIdx];
    const tempNodes = [...nodes, extraNode];
    return evaluateCanonicalSlice(sorted, extraIdx, tempNodes);
  };

  const isWatertightSliceBody = (body: SliceBody): boolean =>
    Boolean(
      body.mesh &&
        body.mesh.positions.length > 0 &&
        (body.volume === null || (Number.isFinite(body.volume) && body.volume > 0)) &&
        body.mesh.edges.every((e) => !e.boundary),
    );

  const pushRobustDifferenceNode = (
    parentNodeIdx: number,
    toolNodeIdx: number,
    toolId: string,
  ): number => {
    const baseDiffNode: ModelNode = {
      kind: 'difference',
      parent: { node: parentNodeIdx, side: 'solid' },
      tool: { node: toolNodeIdx, side: 'solid' },
    };
    const baseProbe = tryExtraNodeSlice(baseDiffNode);
    if (baseProbe.ok && isWatertightSliceBody(baseProbe.body)) {
      const diffIdx = pushNode(baseDiffNode);
      sliceCache.set(diffIdx, { ok: true, body: baseProbe.body });
      return diffIdx;
    }
    if (!baseProbe.ok && GRAZING_SUBTRACT_ERROR_RE.test(baseProbe.errorMessage)) {
      const parentSlice = evaluateTargetSlice(parentNodeIdx);
      if (parentSlice.ok) {
        for (const delta of GRAZING_MICRO_SHIFTS_MM) {
          const shiftedToolIdx = pushNode({
            kind: 'translate',
            parent: { node: toolNodeIdx, side: 'solid' },
            offset: [delta[0], delta[1], delta[2]],
          });
          const shiftedDiffNode: ModelNode = {
            kind: 'difference',
            parent: { node: parentNodeIdx, side: 'solid' },
            tool: { node: shiftedToolIdx, side: 'solid' },
          };
          const shiftedProbe = tryExtraNodeSlice(shiftedDiffNode);
          if (shiftedProbe.ok && isWatertightSliceBody(shiftedProbe.body)) {
            const diffIdx = pushNode(shiftedDiffNode);
            sliceCache.set(diffIdx, { ok: true, body: shiftedProbe.body });
            warnings.push(
              `Auto-shifted grazing subtract tool "${toolId}" by 0.025 mm to resolve tangent boundary contact`,
            );
            return diffIdx;
          }
          nodes.pop();
        }
      }
    }
    return pushNode(baseDiffNode);
  };

  const applyTransforms = (startIdx: number, rot: [number, number, number], at: [number, number, number]): number => {
    let cur = startIdx;
    const axes: readonly ['x' | 'y' | 'z', number][] = [['x', rot[0]], ['y', rot[1]], ['z', rot[2]]];
    for (const [axis, angle] of axes) {
      if (Math.abs(angle) > 1e-6) {
        cur = pushNode({ kind: 'rotate', parent: { node: cur, side: 'solid' }, axis, angle, pivot: [0, 0, 0] });
      }
    }
    if (Math.abs(at[0]) > 1e-6 || Math.abs(at[1]) > 1e-6 || Math.abs(at[2]) > 1e-6) {
      cur = pushNode({ kind: 'translate', parent: { node: cur, side: 'solid' }, offset: at });
    }
    return cur;
  };

  const resolveAppearance = (
    kv: Record<string, string>,
    scope: { defaultColor?: string; defaultMaterial?: BarocadMaterialDef },
  ): { color?: string; material?: BarocadMaterialDef } => {
    const matName = parseIdent(kv.material);
    const mat = matName ? materialsMap.get(matName) : undefined;
    if (matName && !mat) {
      throw new Error(`Unknown material "${matName}"`);
    }
    const explicitColor = parseColor(kv.color);
    const resolvedMat = mat ?? scope.defaultMaterial;
    const color = explicitColor ?? resolvedMat?.base ?? scope.defaultColor;
    return { color, material: resolvedMat };
  };

  return {
    nodes,
    paramEnv,
    warnings,
    materialsMap,
    pushNode,
    buildNodeSliceDoc,
    evaluateTargetSlice,
    tryExtraNodeSlice,
    pushRobustDifferenceNode,
    applyTransforms,
    resolveAppearance,
  };
}
