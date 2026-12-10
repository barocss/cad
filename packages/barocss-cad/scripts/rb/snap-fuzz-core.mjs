// Grid & Face-Snap Kernel Robustness Fuzzer + Boolean Volume Identity Oracle + Automatic Shrinker (#2173 Part 3).
//
// Inspired by cadrs `fuzz_cad` (--minimise) & SolidCraft robustness harnesses:
// 1. Deliberately generates adversarial coplanar, coaxial, tangent, flush-corner, through-slot, and
//    integer-grid aligned solid pairs & multi-step CSG chains.
// 2. Verifies exact Boolean algebraic volume identities WITHOUT slow ray casting:
//    - Inclusion-Exclusion:  V(A ∪ B) + V(A ∩ B) = V(A) + V(B)
//    - Left Partition:       V(A \ B) + V(A ∩ B) = V(A)
//    - Right Partition:      V(B \ A) + V(A ∩ B) = V(B)
//    - Symmetric Difference: V(A \ B) + V(B \ A) + 2·V(A ∩ B) = V(A) + V(B)
//    - Commutativity:        V(A ∪ B) = V(B ∪ A)
//    plus watertight manifold `checkBrep` on every non-empty output.
// 3. Automatically shrinks any failing sequence or pair to a minimal replayable counterexample (`--minimise`).

export const FACE_SNAP_MODES = [
  'coplanar-top',
  'coplanar-side',
  'coplanar-flush-corner',
  'coaxial-cylinders',
  'tangent-cyl-box',
  'stepped-overlap',
  'through-slot',
  'partial-pocket',
  'crossed-cylinders',
  'fillet-box-cut',
  'grid-int',
];

const METHOD_TOL = {
  'closed-form': 1e-7,
  'planar-exact': 1e-7,
  quadrature: 5e-5,
  tessellated: 3e-3,
};

/** Deterministic mulberry32 PRNG. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
const intIn = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

/** Bounding box of a primitive descriptor. */
export function primBounds(p) {
  if (p.kind === 'box') {
    return {
      minX: p.x,
      maxX: p.x + p.w,
      minY: p.y,
      maxY: p.y + p.d,
      minZ: p.z0,
      maxZ: p.z0 + p.h,
    };
  }
  return {
    minX: p.x - p.r,
    maxX: p.x + p.r,
    minY: p.y - p.r,
    maxY: p.y + p.r,
    minZ: p.z0,
    maxZ: p.z0 + p.h,
  };
}

/** Converts a primitive descriptor into CadPartDocument features ending with feature `id`. */
export function primFeatures(p, id) {
  let out;
  const baseId = p.rot ? `${id}_b` : id;
  if (p.kind === 'box' || p.kind === 'rbox') {
    const extId = p.kind === 'rbox' ? `${baseId}_e` : baseId;
    out = [
      { id: `${id}_s`, kind: 'sketch', profile: 'rectangle', min: [p.x, p.y], max: [p.x + p.w, p.y + p.d] },
      { id: extId, kind: 'extrude', sketch: `${id}_s`, height: p.h, from: p.z0 },
    ];
    if (p.kind === 'rbox') {
      out.push({
        id: baseId,
        kind: 'fillet',
        target: extId,
        edges: [`${extId}.side0|${extId}.side1`, `${extId}.side1|${extId}.side2`, `${extId}.side2|${extId}.side3`, `${extId}.side0|${extId}.side3`],
        radius: p.r,
      });
    }
  } else {
    out = [
      { id: `${id}_s`, kind: 'sketch', profile: 'circle', center: [p.x, p.y], radius: p.r },
      { id: baseId, kind: 'extrude', sketch: `${id}_s`, height: p.h, from: p.z0 },
    ];
  }
  if (p.rot) {
    out.push({
      id,
      kind: 'rotate',
      target: baseId,
      axis: p.rot.axis,
      angle: p.rot.angle,
      pivot: p.rot.pivot ?? [0, 0, 0],
    });
  }
  return out;
}

function docOf(features) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

/**
 * Generates an adversarial pair of solids `{ mode, a, b }` whose faces, edges, or axes deliberately
 * coincide (coplanar, coaxial, flush-corner, tangent, through-slot, or integer grid).
 */
