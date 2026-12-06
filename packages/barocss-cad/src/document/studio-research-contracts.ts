// #783, #764, #215, #205, #318: CAD Studio, Drawing, Similarity, STEP CSYS & Local VLM Contracts

// ---- #783: Drawing Break Interval Preview Keeping Holes & Dimension Anchors Visible ----

export interface DrawingProtectedFeature {
  readonly id: string;
  readonly kind: 'hole' | 'dimension-anchor';
  readonly minCoordMM: number;
  readonly maxCoordMM: number;
}

export interface DrawingBreakPreviewResult {
  readonly requestedStartMM: number;
  readonly requestedEndMM: number;
  readonly safeStartMM: number;
  readonly safeEndMM: number;
  readonly collapsedLengthMM: number;
  readonly protectedConflictIds: readonly string[];
  readonly valid: boolean;
}

export function previewDrawingBreakInterval(
  requestedStartMM: number,
  requestedEndMM: number,
  protectedFeatures: readonly DrawingProtectedFeature[],
  marginMM = 2.0,
): DrawingBreakPreviewResult {
  let start = Math.min(requestedStartMM, requestedEndMM);
  let end = Math.max(requestedStartMM, requestedEndMM);
  const conflicts: string[] = [];

  for (const feat of protectedFeatures) {
    const fMin = feat.minCoordMM - marginMM;
    const fMax = feat.maxCoordMM + marginMM;
    if (fMax > start && fMin < end) {
      conflicts.push(feat.id);
      // Shrink the break interval to the larger non-overlapping sub-interval
      const leftSpan = Math.max(0, fMin - start);
      const rightSpan = Math.max(0, end - fMax);
      if (leftSpan >= rightSpan) end = Math.min(end, fMin);
      else start = Math.max(start, fMax);
    }
  }

  const collapsed = Math.max(0, Math.round((end - start) * 1e3) / 1e3);
  return {
    requestedStartMM,
    requestedEndMM,
    safeStartMM: Math.round(start * 1e3) / 1e3,
    safeEndMM: Math.round(end * 1e3) / 1e3,
    collapsedLengthMM: collapsed,
    protectedConflictIds: conflicts,
    valid: collapsed > 0,
  };
}

// ---- #764: Named Display Groups for Long Modeling History ----

export interface HistoryDisplayGroup {
  readonly id: string;
  readonly name: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly collapsed: boolean;
}

export interface HistoryDisplayPlan {
  readonly groups: readonly HistoryDisplayGroup[];
  readonly totalFeatures: number;
  readonly orderPreserved: boolean;
}

export function organizeHistoryDisplayGroups(
  featureCount: number,
  groups: readonly HistoryDisplayGroup[],
): HistoryDisplayPlan {
  const sorted = [...groups]
    .filter(g => g.startIndex >= 0 && g.endIndex >= g.startIndex && g.endIndex < featureCount)
    .sort((a, b) => a.startIndex - b.startIndex);
  let orderPreserved = true;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].startIndex <= sorted[i - 1].endIndex) {
      orderPreserved = false;
      break;
    }
  }
  return { groups: sorted, totalFeatures: featureCount, orderPreserved };
}

// ---- #215: Local Closed-Curve Similarity Search, Size & Revision Contract ----

export interface ClosedCurveSignature {
  readonly curveId: string;
  readonly revision: string;
  readonly areaMM2: number;
  readonly perimeterMM: number;
  readonly isoperimetricRatio: number;
  readonly boundingAspectRatio: number;
}

export interface CurveSimilarityMatch {
  readonly curveId: string;
  readonly revision: string;
  readonly similarityScore: number;
  readonly sizeRatio: number;
}

export function computeClosedCurveSignature(
  curveId: string,
  revision: string,
  polygon2D: readonly (readonly [number, number])[],
): ClosedCurveSignature {
  let area2 = 0, perim = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const n = polygon2D.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = polygon2D[i];
    const [x1, y1] = polygon2D[(i + 1) % n];
    area2 += x0 * y1 - x1 * y0;
    perim += Math.hypot(x1 - x0, y1 - y0);
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (y0 < minY) minY = y0;
    if (y0 > maxY) maxY = y0;
  }
  const areaMM2 = Math.abs(area2) * 0.5;
  const iso = perim > 1e-9 ? (4 * Math.PI * areaMM2) / (perim * perim) : 0;
  const w = Math.max(1e-6, maxX - minX);
  const h = Math.max(1e-6, maxY - minY);
  const aspect = Math.min(w, h) / Math.max(w, h);
  return {
    curveId,
    revision,
    areaMM2: Math.round(areaMM2 * 1e3) / 1e3,
    perimeterMM: Math.round(perim * 1e3) / 1e3,
    isoperimetricRatio: Math.round(iso * 1e5) / 1e5,
    boundingAspectRatio: Math.round(aspect * 1e5) / 1e5,
  };
}

