// Hybrid Scan-Mesh & SubD-to-Brep Reverse Engineering Pipeline (#1839 / Track 3A).
// Unifies scan mesh audit/repair, feature-preserving decimation, analytic primitive recognition
// (planes, cylinders, cones, spheres), geometric Hausdorff deviation checking, hybrid precision
// mounting Booleans (analytic B-rep OR facet-mesh Boolean), multi-slice section curve fitting,
// and ISO 10303 STEP AP214 export in pure TypeScript (zero WASM).
import type { Brep } from '../brep/brep-core.js';
import type { Point } from '../types.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { brepFromPrismatic, prismaticFromProfile } from '../features/prismatic-solid.js';
import { exportStep } from './step.js';
import { decimateMesh, type DecimateReport } from '../mesh/mesh-decimate.js';
import { facetBoolean } from '../mesh/facet-boolean.js';
import { facetBrepFromTriangles } from '../mesh/facet-brep.js';
import { readObj, readStl } from '../mesh/mesh-brep.js';
import { meshDistance } from '../mesh/mesh-distance.js';
import {
  DEFAULT_REPAIR,
  diagnoseMesh,
  repairMesh,
  type MeshDiagnosis,
  type MeshRepairReport,
} from '../mesh/mesh-repair.js';
import {
  fitCurvesToMeshSection,
  type MeshSectionFitResult,
} from '../mesh/mesh-section-fit.js';
import {
  convertMeshToCad,
  type ConvertMeshToCadOptions,
  type MeshToCadReport,
} from '../mesh/mesh-to-cad.js';

export type HybridMeshSource =
  | { readonly kind: 'soup'; readonly positions: ArrayLike<number>; readonly indices?: ArrayLike<number> | null }
  | { readonly kind: 'stl'; readonly data: string | ArrayBuffer | Uint8Array }
  | { readonly kind: 'obj'; readonly text: string };

export interface PrecisionFeatureOp {
  readonly kind: 'union' | 'difference';
  readonly tool: Brep;
  readonly id?: string;
}

export interface HybridReverseEngineeringOptions {
  /** Base id prefix for reconstructed B-rep entities. */
  readonly id?: string;
  /** Run automatic mesh repair (weld seams, fix winding, fill holes, drop fins/degenerates). Default: true. */
  readonly autoRepair?: boolean;
  /** If triangle count exceeds this threshold, run feature-preserving QEM decimation first. */
  readonly maxTriangles?: number;
  /** Feature crease angle (degrees) preserved during decimation (default: 35°). */
  readonly featureAngleDeg?: number;
  /** Options forwarded to analytic primitive recognition (`convertMeshToCad`). */
  readonly recognition?: ConvertMeshToCadOptions;
  /** Optional precision CAD features (flanges, datum pads, through-bores) applied via hybrid Boolean. */
  readonly precisionOps?: readonly PrecisionFeatureOp[];
  /** Export reconstructed solid to ISO 10303 STEP AP214 text (default: true). */
  readonly exportStep?: boolean;
  /** Part title used in STEP header. */
  readonly stepName?: string;
}

export interface HybridReverseEngineeringReport {
  readonly inputTriangles: number;
  readonly repairedTriangles: number;
  readonly decimatedTriangles: number;
  readonly diagnosisBefore: MeshDiagnosis;
  readonly repairReport: MeshRepairReport | null;
  readonly decimateReport: DecimateReport | null;
  readonly recognition: MeshToCadReport;
  readonly maxDeviationMM: number;
  readonly rmsDeviationMM: number;
  readonly hybridOpsApplied: number;
  readonly usedFacetBooleanFallback: boolean;
  readonly stepBytes: number;
  readonly elapsedMs: number;
}

export interface HybridReverseEngineeringResult {
  readonly brep: Brep;
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly stepText: string | null;
  readonly report: HybridReverseEngineeringReport;
}

