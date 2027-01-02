import { bodyKey, type BodyRef, type ModelNode } from '@barocss/cad-model/doc';
import {
  massOfRef,
  transformBrep,
  type BoundedDisplayMesh,
  type Brep,
  type CylinderDisplayTier,
  type DisplayBuffers,
  type DisplayEdge,
  type DisplayFace,
  type DisplayMesh,
  type LoftDisplayMesh,
} from '@barocss/cad-model/engine';
import type { SliceBody } from './types.js';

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

export function renameFaceAtom(atom: string, idMap: ReadonlyMap<string, string>): string {
  return atom
    .split('+')
    .map((piece) => {
      const dot = piece.indexOf('.');
      const leading = dot > 0 ? remapFeatureToken(piece.slice(0, dot), idMap) + piece.slice(dot) : piece;
      return leading
        .replace(/\.((?:n\d+)(?:_p\d+)?)(?=\.)/g, (_, tok: string) => `.${remapFeatureToken(tok, idMap)}`)
        .replace(/@([A-Za-z][A-Za-z0-9]*)_/g, (_, scope: string) => `@${remapFeatureToken(scope, idMap)}_`);
    })
    .join('+');
}

export function renamePersistentName(
  name: string,
  idMap: ReadonlyMap<string, string>,
  knownSourceFaces?: ReadonlySet<string>,
): string {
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
    if (
      singleHash &&
      knownSourceFaces &&
      knownSourceFaces.size > 0 &&
      !knownSourceFaces.has(lastSeg) &&
      knownSourceFaces.has(singleHash[1])
    ) {
      lastSeg = singleHash[1];
      edgeSuffix = singleHash[2];
    }
  }
  const remappedCoFaces = segments.map((seg, i) => renameFaceAtom(i === lastIdx ? lastSeg : seg, idMap));
  remappedCoFaces.sort();
  return `${remappedCoFaces.join('|')}${edgeSuffix}`;
}

function renameSigsMap<T>(
  sigs: Readonly<Record<string, T>> | undefined,
  idMap: ReadonlyMap<string, string>,
  knownSourceFaces?: ReadonlySet<string>,
): Record<string, T> | undefined {
  if (!sigs) return undefined;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(sigs)) {
    out[renamePersistentName(k, idMap, knownSourceFaces)] = v;
  }
  return out;
}

