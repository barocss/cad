import { boxLInfDiff, type BoundsBox, type EvaluatedBodies, nowMs } from './sharedHelpers.js';
import { bodyKey, emptyDoc, prefixDoc, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { checkBrep, evaluateDoc, exportStep, exportStudioStep, type Brep } from '@barocss/cad-model/engine';
import { compileBarocad, formatKernelEvalError } from './compiler.js';
import { partBrepsBarocadDocCached } from './compiler/sliceEvalCache.js';
import { decompileStudioDocToBarocad } from './decompiler.js';
import { tryDetectRackPolygon } from './decompiler/gearRackPipeStrutDetectors.js';
import {
  countWeldedMeshManifoldEdges,
  verifyStepClosedShellManifoldText,
} from './stepAndMeshManifold.js';
import type {
  BarocadGearInstanceSpec,
  BarocadRoundTripReport,
  BarocadStepManifoldSummary,
  BarocadVerifyOptions,
} from './types.js';

export { verifyStepClosedShellManifoldText };

function countActiveDslLines(source: string): number {
  return source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('//'))
    .length;
}

function isOpenSurfaceBody(body: EvaluatedBodies[number]): boolean {
  return body.topology?.kind === 'sheet';
}

function meshSurfaceAreaMm2(mesh: EvaluatedBodies[number]['mesh']): number {
  const pos = mesh.positions;
  const idx = mesh.indices;
  let area2 = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t] * 3;
    const i1 = idx[t + 1] * 3;
    const i2 = idx[t + 2] * 3;
    const ax = pos[i1] - pos[i0];
    const ay = pos[i1 + 1] - pos[i0 + 1];
    const az = pos[i1 + 2] - pos[i0 + 2];
    const bx = pos[i2] - pos[i0];
    const by = pos[i2 + 1] - pos[i0 + 1];
    const bz = pos[i2 + 2] - pos[i0 + 2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    area2 += Math.hypot(cx, cy, cz);
  }
  return 0.5 * area2;
}

function unionAabb(bodies: EvaluatedBodies): BoundsBox {
  let min0 = Infinity, min1 = Infinity, min2 = Infinity;
  let max0 = -Infinity, max1 = -Infinity, max2 = -Infinity;
  for (const b of bodies) {
    const bb = b.mesh.bounds;
    if (bb.min[0] < min0) min0 = bb.min[0];
    if (bb.min[1] < min1) min1 = bb.min[1];
    if (bb.min[2] < min2) min2 = bb.min[2];
    if (bb.max[0] > max0) max0 = bb.max[0];
    if (bb.max[1] > max1) max1 = bb.max[1];
    if (bb.max[2] > max2) max2 = bb.max[2];
  }
  return { min: [min0, min1, min2], max: [max0, max1, max2] };
}

interface MatchedBodyComparison {
  readonly maxAabbDiffMm: number;
  readonly maxVolRelErr: number;
}

/**
 * Computes an optimal 1-to-1 min-cost body assignment (Hungarian / shortest augmenting path)
 * between `bodies1` and `bodies2` using joint AABB + relative-volume cost normalized by
 * `(aabbScaleMm, volRelScale)`, returning both:
 *   - `maxAabbDiffMm`: max of union-scene AABB diff and worst matched-pair AABB L-infinity diff,
 *   - `maxVolRelErr`: max of global total volume relErr and worst matched-pair volume relErr.
 */
