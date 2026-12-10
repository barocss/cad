import {
  beamSectionHollowBox,
  beamSectionHollowTube,
  beamSectionRectangle,
  solveSpaceFrame3D,
  type BeamSectionProperties,
  type FrameMaterialSpec,
  type FrameMemberInput,
  type FrameNodeInput,
  type FrameSupportConstraint,
  type SolvedFrameMember,
  type SpaceFrameInput,
  type SpaceFrameSolution,
} from '@barocss/cad-cae/structural';

export type SpaceFramePresetId = 'portal-gantry' | 'warren-truss' | 'equipment-skid';
export type SpaceFrameProfileKind = 'hollow-box' | 'hollow-tube' | 'rectangle';
export type SpaceFrameMaterialId = 'steel-a36' | 'steel-4140' | 'al-6061-t6' | 'ti-6al-4v';

export interface SpaceFramePresetOption {
  readonly id: SpaceFramePresetId;
  readonly label: string;
  readonly subtitle: string;
  readonly defaultSpanMM: number;
  readonly defaultHeightMM: number;
  readonly defaultVerticalLoadN: number;
  readonly defaultLateralLoadN: number;
  readonly defaultProfile: SpaceFrameProfileKind;
  readonly defaultWidthMM: number;
  readonly defaultDepthMM: number;
  readonly defaultWallMM: number;
}

export interface SpaceFrameMaterialOption {
  readonly id: SpaceFrameMaterialId;
  readonly label: string;
  readonly spec: FrameMaterialSpec;
}

export interface SpaceFrameProfileOption {
  readonly id: SpaceFrameProfileKind;
  readonly label: string;
}

export const SPACE_FRAME_PRESET_OPTIONS: readonly SpaceFramePresetOption[] = [
  {
    id: 'portal-gantry',
    label: 'Portal Gantry Frame',
    subtitle: 'Fixed-base 2D portal frame with hoist & lateral braking load',
    defaultSpanMM: 1600,
    defaultHeightMM: 1200,
    defaultVerticalLoadN: 8000,
    defaultLateralLoadN: 1500,
    defaultProfile: 'hollow-box',
    defaultWidthMM: 60,
    defaultDepthMM: 60,
    defaultWallMM: 4,
  },
  {
    id: 'warren-truss',
    label: 'Cantilever Warren Truss',
    subtitle: '2-bay triangulated cantilever truss with tip payload',
    defaultSpanMM: 1800,
    defaultHeightMM: 450,
    defaultVerticalLoadN: 5000,
    defaultLateralLoadN: 400,
    defaultProfile: 'hollow-tube',
    defaultWidthMM: 42,
    defaultDepthMM: 42,
    defaultWallMM: 3,
  },
  {
    id: 'equipment-skid',
    label: '3D Equipment Skid Frame',
    subtitle: '8-node 3D space frame with top payload & lateral racking',
    defaultSpanMM: 1200,
    defaultHeightMM: 900,
    defaultVerticalLoadN: 12000,
    defaultLateralLoadN: 2000,
    defaultProfile: 'hollow-box',
    defaultWidthMM: 50,
    defaultDepthMM: 50,
    defaultWallMM: 4,
  },
];

export const SPACE_FRAME_MATERIAL_OPTIONS: readonly SpaceFrameMaterialOption[] = [
  {
    id: 'steel-a36',
    label: 'ASTM A36 Structural Steel (250 MPa)',
    spec: {
      name: 'ASTM A36 Steel',
      youngsModulusMPa: 200_000,
      poissonRatio: 0.3,
      yieldStrengthMPa: 250,
      densityGPerCm3: 7.85,
    },
  },
  {
    id: 'steel-4140',
    label: 'AISI 4140 Alloy Steel (655 MPa)',
    spec: {
      name: 'AISI 4140 Steel',
      youngsModulusMPa: 205_000,
      poissonRatio: 0.29,
      yieldStrengthMPa: 655,
      densityGPerCm3: 7.85,
    },
  },
  {
    id: 'al-6061-t6',
    label: 'Al 6061-T6 Extrusion (276 MPa)',
    spec: {
      name: 'Al 6061-T6',
      youngsModulusMPa: 68_900,
      poissonRatio: 0.33,
      yieldStrengthMPa: 276,
      densityGPerCm3: 2.7,
    },
  },
  {
    id: 'ti-6al-4v',
    label: 'Ti-6Al-4V Grade 5 (880 MPa)',
    spec: {
      name: 'Ti-6Al-4V',
      youngsModulusMPa: 113_800,
      poissonRatio: 0.34,
      yieldStrengthMPa: 880,
      densityGPerCm3: 4.43,
    },
  },
];

