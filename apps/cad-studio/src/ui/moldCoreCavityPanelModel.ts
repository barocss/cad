import {
  splitCoreCavityMesh,
  type MoldCoreCavitySplitResult,
  type MoldVec3,
} from '@barocss/cad-cae';
import { extrudeProfileWithHoles, tessellateBrep } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type MoldPullAxisId = '+z' | '+y' | '+x';

export const MOLD_SPLIT_AXIS_OPTIONS: readonly {
  readonly id: MoldPullAxisId;
  readonly label: string;
  readonly dir: MoldVec3;
}[] = [
  { id: '+z', label: '+Z Vertical Pull', dir: [0, 0, 1] },
  { id: '+y', label: '+Y Lateral Pull', dir: [0, 1, 0] },
  { id: '+x', label: '+X End Pull', dir: [1, 0, 0] },
] as const;

export interface MoldCoreCavityInput {
  readonly pullAxisId: MoldPullAxisId;
  readonly shrinkagePct: number;
  readonly steelMarginMM: number;
  readonly minDraftDeg: number;
}

export const MOLD_CORE_CAVITY_DEFAULTS: Readonly<MoldCoreCavityInput> = {
  pullAxisId: '+z',
  shrinkagePct: 0.6,
  steelMarginMM: 25,
  minDraftDeg: 1.5,
};

export interface MoldCoreCavityEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sourceUsed: 'active-doc' | 'demo-housing';
  readonly split: MoldCoreCavitySplitResult | null;
  readonly blockSizeMM: readonly [number, number, number];
  readonly splitSvg: string;
}

const DEMO_HOUSING_PROFILE: readonly [number, number][] = [
  [0, 0],
  [72, 0],
  [72, 46],
  [0, 46],
];

function extractTargetMesh(doc: StudioDoc): {
  readonly positions: Float32Array | Float64Array;
  readonly indices: Uint32Array;
  readonly sourceUsed: 'active-doc' | 'demo-housing';
} {
  try {
    const snap = snapshotOf(doc);
    for (const out of Object.values(snap.outputs)) {
      if (out.brep && out.brep.faces.length > 0) {
        const tess = tessellateBrep(out.brep);
        if (tess.positions.length >= 9 && tess.indices.length >= 3) {
          return {
            positions: tess.positions,
            indices: tess.indices,
            sourceUsed: 'active-doc',
          };
        }
      }
    }
  } catch {
    // fallback below
  }
  const brep = extrudeProfileWithHoles({
    outer: DEMO_HOUSING_PROFILE.map(([x, y]) => ({
      kind: 'line' as const,
      start: [x, y] as [number, number],
    })),
    holes: [],
    height: 22,
  });
  const tess = tessellateBrep(brep);
  return {
    positions: tess.positions,
    indices: tess.indices,
    sourceUsed: 'demo-housing',
  };
}

function renderCoreCavitySvg(
  split: MoldCoreCavitySplitResult,
  blockSize: readonly [number, number, number],
  shrinkPct: number,
): string {
  const W = 330;
  const H = 148;
  const totTris = Math.max(
    1,
    split.cavityMesh.triangleCount + split.coreMesh.triangleCount,
  );
  const cavFrac = split.cavityMesh.triangleCount / totTris;
  const barW = 280;
  const cavW = Math.max(8, cavFrac * barW);
  const coreW = Math.max(8, barW - cavW);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="14" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">CORE / CAVITY TOOLING SPLIT · SHRINK +${shrinkPct.toFixed(2)}%</text>`,
    // Steel mold block schematic
    `<rect x="24" y="28" width="280" height="30" rx="3" fill="#1e3a5f" stroke="#38bdf8" stroke-width="1.2"/>`,
    `<text x="164" y="47" text-anchor="middle" fill="#e0f2fe" font-family="monospace" font-size="8.5">CAVITY HALF (${split.cavityMesh.triangleCount} tris · ${(split.cavityMesh.areaMM2 / 100).toFixed(1)} cm²)</text>`,
    `<line x1="16" y1="64" x2="314" y2="64" stroke="#f59e0b" stroke-width="1.6" stroke-dasharray="4,2"/>`,
    `<rect x="24" y="70" width="280" height="30" rx="3" fill="#1e293b" stroke="#22c55e" stroke-width="1.2"/>`,
    `<text x="164" y="89" text-anchor="middle" fill="#dcfce7" font-family="monospace" font-size="8.5">CORE HALF (${split.coreMesh.triangleCount} tris · ${(split.coreMesh.areaMM2 / 100).toFixed(1)} cm²)</text>`,
    // Ratio split bar
    `<rect x="24" y="110" width="${cavW.toFixed(1)}" height="10" rx="2" fill="#38bdf8"/>`,
    `<rect x="${(24 + cavW).toFixed(1)}" y="110" width="${coreW.toFixed(1)}" height="10" rx="2" fill="#22c55e"/>`,
    `<text x="14" y="${H - 6}" fill="#cbd5e1" font-family="monospace" font-size="8">Steel Block ${blockSize[0].toFixed(0)}×${blockSize[1].toFixed(0)}×${blockSize[2].toFixed(0)} mm · Parting Z=${split.partingPlanePullCoordMM.toFixed(1)} mm</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateMoldCoreCavitySplit(
  doc: StudioDoc,
  input: MoldCoreCavityInput,
): MoldCoreCavityEvaluation {
  const axis =
    MOLD_SPLIT_AXIS_OPTIONS.find((a) => a.id === input.pullAxisId) ??
    MOLD_SPLIT_AXIS_OPTIONS[0];
  const shrinkFrac = Math.max(0, Math.min(0.05, input.shrinkagePct / 100));
  const margin = Math.max(5, Math.min(80, input.steelMarginMM));

  try {
    const { positions, indices, sourceUsed } = extractTargetMesh(doc);
    const split = splitCoreCavityMesh(
      { positions, indices },
      {
        pullDirection: axis.dir,
        shrinkageFactor: shrinkFrac,
        steelMarginMM: margin,
        minDraftAngleDeg: Math.max(0.2, input.minDraftDeg),
      },
    );
    const [bMin, bMax] = split.moldBlockBoundsMM;
    const blockSizeMM: readonly [number, number, number] = [
      bMax[0] - bMin[0],
      bMax[1] - bMin[1],
      bMax[2] - bMin[2],
    ];
    const splitSvg = renderCoreCavitySvg(
      split,
      blockSizeMM,
      shrinkFrac * 100,
    );

    return {
      valid: true,
      error: null,
      sourceUsed,
      split,
      blockSizeMM,
      splitSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceUsed: 'demo-housing',
      split: null,
      blockSizeMM: [0, 0, 0],
      splitSvg: '',
    };
  }
}
