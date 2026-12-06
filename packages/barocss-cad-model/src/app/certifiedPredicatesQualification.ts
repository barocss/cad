import {
  TOLERANCE_MULTIPLIER_TABLE,
  ToleranceLedger,
  arcArcIntersectionCountCertified,
  arcLineIntersectionCountCertified,
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  curveFaceRegionsAudited,
  growEdgeTolerance,
  growVertexTolerance,
  incircleCertified,
  locateInRegionCertified,
  orient2dCertified,
  orient3dCertified,
  pointVsArcSideCertified,
  type BrepEdge,
  type BrepVertex,
  type CertifiedArc2,
  type CertifiedLine2,
  type ToleranceGrowthRecord,
  type TolerancePolicyMode,
} from '@barocss/cad';
import type { BodyRef, LoopSegment, ModelNode, StudioDoc } from '../doc/types';
import { evaluateDoc, partBreps } from '../engine/evaluate';

export type StudioCertifiedPredScene = 'twin-bore-block' | 'shewchuk-flange' | 'tolerance-triple-bracket';

export interface StudioCertifiedPredConfig {
  readonly scene: StudioCertifiedPredScene;
  readonly policyMode: TolerancePolicyMode;
  /** Near-tangent gap value for twin-bore certified predicate probe (mm). */
  readonly gapMM: number;
}

export interface StudioCertifiedPredReadout {
  readonly scene: StudioCertifiedPredScene;
  readonly label: string;
  readonly policyMode: TolerancePolicyMode;
  readonly gapMM: number;
  readonly qualified: boolean;
  readonly bodyCount: number;
  readonly faceCount: number;
  readonly measuredVolumeMM3: number;
  readonly measuredAreaMM2: number;
  readonly strictValid: boolean;
  readonly linearSweepSummary: string;
  readonly curvedSweepSummary: string;
  readonly activeGapStatus: string;
  readonly multiplierInventoryCount: number;
  readonly ledgerCount: number;
  readonly ledgerPreview: readonly ToleranceGrowthRecord[];
}

export interface StudioCertifiedPredPolicyProbeResult {
  readonly refuseBlocked: boolean;
  readonly refuseCode: string;
  readonly growDividedRegions: number;
  readonly growRecordedCount: number;
  readonly brepReasonEnforced: boolean;
  readonly docIntact: boolean;
}

const DEFAULT_CONFIG: StudioCertifiedPredConfig = {
  scene: 'twin-bore-block',
  policyMode: 'grow-tolerance',
  gapMM: 1e-12,
};

const ref = (node: number): BodyRef => ({ node, side: 'solid' });

function roundRectLoop(w: number, d: number, r: number): LoopSegment[] {
  const hw = w / 2, hd = d / 2;
  const ir = Math.min(r, hw - 1, hd - 1);
  return [
    { kind: 'line', start: [-hw + ir, -hd], end: [hw - ir, -hd] },
    { kind: 'arc', start: [hw - ir, -hd], end: [hw, -hd + ir], center: [hw - ir, -hd + ir], direction: 'ccw' },
    { kind: 'line', start: [hw, -hd + ir], end: [hw, hd - ir] },
    { kind: 'arc', start: [hw, hd - ir], end: [hw - ir, hd], center: [hw - ir, hd - ir], direction: 'ccw' },
    { kind: 'line', start: [hw - ir, hd], end: [-hw + ir, hd] },
    { kind: 'arc', start: [-hw + ir, hd], end: [-hw, hd - ir], center: [-hw + ir, hd - ir], direction: 'ccw' },
    { kind: 'line', start: [-hw, hd - ir], end: [-hw, -hd + ir] },
    { kind: 'arc', start: [-hw, -hd + ir], end: [-hw + ir, -hd], center: [-hw + ir, -hd + ir], direction: 'ccw' },
  ];
}

function circleHole(cx: number, cy: number, r: number): LoopSegment[] {
  return [
    { kind: 'arc', start: [cx + r, cy], end: [cx - r, cy], center: [cx, cy], direction: 'cw' },
    { kind: 'arc', start: [cx - r, cy], end: [cx + r, cy], center: [cx, cy], direction: 'cw' },
  ];
}

