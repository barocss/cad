import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties,
  buildPiecewiseRationalLoftSurface,
  checkBrep,
  evaluateCadPart,
  evaluateCurve,
  evaluateSurface,
  evaluateSurfaceD1,
  exportStep,
  importStep,
  loftSurfaceSheet,
  massPropertiesOf,
  tessellateBrep,
} from '../dist/index.js';

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

test('#5243 (1/3): variable-weight 3D non-planar rational conic loft preserves exact homogeneous rational blend', () => {
  const npSec0 = {
    kind: 'curve',
    id: 'np_sec0',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [-100, 0, 0],
      [0, 40, 0],
      [100, 0, 0],
    ],
    weights: [1, 1, 1],
  };
  const npSec1 = {
    kind: 'curve',
    id: 'np_sec1',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [-100, 0, 100],
      [0, 180, 20],
      [100, 0, 100],
    ],
    weights: [1, 40, 1],
  };

  const sheet = loftSurfaceSheet({
    id: 'rat_np_sheet',
    sections: [[npSec0], [npSec1]],
    smooth: false,
  });
  const chk = checkBrep(sheet.brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-rep failed: ${chk.issues.join('; ')}`);

  const exact = buildPiecewiseRationalLoftSurface([npSec0, npSec1], [0, 1], {
    surfaceId: 'rat_np_ref',
    modelName: 'm_np_ref',
    maximumSections: 15,
    maximumUPoles: 16,
    maximumPointObservations: 87,
    maximumDerivativeObservations: 87,
  });

  const loftSurf = sheet.brep.faces[0].surface;
  for (const u of [0, 0.2, 0.5, 0.75, 1]) {
    for (const v of [0, 0.25, 0.5, 0.8, 1]) {
      const pLoft = evaluateSurface(loftSurf, u, v);
      const pExact = evaluateSurface(exact.surface, u, v);
      assert.ok(
        dist(pLoft, pExact) < 1e-10,
        `expected homogeneous match at (${u}, ${v}), got ${JSON.stringify(pLoft)} vs ${JSON.stringify(pExact)}`,
      );
    }
  }
});

test('#5243 (2/3): high-weight rational hyperbola (w=100) and wide 168-deg circular arc preserve exact conic boundaries', () => {
  const sharp0 = {
    kind: 'curve',
    id: 'sharp0',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [-100, 0, 0],
      [0, 150, 0],
      [100, 0, 0],
    ],
    weights: [1, 100, 1],
  };
  const sharp1 = {
    kind: 'curve',
    id: 'sharp1',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [-100, 0, 100],
      [0, 150, 100],
      [100, 0, 100],
    ],
    weights: [1, 100, 1],
  };
  const sharpSheet = loftSurfaceSheet({
    id: 'sharp_conic',
    sections: [[sharp0], [sharp1]],
    smooth: false,
  });
  assert.equal(checkBrep(sharpSheet.brep, { strict: true }).valid, true);
  const sharpSurf = sharpSheet.brep.faces[0].surface;
  for (let k = 0; k <= 50; k++) {
    const u = k / 50;
    assert.ok(dist(evaluateSurface(sharpSurf, u, 0), evaluateCurve(sharp0, u)) < 1e-10);
    assert.ok(dist(evaluateSurface(sharpSurf, u, 1), evaluateCurve(sharp1, u)) < 1e-10);
  }

  // Degree-1 chord line at z=0 lofted to exact 168-deg rational circular arc (R = 100 mm) at z=100
  const a1 = (84 * Math.PI) / 180;
  const line0 = {
    kind: 'curve',
    id: 'chord_line',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [
      [100 * Math.cos(a1), -100 * Math.sin(a1), 0],
      [100 * Math.cos(a1), 100 * Math.sin(a1), 0],
    ],
    weights: [1, 1],
  };
  const arc168 = {
    kind: 'curve',
    id: 'arc_168',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [100 * Math.cos(a1), -100 * Math.sin(a1), 100],
      [100 / Math.cos(a1), 0, 100],
      [100 * Math.cos(a1), 100 * Math.sin(a1), 100],
    ],
    weights: [1, Math.cos(a1), 1],
  };
  const lineToArc = loftSurfaceSheet({
    id: 'line_to_arc168',
    sections: [[line0], [arc168]],
    smooth: false,
  });
  assert.equal(checkBrep(lineToArc.brep, { strict: true }).valid, true);
  const arcSurf = lineToArc.brep.faces[0].surface;
  for (let j = 0; j <= 100; j++) {
    const q = evaluateSurface(arcSurf, j / 100, 1);
    const r = Math.hypot(q[0], q[1]);
    assert.ok(Math.abs(r - 100) < 1e-10, `expected exact R=100 mm circular arc, got R=${r}`);
  }
});

test('#5243 (3/3): multi-span C0 rational sections split into C1-smooth faces and smooth cubic weight jumps remain strictly positive', () => {
  const c0Sec = (id, z, wMid) => ({
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    controlPoints: [
      [-100, 0, z],
      [-50, 80, z],
      [0, 20, z],
      [50, 80, z],
      [100, 0, z],
    ],
    weights: [1, wMid, 1, wMid, 1],
  });

  // 3 sections x 2 C0 U-spans => 4 smooth rational faces in ruled mode, every face 100% D1-differentiable
  const ruled3 = loftSurfaceSheet({
    id: 'c0_ruled3',
    sections: [[c0Sec('s0', 0, 1)], [c0Sec('s1', 50, 10)], [c0Sec('s2', 100, 1)]],
    smooth: false,
  });
  assert.equal(checkBrep(ruled3.brep, { strict: true }).valid, true);
  assert.equal(ruled3.brep.faces.length, 4);
  for (const face of ruled3.brep.faces) {
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      for (const v of [0, 0.25, 0.5, 0.75, 1]) {
        const d1 = evaluateSurfaceD1(face.surface, u, v);
        assert.ok(d1.point.every(Number.isFinite) && d1.du.every(Number.isFinite) && d1.dv.every(Number.isFinite));
      }
    }
  }

  // Smooth loft across sharp 1 -> 100 -> 1 -> 1 weight jump keeps strictly positive weights and tessellates cleanly
  const smooth4 = loftSurfaceSheet({
    id: 'c0_smooth4',
    sections: [
      [c0Sec('sm0', 0, 1)],
      [c0Sec('sm1', 40, 100)],
      [c0Sec('sm2', 80, 1)],
      [c0Sec('sm3', 120, 1)],
    ],
    smooth: true,
  });
  assert.equal(checkBrep(smooth4.brep, { strict: true }).valid, true);
  for (const face of smooth4.brep.faces) {
    assert.ok(face.surface.weights.every(row => row.every(w => Number.isFinite(w) && w >= 1e-6)));
  }
  assert.ok(tessellateBrep(smooth4.brep).indices.length > 0);
});

test('#5885: differing-weight rational loft (rounded rect -> circle, solid & holed) matches brepMassProperties and STEP round-trip volume to < 1e-12', () => {
  const roundedRectLoop = (w, h, r) => {
    const hw = w / 2;
    const hh = h / 2;
    return [
      { kind: 'line', start: [-hw + r, -hh] },
      { kind: 'arc', start: [hw - r, -hh], center: [hw - r, -hh + r], direction: 'ccw' },
      { kind: 'line', start: [hw, -hh + r] },
      { kind: 'arc', start: [hw, hh - r], center: [hw - r, hh - r], direction: 'ccw' },
      { kind: 'line', start: [hw - r, hh] },
      { kind: 'arc', start: [-hw + r, hh], center: [-hw + r, hh - r], direction: 'ccw' },
      { kind: 'line', start: [-hw, hh - r] },
      { kind: 'arc', start: [-hw, -hh + r], center: [-hw + r, -hh + r], direction: 'ccw' },
    ];
  };
  const circleHole = r => [{ kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' }];

  const cases = [
    {
      label: 'solid rect(50x30,r=8) -> circle(r=14) smooth=true',
      smooth: true,
      holes0: undefined,
      holes1: undefined,
    },
    {
      label: 'solid rect(50x30,r=8) -> circle(r=14) ruled',
      smooth: false,
      holes0: undefined,
      holes1: undefined,
    },
    {
      label: 'holed rect(50x30,r=8,hole=6) -> circle(r=14,hole=5)',
      smooth: true,
      holes0: [circleHole(6)],
      holes1: [circleHole(5)],
    },
  ];

  for (const tc of cases) {
    const part = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 's0',
          kind: 'sketch',
          profile: 'loop',
          segments: roundedRectLoop(50, 30, 8),
          ...(tc.holes0 ? { holes: tc.holes0 } : {}),
        },
        {
          id: 's1',
          kind: 'sketch',
          profile: 'circle',
          center: [0, 0],
          radius: 14,
          ...(tc.holes1 ? { holes: tc.holes1 } : {}),
        },
        {
          id: 'b',
          kind: 'loft',
          sections: [
            { sketch: 's0', z: 0 },
            { sketch: 's1', z: 50 },
          ],
          smooth: tc.smooth,
        },
      ],
    });
    const out = part.outputs[0];
    const strictOrig = checkBrep(out.brep, { strict: true });
    assert.equal(strictOrig.valid, true, `${tc.label}: ${strictOrig.issues.join('; ')}`);

    const evalVol = massPropertiesOf(out).volume;
    const brepVol = brepMassProperties(out.brep, 1).volume;
    const stepImp = importStep(exportStep(out.brep));
    const strictStep = checkBrep(stepImp, { strict: true });
    assert.equal(strictStep.valid, true, `${tc.label} STEP import: ${strictStep.issues.join('; ')}`);
    const stepVol = brepMassProperties(stepImp, 1).volume;

    assert.ok(evalVol > 40_000, `${tc.label}: unexpected volume ${evalVol}`);
    const evalVsBrep = Math.abs(evalVol - brepVol) / brepVol;
    const evalVsStep = Math.abs(evalVol - stepVol) / stepVol;
    assert.ok(evalVsBrep < 1e-12, `${tc.label}: evalVol (${evalVol}) vs brepVol (${brepVol}) relErr=${evalVsBrep}`);
    assert.ok(evalVsStep < 1e-12, `${tc.label}: evalVol (${evalVol}) vs stepVol (${stepVol}) relErr=${evalVsStep}`);
  }
});
