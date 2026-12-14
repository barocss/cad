/**
 * Inverse Class 1 (`+0`) Coverage Measurement Suite (`#3595`).
 *
 * Exhaustively probes every persistent face and edge across a representative corpus of
 * parametric & direct-modeling CAD parts using `resolveDirectEditInverse`, aggregating:
 *   - Class 1 (`EXACT_PARAMETRIC_INVERSE`, `+0` history nodes)
 *   - Class 2 (`MULTI_CANDIDATE_INTENT`, `+0` primary + `+1` direct alternative)
 *   - Class 3 (`DIRECT_DELTA_FALLBACK`, `+1` history node)
 *   - Refused (neither parametric inverse nor direct fallback available)
 * along with categorized fallback/refusal reasons, top-N root-cause rankings,
 * formatted CI coverage tables, and regression threshold assertions.
 */
import type { BodyRef, StudioDoc } from '../doc/types';
import { nodeIndexOf } from '../doc/ids';
import { cylinderPart, emptyDoc, rectanglePart, withNode } from './doc';
import { baseFaceName, edgeFaceNames, resolveEntityProvenance } from './directManipulation';
import { evaluateDoc, partBreps, type BodyResult } from './evaluate';
import {
  resolveDirectEditInverse,
  type InverseEditClass,
  type InverseEditResolution,
} from './inverseEditResolver';

export type InverseProbeOutcome = InverseEditClass | 'REFUSED';

export type InverseProbeTargetKind = 'face' | 'edge';

export interface InverseCorpusModel {
  readonly id: string;
  readonly category:
    | 'extrude'
    | 'hole'
    | 'blend'
    | 'shell'
    | 'revolve'
    | 'sweep'
    | 'loft'
    | 'shared-sketch'
    | 'expression'
    | 'boolean'
    | 'draft'
    | 'imported';
  readonly description: string;
  readonly doc: StudioDoc;
  /** Default signed drag delta (mm or deg) used when probing this model. */
  readonly probeDelta?: number;
}

export interface InverseProbeEntry {
  readonly modelId: string;
  readonly targetKind: InverseProbeTargetKind;
  readonly entityName: string;
  readonly bodyRef: BodyRef;
  readonly sourceFeatureKind: string;
  readonly outcome: InverseProbeOutcome;
  readonly nodeCountDelta: number | null;
  readonly parameterKey: string | null;
  readonly reasonKey: string;
  readonly rawReason: string;
  readonly fallbackCategory: string | null;
  readonly postEditValid: boolean | null;
}

export interface InverseClassCounts {
  readonly total: number;
  readonly class1: number;
  readonly class2: number;
  readonly class3: number;
  readonly refused: number;
  /** Fraction in [0, 1] of probes solved as Class 1 (`+0`, single unambiguous inverse). */
  readonly class1Rate: number;
  /** Fraction in [0, 1] of probes solved with `+0` primary history bloat (Class 1 + Class 2). */
  readonly zeroBloatRate: number;
  /** Fraction in [0, 1] of probes solved by Class 1, 2, or 3 without refusal. */
  readonly resolvedRate: number;
  /** Fraction in [0, 1] of probes falling back to Class 3 (`+1` node). */
  readonly class3Rate: number;
  /** Fraction in [0, 1] of probes refused. */
  readonly refusedRate: number;
}

export interface FallbackReasonSummary {
  readonly category: string;
  readonly count: number;
  readonly shareOfNonZeroBloat: number;
  readonly shareOfTotal: number;
  readonly class3Count: number;
  readonly refusedCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly examples: readonly string[];
}

export interface InverseModelCoverageSummary {
  readonly modelId: string;
  readonly category: InverseCorpusModel['category'];
  readonly description: string;
  readonly overall: InverseClassCounts;
  readonly faces: InverseClassCounts;
  readonly edges: InverseClassCounts;
  readonly postEditValidCount: number;
  readonly postEditCheckedCount: number;
}