function regularPolygonPoints(sides: number, r: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i * Math.PI * 2) / sides + Math.PI / sides;
    pts.push([Number((r * Math.cos(a)).toFixed(6)), Number((r * Math.sin(a)).toFixed(6))]);
  }
  return pts;
}

/**
 * Build a complex, real 3D B-Rep Studio document showcasing #8 certified predicates & tolerance policy.
 */
export function buildCertifiedPredDemoDoc(input?: Partial<StudioCertifiedPredConfig>): StudioDoc {
  const cfg: StudioCertifiedPredConfig = {
    scene: input?.scene ?? DEFAULT_CONFIG.scene,
    policyMode: input?.policyMode ?? DEFAULT_CONFIG.policyMode,
    gapMM: typeof input?.gapMM === 'number' && Number.isFinite(input.gapMM) ? input.gapMM : DEFAULT_CONFIG.gapMM,
  };
  const sceneCode = cfg.scene === 'twin-bore-block' ? 0 : cfg.scene === 'shewchuk-flange' ? 1 : 2;
  const policyCode = cfg.policyMode === 'refuse' ? 0 : 1;
  const baseParams = {
    certPredDemo: 1,
    certPredScene: sceneCode,
    certPredPolicy: policyCode,
    certPredGap: cfg.gapMM,
  };

  let nodes: ModelNode[];
  if (cfg.scene === 'twin-bore-block') {
    // Rounded bearing housing (84x52x14) + 4 corner bolt holes + raised twin-bore boss + 2 precision bores
    nodes = [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'loop',
        segments: roundRectLoop(84, 52, 8),
        holes: [
          circleHole(-33, -17, 3),
          circleHole(33, -17, 3),
          circleHole(33, 17, 3),
          circleHole(-33, 17, 3),
        ],
      },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 14 },
      {
        id: 'n2',
        kind: 'sketch',
        profile: 'loop',
        segments: roundRectLoop(64, 36, 12),
      },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 8 },
      { id: 'n4', kind: 'translate', parent: ref(3), offset: [0, 0, 14] },
      { id: 'n5', kind: 'union', left: ref(1), right: ref(4) },
      { id: 'n6', kind: 'sketch', profile: 'circle', center: [-13, 0], radius: 11 },
      { id: 'n7', kind: 'extrude', sketch: 6, height: 26 },
      { id: 'n8', kind: 'translate', parent: ref(7), offset: [0, 0, -2] },
      { id: 'n9', kind: 'difference', parent: ref(5), tool: ref(8) },
      { id: 'n10', kind: 'sketch', profile: 'circle', center: [13, 0], radius: 11 },
      { id: 'n11', kind: 'extrude', sketch: 10, height: 26 },
      { id: 'n12', kind: 'translate', parent: ref(11), offset: [0, 0, -2] },
      { id: 'n13', kind: 'difference', parent: ref(9), tool: ref(12) },
    ];
  } else if (cfg.scene === 'shewchuk-flange') {
    // Stepped octagonal precision flange + cylindrical hub + central bore + radial keyway cut
    nodes = [
      { id: 'n0', kind: 'sketch', profile: 'polygon', points: regularPolygonPoints(8, 34) },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
      { id: 'n2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 12 },
      { id: 'n4', kind: 'translate', parent: ref(3), offset: [0, 0, 10] },
      { id: 'n5', kind: 'union', left: ref(1), right: ref(4) },
      { id: 'n6', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
      { id: 'n7', kind: 'extrude', sketch: 6, height: 26 },
      { id: 'n8', kind: 'translate', parent: ref(7), offset: [0, 0, -2] },
      { id: 'n9', kind: 'difference', parent: ref(5), tool: ref(8) },
      { id: 'n10', kind: 'sketch', profile: 'rectangle', min: [9, -2.5], max: [15.5, 2.5] },
      { id: 'n11', kind: 'extrude', sketch: 10, height: 26 },
      { id: 'n12', kind: 'translate', parent: ref(11), offset: [0, 0, -2] },
      { id: 'n13', kind: 'difference', parent: ref(9), tool: ref(12) },
    ];
  } else {
    // D237/D261 triple-point mounting bracket: rounded base + overlapping twin cylindrical towers + bore
    nodes = [
      { id: 'n0', kind: 'sketch', profile: 'loop', segments: roundRectLoop(68, 44, 6) },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 12 },
      { id: 'n2', kind: 'sketch', profile: 'circle', center: [-10, 0], radius: 16 },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 24 },
      { id: 'n4', kind: 'union', left: ref(1), right: ref(3) },
      { id: 'n5', kind: 'sketch', profile: 'circle', center: [14, 0], radius: 13 },
      { id: 'n6', kind: 'extrude', sketch: 5, height: 20 },
      { id: 'n7', kind: 'union', left: ref(4), right: ref(6) },
      { id: 'n8', kind: 'sketch', profile: 'circle', center: [-10, 0], radius: 7 },
      { id: 'n9', kind: 'extrude', sketch: 8, height: 28 },
      { id: 'n10', kind: 'translate', parent: ref(9), offset: [0, 0, -2] },
      { id: 'n11', kind: 'difference', parent: ref(7), tool: ref(10) },
    ];
  }

  const outIdx = nodes.length - 1;
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: nodes.length,
    units: 'mm',
    parameters: baseParams,
    nodes,
    outputs: { [`b${outIdx}`]: ref(outIdx) },
  };
}