export function renameNodePersistentRefs(
  node: ModelNode,
  idMap: ReadonlyMap<string, string>,
  knownSourceFaces?: ReadonlySet<string>,
): ModelNode {
  if (node.kind === 'fillet' || node.kind === 'chamfer') {
    return { ...node, edges: node.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) };
  }
  if (node.kind === 'draft' || node.kind === 'split-line') {
    return { ...node, faces: node.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) };
  }
  if (node.kind === 'defeature' && node.keepFaces?.length) {
    return { ...node, keepFaces: node.keepFaces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) };
  }
  if (node.kind === 'offset-face') {
    const sigs = renameSigsMap((node as { sigs?: Record<string, unknown> }).sigs, idMap, knownSourceFaces);
    return {
      ...node,
      faces: [renamePersistentName(node.faces[0], idMap, knownSourceFaces)] as [string],
      ...(sigs ? { sigs } : {}),
    } as ModelNode;
  }
  if (node.kind === 'delete-face') {
    const sigs = renameSigsMap((node as { sigs?: Record<string, unknown> }).sigs, idMap, knownSourceFaces);
    return {
      ...node,
      faces: node.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) as [string, ...string[]],
      ...(sigs ? { sigs } : {}),
    } as ModelNode;
  }
  if (node.kind === 'shell' && node.open) {
    return { ...node, open: node.open.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) };
  }
  if (node.kind === 'shell-walls') {
    const walls = renameSigsMap(node.walls, idMap, knownSourceFaces) ?? {};
    const sigs = renameSigsMap(node.sigs, idMap, knownSourceFaces) ?? {};
    if ('version' in node && node.version === 2) {
      return {
        ...node,
        open: node.open.map((f) => renamePersistentName(f, idMap, knownSourceFaces)),
        walls,
        sigs,
      };
    }
    return {
      ...node,
      opening: node.opening === null ? null : renamePersistentName(node.opening, idMap, knownSourceFaces),
      ...(node.secondOpening !== undefined ? { secondOpening: renamePersistentName(node.secondOpening, idMap, knownSourceFaces) } : {}),
      ...(node.thirdOpening !== undefined ? { thirdOpening: renamePersistentName(node.thirdOpening, idMap, knownSourceFaces) } : {}),
      ...(node.fourthOpening !== undefined ? { fourthOpening: renamePersistentName(node.fourthOpening, idMap, knownSourceFaces) } : {}),
      walls,
      sigs,
    };
  }
  if (
    node.kind === 'mounting-boss' ||
    node.kind === 'lip-groove' ||
    node.kind === 'snap-fit' ||
    node.kind === 'vent' ||
    node.kind === 'sheet-louver' ||
    node.kind === 'sheet-convert' ||
    node.kind === 'keyway' ||
    node.kind === 'oring-gland' ||
    node.kind === 'frame-base-plate' ||
    node.kind === 'frame-clamp' ||
    node.kind === 'frame-lug' ||
    node.kind === 'frame-splice' ||
    node.kind === 'cable-grommet' ||
    node.kind === 'connector-opening' ||
    node.kind === 'panel-cutout' ||
    node.kind === 'keyhole-slot' ||
    node.kind === 'captive-nut-slot' ||
    node.kind === 'living-hinge' ||
    node.kind === 'crush-rib' ||
    node.kind === 'sheet-dimple' ||
    node.kind === 'sheet-bead' ||
    node.kind === 'sheet-gusset' ||
    node.kind === 'sheet-extruded-hole' ||
    node.kind === 'sheet-knockout' ||
    node.kind === 'sheet-lance-tab' ||
    node.kind === 'sheet-bridge-lance' ||
    node.kind === 'sheet-perforate' ||
    node.kind === 'split-face' ||
    node.kind === 'face-knurl' ||
    node.kind === 'face-thread'
  ) {
    return { ...node, face: renamePersistentName(node.face, idMap, knownSourceFaces) };
  }
  if (node.kind === 'dogbone') {
    return {
      ...node,
      ...(node.edges ? { edges: node.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) } : {}),
      ...(node.faces ? { faces: node.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) } : {}),
    };
  }
  if (node.kind === 'tab-and-slot') {
    return {
      ...node,
      edges: [renamePersistentName(node.edges[0], idMap, knownSourceFaces)] as [string],
      faces: [renamePersistentName(node.faces[0], idMap, knownSourceFaces)] as [string],
    };
  }
  if (node.kind === 'project-curve' || node.kind === 'surface-emboss') {
    const sigs = renameSigsMap((node as { sigs?: Record<string, unknown> }).sigs, idMap, knownSourceFaces);
    return {
      ...node,
      faces: node.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)),
      ...(sigs ? { sigs } : {}),
    } as ModelNode;
  }
  if (node.kind === 'offset-plane' && node.source.kind === 'face') {
    return { ...node, source: { ...node.source, faces: node.source.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) } };
  }
  if (node.kind === 'tangent-plane') {
    return {
      ...node,
      source: { ...node.source, faces: node.source.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) },
      ...(node.parallelPlane?.kind === 'face'
        ? { parallelPlane: { ...node.parallelPlane, faces: node.parallelPlane.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) } }
        : {}),
    };
  }
  if (node.kind === 'plane-along-path' && node.source.kind === 'edge') {
    return { ...node, source: { ...node.source, edge: renamePersistentName(node.source.edge, idMap, knownSourceFaces) } };
  }
  if (node.kind === 'plane-at-angle') {
    return {
      ...node,
      ...(node.axis.kind === 'edge' ? { axis: { ...node.axis, edge: renamePersistentName(node.axis.edge, idMap, knownSourceFaces) } } : {}),
      ...(node.referencePlane?.kind === 'face'
        ? { referencePlane: { ...node.referencePlane, faces: node.referencePlane.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) } }
        : {}),
    };
  }
  if (node.kind === 'three-point-plane') {
    return {
      ...node,
      points: node.points.map((pt) => {
        if (pt.kind === 'vertex') return { ...pt, vertex: renamePersistentName(pt.vertex, idMap, knownSourceFaces) };
        if (pt.kind === 'edge-end') return { ...pt, edge: renamePersistentName(pt.edge, idMap, knownSourceFaces) };
        return pt;
      }) as typeof node.points,
    };
  }
  if (node.kind === 'curve-body-pattern' && typeof node.path === 'object' && node.path !== null && 'body' in node.path) {
    return {
      ...node,
      path: {
        ...node.path,
        edges: node.path.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)),
        ...(node.path.face ? { face: renamePersistentName(node.path.face, idMap, knownSourceFaces) } : {}),
      },
    };
  }
  if (node.kind === 'sheet-flange' || node.kind === 'sheet-hem' || node.kind === 'sheet-corner-relief' || node.kind === 'sheet-jog') {
    return { ...node, edges: [renamePersistentName(node.edges[0], idMap, knownSourceFaces)] };
  }
  if (node.kind === 'offset-surface') {
    const sigs = renameSigsMap((node as { sigs?: Record<string, unknown> }).sigs, idMap, knownSourceFaces);
    return {
      ...node,
      faces: node.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)),
      ...(sigs ? { sigs } : {}),
    } as ModelNode;
  }
  if (node.kind === 'blend-surface') {
    const sigs = renameSigsMap((node as { sigs?: Record<string, unknown> }).sigs, idMap, knownSourceFaces);
    return {
      ...node,
      a: { ...node.a, edges: node.a.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) },
      b: { ...node.b, edges: node.b.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) },
      ...(sigs ? { sigs } : {}),
    } as ModelNode;
  }
  if (node.kind === 'network-surface' && (node.uSides?.length || node.vSides?.length)) {
    return {
      ...node,
      ...(node.uSides ? { uSides: node.uSides.map((s) => ({ ...s, edges: s.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) })) } : {}),
      ...(node.vSides ? { vSides: node.vSides.map((s) => ({ ...s, edges: s.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) })) } : {}),
    } as ModelNode;
  }
  if (node.kind === 'ruled-surface') {
    return {
      ...node,
      ...(node.edges ? { edges: node.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) } : {}),
      ...(node.referenceFace ? { referenceFace: renamePersistentName(node.referenceFace, idMap, knownSourceFaces) } : {}),
    } as ModelNode;
  }
  if (node.kind === 'extend-surface' && node.edges) {
    return { ...node, edges: node.edges.map((e) => renamePersistentName(e, idMap, knownSourceFaces)) };
  }
  if ((node.kind === 'untrim-surface' || node.kind === 'unstitch-surface') && node.faces) {
    return { ...node, faces: node.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)) };
  }
  if (node.kind === 'face-dome') {
    return { ...node, face: renamePersistentName(node.face, idMap, knownSourceFaces) };
  }
  if (
    node.kind === 'replace-face' ||
    node.kind === 'cylindrical-wrap' ||
    node.kind === 'face-fillet' ||
    node.kind === 'full-round' ||
    node.kind === 'transform-face'
  ) {
    const sigs = renameSigsMap((node as { sigs?: Record<string, unknown> }).sigs, idMap, knownSourceFaces);
    return {
      ...node,
      faces: node.faces.map((f) => renamePersistentName(f, idMap, knownSourceFaces)),
      ...(sigs ? { sigs } : {}),
    } as ModelNode;
  }
  return node;
}