export interface MultiSliceSectionExtraction {
  readonly zOffsets: readonly number[];
  readonly slices: readonly {
    readonly z: number;
    readonly ok: boolean;
    readonly loopCount: number;
    readonly lineCount: number;
    readonly arcCount: number;
    readonly circleCount: number;
    readonly result?: MeshSectionFitResult;
    readonly error?: string;
  }[];
}

export interface HybridReverseEngineeringScenarioResult {
  readonly id: string;
  readonly name: string;
  readonly passed: boolean;
  readonly inputTriangles: number;
  readonly analyticFaces: number;
  readonly facetFaces: number;
  readonly maxDeviationMM: number;
  readonly stepBytes: number;
  readonly elapsedMs: number;
  readonly detail: string;
}

export interface HybridReverseEngineeringSuiteReport {
  readonly total: number;
  readonly passedCount: number;
  readonly scenarios: readonly HybridReverseEngineeringScenarioResult[];
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function buildBoxBrep(origin: Point, size: Point, id: string): Brep {
  const [x0, y0, z0] = origin;
  const [w, d, h] = size;
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x0 + w, y0] },
        { kind: 'line', start: [x0 + w, y0 + d] },
        { kind: 'line', start: [x0, y0 + d] },
      ],
      height: h,
      from: z0,
      tag: id,
    }),
    { id },
  );
}

function buildCylinderBrep(origin: Point, radius: number, height: number, id: string): Brep {
  const [cx, cy, z0] = origin;
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [cx + radius, cy], center: [cx, cy], direction: 'ccw' },
        { kind: 'arc', start: [cx - radius, cy], center: [cx, cy], direction: 'ccw' },
      ],
      height,
      from: z0,
      tag: id,
    }),
    { id },
  );
}

function unpackSource(source: HybridMeshSource): { positions: Float64Array; indices: Uint32Array } {
  if (source.kind === 'stl') {
    const bytes =
      source.data instanceof Uint8Array
        ? source.data
        : source.data instanceof ArrayBuffer
          ? new Uint8Array(source.data)
          : new TextEncoder().encode(source.data);
    const positions = readStl(bytes);
    const vertCount = Math.floor(positions.length / 3);
    const indices = new Uint32Array(vertCount);
    for (let i = 0; i < vertCount; i++) indices[i] = i;
    return { positions, indices };
  }
  if (source.kind === 'obj') {
    const parsed = readObj(source.text);
    return {
      positions: Float64Array.from(parsed.positions),
      indices: Uint32Array.from(parsed.indices),
    };
  }
  const positions = source.positions instanceof Float64Array ? source.positions : Float64Array.from(source.positions);
  if (source.indices) {
    return {
      positions,
      indices: source.indices instanceof Uint32Array ? source.indices : Uint32Array.from(source.indices),
    };
  }
  const vertCount = Math.floor(positions.length / 3);
  const indices = new Uint32Array(vertCount);
  for (let i = 0; i < vertCount; i++) indices[i] = i;
  return { positions, indices };
}

/**
 * Full Hybrid Scan-Mesh / SubD-to-Brep Reverse Engineering Pipeline:
 * Diagnose -> Auto-Repair -> Adaptive Feature-Preserving Decimation ->
 * Analytic Primitive Recognition (Plane/Cylinder/Cone/Sphere) ->
 * Hausdorff/RMS Deviation Audit -> Hybrid Precision Boolean Ops -> STEP AP214 Export.
 */