function compareMatchedBodySets(
  bodies1: EvaluatedBodies,
  bodies2: EvaluatedBodies,
  aabbScaleMm: number,
  volRelScale: number,
): MatchedBodyComparison {
  let maxAabbDiffMm = boxLInfDiff(unionAabb(bodies1), unionAabb(bodies2));
  const totalVol1 = bodies1.reduce((s, b) => s + (isOpenSurfaceBody(b) ? 0 : Math.max(0, b.volume ?? 0)), 0);
  const totalVol2 = bodies2.reduce((s, b) => s + (isOpenSurfaceBody(b) ? 0 : Math.max(0, b.volume ?? 0)), 0);
  let maxVolRelErr = totalVol1 === 0 && totalVol2 === 0
    ? 0
    : Math.abs(totalVol2 - totalVol1) / Math.max(1e-9, totalVol1);

  const n = bodies1.length;
  if (n === 0 || n !== bodies2.length) {
    return { maxAabbDiffMm, maxVolRelErr };
  }

  const safeAabbScale = Math.max(1e-9, aabbScaleMm);
  const safeVolScale = Math.max(1e-12, volRelScale);
  const aabbMat: number[][] = Array.from({ length: n }, () => new Array<number>(n));
  const volMat: number[][] = Array.from({ length: n }, () => new Array<number>(n));
  const costMat: number[][] = Array.from({ length: n }, () => new Array<number>(n));
  const areas1 = bodies1.map((b) => (isOpenSurfaceBody(b) ? meshSurfaceAreaMm2(b.mesh) : 0));
  const areas2 = bodies2.map((b) => (isOpenSurfaceBody(b) ? meshSurfaceAreaMm2(b.mesh) : 0));

  for (let i = 0; i < n; i++) {
    const s1 = isOpenSurfaceBody(bodies1[i]);
    const v1 = Math.max(1e-9, bodies1[i].volume ?? 0);
    for (let j = 0; j < n; j++) {
      const s2 = isOpenSurfaceBody(bodies2[j]);
      const ad = boxLInfDiff(bodies1[i].mesh.bounds, bodies2[j].mesh.bounds);
      let vd: number;
      if (s1 && s2) {
        const a1 = areas1[i];
        const a2 = areas2[j];
        vd = !Number.isFinite(a1) || !Number.isFinite(a2) || !(a1 > 0)
          ? 1
          : Math.abs(a2 - a1) / a1;
      } else if (s1 !== s2) {
        vd = 1;
      } else {
        const v2 = Math.max(0, bodies2[j].volume ?? 0);
        vd = Math.abs(v2 - v1) / v1;
      }
      aabbMat[i][j] = ad;
      volMat[i][j] = vd;
      const na = ad / safeAabbScale;
      const nv = vd / safeVolScale;
      costMat[i][j] = Math.max(na, nv) + 1e-3 * (na + nv);
    }
  }

  // Exact O(n^3) Hungarian assignment (1-indexed potentials u, v and match array p)
  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1);
  const way = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(Number.POSITIVE_INFINITY);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Number.POSITIVE_INFINITY;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = costMat[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  for (let j = 1; j <= n; j++) {
    const i = p[j] - 1;
    if (i >= 0 && i < n) {
      if (aabbMat[i][j - 1] > maxAabbDiffMm) maxAabbDiffMm = aabbMat[i][j - 1];
      if (volMat[i][j - 1] > maxVolRelErr) maxVolRelErr = volMat[i][j - 1];
    }
  }

  return { maxAabbDiffMm, maxVolRelErr };
}

function boxesOverlap3D(a: BoundsBox, b: BoundsBox, margin = 1e-4): boolean {
  return (
    a.max[0] >= b.min[0] - margin &&
    b.max[0] >= a.min[0] - margin &&
    a.max[1] >= b.min[1] - margin &&
    b.max[1] >= a.min[1] - margin &&
    a.max[2] >= b.min[2] - margin &&
    b.max[2] >= a.min[2] - margin
  );
}

function collectRackBodyKeysInDoc(doc: StudioDoc, bodies: EvaluatedBodies): string[] {
  const params = doc.parameters ?? {};
  const nodes = doc.nodes ?? [];
  const rackRootIndices = new Set<number>();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node?.kind !== 'extrude') continue;
    const sk = nodes[node.sketch];
    if (sk?.kind === 'sketch' && tryDetectRackPolygon(sk, params)) {
      rackRootIndices.add(i);
    }
  }
  if (rackRootIndices.size === 0) return [];

  const tracesToRack = (idx: number, seen = new Set<number>()): boolean => {
    if (idx < 0 || idx >= nodes.length || seen.has(idx)) return false;
    if (rackRootIndices.has(idx)) return true;
    seen.add(idx);
    const n = nodes[idx];
    if (!n) return false;
    if (
      (n.kind === 'translate' ||
        n.kind === 'rotate' ||
        n.kind === 'fillet' ||
        n.kind === 'chamfer' ||
        n.kind === 'hole' ||
        n.kind === 'draft' ||
        n.kind === 'shell' ||
        n.kind === 'difference') &&
      n.parent.side === 'solid'
    ) {
      return tracesToRack(n.parent.node, seen);
    }
    return false;
  };

  const bodyKeySet = new Set(bodies.map((b) => b.key));
  const rackKeys: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const key = bodyKey({ node: i, side: 'solid' }, nodes);
    if (bodyKeySet.has(key) && tracesToRack(i) && !rackKeys.includes(key)) {
      rackKeys.push(key);
    }
  }
  return rackKeys;
}

