import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateDoc, partBreps } from '@barocss/cad-model/engine';
import { readStudioDoc } from '@barocss/cad-model/doc';
import {
  classifyBarocadError,
  compileBarocad,
  decompileStudioDocToBarocad,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
} from '../src/index.ts';
import { runB4ScopeImportPlacementRegressions } from './helpers/barocad-compiler-helpers.ts';

test('v10.4: 2-point 3D structural member (strut ...) lowers to 2-node 0-boolean gimbal-lock-free B-Rep with exact closed-form volumes and tryDetectStrutExtrude round-trip', () => {
  // Exact 3D Pythagorean quadruple [30, 40, 120] -> L = 130.000000 mm!
  const cases: readonly {
    readonly label: string;
    readonly src: string;
    readonly expectedVol: number;
    readonly matchRe: RegExp;
  }[] = [
    {
      label: 'solid oblique round bar',
      src: 'strut rod from=[10, -15, 5] to=[40, 25, 125] r=5',
      expectedVol: Math.PI * 25 * 130,
      matchRe: /strut rod from=\[10, -15, 5\] to=\[40, 25, 125\] r=5/,
    },
    {
      label: 'hollow oblique round tube',
      src: 'strut pipe_member from=[10, -15, 5] to=[40, 25, 125] r=8 wall=2',
      expectedVol: Math.PI * (64 - 36) * 130,
      matchRe: /strut pipe_member from=\[10, -15, 5\] to=\[40, 25, 125\] r=8 wall=2/,
    },
    {
      label: 'solid 10:1 slender rectangular beam',
      src: 'strut slat from=[10, -15, 5] to=[40, 25, 125] size=[20, 2]',
      expectedVol: 20 * 2 * 130,
      matchRe: /strut slat from=\[10, -15, 5\] to=\[40, 25, 125\] size=\[20, 2\]/,
    },
    {
      label: 'hollow rectangular box tube',
      src: 'strut rhs from=[10, -15, 5] to=[40, 25, 125] size=[16, 10] wall=2',
      expectedVol: (16 * 10 - 12 * 6) * 130,
      matchRe: /strut rhs from=\[10, -15, 5\] to=\[40, 25, 125\] size=\[16, 10\] wall=2/,
    },
    {
      label: 'pure +Z vertical hollow tube (zero gimbal lock)',
      src: 'strut col_up from=[5, -5, 10] to=[5, -5, 60] r=6 wall=1.5',
      expectedVol: Math.PI * (36 - 20.25) * 50,
      matchRe: /strut col_up from=\[5, -5, 10\] to=\[5, -5, 60\] r=6 wall=1\.5/,
    },
    {
      label: 'pure -Z downward hollow box column (zero gimbal lock)',
      src: 'strut col_dn from=[5, -5, 60] to=[5, -5, 10] size=[12, 8] wall=1.5',
      expectedVol: (96 - 9 * 5) * 50,
      matchRe: /strut col_dn from=\[5, -5, 60\] to=\[5, -5, 10\] size=\[12, 8\] wall=1\.5/,
    },
  ];

  for (const tc of cases) {
    const res = compileBarocad(tc.src);
    assert.equal(res.ok, true, `${tc.label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) return;
    assert.equal(res.nodeCount, 2, `${tc.label}: strut must compile to 2 nodes (sketch + extrude)`);
    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true);
    if (!ev.ok) return;
    const vol = ev.bodies[0].volume ?? 0;
    const relErr = Math.abs(vol - tc.expectedVol) / tc.expectedVol;
    assert.ok(relErr < 1e-9, `${tc.label}: expected ${tc.expectedVol}, got ${vol} (relErr=${relErr})`);
    assert.equal(ev.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);

    const dec = decompileStudioDocToBarocad(res.doc);
    assert.match(dec, tc.matchRe, `${tc.label}: unexpected decompiled output:\n${dec}`);
    const rt = verifyBarocadScript(tc.src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${tc.label}: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-12);
  }

  // 4-leg pyramidal space-frame truss via `part` + `repeat 4 circular` round-trips as 4 `strut` primitives!
  const trussSrc = `
part leg:
  strut tube from=[30, 0, 0] to=[12, 0, 60] size=[8, 6] wall=1.2
repeat 4 circular axis=z:
  place leg as leg
`;
  const trussRes = compileBarocad(trussSrc);
  assert.equal(trussRes.ok, true, trussRes.ok ? '' : trussRes.errors.join('; '));
  if (trussRes.ok) {
    const trussDec = decompileStudioDocToBarocad(trussRes.doc);
    assert.equal((trussDec.match(/^strut /gm) ?? []).length, 4, `expected 4 decompiled strut lines:\n${trussDec}`);
    const rtTruss = verifyBarocadScript(trussSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rtTruss.ok, true, rtTruss.errors.join('; '));
    assert.ok((rtTruss.roundTripVolRelErr ?? 1) < 1e-12);
  }

  // Strict refusals for strut
  for (const badStrut of [
    'strut s from=[0,0,0] r=5',
    'strut s to=[0,0,10] r=5',
    'strut s from=[0,0,0] to=[0,0,10]',
    'strut s from=[0,0,0] to=[0,0,10] r=5 size=[10,10]',
    'strut s from=[1,2,3] to=[1,2,3.0005] r=5',
    'strut s from=[0,0,0] to=[0,0,20] r=5 wall=0',
    'strut s from=[0,0,0] to=[0,0,20] r=5 wall=4.95',
    'strut s from=[0,0,0] to=[0,0,20] size=[10,6] wall=2.95',
    'strut s from=[0,0,0] to=[0,0,20] r=5 at=[10,0,0]',
    'strut s from=[0,0,1/0] to=[0,0,20] r=5',
  ]) {
    assert.equal(compileBarocad(badStrut).ok, false, `expected refusal for: ${badStrut}`);
  }
});

test('Wave 2 plastic & enclosure features (rib, boss, snap_fit, lip_groove, vent) emit native B-Rep solids, round-trip exactly, and survive warm/cold LRU reuse', () => {
  // 1. Individual Wave-2 constructs + native node kind + strict checkBrep + exact round-trip volume parity
  const cases: readonly [string, string, string][] = [
    ['rib_on_shell', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nrib b from=[-28, 0] to=[28, 0] t=1.6 h=8', 'rib'],
    ['boss_draft_ribs', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nboss b od=8 id=3 h=10 at=[15, 10] draft=2 ribs=4', 'mounting-boss'],
    ['lip_groove_lip', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nlip_groove b kind=lip h=2 t=1 clearance=0.1 side=inner', 'lip-groove'],
    ['lip_groove_groove', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nlip_groove b kind=groove h=2 t=1 clearance=0.1 side=inner', 'lip-groove'],
    ['snap_fit_rim', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nsnap_fit b at=[0, 19] len=7 w=5 t=1.4 hook=0.9 dir=180', 'snap-fit'],
    ['vent_slots_bottom', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=slots w=24 h=12 count=4 rib_w=1.5 at=[0, 0] face=bottom', 'vent'],
    ['vent_slots_front_wall', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=slots w=20 h=8 count=3 rib_w=1.2 at=[30, 0, 0] face=front', 'vent'],
    ['vent_honeycomb', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=honeycomb w=22 h=14 rib_w=1.5 at=[0, 0] face=bottom', 'vent'],
    ['vent_radial', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=radial w=18 count=6 rib_w=1.5 at=[0, 0] face=bottom', 'vent'],
    ['as_alias', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=slots w=20 h=10 count=3 face=bottom as vented_case', 'vent'],
  ];

  for (const [label, src, expectedKind] of cases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${label} warnings: ${res.warnings.join(' | ')}`);
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join(' | ')}`);
    assert.ok(
      res.doc.nodes.some((n) => n.kind === expectedKind),
      `${label}: expected native "${expectedKind}" node`,
    );
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const v0 = res.evalResult?.ok ? (res.evalResult.bodies[0]?.volume ?? 0) : 0;
    const rt = compileBarocad(decompileStudioDocToBarocad(res.doc));
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.ok ? '' : rt.errors.join('; ')}`);
    if (rt.ok && rt.evalResult?.ok) {
      const v1 = rt.evalResult.bodies[0]?.volume ?? 0;
      assert.ok(Math.abs(v1 - v0) < 1e-2, `${label} round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // 2. Flagship Snap-Fit Handheld Electronics Enclosure (all 5 Wave-2 plastic features chained)
  const enclosureSrc = [
    'material abs_body base="#334155" metalness=0.05 roughness=0.45',
    'box enc size=[90, 56, 22] material=abs_body',
    'fillet enc r=3 edges=vertical',
    'shell enc t=2.2 open=top',
    'lip_groove enc kind=lip h=2.0 t=1.1 clearance=0.1 side=inner face=top',
    'boss enc od=7.5 id=3.0 h=10 at=[-30, -16] draft=1.5 ribs=4 face=floor',
    'boss enc od=7.5 id=3.0 h=10 at=[30, -16] draft=1.5 ribs=4 face=floor',
    'boss enc od=7.5 id=3.0 h=10 at=[-30, 16] draft=1.5 ribs=4 face=floor',
    'boss enc od=7.5 id=3.0 h=10 at=[30, 16] draft=1.5 ribs=4 face=floor',
    'rib enc from=[-42.8, -6] to=[42.8, -6] t=1.6 h=6 face=floor',
    'rib enc from=[-42.8, 6] to=[42.8, 6] t=1.6 h=6 face=floor',
    'vent enc pattern=slots w=32 h=14 count=4 rib_w=1.5 at=[0, 0] face=bottom',
    'snap_fit enc at=[0, 26.9] len=7 w=6 t=1.5 hook=0.8 dir=180 face=top',
  ].join('\n');

  const encRes = compileBarocad(enclosureSrc);
  assert.equal(encRes.ok, true, encRes.ok ? '' : encRes.errors.join('; '));
  if (encRes.ok) {
    assert.equal(encRes.warnings.length, 0, encRes.warnings.join(' | '));
    assert.equal(encRes.kernelErrors.length, 0, encRes.kernelErrors.join(' | '));
    assert.equal(encRes.evaluatedBodyCount, 1);
    for (const { key, brep } of partBreps(encRes.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `enclosure strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const v0 = encRes.evalResult?.ok ? (encRes.evalResult.bodies[0]?.volume ?? 0) : 0;
    const rt = compileBarocad(decompileStudioDocToBarocad(encRes.doc));
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
    if (rt.ok && rt.evalResult?.ok) {
      const v1 = rt.evalResult.bodies[0]?.volume ?? 0;
      assert.ok(Math.abs(v1 - v0) < 1e-2, `enclosure round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // 3. Warm/cold LRU cache & persistent face remapping across repeated part placement
  const twinSrc = [
    'part tray:',
    '  box b size=[60, 40, 18]',
    '  shell b t=2 open=top',
    '  lip_groove b kind=lip h=1.8 t=1.0 clearance=0.1 side=inner face=top',
    '  boss b od=7 id=3 h=8 at=[15, 0] draft=1 ribs=3 face=floor',
    '  rib b from=[-28, 0] to=[0, 0] t=1.5 h=5 face=floor',
    '  vent b pattern=slots w=18 h=10 count=3 rib_w=1.2 at=[-10, 0] face=bottom',
    '  snap_fit b at=[0, 19] len=6 w=4 t=1.4 hook=0.8 dir=180 face=top',
    'place tray as left_tray at=[0, 0, 0]',
    'place tray as right_tray at=[100, 0, 0]',
  ].join('\n');
  const twin = compileBarocad(twinSrc);
  assert.equal(twin.ok, true, twin.ok ? '' : twin.errors.join('; '));
  if (twin.ok) {
    assert.equal(twin.evaluatedBodyCount, 2);
    assert.equal(twin.warnings.length, 0);
    assert.equal(twin.kernelErrors.length, 0);
    if (twin.evalResult?.ok) {
      const vA = twin.evalResult.bodies[0].volume ?? 0;
      const vB = twin.evalResult.bodies[1].volume ?? 0;
      assert.ok(vA > 0 && Math.abs(vA - vB) < 1e-3, `twin placed tray volume mismatch: ${vA} vs ${vB}`);
    }
  }
});

test('Wave 3 sheet-metal features (sheet, sheet_convert, flange, hem, louver, corner_relief) emit native B-Rep solids, round-trip exactly, and survive warm/cold LRU reuse', () => {
  // 1. All individual Wave-3 sheet-metal features + native kind + strict checkBrep + 0.0000 mm^3 round-trip parity
  const cases: readonly [string, string, string][] = [
    ['sheet_base', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5', 'sheet-base'],
    ['sheet_convert_box', 'box b size=[100, 60, 2]\nsheet_convert b t=2 r=2 k=0.5 face=top', 'sheet-convert'],
    ['flange_90', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nflange sh edge=front len=25 angle=90', 'sheet-flange'],
    ['flange_two_butt', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nflange sh edge=front len=25 angle=90\nflange sh edge=left len=20 angle=90 corner=butt gap=0.2', 'sheet-flange'],
    ['hem_open', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nhem sh edge=front type=open len=8 gap=2', 'sheet-hem'],
    ['hem_closed', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nhem sh edge=front type=closed len=8', 'sheet-hem'],
    ['hem_teardrop', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nhem sh edge=front type=teardrop r=2 len=2 angle=220', 'sheet-hem'],
    ['hem_rolled', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nhem sh edge=front type=rolled r=2.5 angle=250', 'sheet-hem'],
    ['louver_single', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nlouver sh w=24 h=5 depth=3.8 at=[0, 0] face=top', 'sheet-louver'],
    ['louver_stack3', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nlouver sh w=24 h=5 depth=3.8 count=3 spacing=7 at=[0, 0] face=top', 'sheet-louver'],
    ['louver_bottom', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nlouver sh w=24 h=5 depth=3.8 at=[0, 0] face=bottom dir=down', 'sheet-louver'],
    ['corner_relief_round', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\ncorner_relief sh type=circular r=3 edge=front_left', 'sheet-corner-relief'],
    ['corner_relief_square', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\ncorner_relief sh type=rectangular size=4 edge=back_right', 'sheet-corner-relief'],
    ['corner_relief_obround', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\ncorner_relief sh type=obround size=6 edge=front_left', 'sheet-corner-relief'],
    ['corner_relief_tear', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\ncorner_relief sh type=tear size=6 edge=front_left', 'sheet-corner-relief'],
    ['flange_two_miter', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nflange sh edge=front len=25 angle=90\nflange sh edge=left len=25 angle=90 corner=miter gap=0.2', 'sheet-flange'],
  ];

  for (const [label, src, expectedKind] of cases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${label} warnings: ${res.warnings.join(' | ')}`);
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join(' | ')}`);
    assert.ok(
      res.doc.nodes.some((n) => n.kind === expectedKind),
      `${label}: expected native "${expectedKind}" node`,
    );
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const v0 = res.evalResult?.ok ? (res.evalResult.bodies[0]?.volume ?? 0) : 0;
    const rt = compileBarocad(decompileStudioDocToBarocad(res.doc));
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.ok ? '' : rt.errors.join('; ')}`);
    if (rt.ok && rt.evalResult?.ok) {
      const v1 = rt.evalResult.bodies[0]?.volume ?? 0;
      assert.ok(Math.abs(v1 - v0) < 1e-2, `${label} round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // 2. Flagship Multi-Flange Louvered Rack-Mount Chassis stress test
  const chassisSrc = [
    'material alu base="#cbd5e1" metalness=0.9 roughness=0.25',
    'sketch base_s on xy:',
    '  rect w=120 h=80',
    'sheet chassis from base_s t=2 r=2 k=0.5 material=alu',
    'flange chassis edge=front len=28 angle=90',
    'flange chassis edge=left len=22 angle=45 corner=butt gap=0.3',
    'hem chassis edge=top type=open len=8 gap=2',
    'louver chassis w=28 h=5 depth=3.8 count=3 spacing=7 at=[0, 0] face=top',
    'hole chassis d=6 through=true at=[-40, -25, 1]',
    'hole chassis d=6 through=true at=[40, -25, 1]',
  ].join('\n');
  const chassis = compileBarocad(chassisSrc);
  assert.equal(chassis.ok, true, chassis.ok ? '' : chassis.errors.join('; '));
  if (chassis.ok) {
    assert.equal(chassis.warnings.length, 0, chassis.warnings.join(' | '));
    assert.equal(chassis.kernelErrors.length, 0, chassis.kernelErrors.join(' | '));
    assert.equal(chassis.evaluatedBodyCount, 1);
    for (const { key, brep } of partBreps(chassis.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `chassis strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const v0 = chassis.evalResult?.ok ? (chassis.evalResult.bodies[0]?.volume ?? 0) : 0;
    const rt = compileBarocad(decompileStudioDocToBarocad(chassis.doc));
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
    if (rt.ok && rt.evalResult?.ok) {
      const v1 = rt.evalResult.bodies[0]?.volume ?? 0;
      assert.ok(Math.abs(v1 - v0) < 1e-2, `chassis round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // 3. Warm/cold LRU cache & persistent edge/face remapping across repeated part placement
  const twinSheetSrc = [
    'part bracket:',
    '  sketch s on xy:',
    '    rect w=100 h=60',
    '  sheet sh from s t=2 r=2 k=0.5',
    '  corner_relief sh type=circular r=3 edge=front_right',
    '  flange sh edge=back len=24 angle=90',
    '  hem sh edge=top type=open len=6 gap=2',
    '  louver sh w=24 h=5 depth=3.8 at=[0, 0] face=top',
    'place bracket as left_b at=[0, 0, 0]',
    'place bracket as right_b at=[160, 0, 0]',
  ].join('\n');
  const twinSheet = compileBarocad(twinSheetSrc);
  assert.equal(twinSheet.ok, true, twinSheet.ok ? '' : twinSheet.errors.join('; '));
  if (twinSheet.ok) {
    assert.equal(twinSheet.evaluatedBodyCount, 2);
    assert.equal(twinSheet.warnings.length, 0);
    assert.equal(twinSheet.kernelErrors.length, 0);
    if (twinSheet.evalResult?.ok) {
      const vA = twinSheet.evalResult.bodies[0].volume ?? 0;
      const vB = twinSheet.evalResult.bodies[1].volume ?? 0;
      assert.ok(vA > 0 && Math.abs(vA - vB) < 1e-3, `twin placed sheet bracket volume mismatch: ${vA} vs ${vB}`);
    }
  }
});

test('Wave 5B structural frames (rect/round/ibeam/channel/angle, gusset, end_cap) & res.instances template metadata', () => {
  // 1. Flagship Welded Steel Structural Frame Gantry with gusset, end_cap, and repeated feet
  const gantrySrc = [
    'material steel base="#64748b" metalness=0.88 roughness=0.30',
    'frame gantry path=[[0,0,0],[600,0,0],[600,400,0],[0,400,0],[0,0,400],[600,0,400],[600,400,400],[0,400,400]] segments=[[0,4],[1,5],[2,6],[3,7],[4,5],[5,6],[6,7],[7,4]] profile=rect size=[40,40] wall=3 corner=miter material=steel',
    'gusset g0 on gantry point=4 members=[0,4] legs=[80,80] t=5 clip=10 material=steel',
    'end_cap c0 on gantry member=0 end=start fit=over t=4 material=steel',
    'part foot material=steel:',
    '  box pad size=[80,80,8] at=[0,0,-4]',
    'repeat 2 linear step=[600,0,0]:',
    '  place foot as ft_f',
    'repeat 2 linear step=[600,0,0]:',
    '  place foot as ft_b at=[0,400,0]',
  ].join('\n');

  const res = compileBarocad(gantrySrc);
  assert.equal(res.ok, true, res.ok ? '' : [...res.errors, ...res.kernelErrors].join('; '));
  if (!res.ok) return;
  assert.equal(res.warnings.length, 0, `unexpected warnings: ${res.warnings.join('; ')}`);
  assert.equal(res.kernelErrors.length, 0, `unexpected kernelErrors: ${res.kernelErrors.join('; ')}`);
  assert.equal(res.evalResult.bodies.length, 14);
  for (const entry of partBreps(res.doc)) {
    const chk = checkBrep(entry.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-Rep failed for ${entry.key}: ${chk.issues.join('; ')}`);
  }

  // Verify compiler-authoritative res.instances metadata
  assert.equal(res.instances.length, 4);
  assert.deepEqual(
    res.instances.map((inst) => ({
      templateName: inst.templateName,
      instanceName: inst.instanceName,
      at: inst.at,
      bodyIds: inst.bodyIds,
    })),
    [
      { templateName: 'foot', instanceName: 'ft_f_1', at: [0, 0, 0], bodyIds: ['ft_f_1.pad'] },
      { templateName: 'foot', instanceName: 'ft_f_2', at: [600, 0, 0], bodyIds: ['ft_f_2.pad'] },
      { templateName: 'foot', instanceName: 'ft_b_1', at: [0, 400, 0], bodyIds: ['ft_b_1.pad'] },
      { templateName: 'foot', instanceName: 'ft_b_2', at: [600, 400, 0], bodyIds: ['ft_b_2.pad'] },
    ],
  );

  // Round-trip parity on gantry + gusset + end_cap
  const gantryDsl = decompileStudioDocToBarocad(res.doc);
  assert.match(gantryDsl, /^frame gantry .* material=mat_\d+/m);
  assert.match(gantryDsl, /gusset /);
  assert.match(gantryDsl, /end_cap /);
  const rt = compileBarocad(gantryDsl);
  assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  if (rt.ok) {
    const volA = res.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const volB = rt.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(volA - volB) / volA < 1e-4, `gantry round-trip vol drift: ${volA} vs ${volB}`);
  }

  // 2. All 5 frame section profiles + closed-form volume checks + round-trip
  const profileChecks: readonly [string, number][] = [
    ['frame f path=[[0,0,0],[400,0,0],[400,300,0],[0,300,0]] closed=true profile=rect size=[40,40] wall=3 corner=miter', 444 * 1400],
    ['frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=rect size=[40,40] wall=3 r=4 corner=butt', -1],
    ['frame f path=[[0,0,0],[400,0,0],[200,0,0],[200,250,0]] segments=[[0,1],[2,3]] profile=round od=40 wall=3 tee=cope', -1],
    ['frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=ibeam size=[60,40] web=4 flange=6 corner=miter', 672 * 500],
    ['frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=channel size=[60,30] web=4 flange=6 corner=miter', 552 * 500],
    ['frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=angle size=[40,40] wall=4 corner=miter', 304 * 500],
  ];
  for (const [src, expectedVol] of profileChecks) {
    const p = compileBarocad(src);
    assert.equal(p.ok, true, `${src} failed: ${p.ok ? '' : [...p.errors, ...p.kernelErrors].join('; ')}`);
    if (!p.ok) continue;
    assert.equal(p.instances.length, 0);
    for (const e of partBreps(p.doc)) {
      const chk = checkBrep(e.brep, { strict: true });
      assert.equal(chk.valid, true, `strict failed on ${src}: ${chk.issues.join('; ')}`);
    }
    const vol = p.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    if (expectedVol > 0) {
      assert.ok(Math.abs(vol - expectedVol) < 1.0, `volume mismatch for ${src}: ${vol} vs ${expectedVol}`);
    }
    const pRt = compileBarocad(decompileStudioDocToBarocad(p.doc));
    assert.equal(pRt.ok, true, `round-trip failed on ${src}`);
    if (pRt.ok) {
      const rtVol = pRt.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(vol - rtVol) / vol < 1e-4, `round-trip drift on ${src}: ${vol} vs ${rtVol}`);
    }
  }

  // 3. Warm/cold LRU parity on repeated part containing frame + gusset + end_cap (frame ref remapping)
  const twinFrame = compileBarocad([
    'part bay:',
    '  frame f path=[[0,0,0],[200,0,0],[200,0,200]] profile=rect size=[30,30] wall=2.5 corner=miter',
    '  gusset g on f point=1 legs=[50,50] t=4',
    '  end_cap c on f member=0 end=start fit=over t=3',
    'repeat 2 linear step=[0, 300, 0]:',
    '  place bay as b',
  ].join('\n'));
  assert.equal(twinFrame.ok, true, twinFrame.ok ? '' : [...twinFrame.errors, ...twinFrame.kernelErrors].join('; '));
  if (twinFrame.ok) {
    assert.equal(twinFrame.instances.length, 2);
    assert.equal(twinFrame.instances[0].bodyIds.length, 3);
    assert.equal(twinFrame.evalResult.bodies.length, 8);
    const totalA = twinFrame.evalResult.bodies.slice(0, 4).reduce((s, b) => s + (b.volume ?? 0), 0);
    const totalB = twinFrame.evalResult.bodies.slice(4, 8).reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(totalA > 1000 && Math.abs(totalA - totalB) < 1e-2, `twin frame LRU mismatch: ${totalA} vs ${totalB}`);
  }
});

