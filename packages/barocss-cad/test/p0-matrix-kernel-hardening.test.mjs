import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  checkBrep,
  exportStep,
  importStep,
  brepMassProperties,
  CadPartError,
} from '../dist/index.js';

const doc = (features) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const outputOf = (res, id) => res.outputs.find(o => o.id === id);

function assertStrictAndStep(brep, label) {
  const rep = checkBrep(brep, { strict: true });
  assert.equal(rep.valid, true, `${label}: strict checkBrep failed: ${rep.issues.join('; ')}`);
  const step = exportStep(brep, { name: label });
  const imported = importStep(step);
  assert.ok(imported.bodies.length >= 1, `${label}: STEP round-trip produced no bodies`);
  const rep2 = checkBrep(imported, { strict: true });
  assert.equal(rep2.valid, true, `${label}: STEP round-trip strict checkBrep failed: ${rep2.issues.join('; ')}`);
}

test('P0-1 Shell: post-fillet & post-chamfer open side walls (flush ear shear) and open finish face succeed strict', () => {
  const baseFillet = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 3 },
  ];
  for (const openFace of ['b.side1', 'b.side3', 'f.face']) {
    const res = outputOf(evaluateCadPart(doc([
      ...baseFillet,
      { id: 'sh', kind: 'shell', target: 'f', thickness: 1.5, open: [openFace] },
    ])), 'sh').brep;
    assertStrictAndStep(res, `post_fillet_shell_${openFace.replace('.', '_')}`);
  }

  // Opening a chamfer face via history SELECTION fallback into generalShell
  const chOpen = outputOf(evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'c', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top'], distance: 3 },
    { id: 'sh', kind: 'shell', target: 'c', thickness: 1.5, open: ['c.face'] },
  ])), 'sh').brep;
  assertStrictAndStep(chOpen, 'post_chamfer_shell_open_c_face');

  // Multi-stage box + fillet + blind pocket cut + shell opening side wall adjacent to fillet
  const multi = outputOf(evaluateCadPart(doc([
    ...baseFillet,
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [12, 8], max: [28, 22], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'cut', kind: 'extrude', sketch: 's1', height: 8, from: -8 },
    { id: 'd', kind: 'difference', target: 'f', tool: 'cut' },
    { id: 'sh', kind: 'shell', target: 'd', thickness: 1.5, open: ['b.side1'] },
  ])), 'sh').brep;
  assertStrictAndStep(multi, 'post_fillet_cut_shell_side1');
});

test('P0-1 Shell: box+dome succeeds quickly and >64-slab curved wall opening fails closed without hanging', () => {
  const t0 = Date.now();
  const domeShell = outputOf(evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 16 },
    { id: 'd', kind: 'face-dome', target: 'b', face: 'b.top', height: 5 },
    { id: 'sh', kind: 'shell', target: 'd', thickness: 1.5, open: ['b.top'] },
  ])), 'sh').brep;
  const domeMs = Date.now() - t0;
  assert.ok(domeMs < 15000, `box+dome shell must complete well under 15s (took ${domeMs}ms)`);
  assert.equal(checkBrep(domeShell, { strict: true }).valid, true);

  // 72-sided polygon prism with rounded side wall (72 > 64 slabs): opening top succeeds fast via upright hollow,
  // while opening an unsupported curved wall on a 72-arc profile fails closed in < 1000ms instead of hanging >35s.
  const n = 72;
  const r = 15;
  const arcSegs = Array.from({ length: n }, (_, k) => {
    const a0 = (2 * Math.PI * k) / n;
    const a1 = (2 * Math.PI * (k + 1)) / n;
    const am = 0.5 * (a0 + a1);
    const p0 = [r * Math.cos(a0), r * Math.sin(a0)];
    const p1 = [r * Math.cos(a1), r * Math.sin(a1)];
    // Slightly perturbed arc center per segment so segments stay distinct cylinders
    const rSeg = r * (1 + 0.05 * Math.cos(2 * am));
    const mid = [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1])];
    const chord = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const h = Math.sqrt(Math.max(1e-6, rSeg * rSeg - (chord * chord) / 4));
    const nx = -(p1[1] - p0[1]) / chord;
    const ny = (p1[0] - p0[0]) / chord;
    return { kind: 'arc', start: p0, center: [mid[0] + nx * h, mid[1] + ny * h], direction: 'ccw' };
  });
  const t1 = Date.now();
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's', kind: 'sketch', profile: 'loop', segments: arcSegs },
      { id: 'b', kind: 'extrude', sketch: 's', height: 16 },
      { id: 'sh', kind: 'shell', target: 'b', thickness: 1.5, open: ['b.side0'] },
    ])),
    e => e instanceof CadPartError && (e.code === 'CAPABILITY' || e.code === 'SHELL_WALL_UNION'),
  );
  const elapsed = Date.now() - t1;
  assert.ok(elapsed < 2000, `>64-slab curved wall shell refusal must fail fast (<2000ms), took ${elapsed}ms`);
});