export interface InverseCorpusCoverageReport {
  readonly modelCount: number;
  readonly overall: InverseClassCounts;
  readonly faces: InverseClassCounts;
  readonly edges: InverseClassCounts;
  readonly models: readonly InverseModelCoverageSummary[];
  readonly topFallbackReasons: readonly FallbackReasonSummary[];
  readonly entries: readonly InverseProbeEntry[];
  readonly postEditValidCount: number;
  readonly postEditCheckedCount: number;
}

export interface InverseCoverageThresholds {
  /** Minimum number of corpus models required. */
  readonly minModels: number;
  /** Minimum total face + edge probes required. */
  readonly minTotalProbes: number;
  /** Minimum overall `+0` (Class 1 + Class 2) coverage rate across all faces + edges. */
  readonly minOverallZeroBloatRate: number;
  /** Minimum face-only `+0` (Class 1 + Class 2) coverage rate. */
  readonly minFaceZeroBloatRate: number;
  /** Minimum face-only Class 1 (`EXACT_PARAMETRIC_INVERSE`) rate. */
  readonly minFaceClass1Rate: number;
  /** Minimum edge-only `+0` (Class 1 + Class 2) coverage rate. */
  readonly minEdgeZeroBloatRate: number;
  /** Minimum overall resolved (Class 1 + Class 2 + Class 3) rate. */
  readonly minOverallResolvedRate: number;
  /** Minimum post-edit evaluation validity rate for resolved proposals (in [0, 1]). */
  readonly minPostEditValidRate: number;
}

export interface ProbeCorpusOptions {
  /** Default drag delta when a corpus model omits `probeDelta` (default: 0.5). */
  readonly defaultDelta?: number;
  /** Verify every resolved (Class 1/2/3) doc evaluates cleanly with `evaluateDoc` (default: true). */
  readonly verifyPostEditEvaluation?: boolean;
  /** Maximum number of example witnesses retained per fallback reason bucket (default: 4). */
  readonly maxExamplesPerReason?: number;
}

function summarizeCounts(entries: readonly InverseProbeEntry[]): InverseClassCounts {
  const total = entries.length;
  let class1 = 0;
  let class2 = 0;
  let class3 = 0;
  let refused = 0;
  for (const e of entries) {
    if (e.outcome === 'EXACT_PARAMETRIC_INVERSE') class1++;
    else if (e.outcome === 'MULTI_CANDIDATE_INTENT') class2++;
    else if (e.outcome === 'DIRECT_DELTA_FALLBACK') class3++;
    else refused++;
  }
  const denom = total > 0 ? total : 1;
  return {
    total,
    class1,
    class2,
    class3,
    refused,
    class1Rate: total > 0 ? class1 / denom : 0,
    zeroBloatRate: total > 0 ? (class1 + class2) / denom : 0,
    resolvedRate: total > 0 ? (class1 + class2 + class3) / denom : 0,
    class3Rate: total > 0 ? class3 / denom : 0,
    refusedRate: total > 0 ? refused / denom : 0,
  };
}

function inferSourceFeatureKind(doc: StudioDoc, entityName: string, targetKind: InverseProbeTargetKind): string {
  const faceNames = targetKind === 'edge' ? edgeFaceNames(entityName) : [entityName];
  const kinds: string[] = [];
  for (const raw of faceNames) {
    const clean = baseFaceName(raw);
    const dot = clean.indexOf('.');
    if (dot <= 0) continue;
    const id = clean.slice(0, dot);
    const idx = nodeIndexOf(doc.nodes, id);
    if (idx < 0) continue;
    const k = doc.nodes[idx].kind;
    if (!kinds.includes(k)) kinds.push(k);
  }
  return kinds.length > 0 ? kinds.join('+') : 'untagged';
}

/**
 * Classifies a Class 3 fallback or refusal into a stable, actionable root-cause bucket
 * so CI reports highlight the highest-leverage inverse-edit expansion targets.
 */