export function reverseEngineerMeshToCad(
  source: HybridMeshSource,
  options: HybridReverseEngineeringOptions = {},
): HybridReverseEngineeringResult {
  const t0 = nowMs();
  const baseId = options.id ?? 'hybrid_re';
  const raw = unpackSource(source);
  const inputTriangles = Math.floor(raw.indices.length / 3);
  const diagnosisBefore = diagnoseMesh(raw.positions, raw.indices);

  let curPos = raw.positions;
  let curIdx = raw.indices;
  let repairReport: MeshRepairReport | null = null;
  if (options.autoRepair !== false) {
    const repaired = repairMesh(curPos, curIdx, DEFAULT_REPAIR);
    curPos = repaired.positions;
    curIdx = repaired.indices;
    repairReport = repaired.report;
  }
  const repairedTriangles = Math.floor(curIdx.length / 3);

  let decimateReport: DecimateReport | null = null;
  if (options.maxTriangles && repairedTriangles > options.maxTriangles) {
    const dec = decimateMesh(curPos, curIdx, {
      targetTriangles: options.maxTriangles,
      feature: options.featureAngleDeg ?? 35,
    });
    curPos = dec.positions;
    curIdx = dec.indices;
    decimateReport = dec.report;
  }
  const decimatedTriangles = Math.floor(curIdx.length / 3);

  const adaptiveResidualMM =
    options.recognition?.residualToleranceMM ??
    (decimateReport?.distance?.hausdorff
      ? Math.max(0.15, decimateReport.distance.hausdorff * 2.0)
      : undefined);

  let converted = convertMeshToCad(
    { positions: curPos, indices: curIdx },
    {
      id: baseId,
      ...(adaptiveResidualMM !== undefined ? { residualToleranceMM: adaptiveResidualMM } : {}),
      ...(options.recognition ?? {}),
    },
  );
  let finalBrep = converted.brep;

  // Measure geometric deviation between repaired scan mesh and reconstructed B-rep tessellation
  let maxDeviationMM = converted.report.maxVertexErrorMM;
  let rmsDeviationMM = 0;
  try {
    const reconMesh = tessellateBrep(finalBrep, { segmentsPerQuarter: 12 });
    if (reconMesh.indices.length >= 3) {
      const dist = meshDistance(curPos, curIdx, reconMesh.positions, reconMesh.indices);
      if (Number.isFinite(dist.max)) {
        maxDeviationMM = Number(dist.max.toFixed(4));
        rmsDeviationMM = dist.samples > 0 ? Number(Math.sqrt(dist.sumSq / dist.samples).toFixed(4)) : 0;
      }
    }
  } catch {
    // Keep vertex error estimate if tessellation fails on non-analytic open sheet.
  }

  // Optional Stage 4: Attach precision CAD features (flanges, datum pads, bores) via analytic or hybrid facet Boolean
  let hybridOpsApplied = 0;
  let usedFacetBooleanFallback = false;
  if (options.precisionOps && options.precisionOps.length > 0) {
    const hasFacetFaces = finalBrep.faces.some(f => f.surface.kind === 'facets');
    for (let i = 0; i < options.precisionOps.length; i++) {
      const op = options.precisionOps[i];
      const opId = op.id ?? `${baseId}_op${i}`;
      if (!hasFacetFaces && !usedFacetBooleanFallback) {
        try {
          finalBrep = booleanAnalytic(finalBrep, op.tool, op.kind, { id: opId });
          hybridOpsApplied++;
          continue;
        } catch {
          // Fall back to hybrid facet Boolean on a clean closed facet B-rep of the current solid.
        }
      }
      const facetTarget = finalBrep.faces.some(f => f.surface.kind === 'facets')
        ? finalBrep
        : facetBrepFromTriangles(curPos, curIdx, { id: `${opId}_base` });
      finalBrep = facetBoolean(facetTarget, op.tool, op.kind, { id: opId });
      usedFacetBooleanFallback = true;
      hybridOpsApplied++;
    }
  }

  let stepText: string | null = null;
  if (options.exportStep !== false) {
    try {
      stepText = exportStep(finalBrep, { name: options.stepName ?? baseId });
    } catch {
      stepText = null;
    }
  }

  return {
    brep: finalBrep,
    positions: curPos,
    indices: curIdx,
    stepText,
    report: {
      inputTriangles,
      repairedTriangles,
      decimatedTriangles,
      diagnosisBefore,
      repairReport,
      decimateReport,
      recognition: converted.report,
      maxDeviationMM,
      rmsDeviationMM,
      hybridOpsApplied,
      usedFacetBooleanFallback,
      stepBytes: stepText ? new TextEncoder().encode(stepText).byteLength : 0,
      elapsedMs: Number((nowMs() - t0).toFixed(2)),
    },
  };
}

