// #1776 (P2-1): Industrial Real-World STEP Diagnostics, Auto-Healing & Stress Verification Suite
// Audits imported STEP B-Reps for open boundary edges, non-manifold edges, micro-gaps, sliver faces,
// and inverted shell orientation, and repairs them using exact B-Rep sewing (`sewSolid`) and orientation fixes.
import {
  buildBrep,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepCheckReport,
  type BrepFace,
  type BrepFaceInput,
  type BrepLoopInput,
} from '@barocss/cad';
import { sewSolid } from '@barocss/cad';
import { brepMassProperties } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad';
import { extrudeProfileWithHoles } from '@barocss/cad';
import { dist3 as dist } from '@barocss/cad';
import type { Point, Surface } from '@barocss/cad';
import { exportStep } from '@barocss/cad';
import { importStepWithReport } from '@barocss/cad';
import {
  exportStepAssembly,
  importStepAssembly,
  isStepAssembly,
  STEP_IDENTITY_PLACEMENT,
  type StepAssemblyDefinition,
  type StepAssemblyOccurrence,
} from '@barocss/cad';

export type StepDiagnosticCode =
  | 'OPEN_BOUNDARY_EDGES'
  | 'NON_MANIFOLD_EDGES'
  | 'SLIVER_FACES'
  | 'INVERTED_SHELL_NORMALS'
  | 'SEAM_VERTEX_GAP'
  | 'KERNEL_CHECK_ISSUE';

export interface StepDiagnosticIssue {
  readonly code: StepDiagnosticCode;
  readonly severity: 'error' | 'warning';
  readonly count: number;
  readonly description: string;
  readonly fixable: boolean;
}

export interface StepBrepDiagnosis {
  readonly valid: boolean;
  readonly watertight: boolean;
  readonly healthScore: number;
  readonly bodyCount: number;
  readonly shellCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly vertexCount: number;
  readonly openBoundaryEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly sliverFaceIds: readonly string[];
  readonly invertedShell: boolean;
  readonly signedVolumeMM3: number;
  readonly maxSeamGapMM: number;
  readonly checkReport: BrepCheckReport;
  readonly issues: readonly StepDiagnosticIssue[];
}

export interface StepHealOptions {
  readonly sewToleranceMM?: number;
  readonly sliverAreaThresholdMM2?: number;
  readonly fixInvertedNormals?: boolean;
}

export interface StepHealResult {
  readonly before: StepBrepDiagnosis;
  readonly after: StepBrepDiagnosis;
  readonly healedBrep: Brep;
  readonly actionsApplied: readonly string[];
  readonly elapsedMs: number;
  readonly fullyHealed: boolean;
}

export interface StepSourceDiagnosticsReport {
  readonly isAssembly: boolean;
  readonly detectedUnits: 'mm' | 'cm' | 'm' | 'inch';
  readonly unitScaleToMM: number;
  readonly parseTimeMs: number;
  readonly definitionCount: number;
  readonly occurrenceCount: number;
  readonly totalFaces: number;
  readonly presentationLossCount: number;
  readonly beforeWatertightCount: number;
  readonly afterWatertightCount: number;
  readonly totalBodiesAudited: number;
  readonly overallHealthBefore: number;
  readonly overallHealthAfter: number;
  readonly actionsApplied: readonly string[];
  readonly bodyResults: readonly {
    readonly name: string;
    readonly before: StepBrepDiagnosis;
    readonly after: StepBrepDiagnosis;
    readonly healed: boolean;
  }[];
}

export interface IndustrialStepScenarioResult {
  readonly id: string;
  readonly label: string;
  readonly passed: boolean;
  readonly elapsedMs: number;
  readonly metricSummary: string;
  readonly beforeHealth: number;
  readonly afterHealth: number;
  readonly beforeOpenEdges: number;
  readonly afterOpenEdges: number;
}