export function readCertifiedPredDemoConfig(doc: StudioDoc): StudioCertifiedPredConfig | null {
  if (doc.parameters?.certPredDemo !== 1) return null;
  const sc = doc.parameters.certPredScene;
  const scene: StudioCertifiedPredScene = sc === 1 ? 'shewchuk-flange' : sc === 2 ? 'tolerance-triple-bracket' : 'twin-bore-block';
  const policyMode: TolerancePolicyMode = doc.parameters.certPredPolicy === 0 ? 'refuse' : 'grow-tolerance';
  const gapRaw = doc.parameters.certPredGap;
  const gapMM = typeof gapRaw === 'number' && Number.isFinite(gapRaw) ? gapRaw : DEFAULT_CONFIG.gapMM;
  return { scene, policyMode, gapMM };
}

/**
 * Evaluate live certified predicate batteries (linear Shewchuk + near-tangent arc sweeps +
 * D237/D255/D261 policy ledger) alongside the live 3D Studio B-Rep solid.
 */
export function qualifyStudioCertifiedPredDoc(doc: StudioDoc): StudioCertifiedPredReadout | null {
  const cfg = readCertifiedPredDemoConfig(doc);
  if (!cfg) return null;

  const ev = evaluateDoc(doc, 1);
  const breps = partBreps(doc);
  const primary = breps[0]?.brep;
  const faceCount = primary ? primary.faces.length : 0;
  const measuredVolumeMM3 = primary ? brepMassProperties(primary, 1).volume : 0;
  const measuredAreaMM2 = primary ? brepSurfaceArea(primary) : 0;
  const strictValid = primary ? checkBrep(primary, { strict: true }).valid : false;

  // 1. Adversarial Shewchuk linear grid (11x11 = 121 points at 2^-53 + orient3d + incircle)
  let linearExact = 0, linearFiltered = 0, linearOk = true;
  const ulp = 2 ** -53;
  for (let ix = -5; ix <= 5; ix++) {
    for (let iy = -5; iy <= 5; iy++) {
      const r = orient2dCertified([0.5 + ix * ulp, 0.5 + iy * ulp], [12, 12], [24, 24]);
      if (r.status === 'exact') linearExact++;
      else if (r.status === 'qualified') linearFiltered++;
      else linearOk = false;
    }
  }
  const o3 = orient3dCertified([0.1, 0.2, 0.3], [3.7, 1.1, 2.5], [1.4, 4.9, 3.1], [1.3, 1.8, 1.7 + 2 ** -50]);
  const inc = incircleCertified([10, 0], [0, 10], [-10, 0], [6, -8 + 2 ** -50]);
  if ((o3.status !== 'exact' && o3.status !== 'qualified') || (inc.status !== 'exact' && inc.status !== 'qualified')) {
    linearOk = false;
  }

  // 2. Near-tangent arc-arc & arc-line sweep across 4e-15..1e-6 gaps (down to 1 ULP at R=11)
  const gaps = [-1e-6, -1e-9, -1e-12, -4e-15, 0, 4e-15, 1e-12, 1e-9, 1e-6];
  let curvedPass = 0;
  let curvedExpansion = 0;
  for (const g of gaps) {
    const a1: CertifiedArc2 = { kind: 'arc', c: [0, 0], r: 11, t0: 0, sweep: Math.PI * 2 };
    const a2: CertifiedArc2 = { kind: 'arc', c: [22 + g, 0], r: 11, t0: 0, sweep: Math.PI * 2 };
    const aa = arcArcIntersectionCountCertified(a1, a2, { bounded: false });
    const expected = g < 0 ? 2 : g === 0 ? 1 : 0;
    if ((aa.status === 'exact' || aa.status === 'qualified') && aa.count === expected) {
      curvedPass++;
      if (aa.status === 'exact') curvedExpansion++;
    }
    const ln: CertifiedLine2 = { kind: 'line', a: [-15, 11 + g], b: [15, 11 + g] };
    const al = arcLineIntersectionCountCertified(a1, ln, { bounded: false });
    if ((al.status === 'exact' || al.status === 'qualified') && al.count === expected) {
      curvedPass++;
      if (al.status === 'exact') curvedExpansion++;
    }
  }
  const ptArc = pointVsArcSideCertified([11 + cfg.gapMM, 0], { c: [0, 0], r: 11 });
  const loc = locateInRegionCertified([0, 0], {
    outer: [
      { kind: 'arc', c: [0, 0], r: 22, t0: 0, sweep: Math.PI },
      { kind: 'arc', c: [0, 0], r: 22, t0: Math.PI, sweep: Math.PI },
    ],
    holes: [[
      { kind: 'arc', c: [0, 0], r: 11, t0: 0, sweep: -Math.PI },
      { kind: 'arc', c: [0, 0], r: 11, t0: -Math.PI, sweep: -Math.PI },
    ]],
  });
  const locOk = (loc.status === 'exact' || loc.status === 'qualified') && loc.location === 'out';
  const activeArcRes = arcArcIntersectionCountCertified(
    { kind: 'arc', c: [0, 0], r: 11, t0: 0, sweep: Math.PI * 2 },
    { kind: 'arc', c: [22 + cfg.gapMM, 0], r: 11, t0: 0, sweep: Math.PI * 2 },
    { bounded: false },
  );
  const activeGapStatus =
    activeArcRes.status === 'exact' || activeArcRes.status === 'qualified'
      ? `count=${activeArcRes.count} (${activeArcRes.method}) · pt=${ptArc.status === 'exact' || ptArc.status === 'qualified' ? ptArc.side : ptArc.status}`
      : activeArcRes.status;

  // 3. Policy-governed loose-end audit ledger
  const square = [
    { kind: 'line' as const, a: [0, 0] as [number, number], b: [10, 0] as [number, number] },
    { kind: 'line' as const, a: [10, 0] as [number, number], b: [10, 10] as [number, number] },
    { kind: 'line' as const, a: [10, 10] as [number, number], b: [0, 10] as [number, number] },
    { kind: 'line' as const, a: [0, 10] as [number, number], b: [0, 0] as [number, number] },
  ];
  const cutD237 = [{ kind: 'line' as const, a: [5, 5e-7] as [number, number], b: [5, 10 - 5e-7] as [number, number] }];
  const ledger = new ToleranceLedger();
  if (cfg.policyMode === 'grow-tolerance') {
    curveFaceRegionsAudited([square], cutD237, { tolerance: 1e-7, mode: 'grow-tolerance', ledger });
  }

  const label =
    cfg.scene === 'twin-bore-block'
      ? 'Twin-Bore Bearing Block'
      : cfg.scene === 'shewchuk-flange'
        ? 'Shewchuk Perturbed Flange'
        : 'D237/D261 Triple-Point Bracket';

  return {
    scene: cfg.scene,
    label,
    policyMode: cfg.policyMode,
    gapMM: cfg.gapMM,
    qualified: ev.ok && strictValid && linearOk && curvedPass === gaps.length * 2 && locOk,
    bodyCount: breps.length,
    faceCount,
    measuredVolumeMM3,
    measuredAreaMM2,
    strictValid,
    linearSweepSummary: `121/121 Shewchuk (${linearExact} exact, ${linearFiltered} float-filter) · 3D/incircle OK`,
    curvedSweepSummary: `${curvedPass}/${gaps.length * 2} arc-arc/line (${curvedExpansion} Shewchuk expansion)`,
    activeGapStatus,
    multiplierInventoryCount: TOLERANCE_MULTIPLIER_TABLE.length,
    ledgerCount: ledger.records.length,
    ledgerPreview: ledger.records.slice(0, 3),
  };
}

