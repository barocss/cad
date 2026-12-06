import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  type Brep,
  type NonManifoldMode,
} from '@barocss/cad';
import type { BodyRef, ModelNode, StudioDoc } from '../doc/types';
import { evaluateDoc, partBreps } from '../engine/evaluate';

export type StudioNonManifoldScene = 'edge-touch-blocks' | 'edge-touch-bridged' | 'vertex-touch-blocks';

export interface StudioNonManifoldConfig {
  readonly scene: StudioNonManifoldScene;
  readonly mode: NonManifoldMode;
}

export interface StudioNonManifoldReadout {
  readonly scene: StudioNonManifoldScene;
  readonly label: string;
  readonly mode: NonManifoldMode;
  readonly qualified: boolean;
  readonly viewportBodyCount: number;
  readonly viewportVolumeMM3: number;
  readonly kernelModeSummary: string;
  readonly keepEdgeUses: number;
  readonly keepMultiDiscVertices: number;
  readonly keepBodyKind: string;
  readonly splitBodyCount: number;
  readonly splitStrictValid: boolean;
  readonly bridgeRecoveredSolid: boolean;
  readonly bridgeVolumeMM3: number;
  readonly stepLumpCount: number;
  readonly stepHasLossNote: boolean;
}

export interface StudioNonManifoldAuditResult {
  readonly edgeSplitBodies: number;
  readonly edgeKeepEdgeUses: number;
  readonly vertexKeepDiscs: number;
  readonly bridgeRecoveredVolMM3: number;
  readonly selfUnionVolMM3: number;
  readonly stepLumps: number;
  readonly stepLossNote: boolean;
  readonly docIntact: boolean;
}

const DEFAULT_CONFIG: StudioNonManifoldConfig = {
  scene: 'edge-touch-blocks',
  mode: 'keep',
};

const ref = (node: number): BodyRef => ({ node, side: 'solid' });

function makeKernelBox(x: number, y: number, z: number, w: number, d: number, h: number): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, z], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [x, y],
        max: [x + w, y + d],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: h },
    ],
  }).outputs[0].brep;
}

/**
 * Build interactive real 3D Studio scenes for #9 non-manifold & multi-result Booleans:
 * - `edge-touch-blocks`: Two 20x20x20 mm blocks with thru-bores touching along a shared 20 mm vertical edge.
 * - `edge-touch-bridged`: Same edge-touching blocks united with a 20x20x20 mm central bridge recovering 1 strict manifold solid.
 * - `vertex-touch-blocks`: Two 20x20x20 mm blocks touching diagonally at a single shared vertex (20, 20, 20).
 */
