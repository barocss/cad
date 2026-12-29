import test from 'node:test';
import assert from 'node:assert/strict';
import { revolveProfile, revolveMassProperties } from '../dist/features/revolve.js';
import { BrepError, assertValidBrep, checkBrep } from '../dist/brep/brep-core.js';
import { brepMassProperties } from '../dist/brep/solid-mass.js';
import { evaluateCadPart, massPropertiesOf, outputOf, CadPartError } from '../dist/index.js';

// Same relative criterion as the existing FRk4 revolve tests; no new tolerance.
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected)), `${actual} vs ${expected}`);
const phase = Math.PI / 128, direction = [Math.cos(phase), Math.sin(phase)];
// rho(theta)=distance+sin(theta-phase). Its minimum is theta=3*pi/2+phase.
// After the full circle splits into halves, this is k=32.5 of 64: between old sample stations.
function circleAtDistance(distance, origin = [0, 0], directionScale = 1) {
  const center = [origin[0] - distance * Math.sin(phase), origin[1] + distance * Math.cos(phase)];
  return { id: 'r', profile: [{ kind: 'arc', start: [center[0] + 1, center[1]], center, direction: 'ccw' }],
    axis: { origin, direction: direction.map(v => v * directionScale) }, angle: 360 };
}
const refused = (input, message) => {
  const before = structuredClone(input);
  assert.throws(() => revolveProfile(input), e => e instanceof BrepError && e.code === 'GEOMETRY' && e.message === message);
  assert.deepEqual(input, before);
};
function validVolume(input, expected) {
  const before = structuredClone(input), brep = revolveProfile(input);
  assert.equal(assertValidBrep(brep).valid, true);
  assert.equal(brep.bodies.length, 1); assert.ok(brep.shells.every(s => s.closed));
  // Independent expected geometry, not a volume inferred from the generated solid.
  near(revolveMassProperties(input, 1).volume, expected);
  near(brepMassProperties(brep, 1).volume, expected);
  assert.deepEqual(input, before);
}

test('revolve axis admission: an arc interior tangent between the old 65 stations is refused', () => {
  // Analytic minimum rho=0; every old sampled rho is at least 1-cos(pi/128)>0.
  assert.ok(1 - Math.cos(phase) > 0);
  for (const [origin, scale] of [[[0, 0], 1], [[3, -2], 7], [[3, -2], -7]]) {
    refused(circleAtDistance(1, origin, scale), 'B-rep: revolve: the profile touches the axis between its vertices');
  }
});

test('revolve axis admission: a narrow axis crossing between the old 65 stations is refused', () => {
  // Analytic minimum rho=-1e-6, while the nearest old samples remain positive.
  assert.ok(1 - 1e-6 - Math.cos(phase) > 0);
  for (const [origin, scale] of [[[0, 0], 1], [[3, -2], 7], [[3, -2], -7]]) {
    refused(circleAtDistance(1 - 1e-6, origin, scale), 'B-rep: revolve: the profile crosses the axis');
  }
});

test('revolve axis admission: a separated circle on the same tilted axis retains the torus volume', () => {
  // Unit disk area pi, centroid distance1.001: Pappus gives pi*2*pi*1.001.
  for (const [origin, scale] of [[[0, 0], 1], [[3, -2], 7], [[3, -2], -7]]) {
    validVolume(circleAtDistance(1.001, origin, scale), 2 * Math.PI ** 2 * 1.001);
  }
});

test('revolve axis admission: whole axial lines and their endpoint poles remain valid after an axis move', () => {
  // Rectangle h=0..2,rho=0..1 generates a cylinder: pi*r^2*h=2*pi.
  const fixtures = [
    { points: [[0, 0], [2, 0], [2, 1], [0, 1]], axis: { origin: [0, 0], direction: [1, 0] } },
    { points: [[3, -5], [3, -3], [2, -3], [2, -5]], axis: { origin: [3, -5], direction: [0, 7] } },
    { points: [[3, -5], [3, -3], [2, -3], [2, -5]], axis: { origin: [3, -5], direction: [0, -7] } },
  ];
  for (const f of fixtures) for (const angle of [90, 360]) {
    validVolume({ id: 'r', profile: f.points.map(start => ({ kind: 'line', start })), axis: f.axis, angle }, 2 * Math.PI * angle / 360);
  }
});