export function categorizeFallbackReason(
  outcome: InverseProbeOutcome,
  rawReason: string,
  targetKind: InverseProbeTargetKind,
  sourceFeatureKind: string,
  hasExpressionBinding = false,
): string | null {
  if (outcome === 'EXACT_PARAMETRIC_INVERSE' || outcome === 'MULTI_CANDIDATE_INTENT') {
    return null;
  }
  const msg = rawReason.toLowerCase();

  if (hasExpressionBinding || msg.includes('expression') || msg.includes('cannot be inverted') || msg.includes('driven by an expression')) {
    return 'expression-locked';
  }
  if (msg.includes('sweep-curve') && msg.includes('no direct parametric section inverse')) {
    return 'sweep-cap-no-section-inverse';
  }
  if (msg.includes('does not map to revolve.angle')) {
    return targetKind === 'edge' ? 'revolve-non-cap-not-angle:edge' : 'revolve-non-cap-not-angle';
  }
  if (msg.includes('out-of-bounds') || msg.includes('degeneracy') || msg.includes('positive')) {
    return 'domain-bounds-or-degeneracy';
  }
  const kindMatch = /feature kind "([^"]+)" has no instant3d parameters/.exec(msg);
  if (kindMatch) {
    return targetKind === 'edge'
      ? `unsupported-feature-kind:${kindMatch[1]}:edge`
      : `unsupported-feature-kind:${kindMatch[1]}`;
  }
  if (msg.includes('no current feature made')) {
    return targetKind === 'edge' ? 'untagged-or-imported:edge' : 'untagged-or-imported:face';
  }
  if (msg.includes('no editable upstream')) {
    if (sourceFeatureKind === 'untagged') {
      return targetKind === 'edge' ? 'untagged-or-imported:edge' : 'untagged-or-imported:face';
    }
    return targetKind === 'edge'
      ? `no-editable-upstream:${sourceFeatureKind}:edge`
      : `no-editable-upstream:${sourceFeatureKind}`;
  }
  if (msg.includes('not a planar face') || msg.includes('curved')) {
    return 'non-planar-direct-fallback-refused';
  }
  if (targetKind === 'edge' && outcome === 'REFUSED') {
    return `edge-fallback-unavailable:${sourceFeatureKind}`;
  }
  return `other:${sourceFeatureKind}`;
}

function collectBodyEntities(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
): readonly {
  readonly bodyRef: BodyRef;
  readonly faces: readonly string[];
  readonly edges: readonly string[];
}[] {
  const breps = partBreps(doc);
  const brepByKey = new Map<string, (typeof breps)[number]>();
  for (const b of breps) brepByKey.set(b.key, b);

  const out: {
    readonly bodyRef: BodyRef;
    readonly faces: readonly string[];
    readonly edges: readonly string[];
  }[] = [];

  for (const body of bodies) {
    if (!body.ref || body.ref.side !== 'solid') continue;
    const faceSet = new Set<string>();
    const edgeSet = new Set<string>();

    for (const f of body.mesh.faces) {
      if (f.name) faceSet.add(f.name);
    }

    const brepEntry = brepByKey.get(body.key);
    if (brepEntry) {
      for (const f of brepEntry.brep.faces) {
        if (f.name) faceSet.add(f.name);
      }
      for (const e of brepEntry.brep.edges) {
        if (e.name && e.name.includes('|')) edgeSet.add(e.name);
      }
    }

    out.push({
      bodyRef: body.ref,
      faces: [...faceSet].sort(),
      edges: [...edgeSet].sort(),
    });
  }
  return out;
}

/**
 * Exhaustively probes every face and persistent edge on a single `InverseCorpusModel`.
 */
