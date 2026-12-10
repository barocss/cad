import {
  buildPointCloudOctree,
  downsamplePointCloudIndices,
  extrudeProfileWithHoles,
  fitCurvesToMeshSection,
  queryRayPointCloud,
  tessellateBrep,
  type MeshSectionFitResult,
} from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type PointCloudSectionMode = 'octree-scan' | 'section-fit';
export type SectionPlaneId = 'xy' | 'xz' | 'yz';

export const OCTREE_CLOUD_PRESETS: readonly {
  readonly id: 'flange-lidar' | 'impeller-scan' | 'housing-shell';
  readonly label: string;
  readonly pointCount: number;
}[] = [
  { id: 'flange-lidar', label: 'Flange LiDAR Scan (4,096 pts)', pointCount: 4096 },
  { id: 'impeller-scan', label: 'Curved Blade Scan (6,400 pts)', pointCount: 6400 },
  { id: 'housing-shell', label: 'Enclosure Shell Scan (2,500 pts)', pointCount: 2500 },
];

export const SECTION_PLANE_OPTIONS: readonly {
  readonly value: SectionPlaneId;
  readonly label: string;
}[] = [
  { value: 'xy', label: 'XY Horizontal Slice (Z)' },
  { value: 'xz', label: 'XZ Front Slice (Y)' },
  { value: 'yz', label: 'YZ Side Slice (X)' },
];

export interface OctreeScanInput {
  readonly presetId: 'flange-lidar' | 'impeller-scan' | 'housing-shell';
  readonly downsampleRatio: number;
  readonly rayOffsetX: number;
  readonly rayTolMM: number;
}

export const OCTREE_SCAN_DEFAULTS: OctreeScanInput = {
  presetId: 'flange-lidar',
  downsampleRatio: 0.25,
  rayOffsetX: 12,
  rayTolMM: 3.5,
};

export interface MeshSectionFitInput {
  readonly plane: SectionPlaneId;
  readonly offsetFrac: number;
  readonly useActiveDoc: boolean;
}

export const MESH_SECTION_FIT_DEFAULTS: MeshSectionFitInput = {
  plane: 'xy',
  offsetFrac: 0.5,
  useActiveDoc: true,
};

export interface OctreeScanEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly rawPoints: number;
  readonly keptPoints: number;
  readonly reductionPct: number;
  readonly octreeNodes: number;
  readonly rayHitIndex: number | null;
  readonly rayHitPoint: readonly [number, number, number] | null;
  readonly rayPerpMM: number | null;
  readonly previewSvg: string;
}

export interface MeshSectionFitEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sourceUsed: 'active-doc' | 'demo-bracket';
  readonly offsetMM: number;
  readonly fit: MeshSectionFitResult | null;
  readonly sectionSvg: string;
}

function synthScanCloud(
  presetId: OctreeScanInput['presetId'],
  count: number,
): Float32Array {
  const pos = new Float32Array(count * 3);
  const side = Math.max(16, Math.round(Math.sqrt(count)));
  let w = 0;
  for (let i = 0; i < count; i++) {
    const u = (i % side) / Math.max(1, side - 1);
    const v = Math.floor(i / side) / Math.max(1, Math.ceil(count / side) - 1);
    let x = 0;
    let y = 0;
    let z = 0;
    if (presetId === 'flange-lidar') {
      const ang = u * Math.PI * 2;
      const r = 14 + v * 28;
      x = r * Math.cos(ang);
      y = r * Math.sin(ang);
      z = 4 * Math.sin(ang * 2) * (v * 0.6) + (v > 0.7 ? 6 : 0);
    } else if (presetId === 'impeller-scan') {
      x = (u - 0.5) * 70;
      y = (v - 0.5) * 50;
      z = 12 * Math.sin(u * Math.PI) * Math.cos(v * Math.PI * 0.7);
    } else {
      x = (u - 0.5) * 80;
      y = (v - 0.5) * 44;
      z = Math.abs(u - 0.5) > 0.42 || Math.abs(v - 0.5) > 0.42 ? 14 : 2;
    }
    pos[w++] = x;
    pos[w++] = y;
    pos[w++] = z;
  }
  return pos;
}

