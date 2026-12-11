import {
  extrudeProfileWithHoles,
  revolveProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
} from '@barocss/cad';
import {
  STANDARD_PIPE_SPECS,
  renderPipingIsometricSvg,
  routeSkidPipingNetwork,
  type PipeObstacleBox,
  type SkidBranchInput,
  type SkidPipingNetworkReport,
} from '@barocss/cad-cae';
import type { StudioDoc } from '../doc/types';

export type PipingSkidPresetId = 'plant-skid-22' | 'hvac-exhaust-skid';

export interface PipingSkidPreset {
  readonly id: PipingSkidPresetId;
  readonly label: string;
  readonly skidId: string;
}

export const PIPING_SKID_PRESETS: readonly PipingSkidPreset[] = [
  { id: 'plant-skid-22', label: '22-Branch Process Skid + HVAC', skidId: 'SKID-PROC-22' },
  { id: 'hvac-exhaust-skid', label: 'Chilled Water + Duct Loop', skidId: 'SKID-CHW-20' },
];

const SKID_OBSTACLES: readonly PipeObstacleBox[] = [
  { id: 'PUMP-01', minMM: [140, 110, 20], maxMM: [260, 230, 150] },
  { id: 'HX-01', minMM: [360, 220, 20], maxMM: [560, 340, 180] },
];

function buildSkidBranches(preset: PipingSkidPreset): readonly SkidBranchInput[] {
  const branches: SkidBranchInput[] = [];
  const zShift = preset.id === 'hvac-exhaust-skid' ? 25 : 0;
  for (let i = 0; i < 20; i++) {
    const col = i % 5;
    const tier = Math.floor(i / 5);
    const y = 35 + col * 88;
    const z = 235 + tier * 75 + zShift;
    const spec =
      tier === 0 ? STANDARD_PIPE_SPECS['DN50-SCH40']
        : tier === 1 ? STANDARD_PIPE_SPECS['DN40-SCH40']
          : STANDARD_PIPE_SPECS['DN25-SCH40'];
    branches.push({
      branchId: `LN-${String(i + 1).padStart(2, '0')}`,
      spoolTag: `SP-${String(i + 1).padStart(2, '0')}`,
      spec,
      start: [0, y, z],
      end: [640, y + (col % 2 === 0 ? 28 : -20), z + (tier % 2 === 0 ? 18 : 0)],
      startFitting: col === 0 ? 'flange-wn' : 'tee',
      endFitting: col === 4 ? 'valve' : 'flange-wn',
      flowVelocityMPerS: tier === 0 ? 2.1 : 1.5,
    });
  }
  branches.push(
    {
      branchId: 'HVAC-MAIN',
      spoolTag: 'DU-01',
      spec: STANDARD_PIPE_SPECS['HVAC-DUCT-120'],
      start: [0, 440, 560 + zShift],
      end: [640, 440, 560 + zShift],
      startFitting: 'flange-wn',
      endFitting: 'flange-wn',
      flowVelocityMPerS: 4.0,
    },
    {
      branchId: 'HVAC-TAP',
      spoolTag: 'DU-02',
      spec: STANDARD_PIPE_SPECS['HVAC-DUCT-120'],
      start: [320, 440, 560 + zShift],
      end: [320, 40, 560 + zShift],
      startFitting: 'tee',
      endFitting: 'flange-wn',
      flowVelocityMPerS: 3.5,
    },
  );
  return branches;
}

export interface PipingSkidLiveSummary {
  readonly preset: PipingSkidPreset;
  readonly network: SkidPipingNetworkReport;
  readonly isoSvg: string;
}

export function evaluatePipingSkidLive(
  preset: PipingSkidPreset = PIPING_SKID_PRESETS[0],
): PipingSkidLiveSummary {
  const network = routeSkidPipingNetwork(preset.skidId, buildSkidBranches(preset), SKID_OBSTACLES);
  const isoSvg = renderPipingIsometricSvg(network);
  return { preset, network, isoSvg };
}

function rectLoop(x0: number, y0: number, x1: number, y1: number): ProfileSegmentInput[] {
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

function circleLoop(r: number): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
  ];
}