export function probeModelInverseCoverage(
  model: InverseCorpusModel,
  options: ProbeCorpusOptions = {},
): { readonly summary: InverseModelCoverageSummary; readonly entries: readonly InverseProbeEntry[] } {
  const delta = model.probeDelta ?? options.defaultDelta ?? 0.5;
  const verifyPostEdit = options.verifyPostEditEvaluation ?? true;

  const ev = evaluateDoc(model.doc, 0, 8, false);
  if (!ev.ok) {
    throw new Error(`Inverse coverage corpus model "${model.id}" failed initial evaluation: ${ev.error.title}: ${ev.error.detail}`);
  }

  const bodyEntities = collectBodyEntities(model.doc, ev.bodies);
  const entries: InverseProbeEntry[] = [];
  let postEditCheckedCount = 0;
  let postEditValidCount = 0;

  const runProbe = (
    targetKind: InverseProbeTargetKind,
    entityName: string,
    bodyRef: BodyRef,
  ): void => {
    const sourceFeatureKind = inferSourceFeatureKind(model.doc, entityName, targetKind);
    const target = targetKind === 'face'
      ? ({ face: entityName, body: bodyRef } as const)
      : ({ edge: entityName, body: bodyRef } as const);

    let resolution: InverseEditResolution | null = null;
    let errorMessage = '';
    try {
      resolution = resolveDirectEditInverse(model.doc, target, { delta }, { bodies: ev.bodies });
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }

    const hasExpressionBinding = (() => {
      if (resolution && (resolution.classification === 'EXACT_PARAMETRIC_INVERSE' || resolution.classification === 'MULTI_CANDIDATE_INTENT')) {
        return false;
      }
      try {
        const prov = resolveEntityProvenance(model.doc, targetKind === 'face' ? { face: entityName } : { edge: entityName });
        return prov.parameters.length > 0 && prov.parameters.every(p => p.binding.kind === 'expression');
      } catch {
        return false;
      }
    })();

    if (resolution) {
      let postEditValid: boolean | null = null;
      if (verifyPostEdit) {
        postEditCheckedCount++;
        try {
          const after = evaluateDoc(resolution.doc, 0, 8, false);
          postEditValid = after.ok && after.bodies.length > 0;
        } catch {
          postEditValid = false;
        }
        if (postEditValid) postEditValidCount++;
      }

      const fallbackCategory = categorizeFallbackReason(
        resolution.classification,
        resolution.reason,
        targetKind,
        sourceFeatureKind,
        hasExpressionBinding,
      );

      entries.push({
        modelId: model.id,
        targetKind,
        entityName,
        bodyRef,
        sourceFeatureKind,
        outcome: resolution.classification,
        nodeCountDelta: resolution.nodeCountDelta,
        parameterKey: resolution.primary.parameterKey,
        reasonKey: resolution.reasonKey,
        rawReason: resolution.reason,
        fallbackCategory,
        postEditValid,
      });
    } else {
      const fallbackCategory = categorizeFallbackReason(
        'REFUSED',
        errorMessage,
        targetKind,
        sourceFeatureKind,
        hasExpressionBinding,
      );
      entries.push({
        modelId: model.id,
        targetKind,
        entityName,
        bodyRef,
        sourceFeatureKind,
        outcome: 'REFUSED',
        nodeCountDelta: null,
        parameterKey: null,
        reasonKey: 'directEdit.inverse.reason.refused',
        rawReason: errorMessage,
        fallbackCategory,
        postEditValid: null,
      });
    }
  };

  for (const item of bodyEntities) {
    for (const faceName of item.faces) runProbe('face', faceName, item.bodyRef);
    for (const edgeName of item.edges) runProbe('edge', edgeName, item.bodyRef);
  }

  const faceEntries = entries.filter(e => e.targetKind === 'face');
  const edgeEntries = entries.filter(e => e.targetKind === 'edge');

  return {
    entries,
    summary: {
      modelId: model.id,
      category: model.category,
      description: model.description,
      overall: summarizeCounts(entries),
      faces: summarizeCounts(faceEntries),
      edges: summarizeCounts(edgeEntries),
      postEditValidCount,
      postEditCheckedCount,
    },
  };
}

/**
 * Probes an entire corpus of representative CAD models and produces a deterministic
 * Class 1/2/3/Refused distribution and ranked fallback-reason report.
 */