export const SPACE_FRAME_PROFILE_OPTIONS: readonly SpaceFrameProfileOption[] = [
  { id: 'hollow-box', label: 'Hollow Box (SHS/RHS)' },
  { id: 'hollow-tube', label: 'Round Tube (CHS)' },
  { id: 'rectangle', label: 'Solid Bar' },
];

const FIXED_6DOF_SUPPORT: FrameSupportConstraint = {
  tx: true,
  ty: true,
  tz: true,
  rx: true,
  ry: true,
  rz: true,
};

const GRAVITY_Z_DOWN: [number, number, number] = [0, 0, -9.81];

export interface SpaceFrameCalcInput {
  readonly presetId: SpaceFramePresetId;
  readonly profileKind: SpaceFrameProfileKind;
  readonly sectionWidthMM: number;
  readonly sectionHeightMM: number;
  readonly wallThicknessMM: number;
  readonly materialId: SpaceFrameMaterialId;
  readonly spanMM: number;
  readonly heightMM: number;
  readonly verticalLoadN: number;
  readonly lateralLoadN: number;
  readonly includeGravity: boolean;
}

export type SpaceFrameStatus = 'pass' | 'marginal' | 'fail';

export interface SpaceFrameEvaluation {
  readonly inputSpec: SpaceFrameInput;
  readonly section: BeamSectionProperties;
  readonly material: FrameMaterialSpec;
  readonly solution: SpaceFrameSolution;
  readonly governingMember: SolvedFrameMember | null;
  readonly utilizationPct: number;
  readonly status: SpaceFrameStatus;
}

export interface SpaceFrameWireframeLine {
  readonly id: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly dx1: number;
  readonly dy1: number;
  readonly dx2: number;
  readonly dy2: number;
  readonly stressRatio: number;
}

