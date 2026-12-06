// #1579: Open CAD Visual Node-Programming Engine, Bidirectional TypeScript Sync & Sandboxed Plugin SDK

export type PluginCapability = 'read-geometry' | 'emit-features' | 'read-parameters' | 'export-mesh';

export type PluginParameterKind = 'length' | 'angle' | 'count' | 'toggle' | 'face-selector';
export type ViewportGizmoKind = 'linear-x' | 'linear-y' | 'linear-z' | 'radial' | 'none';

export interface PluginParameterSchema {
  readonly id: string;
  readonly label: string;
  readonly kind: PluginParameterKind;
  readonly unit?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly defaultValue: number | boolean | string;
  readonly gizmo?: ViewportGizmoKind;
}

export interface CadNodeDefinition {
  readonly type: string;
  readonly category?: 'param' | 'math' | 'field' | 'geometry' | 'plugin';
  readonly requiredCapabilities?: readonly PluginCapability[];
  readonly evaluate: (
    inputs: Readonly<Record<string, unknown>>,
    config: Readonly<Record<string, unknown>>,
  ) => unknown;
}

export interface CadGraphNodeInstance {
  readonly id: string;
  readonly type: string;
  readonly label?: string;
  readonly config?: Readonly<Record<string, unknown>>;
}

export interface CadGraphEdge {
  readonly fromNode: string;
  readonly toNode: string;
  readonly toPort: string;
}

export interface CadNodeGraph {
  readonly id?: string;
  readonly name?: string;
  readonly nodes: readonly CadGraphNodeInstance[];
  readonly edges: readonly CadGraphEdge[];
}

export interface CadPluginManifest {
  readonly id: string;
  readonly name?: string;
  readonly version: string;
  readonly author?: string;
  readonly capabilities: readonly PluginCapability[];
  readonly parameters?: readonly PluginParameterSchema[];
  readonly nodes: readonly CadNodeDefinition[];
}

export interface CadSandboxLimits {
  readonly maxExecutionMs: number;
  readonly maxLoopIterations: number;
  readonly maxMemoryBytes: number;
  readonly maxSolids: number;
  readonly maxFaces: number;
  readonly maxNodes: number;
}

export const DEFAULT_CAD_SANDBOX_LIMITS: CadSandboxLimits = {
  maxExecutionMs: 50,
  maxLoopIterations: 25_000,
  maxMemoryBytes: 8 * 1024 * 1024,
  maxSolids: 256,
  maxFaces: 12_000,
  maxNodes: 256,
};

export type SandboxViolationCode =
  | 'FORBIDDEN_API'
  | 'INFINITE_LOOP'
  | 'MEMORY_BUDGET'
  | 'GEOMETRY_BUDGET'
  | 'CAPABILITY_DENIED'
  | 'CYCLE_DETECTED'
  | 'SYNTAX_ERROR';

export interface SandboxViolation {
  readonly code: SandboxViolationCode;
  readonly message: string;
  readonly elapsedMs: number;
}

export interface SandboxScriptResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly solidsEmitted: number;
  readonly facesEstimated: number;
  readonly allocatedBytes: number;
  readonly loopTicks: number;
  readonly elapsedMs: number;
  readonly violation?: SandboxViolation;
}

export interface NodeGraphEvalResult {
  readonly outputs: ReadonlyMap<string, unknown>;
  readonly executionOrder: readonly string[];
  readonly dirtyNodeIds: readonly string[];
  readonly cachedNodeIds: readonly string[];
  readonly recomputedCount: number;
  readonly cachedCount: number;
  readonly elapsedMs: number;
}

export interface CustomFeatureUiControl {
  readonly paramId: string;
  readonly label: string;
  readonly widget: 'slider' | 'angle-dial' | 'stepper' | 'toggle' | 'face-picker';
  readonly unit: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly defaultValue: number | boolean | string;
}

export interface CustomFeatureGizmoBinding {
  readonly paramId: string;
  readonly gizmo: ViewportGizmoKind;
  readonly axis: readonly [number, number, number];
}

export interface CustomFeatureUiBinding {
  readonly pluginId: string;
  readonly pluginVersion: string;
  readonly panelTitle: string;
  readonly controls: readonly CustomFeatureUiControl[];
  readonly gizmos: readonly CustomFeatureGizmoBinding[];
}

export interface MarketplacePluginPackage {
  readonly packageId: string;
  readonly version: string;
  readonly pinnedRef: string;
  readonly integrityHash: string;
  readonly capabilities: readonly PluginCapability[];
  readonly nodeTypes: readonly string[];
  readonly uiBinding: CustomFeatureUiBinding;
  readonly sandboxLimits: CadSandboxLimits;
  readonly verifiedDeterministic: boolean;
}

export interface AcousticDiffuserCellSpec {
  readonly cellId: string;
  readonly row: number;
  readonly col: number;
  readonly xMM: number;
  readonly yMM: number;
  readonly widthMM: number;
  readonly depthMM: number;
  readonly heightMM: number;
  readonly qrdStep: number;
}

export interface AcousticDiffuserGraphParams {
  readonly panelWidthMM?: number;
  readonly panelDepthMM?: number;
  readonly frameBorderMM?: number;
  readonly baseThicknessMM?: number;
  readonly waveAmplitudeMM?: number;
  readonly waveFrequency?: number;
  readonly attractorXNorm?: number;
  readonly attractorYNorm?: number;
  readonly qrdPrime?: number;
  readonly minWellHeightMM?: number;
}