export function generateSnappedPair(rnd, forcedMode) {
  const mode = forcedMode ?? pick(rnd, FACE_SNAP_MODES);
  const wA = intIn(rnd, 6, 16), dA = intIn(rnd, 6, 16), hA = intIn(rnd, 4, 12);
  const xA = intIn(rnd, -4, 4), yA = intIn(rnd, -4, 4), zA = intIn(rnd, -2, 2);

  if (mode === 'coplanar-top') {
    const a = { kind: 'box', x: xA, y: yA, w: wA, d: dA, z0: zA, h: hA };
    const wB = intIn(rnd, 3, wA + 4), dB = intIn(rnd, 3, dA + 4), hB = intIn(rnd, 2, hA);
    const b = {
      kind: 'box',
      x: xA + intIn(rnd, -2, Math.max(0, wA - 2)),
      y: yA + intIn(rnd, -2, Math.max(0, dA - 2)),
      w: wB,
      d: dB,
      z0: zA + hA - hB, // Exact coplanar top face: z0 + hB === zA + hA
      h: hB,
    };
    return { mode, a, b };
  }

  if (mode === 'coplanar-side') {
    const a = { kind: 'box', x: xA, y: yA, w: wA, d: dA, z0: zA, h: hA };
    const wB = intIn(rnd, 3, wA), dB = intIn(rnd, 3, dA + 4), hB = intIn(rnd, 3, hA + 4);
    const b = {
      kind: 'box',
      x: xA, // Exact coplanar X=minX face
      y: yA + intIn(rnd, -2, Math.max(1, dA - 2)),
      w: wB,
      d: dB,
      z0: zA + intIn(rnd, -1, Math.max(0, hA - 2)),
      h: hB,
    };
    return { mode, a, b };
  }

  if (mode === 'coplanar-flush-corner') {
    const a = { kind: 'box', x: xA, y: yA, w: wA, d: dA, z0: zA, h: hA };
    const b = {
      kind: 'box',
      x: xA, // Exact flush minX, minY, minZ corner!
      y: yA,
      w: intIn(rnd, 2, wA + 4),
      d: intIn(rnd, 2, dA + 4),
      z0: zA,
      h: intIn(rnd, 2, hA + 4),
    };
    return { mode, a, b };
  }

  if (mode === 'coaxial-cylinders') {
    const rA = intIn(rnd, 3, 8);
    const rB = pick(rnd, [rA, Math.max(1, rA - intIn(rnd, 1, 3)), rA + intIn(rnd, 1, 3)]);
    const a = { kind: 'cyl', x: xA, y: yA, r: rA, z0: zA, h: hA };
    const flushTop = rnd() < 0.5;
    const hB = intIn(rnd, 2, hA + 4);
    const b = {
      kind: 'cyl',
      x: xA, // Exact coaxial center!
      y: yA,
      r: rB,
      z0: flushTop ? zA + hA - hB : zA,
      h: hB,
    };
    return { mode, a, b };
  }

  if (mode === 'tangent-cyl-box') {
    const a = { kind: 'box', x: xA, y: yA, w: wA, d: dA, z0: zA, h: hA };
    const rB = intIn(rnd, 2, Math.max(2, Math.floor(Math.min(wA, dA) / 2)));
    // Cylinder positioned so its right-most meridian is tangent to a's X=maxX wall (or centered on the wall)!
    const internalTangent = rnd() < 0.5;
    const b = {
      kind: 'cyl',
      x: internalTangent ? xA + wA - rB : xA + wA,
      y: yA + Math.floor(dA / 2),
      r: rB,
      z0: zA,
      h: pick(rnd, [hA, Math.max(2, hA - 2), hA + 2]),
    };
    return { mode, a, b };
  }

  if (mode === 'through-slot') {
    const a = { kind: 'box', x: xA, y: yA, w: wA, d: dA, z0: zA, h: hA };
    const slotW = Math.max(2, Math.floor(wA / 3));
    const slotX = xA + Math.floor((wA - slotW) / 2);
    const b = {
      kind: 'box',
      x: slotX,
      y: yA, // Coplanar front & back walls with A!
      w: slotW,
      d: dA,
      z0: zA + Math.max(1, Math.floor(hA / 2)),
      h: hA, // Cuts cleanly out the top face
    };
    return { mode, a, b };
  }

  if (mode === 'partial-pocket') {
    const a = { kind: 'box', x: xA, y: yA, w: wA, d: dA, z0: zA, h: hA };
    const rB = Math.max(1, Math.min(3, Math.floor(Math.min(wA, dA) / 3)));
    const depth = Math.max(1, Math.floor(hA / 2));
    const b = {
      kind: 'cyl',
      x: xA + Math.floor(wA / 2),
      y: yA + Math.floor(dA / 2),
      r: rB,
      z0: zA + hA - depth, // Exact flush top face with A!
      h: depth,
    };
    return { mode, a, b };
  }

  if (mode === 'stepped-overlap') {
    const a = { kind: 'box', x: xA, y: yA, w: wA, d: dA, z0: zA, h: hA };
    const b = {
      kind: 'box',
      x: xA + Math.floor(wA / 2),
      y: yA + Math.floor(dA / 2),
      w: wA,
      d: dA,
      z0: zA + Math.floor(hA / 2),
      h: hA,
    };
    return { mode, a, b };
  }

  if (mode === 'crossed-cylinders') {
    // Orthogonal intersecting cylinders (Steinmetz / pipe T-junction, exact axis crossing or tangent offset).
    const rA = intIn(rnd, 3, 6);
    const rB = pick(rnd, [rA, Math.max(2, rA - 1), rA + 1]);
    const hC = intIn(rnd, 10, 18);
    const a = { kind: 'cyl', x: 0, y: 0, r: rA, z0: -Math.floor(hC / 2), h: hC };
    const b = {
      kind: 'cyl',
      x: pick(rnd, [0, 1, -1]),
      y: 0,
      r: rB,
      z0: -Math.floor(hC / 2),
      h: hC,
      rot: { axis: 'x', angle: 90, pivot: [0, 0, 0] },
    };
    return { mode, a, b };
  }

  if (mode === 'fillet-box-cut') {
    // Filleted vertical-corner box intersected/unioned with a face-snapped cylinder or box!
    const wR = intIn(rnd, 8, 16), dR = intIn(rnd, 8, 16), hR = intIn(rnd, 6, 12);
    const rF = pick(rnd, [1, 1.5, 2]);
    const a = { kind: 'rbox', x: 0, y: 0, w: wR, d: dR, z0: 0, h: hR, r: rF };
    const b = rnd() < 0.5
      ? { kind: 'cyl', x: Math.floor(wR / 2), y: Math.floor(dR / 2), r: intIn(rnd, 2, Math.max(2, Math.floor(Math.min(wR, dR) / 3))), z0: 0, h: hR }
      : { kind: 'box', x: Math.floor(wR / 2), y: 0, w: Math.floor(wR / 2), d: dR, z0: Math.floor(hR / 2), h: hR };
    return { mode, a, b };
  }

  // 'grid-int': coarse integer grid coordinates with high chance of face/edge coincidences
  const makeGridPrim = () => (rnd() < 0.65
    ? { kind: 'box', x: intIn(rnd, 0, 6), y: intIn(rnd, 0, 6), w: intIn(rnd, 2, 6), d: intIn(rnd, 2, 6), z0: intIn(rnd, 0, 4), h: intIn(rnd, 2, 6) }
    : { kind: 'cyl', x: intIn(rnd, 1, 7), y: intIn(rnd, 1, 7), r: intIn(rnd, 1, 4), z0: intIn(rnd, 0, 4), h: intIn(rnd, 2, 6) });
  return { mode: 'grid-int', a: makeGridPrim(), b: makeGridPrim() };
}