export interface IndustrialStepStressSuiteResult {
  readonly allPassed: boolean;
  readonly totalElapsedMs: number;
  readonly assemblyOccurrencesVerified: number;
  readonly scenarios: readonly IndustrialStepScenarioResult[];
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function isNurbsSurface(surface: BrepFace['surface']): surface is Surface {
  return 'degreeU' in surface && 'controlPoints' in surface;
}

function computeFaceAreasMM2(brep: Brep): Map<string, number> {
  const areas = new Map<string, number>();
  for (const f of brep.faces) areas.set(f.id, 0);
  try {
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: 4 });
    const pos = mesh.positions;
    const idx = mesh.indices;
    for (const mf of mesh.faces) {
      let area = 0;
      const end = mf.indexOffset + mf.indexCount;
      for (let i = mf.indexOffset; i < end; i += 3) {
        const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
        const abx = pos[ib] - pos[ia], aby = pos[ib + 1] - pos[ia + 1], abz = pos[ib + 2] - pos[ia + 2];
        const acx = pos[ic] - pos[ia], acy = pos[ic + 1] - pos[ia + 1], acz = pos[ic + 2] - pos[ia + 2];
        const cx = aby * acz - abz * acy;
        const cy = abz * acx - abx * acz;
        const cz = abx * acy - aby * acx;
        area += 0.5 * Math.hypot(cx, cy, cz);
      }
      areas.set(mf.faceId, (areas.get(mf.faceId) ?? 0) + area);
    }
  } catch {
    // Fallback: approximate planar/bilinear control hull area if tessellation refuses corrupt topology.
    for (const f of brep.faces) {
      if (!isNurbsSurface(f.surface)) continue;
      const cp = f.surface.controlPoints;
      if (cp.length >= 2 && cp[0].length >= 2) {
        const p00 = cp[0][0], p10 = cp[cp.length - 1][0], p01 = cp[0][cp[0].length - 1];
        const ux = p10[0] - p00[0], uy = p10[1] - p00[1], uz = p10[2] - p00[2];
        const vx = p01[0] - p00[0], vy = p01[1] - p00[1], vz = p01[2] - p00[2];
        const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        areas.set(f.id, area);
      }
    }
  }
  return areas;
}

function estimateSignedVolumeMM3(brep: Brep): number {
  try {
    const props = brepMassProperties(brep, 1.0);
    if (Number.isFinite(props.volume) && Math.abs(props.volume) > 0) return props.volume;
  } catch {
    // Fall through to tessellated divergence integral (also works when shell is inverted or slightly open).
  }
  try {
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: 4 });
    const pos = mesh.positions;
    const idx = mesh.indices;
    let vol6 = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
      vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    return vol6 / 6;
  } catch {
    return 0;
  }
}

function measureOpenEdgeGapMM(brep: Brep, openEdgeIds: ReadonlySet<string>): number {
  if (openEdgeIds.size < 2) return 0;
  const vMap = new Map(brep.vertices.map(v => [v.id, v.point]));
  const openPts: Point[] = [];
  for (const e of brep.edges) {
    if (!openEdgeIds.has(e.id)) continue;
    const a = vMap.get(e.vertices[0]);
    const b = vMap.get(e.vertices[1]);
    if (a) openPts.push(a);
    if (b) openPts.push(b);
  }
  let maxNearest = 0;
  for (let i = 0; i < openPts.length; i++) {
    let best = Infinity;
    for (let j = 0; j < openPts.length; j++) {
      if (i === j) continue;
      const d = dist(openPts[i], openPts[j]);
      if (d > 1e-9 && d < best) best = d;
    }
    if (Number.isFinite(best) && best < 5.0 && best > maxNearest) {
      maxNearest = best;
    }
  }
  return maxNearest;
}

/**
 * Performs a comprehensive topological & geometric quality audit of an imported STEP B-Rep.
 */
