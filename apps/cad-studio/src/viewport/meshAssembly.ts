import { multiply, type GeometryInput, type Mesh, type Viewer } from '@barocss/gpu/viewer';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/doc';
import { poseMatrix } from './instancePose';
import { placementOf, rotationSteps, type BodyResult, type Vec3 } from '@barocss/cad-model/engine';

type Placement = { path: string; leaf: PartInstance; matrix: Float64Array };
export type MeshAssemblyPlan = { hosts: Set<string>; parts: Map<StudioDoc, Placement[]> };
export type MeshAssemblyBatch = { geometry: GeometryInput; paths: string[]; transforms: number[]; colors: number[]; opacity: number };
export type MeshAssemblyBody = { key: string; mesh: Pick<BodyResult['mesh'], 'positions' | 'normals' | 'indices'> };
type Bounds = { min: Vec3; max: Vec3 };

function matrix(inst: PartInstance): Float64Array {
  const { m, t } = placementOf(inst);
  return poseMatrix({ R: Float64Array.from(m), t: Float64Array.from(t) }, undefined);
}

const plainDocKeys = new Set(['format', 'schema', 'units', 'parameters', 'nodes', 'outputs', 'nextId', 'instances']);
const plainSlotKeys = new Set(['id', 'name', 'doc', 'position', 'rotation', 'part', 'rigidity', 'hidden', 'looks']);
function plainSlot(inst: PartInstance) {
  return inst.rigidity !== 'flexible' && Object.keys(inst).every(key => plainSlotKeys.has(key));
}

/** Mesh-only rigid racks can place their leaf results directly. Keep feature and assembly contexts on the ordinary evaluator. */
export function meshAssemblyPlan(doc: StudioDoc): MeshAssemblyPlan | null {
  if (!doc.instances?.length || !Object.keys(doc).every(key => plainDocKeys.has(key))) return null;
  const hosts = new Set<string>(), parts = new Map<StudioDoc, Placement[]>();
  let exceedsPartLimit = false;
  for (const host of doc.instances) {
    const leaves = host.doc.instances;
    if (!leaves?.length || !plainSlot(host) || host.looks || host.doc.nodes.length
      || !Object.keys(host.doc).every(key => plainDocKeys.has(key))) continue;
    if (!leaves.every(leaf => plainSlot(leaf) && !leaf.doc.instances?.length && leaf.doc.nodes.length > 0
      && leaf.doc.nodes.every(node => node.kind === 'mesh') && Object.keys(leaf.doc).every(key => plainDocKeys.has(key))
      && Object.values(leaf.looks ?? {}).every(look => Object.keys(look).every(k => k === 'color' || k === 'opacity')))) continue;
    hosts.add(host.id);
    if (host.hidden) continue;
    const parent = matrix(host);
    let features = 0;
    for (const leaf of leaves) {
      if (leaf.hidden) continue;
      features += leaf.doc.nodes.length + Object.keys(leaf.doc.outputs).length
        * (rotationSteps(leaf.rotation).length + Number(leaf.position.some(value => value !== 0)));
      const placements = parts.get(leaf.doc) ?? [];
      placements.push({ path: host.id + '/' + leaf.id, leaf, matrix: multiply(parent, matrix(leaf)) });
      parts.set(leaf.doc, placements);
    }
    exceedsPartLimit ||= features > 512;
  }
  return exceedsPartLimit ? { hosts, parts } : null;
}

function joinBodies(bodies: MeshAssemblyBody[]): GeometryInput {
  const vertices = bodies.reduce((n, b) => n + b.mesh.positions.length, 0);
  const positions = new Float32Array(vertices), normals = new Float32Array(vertices);
  const indices = new Uint32Array(bodies.reduce((n, b) => n + b.mesh.indices.length, 0));
  let v = 0, i = 0;
  for (const { mesh } of bodies) {
    positions.set(mesh.positions, v); normals.set(mesh.normals, v);
    for (const index of mesh.indices) indices[i++] = index + v / 3;
    v += mesh.positions.length;
  }
  return { positions, normals, indices };
}

