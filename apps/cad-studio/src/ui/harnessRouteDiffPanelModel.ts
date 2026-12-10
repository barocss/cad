import {
  computeEcadMcadSyncDiff,
  routeWireHarness3D,
  type EcadMcadBoardState,
  type EcadMcadSyncReport,
  type RoutedWireHarness,
  type Vec3Tuple,
} from '@barocss/cad-cae';

export type HarnessRoutePresetId = 'ev-bms-loom' | 'robot-wrist' | 'avionics-tray';

export interface HarnessRoutePreset {
  readonly id: HarnessRoutePresetId;
  readonly label: string;
  readonly from: Vec3Tuple;
  readonly to: Vec3Tuple;
  readonly waypoints: readonly Vec3Tuple[];
  readonly outerDiameterMM: number;
  readonly minBendRadiusMM: number;
  readonly ecadBoard: EcadMcadBoardState;
  readonly mcadBoard: EcadMcadBoardState;
}

export const HARNESS_ROUTE_PRESETS: readonly HarnessRoutePreset[] = [
  {
    id: 'ev-bms-loom',
    label: 'EV BMS Harness + Rev B Sync',
    from: [0, 0, 12],
    to: [180, 95, 28],
    waypoints: [
      [55, 0, 12],
      [55, 65, 12],
      [135, 65, 28],
      [135, 95, 28],
    ],
    outerDiameterMM: 8.5,
    minBendRadiusMM: 25,
    ecadBoard: {
      revision: 'ECAD-Rev2.1',
      widthMM: 160,
      heightMM: 100,
      thicknessMM: 1.6,
      mountingHoles: [
        { id: 'MH1', xMM: 6, yMM: 6, diameterMM: 3.2 },
        { id: 'MH2', xMM: 154, yMM: 6, diameterMM: 3.2 },
        { id: 'MH3', xMM: 154, yMM: 94, diameterMM: 3.2 },
      ],
      keepouts: [
        { id: 'KO_CONN', minMM: [130, 30, 0], maxMM: [160, 70, 14] },
      ],
    },
    mcadBoard: {
      revision: 'MCAD-Rev2.2',
      widthMM: 162,
      heightMM: 100,
      thicknessMM: 1.6,
      mountingHoles: [
        { id: 'MH1', xMM: 6, yMM: 6, diameterMM: 3.2 },
        { id: 'MH2', xMM: 156, yMM: 6, diameterMM: 3.5 },
        { id: 'MH3', xMM: 156, yMM: 94, diameterMM: 3.2 },
        { id: 'MH4', xMM: 6, yMM: 94, diameterMM: 3.2 },
      ],
      keepouts: [
        { id: 'KO_CONN', minMM: [130, 30, 0], maxMM: [162, 70, 14] },
      ],
    },
  },
  {
    id: 'robot-wrist',
    label: '6-Axis Wrist Cable (Tight Bend)',
    from: [0, 0, 0],
    to: [95, 60, 40],
    waypoints: [
      [35, 0, 0],
      [35, 22, 0],
      [68, 22, 40],
      [68, 60, 40],
    ],
    outerDiameterMM: 10.0,
    minBendRadiusMM: 18,
    ecadBoard: {
      revision: 'ECAD-Rev1.0',
      widthMM: 80,
      heightMM: 60,
      thicknessMM: 1.6,
      mountingHoles: [
        { id: 'H1', xMM: 5, yMM: 5, diameterMM: 2.7 },
        { id: 'H2', xMM: 75, yMM: 55, diameterMM: 2.7 },
      ],
      keepouts: [],
    },
    mcadBoard: {
      revision: 'MCAD-Rev1.0',
      widthMM: 80,
      heightMM: 60,
      thicknessMM: 1.6,
      mountingHoles: [
        { id: 'H1', xMM: 5, yMM: 5, diameterMM: 2.7 },
        { id: 'H2', xMM: 75, yMM: 55, diameterMM: 2.7 },
      ],
      keepouts: [],
    },
  },
  {
    id: 'avionics-tray',
    label: 'Avionics Backplane + IDX Shift',
    from: [10, 10, 8],
    to: [220, 120, 8],
    waypoints: [
      [110, 10, 8],
      [110, 120, 8],
    ],
    outerDiameterMM: 12.0,
    minBendRadiusMM: 36,
    ecadBoard: {
      revision: 'ECAD-Rev4.0',
      widthMM: 230,
      heightMM: 140,
      thicknessMM: 2.0,
      mountingHoles: [
        { id: 'A1', xMM: 8, yMM: 8, diameterMM: 4.2 },
        { id: 'A2', xMM: 222, yMM: 132, diameterMM: 4.2 },
      ],
      keepouts: [
        { id: 'KO_FAN', minMM: [180, 10, 0], maxMM: [225, 65, 22] },
      ],
    },
    mcadBoard: {
      revision: 'MCAD-Rev4.1',
      widthMM: 230,
      heightMM: 144,
      thicknessMM: 2.0,
      mountingHoles: [
        { id: 'A1', xMM: 8, yMM: 8, diameterMM: 4.2 },
        { id: 'A2', xMM: 222, yMM: 136, diameterMM: 4.2 },
      ],
      keepouts: [
        { id: 'KO_FAN', minMM: [180, 10, 0], maxMM: [225, 65, 22] },
      ],
    },
  },
];

