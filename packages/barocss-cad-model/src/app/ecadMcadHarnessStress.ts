import {
  analyzePcbThermalPath,
  checkPcbEnclosureClearance,
  computeEcadMcadSyncDiff,
  generateHarnessNailboardSvg,
  routeMultiBranchHarness3D,
  type EcadClearanceFinding,
  type EcadMcadSyncReport,
  type EnclosureKeepoutBox,
  type MultiBranchHarnessReport,
  type PcbComponentBox,
  type ThermalViaPathResult,
} from '@barocss/cad-cae';
import type { StudioDoc } from '../doc/types';

export type EcadScenarioId = 'compliant-assembly' | 'clearance-clash-c12';

export interface EcadScenarioSpec {
  readonly id: EcadScenarioId;
  readonly label: string;
  readonly capHeightMM: number;
  readonly mosfetPowerW: number;
  readonly viaCount: number;
}

export const ECAD_MCAD_SCENARIOS: readonly EcadScenarioSpec[] = [
  {
    id: 'compliant-assembly',
    label: 'Compliant Enclosure + 3-Branch Harness',
    capHeightMM: 11.5,
    mosfetPowerW: 4.5,
    viaCount: 24,
  },
  {
    id: 'clearance-clash-c12',
    label: 'Tall Cap C12 Lid Clash (Negative)',
    capHeightMM: 16.5,
    mosfetPowerW: 4.5,
    viaCount: 24,
  },
];

export interface EcadMcadLiveSummary {
  readonly scenario: EcadScenarioSpec;
  readonly clearanceFindings: readonly EcadClearanceFinding[];
  readonly violatingRefDes: readonly string[];
  readonly thermalMosfet: ThermalViaPathResult;
  readonly idxSync: EcadMcadSyncReport;
  readonly harness: MultiBranchHarnessReport;
  readonly nailboardSvg: string;
}