test('Wave 2 plastic core gaps (#5617): diagonal/side-wall rib and vent grid pattern with exact volume, strict B-Rep, and 0.00e+0 round-trip', () => {
  const baseShell = 'box b size=[60, 40, 20] at=[0, 0, 10]\nshell b t=2 open=top';
  const baseRes = compileBarocad(baseShell);
  assert.equal(baseRes.ok, true);
  if (!baseRes.ok) return;
  const baseVol = baseRes.evalResult.bodies[0].volume ?? 0;

  const cases: readonly { name: string; src: string; expectedDelta: number | null }[] = [
    {
      name: 'diag_floor_rib',
      src: `${baseShell}\nrib b from=[-15, -10] to=[15, 10] t=1.5 h=6 face=floor`,
      expectedDelta: Math.hypot(30, 20) * 1.5 * 6,
    },
    {
      name: 'side_front_rib_2d',
      src: `${baseShell}\nrib b from=[-10, 8] to=[10, 8] t=1.5 h=5 face=front`,
      expectedDelta: 20 * 1.5 * 5,
    },
    {
      name: 'side_front_rib_3d',
      src: `${baseShell}\nrib b from=[30, -10, 8] to=[30, 10, 8] t=1.5 h=5 dir=[1, 0, 0]`,
      expectedDelta: 20 * 1.5 * 5,
    },
    {
      name: 'side_left_diag_rib',
      src: `${baseShell}\nrib b from=[-8, 6] to=[8, 14] t=1.5 h=4 face=left`,
      expectedDelta: Math.hypot(16, 8) * 1.5 * 4,
    },
    {
      name: 'vent_grid_exact',
      src: `${baseShell}\nvent b pattern=grid w=20 h=12 slot_w=3 rib_w=1 rim=0 face=bottom`,
      expectedDelta: -15 * 9 * 2,
    },
    {
      name: 'vent_grid_rotated',
      src: `${baseShell}\nvent b pattern=grid w=24 h=16 slot_w=2.5 rib_w=1.5 rim=1 angle=30 face=bottom`,
      expectedDelta: null,
    },
    {
      name: 'vent_grid_count',
      src: `${baseShell}\nvent b pattern=grid w=24 h=16 count=3 rib_w=1.5 rim=1 face=bottom`,
      expectedDelta: null,
    },
    {
      name: 'vent_grid_front_wall',
      src: `${baseShell}\nvent b pattern=grid w=20 h=10 slot_w=2 rib_w=1.5 rim=1 depth=2.5 at=[0, 0, 10] face=front`,
      expectedDelta: null,
    },
  ];

  for (const tc of cases) {
    const res = compileBarocad(tc.src);
    assert.equal(res.ok, true, `${tc.name} failed: ${res.ok ? '' : [...res.errors, ...res.kernelErrors].join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${tc.name} warnings: ${res.warnings.join('; ')}`);
    const br = partBreps(res.doc)[0]?.brep;
    assert.ok(br, `${tc.name} missing brep`);
    const chk = checkBrep(br, { strict: true });
    assert.equal(chk.valid, true, `${tc.name} strict checkBrep failed: ${chk.issues.join('; ')}`);

    // Verify readStudioDoc schema accepts the serialized document
    const parsedDoc = readStudioDoc(JSON.stringify(res.doc));
    assert.ok('doc' in parsedDoc, `${tc.name} readStudioDoc failed: ${'error' in parsedDoc ? parsedDoc.error : ''}`);

    const vol = res.evalResult.bodies[0].volume ?? 0;
    const delta = vol - baseVol;
    if (tc.expectedDelta !== null) {
      assert.ok(Math.abs(delta - tc.expectedDelta) < 1e-2, `${tc.name} delta ${delta} vs ${tc.expectedDelta}`);
    } else {
      assert.ok(delta < -10, `${tc.name} expected negative cutout delta, got ${delta}`);
    }

    const dsl = decompileStudioDocToBarocad(res.doc);
    const rt = compileBarocad(dsl);
    assert.equal(rt.ok, true, `${tc.name} round-trip failed: ${rt.ok ? '' : rt.errors.join('; ')}`);
    if (rt.ok) {
      const rtVol = rt.evalResult.bodies[0].volume ?? 0;
      assert.ok(Math.abs(vol - rtVol) < 1e-3, `${tc.name} round-trip drift: ${vol} vs ${rtVol}`);
    }
  }
});

test('decompiler preserves branched as <id> plastic and sheet-metal modifiers and repeated frame/end_cap/gusset transforms (#5648, #5653)', () => {
  const aabbOfBody = (b: { readonly mesh: { readonly positions: ArrayLike<number> } }) => {
    const p = b.mesh.positions;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[i + k]);
        max[k] = Math.max(max[k], p[i + k]);
      }
    }
    return { min, max };
  };

  const assertFullRoundTrip = (
    label: string,
    src: string,
    expectedBodies: number,
    expectedApps?: number,
    expectedVol?: number,
    expectedTextMatch?: RegExp,
  ) => {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile1 failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) return;
    const ev1 = evaluateDoc(c1.doc, 1);
    assert.equal(ev1.ok, true, `${label} eval1 failed: ${ev1.ok ? '' : ev1.message}`);
    if (!ev1.ok) return;
    assert.equal(ev1.bodies.length, expectedBodies, `${label} initial body count`);

    const decompiled = decompileStudioDocToBarocad(c1.doc);
    if (expectedTextMatch) {
      assert.match(decompiled, expectedTextMatch, `${label} decompiled DSL mismatch:\n${decompiled}`);
    }
    const c2 = compileBarocad(decompiled);
    assert.equal(c2.ok, true, `${label} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}\n${decompiled}`);
    if (!c2.ok) return;
    const ev2 = evaluateDoc(c2.doc, 1);
    assert.equal(ev2.ok, true, `${label} eval2 failed: ${ev2.ok ? '' : ev2.message}\n${decompiled}`);
    if (!ev2.ok) return;

    assert.equal(ev2.bodies.length, expectedBodies, `${label} round-trip body count`);
    const a1 = Object.keys(c1.doc.render?.appearances ?? {}).length;
    const a2 = Object.keys(c2.doc.render?.appearances ?? {}).length;
    if (expectedApps !== undefined) {
      assert.equal(a1, expectedApps, `${label} initial appearance count`);
    }
    assert.equal(a2, a1, `${label} round-trip appearance count`);

    const c1Colors = Object.values(c1.doc.bodies ?? {}).map((b) => b.color ?? '').sort();
    const c2Colors = Object.values(c2.doc.bodies ?? {}).map((b) => b.color ?? '').sort();
    assert.deepEqual(c2Colors, c1Colors, `${label} round-trip body colors`);

    const v1 = ev1.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const v2 = ev2.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    if (expectedVol !== undefined) {
      assert.ok(Math.abs(v1 - expectedVol) < 1e-3, `${label} volume ${v1} vs ${expectedVol}`);
    }
    assert.equal(Math.abs(v1 - v2), 0, `${label} round-trip volume drift ${v1} vs ${v2}`);

    const bb1 = ev1.bodies.map(aabbOfBody).sort((x, y) => (x.min[0] - y.min[0]) || (x.min[1] - y.min[1]) || (x.min[2] - y.min[2]));
    const bb2 = ev2.bodies.map(aabbOfBody).sort((x, y) => (x.min[0] - y.min[0]) || (x.min[1] - y.min[1]) || (x.min[2] - y.min[2]));
    for (let i = 0; i < bb1.length; i++) {
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(bb1[i].min[k] - bb2[i].min[k]) < 1e-6, `${label} body ${i} min[${k}] mismatch`);
        assert.ok(Math.abs(bb1[i].max[k] - bb2[i].max[k]) < 1e-6, `${label} body ${i} max[${k}] mismatch`);
      }
    }
  };

  // #5648: All 5 plastic modifiers branched with `as <id>` (including diagonal rib and distinct appearances)
  assertFullRoundTrip(
    'plastic-5-branch',
    `
box body size=[100, 80, 24] at=[0, 0, 12]
shell body t=2 open=top
rib body from=[-30, 0] to=[30, 0] t=1.5 h=8 at_z=2 as r_mid
rib body from=[-30, 10, 2] to=[30, 20, 2] t=1.5 h=8 dir=[0, 0, 1] as r_diag
boss body od=10 id=4 h=12 at=[-25, -20] face=floor as b_fl
lip_groove body kind=lip h=2 t=1 face=top as lip_b
snap_fit body at=[0, -35] len=8 w=5 t=1.5 hook=1 face=floor as snap_b
vent body pattern=grid w=30 h=20 rib_w=2 slot_w=3 at=[0, 0] face=bottom as vent_b
transform r_mid color="#111111"
transform r_diag color="#222222"
transform b_fl color="#333333"
transform lip_b color="#444444"
transform snap_b color="#555555"
transform vent_b color="#666666"
`,
    6,
  );

  // #5648: Branched bosses with materials + chained modifier recovering terminal `as <id>` name
  assertFullRoundTrip(
    'plastic-chained-branch',
    `
material red base="#ff0000"
material grn base="#00ff00"
box body size=[80, 60, 20] at=[0, 0, 10]
shell body t=2 open=top
boss body od=10 id=4 h=12 at=[-20, -15] face=floor draft=1 ribs=3 as b_fl
rib b_fl from=[-10, 0] to=[10, 0] t=1.5 h=6 at_z=2
boss body od=10 id=4 h=12 at=[20, -15] face=floor draft=1 ribs=3 as b_fr
transform b_fl material=red
transform b_fr material=grn
`,
    2,
    2,
    undefined,
    /\bas b_fl\b[\s\S]*\bas b_fr\b/,
  );

  // #5648: Branched 4-side flanges & all 5 sheet-metal modifiers (`sheet_convert`, `flange`, `hem`, `louver`, `corner_relief`)
  assertFullRoundTrip(
    'sheet-4-flange-branch',
    `
material alu base="#c0c8d0" metalness=0.9 roughness=0.25
sketch sk1 on xy:
  rect w=80 h=60
sheet base from sk1 t=2 r=2 k=0.5 material=alu
flange base edge="front" len=20 as fl_front
flange base edge="back" len=20 as fl_back
flange base edge="left" len=20 as fl_left
flange base edge="right" len=20 as fl_right
`,
    4,
    4,
  );

  assertFullRoundTrip(
    'sheet-5-branch',
    `
box solid_b size=[80, 60, 2]
sheet_convert solid_b r=2 t=2 face=top as sh_a
sheet_convert solid_b r=2 t=2 face=bottom as sh_b
flange sh_a edge="front" len=20 as sh_fl
hem sh_a edge="front" type=open len=8 as sh_hem
louver sh_a w=20 h=5 depth=3.5 at=[0, 0] face=top as sh_luv
corner_relief sh_a type=square size=4 edge="front_left" as sh_cr
`,
    5,
  );

  // #5653: Pure-translation repeat bakes `at` into `frame` path without emitting `at=` or child `transform`
  assertFullRoundTrip(
    'frame-repeat-linear-baked',
    `
part leg:
  frame lf path=[[0,0,0],[0,0,400]] profile=rect size=[30,30] wall=2.5
  end_cap cap on lf member=0 end=end fit=over t=3
repeat 4 linear step=[200, 0, 0]:
  place leg
`,
    8,
    0,
    450800,
    /frame leg_2_lf path=\[\[200, 0, 0\], \[200, 0, 400\]\]/,
  );

  // #5653: Rotated non-square frame + gusset + end_cap defers `transform <frameId>` after children (preserves section orientation)
  assertFullRoundTrip(
    'frame-repeat-circular-deferred',
    `
material steel base="#708090" metalness=0.8 roughness=0.3
part leg:
  frame lf path=[[0,0,0],[0,0,200],[120,0,200]] profile=rect size=[40,20] wall=2.5 material=steel
  gusset g1 on lf point=1 legs=[40,40] t=4 color="#ffaa00"
  end_cap cap on lf member=0 end=start fit=over t=3 color="#222222"
repeat 4 circular axis=z angle=360:
  place leg at=[100, 0, 0]
`,
    16,
    8,
  );

  // #5653: Single-segment frame + child material under pure-translation repeat + nested subassembly repeat
  assertFullRoundTrip(
    'frame-subassembly-repeat',
    `
material steel base="#708090" metalness=0.8 roughness=0.3
material rubber base="#181818" roughness=0.9
part leg:
  frame lf path=[[0,0,0],[0,0,200]] profile=rect size=[30,30] wall=2.5 material=steel
  end_cap cap on lf member=0 end=end fit=over t=3 material=rubber
subassembly pair:
  place leg as a at=[0, 0, 0]
  place leg as b at=[0, 200, 0]
repeat 2 linear step=[400, 0, 0]:
  place pair
`,
    8,
    8,
  );
});

test('shell -> draft -> rib/boss compiles cleanly across non-crossing and wall-crossing angles (#5647)', () => {
  for (const [angle, wall, tail] of [
    [1, 1.5, 'boss body od=10 id=4 h=8 at=[0, 0, -13.5] face=floor'],
    [1, 1.5, 'rib body from=[-25, 0] to=[25, 0] t=2 h=8 at_z=-13.5'],
    [2, 2.5, 'boss body od=10 id=4 h=8 at=[0, 0, -12.5] face=floor'],
    [3, 2.0, 'rib body from=[-25, 0] to=[25, 0] t=2 h=8 at_z=-13.0'],
  ] as const) {
    const src = `
box body size=[80, 60, 30]
shell body t=${wall} open=top
draft body angle=${angle} axis=z
${tail}
`.trim();
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `a=${angle} w=${wall} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.kernelErrors.length, 0, `a=${angle} w=${wall} kernelErrors: ${res.kernelErrors.join('; ')}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `a=${angle} w=${wall} strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
  }
});

test('corner_relief auto edge selection skips flange-leg/plate-side seams across flat, butt, and mitered flanges (#5672)', () => {
  const base = [
    'sketch base_sk on xy:',
    '  rect w=100 h=60 cx=0 cy=0',
    'sheet base from base_sk t=2 r=2 k=0.45',
  ];
  const scenarios: readonly [string, readonly string[], string][] = [
    ['flat', base, 'corner_relief base type=obround r=2'],
    [
      '1-flange',
      [...base, 'flange base edge=front len=20 angle=90 r=2 dir=up'],
      'corner_relief base type=obround r=2',
    ],
    [
      '2-flange-butt',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=butt',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=butt',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '2-flange-miter',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '4-flange-butt',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=butt',
        'flange base edge=back len=20 angle=90 r=2 dir=up corner=butt',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=butt',
        'flange base edge=right len=20 angle=90 r=2 dir=up corner=butt',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '4-flange-miter-obround',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=back len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=right len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '4-flange-miter-tear-and-louver',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=back len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=right len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=tear r=2\nlouver base w=20 h=6 depth=3 count=2 at=[0, 0, 2] face=top',
    ],
    [
      '4-flange-miter-named-corner',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=back len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=right len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2 edge=front_left',
    ],
    [
      '4-flange-miter-down',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=down corner=miter gap=0.5',
        'flange base edge=back len=20 angle=90 r=2 dir=down corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=down corner=miter gap=0.5',
        'flange base edge=right len=20 angle=90 r=2 dir=down corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '2-flange-miter-45-90',
      [
        ...base,
        'flange base edge=front len=20 angle=45 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      'chassis-flange-hem-closed-louver',
      [
        'sketch base_s on xy:',
        '  rect w=120 h=80',
        'sheet chassis from base_s t=1.5 r=2 k=0.45',
        'flange chassis edge=front len=24 angle=90',
        'flange chassis edge=back len=24 angle=90',
        'hem chassis edge=left type=closed len=10',
        'louver chassis w=28 h=8 depth=3 count=2 at=[0, 0, 0.75]',
      ],
      'corner_relief chassis type=obround r=2',
    ],
    [
      'chassis-flange-hem-open-louver',
      [
        'sketch base_s on xy:',
        '  rect w=120 h=80',
        'sheet chassis from base_s t=1.5 r=2 k=0.45',
        'flange chassis edge=front len=24 angle=90',
        'flange chassis edge=back len=24 angle=90',
        'hem chassis edge=left type=open len=10 gap=1',
        'louver chassis w=28 h=8 depth=3 count=2 at=[0, 0, 0.75]',
      ],
      'corner_relief chassis type=obround r=2',
    ],
    [
      'chassis-explicit-leg-plate-seam',
      [
        'sketch base_s on xy:',
        '  rect w=120 h=80',
        'sheet chassis from base_s t=1.5 r=2 k=0.45',
        'flange chassis edge=front len=24 angle=90',
        'flange chassis edge=back len=24 angle=90',
        'hem chassis edge=left type=closed len=10',
        'louver chassis w=28 h=8 depth=3 count=2 at=[0, 0, 0.75]',
      ],
      'corner_relief chassis type=obround r=2 edge="n1.side2#2|n2.leg.outer"',
    ],
  ];

  for (const [label, prefix, tail] of scenarios) {
    const src = [...prefix, tail].join('\n');
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join('; ')}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `${label} strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
    const rt = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-6, `${label} round-trip relErr=${rt.roundTripVolRelErr}`);
  }

  // Named corners must resolve to distinct quadrant corners instead of collapsing onto Tier 0 front_left.
  const twoMiter = [
    ...base,
    'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
    'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
  ];
  const flRes = compileBarocad([...twoMiter, 'corner_relief base type=obround r=2 edge=front_left'].join('\n'));
  const brRes = compileBarocad([...twoMiter, 'corner_relief base type=obround r=2 edge=back_right'].join('\n'));
  assert.equal(flRes.ok && brRes.ok, true);
  if (flRes.ok && brRes.ok) {
    const flEdge = (flRes.doc.nodes.find((n) => n.kind === 'sheet-corner-relief') as Extract<typeof flRes.doc.nodes[number], { kind: 'sheet-corner-relief' }>).edges[0];
    const brEdge = (brRes.doc.nodes.find((n) => n.kind === 'sheet-corner-relief') as Extract<typeof brRes.doc.nodes[number], { kind: 'sheet-corner-relief' }>).edges[0];
    assert.notEqual(flEdge, brEdge, 'front_left and back_right must resolve to distinct corners');
    assert.equal(brEdge, 'n1.side0|n1.side3');
  }

  // Opposite parallel flanges have no valid flat or 2-bend corner: refuse clearly instead of leaking [EDGE_NOT_SHEET].
  const oppRes = compileBarocad([
    ...base,
    'flange base edge=front len=20 angle=90 r=2 dir=up',
    'flange base edge=back len=20 angle=90 r=2 dir=up',
    'corner_relief base type=obround r=2',
  ].join('\n'));
  assert.equal(oppRes.ok, false);
  if (!oppRes.ok) {
    assert.match(oppRes.errors.join('\n'), /could not find a valid sheet corner edge/);
    assert.doesNotMatch(oppRes.errors.join('\n'), /EDGE_NOT_SHEET/);
  }

  // Explicit invalid persistent edge keys must still pass through and surface kernel [EDGE_NOT_SHEET].
  const explicitBad = compileBarocad([
    ...twoMiter,
    'corner_relief base type=obround r=2 edge="n1.side0|n2.leg.outer"',
  ].join('\n'));
  assert.equal(explicitBad.ok, false);
  if (!explicitBad.ok) {
    assert.match(explicitBad.errors.join('\n'), /EDGE_NOT_SHEET/);
  }

  // Applying corner_relief edge=front_left twice on a 2-flange miter tray must NOT spill across the plate to back_right.
  const doubleFrontLeft = compileBarocad([
    ...twoMiter,
    'corner_relief base type=obround r=2 edge=front_left',
    'corner_relief base type=obround r=2 edge=front_left',
  ].join('\n'));
  assert.equal(doubleFrontLeft.ok, false, 'second corner_relief at front_left must fail instead of spilling to back_right');
  if (!doubleFrontLeft.ok) {
    assert.match(doubleFrontLeft.errors.join('\n'), /could not find valid sheet corner "front_left"/);
  }

  // When a non-sheet modifier (vent/boss) clears part.sheet, semantic edge=front_left must preserve [NOT_A_SHEET].
  const afterBoss = compileBarocad([
    ...base,
    'boss base od=12 id=4 h=8 at=[0, 0, 2]',
    'corner_relief base type=obround r=2 edge=front_left',
  ].join('\n'));
  assert.equal(afterBoss.ok, false);
  if (!afterBoss.ok) {
    assert.match(afterBoss.errors.join('\n'), /NOT_A_SHEET/);
  }
});