function computePairBrepIntersectionVolume(
  doc: StudioDoc,
  nodeIndexByKey: ReadonlyMap<string, number>,
  keyA: string,
  keyB: string,
): { ok: true; volume: number } | { ok: false; error: string } {
  const idxA = nodeIndexByKey.get(keyA);
  const idxB = nodeIndexByKey.get(keyB);
  if (idxA === undefined || idxB === undefined) {
    return { ok: false, error: `Could not locate solid node index for gear/rack clash pair (${keyA}, ${keyB})` };
  }
  const intersectNode: ModelNode = {
    id: `n${doc.nodes.length}`,
    kind: 'intersect',
    left: { node: idxA, side: 'solid' },
    right: { node: idxB, side: 'solid' },
  };
  const nextNodes = [...doc.nodes, intersectNode];
  const probeDoc = prefixDoc({ ...emptyDoc(), parameters: doc.parameters, nodes: nextNodes }, nextNodes.length);
  const probeKey = bodyKey({ node: nextNodes.length - 1, side: 'solid' }, probeDoc.nodes);
  const ev = evaluateDoc(probeDoc, 1);
  if (!ev.ok) {
    return { ok: false, error: `B-Rep intersect clash check failed (${keyA} vs ${keyB}): ${formatKernelEvalError(ev.error)}` };
  }
  const hit = ev.bodies.find((b) => b.key === probeKey);
  return { ok: true, volume: hit ? (hit.volume ?? 0) : 0 };
}

function verifyZeroGearAndRackClashes(
  label: string,
  doc: StudioDoc,
  bodies: EvaluatedBodies,
  gears: readonly BarocadGearInstanceSpec[],
  errors: string[],
): { pairsChecked: number; maxClashVolumeMm3: number } {
  if (gears.length === 0) return { pairsChecked: 0, maxClashVolumeMm3: 0 };

  const nodeIndexByKey = new Map<string, number>();
  for (let i = 0; i < doc.nodes.length; i++) {
    nodeIndexByKey.set(bodyKey({ node: i, side: 'solid' }, doc.nodes), i);
  }
  const bodyByKey = new Map(bodies.map((b) => [b.key, b]));
  const rackKeys = collectRackBodyKeysInDoc(doc, bodies);

  const checkedPairs = new Set<string>();
  let pairsChecked = 0;
  let maxClashVolumeMm3 = 0;

  const checkPair = (keyA: string, descA: string, keyB: string, descB: string): void => {
    if (keyA === keyB) return;
    const pairId = keyA < keyB ? `${keyA}|${keyB}` : `${keyB}|${keyA}`;
    if (checkedPairs.has(pairId)) return;
    const bA = bodyByKey.get(keyA);
    const bB = bodyByKey.get(keyB);
    if (!bA || !bB) return;
    if (!boxesOverlap3D(bA.mesh.bounds, bB.mesh.bounds)) return;
    checkedPairs.add(pairId);
    pairsChecked++;
    const ix = computePairBrepIntersectionVolume(doc, nodeIndexByKey, keyA, keyB);
    if (!ix.ok) {
      errors.push(`${label}: ${ix.error}`);
      return;
    }
    if (ix.volume > maxClashVolumeMm3) maxClashVolumeMm3 = ix.volume;
    if (ix.volume > 1e-6) {
      errors.push(
        `${label}: B-Rep boolean gear/rack clash detected between "${descA}" and "${descB}" (${ix.volume.toFixed(6)} mm³ > 0)`,
      );
    }
  };

  for (let i = 0; i < gears.length; i++) {
    for (let j = i + 1; j < gears.length; j++) {
      checkPair(gears[i].bodyKey, gears[i].id, gears[j].bodyKey, gears[j].id);
    }
    for (const rkKey of rackKeys) {
      const rkName = doc.bodies?.[rkKey]?.name ?? rkKey;
      checkPair(gears[i].bodyKey, gears[i].id, rkKey, rkName);
    }
  }

  return { pairsChecked, maxClashVolumeMm3 };
}