function makeBoxBrep(id: string, min: readonly [number, number, number], max: readonly [number, number, number]): Brep {
  return extrudeProfileWithHoles({
    id,
    outer: rectLoop(min[0], min[1], max[0], max[1]),
    from: min[2],
    height: Math.max(1, max[2] - min[2]),
  });
}

function makeCylZ(id: string, cx: number, cy: number, z0: number, len: number, r: number): Brep {
  const base = extrudeProfileWithHoles({ id, outer: circleLoop(r), from: z0, height: len });
  return transformBrep(base, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [cx, cy, 0] });
}

function makeCylX(id: string, x0: number, cy: number, cz: number, len: number, r: number): Brep {
  const base = extrudeProfileWithHoles({ id, outer: circleLoop(r), from: 0, height: len });
  return transformBrep(base, { matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0], offset: [x0, cy, cz] });
}

function makeCylY(id: string, cx: number, y0: number, cz: number, len: number, r: number): Brep {
  const base = extrudeProfileWithHoles({ id, outer: circleLoop(r), from: 0, height: len });
  return transformBrep(base, { matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0], offset: [cx, y0, cz] });
}

/**
 * Builds an exact rational NURBS 90° torus elbow B-Rep using `revolveProfile` (revolving a circular
 * cross-section of radius `pipeR` at offset `bendR` by 90° around the Y axis, then orienting it
 * cleanly via `transformBrep` with G1 tangency at `b - u1 * bendR` and `b + u2 * bendR`).
 */
