import {
  analyzeMeshOverhangAndSupports,
  extractBrepManufacturingProfile,
  type BrepManufacturingProfile,
  type BuildVec3,
  type MeshOverhangResult,
} from '@barocss/cad-cae/manufacturing';
import { tessellateBrep, type Brep } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type BuildOrientationPresetId = 'z-up' | 'x-up' | 'y-up' | 'tilt-45';

export interface BuildOrientationPreset {
  readonly id: BuildOrientationPresetId;
  readonly label: string;
  readonly direction: BuildVec3;
}

export const BUILD_ORIENTATION_PRESETS: readonly BuildOrientationPreset[] = [
  { id: 'z-up', label: '+Z Flat on Plate', direction: [0, 0, 1] },
  { id: 'x-up', label: '+X Vertical Edge', direction: [1, 0, 0] },
  { id: 'y-up', label: '+Y Side Upright', direction: [0, 1, 0] },
  { id: 'tilt-45', label: '45° Tilted Build', direction: [0.7071, 0, 0.7071] },
];

export interface BrepOverhangInput {
  readonly orientationId: BuildOrientationPresetId;
  readonly criticalOverhangDeg: number;
  readonly supportFillPct: number;
  readonly stockAllowanceMM: number;
}

export const BREP_OVERHANG_DEFAULTS: BrepOverhangInput = {
  orientationId: 'z-up',
  criticalOverhangDeg: 45,
  supportFillPct: 15,
  stockAllowanceMM: 2.0,
};

export interface BrepOverhangSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly sourceLabel: string;
  readonly profile: BrepManufacturingProfile | null;
  readonly overhang: MeshOverhangResult | null;
  readonly triangleCount: number;
  readonly diagramSvg: string;
}

export function getBuildOrientationPreset(
  id: BuildOrientationPresetId,
): BuildOrientationPreset {
  return (
    BUILD_ORIENTATION_PRESETS.find((p) => p.id === id) ??
    BUILD_ORIENTATION_PRESETS[0]
  );
}

function extractFirstBrep(doc: StudioDoc): { brep: Brep; label: string } | null {
  try {
    const snap = snapshotOf(doc);
    for (const [id, out] of Object.entries(snap.outputs)) {
      if (out && typeof out === 'object' && 'brep' in out && out.brep) {
        return { brep: out.brep as Brep, label: id };
      }
    }
  } catch {
    // Fallback handled by caller
  }
  return null;
}

function buildOverhangSvg(
  profile: BrepManufacturingProfile,
  overhang: MeshOverhangResult,
  label: string,
  critDeg: number,
): string {
  const W = 280;
  const H = 122;
  const [sx, sy, sz] = profile.boundingBoxMM;
  const pct = Math.min(100, Math.max(0, overhang.overhangAreaFraction * 100));
  const barW = (pct / 100) * 240;
  const btfNorm = Math.min(1, 1 / Math.max(1, profile.buyToFlyRatio));
  const btfBarW = btfNorm * 240;
  const ohColor = pct <= 12 ? '#22c55e' : pct <= 30 ? '#f59e0b' : '#ef4444';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">LIVE B-REP AM OVERHANG · ${critDeg} DEG</text>`,
    `<text x="10" y="30" fill="#94a3b8" font-family="monospace" font-size="7.5">BBox ${sx.toFixed(1)}x${sy.toFixed(1)}x${sz.toFixed(1)} mm · ${profile.faceCount} faces</text>`,
    `<text x="10" y="48" fill="#cbd5e1" font-family="monospace" font-size="7.5">Overhang Area: ${pct.toFixed(1)}% (${overhang.overhangTriangleCount} tris)</text>`,
    `<rect x="10" y="53" width="240" height="8" rx="2" fill="#1e293b"/>`,
    `<rect x="10" y="53" width="${Math.max(4, barW).toFixed(1)}" height="8" rx="2" fill="${ohColor}"/>`,
    `<text x="10" y="78" fill="#cbd5e1" font-family="monospace" font-size="7.5">Part / Stock Fill: ${(btfNorm * 100).toFixed(0)}% (BTF ${profile.buyToFlyRatio.toFixed(2)}x)</text>`,
    `<rect x="10" y="83" width="240" height="8" rx="2" fill="#1e293b"/>`,
    `<rect x="10" y="83" width="${Math.max(4, btfBarW).toFixed(1)}" height="8" rx="2" fill="#38bdf8"/>`,
    `<text x="10" y="110" fill="#94a3b8" font-family="monospace" font-size="7.5">Build H ${overhang.buildHeightMM.toFixed(1)} mm · Support ${(overhang.estimatedSupportVolumeMM3 / 1000).toFixed(2)} cm3 (${label.slice(0, 12)})</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateBrepOverhangFromBrep(
  brep: Brep,
  sourceLabel: string,
  input: BrepOverhangInput,
): BrepOverhangSummary {
  try {
    const orient = getBuildOrientationPreset(input.orientationId);
    const critDeg = Math.max(15, Math.min(75, input.criticalOverhangDeg));
    const fillFrac = Math.max(0.05, Math.min(0.6, input.supportFillPct / 100));
    const stockMM = Math.max(0, Math.min(20, input.stockAllowanceMM));

    const profile = extractBrepManufacturingProfile(brep, stockMM);
    const mesh = tessellateBrep(brep);
    const overhang = analyzeMeshOverhangAndSupports(
      mesh.positions,
      mesh.indices,
      {
        buildDirection: orient.direction,
        criticalOverhangAngleDeg: critDeg,
        supportFillFraction: fillFrac,
      },
    );

    const diagramSvg = buildOverhangSvg(profile, overhang, sourceLabel, critDeg);
    return {
      valid: true,
      sourceLabel,
      profile,
      overhang,
      triangleCount: Math.floor(mesh.indices.length / 3),
      diagramSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceLabel,
      profile: null,
      overhang: null,
      triangleCount: 0,
      diagramSvg: '',
    };
  }
}

export function evaluateBrepOverhangForDoc(
  doc: StudioDoc,
  input: BrepOverhangInput,
): BrepOverhangSummary {
  const found = extractFirstBrep(doc);
  if (!found) {
    return {
      valid: false,
      error: 'No active B-Rep solid found in current document.',
      sourceLabel: 'none',
      profile: null,
      overhang: null,
      triangleCount: 0,
      diagramSvg: '',
    };
  }
  return evaluateBrepOverhangFromBrep(found.brep, found.label, input);
}
