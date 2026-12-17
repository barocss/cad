/**
 * Bi-directional procedural node graph DAG utilities and implicit TPMS infill field
 * evaluators (`gyroid`, `schwarz-p`, `diamond`) for DfAM workflows (#3456).
 */

export type Vec3 = readonly [number, number, number];
export type TpmsKind = 'gyroid' | 'schwarz-p' | 'diamond';

export interface ProceduralNode {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly params: Readonly<Record<string, number | string | boolean>>;
}

export interface ProceduralEdge {
  readonly fromNodeId: string;
  readonly fromPort: string;
  readonly toNodeId: string;
  readonly toPort: string;
}

export interface ProceduralNodeGraph {
  readonly nodes: readonly ProceduralNode[];
  readonly edges: readonly ProceduralEdge[];
}

export interface TpmsShellOptions {
  readonly kind: TpmsKind;
  readonly cellSizeMM: number;
  readonly wallHalfThickness: number;
  readonly gradeFn?: (point: Vec3) => number;
}

export interface TpmsVolumeStats {
  readonly kind: TpmsKind;
  readonly sampleCount: number;
  readonly solidCount: number;
  readonly volumeFraction: number;
}

const TWO_PI = Math.PI * 2;

function round4(n: number): number {
  const r = Math.round(n * 10000) / 10000;
  return r === 0 ? 0 : r;
}

function assertFiniteVec3(p: Vec3, label: string): void {
  if (
    !Array.isArray(p) ||
    p.length !== 3 ||
    !Number.isFinite(p[0]) ||
    !Number.isFinite(p[1]) ||
    !Number.isFinite(p[2])
  ) {
    throw new RangeError(`${label} must be a finite [x, y, z] vector`);
  }
}

/**
 * Creates an empty procedural node graph DAG.
 */
export function createNodeGraph(): ProceduralNodeGraph {
  return { nodes: [], edges: [] };
}

/**
 * Adds a node to the DAG immutably, rejecting duplicate node IDs.
 */
export function addGraphNode(
  graph: ProceduralNodeGraph,
  node: ProceduralNode,
): ProceduralNodeGraph {
  if (!node.id || !node.id.trim()) {
    throw new RangeError('node id is required');
  }
  if (graph.nodes.some((existing) => existing.id === node.id)) {
    throw new RangeError(`duplicate node id: ${node.id}`);
  }
  return {
    ...graph,
    nodes: [...graph.nodes, { ...node, params: { ...node.params } }],
  };
}

function hasPath(
  adjacency: ReadonlyMap<string, readonly string[]>,
  start: string,
  goal: string,
): boolean {
  const visited = new Set<string>();
  const stack: string[] = [start];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === goal) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const next of adjacency.get(cur) ?? []) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return false;
}

/**
 * Connects two DAG nodes after verifying both exist and no cycle is introduced.
 */
export function connectGraphNodes(
  graph: ProceduralNodeGraph,
  edge: ProceduralEdge,
): ProceduralNodeGraph {
  const ids = new Set(graph.nodes.map((n) => n.id));
  if (!ids.has(edge.fromNodeId)) {
    throw new RangeError(`unknown source node: ${edge.fromNodeId}`);
  }
  if (!ids.has(edge.toNodeId)) {
    throw new RangeError(`unknown target node: ${edge.toNodeId}`);
  }
  if (edge.fromNodeId === edge.toNodeId) {
    throw new RangeError(`self-cycle detected on node: ${edge.fromNodeId}`);
  }

  const adjacency = new Map<string, string[]>();
  for (const existing of graph.edges) {
    const list = adjacency.get(existing.fromNodeId) ?? [];
    list.push(existing.toNodeId);
    adjacency.set(existing.fromNodeId, list);
  }
  if (hasPath(adjacency, edge.toNodeId, edge.fromNodeId)) {
    throw new RangeError(`cycle detected: ${edge.fromNodeId} -> ${edge.toNodeId}`);
  }

  return {
    ...graph,
    edges: [...graph.edges, edge],
  };
}

