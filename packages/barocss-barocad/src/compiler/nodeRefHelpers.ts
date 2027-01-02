import type { ModelNode } from '@barocss/cad-model/doc';
import { collectSurfaceNodeRefs, remapSurfaceNodeRefs } from './sliceMeshRemap.js';

export function getUpstreamNodeRefs(node: ModelNode): number[] {
  const refs: number[] = [];
  const obj = node as Record<string, unknown>;
  if (typeof obj.sketch === 'number') refs.push(obj.sketch);
  if (Array.isArray(obj.sections)) {
    for (const sec of obj.sections) {
      if (typeof sec === 'number') {
        refs.push(sec);
      } else if (sec && typeof sec === 'object' && typeof (sec as { sketch?: unknown }).sketch === 'number') {
        refs.push((sec as { sketch: number }).sketch);
      }
    }
  }
  for (const field of ['parent', 'tool', 'left', 'right', 'plateA', 'plateB'] as const) {
    const val = obj[field];
    if (val && typeof val === 'object' && typeof (val as { node?: unknown }).node === 'number') {
      refs.push((val as { node: number }).node);
    }
  }
  collectSurfaceNodeRefs(obj, refs);
  const mesh = obj.mesh;
  if (mesh && typeof mesh === 'object' && typeof (mesh as { gear?: unknown }).gear === 'number') {
    refs.push((mesh as { gear: number }).gear);
  }
  for (const idxField of ['shaft', 'gland', 'housing', 'hub', 'frame', 'profile', 'path', 'rail', 'skeleton', 'curveNode', 'opening', 'sketchA', 'sketchB', 'boundarySketch'] as const) {
    if (typeof obj[idxField] === 'number') {
      refs.push(obj[idxField] as number);
    }
  }
  if (Array.isArray(obj.wheels)) {
    for (const w of obj.wheels) {
      if (typeof w === 'number') refs.push(w);
    }
  }
  if (obj.kind === 'weld-bead' && obj.on && typeof obj.on === 'object') {
    const on = obj.on as { gusset?: unknown; cap?: unknown };
    if (typeof on.gusset === 'number') refs.push(on.gusset);
    if (typeof on.cap === 'number') refs.push(on.cap);
  }
  return refs;
}

export function remapNodeRefs(node: ModelNode, oldToNew: ReadonlyMap<number, number>): ModelNode {
  const mapIdx = (idx: number): number => {
    const mapped = oldToNew.get(idx);
    if (mapped === undefined) throw new Error(`Internal slice remap error: missing node index ${idx}`);
    return mapped;
  };
  const clone: Record<string, unknown> = { ...(node as Record<string, unknown>) };
  if (typeof clone.sketch === 'number') clone.sketch = mapIdx(clone.sketch);
  if (Array.isArray(clone.sections)) {
    clone.sections = clone.sections.map((sec) => {
      if (typeof sec === 'number') return mapIdx(sec);
      return sec && typeof sec === 'object' && typeof (sec as { sketch?: unknown }).sketch === 'number'
        ? { ...(sec as Record<string, unknown>), sketch: mapIdx((sec as { sketch: number }).sketch) }
        : sec;
    });
  }
  for (const field of ['parent', 'tool', 'left', 'right', 'plateA', 'plateB'] as const) {
    const val = clone[field];
    if (val && typeof val === 'object' && typeof (val as { node?: unknown }).node === 'number') {
      clone[field] = { ...(val as Record<string, unknown>), node: mapIdx((val as { node: number }).node) };
    }
  }
  remapSurfaceNodeRefs(clone, mapIdx);
  const mesh = clone.mesh;
  if (mesh && typeof mesh === 'object' && typeof (mesh as { gear?: unknown }).gear === 'number') {
    clone.mesh = { ...(mesh as Record<string, unknown>), gear: mapIdx((mesh as { gear: number }).gear) };
  }
  for (const idxField of ['shaft', 'gland', 'housing', 'hub', 'frame', 'profile', 'path', 'rail', 'skeleton', 'curveNode', 'opening', 'sketchA', 'sketchB', 'boundarySketch'] as const) {
    if (typeof clone[idxField] === 'number') {
      clone[idxField] = mapIdx(clone[idxField] as number);
    }
  }
  if (Array.isArray(clone.wheels)) {
    clone.wheels = clone.wheels.map((w) => (typeof w === 'number' ? mapIdx(w) : w));
  }
  if (clone.kind === 'weld-bead' && clone.on && typeof clone.on === 'object') {
    const on = clone.on as { gusset?: unknown; cap?: unknown };
    if (typeof on.gusset === 'number') {
      clone.on = { ...on, gusset: mapIdx(on.gusset) };
    } else if (typeof on.cap === 'number') {
      clone.on = { ...on, cap: mapIdx(on.cap) };
    }
  }
  return clone as ModelNode;
}

export function collectBearingsForNodes<T extends { readonly id: string }>(
  targetNodes: readonly ModelNode[],
  bearingRows?: ReadonlyMap<string, T> | readonly T[],
): { version: 1; rows: T[] } | undefined {
  if (!bearingRows) return undefined;
  const ids = new Set<string>();
  for (const n of targetNodes) {
    if (n.kind === 'bearing') ids.add(n.row);
  }
  if (ids.size === 0) return undefined;
  const rows: T[] = [];
  if (Array.isArray(bearingRows)) {
    for (const row of bearingRows as readonly T[]) {
      if (ids.has(row.id)) rows.push(row);
    }
  } else {
    const mapRows = bearingRows as ReadonlyMap<string, T>;
    for (const id of ids) {
      const row = mapRows.get(id);
      if (row) rows.push(row);
    }
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, rows };
}

export function collectDrivesForNodes<T extends { readonly id: string }>(
  targetNodes: readonly ModelNode[],
  driveRows?: ReadonlyMap<string, T> | readonly T[],
): { version: 1; rows: T[] } | undefined {
  if (!driveRows) return undefined;
  const ids = new Set<string>();
  for (const n of targetNodes) {
    if (n.kind === 'sprocket' || n.kind === 'pulley' || n.kind === 'belt' || n.kind === 'coupling') ids.add(n.row);
  }
  if (ids.size === 0) return undefined;
  const rows: T[] = [];
  if (Array.isArray(driveRows)) {
    for (const row of driveRows as readonly T[]) if (ids.has(row.id)) rows.push(row);
  } else {
    const mapRows = driveRows as ReadonlyMap<string, T>;
    for (const id of ids) {
      const row = mapRows.get(id);
      if (row) rows.push(row);
    }
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, rows };
}

export function collectOringsForNodes<T extends { readonly id: string }>(
  targetNodes: readonly ModelNode[],
  oringRows?: ReadonlyMap<string, T> | readonly T[],
): { version: 1; rows: T[] } | undefined {
  if (!oringRows) return undefined;
  const ids = new Set<string>();
  for (const n of targetNodes) if (n.kind === 'oring-gland') ids.add(n.ring);
  if (ids.size === 0) return undefined;
  const rows: T[] = [];
  if (Array.isArray(oringRows)) {
    for (const row of oringRows as readonly T[]) if (ids.has(row.id)) rows.push(row);
  } else {
    const mapRows = oringRows as ReadonlyMap<string, T>;
    for (const id of ids) {
      const row = mapRows.get(id);
      if (row) rows.push(row);
    }
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, rows };
}