test('4-flange miter tray picks base-plate edge=right and supports xy/xz/yz/tilted sheet corner_relief frames', () => {
  const fourMiterAllReliefs = [
    'sketch s on xy:',
    '  rect w=100 h=80',
    'sheet sh from s t=2 r=2 k=0.5',
    'flange sh edge=front len=25 angle=90 corner=miter',
    'flange sh edge=back len=25 angle=90 corner=miter',
    'flange sh edge=left len=25 angle=90 corner=miter',
    'flange sh edge=right len=25 angle=90 corner=miter',
    'corner_relief sh type=circular size=4 edge=front_left',
    'corner_relief sh type=circular size=4 edge=front_right',
    'corner_relief sh type=circular size=4 edge=back_left',
    'corner_relief sh type=circular size=4 edge=back_right',
  ].join('\n');
  const trayRes = compileBarocad(fourMiterAllReliefs);
  assert.equal(trayRes.ok, true, trayRes.ok ? '' : trayRes.errors.join('; '));
  if (trayRes.ok) {
    assert.equal(trayRes.kernelErrors.length, 0, trayRes.kernelErrors.join('; '));
    const flanges = trayRes.doc.nodes.filter((n) => n.kind === 'sheet-flange') as Extract<typeof trayRes.doc.nodes[number], { kind: 'sheet-flange' }>[];
    assert.equal(flanges.length, 4);
    assert.equal(flanges[3].edges[0], 'n1.side0|n1.top', 'edge=right must pick base-plate -Y edge instead of flange tip rim');
    const reliefs = trayRes.doc.nodes.filter((n) => n.kind === 'sheet-corner-relief') as Extract<typeof trayRes.doc.nodes[number], { kind: 'sheet-corner-relief' }>[];
    assert.equal(reliefs.length, 4);
    assert.equal(new Set(reliefs.map((r) => r.edges[0])).size, 4, 'all 4 semantic corner reliefs must target distinct corners');
    for (const { key, brep } of partBreps(trayRes.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `4-flange tray strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
    const rt = verifyBarocadScript(fourMiterAllReliefs, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `4-flange tray round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `4-flange tray relErr=${rt.roundTripVolRelErr}`);
  }

  // Oriented sheet planes: xy, xz, yz, and tilted (rot=[30, 0, 0]) with omitted and semantic corner_relief edges.
  const orientedCases: readonly [string, string][] = [
    ['xy-auto', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['xz-auto', [
      'sketch s on xz:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['xz-semantic', [
      'sketch s on xz:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'flange sh edge=left len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4 edge=front_left',
      'corner_relief sh type=circular size=4 edge=back_right',
    ].join('\n')],
    ['yz-auto', [
      'sketch s on yz:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=left len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['yz-semantic', [
      'sketch s on yz:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'flange sh edge=left len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4 edge=front_left',
      'corner_relief sh type=circular size=4 edge=back_right',
    ].join('\n')],
    ['tilted-rot30', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[30, 0, 0]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4 edge=back_right',
    ].join('\n')],
    ['yaw-rot-z30', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[0, 0, 30]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'hem sh edge=left type=closed len=10',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['tilted-yaw-rot30-45-60-at', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[30, 45, 60] at=[100, -50, 25]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'hem sh edge=left type=closed len=10',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['yaw-rot-z30-front-back', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[0, 0, 30]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'hem sh edge=back type=closed len=10',
    ].join('\n')],
    ['tilted-yaw-rot30-45-60-at-front-back', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[30, 45, 60] at=[100, -50, 25]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'hem sh edge=back type=closed len=10',
    ].join('\n')],
    ['4-flange-plus-5th-return-flange-front', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=25 angle=90 corner=miter',
      'flange sh edge=back len=25 angle=90 corner=miter',
      'flange sh edge=left len=25 angle=90 corner=miter',
      'flange sh edge=right len=25 angle=90 corner=miter',
      'flange sh edge=front len=10 angle=90',
    ].join('\n')],
  ];

  for (const [label, src] of orientedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join('; ')}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `${label} strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
    const rt = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} round-trip relErr=${rt.roundTripVolRelErr}`);
  }
});

test('#5673 regression & subassembly frame+gusset+end_cap preserves res.instances across round-trip', () => {
  const aabb = (b: { readonly mesh: { readonly positions: ArrayLike<number> } }) => {
    const p = b.mesh.positions;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[i + k]);
        max[k] = Math.max(max[k], p[i + k]);
      }
    }
    return { min, max };
  };
  const maxAabbDelta = (
    bs1: readonly { readonly mesh: { readonly positions: ArrayLike<number> } }[],
    bs2: readonly { readonly mesh: { readonly positions: ArrayLike<number> } }[],
  ): number => {
    const b1 = bs1.map(aabb).sort((a, b) => (a.min[0] - b.min[0]) || (a.min[1] - b.min[1]) || (a.min[2] - b.min[2]));
    const b2 = bs2.map(aabb).sort((a, b) => (a.min[0] - b.min[0]) || (a.min[1] - b.min[1]) || (a.min[2] - b.min[2]));
    let md = 0;
    for (let i = 0; i < b1.length; i++) {
      for (let k = 0; k < 3; k++) {
        md = Math.max(md, Math.abs(b1[i].min[k] - b2[i].min[k]), Math.abs(b1[i].max[k] - b2[i].max[k]));
      }
    }
    return md;
  };

  // Exact #5673 minimal repro (translated) and rotated non-square variant
  for (const [label, src] of [
    ['5673_at', [
      'part truss_sys at=[10,20,30]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[16, 16] wall=2 corner=miter',
      '  gusset g1 on truss point=1 legs=[25,25] t=4',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3',
    ].join('\n')],
    ['5673_rot_nonsq', [
      'part truss_sys at=[10,20,30] rot=[15,25,35]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[24, 12] wall=2 corner=miter',
      '  gusset g1 on truss point=1 legs=[25,25] t=4',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3',
    ].join('\n')],
  ] as const) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
    assert.equal(v.ok, true, `${label} verify failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 4);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-12, `${label} volErr=${v.roundTripVolRelErr}`);
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true);
    if (c1.ok) {
      const bodyKeys = Object.keys(c1.doc.bodies ?? {});
      assert.ok(bodyKeys.some((k) => k.endsWith('_part0')) && bodyKeys.some((k) => k.endsWith('_part1')), bodyKeys.join(','));
      assert.ok(!bodyKeys.some((k) => k.endsWith('_negative') || k.endsWith('_positive')), bodyKeys.join(','));
      const d1 = decompileStudioDocToBarocad(c1.doc);
      const c2 = compileBarocad(d1);
      assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}`);
      if (c2.ok) assert.ok(maxAabbDelta(c1.evalResult!.bodies, c2.evalResult!.bodies) <= 1e-5);
    }
  }

  // Nested subassembly containing transformed part with frame + gusset + end_cap preserves res.instances (6 -> 6)
  for (const [label, src, expectedApps] of [
    ['subasm_frame_instances', [
      'part truss_sys at=[10,20,30] rot=[0,0,30]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[16, 16] wall=2 corner=miter',
      '  gusset g1 on truss point=1 legs=[25,25] t=4',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3',
      'subassembly bay:',
      '  place truss_sys as t1 at=[0,0,0]',
      '  place truss_sys as t2 at=[0,0,100]',
      'place bay as b1 at=[0,0,0]',
      'place bay as b2 at=[200,0,0] rot=[0,0,45]',
    ].join('\n'), 0],
    ['subasm_frame_instances_materials', [
      'material steel base="#708090" metalness=0.8 roughness=0.3',
      'part truss_sys at=[10,20,30]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[16, 16] wall=2 corner=miter material=steel',
      '  gusset g1 on truss point=1 legs=[25,25] t=4 color="#ffaa00"',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3 color="#222222"',
      'subassembly bay:',
      '  place truss_sys as t1 at=[0,0,0]',
      '  place truss_sys as t2 at=[0,0,100]',
      'place bay as b1 at=[0,0,0]',
      'place bay as b2 at=[200,0,0] rot=[0,0,45]',
    ].join('\n'), 8],
    ['subasm_frame_instances_shifted_gusset', [
      'part truss_sys at=[10,20,30] rot=[0,0,30]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[16, 16] wall=2 corner=miter',
      '  gusset g1 on truss point=1 legs=[25,25] t=4',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3',
      '  transform g1 at=[0,0,5]',
      'subassembly bay:',
      '  place truss_sys as t1 at=[0,0,0]',
      '  place truss_sys as t2 at=[0,0,100]',
      'place bay as b1 at=[0,0,0]',
      'place bay as b2 at=[200,0,0] rot=[0,0,45]',
    ].join('\n'), 0],
  ] as const) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile1 failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.instances.length, 6, `${label} initial instances`);
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const d1 = decompileStudioDocToBarocad(c1.doc);
    assert.match(d1, /^subassembly bay:/m, `${label} expected subassembly bay:\n${d1}`);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}\n${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) continue;
    assert.equal(c2.instances.length, 6, `${label} round-trip instances:\n${d1}`);
    assert.deepEqual(
      c2.instances.map((x) => `${x.templateName}:${x.instanceName}`).sort(),
      c1.instances.map((x) => `${x.templateName}:${x.instanceName}`).sort(),
    );
    assert.equal(c2.evalResult!.bodies.length, 16, `${label} body count`);
    assert.equal(Object.keys(c2.doc.render?.appearances ?? {}).length, expectedApps, `${label} appearance count`);
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) <= 1e-12, `${label} vol mismatch: ${vol1} vs ${vol2}`);
    assert.ok(maxAabbDelta(c1.evalResult!.bodies, c2.evalResult!.bodies) <= 1e-5, `${label} AABB drift`);
  }
});

test('Wave 6D-1: frame_base_plate, frame_corner_bracket, and weld_bead compile to strict watertight B-Reps with exact closed-form volumes and round-trip parity', () => {
  // 1. frame_base_plate separate (4-bolt rounded rect) + joined (2-bolt rotated) + on multi-member frame (member=0)
  const plateSeparateSrc = [
    'frame col path=[[0, 0, 0], [0, 0, 120]] profile=rect size=[40, 40] wall=3 r=4',
    'frame_base_plate foot on col face=bottom w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14 color="#475569"',
  ].join('\n');
  const expectedPlateVol = (90 * 90 - (4 - Math.PI) * 6 * 6 - 4 * Math.PI * 25) * 8;
  const cSep = compileBarocad(plateSeparateSrc);
  assert.equal(cSep.ok, true, cSep.ok ? '' : cSep.errors.join('; '));
  if (cSep.ok) {
    assert.equal(cSep.evalResult!.bodies.length, 2);
    const footBody = cSep.evalResult!.bodies.find((b) => cSep.doc.bodies[b.key]?.name === 'foot')!;
    assert.ok(footBody, 'missing foot body');
    assert.ok(Math.abs(footBody.volume! - expectedPlateVol) < 1e-2, `foot vol=${footBody.volume} vs ${expectedPlateVol}`);
    const rt = verifyBarocadScript(plateSeparateSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, rt.errors.join('; '));
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `sep rtErr=${rt.roundTripVolRelErr}`);
  }

  const plateJoinSrc = [
    'frame col path=[[0, 0, 0], [0, 0, 100]] profile=rect size=[40, 40] wall=3 r=4',
    'frame_base_plate col_foot on col face=top w=100 len=60 t=6 r=4 bolts=2-bolt bolt_d=11 margin=15 angle=15 join=true',
  ].join('\n');
  const rtJoin = verifyBarocadScript(plateJoinSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtJoin.ok, true, rtJoin.errors.join('; '));
  assert.ok((rtJoin.roundTripVolRelErr ?? 1) <= 1e-6, `join rtErr=${rtJoin.roundTripVolRelErr}`);

  // Multi-member frame: frame_base_plate with member=0 + gusset + end_cap + weld_bead (endpoint + gusset + inner on separate joint)
  const weldFrameSrc = [
    'frame f path=[[0, 0, 0], [0, 0, 800], [500, 0, 400], [0, 0, 400]] segments=[[0, 1], [2, 3]] profile=rect size=[40, 40] wall=3 corner=miter tee=butt',
    'gusset g on f point=3 members=[0, 1] along=1 legs=[120, 100] t=5 clip=15',
    'end_cap cap on f member=1 end=start fit=over t=4',
    'frame_base_plate base0 on f member=0 face=bottom w=100 len=100 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14',
    'weld_bead wb_end on f member=1 end=end leg=3',
    'weld_bead wb_g on f gusset=g leg=3',
    'frame f2 path=[[900, 0, 0], [900, 0, 600], [1300, 0, 300], [900, 0, 300]] segments=[[0, 1], [2, 3]] profile=rect size=[40, 40] wall=3 tee=butt',
    'weld_bead wb_in on f2 member=1 end=end leg=2 inner=true',
  ].join('\n');
  const cWeld = compileBarocad(weldFrameSrc);
  assert.equal(cWeld.ok, true, cWeld.ok ? '' : cWeld.errors.join('; '));
  if (cWeld.ok) {
    assert.equal(cWeld.kernelErrors.length, 0, cWeld.kernelErrors.join('; '));
    for (const { key, brep } of partBreps(cWeld.doc)) {
      const check = checkBrep(brep, { strict: true });
      assert.equal(check.valid, true, `weld frame invalid ${key}: ${check.issues.join('; ')}`);
    }
    const wbEnd = cWeld.evalResult!.bodies.find((b) => cWeld.doc.bodies[b.key]?.name === 'wb_end')!;
    const wbG = cWeld.evalResult!.bodies.find((b) => cWeld.doc.bodies[b.key]?.name === 'wb_g')!;
    const wbIn = cWeld.evalResult!.bodies.find((b) => cWeld.doc.bodies[b.key]?.name === 'wb_in')!;
    assert.ok(wbEnd && wbEnd.volume! > 0, 'wb_end positive volume');
    assert.ok(wbG && wbG.volume! > 0, 'wb_g positive volume');
    assert.ok(wbIn && wbIn.volume! > 0, 'wb_in positive volume');
    const dsl = decompileStudioDocToBarocad(cWeld.doc);
    assert.match(dsl, /^frame_base_plate base0 on f member=0/m);
    assert.match(dsl, /^weld_bead wb_end on f member=1 end=end leg=3/m);
    assert.match(dsl, /^weld_bead wb_g on f gusset=g leg=3/m);
    assert.match(dsl, /^weld_bead wb_in on f2 member=1 end=end leg=2 inner=true/m);
    const rtWeld = verifyBarocadScript(weldFrameSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtWeld.ok, true, rtWeld.errors.join('; '));
    assert.ok((rtWeld.roundTripVolRelErr ?? 1) <= 1e-6, `weld rtErr=${rtWeld.roundTripVolRelErr}`);
  }

  // 2. frame_corner_bracket: twin-side (slotted), center-rib (rotated), and none (2 holes per leg, tilted axis=x)
  const cbSrc = [
    'frame_corner_bracket cb1 style=twin-side leg_len=40 leg_h=40 w=36 t=6 gusset_t=5 bolt_d=8.5 slot_len=6 holes=1 at=[0, 0, 0]',
    'frame_corner_bracket cb2 style=center leg_len=48 leg_h=48 w=44 t=6 gusset_t=6 bolt_d=6.6 slot_len=0 holes=1 at=[90, 20, 10] rot=[0, 0, 90]',
    'frame_corner_bracket cb3 style=none leg_len=64 leg_h=64 w=30 t=6 bolt_d=8.5 holes=2 axis=x at=[180, 0, 20]',
  ].join('\n');
  const cCb = compileBarocad(cbSrc);
  assert.equal(cCb.ok, true, cCb.ok ? '' : cCb.errors.join('; '));
  if (cCb.ok) {
    assert.equal(cCb.evalResult!.bodies.length, 3);
    const b1 = cCb.evalResult!.bodies[0].mesh.bounds;
    assert.ok(Math.abs(b1.min[0]) < 0.08 && Math.abs(b1.max[0] - 40) < 0.08);
    assert.ok(Math.abs(b1.min[1] + 18) < 0.08 && Math.abs(b1.max[1] - 18) < 0.08);
    assert.ok(Math.abs(b1.min[2]) < 0.08 && Math.abs(b1.max[2] - 40) < 0.08);
    const rtCb = verifyBarocadScript(cbSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtCb.ok, true, rtCb.errors.join('; '));
    assert.ok((rtCb.roundTripVolRelErr ?? 1) <= 1e-6, `cb rtErr=${rtCb.roundTripVolRelErr}`);
  }
});

test('multi-part and subassembly decompile normalizes plastic/sheet face refs and remaps persistent n<k>.<face> safely', () => {
  // 1. Exact #5717 10-line reproducer (dummy + tbox_shell fillet + shell + vent inside subassembly)
  const repro5717 = `
part dummy:
  box d size=[10, 10, 10] at=[0, 0, 5]

part tbox_shell:
  box outer size=[76, 68, 36] at=[0, 0, 18]
  fillet outer r=2.0 edges=vertical
  shell outer t=2.5 open=bottom
  vent outer pattern=slots w=34 h=22 count=4 at=[0, 0, 36] face=top

subassembly tbox_sub:
  place tbox_shell as shell at=[0, 0, 0]

place tbox_sub as tbox at=[100, 0, 100]
`.trim();
  const cRepro = compileBarocad(repro5717);
  assert.equal(cRepro.ok, true, cRepro.ok ? '' : cRepro.errors.join('; '));
  if (cRepro.ok) {
    const dec = decompileStudioDocToBarocad(cRepro.doc);
    assert.match(dec, /\bvent\b.*\bface=top\b/, `expected semantic face=top in decompiled output:\n${dec}`);
    assert.doesNotMatch(dec, /face="n\d+\.top"/, `unexpected raw n*.top face ref:\n${dec}`);
  }
  const vRepro = verifyBarocadScript(repro5717, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRepro.ok, true, vRepro.errors.join('; '));
  assert.equal(vRepro.bodyCount, 2);
  assert.ok((vRepro.roundTripVolRelErr ?? Infinity) <= 1e-6, `repro rtErr=${vRepro.roundTripVolRelErr}`);

  // 2. Multi-part + subassembly combining vent (top), louver (sheet top), and boss (top + front side1) preceded by dummy
  const multiSrc = `
part dummy:
  box d size=[12, 12, 12] at=[0, 0, 6]

part vent_unit:
  box outer size=[70, 60, 30] at=[0, 0, 15]
  fillet outer r=2 edges=vertical
  shell outer t=2.5 open=bottom
  vent outer pattern=slots w=30 h=20 count=4 at=[0, 0, 30] face=top

part louver_unit:
  sketch p on xy:
    rect w=80 h=50
  sheet sh from p t=2 r=2
  louver sh w=24 h=6 depth=3.5 at=[0, 0] face=top

part boss_unit:
  box blk size=[50, 40, 20] at=[0, 0, 10]
  boss blk od=10 id=4 h=8 at=[0, 0, 20] face=top
  boss blk od=8 id=3 h=6 at=[25, 0, 10] face=front

subassembly enc_sub:
  place vent_unit as v at=[0, 0, 0]
  place louver_unit as lv at=[100, 0, 0]
  place boss_unit as bs at=[200, 0, 0]

place enc_sub as enc at=[50, 20, 40]
`.trim();
  const cMulti = compileBarocad(multiSrc);
  assert.equal(cMulti.ok, true, cMulti.ok ? '' : cMulti.errors.join('; '));
  if (cMulti.ok) {
    const dec = decompileStudioDocToBarocad(cMulti.doc);
    assert.match(dec, /\bvent\b.*\bface=top\b/, dec);
    assert.match(dec, /\blouver\b.*\bface=top\b/, dec);
    assert.match(dec, /\bboss\b.*\bface=top\b/, dec);
    assert.match(dec, /\bboss\b.*\bface=front\b/, dec);
    assert.doesNotMatch(dec, /face="n\d+\.(top|side\d+)"/, dec);
  }
  const vMulti = verifyBarocadScript(multiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMulti.ok, true, vMulti.errors.join('; '));
  assert.equal(vMulti.bodyCount, 4);
  assert.ok((vMulti.roundTripVolRelErr ?? Infinity) <= 1e-6, `multi rtErr=${vMulti.roundTripVolRelErr}`);

  // 3. Structural persistent-face remap when raw face="n1.side1" / "n1.top" is shifted by preceding geometry,
  //    plus strict refusal when two unioned solids make n*.side1 ambiguous
  const shiftedRawSrc = `
box dummy size=[10, 10, 10] at=[-60, 0, 5]
part shifted_box:
  box b size=[40, 30, 20] at=[0, 0, 10]
  boss b od=8 id=3 h=6 at=[20, 0, 10] face="n1.side1"
  vent b pattern=slots w=20 h=14 count=3 at=[0, 0, 20] face="n1.top"
place shifted_box as sb at=[80, 0, 0]
`.trim();
  const vShifted = verifyBarocadScript(shiftedRawSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vShifted.ok, true, vShifted.errors.join('; '));
  assert.ok((vShifted.roundTripVolRelErr ?? Infinity) <= 1e-6);

  const ambigSrc = `
box a size=[20, 20, 20] at=[0, 0, 10]
box b size=[20, 20, 20] at=[10, 10, 10]
union a b
boss a od=6 id=2 h=5 at=[20, 10, 10] face="n9.side1"
`.trim();
  const cAmbig = compileBarocad(ambigSrc);
  assert.equal(cAmbig.ok, false);
  if (!cAmbig.ok) assert.match(cAmbig.errors.join('\n'), /could not find planar face "n9\.side1"/);
});