export function evaluateOctreeScan(input: OctreeScanInput): OctreeScanEvalResult {
  const preset =
    OCTREE_CLOUD_PRESETS.find((p) => p.id === input.presetId) ??
    OCTREE_CLOUD_PRESETS[0];
  const ratio = Math.max(0.05, Math.min(1, input.downsampleRatio));
  const rayTol = Math.max(0.5, Math.min(12, input.rayTolMM));

  try {
    const positions = synthScanCloud(preset.id, preset.pointCount);
    const tree = buildPointCloudOctree(positions, { maxLeafPoints: 32, maxDepth: 10 });
    const kept = downsamplePointCloudIndices(positions, preset.pointCount, {
      ratio,
      bounds: tree.bounds,
    });
    const rayOrigin: readonly [number, number, number] = [input.rayOffsetX, 0, 50];
    const rayDir: readonly [number, number, number] = [0, 0, -1];
    const hit = queryRayPointCloud(tree, positions, rayOrigin, rayDir, rayTol);

    const W = 320;
    const H = 152;
    const minX = tree.bounds.min[0];
    const maxX = tree.bounds.max[0];
    const minY = tree.bounds.min[1];
    const maxY = tree.bounds.max[1];
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min(280 / spanX, 96 / spanY);
    const ox = (W - spanX * scale) * 0.5;
    const oy = 24 + (98 - spanY * scale) * 0.5;
    const mx = (x: number) => ox + (x - minX) * scale;
    const my = (y: number) => oy + (maxY - y) * scale;

    const stride = Math.max(1, Math.floor(kept.length / 260));
    const dots: string[] = [];
    for (let i = 0; i < kept.length; i += stride) {
      const idx = kept[i] * 3;
      dots.push(
        `<circle cx="${mx(positions[idx]).toFixed(1)}" cy="${my(positions[idx + 1]).toFixed(1)}" r="1.4" fill="#38bdf8" opacity="0.8"/>`,
      );
    }

    const hitSvg = hit
      ? `<circle cx="${mx(hit.point[0]).toFixed(1)}" cy="${my(hit.point[1]).toFixed(1)}" r="5" fill="none" stroke="#22c55e" stroke-width="1.8"/><circle cx="${mx(hit.point[0]).toFixed(1)}" cy="${my(hit.point[1]).toFixed(1)}" r="2" fill="#22c55e"/>`
      : `<circle cx="${mx(input.rayOffsetX).toFixed(1)}" cy="${my(0).toFixed(1)}" r="4.5" fill="none" stroke="#f87171" stroke-width="1.5"/>`;

    const reductionPct = (1 - kept.length / preset.pointCount) * 100;
    const previewSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">OCTREE VOXEL LOD · ${kept.length}/${preset.pointCount} PTS (−${reductionPct.toFixed(0)}%)</text>`,
      dots.join(''),
      hitSvg,
      `<text x="12" y="${H - 7}" fill="#94a3b8" font-family="monospace" font-size="8.5">${hit ? `Ray Hit #${hit.index} @ (${hit.point[0].toFixed(1)}, ${hit.point[1].toFixed(1)}, ${hit.point[2].toFixed(1)}) · d=${hit.distanceToRay.toFixed(2)}mm` : 'No point within ray cylinder tolerance'}</text>`,
      `</svg>`,
    ].join('');

    return {
      valid: true,
      error: null,
      rawPoints: preset.pointCount,
      keptPoints: kept.length,
      reductionPct,
      octreeNodes: tree.leafCount.length,
      rayHitIndex: hit ? hit.index : null,
      rayHitPoint: hit ? hit.point : null,
      rayPerpMM: hit ? hit.distanceToRay : null,
      previewSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      rawPoints: 0,
      keptPoints: 0,
      reductionPct: 0,
      octreeNodes: 0,
      rayHitIndex: null,
      rayHitPoint: null,
      rayPerpMM: null,
      previewSvg: '',
    };
  }
}