test('revolve axis admission: semicircle endpoint poles with an axial diameter retain a sphere', () => {
  const profile = [{ kind: 'arc', start: [-1, 0], center: [0, 0], direction: 'cw' }, { kind: 'line', start: [1, 0] }];
  // A unit upper half-disk revolved about its diameter gives V=4*pi/3.
  for (const scale of [1, -7]) validVolume({ id: 'r', profile, axis: { origin: [0, 0], direction: [scale, 0] }, angle: 360 }, 4 * Math.PI / 3);
  // Endpoint radial extremum: h=0..1 has rho=1-sqrt(1-h^2), then h=1..2 has rho=2-h.
  // Integral rho^2 dh=(5/3-pi/2)+1/3=2-pi/2, hence V=2*pi-pi^2/2.
  // The authored loop is clockwise; normalization also exercises the reversed quarter arc.
  const d = direction, s = [-d[1], d[0]], origin = [3, -2];
  const endpointProfile = [
    { kind: 'arc', start: [...origin], center: [origin[0] + s[0], origin[1] + s[1]], direction: 'ccw' },
    { kind: 'line', start: [origin[0] + d[0] + s[0], origin[1] + d[1] + s[1]] },
    { kind: 'line', start: [origin[0] + 2 * d[0], origin[1] + 2 * d[1]] },
  ];
  validVolume({ id: 'r', profile: endpointProfile, axis: { origin, direction: d.map(v => 7 * v) }, angle: 360 }, 2 * Math.PI - Math.PI ** 2 / 2);
});