test('Wave 7C enclosure, joinery, sheet-metal forming/flanges, T-slot, and frame attachments compile strictBrep and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string, number])[] = [
    [
      'cable_grommet',
      'box panel size=[60, 40, 4] at=[0, 0, 2]\ncable_grommet panel bore=8 style=round collar_h=4 collar_wall=2 face=top',
      1,
    ],
    [
      'connector_opening_and_body',
      'box panel size=[40, 20, 10] at=[20, 10, 5]\nconnector_opening panel row="usb_c" shape=stadium w=8.34 h=2.56 depth=6.2 body_shape=stadium body_w=8.25 body_h=2.4 body_len=6.51 keepout_margin=1 keepout_depth=15 face=top at=[20, 10, 10]\nconnector_body plug opening=panel',
      2,
    ],
    [
      'panel_cutout',
      'box panel size=[50, 40, 4] at=[0, 0, 2]\npanel_cutout panel d=16 style=double-d flat=13.6 face=top',
      1,
    ],
    [
      'keyhole_slot',
      'box panel size=[50, 40, 6] at=[0, 0, 3]\nkeyhole_slot panel head_d=12 neck_w=6 len=18 style=through face=top',
      1,
    ],
    [
      'captive_nut_slot',
      'box panel size=[50, 40, 12] at=[0, 0, 6]\ncaptive_nut_slot panel af=8 nut_d=4 bolt_d=5.2 entry=top face=top',
      1,
    ],
    [
      'living_hinge',
      'box panel size=[80, 50, 3] at=[0, 0, 1.5]\nliving_hinge panel pattern=staggered len=24 w=36 slit_w=1.2 pitch=3 bridge=3 face=top',
      1,
    ],
    [
      'crush_rib',
      'box blk size=[40, 40, 20] at=[0, 0, 10]\nhole blk d=16 through=true at=[0, 0, 10]\ncrush_rib blk count=3 profile=pointed h=0.8 w=1.6 face=inner',
      1,
    ],
    [
      'tslot',
      'tslot rail path=[[0, 0, 0], [100, 0, 0], [100, 80, 0]] size=20 cells=1 open_slots=4 corner=miter',
      2,
    ],
    [
      'dogbone',
      'sketch p on xy:\n  polygon [[0, 0], [60, 0], [60, 40], [40, 40], [40, 20], [20, 20], [20, 40], [0, 40]]\nextrude blk from p depth=6\ndogbone blk bit_d=4 style=classic-dogbone faces=[top]',
      1,
    ],
    [
      'finger_joint',
      'sketch sa on xy:\n  rect w=80 h=6 cx=0 cy=3\nextrude pa from sa depth=40\nsketch sb on yz:\n  rect w=60 h=6 cx=0 cy=3\nextrude pb from sb depth=40\nfinger_joint pa pb count=5 clearance=0.1',
      2,
    ],
    [
      'tab_and_slot',
      'box pb size=[100, 60, 2] at=[50, 30, 1]\nsketch sa on xz at=[0, 30, 2]:\n  rect w=80 h=30 cx=50 cy=15\nextrude pa from sa depth=2\ntab_and_slot pa pb edge="n4.bottom|n4.side0" face=top len=10 h=2 count=3 pitch=22 offset=10 clearance=0.1 through=true',
      2,
    ],
    [
      'sheet_jog',
      'sketch sk on xy:\n  rect w=80 h=60\nsheet sh from sk t=2 r=2\nsheet_jog sh edge=front offset=10 len=16 angle=90',
      1,
    ],
    [
      'sheet_dimple',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_dimple sh shape=round size=14 depth=3 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_bead',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_bead sh path=[[40, 50], [100, 50]] w=8 depth=3 end=rounded dir=up face=top',
      1,
    ],
    [
      'sheet_gusset',
      'sketch sk on xy:\n  rect w=120 h=80 cx=60 cy=40\nsheet sh from sk t=2 r=3\nflange sh edge=front len=50 angle=90\nsheet_gusset sh w=10 leg1=14 leg2=14 profile=triangular stamped=true face=inner',
      1,
    ],
    [
      'sheet_extruded_hole',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_extruded_hole sh d=8 h=4 wall=1.5 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_knockout',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_knockout sh d=20 kerf=1.5 tabs=4 tab_w=2 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_lance_tab',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_lance_tab sh len=16 w=10 bend_angle=90 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_bridge_lance',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_bridge_lance sh len=24 w=8 h=4 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_perforate',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_perforate sh pattern=round hole=6 pitch=12 margin=8 face=top',
      1,
    ],
    [
      'sheet_lofted_flange',
      'sketch a on xy at=[0, 0, 0]:\n  polygon [[-20, -20], [20, -20], [20, 20]]\nsketch b on xy at=[0, 0, 30]:\n  polygon [[-15, -15], [15, -15], [15, 15]]\nsheet_lofted_flange lf from [a, b] t=2 r=3 k=0.44 forming=formed facets=4',
      1,
    ],
    [
      'sheet_path_flange',
      'sheet_path_flange pf path=[[0, 0], [40, 0]] side=left width=18 len=16 angle=90 t=1.5 r=2 k=0.44',
      1,
    ],
    [
      'frame_clamp',
      'box plate size=[100, 60, 6] at=[0, 0, 3]\nframe_clamp cl on plate face=top center=[0, 0] style=u-strap tube_d=20 band_w=16 t=3 ear_len=14 bolt_d=5.5 join=false',
      2,
    ],
    [
      'frame_lug',
      'box col size=[40, 40, 100] at=[0, 0, 50]\nframe_lug lg on col face=top center=[0, 0] style=single w=24 h=20 t=6 hole_d=10 join=false',
      2,
    ],
    [
      'frame_splice',
      'box beam size=[200, 50, 50] at=[0, 0, 25]\nframe_splice sp on beam face=top center=[0, 0] len=120 w=44 t=6 chamfer=4 bolt_d=8.4 bolts_per_side=2 rows=2 seam_span=32 pitch=24 row_gauge=24 join=false',
      2,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `Wave 7C [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, expectedBodies, `Wave 7C [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `Wave 7C [${label}] rtErr=${res.roundTripVolRelErr}`);
  }

  // Multi-part / subassembly semantic face normalization check (no stale n1.top emitted)
  const multiSrc = `
part spacer:
  box sp size=[10, 10, 10] at=[0, 0, 5]
part panel_unit:
  box p size=[60, 40, 4] at=[0, 0, 2]
  cable_grommet p bore=8 style=round collar_h=4 collar_wall=2 face=top
  keyhole_slot p head_d=10 neck_w=5 len=14 at=[16, 0] face=top
subassembly enc:
  place panel_unit as pnl at=[0, 0, 0]
place spacer as s at=[-40, 0, 0]
place enc as e at=[40, 0, 0]
`.trim();
  const cMulti = compileBarocad(multiSrc);
  assert.equal(cMulti.ok, true, cMulti.ok ? '' : cMulti.errors.join('; '));
  if (cMulti.ok) {
    const dsl = decompileStudioDocToBarocad(cMulti.doc);
    assert.doesNotMatch(dsl, /face="n\d+\.top"/, `stale n*.top leaked in Wave 7C decompile:\n${dsl}`);
    assert.match(dsl, /cable_grommet.*\bface=top\b/);
    assert.match(dsl, /keyhole_slot.*\bface=top\b/);
  }
  const vMulti = verifyBarocadScript(multiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMulti.ok, true, vMulti.errors.join('; '));
  assert.ok((vMulti.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Critic R2 regressions:
  // A. frame_clamp / frame_lug / frame_splice trailing transform + placed part x2
  const attachTransformSrc = `
box plate size=[100, 60, 6] at=[0, 0, 3]
frame_clamp cl on plate face=top center=[0, 0] style=u-strap tube_d=20 band_w=16 t=3 ear_len=14 bolt_d=5.5 join=false
transform cl at=[0, 20, 10] rot=[0, 0, 30]
box col size=[40, 40, 100] at=[150, 0, 50]
frame_lug lg on col face=top center=[0, 0] style=single w=24 h=20 t=6 hole_d=10 join=false
transform lg at=[0, 0, 12] rot=[0, 0, 45]
box beam size=[200, 50, 50] at=[0, 120, 25]
frame_splice sp on beam face=top center=[0, 0] len=120 w=44 t=6 chamfer=4 bolt_d=8.4 bolts_per_side=2 rows=2 seam_span=32 pitch=24 row_gauge=24 join=false
transform sp at=[10, 0, 8] rot=[0, 0, 15]
`.trim();
  const cAttach = compileBarocad(attachTransformSrc);
  assert.equal(cAttach.ok, true, cAttach.ok ? '' : cAttach.errors.join('; '));
  if (cAttach.ok) {
    const dsl = decompileStudioDocToBarocad(cAttach.doc);
    assert.doesNotMatch(dsl, /^frame_(clamp|lug|splice)\b[^\n]*\brot=/m, `inline rot= leaked:\n${dsl}`);
    assert.doesNotMatch(dsl, /^frame_(clamp|lug|splice)\b[^\n]*\bat=/m, `inline at= leaked:\n${dsl}`);
    assert.match(dsl, /^transform cl\b/m);
    assert.match(dsl, /^transform lg\b/m);
    assert.match(dsl, /^transform sp\b/m);
  }
  const vAttach = verifyBarocadScript(attachTransformSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vAttach.ok, true, vAttach.errors.join('; '));
  assert.equal(vAttach.bodyCount, 6);
  assert.ok((vAttach.roundTripVolRelErr ?? Infinity) <= 1e-6, `attach rtErr=${vAttach.roundTripVolRelErr}`);

  const placedFrameAttachSrc = `
part clamp_kit:
  box plate size=[100, 60, 6] at=[0, 0, 3]
  frame_clamp cl on plate face=top center=[0, 0] style=u-strap tube_d=20 band_w=16 t=3 ear_len=14 bolt_d=5.5 join=false
place clamp_kit as ck1 at=[0, 0, 0]
place clamp_kit as ck2 at=[150, 0, 0] rot=[0, 0, 90]
`.trim();
  const vPlacedAttach = verifyBarocadScript(placedFrameAttachSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vPlacedAttach.ok, true, vPlacedAttach.errors.join('; '));
  assert.equal(vPlacedAttach.bodyCount, 4);
  assert.ok((vPlacedAttach.roundTripVolRelErr ?? Infinity) <= 1e-6, `placedAttach rtErr=${vPlacedAttach.roundTripVolRelErr}`);

  // B. connector_opening + connector_body inside subassembly + mirror=yz, and after transform on opening
  const connSubSrc = `
part port_panel:
  box p size=[40, 20, 10] at=[20, 10, 5]
  connector_opening p row="usb_c_sub" shape=stadium w=8.34 h=2.56 depth=6.2 body_shape=stadium body_w=8.25 body_h=2.4 body_len=6.51 keepout_margin=1 keepout_depth=15 face=top at=[20, 10, 10]
  connector_body plug opening=p
subassembly io_bay:
  place port_panel as left_io at=[0, 0, 0]
place io_bay as bay_l at=[60, 0, 0] mirror=yz
`.trim();
  const vConnSub = verifyBarocadScript(connSubSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vConnSub.ok, true, vConnSub.errors.join('; '));
  assert.equal(vConnSub.bodyCount, 4);
  assert.ok((vConnSub.roundTripVolRelErr ?? Infinity) <= 1e-6, `connSub rtErr=${vConnSub.roundTripVolRelErr}`);

  const connTransformedSrc = `
box panel size=[40, 20, 10] at=[20, 10, 5]
connector_opening panel row="usb_c_xf" shape=stadium w=8.34 h=2.56 depth=6.2 body_shape=stadium body_w=8.25 body_h=2.4 body_len=6.51 keepout_margin=1 keepout_depth=15 face=top at=[20, 10, 10]
transform panel at=[15, 0, 0]
connector_body plug opening=panel
`.trim();
  const vConnXf = verifyBarocadScript(connTransformedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vConnXf.ok, true, vConnXf.errors.join('; '));
  assert.equal(vConnXf.bodyCount, 2);
  assert.ok((vConnXf.roundTripVolRelErr ?? Infinity) <= 1e-6, `connXf rtErr=${vConnXf.roundTripVolRelErr}`);
});

test('Track A B-Rep hardening: off-origin frame_base_plate join, sphere multi-emboss, flipped blend refusal, and chamfered cable_grommet', () => {
  // A1: frame_base_plate join=true at x=0, x=400, x=-1200
  for (const x of [0, 400, -1200]) {
    const src = [
      `frame col path=[[${x},0,0],[${x},0,120]] profile=rect size=[40,40] wall=3 r=4`,
      'frame_base_plate bp on col face=top w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14 join=true',
    ].join('\n');
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `A1 x=${x}: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 1);
  }

  // A2: simultaneous & sequential off-center sphere surface_emboss / deboss
  for (const src of [
    'sphere s r=25\nsketch sk1 on xy at=[-7,0,35]:\n  circle r=4\nsketch sk2 on xy at=[7,0,35]:\n  circle r=4\nsurface_emboss s face=all sketches=[sk1,sk2] mode=emboss depth=2',
    'sphere s r=25\nsketch sk1 on xy at=[-7,0,35]:\n  circle r=4\nsketch sk2 on xy at=[7,0,35]:\n  circle r=4\nsurface_emboss s face=all sketch=sk1 mode=emboss depth=2\nsurface_emboss s face=all sketch=sk2 mode=emboss depth=2',
    'sphere s r=25\nsketch sk1 on xy at=[-7,0,35]:\n  circle r=4\nsketch sk2 on xy at=[7,0,35]:\n  circle r=4\nsurface_emboss s face=all sketches=[sk1,sk2] mode=deboss depth=1.5',
    'sphere s r=25\nsketch sk1 on xy at=[0,7,35]:\n  circle r=4\nsurface_emboss s face=all sketch=sk1 mode=emboss depth=2',
  ]) {
    const r = compileBarocad(src);
    assert.equal(r.ok, true, `A2 failed: ${r.ok ? '' : r.errors.join('; ')}`);
    if (r.ok) {
      const bs = partBreps(r.doc);
      assert.equal(bs.length, 1);
      assert.equal(checkBrep(bs[0].brep, { strict: true }).valid, true);
    }
  }

  // A3: coplanar flipped blend_surface refused cleanly instead of non-watertight folded mesh
  for (const continuity of ['g1', 'g2']) {
    const r = compileBarocad([
      'box b1 size=[40,40,20] at=[-40,0,0]',
      'box b2 size=[40,40,20] at=[40,0,0]',
      'offset_surface b1 face=top d=0 as s_left',
      'offset_surface b2 face=top d=0 as s_right',
      `blend_surface bl a=s_left edges_a=[front] b=s_right edges_b=[back] continuity=${continuity} flip_a=true flip_b=true`,
    ].join('\n'));
    assert.equal(r.ok, false, `A3 ${continuity} should refuse folded blend`);
    if (!r.ok) assert.match(r.errors.join('\n'), /folds back onto itself|reversed normal/);
  }

  // A4: chamfered solid box + cable_grommet depth=6 (centered, resting on z=0, and off-origin)
  for (const src of [
    'box b size=[60,40,30]\nchamfer b d=2 edges=top\ncable_grommet b face=front bore=10 depth=6',
    'box b size=[60,40,30] at=[0,0,15]\nchamfer b d=2 edges=all\ncable_grommet b face=front bore=8 flange_d=16 flange_depth=2 collar_h=4 collar_wall=2 depth=6',
    'box b size=[60,40,30] at=[100,0,15]\nchamfer b d=2\ncable_grommet b face=top bore=10 depth=6',
    'box b size=[60,40,30] at=[0,100,0]\nchamfer b d=2\ncable_grommet b face=front bore=10 depth=6',
    'box b size=[60,40,30] at=[0,0,100]\nchamfer b d=2\ncable_grommet b face=front bore=10 depth=6',
  ]) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `A4 failed (${src}): ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 1);
  }
});

test('#5850 sheet_path_flange supports from=<sketch> (open path corner_r, closed rounded rect), inline sharp path, and width=/len= combinations with exact round-trip', () => {
  const validCases: [string, string][] = [
    [
      'from open path corner_r=6 with len only',
      'part sheet_adv:\n  sketch sp on xy:\n    path [[0, 0], [40, 0], [40, 30], [70, 30]] corner_r=6\n  sheet_path_flange guard from=sp t=2.0 r=3.0 len=24',
    ],
    [
      'from open path corner_r=12 with width only',
      'part sheet_adv:\n  sketch sp on xy:\n    path [[0, 0], [40, 0], [40, 30], [70, 30]] corner_r=12\n  sheet_path_flange guard from=sp t=2.0 r=3.0 width=14',
    ],
    [
      'from open path corner_r=12 with width and len',
      'part sheet_adv:\n  sketch sp on xy:\n    path [[0, 0], [40, 0], [40, 30], [70, 30]] corner_r=12\n  sheet_path_flange guard from=sp t=2.0 r=3.0 width=14 len=20',
    ],
    [
      'from open path without corner_r on xz plane',
      'sketch sp on xz:\n  path [[0, 0], [50, 0]]\nsheet_path_flange rail from=sp t=2.0 r=3.0 width=16 len=18',
    ],
    [
      'inline sharp 90deg path with width and len',
      'sheet_path_flange guard path=[[0, 0], [40, 0], [40, 30]] t=2.0 r=3.0 width=24 len=24',
    ],
    [
      'inline sharp 90deg path with width only',
      'sheet_path_flange guard path=[[0, 0], [40, 0], [40, 30]] t=2.0 r=3.0 width=18',
    ],
    [
      'inline sharp 90deg path with len only',
      'sheet_path_flange guard path=[[0, 0], [40, 0], [40, 30]] t=2.0 r=3.0 len=18',
    ],
    [
      'inline path with explicit corner_r',
      'sheet_path_flange guard path=[[0, 0], [40, 0], [40, 30]] t=2.0 r=3.0 width=12 len=16 corner_r=10',
    ],
    [
      'from closed rounded rect sketch',
      'sketch rr on xy:\n  rect w=90 h=60 r=18\nsheet_path_flange tray from=rr t=1.5 r=2.0 width=14 len=16',
    ],
    [
      'skewed three_point_plane open path corner_r=14 round-trips with exact orientation',
      'three_point_plane tp p1=[10,-20,30] p2=[50,-20,0] p3=[10,20,30]\nsketch s on tp:\n  path [[0,0],[50,0],[50,40]] corner_r=14\nsheet_path_flange pf from=s t=2 r=2 width=14 len=16',
    ],
    [
      'collinear intermediate vertex pruned for exact round-trip topology face count',
      'sheet_path_flange pf path=[[0,0],[30,0],[60,0],[60,50]] t=2 r=2 width=14 len=16',
    ],
  ];

  for (const [label, src] of validCases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `sheet_path_flange [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `sheet_path_flange [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `sheet_path_flange [${label}] rtErr=${res.roundTripVolRelErr}`);
  }

  // Physically impossible explicit width=24 around explicit corner_r=6 must refuse as geometry_refused (not syntax_error)
  const tightSrc = [
    'part sheet_adv:',
    '  sketch sp on xy:',
    '    path [[0, 0], [40, 0], [40, 30], [70, 30]] corner_r=6',
    '  sheet_path_flange guard from=sp t=2.0 r=3.0 width=24',
  ].join('\n');
  const tightRes = verifyBarocadScript(tightSrc, { strictBrep: true });
  assert.equal(tightRes.ok, false);
  assert.equal(tightRes.diagnostics?.[0]?.kind, 'geometry_refused');
  assert.equal(tightRes.diagnostics?.[0]?.remediation?.action, 'adjust_value');
  assert.match(tightRes.errors[0] ?? '', /BEND_DOES_NOT_FIT/);
});

