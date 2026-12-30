import { classifyBarocadError } from './compiler/diagnostics.js';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { checkBrep, evaluateDoc } from '@barocss/cad-model/engine';
import { compileBarocad, formatKernelEvalError } from './compiler.js';
import { partBrepsBarocadDocCached } from './compiler/sliceEvalCache.js';
import { decompileStudioDocToBarocad } from './decompiler.js';
import { countWeldedMeshManifoldEdges } from './stepAndMeshManifold.js';
import type { BarocadVerificationOptions, BarocadVerificationReport } from './types.js';

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

type EvaluatedBodies = Extract<ReturnType<typeof evaluateDoc>, { ok: true }>['bodies'];
type BoundsBox = {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
};

function boxLInfDiff(a: BoundsBox, b: BoundsBox): number {
  return Math.max(
    Math.abs(a.min[0] - b.min[0]),
    Math.abs(a.min[1] - b.min[1]),
    Math.abs(a.min[2] - b.min[2]),
    Math.abs(a.max[0] - b.max[0]),
    Math.abs(a.max[1] - b.max[1]),
    Math.abs(a.max[2] - b.max[2]),
  );
}

function sceneDiagonalMm(bodies: EvaluatedBodies): number {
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
  if (!Number.isFinite(min0)) return 1;
  return Math.max(1, Math.hypot(max0 - min0, max1 - min1, max2 - min2));
}

function countTopologicalVerticesFromEdges(
  edges: EvaluatedBodies[number]['mesh']['edges'],
): number {
  if (!edges || edges.length === 0) return 0;
  const tol = 1e-4;
  const tol2 = tol * tol;
  const buckets = new Map<string, number[]>();
  const pts: [number, number, number][] = [];
  const addEndpoint = (p: readonly [number, number, number]): void => {
    const bx = Math.floor(p[0] / tol);
    const by = Math.floor(p[1] / tol);
    const bz = Math.floor(p[2] / tol);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = buckets.get(`${bx + dx},${by + dy},${bz + dz}`);
          if (!list) continue;
          for (const cid of list) {
            const q = pts[cid];
            if ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2 <= tol2) {
              return;
            }
          }
        }
      }
    }
    const id = pts.length;
    pts.push([p[0], p[1], p[2]]);
    const key = `${bx},${by},${bz}`;
    const list = buckets.get(key);
    if (list) list.push(id);
    else buckets.set(key, [id]);
  };
  for (const e of edges) {
    addEndpoint(e.a);
    addEndpoint(e.b);
  }
  return pts.length;
}

function isOpenSurfaceBody(body: EvaluatedBodies[number]): boolean {
  return body.topology?.kind === 'sheet';
}

function finiteBounds(bounds: BoundsBox | undefined): boolean {
  if (!bounds) return false;
  return (
    Number.isFinite(bounds.min[0]) && Number.isFinite(bounds.min[1]) && Number.isFinite(bounds.min[2])
    && Number.isFinite(bounds.max[0]) && Number.isFinite(bounds.max[1]) && Number.isFinite(bounds.max[2])
  );
}

function meshSurfaceAreaMm2(mesh: EvaluatedBodies[number]['mesh']): number {
  const pos = mesh.positions;
  const idx = mesh.indices;
  let area2 = 0;
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const ux = pos[b] - ax, uy = pos[b + 1] - ay, uz = pos[b + 2] - az;
    const vx = pos[c] - ax, vy = pos[c + 1] - ay, vz = pos[c + 2] - az;
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)
      || !Number.isFinite(ux) || !Number.isFinite(uy) || !Number.isFinite(uz)
      || !Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) {
      return Number.NaN;
    }
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    area2 += Math.hypot(cx, cy, cz);
  }
  return 0.5 * area2;
}