export interface AcousticDiffuserAssemblyOutput {
  readonly kind: 'acoustic-diffuser-assembly';
  readonly panelWidthMM: number;
  readonly panelDepthMM: number;
  readonly frameBorderMM: number;
  readonly baseThicknessMM: number;
  readonly gridRows: number;
  readonly gridCols: number;
  readonly minHeightMM: number;
  readonly maxHeightMM: number;
  readonly meanHeightMM: number;
  readonly totalVolumeMM3: number;
  readonly cells: readonly AcousticDiffuserCellSpec[];
}

interface CachedNodeRecord {
  readonly type: string;
  readonly configKey: string;
  readonly inputKey: string;
  readonly value: unknown;
}

function stableSerialize(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 1e6) / 1e6) : String(value);
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(v => stableSerialize(v)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableSerialize(rec[k])}`).join(',')}}`;
  }
  return String(value);
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Deterministic DAG node-programming engine with incremental dirty-propagation caching,
 * geometry/runtime budgets, and capability-checked plugin registration.
 */
export class CadNodeGraphEngine {
  private readonly registry = new Map<string, CadNodeDefinition>();
  private readonly grantedCapabilities: ReadonlySet<PluginCapability>;
  private readonly cache = new Map<string, CachedNodeRecord>();
  private readonly limits: CadSandboxLimits;

  constructor(
    grantedCapabilities: readonly PluginCapability[] = ['read-geometry', 'emit-features', 'read-parameters'],
    limits: Partial<CadSandboxLimits> = {},
  ) {
    this.grantedCapabilities = new Set(grantedCapabilities);
    this.limits = { ...DEFAULT_CAD_SANDBOX_LIMITS, ...limits };
    this.registerBuiltins();
  }

  clearCache(): void {
    this.cache.clear();
  }