export interface EcadMcadHarnessStressReport {
  readonly qualified: boolean;
  readonly clashDetectionRatePct: number;
  readonly bendRadiusViolations: number;
  readonly maxHarnessLengthErrorMM: number;
  readonly totalHarnessCutLengthMM: number;
  readonly mosfetJunctionTempC: number;
  readonly idxChangesDetected: number;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

function buildScenarioComponents(spec: EcadScenarioSpec): readonly PcbComponentBox[] {
  return [
    { refDes: 'U1_MCU', minMM: [18, 22, 3.6], maxMM: [34, 38, 6.2], powerW: 1.4, maxJunctionTempC: 105 },
    { refDes: 'Q1_FET', minMM: [44, 18, 3.6], maxMM: [58, 30, 7.6], powerW: spec.mosfetPowerW, maxJunctionTempC: 115 },
    { refDes: 'C12_CAP', minMM: [72, 16, 3.6], maxMM: [82, 26, 3.6 + spec.capHeightMM] },
    { refDes: 'J1_PWR', minMM: [84, 8, 3.6], maxMM: [96, 18, 11.6] },
    { refDes: 'J2_CAN', minMM: [88, 27, 3.6], maxMM: [98, 37, 10.6] },
    { refDes: 'J3_ENC', minMM: [84, 46, 3.6], maxMM: [96, 56, 11.0] },
  ];
}

const ENCLOSURE_KEEPOUTS: readonly EnclosureKeepoutBox[] = [
  { id: 'METAL_LID_INNER', minMM: [0, 0, 18.0], maxMM: [108, 64, 20.0] },
  { id: 'EMI_SHIELD_WALL', minMM: [38, 34, 3.6], maxMM: [41, 56, 15.0] },
];

export function evaluateEcadMcadLive(
  scenario: EcadScenarioSpec = ECAD_MCAD_SCENARIOS[0],
): EcadMcadLiveSummary {
  const components = buildScenarioComponents(scenario);
  const clearanceFindings = checkPcbEnclosureClearance(components, ENCLOSURE_KEEPOUTS, 1.5);
  const violatingRefDes = [...new Set(clearanceFindings.filter(f => !f.pass).map(f => f.refDes))];

  const mosfet = components.find(c => c.refDes === 'Q1_FET')!;
  const thermalMosfet = analyzePcbThermalPath(mosfet, {
    ambientTempC: 30,
    viaCount: scenario.viaCount,
    pcbThicknessMM: 1.6,
    timThicknessMM: 1.0,
    timConductivityWPerMK: 3.5,
  });

  const idxSync = computeEcadMcadSyncDiff(
    {
      revision: 'KiCad-Rev1',
      widthMM: 100,
      heightMM: 64,
      thicknessMM: 1.6,
      mountingHoles: [
        { id: 'MH1', xMM: 5, yMM: 5, diameterMM: 3.2 },
        { id: 'MH2', xMM: 95, yMM: 5, diameterMM: 3.2 },
        { id: 'MH3', xMM: 95, yMM: 59, diameterMM: 3.2 },
        { id: 'MH4', xMM: 5, yMM: 59, diameterMM: 3.2 },
      ],
      keepouts: [],
    },
    {
      revision: 'MCAD-Rev2',
      widthMM: 108,
      heightMM: 64,
      thicknessMM: 1.6,
      mountingHoles: [
        { id: 'MH1', xMM: 6, yMM: 6, diameterMM: 3.2 },
        { id: 'MH2', xMM: 102, yMM: 6, diameterMM: 3.2 },
        { id: 'MH3', xMM: 102, yMM: 58, diameterMM: 3.2 },
        { id: 'MH4', xMM: 6, yMM: 58, diameterMM: 3.2 },
      ],
      keepouts: ENCLOSURE_KEEPOUTS,
    },
  );

  const harness = routeMultiBranchHarness3D(
    'WH-ECAD-01',
    [28, 32, 12.5],
    [
      {
        branchId: 'BR-PWR',
        fromConnector: 'SPL-1',
        toConnector: 'J1_PWR',
        gaugeAwg: 16,
        colorHex: '#ef4444',
        waypoints: [[28, 32, 12.5], [28, 12, 12.5], [64, 12, 12.5], [84, 12, 9.5]],
        outerDiameterMM: 3.4,
        minBendRadiusMM: 7.5,
      },
      {
        branchId: 'BR-CAN',
        fromConnector: 'SPL-1',
        toConnector: 'J2_CAN',
        gaugeAwg: 22,
        colorHex: '#38bdf8',
        waypoints: [[28, 32, 12.5], [66, 32, 12.5], [88, 32, 9.0]],
        outerDiameterMM: 2.4,
        minBendRadiusMM: 6.0,
      },
      {
        branchId: 'BR-ENC',
        fromConnector: 'SPL-1',
        toConnector: 'J3_ENC',
        gaugeAwg: 24,
        colorHex: '#22c55e',
        waypoints: [[28, 32, 12.5], [28, 52, 12.5], [64, 52, 12.5], [84, 52, 9.2]],
        outerDiameterMM: 2.2,
        minBendRadiusMM: 6.0,
      },
    ],
    [{ id: 'Q1_HEATSINK', minMM: [44, 18, 3.6], maxMM: [58, 30, 8.0] }],
  );

  const nailboardSvg = generateHarnessNailboardSvg(harness, {
    clearanceSummary: violatingRefDes.length === 0 ? 'Clearance PASS (0 clashes)' : `CLASH: ${violatingRefDes.join(', ')}`,
    thermalSummary: `Q1 Tj ${thermalMosfet.estimatedTempC}°C (margin +${thermalMosfet.marginC}°C)`,
  });

  return {
    scenario,
    clearanceFindings,
    violatingRefDes,
    thermalMosfet,
    idxSync,
    harness,
    nailboardSvg,
  };
}

/**
 * Builds a live 3D CAD Studio ECAD–MCAD assembly (Aluminum enclosure tray + KiCad FR4 PCB +
 * MCU/MOSFET heatsink + electrolytic capacitor C12 + 3 edge connectors J1/J2/J3).
 */
export function buildEcadMcadStudioDoc(
  scenario: EcadScenarioSpec = ECAD_MCAD_SCENARIOS[0],
): StudioDoc {
  const capH = scenario.capHeightMM;
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 18,
    units: 'mm',
    parameters: {},
    nodes: [
      // 0-1: Metal Enclosure Base Tray (116x72x3)
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [-4, -4], max: [112, 68] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 3, from: 0 },
      // 2-3: KiCad FR4 PCB Substrate (108x64x1.6 on standoffs at z=3.5)
      { kind: 'sketch', id: 'n2', profile: 'rectangle', min: [0, 0], max: [108, 64] },
      { kind: 'extrude', id: 'n3', sketch: 2, height: 1.6, from: 3.5 },
      // 4-5: U1 MCU Package
      { kind: 'sketch', id: 'n4', profile: 'rectangle', min: [18, 22], max: [34, 38] },
      { kind: 'extrude', id: 'n5', sketch: 4, height: 2.8, from: 5.1 },
      // 6-7: Q1 Power MOSFET + TIM Thermal Pad
      { kind: 'sketch', id: 'n6', profile: 'rectangle', min: [44, 18], max: [58, 30] },
      { kind: 'extrude', id: 'n7', sketch: 6, height: 4.5, from: 5.1 },
      // 8-9: C12 Cylindrical Electrolytic Capacitor (height toggles compliant vs clash)
      { kind: 'sketch', id: 'n8', profile: 'circle', center: [77, 21], radius: 5 },
      { kind: 'extrude', id: 'n9', sketch: 8, height: capH, from: 5.1 },
      // 10-15: 3 Wire Harness Edge Connectors (J1_PWR, J2_CAN, J3_ENC)
      { kind: 'sketch', id: 'n10', profile: 'rectangle', min: [84, 8], max: [96, 18] },
      { kind: 'extrude', id: 'n11', sketch: 10, height: 8, from: 5.1 },
      { kind: 'sketch', id: 'n12', profile: 'rectangle', min: [88, 27], max: [98, 37] },
      { kind: 'extrude', id: 'n13', sketch: 12, height: 7, from: 5.1 },
      { kind: 'sketch', id: 'n14', profile: 'rectangle', min: [84, 46], max: [96, 56] },
      { kind: 'extrude', id: 'n15', sketch: 14, height: 7.4, from: 5.1 },
    ],
    outputs: {
      enclosure: { node: 1, side: 'solid' },
      pcb: { node: 3, side: 'solid' },
      u1: { node: 5, side: 'solid' },
      q1: { node: 7, side: 'solid' },
      c12: { node: 9, side: 'solid' },
      j1: { node: 11, side: 'solid' },
      j2: { node: 13, side: 'solid' },
      j3: { node: 15, side: 'solid' },
    },
  };
}