export function collectSurfaceNodeRefs(obj: Record<string, unknown>, out: number[]): void {
  const tool = obj.tool;
  if (tool && typeof tool === 'object' && (tool as { kind?: unknown }).kind === 'body') {
    const tgt = (tool as { target?: unknown }).target;
    if (tgt && typeof tgt === 'object' && typeof (tgt as { node?: unknown }).node === 'number') {
      out.push((tgt as { node: number }).node);
    }
  }
  for (const sideField of ['a', 'b'] as const) {
    const side = obj[sideField];
    const parent = side && typeof side === 'object' ? (side as { parent?: unknown }).parent : undefined;
    if (parent && typeof parent === 'object' && typeof (parent as { node?: unknown }).node === 'number') {
      out.push((parent as { node: number }).node);
    }
  }
  if (Array.isArray(obj.targets)) {
    for (const tgt of obj.targets) {
      if (tgt && typeof tgt === 'object' && typeof (tgt as { node?: unknown }).node === 'number') {
        out.push((tgt as { node: number }).node);
      }
    }
  }
  for (const refField of ['sheet', 'target'] as const) {
    const val = obj[refField];
    if (val && typeof val === 'object' && typeof (val as { node?: unknown }).node === 'number') {
      out.push((val as { node: number }).node);
    }
  }
  if (Array.isArray(obj.tools)) {
    for (const item of obj.tools) {
      const tgt = item && typeof item === 'object' && (item as { kind?: unknown }).kind === 'body'
        ? (item as { target?: unknown }).target
        : undefined;
      if (tgt && typeof tgt === 'object' && typeof (tgt as { node?: unknown }).node === 'number') {
        out.push((tgt as { node: number }).node);
      }
    }
  }
  for (const listField of ['uSides', 'vSides', 'sides'] as const) {
    const list = obj[listField];
    if (Array.isArray(list)) {
      for (const item of list) {
        const parent = item && typeof item === 'object' ? (item as { parent?: unknown }).parent : undefined;
        if (parent && typeof parent === 'object' && typeof (parent as { node?: unknown }).node === 'number') {
          out.push((parent as { node: number }).node);
        }
      }
    }
  }
  if (typeof obj.planeRef === 'number') out.push(obj.planeRef);
  if (Array.isArray(obj.sketches)) {
    for (const sk of obj.sketches) if (typeof sk === 'number') out.push(sk);
  }
  for (const subField of ['source', 'path', 'axis', 'referencePlane', 'parallelPlane', 'referencePoint'] as const) {
    const sub = obj[subField];
    if (!sub || typeof sub !== 'object' || Array.isArray(sub)) continue;
    const rec = sub as Record<string, unknown>;
    if (typeof rec.node === 'number') out.push(rec.node);
    for (const refKey of ['parent', 'body'] as const) {
      const refObj = rec[refKey];
      if (refObj && typeof refObj === 'object' && typeof (refObj as { node?: unknown }).node === 'number') {
        out.push((refObj as { node: number }).node);
      }
    }
    for (const idxKey of ['sketch', 'skeleton', 'planeRef'] as const) {
      if (typeof rec[idxKey] === 'number') out.push(rec[idxKey] as number);
    }
  }
  if (Array.isArray(obj.points)) {
    for (const pt of obj.points) {
      if (!pt || typeof pt !== 'object') continue;
      const rec = pt as Record<string, unknown>;
      const pRef = rec.parent;
      if (pRef && typeof pRef === 'object' && typeof (pRef as { node?: unknown }).node === 'number') {
        out.push((pRef as { node: number }).node);
      }
      if (typeof rec.sketch === 'number') out.push(rec.sketch);
      if (typeof rec.skeleton === 'number') out.push(rec.skeleton);
    }
  }
}