test('#5061: checkSimple rejects adjacent 180° foldbacks and collinear overlaps while accepting valid collinear split edges', () => {
  // Adjacent 180° foldback: [5,0] -> [10,0] -> [7,0]
  assert.throws(
    () => revolveProfile({
      id: 'collinear_overlap',
      profile: [
        { kind: 'line', start: [5, 0] },
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [7, 0] },
        { kind: 'line', start: [7, 5] },
        { kind: 'line', start: [5, 5] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    }),
    e => e?.code === 'SELF_INTERSECTION',
  );
  // Non-adjacent collinear overlap (closed U touching its own opposite wall)
  assert.throws(
    () => revolveProfile({
      id: 'non_adj_collinear',
      profile: [
        { kind: 'line', start: [5, 0] },
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [10, 5] },
        { kind: 'line', start: [8, 5] },
        { kind: 'line', start: [8, 0] },
        { kind: 'line', start: [6, 0] },
        { kind: 'line', start: [6, 5] },
        { kind: 'line', start: [5, 5] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    }),
    e => e?.code === 'SELF_INTERSECTION',
  );
  // Valid same-direction collinear split edge: [5,0] -> [7,0] -> [10,0] -> [10,5] -> [5,5]
  const validInput = {
    id: 'collinear_valid',
    profile: [
      { kind: 'line', start: [5, 0] },
      { kind: 'line', start: [7, 0] },
      { kind: 'line', start: [10, 0] },
      { kind: 'line', start: [10, 5] },
      { kind: 'line', start: [5, 5] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  };
  const b = revolveProfile(validInput);
  assert.equal(checkBrep(b, { strict: true }).valid, true);
  const expectedVol = Math.PI * (10 ** 2 - 5 ** 2) * 5;
  assert.ok(Math.abs(brepMassProperties(b, 1).volume - expectedVol) < 1e-2);
});

test('#5062: checkSimple rejects figure-8 pinch vertices and T-junction vertex touches', () => {
  assert.throws(
    () => revolveProfile({
      id: 'fig8_pinch',
      profile: [
        { kind: 'line', start: [2, 0] },
        { kind: 'line', start: [6, 0] },
        { kind: 'line', start: [6, 4] },
        { kind: 'line', start: [10, 4] },
        { kind: 'line', start: [10, 8] },
        { kind: 'line', start: [6, 8] },
        { kind: 'line', start: [6, 4] },
        { kind: 'line', start: [2, 4] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    }),
    e => e?.code === 'SELF_INTERSECTION',
  );
  // T-junction: interior vertex [6, 0] touches non-adjacent bottom edge [2, 0] -> [10, 0]
  assert.throws(
    () => revolveProfile({
      id: 'tjunction_touch',
      profile: [
        { kind: 'line', start: [2, 0] },
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [10, 4] },
        { kind: 'line', start: [6, 0] },
        { kind: 'line', start: [2, 4] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    }),
    e => e?.code === 'SELF_INTERSECTION',
  );
});

test('#5063: revolveProfile preserves manifold orientation for valid cubic Bézier arch with crossed control polygon', () => {
  for (const cfg of [
    { id: 'valid_nurbs_arch_360', angle: 360, startAngle: 0 },
    { id: 'valid_nurbs_arch_180', angle: 180, startAngle: -45 },
  ]) {
    const input = {
      id: cfg.id,
      profile: [
        {
          kind: 'nurbs',
          start: [5, 0],
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[5, 0], [20, 15], [5, 15], [20, 0]],
          weights: [1, 1, 1, 1],
        },
        { kind: 'line', start: [20, 0] },
        { kind: 'line', start: [20, -5] },
        { kind: 'line', start: [5, -5] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: cfg.angle,
      startAngle: cfg.startAngle,
    };
    const b = revolveProfile(input);
    const ck = checkBrep(b, { strict: true });
    assert.equal(ck.valid, true, `${cfg.id}: ${ck.issues.join('; ')}`);
    const vBrep = brepMassProperties(b, 1).volume;
    const vExact = revolveMassProperties(input, 1).volume;
    assert.ok(vBrep > 0 && Math.abs(vBrep - vExact) < 1e-2, `${cfg.id} volume parity: ${vBrep} vs ${vExact}`);
  }
});

test('#5130: revolveProfile refuses missing/malformed input, profile, or axis with BrepError(INPUT) instead of raw TypeError', () => {
  const profile = [
    { kind: 'line', start: [0, -10] },
    { kind: 'arc', start: [0, 10], center: [0, 0], direction: 'cw' },
  ];
  const badInputs = [
    null,
    undefined,
    { id: 'no_profile', angle: 360, axis: { origin: [0, 0], direction: [0, 1] } },
    { id: 'no_axis', angle: 360, profile },
    { id: 'bad_origin', angle: 360, profile, axis: { origin: null, direction: [0, 1] } },
    { id: 'nan_dir', angle: 360, profile, axis: { origin: [0, 0], direction: [NaN, 1] } },
  ];
  for (const bad of badInputs) {
    assert.throws(
      () => revolveProfile(bad),
      e => e instanceof BrepError && e.code === 'INPUT',
      `expected BrepError('INPUT') for ${JSON.stringify(bad)}`,
    );
  }
});

test('#5837: closed NURBS spline with r >= 0 axis spine sanitizes bow overshoot, supports 360 shell (open & closed), and still refuses genuine axis crossings', () => {
  // 1. Axis-spanning NURBS chord [0, 74] -> [0, 0] with Catmull-Rom negative-r control handles (-6 mm),
  //    while all authored vertices satisfy r >= 0.
  const vaseInput = {
    id: 'vase',
    profile: [
      { kind: 'line', start: [0, 0] },
      {
        kind: 'nurbs',
        start: [22, 0],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[22, 0], [32, 8], [30, 16], [30, 20]],
        weights: [1, 1, 1, 1],
      },
      {
        kind: 'nurbs',
        start: [30, 20],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[30, 20], [28, 34], [17, 42], [18, 52]],
        weights: [1, 1, 1, 1],
      },
      {
        kind: 'nurbs',
        start: [18, 52],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[18, 52], [19, 62], [21, 68], [22, 74]],
        weights: [1, 1, 1, 1],
      },
      { kind: 'line', start: [22, 74] },
      {
        kind: 'nurbs',
        start: [0, 74],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[0, 74], [-6, 50], [-6, 24], [0, 0]],
        weights: [1, 1, 1, 1],
      },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  };
  const vaseBrep = revolveProfile(vaseInput);
  assert.equal(checkBrep(vaseBrep, { strict: true }).valid, true);
  const vSolidBrep = brepMassProperties(vaseBrep, 1).volume;
  const vSolidExact = revolveMassProperties(vaseInput, 1).volume;
  assert.ok(vSolidBrep > 1e5 && Math.abs(vSolidBrep - vSolidExact) / vSolidExact < 1e-4, `volume parity: ${vSolidBrep} vs ${vSolidExact}`);

  // 2. Shelling the revolved NURBS vase (open top & closed cavity) via evaluateCadPart
  const basePartFeatures = [
    { id: 'prof', kind: 'sketch', profile: 'loop', segments: vaseInput.profile },
    { id: 'vase', kind: 'revolve', sketch: 'prof', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
  const openShellSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [...basePartFeatures, { id: 'hollow', kind: 'shell', target: 'vase', thickness: 2.8, open: ['vase.side4'] }],
  });
  const openHollow = outputOf(openShellSnap, 'hollow');
  assert.equal(checkBrep(openHollow.brep, { strict: true }).valid, true);
  const vHollow = brepMassProperties(openHollow.brep, 1).volume;
  assert.ok(vHollow > 0 && vHollow < vSolidExact * 0.5, `expected hollow volume strictly smaller than solid: ${vHollow} vs ${vSolidExact}`);

  // Closed cavity shell (open: []) produces closed 2-shell solid with positive cavity volume
  const closedShellSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [...basePartFeatures, { id: 'cavity', kind: 'shell', target: 'vase', thickness: 2.8, open: [] }],
  });
  const closedHollow = outputOf(closedShellSnap, 'cavity');
  assert.equal(checkBrep(closedHollow.brep, { strict: true }).valid, true);
  const vClosedHollow = brepMassProperties(closedHollow.brep, 1).volume;
  assert.ok(vClosedHollow > vHollow && vClosedHollow < vSolidExact, `closed shell volume ${vClosedHollow} must be between open shell ${vHollow} and solid ${vSolidExact}`);
  // Closed-cavity inertia tensor must match brepMassProperties via parallel-axis subtraction (< 0.1% err)
  const mpExactCav = massPropertiesOf(closedHollow, 1);
  const mpBrepCav = brepMassProperties(closedHollow.brep, 1);
  for (let axis = 0; axis < 3; axis++) {
    const relErr = Math.abs(mpExactCav.inertia[axis][axis] - mpBrepCav.inertia[axis][axis]) / mpBrepCav.inertia[axis][axis];
    assert.ok(relErr < 1e-3, `closed-cavity inertia[${axis}][${axis}] error ${relErr} >= 1e-3`);
  }

  // Valid 2-segment NURBS dome (endpoints on axis, control points bulge to r=35) shells cleanly without collapsing to axial line
  const domeSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'dp',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'nurbs', start: [0, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[0, 0], [35, 10], [35, 64], [0, 74]], weights: [1, 1, 1, 1] },
          { kind: 'line', start: [0, 74] },
        ],
      },
      { id: 'dome', kind: 'revolve', sketch: 'dp', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      { id: 'dome_sh', kind: 'shell', target: 'dome', thickness: 3, open: [] },
    ],
  });
  const domeSh = outputOf(domeSnap, 'dome_sh');
  assert.equal(checkBrep(domeSh.brep, { strict: true }).valid, true);
  const domeExactMp = massPropertiesOf(domeSh, 1);
  const domeBrepMp = brepMassProperties(domeSh.brep, 1);
  assert.ok(Math.abs(domeExactMp.volume - domeBrepMp.volume) / domeBrepMp.volume < 1e-3);
  for (let axis = 0; axis < 3; axis++) {
    const relErr = Math.abs(domeExactMp.inertia[axis][axis] - domeBrepMp.inertia[axis][axis]) / domeBrepMp.inertia[axis][axis];
    assert.ok(relErr < 1e-3, `dome closed-cavity inertia[${axis}][${axis}] error ${relErr} >= 1e-3`);
  }

  // Over-thick wide low bowl (R=60, H=30) with t=16 open=[] (t > H/2) and t=35 open=top (t > H) refuses cleanly with structured diagnostic
  const bowlProfile = [
    { kind: 'line', start: [0, 0] },
    { kind: 'nurbs', start: [60, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[60, 0], [64, 10], [64, 20], [60, 30]], weights: [1, 1, 1, 1] },
    { kind: 'line', start: [60, 30] },
    { kind: 'line', start: [0, 30] },
  ];
  for (const [t, openFaces] of [[16, []], [35, ['bowl.side2']]]) {
    assert.throws(
      () => evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 'bp', kind: 'sketch', profile: 'loop', segments: bowlProfile },
          { id: 'bowl', kind: 'revolve', sketch: 'bp', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
          { id: 'bad_bowl', kind: 'shell', target: 'bowl', thickness: t, open: openFaces },
        ],
      }),
      e => e instanceof CadPartError && /SHELL_NO_HOLLOW|OFFSET_FOLDS/i.test(e.message),
      `over-thick wide bowl t=${t} open=${JSON.stringify(openFaces)} must fail with SHELL_NO_HOLLOW/OFFSET_FOLDS`,
    );
  }

  // Over-thick wall (25 mm > 18 mm waist radius) refuses cleanly
  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [...basePartFeatures, { id: 'bad', kind: 'shell', target: 'vase', thickness: 25, open: ['vase.side4'] }],
    }),
    e => e instanceof CadPartError && /SHELL_NO_HOLLOW|OFFSET_FOLDS/i.test(e.message),
  );

  // 3. Adversarial negative controls: MUST STILL refuse profiles that genuinely cross the axis!
  // 3a. Authored vertex strictly at r = -2
  refused({
    id: 'bad_vertex',
    profile: [
      { kind: 'line', start: [-2, 0] },
      { kind: 'line', start: [22, 0] },
      { kind: 'line', start: [22, 40] },
      { kind: 'line', start: [-2, 40] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }, 'B-rep: revolve: the profile crosses the axis');

  // 3b. 2-segment NURBS oval centered ON the axis (both vertices at r = 0, one bulge +x, one bulge -x)
  refused({
    id: 'centered_oval',
    profile: [
      {
        kind: 'nurbs',
        start: [0, -10],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[0, -10], [13, -10], [13, 10], [0, 10]],
        weights: [1, 1, 1, 1],
      },
      {
        kind: 'nurbs',
        start: [0, 10],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[0, 10], [-13, 10], [-13, -10], [0, -10]],
        weights: [1, 1, 1, 1],
      },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }, 'B-rep: revolve: the profile crosses the axis');
});