/**
 * Slices a triangle mesh across multiple Z planes and fits exact parametric sketch loops
 * (lines + arcs / circles) ready for loft or revolve reverse engineering.
 */
export function extractLoftSectionsFromMesh(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  zOffsets: readonly number[],
): MultiSliceSectionExtraction {
  const posArr = positions instanceof Float64Array ? positions : Float64Array.from(positions);
  const idxArr = indices instanceof Uint32Array ? indices : Uint32Array.from(indices);
  const slices = zOffsets.map(z => {
    try {
      const result = fitCurvesToMeshSection({ positions: posArr, indices: idxArr }, { plane: 'xy', offset: z });
      return {
        z,
        ok: result.report.loopCount >= 1,
        loopCount: result.report.loopCount,
        lineCount: result.report.lineCount,
        arcCount: result.report.arcCount,
        circleCount: result.report.circleCount,
        result,
      };
    } catch (err) {
      return {
        z,
        ok: false,
        loopCount: 0,
        lineCount: 0,
        arcCount: 0,
        circleCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
  return { zOffsets: [...zOffsets], slices };
}

function buildBrokenScanBoxMesh(w: number, d: number, h: number): { positions: Float64Array; indices: Uint32Array } {
  const solid = buildBoxBrep([0, 0, 0], [w, d, h], 'scan_box_src');
  const mesh = tessellateBrep(solid, { segmentsPerQuarter: 8 });
  // Intentionally drop 1 top triangle (creating a scan hole!) and flip winding of triangle 0!
  const kept: number[] = [];
  const totalTris = Math.floor(mesh.indices.length / 3);
  let droppedOneTop = false;
  for (let t = 0; t < totalTris; t++) {
    const a = mesh.indices[t * 3];
    const b = mesh.indices[t * 3 + 1];
    const c = mesh.indices[t * 3 + 2];
    const za = mesh.positions[a * 3 + 2];
    const zb = mesh.positions[b * 3 + 2];
    const zc = mesh.positions[c * 3 + 2];
    if (!droppedOneTop && Math.abs(za - h) < 1e-4 && Math.abs(zb - h) < 1e-4 && Math.abs(zc - h) < 1e-4) {
      droppedOneTop = true;
      continue;
    }
    if (kept.length === 0) {
      kept.push(a, c, b); // inverted winding defect!
    } else {
      kept.push(a, b, c);
    }
  }
  return {
    positions: Float64Array.from(mesh.positions),
    indices: Uint32Array.from(kept),
  };
}

function buildUvSphereMesh(radius: number, rings: number, sectors: number, center: Point = [0, 0, 0]): {
  positions: Float64Array;
  indices: Uint32Array;
} {
  const pos: number[] = [];
  const idx: number[] = [];
  pos.push(center[0], center[1], center[2] + radius); // north pole = 0
  for (let r = 1; r < rings; r++) {
    const phi = (Math.PI * r) / rings;
    const z = center[2] + radius * Math.cos(phi);
    const rr = radius * Math.sin(phi);
    for (let s = 0; s < sectors; s++) {
      const theta = (2 * Math.PI * s) / sectors;
      pos.push(center[0] + rr * Math.cos(theta), center[1] + rr * Math.sin(theta), z);
    }
  }
  const southPole = pos.length / 3;
  pos.push(center[0], center[1], center[2] - radius);

  for (let s = 0; s < sectors; s++) {
    const next = (s + 1) % sectors;
    idx.push(0, 1 + s, 1 + next);
  }
  for (let r = 0; r < rings - 2; r++) {
    const rowA = 1 + r * sectors;
    const rowB = 1 + (r + 1) * sectors;
    for (let s = 0; s < sectors; s++) {
      const next = (s + 1) % sectors;
      idx.push(rowA + s, rowB + s, rowB + next);
      idx.push(rowA + s, rowB + next, rowA + next);
    }
  }
  const lastRow = 1 + (rings - 2) * sectors;
  for (let s = 0; s < sectors; s++) {
    const next = (s + 1) % sectors;
    idx.push(lastRow + s, southPole, lastRow + next);
  }
  return { positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
}

/** Runs 5 real-world Hybrid Scan-Mesh & SubD-to-Brep Reverse Engineering scenarios. */
export function runHybridReverseEngineeringSuite(): HybridReverseEngineeringSuiteReport {
  const scenarios: HybridReverseEngineeringScenarioResult[] = [];

  // Scenario 1: Damaged scan block (missing top triangle + inverted winding) -> repair -> 6-plane exact B-rep + STEP
  {
    const scan = buildBrokenScanBoxMesh(80, 50, 30);
    const res = reverseEngineerMeshToCad(
      { kind: 'soup', positions: scan.positions, indices: scan.indices },
      { id: 'scan_block', stepName: 'RepairedScanBlock' },
    );
    const passed =
      res.report.diagnosisBefore.holes.length >= 1 &&
      Boolean(res.report.repairReport?.closed) &&
      res.report.recognition.primitives.plane >= 6 &&
      res.report.maxDeviationMM < 0.05 &&
      res.report.stepBytes > 500;
    scenarios.push({
      id: 'damaged-scan-block-repair-to-brep',
      name: 'Damaged Scan Block (Hole + Flipped Tri -> Exact 6-Plane B-rep + STEP)',
      passed,
      inputTriangles: res.report.inputTriangles,
      analyticFaces: res.report.recognition.analyticFaces,
      facetFaces: res.report.recognition.facetFaces,
      maxDeviationMM: res.report.maxDeviationMM,
      stepBytes: res.report.stepBytes,
      elapsedMs: res.report.elapsedMs,
      detail: `holesFilled=${res.report.repairReport?.holesFilled ?? 0}, planes=${res.report.recognition.primitives.plane}, maxDev=${res.report.maxDeviationMM}mm`,
    });
  }

  // Scenario 2: Scanned cylindrical roller -> analytic cylinder + 2 planar end caps + STEP
  {
    const cylSolid = buildCylinderBrep([0, 0, 0], 24, 52, 'scan_cyl_src');
    const mesh = tessellateBrep(cylSolid, { segmentsPerQuarter: 12 });
    const res = reverseEngineerMeshToCad(
      { kind: 'soup', positions: mesh.positions, indices: mesh.indices },
      { id: 'scan_roller', stepName: 'ScannedRoller' },
    );
    const passed =
      res.report.recognition.primitives.cylinder >= 1 &&
      res.report.recognition.primitives.plane >= 2 &&
      res.report.maxDeviationMM < 0.25 &&
      res.report.stepBytes > 500;
    scenarios.push({
      id: 'scanned-cylinder-analytic-recognition',
      name: 'Scanned Cylindrical Roller -> Analytic Cylinder + Caps + STEP',
      passed,
      inputTriangles: res.report.inputTriangles,
      analyticFaces: res.report.recognition.analyticFaces,
      facetFaces: res.report.recognition.facetFaces,
      maxDeviationMM: res.report.maxDeviationMM,
      stepBytes: res.report.stepBytes,
      elapsedMs: res.report.elapsedMs,
      detail: `cylinders=${res.report.recognition.primitives.cylinder}, planes=${res.report.recognition.primitives.plane}, maxDev=${res.report.maxDeviationMM}mm`,
    });
  }

  // Scenario 3: Dense UV-sphere scan (1,440 tris) -> adaptive QEM decimation (<= 500 tris) -> sphere recognition
  {
    const sphere = buildUvSphereMesh(30, 24, 32, [0, 0, 30]);
    const res = reverseEngineerMeshToCad(
      { kind: 'soup', positions: sphere.positions, indices: sphere.indices },
      { id: 'scan_sphere', maxTriangles: 480, stepName: 'DecimatedSphere' },
    );
    const passed =
      res.report.inputTriangles > 1000 &&
      res.report.decimatedTriangles <= 520 &&
      res.report.recognition.primitives.sphere >= 1 &&
      res.report.maxDeviationMM < 0.6;
    scenarios.push({
      id: 'dense-sphere-decimate-to-analytic',
      name: 'Dense Sphere Scan (1408 Tris -> QEM Decimate -> Analytic Sphere)',
      passed,
      inputTriangles: res.report.inputTriangles,
      analyticFaces: res.report.recognition.analyticFaces,
      facetFaces: res.report.recognition.facetFaces,
      maxDeviationMM: res.report.maxDeviationMM,
      stepBytes: res.report.stepBytes,
      elapsedMs: res.report.elapsedMs,
      detail: `${res.report.inputTriangles}->${res.report.decimatedTriangles} tris, spheres=${res.report.recognition.primitives.sphere}, maxDev=${res.report.maxDeviationMM}mm`,
    });
  }

  // Scenario 4: Hybrid Scan-to-Precision-Mount (scanned block + machined precision through-bore Boolean)
  {
    const scan = buildBrokenScanBoxMesh(72, 48, 22);
    const boreTool = buildCylinderBrep([36, 24, -4], 10, 30, 'precision_bore');
    const res = reverseEngineerMeshToCad(
      { kind: 'soup', positions: scan.positions, indices: scan.indices },
      {
        id: 'hybrid_mount',
        precisionOps: [{ kind: 'difference', tool: boreTool, id: 'bore_cut' }],
        stepName: 'HybridScannedMount',
      },
    );
    const passed = res.report.hybridOpsApplied === 1 && res.brep.faces.length >= 7 && res.report.stepBytes > 500;
    scenarios.push({
      id: 'hybrid-scan-precision-bore-mount',
      name: 'Hybrid Scan + Precision Machined Through-Bore Boolean -> STEP',
      passed,
      inputTriangles: res.report.inputTriangles,
      analyticFaces: res.report.recognition.analyticFaces,
      facetFaces: res.report.recognition.facetFaces,
      maxDeviationMM: res.report.maxDeviationMM,
      stepBytes: res.report.stepBytes,
      elapsedMs: res.report.elapsedMs,
      detail: `ops=${res.report.hybridOpsApplied}, finalFaces=${res.brep.faces.length}, facetFallback=${res.report.usedFacetBooleanFallback}`,
    });
  }

  // Scenario 5: Multi-slice parametric cross-section curve extraction on cylindrical scan
  {
    const t0 = nowMs();
    const cylSolid = buildCylinderBrep([0, 0, 0], 20, 60, 'slice_cyl_src');
    const mesh = tessellateBrep(cylSolid, { segmentsPerQuarter: 12 });
    const extracted = extractLoftSectionsFromMesh(mesh.positions, mesh.indices, [10, 30, 50]);
    const okCount = extracted.slices.filter(s => s.ok).length;
    const passed = okCount === 3;
    scenarios.push({
      id: 'multi-slice-section-curve-fitting',
      name: 'Multi-Slice Cross-Section Parametric Curve Fitting (3 Z-Planes)',
      passed,
      inputTriangles: Math.floor(mesh.indices.length / 3),
      analyticFaces: okCount,
      facetFaces: 0,
      maxDeviationMM: 0,
      stepBytes: 0,
      elapsedMs: Number((nowMs() - t0).toFixed(2)),
      detail: `slicesOk=${okCount}/3, circles=${extracted.slices.reduce((s, x) => s + x.circleCount, 0)}, arcs=${extracted.slices.reduce((s, x) => s + x.arcCount, 0)}`,
    });
  }

  return {
    total: scenarios.length,
    passedCount: scenarios.filter(s => s.passed).length,
    scenarios,
  };
}