export function remapSurfaceNodeRefs(clone: Record<string, unknown>, mapIdx: (idx: number) => number): void {
  const tool = clone.tool;
  if (tool && typeof tool === 'object' && (tool as { kind?: unknown }).kind === 'body') {
    const tgt = (tool as { target?: unknown }).target;
    if (tgt && typeof tgt === 'object' && typeof (tgt as { node?: unknown }).node === 'number') {
      clone.tool = {
        ...(tool as Record<string, unknown>),
        target: { ...(tgt as Record<string, unknown>), node: mapIdx((tgt as { node: number }).node) },
      };
    }
  }
  for (const sideField of ['a', 'b'] as const) {
    const side = clone[sideField];
    const parent = side && typeof side === 'object' ? (side as { parent?: unknown }).parent : undefined;
    if (parent && typeof parent === 'object' && typeof (parent as { node?: unknown }).node === 'number') {
      clone[sideField] = {
        ...(side as Record<string, unknown>),
        parent: { ...(parent as Record<string, unknown>), node: mapIdx((parent as { node: number }).node) },
      };
    }
  }
  if (Array.isArray(clone.targets)) {
    clone.targets = clone.targets.map((tgt) =>
      tgt && typeof tgt === 'object' && typeof (tgt as { node?: unknown }).node === 'number'
        ? { ...(tgt as Record<string, unknown>), node: mapIdx((tgt as { node: number }).node) }
        : tgt,
    );
  }
  for (const refField of ['sheet', 'target'] as const) {
    const val = clone[refField];
    if (val && typeof val === 'object' && typeof (val as { node?: unknown }).node === 'number') {
      clone[refField] = { ...(val as Record<string, unknown>), node: mapIdx((val as { node: number }).node) };
    }
  }
  if (Array.isArray(clone.tools)) {
    clone.tools = clone.tools.map((item) => {
      if (item && typeof item === 'object' && (item as { kind?: unknown }).kind === 'body') {
        const tgt = (item as { target?: unknown }).target;
        if (tgt && typeof tgt === 'object' && typeof (tgt as { node?: unknown }).node === 'number') {
          return {
            ...(item as Record<string, unknown>),
            target: { ...(tgt as Record<string, unknown>), node: mapIdx((tgt as { node: number }).node) },
          };
        }
      }
      return item;
    });
  }
  for (const listField of ['uSides', 'vSides', 'sides'] as const) {
    const list = clone[listField];
    if (Array.isArray(list)) {
      clone[listField] = list.map((item) => {
        const parent = item && typeof item === 'object' ? (item as { parent?: unknown }).parent : undefined;
        return parent && typeof parent === 'object' && typeof (parent as { node?: unknown }).node === 'number'
          ? {
              ...(item as Record<string, unknown>),
              parent: { ...(parent as Record<string, unknown>), node: mapIdx((parent as { node: number }).node) },
            }
          : item;
      });
    }
  }
  if (typeof clone.planeRef === 'number') clone.planeRef = mapIdx(clone.planeRef);
  if (Array.isArray(clone.sketches)) {
    clone.sketches = clone.sketches.map((sk) => (typeof sk === 'number' ? mapIdx(sk) : sk));
  }
  for (const subField of ['source', 'path', 'axis', 'referencePlane', 'parallelPlane', 'referencePoint'] as const) {
    const sub = clone[subField];
    if (!sub || typeof sub !== 'object' || Array.isArray(sub)) continue;
    const rec = { ...(sub as Record<string, unknown>) };
    let changed = false;
    if (typeof rec.node === 'number') {
      rec.node = mapIdx(rec.node);
      changed = true;
    }
    for (const refKey of ['parent', 'body'] as const) {
      const refObj = rec[refKey];
      if (refObj && typeof refObj === 'object' && typeof (refObj as { node?: unknown }).node === 'number') {
        rec[refKey] = { ...(refObj as Record<string, unknown>), node: mapIdx((refObj as { node: number }).node) };
        changed = true;
      }
    }
    for (const idxKey of ['sketch', 'skeleton', 'planeRef'] as const) {
      if (typeof rec[idxKey] === 'number') {
        rec[idxKey] = mapIdx(rec[idxKey] as number);
        changed = true;
      }
    }
    if (changed) clone[subField] = rec;
  }
  if (Array.isArray(clone.points)) {
    clone.points = clone.points.map((pt) => {
      if (!pt || typeof pt !== 'object') return pt;
      const rec = { ...(pt as Record<string, unknown>) };
      let changed = false;
      const pRef = rec.parent;
      if (pRef && typeof pRef === 'object' && typeof (pRef as { node?: unknown }).node === 'number') {
        rec.parent = { ...(pRef as Record<string, unknown>), node: mapIdx((pRef as { node: number }).node) };
        changed = true;
      }
      if (typeof rec.sketch === 'number') { rec.sketch = mapIdx(rec.sketch); changed = true; }
      if (typeof rec.skeleton === 'number') { rec.skeleton = mapIdx(rec.skeleton); changed = true; }
      return changed ? rec : pt;
    });
  }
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
    ...(f.brepFaceIndices ? { brepFaceIndices: [...f.brepFaceIndices] } : {}),
    ...(f.brepFaceNames
      ? { brepFaceNames: f.brepFaceNames.map((nm) => (nm ? renamePersistentName(nm, idMap, knownFaces) : nm)) }
      : {}),
    ...(f.originFeatureId
      ? { originFeatureId: idMap.get(f.originFeatureId) ?? f.originFeatureId }
      : {}),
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

type DeferredMassCarrier = SliceBody & {
  massRef?: number;
  _deferredMassRef?: number;
  _deferredMassOffset?: readonly [number, number, number];
};

const LAZY_MASS_PROP_NAMES = ['volume', 'mass', 'centroid', 'inertia', 'volumeBasis', 'massMethod'] as const;

export function hydrateDeferredBodyMass(body: SliceBody): SliceBody {
  const carrier = body as DeferredMassCarrier;
  const ref = carrier._deferredMassRef ?? carrier.massRef;
  if (typeof ref !== 'number') return body;
  const shift = carrier._deferredMassOffset;
  const dx = shift ? shift[0] : 0;
  const dy = shift ? shift[1] : 0;
  const dz = shift ? shift[2] : 0;
  const resolved = massOfRef(ref);
  const hydrated = resolved ?? { volume: null, mass: null };
  const shiftedCentroid = hydrated.centroid ? shift3(hydrated.centroid, dx, dy, dz) : undefined;
  const clonedInertia = hydrated.inertia ? hydrated.inertia.map((row) => [...row]) : undefined;

  for (const prop of LAZY_MASS_PROP_NAMES) {
    delete (carrier as unknown as Record<string, unknown>)[prop];
  }
  delete carrier.massRef;
  delete carrier._deferredMassRef;
  delete carrier._deferredMassOffset;

  const rec = carrier as unknown as Record<string, unknown>;
  rec.volume = hydrated.volume;
  rec.mass = hydrated.mass;
  if (shiftedCentroid) rec.centroid = shiftedCentroid;
  if (clonedInertia) rec.inertia = clonedInertia;
  if (hydrated.volumeBasis !== undefined) rec.volumeBasis = hydrated.volumeBasis;
  if (hydrated.massMethod !== undefined) rec.massMethod = hydrated.massMethod;
  return body;
}

function attachLazySliceBodyMass(
  target: SliceBody,
  massRef: number,
  totalOffset?: readonly [number, number, number],
): SliceBody {
  const carrier = target as DeferredMassCarrier;
  delete carrier.massRef;
  Object.defineProperty(carrier, '_deferredMassRef', {
    value: massRef,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  if (totalOffset && (totalOffset[0] !== 0 || totalOffset[1] !== 0 || totalOffset[2] !== 0)) {
    Object.defineProperty(carrier, '_deferredMassOffset', {
      value: [totalOffset[0], totalOffset[1], totalOffset[2]] as const,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
  for (const prop of LAZY_MASS_PROP_NAMES) {
    Object.defineProperty(carrier, prop, {
      get() {
        hydrateDeferredBodyMass(target);
        return (target as unknown as Record<string, unknown>)[prop];
      },
      enumerable: true,
      configurable: true,
    });
  }
  return target;
}

export function remapSliceBody(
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

  const carrier = body as DeferredMassCarrier;
  const deferredRef = carrier._deferredMassRef ?? carrier.massRef;
  if (typeof deferredRef === 'number') {
    const prevOff = carrier._deferredMassOffset;
    const totalOffset: readonly [number, number, number] | undefined =
      prevOff || hasShift
        ? [(prevOff?.[0] ?? 0) + dx, (prevOff?.[1] ?? 0) + dy, (prevOff?.[2] ?? 0) + dz]
        : undefined;
    const remappedRecord: Record<string, unknown> = {};
    for (const key of Object.keys(body)) {
      if (
        key === 'volume' || key === 'mass' || key === 'centroid'
        || key === 'inertia' || key === 'volumeBasis' || key === 'massMethod' || key === 'massRef'
      ) {
        continue;
      }
      remappedRecord[key] = (body as unknown as Record<string, unknown>)[key];
    }
    remappedRecord.key = newRef ? bodyKey(newRef, targetNodes) : body.key;
    if (resolvedRef) remappedRecord.ref = resolvedRef;
    remappedRecord.mesh = remapAndTranslateMesh(body.mesh, idMap, offset, knownSourceFaces);
    if (body.nativeBounds) remappedRecord.nativeBounds = cloneAndShiftBounds(body.nativeBounds, dx, dy, dz);
    if (body.lumpTouch) remappedRecord.lumpTouch = body.lumpTouch.map((p) => [p[0], p[1]] as [number, number]);
    if (body.notes) remappedRecord.notes = body.notes.map((n) => ({ ...n }));
    if (body.filletTargets) {
      remappedRecord.filletTargets = body.filletTargets.map((nm) => renamePersistentName(nm, idMap, knownSourceFaces));
    }
    if (body.chamferTargets) {
      remappedRecord.chamferTargets = body.chamferTargets.map((nm) => renamePersistentName(nm, idMap, knownSourceFaces));
    }
    return attachLazySliceBodyMass(remappedRecord as unknown as SliceBody, deferredRef, totalOffset);
  }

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

const IDENTITY_MAT3: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 1, 0,
  0, 0, 1,
];

function isIdentityIdMap(idMap: ReadonlyMap<string, string>): boolean {
  for (const [k, v] of idMap) {
    if (k !== v) return false;
  }
  return true;
}

const REMAPPED_BREP_MEMO = new WeakMap<Brep, Map<string, Brep>>();
const MAX_REMAPPED_BREP_VARIANTS = 16;

function buildBrepRemapKey(
  idMap: ReadonlyMap<string, string>,
  hasShift: boolean,
  offset?: readonly [number, number, number],
): string {
  let k = hasShift ? `t:${offset![0]},${offset![1]},${offset![2]}|` : 'n|';
  for (const [from, to] of idMap) {
    if (from !== to) k += `${from}=${to};`;
  }
  return k;
}

export function remapBrepComponent(
  brep: Brep,
  idMap: ReadonlyMap<string, string>,
  offset?: readonly [number, number, number],
  knownSourceFaces?: ReadonlySet<string>,
): Brep {
  const hasShift = Boolean(offset && (offset[0] !== 0 || offset[1] !== 0 || offset[2] !== 0));
  const identityNames = isIdentityIdMap(idMap);
  if (!hasShift && identityNames) return brep;

  const memoKey = buildBrepRemapKey(idMap, hasShift, offset);
  let variants = REMAPPED_BREP_MEMO.get(brep);
  const hit = variants?.get(memoKey);
  if (hit) return hit;

  let result: Brep;
  if (hasShift) {
    const renameFn = identityNames
      ? undefined
      : (name: string) => renamePersistentName(name, idMap, knownSourceFaces);
    result = transformBrep(brep, { matrix: IDENTITY_MAT3, offset: [offset![0], offset![1], offset![2]] }, renameFn);
  } else {
    let facesChanged = false;
    const faces = brep.faces.map((f) => {
      if (f.name === undefined) return f;
      const mapped = renameFaceAtom(f.name, idMap);
      if (mapped === f.name) return f;
      facesChanged = true;
      return { ...f, name: mapped };
    });
    let edgesChanged = false;
    const edges = brep.edges.map((e) => {
      if (e.name === undefined) return e;
      const mapped = renamePersistentName(e.name, idMap, knownSourceFaces);
      if (mapped === e.name) return e;
      edgesChanged = true;
      return { ...e, name: mapped };
    });
    result = !facesChanged && !edgesChanged
      ? brep
      : {
          ...brep,
          ...(facesChanged ? { faces } : {}),
          ...(edgesChanged ? { edges } : {}),
        };
  }
  if (!variants) {
    variants = new Map();
    REMAPPED_BREP_MEMO.set(brep, variants);
  }
  if (variants.size >= MAX_REMAPPED_BREP_VARIANTS) {
    const oldest = variants.keys().next().value;
    if (oldest !== undefined) variants.delete(oldest);
  }
  variants.set(memoKey, result);
  return result;
}