/**
 * Returns deterministic lexicographically ordered topological evaluation sequence.
 */
export function topologicalSortGraph(graph: ProceduralNodeGraph): readonly string[] {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const node of graph.nodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }
  for (const edge of graph.edges) {
    adjacency.get(edge.fromNodeId)!.push(edge.toNodeId);
    inDegree.set(edge.toNodeId, (inDegree.get(edge.toNodeId) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  queue.sort();

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    const neighbors = [...(adjacency.get(current) ?? [])].sort();
    for (const next of neighbors) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }
  return order;
}

/**
 * Applies parametric feature-tree parameter updates back onto a matching node in the DAG.
 */
export function syncNodeParams(
  graph: ProceduralNodeGraph,
  nodeId: string,
  updates: Readonly<Record<string, number | string | boolean>>,
): ProceduralNodeGraph {
  const idx = graph.nodes.findIndex((n) => n.id === nodeId);
  if (idx < 0) {
    throw new RangeError(`unknown node: ${nodeId}`);
  }
  const nodes = graph.nodes.map((node, i) =>
    i === idx ? { ...node, params: { ...node.params, ...updates } } : node,
  );
  return { ...graph, nodes };
}

/**
 * Evaluates an implicit triply periodic minimal surface (TPMS) level set at a 3D point.
 */
export function evaluateTpmsField(kind: TpmsKind, point: Vec3, cellSizeMM: number): number {
  assertFiniteVec3(point, 'point');
  if (!Number.isFinite(cellSizeMM) || cellSizeMM <= 0) {
    throw new RangeError('cellSizeMM must be positive');
  }
  const k = TWO_PI / cellSizeMM;
  const x = point[0] * k;
  const y = point[1] * k;
  const z = point[2] * k;

  switch (kind) {
    case 'gyroid':
      return Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x);
    case 'schwarz-p':
      return Math.cos(x) + Math.cos(y) + Math.cos(z);
    case 'diamond':
      return (
        Math.sin(x) * Math.sin(y) * Math.sin(z) +
        Math.sin(x) * Math.cos(y) * Math.cos(z) +
        Math.cos(x) * Math.sin(y) * Math.cos(z) +
        Math.cos(x) * Math.cos(y) * Math.sin(z)
      );
  }
}

/**
 * Tests whether a 3D point falls inside a TPMS shell wall with optional graded thickness.
 */
export function isInsideTpmsShell(point: Vec3, options: TpmsShellOptions): boolean {
  if (!Number.isFinite(options.wallHalfThickness) || options.wallHalfThickness < 0) {
    throw new RangeError('wallHalfThickness must be non-negative');
  }
  const half = options.gradeFn ? options.gradeFn(point) : options.wallHalfThickness;
  if (!Number.isFinite(half) || half < 0) {
    throw new RangeError('graded wallHalfThickness must be non-negative');
  }
  const value = evaluateTpmsField(options.kind, point, options.cellSizeMM);
  return Math.abs(value) <= half;
}

/**
 * Deterministically samples one unit cell of a TPMS lattice to estimate its relative density.
 */
export function sampleTpmsVolumeFraction(
  options: TpmsShellOptions,
  resolution = 8,
): TpmsVolumeStats {
  if (!Number.isInteger(resolution) || resolution <= 0) {
    throw new RangeError('resolution must be a positive integer');
  }
  const step = options.cellSizeMM / resolution;
  let sampleCount = 0;
  let solidCount = 0;
  for (let ix = 0; ix < resolution; ix++) {
    const x = (ix + 0.5) * step;
    for (let iy = 0; iy < resolution; iy++) {
      const y = (iy + 0.5) * step;
      for (let iz = 0; iz < resolution; iz++) {
        const z = (iz + 0.5) * step;
        sampleCount++;
        if (isInsideTpmsShell([x, y, z], options)) {
          solidCount++;
        }
      }
    }
  }
  return {
    kind: options.kind,
    sampleCount,
    solidCount,
    volumeFraction: round4(solidCount / sampleCount),
  };
}
