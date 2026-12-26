import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDualScalar,
  dualAdd,
  dualSub,
  dualMul,
  dualDiv,
  dualSqrt,
  dualSin,
  dualCos,
  evaluateWithGradients,
  optimizeParametricCadWithGradients,
} from '../src/index.ts';

function assertRelClose(actual, expected, tol = 1e-5, label = '') {
  const scale = Math.max(1, Math.abs(expected));
  const err = Math.abs(actual - expected) / scale;
  assert.ok(
    err <= tol,
    `${label}: expected ${expected}, got ${actual} (relErr=${err.toExponential(3)} > ${tol})`,
  );
}

test('Dual-number Jacobians (∂V/∂p, ∂A/∂p, ∂CoM/∂p, ∂point/∂p, ∂normal/∂p, ∂clearance/∂p) match central FD across Extrude+Draft, Shell, Fillet, Hole (#3505)', () => {
  const model = {
    densityKgPerM3: 2700,
    parameters: [
      { name: 'w', value: 80, min: 30, max: 150 },
      { name: 'd', value: 60, min: 30, max: 120 },
      { name: 'h', value: 30, min: 10, max: 80 },
      { name: 'draft', value: 5, min: 0, max: 20 },
      { name: 't', value: 3, min: 1, max: 8 },
      { name: 'rFillet', value: 4, min: 0.5, max: 10 },
      { name: 'dHole', value: 10, min: 3, max: 25 },
      { name: 'holeX', value: 20, min: 10, max: 60 },
    ],
    constraints: [
      { kind: 'ratio', target: 'filletLen', source: 'h', factor: 1, offset: 0 },
      { kind: 'expression', target: 'cbDia', expr: { op: 'mul', left: 'dHole', right: 1.6 } },
    ],
    features: [
      {
        kind: 'extrude',
        id: 'base',
        profile: { kind: 'rectangle', width: 'w', depth: 'd' },
        height: 'h',
        draftAngleDeg: 'draft',
      },
      {
        kind: 'shell',
        id: 'enclosure_shell',
        wallThickness: 't',
        openTopFace: true,
      },
      {
        kind: 'fillet',
        id: 'corner_fillets',
        radius: 'rFillet',
        edgeLength: 'filletLen',
        edgeCount: 4,
        convexity: 'convex',
        anchorPoint: ['w', 0, 'h'],
      },
      {
        kind: 'hole',
        id: 'mount_hole',
        diameter: 'dHole',
        depth: 't',
        center: ['holeX', 30, 't'],
        counterbore: { diameter: 'cbDia', depth: 1.2 },
      },
    ],
    clearanceProbes: [
      {
        id: 'top_ceiling',
        kind: 'face-to-plane',
        faceId: 'base:top',
        planePoint: [0, 0, 50],
        planeNormal: [0, 0, 1],
      },
      {
        id: 'side_sensor',
        kind: 'face-to-point',
        faceId: 'base:side_x_pos',
        targetPoint: [110, 45, 20],
      },
      {
        id: 'hole_edge_margin',
        kind: 'hole-to-edge',
        holeFeatureId: 'mount_hole',
        edgeCoord: 'w',
        axis: 'x',
      },
    ],
  };

  const baseEval = evaluateWithGradients(model);
  const eps = 1e-5;

  for (const p of model.parameters) {
    const plus = evaluateWithGradients(model, { [p.name]: p.value + eps });
    const minus = evaluateWithGradients(model, { [p.name]: p.value - eps });

    const fdVol = (plus.volumeMM3 - minus.volumeMM3) / (2 * eps);
    const fdMass = (plus.massKg - minus.massKg) / (2 * eps);
    const fdArea = (plus.surfaceAreaMM2 - minus.surfaceAreaMM2) / (2 * eps);

    assertRelClose(baseEval.dVolumeDp[p.name], fdVol, 1e-5, `∂V/∂${p.name}`);
    assertRelClose(baseEval.dMassDp[p.name], fdMass, 1e-5, `∂M/∂${p.name}`);
    assertRelClose(baseEval.dSurfaceAreaDp[p.name], fdArea, 1e-5, `∂A/∂${p.name}`);

    for (let k = 0; k < 3; k++) {
      const fdCom = (plus.centerOfMassMM[k] - minus.centerOfMassMM[k]) / (2 * eps);
      assertRelClose(baseEval.dCenterOfMassDp[p.name][k], fdCom, 1e-5, `∂CoM[${k}]/∂${p.name}`);
    }

    // Check ∂point/∂p and ∂normal/∂p on tilted drafted side face
    const sideFace = baseEval.faces.find((f) => f.faceId === 'base:side_x_pos');
    const sidePlus = plus.faces.find((f) => f.faceId === 'base:side_x_pos');
    const sideMinus = minus.faces.find((f) => f.faceId === 'base:side_x_pos');
    assert.ok(sideFace && sidePlus && sideMinus);
    for (let k = 0; k < 3; k++) {
      const fdPt = (sidePlus.pointMM[k] - sideMinus.pointMM[k]) / (2 * eps);
      const fdN = (sidePlus.normal[k] - sideMinus.normal[k]) / (2 * eps);
      assertRelClose(sideFace.dPointDp[p.name][k], fdPt, 1e-5, `∂pt[${k}]/∂${p.name}`);
      assertRelClose(sideFace.dNormalDp[p.name][k], fdN, 1e-5, `∂n[${k}]/∂${p.name}`);
    }

    // Check ∂clearance/∂p for all 3 probes
    for (let c = 0; c < baseEval.clearances.length; c++) {
      const fdClr = (plus.clearances[c].clearanceMM - minus.clearances[c].clearanceMM) / (2 * eps);
      assertRelClose(
        baseEval.clearances[c].dClearanceDp[p.name],
        fdClr,
        1e-5,
        `∂clearance[${baseEval.clearances[c].probeId}]/∂${p.name}`,
      );
    }
  }
});