test('P0-2 Booleans: oblique prism6/prism24 side extrusions and curved side-breach stay strict valid (zero slivers)', () => {
  // Exact 4-decimal rounded sketch on prism6 oblique side0 (previously produced 4.78e-16 mm sliver in polyhedralBoolean)
  const prism6Base = [
    { id: 'n0', kind: 'sketch', profile: 'polygon', points: [[6.928203, 4], [13.856406, 16], [6.928203, 28], [-6.928203, 28], [-13.856406, 16], [-6.928203, 4]] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 20 },
    {
      id: 'n2', kind: 'sketch', profile: 'loop',
      segments: [{ kind: 'line', start: [6.9282, 20] }, { kind: 'line', start: [6.9282, 0] }, { kind: 'line', start: [20.7846, 0] }, { kind: 'line', start: [20.7846, 20] }],
      plane: { origin: [3.4641015575688754, -1.9999999002877795, 0], normal: [0.8660254109805483, -0.49999998753597225, 0], xAxis: [0.49999998753597225, 0.8660254109805483, 0] },
    },
    { id: 'n3', kind: 'extrude', sketch: 'n2', height: 8 },
  ];
  const u6 = outputOf(evaluateCadPart(doc([...prism6Base, { id: 'u', kind: 'union', target: 'n1', tool: 'n3' }])), 'u').brep;
  assertStrictAndStep(u6, 'prism6_side0_extrude_union');

  const d6 = outputOf(evaluateCadPart(doc([
    ...prism6Base.slice(0, 3),
    { id: 'n3', kind: 'extrude', sketch: 'n2', height: 4, from: -4 },
    { id: 'd', kind: 'difference', target: 'n1', tool: 'n3' },
  ])), 'd').brep;
  assertStrictAndStep(d6, 'prism6_side0_extrude_cut');

  // Curved side-breach box-cyl + top-face rounded-sketch extrusion union (previously self-crossing cap loop)
  const breachBase = [
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's0', height: 20 },
    { id: 'sc', kind: 'sketch', profile: 'circle', center: [20, 3], radius: 8 },
    { id: 'c', kind: 'extrude', sketch: 'sc', height: 30, from: -5 },
    { id: 'd', kind: 'difference', target: 'b', tool: 'c' },
  ];
  const breachBrep = outputOf(evaluateCadPart(doc(breachBase)), 'd').brep;
  const volBefore = brepMassProperties(breachBrep, 1).volume;
  const breachCap = outputOf(evaluateCadPart(doc([
    ...breachBase,
    {
      id: 'st', kind: 'sketch', profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [12.5838, 0] },
        { kind: 'arc', start: [12.5838, 0], center: [20, 3], direction: 'ccw' },
        { kind: 'line', start: [27.4162, 0] },
        { kind: 'line', start: [40, 0] },
        { kind: 'line', start: [40, 30] },
        { kind: 'line', start: [0, 30] },
      ].filter((_, idx) => idx !== 1), // line (0,0)->(12.5838,0) via arc start (12.5838,0) -> (27.4162,0)
      plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'e2', kind: 'extrude', sketch: 'st', height: 5 },
    { id: 'u', kind: 'union', target: 'd', tool: 'e2' },
  ])), 'u').brep;
  assertStrictAndStep(breachCap, 'box_cyl_side_breach_top_extrude');
  assert.ok(brepMassProperties(breachCap, 1).volume > volBefore + 100);
});

