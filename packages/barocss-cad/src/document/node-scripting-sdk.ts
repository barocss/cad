// #1579: Open CAD Visual Node-Programming Engine & Sandboxed Plugin SDK

export type PluginCapability = 'read-geometry' | 'emit-features' | 'read-parameters' | 'export-mesh';

export interface CadNodeDefinition {
  readonly type: string;
  readonly requiredCapabilities?: readonly PluginCapability[];
  readonly evaluate: (inputs: Readonly<Record<string, unknown>>, config: Readonly<Record<string, unknown>>) => unknown;
}

export interface CadGraphNodeInstance {
  readonly id: string;
  readonly type: string;
  readonly config?: Readonly<Record<string, unknown>>;
}

export interface CadGraphEdge {
  readonly fromNode: string;
  readonly toNode: string;
  readonly toPort: string;
}

export interface CadNodeGraph {
  readonly nodes: readonly CadGraphNodeInstance[];
  readonly edges: readonly CadGraphEdge[];
}

export interface CadPluginManifest {
  readonly id: string;
  readonly version: string;
  readonly capabilities: readonly PluginCapability[];
  readonly nodes: readonly CadNodeDefinition[];
}

export interface NodeGraphEvalResult {
  readonly outputs: ReadonlyMap<string, unknown>;
  readonly executionOrder: readonly string[];
  readonly elapsedMs: number;
}

/**
 * Deterministic DAG node-programming engine with capability-checked plugin registration.
 */
export class CadNodeGraphEngine {
  private readonly registry = new Map<string, CadNodeDefinition>();
  private readonly grantedCapabilities: ReadonlySet<PluginCapability>;

  constructor(grantedCapabilities: readonly PluginCapability[] = ['read-geometry', 'emit-features', 'read-parameters']) {
    this.grantedCapabilities = new Set(grantedCapabilities);
    this.registerBuiltins();
  }

  private registerBuiltins(): void {
    this.registry.set('const.number', {
      type: 'const.number',
      evaluate: (_inputs, cfg) => Number(cfg.value ?? 0),
    });
    this.registry.set('math.add', {
      type: 'math.add',
      evaluate: (inputs) => Number(inputs.a ?? 0) + Number(inputs.b ?? 0),
    });
    this.registry.set('math.mul', {
      type: 'math.mul',
      evaluate: (inputs) => Number(inputs.a ?? 1) * Number(inputs.b ?? 1),
    });
    this.registry.set('geom.box', {
      type: 'geom.box',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const w = Number(inputs.w ?? cfg.w ?? 10);
        const d = Number(inputs.d ?? cfg.d ?? 10);
        const h = Number(inputs.h ?? cfg.h ?? 10);
        return { kind: 'box', w, d, h, volumeMM3: w * d * h };
      },
    });
    this.registry.set('geom.linearPattern', {
      type: 'geom.linearPattern',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const count = Math.max(1, Math.floor(Number(inputs.count ?? cfg.count ?? 1)));
        const spacing = Number(inputs.spacing ?? cfg.spacing ?? 10);
        const seed = inputs.seed;
        return Array.from({ length: count }, (_, i) => ({ index: i, offsetX: i * spacing, seed }));
      },
    });
  }

  registerPlugin(manifest: CadPluginManifest): void {
    for (const cap of manifest.capabilities) {
      if (!this.grantedCapabilities.has(cap)) {
        throw new Error(`Plugin "${manifest.id}" requests ungranted capability "${cap}"`);
      }
    }
    for (const def of manifest.nodes) {
      for (const req of def.requiredCapabilities ?? []) {
        if (!manifest.capabilities.includes(req)) {
          throw new Error(`Plugin "${manifest.id}" node "${def.type}" requires undeclared capability "${req}"`);
        }
      }
      this.registry.set(def.type, def);
    }
  }

  evaluate(graph: CadNodeGraph): NodeGraphEvalResult {
    const t0 = performance.now();
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    const inDegree = new Map<string, number>();
    const outgoing = new Map<string, CadGraphEdge[]>();
    const incoming = new Map<string, CadGraphEdge[]>();

    for (const n of graph.nodes) {
      inDegree.set(n.id, 0);
      outgoing.set(n.id, []);
      incoming.set(n.id, []);
    }
    for (const e of graph.edges) {
      if (!byId.has(e.fromNode) || !byId.has(e.toNode)) {
        throw new Error(`Invalid graph edge ${e.fromNode} -> ${e.toNode}`);
      }
      outgoing.get(e.fromNode)!.push(e);
      incoming.get(e.toNode)!.push(e);
      inDegree.set(e.toNode, (inDegree.get(e.toNode) ?? 0) + 1);
    }

    const queue = graph.nodes.filter(n => (inDegree.get(n.id) ?? 0) === 0).map(n => n.id);
    const executionOrder: string[] = [];
    const outputs = new Map<string, unknown>();

    while (queue.length > 0) {
      const id = queue.shift()!;
      const inst = byId.get(id)!;
      const def = this.registry.get(inst.type);
      if (!def) throw new Error(`Unknown node type "${inst.type}"`);
      for (const req of def.requiredCapabilities ?? []) {
        if (!this.grantedCapabilities.has(req)) {
          throw new Error(`Sandbox denied capability "${req}" for node "${inst.id}" (${inst.type})`);
        }
      }
      const inputs: Record<string, unknown> = {};
      for (const e of incoming.get(id) ?? []) {
        inputs[e.toPort] = outputs.get(e.fromNode);
      }
      outputs.set(id, def.evaluate(inputs, inst.config ?? {}));
      executionOrder.push(id);

      for (const e of outgoing.get(id) ?? []) {
        const nextDeg = (inDegree.get(e.toNode) ?? 1) - 1;
        inDegree.set(e.toNode, nextDeg);
        if (nextDeg === 0) queue.push(e.toNode);
      }
    }

    if (executionOrder.length !== graph.nodes.length) {
      throw new Error(`Node graph contains a cycle (${executionOrder.length}/${graph.nodes.length} evaluated)`);
    }

    return {
      outputs,
      executionOrder,
      elapsedMs: performance.now() - t0,
    };
  }
}