test('Differentiable Revolve (partial annular + conical trapezoid + torus) Jacobians match central FD (#3505)', () => {
  const model = {
    parameters: [
      { name: 'rIn', value: 12 },
      { name: 'rOut', value: 28 },
      { name: 'h', value: 20 },
      { name: 'angle', value: 210 },
      { name: 'rTop', value: 16 },
    ],
    features: [
      {
        kind: 'revolve',
        id: 'flange_sector',
        profile: { kind: 'rectangle', innerRadius: 'rIn', outerRadius: 'rOut', height: 'h' },
        angleDeg: 'angle',
      },
      {
        kind: 'revolve',
        id: 'taper_hub',
        profile: { kind: 'trapezoid', bottomRadius: 'rOut', topRadius: 'rTop', height: 'h' },
        angleDeg: 360,
        origin: [0, 0, 'h'],
      },
    ],
  };

  const baseEval = evaluateWithGradients(model);
  const eps = 1e-5;
  for (const p of model.parameters) {
    const plus = evaluateWithGradients(model, { [p.name]: p.value + eps });
    const minus = evaluateWithGradients(model, { [p.name]: p.value - eps });
    const fdVol = (plus.volumeMM3 - minus.volumeMM3) / (2 * eps);
    assertRelClose(baseEval.dVolumeDp[p.name], fdVol, 1e-5, `revolve ∂V/∂${p.name}`);
    for (let k = 0; k < 3; k++) {
      const fdCom = (plus.centerOfMassMM[k] - minus.centerOfMassMM[k]) / (2 * eps);
      assertRelClose(baseEval.dCenterOfMassDp[p.name][k], fdCom, 1e-5, `revolve ∂CoM[${k}]/∂${p.name}`);
    }
    const coneFace = baseEval.faces.find((f) => f.faceId === 'taper_hub:conical_wall');
    const conePlus = plus.faces.find((f) => f.faceId === 'taper_hub:conical_wall');
    const coneMinus = minus.faces.find((f) => f.faceId === 'taper_hub:conical_wall');
    for (let k = 0; k < 3; k++) {
      const fdN = (conePlus.normal[k] - coneMinus.normal[k]) / (2 * eps);
      assertRelClose(coneFace.dNormalDp[p.name][k], fdN, 1e-5, `cone ∂n[${k}]/∂${p.name}`);
    }
  }
});

