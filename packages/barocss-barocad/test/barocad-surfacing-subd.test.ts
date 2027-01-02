import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateDoc, partBreps } from '@barocss/cad-model/engine';
import { checkNode } from '../../barocss-cad-model/src/chat/features.ts';
import { surfaceLoftNodeProblem } from '../../barocss-cad-model/src/doc/validateFreeformSurface.ts';
import {
  analyzeBarocadAssemblyClearance,
  compileBarocad,
  decompileStudioDocToBarocad,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
} from '../src/index.ts';

test('Wave 5A surfaces & SubD: aerodynamic loft/extrude/revolve/patch/thicken/cap/subd_box assembly, strict B-Rep, LRU parity, and round-trip', () => {
  const meshArea = (mesh: { positions: ArrayLike<number>; indices: ArrayLike<number> }): number => {
    const p = mesh.positions;
    const idx = mesh.indices;
    let sum = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3;
      const b = idx[i + 1] * 3;
      const c = idx[i + 2] * 3;
      const ux = p[b] - p[a]; const uy = p[b + 1] - p[a + 1]; const uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a]; const vy = p[c + 1] - p[a + 1]; const vz = p[c + 2] - p[a + 2];
      sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * 0.5;
    }
    return sum;
  };

  // Flagship Aerodynamic Surfaced Fairing & Organic SubD Pod Assembly
  const aeroSrc = [
    'material aero base="#38bdf8" metalness=0.14 roughness=0.22 clearcoat=0.40',
    'material alloy base="#cbd5e1" metalness=0.90 roughness=0.22',
    'sketch c1 on xy at=[0, 0, 0]:',
    '  circle r=20',
    'sketch c2 on xy at=[0, 0, 20]:',
    '  circle r=14',
    'sketch c3 on xy at=[0, 0, 40]:',
    '  circle r=18',
    'surface_loft fairing from [c1, c2, c3] smooth=true material=aero',
    'thicken fairing t=1.5 dir=out as fairing_solid',
    'sketch arch1 on xy at=[60, 0, 0]:',
    '  path [[-20, 0], [-10, 12], [10, 12], [20, 0]]',
    'sketch arch2 on xy at=[60, 0, 25]:',
    '  path [[-15, 0], [-7, 9], [7, 9], [15, 0]]',
    'surface_loft cowl from [arch1, arch2] smooth=true',
    'thicken cowl t=1.5 dir=both',
    'sketch duct_sk on xy at=[-60, 0, 0]:',
    '  circle r=15',
    'surface_extrude duct from duct_sk depth=30 symmetric=true material=alloy',
    'cap duct as duct_solid',
    'sketch vane_sk on xy at=[-60, 45, 0]:',
    '  path [[-20, 0], [0, 10], [20, 0]]',
    'surface_extrude vane from vane_sk depth=25 draft=3',
    'thicken vane t=2 dir=in',
    'sketch bell_sk on xz at=[0, -60, 0]:',
    '  path [[12, 0], [18, 12], [10, 28]]',
    'surface_revolve bell from bell_sk axis=z angle=360 material=alloy',
    'thicken bell t=1.5 dir=out',
    'sketch half_sk on xz at=[55, -60, 0]:',
    '  path [[12, 0], [16, 20]]',
    'surface_revolve half_bell from half_sk axis=z angle=180',
    'thicken half_bell t=1.5 dir=both',
    'sketch rect_lid_sk on xy at=[-60, -55, 5]:',
    '  rect w=30 h=20',
    'surface_patch flat_lid from rect_lid_sk continuity=C0',
    'sketch dom_lid_sk on xy at=[0, 55, 5]:',
    '  circle r=15',
    'surface_patch dome_lid from dom_lid_sk continuity=G1 bulge=0.35',
    'sketch pat_thick_sk on xy at=[60, 55, 0]:',
    '  rect w=30 h=20',
    'surface_patch curved_plate from pat_thick_sk continuity=C0 bulge=0.25',
    'thicken curved_plate t=2',
    'subd_box pod1 size=[40, 28, 22] divs=1 level=1 at=[-115, 0, 11]',
    'subd_box pod2 size=[40, 28, 22] divs=2 level=2 at=[120, 0, 11] rot=[0, 0, 30] material=aero',
  ].join('\n');

  const res = compileBarocad(aeroSrc);
  assert.equal(res.ok, true, res.ok ? '' : [...res.errors, ...res.kernelErrors].join('; '));
  if (!res.ok) return;
  assert.equal(res.warnings.length, 0, `unexpected warnings: ${res.warnings.join('; ')}`);
  assert.equal(res.kernelErrors.length, 0, `unexpected kernelErrors: ${res.kernelErrors.join('; ')}`);
  assert.equal(res.evalResult.bodies.length, 11);

  const breps = partBreps(res.doc);
  assert.equal(breps.length, 11);
  for (const entry of breps) {
    const chk = checkBrep(entry.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-Rep failed for ${entry.key}: ${chk.issues.join('; ')}`);
  }

  // Quantitative closed-form assertions
  const ductBody = res.evalResult.bodies[2];
  assert.equal(ductBody.topology?.kind, 'solid');
  const expectedCylVol = Math.PI * 15 * 15 * 30;
  assert.ok(Math.abs((ductBody.volume ?? 0) - expectedCylVol) < 2, `duct vol ${ductBody.volume} vs ${expectedCylVol}`);

  const vaneBody = res.evalResult.bodies[3];
  assert.equal(vaneBody.topology?.kind, 'solid');
  assert.ok((vaneBody.volume ?? 0) > 2000 && (vaneBody.volume ?? 0) < 2600, `vane vol ${vaneBody.volume}`);

  const flatLidArea = meshArea(res.evalResult.bodies[6].mesh);
  assert.equal(res.evalResult.bodies[6].topology?.kind, 'sheet');
  assert.ok(Math.abs(flatLidArea - 600) < 0.5, `flat_lid area ${flatLidArea} vs 600`);

  const domeLidArea = meshArea(res.evalResult.bodies[7].mesh);
  assert.equal(res.evalResult.bodies[7].topology?.kind, 'sheet');
  assert.ok(domeLidArea > Math.PI * 15 * 15 + 1, `bulged G1 patch area ${domeLidArea} must exceed flat disk ${Math.PI * 15 * 15}`);

  const curvedPlateVol = res.evalResult.bodies[8].volume ?? 0;
  assert.ok(curvedPlateVol > 1200, `bulged thickened patch volume ${curvedPlateVol} must exceed flat 30*20*2=1200`);

  const pod1 = res.evalResult.bodies[9];
  const pod2 = res.evalResult.bodies[10];
  assert.equal(pod1.topology?.kind, 'solid');
  assert.equal(pod2.topology?.kind, 'solid');
  assert.ok((pod2.volume ?? 0) > (pod1.volume ?? 0), `divs=2 level=2 pod2 (${pod2.volume}) should retain more volume than divs=1 level=1 pod1 (${pod1.volume})`);

  // Decompile -> recompile round-trip parity across all 11 bodies
  const dsl = decompileStudioDocToBarocad(res.doc);
  assert.match(dsl, /surface_loft /);
  assert.match(dsl, /surface_extrude /);
  assert.match(dsl, /surface_revolve /);
  assert.match(dsl, /surface_patch /);
  assert.match(dsl, /thicken /);
  assert.match(dsl, /dir=in\b/);
  assert.doesNotMatch(dsl, /dir=reverse\b/);
  assert.match(dsl, /cap /);
  assert.match(dsl, /subd_box /);
  const rt = compileBarocad(dsl);
  assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  if (rt.ok) {
    assert.equal(rt.evalResult.bodies.length, res.evalResult.bodies.length);
    for (let i = 0; i < res.evalResult.bodies.length; i++) {
      const a = res.evalResult.bodies[i];
      const b = rt.evalResult.bodies[i];
      assert.equal(b.topology?.kind, a.topology?.kind, `round-trip topology mismatch at body ${i}`);
      const dV = Math.abs((a.volume ?? 0) - (b.volume ?? 0));
      const dA = Math.abs(meshArea(a.mesh) - meshArea(b.mesh));
      assert.ok(dV < 1e-2, `round-trip volume drift at body ${i}: ${dV}`);
      assert.ok(dA < 1e-1, `round-trip area drift at body ${i}: ${dA}`);
    }
  }

  // Warm/cold LRU parity on repeated part containing surface_loft (plain number[] sections) + thicken
  const twinSurface = compileBarocad([
    'part wing:',
    '  sketch s_a on xy at=[0, 0, 0]:',
    '    circle r=12',
    '  sketch s_b on xy at=[0, 0, 20]:',
    '    circle r=8',
    '  surface_loft shell_w from [s_a, s_b] smooth=true',
    '  thicken shell_w t=1.2 dir=out',
    'repeat 2 linear step=[40, 0, 0]:',
    '  place wing as w',
  ].join('\n'));
  assert.equal(twinSurface.ok, true, twinSurface.ok ? '' : twinSurface.errors.join('; '));
  if (twinSurface.ok) {
    assert.equal(twinSurface.evalResult.bodies.length, 2);
    const vA = twinSurface.evalResult.bodies[0].volume ?? 0;
    const vB = twinSurface.evalResult.bodies[1].volume ?? 0;
    assert.ok(vA > 100 && Math.abs(vA - vB) < 1e-3, `twin surface_loft LRU mismatch: ${vA} vs ${vB}`);
  }
  // Valid 4-station closed torus-ring surface_loft (sections rotated 90 deg around ring loop, matching #2379 / #6581).
  const closedLoft = compileBarocad([
    'sketch l1 on xz at=[30, 0, 0]:',
    '  rect w=10 h=10',
    'sketch l2 on yz at=[0, 30, 0]:',
    '  rect w=10 h=10',
    'sketch l3 on xz at=[-30, 0, 0]:',
    '  rect w=10 h=10',
    'sketch l4 on yz at=[0, -30, 0]:',
    '  rect w=10 h=10',
    'surface_loft ring_s from [l1, l2, l3, l4] smooth=true closed=true',
  ].join('\n'));
  assert.equal(closedLoft.ok, true, closedLoft.ok ? '' : closedLoft.errors.join('; '));
  if (closedLoft.ok) {
    assert.equal(checkBrep(partBreps(closedLoft.doc)[0].brep, { strict: true }).valid, true);
  }
  // Collinear coaxial XY rectangles looped back on themselves have zero enclosed signed volume and must be refused (#6581, #6765).
  const foldedZeroVolLoft = compileBarocad([
    'sketch l1 on xy at=[0, 0, 0]:',
    '  rect w=20 h=10',
    'sketch l2 on xy at=[0, 0, 15]:',
    '  rect w=20 h=10',
    'sketch l3 on xy at=[0, 0, 30]:',
    '  rect w=20 h=10',
    'surface_loft ring_fold from [l1, l2, l3] smooth=true closed=true',
  ].join('\n'));
  assert.equal(foldedZeroVolLoft.ok, false);
  if (!foldedZeroVolLoft.ok) {
    assert.match(foldedZeroVolLoft.errors.join('; '), /SELF_INTERSECTION/);
  }

  // #5628: (1) subd_box level=3 (steps=3) convergence, strict B-Rep, and exact round-trip
  const pod3Res = compileBarocad('subd_box pod3 size=[40, 28, 22] divs=1 level=3');
  assert.equal(pod3Res.ok, true, pod3Res.ok ? '' : [...pod3Res.errors, ...pod3Res.kernelErrors].join('; '));
  if (pod3Res.ok) {
    const pod3Body = pod3Res.evalResult.bodies[0];
    const pod3Brep = partBreps(pod3Res.doc)[0].brep;
    assert.equal(pod3Body.subd?.steps, 3);
    assert.equal(checkBrep(pod3Brep, { strict: true }).valid, true);
    assert.ok(pod3Brep.faces.length > 67, `expected > 67 packed B-Rep faces at level=3, got ${pod3Brep.faces.length}`);
    assert.ok((pod3Body.subd?.maxDeviation ?? Infinity) < 1e-3, `expected level=3 maxDev < 1e-3, got ${pod3Body.subd?.maxDeviation}`);
    const pod3Dsl = decompileStudioDocToBarocad(pod3Res.doc);
    assert.match(pod3Dsl, /\blevel=3\b/);
    const pod3Rt = compileBarocad(pod3Dsl);
    assert.equal(pod3Rt.ok, true, pod3Rt.ok ? '' : pod3Rt.errors.join('; '));
    if (pod3Rt.ok) {
      assert.equal(pod3Rt.evalResult.bodies[0].subd?.steps, 3);
      assert.ok(Math.abs((pod3Rt.evalResult.bodies[0].volume ?? 0) - (pod3Body.volume ?? 0)) < 1e-6);
    }
  }

  // #5628: (2) smooth=true rect -> circle -> rect surface_loft thicken across dir=out/in/both + tilted frame + round-trip
  const rectCircVols: Record<string, number> = {};
  for (const dir of ['out', 'in', 'both'] as const) {
    const loftSrc = [
      'sketch r1 on xy at=[0, 0, 0]:',
      '  rect w=40 h=24',
      'sketch c1 on xy at=[0, 0, 20]:',
      '  circle r=18',
      'sketch r2 on xy at=[0, 0, 40]:',
      '  rect w=40 h=24',
      'surface_loft fairing from [r1, c1, r2] smooth=true',
      `thicken fairing t=1.5 dir=${dir}`,
    ].join('\n');
    const lRes = compileBarocad(loftSrc);
    assert.equal(lRes.ok, true, `rect-circle loft dir=${dir} failed: ${lRes.ok ? '' : [...lRes.errors, ...lRes.kernelErrors].join('; ')}`);
    if (!lRes.ok) continue;
    assert.equal(lRes.kernelErrors.length, 0);
    const lBrep = partBreps(lRes.doc)[0].brep;
    assert.equal(checkBrep(lBrep, { strict: true }).valid, true);
    const vol = lRes.evalResult.bodies[0].volume ?? 0;
    rectCircVols[dir] = vol;
    const lDsl = decompileStudioDocToBarocad(lRes.doc);
    const lRt = compileBarocad(lDsl);
    assert.equal(lRt.ok, true, `rect-circle loft dir=${dir} round-trip failed: ${lRt.ok ? '' : lRt.errors.join('; ')}`);
    if (lRt.ok) {
      assert.ok(Math.abs((lRt.evalResult.bodies[0].volume ?? 0) - vol) < 1e-4, `dir=${dir} round-trip vol drift`);
    }
  }
  assert.ok(rectCircVols.out > rectCircVols.both && rectCircVols.both > rectCircVols.in, `expected out > both > in, got ${JSON.stringify(rectCircVols)}`);

  // Off-origin & tilted orientation + thin 0.01 mm offset (previously folded triangle #303 at t=0.01 mm!)
  const tiltedLoft = compileBarocad([
    'sketch r1 on xy at=[50, -30, 10] rot=[15, -20, 30]:',
    '  rect w=40 h=24',
    'sketch c1 on xy at=[50, -30, 30] rot=[15, -20, 30]:',
    '  circle r=18',
    'sketch r2 on xy at=[50, -30, 50] rot=[15, -20, 30]:',
    '  rect w=40 h=24',
    'surface_loft fairing from [r1, c1, r2] smooth=true',
    'thicken fairing t=1.5 dir=out',
  ].join('\n'));
  assert.equal(tiltedLoft.ok, true, tiltedLoft.ok ? '' : [...tiltedLoft.errors, ...tiltedLoft.kernelErrors].join('; '));
  if (tiltedLoft.ok) {
    assert.equal(checkBrep(partBreps(tiltedLoft.doc)[0].brep, { strict: true }).valid, true);
  }
  // Genuine excessive offset exceeding minimum curvature radius must still be refused!
  const excessLoft = compileBarocad([
    'sketch r1 on xy at=[0, 0, 0]:',
    '  rect w=40 h=20',
    'sketch c1 on xy at=[0, 0, 20]:',
    '  circle r=14',
    'sketch r2 on xy at=[0, 0, 40]:',
    '  rect w=40 h=20',
    'surface_loft fairing from [r1, c1, r2] smooth=true',
    'thicken fairing t=1.5 dir=out',
  ].join('\n'));
  assert.equal(excessLoft.ok, false);
  assert.match(excessLoft.kernelErrors.join('\n'), /OFFSET_FOLDS/);
});

test('#5652: surface_revolve + thicken stays analytic without face explosion and frame round miter stays fast', () => {
  // 1. 360-deg sharp C0 two-segment revolve + thicken (was 3,072 faces / 4,608 edges / ~5.0s)
  const r360 = compileBarocad([
    'sketch s1 on xz:',
    '  path [[15,0],[25,10],[20,30]]',
    'surface_revolve sr from s1 axis=z angle=360',
    'thicken sr t=2 dir=out',
  ].join('\n'));
  assert.equal(r360.ok, true, r360.ok ? '' : r360.errors.join('; '));
  if (r360.ok) {
    const breps = partBreps(r360.doc);
    assert.equal(breps.length, 1);
    assert.ok(breps[0].brep.faces.length <= 24, `expected <= 24 faces, got ${breps[0].brep.faces.length}`);
    assert.ok(breps[0].brep.edges.length <= 48, `expected <= 48 edges, got ${breps[0].brep.edges.length}`);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
    const vol = breps[0].brep.faces.length ? r360.evalResult!.bodies[0].volume! : 0;
    assert.ok(Math.abs(vol - 8668.9324) / 8668.9324 < 1e-4, `360 vol=${vol}`);
  }

  // 2. 180-deg sharp C0 revolve + thicken dir=in (was 1,628 faces / 2,442 edges)
  const r180 = compileBarocad([
    'sketch s1 on xz:',
    '  path [[15,0],[25,10],[20,30]]',
    'surface_revolve sr from s1 axis=z angle=180',
    'thicken sr t=2 dir=in',
  ].join('\n'));
  assert.equal(r180.ok, true, r180.ok ? '' : r180.errors.join('; '));
  if (r180.ok) {
    const breps = partBreps(r180.doc);
    assert.equal(breps.length, 1);
    assert.ok(breps[0].brep.faces.length <= 16, `expected <= 16 faces, got ${breps[0].brep.faces.length}`);
    assert.ok(breps[0].brep.edges.length <= 32, `expected <= 32 edges, got ${breps[0].brep.edges.length}`);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
    const vol = r180.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(vol - 5067.2052) / 5067.2052 < 1e-4, `180 vol=${vol}`);
  }

  // 3. Closed corner_r=3 polygon revolve + thicken (was 10,790 faces / 16,238 edges / ~5.3s)
  const rCorner = compileBarocad([
    'sketch prof on xz:',
    '  polygon [[12, 0], [22, 12], [22, 28], [14, 40]] corner_r=3',
    'surface_revolve shell_rev from prof axis=z angle=360',
    'thicken shell_rev t=2 dir=out as rev_solid',
  ].join('\n'));
  assert.equal(rCorner.ok, true, rCorner.ok ? '' : rCorner.errors.join('; '));
  if (rCorner.ok) {
    const breps = partBreps(rCorner.doc);
    assert.equal(breps.length, 1);
    assert.equal(breps[0].brep.faces.length, 40);
    assert.equal(breps[0].brep.edges.length, 80);
    assert.equal(breps[0].brep.shells.length, 2);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
    const vol = rCorner.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(vol - 12576.5065) / 12576.5065 < 1e-4, `corner_r vol=${vol}`);
  }

  // 4. Round tube frame open miter + end caps stays fast and valid
  const t0 = performance.now();
  const rFrame = compileBarocad([
    'frame f2 path=[[0,0,0],[300,0,0],[300,200,150]] profile=round od=32 wall=2.5 corner=miter',
    'end_cap c1 on f2 member=0 end=start fit=inset t=3',
    'end_cap c2 on f2 member=1 end=end fit=over t=3',
  ].join('\n'));
  const elapsedMs = performance.now() - t0;
  assert.equal(rFrame.ok, true, rFrame.ok ? '' : rFrame.errors.join('; '));
  if (rFrame.ok) {
    const breps = partBreps(rFrame.doc);
    assert.equal(breps.length, 4);
    assert.equal(breps.reduce((s, b) => s + b.brep.faces.length, 0), 20);
    assert.equal(breps.every((b) => checkBrep(b.brep, { strict: true }).valid), true);
    const vol = rFrame.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(vol - 131561.261) / 131561.261 < 1e-4, `frame vol=${vol}`);
    assert.ok(elapsedMs < 3000, `frame round miter too slow: ${elapsedMs.toFixed(1)} ms`);
  }
});

test('#5687: circle surface_sweep + thicken keeps 16 exact B-Rep faces (no 1,388-face fallback), round-trips, and enforces OFFSET_FOLDS', () => {
  for (const dir of ['out', 'in', 'both'] as const) {
    const src = [
      'sketch ss_prof on xy:',
      '  circle r=12 cx=0 cy=0',
      'surface_sweep ssw profile=ss_prof path=[[0,0,0],[0,0,35],[20,0,70]] orientation=perpendicular twist=45 scale=0.75',
      `thicken ssw t=2 dir=${dir} as ssw_solid`,
    ].join('\n');
    const t0 = performance.now();
    const compiled = compileBarocad(src);
    const elapsedMs = performance.now() - t0;
    assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
    assert.ok(elapsedMs < 2000, `dir=${dir} too slow: ${elapsedMs.toFixed(1)} ms`);
    if (compiled.ok) {
      const breps = partBreps(compiled.doc);
      assert.equal(breps.length, 1);
      const b = breps[0].brep;
      assert.equal(b.source?.family, 'thicken');
      assert.equal(b.faces.length, 16, `dir=${dir} expected 16 faces, got ${b.faces.length}`);
      assert.equal(b.edges.length, 32);
      assert.equal(b.vertices.length, 16);
      assert.equal(checkBrep(b, { strict: true }).valid, true);
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
    assert.equal(v.ok, true, `dir=${dir} verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `dir=${dir} rtErr=${v.roundTripVolRelErr}`);
  }

  // Straight tube closed-form volume and slot regression (24 faces)
  const straightCases: readonly [string, string, number, number][] = [
    [
      'straight_out',
      'sketch p on xy:\n  circle r=12\nsurface_sweep s profile=p path=[[0,0,0],[0,0,50]] orientation=perpendicular\nthicken s t=2 dir=out as out',
      16,
      Math.PI * (14 * 14 - 12 * 12) * 50,
    ],
    [
      'straight_in',
      'sketch p on xy:\n  circle r=12\nsurface_sweep s profile=p path=[[0,0,0],[0,0,50]] orientation=perpendicular\nthicken s t=2 dir=in as inn',
      16,
      Math.PI * (12 * 12 - 10 * 10) * 50,
    ],
    [
      'slot_regression',
      'sketch p on xy:\n  slot w=20 h=10\nsurface_sweep s profile=p path=[[0,0,0],[0,0,35],[20,0,70]] orientation=perpendicular twist=45 scale=0.75\nthicken s t=2 dir=out as out',
      24,
      0,
    ],
  ];
  for (const [label, src, expectedFaces, expectedVol] of straightCases) {
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true, `${label}: ${compiled.ok ? '' : compiled.errors.join('; ')}`);
    if (!compiled.ok) continue;
    const b = partBreps(compiled.doc)[0].brep;
    assert.equal(b.source?.family, 'thicken', label);
    assert.equal(b.faces.length, expectedFaces, label);
    assert.equal(checkBrep(b, { strict: true }).valid, true, label);
    if (expectedVol > 0) {
      const vol = compiled.evalResult!.bodies[0].volume!;
      assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-4, `${label} vol=${vol} vs ${expectedVol}`);
    }
  }

  // Tilted off-origin sketch frame still emits 16 exact faces and passes round-trip
  const tiltedSrc = [
    'sketch ss_prof on yz at=[10,20,30]:',
    '  circle r=10 cx=3 cy=-2',
    'surface_sweep ssw profile=ss_prof path=[[10,20,30],[45,20,30],[70,35,30]] orientation=perpendicular twist=-45 scale=0.8',
    'thicken ssw t=1.5 dir=out as ssw_solid',
  ].join('\n');
  const tilted = compileBarocad(tiltedSrc);
  assert.equal(tilted.ok, true, tilted.ok ? '' : tilted.errors.join('; '));
  if (tilted.ok) {
    const b = partBreps(tilted.doc)[0].brep;
    assert.equal(b.source?.family, 'thicken');
    assert.equal(b.faces.length, 16);
    assert.equal(checkBrep(b, { strict: true }).valid, true);
  }

  // OFFSET_FOLDS refusals when inward thicken reaches/crosses tube center (r * scale = 9.0)
  for (const [t, dir] of [[10, 'in'], [9.1, 'in'], [19, 'both']] as const) {
    const foldSrc = [
      'sketch ss_prof on xy:',
      '  circle r=12 cx=0 cy=0',
      'surface_sweep ssw profile=ss_prof path=[[0,0,0],[0,0,35],[20,0,70]] orientation=perpendicular twist=45 scale=0.75',
      `thicken ssw t=${t} dir=${dir} as ssw_solid`,
    ].join('\n');
    const r = compileBarocad(foldSrc);
    assert.equal(r.ok, false, `expected OFFSET_FOLDS refusal for t=${t} dir=${dir}`);
    if (!r.ok) {
      assert.match(r.errors.join(' '), /OFFSET_FOLDS/);
    }
  }
});