/**
 * Generates a multi-step face-snapped CSG chain `{ base, steps }` where every step explicitly snaps
 * to existing grid/bounding planes of the base solid.
 */
export function generateSnappedChain(rnd, length = 4) {
  const base = { kind: 'box', x: 0, y: 0, w: intIn(rnd, 10, 20), d: intIn(rnd, 10, 20), z0: 0, h: intIn(rnd, 6, 14) };
  const steps = [];
  for (let i = 0; i < length; i++) {
    const op = pick(rnd, ['union', 'difference', 'difference', 'intersect']);
    const snapMode = pick(rnd, ['coplanar-top', 'coplanar-side', 'coplanar-flush-corner', 'partial-pocket', 'grid-int']);
    const pair = generateSnappedPair(rnd, snapMode);
    // Re-anchor tool relative to base bounds so steps actively interact with the solid!
    const b = pair.b;
    const tool = b.kind === 'box'
      ? {
          kind: 'box',
          x: pick(rnd, [0, Math.floor(base.w / 2), Math.max(0, base.w - b.w)]),
          y: pick(rnd, [0, Math.floor(base.d / 2), Math.max(0, base.d - b.d)]),
          w: Math.max(2, Math.min(b.w, base.w)),
          d: Math.max(2, Math.min(b.d, base.d)),
          z0: pick(rnd, [0, Math.max(0, base.h - Math.min(b.h, base.h)), Math.floor(base.h / 2)]),
          h: Math.max(2, Math.min(b.h, base.h + 2)),
        }
      : {
          kind: 'cyl',
          x: pick(rnd, [Math.floor(base.w / 2), Math.floor(base.w / 3), Math.floor((2 * base.w) / 3)]),
          y: pick(rnd, [Math.floor(base.d / 2), Math.floor(base.d / 3), Math.floor((2 * base.d) / 3)]),
          r: Math.max(1, Math.min(b.r, Math.floor(Math.min(base.w, base.d) / 3))),
          z0: pick(rnd, [0, Math.max(0, base.h - 3)]),
          h: Math.max(2, Math.min(b.h, base.h + 2)),
        };
    steps.push({ op, snapMode, tool });
  }
  return { base, steps };
}