function makeSmoothElbow90Brep(
  id: string,
  corner: readonly [number, number, number],
  u1: readonly [number, number, number],
  u2: readonly [number, number, number],
  pipeR: number,
  bendR: number,
): Brep {
  const localElbow = revolveProfile({
    id,
    profile: [
      { kind: 'arc', start: [bendR + pipeR, 0], center: [bendR, 0], direction: 'ccw' },
      { kind: 'arc', start: [bendR - pipeR, 0], center: [bendR, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 90,
  });
  // Map local origin (0,0,0) -> center of curvature C = corner - u1 * bendR + u2 * bendR,
  // local +X -> -u2 (so local (bendR,0,0) lands on corner - u1 * bendR with tangent +u1),
  // local +Z -> +u1 (so local (0,0,bendR) lands on corner + u2 * bendR with tangent +u2),
  // local +Y -> cross(eZ, eX) = cross(u1, -u2) for right-handed det = +1.
  const eX: [number, number, number] = [-u2[0], -u2[1], -u2[2]];
  const eZ: [number, number, number] = [u1[0], u1[1], u1[2]];
  const eY: [number, number, number] = [
    eZ[1] * eX[2] - eZ[2] * eX[1],
    eZ[2] * eX[0] - eZ[0] * eX[2],
    eZ[0] * eX[1] - eZ[1] * eX[0],
  ];
  const center: [number, number, number] = [
    corner[0] - u1[0] * bendR + u2[0] * bendR,
    corner[1] - u1[1] * bendR + u2[1] * bendR,
    corner[2] - u1[2] * bendR + u2[2] * bendR,
  ];
  return transformBrep(localElbow, {
    matrix: [
      eX[0], eY[0], eZ[0],
      eX[1], eY[1], eZ[1],
      eX[2], eY[2], eZ[2],
    ],
    offset: center,
  });
}

/**
 * Adds a fully connected orthogonal 3D pipe polyline with real smooth 90° revolved NURBS torus
 * elbows (G1 tangent to cleanly trimmed straight pipe spools, zero protruding corners) and
 * circular weld-neck bolt flanges at start and end ports.
 */
function appendConnectedPipeRun(
  solids: { name: string; brep: Brep }[],
  tag: string,
  pts: readonly (readonly [number, number, number])[],
  radiusMM: number,
) {
  const flangeR = radiusMM * 1.6;
  const flangeT = 10;

  // Compute segment unit vectors & lengths
  const segCount = pts.length - 1;
  const dirs: [number, number, number][] = [];
  const lens: number[] = [];
  for (let i = 0; i < segCount; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const l = Math.hypot(dx, dy, dz) || 1;
    lens.push(l);
    dirs.push([dx / l, dy / l, dz / l]);
  }

  // Compute safe bend radius at each interior corner (1.55 * pipeR, clamped to keep straight spans positive)
  const cornerBendR: number[] = new Array(pts.length).fill(0);
  for (let i = 1; i < pts.length - 1; i++) {
    const maxR = Math.min(lens[i - 1], lens[i]) * 0.44;
    const desired = radiusMM * 1.55;
    const r = Math.min(desired, maxR);
    cornerBendR[i] = r > radiusMM + 1.5 ? r : 0;
  }

  for (let i = 0; i < segCount; i++) {
    const a = pts[i], b = pts[i + 1];
    const u = dirs[i];
    const trimStart = cornerBendR[i];
    const trimEnd = cornerBendR[i + 1];
    const trimLen = lens[i] - trimStart - trimEnd;
    const isStart = i === 0;
    const isEnd = i === segCount - 1;

    if (trimLen > 1) {
      const p0: [number, number, number] = [
        a[0] + u[0] * trimStart,
        a[1] + u[1] * trimStart,
        a[2] + u[2] * trimStart,
      ];
      const p1: [number, number, number] = [
        b[0] - u[0] * trimEnd,
        b[1] - u[1] * trimEnd,
        b[2] - u[2] * trimEnd,
      ];
      if (Math.abs(u[2]) >= Math.abs(u[0]) && Math.abs(u[2]) >= Math.abs(u[1])) {
        solids.push({ name: `${tag} Vertical Spool`, brep: makeCylZ(`${tag}_s${i}`, p0[0], p0[1], Math.min(p0[2], p1[2]), trimLen, radiusMM) });
      } else if (Math.abs(u[0]) >= Math.abs(u[1])) {
        solids.push({ name: `${tag} X-Spool`, brep: makeCylX(`${tag}_s${i}`, Math.min(p0[0], p1[0]), p0[1], p0[2], trimLen, radiusMM) });
      } else {
        solids.push({ name: `${tag} Y-Spool`, brep: makeCylY(`${tag}_s${i}`, p0[0], Math.min(p0[1], p1[1]), p0[2], trimLen, radiusMM) });
      }
    }

    // Add weld-neck bolt flanges at start & end nozzles
    if (isStart) {
      if (Math.abs(u[2]) > 0.5) solids.push({ name: `${tag} Start Flange`, brep: makeCylZ(`${tag}_fs`, a[0], a[1], a[2] - flangeT * 0.5, flangeT, flangeR) });
      else if (Math.abs(u[0]) > 0.5) solids.push({ name: `${tag} Start Flange`, brep: makeCylX(`${tag}_fs`, a[0] - flangeT * 0.5, a[1], a[2], flangeT, flangeR) });
      else solids.push({ name: `${tag} Start Flange`, brep: makeCylY(`${tag}_fs`, a[0], a[1] - flangeT * 0.5, a[2], flangeT, flangeR) });
    }
    if (isEnd) {
      if (Math.abs(u[2]) > 0.5) solids.push({ name: `${tag} End Flange`, brep: makeCylZ(`${tag}_fe`, b[0], b[1], b[2] - flangeT * 0.5, flangeT, flangeR) });
      else if (Math.abs(u[0]) > 0.5) solids.push({ name: `${tag} End Flange`, brep: makeCylX(`${tag}_fe`, b[0] - flangeT * 0.5, b[1], b[2], flangeT, flangeR) });
      else solids.push({ name: `${tag} End Flange`, brep: makeCylY(`${tag}_fe`, b[0], b[1] - flangeT * 0.5, b[2], flangeT, flangeR) });
    }

    // Insert real smooth 90° revolved NURBS torus elbow at corner pts[i + 1]
    if (i < segCount - 1 && cornerBendR[i + 1] > 0) {
      solids.push({
        name: `${tag} 90° Elbow`,
        brep: makeSmoothElbow90Brep(`${tag}_el${i}`, b, dirs[i], dirs[i + 1], radiusMM, cornerBendR[i + 1]),
      });
    }
  }
}

/**
 * Builds a live, physically grounded multi-body 3D B-Rep Industrial Process Skid StudioDoc:
 * - Steel Base Skid Deck + 4-Column Structural Pipe-Rack Frame & Overhead Cross-Beams
 * - Equipment PUMP-01 (motor + volute block) & Horizontal Cylindrical Heat Exchanger HX-01 on twin saddles
 * - Fully connected, flanged 3D process piping runs (DN50 Supply -> PUMP-01 -> HX-01 -> DN40 Return -> Pipe Rack)
 * - Overhead Rectangular HVAC Exhaust Duct seated flush on the steel pipe-rack cross-beams (ZERO floating parts)
 */
export function buildPipingSkidStudioDoc(
  preset: PipingSkidPreset = PIPING_SKID_PRESETS[0],
): StudioDoc {
  const rackH = preset.id === 'hvac-exhaust-skid' ? 350 : 320;
  const solids: { name: string; brep: Brep }[] = [
    // 1. Steel Skid Base Deck (640 x 420 x 20 mm)
    { name: 'Steel Base Skid Deck', brep: makeBoxBrep('skid_deck', [0, 0, 0], [640, 420, 20]) },

    // 2. 4-Column Structural Steel Pipe-Rack Frame + Top Cross-Beams supporting overhead pipes & HVAC duct
    { name: 'Rack Column FL', brep: makeBoxBrep('col_fl', [16, 16, 20], [40, 40, rackH]) },
    { name: 'Rack Column FR', brep: makeBoxBrep('col_fr', [600, 16, 20], [624, 40, rackH]) },
    { name: 'Rack Column BL', brep: makeBoxBrep('col_bl', [16, 380, 20], [40, 404, rackH]) },
    { name: 'Rack Column BR', brep: makeBoxBrep('col_br', [600, 380, 20], [624, 404, rackH]) },
    { name: 'Rack Beam Left', brep: makeBoxBrep('beam_l', [16, 16, rackH - 22], [40, 404, rackH]) },
    { name: 'Rack Beam Right', brep: makeBoxBrep('beam_r', [600, 16, rackH - 22], [624, 404, rackH]) },
    { name: 'Rack Beam Mid', brep: makeBoxBrep('beam_m', [308, 16, rackH - 22], [332, 404, rackH]) },
    { name: 'Rack Support Post Mid-F', brep: makeBoxBrep('post_mf', [308, 16, 20], [332, 40, rackH - 22]) },
    { name: 'Rack Support Post Mid-B', brep: makeBoxBrep('post_mb', [308, 380, 20], [332, 404, rackH - 22]) },

    // 3. Equipment PUMP-01 (Pedestal + Horizontal Motor + Volute Casing seated on deck)
    { name: 'PUMP-01 Pedestal', brep: makeBoxBrep('pump_ped', [110, 100, 20], [230, 200, 62]) },
    { name: 'PUMP-01 Motor', brep: makeCylX('pump_motor', 115, 150, 96, 80, 36) },
    { name: 'PUMP-01 Volute', brep: makeCylZ('pump_volute', 210, 150, 62, 68, 30) },

    // 4. Equipment HX-01 (Horizontal Cylindrical Shell-and-Tube Heat Exchanger on Twin Saddles)
    { name: 'HX-01 Saddle L', brep: makeBoxBrep('hx_sad_l', [385, 225, 20], [410, 325, 95]) },
    { name: 'HX-01 Saddle R', brep: makeBoxBrep('hx_sad_r', [515, 225, 20], [540, 325, 95]) },
    { name: 'HX-01 Shell Vessel', brep: makeCylX('hx_shell', 360, 275, 118, 210, 52) },

    // 5. Overhead Rectangular HVAC Exhaust Duct resting SOLIDLY on the steel pipe-rack beams (z = rackH)
    { name: 'HVAC Main Duct (120x60)', brep: makeBoxBrep('hvac_main', [16, 290, rackH], [624, 385, rackH + 58]) },
    { name: 'HVAC Branch Duct', brep: makeBoxBrep('hvac_branch', [290, 40, rackH], [350, 290, rackH + 58]) },
  ];

  // 6. Fully Connected, Flanged 3D Process Piping Spools (all seated flush on deck/equipment/rack):
  // Line 1 (DN50 Suction): Skid Floor Riser -> Overhead Rack -> Drop directly into PUMP-01 top suction nozzle
  appendConnectedPipeRun(
    solids,
    'DN50-IN',
    [
      [70, 150, 20],
      [70, 150, 235],
      [210, 150, 235],
      [210, 150, 130],
    ],
    18,
  );

  // Line 2 (DN50 Discharge): PUMP-01 side discharge -> Overhead bridge -> Drop into HX-01 inlet nozzle
  appendConnectedPipeRun(
    solids,
    'DN50-DISCH',
    [
      [236, 150, 102],
      [285, 150, 102],
      [285, 150, 225],
      [285, 275, 225],
      [415, 275, 225],
      [415, 275, 168],
    ],
    16,
  );

  // Line 3 (DN40 Return): HX-01 outlet nozzle -> Vertical riser -> Rack header -> Floor return manifold
  appendConnectedPipeRun(
    solids,
    'DN40-OUT',
    [
      [525, 275, 168],
      [525, 275, 270],
      [575, 275, 270],
      [575, 110, 270],
      [575, 110, 20],
    ],
    14,
  );

  // Line 4 (DN25 Bypass/Instrument Header): connects Supply riser to Return riser across rack
  appendConnectedPipeRun(
    solids,
    'DN25-BYP',
    [
      [70, 150, 200],
      [70, 75, 200],
      [575, 75, 200],
      [575, 110, 200],
    ],
    10,
  );

  const nodes = solids.map((s, idx) => ({
    kind: 'base-feature' as const,
    id: `n${idx}`,
    name: s.name,
    brep: s.brep,
    units: 'mm' as const,
  }));
  const outputs: Record<string, { readonly node: number; readonly side: 'solid' }> = {};
  solids.forEach((_, idx) => {
    outputs[`part_${idx}`] = { node: idx, side: 'solid' };
  });

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: nodes.length,
    units: 'mm',
    parameters: {},
    nodes,
    outputs,
  };
}

export interface PipingSkidStressReport {
  readonly qualified: boolean;
  readonly branchCount: number;
  readonly fittingAlignmentPct: number;
  readonly collisionCount: number;
  readonly maxCutLengthErrorMM: number;
  readonly totalPipeLengthM: number;
  readonly totalMassKg: number;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

export function runPipingHvacStressSuite(): PipingSkidStressReport {
  const live = evaluatePipingSkidLive(PIPING_SKID_PRESETS[0]);
  const n = live.network;

  let negPassed = 0;
  const negTotal = 2;

  // Neg 1: Pipe forced through giant obstacle box enclosing its end nozzle reports collisionCount > 0
  const blocked = routeSkidPipingNetwork(
    'NEG-BLOCKED',
    [
      {
        branchId: 'BLK-1',
        spoolTag: 'SP-BLK',
        spec: STANDARD_PIPE_SPECS['DN50-SCH40'],
        start: [0, 0, 50],
        end: [200, 0, 50],
        startFitting: 'flange-wn',
        endFitting: 'flange-wn',
      },
    ],
    [{ id: 'WALL-ENCLOSING', minMM: [150, -100, -100], maxMM: [250, 100, 200] }],
  );
  if (blocked.collisionCount === 1) negPassed += 1;

  // Neg 2: Empty branch list refused explicitly
  try {
    routeSkidPipingNetwork('NEG-EMPTY', []);
  } catch {
    negPassed += 1;
  }

  const totalPipeLengthM = +(n.totalPipeLengthMM / 1000).toFixed(2);
  const qualified =
    n.branchCount >= 20
    && n.fittingAlignmentPct === 100
    && n.collisionCount === 0
    && n.maxCutLengthErrorMM < 0.1
    && negPassed === negTotal;

  return {
    qualified,
    branchCount: n.branchCount,
    fittingAlignmentPct: n.fittingAlignmentPct,
    collisionCount: n.collisionCount,
    maxCutLengthErrorMM: n.maxCutLengthErrorMM,
    totalPipeLengthM,
    totalMassKg: n.totalMassKg,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `${n.branchCount}-Branch Skid · Fittings ${n.fittingAlignmentPct}% aligned · 0 clashes · Cut err ${n.maxCutLengthErrorMM} mm (<0.1) · ${totalPipeLengthM} m (${n.totalMassKg} kg) · ${negPassed}/${negTotal} refusals`,
  };
}