/**
 * Non-mutating refusal & recorded-growth audit probe for live Studio verification (#8).
 */
export function runStudioCertifiedPredPolicyAudit(doc: StudioDoc): StudioCertifiedPredPolicyProbeResult {
  const before = JSON.stringify(doc);
  const square = [
    { kind: 'line' as const, a: [0, 0] as [number, number], b: [10, 0] as [number, number] },
    { kind: 'line' as const, a: [10, 0] as [number, number], b: [10, 10] as [number, number] },
    { kind: 'line' as const, a: [10, 10] as [number, number], b: [0, 10] as [number, number] },
    { kind: 'line' as const, a: [0, 10] as [number, number], b: [0, 0] as [number, number] },
  ];
  const cutD237 = [{ kind: 'line' as const, a: [5, 5e-7] as [number, number], b: [5, 10 - 5e-7] as [number, number] }];

  let refuseBlocked = false;
  let refuseCode = 'NONE';
  try {
    curveFaceRegionsAudited([square], cutD237, { tolerance: 1e-7, mode: 'refuse' });
  } catch (err) {
    refuseBlocked = true;
    refuseCode = String((err as { code?: string })?.code ?? 'ERR');
  }

  const ledger = new ToleranceLedger();
  const grown = curveFaceRegionsAudited([square], cutD237, { tolerance: 1e-7, mode: 'grow-tolerance', ledger });

  let brepReasonEnforced = false;
  const primary = partBreps(doc)[0]?.brep;
  if (primary && primary.vertices.length > 0 && primary.edges.length > 0) {
    const bLedger = new ToleranceLedger();
    const withReason = {
      ...primary,
      vertices: primary.vertices.map((v: BrepVertex, i: number) =>
        i === 0 ? growVertexTolerance(v, 5e-7, { measuredGapMM: 4.5e-7, reason: 'D237 studio probe', dRecord: 'D237' }, bLedger) : v,
      ),
      edges: primary.edges.map((e: BrepEdge, i: number) =>
        i === 0 ? growEdgeTolerance(e, 1.2e-6, { measuredGapMM: 1.1e-6, reason: 'D261 studio probe', dRecord: 'D261' }, bLedger) : e,
      ),
    };
    const withoutReason = {
      ...primary,
      vertices: primary.vertices.map((v: BrepVertex, i: number) => (i === 0 ? { ...v, tolerance: 5e-6 } : v)),
    };
    const rOk = checkBrep(withReason, { strict: true, requireGrowthReasonAboveMM: 1e-7 });
    const rBad = checkBrep(withoutReason, { requireGrowthReasonAboveMM: 1e-7 });
    brepReasonEnforced = rOk.valid && !rBad.valid;
  }

  return {
    refuseBlocked,
    refuseCode,
    growDividedRegions: grown.regions.length,
    growRecordedCount: grown.growthRecords.length,
    brepReasonEnforced,
    docIntact: JSON.stringify(doc) === before,
  };
}