function evalSolidVolumeAndCheck(cad, features) {
  try {
    const res = cad.evaluateCadPart(docOf(features));
    let volume = 0;
    let relTol = 1e-7;
    for (const out of res.outputs) {
      const rep = cad.checkBrep(out.brep);
      if (!rep.valid) {
        return {
          status: 'INVALID',
          detail: `checkBrep failed: ${(rep.issues ?? []).slice(0, 3).join('; ')}`,
          issues: rep.issues,
        };
      }
      const m = cad.massPropertiesOf(out);
      if (!Number.isFinite(m.volume) || m.volume < -1e-6) {
        return { status: 'INVALID', detail: `non-finite or negative volume: ${m.volume}` };
      }
      volume += m.volume;
      relTol = Math.max(relTol, METHOD_TOL[m.method] ?? 3e-3);
    }
    return { status: 'OK', volume, relTol, outputCount: res.outputs.length };
  } catch (err) {
    if (err?.name && !['Error', 'TypeError', 'RangeError', 'ReferenceError'].includes(err.name)) {
      return { status: 'REFUSED', code: err.code ?? err.name, detail: String(err.message ?? err).slice(0, 200) };
    }
    return { status: 'CRASH', detail: String(err?.message ?? err).slice(0, 240) };
  }
}

/**
 * Evaluates a pair `{ mode, a, b }` against all 4 Boolean algebraic volume identities + commutativity
 * + watertight `checkBrep`.
 */