function buildDemoBracketMesh() {
  const brep = extrudeProfileWithHoles({
    id: 'section_demo_bracket',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [64, 0] },
      { kind: 'line', start: [64, 32] },
      { kind: 'line', start: [0, 32] },
    ],
    holes: [
      [
        { kind: 'arc', start: [36, 16], center: [32, 16], direction: 'cw' },
        { kind: 'arc', start: [28, 16], center: [32, 16], direction: 'cw' },
      ],
    ],
    height: 10,
  });
  return tessellateBrep(brep);
}

export function evaluateMeshSectionFit(
  doc: StudioDoc,
  input: MeshSectionFitInput,
): MeshSectionFitEvalResult {
  const frac = Math.max(0.1, Math.min(0.9, input.offsetFrac));
  try {
    let positions: Float32Array | Float64Array | null = null;
    let indices: Uint32Array | null = null;
    let sourceUsed: 'active-doc' | 'demo-bracket' = 'demo-bracket';

    if (input.useActiveDoc) {
      try {
        const snap = snapshotOf(doc);
        for (const out of Object.values(snap.outputs)) {
          if (out.brep && out.brep.faces.length > 0) {
            const tess = tessellateBrep(out.brep);
            if (tess.indices.length >= 12) {
              positions = tess.positions;
              indices = tess.indices;
              sourceUsed = 'active-doc';
              break;
            }
          }
        }
      } catch {
        // fallback below
      }
    }

    if (!positions || !indices) {
      const demo = buildDemoBracketMesh();
      positions = demo.positions;
      indices = demo.indices;
    }

    const axisIdx = input.plane === 'xy' ? 2 : input.plane === 'xz' ? 1 : 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = axisIdx; i < positions.length; i += 3) {
      const v = positions[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const offsetMM = lo + (hi - lo) * frac;

    const fit = fitCurvesToMeshSection(
      { positions, indices },
      { plane: input.plane, offset: offsetMM },
    );

    const W = 320;
    const H = 152;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const lp of fit.loops) {
      if (lp.bounds.min[0] < minX) minX = lp.bounds.min[0];
      if (lp.bounds.max[0] > maxX) maxX = lp.bounds.max[0];
      if (lp.bounds.min[1] < minY) minY = lp.bounds.min[1];
      if (lp.bounds.max[1] > maxY) maxY = lp.bounds.max[1];
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min(276 / spanX, 94 / spanY);
    const ox = (W - spanX * scale) * 0.5;
    const oy = 25 + (96 - spanY * scale) * 0.5;
    const mx = (x: number) => ox + (x - minX) * scale;
    const my = (y: number) => oy + (maxY - y) * scale;

    const shapes: string[] = [];
    for (const lp of fit.loops) {
      const stroke = lp.kind === 'outer' ? '#38bdf8' : '#22c55e';
      if (lp.isCircle && lp.circle) {
        shapes.push(
          `<circle cx="${mx(lp.circle.center[0]).toFixed(1)}" cy="${my(lp.circle.center[1]).toFixed(1)}" r="${(lp.circle.radius * scale).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="1.8"/>`,
        );
      } else {
        const pts = lp.segments
          .map((s) => `${mx(s.start[0]).toFixed(1)},${my(s.start[1]).toFixed(1)}`)
          .join(' ');
        shapes.push(
          `<polygon points="${pts}" fill="none" stroke="${stroke}" stroke-width="1.8"/>`,
        );
      }
    }

    const r = fit.report;
    const sectionSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">MESH SECTION FIT · ${input.plane.toUpperCase()} @ ${offsetMM.toFixed(1)} mm (${r.loopCount} LOOPS)</text>`,
      shapes.join(''),
      `<text x="12" y="${H - 7}" fill="#94a3b8" font-family="monospace" font-size="8.5">Lines ${r.lineCount} · Arcs ${r.arcCount} · Circles ${r.circleCount} · MaxDev ${r.maxDeviationMM.toFixed(3)} mm</text>`,
      `</svg>`,
    ].join('');

    return {
      valid: true,
      error: null,
      sourceUsed,
      offsetMM,
      fit,
      sectionSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceUsed: 'demo-bracket',
      offsetMM: 0,
      fit: null,
      sectionSvg: '',
    };
  }
}