export function searchSimilarClosedCurves(
  query: ClosedCurveSignature,
  library: readonly ClosedCurveSignature[],
  minScore = 0.85,
): readonly CurveSimilarityMatch[] {
  const matches: CurveSimilarityMatch[] = [];
  for (const cand of library) {
    const dIso = Math.abs(query.isoperimetricRatio - cand.isoperimetricRatio);
    const dAsp = Math.abs(query.boundingAspectRatio - cand.boundingAspectRatio);
    const score = Math.max(0, 1 - (dIso + dAsp));
    const sizeRatio = query.areaMM2 > 1e-9 ? Math.sqrt(cand.areaMM2 / query.areaMM2) : 1;
    if (score >= minScore) {
      matches.push({
        curveId: cand.curveId,
        revision: cand.revision,
        similarityScore: Math.round(score * 1e4) / 1e4,
        sizeRatio: Math.round(sizeRatio * 1e4) / 1e4,
      });
    }
  }
  return matches.sort((a, b) => b.similarityScore - a.similarityScore);
}

// ---- #205: STEP Named Reference Coordinate System Preservation & Loss Report ----

export interface StepNamedCsys {
  readonly name: string;
  readonly originMM: readonly [number, number, number];
  readonly zAxis: readonly [number, number, number];
  readonly xAxis: readonly [number, number, number];
}

export interface StepCsysRoundTripReport {
  readonly preservedNames: readonly string[];
  readonly droppedNames: readonly string[];
  readonly driftedNames: readonly string[];
  readonly lossless: boolean;
}

export function auditStepNamedCsysRoundTrip(
  exported: readonly StepNamedCsys[],
  reimported: readonly StepNamedCsys[],
  posTolMM = 1e-3,
): StepCsysRoundTripReport {
  const impMap = new Map(reimported.map(c => [c.name, c]));
  const preservedNames: string[] = [];
  const droppedNames: string[] = [];
  const driftedNames: string[] = [];

  for (const exp of exported) {
    const imp = impMap.get(exp.name);
    if (!imp) {
      droppedNames.push(exp.name);
      continue;
    }
    const posErr = Math.hypot(
      imp.originMM[0] - exp.originMM[0],
      imp.originMM[1] - exp.originMM[1],
      imp.originMM[2] - exp.originMM[2],
    );
    const zDot = imp.zAxis[0] * exp.zAxis[0] + imp.zAxis[1] * exp.zAxis[1] + imp.zAxis[2] * exp.zAxis[2];
    if (posErr <= posTolMM && zDot >= 1 - 1e-4) preservedNames.push(exp.name);
    else driftedNames.push(exp.name);
  }

  return {
    preservedNames,
    droppedNames,
    driftedNames,
    lossless: droppedNames.length === 0 && driftedNames.length === 0,
  };
}

// ---- #318: Optional Local MLX-VLM Visual Review Backend Contract ----

export interface LocalVlmReviewEvaluation {
  readonly backend: 'mlx-vlm' | 'disabled-fallback';
  readonly modelId: string;
  readonly latencyMs: number;
  readonly findings: readonly string[];
  readonly deterministicFallbackUsed: boolean;
}

export function evaluateLocalVlmReviewContract(
  options: { readonly available: boolean; readonly modelId?: string; readonly maxLatencyMs?: number; readonly measuredLatencyMs?: number; readonly findings?: readonly string[] },
): LocalVlmReviewEvaluation {
  const maxLat = options.maxLatencyMs ?? 3000;
  const lat = options.measuredLatencyMs ?? 0;
  if (!options.available || lat > maxLat) {
    return {
      backend: 'disabled-fallback',
      modelId: options.modelId ?? 'none',
      latencyMs: lat,
      findings: [],
      deterministicFallbackUsed: true,
    };
  }
  return {
    backend: 'mlx-vlm',
    modelId: options.modelId ?? 'mlx-community/Qwen2.5-VL-7B-Instruct-4bit',
    latencyMs: lat,
    findings: [...(options.findings ?? [])],
    deterministicFallbackUsed: false,
  };
}