export function diagnoseStepBrep(
  brep: Brep,
  options: { readonly sliverAreaThresholdMM2?: number } = {},
): StepBrepDiagnosis {
  const sliverAreaThreshold = options.sliverAreaThresholdMM2 ?? 1e-2;
  const checkReport = checkBrep(brep);

  const coedgesPerEdge = new Map<string, number>();
  for (const e of brep.edges) coedgesPerEdge.set(e.id, 0);
  for (const ce of brep.coedges) {
    coedgesPerEdge.set(ce.edge, (coedgesPerEdge.get(ce.edge) ?? 0) + 1);
  }

  let openBoundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  const openEdgeIds = new Set<string>();
  for (const [edgeId, count] of coedgesPerEdge) {
    if (count < 2) {
      openBoundaryEdgeCount++;
      openEdgeIds.add(edgeId);
    } else if (count > 2) {
      nonManifoldEdgeCount++;
    }
  }

  const faceAreas = computeFaceAreasMM2(brep);
  const sliverFaceIds: string[] = [];
  for (const f of brep.faces) {
    const area = faceAreas.get(f.id) ?? 0;
    if (area < sliverAreaThreshold) sliverFaceIds.push(f.id);
  }

  const signedVolumeMM3 = estimateSignedVolumeMM3(brep);
  const orientationIssues = checkReport.issues.filter(msg => msg.startsWith('orientation:'));
  const invertedShell = (brep.faces.length >= 4 && openBoundaryEdgeCount === 0 && signedVolumeMM3 < -1e-4)
    || orientationIssues.length > 0;
  const maxSeamGapMM = Math.max(checkReport.maximumVertexGap, measureOpenEdgeGapMM(brep, openEdgeIds));

  const issues: StepDiagnosticIssue[] = [];
  if (openBoundaryEdgeCount > 0) {
    issues.push({
      code: 'OPEN_BOUNDARY_EDGES',
      severity: 'error',
      count: openBoundaryEdgeCount,
      description: `${openBoundaryEdgeCount} open boundary edges detected (shell is not watertight).`,
      fixable: true,
    });
  }
  if (nonManifoldEdgeCount > 0) {
    issues.push({
      code: 'NON_MANIFOLD_EDGES',
      severity: 'error',
      count: nonManifoldEdgeCount,
      description: `${nonManifoldEdgeCount} non-manifold edges shared by > 2 faces.`,
      fixable: false,
    });
  }
  if (sliverFaceIds.length > 0) {
    issues.push({
      code: 'SLIVER_FACES',
      severity: 'warning',
      count: sliverFaceIds.length,
      description: `${sliverFaceIds.length} degenerate/sliver face(s) with area < ${sliverAreaThreshold} mm².`,
      fixable: true,
    });
  }
  if (invertedShell) {
    issues.push({
      code: 'INVERTED_SHELL_NORMALS',
      severity: 'error',
      count: brep.shells.length,
      description: `Shell orientation is inverted (signed volume ${signedVolumeMM3.toFixed(2)} mm³).`,
      fixable: true,
    });
  }
  if (maxSeamGapMM > 1e-3) {
    issues.push({
      code: 'SEAM_VERTEX_GAP',
      severity: 'warning',
      count: 1,
      description: `Seam/vertex gap of ${maxSeamGapMM.toFixed(4)} mm exceeds tight CAD tolerance.`,
      fixable: true,
    });
  }
  if (!checkReport.valid && issues.length === 0) {
    issues.push({
      code: 'KERNEL_CHECK_ISSUE',
      severity: 'error',
      count: checkReport.issues.length,
      description: checkReport.issues[0] ?? 'Kernel topology check reported issues.',
      fixable: false,
    });
  }

  let penalty = 0;
  if (openBoundaryEdgeCount > 0) penalty += Math.min(45, 20 + openBoundaryEdgeCount * 2);
  if (nonManifoldEdgeCount > 0) penalty += Math.min(30, 15 + nonManifoldEdgeCount * 5);
  if (sliverFaceIds.length > 0) penalty += Math.min(15, sliverFaceIds.length * 5);
  if (invertedShell) penalty += 25;
  if (maxSeamGapMM > 1e-3) penalty += Math.min(15, Math.round(maxSeamGapMM * 100));
  if (!checkReport.valid && penalty === 0) penalty += 20;

  const watertight = openBoundaryEdgeCount === 0 && nonManifoldEdgeCount === 0 && !invertedShell && checkReport.valid;
  const healthScore = Math.max(0, Math.min(100, 100 - penalty));

  return {
    valid: checkReport.valid && !invertedShell,
    watertight,
    healthScore,
    bodyCount: checkReport.counts.bodies,
    shellCount: checkReport.counts.shells,
    faceCount: checkReport.counts.faces,
    edgeCount: checkReport.counts.edges,
    vertexCount: checkReport.counts.vertices,
    openBoundaryEdgeCount,
    nonManifoldEdgeCount,
    sliverFaceIds,
    invertedShell,
    signedVolumeMM3: Number(signedVolumeMM3.toFixed(3)),
    maxSeamGapMM: Number(maxSeamGapMM.toFixed(5)),
    checkReport,
    issues,
  };
}

function flipShellOrientation(brep: Brep, targetFaceIds?: ReadonlySet<string>): Brep {
  return {
    ...brep,
    faces: brep.faces.map(f => (
      !targetFaceIds || targetFaceIds.has(f.id)
        ? { ...f, sense: f.sense === 'forward' ? 'reversed' : 'forward' }
        : f
    )),
  };
}

