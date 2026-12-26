import { evaluateDoc } from '@barocss/cad-model/engine';
import { compileBarocad, formatKernelEvalError } from './compiler.js';
import { decompileStudioDocToBarocad } from './decompiler.js';
import type { BarocadVerificationOptions, BarocadVerificationReport } from './types.js';

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

/**
 * Headless verifier & benchmark helper for BaroCAD scripts (designed for fast CI & LLM evaluation).
 * Compiles `source`, evaluates B-Rep solids via `evaluateDoc`, checks all `check` invariants and
 * `render:` spec bounds, and optionally performs a full `decompile -> compile -> evaluateDoc`
 * volume parity round-trip check.
 */
export function verifyBarocadScript(
  source: string,
  opts?: BarocadVerificationOptions,
): BarocadVerificationReport {
  const errors: string[] = [];
  const t0 = nowMs();
  const compiled = compileBarocad(source);
  const compileMs = Math.round((nowMs() - t0) * 1000) / 1000;

  if (!compiled.ok) {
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
    };
  }

  const t1 = nowMs();
  const evalRes = evaluateDoc(compiled.doc, 1);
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
    };
  }

  let totalVolumeMm3 = 0;
  for (const body of evalRes.bodies) {
    if (!body.mesh || body.mesh.positions.length === 0) {
      errors.push(`Body "${body.key}" has an empty mesh`);
    }
    if (typeof body.volume !== 'number' || !Number.isFinite(body.volume) || body.volume <= 0) {
      errors.push(`Body "${body.key}" has invalid volume (${body.volume})`);
    } else {
      totalVolumeMm3 += body.volume;
    }
    if (opts?.strictBrep && (!compiled.doc.bodies || !compiled.doc.bodies[body.key])) {
      errors.push(`Strict B-Rep parity failure: missing doc.bodies metadata for "${body.key}"`);
    }
  }

  let roundTripVolRelErr: number | null = null;
  if (opts?.checkRoundTrip) {
    const decompiled = decompileStudioDocToBarocad(compiled.doc);
    const recompiled = compileBarocad(decompiled);
    if (!recompiled.ok) {
      errors.push(`Round-trip recompile failed: ${recompiled.errors.join('; ')}`);
    } else {
      const rtEval = evaluateDoc(recompiled.doc, 1);
      if (!rtEval.ok || rtEval.bodies.length === 0) {
        errors.push(`Round-trip evaluation failed: ${!rtEval.ok ? formatKernelEvalError(rtEval.error) : '0 bodies'}`);
      } else {
        const rtVol = rtEval.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
        roundTripVolRelErr = Math.abs(rtVol - totalVolumeMm3) / Math.max(1e-9, totalVolumeMm3);
        if (!Number.isFinite(roundTripVolRelErr) || roundTripVolRelErr >= 1e-2) {
          errors.push(`Round-trip volume parity mismatch: relErr=${roundTripVolRelErr.toExponential(2)}`);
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
  };
}