test('#5851 sheet_dimple and sibling sheet forming ops default to face center and skip flange tip edge faces for face=top/front/bottom', () => {
  const cases: [string, string][] = [
    [
      'flat sheet_dimple omits at= (defaults to face center)',
      'part bracket_flat:\n  sketch lb on xy:\n    rect w=100 h=60\n  sheet base from lb t=2.0 r=2.5 k=0.5\n  sheet_dimple base shape=round size=12 depth=2.0 face=top',
    ],
    [
      'flange dir=up then sheet_dimple face=top picks base skin instead of n2.tip',
      'part bracket_bent:\n  sketch lb on xy:\n    rect w=100 h=60\n  sheet base from lb t=2.0 r=2.5 k=0.5\n  flange base edge=front len=28 angle=90 dir=up\n  sheet_dimple base shape=round size=12 depth=2.0 face=top',
    ],
    [
      'flange dir=up then sheet_dimple face=front centers on vertical flange skin',
      'part bracket_vert:\n  sketch lb on xy:\n    rect w=100 h=60\n  sheet base from lb t=2.0 r=2.5 k=0.5\n  flange base edge=front len=28 angle=90 dir=up\n  sheet_dimple base shape=round size=10 depth=2.0 face=front',
    ],
    [
      'U-channel with two up flanges then sheet_dimple face=top and face=bottom',
      'sketch lb on xy:\n  rect w=100 h=60\nsheet base from lb t=2.0 r=2.5 k=0.5\nflange base edge=front len=28 angle=90 dir=up\nflange base edge=back len=28 angle=90 dir=up\nsheet_dimple base shape=round size=12 depth=2.0 face=top',
    ],
    [
      'flange dir=up then sheet_knockout omits at= on face=top',
      'sketch lb on xy:\n  rect w=100 h=60\nsheet base from lb t=2.0 r=2.5 k=0.5\nflange base edge=front len=28 angle=90 dir=up\nsheet_knockout base d=20 kerf=1.5 tabs=4 tab_w=2 face=top',
    ],
    [
      'flange dir=up then sheet_extruded_hole omits at= on face=top',
      'sketch lb on xy:\n  rect w=100 h=60\nsheet base from lb t=2.0 r=2.5 k=0.5\nflange base edge=front len=28 angle=90 dir=up\nsheet_extruded_hole base d=8 h=4 wall=1.5 face=top',
    ],
    [
      'flange dir=up then sheet_perforate on face=top skips n2.tip',
      'sketch lb on xy:\n  rect w=100 h=60\nsheet base from lb t=2.0 r=2.5 k=0.5\nflange base edge=front len=28 angle=90 dir=up\nsheet_perforate base pattern=round hole=6 pitch=14 margin=10 face=top',
    ],
    [
      'rotated L-bracket (front + left flanges) sheet_dimple face=left selects flange skin over coplanar thin rim',
      'sketch lb on xy:\n  rect w=100 h=80\nsheet sh from lb t=2 r=2.5 k=0.5 at=[20,-10,5] rot=[15,25,35]\nflange sh edge=front len=32 angle=90 dir=up\nflange sh edge=left len=32 angle=90 dir=up\nsheet_dimple sh shape=round size=10 depth=2 face=left',
    ],
  ];

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5851 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `#5851 [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5851 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5881 tab_and_slot resolves semantic edge=front/back/left/right and auto-infers mating edge/face with exact volume & round-trip', () => {
  // Base volumes: pa = 60*40*4 = 9600, pb = 4*40*30 = 4800.
  // 2 tabs of len=10, h=4, thickness=4 add 2*10*4*4 = +320 to pa.
  // 2 slots of (10+0.3)*(4+0.3)*4 = 177.16 each subtract -354.32 from pb.
  const expectedTotalVol = 9600 + 4800 + 2 * 10 * 4 * 4 - 2 * 10.3 * 4.3 * 4;
  for (const [label, line] of [
    ['semantic edge=front face=back', 'tab_and_slot pa pb edge=front face=back len=10 h=4 count=2 offset=5 clearance=0.15'],
    ['auto-inferred edge and face', 'tab_and_slot pa pb len=10 h=4 count=2 offset=5 clearance=0.15'],
  ] as const) {
    const src = [
      'part tab_join:',
      '  box pa size=[60, 40, 4] at=[0, 0, 15]',
      '  box pb size=[4, 40, 30] at=[32, 0, 15]',
      `  ${line}`,
    ].join('\n');
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5881 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 2, `#5881 [${label}] body count`);
    assert.ok(Math.abs(res.totalVolumeMm3 - expectedTotalVol) <= 1.0, `#5881 [${label}] vol=${res.totalVolumeMm3} expected=${expectedTotalVol}`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5881 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('batch polish: centered sheet_bead, inline pulley row hash, sheet_lofted_flange rounded rect & loft axis (#5918, #5865, #5864, #5943)', () => {
  // #5918: centered 120x80 sheet_bead (flat & flanged) succeeds and round-trips cleanly.
  for (const [label, extra] of [['flat', ''], ['flanged', '  flange plate edge=front len=20 angle=90\n']] as const) {
    const beadSrc = `part sheet_feats:\n  sketch lb on xy:\n    rect w=120 h=80\n  sheet plate from lb t=2.0 r=2.0 k=0.5\n${extra}  sheet_bead plate path=[[-20, 15], [20, 15]] w=6 depth=2.5 draft=15 face=top`;
    const rep = verifyBarocadScript(beadSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `#5918 ${label} failed: ${rep.errors.join('; ')}`);
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-6, `#5918 ${label} rtErr=${rep.roundTripVolRelErr}`);
  }
  // Adversarial: genuinely out-of-face, corner-anchored, & shifted (cx=61 cy=41) negative-coord beads still refuse [BEAD_OUT_OF_FACE].
  for (const badSrc of [
    'sketch lb on xy:\n  rect w=120 h=80\nsheet plate from lb t=2.0 r=2.0 k=0.5\nsheet_bead plate path=[[-200, 0], [200, 0]] w=6 depth=2.5 draft=15 face=top',
    'sketch lb on xy:\n  rect w=120 h=80 cx=60 cy=40\nsheet plate from lb t=2.0 r=2.0 k=0.5\nsheet_bead plate path=[[-10, 40], [20, 40]] w=6 depth=2.5 draft=15 face=top',
    'sketch lb on xy:\n  rect w=120 h=80 cx=61 cy=41\nsheet plate from lb t=2.0 r=2.0 k=0.5\nsheet_bead plate path=[[-10, 0], [20, 0]] w=6 depth=2.5 draft=15 face=top',
  ]) {
    const bad = compileBarocad(badSrc);
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.match(bad.errors.join('; '), /BEAD_OUT_OF_FACE/);
      const diag = classifyBarocadError(bad.errors[0], { source: badSrc });
      assert.equal(diag.kind, 'geometry_refused');
      assert.equal(diag.remediation?.action, 'adjust_value');
      assert.equal(diag.remediation?.parameter, 'path');
    }
  }
  // #5918: shell missing face reports unknown_reference with surviving candidate directions.
  const shellBadSrc = 'part non_z_rev:\n  sketch px on xy:\n    polygon [[0, 16], [0, 26], [30, 28], [44, 18], [44, 0], [0, 0]]\n  revolve bell_x from px axis=x angle=360\n  shell bell_x t=2.5 open=left';
  const shellBad = compileBarocad(shellBadSrc);
  assert.equal(shellBad.ok, false);
  if (!shellBad.ok) {
    const diag = classifyBarocadError(shellBad.errors[0], { source: shellBadSrc });
    assert.equal(diag.kind, 'unknown_reference');
    assert.equal(diag.brokenRef?.refKind, 'face');
    assert.equal(diag.brokenRef?.missingRef, 'left');
    assert.ok(diag.brokenRef?.candidates.includes('front') && diag.brokenRef?.candidates.includes('back'), `expected front/back candidates, got ${diag.brokenRef?.candidates}`);
  }

  // #5865: inline matching pulleys share deterministic section-spec row IDs without manual row="...".
  for (const [label, src] of [
    ['flat', 'part drive:\n  pulley p1 type=flat belt_w=14 thickness=2 d=36 w=18 crown=0.5 bore=8 at=[0, 0, 0]\n  pulley p2 type=flat belt_w=14 thickness=2 d=54 w=18 crown=0.5 bore=8 at=[80, 0, 0]\n  belt b1 wheels=[p1, p2]'],
    ['timing', 'part tdrive:\n  pulley t1 type=timing pitch=5 offset=0.57 groove=[[-1.5, 0], [-0.8, 1.8], [0.8, 1.8], [1.5, 0]] teeth=20 w=14 bore=6 at=[0, 0, 0]\n  pulley t2 type=timing pitch=5 offset=0.57 groove=[[-1.5, 0], [-0.8, 1.8], [0.8, 1.8], [1.5, 0]] teeth=30 w=14 bore=6 at=[90, 0, 0]\n  belt tb wheels=[t1, t2]'],
    ['v', 'part vdrive:\n  pulley v1 type=v angle=38 datum_w=11 above=2.5 below=5.5 spacing=15 edge=8 d=50 bore=10 at=[0, 0, 0]\n  pulley v2 type=v angle=38 datum_w=11 above=2.5 below=5.5 spacing=15 edge=8 d=80 bore=10 at=[120, 0, 0]\n  belt vb wheels=[v1, v2]'],
  ] as const) {
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `#5865 ${label} failed: ${rep.errors.join('; ')}`);
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-6, `#5865 ${label} rtErr=${rep.roundTripVolRelErr}`);
  }
  const mismatchPulley = compileBarocad('pulley p1 type=flat belt_w=14 thickness=2 d=36 w=18 bore=8 at=[0, 0, 0]\npulley p2 type=flat belt_w=20 thickness=2 d=54 w=18 bore=8 at=[80, 0, 0]\nbelt b1 wheels=[p1, p2]');
  assert.equal(mismatchPulley.ok, false);
  if (!mismatchPulley.ok) {
    const diag = classifyBarocadError(mismatchPulley.errors[0]);
    assert.equal(diag.kind, 'invalid_params');
    assert.equal(diag.remediation?.parameter, 'row');
  }
  const diffSrcPulley = compileBarocad('pulley p1 type=flat belt_w=14 thickness=2 d=36 w=18 bore=8 source="cat-A" at=[0, 0, 0]\npulley p2 type=flat belt_w=14 thickness=2 d=54 w=18 bore=8 source="cat-B" at=[80, 0, 0]');
  assert.equal(diffSrcPulley.ok, true, 'distinct source= strings must not collide on synthetic rowId');
  const microDiffPulley = compileBarocad('pulley p1 type=flat belt_w=14.00001 thickness=2 d=36 w=18 bore=8 at=[0, 0, 0]\npulley p2 type=flat belt_w=14.00002 thickness=2 d=54 w=18 bore=8 at=[80, 0, 0]');
  assert.equal(microDiffPulley.ok, true, 'high-precision fmtRowNum must not collide for 14.00001 vs 14.00002');
  const dupRowConflict = compileBarocad('pulley p1 row="r1" type=flat belt_w=14 thickness=2 d=36 w=18 bore=8 at=[0, 0, 0]\npulley p2 row="r1" type=flat belt_w=16 thickness=2 d=54 w=18 bore=8 at=[80, 0, 0]');
  assert.equal(dupRowConflict.ok, false);
  if (!dupRowConflict.ok) {
    const diag = classifyBarocadError(dupRowConflict.errors[0]);
    assert.equal(diag.kind, 'invalid_params');
    assert.equal(diag.remediation?.parameter, 'row');
  }

  // #5864: sheet_lofted_flange preserves analytic rect w= h= r= (never faceted polygon).
  for (const [label, src, expectRe] of [
    ['centered', 'part hopper:\n  sketch s1 on xy at=[0, 0, 0]:\n    rect w=60 h=60 r=6\n  sketch s2 on xy at=[0, 0, 50]:\n    circle r=18\n  sheet_lofted_flange duct from [s1, s2] t=2.0 r=3.0 k=0.5', /rect w=60 h=60 r=6\b/],
    ['offset_formed', 'part hopper:\n  sketch s1 on xy at=[0, 0, 0]:\n    rect w=60 h=60 r=6 cx=5 cy=-4\n  sketch s2 on xy at=[0, 0, 50]:\n    circle r=18 cx=5 cy=-4\n  sheet_lofted_flange duct from [s1, s2] t=2.0 r=3.0 k=0.5 forming=formed', /rect w=60 h=60 r=6 cx=5 cy=-4\b/],
    ['rotated', 'part hopper:\n  sketch s1 on xy at=[0, 0, 0]:\n    rect w=60 h=40 r=6 rot=30\n  sketch s2 on xy at=[0, 0, 50]:\n    circle r=18\n  sheet_lofted_flange duct from [s1, s2] t=2.0 r=3.0 k=0.5', /rect w=60 h=40 r=6 rot=30\b/],
  ] as const) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `#5864 ${label}: ${!c1.ok ? c1.errors.join('; ') : ''}`);
    if (!c1.ok) continue;
    const dec = decompileStudioDocToBarocad(c1.doc);
    assert.match(dec, expectRe, `#5864 ${label} lost analytic rounded rect:\n${dec}`);
    assert.doesNotMatch(dec, /polygon \[/, `#5864 ${label} must not emit polygon`);
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `#5864 ${label} verify failed: ${rep.errors.join('; ')}`);
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-6, `#5864 ${label} rtErr=${rep.roundTripVolRelErr}`);
  }

  // #5943 / #6088: yz/xy reversed sections refuse with exact plane normal axis (`invalid_params`),
  // while xz accepts monotonic ascending +Y (#6088) and refuses non-monotonic y stacks with `invalid_params`.
  for (const [plane, a, b, axis] of [
    ['yz', '[-18, 0, 86]', '[-106, 0, 86]', 'x'],
    ['xy', '[0, 0, 40]', '[0, 0, 10]', 'z'],
  ] as const) {
    const loftSrc = `sketch s1 on ${plane} at=${a}:\n  circle r=26\nsketch s2 on ${plane} at=${b}:\n  circle r=22\nloft body from [s1, s2] smooth=true`;
    const r = compileBarocad(loftSrc);
    assert.equal(r.ok, false, `#5943 ${plane} should refuse descending order`);
    if (!r.ok) {
      assert.match(r.errors[0], new RegExp(`\\(${axis} [^)]*≤`), `#5943 ${plane} wrong axis label: ${r.errors[0]}`);
      const diag = classifyBarocadError(r.errors[0], { source: loftSrc });
      assert.equal(diag.kind, 'invalid_params');
      assert.equal(diag.remediation?.action, 'adjust_value');
    }
  }
  const xzAscOk = compileBarocad('sketch s1 on xz at=[0, -10, 0]:\n  circle r=26\nsketch s2 on xz at=[0, 50, 0]:\n  circle r=22\nloft body from [s1, s2] smooth=true');
  assert.equal(xzAscOk.ok, true, `#6088 xz ascending +Y should compile cleanly`);
  const xzNonMonoSrc = 'sketch s1 on xz at=[0, -10, 0]:\n  circle r=26\nsketch s2 on xz at=[0, 50, 0]:\n  circle r=22\nsketch s3 on xz at=[0, 20, 0]:\n  circle r=18\nloft body from [s1, s2, s3] smooth=true';
  const xzNonMono = compileBarocad(xzNonMonoSrc);
  assert.equal(xzNonMono.ok, false, '#6088 xz non-monotonic order should fail');
  if (!xzNonMono.ok) {
    assert.match(xzNonMono.errors[0], /\(y /, `#6088 xz wrong axis label: ${xzNonMono.errors[0]}`);
    const diag = classifyBarocadError(xzNonMono.errors[0], { source: xzNonMonoSrc });
    assert.equal(diag.kind, 'invalid_params');
    assert.equal(diag.remediation?.action, 'adjust_value');
  }
});

