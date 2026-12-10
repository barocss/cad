import { extrudeProfileWithHoles, tessellateBrep } from '@barocss/cad';
import {
  designMoldCoolingChannels,
  findOptimalPullDirection,
  MOLD_RESINS,
  type MoldCoolingDesignResult,
  type MoldMeshInput,
  type MoldResinId,
  type MoldVec3,
  type OptimalPullDirectionResult,
} from '@barocss/cad-cae/mold';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type MoldPullSourceId =
  | 'active-doc'
  | 'enclosure-shell'
  | 'ribbed-flange';

export const MOLD_PULL_SOURCES: readonly {
  readonly id: MoldPullSourceId;
  readonly label: string;
}[] = [
  { id: 'active-doc', label: 'Active Viewport Solid' },
  { id: 'enclosure-shell', label: 'Enclosure Housing (80×50×24 mm)' },
  { id: 'ribbed-flange', label: 'Flanged Bracket (70×70×18 mm)' },
];

export const MOLD_RESIN_OPTIONS: readonly {
  readonly value: MoldResinId;
  readonly label: string;
}[] = [
  { value: 'abs', label: 'ABS (0.5% shrink)' },
  { value: 'pp', label: 'Polypropylene PP (1.5%)' },
  { value: 'pc', label: 'Polycarbonate PC (0.6%)' },
  { value: 'pa66', label: 'Nylon PA66 (1.4%)' },
  { value: 'pom', label: 'Acetal POM (2.0%)' },
  { value: 'hdpe', label: 'HDPE (2.2%)' },
];

export const CANDIDATE_PULL_AXES: readonly MoldVec3[] = [
  [0, 0, 1],
  [0, 1, 0],
  [1, 0, 0],
];

export interface MoldPullCoolingInput {
  readonly sourceId: MoldPullSourceId;
  readonly resin: MoldResinId;
  readonly minDraftDeg: number;
  readonly wallThicknessMM: number;
  readonly channelDiaMM: number;
  readonly flowRateLPerMin: number;
}

export const MOLD_PULL_COOLING_DEFAULTS: MoldPullCoolingInput = {
  sourceId: 'active-doc',
  resin: 'abs',
  minDraftDeg: 1.5,
  wallThicknessMM: 2.5,
  channelDiaMM: 8,
  flowRateLPerMin: 5.0,
};

export interface MoldPullCoolingEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sourceUsed: 'active-doc' | 'preset';
  readonly bestAxisLabel: string;
  readonly pullResult: OptimalPullDirectionResult | null;
  readonly coolingResult: MoldCoolingDesignResult | null;
  readonly diagramSvg: string;
}

function axisLabel(dir: MoldVec3): string {
  const ax = Math.abs(dir[0]);
  const ay = Math.abs(dir[1]);
  const az = Math.abs(dir[2]);
  if (az >= ax && az >= ay) return dir[2] >= 0 ? '+Z' : '-Z';
  if (ay >= ax) return dir[1] >= 0 ? '+Y' : '-Y';
  return dir[0] >= 0 ? '+X' : '-X';
}

function computeMeshBounds(
  mesh: MoldMeshInput,
): readonly [MoldVec3, MoldVec3] {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
    const x = mesh.positions[i];
    const y = mesh.positions[i + 1];
    const z = mesh.positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    return [
      [0, 0, 0],
      [60, 40, 20],
    ];
  }
  return [
    [minX, minY, minZ],
    [maxX, maxY, maxZ],
  ];
}

function buildPresetMesh(sourceId: MoldPullSourceId): MoldMeshInput {
  const w = sourceId === 'ribbed-flange' ? 70 : 80;
  const d = sourceId === 'ribbed-flange' ? 70 : 50;
  const h = sourceId === 'ribbed-flange' ? 18 : 24;
  const brep = extrudeProfileWithHoles({
    id: `mold_preset_${sourceId}`,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [w, 0] },
      { kind: 'line', start: [w, d] },
      { kind: 'line', start: [0, d] },
    ],
    height: h,
  });
  const tess = tessellateBrep(brep);
  return {
    positions: tess.positions,
    indices: tess.indices,
  };
}