export function probeInverseEditCorpus(
  corpus: readonly InverseCorpusModel[],
  options: ProbeCorpusOptions = {},
): InverseCorpusCoverageReport {
  const maxExamples = options.maxExamplesPerReason ?? 4;
  const allEntries: InverseProbeEntry[] = [];
  const modelSummaries: InverseModelCoverageSummary[] = [];
  let postEditValidCount = 0;
  let postEditCheckedCount = 0;

  for (const model of corpus) {
    const res = probeModelInverseCoverage(model, options);
    modelSummaries.push(res.summary);
    allEntries.push(...res.entries);
    postEditValidCount += res.summary.postEditValidCount;
    postEditCheckedCount += res.summary.postEditCheckedCount;
  }

  const faceEntries = allEntries.filter(e => e.targetKind === 'face');
  const edgeEntries = allEntries.filter(e => e.targetKind === 'edge');
  const nonZeroBloat = allEntries.filter(
    e => e.outcome === 'DIRECT_DELTA_FALLBACK' || e.outcome === 'REFUSED',
  );

  const buckets = new Map<
    string,
    {
      count: number;
      class3Count: number;
      refusedCount: number;
      faceCount: number;
      edgeCount: number;
      examples: string[];
    }
  >();

  for (const entry of nonZeroBloat) {
    const cat = entry.fallbackCategory ?? 'uncategorized';
    let b = buckets.get(cat);
    if (!b) {
      b = { count: 0, class3Count: 0, refusedCount: 0, faceCount: 0, edgeCount: 0, examples: [] };
      buckets.set(cat, b);
    }
    b.count++;
    if (entry.outcome === 'DIRECT_DELTA_FALLBACK') b.class3Count++;
    if (entry.outcome === 'REFUSED') b.refusedCount++;
    if (entry.targetKind === 'face') b.faceCount++;
    else b.edgeCount++;
    if (b.examples.length < maxExamples) {
      b.examples.push(`${entry.modelId}:${entry.targetKind}[${entry.entityName}]`);
    }
  }

  const nonZeroDenom = nonZeroBloat.length > 0 ? nonZeroBloat.length : 1;
  const totalDenom = allEntries.length > 0 ? allEntries.length : 1;
  const topFallbackReasons: FallbackReasonSummary[] = [...buckets.entries()]
    .map(([category, b]) => ({
      category,
      count: b.count,
      shareOfNonZeroBloat: b.count / nonZeroDenom,
      shareOfTotal: b.count / totalDenom,
      class3Count: b.class3Count,
      refusedCount: b.refusedCount,
      faceCount: b.faceCount,
      edgeCount: b.edgeCount,
      examples: b.examples,
    }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));

  return {
    modelCount: corpus.length,
    overall: summarizeCounts(allEntries),
    faces: summarizeCounts(faceEntries),
    edges: summarizeCounts(edgeEntries),
    models: modelSummaries,
    topFallbackReasons,
    entries: allEntries,
    postEditValidCount,
    postEditCheckedCount,
  };
}

/**
 * Builds the standard 14-model representative CAD corpus for `#3595` Inverse Class 1 (`+0`) tracking.
 */