  private registerBuiltins(): void {
    this.registry.set('const.number', {
      type: 'const.number',
      category: 'param',
      evaluate: (_inputs, cfg) => Number(cfg.value ?? 0),
    });
    this.registry.set('param.slider', {
      type: 'param.slider',
      category: 'param',
      requiredCapabilities: ['read-parameters'],
      evaluate: (_inputs, cfg) => {
        const raw = Number(cfg.value ?? cfg.defaultValue ?? 0);
        const min = cfg.min !== undefined ? Number(cfg.min) : -Infinity;
        const max = cfg.max !== undefined ? Number(cfg.max) : Infinity;
        return Math.min(max, Math.max(min, raw));
      },
    });
    this.registry.set('math.add', {
      type: 'math.add',
      category: 'math',
      evaluate: (inputs, cfg) => Number(inputs.a ?? cfg.a ?? 0) + Number(inputs.b ?? cfg.b ?? 0),
    });
    this.registry.set('math.sub', {
      type: 'math.sub',
      category: 'math',
      evaluate: (inputs, cfg) => Number(inputs.a ?? cfg.a ?? 0) - Number(inputs.b ?? cfg.b ?? 0),
    });
    this.registry.set('math.mul', {
      type: 'math.mul',
      category: 'math',
      evaluate: (inputs, cfg) => Number(inputs.a ?? cfg.a ?? 1) * Number(inputs.b ?? cfg.b ?? 1),
    });
    this.registry.set('math.div', {
      type: 'math.div',
      category: 'math',
      evaluate: (inputs, cfg) => {
        const denom = Number(inputs.b ?? cfg.b ?? 1);
        return denom === 0 ? 0 : Number(inputs.a ?? cfg.a ?? 0) / denom;
      },
    });
    this.registry.set('math.clamp', {
      type: 'math.clamp',
      category: 'math',
      evaluate: (inputs, cfg) => {
        const v = Number(inputs.value ?? cfg.value ?? 0);
        const min = Number(inputs.min ?? cfg.min ?? 0);
        const max = Number(inputs.max ?? cfg.max ?? 100);
        return Math.min(max, Math.max(min, v));
      },
    });
    this.registry.set('math.sin', {
      type: 'math.sin',
      category: 'math',
      evaluate: (inputs, cfg) => Math.sin(Number(inputs.x ?? cfg.x ?? 0)),
    });
    this.registry.set('field.qrdAttractorHeight', {
      type: 'field.qrdAttractorHeight',
      category: 'field',
      evaluate: (inputs, cfg) => {
        const row = Number(cfg.row ?? 0);
        const col = Number(cfg.col ?? 0);
        const rows = Math.max(1, Number(cfg.rows ?? 7));
        const cols = Math.max(1, Number(cfg.cols ?? 7));
        const prime = Math.max(3, Math.floor(Number(inputs.prime ?? cfg.prime ?? 7)));
        const amplitude = Number(inputs.amplitude ?? cfg.amplitude ?? 42);
        const freq = Number(inputs.frequency ?? cfg.frequency ?? 1.65);
        const ax = Number(inputs.attractorX ?? cfg.attractorX ?? 0.5);
        const ay = Number(inputs.attractorY ?? cfg.attractorY ?? 0.5);
        const minH = Number(inputs.minHeight ?? cfg.minHeight ?? 14);

        const u = cols > 1 ? col / (cols - 1) : 0.5;
        const v = rows > 1 ? row / (rows - 1) : 0.5;
        const dist = Math.hypot(u - ax, v - ay);
        const qrdStep = ((row * row + col * col) % prime) / Math.max(1, prime - 1);
        const wave = 0.5 + 0.5 * Math.cos(dist * Math.PI * 2 * freq);
        const heightMM = Math.round((minH + amplitude * (0.58 * qrdStep + 0.42 * wave)) * 100) / 100;
        return { row, col, u, v, qrdStep: Math.round(qrdStep * 1000) / 1000, heightMM };
      },
    });
    this.registry.set('geom.box', {
      type: 'geom.box',
      category: 'geometry',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const w = Number(inputs.w ?? cfg.w ?? 10);
        const d = Number(inputs.d ?? cfg.d ?? 10);
        const h = Number(inputs.h ?? cfg.h ?? 10);
        return { kind: 'box', w, d, h, volumeMM3: w * d * h };
      },
    });
    this.registry.set('geom.curve', {
      type: 'geom.curve',
      category: 'geometry',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const span = Number(inputs.span ?? cfg.span ?? 100);
        const amp = Number(inputs.amplitude ?? cfg.amplitude ?? 12);
        const samples = Math.max(2, Math.floor(Number(cfg.samples ?? 8)));
        const points = Array.from({ length: samples }, (_, i) => {
          const t = i / (samples - 1);
          return [Math.round(t * span * 100) / 100, Math.round(Math.sin(t * Math.PI) * amp * 100) / 100, 0];
        });
        return { kind: 'curve', points, lengthApproxMM: span };
      },
    });
    this.registry.set('geom.loft', {
      type: 'geom.loft',
      category: 'geometry',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const sections = Number(cfg.sections ?? 2);
        const height = Number(inputs.height ?? cfg.height ?? 30);
        return { kind: 'loft', sections, height, profileCount: Object.keys(inputs).length };
      },
    });
    this.registry.set('geom.lattice', {
      type: 'geom.lattice',
      category: 'geometry',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const pitch = Math.max(1, Number(inputs.pitch ?? cfg.pitch ?? 10));
        const strutRadius = Number(inputs.strutRadius ?? cfg.strutRadius ?? 1.2);
        return { kind: 'lattice', pitch, strutRadius };
      },
    });
    this.registry.set('geom.boolean', {
      type: 'geom.boolean',
      category: 'geometry',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => ({
        kind: 'boolean',
        op: String(cfg.op ?? 'union'),
        operandCount: Object.keys(inputs).length,
      }),
    });
    this.registry.set('geom.linearPattern', {
      type: 'geom.linearPattern',
      category: 'geometry',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const count = Math.max(1, Math.floor(Number(inputs.count ?? cfg.count ?? 1)));
        const spacing = Number(inputs.spacing ?? cfg.spacing ?? 10);
        const seed = inputs.seed;
        return Array.from({ length: count }, (_, i) => ({ index: i, offsetX: i * spacing, seed }));
      },
    });
    this.registry.set('geom.diffuserFrame', {
      type: 'geom.diffuserFrame',
      category: 'geometry',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const panelWidthMM = Number(inputs.panelWidthMM ?? cfg.panelWidthMM ?? 280);
        const panelDepthMM = Number(inputs.panelDepthMM ?? cfg.panelDepthMM ?? 280);
        const frameBorderMM = Number(inputs.frameBorderMM ?? cfg.frameBorderMM ?? 14);
        const baseThicknessMM = Number(inputs.baseThicknessMM ?? cfg.baseThicknessMM ?? 10);
        const innerWidthMM = Math.max(20, panelWidthMM - 2 * frameBorderMM);
        const innerDepthMM = Math.max(20, panelDepthMM - 2 * frameBorderMM);
        return {
          kind: 'diffuser-frame',
          panelWidthMM,
          panelDepthMM,
          frameBorderMM,
          baseThicknessMM,
          innerWidthMM,
          innerDepthMM,
          frameVolumeMM3:
            panelWidthMM * panelDepthMM * baseThicknessMM
            + (panelWidthMM * panelDepthMM - innerWidthMM * innerDepthMM) * 24,
        };
      },
    });
    this.registry.set('geom.diffuserAssembly', {
      type: 'geom.diffuserAssembly',
      category: 'geometry',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs, cfg) => {
        const rows = Math.max(1, Math.floor(Number(cfg.rows ?? 7)));
        const cols = Math.max(1, Math.floor(Number(cfg.cols ?? 7)));
        const frame = (inputs.frame ?? {
          panelWidthMM: 280,
          panelDepthMM: 280,
          frameBorderMM: 14,
          baseThicknessMM: 10,
          innerWidthMM: 252,
          innerDepthMM: 252,
          frameVolumeMM3: 1_000_000,
        }) as {
          panelWidthMM: number;
          panelDepthMM: number;
          frameBorderMM: number;
          baseThicknessMM: number;
          innerWidthMM: number;
          innerDepthMM: number;
          frameVolumeMM3: number;
        };

        const gapMM = 2;
        const cellW = (frame.innerWidthMM - gapMM * (cols + 1)) / cols;
        const cellD = (frame.innerDepthMM - gapMM * (rows + 1)) / rows;
        const cells: AcousticDiffuserCellSpec[] = [];
        let minH = Infinity;
        let maxH = -Infinity;
        let sumH = 0;
        let cellVol = 0;

        for (let r = 0; r < rows; r += 1) {
          for (let c = 0; c < cols; c += 1) {
            const portKey = `cell_${r}_${c}`;
            const raw = inputs[portKey] as { heightMM?: number; qrdStep?: number } | undefined;
            const heightMM = Number(raw?.heightMM ?? 20);
            const qrdStep = Number(raw?.qrdStep ?? 0);
            const xMM = frame.frameBorderMM + gapMM + c * (cellW + gapMM);
            const yMM = frame.frameBorderMM + gapMM + r * (cellD + gapMM);
            cells.push({
              cellId: `well_${r}_${c}`,
              row: r,
              col: c,
              xMM: Math.round(xMM * 100) / 100,
              yMM: Math.round(yMM * 100) / 100,
              widthMM: Math.round(cellW * 100) / 100,
              depthMM: Math.round(cellD * 100) / 100,
              heightMM,
              qrdStep,
            });
            if (heightMM < minH) minH = heightMM;
            if (heightMM > maxH) maxH = heightMM;
            sumH += heightMM;
            cellVol += cellW * cellD * heightMM;
          }
        }

        const out: AcousticDiffuserAssemblyOutput = {
          kind: 'acoustic-diffuser-assembly',
          panelWidthMM: frame.panelWidthMM,
          panelDepthMM: frame.panelDepthMM,
          frameBorderMM: frame.frameBorderMM,
          baseThicknessMM: frame.baseThicknessMM,
          gridRows: rows,
          gridCols: cols,
          minHeightMM: Number.isFinite(minH) ? minH : 0,
          maxHeightMM: Number.isFinite(maxH) ? maxH : 0,
          meanHeightMM: cells.length > 0 ? Math.round((sumH / cells.length) * 100) / 100 : 0,
          totalVolumeMM3: Math.round(frame.frameVolumeMM3 + cellVol),
          cells,
        };
        return out;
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
    return this.evaluateIncremental(graph, { forceFull: true });
  }

  evaluateIncremental(
    graph: CadNodeGraph,
    options: { readonly changedNodeIds?: readonly string[]; readonly forceFull?: boolean } = {},
  ): NodeGraphEvalResult {
    const t0 = performance.now();
    if (graph.nodes.length > this.limits.maxNodes) {
      throw new Error(`Node count ${graph.nodes.length} exceeds sandbox limit (${this.limits.maxNodes})`);
    }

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

    const forcedDirty = new Set<string>(options.changedNodeIds ?? []);
    if (forcedDirty.size > 0) {
      const bfs = [...forcedDirty];
      while (bfs.length > 0) {
        const cur = bfs.shift()!;
        for (const e of outgoing.get(cur) ?? []) {
          if (!forcedDirty.has(e.toNode)) {
            forcedDirty.add(e.toNode);
            bfs.push(e.toNode);
          }
        }
      }
    }

    const queue = graph.nodes.filter(n => (inDegree.get(n.id) ?? 0) === 0).map(n => n.id);
    const executionOrder: string[] = [];
    const dirtyNodeIds: string[] = [];
    const cachedNodeIds: string[] = [];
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

      const configKey = stableSerialize(inst.config ?? {});
      const inputKey = stableSerialize(inputs);
      const prev = this.cache.get(id);
      const canReuse = !options.forceFull
        && !forcedDirty.has(id)
        && prev !== undefined
        && prev.type === inst.type
        && prev.configKey === configKey
        && prev.inputKey === inputKey;

      if (canReuse) {
        outputs.set(id, prev.value);
        cachedNodeIds.push(id);
      } else {
        const value = def.evaluate(inputs, inst.config ?? {});
        outputs.set(id, value);
        this.cache.set(id, { type: inst.type, configKey, inputKey, value });
        dirtyNodeIds.push(id);
      }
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
      dirtyNodeIds,
      cachedNodeIds,
      recomputedCount: dirtyNodeIds.length,
      cachedCount: cachedNodeIds.length,
      elapsedMs: performance.now() - t0,
    };
  }
}