test('P0-3 Fillet: blind-pocket wall face-loop fillets succeed strict across Extrude Cut and Box+Fillet->Cut', () => {
  const cutBase = [
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's0', height: 20 },
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [10, 8], max: [30, 22], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'c', kind: 'extrude', sketch: 's1', height: 8, from: -8 },
    { id: 'd', kind: 'difference', target: 'b', tool: 'c' },
  ];
  const dBrep = outputOf(evaluateCadPart(doc(cutBase)), 'd').brep;
  for (const side of ['c.side0', 'c.side1', 'c.side2', 'c.side3']) {
    const wallEdges = dBrep.edges.filter(e => e.name.includes(side)).map(e => e.name);
    assert.equal(wallEdges.length, 4);
    const fil = outputOf(evaluateCadPart(doc([
      ...cutBase,
      { id: 'f', kind: 'fillet', target: 'd', edges: wallEdges, radius: 1.5 },
    ])), 'f').brep;
    assertStrictAndStep(fil, `pocket_wall_loop_fillet_${side.replace('.', '_')}`);
  }

  // Multi-stage Box + Fillet -> Extrude Cut -> Pocket-wall face-loop Fillet
  const multiBase = [
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's0', height: 20 },
    { id: 'f0', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 3 },
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [12, 8], max: [28, 22], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'c', kind: 'extrude', sketch: 's1', height: 8, from: -8 },
    { id: 'd', kind: 'difference', target: 'f0', tool: 'c' },
  ];
  const mBrep = outputOf(evaluateCadPart(doc(multiBase)), 'd').brep;
  const mEdges = mBrep.edges.filter(e => e.name.includes('c.side0')).map(e => e.name);
  const mFil = outputOf(evaluateCadPart(doc([
    ...multiBase,
    { id: 'f1', kind: 'fillet', target: 'd', edges: mEdges, radius: 1.5 },
  ])), 'f1').brep;
  assertStrictAndStep(mFil, 'box_fillet_cut_pocket_wall_loop');
});

test('P0-4 Hole: grazing slot-wall hole refuses cleanly instead of emitting self-touching INVALID_BREP', () => {
  const slotBossBase = [
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's0', height: 20 },
    {
      id: 's1', kind: 'sketch', profile: 'loop',
      segments: [
        { kind: 'line', start: [12, 11] },
        { kind: 'arc', start: [28, 11], center: [28, 15], direction: 'ccw' },
        { kind: 'line', start: [28, 19] },
        { kind: 'arc', start: [12, 19], center: [12, 15], direction: 'ccw' },
      ],
      plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'c', kind: 'extrude', sketch: 's1', height: 8 },
    { id: 'u', kind: 'union', target: 'b', tool: 'c' },
  ];

  // R=4 through-hole centered at (20, 15) grazes both raised slot-boss walls y=11 and y=19 tangentially ->
  // must refuse cleanly instead of silently emitting a self-touching INVALID_BREP!
  assert.throws(
    () => evaluateCadPart(doc([
      ...slotBossBase,
      { id: 'h', kind: 'hole', target: 'u', face: 'b.top', center: [20, 15], radius: 4 },
    ])),
    e => e instanceof CadPartError,
  );

  // R=2.5 hole centered at (20, 15) stays cleanly inside the 8 mm slot -> strict valid!
  const goodHole = outputOf(evaluateCadPart(doc([
    ...slotBossBase,
    { id: 'h', kind: 'hole', target: 'u', face: 'b.top', center: [20, 15], radius: 2.5 },
  ])), 'h').brep;
  assertStrictAndStep(goodHole, 'slot_boss_valid_center_hole');
});
