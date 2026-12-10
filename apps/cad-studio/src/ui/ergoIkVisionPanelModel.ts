import {
  evaluateBinocularVisionLineOfSight,
  evaluateManikinServiceability,
  evaluateToolSwingClearance,
  solveManikinArmIk,
  type BinocularVisionResult,
  type ErgoObstacleAabb,
  type ErgoVec3,
  type ManikinArmIkResult,
  type ManikinPercentile,
  type ServiceToolSpec,
  type ServiceabilityCheckResult,
  type ToolSwingClearanceResult,
} from '@barocss/cad-cae';

export type ErgoServicePresetId = 'ev-hv-bolt' | 'tight-manifold' | 'deep-rack';
export type ErgoToolKind = ServiceToolSpec['kind'];

export interface ErgoServicePreset {
  readonly id: ErgoServicePresetId;
  readonly label: string;
  readonly targetMM: ErgoVec3;
  readonly boltAxisDir: ErgoVec3;
  readonly accessApertureMM: number;
  readonly obstacles: readonly ErgoObstacleAabb[];
}

export const ERGO_SERVICE_PRESETS: readonly ErgoServicePreset[] = [
  {
    id: 'ev-hv-bolt',
    label: 'EV HV Disconnect Bolt',
    targetMM: [210, 440, 1280],
    boltAxisDir: [0, -1, 0],
    accessApertureMM: 130,
    obstacles: [
      { id: 'cowl-rail', label: 'Upper Cowl Rail', minMM: [-200, 320, 1460], maxMM: [420, 560, 1540] },
      { id: 'side-frame', label: 'Side Frame', minMM: [340, 300, 1100], maxMM: [460, 560, 1460] },
    ],
  },
  {
    id: 'tight-manifold',
    label: 'Hydraulic Valve Bolt (Tight)',
    targetMM: [170, 470, 1180],
    boltAxisDir: [0, -1, 0],
    accessApertureMM: 105,
    obstacles: [
      { id: 'upper-pipe', label: 'Manifold Pipe', minMM: [60, 360, 1290], maxMM: [360, 540, 1380] },
      { id: 'lower-tray', label: 'Drip Tray', minMM: [40, 340, 1020], maxMM: [340, 560, 1090] },
    ],
  },
  {
    id: 'deep-rack',
    label: 'Deep Server Rail Fastener',
    targetMM: [190, 590, 1340],
    boltAxisDir: [0, -1, 0],
    accessApertureMM: 118,
    obstacles: [
      { id: 'rack-shelf', label: 'Upper Shelf', minMM: [-120, 400, 1430], maxMM: [380, 660, 1480] },
    ],
  },
];

export const ERGO_TOOL_OPTIONS: readonly {
  readonly value: ErgoToolKind;
  readonly label: string;
}[] = [
  { value: 'ratchet-wrench', label: 'Ratchet Wrench' },
  { value: 'torque-wrench', label: 'Torque Wrench' },
  { value: 'socket-driver', label: 'Socket Driver' },
  { value: 'hex-key', label: 'L-Hex Key' },
];

export interface ErgoIkVisionInput {
  readonly presetId: ErgoServicePresetId;
  readonly percentile: ManikinPercentile;
  readonly toolKind: ErgoToolKind;
  readonly handleLengthMM: number;
  readonly targetDepthOffsetMM: number;
}

export const ERGO_IK_VISION_DEFAULTS: ErgoIkVisionInput = {
  presetId: ERGO_SERVICE_PRESETS[0].id,
  percentile: '50th-male',
  toolKind: 'ratchet-wrench',
  handleLengthMM: 180,
  targetDepthOffsetMM: 0,
};

export interface ErgoIkVisionSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly serviceability: ServiceabilityCheckResult | null;
  readonly armIk: ManikinArmIkResult | null;
  readonly toolSwing: ToolSwingClearanceResult | null;
  readonly vision: BinocularVisionResult | null;
  readonly schematicSvg: string;
}

export function getErgoServicePreset(id: ErgoServicePresetId): ErgoServicePreset {
  return ERGO_SERVICE_PRESETS.find((p) => p.id === id) ?? ERGO_SERVICE_PRESETS[0];
}