export interface HarnessRouteDiffInput {
  readonly presetId: HarnessRoutePresetId;
  readonly minBendRadiusMM: number;
  readonly mcadWidthDeltaMM: number;
  readonly syncTolMM: number;
}

export const HARNESS_ROUTE_DIFF_DEFAULTS: HarnessRouteDiffInput = {
  presetId: HARNESS_ROUTE_PRESETS[0].id,
  minBendRadiusMM: HARNESS_ROUTE_PRESETS[0].minBendRadiusMM,
  mcadWidthDeltaMM: 0,
  syncTolMM: 0.05,
};

export interface HarnessRouteDiffSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly routed: RoutedWireHarness | null;
  readonly syncReport: EcadMcadSyncReport | null;
  readonly schematicSvg: string;
}

export function getHarnessRoutePreset(id: HarnessRoutePresetId): HarnessRoutePreset {
  return HARNESS_ROUTE_PRESETS.find((p) => p.id === id) ?? HARNESS_ROUTE_PRESETS[0];
}

function buildHarnessDiffSvg(
  routed: RoutedWireHarness,
  sync: EcadMcadSyncReport,
): string {
  const W = 280;
  const H = 122;
  const xs = routed.polylineMM.map((p) => p[0]);
  const ys = routed.polylineMM.map((p) => p[1]);
  const minX = Math.min(...xs, 0);
  const maxX = Math.max(...xs, 100);
  const minY = Math.min(...ys, 0);
  const maxY = Math.max(...ys, 60);
  const sx = (x: number) => 16 + ((x - minX) / Math.max(10, maxX - minX)) * 248;
  const sy = (y: number) => 92 - ((y - minY) / Math.max(10, maxY - minY)) * 64;

  const poly = routed.polylineMM
    .map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`)
    .join(' ');
  const nodes = routed.polylineMM
    .map(
      (p, idx) =>
        `<circle cx="${sx(p[0]).toFixed(1)}" cy="${sy(p[1]).toFixed(1)}" r="${idx === 0 || idx === routed.polylineMM.length - 1 ? 3.5 : 2.3}" fill="${idx === 0 ? '#22c55e' : idx === routed.polylineMM.length - 1 ? '#f59e0b' : '#38bdf8'}"/>`,
    )
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.2" font-weight="700">3D HARNESS ROUTE · IDX SYNC DIFF</text>`,
    `<polyline points="${poly}" fill="none" stroke="${routed.bendRadiusOk ? '#38bdf8' : '#ef4444'}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    nodes,
    `<text x="10" y="106" fill="#cbd5e1" font-family="monospace" font-size="7.4">Len ${routed.totalLengthMM.toFixed(0)} mm · ${routed.bendCount} bends · min R ${routed.minObservedBendRadiusMM.toFixed(1)} mm</text>`,
    `<text x="10" y="118" fill="${sync.inSync ? '#22c55e' : '#f59e0b'}" font-family="monospace" font-size="7.3">${sync.fromRevision} vs ${sync.toRevision}: ${sync.inSync ? 'IN SYNC' : `${sync.changes.length} IDX proposal(s)`}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateHarnessRouteDiffPanel(
  input: HarnessRouteDiffInput,
): HarnessRouteDiffSummary {
  try {
    const preset = getHarnessRoutePreset(input.presetId);
    const routed = routeWireHarness3D({
      id: preset.id,
      from: preset.from,
      to: preset.to,
      waypoints: preset.waypoints,
      outerDiameterMM: preset.outerDiameterMM,
      minBendRadiusMM: Math.max(4, input.minBendRadiusMM),
    });

    const mcadAdjusted: EcadMcadBoardState = {
      ...preset.mcadBoard,
      widthMM: Math.max(20, preset.mcadBoard.widthMM + input.mcadWidthDeltaMM),
    };
    const syncReport = computeEcadMcadSyncDiff(
      preset.ecadBoard,
      mcadAdjusted,
      Math.max(0.005, input.syncTolMM),
    );
    const schematicSvg = buildHarnessDiffSvg(routed, syncReport);

    return {
      valid: true,
      routed,
      syncReport,
      schematicSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      routed: null,
      syncReport: null,
      schematicSvg: '',
    };
  }
}