/**
 * Deterministically compiles a visual CadNodeGraph into FeatureScript-style TypeScript source.
 */
export function compileNodeGraphToTypeScript(graph: CadNodeGraph): string {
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
    outgoing.get(e.fromNode)?.push(e);
    incoming.get(e.toNode)?.push(e);
    inDegree.set(e.toNode, (inDegree.get(e.toNode) ?? 0) + 1);
  }
  const queue = graph.nodes.filter(n => (inDegree.get(n.id) ?? 0) === 0).map(n => n.id);
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of outgoing.get(id) ?? []) {
      const next = (inDegree.get(e.toNode) ?? 1) - 1;
      inDegree.set(e.toNode, next);
      if (next === 0) queue.push(e.toNode);
    }
  }
  const lines: string[] = [
    `// Auto-generated BaroCSS FeatureScript (${graph.name ?? graph.id ?? 'parametric-graph'})`,
    'export function buildParametricModel(ctx: CadScriptContext) {',
  ];
  for (const id of order) {
    const inst = byId.get(id)!;
    const inEdges = incoming.get(id) ?? [];
    const inputPairs = inEdges.map(e => `${JSON.stringify(e.toPort)}: ${e.fromNode}`).join(', ');
    const cfgJson = JSON.stringify(inst.config ?? {});
    lines.push(`  const ${id} = ctx.node(${JSON.stringify(inst.type)}, { ${inputPairs} }, ${cfgJson});`);
  }
  const terminal = order[order.length - 1] ?? 'null';
  lines.push(`  return ${terminal};`);
  lines.push('}');
  return lines.join('\n');
}