export function runStrictKernelBrepCheck(
  label: string,
  doc: StudioDoc,
  bodies: EvaluatedBodies,
  errors: string[],
): void {
  for (const body of bodies) {
    if (!doc.bodies || !doc.bodies[body.key]) {
      errors.push(`${label} strictBrep: missing doc.bodies metadata for "${body.key}"`);
    }
    const isSheet = isOpenSurfaceBody(body);
    if (!isSheet) {
      const openDisplayEdges = body.mesh.edges.filter((e) => e.boundary).length;
      if (openDisplayEdges > 0) {
        errors.push(`${label} strictBrep: body "${body.key}" has ${openDisplayEdges} open display boundary edges`);
      }
    }
    const welded = countWeldedMeshManifoldEdges(body.mesh.indices, body.mesh.positions);
    if ((!isSheet && welded.boundaryEdges > 0) || welded.nonManifoldEdges > 0) {
      errors.push(
        `${label} strictBrep: non-watertight triangle mesh on "${body.key}" (boundary=${welded.boundaryEdges}, nonManifold=${welded.nonManifoldEdges})`,
      );
    }
  }
  try {
    const brepEntries = partBrepsBarocadDocCached(doc);
    if (brepEntries.length === 0) {
      errors.push(`${label} strictBrep: partBreps returned 0 kernel B-Rep outputs`);
      return;
    }
    for (const { key, brep } of brepEntries) {
      const report = checkBrep(brep, { strict: true });
      if (!report.valid) {
        for (const issue of report.issues) {
          errors.push(`${label} strict checkBrep [${key}]: ${issue}`);
        }
      }
    }
  } catch (err) {
    errors.push(`${label} strict checkBrep failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function matchAndVerifyRoundTripBodies(
  bodies1: EvaluatedBodies,
  bodies2: EvaluatedBodies,
  totalVol1: number,
  errors: string[],
): number {
  const rtTotalVol = bodies2.reduce((sum, b) => sum + (isOpenSurfaceBody(b) ? 0 : Math.max(0, b.volume ?? 0)), 0);
  let maxVolRelErr = totalVol1 === 0 && rtTotalVol === 0
    ? 0
    : Math.abs(rtTotalVol - totalVol1) / Math.max(1e-9, totalVol1);

  if (bodies1.length !== bodies2.length) {
    errors.push(`Round-trip body count mismatch: ${bodies2.length} !== ${bodies1.length}`);
    return maxVolRelErr;
  }
  const n = bodies1.length;
  if (n === 0) return maxVolRelErr;

  const diag = sceneDiagonalMm(bodies1);
  const aabbTol = Math.max(0.25, 1e-2 * diag);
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
      const na = ad / aabbTol;
      const nv = vd / 1e-2;
      costMat[i][j] = Math.max(na, nv) + 1e-3 * (na + nv);
    }
  }

  // Exact O(n^3) Hungarian assignment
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
    if (i < 0 || i >= n) continue;
    const b1 = bodies1[i];
    const b2 = bodies2[j - 1];
    if (volMat[i][j - 1] > maxVolRelErr) maxVolRelErr = volMat[i][j - 1];
    if (aabbMat[i][j - 1] > aabbTol) {
      errors.push(
        `Round-trip BBox mismatch on "${b1.key}": diff=${aabbMat[i][j - 1].toFixed(4)} mm > ${aabbTol.toFixed(4)} mm`,
      );
    }
    const f1 = b1.mesh.faces.length;
    const f2 = b2.mesh.faces.length;
    if (f1 !== f2) {
      errors.push(`Round-trip topology face count mismatch on "${b1.key}": ${f2} !== ${f1}`);
    }
    const e1 = b1.mesh.edges.length;
    const e2 = b2.mesh.edges.length;
    if (e1 !== e2) {
      errors.push(`Round-trip topology edge count mismatch on "${b1.key}": ${e2} !== ${e1}`);
    }
    const vtx1 = countTopologicalVerticesFromEdges(b1.mesh.edges);
    const vtx2 = countTopologicalVerticesFromEdges(b2.mesh.edges);
    if (vtx1 !== vtx2) {
      errors.push(`Round-trip topology vertex count mismatch on "${b1.key}": ${vtx2} !== ${vtx1}`);
    }
  }

  if (!Number.isFinite(maxVolRelErr) || maxVolRelErr >= 1e-2) {
    errors.push(`Round-trip volume parity mismatch: relErr=${maxVolRelErr.toExponential(2)}`);
  }
  return maxVolRelErr;
}

/**
 * Headless verifier & benchmark helper for BaroCAD scripts (designed for fast CI & LLM evaluation).
 * Compiles `source`, reuses `compiled.evalResult` (or evaluates B-Rep solids via `evaluateDoc`),
 * runs true kernel `checkBrep(brep, { strict: true })` when `strictBrep: true`, and optionally
 * performs a full `decompile -> compile -> evaluateDoc` volume, BBox, topology, & metadata parity check.
 */
function hasKernelBudgetError(errors: readonly string[]): boolean {
  for (let i = 0; i < errors.length; i++) {
    if (/FILLET_BUDGET_EXCEEDED|BOOLEAN_BUDGET_EXCEEDED|exceeded its \d+\s*ms budget/i.test(errors[i])) {
      return true;
    }
  }
  return false;
}

export function verifyBarocadScript(
  source: string,
  opts?: BarocadVerificationOptions,
): BarocadVerificationReport {
  const errors: string[] = [];
  const t0 = nowMs();
  const compiled = opts?.compiled ?? compileBarocad(source);
  const compileMs = opts?.compiled ? 0 : Math.round((nowMs() - t0) * 1000) / 1000;

  if (!compiled.ok) {
    const diagSeen = new Set<string>();
    const diagnostics = [];
    if (compiled.diagnostic) {
      diagSeen.add(compiled.diagnostic.message);
      diagnostics.push(compiled.diagnostic);
    }
    for (const err of compiled.errors) {
      if (diagSeen.has(err)) continue;
      diagSeen.add(err);
      diagnostics.push(classifyBarocadError(err, { source }));
    }
    return {
      ok: false,
      compileMs,
      evalMs: 0,
      bodyCount: 0,
      totalVolumeMm3: 0,
      partsCount: 0,
      paramsCount: 0,
      checksPassed: 0,
      checksTotal: 0,
      hasRenderSpec: false,
      roundTripVolRelErr: null,
      errors: [...compiled.errors],
      diagnostics,
    };
  }

  const t1 = nowMs();
  const evalRes = compiled.evalResult ?? evaluateDoc(compiled.doc, 1);
  const evalMs = Math.round((nowMs() - t1) * 1000) / 1000;

  const checksTotal = compiled.checks.length;
  const checksPassed = compiled.checks.filter((c) => c.passed).length;
  for (const chk of compiled.checks) {
    if (!chk.passed) {
      errors.push(`Check failed: ${chk.expr} (${chk.lhs} vs ${chk.rhs})`);
    }
  }

  if (compiled.kernelErrors.length > 0) {
    for (const ke of compiled.kernelErrors) errors.push(ke);
  }

  if (compiled.render) {
    const r = compiled.render;
    if (r.fov !== undefined && (!Number.isFinite(r.fov) || r.fov < 10 || r.fov > 120)) {
      errors.push(`Invalid render fov: ${r.fov}`);
    }
    if (r.exposure !== undefined && (!Number.isFinite(r.exposure) || r.exposure < 0.3 || r.exposure > 2.5)) {
      errors.push(`Invalid render exposure: ${r.exposure}`);
    }
    if (r.rim !== undefined && (!Number.isFinite(r.rim) || r.rim < 0 || r.rim > 3)) {
      errors.push(`Invalid render rim: ${r.rim}`);
    }
    if (r.roughness !== undefined && (!Number.isFinite(r.roughness) || r.roughness < 0.02 || r.roughness > 1)) {
      errors.push(`Invalid render roughness: ${r.roughness}`);
    }
    if (r.section && !Number.isFinite(r.section.offset)) {
      errors.push(`Invalid render section offset: ${r.section.offset}`);
    }
    if (r.turntable?.seconds !== undefined && (!Number.isFinite(r.turntable.seconds) || r.turntable.seconds < 1 || r.turntable.seconds > 60)) {
      errors.push(`Invalid render turntable seconds: ${r.turntable.seconds}`);
    }
  }

  if (!evalRes.ok || evalRes.bodies.length === 0) {
    errors.push(!evalRes.ok ? formatKernelEvalError(evalRes.error) : 'Evaluated to 0 solid bodies');
    return {
      ok: false,
      compileMs,
      evalMs,
      bodyCount: 0,
      totalVolumeMm3: 0,
      partsCount: compiled.parts.length,
      paramsCount: compiled.params.length,
      checksPassed,
      checksTotal,
      hasRenderSpec: Boolean(compiled.render),
      roundTripVolRelErr: null,
      errors,
      diagnostics: errors.map((e) => classifyBarocadError(e, { source })),
    };
  }

  let totalVolumeMm3 = 0;
  for (const body of evalRes.bodies) {
    if (!body.mesh || body.mesh.positions.length === 0 || body.mesh.indices.length < 3) {
      errors.push(`Body "${body.key}" has an empty mesh`);
      continue;
    }
    if (isOpenSurfaceBody(body)) {
      const area = meshSurfaceAreaMm2(body.mesh);
      if (!finiteBounds(body.mesh.bounds) || !Number.isFinite(area) || area <= 0) {
        errors.push(`Body "${body.key}" has invalid open surface geometry (area=${area})`);
      }
      continue;
    }
    if (typeof body.volume !== 'number' || !Number.isFinite(body.volume) || body.volume <= 0) {
      errors.push(`Body "${body.key}" has invalid volume (${body.volume})`);
    } else {
      totalVolumeMm3 += body.volume;
    }
  }

  if (opts?.strictBrep) {
    if (hasKernelBudgetError(errors)) {
      errors.push('Stage 1 strict checkBrep skipped: prior kernel budget exceeded');
    } else {
      runStrictKernelBrepCheck('Stage 1', compiled.doc, evalRes.bodies, errors);
    }
  }

  let roundTripVolRelErr: number | null = null;
  if (opts?.checkRoundTrip && !hasKernelBudgetError(errors)) {
    const decompiled = decompileStudioDocToBarocad(compiled.doc);
    const recompiled = compileBarocad(decompiled);
    if (!recompiled.ok) {
      errors.push(`Round-trip recompile failed: ${recompiled.errors.join('; ')}`);
    } else {
      const rtEval = recompiled.evalResult ?? evaluateDoc(recompiled.doc, 1);
      if (!rtEval.ok || rtEval.bodies.length === 0) {
        errors.push(`Round-trip evaluation failed: ${!rtEval.ok ? formatKernelEvalError(rtEval.error) : '0 bodies'}`);
      } else {
        roundTripVolRelErr = matchAndVerifyRoundTripBodies(
          evalRes.bodies,
          rtEval.bodies,
          totalVolumeMm3,
          errors,
        );
        if (recompiled.checks.length !== compiled.checks.length) {
          errors.push(`Round-trip checks metadata mismatch: ${recompiled.checks.length} !== ${compiled.checks.length}`);
        }
        if (recompiled.mates.length !== compiled.mates.length) {
          errors.push(`Round-trip mates metadata mismatch: ${recompiled.mates.length} !== ${compiled.mates.length}`);
        }
        if (recompiled.studies.length !== compiled.studies.length) {
          errors.push(`Round-trip studies metadata mismatch: ${recompiled.studies.length} !== ${compiled.studies.length}`);
        }
        if (Boolean(recompiled.render) !== Boolean(compiled.render)) {
          errors.push(`Round-trip render spec presence mismatch: ${Boolean(recompiled.render)} !== ${Boolean(compiled.render)}`);
        }
        const origAppCount = Object.keys(compiled.render?.bodyAppearances ?? {}).length;
        const rtAppCount = Object.keys(recompiled.render?.bodyAppearances ?? {}).length;
        if (rtAppCount !== origAppCount) {
          errors.push(`Round-trip material appearances count mismatch: ${rtAppCount} !== ${origAppCount}`);
        }
        if (opts?.strictBrep) {
          runStrictKernelBrepCheck('Round-trip', recompiled.doc, rtEval.bodies, errors);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    compileMs,
    evalMs,
    bodyCount: evalRes.bodies.length,
    totalVolumeMm3,
    partsCount: compiled.parts.length,
    paramsCount: compiled.params.length,
    checksPassed,
    checksTotal,
    hasRenderSpec: Boolean(compiled.render),
    roundTripVolRelErr,
    errors,
    ...(errors.length > 0 ? { diagnostics: errors.map((e) => classifyBarocadError(e, { source })) } : {}),
  };
}