export function buildNonManifoldDemoDoc(input?: Partial<StudioNonManifoldConfig>): StudioDoc {
  const cfg: StudioNonManifoldConfig = {
    scene: input?.scene ?? DEFAULT_CONFIG.scene,
    mode: input?.mode ?? DEFAULT_CONFIG.mode,
  };
  const sceneCode = cfg.scene === 'edge-touch-blocks' ? 0 : cfg.scene === 'edge-touch-bridged' ? 1 : 2;
  const modeCode = cfg.mode === 'refuse' ? 0 : cfg.mode === 'split' ? 1 : 2;
  const params = {
    nonManifoldDemo: 1,
    nonManifoldScene: sceneCode,
    nonManifoldMode: modeCode,
  };

  let nodes: ModelNode[];
  let outputs: Record<string, BodyRef>;

  if (cfg.scene === 'edge-touch-blocks') {
    nodes = [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
      { id: 'n2', kind: 'sketch', profile: 'circle', center: [10, 10], radius: 5 },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 24 },
      { id: 'n4', kind: 'translate', parent: ref(3), offset: [0, 0, -2] },
      { id: 'n5', kind: 'difference', parent: ref(1), tool: ref(4) },
      { id: 'n6', kind: 'sketch', profile: 'rectangle', min: [20, 20], max: [40, 40] },
      { id: 'n7', kind: 'extrude', sketch: 6, height: 20 },
      { id: 'n8', kind: 'sketch', profile: 'circle', center: [30, 30], radius: 5 },
      { id: 'n9', kind: 'extrude', sketch: 8, height: 24 },
      { id: 'n10', kind: 'translate', parent: ref(9), offset: [0, 0, -2] },
      { id: 'n11', kind: 'difference', parent: ref(7), tool: ref(10) },
      { id: 'n12', kind: 'union', left: ref(5), right: ref(11) },
    ];
    outputs = { b12: ref(12) };
  } else if (cfg.scene === 'edge-touch-bridged') {
    nodes = [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [20, 20], max: [40, 40] },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 20 },
      { id: 'n4', kind: 'union', left: ref(1), right: ref(3) },
      { id: 'n5', kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 30] },
      { id: 'n6', kind: 'extrude', sketch: 5, height: 20 },
      { id: 'n7', kind: 'union', left: ref(4), right: ref(6) },
      { id: 'n8', kind: 'sketch', profile: 'circle', center: [20, 20], radius: 6 },
      { id: 'n9', kind: 'extrude', sketch: 8, height: 24 },
      { id: 'n10', kind: 'translate', parent: ref(9), offset: [0, 0, -2] },
      { id: 'n11', kind: 'difference', parent: ref(7), tool: ref(10) },
    ];
    outputs = { b11: ref(11) };
  } else {
    nodes = [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [20, 20], max: [40, 40] },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 20 },
      { id: 'n4', kind: 'translate', parent: ref(3), offset: [0, 0, 20] },
      { id: 'n5', kind: 'union', left: ref(1), right: ref(4) },
    ];
    outputs = { b5: ref(5) };
  }

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: nodes.length,
    units: 'mm',
    parameters: params,
    nodes,
    outputs,
  };
}

export function readNonManifoldDemoConfig(doc: StudioDoc): StudioNonManifoldConfig | null {
  if (doc.parameters?.nonManifoldDemo !== 1) return null;
  const sc = doc.parameters.nonManifoldScene;
  const scene: StudioNonManifoldScene = sc === 1 ? 'edge-touch-bridged' : sc === 2 ? 'vertex-touch-blocks' : 'edge-touch-blocks';
  const mc = doc.parameters.nonManifoldMode;
  const mode: NonManifoldMode = mc === 0 ? 'refuse' : mc === 1 ? 'split' : 'keep';
  return { scene, mode };
}

/**
 * Evaluate the live 3D Studio document alongside exact kernel non-manifold `'split'` / `'keep'`
 * topology, bridge manifold recovery, and STEP multi-lump export qualification.
 */