export function buildInverseCoverageCorpus(): readonly InverseCorpusModel[] {
  const models: InverseCorpusModel[] = [];

  // 1. Rectangular prism extrude
  models.push({
    id: 'rect-extrude',
    category: 'extrude',
    description: '40x20x10 rectangular extrude',
    doc: rectanglePart(40, 20, 10),
  });

  // 2. Chamfered pentagon polygon extrude
  {
    let doc = withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'polygon',
      points: [[0, 0], [30, 0], [30, 20], [10, 30], [0, 20]],
    });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });
    models.push({
      id: 'polygon-extrude',
      category: 'extrude',
      description: '5-vertex polygon extrude',
      doc,
    });
  }

  // 3. Circular cylinder extrude
  models.push({
    id: 'cylinder-extrude',
    category: 'extrude',
    description: 'R10 H20 circular cylinder extrude',
    doc: cylinderPart(10, 20),
  });

  // 4. Plate with through-hole + blind-hole
  {
    let doc = rectanglePart(60, 40, 14);
    doc = withNode(doc, {
      kind: 'hole',
      parent: { node: 1, side: 'solid' },
      center: [18, 20],
      radius: 4,
      face: 'n1.top',
    });
    doc = withNode(doc, {
      kind: 'hole',
      parent: { node: 2, side: 'solid' },
      center: [42, 20],
      radius: 5,
      depth: 8,
      face: 'n1.top',
    });
    models.push({
      id: 'plate-with-holes',
      category: 'hole',
      description: 'Plate with through-hole & blind-hole',
      doc,
    });
  }

  // 5. Block with edge fillet + edge chamfer
  {
    let doc = rectanglePart(40, 30, 14);
    doc = withNode(doc, {
      kind: 'fillet',
      parent: { node: 1, side: 'solid' },
      edges: ['n1.side0|n1.top'],
      radius: 2,
    });
    doc = withNode(doc, {
      kind: 'chamfer',
      parent: { node: 2, side: 'solid' },
      edges: ['n1.side2|n1.top'],
      distance: 1.5,
    });
    models.push({
      id: 'filleted-chamfered-block',
      category: 'blend',
      description: 'Extruded block with fillet + chamfer',
      doc,
    });
  }

  // 6. Top-open shelled enclosure
  {
    let doc = rectanglePart(40, 30, 16);
    doc = withNode(doc, {
      kind: 'shell',
      parent: { node: 1, side: 'solid' },
      thickness: 2,
      open: ['n1.top'],
    });
    models.push({
      id: 'shelled-enclosure',
      category: 'shell',
      description: 'Top-open shelled rectangular box',
      doc,
    });
  }

  // 7. Partial 120-deg revolve bracket
  {
    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 12] });
    doc = withNode(doc, { kind: 'revolve', sketch: 0, axis: 'y', angle: 120 });
    models.push({
      id: 'revolve-bracket',
      category: 'revolve',
      description: '120-degree revolved rectangular sector',
      doc,
      probeDelta: 5,
    });
  }

  // 8. Standalone sweep-curve circular pipe
  {
    const doc: StudioDoc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      nextId: 2,
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
        {
          id: 'n1',
          kind: 'sweep-curve',
          sketch: 0,
          mode: 'exact',
          name: 'Quarter pipe',
          path: {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [[30, 0, 0], [30, 30, 0], [0, 30, 0]],
            weights: [1, Math.SQRT1_2, 1],
          },
        },
      ],
      outputs: { b1: { node: 1, side: 'solid' } },
    };
    models.push({
      id: 'sweep-pipe',
      category: 'sweep',
      description: 'Quarter-arc swept circular pipe',
      doc,
    });
  }

  // 9. Standalone sweep-curve rectangular duct
  {
    const doc: StudioDoc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      nextId: 2,
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-4, -3], max: [4, 3] },
        {
          id: 'n1',
          kind: 'sweep-curve',
          sketch: 0,
          mode: 'exact',
          name: 'Curved duct',
          path: {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [[30, 0, 0], [30, 30, 0], [0, 30, 0]],
            weights: [1, Math.SQRT1_2, 1],
          },
        },
      ],
      outputs: { b1: { node: 1, side: 'solid' } },
    };
    models.push({
      id: 'sweep-duct',
      category: 'sweep',
      description: 'Quarter-arc swept rectangular duct',
      doc,
    });
  }

  // 10. Shared sketch consumed by two extrudes (Class 2 MULTI_CANDIDATE_INTENT)
  {
    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, from: 20, height: 10 });
    models.push({
      id: 'shared-sketch-twin-boss',
      category: 'shared-sketch',
      description: 'Single rectangle sketch shared by two extrudes',
      doc,
    });
  }

  // 11. Expression-locked height + parameter-bound width
  {
    const doc: StudioDoc = {
      ...rectanglePart(40, 20, 10),
      parameters: { baseH: 5, plateW: 40 },
    };
    (doc.nodes[0] as { max: [unknown, unknown] }).max = [{ parameter: 'plateW' }, 20];
    (doc.nodes[1] as { height: unknown }).height = { expr: 'baseH * 2' };
    models.push({
      id: 'expression-locked-plate',
      category: 'expression',
      description: 'Parameter-bound width + expression-locked height',
      doc,
    });
  }

  // 12. Boolean cut bracket (difference of two extrudes)
  {
    let doc = rectanglePart(50, 30, 14);
    doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [15, 8], max: [35, 22] });
    doc = withNode(doc, { kind: 'extrude', sketch: 2, from: 6, height: 12 });
    doc = withNode(doc, {
      kind: 'difference',
      parent: { node: 1, side: 'solid' },
      tool: { node: 3, side: 'solid' },
    });
    models.push({
      id: 'boolean-cut-bracket',
      category: 'boolean',
      description: 'Boolean pocket cut from two extruded blocks',
      doc,
    });
  }

  // 13. Drafted housing (exercises draft feature fallback tracking)
  {
    let doc = rectanglePart(40, 30, 16);
    doc = withNode(doc, {
      kind: 'draft',
      parent: { node: 1, side: 'solid' },
      faces: ['n1.side0', 'n1.side1', 'n1.side2', 'n1.side3'],
      angle: 3,
      pull: 'z',
      neutral: 0,
    });
    models.push({
      id: 'drafted-housing',
      category: 'draft',
      description: 'Extruded block with 3-degree mold draft',
      doc,
    });
  }

  // 14. Imported history-free base-feature B-Rep
  {
    const stockBrep = partBreps(rectanglePart(30, 20, 10))[0].brep;
    const doc = withNode(emptyDoc(), { kind: 'base-feature', name: 'imported_block', brep: stockBrep });
    models.push({
      id: 'imported-base-feature',
      category: 'imported',
      description: 'History-free imported B-Rep solid',
      doc,
    });
  }

  // 15. Loft transition (two-section rectangular loft — exercises loft fallback tracking)
  {
    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-15, -10], max: [15, 10] });
    doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-8, -6], max: [8, 6] });
    doc = withNode(doc, {
      kind: 'loft',
      sections: [
        { sketch: 0, z: 0 },
        { sketch: 1, z: 20 },
      ],
    });
    models.push({
      id: 'loft-transition',
      category: 'loft',
      description: 'Two-section tapered rectangular loft',
      doc,
    });
  }

  return Object.freeze(models);
}