export function verifyBooleanVolumeIdentities(cad, pair, options = {}) {
  const checkCommutativity = options.checkCommutativity !== false;
  const fA = primFeatures(pair.a, 'A');
  const fB = primFeatures(pair.b, 'B');
  const rA = evalSolidVolumeAndCheck(cad, fA);
  if (rA.status !== 'OK') return { ...rA, stage: 'A' };
  const rB = evalSolidVolumeAndCheck(cad, fB);
  if (rB.status !== 'OK') return { ...rB, stage: 'B' };

  const runOp = (kind, swap = false) => evalSolidVolumeAndCheck(cad, [
    ...fA,
    ...fB,
    { id: 'X', kind, target: swap ? 'B' : 'A', tool: swap ? 'A' : 'B' },
  ]);

  const rU = runOp('union');
  if (rU.status !== 'OK') return { ...rU, stage: 'union' };
  const rI = runOp('intersect');
  if (rI.status !== 'OK') return { ...rI, stage: 'intersect' };
  const rDab = runOp('difference', false);
  if (rDab.status !== 'OK') return { ...rDab, stage: 'difference(A-B)' };
  const rDba = runOp('difference', true);
  if (rDba.status !== 'OK') return { ...rDba, stage: 'difference(B-A)' };

  const scale = Math.max(1, rA.volume + rB.volume);
  const relTol = Math.max(rA.relTol, rB.relTol, rU.relTol, rI.relTol, rDab.relTol, rDba.relTol);
  const absTol = Math.max(1e-5, scale * relTol * 2);

  const errIE = Math.abs((rU.volume + rI.volume) - (rA.volume + rB.volume));
  if (errIE > absTol) {
    return {
      status: 'IDENTITY_VIOLATION',
      violationKind: 'inclusion-exclusion',
      detail: `V(A∪B)+V(A∩B) = ${(rU.volume + rI.volume).toFixed(4)} vs V(A)+V(B) = ${(rA.volume + rB.volume).toFixed(4)} (err ${errIE.toExponential(2)} > tol ${absTol.toExponential(2)})`,
      volumes: { a: rA.volume, b: rB.volume, union: rU.volume, intersect: rI.volume, diffAB: rDab.volume, diffBA: rDba.volume },
    };
  }

  const errDab = Math.abs((rDab.volume + rI.volume) - rA.volume);
  if (errDab > absTol) {
    return {
      status: 'IDENTITY_VIOLATION',
      violationKind: 'left-partition',
      detail: `V(A\\B)+V(A∩B) = ${(rDab.volume + rI.volume).toFixed(4)} vs V(A) = ${rA.volume.toFixed(4)} (err ${errDab.toExponential(2)} > tol ${absTol.toExponential(2)})`,
      volumes: { a: rA.volume, b: rB.volume, union: rU.volume, intersect: rI.volume, diffAB: rDab.volume, diffBA: rDba.volume },
    };
  }

  const errDba = Math.abs((rDba.volume + rI.volume) - rB.volume);
  if (errDba > absTol) {
    return {
      status: 'IDENTITY_VIOLATION',
      violationKind: 'right-partition',
      detail: `V(B\\A)+V(A∩B) = ${(rDba.volume + rI.volume).toFixed(4)} vs V(B) = ${rB.volume.toFixed(4)} (err ${errDba.toExponential(2)} > tol ${absTol.toExponential(2)})`,
      volumes: { a: rA.volume, b: rB.volume, union: rU.volume, intersect: rI.volume, diffAB: rDab.volume, diffBA: rDba.volume },
    };
  }

  const errSym = Math.abs((rDab.volume + rDba.volume + 2 * rI.volume) - (rA.volume + rB.volume));
  if (errSym > absTol * 1.5) {
    return {
      status: 'IDENTITY_VIOLATION',
      violationKind: 'symmetric-difference',
      detail: `V(A\\B)+V(B\\A)+2V(A∩B) = ${(rDab.volume + rDba.volume + 2 * rI.volume).toFixed(4)} vs V(A)+V(B) = ${(rA.volume + rB.volume).toFixed(4)}`,
      volumes: { a: rA.volume, b: rB.volume, union: rU.volume, intersect: rI.volume, diffAB: rDab.volume, diffBA: rDba.volume },
    };
  }

  if (checkCommutativity) {
    const rUba = runOp('union', true);
    if (rUba.status !== 'OK') return { ...rUba, stage: 'union(B,A)' };
    const errComm = Math.abs(rU.volume - rUba.volume);
    if (errComm > absTol) {
      return {
        status: 'IDENTITY_VIOLATION',
        violationKind: 'commutativity',
        detail: `V(A∪B) = ${rU.volume.toFixed(4)} vs V(B∪A) = ${rUba.volume.toFixed(4)}`,
        volumes: { a: rA.volume, b: rB.volume, union: rU.volume, unionBA: rUba.volume, intersect: rI.volume },
      };
    }
  }

  return {
    status: 'OK',
    volumes: { a: rA.volume, b: rB.volume, union: rU.volume, intersect: rI.volume, diffAB: rDab.volume, diffBA: rDba.volume },
  };
}

/**
 * Evaluates a multi-step face-snapped Boolean chain `{ base, steps }`, checking `checkBrep` and
 * volume monotonicity invariants at every step.
 */