export function detectStepLengthUnit(stepText: string): { readonly unit: 'mm' | 'cm' | 'm' | 'inch'; readonly scaleToMM: number } {
  if (/CONVERSION_BASED_UNIT\s*\(\s*'INCH'/i.test(stepText)) {
    return { unit: 'inch', scaleToMM: 25.4 };
  }
  if (/LENGTH_UNIT\s*\(\s*\)[^;]*SI_UNIT\s*\(\s*\.CENTI\.\s*,\s*\.METRE\.\s*\)/i.test(stepText)) {
    return { unit: 'cm', scaleToMM: 10 };
  }
  if (/LENGTH_UNIT\s*\(\s*\)[^;]*SI_UNIT\s*\(\s*\$\s*,\s*\.METRE\.\s*\)/i.test(stepText)) {
    return { unit: 'm', scaleToMM: 1000 };
  }
  return { unit: 'mm', scaleToMM: 1 };
}

/**
 * Automatically heals common STEP import defects:
 * 1. Strips degenerate/sliver faces
 * 2. Stitches open-shell micro-gaps into a closed watertight solid via `sewSolid`
 * 3. Repairs inverted shell normal orientation so outward normals & signed volume are positive
 */
export function healStepBrep(brep: Brep, options: StepHealOptions = {}): StepHealResult {
  const t0 = nowMs();
  const sewToleranceMM = options.sewToleranceMM ?? 0.1;
  const sliverAreaThresholdMM2 = options.sliverAreaThresholdMM2 ?? 1e-2;
  const fixInvertedNormals = options.fixInvertedNormals !== false;

  const before = diagnoseStepBrep(brep, { sliverAreaThresholdMM2 });
  let current = brep;
  const actionsApplied: string[] = [];

  // Step 1 + 2: Remove sliver faces and stitch open boundary seams with `sewSolid` when NURBS surfaces are present.
  if (before.openBoundaryEdgeCount > 0 || before.sliverFaceIds.length > 0) {
    const sliverSet = new Set(before.sliverFaceIds);
    const keepFaces = current.faces.filter(f => !sliverSet.has(f.id));
    if (before.sliverFaceIds.length > 0 && keepFaces.length < current.faces.length) {
      actionsApplied.push(`Removed ${current.faces.length - keepFaces.length} sliver face(s)`);
    }
    const surfaces: Surface[] = [];
    let allNurbs = true;
    for (const f of keepFaces) {
      if (isNurbsSurface(f.surface)) surfaces.push(f.surface);
      else allNurbs = false;
    }
    if (allNurbs && surfaces.length >= 4) {
      try {
        const sewn = sewSolid({
          id: `${brep.bodies[0]?.id ?? 'step'}_healed`,
          surfaces,
          tolerance: Math.max(sewToleranceMM, before.maxSeamGapMM * 1.5),
        });
        const sewnDiag = diagnoseStepBrep(sewn, { sliverAreaThresholdMM2 });
        if (sewnDiag.openBoundaryEdgeCount < before.openBoundaryEdgeCount || sewnDiag.healthScore > before.healthScore) {
          current = sewn;
          actionsApplied.push(
            `Stitched open shell via sewSolid (tol ${Math.max(sewToleranceMM, before.maxSeamGapMM * 1.5).toFixed(3)} mm, open edges ${before.openBoundaryEdgeCount} → ${sewnDiag.openBoundaryEdgeCount})`,
          );
        }
      } catch {
        // Keep current B-Rep if faces are trimmed/open beyond natural-patch sewing.
      }
    }
  }

  // Step 3: Repair inverted shell/face orientation (negative signed volume or face sense disagreeing with loop winding).
  const midDiag = diagnoseStepBrep(current, { sliverAreaThresholdMM2 });
  if (fixInvertedNormals && midDiag.invertedShell) {
    const orientationFaceIds = new Set<string>();
    for (const msg of midDiag.checkReport.issues) {
      const m = msg.match(/^orientation:\s+face\s+(\S+)\s+/);
      if (m) orientationFaceIds.add(m[1]);
    }
    const flipped = flipShellOrientation(current, orientationFaceIds.size > 0 ? orientationFaceIds : undefined);
    const flippedDiag = diagnoseStepBrep(flipped, { sliverAreaThresholdMM2 });
    if (flippedDiag.healthScore > midDiag.healthScore || (flippedDiag.signedVolumeMM3 > 0 && !flippedDiag.invertedShell)) {
      current = flipped;
      actionsApplied.push(
        orientationFaceIds.size > 0
          ? `Flipped ${orientationFaceIds.size} inverted face orientation(s) to match outward loop winding`
          : 'Flipped inverted shell face orientation to outward normals',
      );
    }
  }

  const after = diagnoseStepBrep(current, { sliverAreaThresholdMM2 });
  return {
    before,
    after,
    healedBrep: current,
    actionsApplied,
    elapsedMs: Number((nowMs() - t0).toFixed(2)),
    fullyHealed: after.watertight && after.healthScore >= 95,
  };
}

/**
 * Parses any STEP AP214/AP242 part or multi-level assembly string, runs full B-Rep quality
 * diagnostics on every unique solid definition, and applies automatic healing where needed.
 */
export function diagnoseAndHealStepSource(
  stepText: string,
  options: StepHealOptions = {},
): StepSourceDiagnosticsReport {
  const t0 = nowMs();
  const unitInfo = detectStepLengthUnit(stepText);
  const detectedUnits = unitInfo.unit;
  const unitScaleToMM = unitInfo.scaleToMM;
  const assemblyMode = isStepAssembly(stepText);
  const bodyResults: { name: string; before: StepBrepDiagnosis; after: StepBrepDiagnosis; healed: boolean }[] = [];
  const actionsApplied: string[] = [];
  if (unitScaleToMM !== 1) {
    actionsApplied.push(`Normalized STEP length units (${detectedUnits} → mm, ×${unitScaleToMM})`);
  }
  let definitionCount = 1;
  let occurrenceCount = 1;
  let presentationLossCount = 0;

  if (assemblyMode) {
    const asm = importStepAssembly(stepText, { id: 'step_diag' });
    definitionCount = asm.definitions.length;
    const defMap = new Map(asm.definitions.map(d => [d.id, d]));
    const countOccs = (defId: string, depth = 0): number => {
      if (depth > 32) return 0;
      const def = defMap.get(defId);
      if (!def) return 0;
      if (!def.occurrences.length) return def.breps.length ? 1 : 0;
      let total = 0;
      for (const occ of def.occurrences) total += countOccs(occ.definitionId, depth + 1);
      return total;
    };
    occurrenceCount = countOccs(asm.rootId);

    for (const def of asm.definitions) {
      for (let bi = 0; bi < def.breps.length; bi++) {
        const res = healStepBrep(def.breps[bi], options);
        bodyResults.push({
          name: def.breps.length > 1 ? `${def.name} #${bi + 1}` : def.name,
          before: res.before,
          after: res.after,
          healed: res.actionsApplied.length > 0 || unitScaleToMM !== 1,
        });
        for (const a of res.actionsApplied) actionsApplied.push(`${def.name}: ${a}`);
      }
    }
  } else {
    const rep = importStepWithReport(stepText, { id: 'step_diag' });
    presentationLossCount = rep.presentationLosses.length;
    const res = healStepBrep(rep.brep, options);
    bodyResults.push({
      name: rep.brep.bodies[0]?.id ?? 'Imported STEP Part',
      before: res.before,
      after: res.after,
      healed: res.actionsApplied.length > 0 || unitScaleToMM !== 1,
    });
    actionsApplied.push(...res.actionsApplied);
  }

  const totalBodiesAudited = bodyResults.length;
  const totalFaces = bodyResults.reduce((s, r) => s + r.after.faceCount, 0);
  const beforeWatertightCount = bodyResults.filter(r => r.before.watertight).length;
  const afterWatertightCount = bodyResults.filter(r => r.after.watertight).length;
  const overallHealthBefore = totalBodiesAudited
    ? Math.round(bodyResults.reduce((s, r) => s + r.before.healthScore, 0) / totalBodiesAudited)
    : 0;
  const overallHealthAfter = totalBodiesAudited
    ? Math.round(bodyResults.reduce((s, r) => s + r.after.healthScore, 0) / totalBodiesAudited)
    : 0;

  return {
    isAssembly: assemblyMode,
    detectedUnits,
    unitScaleToMM,
    parseTimeMs: Number((nowMs() - t0).toFixed(2)),
    definitionCount,
    occurrenceCount,
    totalFaces,
    presentationLossCount,
    beforeWatertightCount,
    afterWatertightCount,
    totalBodiesAudited,
    overallHealthBefore,
    overallHealthAfter,
    actionsApplied,
    bodyResults,
  };
}

function makeBilinearQuad(id: string, p00: Point, p10: Point, p01: Point, p11: Point): Surface {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p00, p01],
      [p10, p11],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

/** Builds a deliberately disconnected 6-face open-shell B-Rep with a micro-gap on its top cap (translator defect). */
function buildMicroGapOpenShellBrep(w: number, d: number, h: number, gapMM: number): Brep {
  const quads: readonly [Point, Point, Point, Point][] = [
    // bottom z = 0
    [[0, 0, 0], [0, d, 0], [w, 0, 0], [w, d, 0]],
    // top z = h + gapMM (micro-gap seam!)
    [[0, 0, h + gapMM], [w, 0, h + gapMM], [0, d, h + gapMM], [w, d, h + gapMM]],
    // front y = 0
    [[0, 0, 0], [w, 0, 0], [0, 0, h], [w, 0, h]],
    // back y = d
    [[w, d, 0], [0, d, 0], [w, d, h], [0, d, h]],
    // left x = 0
    [[0, d, 0], [0, 0, 0], [0, d, h], [0, 0, h]],
    // right x = w
    [[w, 0, 0], [w, d, 0], [w, 0, h], [w, d, h]],
  ];

  const vertices: { id: string; point: Point }[] = [];
  const edges: { id: string; curve: ReturnType<typeof lineCurve>; vertices: readonly [string, string] }[] = [];
  const faces: BrepFaceInput[] = quads.map((q, fi) => {
    const [p00, p10, p01, p11] = q;
    const pts: readonly Point[] = [p00, p10, p11, p01];
    const vIds = pts.map((pt, vi) => {
      const id = `v_${fi}_${vi}`;
      vertices.push({ id, point: pt });
      return id;
    });
    const uses: BrepLoopInput['uses'][number][] = [];
    for (let ei = 0; ei < 4; ei++) {
      const aIdx = ei;
      const bIdx = (ei + 1) % 4;
      const edgeId = `e_${fi}_${ei}`;
      edges.push({
        id: edgeId,
        curve: lineCurve(`c_${fi}_${ei}`, pts[aIdx], pts[bIdx]),
        vertices: [vIds[aIdx], vIds[bIdx]],
      });
      uses.push({ edge: edgeId, sense: 'forward' });
    }
    return {
      id: `f_${fi}`,
      name: `open_face_${fi}`,
      surface: makeBilinearQuad(`surf_${fi}`, p00, p10, p01, p11),
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    };
  });

  return buildBrep({
    source: { family: 'step-healing', id: 'micro_gap_shell' },
    vertices,
    edges,
    bodies: [{ id: 'body_open', kind: 'sheet', shells: [{ id: 'sh_open', closed: false, faces }] }],
  });
}

function makeCircleSegments(cx: number, cy: number, r: number) {
  return [
    { kind: 'arc' as const, start: [cx + r, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const },
    { kind: 'arc' as const, start: [cx - r, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const },
  ];
}

function makePlateWithHole(id: string, w: number, d: number, h: number, holeR: number): Brep {
  const outer = [
    { kind: 'line' as const, start: [0, 0] as [number, number] },
    { kind: 'line' as const, start: [w, 0] as [number, number] },
    { kind: 'line' as const, start: [w, d] as [number, number] },
    { kind: 'line' as const, start: [0, d] as [number, number] },
  ];
  const hole = makeCircleSegments(w * 0.5, d * 0.5, holeR);
  return extrudeProfileWithHoles({ id, outer, holes: [hole], height: h });
}

/**
 * Executes a 5-scenario industrial STEP stress & auto-healing qualification suite:
 * 1. 150-part multi-level STEP AP214 assembly export/import & watertightness audit
 * 2. 0.04 mm micro-gap open-shell seam stitching (`sewSolid`)
 * 3. Inverted shell normal orientation detection & repair
 * 4. Imperial (`INCH`) → Metric (`mm`) STEP round-trip unit conversion accuracy
 * 5. Multi-hole bracket STEP AP214 volume preservation round-trip
 */
export function runIndustrialStepStressSuite(): IndustrialStepStressSuiteResult {
  const suiteStart = nowMs();
  const scenarios: IndustrialStepScenarioResult[] = [];
  let assemblyOccurrencesVerified = 0;

  // Scenario 1: 150-Part Multi-Level Mechanical Assembly STEP AP214 Round-Trip
  {
    const t0 = nowMs();
    const plateBrep = makePlateWithHole('plate_def', 40, 24, 6, 3.5);
    const blockBrep = makePlateWithHole('block_def', 20, 20, 12, 4.0);
    const bracketBrep = makePlateWithHole('bracket_def', 32, 18, 5, 2.5);

    const moduleOccurrences: StepAssemblyOccurrence[] = [];
    for (let i = 0; i < 15; i++) {
      const defId = i % 3 === 0 ? 'def_plate' : i % 3 === 1 ? 'def_block' : 'def_bracket';
      moduleOccurrences.push({
        id: `m_occ_${i}`,
        name: `Part_${i + 1}`,
        definitionId: defId,
        placement: {
          matrix: STEP_IDENTITY_PLACEMENT.matrix,
          offset: [(i % 5) * 48, Math.floor(i / 5) * 32, 0],
        },
      });
    }
    const rootOccurrences: StepAssemblyOccurrence[] = [];
    for (let s = 0; s < 10; s++) {
      rootOccurrences.push({
        id: `sub_${s}`,
        name: `SubAssembly_${s + 1}`,
        definitionId: 'def_sub_module',
        placement: {
          matrix: STEP_IDENTITY_PLACEMENT.matrix,
          offset: [(s % 2) * 260, Math.floor(s / 2) * 120, s * 18],
        },
      });
    }
    const definitions: StepAssemblyDefinition[] = [
      { id: 'def_plate', name: 'Mounting Plate', breps: [plateBrep], occurrences: [] },
      { id: 'def_block', name: 'Bearing Block', breps: [blockBrep], occurrences: [] },
      { id: 'def_bracket', name: 'Sensor Bracket', breps: [bracketBrep], occurrences: [] },
      { id: 'def_sub_module', name: 'Drive Module (15 parts)', breps: [], occurrences: moduleOccurrences },
      { id: 'def_root_factory', name: '150-Part Industrial Cell', breps: [], occurrences: rootOccurrences },
    ];
    const stepText = exportStepAssembly({ rootId: 'def_root_factory', definitions });
    const report = diagnoseAndHealStepSource(stepText);
    assemblyOccurrencesVerified = report.occurrenceCount;
    const passed = report.isAssembly
      && report.occurrenceCount === 150
      && report.afterWatertightCount === report.totalBodiesAudited
      && report.overallHealthAfter === 100;
    scenarios.push({
      id: 'assembly-150',
      label: '150-Part Multi-Level STEP Assembly',
      passed,
      elapsedMs: Number((nowMs() - t0).toFixed(1)),
      metricSummary: `${report.occurrenceCount} occ · ${report.definitionCount} defs · ${report.afterWatertightCount}/${report.totalBodiesAudited} watertight`,
      beforeHealth: report.overallHealthBefore,
      afterHealth: report.overallHealthAfter,
      beforeOpenEdges: report.bodyResults.reduce((s, r) => s + r.before.openBoundaryEdgeCount, 0),
      afterOpenEdges: report.bodyResults.reduce((s, r) => s + r.after.openBoundaryEdgeCount, 0),
    });
  }

  // Scenario 2: 0.04 mm Micro-Gap Open Shell Auto-Heal
  {
    const t0 = nowMs();
    const brokenShell = buildMicroGapOpenShellBrep(40, 30, 20, 0.04);
    const healed = healStepBrep(brokenShell, { sewToleranceMM: 0.1 });
    const volErrPct = (Math.abs(healed.after.signedVolumeMM3 - 24_000) / 24_000) * 100;
    const passed = healed.before.openBoundaryEdgeCount > 0
      && healed.after.openBoundaryEdgeCount === 0
      && healed.after.watertight
      && volErrPct < 0.5;
    scenarios.push({
      id: 'micro-gap-sew',
      label: '0.04 mm Micro-Gap Open Shell Auto-Heal',
      passed,
      elapsedMs: Number((nowMs() - t0).toFixed(1)),
      metricSummary: `Open edges ${healed.before.openBoundaryEdgeCount} → ${healed.after.openBoundaryEdgeCount} · Vol err ${volErrPct.toFixed(2)}%`,
      beforeHealth: healed.before.healthScore,
      afterHealth: healed.after.healthScore,
      beforeOpenEdges: healed.before.openBoundaryEdgeCount,
      afterOpenEdges: healed.after.openBoundaryEdgeCount,
    });
  }

  // Scenario 3: Inverted Shell Orientation Repair
  {
    const t0 = nowMs();
    const clean = makePlateWithHole('inv_base', 30, 20, 10, 3);
    const corrupted = flipShellOrientation(clean);
    const healed = healStepBrep(corrupted);
    const passed = healed.before.invertedShell
      && !healed.after.invertedShell
      && healed.after.signedVolumeMM3 > 0
      && healed.after.watertight
      && healed.after.healthScore === 100;
    scenarios.push({
      id: 'inverted-normals',
      label: 'Inverted Shell Orientation Repair',
      passed,
      elapsedMs: Number((nowMs() - t0).toFixed(1)),
      metricSummary: `Health ${healed.before.healthScore} → ${healed.after.healthScore} · ${healed.after.faceCount} faces repaired`,
      beforeHealth: healed.before.healthScore,
      afterHealth: healed.after.healthScore,
      beforeOpenEdges: healed.before.openBoundaryEdgeCount,
      afterOpenEdges: healed.after.openBoundaryEdgeCount,
    });
  }

  // Scenario 4: Imperial (INCH) → Metric (mm) STEP Conversion Round-Trip
  {
    const t0 = nowMs();
    const inchBox = makePlateWithHole('inch_part', 2, 1, 0.5, 0.2);
    const rawStep = exportStep(inchBox, { name: 'ImperialBlock' });
    // Replace SI millimeter length unit with ISO 10303-21 CONVERSION_BASED_UNIT('INCH', ...)
    const inchStep = rawStep.replace(
      /(#\d+)\s*=\s*\(\s*LENGTH_UNIT\(\)\s*NAMED_UNIT\(\*\)\s*SI_UNIT\(\.MILLI\.,\.METRE\.\)\s*\);/,
      (_, id) => `#999001=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));\n#999002=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#999001);\n${id}=(CONVERSION_BASED_UNIT('INCH',#999002)LENGTH_UNIT()NAMED_UNIT(#999003));\n#999003=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);`,
    );
    const report = diagnoseAndHealStepSource(inchStep);
    const diag = report.bodyResults[0]!.after;
    const expectedVolMM3 = (2 * 1 * 0.5 - Math.PI * 0.2 * 0.2 * 0.5) * 25.4 ** 3;
    const volErrPct = (Math.abs(diag.signedVolumeMM3 - expectedVolMM3) / expectedVolMM3) * 100;
    const passed = report.detectedUnits === 'inch' && report.unitScaleToMM === 25.4 && diag.watertight && volErrPct < 0.25;
    scenarios.push({
      id: 'imperial-inch-unit',
      label: 'Imperial (INCH) → Metric (mm) STEP Import',
      passed,
      elapsedMs: Number((nowMs() - t0).toFixed(1)),
      metricSummary: `×25.4 mm · Vol ${diag.signedVolumeMM3.toFixed(0)} mm³ (err ${volErrPct.toFixed(3)}%)`,
      beforeHealth: diag.healthScore,
      afterHealth: diag.healthScore,
      beforeOpenEdges: diag.openBoundaryEdgeCount,
      afterOpenEdges: diag.openBoundaryEdgeCount,
    });
  }

  // Scenario 5: Multi-Hole Bracket STEP AP214 Volume Preservation Round-Trip
  {
    const t0 = nowMs();
    const outer = [
      { kind: 'line' as const, start: [0, 0] as [number, number] },
      { kind: 'line' as const, start: [64, 0] as [number, number] },
      { kind: 'line' as const, start: [64, 32] as [number, number] },
      { kind: 'line' as const, start: [0, 32] as [number, number] },
    ];
    const h1 = makeCircleSegments(18, 16, 4);
    const h2 = makeCircleSegments(46, 16, 4);
    const bracket = extrudeProfileWithHoles({ id: 'dual_bore', outer, holes: [h1, h2], height: 8 });
    const stepText = exportStep(bracket, { name: 'DualBoreBracket' });
    const report = diagnoseAndHealStepSource(stepText);
    const expectedVol = (64 * 32 - 2 * Math.PI * 16) * 8;
    const actualVol = report.bodyResults[0]?.after.signedVolumeMM3 ?? 0;
    const volErrPct = (Math.abs(actualVol - expectedVol) / expectedVol) * 100;
    const passed = report.afterWatertightCount === 1 && volErrPct < 0.25;
    scenarios.push({
      id: 'dual-bore-ap214',
      label: 'Multi-Hole Bracket STEP AP214 Round-Trip',
      passed,
      elapsedMs: Number((nowMs() - t0).toFixed(1)),
      metricSummary: `${report.totalFaces} faces · Vol ${actualVol.toFixed(1)} mm³ (err ${volErrPct.toFixed(3)}%)`,
      beforeHealth: report.overallHealthBefore,
      afterHealth: report.overallHealthAfter,
      beforeOpenEdges: report.bodyResults[0]?.before.openBoundaryEdgeCount ?? 0,
      afterOpenEdges: report.bodyResults[0]?.after.openBoundaryEdgeCount ?? 0,
    });
  }

  return {
    allPassed: scenarios.every(s => s.passed),
    totalElapsedMs: Number((nowMs() - suiteStart).toFixed(1)),
    assemblyOccurrencesVerified,
    scenarios,
  };
}

export {
  computeStepSha256Hex,
  evaluateStepCorpusEntry,
  evaluateStepGoldenCorpus,
  type StepCorpusEntryEvaluationResult,
  type StepDownstreamModificationReport,
  type StepDownstreamModificationSpec,
  type StepGoldenCorpusEntryExpectation,
  type StepGoldenCorpusManifest,
  type StepGoldenCorpusProvenance,
  type StepGoldenCorpusSuiteReport,
  type StepImportLossClassificationReport,
  type StepImportLossEntry,
  type StepLossCategory,
} from './step-corpus-benchmark.js';