export interface SpaceFrameWireframeSupport {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface SpaceFrameWireframeSvgModel {
  readonly width: number;
  readonly height: number;
  readonly scaleFactor: number;
  readonly lines: readonly SpaceFrameWireframeLine[];
  readonly supports: readonly SpaceFrameWireframeSupport[];
}

export function getSpaceFramePreset(id: SpaceFramePresetId): SpaceFramePresetOption {
  return SPACE_FRAME_PRESET_OPTIONS.find(p => p.id === id) ?? SPACE_FRAME_PRESET_OPTIONS[0];
}

export function getSpaceFrameMaterial(id: SpaceFrameMaterialId): FrameMaterialSpec {
  return (SPACE_FRAME_MATERIAL_OPTIONS.find(m => m.id === id) ?? SPACE_FRAME_MATERIAL_OPTIONS[0]).spec;
}

export function buildBeamSection(
  profileKind: SpaceFrameProfileKind,
  widthMM: number,
  heightMM: number,
  wallMM: number,
): BeamSectionProperties {
  const safeW = Math.max(8, widthMM);
  const safeH = Math.max(8, heightMM);
  if (profileKind === 'hollow-tube') {
    const safeWall = Math.max(0.8, Math.min(wallMM, safeW * 0.45));
    return beamSectionHollowTube(safeW, safeWall);
  }
  if (profileKind === 'hollow-box') {
    const safeWall = Math.max(0.8, Math.min(wallMM, Math.min(safeW, safeH) * 0.42));
    return beamSectionHollowBox(safeW, safeH, safeWall);
  }
  return beamSectionRectangle(safeW, safeH);
}

export function buildSpaceFrameInput(input: SpaceFrameCalcInput): {
  readonly spec: SpaceFrameInput;
  readonly section: BeamSectionProperties;
  readonly material: FrameMaterialSpec;
} {
  const span = Math.max(200, input.spanMM);
  const height = Math.max(150, input.heightMM);
  const vLoad = Math.max(0, input.verticalLoadN);
  const latLoad = input.lateralLoadN;
  const section = buildBeamSection(
    input.profileKind,
    input.sectionWidthMM,
    input.sectionHeightMM,
    input.wallThicknessMM,
  );
  const material = getSpaceFrameMaterial(input.materialId);

  let nodes: FrameNodeInput[];
  let members: FrameMemberInput[];

  if (input.presetId === 'warren-truss') {
    const bay = span / 2;
    nodes = [
      { id: 'N1', position: [0, 0, 0], support: FIXED_6DOF_SUPPORT },
      { id: 'N2', position: [0, 0, height], support: FIXED_6DOF_SUPPORT },
      { id: 'N3', position: [bay, 0, 0] },
      { id: 'N4', position: [bay, 0, height] },
      { id: 'N5', position: [span, 0, 0], forceN: [latLoad, 0, -vLoad] },
      { id: 'N6', position: [span, 0, height] },
    ];
    const pairs: readonly (readonly [string, string, string])[] = [
      ['M1-Bot1', 'N1', 'N3'],
      ['M2-Bot2', 'N3', 'N5'],
      ['M3-Top1', 'N2', 'N4'],
      ['M4-Top2', 'N4', 'N6'],
      ['M5-Vert1', 'N3', 'N4'],
      ['M6-Vert2', 'N5', 'N6'],
      ['M7-Diag1', 'N2', 'N3'],
      ['M8-Diag2', 'N3', 'N6'],
    ];
    members = pairs.map(([id, startNode, endNode]) => ({
      id,
      startNode,
      endNode,
      section,
      material,
      elementType: 'beam',
      bucklingK: 1.0,
    }));
  } else if (input.presetId === 'equipment-skid') {
    const depth = Math.max(250, span * 0.65);
    const cornerV = vLoad / 4;
    const cornerLat = latLoad / 2;
    nodes = [
      { id: 'B1', position: [0, 0, 0], support: FIXED_6DOF_SUPPORT },
      { id: 'B2', position: [span, 0, 0], support: FIXED_6DOF_SUPPORT },
      { id: 'B3', position: [span, depth, 0], support: FIXED_6DOF_SUPPORT },
      { id: 'B4', position: [0, depth, 0], support: FIXED_6DOF_SUPPORT },
      { id: 'T1', position: [0, 0, height], forceN: [cornerLat, 0, -cornerV] },
      { id: 'T2', position: [span, 0, height], forceN: [0, 0, -cornerV] },
      { id: 'T3', position: [span, depth, height], forceN: [0, 0, -cornerV] },
      { id: 'T4', position: [0, depth, height], forceN: [cornerLat, 0, -cornerV] },
    ];
    const pairs: readonly (readonly [string, string, string])[] = [
      ['C1-Col', 'B1', 'T1'],
      ['C2-Col', 'B2', 'T2'],
      ['C3-Col', 'B3', 'T3'],
      ['C4-Col', 'B4', 'T4'],
      ['R1-Front', 'T1', 'T2'],
      ['R2-Right', 'T2', 'T3'],
      ['R3-Back', 'T3', 'T4'],
      ['R4-Left', 'T4', 'T1'],
      ['X1-Brace', 'B1', 'T2'],
      ['X2-Brace', 'B4', 'T3'],
    ];
    members = pairs.map(([id, startNode, endNode]) => ({
      id,
      startNode,
      endNode,
      section,
      material,
      elementType: 'beam',
      bucklingK: id.startsWith('C') ? 1.2 : 1.0,
    }));
  } else {
    // portal-gantry (default)
    nodes = [
      { id: 'B1', position: [0, 0, 0], support: FIXED_6DOF_SUPPORT },
      { id: 'B2', position: [span, 0, 0], support: FIXED_6DOF_SUPPORT },
      { id: 'T1', position: [0, 0, height], forceN: [latLoad, 0, 0] },
      { id: 'TM', position: [span * 0.5, 0, height], forceN: [0, 0, -vLoad] },
      { id: 'T2', position: [span, 0, height] },
    ];
    const pairs: readonly (readonly [string, string, string])[] = [
      ['C1-LeftCol', 'B1', 'T1'],
      ['C2-RightCol', 'B2', 'T2'],
      ['G1-BeamL', 'T1', 'TM'],
      ['G2-BeamR', 'TM', 'T2'],
    ];
    members = pairs.map(([id, startNode, endNode]) => ({
      id,
      startNode,
      endNode,
      section,
      material,
      elementType: 'beam',
      bucklingK: id.startsWith('C') ? 1.2 : 1.0,
    }));
  }

  return {
    spec: {
      nodes,
      members,
      gravityMPerS2: input.includeGravity ? GRAVITY_Z_DOWN : undefined,
    },
    section,
    material,
  };
}

export function evaluateSpaceFrameDsm(input: SpaceFrameCalcInput): SpaceFrameEvaluation {
  const { spec, section, material } = buildSpaceFrameInput(input);
  const solution = solveSpaceFrame3D(spec);
  let governingMember: SolvedFrameMember | null = null;
  for (const m of solution.members) {
    if (!governingMember || m.maxVonMisesMPa > governingMember.maxVonMisesMPa) {
      governingMember = m;
    }
  }
  const yieldMPa = material.yieldStrengthMPa ?? 250;
  const utilizationPct = yieldMPa > 0 ? (solution.maxVonMisesMPa / yieldMPa) * 100 : 0;
  const minYieldSf = solution.minYieldSafetyFactor ?? Number.POSITIVE_INFINITY;
  const minBucklingSf = solution.minBucklingSafetyFactor;
  const minSf = Math.min(minYieldSf, minBucklingSf);
  const status: SpaceFrameStatus = minSf >= 1.5 ? 'pass' : minSf >= 1.0 ? 'marginal' : 'fail';
  return {
    inputSpec: spec,
    section,
    material,
    solution,
    governingMember,
    utilizationPct,
    status,
  };
}

function projectIso(p: readonly [number, number, number]): readonly [number, number] {
  // Clean isometric projection: +X right-down, +Y back-right, +Z up
  const u = p[0] * 0.866 + p[1] * 0.5;
  const v = -(p[2] + p[1] * 0.35 - p[0] * 0.18);
  return [u, v];
}

export function buildSpaceFrameWireframeSvg(
  spec: SpaceFrameInput,
  solution: SpaceFrameSolution,
  yieldMPa: number,
  width = 280,
  height = 148,
): SpaceFrameWireframeSvgModel {
  const pad = 20;
  const nodeMap = new Map(solution.nodes.map(n => [n.id, n]));
  const supportSet = new Set(
    spec.nodes
      .filter(n => n.support && (n.support.tx || n.support.ty || n.support.tz))
      .map(n => n.id),
  );

  // Compute auto-amplification so max deflection is visually legible (~10% of frame extent)
  const rawPts = solution.nodes.map(n => projectIso(n.position));
  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  for (const [u, v] of rawPts) {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const extent = Math.max(100, Math.hypot(maxU - minU, maxV - minV));
  const scaleFactor =
    solution.maxDisplacementMM > 1e-6
      ? Math.min(250, Math.max(1, (extent * 0.085) / solution.maxDisplacementMM))
      : 1;

  // Include deformed bounds so SVG never clips
  for (const n of solution.nodes) {
    const defPos: readonly [number, number, number] = [
      n.position[0] + n.displacementMM[0] * scaleFactor,
      n.position[1] + n.displacementMM[1] * scaleFactor,
      n.position[2] + n.displacementMM[2] * scaleFactor,
    ];
    const [du, dv] = projectIso(defPos);
    if (du < minU) minU = du;
    if (du > maxU) maxU = du;
    if (dv < minV) minV = dv;
    if (dv > maxV) maxV = dv;
  }

  const spanU = Math.max(1, maxU - minU);
  const spanV = Math.max(1, maxV - minV);
  const fit = Math.min((width - pad * 2) / spanU, (height - pad * 2) / spanV);
  const offsetX = (width - spanU * fit) * 0.5 - minU * fit;
  const offsetY = (height - spanV * fit) * 0.5 - minV * fit;

  const toScreen = (p: readonly [number, number, number]): readonly [number, number] => {
    const [u, v] = projectIso(p);
    return [Number((u * fit + offsetX).toFixed(1)), Number((v * fit + offsetY).toFixed(1))];
  };

  const lines: SpaceFrameWireframeLine[] = [];
  for (const m of solution.members) {
    const n1 = nodeMap.get(m.startNode);
    const n2 = nodeMap.get(m.endNode);
    if (!n1 || !n2) continue;
    const [x1, y1] = toScreen(n1.position);
    const [x2, y2] = toScreen(n2.position);
    const [dx1, dy1] = toScreen([
      n1.position[0] + n1.displacementMM[0] * scaleFactor,
      n1.position[1] + n1.displacementMM[1] * scaleFactor,
      n1.position[2] + n1.displacementMM[2] * scaleFactor,
    ]);
    const [dx2, dy2] = toScreen([
      n2.position[0] + n2.displacementMM[0] * scaleFactor,
      n2.position[1] + n2.displacementMM[1] * scaleFactor,
      n2.position[2] + n2.displacementMM[2] * scaleFactor,
    ]);
    const stressRatio = yieldMPa > 0 ? m.maxVonMisesMPa / yieldMPa : 0;
    lines.push({ id: m.id, x1, y1, x2, y2, dx1, dy1, dx2, dy2, stressRatio });
  }

  const supports: SpaceFrameWireframeSupport[] = [];
  for (const n of solution.nodes) {
    if (!supportSet.has(n.id)) continue;
    const [x, y] = toScreen(n.position);
    supports.push({ id: n.id, x, y });
  }

  return { width, height, scaleFactor, lines, supports };
}

export function formatSpaceFrameSf(sf: number | null): string {
  if (sf == null) return '—';
  if (!Number.isFinite(sf)) return '∞ (Tens)';
  if (sf > 99) return '>99×';
  return `${sf.toFixed(2)}×`;
}