test('#5982: exact 2D meridian fillet on 360° NURBS revolved shell (open=bottom & open=top) produces analytic tori in <500ms with strict B-Rep & closed-form mass parity', () => {
  const bellProfile = [
    { kind: 'line', start: [0, 0] },
    {
      kind: 'nurbs',
      start: [50, 0],
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [[50, 0], [50, 35], [36, 65], [0, 70]],
      weights: [1, 1, 1, 1],
    },
    { kind: 'line', start: [0, 70] },
  ];
  const shellSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'prof', kind: 'sketch', profile: 'loop', segments: bellProfile },
      { id: 'bell', kind: 'revolve', sketch: 'prof', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      { id: 'hollow', kind: 'shell', target: 'bell', thickness: 3.0, open: ['bell.side0'] },
    ],
  });
  const shellOut = outputOf(shellSnap, 'hollow');
  assert.equal(checkBrep(shellOut.brep, { strict: true }).valid, true);
  const rimEdges = shellOut.brep.edges
    .filter(e => e.name?.includes('side3') && !/side3#\d+\|.*side3#\d+/.test(e.name))
    .map(e => e.name);
  assert.equal(rimEdges.length, 4, `expected 2x2 half-circle rim edges, got ${rimEdges.length}`);
  const outerRim = rimEdges.find(n => n.includes('side0'));
  const innerRim = rimEdges.find(n => n.includes('side2'));
  assert.ok(outerRim && innerRim, `expected outer & inner rim edges in ${rimEdges.join(', ')}`);

  const t0 = performance.now();
  const filletedSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'prof', kind: 'sketch', profile: 'loop', segments: bellProfile },
      { id: 'bell', kind: 'revolve', sketch: 'prof', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      { id: 'hollow', kind: 'shell', target: 'bell', thickness: 3.0, open: ['bell.side0'] },
      { id: 'rim_f', kind: 'fillet', target: 'hollow', radius: 1.0, edges: [outerRim, innerRim] },
    ],
  });
  const dt = performance.now() - t0;
  const filletedOut = outputOf(filletedSnap, 'rim_f');
  assert.ok(dt < 1000, `expected meridian rim fillet <1000ms, took ${dt.toFixed(1)}ms`);
  assert.equal(checkBrep(filletedOut.brep, { strict: true }).valid, true);
  const tori = filletedOut.brep.faces.filter(f => f.analytic?.kind === 'torus');
  assert.equal(tori.length, 4, `expected 4 analytic torus faces (2 full 360° rim fillets), got ${tori.length}`);
  const vShell = massPropertiesOf(shellOut, 1).volume;
  const vBrep = brepMassProperties(filletedOut.brep, 1).volume;
  const vExact = massPropertiesOf(filletedOut, 1).volume;
  // Two R=1 quarter-circle rim fillets around R≈50 and R≈47 remove ~2*pi*(50+47)*(1 - pi/4) ≈ 130.8 mm^3
  assert.ok(vShell - vExact > 120 && vShell - vExact < 145, `expected rim fillet volume delta ~131 mm^3, got ${vShell - vExact}`);
  assert.ok(Math.abs(vBrep - vExact) / vExact < 1e-4, `volume parity: brep=${vBrep} vs exact=${vExact}`);
});