/**
 * Studio-free headless Round-Trip Fixed-Point & Differential Equivalence Oracle for BaroCAD scripts.
 *
 * Verifies in one deterministic call:
 *   1. `source -> (doc1, bodies1)`: strict B-Rep metadata, positive finite volumes, 27-neighbor welded
 *      watertight triangle mesh (`0` boundary & `0` non-manifold edges), ISO 10303-21 STEP `CLOSED_SHELL`
 *      `.T./.F.` dual-use edge manifoldness, and `0` gear–gear / gear–rack B-Rep boolean `intersect` clash.
 *   2. `D1 = decompileStudioDocToBarocad(doc1) -> (doc2, bodies2)`: exact body & gear counts,
 *      relative total volume error `<= maxVolumeRelErr` (default `1e-5`), matched AABB bound diff
 *      `<= maxAabbDiffMm` (default `1e-3 mm`), watertight mesh & STEP manifoldness, and `0` gear/rack clash.
 *   3. `D2 = decompileStudioDocToBarocad(doc2)`: 2nd-order decompile fixed-point idempotence
 *      (`D2.trim() === D1.trim()`, or `volRelErr(D2, D1) <= 1e-9` & `astLineCountDiff === 0`).
 */
function exportBarocadStepTextCached(
  doc: StudioDoc,
  cachedBreps: readonly { readonly key: string; readonly brep: Brep }[] | null,
  name: string,
): string {
  const needsStudioExporter =
    Boolean(doc.instances && doc.instances.length > 0) ||
    doc.nodes.some(
      (n) =>
        n.kind === 'scale' ||
        n.kind === 'band-surface' ||
        (n as { role?: string }).role === 'infill',
    );
  if (!needsStudioExporter) {
    const entries = cachedBreps ?? partBrepsBarocadDocCached(doc);
    if (entries.length > 0 && entries.every((e) => e.brep.bodies.length > 0)) {
      return exportStep(
        entries.map((e) => e.brep),
        { name },
      );
    }
  }
  return exportStudioStep(doc, { name }).text;
}

