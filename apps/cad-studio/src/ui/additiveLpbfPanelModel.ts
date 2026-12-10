import {
  LPBF_METAL_ALLOYS,
  analyzeLpbfProcessWindow,
  rankBuildOrientations,
  type BuildVec3,
  type LpbfMetalAlloyId,
  type LpbfProcessWindowResult,
  type RankedBuildOrientation,
} from '@barocss/cad-cae/manufacturing';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';

export interface LpbfAlloyOption {
  readonly id: LpbfMetalAlloyId;
  readonly label: string;
  readonly defaultPowerW: number;
  readonly defaultScanMMPerSec: number;
  readonly defaultHatchMM: number;
  readonly defaultLayerMM: number;
}

export const LPBF_ALLOY_OPTIONS: readonly LpbfAlloyOption[] = [
  {
    id: 'ti6al4v',
    label: 'Ti-6Al-4V Grade 23 (LPBF)',
    defaultPowerW: 280,
    defaultScanMMPerSec: 1200,
    defaultHatchMM: 0.12,
    defaultLayerMM: 0.03,
  },
  {
    id: 'alsi10mg',
    label: 'AlSi10Mg Aluminum (LPBF)',
    defaultPowerW: 370,
    defaultScanMMPerSec: 1300,
    defaultHatchMM: 0.15,
    defaultLayerMM: 0.03,
  },
  {
    id: 'in718',
    label: 'Inconel 718 Superalloy (LPBF)',
    defaultPowerW: 285,
    defaultScanMMPerSec: 960,
    defaultHatchMM: 0.11,
    defaultLayerMM: 0.04,
  },
  {
    id: 'ss316l',
    label: 'AISI 316L Stainless (LPBF)',
    defaultPowerW: 250,
    defaultScanMMPerSec: 900,
    defaultHatchMM: 0.10,
    defaultLayerMM: 0.04,
  },
  {
    id: 'm300-maraging',
    label: '18Ni300 Maraging Steel (LPBF)',
    defaultPowerW: 285,
    defaultScanMMPerSec: 960,
    defaultHatchMM: 0.10,
    defaultLayerMM: 0.04,
  },
] as const;

export interface NamedBuildDirection {
  readonly label: string;
  readonly dir: BuildVec3;
}

export const BUILD_ORIENTATION_CANDIDATES: readonly NamedBuildDirection[] = [
  { label: '+Z Upright', dir: [0, 0, 1] },
  { label: '-Z Inverted', dir: [0, 0, -1] },
  { label: '+X Side', dir: [1, 0, 0] },
  { label: '-X Side', dir: [-1, 0, 0] },
  { label: '+Y Front', dir: [0, 1, 0] },
  { label: '-Y Back', dir: [0, -1, 0] },
] as const;

const BUILD_CANDIDATE_VECTORS: readonly BuildVec3[] = BUILD_ORIENTATION_CANDIDATES.map(c => c.dir);

export interface LpbfProcessCalcInput {
  readonly alloy: LpbfMetalAlloyId;
  readonly laserPowerW: number;
  readonly scanSpeedMMPerSec: number;
  readonly hatchSpacingMM: number;
  readonly layerThicknessMM: number;
  readonly preheatTempC: number;
}

export interface LiveOrientationRankEntry {
  readonly rank: number;
  readonly label: string;
  readonly score: number;
  readonly buildHeightMM: number;
  readonly overhangAreaMM2: number;
  readonly overhangAreaPct: number;
  readonly supportVolumeCm3: number;
}

export interface LiveDocOrientationAudit {
  readonly bodyName: string;
  readonly triangleCount: number;
  readonly rankings: readonly LiveOrientationRankEntry[];
}

export function getLpbfAlloyOption(id: LpbfMetalAlloyId): LpbfAlloyOption {
  return LPBF_ALLOY_OPTIONS.find(a => a.id === id) ?? LPBF_ALLOY_OPTIONS[0];
}

export function getLpbfAlloySpec(id: LpbfMetalAlloyId) {
  return LPBF_METAL_ALLOYS[id];
}

export function runLpbfProcessAnalysis(input: LpbfProcessCalcInput): LpbfProcessWindowResult {
  return analyzeLpbfProcessWindow({
    alloy: input.alloy,
    laserPowerW: Math.max(20, input.laserPowerW),
    scanSpeedMMPerSec: Math.max(50, input.scanSpeedMMPerSec),
    hatchSpacingMM: Math.max(0.02, input.hatchSpacingMM),
    layerThicknessMM: Math.max(0.01, input.layerThicknessMM),
    preheatTempC: Math.max(20, input.preheatTempC),
  });
}

function labelForDirection(dir: BuildVec3): string {
  for (const c of BUILD_ORIENTATION_CANDIDATES) {
    const dot = c.dir[0] * dir[0] + c.dir[1] * dir[1] + c.dir[2] * dir[2];
    if (dot > 0.99) return c.label;
  }
  return `[${dir[0].toFixed(2)}, ${dir[1].toFixed(2)}, ${dir[2].toFixed(2)}]`;
}

/** Rank 6 principal build orientations on the active StudioDoc solid B-rep mesh. */
export function evaluateLiveDocBuildOrientations(
  doc: StudioDoc,
  criticalOverhangAngleDeg = 45,
): LiveDocOrientationAudit | null {
  try {
    const evalRes = evaluateDoc(doc, 0);
    if (!evalRes.ok) return null;
    const body = evalRes.bodies.find(b => b.mesh.positions.length >= 9 && b.mesh.indices.length >= 3);
    if (!body) return null;
    const ranked: readonly RankedBuildOrientation[] = rankBuildOrientations(
      body.mesh.positions,
      body.mesh.indices,
      BUILD_CANDIDATE_VECTORS,
      { criticalOverhangAngleDeg: Math.max(15, Math.min(75, criticalOverhangAngleDeg)) },
    );
    return {
      bodyName: body.key,
      triangleCount: Math.floor(body.mesh.indices.length / 3),
      rankings: ranked.map(r => ({
        rank: r.rank,
        label: labelForDirection(r.analysis.buildDirection),
        score: r.score,
        buildHeightMM: r.analysis.buildHeightMM,
        overhangAreaMM2: r.analysis.overhangAreaMM2,
        overhangAreaPct: r.analysis.overhangAreaFraction * 100,
        supportVolumeCm3: r.analysis.estimatedSupportVolumeMM3 / 1000,
      })),
    };
  } catch {
    return null;
  }
}