test('optimizeParametricCadWithGradients converges on weight budget + clearance constraint in < 10 gradient steps (#3505)', () => {
  const model = {
    densityKgPerM3: 2700, // Aluminum 6061
    parameters: [
      { name: 'w', value: 100, min: 40, max: 140 },
      { name: 'd', value: 80, min: 40, max: 120 },
      { name: 'h', value: 45, min: 15, max: 55 },
      { name: 't', value: 5, min: 1.5, max: 10 },
    ],
    features: [
      {
        kind: 'extrude',
        id: 'housing',
        profile: { kind: 'rectangle', width: 'w', depth: 'd' },
        height: 'h',
      },
      {
        kind: 'shell',
        id: 'cavity',
        wallThickness: 't',
        openTopFace: true,
      },
    ],
    clearanceProbes: [
      {
        id: 'roof_clearance',
        kind: 'face-to-plane',
        faceId: 'housing:top',
        planePoint: [0, 0, 50],
        planeNormal: [0, 0, 1],
      },
    ],
  };

  // Initial mass is ~0.24 kg with roof_clearance = 5 mm.
  // Target: hit 0.16 kg weight budget while keeping roof_clearance >= 12 mm!
  const targetMassKg = 0.16;
  const result = optimizeParametricCadWithGradients(
    model,
    {
      targetMassKg,
      minClearanceMM: 12,
      clearancePenaltyWeight: 2,
    },
    { maxIterations: 9, tolerance: 1e-6 },
  );

  assert.equal(result.converged, true, `Expected convergence in < 10 steps, finalLoss=${result.finalLoss}`);
  assert.ok(result.iterations < 10, `Expected < 10 iterations, got ${result.iterations}`);
  assert.ok(
    Math.abs(result.evaluation.massKg - targetMassKg) / targetMassKg < 0.005,
    `Expected mass ~${targetMassKg} kg, got ${result.evaluation.massKg}`,
  );
  assert.ok(
    result.evaluation.clearances[0].clearanceMM >= 11.95,
    `Expected clearance >= 12 mm, got ${result.evaluation.clearances[0].clearanceMM}`,
  );
  assert.ok(result.finalLoss < result.initialLoss * 1e-4);
});

test('Public DualScalar helpers & [INVALID_INPUT] refusal handling (#3505)', () => {
  const x = createDualScalar(3, { x: 1 });
  const y = createDualScalar(4, { y: 1 });
  const r = dualSqrt(dualAdd(dualMul(x, x), dualMul(y, y)));
  assertRelClose(r.value, 5, 1e-12, 'hypot value');
  assertRelClose(r.grad.x, 0.6, 1e-12, '∂hypot/∂x');
  assertRelClose(r.grad.y, 0.8, 1e-12, '∂hypot/∂y');

  const trig = dualDiv(dualSin(x), dualCos(x));
  assertRelClose(trig.value, Math.tan(3), 1e-12, 'tan(3)');
  assertRelClose(trig.grad.x, 1 / (Math.cos(3) ** 2), 1e-12, 'd/dx tan(3)');

  const diff = dualSub(y, x);
  assert.equal(diff.value, 1);
  assert.equal(diff.grad.y, 1);
  assert.equal(diff.grad.x, -1);

  assert.throws(
    () => evaluateWithGradients({ parameters: [], features: [] }),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () => dualDiv(x, createDualScalar(0)),
    /\[INVALID_INPUT\]/,
  );
});