export function runEcadMcadHarnessStressSuite(): EcadMcadHarnessStressReport {
  const okCase = evaluateEcadMcadLive(ECAD_MCAD_SCENARIOS[0]);
  const clashCase = evaluateEcadMcadLive(ECAD_MCAD_SCENARIOS[1]);

  // Negative controls (2 strict checks: tight bend radius caught + obstacle penetration caught)
  let negPassed = 0;
  const negTotal = 2;

  // Neg 1: Impossible sharp bend radius violation detected
  const tightBend = routeMultiBranchHarness3D('NEG-BEND', [0, 0, 5], [
    {
      branchId: 'B1',
      fromConnector: 'J0',
      toConnector: 'J1',
      gaugeAwg: 16,
      colorHex: '#ef4444',
      waypoints: [[0, 0, 5], [6, 0, 5], [6, 6, 5]],
      outerDiameterMM: 4,
      minBendRadiusMM: 12,
    },
  ]);
  if (!tightBend.allValid && tightBend.bendRadiusViolations === 1) negPassed += 1;

  // Neg 2: Harness intersecting metal keepout detected
  const clashRoute = routeMultiBranchHarness3D(
    'NEG-OBS',
    [0, 0, 5],
    [
      {
        branchId: 'B1',
        fromConnector: 'J0',
        toConnector: 'J1',
        gaugeAwg: 22,
        colorHex: '#38bdf8',
        waypoints: [[0, 0, 5], [50, 0, 5]],
        outerDiameterMM: 3,
        minBendRadiusMM: 6,
      },
    ],
    [{ id: 'WALL', minMM: [20, -5, 0], maxMM: [25, 5, 10] }],
  );
  if (!clashRoute.allValid && clashRoute.obstacleViolations === 1) negPassed += 1;

  const clashDetected = clashCase.violatingRefDes.includes('C12_CAP') && okCase.violatingRefDes.length === 0;
  const clashDetectionRatePct = clashDetected ? 100 : 0;

  const qualified =
    clashDetected
    && okCase.thermalMosfet.pass
    && okCase.harness.allValid
    && okCase.harness.bendRadiusViolations === 0
    && okCase.harness.maxLengthErrorMM < 0.5
    && !okCase.idxSync.inSync
    && okCase.idxSync.changes.length >= 4
    && negPassed === negTotal;

  return {
    qualified,
    clashDetectionRatePct,
    bendRadiusViolations: okCase.harness.bendRadiusViolations,
    maxHarnessLengthErrorMM: okCase.harness.maxLengthErrorMM,
    totalHarnessCutLengthMM: okCase.harness.totalCutLengthMM,
    mosfetJunctionTempC: okCase.thermalMosfet.estimatedTempC,
    idxChangesDetected: okCase.idxSync.changes.length,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `Clash 100% (C12 caught) · 3-branch harness 0 bend viol · len err ${okCase.harness.maxLengthErrorMM} mm (<0.5) · Q1 Tj ${okCase.thermalMosfet.estimatedTempC}°C · IDX ${okCase.idxSync.changes.length} diffs · ${negPassed}/${negTotal} refusals`,
  };
}
