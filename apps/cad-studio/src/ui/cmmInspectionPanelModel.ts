import {
  alignMeasuredCloudToDatumAbc,
  computeProbeHeadIndexAB,
  planCmmCollisionFreePath,
  type CmmGdtFeatureSpec,
  type CmmObstacleAabb,
  type CmmPlannedPathResult,
  type CmmProbeHeadIndex,
  type CmmVec3,
  type DatumAbcTransform,
} from '@barocss/cad-cae';

export type CmmPresetId = 'gearbox-housing' | 'valve-manifold' | 'aero-bracket';

export interface CmmPreset {
  readonly id: CmmPresetId;
  readonly label: string;
  readonly features: readonly CmmGdtFeatureSpec[];
  readonly obstacles: readonly CmmObstacleAabb[];
  readonly datumAPts: readonly CmmVec3[];
  readonly datumBPts: readonly [CmmVec3, CmmVec3];
  readonly datumCPt: CmmVec3;
}

export const CMM_PRESETS: readonly CmmPreset[] = [
  {
    id: 'gearbox-housing',
    label: 'Gearbox Housing (3-Face 5-Axis)',
    features: [
      {
        id: 'F1-TopDatumA',
        charNo: 1,
        label: 'Top Datum A Plane',
        kind: 'plane',
        gdtType: 'flatness',
        datumRef: 'A',
        centerMM: [0, 0, 42],
        axisDir: [0, 0, 1],
        nominalMM: 42,
        toleranceMM: 0.025,
        depthOrSpanMM: 60,
      },
      {
        id: 'F2-MainBore',
        charNo: 2,
        label: 'Main Bearing Bore',
        kind: 'bore',
        gdtType: 'cylindricity',
        datumRef: 'A|B',
        centerMM: [0, 0, 20],
        axisDir: [0, 0, 1],
        nominalMM: 32,
        toleranceMM: 0.018,
        depthOrSpanMM: 28,
      },
      {
        id: 'F3-SidePort',
        charNo: 3,
        label: 'East Oil Port Bore',
        kind: 'bore',
        gdtType: 'position',
        datumRef: 'A|B|C',
        centerMM: [52, 0, 22],
        axisDir: [1, 0, 0],
        nominalMM: 18,
        toleranceMM: 0.04,
        depthOrSpanMM: 18,
      },
    ],
    obstacles: [
      { id: 'clamp-w', label: 'West Clamp', minMM: [-65, -20, 0], maxMM: [-48, 20, 52] },
    ],
    datumAPts: [
      [-40, -30, 42.004],
      [40, -30, 41.997],
      [40, 30, 42.002],
      [-40, 30, 41.999],
    ],
    datumBPts: [
      [-40, -30, 42],
      [40, -30, 42],
    ],
    datumCPt: [-40, -30, 42],
  },
  {
    id: 'valve-manifold',
    label: 'Hydraulic Manifold (Orthogonal)',
    features: [
      {
        id: 'P1-TopFace',
        charNo: 1,
        label: 'Manifold Mount Face',
        kind: 'plane',
        gdtType: 'flatness',
        datumRef: 'A',
        centerMM: [0, 0, 50],
        axisDir: [0, 0, 1],
        nominalMM: 50,
        toleranceMM: 0.02,
        depthOrSpanMM: 70,
      },
      {
        id: 'P2-NorthPort',
        charNo: 2,
        label: 'North Spool Bore',
        kind: 'bore',
        gdtType: 'concentricity',
        datumRef: 'A|B',
        centerMM: [0, 45, 25],
        axisDir: [0, 1, 0],
        nominalMM: 20,
        toleranceMM: 0.015,
        depthOrSpanMM: 24,
      },
    ],
    obstacles: [
      { id: 'vise-jaw', label: 'Vise Jaw', minMM: [-50, -55, 0], maxMM: [50, -40, 45] },
    ],
    datumAPts: [
      [-35, -35, 50.006],
      [35, -35, 49.995],
      [35, 35, 50.003],
      [-35, 35, 49.998],
    ],
    datumBPts: [
      [-35, -35, 50],
      [35, -35, 50],
    ],
    datumCPt: [-35, -35, 50],
  },
  {
    id: 'aero-bracket',
    label: 'Aero Rib Bracket (Angled Head)',
    features: [
      {
        id: 'A1-Base',
        charNo: 1,
        label: 'Primary Datum Pad',
        kind: 'plane',
        gdtType: 'flatness',
        datumRef: 'A',
        centerMM: [0, 0, 30],
        axisDir: [0, 0, 1],
        nominalMM: 30,
        toleranceMM: 0.03,
        depthOrSpanMM: 50,
      },
      {
        id: 'A2-LugBore',
        charNo: 2,
        label: 'Clevis Lug Bore',
        kind: 'bore',
        gdtType: 'position',
        datumRef: 'A|B|C',
        centerMM: [38, 12, 34],
        axisDir: [0.707, 0.707, 0],
        nominalMM: 14,
        toleranceMM: 0.025,
        depthOrSpanMM: 16,
      },
    ],
    obstacles: [],
    datumAPts: [
      [-25, -25, 30.002],
      [25, -25, 30.001],
      [25, 25, 29.998],
      [-25, 25, 30.0],
    ],
    datumBPts: [
      [-25, -25, 30],
      [25, -25, 30],
    ],
    datumCPt: [-25, -25, 30],
  },
];