export function verifySnappedChain(cad, chain) {
  const features = [...primFeatures(chain.base, 'n0')];
  let prev = evalSolidVolumeAndCheck(cad, features);
  if (prev.status !== 'OK') return { ...prev, failedStep: -1 };
  let accId = 'n0';

  for (let i = 0; i < chain.steps.length; i++) {
    const step = chain.steps[i];
    const toolId = `t${i}`;
    const opId = `op${i}`;
    const toolFeats = primFeatures(step.tool, toolId);
    const toolCheck = evalSolidVolumeAndCheck(cad, toolFeats);
    if (toolCheck.status !== 'OK') return { ...toolCheck, failedStep: i };

    features.push(...toolFeats, { id: opId, kind: step.op, target: accId, tool: toolId });
    const next = evalSolidVolumeAndCheck(cad, features);
    if (next.status !== 'OK') return { ...next, failedStep: i };

    const tol = Math.max(1e-4, (prev.volume + toolCheck.volume) * Math.max(prev.relTol, next.relTol, toolCheck.relTol) * 2);
    if (step.op === 'union' && next.volume < prev.volume - tol) {
      return { status: 'IDENTITY_VIOLATION', violationKind: 'union-monotonicity', failedStep: i, detail: `union shrank volume ${prev.volume.toFixed(4)} -> ${next.volume.toFixed(4)}` };
    }
    if (step.op === 'difference' && next.volume > prev.volume + tol) {
      return { status: 'IDENTITY_VIOLATION', violationKind: 'difference-monotonicity', failedStep: i, detail: `difference grew volume ${prev.volume.toFixed(4)} -> ${next.volume.toFixed(4)}` };
    }
    if (step.op === 'intersect' && next.volume > Math.min(prev.volume, toolCheck.volume) + tol) {
      return { status: 'IDENTITY_VIOLATION', violationKind: 'intersect-upper-bound', failedStep: i, detail: `intersect exceeded min(A,B)` };
    }

    if (next.outputCount === 0) {
      return { status: 'OK', finalVolume: 0, stepsExecuted: i + 1 };
    }
    accId = opId;
    prev = next;
  }

  return { status: 'OK', finalVolume: prev.volume, stepsExecuted: chain.steps.length };
}

function shrinkPrimitiveCandidates(p) {
  const out = [];
  if (p.rot) {
    const { rot: _drop, ...unrotated } = p;
    out.push(unrotated);
  }
  const snapInt = v => Math.round(v);
  const rounded = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'number' ? snapInt(v) : v]));
  const validPrim = q => (q.kind === 'box' || q.kind === 'rbox' ? q.w >= 1 && q.d >= 1 && q.h >= 1 : q.r >= 1 && q.h >= 1);
  if (JSON.stringify(rounded) !== JSON.stringify(p) && validPrim(rounded)) out.push(rounded);
  for (const k of ['x', 'y', 'z0']) {
    if (p[k] !== 0) out.push({ ...p, [k]: 0 });
  }
  for (const k of ['w', 'd', 'h', 'r']) {
    if (p[k] !== undefined && p[k] > 2) {
      const smaller = Math.max(1, Math.floor(p[k] / 2));
      if (smaller < p[k]) out.push({ ...p, [k]: smaller });
    }
  }
  return out;
}

function failureSignature(result) {
  if (!result || result.status === 'OK' || result.status === 'REFUSED') return null;
  return `${result.status}:${result.violationKind ?? result.stage ?? ''}`;
}

/**
 * Automatic `--minimise` delta-debugger + coordinate shrinker for failing Boolean pairs or multi-step
 * chains. Reduces sequence length first (binary chunk removal + single-step drops), then simplifies
 * coordinates/dimensions toward small integers while preserving the exact failure signature.
 */