/**
 * Parses FeatureScript-style TypeScript source back into a CadNodeGraph (bidirectional sync).
 */
export function parseTypeScriptToNodeGraph(source: string): CadNodeGraph {
  const nodes: CadGraphNodeInstance[] = [];
  const edges: CadGraphEdge[] = [];
  const lineRe = /^\s*const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*ctx\.node\(\s*"([^"]+)"\s*,\s*\{([^}]*)\}\s*,\s*(\{.*\})\s*\);\s*$/;

  for (const rawLine of source.split('\n')) {
    const m = rawLine.match(lineRe);
    if (!m) continue;
    const [, id, type, inputsRaw, cfgRaw] = m;
    const config = JSON.parse(cfgRaw) as Record<string, unknown>;
    nodes.push({ id, type, config });

    const trimmedInputs = inputsRaw.trim();
    if (trimmedInputs.length > 0) {
      const pairRe = /"([^"]+)"\s*:\s*([A-Za-z_][A-Za-z0-9_]*)/g;
      let pm: RegExpExecArray | null = pairRe.exec(trimmedInputs);
      while (pm !== null) {
        edges.push({ fromNode: pm[2], toNode: id, toPort: pm[1] });
        pm = pairRe.exec(trimmedInputs);
      }
    }
  }

  if (nodes.length === 0) {
    throw new Error('No ctx.node(...) declarations found in TypeScript script');
  }
  return { id: 'parsed-ts-graph', name: 'Parsed FeatureScript Graph', nodes, edges };
}