test('#5697: surface_sweep preserves path corner_r and open spline closed=false with lossless round-trip and distinct slice cache keys', () => {
  const repro1 = [
    'sketch prof on yz:',
    '  circle r=5',
    'sketch rail on xy:',
    '  path [[0,0],[60,0],[60,60]] corner_r=25',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=1 dir=out as tube_solid',
  ].join('\n');
  const repro2 = [
    'sketch prof on yz:',
    '  circle r=4',
    'sketch rail on xy:',
    '  spline [[0,0],[50,5],[100,0]] closed=false',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=1 dir=out as tube_solid',
  ].join('\n');
  const multiBend = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail on xy:',
    '  path [[0,0],[50,0],[50,50],[100,50]] corner_r=15',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=0.8 dir=out as tube_solid',
  ].join('\n');
  const sCurve = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail on xy:',
    '  spline [[0,0],[30,15],[60,-15],[90,0]] closed=false',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=0.8 dir=out as tube_solid',
  ].join('\n');
  const zeroStraight = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail on xy:',
    '  path [[0,0],[25,0],[25,25]] corner_r=25',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=0.8 dir=out as tube_solid',
  ].join('\n');

  const c1 = compileBarocad(repro1);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (c1.ok) {
    const b1 = partBreps(c1.doc)[0].brep;
    assert.equal(b1.source?.family, 'thicken');
    assert.equal(b1.faces.length, 16);
    assert.equal(checkBrep(b1, { strict: true }).valid, true);
    const bounds1 = c1.evalResult!.bodies[0].mesh.bounds;
    assert.ok(bounds1.min[0] >= -0.05 && bounds1.max[0] <= 66.05, `repro1 x bounds=${bounds1.min[0]}..${bounds1.max[0]}`);
    assert.ok(bounds1.min[1] >= -6.05 && bounds1.max[1] <= 60.05, `repro1 y bounds=${bounds1.min[1]}..${bounds1.max[1]}`);
    assert.ok(bounds1.min[2] >= -6.05 && bounds1.max[2] <= 6.05, `repro1 z bounds=${bounds1.min[2]}..${bounds1.max[2]}`);
    const expectedR1 = Math.PI * (6 * 6 - 5 * 5) * (35 + (25 * Math.PI) / 2 + 35);
    const vol1 = c1.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(vol1 - expectedR1) / expectedR1 < 2e-3, `repro1 vol=${vol1} vs ${expectedR1}`);
    const d1 = decompileStudioDocToBarocad(c1.doc);
    assert.match(d1, /corner_r=25/);
  }
  const v1 = verifyBarocadScript(repro1, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
  assert.equal(v1.ok, true, v1.errors.join('; '));
  assert.ok((v1.roundTripVolRelErr ?? Infinity) <= 1e-6, `repro1 rtErr=${v1.roundTripVolRelErr}`);

  // Run repro2 immediately after repro1 in the same process to ensure sliceEvalCache tracks surface-sweep profile/path refs
  const c2 = compileBarocad(repro2);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (c2.ok) {
    const b2 = partBreps(c2.doc)[0].brep;
    assert.equal(b2.source?.family, 'thicken');
    assert.equal(b2.faces.length, 16);
    assert.equal(checkBrep(b2, { strict: true }).valid, true);
    const vol2 = c2.evalResult!.bodies[0].volume!;
    assert.ok(vol2 > 2600 && vol2 < 3050, `repro2 stale cache or bad vol=${vol2}`);
    const d2 = decompileStudioDocToBarocad(c2.doc);
    assert.match(d2, /spline \[\[0, 0\], \[50, 5\], \[100, 0\]\] closed=false/);
  }
  const v2 = verifyBarocadScript(repro2, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
  assert.equal(v2.ok, true, v2.errors.join('; '));
  assert.ok((v2.roundTripVolRelErr ?? Infinity) <= 1e-6, `repro2 rtErr=${v2.roundTripVolRelErr}`);

  // Multi-bend corner_r, S-curve open spline, and zero-remaining-straight corner_r (single arc)
  for (const [label, src, expectedVol, volRelTol, mustMatch] of [
    // surface-sweep fits one continuous smooth loft across the 5-segment multi-bend chain (~0.5% vs exact piecewise arc length)
    ['multi_bend', multiBend, Math.PI * (3.8 * 3.8 - 3 * 3) * (35 + 15 * Math.PI / 2 + 20 + 15 * Math.PI / 2 + 35), 1e-2, /corner_r=15/],
    ['s_curve', sCurve, null, 0, /spline \[\[0, 0\], \[30, 15\], \[60, -15\], \[90, 0\]\] closed=false/],
    ['zero_straight', zeroStraight, Math.PI * (3.8 * 3.8 - 3 * 3) * (25 * Math.PI / 2), 1e-4, /corner_r=25/],
  ] as const) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `${label}: ${c.ok ? '' : c.errors.join('; ')}`);
    if (c.ok) {
      const b = partBreps(c.doc)[0].brep;
      assert.equal(b.source?.family, 'thicken', label);
      assert.equal(b.faces.length, 16, label);
      assert.equal(checkBrep(b, { strict: true }).valid, true, label);
      assert.match(decompileStudioDocToBarocad(c.doc), mustMatch, label);
      if (expectedVol !== null) {
        const vol = c.evalResult!.bodies[0].volume!;
        assert.ok(Math.abs(vol - expectedVol) / expectedVol < volRelTol, `${label} vol=${vol} vs ${expectedVol}`);
      }
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
    assert.equal(v.ok, true, `${label}: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `${label} rtErr=${v.roundTripVolRelErr}`);
  }

  // Refusals: oversized corner_r and 180-degree hairpin reversal
  const tooBig = compileBarocad([
    'sketch prof on yz:\n  circle r=4',
    'sketch rail on xy:\n  path [[0,0],[30,0],[30,30]] corner_r=35',
    'surface_sweep tube_surf profile=prof path=rail',
  ].join('\n'));
  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) assert.match(tooBig.errors.join(' '), /too large/);

  const hairpin = compileBarocad([
    'sketch prof on yz:\n  circle r=4',
    'sketch rail on xy:\n  path [[0,0],[60,0],[0,0]] corner_r=5',
    'surface_sweep tube_surf profile=prof path=rail',
  ].join('\n'));
  assert.equal(hairpin.ok, false);
  if (!hairpin.ok) assert.match(hairpin.errors.join(' '), /hairpin/i);
});

test('Wave 6D-2 Class-A surfacing DSL: sew, offset_surface, trim_surface, blend_surface, and network_surface compile strictBrep and round-trip losslessly', () => {
  // 1. offset_surface (non-consuming) -> sew all 6 faces into a watertight 40x30x20 closed solid (exact 24000 mm^3)
  const sewSolidSrc = `
box ref_b size=[40, 30, 20] at=[0, 0, 10]
offset_surface ref_b face=top d=0 as f_top
offset_surface ref_b face=bottom d=0 as f_bot
offset_surface ref_b face=front d=0 as f_front
offset_surface ref_b face=back d=0 as f_back
offset_surface ref_b face=left d=0 as f_left
offset_surface ref_b face=right d=0 as f_right
sew sewn_box from [f_top, f_bot, f_front, f_back, f_left, f_right] tol=0.01
`.trim();
  const cSew = compileBarocad(sewSolidSrc);
  assert.equal(cSew.ok, true, cSew.ok ? '' : cSew.errors.join('; '));
  if (cSew.ok) {
    const sewnBody = cSew.evalResult!.bodies.find((b) => b.mesh.bounds.max[2] - b.mesh.bounds.min[2] > 19.9 && b.key !== cSew.evalResult!.bodies[0].key);
    assert.ok(sewnBody && sewnBody.volume !== null, 'expected watertight sewn_box body');
    assert.ok(Math.abs(sewnBody!.volume! - 24000) / 24000 < 1e-6, `sewn_box vol=${sewnBody!.volume}`);
    const sewnBrep = partBreps(cSew.doc).find((e) => e.brep.source?.family === 'sew');
    assert.ok(sewnBrep, 'expected sew B-Rep');
    assert.equal(sewnBrep!.brep.bodies[0].kind, 'solid');
    assert.equal(sewnBrep!.brep.shells[0].closed, true);
    assert.equal(sewnBrep!.brep.faces.length, 6);
    assert.equal(checkBrep(sewnBrep!.brep, { strict: true }).valid, true);
  }
  const vSew = verifyBarocadScript(sewSolidSrc, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
  assert.equal(vSew.ok, true, vSew.errors.join('; '));
  assert.ok((vSew.roundTripVolRelErr ?? Infinity) <= 1e-6, `sew rtErr=${vSew.roundTripVolRelErr}`);

  // 2. Open sheet sew (open=true) + non-zero offset_surface + flip=true + default all-faces offset
  const sewOpenSrc = `
box ref_b size=[30, 20, 10]
offset_surface ref_b face=top d=0 as s1
offset_surface ref_b face=front d=0 as s2
sew corner_sheet from [s1, s2] tol=0.01 open=true
offset_surface corner_sheet d=2 as corner_off
offset_surface corner_sheet d=2 flip=true as corner_in
`.trim();
  const cOpen = compileBarocad(sewOpenSrc);
  assert.equal(cOpen.ok, true, cOpen.ok ? '' : cOpen.errors.join('; '));
  if (cOpen.ok) {
    const breps = partBreps(cOpen.doc);
    const openSew = breps.find((e) => e.brep.source?.family === 'sew');
    assert.ok(openSew && openSew.brep.bodies[0].kind === 'sheet' && openSew.brep.shells[0].closed === false);
    assert.equal(checkBrep(openSew!.brep, { strict: true }).valid, true);
    const offBody = cOpen.evalResult!.bodies.find((b) => Math.abs(b.mesh.bounds.max[2] - 7) < 1e-3 && Math.abs(b.mesh.bounds.max[0] - 17) < 1e-3);
    const inBody = cOpen.evalResult!.bodies.find((b) => b.key !== cOpen.evalResult!.bodies[0].key && b.key !== offBody?.key && b.mesh.faces.some((f) => f.exact?.kind === 'plane' && Math.abs(f.exact.n[2]) > 0.99 && Math.abs(f.exact.o[2] - 3) < 1e-3));
    assert.ok(offBody, 'expected +2 mm offset sheet reaching z=7, x=17');
    assert.ok(inBody, 'expected flipped -2 mm offset sheet with top plane at z=3');
  }
  const vOpen = verifyBarocadScript(sewOpenSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vOpen.ok, true, vOpen.errors.join('; '));

  // 3. trim_surface with plane, tilted normal, and body tool (positive, negative)
  const trimSrc = `
box src_b size=[60, 40, 20] at=[0, 0, 10]
offset_surface src_b face=top d=0 as sheet_pos
offset_surface src_b face=top d=0 as sheet_neg
offset_surface src_b face=top d=0 as sheet_tilt
trim_surface sheet_pos plane=yz at=10 keep=positive
trim_surface sheet_neg plane=yz at=10 keep=negative
trim_surface sheet_tilt normal=[1, 1, 0] origin=[0, 0, 20] keep=positive
box cut_b size=[20, 60, 40] at=[0, 0, 10]
offset_surface src_b face=top d=0 as sheet_tool
trim_surface sheet_tool tool=cut_b keep=outside
`.trim();
  const cTrim = compileBarocad(trimSrc);
  assert.equal(cTrim.ok, true, cTrim.ok ? '' : cTrim.errors.join('; '));
  if (cTrim.ok) {
    const pos = cTrim.evalResult!.bodies.find((b) => Math.abs(b.mesh.bounds.min[0] - 10) < 1e-2 && Math.abs(b.mesh.bounds.max[0] - 30) < 1e-2);
    const neg = cTrim.evalResult!.bodies.find((b) => Math.abs(b.mesh.bounds.min[0] + 30) < 1e-2 && Math.abs(b.mesh.bounds.max[0] - 10) < 1e-2);
    assert.ok(pos, 'expected positive trimmed sheet spanning x=[10,30]');
    assert.ok(neg, 'expected negative trimmed sheet spanning x=[-30,10]');
    for (const e of partBreps(cTrim.doc)) {
      assert.equal(checkBrep(e.brep, { strict: true }).valid, true);
    }
  }
  const vTrim = verifyBarocadScript(trimSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vTrim.ok, true, vTrim.errors.join('; '));

  // 4. blend_surface (g0, g1, g2 with bulge1/bulge2) + sew into continuous open sheet
  const blendSrc = `
box left_b size=[20, 30, 10] at=[-20, 0, 0]
box right_b size=[20, 30, 10] at=[20, 0, 0]
offset_surface left_b face=top d=0 as s_left
offset_surface right_b face=top d=0 as s_right
blend_surface br_g0 a=s_left edges_a=front b=s_right edges_b=back continuity=g0
blend_surface br_g1 a=s_left edges_a=front b=s_right edges_b=back continuity=g1 bulge1=1.2 bulge2=0.8
blend_surface br_g2 a=s_left edges_a=front b=s_right edges_b=back continuity=g2 bulge1=1.1 bulge2=0.9
sew hood_strip from [s_left, br_g2, s_right] tol=0.05 open=true
`.trim();
  const cBlend = compileBarocad(blendSrc);
  assert.equal(cBlend.ok, true, cBlend.ok ? '' : cBlend.errors.join('; '));
  if (cBlend.ok) {
    const hood = partBreps(cBlend.doc).find((e) => e.brep.source?.family === 'sew');
    assert.ok(hood && hood.brep.bodies[0].kind === 'sheet' && hood.brep.faces.length === 3);
    assert.equal(checkBrep(hood!.brep, { strict: true }).valid, true);
    for (const e of partBreps(cBlend.doc)) {
      assert.equal(checkBrep(e.brep, { strict: true }).valid, true);
    }
  }
  const vBlend = verifyBarocadScript(blendSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vBlend.ok, true, vBlend.errors.join('; '));

  // 5. network_surface (parametric smooth + ruled + flip signed normal + thicken to solid)
  const netSrc = `
network_surface net_up width=80 depth=60 u_crown=12 v_crown=8 center_h=18 twist=10 u_samples=13 v_samples=13
network_surface net_dn width=80 depth=60 u_crown=12 v_crown=8 center_h=18 twist=10 flip=true
network_surface net_ruled width=60 depth=40 u_crown=6 v_crown=4 center_h=10 mode=ruled
network_surface net_solid width=50 depth=40 u_crown=8 v_crown=6 center_h=12
thicken net_solid t=2 dir=out
`.trim();
  const cNet = compileBarocad(netSrc);
  assert.equal(cNet.ok, true, cNet.ok ? '' : cNet.errors.join('; '));
  if (cNet.ok) {
    const upBody = cNet.evalResult!.bodies[0];
    const dnBody = cNet.evalResult!.bodies[1];
    const upNz = upBody.mesh.faces[0].normal[2];
    const dnNz = dnBody.mesh.faces[0].normal[2];
    // Signed normal check (no Math.abs): flip=true must invert orientation strictly
    assert.ok(upNz > 0.5 && dnNz < -0.5, `expected opposite signed Z normals, got up=${upNz}, dn=${dnNz}`);
    const solid = cNet.evalResult!.bodies[3];
    assert.ok(solid.volume !== null && solid.volume > 3500 && solid.volume < 5500, `net_solid vol=${solid.volume}`);
    for (const e of partBreps(cNet.doc)) {
      assert.equal(checkBrep(e.brep, { strict: true }).valid, true);
    }
  }
  const vNet = verifyBarocadScript(netSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vNet.ok, true, vNet.errors.join('; '));
  assert.ok((vNet.roundTripVolRelErr ?? Infinity) <= 1e-6, `net rtErr=${vNet.roundTripVolRelErr}`);

  // 6. Non-convex L-shape profile offset_surface + round-trip
  const lOffsetSrc = `
sketch l_sk on xy:
  polygon [[0, 0], [40, 0], [40, 12], [12, 12], [12, 36], [0, 36]]
extrude l_body from l_sk depth=10
offset_surface l_body face=top d=4 as l_top_off
`.trim();
  const vL = verifyBarocadScript(lOffsetSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vL.ok, true, vL.errors.join('; '));

  // 7. network_surface u_sides / v_sides boundary mode from an existing 4-sided sheet
  const seed = compileBarocad('box nb size=[40, 30, 10]\noffset_surface nb face=top d=0 as ns');
  assert.equal(seed.ok, true);
  if (seed.ok) {
    const nsBrep = partBreps(seed.doc).find((e) => e.brep.source?.family === 'offset-surface')!.brep;
    const edgeNames = nsBrep.edges.map((e) => e.name).filter((n): n is string => Boolean(n));
    assert.equal(edgeNames.length, 4, `expected 4 boundary edges, got ${edgeNames.length}`);
    // Opposite pairs: classify by midpoint X/Y span
    const verts = new Map(nsBrep.vertices.map((v) => [v.id, v.point]));
    const uEdges: string[] = [];
    const vEdges: string[] = [];
    for (const e of nsBrep.edges) {
      const p0 = verts.get(e.vertices[0])!;
      const p1 = verts.get(e.vertices[1])!;
      if (Math.abs(p1[0] - p0[0]) > Math.abs(p1[1] - p0[1])) uEdges.push(e.name!);
      else vEdges.push(e.name!);
    }
    const sidesSrc = [
      'box nb size=[40, 30, 10]',
      'offset_surface nb face=top d=0 as ns',
      `network_surface patch_net u_sides=[ns:${JSON.stringify(uEdges[0])}, ns:${JSON.stringify(uEdges[1])}] v_sides=[ns:${JSON.stringify(vEdges[0])}, ns:${JSON.stringify(vEdges[1])}] tol=0.5`,
    ].join('\n');
    const vSides = verifyBarocadScript(sidesSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vSides.ok, true, vSides.errors.join('; '));
  }

  // 8. Non-consuming offset_surface with alias + downstream transform on source preserves 1:1 doc.bodies/evalBodies parity
  const nonConsumingSrc = `
box b size=[30, 20, 10]
offset_surface b face=top d=2 as b_top
transform b at=[10, 20, 30] rot=[0, 0, 45]
`.trim();
  const cNc = compileBarocad(nonConsumingSrc);
  assert.equal(cNc.ok, true, cNc.ok ? '' : cNc.errors.join('; '));
  if (cNc.ok) {
    assert.equal(Object.keys(cNc.doc.bodies ?? {}).length, cNc.evalResult!.bodies.length);
  }
  const vNc = verifyBarocadScript(nonConsumingSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vNc.ok, true, vNc.errors.join('; '));

  // 9. blend_surface exercising flip_a, flip_b, and reverse flags on curved circular sheets with strictBrep & lossless decompile round-trip
  const blendFlagsSrc = `
sketch k1 on xy:
  circle r=12
sketch k2 on xy at=[0, 0, 20]:
  circle r=10
surface_extrude s1 from k1 depth=5
surface_extrude s2 from k2 depth=5
blend_surface br_flags a=s1 edges_a=top b=s2 edges_b=bottom continuity=g1 flip_a=true flip_b=true reverse=true
`.trim();
  const cBf = compileBarocad(blendFlagsSrc);
  assert.equal(cBf.ok, true, cBf.ok ? '' : cBf.errors.join('; '));
  if (cBf.ok) {
    const decompBf = decompileStudioDocToBarocad(cBf.doc);
    assert.match(decompBf, /blend_surface\s+br_flags\b.*flip_a=true\b.*flip_b=true\b.*reverse=true/);
    for (const e of partBreps(cBf.doc)) {
      assert.equal(checkBrep(e.brep, { strict: true }).valid, true);
    }
  }
  const vBf = verifyBarocadScript(blendFlagsSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vBf.ok, true, vBf.errors.join('; '));
});

test('Wave 6E Class-A 3D curve-network surface, split_face, and paint_face round-trip', () => {
  // 1. Inline 3D curve network + thicken (watertight solid round-trip)
  const netInline = [
    'network_surface hood u_curves=[[[0, -25, 0], [30, -25, 8], [60, -25, 2]], [[0, 25, 0], [30, 25, 8], [60, 25, 2]]] v_curves=[[[0, -25, 0], [0, 0, 6], [0, 25, 0]], [[60, -25, 2], [60, 0, 9], [60, 25, 2]]]',
    'thicken hood t=2 dir=both as hood_solid',
  ].join('\n');
  const netInlineRT = verifyBarocadScript(netInline, { strictBrep: true, checkRoundTrip: true });
  assert.equal(netInlineRT.ok, true, `netInline verify failed: ${netInlineRT.errors.join('; ')}`);
  assert.ok((netInlineRT.roundTripVolRelErr ?? 1) <= 1e-6);

  // 2. Open multi-span spline + smooth path sketch refs (preserves exact nurbs(...) knots on round-trip)
  const netSpline = [
    'sketch u0 on xz at=[0, -20, 0]:',
    '  spline [[0, 0], [20, 10], [40, 14], [60, 6], [80, 0]] closed=false',
    'sketch u1 on xz at=[0, 20, 0]:',
    '  spline [[0, 0], [20, 10], [40, 14], [60, 6], [80, 0]] closed=false',
    'sketch v0 on yz at=[0, 0, 0]:',
    '  path [[-20, 0], [0, 5], [20, 0]] smooth=true',
    'sketch v1 on yz at=[80, 0, 0]:',
    '  path [[-20, 0], [0, 5], [20, 0]] smooth=true',
    'network_surface roof u_curves=[u0, u1] v_curves=[v0, v1]',
  ].join('\n');
  const netSplineC1 = compileBarocad(netSpline);
  assert.equal(netSplineC1.ok, true, netSplineC1.ok ? '' : netSplineC1.errors.join('; '));
  if (netSplineC1.ok) {
    const netSplineDsl = decompileStudioDocToBarocad(netSplineC1.doc);
    assert.match(netSplineDsl, /network_surface roof u_curves=\[/);
    assert.match(netSplineDsl, /nurbs\(pts=/);
    const netSplineRT = verifyBarocadScript(netSpline, { strictBrep: false, checkRoundTrip: true });
    assert.equal(netSplineRT.ok, true, `netSpline verify failed: ${netSplineRT.errors.join('; ')}`);
    const netSplineC2 = compileBarocad(netSplineDsl);
    assert.equal(netSplineC2.ok, true, netSplineC2.ok ? '' : netSplineC2.errors.join('; '));
    if (netSplineC2.ok) {
      const b1 = netSplineC1.evalResult!.bodies[0].mesh.bounds;
      const b2 = netSplineC2.evalResult!.bodies[0].mesh.bounds;
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(b1.min[k] - b2.min[k]) <= 1e-6, `roof min[${k}] drift`);
        assert.ok(Math.abs(b1.max[k] - b2.max[k]) <= 1e-6, `roof max[${k}] drift`);
      }
    }
  }

  // 3. Intersecting 3x3 Gordon network via explicit raw control-point nurbs(...) + thicken
  const qN = (pts: string) => `nurbs(pts=${pts}, knots=[0,0,0,1,1,1], degree=2)`;
  const net3x3 = [
    `network_surface fender u_curves=[${qN('[[0,-30,0],[35,-30,17],[70,-30,3]]')}, ${qN('[[0,0,6],[35,0,24.5],[70,0,9]]')}, ${qN('[[0,30,0],[35,30,17],[70,30,3]]')}] v_curves=[${qN('[[0,-30,0],[0,0,12],[0,30,0]]')}, ${qN('[[35,-30,9.25],[35,0,22.75],[35,30,9.25]]')}, ${qN('[[70,-30,3],[70,0,15],[70,30,3]]')}]`,
    'thicken fender t=1.5 dir=in as fender_s',
  ].join('\n');
  const net3x3RT = verifyBarocadScript(net3x3, { strictBrep: true, checkRoundTrip: true });
  assert.equal(net3x3RT.ok, true, `net3x3 verify failed: ${net3x3RT.errors.join('; ')}`);
  assert.ok((net3x3RT.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. split_face across pull (cylinder native #1/#2, sphere nativeFaces), curve+dir, inline curves, names+as, placed part
  const splitCases: readonly (readonly [string, string, number, number])[] = [
    ['split_cyl_pull', 'cylinder c r=12 h=40 axis=x\nsplit_face c face=side0 pull=[0,1,0]', 1, 6],
    ['split_sphere_x', 'sphere s r=20\nsplit_face s face=side0 pull=[1,0,0]', 1, 4],
    [
      'split_box_curve',
      'box b size=[40, 30, 10]\nsketch p on xy at=[0, 0, 10]:\n  path [[-25, 0], [0, 5], [25, 0]]\nsplit_face b face=top curve=p dir=[0, 0, -1]',
      1,
      7,
    ],
    [
      'split_box_curve_names',
      'box b size=[40, 30, 10]\nsketch p on xy at=[0, 0, 10]:\n  path [[-25, 0], [0, 5], [25, 0]]\nsplit_face b face=top curve=p dir=[0, 0, -1] names=[top_front, top_back] as b2',
      1,
      7,
    ],
    [
      'split_box_curves_inline',
      'box b size=[40, 30, 10]\nsplit_face b face=top curves=[[[-25, 0, 5], [0, 4, 5], [25, 0, 5]]]',
      1,
      7,
    ],
    [
      'split_box_part_placed',
      'part panel:\n  box b size=[40, 30, 10]\n  sketch p on xy at=[0, 0, 10]:\n    path [[-25, 0], [0, 5], [25, 0]]\n  split_face b face=top curve=p dir=[0, 0, -1]\nplace panel as p1 at=[0, 0, 0]\nplace panel as p2 at=[60, 0, 0] rot=[0, 0, 90]',
      2,
      7,
    ],
  ];
  for (const [label, src, expBodies, expFacesEach] of splitCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expBodies, `${label} body count mismatch`);
    for (const b of c1.evalResult!.bodies) {
      assert.equal(b.mesh.faces.length, expFacesEach, `${label} face count mismatch on ${b.key}`);
    }
    const dsl = decompileStudioDocToBarocad(c1.doc);
    assert.doesNotMatch(dsl, /project_curve|project-curve/, `${label} leaked project-curve`);
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
  }

  // 5. Tapered curved aero nose cone with zero-gap white/carbon parting-line paint_face + guided variant + part/place inheritance
  const noseCone = [
    'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
    'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
    'sketch s0 on yz at=[0, 0, 0]:',
    '  ellipse rx=24 ry=18',
    'sketch s1 on yz at=[55, 0, 0]:',
    '  ellipse rx=16 ry=11',
    'sketch s2 on yz at=[110, 0, 0]:',
    '  ellipse rx=6 ry=4',
    'loft nose from [s0, s1, s2] smooth=true',
    'paint_face nose face=all side=+z material=white',
    'paint_face nose face=all side=-z material=carbon',
  ].join('\n');
  const noseC1 = compileBarocad(noseCone);
  assert.equal(noseC1.ok, true, noseC1.ok ? '' : noseC1.errors.join('; '));
  if (noseC1.ok) {
    assert.equal(noseC1.evalResult!.bodies.length, 1);
    assert.equal(noseC1.evalResult!.bodies[0].mesh.faces.length, 6);
    const noseKey = noseC1.evalResult!.bodies[0].key;
    const faceMap = noseC1.doc.bodies?.[noseKey]?.faces ?? {};
    assert.equal(Object.keys(faceMap).length, 4);
    assert.deepEqual([...new Set(Object.values(faceMap))].sort(), ['#1f2937', '#f8fafc']);
    assert.equal(noseC1.renderSpec, undefined);
    const noseDsl = decompileStudioDocToBarocad(noseC1.doc);
    assert.doesNotMatch(noseDsl, /^render:/m, 'synthetic render block must not leak into decompiled DSL');
    assert.match(noseDsl, /material white base="#f8fafc"/);
    assert.match(noseDsl, /material carbon base="#1f2937"/);
    assert.match(noseDsl, /paint_face nose faces=\[/);
    const noseC2 = compileBarocad(noseDsl);
    assert.equal(noseC2.ok, true, noseC2.ok ? '' : noseC2.errors.join('; '));
    if (noseC2.ok) {
      const k2 = noseC2.evalResult!.bodies[0].key;
      assert.equal(Object.keys(noseC2.doc.bodies?.[k2]?.faces ?? {}).length, 4);
      assert.deepEqual([...new Set(Object.values(noseC2.doc.bodies?.[k2]?.faces ?? {}))].sort(), ['#1f2937', '#f8fafc']);
    }
    const noseRT = verifyBarocadScript(noseCone, { strictBrep: true, checkRoundTrip: true });
    assert.equal(noseRT.ok, true, `nose verify failed: ${noseRT.errors.join('; ')}`);
    assert.ok((noseRT.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 5b. Guided tapered elliptical aero nose cone (exact quadratic midpoint control point) + paint_face
  const guidedNose = [
    'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
    'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
    'sketch s0 on yz at=[0, 0, 0]:',
    '  ellipse rx=24 ry=18',
    'sketch s1 on yz at=[55, 0, 0]:',
    '  ellipse rx=14 ry=10',
    'sketch s2 on yz at=[110, 0, 0]:',
    '  ellipse rx=6 ry=4',
    'loft nose from [s0, s1, s2] guide=[[0,0,18],[55,0,9],[110,0,4]]',
    'paint_face nose face=all side=+z material=white',
    'paint_face nose face=all side=-z material=carbon',
  ].join('\n');
  const guidedRT = verifyBarocadScript(guidedNose, { strictBrep: true, checkRoundTrip: true });
  assert.equal(guidedRT.ok, true, `guidedNose verify failed: ${guidedRT.errors.join('; ')}`);
  assert.ok((guidedRT.roundTripVolRelErr ?? 1) <= 1e-6);

  // 5c. part + place inheritance, short #rgb expansion, mat_1 collision guard, and sphere split+paint
  const extraPaintCases: readonly (readonly [string, string, number, number])[] = [
    [
      'nose_part_placed_paint',
      [
        'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
        'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
        'part nose:',
        '  sketch s0 on yz at=[0, 0, 0]:',
        '    ellipse rx=24 ry=18',
        '  sketch s1 on yz at=[55, 0, 0]:',
        '    ellipse rx=16 ry=11',
        '  sketch s2 on yz at=[110, 0, 0]:',
        '    ellipse rx=6 ry=4',
        '  loft hull from [s0, s1, s2] smooth=true',
        '  paint_face hull face=all side=+z material=white',
        '  paint_face hull face=all side=-z material=carbon',
        'place nose as n_left at=[0, 0, 0]',
        'place nose as n_right at=[0, 60, 0] rot=[0, 0, 15]',
      ].join('\n'),
      2,
      4,
    ],
    [
      'nose_color_only_short_hex',
      [
        'sketch s0 on yz at=[0, 0, 0]:',
        '  ellipse rx=24 ry=18',
        'sketch s1 on yz at=[55, 0, 0]:',
        '  ellipse rx=16 ry=11',
        'sketch s2 on yz at=[110, 0, 0]:',
        '  ellipse rx=6 ry=4',
        'loft nose from [s0, s1, s2] smooth=true',
        'paint_face nose face=all side=+z color="#f8f"',
        'paint_face nose face=all side=-z color="#1f2937"',
      ].join('\n'),
      1,
      4,
    ],
    [
      'face_mat_name_collision_mat_1',
      [
        'material mat_1 base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
        'box b1 size=[20, 20, 10] color="#ef4444"',
        'box b2 size=[20, 20, 10] at=[30, 0, 0]',
        'paint_face b2 face=top material=mat_1',
      ].join('\n'),
      2,
      1,
    ],
    [
      'nose_body_material_and_face_paint',
      [
        'material body_red base="#dc2626" metalness=0.14 roughness=0.25 clearcoat=0.4',
        'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.3',
        'render:',
        '  look dark-rim',
        '  exposure 1.1',
        'sketch s0 on yz at=[0, 0, 0]:',
        '  ellipse rx=24 ry=18',
        'sketch s1 on yz at=[55, 0, 0]:',
        '  ellipse rx=16 ry=11',
        'sketch s2 on yz at=[110, 0, 0]:',
        '  ellipse rx=6 ry=4',
        'loft nose from [s0, s1, s2] smooth=true material=body_red',
        'paint_face nose face=all side=-z material=carbon',
      ].join('\n'),
      1,
      2,
    ],
    [
      'sphere_split_and_paint',
      [
        'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
        'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
        'sphere s r=20',
        'split_face s face=all pull=[1,0,0]',
        'paint_face s face=all side=+x material=white',
        'paint_face s face=all side=-x material=carbon',
      ].join('\n'),
      1,
      4,
    ],
    [
      'cylinder_split_and_paint',
      [
        'material red base="#ef4444" metalness=0.15 roughness=0.3',
        'material blue base="#2563eb" metalness=0.15 roughness=0.3',
        'cylinder c r=12 h=40 axis=x',
        'split_face c face=side0 pull=[0,1,0]',
        'paint_face c face=all side=+y material=red',
        'paint_face c face=all side=-y material=blue',
      ].join('\n'),
      1,
      4,
    ],
  ];
  for (const [label, src, expBodies, expPaintedTotal] of extraPaintCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expBodies, `${label} body count mismatch`);
    const paintedCount = Object.values(c1.doc.bodies ?? {}).reduce((acc, v) => acc + Object.keys(v.faces ?? {}).length, 0);
    assert.equal(paintedCount, expPaintedTotal * (expBodies === 2 && label === 'nose_part_placed_paint' ? 2 : 1), `${label} painted count mismatch`);
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
    const dsl = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dsl);
    assert.equal(c2.ok, true, `${label} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}\n---\n${dsl}`);
    if (c2.ok) {
      const rcPainted = Object.values(c2.doc.bodies ?? {}).reduce((acc, v) => acc + Object.keys(v.faces ?? {}).length, 0);
      assert.equal(rcPainted, paintedCount, `${label} round-trip painted count mismatch`);
      if (label === 'nose_color_only_short_hex') {
        const vals = [...new Set(Object.values(c1.doc.bodies?.[c1.evalResult!.bodies[0].key]?.faces ?? {}))].sort();
        assert.deepEqual(vals, ['#1f2937', '#ff88ff']);
      }
      if (label === 'sphere_split_and_paint' || label === 'cylinder_split_and_paint') {
        const countColors = (docArg: typeof c1.doc, keyArg: string): Record<string, number> => {
          const out: Record<string, number> = {};
          for (const hex of Object.values(docArg.bodies?.[keyArg]?.faces ?? {})) {
            out[hex] = (out[hex] ?? 0) + 1;
          }
          return out;
        };
        const c1Colors = countColors(c1.doc, c1.evalResult!.bodies[0].key);
        const c2Colors = countColors(c2.doc, c2.evalResult!.bodies[0].key);
        const expected = label === 'sphere_split_and_paint'
          ? { '#1f2937': 2, '#f8fafc': 2 }
          : { '#2563eb': 2, '#ef4444': 2 };
        assert.equal(c1.evalResult!.bodies[0].mesh.faces.length, label === 'sphere_split_and_paint' ? 4 : 6);
        assert.deepEqual(c1Colors, expected, `${label} color survival mismatch`);
        assert.deepEqual(c2Colors, expected, `${label} round-trip color survival mismatch`);
      }
    }
  }
});

test('Wave 7A Class-A surfacing and direct-shaping statements compile, validate strictBrep, and round-trip with exact parity', () => {
  const cases: readonly (readonly [string, string, boolean, number | null, number])[] = [
    [
      'ruled_surface_curves',
      'ruled_surface rs curves=[[[0,0,0],[20,0,5],[40,0,0]]] length=15 mode=direction dir=[0,1,0]\nthicken rs t=2 dir=both as rs_solid',
      true,
      null,
      1,
    ],
    [
      'ruled_surface_edge',
      'sketch s on xy:\n  rect w=40 h=30\nsurface_extrude sh from s depth=15\nruled_surface rs from sh edges=[top] length=10 mode=direction dir=[0,0,1]',
      false,
      null,
      2,
    ],
    [
      'extend_surface',
      'sketch s on xy:\n  rect w=40 h=30\nsurface_patch p from s\nextend_surface p d=8 side=u-max mode=linear\nthicken p t=2 dir=both as p_solid',
      true,
      2880,
      1,
    ],
    [
      'replace_face',
      'box b size=[40, 30, 20] at=[0, 0, 10]\nsketch s on xz at=[0, 0, 22]:\n  path [[-25, -4], [0, 4], [25, -4]] smooth=true\nsurface_extrude sh from s depth=40 symmetric=true\nreplace_face b face=top sheet=sh',
      true,
      null,
      1,
    ],
    [
      'untrim_surface',
      'sketch outer on xy:\n  rect w=40 h=30\nsurface_patch p from outer\ntrim_surface p plane=yz at=5 keep=positive\nuntrim_surface p mode=all',
      false,
      null,
      1,
    ],
    [
      'unstitch_surface',
      'box b size=[40, 30, 20]\nunstitch_surface b face=top as b_un',
      false,
      null,
      2,
    ],
    [
      'reverse_surface',
      'sketch s on xy:\n  rect w=40 h=30\nsurface_patch p from s\nreverse_surface p\nthicken p t=2 dir=out as p_solid',
      true,
      2400,
      1,
    ],
    [
      'boundary_fill',
      'box b1 size=[40, 40, 40]\nboundary_fill cell tools=[b1, plane(normal=[0,0,1], origin=[0,0,0]), plane(normal=[1,0,0], origin=[0,0,0])] select=largest consume=true',
      true,
      16000,
      1,
    ],
    [
      'face_dome',
      'box b size=[40, 30, 20]\nface_dome b face=top h=6 shape=elliptical dir=convex',
      true,
      null,
      1,
    ],
    [
      'face_fillet',
      'box b size=[40, 30, 20]\nface_fillet b faces=[top, front] r=4',
      true,
      null,
      1,
    ],
    [
      'full_round',
      'box b size=[40, 6, 20]\nfull_round b face=top',
      true,
      40 * (6 * 17 + (Math.PI * 9) / 2),
      1,
    ],
    [
      'full_round_along_y',
      'box b size=[6, 40, 20]\nfull_round b face=top along=y',
      true,
      40 * (6 * 17 + (Math.PI * 9) / 2),
      1,
    ],
    [
      'transform_face_normal_offset',
      'box b size=[40, 30, 20]\ntransform_face b faces=[top, front] mode=normal-offset d=5',
      true,
      45 * 30 * 25,
      1,
    ],
    [
      'transform_face_translate',
      'box b size=[40, 30, 20]\ntransform_face b face=top mode=translate offset=[0, 0, 5]',
      true,
      40 * 30 * 25,
      1,
    ],
    [
      'transform_face_resize_cylinder',
      'box b size=[40, 30, 20]\nhole b d=8 through=true at=[0, 0, 0]\ntransform_face b face="n2.side0" mode=resize-cylinder r=6',
      true,
      (40 * 30 - Math.PI * 36) * 20,
      1,
    ],
    [
      'thin_extrude',
      'sketch p on xy:\n  path [[0, 0], [30, 0], [30, 20]]\nthin_extrude wall from p t=3 depth=15 wall_side=symmetric end_cap=square',
      true,
      null,
      1,
    ],
    [
      'rail_revolve',
      'sketch prof on xz:\n  polygon [[15, 0], [22, 0], [22, 18], [15, 18]]\nsketch rail on xy:\n  circle r=15\nrail_revolve vase profile=prof rail=rail axis=y scale_mode=radial-proportional',
      true,
      null,
      1,
    ],
    [
      'cylindrical_wrap',
      'cylinder c r=20 h=50\ncylindrical_wrap c face=side0 u=[0.1, 0.4] v=[0.2, 0.7] h=20',
      true,
      null,
      1,
    ],
  ];
  for (const [label, src, strictBrep, expectedVol, expectedBodies] of cases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expectedBodies, `${label} body count mismatch`);
    if (expectedVol !== null) {
      const actualVol = c1.evalResult!.bodies[0].volume ?? 0;
      const rel = Math.abs(actualVol - expectedVol) / Math.max(1, expectedVol);
      assert.ok(rel <= 1e-4, `${label} volume mismatch: got ${actualVol}, expected ${expectedVol} (rel=${rel})`);
    }
    const rt = verifyBarocadScript(src, { strictBrep, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 0) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
  }

  // Critic R1 regression: targetKey (not hardcoded b${targetIdx}) on leading dummy nodes & 2nd+ placed part instances.
  const offsetCases: readonly (readonly [string, string, boolean, number])[] = [
    [
      'boundary_fill_with_dummy_and_placed_parts',
      [
        'box dummy size=[10, 10, 10] at=[-120, 0, 0]',
        'part qcell:',
        '  box b1 size=[40, 40, 40]',
        '  boundary_fill cell tools=[b1, plane(normal=[0,0,1], origin=[0,0,0]), plane(normal=[1,0,0], origin=[0,0,0])] select=largest consume=true',
        'place qcell as q1 at=[0, 0, 0]',
        'place qcell as q2 at=[80, 0, 0]',
      ].join('\n'),
      true,
      3,
    ],
    [
      'unstitch_surface_with_dummy_and_placed_parts',
      [
        'box dummy size=[10, 10, 10] at=[-120, 0, 0]',
        'part peeled:',
        '  box b size=[40, 30, 20]',
        '  unstitch_surface b face=top as b_un',
        'place peeled as p1 at=[0, 0, 0]',
        'place peeled as p2 at=[80, 0, 0]',
      ].join('\n'),
      false,
      5,
    ],
  ];
  for (const [label, src, strictBrep, expBodies] of offsetCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expBodies, `${label} body count mismatch`);
    const rt = verifyBarocadScript(src, { strictBrep, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 0) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
  }
});

test('Phase 2-C Sub-D primitives (cylinder/sphere/torus/tube + mirror + anchors) and cage sculpting round-trip', () => {
  // 1. All 4 new Sub-D primitives + mirrored subd_box + named anchor placement
  const primsSrc = [
    'material clay base="#d97706" metalness=0.12 roughness=0.32 clearcoat=0.35',
    'anchor a_cyl at=[-80, 0, 0]',
    'anchor a_sph at=[-20, 0, 0]',
    'anchor a_tor at=[50, 0, 0]',
    'anchor a_tub at=[120, 0, 0]',
    'anchor a_box at=[190, 0, 0]',
    'subd_cylinder sc r=14 h=32 segs=8 rings=2 level=1 mirror=x at=a_cyl material=clay',
    'subd_sphere ss r=16 level=2 mirror=y at=a_sph',
    'subd_torus st R=20 r=6 major_segs=16 minor_segs=8 level=1 at=a_tor',
    'subd_tube su r_out=18 r_in=13 h=28 segs=16 rings=3 level=1 at=a_tub',
    'subd_box sb size=[28, 22, 18] level=1 mirror=z at=a_box',
  ].join('\n');
  const pRes = compileBarocad(primsSrc);
  assert.equal(pRes.ok, true, pRes.ok ? '' : pRes.errors.join('\n'));
  if (!pRes.ok) return;
  assert.equal(pRes.evaluatedBodyCount, 5);
  const pDsl = decompileStudioDocToBarocad(pRes.doc);
  assert.match(pDsl, /subd_cylinder sc\b.*mirror=x/);
  assert.match(pDsl, /subd_sphere ss\b.*level=2 mirror=y/);
  assert.match(pDsl, /subd_torus st\b.*R=20 r=6/);
  assert.match(pDsl, /subd_tube su\b.*r_out=18 r_in=13 h=28/);
  assert.match(pDsl, /subd_box sb\b.*size=\[28, 22, 18\].*mirror=z/);
  const pVer = verifyBarocadScript(primsSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pVer.ok, true, `Sub-D primitives verify failed: ${pVer.errors.join('; ')}`);
  assert.ok(pVer.roundTripVolRelErr !== null && pVer.roundTripVolRelErr <= 1e-6);

  // 2. Sculpted organic ergonomic handle: mirrored subd_box + extrude + scale + move + weighted/sharp creases + mounting bore
  const handleSrc = [
    'material grip_mat base="#1e293b" metalness=0.08 roughness=0.55',
    'subd_box grip size=[34, 24, 30] divs=2 level=1 mirror=x material=grip_mat',
    'subd_extrude grip face=top d=24 scale=0.72 offset=[0, 4, 0]',
    'subd_scale grip face=top factor=[1.15, 0.85, 1.0]',
    'subd_move grip face=top by=[0, 2, 4]',
    'subd_crease grip edges=bottom weight=1',
    'subd_crease grip edges=top weight=0.5',
    'cylinder bore r=4.5 h=80 at=[0, 0, 15]',
    'subtract grip bore',
  ].join('\n');
  const hRes = compileBarocad(handleSrc);
  assert.equal(hRes.ok, true, hRes.ok ? '' : hRes.errors.join('\n'));
  if (!hRes.ok) return;
  assert.equal(hRes.evaluatedBodyCount, 1);
  const hDsl = decompileStudioDocToBarocad(hRes.doc);
  assert.match(hDsl, /subd_cage \w+\b.*creases=\[.*weighted_creases=\[.*mirror=x/);
  assert.match(hDsl, /subtract \w+ \w+ as grip/);
  const hVer = verifyBarocadScript(handleSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(hVer.ok, true, `Sculpted handle verify failed: ${hVer.errors.join('; ')}`);
  assert.ok(hVer.roundTripVolRelErr !== null && hVer.roundTripVolRelErr <= 1e-6);

  // Verify JSON-cloned StudioDoc preserves sculpted subd_cage round-trip parity (0 drift)
  const clonedDsl = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(hRes.doc)));
  const hRe = compileBarocad(clonedDsl);
  assert.equal(hRe.ok, true, hRe.ok ? '' : hRe.errors.join('\n'));
  if (!hRe.ok) return;
  const vol1 = hRes.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const vol2 = hRe.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) <= 1e-6, `cloned subd vol drift: ${vol1} vs ${vol2}`);

  // 3. Sharp edge crease + smooth reset (weight=0) + face-index extrude
  const sharpSrc = [
    'subd_box blk size=[24, 24, 20] divs=1 level=1',
    'subd_crease blk edges=sharp weight=0.8',
    'subd_extrude blk face=0 d=6',
    'subd_crease blk edges=all weight=0',
  ].join('\n');
  const sVer = verifyBarocadScript(sharpSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(sVer.ok, true, `Sharp/reset subd verify failed: ${sVer.errors.join('; ')}`);
  assert.ok(sVer.roundTripVolRelErr !== null && sVer.roundTripVolRelErr <= 1e-6);
});

test('#5862 offset_face works on translated, rotated, and chained rigid-wrapped solids with exact volume and round-trip', () => {
  const cases: readonly [string, string, number][] = [
    [
      'translated box top +6',
      'part direct_ops:\n  box b1 size=[40, 30, 20] at=[0, 0, 10]\n  offset_face b1 face=top d=6',
      40 * 30 * 26,
    ],
    [
      'translated + rotZ(30) box top +6',
      'part direct_ops:\n  box b1 size=[40, 30, 20] at=[10, -5, 20] rot=[0, 0, 30]\n  offset_face b1 face=top d=6',
      40 * 30 * 26,
    ],
    [
      'translated + rotX(90) box world top +6',
      'part direct_ops:\n  box b1 size=[40, 30, 20] at=[10, -5, 20] rot=[90, 0, 0]\n  offset_face b1 face=top d=6',
      40 * 36 * 20,
    ],
    [
      'chained same-wall front +5 then -2 on rotated+translated box',
      'part direct_ops:\n  box b1 size=[40, 30, 20] at=[10, -5, 20] rot=[0, 0, 30]\n  offset_face b1 face=front d=5\n  offset_face b1 face=front d=-2',
      43 * 30 * 20,
    ],
    [
      'interleaved offset_face -> transform -> offset_face',
      'part direct_ops:\n  box b1 size=[40, 30, 20]\n  offset_face b1 face=top d=6\n  transform b1 rot=[0, 0, 30] at=[10, -5, 20]\n  offset_face b1 face=front d=4',
      44 * 30 * 26,
    ],
    [
      'translated straight polygon extrusion wall offset',
      'part direct_ops:\n  sketch p on xy:\n    polygon [[0,0],[30,0],[30,20],[10,20],[0,10]]\n  extrude b1 from p depth=10 at=[5,5,10]\n  offset_face b1 face=right d=4',
      6700,
    ],
  ];
  for (const [label, src, expectedVol] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5862 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `#5862 [${label}] bodyCount`);
    const relErr = Math.abs((res.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol;
    assert.ok(relErr <= 1e-6, `#5862 [${label}] vol=${res.totalVolumeMm3} expected=${expectedVol} relErr=${relErr}`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5862 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5863 extend_surface -> offset_surface -> thicken handles G1-merged composite face tags and round-trips', () => {
  const allFacesSrc = [
    'part surf_ops:',
    '  sketch sp on xz:',
    '    path [[-30, 0], [0, 18], [30, 0]] corner_r=10',
    '  surface_extrude sk1 from sp depth=40 symmetric=true',
    '  extend_surface sk1 d=8 side=u-max mode=natural',
    '  offset_surface sk1 d=3 as sk1_off',
    '  thicken sk1_off t=2.0 dir=out as solid_shell',
  ].join('\n');
  // With #6678 honoring corner_r=10, the 3-point open path produces 3 faces:
  // n1.face0 (line 1), n1.face1 (R=10 fillet arc), n1.face2 (line 2, u-max).
  const mergedExplicitSrc = [
    'part surf_ops:',
    '  sketch sp on xz:',
    '    path [[-30, 0], [0, 18], [30, 0]] corner_r=10',
    '  surface_extrude sk1 from sp depth=40 symmetric=true',
    '  extend_surface sk1 d=8 side=u-max mode=natural',
    '  offset_surface sk1 d=3 face="n1.face2+n2.ext0" as sk1_off',
    '  thicken sk1_off t=2.0 dir=out as solid_shell',
  ].join('\n');
  const singleSubfaceSrc = [
    'part surf_ops:',
    '  sketch sp on xz:',
    '    path [[-30, 0], [0, 18], [30, 0]] corner_r=10',
    '  surface_extrude sk1 from sp depth=40 symmetric=true',
    '  extend_surface sk1 d=8 side=u-max mode=natural',
    '  offset_surface sk1 d=3 face="n1.face2" as sk1_off',
    '  thicken sk1_off t=2.0 dir=out as solid_shell',
  ].join('\n');
  const doubleExtendSrc = [
    'part surf_ops:',
    '  sketch sp on xz:',
    '    path [[-30, 0], [0, 18], [30, 0]] corner_r=10',
    '  surface_extrude sk1 from sp depth=40 symmetric=true',
    '  extend_surface sk1 d=8 side=u-max mode=natural',
    '  extend_surface sk1 d=5 side=u-max mode=linear',
    '  offset_surface sk1 d=3 as sk1_off',
    '  thicken sk1_off t=2.0 dir=out as solid_shell',
  ].join('\n');

  const rAll = verifyBarocadScript(allFacesSrc, { strictBrep: true, checkRoundTrip: true });
  const rMerged = verifyBarocadScript(mergedExplicitSrc, { strictBrep: true, checkRoundTrip: true });
  const rSingle = verifyBarocadScript(singleSubfaceSrc, { strictBrep: true, checkRoundTrip: true });
  const rDouble = verifyBarocadScript(doubleExtendSrc, { strictBrep: true, checkRoundTrip: true });
  for (const [label, r] of [['all', rAll], ['merged', rMerged], ['single', rSingle], ['double', rDouble]] as const) {
    assert.equal(r.ok, true, `#5863 [${label}] failed: ${r.errors.join('; ')}`);
    assert.ok((r.totalVolumeMm3 ?? 0) > 1000, `#5863 [${label}] positive solid volume`);
    assert.ok((r.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5863 [${label}] rtErr=${r.roundTripVolRelErr}`);
  }
  // Extending by 8 mm over depth=40 and thickening t=2 adds exactly 40 * 8 * 2 = 640 mm^3.
  assert.ok(Math.abs(((rMerged.totalVolumeMm3 ?? 0) - (rSingle.totalVolumeMm3 ?? 0)) - 640) <= 1e-3);
});

test('#5880 unstitch_surface -> untrim_surface chains cleanly on detached sheet with healed hole and lossless round-trip', () => {
  const src = [
    'part unstitch_test:',
    '  box b1 size=[40, 30, 20] at=[0, 0, 10]',
    '  hole b1 d=10 through=true at=[0, 0, 20] axis=z',
    '  unstitch_surface b1 face=top as top_sheet',
    '  untrim_surface top_sheet mode=internal as healed_top',
  ].join('\n');
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  const healedEntry = Object.entries(compiled.doc.bodies ?? {}).find(([, meta]) => meta.name === 'unstitch_test.healed_top');
  assert.ok(healedEntry, 'expected doc.bodies entry for unstitch_test.healed_top');
  const healedBody = compiled.evalResult.bodies.find((b) => b.key === healedEntry[0]);
  assert.ok(healedBody, 'expected evaluated body for healed_top');
  assert.equal(healedBody.mesh.faces.length, 1, 'healed_top should be a single untrimmed planar sheet face');
  // Quantitative area check: healed 40x30 face without d=10 hole has area 1200 mm^2 (not 1200 - 25*pi ~= 1121.46)
  const pos = healedBody.mesh.positions;
  const idx = healedBody.mesh.indices;
  let area = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
    const ax = pos[i1] - pos[i0], ay = pos[i1 + 1] - pos[i0 + 1], az = pos[i1 + 2] - pos[i0 + 2];
    const bx = pos[i2] - pos[i0], by = pos[i2 + 1] - pos[i0 + 1], bz = pos[i2 + 2] - pos[i0 + 2];
    area += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  }
  assert.ok(Math.abs(area - 1200) <= 1e-2, `expected healed_top area=1200 mm^2, got ${area}`);

  const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(res.bodyCount, 2);
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);

  // Chaining thicken after untrim_surface produces a solid lid of exact volume 40*30*2 = 2400 mm^3
  const thickSrc = `${src}\n  thicken healed_top t=2 as lid`;
  const thickRes = verifyBarocadScript(thickSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(thickRes.ok, true, thickRes.errors.join('; '));
  assert.equal(thickRes.bodyCount, 2);
  assert.ok(Math.abs(thickRes.totalVolumeMm3 - 40 * 30 * 2) <= 1e-2, `lid vol=${thickRes.totalVolumeMm3}`);
  assert.ok((thickRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${thickRes.roundTripVolRelErr}`);
});

test('#5835/#5836/#5837: split_face on cylinder/cone/sphere + paint_face curved, open spline curve_body_pattern & surface_loft, and spline revolve + shell', () => {
  // 1. #5835: straight & S-curve projection onto cylinder + cone + sphere + paint_face face=curved side=-z
  const cylStraight = `
material red_lacquer base="#b91c1c" metalness=0.10 roughness=0.16 clearcoat=0.80
material carbon_skirt base="#1f2530" metalness=0.16 roughness=0.30 clearcoat=0.40 finish=carbon_weave
part shell_body material=red_lacquer:
  cylinder body r=30 h=60 axis=z at=[0, 0, 30]
  split_face body face=all curve=[[-40, 0, 24], [40, 0, 24]] dir=[0, 1, 0]
  paint_face body face=curved side=-z material=carbon_skirt
`;
  const rt5835 = verifyBarocadRoundTripFixedPoint(cylStraight, { checkStepManifold: true });
  assert.equal(rt5835.ok, true, rt5835.errors.join('; '));
  assert.equal(rt5835.stepManifold?.openBoundaryEdgeCount, 0);
  assert.ok(rt5835.volRelErr <= 1e-6);
  const comp5835 = compileBarocad(cylStraight);
  assert.equal(comp5835.ok, true);
  if (comp5835.ok) {
    const ev5835 = evaluateDoc(comp5835.doc, 1);
    assert.equal(ev5835.ok, true);
    if (ev5835.ok) {
      const curvedFaces = ev5835.bodies[0].mesh.faces.filter((f) => f.kind === 'curved');
      assert.equal(curvedFaces.length, 4, 'cylinder split at z=24 must produce 2 lower + 2 upper curved half-faces');
      const matKeys = Object.keys(comp5835.doc.render?.materials ?? {}).filter((k) => k.startsWith('barocad:faceMaterial:'));
      assert.equal(matKeys.length, 2, 'paint_face face=curved side=-z must paint ONLY the 2 lower curved faces');
      for (const mk of matKeys) {
        const fName = mk.split(':').pop()!;
        const f = curvedFaces.find((cf) => cf.name === fName);
        assert.ok(f && f.centroid[2] < 24, `painted face ${fName} must be below z=24, got z=${f?.centroid[2]}`);
      }
    }
  }

  for (const variant of [
    `
material red_lacquer base="#b91c1c"
material carbon_skirt base="#1f2530"
part shell_body material=red_lacquer:
  cylinder body r=30 h=60 axis=z at=[0, 0, 30]
  split_face body face=all curve=[[-40, 0, 20], [-15, 0, 26], [15, 0, 18], [40, 0, 24]] dir=[0, 1, 0]
  paint_face body face=curved side=-z material=carbon_skirt
`,
    `
material red_lacquer base="#b91c1c"
material carbon_skirt base="#1f2530"
part cone_body material=red_lacquer:
  cone body r1=30 r2=12 h=60 axis=z at=[0, 0, 30]
  split_face body face=all curve=[[-40, 0, 25], [40, 0, 25]] dir=[0, 1, 0]
  paint_face body face=curved side=-z material=carbon_skirt
`,
    `
material red_lacquer base="#b91c1c"
material carbon_skirt base="#1f2530"
part sph_body material=red_lacquer:
  sphere body r=30 at=[0, 0, 0]
  split_face body face=all curve=[[-40, 0, 5], [40, 0, 5]] dir=[0, 1, 0]
  paint_face body face=curved side=-z material=carbon_skirt
`,
  ]) {
    const rtVar = verifyBarocadRoundTripFixedPoint(variant, { checkStepManifold: true });
    assert.equal(rtVar.ok, true, rtVar.errors.join('; '));
    assert.equal(rtVar.stepManifold?.openBoundaryEdgeCount, 0);
  }

  // 2. #5836-A: curve_body_pattern on open spline with follow-tangent orientation
  const grilleSrc = `
part grille:
  sketch arc_p on xy:
    spline [[20, 0], [14, 14], [0, 20], [-14, 14], [-20, 0]] closed=false
  cylinder dot r=1.5 h=3 axis=z at=[20, 0, 1.5]
  curve_body_pattern dot path=arc_p count=12 orientation=follow-tangent result=separate
`;
  const rt5836A = verifyBarocadRoundTripFixedPoint(grilleSrc, { checkStepManifold: true });
  assert.equal(rt5836A.ok, true, rt5836A.errors.join('; '));
  assert.equal(rt5836A.bodyCount, 12);
  assert.equal(rt5836A.stepManifold?.openBoundaryEdgeCount, 0);
  const expectedDotsVol = 12 * Math.PI * 1.5 * 1.5 * 3;
  assert.ok(Math.abs(rt5836A.totalVolumeMm3 - expectedDotsVol) / expectedDotsVol < 1e-4);

  // 3. #5836-B: surface_loft from open splines (3-section & 4-section) + thicken
  const hoodSrc = `
part aero_hood:
  sketch s0 on yz at=[-40, 0, 0]:
    spline [[-24, 0], [0, 12], [24, 0]] closed=false
  sketch s1 on yz at=[0, 0, 0]:
    spline [[-32, 0], [0, 22], [32, 0]] closed=false
  sketch s2 on yz at=[40, 0, 0]:
    spline [[-20, 0], [0, 8], [20, 0]] closed=false
  surface_loft hood_s from [s0, s1, s2] smooth=true
  thicken hood_s t=2.4 dir=in as hood
`;
  const rt5836B = verifyBarocadRoundTripFixedPoint(hoodSrc, { checkStepManifold: true });
  assert.equal(rt5836B.ok, true, rt5836B.errors.join('; '));
  assert.equal(rt5836B.bodyCount, 1);
  assert.equal(rt5836B.stepManifold?.openBoundaryEdgeCount, 0);
  assert.ok(rt5836B.totalVolumeMm3 > 10000);

  // 4. #5837: closed & open spline revolve with r >= 0 + shell open=top, and negative-r spline still refused
  const solidVaseSrc = `
part ceramic_vase:
  sketch prof on xz:
    spline [[0, 0], [22, 0], [30, 20], [18, 52], [22, 74], [0, 74]]
  revolve vase from prof axis=z angle=360
`;
  const shelledVaseSrc = `${solidVaseSrc}  shell vase t=2.8 open=top\n`;
  const openVaseSrc = `
part ceramic_vase:
  sketch prof on xz:
    spline [[22, 0], [30, 20], [18, 52], [22, 74]] closed=false
  revolve vase from prof axis=z angle=360
  shell vase t=2.8 open=top
`;
  const rtSolid = verifyBarocadRoundTripFixedPoint(solidVaseSrc, { checkStepManifold: true });
  const rtShelled = verifyBarocadRoundTripFixedPoint(shelledVaseSrc, { checkStepManifold: true });
  const rtOpen = verifyBarocadRoundTripFixedPoint(openVaseSrc, { checkStepManifold: true });
  assert.equal(rtSolid.ok, true, rtSolid.errors.join('; '));
  assert.equal(rtShelled.ok, true, rtShelled.errors.join('; '));
  assert.equal(rtOpen.ok, true, rtOpen.errors.join('; '));
  assert.equal(rtShelled.stepManifold?.openBoundaryEdgeCount, 0);
  assert.equal(rtOpen.stepManifold?.openBoundaryEdgeCount, 0);
  assert.ok(rtShelled.totalVolumeMm3 > 0 && rtShelled.totalVolumeMm3 < rtSolid.totalVolumeMm3 * 0.5);
  assert.ok(Math.abs(rtShelled.totalVolumeMm3 - rtOpen.totalVolumeMm3) / rtShelled.totalVolumeMm3 < 1e-6);

  // Negative-r spline (both closed AND open) MUST still be refused with geometry_refused
  for (const badVase of [
    `
part bad_vase:
  sketch prof on xz:
    spline [[-2, 0], [22, 0], [30, 20], [18, 52], [22, 74], [-2, 74]]
  revolve vase from prof axis=z angle=360
`,
    `
part bad_open_vase:
  sketch prof on xz:
    spline [[-1, 0], [22, 10], [18, 50], [22, 74]] closed=false
  revolve vase from prof axis=z angle=360
`,
  ]) {
    const negRes = compileBarocad(badVase);
    assert.equal(negRes.ok, false, 'negative-r spline revolve must be refused');
    if (!negRes.ok) {
      assert.match(negRes.errors.join(' '), /crosses the axis/i);
      assert.equal(negRes.diagnostic?.kind, 'geometry_refused');
    }
  }

  // 5. #5835 R2: off-seam rotated/tilted cylinders (straight & S-curve) + tapered cone paint_face side=+z/-z
  for (const offSeamSrc of [
    `
part rotz_cyl:
  cylinder body r=30 h=60 axis=z at=[0, 0, 30] rot=[0, 0, 35]
  split_face body face=all curve=[[-50, 0, 24], [50, 0, 24]] dir=[0, 1, 0]
`,
    `
part rotz1_cyl:
  cylinder body r=30 h=60 axis=z at=[0, 0, 30] rot=[0, 0, 1]
  split_face body face=all curve=[[-50, 0, 24], [50, 0, 24]] dir=[0, 1, 0]
`,
    `
part tilt_cyl_line:
  cylinder body r=30 h=60 axis=z at=[15, -20, 30] rot=[25, -15, 40]
  split_face body face=all curve=[[-40, -20, 30], [70, -20, 30]] dir=[0, 1, 0]
`,
    `
part tilt_cyl_s:
  cylinder body r=30 h=60 axis=z at=[15, -20, 30] rot=[25, -15, 40]
  sketch sc on xz at=[0, -20, 0]:
    spline [[-40, 26], [0, 34], [30, 26], [70, 34]] closed=false
  split_face body face=all curve=sc dir=[0, 1, 0]
`,
  ]) {
    const rt = verifyBarocadRoundTripFixedPoint(offSeamSrc, { checkStepManifold: true });
    assert.equal(rt.ok, true, rt.errors.join('; '));
    assert.equal(rt.stepManifold?.openBoundaryEdgeCount, 0);
    assert.ok(rt.volRelErr <= 1e-6, `volRelErr=${rt.volRelErr}`);
  }

  for (const side of ['+z', '-z'] as const) {
    const conePaintSrc = `
material red_lacquer base="#b91c1c"
material blue_top base="#1d4ed8"
part cone_body material=red_lacquer:
  cone body r1=30 r2=12 h=60 axis=z at=[0, 0, 30]
  split_face body face=all curve=[[-40, 0, 25], [40, 0, 25]] dir=[0, 1, 0]
  paint_face body face=curved side=${side} material=blue_top
`;
    const comp = compileBarocad(conePaintSrc);
    assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
    if (comp.ok) {
      const ev = evaluateDoc(comp.doc, 1);
      assert.equal(ev.ok, true);
      if (ev.ok) {
        const matKeys = Object.keys(comp.doc.render?.materials ?? {}).filter((k) => k.startsWith('barocad:faceMaterial:'));
        assert.equal(matKeys.length, 2, `tapered cone side=${side} must paint exactly 2 curved faces, got ${matKeys.length}`);
        const curved = ev.bodies[0].mesh.faces.filter((f) => f.kind === 'curved');
        for (const k of matKeys) {
          const nm = k.split(':').pop();
          const df = curved.find((cf) => cf.name === nm || cf.nativeFaces?.some((nf) => nf.name === nm));
          const nf = df?.nativeFaces?.find((x) => x.name === nm) ?? df;
          const z = nf?.centroid?.[2] ?? NaN;
          if (side === '+z') assert.ok(z > 30, `side=+z painted non-upper face z=${z}`);
          else assert.ok(z < 20, `side=-z painted non-lower face z=${z}`);
        }
      }
    }
  }

  // 6. #5837 R2: over-thick wide bowl shell refuses cleanly as geometry_refused (never syntax_error)
  for (const [t, openStr] of [[16, 'none'], [35, 'top']] as const) {
    const bowlRes = compileBarocad(`
part wide_bowl:
  sketch bp on xz:
    spline [[0, 0], [60, 0], [64, 15], [60, 30], [0, 30]]
  revolve bowl from bp axis=z angle=360
  shell bowl t=${t} open=${openStr}
`);
    assert.equal(bowlRes.ok, false);
    if (!bowlRes.ok) {
      assert.equal(bowlRes.diagnostic?.kind, 'geometry_refused', `got ${bowlRes.diagnostic?.kind}: ${bowlRes.errors.join('; ')}`);
    }
  }
});

test('#5956/#5946/#5917: open bezier/spline surfaces, rail_revolve, curve patterns, and 3D non-parallel/closed loft with lossless round-trip', () => {
  const scripts: ReadonlyArray<{ readonly name: string; readonly src: string; readonly expectedVol?: number; readonly minVol?: number; readonly chi?: number }> = [
    {
      name: '#5956 surface_revolve open bezier + thicken',
      src: `
part lamp_shade:
  sketch prof on xz:
    move [14, 0]
    bezier c1=[26, 12] c2=[28, 30] to=[18, 45]
  surface_revolve shade from prof axis=z angle=360
  thicken shade t=2.0 dir=out
`,
      minVol: 10000,
    },
    {
      name: '#5956 surface_sweep open bezier profile + bezier path + thicken',
      src: `
part sw_blade:
  sketch prof on xy:
    move [-12, 0]
    bezier c1=[-4, 6] c2=[4, -6] to=[12, 0]
  sketch spine on xz:
    move [0, 0]
    bezier c1=[10, 20] c2=[-8, 40] to=[4, 60]
  surface_sweep blade profile=prof path=spine twist=30 scale=0.7
  thicken blade t=2.0 dir=both
`,
      minVol: 1500,
    },
    {
      name: '#5946 rail_revolve open bezier profile + equation_curve rail',
      src: `
part fluted_vase:
  sketch prof on xz:
    move [10, 0]
    bezier c1=[18, 12] c2=[8, 28] to=[14, 40]
  sketch rail on xy:
    equation_curve x="(10 + 1.5*cos(6*t))*cos(t)" y="(10 + 1.5*cos(6*t))*sin(t)" t=[0, 6.283185] samples=36 close=chord
  rail_revolve vase profile=prof rail=rail axis=z
`,
      minVol: 12000,
    },
    {
      name: '#5946 curve_body_pattern open spline & open bezier',
      src: `
part curved_studs:
  sketch path_sk on xy:
    move [0, 0]
    bezier c1=[20, 20] c2=[50, -20] to=[70, 6]
  cylinder stud r=3 h=10 axis=z at=[0, 0, 5]
  curve_body_pattern stud path=path_sk count=6 orientation=follow-tangent result=separate
`,
      expectedVol: 6 * Math.PI * 9 * 10,
    },
    {
      name: '#5946 curve_feature_pattern open spline',
      src: `
part plate_pat:
  box plate size=[100, 50, 6] at=[50, 0, 3]
  hole plate d=4 through=true at=[10, 0, 6] axis=z
  sketch path_sk on xy at=[0, 0, 6]:
    spline [[10, 0], [35, 12], [65, -10], [90, 4]] closed=false
  curve_feature_pattern plate path=path_sk count=5 spacing=18
`,
      expectedVol: 100 * 50 * 6 - 5 * Math.PI * 4 * 6,
    },
    {
      name: '#5946 curve_feature_pattern custom multi-bezier chain',
      src: `
part plate_pat_bz:
  box plate size=[100, 50, 6] at=[50, 0, 3]
  hole plate d=4 through=true at=[10, 0, 6] axis=z
  sketch path_sk on xy at=[0, 0, 6]:
    move [10, 0]
    bezier c1=[20, 22] c2=[35, 22] to=[48, 0]
    bezier c1=[60, -22] c2=[78, -22] to=[90, 0]
  curve_feature_pattern plate path=path_sk count=5 spacing=20
`,
      expectedVol: 100 * 50 * 6 - 5 * Math.PI * 4 * 6,
    },
    {
      name: '#5917 loft non-parallel xz/yz 4-section smooth open ring',
      src: `
part open_ring:
  sketch s0 on xz at=[20, 0, 0]:
    circle r=6
  sketch s1 on yz at=[0, 20, 0]:
    ellipse rx=8 ry=5
  sketch s2 on xz at=[-20, 0, 0]:
    circle r=6
  sketch s3 on yz at=[0, -20, 0]:
    ellipse rx=8 ry=5
  loft ring from [s0, s1, s2, s3] smooth=true
`,
      minVol: 10000,
      chi: 2,
    },
    {
      name: '#5917 loft non-parallel xz/yz 4-section smooth closed genus-1 torus',
      src: `
part closed_torus:
  sketch s0 on xz at=[20, 0, 0]:
    circle r=6
  sketch s1 on yz at=[0, 20, 0]:
    ellipse rx=8 ry=5
  sketch s2 on xz at=[-20, 0, 0]:
    circle r=6
  sketch s3 on yz at=[0, -20, 0]:
    ellipse rx=8 ry=5
  loft ring from [s0, s1, s2, s3] smooth=true closed=true
`,
      minVol: 11000,
      chi: 0,
    },
    {
      name: '#5917 loft rotated plane_at_angle construction plane + xy + xz',
      src: `
part aero_duct:
  plane_at_angle p1 axis=x angle=45
  sketch s0 on xy at=[0, 20, 0]:
    rect w=14 h=8 r=2
  sketch s1 on p1:
    circle r=6 cx=0 cy=20
  sketch s2 on xz at=[0, 0, 20]:
    ellipse rx=8 ry=5
  loft duct from [s0, s1, s2] smooth=true
`,
      minVol: 2500,
      chi: 2,
    },
  ];

  for (const tc of scripts) {
    const v = verifyBarocadScript(tc.src);
    assert.equal(v.ok, true, `${tc.name} failed: ${v.errors.join('; ')}`);
    if (tc.expectedVol !== undefined) {
      assert.ok(
        Math.abs((v.totalVolumeMm3 ?? 0) - tc.expectedVol) <= 1e-2 * Math.max(1, tc.expectedVol) && Math.abs((v.totalVolumeMm3 ?? 0) - tc.expectedVol) <= 1.0,
        `${tc.name} vol=${v.totalVolumeMm3} expected=${tc.expectedVol}`,
      );
    }
    if (tc.minVol !== undefined) {
      assert.ok((v.totalVolumeMm3 ?? 0) >= tc.minVol, `${tc.name} vol=${v.totalVolumeMm3} < ${tc.minVol}`);
    }
    if (tc.chi !== undefined) {
      const comp = compileBarocad(tc.src);
      assert.equal(comp.ok, true);
      if (comp.ok) {
        const brep = partBreps(comp.doc)[0]?.brep;
        assert.ok(brep, `${tc.name} missing brep`);
        assert.equal(checkBrep(brep, { strict: true }).valid, true);
        assert.equal(brep.vertices.length - brep.edges.length + brep.faces.length, tc.chi, `${tc.name} chi mismatch`);
      }
    }
    const rt = verifyBarocadRoundTripFixedPoint(tc.src);
    assert.equal(rt.ok, true, `${tc.name} round-trip failed: ${rt.errors.join('; ')}`);
  }
});

test('#6029: network_surface inline 3D point grids interpolate exactly through all grid intersections (3x3 dome & asymmetric 4x4) with lossless round-trip', () => {
  // 1. Exact #6029 3x3 dome grid (0.000 mm shared grid intersections; previously failed with max gap 8.000 mm)
  const dome3x3 = [
    'part network_grid_repro:',
    '  network_surface dome u_curves=[[[-50,-30,0],[-50,0,14],[-50,30,0]],[[0,-34,0],[0,0,28],[0,34,0]],[[50,-26,0],[50,0,16],[50,26,0]]] v_curves=[[[-50,-30,0],[0,-34,0],[50,-26,0]],[[-50,0,14],[0,0,28],[50,0,16]],[[-50,30,0],[0,34,0],[50,26,0]]]',
    '  thicken dome t=2 dir=in',
  ].join('\n');
  const vDome = verifyBarocadScript(dome3x3, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vDome.ok, true, `#6029 3x3 dome failed: ${vDome.errors.join('; ')}`);
  assert.ok((vDome.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${vDome.roundTripVolRelErr}`);
  const cDome = compileBarocad(dome3x3);
  assert.equal(cDome.ok, true);
  if (cDome.ok) {
    const b = cDome.evalResult.bodies[0];
    // Peak of interpolated dome must reach z >= 27.9 mm (passed right through [0, 0, 28], not pulled down to 14-21 mm!)
    assert.ok(b.mesh.bounds.max[2] >= 27.9, `expected dome peak >= 27.9 mm, got ${b.mesh.bounds.max[2]}`);
    assert.ok(b.volume > 10_000, `expected solid dome volume > 10000 mm^3, got ${b.volume}`);
  }

  // 2. Asymmetric 4x4 cubic-interpolated saddle/canopy grid
  const xs = [-60, -15, 25, 60];
  const ys = [-40, -10, 15, 40];
  const zAt = (x: number, y: number) => Number((20 * Math.cos(x / 50) * Math.cos(y / 38) + 0.04 * x).toFixed(4));
  const uRows = xs.map((x) => `[${ys.map((y) => `[${x},${y},${zAt(x, y)}]`).join(',')}]`).join(',');
  const vRows = ys.map((y) => `[${xs.map((x) => `[${x},${y},${zAt(x, y)}]`).join(',')}]`).join(',');
  const grid4x4 = `network_surface canopy u_curves=[${uRows}] v_curves=[${vRows}]\nthicken canopy t=1.8 dir=out`;
  const v4x4 = verifyBarocadScript(grid4x4, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v4x4.ok, true, `#6029 4x4 canopy failed: ${v4x4.errors.join('; ')}`);
  assert.ok((v4x4.roundTripVolRelErr ?? Infinity) <= 1e-6, `4x4 rtErr=${v4x4.roundTripVolRelErr}`);
});

test('#6035: organic master-surface clone and split tool=<cutter> keep=both|inside|outside [gap=] compile watertight with exact volume & lossless round-trip', () => {
  // 1. clone <newId> from <bodyId> [material=...] [at=...] [rot=...] keeps source untouched and carries independent appearance
  const cloneSrc = [
    'material m_frame base="#334155" metalness=0.88 roughness=0.28',
    'material m_shell base="#0ea5e9" metalness=0.12 roughness=0.20 clearcoat=0.5',
    'part clone_demo:',
    '  sketch s0 on yz at=[-40, 0, 0]:',
    '    spline [[-10, 4], [0, 2], [10, 4], [11, 12], [0, 18], [-11, 12]] closed=true',
    '  sketch s1 on yz at=[40, 0, 0]:',
    '    spline [[-14, 4], [0, 2], [14, 4], [15, 16], [0, 24], [-15, 16]] closed=true',
    '  loft master from [s0, s1] smooth=true material=m_frame',
    '  clone twin from master at=[0, 50, 0] rot=[0, 0, 180] material=m_shell',
  ].join('\n');
  const vClone = verifyBarocadScript(cloneSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vClone.ok, true, `#6035 clone failed: ${vClone.errors.join('; ')}`);
  assert.equal(vClone.bodyCount, 2);
  assert.ok((vClone.roundTripVolRelErr ?? Infinity) <= 1e-6, `clone rtErr=${vClone.roundTripVolRelErr}`);
  const cClone = compileBarocad(cloneSrc);
  assert.equal(cClone.ok, true);
  if (cClone.ok) {
    const [b0, b1] = cClone.evalResult.bodies;
    assert.ok(Math.abs(b0.volume - b1.volume) / b0.volume < 1e-6, 'cloned loft volume must match master identically');
    assert.notEqual(cClone.doc.render?.appearances?.[b0.key]?.color, cClone.doc.render?.appearances?.[b1.key]?.color);
  }

  // 2. Curved Bezier cutter split keep=both (gap=0 exact partition: V_in + V_out === V_master, and gap=0.5 positive clearance)
  const masterBase = [
    'part master_surface_pattern:',
    '  sketch s0 on yz at=[-58, 0, 0]:',
    '    spline [[-12, 8], [0, 6], [12, 8], [13, 12], [0, 16], [-13, 12]] closed=true',
    '  sketch s1 on yz at=[12, 0, 0]:',
    '    spline [[-38, 1], [0, 1], [31, 1], [33, 22], [0, 42], [-36, 22]] closed=true',
    '  sketch s2 on yz at=[60, 0, 0]:',
    '    spline [[-11, 7], [0, 6], [11, 7], [12, 13], [0, 19], [-12, 13]] closed=true',
    '  loft hull from [s0, s1, s2] smooth=true',
  ].join('\n');
  const cMaster = compileBarocad(masterBase);
  assert.equal(cMaster.ok, true);
  const masterVol = cMaster.ok ? cMaster.evalResult.bodies[0].volume : 0;

  const cutterLines = [
    '  sketch s_cut on xz at=[0, 0, 0]:',
    '    move [-70, 0]',
    '    line [70, 0]',
    '    line [70, 14]',
    '    bezier to=[-14, 22] c1=[30, 8] c2=[4, 24]',
    '    bezier to=[-70, 10] c1=[-32, 20] c2=[-52, 12]',
    '    close',
    '  extrude cutter from s_cut depth=100 symmetric=true',
  ].join('\n');

  const splitExactSrc = `${masterBase}\n${cutterLines}\n  split hull tool=cutter keep=both as [lower_frame, upper_shell]`;
  const vSplitExact = verifyBarocadScript(splitExactSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSplitExact.ok, true, `#6035 split exact failed: ${vSplitExact.errors.join('; ')}`);
  assert.equal(vSplitExact.bodyCount, 2);
  assert.ok((vSplitExact.roundTripVolRelErr ?? Infinity) <= 1e-6, `splitExact rtErr=${vSplitExact.roundTripVolRelErr}`);
  assert.ok(Math.abs((vSplitExact.totalVolumeMm3 ?? 0) - masterVol) / masterVol < 1e-4, 'V_lower + V_upper must equal V_master');

  const splitGapSrc = `${masterBase}\n${cutterLines.replace('move [-70, 0]\n    line [70, 0]', 'move [-70, -5]\n    line [70, -5]')}\n  split hull tool=cutter keep=both gap=0.5 as [lower_frame, upper_shell]`;
  const vSplitGap = verifyBarocadScript(splitGapSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSplitGap.ok, true, `#6035 split gap=0.5 failed: ${vSplitGap.errors.join('; ')}`);
  assert.equal(vSplitGap.bodyCount, 2);
  assert.ok((vSplitGap.roundTripVolRelErr ?? Infinity) <= 1e-6, `splitGap rtErr=${vSplitGap.roundTripVolRelErr}`);
  assert.ok((vSplitGap.totalVolumeMm3 ?? Infinity) < masterVol - 500, 'parting gap=0.5 must remove finite kerf volume');
  const cGap = compileBarocad(splitGapSrc);
  assert.equal(cGap.ok, true);
  if (cGap.ok) {
    const clr = analyzeBarocadAssemblyClearance(cGap);
    assert.equal(clr.hasInterference, false, 'gap=0.5 split halves must have 0 interference');
    assert.ok((clr.minClearanceMm ?? 0) >= 0.08, `expected positive curved parting clearance >= 0.08 mm, got ${clr.minClearanceMm}`);
  }

  // Exact flat-cutter gap=0.5 verification (exact 0.500 mm clearance & kerf volume)
  const flatGapSrc = [
    'box blk size=[40, 30, 20] at=[0, 0, 10]',
    'box cut size=[60, 50, 14] at=[0, 0, 3]',
    'split blk tool=cut keep=both gap=0.5 as [lo, hi]',
  ].join('\n');
  const vFlatGap = verifyBarocadScript(flatGapSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vFlatGap.ok, true, `#6035 flat gap=0.5 failed: ${vFlatGap.errors.join('; ')}`);
  assert.ok(Math.abs((vFlatGap.totalVolumeMm3 ?? 0) - 40 * 30 * 19.5) < 1e-3, `expected exact kerf volume 23400, got ${vFlatGap.totalVolumeMm3}`);
  const cFlatGap = compileBarocad(flatGapSrc);
  assert.equal(cFlatGap.ok, true);
  if (cFlatGap.ok) {
    const clrFlat = analyzeBarocadAssemblyClearance(cFlatGap);
    assert.equal(clrFlat.hasInterference, false);
    assert.ok(Math.abs((clrFlat.minClearanceMm ?? 0) - 0.5) < 1e-3, `expected exact 0.5 mm clearance, got ${clrFlat.minClearanceMm}`);
  }

  // 3. Single-side keep=inside and keep=outside
  for (const side of ['inside', 'outside'] as const) {
    const singleSrc = `${masterBase}\n${cutterLines}\n  split hull tool=cutter keep=${side} as half`;
    const vSingle = verifyBarocadScript(singleSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vSingle.ok, true, `#6035 split keep=${side} failed: ${vSingle.errors.join('; ')}`);
    assert.equal(vSingle.bodyCount, 1);
    assert.ok((vSingle.roundTripVolRelErr ?? Infinity) <= 1e-6);
  }
});

test('#6038: YZ/XZ/rotated smooth+guide loft (single & 2-guide, closed spline & open surface_loft) compiles watertight and round-trips losslessly', () => {
  const assertWatertightAndRT = (label: string, src: string) => {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `${label} failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 1, `${label} bodyCount`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `${label} rtErr=${v.roundTripVolRelErr}`);
    const c = compileBarocad(src);
    assert.equal(c.ok, true);
    if (c.ok) {
      const breps = partBreps(c.doc);
      assert.equal(breps.length, 1);
      assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true, `${label} strict check`);
      assert.equal(breps[0].brep.shells.filter((s) => !s.closed).length, 0, `${label} openShells === 0`);
    }
    return v;
  };

  // 1. Exact #6038 repro: YZ closed-spline loft smooth=true + spine guide
  const yzRepro = [
    'part yz_smooth_guide_loft:',
    '  sketch s0 on yz at=[-50, 0, 0]:',
    '    spline [[-14, 5], [0, 3], [14, 5], [16, 12], [0, 18], [-16, 12]] closed=true',
    '  sketch s1 on yz at=[50, 0, 0]:',
    '    spline [[-16, 5], [0, 3], [14, 5], [16, 14], [0, 22], [-16, 14]] closed=true',
    '  loft hull from [s0, s1] smooth=true guide=[[-50, 0, 18], [0, 0, 40], [50, 0, 22]]',
  ].join('\n');
  assertWatertightAndRT('#6038 YZ repro', yzRepro);
  const fpYz = verifyBarocadRoundTripFixedPoint(yzRepro);
  assert.equal(fpYz.ok, true, `YZ fixed-point RT failed: ${fpYz.errors.join('; ')}`);

  // 2. XZ oriented closed-spline loft smooth=true + spine guide
  const xzSrc = [
    'part xz_smooth_guide_loft:',
    '  sketch s0 on xz at=[0, -40, 0]:',
    '    spline [[-14, 5], [0, 3], [14, 5], [16, 12], [0, 18], [-16, 12]] closed=true',
    '  sketch s1 on xz at=[0, 40, 0]:',
    '    spline [[-16, 5], [0, 3], [14, 5], [16, 14], [0, 22], [-16, 14]] closed=true',
    '  loft hull from [s0, s1] smooth=true guide=[[0, -40, 18], [0, 0, 38], [0, 40, 22]]',
  ].join('\n');
  assertWatertightAndRT('#6038 XZ', xzSrc);

  // 3. 3-station + 2-guide (top spine + side silhouette) YZ smooth loft
  const mouse3x2 = [
    'part mouse_3st_2guide:',
    '  sketch s0 on yz at=[-50, 0, 0]:',
    '    spline [[-14, 4], [0, 2], [14, 4], [16, 10], [0, 16], [-16, 10]] closed=true',
    '  sketch s1 on yz at=[0, 0, 0]:',
    '    spline [[-20, 4], [0, 2], [20, 4], [24, 16], [0, 32], [-24, 16]] closed=true',
    '  sketch s2 on yz at=[50, 0, 0]:',
    '    spline [[-12, 4], [0, 2], [12, 4], [14, 12], [0, 20], [-14, 12]] closed=true',
    '  loft hull from [s0, s1, s2] smooth=true guides=[[[-50, 0, 16], [-25, 0, 30], [0, 0, 35], [25, 0, 28], [50, 0, 20]], [[-50, 16, 10], [-25, 22, 14], [0, 27, 18], [25, 20, 14], [50, 14, 12]]]',
  ].join('\n');
  assertWatertightAndRT('#6038 3-station 2-guide', mouse3x2);

  // 4. Rotated construction plane (plane_at_angle + offset_plane) smooth+guide loft
  const rotPlaneSrc = [
    'plane_at_angle p0 axis=y angle=60',
    'offset_plane p1 from=p0 offset=40',
    'sketch c0 on p0:',
    '  circle r=15',
    'sketch c1 on p1:',
    '  circle r=12',
    'loft hull from [c0, c1] smooth=true guide=[[0, 15, 0], [17.320508, 24, 10], [34.641016, 12, 20]]',
  ].join('\n');
  assertWatertightAndRT('#6038 rotated plane', rotPlaneSrc);

  // 5. Open spline YZ surface_loft smooth=true + guide -> thicken round-trip
  const openSurfSrc = [
    'sketch a0 on yz at=[-40, 0, 0]:',
    '  spline [[-15, 0], [0, 10], [15, 0]] closed=false',
    'sketch a1 on yz at=[40, 0, 0]:',
    '  spline [[-15, 0], [0, 14], [15, 0]] closed=false',
    'surface_loft canopy from [a0, a1] smooth=true guide=[[-40, 0, 10], [0, 0, 28], [40, 0, 14]]',
    'thicken canopy t=2 dir=both as canopy_solid',
  ].join('\n');
  assertWatertightAndRT('#6038 open surface_loft+guide', openSurfSrc);

  // 6. @barocss/cad-model admission validators (checkNode + surfaceLoftNodeProblem) accept every compiled #6038 node shape, including rational NURBS weights.
  const ratGuideSrc = [
    'sketch c0 on yz at=[-40, 0, 0]:',
    '  circle r=15',
    'sketch c1 on yz at=[40, 0, 0]:',
    '  circle r=12',
    'loft hull from [c0, c1] smooth=true guides=[nurbs(pts=[[-40, 0, 15], [0, 0, 28], [40, 0, 12]], knots=[0,0,0,1,1,1], degree=2, weights=[1, 0.7071067811865476, 1]), [[-40, 15, 0], [0, 22, 0], [40, 12, 0]]]',
  ].join('\n');
  assertWatertightAndRT('#6038 rational NURBS weights 2-guide loft', ratGuideSrc);
  for (const [label, src] of [
    ['yzRepro', yzRepro],
    ['mouse3x2', mouse3x2],
    ['openSurfSrc', openSurfSrc],
    ['ratGuideSrc', ratGuideSrc],
  ] as const) {
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true, `${label} compile`);
    if (!compiled.ok) continue;
    const nodes = compiled.doc.nodes;
    for (let ni = 0; ni < nodes.length; ni++) {
      const n = nodes[ni];
      if (n.kind === 'loft' || n.kind === 'surface-loft') {
        assert.equal(checkNode(n, nodes.slice(0, ni), compiled.doc.parameters), null, `${label} checkNode(${n.kind})`);
        if (n.kind === 'surface-loft') {
          assert.equal(surfaceLoftNodeProblem(n, nodes.slice(0, ni)), null, `${label} surfaceLoftNodeProblem`);
        }
      }
    }
  }
});

test('#6077: loft and surface_loft guide= accept open move+bezier and move+arc curve chain sketches with strict B-Rep and lossless round-trip', () => {
  // 1. Exact #6077 repro: YZ loft smooth=true with open move+bezier guide sketch
  const bezYzSrc = [
    'sketch s0 on yz at=[0, 0, 0]:',
    '  circle r=15',
    'sketch s1 on yz at=[40, 0, 0]:',
    '  circle r=10',
    'sketch g on xy:',
    '  move [0, 15]',
    '  bezier c1=[15, 22] c2=[28, 18] to=[40, 10]',
    'loft duct from [s0, s1] guide=g smooth=true',
  ].join('\n');
  const vBez = verifyBarocadScript(bezYzSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vBez.ok, true, `#6077 move+bezier failed: ${vBez.errors.join('; ')}`);
  assert.ok((vBez.totalVolumeMm3 ?? 0) > 20_000);
  assert.ok((vBez.roundTripVolRelErr ?? Infinity) <= 1e-6, `bez rtErr=${vBez.roundTripVolRelErr}`);

  // 2. Open move+arc guide sketch on YZ (exact rational weights) and XY (polynomial interpolated), matching volume parity
  const arcYzSrc = [
    'sketch s0 on yz at=[0, 0, 0]:',
    '  circle r=15',
    'sketch s1 on yz at=[40, 0, 0]:',
    '  circle r=10',
    'sketch g on xy:',
    '  move [0, 15]',
    '  arc to=[40, 10] via=[20, 20]',
    'loft duct from [s0, s1] guide=g smooth=true',
  ].join('\n');
  const vArcYz = verifyBarocadScript(arcYzSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vArcYz.ok, true, `#6077 move+arc YZ failed: ${vArcYz.errors.join('; ')}`);
  assert.ok((vArcYz.roundTripVolRelErr ?? Infinity) <= 1e-6, `arcYz rtErr=${vArcYz.roundTripVolRelErr}`);

  const arcXySrc = [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=15',
    'sketch s1 on xy at=[0, 0, 40]:',
    '  circle r=10',
    'sketch g on xz:',
    '  move [15, 0]',
    '  arc to=[10, 40] via=[20, 20]',
    'loft duct from [s0, s1] guide=g smooth=true',
  ].join('\n');
  const vArcXy = verifyBarocadScript(arcXySrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vArcXy.ok, true, `#6077 move+arc XY failed: ${vArcXy.errors.join('; ')}`);
  assert.ok((vArcXy.roundTripVolRelErr ?? Infinity) <= 1e-6, `arcXy rtErr=${vArcXy.roundTripVolRelErr}`);
  assert.ok(
    Math.abs((vArcYz.totalVolumeMm3 ?? 0) - (vArcXy.totalVolumeMm3 ?? 0)) / Math.max(1, vArcYz.totalVolumeMm3 ?? 1) < 1e-6,
    `YZ vs XY move+arc guide volumes must match: ${vArcYz.totalVolumeMm3} vs ${vArcXy.totalVolumeMm3}`,
  );

  // 3. Non-smooth XY loft guide= with rational move+arc sketch exercises polynomial resampling branch cleanly
  const arcXyRuledSrc = arcXySrc.replace(' smooth=true', '');
  const vArcXyRuled = verifyBarocadScript(arcXyRuledSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vArcXyRuled.ok, true, `#6077 non-smooth XY move+arc failed: ${vArcXyRuled.errors.join('; ')}`);
  assert.ok((vArcXyRuled.roundTripVolRelErr ?? Infinity) <= 1e-6, `arcXyRuled rtErr=${vArcXyRuled.roundTripVolRelErr}`);

  // 4. surface_loft guide= with open move+bezier sketch -> thicken
  const surfBezSrc = [
    'sketch s0 on yz at=[0, 0, 0]:',
    '  circle r=15',
    'sketch s1 on yz at=[40, 0, 0]:',
    '  circle r=10',
    'sketch g on xy:',
    '  move [0, 15]',
    '  bezier c1=[15, 22] c2=[28, 18] to=[40, 10]',
    'surface_loft skin from [s0, s1] guide=g',
    'thicken skin t=2 dir=out as shell_duct',
  ].join('\n');
  const vSurf = verifyBarocadScript(surfBezSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSurf.ok, true, `#6077 surface_loft move+bezier failed: ${vSurf.errors.join('; ')}`);
  assert.ok((vSurf.roundTripVolRelErr ?? Infinity) <= 1e-6, `surf rtErr=${vSurf.roundTripVolRelErr}`);
});

test('#6088 & #6093: XZ loft accepts ascending +Y sections (matching descending -Y parity) and split plane= resolves named construction planes', () => {
  // 1. #6088: XZ loft smooth=true ascending +Y (-20 -> 0 -> +20) matches descending -Y (+20 -> 0 -> -20) identically
  const xzAsc = [
    'sketch s0 on xz at=[0, -20, 0]:',
    '  circle r=12',
    'sketch s1 on xz at=[0, 0, 0]:',
    '  circle r=16',
    'sketch s2 on xz at=[0, 20, 0]:',
    '  circle r=10',
    'loft hull from [s0, s1, s2] smooth=true',
  ].join('\n');
  const xzDesc = [
    'sketch s0 on xz at=[0, 20, 0]:',
    '  circle r=10',
    'sketch s1 on xz at=[0, 0, 0]:',
    '  circle r=16',
    'sketch s2 on xz at=[0, -20, 0]:',
    '  circle r=12',
    'loft hull from [s0, s1, s2] smooth=true',
  ].join('\n');
  const vAsc = verifyBarocadScript(xzAsc, { strictBrep: true, checkRoundTrip: true });
  const vDesc = verifyBarocadScript(xzDesc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vAsc.ok, true, `#6088 ascending XZ loft failed: ${vAsc.errors.join('; ')}`);
  assert.equal(vDesc.ok, true, `#6088 descending XZ loft failed: ${vDesc.errors.join('; ')}`);
  assert.ok(Math.abs((vAsc.totalVolumeMm3 ?? 0) - (vDesc.totalVolumeMm3 ?? 0)) <= 1e-6);
  assert.ok((vAsc.roundTripVolRelErr ?? Infinity) <= 1e-6, `xzAsc rtErr=${vAsc.roundTripVolRelErr}`);

  // Linear + guided XZ ascending +Y also compile and round-trip cleanly
  const xzGuidedAsc = [
    'sketch s0 on xz at=[0, -20, 0]:',
    '  circle r=12',
    'sketch s1 on xz at=[0, 20, 0]:',
    '  circle r=8',
    'sketch g on xy:',
    '  move [12, -20]',
    '  bezier c1=[22, -12] c2=[6, 10] to=[8, 20]',
    'loft hull from [s0, s1] guide=g smooth=true',
  ].join('\n');
  const vGuidedAsc = verifyBarocadScript(xzGuidedAsc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vGuidedAsc.ok, true, `#6088 guided ascending XZ loft failed: ${vGuidedAsc.errors.join('; ')}`);
  assert.ok((vGuidedAsc.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 2. #6093: split plane=<namedPlaneId> across plane_at_angle, offset_plane (+at/gap), three_point_plane, tangent_plane
  const splitCases: readonly (readonly [string, string, number, number])[] = [
    [
      'plane_at_angle keep=both',
      [
        'box b size=[30, 30, 30] at=[0, 0, 15]',
        'plane_at_angle p1 ref=xy origin=[0, 0, 15] dir=[1, 0, 0] angle=45',
        'split b plane=p1 keep=both as [b_pos, b_neg]',
      ].join('\n'),
      2,
      27_000,
    ],
    [
      'offset_plane at+gap keep=both',
      [
        'box b size=[30, 30, 30] at=[0, 0, 15]',
        'offset_plane p1 from=xy offset=10',
        'split b plane=p1 at=5 gap=0.5 keep=both as [top_half, bot_half]',
      ].join('\n'),
      2,
      26_550,
    ],
    [
      'three_point_plane keep=positive',
      [
        'box b size=[30, 30, 30] at=[0, 0, 15]',
        'three_point_plane p1 p1=[-10, -10, 10] p2=[10, -10, 15] p3=[0, 10, 20]',
        'split b plane=p1 keep=positive',
      ].join('\n'),
      1,
      12_375,
    ],
    [
      'tangent_plane keep=negative',
      [
        'cylinder c r=10 h=30',
        'tangent_plane p1 on=c face=curved angle=45',
        'box b size=[30, 30, 30] at=[0, 0, 15]',
        'split b plane=p1 keep=negative',
      ].join('\n'),
      2,
      Math.PI * 100 * 30 + 23_227.92206,
    ],
  ];
  for (const [label, src, expectedBodies, expectedVol] of splitCases) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6093 [${label}] failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, expectedBodies, `#6093 [${label}] bodyCount`);
    const relErr = Math.abs((v.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol;
    assert.ok(relErr <= 1e-4, `#6093 [${label}] vol=${v.totalVolumeMm3} expected=${expectedVol} relErr=${relErr}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6093 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#5866: replace_face consumes tool sheet by default (0 open sheets, 0 coplanar overlaps), supports consume=false & sheet reuse, and round-trips losslessly', () => {
  const defaultSrc = [
    'box blk size=[40, 40, 20] at=[0, 0, 10]',
    'network_surface cap_s width=60 depth=60 u_crown=5 v_crown=5',
    'transform cap_s at=[0, 0, 22]',
    'replace_face blk face=top sheet=cap_s',
  ].join('\n');
  const compiled = compileBarocad(defaultSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  assert.equal(compiled.evalResult.bodies.length, 1, 'default replace_face must consume tool sheet');
  assert.equal(compiled.evalResult.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
  const clearance = analyzeBarocadAssemblyClearance(compiled);
  assert.equal(clearance.coplanarOverlaps?.length ?? 0, 0, `expected 0 coplanar overlaps, got ${clearance.coplanarOverlaps?.length ?? 0}`);
  const rt = verifyBarocadRoundTripFixedPoint(defaultSrc, { strictBrep: true, maxVolumeRelErr: 1e-6 });
  assert.equal(rt.ok, true, `#5866 default RT failed: ${rt.errors.join('; ')}`);
  assert.equal(rt.bodyCount, 1);
  assert.ok(rt.volRelErr <= 1e-6, `#5866 default rtErr=${rt.volRelErr}`);

  // Explicit consume=false preserves the sheet and round-trips with consume=false
  const keepSrc = [
    'box blk size=[40, 40, 20] at=[0, 0, 10]',
    'network_surface cap_s width=60 depth=60 u_crown=5 v_crown=5',
    'transform cap_s at=[0, 0, 22]',
    'replace_face blk face=top sheet=cap_s consume=false',
  ].join('\n');
  const cKeep = compileBarocad(keepSrc);
  assert.equal(cKeep.ok, true, cKeep.ok ? '' : cKeep.errors.join('; '));
  if (cKeep.ok) {
    assert.match(decompileStudioDocToBarocad(cKeep.doc), /\bconsume=false\b/);
  }
  const vKeep = verifyBarocadScript(keepSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vKeep.ok, true, `#5866 consume=false failed: ${vKeep.errors.join('; ')}`);
  assert.equal(vKeep.bodyCount, 2);
  assert.ok((vKeep.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Sheet reused by two solids via consume=false on first and default consume=true on second
  const reuseSrc = [
    'box blk1 size=[40, 40, 20] at=[-30, 0, 10]',
    'box blk2 size=[40, 40, 20] at=[30, 0, 10]',
    'network_surface cap_s width=140 depth=60 u_crown=4 v_crown=4',
    'transform cap_s at=[0, 0, 22]',
    'replace_face blk1 face=top sheet=cap_s consume=false',
    'replace_face blk2 face=top sheet=cap_s',
  ].join('\n');
  const vReuse = verifyBarocadScript(reuseSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vReuse.ok, true, `#5866 reuse failed: ${vReuse.errors.join('; ')}`);
  assert.equal(vReuse.bodyCount, 2);
  assert.ok((vReuse.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Placed part containing replace_face consumes each instance's tool sheet cleanly
  const placedSrc = [
    'part domed:',
    '  box blk size=[30, 30, 16] at=[0, 0, 8]',
    '  network_surface cap_s width=50 depth=50 u_crown=4 v_crown=4',
    '  transform cap_s at=[0, 0, 18]',
    '  replace_face blk face=top sheet=cap_s',
    'place domed as d1 at=[-25, 0, 0]',
    'place domed as d2 at=[25, 0, 0]',
  ].join('\n');
  const vPlaced = verifyBarocadScript(placedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vPlaced.ok, true, `#5866 placed part failed: ${vPlaced.errors.join('; ')}`);
  assert.equal(vPlaced.bodyCount, 2);
  assert.ok((vPlaced.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#6177: tapered multi-station closed-spline loft + face_dome continuous=true eliminates minBezel G0 step and 90-deg nipple blister (uniform & mixed 8->10->8pt)', () => {
  const uniformMouse = [
    'sketch s_back on yz at=[-58, 0, 0]:',
    '  spline [[0,0],[14,0.4],[22,6],[18,16],[0,21],[-18,16],[-22,6],[-14,0.4]] closed=true',
    'sketch s_palm on yz at=[-28, 0, 0]:',
    '  spline [[0,0],[24,0.3],[32,10],[25,28],[0,36],[-25,28],[-32,10],[-24,0.3]] closed=true',
    'sketch s_mid on yz at=[18, 0, 0]:',
    '  spline [[0,0],[20,0.3],[28,7],[22,22],[0,28],[-22,22],[-28,7],[-20,0.3]] closed=true',
    'sketch s_nose on yz at=[58, 0, 0]:',
    '  spline [[0,0],[13,0.3],[19,4],[14,11],[0,15],[-14,11],[-19,4],[-13,0.3]] closed=true',
    'loft hull from [s_back, s_palm, s_mid, s_nose] smooth=true',
    'face_dome hull face=back h=5.0 shape=elliptical dir=convex continuous=true',
    'face_dome hull face=front h=5.0 shape=elliptical dir=convex continuous=true',
  ].join('\n');

  const mixedMouse = uniformMouse.replace(
    'spline [[0,0],[24,0.3],[32,10],[25,28],[0,36],[-25,28],[-32,10],[-24,0.3]] closed=true',
    'spline [[0,0],[14,0.3],[27,4],[32,12],[24,29],[0,36],[-24,29],[-32,12],[-27,4],[-14,0.3]] closed=true',
  );

  for (const [label, src, expFaces] of [
    ['uniform-8-8-8-8', uniformMouse, 20],
    ['mixed-8-10-8-8', mixedMouse, 24],
  ] as const) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6177 [${label}] failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 1);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6177 [${label}] rtErr=${v.roundTripVolRelErr}`);
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true);
    if (!compiled.ok) continue;
    const brep = partBreps(compiled.doc)[0]?.brep;
    assert.ok(brep, `#6177 [${label}] expected B-Rep`);
    assert.equal(brep.faces.length, expFaces, `#6177 [${label}] expected ${expFaces} zero-bezel faces, got ${brep.faces.length}`);
    const planarCaps = brep.faces.filter(f => f.name?.endsWith('.bottom') || f.name?.endsWith('.top'));
    assert.equal(planarCaps.length, 0, `#6177 [${label}] must have 0 remaining planar cap rims`);
  }
});

test('#6210: shell on mixed-count closed-spline loft smooth=true and continuous face_dome stays curved NURBS B-Rep with lossless round-trip', () => {
  const repro1 = [
    'part mixed_vase:',
    '  sketch s0 on xy at=[0, 0, 0]:',
    '    spline [[20,0],[10,17],[-10,17],[-20,0],[-10,-17],[10,-17]] closed=true',
    '  sketch s1 on xy at=[0, 0, 40]:',
    '    spline [[28,0],[24,14],[14,24],[0,28],[-14,24],[-24,14],[-28,0],[-24,-14],[-14,-24],[0,-28],[14,-24],[24,-14]] closed=true',
    '  sketch s2 on xy at=[0, 0, 80]:',
    '    spline [[18,0],[13,13],[0,18],[-13,13],[-18,0],[-13,-13],[0,-18],[13,-13]] closed=true',
    '  loft v from [s0, s1, s2] smooth=true',
    '  shell v t=3 open=[top]',
  ].join('\n');

  const repro2 = [
    'part domed_shell:',
    '  sketch s0 on xy at=[0, 0, 0]:',
    '    spline [[25,0],[18,18],[0,25],[-18,18],[-25,0],[-18,-18],[0,-25],[18,-18]] closed=true',
    '  sketch s1 on xy at=[0, 0, 35]:',
    '    spline [[28,0],[20,20],[0,28],[-20,20],[-28,0],[-20,-20],[0,-28],[20,-20]] closed=true',
    '  sketch s2 on xy at=[0, 0, 65]:',
    '    spline [[20,0],[14,14],[0,20],[-14,14],[-20,0],[-14,-14],[0,-20],[14,-14]] closed=true',
    '  loft d from [s0, s1, s2] smooth=true',
    '  face_dome d face=top h=14 shape=elliptical dir=convex continuous=true',
    '  shell d t=3 open=[bottom]',
  ].join('\n');

  for (const [label, src, maxFaces] of [
    ['repro1-open-top', repro1, 80],
    ['repro1-open-bottom', repro1.replace('open=[top]', 'open=[bottom]'), 80],
    ['repro1-closed', repro1.replace('open=[top]', ''), 80],
    ['repro2-dome-open-bottom', repro2, 450],
    ['repro2-dome-closed', repro2.replace('open=[bottom]', ''), 450],
  ] as const) {
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true, `#6210 [${label}] compile failed: ${compiled.ok ? '' : compiled.errors.join('; ')}`);
    if (!compiled.ok) continue;
    const body = compiled.evalResult!.bodies[0];
    assert.equal(body?.family, 'curved', `#6210 [${label}] expected curved family, got ${body?.family}`);
    const brep = partBreps(compiled.doc)[0]?.brep;
    assert.ok(brep, `#6210 [${label}] missing B-Rep`);
    assert.equal(brep.source?.family, 'shell', `#6210 [${label}] expected source.family=shell, got ${brep.source?.family}`);
    assert.ok(brep.faces.length <= maxFaces, `#6210 [${label}] expected <= ${maxFaces} smooth NURBS faces, got ${brep.faces.length}`);
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `#6210 [${label}] strict B-Rep failed`);

    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6210 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6210 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#6384: loft start_continuity/end_continuity expose productionLoftSolid G1/free options, round-trip, and reject invalid/unsupported values', () => {
  const baseSections = [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  rect w=30 h=20',
    'sketch s1 on xy at=[0, 0, 30]:',
    '  circle r=8',
  ];

  // 1. Default omitted preserves legacy loftSolid behavior and emits no continuity args on decompile
  const defaultSrc = [...baseSections, 'loft d from [s0, s1]'].join('\n');
  const defRes = compileBarocad(defaultSrc);
  assert.equal(defRes.ok, true, defRes.ok ? '' : [...defRes.errors, ...defRes.kernelErrors].join('; '));
  if (!defRes.ok) return;
  const defDsl = decompileStudioDocToBarocad(defRes.doc);
  assert.doesNotMatch(defDsl, /start_continuity=|end_continuity=/);
  const defVol = defRes.evalResult.bodies[0]?.volume ?? 0;
  assert.ok(defVol > 0);

  // 2. G1 (normal-to-profile) vs free (g0): real geometry change, strict B-Rep valid, lossless round-trip
  const g1Src = [...baseSections, 'loft g1_body from [s0, s1] start_continuity=g1 end_continuity=g1'].join('\n');
  const g1Res = compileBarocad(g1Src);
  assert.equal(g1Res.ok, true, g1Res.ok ? '' : [...g1Res.errors, ...g1Res.kernelErrors].join('; '));
  if (!g1Res.ok) return;
  const g1Brep = partBreps(g1Res.doc)[0]?.brep;
  assert.ok(g1Brep);
  assert.equal(checkBrep(g1Brep, { strict: true }).valid, true);
  const g1Vol = g1Res.evalResult.bodies[0]?.volume ?? 0;
  assert.ok(Math.abs(g1Vol - defVol) > 10, `expected G1 loft volume ${g1Vol} to differ from default ${defVol}`);
  const g1Dsl = decompileStudioDocToBarocad(g1Res.doc);
  assert.match(g1Dsl, /start_continuity=normal-to-profile/);
  assert.match(g1Dsl, /end_continuity=normal-to-profile/);
  const g1V = verifyBarocadScript(g1Src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(g1V.ok, true, g1V.errors.join('; '));
  assert.ok((g1V.roundTripVolRelErr ?? Infinity) <= 1e-6, `g1 rtErr=${g1V.roundTripVolRelErr}`);

  // 3. Explicit free / g0 alias & mixed start/end round-trip cleanly
  const mixSrc = [...baseSections, 'loft m_body from [s0, s1] start_continuity=normal_to_profile end_continuity=g0'].join('\n');
  const mixRes = compileBarocad(mixSrc);
  assert.equal(mixRes.ok, true, mixRes.ok ? '' : [...mixRes.errors, ...mixRes.kernelErrors].join('; '));
  if (!mixRes.ok) return;
  const mixDsl = decompileStudioDocToBarocad(mixRes.doc);
  assert.match(mixDsl, /start_continuity=normal-to-profile/);
  assert.match(mixDsl, /end_continuity=free/);
  const mixRt = verifyBarocadRoundTripFixedPoint(mixSrc);
  assert.equal(mixRt.ok, true, mixRt.errors.join('; '));

  // 4. Reject unknown values and unsupported face-/direction-requiring values
  for (const [label, extra, pattern] of [
    ['unknown-start', 'start_continuity=g3', /Invalid loft start_continuity/i],
    ['unknown-end', 'end_continuity=banana', /Invalid loft end_continuity/i],
    ['g2-needs-face', 'start_continuity=g2', /adjacent face/i],
    ['curvature-needs-face', 'end_continuity=curvature-to-face', /adjacent face/i],
    ['tangent-needs-face', 'start_continuity=tangent-to-face', /adjacent face/i],
    ['direction-needs-vec', 'end_continuity=direction-vector', /direction vector/i],
    ['guide-conflict', 'start_continuity=g1 guide=[[0,0,0],[5,0,15],[0,0,30]]', /cannot be combined/i],
  ] as const) {
    const badSrc = [...baseSections, `loft bad from [s0, s1] ${extra}`].join('\n');
    const badRes = compileBarocad(badSrc);
    assert.equal(badRes.ok, false, `#6384 [${label}] expected compile error`);
    if (!badRes.ok) {
      assert.match([...badRes.errors, ...badRes.kernelErrors].join(' | '), pattern, `#6384 [${label}] unexpected error`);
    }
  }

  // 5. #6681: 3-station closed spline loft with start_continuity=g1 end_continuity=g1 stays compact analytic curved NURBS
  // (14 faces = 12 cubic-v NURBS sides + 2 caps, NOT 1,154 faceted quads), triggers 0 deferred_budget clearance pairs, and hits exact fixed-point RT.
  const aeroSrc = [
    'sketch s0 on yz at=[-55, 0, 20]:',
    '  spline [[-14,0],[0,-4],[14,0],[12,14],[0,18],[-12,14]] closed=true',
    'sketch s1 on yz at=[0, 0, 20]:',
    '  spline [[-28,-2],[0,-6],[28,-2],[24,22],[0,28],[-24,22]] closed=true',
    'sketch s2 on yz at=[55, 0, 20]:',
    '  spline [[-12,2],[0,0],[12,2],[10,12],[0,15],[-10,12]] closed=true',
    'loft hull from [s0, s1, s2] smooth=true start_continuity=g1 end_continuity=g1',
    'box pod size=[30, 24, 16] at=[0, 0, 8]',
  ].join('\n');
  const aeroRes = compileBarocad(aeroSrc);
  assert.equal(aeroRes.ok, true, aeroRes.ok ? '' : [...aeroRes.errors, ...aeroRes.kernelErrors].join('; '));
  if (aeroRes.ok) {
    const hullBrep = partBreps(aeroRes.doc).find((b) => b.brep.faces.length !== 6)?.brep ?? partBreps(aeroRes.doc)[0]?.brep;
    assert.ok(hullBrep);
    assert.equal(checkBrep(hullBrep, { strict: true }).valid, true);
    assert.equal(hullBrep.faces.length, 14, `#6681 expected 14 analytic faces (12 NURBS sides + 2 caps) on G1 hull, got ${hullBrep.faces.length}`);
    const curvedSideCount = hullBrep.faces.filter((f) => f.surface.kind === 'surface' && f.surface.degreeV === 3).length;
    assert.equal(curvedSideCount, 12, `#6681 expected 12 cubic-v NURBS side faces, got ${curvedSideCount}`);
    const clr = analyzeBarocadAssemblyClearance(aeroRes);
    assert.equal(clr.deferredPairs?.length ?? 0, 0, `#6681 expected 0 deferred clearance pairs, got ${clr.deferredPairs?.length ?? 0}`);
  }
  const aeroFp = verifyBarocadRoundTripFixedPoint(aeroSrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
  assert.equal(aeroFp.ok, true, `#6681 aero fixed-point failed: ${aeroFp.errors.join('; ')}`);
});

test('#6550: surface_patch + offset_surface + trim_surface + thicken chain passes strictBrep, STEP manifold, clearance, and fixed-point RT', () => {
  const src = [
    'sketch sp on xy:',
    '  rect w=50 h=40',
    'surface_patch p from sp continuity=G1 bulge=1.2',
    'offset_surface p d=2 as p_off',
    'trim_surface p_off plane=xz at=0 keep=positive as p_trim',
    'thicken p_trim t=2.5 dir=out as p_solid',
  ].join('\n');

  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : [...compiled.errors, ...compiled.kernelErrors].join('; '));
  if (!compiled.ok) return;

  const v1 = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v1.ok, true, v1.errors.join('; '));
  assert.ok((v1.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v1.roundTripVolRelErr}`);

  const rt = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, checkStepManifold: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.equal(rt.astLineCountDiff, 0);
  assert.equal(rt.exactTextFixedPoint, true);
  assert.ok(rt.volRelErr <= 1e-6, `volRelErr=${rt.volRelErr}`);
  assert.ok(rt.maxAabbDiffMm <= 1e-4, `maxAabbDiffMm=${rt.maxAabbDiffMm}`);
  assert.equal(rt.stepManifold?.valid, true);
  assert.equal(rt.stepManifold?.closedShellCount, 1);

  // Grounded assembly with an offset_surface construction sheet must not count the open sheet as floating
  const groundedWithSheetSrc = [
    'box pedestal size=[50, 20, 2] at=[0, 10, 1]',
    'sketch sp on xy:',
    '  rect w=50 h=40',
    'surface_patch p from sp continuity=C0',
    'offset_surface p d=2 as p_off',
    'trim_surface p_off plane=xz at=0 keep=positive as p_trim',
    'thicken p_trim t=2.5 dir=out as p_solid',
    'check floating_parts == 0',
  ].join('\n');
  const cg = compileBarocad(groundedWithSheetSrc);
  assert.equal(cg.ok, true, cg.ok ? '' : [...cg.errors, ...cg.kernelErrors].join('; '));
  if (cg.ok) {
    assert.equal(cg.checks[0]?.passed, true, `grounded check failed: ${JSON.stringify(cg.checks[0])}`);
    assert.equal(analyzeBarocadAssemblyClearance(cg).floatingCount, 0);
  }

  const pureSheetSrc = [
    'sketch sp on xy:',
    '  rect w=40 h=30',
    'surface_patch p from sp continuity=G1 bulge=0.8',
    'offset_surface p d=1.5 as p_off',
  ].join('\n');
  const sheetRt = verifyBarocadRoundTripFixedPoint(pureSheetSrc, { strictBrep: true, checkStepManifold: true });
  assert.equal(sheetRt.ok, true, sheetRt.errors.join('; '));
  assert.equal(sheetRt.astLineCountDiff, 0);
  assert.ok(sheetRt.volRelErr <= 1e-6, `pureSheet volRelErr=${sheetRt.volRelErr}`);
});

test('#6525: infinity glyph emboss mode=solid uses clean figure-8 contour with exact B-Rep F/E/V RT parity', () => {
  for (const size of [4, 5, 8]) {
    const src = [
      'box p size=[40, 20, 8] at=[0, 0, 4]',
      `emboss p text="∞" depth=0.6 size=${size} face=top mode=solid`,
    ].join('\n');
    const c1 = compileBarocad(src, { strictBrep: true });
    assert.equal(c1.ok, true, `#6525 size=${size} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    const dec = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dec, { strictBrep: true });
    assert.equal(c2.ok, true, `#6525 size=${size} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}`);
    if (c2.ok) {
      const b1 = partBreps(c1.doc)[0].brep;
      const b2 = partBreps(c2.doc)[0].brep;
      assert.equal(b2.faces.length, b1.faces.length, `#6525 size=${size} face count drift`);
      assert.equal(b2.edges.length, b1.edges.length, `#6525 size=${size} edge count drift`);
      assert.equal(b2.vertices.length, b1.vertices.length, `#6525 size=${size} vertex count drift`);
    }
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true });
    assert.equal(fp.ok, true, `#6525 size=${size} RT failed: ${fp.errors.join('; ')}`);
    assert.equal(fp.astLineCountDiff, 0, `#6525 size=${size} astLineCountDiff`);
  }

  const engraveSrc = [
    'box p size=[40, 20, 8] at=[0, 0, 4]',
    'engrave p text="∞" depth=0.6 size=5 face=top',
  ].join('\n');
  const fpEng = verifyBarocadRoundTripFixedPoint(engraveSrc, { strictBrep: true });
  assert.equal(fpEng.ok, true, `#6525 engrave RT failed: ${fpEng.errors.join('; ')}`);
  assert.equal(fpEng.astLineCountDiff, 0, '#6525 engrave astLineCountDiff');
});

test('#6543: hollow_fill(clearance>0) inside shell tank is contained (floating_parts==0) while stray body still floats', () => {
  for (const open of ['none', 'top'] as const) {
    const src = [
      'box tank size=[60, 60, 40] anchor=base',
      `shell tank t=4 open=${open}`,
      'hollow_fill water tank=tank wall=4 fill_ratio=0.6 clearance=0.4',
      'check floating_parts == 0',
    ].join('\n');
    const res = compileBarocad(src, { strictBrep: true });
    assert.equal(res.ok, true, `#6543 open=${open} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.checks[0]?.passed, true, `#6543 open=${open} check floating_parts == 0`);
    assert.equal(res.checks[0]?.lhs, 0, `#6543 open=${open} lhs`);
    const clr = analyzeBarocadAssemblyClearance(res);
    assert.equal(clr.floatingCount, 0, `#6543 open=${open} floatingCount`);
    assert.equal(clr.maxAirGapMm, 0, `#6543 open=${open} maxAirGapMm`);
    assert.equal(clr.hasInterference, false, `#6543 open=${open} hasInterference`);
    assert.ok(
      clr.minClearanceMm !== null && Math.abs(clr.minClearanceMm - 0.4) < 0.05,
      `#6543 open=${open} minClearanceMm=${clr.minClearanceMm}`,
    );
    const rt = verifyBarocadRoundTripFixedPoint(src);
    assert.equal(rt.ok, true, `#6543 open=${open} RT failed: ${rt.errors.join('; ')}`);
    assert.equal(rt.astLineCountDiff, 0, `#6543 open=${open} astLineCountDiff`);
  }

  const straySrc = [
    'box tank size=[60, 60, 40] anchor=base',
    'shell tank t=4 open=top',
    'hollow_fill water tank=tank wall=4 fill_ratio=0.6 clearance=0.4',
    'sphere stray r=5 at=[0, 0, 100]',
    'check floating_parts == 1',
  ].join('\n');
  const strayRes = compileBarocad(straySrc, { strictBrep: true });
  assert.equal(strayRes.ok, true, strayRes.ok ? '' : strayRes.errors.join('; '));
  if (strayRes.ok) {
    assert.equal(strayRes.checks[0]?.passed, true);
    assert.equal(strayRes.checks[0]?.lhs, 1);
    const clrStray = analyzeBarocadAssemblyClearance(strayRes);
    assert.equal(clrStray.floatingCount, 1);
  }
});

test('#6678: surface_extrude and surface_revolve preserve path corner_r fillets across fixed-point round-trip', () => {
  const extrudeC0Src = [
    'sketch c0_sk on xy:',
    '  move [0, 0]',
    '  line [25, 0]',
    '  arc to=[35, 10] r=10 cw=false',
    '  line [35, 30]',
    'surface_extrude sh1 from c0_sk depth=18',
    'thicken sh1 t=2.5 dir=both as solid_sh',
  ].join('\n');
  const fpExt = verifyBarocadRoundTripFixedPoint(extrudeC0Src, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
  assert.equal(fpExt.ok, true, fpExt.errors.join('; '));
  assert.ok(fpExt.volRelErr <= 1e-6, `volRelErr=${fpExt.volRelErr}`);

  const explicitCornerSrc = [
    'sketch p on xy:',
    '  path [[0, 0], [35, 0], [35, 30]] corner_r=10',
    'surface_extrude sh2 from p depth=18',
    'thicken sh2 t=2.5 dir=both as solid_sh2',
  ].join('\n');
  const fpExplicit = verifyBarocadRoundTripFixedPoint(explicitCornerSrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
  assert.equal(fpExplicit.ok, true, fpExplicit.errors.join('; '));
  assert.ok(Math.abs(fpExplicit.totalVolumeMm3 - fpExt.totalVolumeMm3) < 1e-3, `corner_r volume mismatch: ${fpExplicit.totalVolumeMm3} vs ${fpExt.totalVolumeMm3}`);

  const revolveCornerSrc = [
    'sketch rp on xz:',
    '  path [[12, 0], [28, 0], [28, 22]] corner_r=6',
    'surface_revolve rev1 from rp axis=z angle=180',
    'thicken rev1 t=2 dir=out as solid_rev',
  ].join('\n');
  const fpRev = verifyBarocadRoundTripFixedPoint(revolveCornerSrc, { strictBrep: true, maxVolumeRelErr: 1e-5, maxAabbDiffMm: 1e-3 });
  assert.equal(fpRev.ok, true, fpRev.errors.join('; '));

  const offPlane = compileBarocad([
    'sketch p3d on xy:',
    '  path [[0, 0, 0], [30, 0, 0], [30, 30, 15]] corner_r=5',
    'surface_extrude s3d from p3d depth=10',
  ].join('\n'));
  assert.equal(offPlane.ok, false);
  if (!offPlane.ok) assert.match(offPlane.errors.join('; '), /must lie on the sketch plane/);
});

test('#6707: replace_face consume=true consumes the tool sheet at kernel/evaluateDoc level and exports watertight STL', async () => {
  const { evaluateDoc, partBreps, stlFor } = await import('@barocss/cad-model/engine/evaluate');

  const consumedSrc = [
    'box blk size=[56, 40, 22] anchor=base',
    'sketch sl0 on xz at=[0, -24, 0]:',
    '  spline [[-32, 20], [0, 26], [32, 19]] closed=false',
    'sketch sl1 on xz at=[0, 24, 0]:',
    '  spline [[-32, 18], [0, 24], [32, 21]] closed=false',
    'surface_loft cap_surf from [sl0, sl1] smooth=true',
    'replace_face blk face=top sheet=cap_surf consume=true',
  ].join('\n');

  const compiled = compileBarocad(consumedSrc, 't6707');
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;

  // Direct evaluateDoc and partBreps must see ONLY the watertight solid (1 body), never the consumed open sheet
  const ev = evaluateDoc(compiled.doc, 0, 8, false);
  assert.equal(ev.ok, true);
  if (ev.ok) {
    assert.equal(ev.bodies.length, 1);
    const stlBytes = stlFor(compiled.doc, ev.bodies[0].key);
    assert.ok(stlBytes && stlBytes.byteLength > 84, 'expected stlFor to produce binary STL');
    const triCount = new DataView(stlBytes!.buffer, stlBytes!.byteOffset, stlBytes!.byteLength).getUint32(80, true);
    assert.ok(triCount >= 20, `expected solid STL triangles, got ${triCount}`);
  }
  const breps = partBreps(compiled.doc);
  assert.equal(breps.length, 1);
  assert.equal(breps[0].brep.bodies[0].kind, 'solid');

  // 3-stage fixed-point round-trip preserves single watertight solid
  const fp = verifyBarocadRoundTripFixedPoint(consumedSrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
  assert.equal(fp.ok, true, fp.errors.join('; '));

  // consume=false keeps the sheet active and reusable by a second replace_face(..., consume=true)
  const reusedSrc = [
    'box blk1 size=[24, 24, 22] anchor=base at=[-16, 0, 0]',
    'box blk2 size=[24, 24, 22] anchor=base at=[16, 0, 0]',
    'sketch sl0 on xz at=[0, -24, 0]:',
    '  spline [[-36, 20], [0, 26], [36, 19]] closed=false',
    'sketch sl1 on xz at=[0, 24, 0]:',
    '  spline [[-36, 18], [0, 24], [36, 21]] closed=false',
    'surface_loft cap_surf from [sl0, sl1] smooth=true',
    'replace_face blk1 face=top sheet=cap_surf consume=false',
    'replace_face blk2 face=top sheet=cap_surf consume=true',
  ].join('\n');
  const reused = compileBarocad(reusedSrc, 't6707_reuse');
  assert.equal(reused.ok, true, reused.ok ? '' : reused.errors.join('; '));
  if (reused.ok) {
    const evReused = evaluateDoc(reused.doc, 0, 8, false);
    assert.equal(evReused.ok, true);
    if (evReused.ok) assert.equal(evReused.bodies.length, 2);
    const dsl = decompileStudioDocToBarocad(reused.doc);
    assert.match(dsl, /replace_face blk1 .*consume=false/);
    const fpReused = verifyBarocadRoundTripFixedPoint(reusedSrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
    assert.equal(fpReused.ok, true, fpReused.errors.join('; '));
  }

  // Studio-authored StudioDoc with no doc.bodies and omitted consume (kernel default keep-sheet -> 2 bodies)
  // must decompile with consume=false and recompile to 2 bodies without silently dropping the sheet.
  const { emptyDoc, withNode } = await import('@barocss/cad-model/engine/doc');
  let studioDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-28, -20], max: [28, 20] });
  studioDoc = withNode(studioDoc, { kind: 'extrude', sketch: 0, height: 22 });
  studioDoc = withNode(studioDoc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[-32, 20], [0, 26], [32, 19]],
    plane: { origin: [0, -24, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  });
  studioDoc = withNode(studioDoc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[-32, 18], [0, 24], [32, 21]],
    plane: { origin: [0, 24, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  });
  studioDoc = withNode(studioDoc, { kind: 'surface-loft', version: 1, sections: [2, 3], smooth: true });
  studioDoc = withNode(studioDoc, {
    kind: 'replace-face',
    parent: { node: 1, side: 'solid' },
    faces: ['n1.top'],
    sheet: { node: 4, side: 'solid' },
    sigs: { 'n1.top': { k: 'plane', p: [0, 0, 22], d: [0, 0, 1], s: 56 * 40, n: 1 } },
  });
  const evStudio = evaluateDoc(studioDoc, 0, 8, false);
  assert.equal(evStudio.ok, true);
  if (evStudio.ok) assert.equal(evStudio.bodies.length, 2);
  const studioDsl = decompileStudioDocToBarocad(studioDoc);
  assert.match(studioDsl, /replace_face .*consume=false/);
  const recompiledStudio = compileBarocad(studioDsl, 't6707_studio_rt');
  assert.equal(recompiledStudio.ok, true, recompiledStudio.ok ? '' : recompiledStudio.errors.join('; '));
  if (recompiledStudio.ok) {
    assert.equal(recompiledStudio.evalResult!.bodies.length, 2);
  }
});

test('#6591: unstitch_surface face=top as <sheetId> registers residual shell with original body metadata and preserves as-alias across 3-stage RT', () => {
  const src = [
    'sketch holed_sk on xy:',
    '  rect w=40 h=30',
    '  hole circle r=8 cx=0 cy=0',
    'extrude blk from holed_sk depth=10',
    'unstitch_surface blk face=top as top_sh',
    'untrim_surface top_sh mode=internal as healed_sh',
    'thicken healed_sh t=3 dir=out as healed_blk',
  ].join('\n');
  const compiled = compileBarocad(src, 'issue-6591');
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;

  // 1-to-1 metadata parity between doc.bodies and evalResult.bodies (zero unregistered ghost shells)
  const docBodyKeys = Object.keys(compiled.doc.bodies ?? {}).sort();
  const evalBodyKeys = compiled.evalResult!.bodies.map((b) => b.key).sort();
  assert.deepEqual(docBodyKeys, evalBodyKeys, 'every evaluated body must have doc.bodies metadata');
  assert.equal(compiled.doc.bodies?.b2_part0?.name, 'blk');
  assert.equal(compiled.doc.bodies?.b4?.name, 'healed_blk');

  const healedBody = compiled.evalResult!.bodies.find((b) => b.key === 'b4');
  assert.ok(healedBody, 'expected thickened solid body b4');
  assert.ok(Math.abs((healedBody.volume ?? 0) - 40 * 30 * 3) <= 1e-2, `healed_blk vol=${healedBody.volume}`);
  assert.equal(healedBody.topology?.boundaryEdges ?? 0, 0);

  // Decompiler must preserve original `blk` and the `as healed_blk` branch alias (not collapse into one name)
  const dec = decompileStudioDocToBarocad(compiled.doc);
  assert.match(dec, /\bextrude blk from\b/, dec);
  assert.match(dec, /\bunstitch_surface blk face="n1\.top" as healed_blk\b/, dec);
  assert.match(dec, /\buntrim_surface healed_blk mode=internal\b/, dec);
  assert.match(dec, /\bthicken healed_blk t=3\b/, dec);

  // 3-stage round-trip fixed point
  const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, requireExactTextFixedPoint: true });
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.equal(fp.exactTextFixedPoint, true);
  assert.ok(fp.volRelErr <= 1e-6, `volRelErr=${fp.volRelErr}`);
  assert.equal(fp.astLineCountDiff, 0);

  // Direct thicken on unstitched sheet with distinct colors preserves both body names & appearances across 3-stage RT
  const directThickSrc = [
    'box blk size=[40, 30, 10] color="#2563eb"',
    'unstitch_surface blk face=top as top_sh',
    'thicken top_sh t=2 dir=out color="#f59e0b" as lid',
  ].join('\n');
  const dtCompiled = compileBarocad(directThickSrc, 'issue-6591-direct');
  assert.equal(dtCompiled.ok, true, dtCompiled.ok ? '' : dtCompiled.errors.join('; '));
  if (dtCompiled.ok) {
    assert.deepEqual(
      Object.keys(dtCompiled.doc.bodies ?? {}).sort(),
      dtCompiled.evalResult!.bodies.map((b) => b.key).sort(),
    );
    assert.equal(dtCompiled.doc.bodies?.b2_part0?.name, 'blk');
    assert.equal(dtCompiled.doc.bodies?.b2_part0?.color, '#2563eb');
    assert.equal(dtCompiled.doc.bodies?.b3?.name, 'lid');
    assert.equal(dtCompiled.doc.bodies?.b3?.color, '#f59e0b');
    const dtFp = verifyBarocadRoundTripFixedPoint(directThickSrc, { strictBrep: true, requireExactTextFixedPoint: true });
    assert.equal(dtFp.ok, true, dtFp.errors.join('; '));
    assert.equal(dtFp.exactTextFixedPoint, true);
    assert.ok(dtFp.volRelErr <= 1e-6);
  }
});