export function qualifyStudioNonManifoldDoc(doc: StudioDoc): StudioNonManifoldReadout | null {
  const cfg = readNonManifoldDemoConfig(doc);
  if (!cfg) return null;

  const ev = evaluateDoc(doc, 1);
  const breps = partBreps(doc);
  const viewportBodyCount = breps.reduce((acc, item) => acc + item.brep.bodies.length, 0);
  const viewportVolumeMM3 = breps.reduce((acc, item) => acc + brepMassProperties(item.brep, 1).volume, 0);

  // Run exact kernel comparison on the active contact geometry (edge-touch vs vertex-touch)
  const bA = makeKernelBox(0, 0, 0, 20, 20, 20);
  const bB = cfg.scene === 'vertex-touch-blocks'
    ? makeKernelBox(20, 20, 20, 20, 20, 20)
    : makeKernelBox(20, 20, 0, 20, 20, 20);

  const splitBrep = booleanAnalytic(bA, bB, 'union', { nonManifold: 'split' });
  const splitStrictValid = checkBrep(splitBrep, { strict: true }).valid;
  const keepBrep = booleanAnalytic(bA, bB, 'union', { nonManifold: 'keep' });
  const keepChk = checkBrep(keepBrep, { allowNonManifold: true });

  // General-body Boolean recovery with central bridge [10, 30] x [10, 30] x [0, 20] -> vol = 20000 mm^3
  const bridge = makeKernelBox(10, 10, 0, 20, 20, 20);
  const recovered = cfg.scene === 'vertex-touch-blocks'
    ? splitBrep
    : booleanAnalytic(keepBrep, bridge, 'union', { nonManifold: 'refuse' });
  const bridgeRecoveredSolid = recovered.bodies.every(b => b.kind === 'solid') && checkBrep(recovered, { strict: true }).valid;
  const bridgeVolumeMM3 = brepMassProperties(recovered, 1).volume;

  const stepText = exportStep(keepBrep, { name: 'studio-general' });
  const stepLumpCount = (stepText.match(/=\s*MANIFOLD_SOLID_BREP\(/g) ?? []).length;
  const stepHasLossNote = stepText.includes('non-manifold general body');

  const label =
    cfg.scene === 'edge-touch-blocks'
      ? 'Edge-Touch Dual Bore Blocks'
      : cfg.scene === 'edge-touch-bridged'
        ? 'General Body + Bridge Recovery'
        : 'Vertex-Touch Diagonal Blocks';

  const kernelModeSummary =
    cfg.mode === 'keep'
      ? `keep -> 1 general body (${keepBrep.shells.length} shells, maxEdgeUses=${keepChk.nonManifold?.maxEdgeUses ?? 2}, multiDiscV=${keepChk.nonManifold?.multiDiscVertexCount ?? 0})`
      : cfg.mode === 'split'
        ? `split -> ${splitBrep.bodies.length} strict solids (vol ${brepMassProperties(splitBrep, 1).volume.toFixed(0)} mm³)`
        : 'refuse -> strict manifold gate (default RB behavior)';

  return {
    scene: cfg.scene,
    label,
    mode: cfg.mode,
    qualified: ev.ok && splitStrictValid && keepChk.valid && bridgeRecoveredSolid && stepLumpCount === 2 && stepHasLossNote,
    viewportBodyCount,
    viewportVolumeMM3,
    kernelModeSummary,
    keepEdgeUses: keepChk.nonManifold?.maxEdgeUses ?? 0,
    keepMultiDiscVertices: keepChk.nonManifold?.multiDiscVertexCount ?? 0,
    keepBodyKind: keepBrep.bodies[0]?.kind ?? 'unknown',
    splitBodyCount: splitBrep.bodies.length,
    splitStrictValid,
    bridgeRecoveredSolid,
    bridgeVolumeMM3,
    stepLumpCount,
    stepHasLossNote,
  };
}

/**
 * Non-mutating comprehensive #9 audit probe for live CAD Studio.
 */
export function runStudioNonManifoldAudit(doc: StudioDoc): StudioNonManifoldAuditResult {
  const before = JSON.stringify(doc);
  const c0 = makeKernelBox(0, 0, 0, 1, 1, 1);
  const cEdge = makeKernelBox(1, 1, 0, 1, 1, 1);
  const cVert = makeKernelBox(1, 1, 1, 1, 1, 1);
  const bridge = makeKernelBox(0.5, 0.5, 0, 1, 1, 1);

  const eSplit = booleanAnalytic(c0, cEdge, 'union', { nonManifold: 'split' });
  const eKeep = booleanAnalytic(c0, cEdge, 'union', { nonManifold: 'keep' });
  const vKeep = booleanAnalytic(c0, cVert, 'union', { nonManifold: 'keep' });
  const recovered = booleanAnalytic(eKeep, bridge, 'union', { nonManifold: 'refuse' });
  const selfU = booleanAnalytic(c0, c0, 'union');
  const stepText = exportStep(eKeep, { name: 'audit-general' });

  return {
    edgeSplitBodies: eSplit.bodies.length,
    edgeKeepEdgeUses: checkBrep(eKeep, { allowNonManifold: true }).nonManifold?.maxEdgeUses ?? 0,
    vertexKeepDiscs: checkBrep(vKeep, { allowNonManifold: true }).nonManifold?.maxVertexDiscs ?? 0,
    bridgeRecoveredVolMM3: brepMassProperties(recovered, 1).volume,
    selfUnionVolMM3: brepMassProperties(selfU, 1).volume,
    stepLumps: (stepText.match(/=\s*MANIFOLD_SOLID_BREP\(/g) ?? []).length,
    stepLossNote: stepText.includes('non-manifold general body'),
    docIntact: JSON.stringify(doc) === before,
  };
}