test('#5161: Standalone DifferentiableShellFeature with explicit outerWidth/outerDepth/outerHeight matches closed-form volume, CoM, surface area, and central FD gradients', () => {
  for (const openTopFace of [true, false]) {
    const W = 60;
    const D = 40;
    const H = 30;
    const T = 2.5;
    const standaloneInput = {
      parameters: [
        { name: 'W', value: W },
        { name: 'D', value: D },
        { name: 'H', value: H },
        { name: 'T', value: T },
      ],
      features: [
        {
          kind: 'shell',
          id: 'standalone_sh',
          outerWidth: 'W',
          outerDepth: 'D',
          outerHeight: 'H',
          wallThickness: 'T',
          openTopFace,
        },
      ],
    };

    const res = evaluateWithGradients(standaloneInput);
    const iw = W - 2 * T;
    const id = D - 2 * T;
    const ih = openTopFace ? H - T : H - 2 * T;
    const outerVol = W * D * H;
    const cavVol = iw * id * ih;
    const expectedVol = outerVol - cavVol;
    const outerArea = 2 * (W * D + W * H + D * H);
    const expectedArea = openTopFace
      ? outerArea + 2 * (iw + id) * ih
      : outerArea + 2 * iw * id + 2 * (iw + id) * ih;
    const expectedComZ = (outerVol * (H / 2) - cavVol * (T + ih / 2)) / expectedVol;

    assertRelClose(res.volumeMM3, expectedVol, 1e-12, `openTop=${openTopFace} net volume`);
    assertRelClose(res.surfaceAreaMM2, expectedArea, 1e-12, `openTop=${openTopFace} surface area`);
    assertRelClose(res.centerOfMassMM[0], W / 2, 1e-12, `openTop=${openTopFace} com.x`);
    assertRelClose(res.centerOfMassMM[1], D / 2, 1e-12, `openTop=${openTopFace} com.y`);
    assertRelClose(res.centerOfMassMM[2], expectedComZ, 1e-12, `openTop=${openTopFace} com.z`);

    // Must match Extrude + Shell identically
    const pairedRes = evaluateWithGradients({
      parameters: standaloneInput.parameters,
      features: [
        { kind: 'extrude', id: 'base', profile: { kind: 'rectangle', width: 'W', depth: 'D' }, height: 'H' },
        { kind: 'shell', id: 'sh', wallThickness: 'T', openTopFace },
      ],
    });
    assertRelClose(res.volumeMM3, pairedRes.volumeMM3, 1e-12, 'matches extrude+shell volume');
    assertRelClose(res.surfaceAreaMM2, pairedRes.surfaceAreaMM2, 1e-12, 'matches extrude+shell area');
    assertRelClose(res.centerOfMassMM[2], pairedRes.centerOfMassMM[2], 1e-12, 'matches extrude+shell com.z');

    // Verify all 4 parameter AD gradients against central finite differences
    const eps = 1e-5;
    for (const pName of ['W', 'D', 'H', 'T']) {
      const plus = evaluateWithGradients(standaloneInput, { [pName]: standaloneInput.parameters.find(p => p.name === pName).value + eps });
      const minus = evaluateWithGradients(standaloneInput, { [pName]: standaloneInput.parameters.find(p => p.name === pName).value - eps });
      const fdVol = (plus.volumeMM3 - minus.volumeMM3) / (2 * eps);
      const fdArea = (plus.surfaceAreaMM2 - minus.surfaceAreaMM2) / (2 * eps);
      const fdComZ = (plus.centerOfMassMM[2] - minus.centerOfMassMM[2]) / (2 * eps);
      assertRelClose(res.dVolumeDp[pName], fdVol, 1e-6, `openTop=${openTopFace} dV/d${pName}`);
      assertRelClose(res.dSurfaceAreaDp[pName], fdArea, 1e-6, `openTop=${openTopFace} dA/d${pName}`);
      assert.ok(
        Math.abs(res.dCenterOfMassDp[pName][2] - fdComZ) <= 1e-6,
        `openTop=${openTopFace} dCoMz/d${pName}: ad=${res.dCenterOfMassDp[pName][2]} fd=${fdComZ}`,
      );
    }
  }
});