/**
 * CI regression floor thresholds for the 15-model `#3595` corpus.
 * Tightly calibrated to guard against any regression in Class 1 (`+0`) inverse coverage
 * while tracking headroom for future inverse-edit expansions.
 */
export const INVERSE_COVERAGE_THRESHOLDS: InverseCoverageThresholds = Object.freeze({
  minModels: 15,
  minTotalProbes: 330,
  minOverallZeroBloatRate: 0.76,
  minFaceZeroBloatRate: 0.78,
  minFaceClass1Rate: 0.72,
  minEdgeZeroBloatRate: 0.75,
  minOverallResolvedRate: 0.82,
  minPostEditValidRate: 1.0,
});

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

/**
 * Formats a human-readable CI report showing the Class 1/2/3/Refused distribution table
 * (overall, faces vs edges, per-model) and ranked top fallback/refusal reasons.
 */
export function formatInverseCoverageReport(report: InverseCorpusCoverageReport): string {
  const lines: string[] = [];
  lines.push('=== Inverse Edit Class 1 (+0) Coverage Report (#3595) ===');
  lines.push(
    `Corpus: ${report.modelCount} models | Probes: ${report.overall.total} (faces=${report.faces.total}, edges=${report.edges.total})`,
  );
  lines.push(
    `Overall: Class 1 (+0)=${report.overall.class1} (${pct(report.overall.class1Rate)}) | `
      + `Class 2 (+0/+1)=${report.overall.class2} | `
      + `Zero-Bloat (+0)=${report.overall.class1 + report.overall.class2} (${pct(report.overall.zeroBloatRate)}) | `
      + `Class 3 (+1)=${report.overall.class3} (${pct(report.overall.class3Rate)}) | `
      + `Refused=${report.overall.refused} (${pct(report.overall.refusedRate)})`,
  );
  lines.push(
    `  Faces: total=${report.faces.total}, C1=${report.faces.class1} (${pct(report.faces.class1Rate)}), `
      + `C2=${report.faces.class2}, +0=${pct(report.faces.zeroBloatRate)}, C3=${report.faces.class3}, refused=${report.faces.refused}`,
  );
  lines.push(
    `  Edges: total=${report.edges.total}, C1=${report.edges.class1} (${pct(report.edges.class1Rate)}), `
      + `C2=${report.edges.class2}, +0=${pct(report.edges.zeroBloatRate)}, C3=${report.edges.class3}, refused=${report.edges.refused}`,
  );
  if (report.postEditCheckedCount > 0) {
    lines.push(
      `  Post-Edit Evaluation Validity: ${report.postEditValidCount}/${report.postEditCheckedCount} `
        + `(${pct(report.postEditValidCount / report.postEditCheckedCount)})`,
    );
  }
  lines.push('');
  lines.push('| Model | Category | Probes | C1 (+0) | C2 (+0/+1) | +0 Rate | C3 (+1) | Refused | Valid |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const m of report.models) {
    const validStr = m.postEditCheckedCount > 0
      ? `${m.postEditValidCount}/${m.postEditCheckedCount}`
      : '-';
    lines.push(
      `| ${m.modelId} | ${m.category} | ${m.overall.total} | ${m.overall.class1} | ${m.overall.class2} | `
        + `${pct(m.overall.zeroBloatRate)} | ${m.overall.class3} | ${m.overall.refused} | ${validStr} |`,
    );
  }
  lines.push('');
  lines.push('Top Fallback / Refusal Reasons (non-+0 probes):');
  if (report.topFallbackReasons.length === 0) {
    lines.push('  (none)');
  } else {
    lines.push('| Rank | Reason Category | Count | Share (non-+0) | C3 | Refused | Faces | Edges | Examples |');
    lines.push('| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    report.topFallbackReasons.forEach((r, idx) => {
      lines.push(
        `| ${idx + 1} | ${r.category} | ${r.count} | ${pct(r.shareOfNonZeroBloat)} | `
          + `${r.class3Count} | ${r.refusedCount} | ${r.faceCount} | ${r.edgeCount} | ${r.examples.slice(0, 2).join(', ')} |`,
      );
    });
  }
  return lines.join('\n');
}