export interface CmmInspectionInput {
  readonly presetId: CmmPresetId;
  readonly clearanceZMM: number;
  readonly rubyTipRadiusMM: number;
  readonly approachDistMM: number;
}

export const CMM_INSPECTION_DEFAULTS: CmmInspectionInput = {
  presetId: CMM_PRESETS[0].id,
  clearanceZMM: 95,
  rubyTipRadiusMM: 2.0,
  approachDistMM: 8.0,
};

export interface CmmInspectionSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly pathPlan: CmmPlannedPathResult | null;
  readonly alignment: DatumAbcTransform | null;
  readonly angledIndex: CmmProbeHeadIndex | null;
  readonly pathSvg: string;
}

export function getCmmPreset(id: CmmPresetId): CmmPreset {
  return CMM_PRESETS.find((p) => p.id === id) ?? CMM_PRESETS[0];
}

function buildCmmPathSvg(
  plan: CmmPlannedPathResult,
  align: DatumAbcTransform,
  headIdx: CmmProbeHeadIndex,
): string {
  const W = 280;
  const H = 124;
  const wps = plan.waypoints;
  const xs = wps.map((w) => w.positionMM[0]);
  const zs = wps.map((w) => w.positionMM[2]);
  const minX = Math.min(...xs, -50);
  const maxX = Math.max(...xs, 60);
  const minZ = Math.min(...zs, 0);
  const maxZ = Math.max(...zs, 90);
  const spanX = Math.max(10, maxX - minX);
  const spanZ = Math.max(10, maxZ - minZ);

  const sx = (x: number) => 16 + ((x - minX) / spanX) * 248;
  const sz = (z: number) => 94 - ((z - minZ) / spanZ) * 66;

  const poly = wps
    .map((w) => `${sx(w.positionMM[0]).toFixed(1)},${sz(w.positionMM[2]).toFixed(1)}`)
    .join(' ');
  const touches = wps
    .filter((w) => w.kind === 'touch')
    .slice(0, 32)
    .map(
      (w) =>
        `<circle cx="${sx(w.positionMM[0]).toFixed(1)}" cy="${sz(w.positionMM[2]).toFixed(1)}" r="2.2" fill="#22c55e"/>`,
    )
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">5-AXIS CMM PATH · ${headIdx.label}</text>`,
    `<polyline points="${poly}" fill="none" stroke="#38bdf8" stroke-width="1.2" stroke-opacity="0.8"/>`,
    touches,
    `<text x="10" y="108" fill="#cbd5e1" font-family="monospace" font-size="7.5">Travel ${plan.totalTravelMM.toFixed(0)} mm · ${plan.totalTouchPoints} touches · ${plan.collisionCount} col</text>`,
    `<text x="10" y="119" fill="#94a3b8" font-family="monospace" font-size="7.5">Datum ABC Flatness Res ${(align.residualPlanarityMM * 1000).toFixed(1)} um</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateCmmInspectionPanel(
  input: CmmInspectionInput,
): CmmInspectionSummary {
  try {
    const preset = getCmmPreset(input.presetId);
    const pathPlan = planCmmCollisionFreePath(preset.features, preset.obstacles, {
      clearanceZMM: Math.max(60, input.clearanceZMM),
      rubyTipRadiusMM: Math.max(0.5, input.rubyTipRadiusMM),
      approachDistMM: Math.max(2, input.approachDistMM),
    });

    const alignment = alignMeasuredCloudToDatumAbc(
      preset.datumAPts,
      preset.datumBPts,
      preset.datumCPt,
    );

    const lastFeat = preset.features[preset.features.length - 1];
    const angledIndex = computeProbeHeadIndexAB(lastFeat.axisDir);
    const pathSvg = buildCmmPathSvg(pathPlan, alignment, angledIndex);

    return {
      valid: true,
      pathPlan,
      alignment,
      angledIndex,
      pathSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      pathPlan: null,
      alignment: null,
      angledIndex: null,
      pathSvg: '',
    };
  }
}