test('#5957, #5952, #5951, #5947 semantic face/edge refs, round-tube frame clamp/lug, dogbone/crush_rib, and place at=<alias.anchor>', () => {
  // 1. #5957: transform_face resize-cylinder face=curved
  const resizeRes = compileBarocad(`
part resize_cyl:
  box blk size=[60, 40, 20] at=[0, 0, 10]
  hole blk d=10 through=true at=[0, 0, 20] axis=z
  transform_face blk face=curved mode=resize-cylinder r=8
`);
  assert.equal(resizeRes.ok, true, resizeRes.ok ? '' : resizeRes.errors.join('; '));
  if (resizeRes.ok) {
    const b = partBreps(resizeRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const expectedVol = 60 * 40 * 20 - Math.PI * 8 * 8 * 20;
    assert.ok(Math.abs(brepMassProperties(b, 1).volume - expectedVol) < 1.0);
  }

  // 2. #5957: delete_face expand_coaxial=true face=curved heals through-hole cleanly back to 40,000 mm^3
  const healRes = compileBarocad(`
part heal_hole:
  box blk size=[50, 40, 20] at=[0, 0, 10]
  hole blk d=12 through=true at=[0, 0, 20] axis=z
  delete_face blk face=curved expand_coaxial=true
`);
  assert.equal(healRes.ok, true, healRes.ok ? '' : healRes.errors.join('; '));
  if (healRes.ok) {
    const b = partBreps(healRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(b, 1).volume - 50 * 40 * 20) < 1.0);
  }

  // 3. #5957: plane_at_angle edge=top|front|vertical resolves semantic edge and supports tilted sketch+extrude
  const planeRes = compileBarocad(`
part edge_plane:
  box b size=[50, 40, 20] at=[0, 0, 10]
  plane_at_angle p1 target=b edge=top angle=45
  plane_at_angle p2 target=b edge=front angle=30
  sketch s on p1:
    rect w=10 h=10
  extrude fin from s depth=6
`);
  assert.equal(planeRes.ok, true, planeRes.ok ? '' : planeRes.errors.join('; '));
  if (planeRes.ok) {
    const breps = partBreps(planeRes.doc);
    assert.equal(breps.length, 2);
    for (const { brep } of breps) assert.equal(checkBrep(brep, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(breps[1].brep, 1).volume - 600) < 0.5);
  }

  // 4. #5952: frame_clamp & frame_lug on round tube frames (horizontal, vertical, oblique, join=false & join=true)
  const roundFrameRes = compileBarocad(`
part frame_hw:
  frame f path=[[0,0,0],[200,0,0],[200,120,0]] profile=round od=24 wall=2.5 corner=miter
  frame_clamp cl_top on f tube_d=24 band_w=14 t=2.5 ear_len=16 style=u-strap member=0 bolt_d=6
  frame_clamp cl_bot on f face=bottom tube_d=24 band_w=14 t=2.5 ear_len=16 style=p-clip member=1 bolt_d=6
  frame_lug lg_sep on f w=20 h=18 t=6 hole_d=8 style=single member=0
`);
  assert.equal(roundFrameRes.ok, true, roundFrameRes.ok ? '' : roundFrameRes.errors.join('; '));
  if (roundFrameRes.ok) {
    const breps = partBreps(roundFrameRes.doc);
    assert.equal(breps.length, 5);
    for (const { key, brep } of breps) {
      assert.equal(checkBrep(brep, { strict: true }).valid, true, `round frame strict check failed on ${key}`);
      assert.ok(brepMassProperties(brep, 1).volume > 1000);
    }
    const lugCentroid = brepMassProperties(breps[4].brep, 1).centroid;
    assert.ok(lugCentroid[2] > 18, `expected top round-tube lug centroid Z > 18 mm, got ${lugCentroid[2]}`);
  }

  const roundLugJoin = compileBarocad(`
part frame_hw_join:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_lug lg on f w=20 h=18 t=6 hole_d=8 style=single member=0 join=true
`);
  assert.equal(roundLugJoin.ok, true, roundLugJoin.ok ? '' : roundLugJoin.errors.join('; '));
  if (roundLugJoin.ok) {
    const breps = partBreps(roundLugJoin.doc);
    assert.equal(breps.length, 1);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
  }

  // R2 (#5952): round-trip on @<dir> cylindrical faces (face=left, face=front) AND join=true for u-strap & p-clip on round tubes
  for (const [label, rtSrc] of [
    [
      'frame_clamp face=left separate round-trip',
      `part rt_cl_left:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_clamp cl on f face=left tube_d=24 band_w=14 t=2.5 ear_len=16 style=u-strap member=0 bolt_d=6`,
    ],
    [
      'frame_lug face=front separate round-trip',
      `part rt_lg_front:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_lug lg on f face=front w=20 h=18 t=6 hole_d=8 style=single member=0`,
    ],
    [
      'frame_clamp face=front p-clip join=true round-trip',
      `part rt_pclip_join:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_clamp cl on f face=front style=p-clip tube_d=24 band_w=14 t=2.5 ear_len=16 bolt_d=6 member=0 join=true`,
    ],
    [
      'frame_clamp face=left u-strap join=true round-trip',
      `part rt_ustrap_join:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_clamp cl on f face=left style=u-strap tube_d=24 band_w=14 t=2.5 ear_len=16 bolt_d=6 member=0 join=true`,
    ],
  ] as const) {
    const rt = verifyBarocadRoundTripFixedPoint(rtSrc);
    assert.equal(rt.ok, true, `${label} failed: ${rt.errors.join('; ')}`);
    assert.ok(rt.volRelErr <= 1e-6, `${label} volRelErr=${rt.volRelErr}`);
  }

  // 5. #5951: dogbone edges=vertical & crush_rib face=curved
  const dogboneRes = compileBarocad(`
part cnc_plate:
  sketch sk on xy:
    rect w=80 h=60
    hole rect w=30 h=20
  extrude plate from sk depth=10
  dogbone plate bit_d=6 style=classic-dogbone edges=vertical
`);
  assert.equal(dogboneRes.ok, true, dogboneRes.ok ? '' : dogboneRes.errors.join('; '));
  if (dogboneRes.ok) {
    const b = partBreps(dogboneRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const v = brepMassProperties(b, 1).volume;
    assert.ok(v < 42000 - 100 && v > 40000, `expected dogbone pocket volume ~41413, got ${v}`);
  }

  const crushRes = compileBarocad(`
part press_fit_hub:
  cylinder hub r=16 h=20 axis=z at=[0, 0, 10]
  hole hub d=12 through=true at=[0, 0, 20] axis=z
  crush_rib hub h=0.6 w=1.0 len=16 count=3 face=curved
`);
  assert.equal(crushRes.ok, true, crushRes.ok ? '' : crushRes.errors.join('; '));
  if (crushRes.ok) {
    const b = partBreps(crushRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const hollowVol = Math.PI * (16 * 16 - 6 * 6) * 20;
    const v = brepMassProperties(b, 1).volume;
    assert.ok(v > hollowVol + 5, `expected crush ribs to add positive volume above ${hollowVol.toFixed(1)}, got ${v.toFixed(1)}`);
  }

  // R2 (#5951): crush_rib face=curved on filleted hollow cut-bore must pick inner cylindrical bore (NOT smaller toroidal fillet face)
  const crushFilletBase = compileBarocad(`
part filleted_bore_base:
  cylinder outer_c r=16 h=20 axis=z at=[0, 0, 10]
  cylinder bore_c r=6 h=24 axis=z at=[0, 0, 10]
  subtract outer_c bore_c as hub
  fillet hub r=1.0 edges=top
`);
  const crushFilletRes = compileBarocad(`
part filleted_bore_crush:
  cylinder outer_c r=16 h=20 axis=z at=[0, 0, 10]
  cylinder bore_c r=6 h=24 axis=z at=[0, 0, 10]
  subtract outer_c bore_c as hub
  fillet hub r=1.0 edges=top
  crush_rib hub h=0.6 w=1.0 len=14 count=3 face=curved
`);
  assert.equal(crushFilletBase.ok, true, crushFilletBase.ok ? '' : crushFilletBase.errors.join('; '));
  assert.equal(crushFilletRes.ok, true, crushFilletRes.ok ? '' : crushFilletRes.errors.join('; '));
  if (crushFilletBase.ok && crushFilletRes.ok) {
    const baseVol = brepMassProperties(partBreps(crushFilletBase.doc)[0].brep, 1).volume;
    const ribBrep = partBreps(crushFilletRes.doc)[0].brep;
    assert.equal(checkBrep(ribBrep, { strict: true }).valid, true);
    const ribVol = brepMassProperties(ribBrep, 1).volume;
    assert.ok(ribVol > baseVol + 5, `expected crush ribs on filleted bore to add volume above ${baseVol.toFixed(1)}, got ${ribVol.toFixed(1)}`);
  }

  // 6. #5947: place ... at=<alias.anchor> (chained, rotated parent, and rotated subassembly) + cylindrical_wrap face=curved
  const placeAnchorRes = compileBarocad(`
part base_blk:
  box body size=[40, 40, 12] at=[0, 0, 6]
  anchor pivot at=[10, 0, 12] dir=[0, 0, 1]
part arm_link:
  box arm size=[60, 12, 8] at=[24, 0, 4]
  anchor tip at=[54, 0, 4] dir=[1, 0, 0]
part end_cap:
  cylinder cap r=5 h=6 at=[0, 0, 3]
place base_blk as b at=[100, 0, 0] rot=[0, 0, 90]
place arm_link as a at=b.pivot
place end_cap as c at=a.tip
`);
  assert.equal(placeAnchorRes.ok, true, placeAnchorRes.ok ? '' : placeAnchorRes.errors.join('; '));
  if (placeAnchorRes.ok) {
    const breps = partBreps(placeAnchorRes.doc);
    assert.equal(breps.length, 3);
    // b rotated +90 deg around Z at [100, 0, 0] maps local [10, 0, 12] -> world [100, 10, 12]
    // a placed at [100, 10, 12] puts arm centroid at [124, 10, 16] and tip anchor at [154, 10, 16]
    // c placed at [154, 10, 16] puts cap centroid at [154, 10, 19]
    const cArm = brepMassProperties(breps[1].brep, 1).centroid;
    const cCap = brepMassProperties(breps[2].brep, 1).centroid;
    assert.ok(Math.abs(cArm[0] - 124) < 1e-3 && Math.abs(cArm[1] - 10) < 1e-3 && Math.abs(cArm[2] - 16) < 1e-3);
    assert.ok(Math.abs(cCap[0] - 154) < 1e-3 && Math.abs(cCap[1] - 10) < 1e-3 && Math.abs(cCap[2] - 19) < 1e-3);
  }

  const subAnchorRes = compileBarocad(`
part base_blk:
  box body size=[20, 20, 10] at=[0, 0, 5]
  anchor top_pt at=[0, 0, 10]
part peg:
  cylinder p r=4 h=12 at=[0, 0, 6]
subassembly pair:
  place base_blk as b at=[0, 0, 0]
  place peg as pg at=b.top_pt
place pair as u1 at=[50, 20, 0] rot=[0, 0, 90]
`);
  assert.equal(subAnchorRes.ok, true, subAnchorRes.ok ? '' : subAnchorRes.errors.join('; '));
  if (subAnchorRes.ok) {
    const breps = partBreps(subAnchorRes.doc);
    assert.equal(breps.length, 2);
    const cPeg = brepMassProperties(breps[1].brep, 1).centroid;
    assert.ok(Math.abs(cPeg[0] - 50) < 1e-3 && Math.abs(cPeg[1] - 20) < 1e-3 && Math.abs(cPeg[2] - 16) < 1e-3);
  }

  const wrapRes = compileBarocad(`
part wrapped_barrel:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  cylindrical_wrap barrel face=curved u=[0.1, 0.4] v=[0.3, 0.7] h=1.5
`);
  assert.equal(wrapRes.ok, true, wrapRes.ok ? '' : wrapRes.errors.join('; '));
  if (wrapRes.ok) {
    const b = partBreps(wrapRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const bareVol = Math.PI * 20 * 20 * 50;
    assert.ok(brepMassProperties(b, 1).volume > bareVol + 100);
  }

  // R2 (#5947): cylindrical_wrap face=curved on hollow (cylinder + hole) AND filleted (cylinder + fillet) cylinders
  const wrapHollowBase = compileBarocad(`
part wrapped_hollow_base:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  hole barrel d=16 through=true at=[0, 0, 50] axis=z
`);
  const wrapHollowRes = compileBarocad(`
part wrapped_hollow:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  hole barrel d=16 through=true at=[0, 0, 50] axis=z
  cylindrical_wrap barrel face=curved u=[0.1, 0.4] v=[0.3, 0.7] h=1.5
`);
  assert.equal(wrapHollowBase.ok && wrapHollowRes.ok, true, wrapHollowRes.ok ? '' : wrapHollowRes.errors.join('; '));
  if (wrapHollowBase.ok && wrapHollowRes.ok) {
    const baseV = brepMassProperties(partBreps(wrapHollowBase.doc)[0].brep, 1).volume;
    const wrapB = partBreps(wrapHollowRes.doc)[0].brep;
    assert.equal(checkBrep(wrapB, { strict: true }).valid, true);
    assert.ok(brepMassProperties(wrapB, 1).volume > baseV + 100);
  }

  const wrapFilletBase = compileBarocad(`
part wrapped_fillet_base:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  fillet barrel r=2 edges=top
`);
  const wrapFilletRes = compileBarocad(`
part wrapped_fillet:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  fillet barrel r=2 edges=top
  cylindrical_wrap barrel face=curved u=[0.1, 0.4] v=[0.3, 0.7] h=1.5
`);
  assert.equal(wrapFilletBase.ok && wrapFilletRes.ok, true, wrapFilletRes.ok ? '' : wrapFilletRes.errors.join('; '));
  if (wrapFilletBase.ok && wrapFilletRes.ok) {
    const baseV = brepMassProperties(partBreps(wrapFilletBase.doc)[0].brep, 1).volume;
    const wrapB = partBreps(wrapFilletRes.doc)[0].brep;
    assert.equal(checkBrep(wrapB, { strict: true }).valid, true);
    assert.ok(brepMassProperties(wrapB, 1).volume > baseV + 100);
  }
});

test('#5852 sheet_perforate + sheet_knockout (centered, explicit at=[u,v], shifted, flanged) produces strict 1-body manifold with lossless round-trip and refuses structural splits', () => {
  // 1. Exact #5852 repro: centered knockout at [0,0] on perforated 120x80 plate drops detached scrap slugs cleanly
  const exactRepro = [
    'part sheet_feats:',
    '  sketch lb on xy:',
    '    rect w=120 h=80',
    '  sheet plate from lb t=2.0 r=2.0 k=0.5',
    '  sheet_perforate plate hole=4 pitch=10 pattern=hex face=top',
    '  sheet_knockout plate d=16 od=20 kerf=1.0 tabs=3 face=top',
  ].join('\n');
  const v1 = verifyBarocadScript(exactRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v1.ok, true, `#5852 exact repro failed: ${v1.errors.join('; ')}`);
  assert.equal(v1.bodyCount, 1);
  assert.ok((v1.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v1.roundTripVolRelErr}`);
  const c1 = compileBarocad(exactRepro);
  assert.equal(c1.ok, true);
  if (c1.ok) {
    assert.match(decompileStudioDocToBarocad(c1.doc), /sheet_knockout .*at=\[60, 40\]/);
  }

  // 2. Explicit local sheet-skin at=[85, 50] (+25, +10 from [60, 40] center) retains attached knockout disc and drops tiny 12.8 mm^3 scrap sliver
  const offsetRepro = exactRepro.replace(
    'sheet_knockout plate d=16 od=20 kerf=1.0 tabs=3 face=top',
    'sheet_knockout plate d=16 od=20 kerf=1.0 tabs=3 at=[85, 50] face=top',
  );
  const v2 = verifyBarocadScript(offsetRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v2.ok, true, `#5852 at=[25, 10] failed: ${v2.errors.join('; ')}`);
  assert.equal(v2.bodyCount, 1);
  assert.ok(v2.totalVolumeMm3 > v1.totalVolumeMm3 + 300, 'offset knockout retains inner disc');
  assert.ok((v2.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v2.roundTripVolRelErr}`);

  // 3. Shifted plate (cx=30, cy=-15) uses exact resolveEnclosureFaceFrame centerUV=[30,-15] -> identical volume to centered plate
  const shiftedRepro = exactRepro.replace('rect w=120 h=80', 'rect w=120 h=80 cx=30 cy=-15');
  const v3 = verifyBarocadScript(shiftedRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v3.ok, true, `#5852 shifted failed: ${v3.errors.join('; ')}`);
  assert.equal(v3.bodyCount, 1);
  assert.ok(Math.abs(v3.totalVolumeMm3 - v1.totalVolumeMm3) <= 1e-2, `shifted vol=${v3.totalVolumeMm3} vs ${v1.totalVolumeMm3}`);
  assert.ok((v3.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v3.roundTripVolRelErr}`);

  // 4. Flanged sheet (general B-Rep path) + sheet_perforate + sheet_knockout
  const flangedRepro = [
    'part sheet_feats:',
    '  sketch lb on xy:',
    '    rect w=120 h=80',
    '  sheet plate from lb t=2.0 r=2.0 k=0.5',
    '  flange plate edge=front len=20',
    '  sheet_perforate plate hole=4 pitch=10 pattern=hex face=top',
    '  sheet_knockout plate d=16 od=20 kerf=1.0 tabs=3 face=top',
  ].join('\n');
  const v4 = verifyBarocadScript(flangedRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v4.ok, true, `#5852 flanged failed: ${v4.errors.join('; ')}`);
  assert.equal(v4.bodyCount, 1);
  assert.ok((v4.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v4.roundTripVolRelErr}`);

  // 5. Structural split on narrow strip AND off-center end-severing (120x16 + d=18 at=[-42, 0]) refuse cleanly with [SHEET_IN_PIECES]
  for (const splitSrc of [
    [
      'part narrow:',
      '  sketch lb on xy:',
      '    rect w=16 h=40',
      '  sheet plate from lb t=2 r=2 k=0.5',
      '  sheet_knockout plate d=18 kerf=1.0 tabs=2 angle=0 face=top',
    ].join('\n'),
    [
      'part end_sever:',
      '  sketch lb on xy:',
      '    rect w=120 h=16',
      '  sheet plate from lb t=2 r=2 k=0.5',
      '  sheet_knockout plate d=18 kerf=1.0 tabs=2 angle=90 at=[18, 8] face=top',
    ].join('\n'),
  ]) {
    const splitRes = compileBarocad(splitSrc);
    assert.equal(splitRes.ok, false, `expected [SHEET_IN_PIECES] refusal for:\n${splitSrc}`);
    if (!splitRes.ok) {
      assert.match(splitRes.errors[0] ?? '', /\[SHEET_IN_PIECES\]/);
      assert.equal(splitRes.diagnostic?.kind, 'geometry_refused');
    }
  }
});

test('#6223: decompile preserves boss face=floor, explicit Z disambiguation on multi-face shells, and oriented 3D rib with <= 1e-6 round-trip parity', () => {
  // 1. Exact #6223 repro: shelled + filleted enclosure with two floor bosses, an oriented floor rib, and draft
  const exactRepro = `
param wall = 3

box case_b size=[80, 60, 32] at=[0, 0, 16]
fillet case_b r=4 edges=vertical
shell case_b t=wall open=top

boss case_b od=10 id=4 h=12 at=[-22, -16, wall] face=floor
boss case_b od=10 id=4 h=12 at=[ 22,  16, wall] face=floor

rib case_b from=[-22, -16, wall] to=[-22, 0, wall] t=2 h=8 face=floor

draft case_b angle=2 axis=z
`.trim();
  const fpRepro = verifyBarocadRoundTripFixedPoint(exactRepro, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpRepro.ok, true, `#6223 exact repro failed: ${fpRepro.errors.join('; ')}\n${fpRepro.decompiled1}`);
  assert.ok(fpRepro.volRelErr <= 1e-6, `expected volRelErr <= 1e-6 (was 6.068e-4), got ${fpRepro.volRelErr}`);
  assert.ok(fpRepro.fixedPointVolRelErr <= 1e-6, `fixedPointVolRelErr=${fpRepro.fixedPointVolRelErr}`);
  assert.equal(fpRepro.exactTextFixedPoint, true);
  const bossLines = fpRepro.decompiled1.split('\n').filter((l) => l.trim().startsWith('boss '));
  assert.equal(bossLines.length, 2, `expected 2 boss lines:\n${fpRepro.decompiled1}`);
  for (const line of bossLines) {
    assert.match(line, /\bface=floor\b/, `boss must preserve face=floor, got: ${line}`);
    assert.doesNotMatch(line, /\bface=top\b/, `boss must not flip to face=top, got: ${line}`);
  }
  const ribLines = fpRepro.decompiled1.split('\n').filter((l) => l.trim().startsWith('rib '));
  assert.equal(ribLines.length, 1, `expected 1 rib line:\n${fpRepro.decompiled1}`);
  assert.match(ribLines[0], /\bdir=\[0, 0, 1\]/, `oriented 3D rib must preserve dir=[0, 0, 1], got: ${ribLines[0]}`);
  assert.doesNotMatch(ribLines[0], /\bat_z=/, `oriented 3D rib must not downgrade to 2D at_z=, got: ${ribLines[0]}`);

  // 2. Shelled enclosure with boss on outer top rim (explicit Z) + boss on inner floor (face=floor)
  const rimAndFloor = `
box case_b size=[80, 60, 32] at=[0, 0, 16]
shell case_b t=4 open=top
boss case_b od=3 id=1.2 h=6 at=[38, 0, 32] face=top
boss case_b od=10 id=4 h=10 at=[-20, 0, 4] face=floor
`.trim();
  const fpRim = verifyBarocadRoundTripFixedPoint(rimAndFloor, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpRim.ok, true, `rim+floor failed: ${fpRim.errors.join('; ')}\n${fpRim.decompiled1}`);
  assert.ok(fpRim.volRelErr <= 1e-6, `rim+floor volRelErr=${fpRim.volRelErr}`);
  assert.match(fpRim.decompiled1, /boss case_b od=3 h=6 at=\[38, 0, 32\] face=top/, fpRim.decompiled1);
  assert.match(fpRim.decompiled1, /boss case_b od=10 h=10 at=\[-20, 0\] face=floor/, fpRim.decompiled1);

  // 3. face=bottom parity on both shell open=top (single -Z face) and shell open=front (outer bottom vs inner ceiling)
  for (const [label, src] of [
    [
      'shell open=top bottom+floor',
      [
        'box case_b size=[80, 60, 32] at=[0, 0, 16]',
        'shell case_b t=3 open=top',
        'boss case_b od=10 id=4 h=8 at=[0, 0, 0] face=bottom',
        'boss case_b od=10 id=4 h=10 at=[0, 0, 3] face=floor',
      ].join('\n'),
    ],
    [
      'shell open=front outer bottom vs inner ceiling',
      [
        'box case_b size=[60, 50, 30] at=[0, 0, 15]',
        'shell case_b t=3 open=front',
        'boss case_b od=8 id=3 h=6 at=[0, 0, 0] face=bottom',
        'boss case_b od=8 id=3 h=6 at=[0, 0, 27] face=bottom',
      ].join('\n'),
    ],
  ] as const) {
    const fp = verifyBarocadRoundTripFixedPoint(src, {
      strictBrep: true,
      maxVolumeRelErr: 1e-6,
      requireExactTextFixedPoint: true,
    });
    assert.equal(fp.ok, true, `${label} failed: ${fp.errors.join('; ')}\n${fp.decompiled1}`);
    assert.ok(fp.volRelErr <= 1e-6, `${label} volRelErr=${fp.volRelErr}`);
    assert.match(fp.decompiled1, /\bface=bottom\b/, fp.decompiled1);
  }

  // 4. Multi-level floors: recessed pocket floor (z=2 vs z=4) and raised stepped shelf (z=10 vs z=3)
  const recessedFloor = `
box case_b size=[80, 60, 32] at=[0, 0, 16]
shell case_b t=4 open=top
box pocket size=[30, 30, 2] at=[-15, 0, 3]
subtract case_b pocket
boss case_b od=8 id=3 h=8 at=[-15, 0, 2] face=floor
boss case_b od=8 id=3 h=8 at=[ 20, 0, 4] face=floor
`.trim();
  const fpRecessed = verifyBarocadRoundTripFixedPoint(recessedFloor, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpRecessed.ok, true, `recessed floor failed: ${fpRecessed.errors.join('; ')}\n${fpRecessed.decompiled1}`);
  assert.ok(fpRecessed.volRelErr <= 1e-6, `recessed floor volRelErr=${fpRecessed.volRelErr}`);
  assert.match(fpRecessed.decompiled1, /at=\[20, 0, 4\] face=floor/, fpRecessed.decompiled1);

  const raisedShelf = `
box case_b size=[80, 60, 32] at=[0, 0, 16]
shell case_b t=3 open=top
box shelf size=[30, 50, 7] at=[-20, 0, 6.5]
union case_b shelf
boss case_b od=8 id=3 h=8 at=[-20, 0, 10] face=floor
boss case_b od=8 id=3 h=8 at=[ 20, 0, 3] face=floor
`.trim();
  const fpShelf = verifyBarocadRoundTripFixedPoint(raisedShelf, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpShelf.ok, true, `raised shelf failed: ${fpShelf.errors.join('; ')}\n${fpShelf.decompiled1}`);
  assert.ok(fpShelf.volRelErr <= 1e-6, `raised shelf volRelErr=${fpShelf.volRelErr}`);
  assert.match(fpShelf.decompiled1, /at=\[-20, 0, 10\]/, fpShelf.decompiled1);
  assert.match(fpShelf.decompiled1, /at=\[20, 0\] face=floor/, fpShelf.decompiled1);

  // 5. Varying wall thicknesses (2 mm and 5 mm) + boss draft/ribs/hole_depth + both oriented 3D rib and legacy 2D rib
  for (const wall of [2, 5]) {
    const multiBossSrc = `
box enc size=[90, 64, 34] at=[0, 0, 17]
shell enc t=${wall} open=top
boss enc od=10 id=4 hole_depth=9 h=12 draft=1.5 ribs=4 at=[-26, -16, ${wall}] face=floor
boss enc od=10 id=4 hole_depth=9 h=12 draft=1.5 ribs=4 at=[ 26,  16, ${wall}] face=floor
rib enc from=[-26, -16, ${wall}] to=[-26, 0, ${wall}] t=2 h=8 face=floor
rib enc from=[0, -18] to=[0, 18] t=1.8 h=6 at_z=${wall}
`.trim();
    const fpWall = verifyBarocadRoundTripFixedPoint(multiBossSrc, {
      strictBrep: true,
      maxVolumeRelErr: 1e-6,
      requireExactTextFixedPoint: true,
    });
    assert.equal(fpWall.ok, true, `wall=${wall} failed: ${fpWall.errors.join('; ')}\n${fpWall.decompiled1}`);
    assert.ok(fpWall.volRelErr <= 1e-6, `wall=${wall} volRelErr=${fpWall.volRelErr}`);
    const wallBossLines = fpWall.decompiled1.split('\n').filter((l) => l.trim().startsWith('boss '));
    assert.equal(wallBossLines.length, 2);
    for (const bl of wallBossLines) {
      assert.match(bl, /\bface=floor\b/, bl);
    }
    assert.match(fpWall.decompiled1, /rib enc from=\[-26, -16, \d+\] to=\[-26, 0, \d+\].*dir=\[0, 0, 1\]/, fpWall.decompiled1);
    assert.match(fpWall.decompiled1, /rib enc from=\[0, -18\] to=\[0, 18\].*at_z=/, fpWall.decompiled1);
  }
});

test('#6444 sheet_bead followed by sheet_dimple on face=top resolves base sheet skin instead of merged bead crest', () => {
  const src = [
    'sketch base_sk on xy:',
    '  rect w=240 h=160',
    'sheet chassis from base_sk t=2 r=2.5 k=0.44',
    'sheet_bead chassis path=[[-45,-40],[45,-40]] w=8 depth=3 draft=15 fillet_r=1.0 face=top',
    'sheet_dimple chassis shape=round size=14 depth=3 hole_d=5 at=[180,35] face=top',
  ].join('\n');
  const res = compileBarocad(src, 'issue-6444', { strictChecks: false });
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (res.ok) {
    assert.equal(res.warnings.length, 0, res.warnings.join('\n'));
    assert.equal(res.doc.nodes.some((n) => n.kind === 'sheet-dimple'), true);
    const rt = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, maxVolumeRelErr: 1e-6 });
    assert.equal(rt.ok, true, rt.errors.join('; '));
  }
});

test('#6448 Phase 1 DisplayFace exposes structured brepFaceIndices, brepFaceNames, and isMergedDisplayFace', () => {
  const src = [
    'sketch base_sk on xy:',
    '  rect w=240 h=160',
    'sheet chassis from base_sk t=2 r=2.5 k=0.44',
    'sheet_bead chassis path=[[-45,-40],[45,-40]] w=8 depth=3 draft=15 fillet_r=1.0 face=top',
  ].join('\n');
  const res = compileBarocad(src, 'rfc-6448-p1', { strictChecks: false });
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (!res.ok) return;
  const bodies = partBreps(res.doc);
  assert.ok(bodies.length >= 1);
  const { brep } = bodies[0];
  const mesh = evaluateDoc(res.doc).bodies[0]?.mesh;
  assert.ok(mesh, 'expected evaluated display mesh');
  assert.ok(mesh.faces.length > 0);
  let sawMerged = false;
  let sawUnmerged = false;
  for (const df of mesh.faces) {
    assert.ok(Array.isArray(df.brepFaceIndices) && df.brepFaceIndices.length >= 1, `missing brepFaceIndices on ${df.name}`);
    assert.ok(Array.isArray(df.brepFaceNames), `missing brepFaceNames on ${df.name}`);
    assert.equal(typeof df.isMergedDisplayFace, 'boolean', `missing isMergedDisplayFace on ${df.name}`);
    for (const idx of df.brepFaceIndices) {
      assert.ok(idx >= 0 && idx < brep.faces.length, `out-of-range brepFaceIndex ${idx}`);
    }
    for (const nm of df.brepFaceNames) {
      assert.equal(nm.includes('+'), false, `brepFaceNames entry must not contain synthetic '+': ${nm}`);
    }
    if (df.isMergedDisplayFace) {
      sawMerged = true;
      assert.ok(df.brepFaceNames.length >= 2, `merged face ${df.name} must list >= 2 native brepFaceNames`);
    } else {
      sawUnmerged = true;
    }
  }
  assert.equal(sawMerged, true, 'expected at least one merged display face on beaded sheet');
  assert.equal(sawUnmerged, true, 'expected unmerged display faces on beaded sheet');
});

test('#6448 Phase 2 DisplayFace exposes originFeatureId, semanticRole, and isSynthetic', () => {
  const src = [
    'sketch base_sk on xy:',
    '  rect w=240 h=160',
    'sheet chassis from base_sk t=2 r=2.5 k=0.44',
    'sheet_bead chassis path=[[-45,-40],[45,-40]] w=8 depth=3 draft=15 fillet_r=1.0 face=top',
    'sheet_dimple chassis shape=round size=14 depth=3 hole_d=5 at=[180,35] face=top',
  ].join('\n');
  const res = compileBarocad(src, 'rfc-6448-p2', { strictChecks: false });
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (!res.ok) return;
  const mesh = evaluateDoc(res.doc).bodies[0]?.mesh;
  assert.ok(mesh, 'expected evaluated display mesh');
  const beadCrests = mesh.faces.filter((f) => f.semanticRole === 'bead-crest');
  assert.ok(beadCrests.length >= 1, 'expected at least one bead-crest semantic face');
  for (const f of beadCrests) {
    assert.equal(f.isSynthetic, true, `bead-crest face ${f.name} must be isSynthetic=true`);
    assert.equal(typeof f.originFeatureId, 'string', `bead-crest face ${f.name} must carry originFeatureId`);
  }
  const topCap = mesh.faces.find((f) => f.name === 'n1.top');
  assert.ok(topCap, 'expected n1.top cap face');
  assert.equal(topCap.semanticRole, 'cap');
  assert.equal(topCap.originFeatureId, 'n1');
  assert.equal(topCap.isSynthetic, false);
});

test('#6461 coplanar boolean merged display faces fall back to owning feature ID for originFeatureId', () => {
  const src = [
    'box a size=[20, 20, 10] anchor=base at=[0, 0, 0]',
    'box b size=[20, 20, 10] anchor=base at=[10, 0, 0]',
    'union a b as c',
  ].join('\n');
  const res = compileBarocad(src, 'issue-6461', { strictChecks: false });
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (!res.ok) return;
  const body = evaluateDoc(res.doc).bodies[0];
  assert.ok(body && body.mesh.faces.length > 0);
  const merged = body.mesh.faces.filter((f) => f.isMergedDisplayFace);
  assert.ok(merged.length >= 2, 'expected merged coplanar faces from union');
  for (const f of body.mesh.faces) {
    assert.equal(typeof f.originFeatureId, 'string', `missing originFeatureId on ${f.id} (${f.name})`);
    assert.ok(f.originFeatureId!.length > 0);
  }
  for (const f of merged) {
    assert.match(f.originFeatureId!, /^n\d+$/, `expected owning boolean feature ID on ${f.id}`);
    assert.ok(f.originFeatureId !== 'n1' && f.originFeatureId !== 'n3', `merged face ${f.id} must credit boolean owner, got ${f.originFeatureId}`);
  }
});

test('#6539 sheet_path_flange from=<sketch> honors corner_r= (and auto-fillets sharp turns) on move/line, rect, polygon, and closed inline paths with exact round-trip', () => {
  const cases: [string, string][] = [
    [
      'open move+line sketch on xz with explicit corner_r=6',
      [
        'sketch psk on xz at=[0, 10, 0]:',
        '  move [0, 0]',
        '  line [40, 0]',
        '  line [40, 25]',
        'sheet_path_flange rail from=psk t=1.5 r=2 width=10 len=16 corner_r=6 side=right',
      ].join('\n'),
    ],
    [
      'open move+line sketch without explicit corner_r auto-fillets sharp corner',
      [
        'sketch psk on xy:',
        '  move [0, 0]',
        '  line [45, 0]',
        '  line [45, 35]',
        'sheet_path_flange rail from=psk t=1.5 r=2 width=8 len=12 side=right',
      ].join('\n'),
    ],
    [
      'closed rect sketch with explicit corner_r=6',
      [
        'sketch rsk on xy:',
        '  rect w=40 h=30',
        'sheet_path_flange rail from=rsk t=1.5 r=2 width=8 len=14 corner_r=6',
      ].join('\n'),
    ],
    [
      'closed polygon sketch with explicit corner_r=7',
      [
        'sketch poly_sk on xy:',
        '  polygon [[0, 0], [50, 0], [50, 36], [0, 36]]',
        'sheet_path_flange rim from=poly_sk t=1.5 r=2 width=8 len=12 corner_r=7',
      ].join('\n'),
    ],
    [
      'closed move+line+close sketch with explicit corner_r=6',
      [
        'sketch cl_sk on xy:',
        '  move [0, 0]',
        '  line [44, 0]',
        '  line [44, 32]',
        '  line [0, 32]',
        '  close',
        'sheet_path_flange tray from=cl_sk t=1.5 r=2 width=8 len=12 corner_r=6',
      ].join('\n'),
    ],
    [
      'closed inline path=[...] closed=true with explicit corner_r=6',
      'sheet_path_flange box_rim path=[[0, 0], [44, 0], [44, 32], [0, 32]] closed=true t=1.5 r=2 width=8 len=12 corner_r=6',
    ],
  ];

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `sheet_path_flange #6539 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `sheet_path_flange #6539 [${label}] bodyCount`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `sheet_path_flange #6539 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('B6 sheet & frame regressions (#6507, #6538, #6471, #6475, #6548): primary web face=top priority, unified local sheet-skin UV, auto-center louver avoidance, and tslot XZ mitre round-trip', () => {
  // 1. #6507: flange + hem + sheet_perforate face=top targets main web skin (not small elevated hem lip)
  const src6507 = [
    'sketch s on xy:',
    '  rect w=80 h=50',
    'sheet bracket from s t=1.5 r=1.5 k=0.44',
    'flange bracket edge=front len=18 angle=90',
    'hem bracket edge=back type=open len=6 gap=1.5',
    'sheet_perforate bracket hole=4 pitch=10 pattern=round margin=8 face=top',
  ].join('\n');
  const v6507 = verifyBarocadScript(src6507, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6507.ok, true, `#6507 failed: ${v6507.errors.join('; ')}`);
  assert.equal(v6507.roundTripVolRelErr, 0);

  // 2. #6538: sheet_knockout and sheet_lance_tab at=[u,v] agree with local sheet-skin UV [0..w, 0..h] on centered & shifted plates
  const src6538 = [
    'sketch s on xy:',
    '  rect w=40 h=48',
    'sheet panel from s t=1.5 r=1.5 k=0.44',
    'sheet_knockout panel d=10 od=14 kerf=1.0 tabs=3 at=[20, 34] face=top',
    'sheet_lance_tab panel len=10 w=6 bend_angle=35 at=[20, 14] face=top',
  ].join('\n');
  const v6538 = verifyBarocadScript(src6538, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6538.ok, true, `#6538 failed: ${v6538.errors.join('; ')}`);
  assert.equal(v6538.roundTripVolRelErr, 0);
  const shifted6538 = src6538.replace('rect w=40 h=48', 'rect w=40 h=48 cx=35 cy=-20');
  const v6538Shift = verifyBarocadScript(shifted6538, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6538Shift.ok, true, `#6538 shifted failed: ${v6538Shift.errors.join('; ')}`);
  assert.ok(Math.abs(v6538Shift.totalVolumeMm3 - v6538.totalVolumeMm3) <= 1e-2, 'local UV must be translation-invariant');

  // 3. #6471: flange + hem + louver + auto-centered sheet_dimple (at= omitted) lands on clear main web island
  const src6471 = [
    'sketch s on xy:',
    '  rect w=52 h=60',
    'sheet guard_sh from s t=1.5 r=1.5 k=0.44',
    'flange guard_sh edge=front len=14 angle=90',
    'hem guard_sh edge=back type=open len=6 gap=1.5',
    'louver guard_sh w=18 h=3 depth=6 face=top',
    'sheet_dimple guard_sh shape=round size=9 depth=2 face=top',
  ].join('\n');
  const v6471 = verifyBarocadScript(src6471, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6471.ok, true, `#6471 failed: ${v6471.errors.join('; ')}`);
  assert.equal(v6471.roundTripVolRelErr, 0);

  // Oversized dimple that cannot fit anywhere reports concrete clearance & required margin
  const bad6471 = compileBarocad(src6471.replace('size=9', 'size=46'));
  assert.equal(bad6471.ok, false);
  if (!bad6471.ok) {
    assert.match(bad6471.errors.join(' '), /dimple footprint extends outside the selected sheet face or too close to a bend\/edge.*clearance/i);
  }

  // 4. #6475: sheet_jog + sheet_bead face=top selects primary web skin instead of elevated jog leg
  const src6475 = [
    'sketch s on xy:',
    '  rect w=100 h=60',
    'sheet jpanel from s t=1.5 r=1.5 k=0.44',
    'sheet_jog jpanel edge=right offset=8 len=18 angle=45',
    'sheet_bead jpanel path=[[18, 30], [48, 30]] w=5 depth=2.5 face=top',
  ].join('\n');
  const v6475 = verifyBarocadScript(src6475, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6475.ok, true, `#6475 failed: ${v6475.errors.join('; ')}`);
  assert.equal(v6475.roundTripVolRelErr, 0);

  // 5. #6548: tslot XZ vertical-horizontal corner=miter with material= round-trips cleanly & keeps min_z == 0
  const src6548 = [
    'material al preset=aluminum_champagne',
    'tslot portal path=[[0, 0, 0], [0, 0, 80], [80, 0, 80]] size=20 cells=1 open_slots=4 corner=miter material=al',
    'check min_z == 0',
  ].join('\n');
  const v6548 = verifyBarocadScript(src6548, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6548.ok, true, `#6548 failed: ${v6548.errors.join('; ')}`);
  assert.equal(v6548.bodyCount, 2);
  assert.ok((v6548.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#6502: non-zero at=[x,y,z] import of sheet+flange+corner_relief+louver preserves topology refs across RT', () => {
  const carbonYoke = [
    'material cf preset=carbon_twill_gloss',
    'sketch s_yoke on xy:',
    '  rect cx=0 cy=0 w=120 h=64',
    'sheet yoke_base from s_yoke t=3 r=3 k=0.5 material=cf',
    'flange yoke_base edge=front len=28 angle=90 dir=up',
    'flange yoke_base edge=left len=28 angle=90 dir=up',
    'corner_relief yoke_base type=circular r=2.5',
    'louver yoke_base w=24 h=6 depth=4.5 count=2 spacing=14 at=[0, 0] face=top dir=up',
  ].join('\n');
  const parent = [
    'box anchor_b size=[10,10,10] anchor=base at=[0,0,0]',
    'import "carbon_yoke.barocad" as yoke at=[220, -130, 0]',
  ].join('\n');
  const res = compileBarocad(parent, 'issue-6502', {
    files: { 'carbon_yoke.barocad': carbonYoke },
  });
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (!res.ok) return;
  const decomp = decompileStudioDocToBarocad(res.doc);
  assert.match(decomp, /louver\s+yoke\b[^\n]*\bat=\[0,\s*0\]\s+face=top\b/, `expected semantic louver face/at\n${decomp}`);
  assert.match(decomp, /finish=carbon_weave\b/, `expected preserved carbon_weave material on sheet import\n${decomp}`);
  const fp = verifyBarocadRoundTripFixedPoint(decomp, { strictBrep: true });
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.ok(fp.maxAabbDiffMm <= 1e-3, `maxAabbDiffMm=${fp.maxAabbDiffMm}`);
  assert.ok(fp.volRelErr <= 1e-6, `volRelErr=${fp.volRelErr}`);
  assert.equal(fp.astLineCountDiff, 0, `astLineCountDiff=${fp.astLineCountDiff}`);
});

test('#6483: import preserves child PBR/finish materials and resolves colliding material IDs cleanly', () => {
  const childA = [
    'material cf preset=carbon_twill_gloss',
    'sketch s1 on xy:',
    '  rect cx=0 cy=0 w=16 h=14',
    'extrude br from s1 h=22 material=cf',
  ].join('\n');
  const childB = [
    'material cf base="#336699" metalness=0.75 roughness=0.22 clearcoat=0.6 finish=brushed_metal',
    'sketch s2 on xy:',
    '  rect cx=0 cy=0 w=12 h=12',
    'extrude plate from s2 h=10 material=cf',
  ].join('\n');
  const parent = [
    'import "child_a.barocad" as b1 at=[0, 0, 0]',
    'import "child_b.barocad" as b2 at=[40, 0, 0]',
  ].join('\n');
  const res = compileBarocad(parent, 'issue-6483', {
    files: {
      'child_a.barocad': childA,
      'child_b.barocad': childB,
    },
  });
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (!res.ok) return;
  const decomp = decompileStudioDocToBarocad(res.doc);
  assert.match(decomp, /finish=carbon_weave\b/, `expected carbon_weave finish\n${decomp}`);
  assert.match(decomp, /clearcoat=1\b/, `expected clearcoat=1\n${decomp}`);
  assert.match(decomp, /finish=brushed_metal\b/, `expected distinct brushed_metal finish for colliding material name\n${decomp}`);
  assert.match(decomp, /extrude\s+b1\s+from\s+sk_\d+\s+depth=22\s+material=mat_\d+/, `expected material=<id> on b1\n${decomp}`);
  assert.match(decomp, /extrude\s+b2\s+from\s+sk_\d+\s+depth=10\b[^\n]*\bmaterial=mat_\d+/, `expected material=<id> on b2\n${decomp}`);
  const fp = verifyBarocadRoundTripFixedPoint(decomp, { strictBrep: true });
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.equal(fp.astLineCountDiff, 0, `astLineCountDiff=${fp.astLineCountDiff}`);
});

test('#6569: part+place bevel_gear(mate=) remaps peer reference and preserves pose across fixed-point RT', () => {
  const cases = [
    {
      label: 'translated',
      placeLine: 'place bevel_stage as bvs0 at=[-64,-24,14]',
    },
    {
      label: 'rotated+translated',
      placeLine: 'place bevel_stage as bvs0 rot=[0,0,90] at=[-64,-24,14]',
    },
  ];
  for (const c of cases) {
    const src = [
      'part bevel_stage:',
      '  bevel_gear bg1 teeth=18 mate_teeth=24 module=2 face=7 bore=6 axis=x at=[-20,0,18]',
      '  bevel_gear bg2 teeth=24 mate_teeth=18 module=2 face=7 bore=6 mate=bg1',
      c.placeLine,
    ].join('\n');
    const res = compileBarocad(src, `issue-6569-${c.label}`, {});
    assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
    if (!res.ok) return;
    const decomp = decompileStudioDocToBarocad(res.doc);
    assert.match(decomp, /bevel_gear\s+bvs0_bg2\b[^\n]*\bmate=bvs0_bg1\b/, `${c.label}: expected remapped mate=bvs0_bg1\n${decomp}`);
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, checkStepManifold: true });
    assert.equal(fp.ok, true, `${c.label}: ${fp.errors.join('; ')}`);
    assert.ok(fp.maxAabbDiffMm <= 1e-3, `${c.label}: maxAabbDiffMm=${fp.maxAabbDiffMm}`);
    assert.equal(fp.astLineCountDiff, 0, `${c.label}: astLineCountDiff=${fp.astLineCountDiff}`);
  }
});

test('#6562: non-zero place shaft coupled hardware (bearing/retaining_ring/pin/keyway) preserves placement across RT', () => {
  const src = [
    'material carbon preset=carbon_twill_gloss',
    'material ti preset=titanium_satin',
    'material steel preset=stainless_brushed',
    '',
    'part spindle_bed material=carbon:',
    '  box sb size=[160,100,8] anchor=base',
    '',
    'part spindle_cartridge:',
    '  shaft sh steps=[[24,16],[20,36],[16,14]] grooves=[[2,18,2,24]] holes=[[4,8,0]] chamfer=0.8 material=steel',
    '  bearing br od=42 id=20 w=12 type=ball shaft=sh step=2 against=start material=ti',
    '  retaining_ring rr shaft=sh groove=1 t=1.5 od=26 row="R20" shaft_d=20 groove_d=18 groove_w=2 material=steel',
    '  pin cross_p shaft=sh hole=1 d=3.8 len=28 material=ti',
    '  keyway sh w=5 depth=3 face=outer',
    '',
    'place spindle_bed as bed0',
    'place spindle_cartridge as spc0 at=[-36,0,8]',
  ].join('\n');
  const res = compileBarocad(src, 'issue-6562', {});
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (!res.ok) return;
  const decomp = decompileStudioDocToBarocad(res.doc);
  assert.match(decomp, /bearing\s+spc0_br\b[^\n]*\bshaft=spc0_sh\b/, `expected bearing shaft=spc0_sh\n${decomp}`);
  assert.match(decomp, /transform\s+spc0_br\s+at=\[-36,\s*0,\s*8\]/, `expected bearing placement transform\n${decomp}`);
  const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, checkStepManifold: true });
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.ok(fp.maxAabbDiffMm <= 1e-3, `maxAabbDiffMm=${fp.maxAabbDiffMm}`);
  assert.equal(fp.astLineCountDiff, 0, `astLineCountDiff=${fp.astLineCountDiff}`);
});

test('#6477 #6489 #6505 #6512 #6523 #6474 #6500 #6504 #6524 #6541: B4 scope, import, variant, with, and placement regressions', async () => {
  await runB4ScopeImportPlacementRegressions();
});

test('#6682: tslot + end_cap + explode defers tslot transform until after end_cap for lossless Stage 1-3 fixed-point RT', () => {
  const src = [
    'tslot g1 path=[[0, 0, 50], [0, 100, 50]] size=20 cells=1 open_slots=4',
    'end_cap cap1 on g1 member=0 end=start fit=over t=3',
    'end_cap cap2 on g1 member=0 end=end fit=over t=3',
    'explode radial=true factor=1.4 z_ground=true',
  ].join('\n');
  const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, requireExactTextFixedPoint: true });
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.equal(fp.exactTextFixedPoint, true);
  assert.ok(fp.maxAabbDiffMm <= 1e-9, `maxAabbDiffMm=${fp.maxAabbDiffMm}`);
});

test('#6702: connector_opening name=<id> registers opening handle without polluting host ID and preserves assembly mate decompile RT', () => {
  // 1. Exact #6702 repro: top-level `name=usb_c` referenced by `connector_body opening=usb_c`
  const topSrc = [
    'box ch size=[80, 60, 28] anchor=base',
    'shell ch t=2.5 open=top',
    'connector_opening ch w=12 h=6.5 depth=5 shape=stadium face=front at=[40, 0, 12] body_w=11 body_h=5.8 body_len=14 name=usb_c',
    'connector_body usb_plug opening=usb_c',
  ].join('\n');
  const rTop = compileBarocad(topSrc);
  assert.equal(rTop.ok, true, rTop.ok ? '' : rTop.errors.join('; '));
  if (rTop.ok) {
    assert.equal(rTop.evaluatedBodyCount, 2);
    const names = Object.values(rTop.doc.bodies ?? {}).map((b) => b.name).sort();
    assert.deepEqual(names, ['ch', 'usb_plug']);
  }
  const fpTop = verifyBarocadRoundTripFixedPoint(topSrc, { strictBrep: true, requireExactTextFixedPoint: true });
  assert.equal(fpTop.ok, true, fpTop.errors.join('; '));
  assert.equal(fpTop.exactTextFixedPoint, true);

  // 2. Multiple identical-sized openings with distinct `name=` + intervening `cable_grommet ch` on unpolluted `ch`
  // inside a multi-instance BOM part + assembly `mate m_pod fastened hub_1 pod_1`
  const asmSrc = [
    'part hub process="CNC":',
    '  box ch size=[80, 60, 28] anchor=base',
    '  shell ch t=2.5 open=top',
    '  connector_opening ch w=12 h=6.5 depth=5 shape=stadium face=front at=[40, -12, 12] body_w=11 body_h=5.8 body_len=14 name=usb_c_1',
    '  connector_opening ch w=12 h=6.5 depth=5 shape=stadium face=front at=[40, 12, 12] body_w=11 body_h=5.8 body_len=14 name=usb_c_2',
    '  cable_grommet ch bore=8 face=back at=[0, 0]',
    '  connector_body plug_1 opening=usb_c_1',
    '  connector_body plug_2 opening=usb_c_2',
    'part pod:',
    '  box p size=[20, 20, 20] anchor=base',
    'place hub as hub_1 at=[0, 0, 0]',
    'place hub as hub_2 at=[0, 90, 0]',
    'place pod as pod_1 at=[100, 0, 0]',
    'mate m_pod fastened hub_1 pod_1',
  ].join('\n');
  const rAsm = compileBarocad(asmSrc);
  assert.equal(rAsm.ok, true, rAsm.ok ? '' : rAsm.errors.join('; '));
  if (rAsm.ok) {
    assert.equal(rAsm.evaluatedBodyCount, 7);
    const dec = decompileStudioDocToBarocad(rAsm.doc);
    assert.match(dec, /^mate m_pod fastened hub_1 pod_1$/m, dec);
    assert.match(dec, /connector_body plug_1 opening=usb_c_1/);
    assert.match(dec, /connector_body plug_2 opening=usb_c_2/);
  }
  const fpAsm = verifyBarocadRoundTripFixedPoint(asmSrc, { strictBrep: true });
  assert.equal(fpAsm.ok, true, fpAsm.errors.join('; '));

  // 3. `as usb_c` workaround + intervening `cable_grommet` + assembly `mate m_pod fastened hub_1 pod_1` still round-trips cleanly
  const asWorkaroundSrc = [
    'part hub process="CNC":',
    '  box ch size=[80, 60, 28] anchor=base',
    '  shell ch t=2.5 open=top',
    '  connector_opening ch w=12 h=6.5 depth=5 shape=stadium face=front at=[40, 0, 12] body_w=11 body_h=5.8 body_len=14 as usb_c',
    '  cable_grommet usb_c bore=8 face=back at=[0, 0]',
    '  connector_body usb_plug opening=usb_c',
    'part pod:',
    '  box p size=[20, 20, 20] anchor=base',
    'place hub as hub_1 at=[0, 0, 0]',
    'place pod as pod_1 at=[100, 0, 0]',
    'mate m_pod fastened hub_1 pod_1',
  ].join('\n');
  const rAs = compileBarocad(asWorkaroundSrc);
  assert.equal(rAs.ok, true, rAs.ok ? '' : rAs.errors.join('; '));
  if (rAs.ok) {
    const dec = decompileStudioDocToBarocad(rAs.doc);
    assert.match(dec, /^mate m_pod fastened hub_1 pod_1$/m, dec);
  }
  const fpAs = verifyBarocadRoundTripFixedPoint(asWorkaroundSrc, { strictBrep: true });
  assert.equal(fpAs.ok, true, fpAs.errors.join('; '));

  // 4. Negative guard: duplicate `name=usb_c` referenced by `connector_body` fails with ambiguity diagnostic
  const dupNameSrc = [
    'box ch size=[80, 60, 28] anchor=base',
    'shell ch t=2.5 open=top',
    'connector_opening ch w=12 h=6.5 depth=5 shape=stadium face=front at=[40, -12, 12] body_w=11 body_h=5.8 body_len=14 name=usb_c',
    'connector_opening ch w=12 h=6.5 depth=5 shape=stadium face=front at=[40, 12, 12] body_w=11 body_h=5.8 body_len=14 name=usb_c',
    'connector_body usb_plug opening=usb_c',
  ].join('\n');
  const rDup = compileBarocad(dupNameSrc);
  assert.equal(rDup.ok, false);
  if (!rDup.ok) {
    assert.match(rDup.errors.join('\n'), /Ambiguous connector_opening name "usb_c"/i);
  }

  // 5. Two distinct parts placed once with identical `name=usb` + intervening `fillet` + `connector_body`
  // synthesize a distinct row ID alongside the synthesized handle so 3-stage flat RT hits exact fixed point
  for (const withFillet of [true, false]) {
    const twoPartSameNameSrc = [
      'part left_box:',
      '  box w size=[40, 30, 20] anchor=base',
      '  connector_opening w face=front name=usb shape=rect w=10 h=5 depth=4 body_w=9 body_h=4 body_len=8',
      ...(withFillet ? ['  fillet w edges=top r=1'] : []),
      '  connector_body plug opening=usb',
      'part right_box:',
      '  box w size=[40, 30, 20] anchor=base',
      '  connector_opening w face=front name=usb shape=rect w=10 h=5 depth=4 body_w=9 body_h=4 body_len=8',
      ...(withFillet ? ['  fillet w edges=top r=1'] : []),
      '  connector_body plug opening=usb',
      'place left_box as lb at=[0, 0, 0]',
      'place right_box as rb at=[80, 0, 0]',
    ].join('\n');
    const fpTwoPart = verifyBarocadRoundTripFixedPoint(twoPartSameNameSrc, { strictBrep: true, requireExactTextFixedPoint: true });
    assert.equal(fpTwoPart.ok, true, `withFillet=${withFillet}: ${fpTwoPart.errors.join('; ')}`);
    assert.equal(fpTwoPart.bodyCount, 4);
    assert.equal(fpTwoPart.exactTextFixedPoint, true);
  }
});

test('#6724 #6720: standalone mirror keep=true preserves original+mirrored bodies and frame/tslot mirror across datum hits Stage 3 fixed point', () => {
  // #6724: standalone mirror ... keep=true keeps original + mirrored copy across box/cylinder/sheet/drivetrain/scale/datum/split
  const mirrorKeepCases: readonly {
    readonly name: string;
    readonly src: string;
    readonly expectBodies: number;
    readonly expectPattern: RegExp;
  }[] = [
    {
      name: '#6724 box mirror keep=true',
      src: 'box b_l size=[20, 20, 20] at=[-40, 0, 10]\nmirror b_r from b_l across yz keep=true',
      expectBodies: 2,
      expectPattern: /\bmirror\s+b_r\s+from\s+b_l\s+across\s+yz\s+keep=true\b/,
    },
    {
      name: '#6724 cylinder + datum xy z=25 mirror keep=true',
      src: 'datum mid_z plane=xy z=25\ncylinder c_b r=8 h=20 at=[0, 0, 10]\nmirror c_t from c_b across mid_z keep=true',
      expectBodies: 2,
      expectPattern: /\bmirror\s+c_t\s+from\s+c_b\s+across\s+mid_z\s+keep=true\b/,
    },
    {
      name: '#6724 sheet + flange + hem + mirror keep=true',
      src: [
        'sketch sk on xy:',
        '  rect w=40 h=30',
        'sheet sh from sk t=2 at=[-50, 0, 0]',
        'flange sh edge=front len=15 angle=90',
        'hem sh edge=front len=6',
        'mirror sh_r from sh across yz keep=true',
      ].join('\n'),
      expectBodies: 2,
      expectPattern: /\bmirror\s+sh_r\s+from\s+\w+\s+across\s+yz\s+keep=true\b/,
    },
    {
      name: '#6724 drivetrain shaft + bearing + gear + mirror keep=true (3 -> 6 bodies)',
      src: [
        'shaft sh steps=[[10, 40]] at=[-40, 0, 20]',
        'bearing brg code="608" at=[-40, 0, 20]',
        'gear g m=2 teeth=16 h=10 at=[-40, 0, 20]',
        'mirror sh_r from sh across yz keep=true',
        'mirror brg_r from brg across yz keep=true',
        'mirror g_r from g across yz keep=true',
      ].join('\n'),
      expectBodies: 6,
      expectPattern: /\bmirror\s+g_r\s+from\s+g\s+across\s+yz\s+keep=true\b/,
    },
    {
      name: '#6724 scale + mirror keep=true',
      src: 'box b_l size=[20, 20, 20] at=[-40, 0, 10]\nscale b_l factor=1.2\nmirror b_r from b_l across yz keep=true',
      expectBodies: 2,
      expectPattern: /\bmirror\s+b_r\s+from\s+\w+\s+across\s+yz\s+keep=true\b/,
    },
    {
      name: '#6724 distinct colors and post-mirror original recolor',
      src: 'box b_l size=[20, 20, 20] at=[-40, 0, 10]\nmirror b_r from b_l across yz keep=true\ntransform b_l color="#ff0000"',
      expectBodies: 2,
      expectPattern: /color="#ff0000"/,
    },
    {
      name: '#6724 double mirror keep=true on same source (yz + xz)',
      src: 'box b1 size=[12, 12, 12] at=[-30, -30, 6]\nmirror b2 from b1 across yz keep=true\nmirror b3 from b1 across xz keep=true',
      expectBodies: 3,
      expectPattern: /\bmirror\s+b3\s+from\s+b1\s+across\s+xz\s+keep=true\b/,
    },
    {
      name: '#6724 split keep=both half + mirror keep=true',
      src: 'box pod size=[40, 20, 20] at=[0, 30, 10]\nsplit pod plane=xy at=10 keep=both as pod_h\nmirror pod_r_pos from pod_h_pos across xz keep=true',
      expectBodies: 3,
      expectPattern: /\bmirror\s+pod_r_pos\s+from\s+pod_h_pos\s+across\s+xz\s+keep=true\b/,
    },
  ];

  for (const tc of mirrorKeepCases) {
    const c1 = compileBarocad(tc.src);
    assert.equal(c1.ok, true, `${tc.name}: compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.warnings.length, 0, `${tc.name}: warnings: ${c1.warnings.join('; ')}`);
    assert.equal(c1.kernelErrors.length, 0, `${tc.name}: kernelErrors: ${c1.kernelErrors.join('; ')}`);
    assert.equal(c1.evalResult.bodies.length, tc.expectBodies, `${tc.name}: expected ${tc.expectBodies} bodies`);
    assert.equal(Object.keys(c1.doc.bodies ?? {}).length, tc.expectBodies, `${tc.name}: doc.bodies count mismatch`);
    const fp = verifyBarocadRoundTripFixedPoint(tc.src, { strictBrep: true, requireExactTextFixedPoint: true });
    assert.equal(fp.ok, true, `${tc.name}: RT failed: ${fp.errors.join('; ')}\nD1:\n${fp.decompiled1}`);
    assert.equal(fp.bodyCount, tc.expectBodies);
    assert.equal(fp.exactTextFixedPoint, true);
    assert.equal(fp.astLineCountDiff, 0);
    assert.ok(fp.volRelErr <= 1e-6 && fp.fixedPointVolRelErr <= 1e-6, `${tc.name}: volRelErr=${fp.volRelErr}`);
    assert.match(fp.decompiled1, tc.expectPattern, `${tc.name}: unexpected decompile:\n${fp.decompiled1}`);
  }

  // #6720: frame + mirror across <datum> (x=0), frame keep=false, frame at=, part+place+rot, and tslot + mirror keep=true across <datum>
  const frameMirrorCases: readonly {
    readonly name: string;
    readonly src: string;
    readonly expectBodies: number;
    readonly expectPattern: RegExp;
  }[] = [
    {
      name: '#6720 frame + mirror across datum (x=0)',
      src: [
        'datum mir_yz plane=yz x=0',
        'frame f_l path=[[-80, -30, 5], [-20, -30, 5], [-20, 30, 5], [-80, 30, 5]] segments=[[0, 1], [1, 2], [2, 3], [3, 0]] profile=rect size=[10, 10] wall=2',
        'mirror f_r from f_l across mir_yz',
      ].join('\n'),
      expectBodies: 8,
      expectPattern: /\bmirror\s+f_r\s+from\s+f_l\s+across\s+mir_yz\s+keep=true\b/,
    },
    {
      name: '#6720 frame + mirror keep=false across datum (x=0)',
      src: [
        'datum mir_yz plane=yz x=0',
        'frame f_l path=[[-80, -30, 5], [-20, -30, 5], [-20, 30, 5], [-80, 30, 5]] segments=[[0, 1], [1, 2], [2, 3], [3, 0]] profile=rect size=[10, 10] wall=2',
        'mirror f_r from f_l across mir_yz keep=false',
      ].join('\n'),
      expectBodies: 4,
      expectPattern: /\bmirror\s+f_r\s+from\s+\w+\s+across\s+mir_yz\s+keep=false\b/,
    },
    {
      name: '#6720 tslot + mirror keep=true across datum (x=0)',
      src: [
        'datum mir_yz plane=yz x=0',
        'tslot t_l path=[[-80, -30, 10], [-30, -30, 10], [-30, 30, 10], [-80, 30, 10]] size=20 closed=true',
        'mirror t_r from t_l across mir_yz keep=true',
      ].join('\n'),
      expectBodies: 8,
      expectPattern: /\bmirror\s+t_r\s+from\s+t_l\s+across\s+mir_yz\s+keep=true\b/,
    },
    {
      name: '#6720 frame with at= + mirror across datum keep=true',
      src: [
        'datum mir_yz plane=yz x=0',
        'frame f_l path=[[0, 0, 5], [60, 0, 5], [60, 60, 5], [0, 60, 5]] closed=true profile=rect size=[10, 10] wall=2 at=[-80, -30, 0]',
        'mirror f_r from f_l across mir_yz keep=true',
      ].join('\n'),
      expectBodies: 8,
      expectPattern: /\bmirror\s+f_r\s+from\s+f_l\s+across\s+mir_yz\s+keep=true\b/,
    },
    {
      name: '#6720 part + frame + mirror across datum + place at/rot',
      src: [
        'datum mid_x plane=yz x=0',
        'part frame_assy:',
        '  frame f_l path=[[20, -20, 5], [60, -20, 5], [60, 20, 5], [20, 20, 5]] closed=true profile=rect size=[10, 10] wall=2',
        '  mirror f_r from f_l across mid_x keep=true',
        'place frame_assy as fa at=[10, 20, 30] rot=[0, 0, 45]',
      ].join('\n'),
      expectBodies: 8,
      expectPattern: /\bmirror\s+fa_f_r\s+from\s+fa_f_l\s+across\s+mid_x\s+keep=true\b/,
    },
  ];

  for (const tc of frameMirrorCases) {
    const c1 = compileBarocad(tc.src);
    assert.equal(c1.ok, true, `${tc.name}: compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.warnings.length, 0, `${tc.name}: warnings: ${c1.warnings.join('; ')}`);
    assert.equal(c1.kernelErrors.length, 0, `${tc.name}: kernelErrors: ${c1.kernelErrors.join('; ')}`);
    assert.equal(c1.evalResult.bodies.length, tc.expectBodies, `${tc.name}: expected ${tc.expectBodies} bodies`);
    assert.equal(Object.keys(c1.doc.bodies ?? {}).length, tc.expectBodies, `${tc.name}: doc.bodies count mismatch`);
    const fp = verifyBarocadRoundTripFixedPoint(tc.src, { strictBrep: true, requireExactTextFixedPoint: true });
    assert.equal(fp.ok, true, `${tc.name}: RT failed: ${fp.errors.join('; ')}\nD1:\n${fp.decompiled1}`);
    assert.equal(fp.bodyCount, tc.expectBodies);
    assert.equal(fp.exactTextFixedPoint, true);
    assert.equal(fp.astLineCountDiff, 0);
    assert.ok(fp.volRelErr <= 1e-6 && fp.fixedPointVolRelErr <= 1e-6, `${tc.name}: volRelErr=${fp.volRelErr}`);
    assert.ok(fp.maxAabbDiffMm <= 1e-3, `${tc.name}: maxAabbDiffMm=${fp.maxAabbDiffMm}`);
    assert.match(fp.decompiled1, tc.expectPattern, `${tc.name}: unexpected decompile:\n${fp.decompiled1}`);
  }
});

test('#6690 & #6584: translated/rotated sheet louver at= local fallback & line attribution, plus post-dimple/jog/hem main web face=top priority', () => {
  // 1. #6690 exact repro: translated sheet + louver at=[0, 0] + sheet_dimple at=[35, 40]
  const src6690Local = [
    'sketch s on xy:',
    '  rect w=120 h=80',
    'sheet p from s t=2 r=2 at=[-60, 25, 15]',
    'louver p w=12 h=4 depth=2.5 count=1 at=[0, 0] face=top dir=up as p1',
    'sheet_dimple p1 shape=round size=8 depth=2 at=[35, 40] face=top as p2',
  ].join('\n');
  const fp6690Local = verifyBarocadRoundTripFixedPoint(src6690Local, { strictBrep: true, requireExactTextFixedPoint: true });
  assert.equal(fp6690Local.ok, true, fp6690Local.errors.join('; '));
  assert.equal(fp6690Local.exactTextFixedPoint, true);
  assert.ok(fp6690Local.volRelErr <= 1e-6, `volRelErr=${fp6690Local.volRelErr}`);
  assert.equal(fp6690Local.astLineCountDiff, 0);

  // 2. #6690 world-coordinate at=[-60, 25] and omitted at= on the same translated sheet produce identical geometry
  const src6690World = src6690Local.replace('at=[0, 0]', 'at=[-60, 25]');
  const src6690Omitted = src6690Local.replace(' at=[0, 0]', '');
  const cLocal = compileBarocad(src6690Local);
  const cWorld = compileBarocad(src6690World);
  const cOmitted = compileBarocad(src6690Omitted);
  assert.equal(cLocal.ok, true);
  assert.equal(cWorld.ok, true);
  assert.equal(cOmitted.ok, true);
  if (cLocal.ok && cWorld.ok && cOmitted.ok) {
    const vLocal = cLocal.evalResult!.bodies[0].volume!;
    const vWorld = cWorld.evalResult!.bodies[0].volume!;
    const vOmitted = cOmitted.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(vLocal - vWorld) <= 1e-4, `local (${vLocal}) vs world (${vWorld})`);
    assert.ok(Math.abs(vLocal - vOmitted) <= 1e-4, `local (${vLocal}) vs omitted (${vOmitted})`);
  }

  // 3. #6690 rotated + translated sheet + louver at=[0, 0] on rotated front face
  const src6690Rot = [
    'sketch s on xy:',
    '  rect w=120 h=80',
    'sheet p from s t=2 r=2 rot=[0, 90, 0] at=[-60, 25, 15]',
    'louver p w=12 h=4 depth=2.5 count=1 at=[0, 0] face=front dir=up',
  ].join('\n');
  const fp6690Rot = verifyBarocadRoundTripFixedPoint(src6690Rot, { strictBrep: true, requireExactTextFixedPoint: true });
  assert.equal(fp6690Rot.ok, true, fp6690Rot.errors.join('; '));
  assert.ok(fp6690Rot.volRelErr <= 1e-6);

  // 4. #6690 out-of-face louver error MUST be attributed to the louver line itself (Line 4), NEVER misattributed to following sheet_dimple (Line 5)
  const src6690Bad = [
    'sketch s on xy:',
    '  rect w=120 h=80',
    'sheet p from s t=2 r=2 at=[-60, 25, 15]',
    'louver p w=12 h=4 depth=2.5 count=1 at=[500, 500] face=top dir=up as p1',
    'sheet_dimple p1 shape=round size=8 depth=2 at=[35, 40] face=top as p2',
  ].join('\n');
  const cBad = compileBarocad(src6690Bad);
  assert.equal(cBad.ok, false);
  if (!cBad.ok) {
    assert.match(cBad.errors[0]!, /^Line 4: louver failed on "p":.*louver footprint extends outside/i);
    assert.doesNotMatch(cBad.errors[0]!, /sheet_dimple/i);
  }

  // 5. #6584: sheet_dimple (outer_crown), sheet_jog (leg.top), and hem (dir=up) must NOT hijack face=top from the main sheet web
  const src6584Dimple = [
    'sketch base_sh on xy:',
    '  rect w=104 h=80',
    'sheet tray from base_sh t=1.6 r=2',
    'sheet_dimple tray shape=hex size=10 depth=2.2 hole_d=4 at=[76, 56] face=top',
    'sheet_bead tray path=[[-28, -22], [28, -22]] w=5 depth=2.0 face=top',
    'sheet_extruded_hole tray d=8 h=4 wall=1.2 at=[30, 56] face=top',
    'sheet_bridge_lance tray len=16 w=6 h=3 at=[52, 42] face=top',
  ].join('\n');
  const fp6584Dimple = verifyBarocadRoundTripFixedPoint(src6584Dimple, { strictBrep: true, requireExactTextFixedPoint: true });
  assert.equal(fp6584Dimple.ok, true, fp6584Dimple.errors.join('; '));
  assert.ok(fp6584Dimple.volRelErr <= 1e-6);

  const src6584Jog = [
    'sketch base_sh on xy:',
    '  rect w=104 h=80',
    'sheet tray from base_sh t=1.6 r=2',
    'sheet_jog tray edge=front offset=10 len=18 angle=90 dir=up',
    'hem tray edge=back type=open len=6 gap=1.5 dir=up',
    'sheet_bead tray path=[[-28, -22], [28, -22]] w=5 depth=2.0 face=top',
    'sheet_perforate tray hole=4 pitch=12 pattern=round margin=12 face=top',
  ].join('\n');
  const fp6584Jog = verifyBarocadRoundTripFixedPoint(src6584Jog, { strictBrep: true, requireExactTextFixedPoint: true });
  assert.equal(fp6584Jog.ok, true, fp6584Jog.errors.join('; '));
  assert.ok(fp6584Jog.volRelErr <= 1e-6);
});