export function verifyBarocadRoundTripFixedPoint(
  source: string,
  options?: BarocadVerifyOptions,
): BarocadRoundTripReport {
  const t0 = nowMs();
  const strictBrep = options?.strictBrep ?? true;
  const checkStepManifold = options?.checkStepManifold ?? true;
  const checkGearClash = options?.checkGearClash ?? true;
  const requireExactTextFixedPoint = options?.requireExactTextFixedPoint ?? false;
  const maxVolumeRelErr = options?.maxVolumeRelErr ?? 1e-5;
  const maxAabbDiffMm = options?.maxAabbDiffMm ?? 1e-3;
  const maxFixedPointVolRelErr = options?.maxFixedPointVolRelErr ?? 1e-9;
  const decompileFn = options?.decompileStageFn ?? ((doc: StudioDoc) => decompileStudioDocToBarocad(doc));
  const errors: string[] = [];

  const failReport = (partial?: Partial<BarocadRoundTripReport>): BarocadRoundTripReport => ({
    ok: false,
    bodyCount: 0,
    roundTripBodyCount: 0,
    totalVolumeMm3: 0,
    roundTripVolumeMm3: 0,
    volRelErr: Number.POSITIVE_INFINITY,
    maxAabbDiffMm: Number.POSITIVE_INFINITY,
    gearCount: 0,
    roundTripGearCount: 0,
    gearClashPairsChecked: 0,
    maxGearClashVolumeMm3: 0,
    meshBoundaryEdges: 0,
    meshNonManifoldEdges: 0,
    stepManifold: null,
    decompiled1: '',
    decompiled2: '',
    exactTextFixedPoint: false,
    fixedPointSatisfied: false,
    fixedPointVolRelErr: Number.POSITIVE_INFINITY,
    astLineCountDiff: 0,
    elapsedMs: Math.round((nowMs() - t0) * 1000) / 1000,
    errors,
    ...partial,
  });

  // Stage 1: Compile & evaluate original source -> (doc1, bodies1)
  const stage1CompileOptions =
    options?.compileOptions ||
    options?.variant !== undefined ||
    options?.files !== undefined ||
    options?.resolveImport !== undefined
      ? {
          ...options?.compileOptions,
          ...(options?.variant !== undefined ? { variant: options.variant } : {}),
          ...(options?.files !== undefined ? { files: options.files } : {}),
          ...(options?.resolveImport !== undefined ? { resolveImport: options.resolveImport } : {}),
        }
      : undefined;
  const compiled1 = compileBarocad(source, undefined, stage1CompileOptions);
  if (!compiled1.ok) {
    errors.push(...compiled1.errors.map((e) => `Stage 1 compile: ${e}`));
    return failReport();
  }
  for (const ke of compiled1.kernelErrors) {
    errors.push(`Stage 1 kernel: ${ke}`);
  }
  for (const chk of compiled1.checks) {
    if (!chk.passed) {
      errors.push(`Stage 1 check failed: ${chk.expr} (${chk.lhs} vs ${chk.rhs})`);
    }
  }

  const eval1 = compiled1.evalResult ?? evaluateDoc(compiled1.doc, 1);
  if (!eval1.ok || eval1.bodies.length === 0) {
    errors.push(`Stage 1 evaluateDoc: ${!eval1.ok ? formatKernelEvalError(eval1.error) : '0 solid bodies'}`);
    return failReport({ gearCount: compiled1.gears.length });
  }
  const bodies1 = eval1.bodies;

  let totalVolume1 = 0;
  let solidBodyCount1 = 0;
  let meshBoundaryEdges = 0;
  let meshNonManifoldEdges = 0;
  for (const body of bodies1) {
    if (!body.mesh || body.mesh.positions.length === 0 || body.mesh.indices.length === 0) {
      errors.push(`Stage 1 body "${body.key}" has an empty triangle mesh`);
      continue;
    }
    const isSheet = isOpenSurfaceBody(body);
    if (isSheet) {
      const area = meshSurfaceAreaMm2(body.mesh);
      if (!Number.isFinite(area) || area <= 0) {
        errors.push(`Stage 1 open surface body "${body.key}" has non-positive area (${area})`);
      }
    } else {
      solidBodyCount1++;
      if (typeof body.volume !== 'number' || !Number.isFinite(body.volume) || body.volume <= 0) {
        errors.push(`Stage 1 body "${body.key}" has non-positive volume (${body.volume})`);
      } else {
        totalVolume1 += body.volume;
      }
    }
    if (strictBrep) {
      if (!compiled1.doc.bodies || !compiled1.doc.bodies[body.key]) {
        errors.push(`Stage 1 strictBrep: missing doc.bodies metadata for "${body.key}"`);
      }
      if (!isSheet) {
        const openBrepMeshEdges = body.mesh.edges.filter((e) => e.boundary).length;
        if (openBrepMeshEdges > 0) {
          errors.push(`Stage 1 strictBrep: body "${body.key}" has ${openBrepMeshEdges} open display boundary edges`);
        }
      }
    }
    const welded = countWeldedMeshManifoldEdges(body.mesh.indices, body.mesh.positions);
    meshNonManifoldEdges += welded.nonManifoldEdges;
    if (isSheet) {
      if (welded.nonManifoldEdges > 0) {
        errors.push(
          `Stage 1 open surface mesh non-manifold failure on "${body.key}": nonManifold=${welded.nonManifoldEdges}`,
        );
      }
    } else {
      meshBoundaryEdges += welded.boundaryEdges;
      if (welded.boundaryEdges > 0 || welded.nonManifoldEdges > 0) {
        errors.push(
          `Stage 1 watertight mesh failure on "${body.key}": boundary=${welded.boundaryEdges}, nonManifold=${welded.nonManifoldEdges}`,
        );
      }
    }
  }

  let cachedBreps1: { key: string; brep: Brep }[] | null = null;
  if (strictBrep) {
    if (errors.some((e) => /FILLET_BUDGET_EXCEEDED|BOOLEAN_BUDGET_EXCEEDED|exceeded its \d+\s*ms budget/i.test(e))) {
      errors.push('Stage 1 strict checkBrep skipped: prior kernel budget exceeded');
    } else {
      try {
        cachedBreps1 = partBrepsBarocadDocCached(compiled1.doc);
        for (const { key, brep } of cachedBreps1) {
          const rep = checkBrep(brep, { strict: true });
          if (!rep.valid) {
            for (const issue of rep.issues) {
              errors.push(`Stage 1 strict checkBrep [${key}]: ${issue}`);
            }
          }
        }
      } catch (err) {
        errors.push(`Stage 1 strict checkBrep failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (errors.some((e) => /FILLET_BUDGET_EXCEEDED|BOOLEAN_BUDGET_EXCEEDED|exceeded its \d+\s*ms budget/i.test(e))) {
    return failReport({
      bodyCount: bodies1.length,
      totalVolumeMm3: totalVolume1,
      gearCount: compiled1.gears.length,
      meshBoundaryEdges,
      meshNonManifoldEdges,
    });
  }

  let stepManifold: BarocadStepManifoldSummary | null = null;
  if (checkStepManifold) {
    try {
      const step1Text = exportBarocadStepTextCached(compiled1.doc, cachedBreps1, 'barocad_verify_1');
      stepManifold = verifyStepClosedShellManifoldText(step1Text);
      if (solidBodyCount1 > 0 && (!stepManifold.valid || stepManifold.closedShellCount < solidBodyCount1)) {
        errors.push(
          `Stage 1 STEP CLOSED_SHELL manifold failure: valid=${stepManifold.valid}, shells=${stepManifold.closedShellCount}/${solidBodyCount1}, open=${stepManifold.openBoundaryEdgeCount}, unbalanced=${stepManifold.unbalancedEdgeCount}, non2Manifold=${stepManifold.nonTwoManifoldEdgeCount}, brokenLoops=${stepManifold.brokenLoopCount}, dangling=${stepManifold.danglingRefCount}`,
        );
      } else if (solidBodyCount1 === 0 && (stepManifold.brokenLoopCount > 0 || stepManifold.danglingRefCount > 0)) {
        errors.push(
          `Stage 1 STEP open-surface failure: brokenLoops=${stepManifold.brokenLoopCount}, dangling=${stepManifold.danglingRefCount}`,
        );
      }
    } catch (err) {
      errors.push(`Stage 1 STEP export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let gearClashPairsChecked = 0;
  let maxGearClashVolumeMm3 = 0;
  if (checkGearClash && compiled1.gears.length > 0) {
    const c1 = verifyZeroGearAndRackClashes('Stage 1', compiled1.doc, bodies1, compiled1.gears, errors);
    gearClashPairsChecked += c1.pairsChecked;
    if (c1.maxClashVolumeMm3 > maxGearClashVolumeMm3) maxGearClashVolumeMm3 = c1.maxClashVolumeMm3;
  }

  // Stage 2: Decompile D1 = decompileStudioDocToBarocad(doc1) -> compile & evaluate (doc2, bodies2)
  const stage2CompileOptions =
    stage1CompileOptions?.maxTotalInstances !== undefined
      ? { maxTotalInstances: stage1CompileOptions.maxTotalInstances }
      : undefined;
  const decompiled1 = decompileFn(compiled1.doc, 1);
  const compiled2 = compileBarocad(decompiled1, undefined, stage2CompileOptions);
  if (!compiled2.ok) {
    errors.push(...compiled2.errors.map((e) => `Stage 2 recompile(D1): ${e}`));
    return failReport({
      bodyCount: bodies1.length,
      totalVolumeMm3: totalVolume1,
      gearCount: compiled1.gears.length,
      gearClashPairsChecked,
      maxGearClashVolumeMm3,
      meshBoundaryEdges,
      meshNonManifoldEdges,
      stepManifold,
      decompiled1,
    });
  }
  for (const ke of compiled2.kernelErrors) {
    errors.push(`Stage 2 kernel(D1): ${ke}`);
  }

  const eval2 = compiled2.evalResult ?? evaluateDoc(compiled2.doc, 1);
  if (!eval2.ok || eval2.bodies.length === 0) {
    errors.push(`Stage 2 evaluateDoc(D1): ${!eval2.ok ? formatKernelEvalError(eval2.error) : '0 solid bodies'}`);
    return failReport({
      bodyCount: bodies1.length,
      totalVolumeMm3: totalVolume1,
      gearCount: compiled1.gears.length,
      roundTripGearCount: compiled2.gears.length,
      gearClashPairsChecked,
      maxGearClashVolumeMm3,
      meshBoundaryEdges,
      meshNonManifoldEdges,
      stepManifold,
      decompiled1,
    });
  }
  const bodies2 = eval2.bodies;

  if (bodies2.length !== bodies1.length) {
    errors.push(`Stage 2 body count mismatch: bodies2.length (${bodies2.length}) !== bodies1.length (${bodies1.length})`);
  }
  if (compiled2.gears.length !== compiled1.gears.length) {
    errors.push(
      `Stage 2 gear count mismatch: compiled2.gears.length (${compiled2.gears.length}) !== compiled1.gears.length (${compiled1.gears.length})`,
    );
  }

  let totalVolume2 = 0;
  let solidBodyCount2 = 0;
  for (const body of bodies2) {
    if (!body.mesh || body.mesh.positions.length === 0 || body.mesh.indices.length === 0) {
      errors.push(`Stage 2 body "${body.key}" has an empty triangle mesh`);
      continue;
    }
    const isSheet2 = isOpenSurfaceBody(body);
    if (isSheet2) {
      const area2 = meshSurfaceAreaMm2(body.mesh);
      if (!Number.isFinite(area2) || area2 <= 0) {
        errors.push(`Stage 2 open surface body "${body.key}" has non-positive area (${area2})`);
      }
    } else {
      solidBodyCount2++;
      if (typeof body.volume === 'number' && Number.isFinite(body.volume) && body.volume > 0) {
        totalVolume2 += body.volume;
      } else {
        errors.push(`Stage 2 body "${body.key}" has non-positive volume (${body.volume})`);
      }
    }
    if (strictBrep && (!compiled2.doc.bodies || !compiled2.doc.bodies[body.key])) {
      errors.push(`Stage 2 strictBrep: missing doc2.bodies metadata for "${body.key}"`);
    }
    const welded2 = countWeldedMeshManifoldEdges(body.mesh.indices, body.mesh.positions);
    meshNonManifoldEdges += welded2.nonManifoldEdges;
    if (isSheet2) {
      if (welded2.nonManifoldEdges > 0) {
        errors.push(
          `Stage 2 open surface mesh non-manifold failure on "${body.key}": nonManifold=${welded2.nonManifoldEdges}`,
        );
      }
    } else {
      meshBoundaryEdges += welded2.boundaryEdges;
      if (welded2.boundaryEdges > 0 || welded2.nonManifoldEdges > 0) {
        errors.push(
          `Stage 2 watertight mesh failure on "${body.key}": boundary=${welded2.boundaryEdges}, nonManifold=${welded2.nonManifoldEdges}`,
        );
      }
    }
  }

  let cachedBreps2: { key: string; brep: Brep }[] | null = null;
  if (strictBrep) {
    try {
      cachedBreps2 = partBrepsBarocadDocCached(compiled2.doc);
      for (const { key, brep } of cachedBreps2) {
        const rep = checkBrep(brep, { strict: true });
        if (!rep.valid) {
          for (const issue of rep.issues) {
            errors.push(`Stage 2 strict checkBrep [${key}]: ${issue}`);
          }
        }
      }
    } catch (err) {
      errors.push(`Stage 2 strict checkBrep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (checkStepManifold) {
    try {
      const step2 = verifyStepClosedShellManifoldText(
        exportBarocadStepTextCached(compiled2.doc, cachedBreps2, 'barocad_verify_2'),
      );
      if (solidBodyCount2 > 0 && (!step2.valid || step2.closedShellCount < solidBodyCount2)) {
        errors.push(
          `Stage 2 STEP CLOSED_SHELL manifold failure: valid=${step2.valid}, shells=${step2.closedShellCount}/${solidBodyCount2}`,
        );
      } else if (solidBodyCount2 === 0 && (step2.brokenLoopCount > 0 || step2.danglingRefCount > 0)) {
        errors.push(
          `Stage 2 STEP open-surface failure: brokenLoops=${step2.brokenLoopCount}, dangling=${step2.danglingRefCount}`,
        );
      }
    } catch (err) {
      errors.push(`Stage 2 STEP export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const stage2Cmp = compareMatchedBodySets(bodies1, bodies2, maxAabbDiffMm, maxVolumeRelErr);
  const volRelErr = stage2Cmp.maxVolRelErr;
  if (!Number.isFinite(volRelErr) || volRelErr > maxVolumeRelErr) {
    errors.push(
      `Stage 2 volume relative diff ${volRelErr.toExponential(3)} exceeds maxVolumeRelErr ${maxVolumeRelErr.toExponential(1)}`,
    );
  }

  const actualMaxAabbDiffMm = stage2Cmp.maxAabbDiffMm;
  if (!Number.isFinite(actualMaxAabbDiffMm) || actualMaxAabbDiffMm > maxAabbDiffMm) {
    errors.push(
      `Stage 2 max AABB bound diff ${actualMaxAabbDiffMm.toExponential(3)} mm exceeds maxAabbDiffMm ${maxAabbDiffMm.toExponential(1)} mm`,
    );
  }

  if (checkGearClash && compiled2.gears.length > 0) {
    const c2 = verifyZeroGearAndRackClashes('Stage 2 (round-trip)', compiled2.doc, bodies2, compiled2.gears, errors);
    gearClashPairsChecked += c2.pairsChecked;
    if (c2.maxClashVolumeMm3 > maxGearClashVolumeMm3) maxGearClashVolumeMm3 = c2.maxClashVolumeMm3;
  }

  // Stage 3: 2nd-Order Decompile Fixed-Point Idempotence D2 = decompileStudioDocToBarocad(doc2)
  const decompiled2 = decompileFn(compiled2.doc, 2);
  const exactTextFixedPoint = decompiled2.trim() === decompiled1.trim();
  const astLineCountDiff = Math.abs(countActiveDslLines(decompiled2) - countActiveDslLines(decompiled1));
  let fixedPointVolRelErr = 0;
  let stage3AabbDiffMm = 0;

  if (!exactTextFixedPoint) {
    const compiled3 = compileBarocad(decompiled2, undefined, stage2CompileOptions);
    if (!compiled3.ok) {
      errors.push(...compiled3.errors.map((e) => `Stage 3 recompile(D2): ${e}`));
      fixedPointVolRelErr = Number.POSITIVE_INFINITY;
      stage3AabbDiffMm = Number.POSITIVE_INFINITY;
    } else {
      const eval3 = compiled3.evalResult ?? evaluateDoc(compiled3.doc, 1);
      if (!eval3.ok || eval3.bodies.length !== bodies2.length) {
        errors.push(
          `Stage 3 evaluateDoc(D2): ${!eval3.ok ? formatKernelEvalError(eval3.error) : `body count ${eval3.bodies.length} !== ${bodies2.length}`}`,
        );
        fixedPointVolRelErr = Number.POSITIVE_INFINITY;
        stage3AabbDiffMm = Number.POSITIVE_INFINITY;
      } else {
        const stage3Cmp = compareMatchedBodySets(bodies2, eval3.bodies, maxAabbDiffMm, maxFixedPointVolRelErr);
        fixedPointVolRelErr = stage3Cmp.maxVolRelErr;
        stage3AabbDiffMm = stage3Cmp.maxAabbDiffMm;
      }
    }
  }

  const fixedPointSatisfied =
    exactTextFixedPoint ||
    (fixedPointVolRelErr <= maxFixedPointVolRelErr &&
      stage3AabbDiffMm <= maxAabbDiffMm &&
      astLineCountDiff === 0);
  if (requireExactTextFixedPoint && !exactTextFixedPoint) {
    errors.push('Stage 3 fixed-point failure: D2.trim() !== D1.trim() under requireExactTextFixedPoint=true');
  } else if (!fixedPointSatisfied) {
    errors.push(
      `Stage 3 2nd-order fixed-point idempotence failure: exactTextFixedPoint=${exactTextFixedPoint}, fixedPointVolRelErr=${fixedPointVolRelErr.toExponential(3)}, stage3AabbDiffMm=${stage3AabbDiffMm.toExponential(3)}, astLineCountDiff=${astLineCountDiff}`,
    );
  }

  return {
    ok: errors.length === 0,
    bodyCount: bodies1.length,
    roundTripBodyCount: bodies2.length,
    totalVolumeMm3: totalVolume1,
    roundTripVolumeMm3: totalVolume2,
    volRelErr,
    maxAabbDiffMm: actualMaxAabbDiffMm,
    gearCount: compiled1.gears.length,
    roundTripGearCount: compiled2.gears.length,
    gearClashPairsChecked,
    maxGearClashVolumeMm3,
    meshBoundaryEdges,
    meshNonManifoldEdges,
    stepManifold,
    decompiled1,
    decompiled2,
    exactTextFixedPoint,
    fixedPointSatisfied,
    fixedPointVolRelErr,
    astLineCountDiff,
    elapsedMs: Math.round((nowMs() - t0) * 1000) / 1000,
    errors,
  };
}