function buildErgoIkSwingSvg(
  ik: ManikinArmIkResult,
  swing: ToolSwingClearanceResult,
  vision: BinocularVisionResult,
): string {
  const W = 280;
  const H = 128;

  // Left: side-view arm IK (Y vs Z)
  const pts = [
    ik.pose.pelvisMM,
    ik.pose.chestMM,
    ik.pose.shoulderMM,
    ik.pose.elbowMM,
    ik.pose.wristMM,
    ik.pose.gripMM,
  ];
  const sy = (y: number) => 22 + (Math.max(-100, Math.min(720, y)) / 720) * 104;
  const sz = (z: number) => 104 - ((Math.max(820, Math.min(1760, z)) - 820) / 940) * 80;
  const poly = pts.map((p) => `${sy(p[1]).toFixed(1)},${sz(p[2]).toFixed(1)}`).join(' ');

  // Right: polar tool swing clearance ring
  const cx = 216;
  const cy = 62;
  const r = 34;
  const ticks = swing.polarSamples
    .filter((_, idx) => idx % 2 === 0)
    .map((s) => {
      const rad = (s.angleDeg * Math.PI) / 180;
      const x1 = cx + Math.cos(rad) * (r - 8);
      const y1 = cy + Math.sin(rad) * (r - 8);
      const x2 = cx + Math.cos(rad) * r;
      const y2 = cy + Math.sin(rad) * r;
      const col = s.clear ? '#22c55e' : '#ef4444';
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="2.1"/>`;
    })
    .join('');

  const eyeCol = vision.status === 'clear-binocular' ? '#22c55e' : vision.visible ? '#f59e0b' : '#ef4444';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8" font-weight="700">MANIKIN IK · ${ik.percentile.toUpperCase()}</text>`,
    `<text x="172" y="14" fill="#e2e8f0" font-family="monospace" font-size="8" font-weight="700">TOOL SWING</text>`,
    `<polyline points="${poly}" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<circle cx="${sy(ik.pose.headMM[1]).toFixed(1)}" cy="${sz(ik.pose.headMM[2]).toFixed(1)}" r="5" fill="#0f172a" stroke="${eyeCol}" stroke-width="1.6"/>`,
    `<circle cx="${sy(ik.pose.gripMM[1]).toFixed(1)}" cy="${sz(ik.pose.gripMM[2]).toFixed(1)}" r="3.2" fill="${ik.reachable ? '#22c55e' : '#ef4444'}"/>`,
    ticks,
    `<circle cx="${cx}" cy="${cy}" r="14" fill="#1e293b" stroke="#475569" stroke-width="1"/>`,
    `<text x="${cx}" y="${cy + 3}" text-anchor="middle" fill="#e2e8f0" font-family="monospace" font-size="8" font-weight="700">${swing.maxContiguousFreeSwingDeg}°</text>`,
    `<text x="10" y="114" fill="#cbd5e1" font-family="monospace" font-size="7.4">Reach ${ik.reachable ? 'OK' : 'OUT'} · Err ${ik.residualErrorMM.toFixed(1)}mm · LOS ${vision.status}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateErgoIkVisionPanel(
  input: ErgoIkVisionInput,
): ErgoIkVisionSummary {
  try {
    const preset = getErgoServicePreset(input.presetId);
    const origin: ErgoVec3 = [0, 0, 0];
    const facing: ErgoVec3 = [0, 1, 0];
    const target: ErgoVec3 = [
      preset.targetMM[0],
      preset.targetMM[1] + input.targetDepthOffsetMM,
      preset.targetMM[2],
    ];

    const serviceability = evaluateManikinServiceability(
      input.percentile,
      origin,
      facing,
      {
        id: preset.id,
        positionMM: target,
        accessApertureMM: preset.accessApertureMM,
      },
    );

    const armIk = solveManikinArmIk(input.percentile, origin, facing, target, {
      arm: 'right',
      allowTrunkLean: true,
      maxTrunkFlexionDeg: 35,
      obstacles: preset.obstacles,
    });

    const toolSwing = evaluateToolSwingClearance(
      target,
      preset.boltAxisDir,
      {
        kind: input.toolKind,
        handleLengthMM: Math.max(80, Math.min(350, input.handleLengthMM)),
        headRadiusMM: 18,
        socketDepthMM: 32,
        requiredMinSwingDeg: 30,
      },
      preset.obstacles,
      5,
    );

    const vision = evaluateBinocularVisionLineOfSight(
      armIk.pose.leftEyeMM,
      armIk.pose.rightEyeMM,
      facing,
      target,
      preset.obstacles,
    );

    const schematicSvg = buildErgoIkSwingSvg(armIk, toolSwing, vision);

    return {
      valid: true,
      serviceability,
      armIk,
      toolSwing,
      vision,
      schematicSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      serviceability: null,
      armIk: null,
      toolSwing: null,
      vision: null,
      schematicSvg: '',
    };
  }
}