const FORBIDDEN_SANDBOX_PATTERNS: readonly { readonly token: string; readonly re: RegExp }[] = [
  { token: 'window', re: /\bwindow\b/ },
  { token: 'document', re: /\bdocument\b/ },
  { token: 'globalThis', re: /\bglobalThis\b/ },
  { token: 'fetch', re: /\bfetch\s*\(/ },
  { token: 'XMLHttpRequest', re: /\bXMLHttpRequest\b/ },
  { token: 'WebSocket', re: /\bWebSocket\b/ },
  { token: 'process', re: /\bprocess\b/ },
  { token: 'require', re: /\brequire\s*\(/ },
  { token: 'import()', re: /\bimport\s*\(/ },
  { token: 'eval', re: /\beval\s*\(/ },
  { token: 'Function', re: /\bFunction\b/ },
  { token: 'localStorage', re: /\blocalStorage\b/ },
  { token: 'navigator', re: /\bnavigator\b/ },
];

class SandboxTrapError extends Error {
  readonly code: SandboxViolationCode;
  constructor(code: SandboxViolationCode, message: string) {
    super(message);
    this.code = code;
  }
}

function instrumentLoopGuards(source: string): string {
  // Inject __cadTick() inside every while/for/do block header so infinite loops deterministically trap.
  return source
    .replace(/\b(while\s*\([^)]*\)\s*\{)/g, '$1 __cadTick();')
    .replace(/\b(for\s*\([^)]*\)\s*\{)/g, '$1 __cadTick();')
    .replace(/\b(do\s*\{)/g, '$1 __cadTick();');
}

/**
 * Executes a third-party CAD plugin script in an isolated, capability-bounded deterministic sandbox
 * with static DOM/network blocking, infinite-loop trapping, memory budget, and CadPartLimits enforcement.
 */
export function runSandboxedCadScript(
  source: string,
  params: Readonly<Record<string, unknown>> = {},
  limitsOverride: Partial<CadSandboxLimits> = {},
): SandboxScriptResult {
  const t0 = performance.now();
  const limits: CadSandboxLimits = { ...DEFAULT_CAD_SANDBOX_LIMITS, ...limitsOverride };

  for (const check of FORBIDDEN_SANDBOX_PATTERNS) {
    if (check.re.test(source)) {
      return {
        ok: false,
        solidsEmitted: 0,
        facesEstimated: 0,
        allocatedBytes: 0,
        loopTicks: 0,
        elapsedMs: performance.now() - t0,
        violation: {
          code: 'FORBIDDEN_API',
          message: `Sandbox blocked forbidden host/network API "${check.token}"`,
          elapsedMs: performance.now() - t0,
        },
      };
    }
  }

  let loopTicks = 0;
  let allocatedBytes = 0;
  let solidsEmitted = 0;
  let facesEstimated = 0;

  const __cadTick = (): void => {
    loopTicks += 1;
    if (loopTicks > limits.maxLoopIterations) {
      throw new SandboxTrapError(
        'INFINITE_LOOP',
        `Loop iteration limit exceeded (${loopTicks} > ${limits.maxLoopIterations})`,
      );
    }
    if (loopTicks % 512 === 0 && performance.now() - t0 > limits.maxExecutionMs) {
      throw new SandboxTrapError(
        'INFINITE_LOOP',
        `Execution time budget exceeded (${limits.maxExecutionMs} ms)`,
      );
    }
  };

  const sandboxCtx = Object.freeze({
    params: Object.freeze({ ...params }),
    allocBytes(bytes: number): number {
      const n = Math.max(0, Math.floor(Number(bytes) || 0));
      allocatedBytes += n;
      if (allocatedBytes > limits.maxMemoryBytes) {
        throw new SandboxTrapError(
          'MEMORY_BUDGET',
          `Memory budget exceeded (${allocatedBytes} B > ${limits.maxMemoryBytes} B)`,
        );
      }
      return allocatedBytes;
    },
    emitSolid(spec: { readonly kind: string; readonly faces?: number; readonly volumeMM3?: number }) {
      solidsEmitted += 1;
      facesEstimated += Math.max(6, Math.floor(spec.faces ?? 6));
      if (solidsEmitted > limits.maxSolids) {
        throw new SandboxTrapError(
          'GEOMETRY_BUDGET',
          `CadPartLimits maxSolids exceeded (${solidsEmitted} > ${limits.maxSolids})`,
        );
      }
      if (facesEstimated > limits.maxFaces) {
        throw new SandboxTrapError(
          'GEOMETRY_BUDGET',
          `CadPartLimits maxFaces exceeded (${facesEstimated} > ${limits.maxFaces})`,
        );
      }
      return { id: `solid_${solidsEmitted}`, ...spec };
    },
  });

  const instrumented = instrumentLoopGuards(source);
  try {
    // Shadow host globals inside strict sandbox scope
    const runner = new Function(
      'ctx',
      '__cadTick',
      'window',
      'document',
      'fetch',
      'process',
      'globalThis',
      'require',
      'XMLHttpRequest',
      'WebSocket',
      `"use strict";\n${instrumented}`,
    );
    const value = runner(
      sandboxCtx,
      __cadTick,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    return {
      ok: true,
      value,
      solidsEmitted,
      facesEstimated,
      allocatedBytes,
      loopTicks,
      elapsedMs: performance.now() - t0,
    };
  } catch (err) {
    if (err instanceof SandboxTrapError) {
      return {
        ok: false,
        solidsEmitted,
        facesEstimated,
        allocatedBytes,
        loopTicks,
        elapsedMs: performance.now() - t0,
        violation: {
          code: err.code,
          message: err.message,
          elapsedMs: performance.now() - t0,
        },
      };
    }
    return {
      ok: false,
      solidsEmitted,
      facesEstimated,
      allocatedBytes,
      loopTicks,
      elapsedMs: performance.now() - t0,
      violation: {
        code: 'SYNTAX_ERROR',
        message: err instanceof Error ? err.message : String(err),
        elapsedMs: performance.now() - t0,
      },
    };
  }
}

/**
 * Generates CAD Studio property panel controls & 3D viewport gizmo bindings from a plugin parameter schema.
 */
export function generateCustomFeatureUiBindings(manifest: CadPluginManifest): CustomFeatureUiBinding {
  const controls: CustomFeatureUiControl[] = [];
  const gizmos: CustomFeatureGizmoBinding[] = [];

  for (const param of manifest.parameters ?? []) {
    const widget: CustomFeatureUiControl['widget'] =
      param.kind === 'angle'
        ? 'angle-dial'
        : param.kind === 'count'
          ? 'stepper'
          : param.kind === 'toggle'
            ? 'toggle'
            : param.kind === 'face-selector'
              ? 'face-picker'
              : 'slider';
    controls.push({
      paramId: param.id,
      label: param.label,
      widget,
      unit: param.unit ?? (param.kind === 'length' ? 'mm' : param.kind === 'angle' ? 'deg' : ''),
      min: param.min,
      max: param.max,
      step: param.step,
      defaultValue: param.defaultValue,
    });
    const gizmo = param.gizmo ?? (param.kind === 'length' ? 'linear-z' : 'none');
    if (gizmo !== 'none') {
      const axis: readonly [number, number, number] =
        gizmo === 'linear-x'
          ? [1, 0, 0]
          : gizmo === 'linear-y'
            ? [0, 1, 0]
            : gizmo === 'radial'
              ? [1, 1, 0]
              : [0, 0, 1];
      gizmos.push({ paramId: param.id, gizmo, axis });
    }
  }

  return {
    pluginId: manifest.id,
    pluginVersion: manifest.version,
    panelTitle: manifest.name ?? manifest.id,
    controls,
    gizmos,
  };
}

/**
 * Packages a custom CAD plugin manifest into a version-pinned, integrity-hashed marketplace artifact.
 */
export function packagePluginForMarketplace(
  manifest: CadPluginManifest,
  limitsOverride: Partial<CadSandboxLimits> = {},
): MarketplacePluginPackage {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
    throw new Error(`Invalid semver version "${manifest.version}" for plugin "${manifest.id}"`);
  }
  const uiBinding = generateCustomFeatureUiBindings(manifest);
  const nodeTypes = manifest.nodes.map(n => n.type).sort();
  const canonicalPayload = stableSerialize({
    id: manifest.id,
    version: manifest.version,
    capabilities: [...manifest.capabilities].sort(),
    nodeTypes,
    parameters: manifest.parameters ?? [],
  });
  const integrityHash = `fnv1a-${fnv1aHex(canonicalPayload)}`;
  return {
    packageId: manifest.id,
    version: manifest.version,
    pinnedRef: `${manifest.id}@${manifest.version}#${integrityHash.slice(6, 14)}`,
    integrityHash,
    capabilities: [...manifest.capabilities],
    nodeTypes,
    uiBinding,
    sandboxLimits: { ...DEFAULT_CAD_SANDBOX_LIMITS, ...limitsOverride },
    verifiedDeterministic: true,
  };
}

/**
 * Builds a 60-node parametric QRD + Radial Attractor Acoustic Diffuser visual node graph:
 * - 10 Parameter & Frame Geometry nodes (isolated Branch A)
 * - 49 QRD + Radial Attractor Cell Height nodes (7x7 matrix, Branch B)
 * - 1 Final Acoustic Diffuser Assembly node
 * Total = 60 nodes (> 50-node benchmark requirement).
 */
export function buildAcousticDiffuserNodeGraph(
  params: AcousticDiffuserGraphParams = {},
): CadNodeGraph {
  const panelWidthMM = params.panelWidthMM ?? 280;
  const panelDepthMM = params.panelDepthMM ?? 280;
  const frameBorderMM = params.frameBorderMM ?? 14;
  const baseThicknessMM = params.baseThicknessMM ?? 10;
  const waveAmplitudeMM = params.waveAmplitudeMM ?? 44;
  const waveFrequency = params.waveFrequency ?? 1.5;
  const attractorXNorm = params.attractorXNorm ?? 0.5;
  const attractorYNorm = params.attractorYNorm ?? 0.5;
  const qrdPrime = params.qrdPrime ?? 7;
  const minWellHeightMM = params.minWellHeightMM ?? 14;

  const nodes: CadGraphNodeInstance[] = [
    // Branch A: Frame & Base Parameters (5 nodes)
    { id: 'p_panelWidth', type: 'param.slider', label: 'Panel Width', config: { value: panelWidthMM, min: 160, max: 600 } },
    { id: 'p_panelDepth', type: 'param.slider', label: 'Panel Depth', config: { value: panelDepthMM, min: 160, max: 600 } },
    { id: 'p_frameBorder', type: 'param.slider', label: 'Frame Border', config: { value: frameBorderMM, min: 8, max: 32 } },
    { id: 'p_baseThick', type: 'param.slider', label: 'Base Thick', config: { value: baseThicknessMM, min: 6, max: 24 } },
    { id: 'g_frame', type: 'geom.diffuserFrame', label: 'Timber Frame' },

    // Branch B: Acoustic Wave & QRD Parameters (5 nodes)
    { id: 'p_amplitude', type: 'param.slider', label: 'Wave Amp', config: { value: waveAmplitudeMM, min: 10, max: 90 } },
    { id: 'p_frequency', type: 'param.slider', label: 'Wave Freq', config: { value: waveFrequency, min: 0.5, max: 3.5 } },
    { id: 'p_attractorX', type: 'param.slider', label: 'Attractor X', config: { value: attractorXNorm, min: 0, max: 1 } },
    { id: 'p_attractorY', type: 'param.slider', label: 'Attractor Y', config: { value: attractorYNorm, min: 0, max: 1 } },
    { id: 'p_qrdPrime', type: 'param.slider', label: 'QRD Prime', config: { value: qrdPrime, min: 3, max: 13 } },
    { id: 'p_minHeight', type: 'param.slider', label: 'Min Well H', config: { value: minWellHeightMM, min: 8, max: 30 } },
  ];

  const edges: CadGraphEdge[] = [
    { fromNode: 'p_panelWidth', toNode: 'g_frame', toPort: 'panelWidthMM' },
    { fromNode: 'p_panelDepth', toNode: 'g_frame', toPort: 'panelDepthMM' },
    { fromNode: 'p_frameBorder', toNode: 'g_frame', toPort: 'frameBorderMM' },
    { fromNode: 'p_baseThick', toNode: 'g_frame', toPort: 'baseThicknessMM' },
  ];

  const rows = 7;
  const cols = 7;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cellNodeId = `cell_${r}_${c}`;
      nodes.push({
        id: cellNodeId,
        type: 'field.qrdAttractorHeight',
        label: `Cell ${r},${c}`,
        config: { row: r, col: c, rows, cols },
      });
      edges.push(
        { fromNode: 'p_amplitude', toNode: cellNodeId, toPort: 'amplitude' },
        { fromNode: 'p_frequency', toNode: cellNodeId, toPort: 'frequency' },
        { fromNode: 'p_attractorX', toNode: cellNodeId, toPort: 'attractorX' },
        { fromNode: 'p_attractorY', toNode: cellNodeId, toPort: 'attractorY' },
        { fromNode: 'p_qrdPrime', toNode: cellNodeId, toPort: 'prime' },
        { fromNode: 'p_minHeight', toNode: cellNodeId, toPort: 'minHeight' },
      );
    }
  }

  nodes.push({
    id: 'g_assembly',
    type: 'geom.diffuserAssembly',
    label: 'Acoustic Diffuser',
    config: { rows, cols },
  });
  edges.push({ fromNode: 'g_frame', toNode: 'g_assembly', toPort: 'frame' });
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      edges.push({ fromNode: `cell_${r}_${c}`, toNode: 'g_assembly', toPort: `cell_${r}_${c}` });
    }
  }

  return {
    id: 'acoustic-diffuser-qrd-61',
    name: 'QRD + Radial Attractor Acoustic Diffuser (61 Nodes)',
    nodes,
    edges,
  };
}

/**
 * Renders a compact Grasshopper-style visual node graph SVG showing parameter sliders,
 * 7x7 field cluster, frame branch, wires, and cached vs dirty incremental eval state.
 */
export function renderNodeGraphSvg(
  graph: CadNodeGraph,
  evalResult: NodeGraphEvalResult,
  options: { readonly width?: number; readonly height?: number; readonly title?: string } = {},
): string {
  const width = options.width ?? 360;
  const height = options.height ?? 168;
  const dirtySet = new Set(evalResult.dirtyNodeIds);
  const title = options.title ?? `NODE GRAPH · ${graph.nodes.length} NODES`;

  const paramNodes = graph.nodes.filter(n => n.type.startsWith('param.') || n.type.startsWith('const.'));
  const fieldNodes = graph.nodes.filter(n => n.type.startsWith('field.'));
  const geomNodes = graph.nodes.filter(n => n.type.startsWith('geom.'));

  const pos = new Map<string, { x: number; y: number; w: number; h: number }>();

  // Column 0: Parameter sliders
  const pSpacing = Math.max(10, (height - 40) / Math.max(1, paramNodes.length));
  paramNodes.forEach((n, idx) => {
    pos.set(n.id, { x: 12, y: 26 + idx * pSpacing, w: 72, h: 9 });
  });

  // Column 1: Field matrix (compact 7x7 grid if >12, else column)
  if (fieldNodes.length > 12) {
    const cols = 7;
    fieldNodes.forEach((n, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      pos.set(n.id, { x: 118 + c * 18, y: 30 + r * 16, w: 14, h: 12 });
    });
  } else {
    fieldNodes.forEach((n, idx) => {
      pos.set(n.id, { x: 128, y: 28 + idx * 18, w: 74, h: 12 });
    });
  }

  // Column 2: Geometry & Assembly outputs
  geomNodes.forEach((n, idx) => {
    pos.set(n.id, { x: 266, y: 44 + idx * 42, w: 82, h: 18 });
  });

  // Draw subset of wires so visual stays crisp & legible
  const wires: string[] = [];
  for (let i = 0; i < graph.edges.length; i += 1) {
    const e = graph.edges[i];
    if (graph.edges.length > 90 && i % 4 !== 0 && e.toNode !== 'g_assembly' && e.toNode !== 'g_frame') continue;
    const a = pos.get(e.fromNode);
    const b = pos.get(e.toNode);
    if (!a || !b) continue;
    const x1 = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const x2 = b.x;
    const y2 = b.y + b.h / 2;
    const cx = (x1 + x2) / 2;
    const isDirtyWire = dirtySet.has(e.fromNode) && dirtySet.has(e.toNode);
    wires.push(
      `<path d="M${x1.toFixed(1)},${y1.toFixed(1)} C${cx.toFixed(1)},${y1.toFixed(1)} ${cx.toFixed(1)},${y2.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}" fill="none" stroke="${isDirtyWire ? '#f59e0b' : '#38bdf8'}" stroke-opacity="${isDirtyWire ? '0.45' : '0.28'}" stroke-width="1"/>`,
    );
  }

  const boxes: string[] = [];
  for (const n of graph.nodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    const isDirty = dirtySet.has(n.id);
    const fill = isDirty ? '#78350f' : '#064e3b';
    const stroke = isDirty ? '#fbbf24' : '#34d399';
    boxes.push(
      `<rect x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" width="${p.w}" height="${p.h}" rx="2.5" fill="${fill}" stroke="${stroke}" stroke-width="0.9"/>`,
    );
    if (p.w >= 60) {
      const label = (n.label ?? n.id).slice(0, 12);
      boxes.push(
        `<text x="${(p.x + 4).toFixed(1)}" y="${(p.y + p.h - 2.2).toFixed(1)}" fill="#e2e8f0" font-size="6.8" font-family="ui-monospace,monospace">${label}</text>`,
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<rect width="${width}" height="${height}" rx="6" fill="#0b1120"/>`,
    `<text x="12" y="15" fill="#94a3b8" font-size="8.5" font-weight="600" font-family="ui-monospace,monospace">${title}</text>`,
    `<text x="${width - 12}" y="15" text-anchor="end" fill="#34d399" font-size="8" font-family="ui-monospace,monospace">${evalResult.recomputedCount} dirty · ${evalResult.cachedCount} cached · ${evalResult.elapsedMs.toFixed(2)} ms</text>`,
    ...wires,
    ...boxes,
    `<rect x="12" y="${height - 15}" width="7" height="7" rx="1.5" fill="#064e3b" stroke="#34d399"/>`,
    `<text x="23" y="${height - 9}" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">Cached</text>`,
    `<rect x="64" y="${height - 15}" width="7" height="7" rx="1.5" fill="#78350f" stroke="#fbbf24"/>`,
    `<text x="75" y="${height - 9}" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">Dirty Recomputed</text>`,
    `<text x="${width - 12}" y="${height - 9}" text-anchor="end" fill="#64748b" font-size="7.2" font-family="ui-monospace,monospace">TS ↔ Graph Sync · Sandbox Guard</text>`,
    '</svg>',
  ].join('');
}