export function minimiseFailingCase(testFn, failingCase, options = {}) {
  const maxSteps = options.maxSteps ?? 120;
  const initialRes = testFn(failingCase);
  const targetSig = options.matchSignature === false ? null : failureSignature(initialRes);
  if (!initialRes || initialRes.status === 'OK' || initialRes.status === 'REFUSED') {
    return { original: failingCase, minimised: failingCase, stepsTried: 0, reductions: 0, signature: null, result: initialRes };
  }

  const stillFails = candidate => {
    const res = testFn(candidate);
    if (!res || res.status === 'OK' || res.status === 'REFUSED') return null;
    if (targetSig && failureSignature(res) !== targetSig) return null;
    return res;
  };

  let best = failingCase;
  let bestRes = initialRes;
  let stepsTried = 0;
  let reductions = 0;

  // Phase 1: Delta-debugging sequence length reduction for multi-step chains (`{ base, steps }`).
  if (Array.isArray(best.steps) && best.steps.length > 1) {
    let chunkSize = Math.max(1, Math.floor(best.steps.length / 2));
    while (chunkSize >= 1 && stepsTried < maxSteps && best.steps.length > 1) {
      let reducedInPass = false;
      for (let start = 0; start < best.steps.length && stepsTried < maxSteps; start += chunkSize) {
        const nextSteps = [...best.steps.slice(0, start), ...best.steps.slice(start + chunkSize)];
        if (nextSteps.length === 0) continue;
        stepsTried++;
        const candidate = { ...best, steps: nextSteps };
        const res = stillFails(candidate);
        if (res) {
          best = candidate;
          bestRes = res;
          reductions++;
          reducedInPass = true;
          break;
        }
      }
      if (!reducedInPass) {
        if (chunkSize === 1) break;
        chunkSize = Math.floor(chunkSize / 2);
      } else {
        chunkSize = Math.min(chunkSize, Math.max(1, Math.floor(best.steps.length / 2)));
      }
    }
  }

  // Phase 2: Coordinate & dimension simplification toward minimal integers.
  for (let improved = true; improved && stepsTried < maxSteps;) {
    improved = false;
    const candidates = [];
    if (best.a && best.b) {
      for (const a of shrinkPrimitiveCandidates(best.a)) candidates.push({ ...best, a });
      for (const b of shrinkPrimitiveCandidates(best.b)) candidates.push({ ...best, b });
    } else if (best.base && Array.isArray(best.steps)) {
      for (const base of shrinkPrimitiveCandidates(best.base)) candidates.push({ ...best, base });
      for (let i = 0; i < best.steps.length; i++) {
        for (const tool of shrinkPrimitiveCandidates(best.steps[i].tool)) {
          candidates.push({
            ...best,
            steps: best.steps.map((s, idx) => (idx === i ? { ...s, tool } : s)),
          });
        }
      }
    }
    for (const c of candidates) {
      if (stepsTried >= maxSteps) break;
      stepsTried++;
      const res = stillFails(c);
      if (res) {
        best = c;
        bestRes = res;
        reductions++;
        improved = true;
        break;
      }
    }
  }

  return {
    original: failingCase,
    minimised: best,
    stepsTried,
    reductions,
    signature: failureSignature(bestRes),
    result: bestRes,
  };
}

/**
 * Runs a seeded batch of face-snapped Boolean volume-identity checks + multi-step chains,
 * automatically minimising any finding when `minimise` is true.
 */
export function runSnapFuzzSuite(cad, options = {}) {
  const seed = options.seed ?? 20261210;
  const pairRuns = options.runs ?? 36;
  const chainRuns = options.chains ?? 12;
  const chainLength = options.chainLength ?? 4;
  const forcedMode = options.mode;
  const minimise = options.minimise !== false;
  const rnd = mulberry32(seed);
  const t0 = performance.now();

  const pairCounts = { OK: 0, REFUSED: 0, INVALID: 0, IDENTITY_VIOLATION: 0, CRASH: 0 };
  const chainCounts = { OK: 0, REFUSED: 0, INVALID: 0, IDENTITY_VIOLATION: 0, CRASH: 0 };
  const findings = [];

  for (let i = 0; i < pairRuns; i++) {
    const mode = forcedMode ?? FACE_SNAP_MODES[i % FACE_SNAP_MODES.length];
    const pair = generateSnappedPair(rnd, mode);
    const res = verifyBooleanVolumeIdentities(cad, pair);
    pairCounts[res.status] = (pairCounts[res.status] ?? 0) + 1;
    if (res.status !== 'OK' && res.status !== 'REFUSED') {
      const min = minimise ? minimiseFailingCase(c => verifyBooleanVolumeIdentities(cad, c), pair) : null;
      findings.push({
        kind: 'pair',
        index: i,
        mode,
        status: res.status,
        detail: res.detail,
        caseData: pair,
        ...(min ? { minimised: min.minimised, reductions: min.reductions } : {}),
      });
    }
  }

  for (let i = 0; i < chainRuns; i++) {
    const chain = generateSnappedChain(rnd, chainLength);
    const res = verifySnappedChain(cad, chain);
    chainCounts[res.status] = (chainCounts[res.status] ?? 0) + 1;
    if (res.status !== 'OK' && res.status !== 'REFUSED') {
      const min = minimise ? minimiseFailingCase(c => verifySnappedChain(cad, c), chain) : null;
      findings.push({
        kind: 'chain',
        index: i,
        status: res.status,
        detail: res.detail,
        caseData: chain,
        ...(min ? { minimised: min.minimised, reductions: min.reductions } : {}),
      });
    }
  }

  return {
    seed,
    pairRuns,
    chainRuns,
    elapsedMs: Math.round(performance.now() - t0),
    pairCounts,
    chainCounts,
    findings,
  };
}