export function meshAssemblyBatches(bodies: MeshAssemblyBody[], placements: Placement[]): MeshAssemblyBatch[] {
  // Bodies may share a draw only when every occurrence paints them alike.
  const regions = new Map<string, MeshAssemblyBody[]>();
  for (const body of bodies) {
    const style = JSON.stringify(placements.map(({ leaf }) => {
      const look = leaf.looks?.[body.key];
      return [look?.color ?? '#b7bac1', look?.opacity ?? 1];
    }));
    const group = regions.get(style) ?? [];
    group.push(body); regions.set(style, group);
  }
  const result: MeshAssemblyBatch[] = [];
  for (const [style, group] of regions) {
    const colors: [string, number][] = JSON.parse(style);
    const geometry = joinBodies(group), byOpacity = new Map<number, MeshAssemblyBatch>();
    for (const [i, [color, opacity]] of colors.entries()) {
      const batch = byOpacity.get(opacity) ?? { geometry, paths: [], colors: [], transforms: [], opacity };
      batch.paths.push(placements[i].path); batch.transforms.push(...placements[i].matrix);
      for (const start of [1, 3, 5]) batch.colors.push(parseInt(color.slice(start, start + 2), 16) / 255);
      byOpacity.set(opacity, batch);
    }
    result.push(...byOpacity.values());
  }
  return result;
}

export class MeshAssemblyScene {
  private draws = new Map<MeshAssemblyBatch, Mesh>();
  private paths = new Map<Mesh, string[]>();
  bounds: Bounds | null = null;

  update(viewer: Viewer, batches: readonly MeshAssemblyBatch[]) {
    const keep = new Set(batches);
    for (const [batch, mesh] of this.draws) {
      if (keep.has(batch)) continue;
      mesh.remove(); mesh.geometry.dispose(); this.draws.delete(batch); this.paths.delete(mesh);
    }
    for (const batch of batches) {
      if (this.draws.has(batch)) continue;
      const mesh = viewer.add(batch.geometry, { name: 'assembly:' + batch.paths[0],
        instances: { transforms: batch.transforms, colors: this.colors(batch) },
        material: { color: '#ffffff', opacity: batch.opacity, doubleSided: true }, pickable: true });
      this.draws.set(batch, mesh); this.paths.set(mesh, batch.paths);
    }
    this.bounds = null;
    for (const mesh of this.draws.values()) {
      const b = mesh.bounds;
      if (!b) continue;
      this.bounds ??= { min: [...b.min] as Vec3, max: [...b.max] as Vec3 };
      for (let k = 0; k < 3; k++) {
        this.bounds.min[k] = Math.min(this.bounds.min[k], b.min[k]);
        this.bounds.max[k] = Math.max(this.bounds.max[k], b.max[k]);
      }
    }
  }

  private selected = new Set<string>();
  private highlighted(path: string, selected: ReadonlySet<string>) {
    return selected.has(path) || selected.has(path.slice(0, path.indexOf('/')));
  }
  private colors(batch: MeshAssemblyBatch) {
    if (!this.selected.size) return batch.colors;
    const colors = batch.colors.slice();
    for (const [i, path] of batch.paths.entries()) {
      if (this.highlighted(path, this.selected)) {
        colors[i * 3] = 0.15; colors[i * 3 + 1] = 0.8; colors[i * 3 + 2] = 0.95;
      }
    }
    return colors;
  }
  setSelection(selection: readonly string[]) {
    const before = this.selected, after = new Set(selection);
    this.selected = after;
    for (const [batch, mesh] of this.draws) {
      if (!batch.paths.some(path => this.highlighted(path, before) !== this.highlighted(path, after))) continue;
      mesh.setInstances({ transforms: batch.transforms, colors: this.colors(batch) });
    }
  }

  displayedPaths(): string[] {
    const visible = new Set<string>();
    for (const [mesh, paths] of this.paths) {
      if (mesh.visible && mesh.instanceCount === paths.length) for (const path of paths) visible.add(path);
    }
    return [...visible];
  }

  path(mesh: Mesh, index: number | null | undefined) { return this.paths.get(mesh)?.[index ?? 0]; }
}