function resolveMoldMesh(
  doc: StudioDoc,
  sourceId: MoldPullSourceId,
): { readonly mesh: MoldMeshInput; readonly sourceUsed: 'active-doc' | 'preset' } {
  if (sourceId === 'active-doc') {
    try {
      const snap = snapshotOf(doc);
      for (const out of Object.values(snap.outputs)) {
        if (out.brep && out.brep.faces.length > 0) {
          const tess = tessellateBrep(out.brep);
          if (tess.indices.length >= 12) {
            return {
              mesh: { positions: tess.positions, indices: tess.indices },
              sourceUsed: 'active-doc',
            };
          }
        }
      }
    } catch {
      // fall through to preset
    }
  }
  return { mesh: buildPresetMesh(sourceId), sourceUsed: 'preset' };
}

function renderPullAndCoolingSvg(
  pull: OptimalPullDirectionResult,
  cooling: MoldCoolingDesignResult,
  resinName: string,
): string {
  const W = 320;
  const H = 166;
  const maxScore = Math.max(1, ...pull.candidates.map((c) => c.score));

  const rows = pull.candidates
    .map((c, idx) => {
      const y = 38 + idx * 28;
      const lbl = axisLabel(c.pullDirection);
      const isBest = idx === 0;
      const barW = Math.max(8, Math.min(138, (c.score / maxScore) * 138));
      const fill = isBest ? '#22c55e' : '#38bdf8';
      return [
        `<text x="12" y="${y}" fill="${isBest ? '#86efac' : '#e2e8f0'}" font-family="monospace" font-size="9" font-weight="bold">${lbl}${isBest ? ' ★' : ''}</text>`,
        `<rect x="48" y="${y - 9}" width="140" height="11" rx="2" fill="#1e293b"/>`,
        `<rect x="48" y="${y - 9}" width="${barW.toFixed(1)}" height="11" rx="2" fill="${fill}" opacity="0.85"/>`,
        `<text x="196" y="${y}" fill="#cbd5e1" font-family="monospace" font-size="8.5">UC ${c.undercutAreaMM2.toFixed(0)} · Proj ${(c.projectedAreaMM2 / 100).toFixed(1)}cm²</text>`,
      ].join('');
    })
    .join('');

  const flowColor = cooling.isTurbulentFlow ? '#22c55e' : '#f59e0b';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="18" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">OPTIMAL PULL AXIS SCORE (LOWER = BETTER) · ${resinName}</text>`,
    rows,
    `<line x1="12" y1="118" x2="${W - 12}" y2="118" stroke="#334155" stroke-width="1"/>`,
    `<text x="12" y="135" fill="${flowColor}" font-family="monospace" font-size="9" font-weight="bold">COOLING: ${cooling.channels.length} CH · Re ${Math.round(cooling.reynoldsNumber)} (${cooling.isTurbulentFlow ? 'TURBULENT' : 'LAMINAR'})</text>`,
    `<text x="12" y="153" fill="#94a3b8" font-family="monospace" font-size="8.5">Cycle ${cooling.estimatedCoolingTimeSec.toFixed(1)} s · Clamp ${pull.bestAnalysis.recommendedClampingForceKN.toFixed(0)} kN · ΔP ${(cooling.estimatedPressureDropBar * 100).toFixed(1)} kPa</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateMoldPullCooling(
  doc: StudioDoc,
  input: MoldPullCoolingInput,
): MoldPullCoolingEvalResult {
  const minDraftAngleDeg = Math.max(0.2, Math.min(10, input.minDraftDeg));
  const wallThicknessMM = Math.max(0.6, Math.min(12, input.wallThicknessMM));
  const channelDiameterMM = Math.max(4, Math.min(16, input.channelDiaMM));
  const flowRateLPerMin = Math.max(0.5, Math.min(25, input.flowRateLPerMin));

  try {
    const { mesh, sourceUsed } = resolveMoldMesh(doc, input.sourceId);
    const pullResult = findOptimalPullDirection(mesh, CANDIDATE_PULL_AXES, {
      minDraftAngleDeg,
      detectUndercuts: true,
    });
    const bounds = computeMeshBounds(mesh);
    const coolingResult = designMoldCoolingChannels({
      partBoundsMM: bounds,
      wallThicknessMM,
      resin: input.resin,
      channelDiameterMM,
      flowRateLPerMin,
    });
    const resinName = MOLD_RESINS[input.resin].name;
    const diagramSvg = renderPullAndCoolingSvg(
      pullResult,
      coolingResult,
      resinName,
    );
    return {
      valid: true,
      error: null,
      sourceUsed,
      bestAxisLabel: axisLabel(pullResult.bestPullDirection),
      pullResult,
      coolingResult,
      diagramSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceUsed: 'preset',
      bestAxisLabel: '+Z',
      pullResult: null,
      coolingResult: null,
      diagramSvg: '',
    };
  }
}