export function checkInverseCoverageThresholds(
  report: InverseCorpusCoverageReport,
  thresholds: InverseCoverageThresholds = INVERSE_COVERAGE_THRESHOLDS,
): { readonly ok: boolean; readonly failures: readonly string[] } {
  const failures: string[] = [];
  if (report.modelCount < thresholds.minModels) {
    failures.push(`modelCount ${report.modelCount} < minModels ${thresholds.minModels}`);
  }
  if (report.overall.total < thresholds.minTotalProbes) {
    failures.push(`overall.total ${report.overall.total} < minTotalProbes ${thresholds.minTotalProbes}`);
  }
  if (report.overall.zeroBloatRate < thresholds.minOverallZeroBloatRate) {
    failures.push(`overall.zeroBloatRate ${pct(report.overall.zeroBloatRate)} < ${pct(thresholds.minOverallZeroBloatRate)}`);
  }
  if (report.faces.zeroBloatRate < thresholds.minFaceZeroBloatRate) {
    failures.push(`faces.zeroBloatRate ${pct(report.faces.zeroBloatRate)} < ${pct(thresholds.minFaceZeroBloatRate)}`);
  }
  if (report.faces.class1Rate < thresholds.minFaceClass1Rate) {
    failures.push(`faces.class1Rate ${pct(report.faces.class1Rate)} < ${pct(thresholds.minFaceClass1Rate)}`);
  }
  if (report.edges.zeroBloatRate < thresholds.minEdgeZeroBloatRate) {
    failures.push(`edges.zeroBloatRate ${pct(report.edges.zeroBloatRate)} < ${pct(thresholds.minEdgeZeroBloatRate)}`);
  }
  if (report.overall.resolvedRate < thresholds.minOverallResolvedRate) {
    failures.push(`overall.resolvedRate ${pct(report.overall.resolvedRate)} < ${pct(thresholds.minOverallResolvedRate)}`);
  }
  const validRate = report.postEditCheckedCount > 0
    ? report.postEditValidCount / report.postEditCheckedCount
    : 1;
  if (validRate < thresholds.minPostEditValidRate) {
    failures.push(`postEditValidRate ${pct(validRate)} < ${pct(thresholds.minPostEditValidRate)}`);
  }
  return { ok: failures.length === 0, failures };
}
