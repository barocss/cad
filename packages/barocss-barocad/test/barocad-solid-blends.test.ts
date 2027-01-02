import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateDoc, exportStudioStep, partBreps } from '@barocss/cad-model/engine';
// @ts-expect-error shared .mjs test helper
import { verifyStepClosedShellManifold } from '../../barocss-cad/test/helpers/step-manifold-verifier.mjs';
import { filterTargetEdges } from '../src/compiler/edgeFilterClassification.ts';
import {
  isFaceSelectorDsl,
  parseEdgeWhereSelector,
  parseFaceSelectorDsl,
} from '../src/compiler/selectorDsl.ts';
import {
  evaluateDeferredAssemblyChecksImpl,
  MIN_Z_COMPARE_EPS_MM,
} from '../src/assemblyClearanceQueries.ts';
import {
  BAROCAD_SYSTEM_PROMPT,
  analyzeBarocadAssemblyClearance,
  classifyBarocadError,
  compileBarocad,
  decompileStudioDocToBarocad,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
} from '../src/index.ts';
import { countNonManifoldMeshEdges } from './helpers/barocad-compiler-helpers.ts';

test('compiles smooth loft and mirror across xz into valid B-Rep solids', () => {
  const src = `
material carbon base="#111827" metalness=0.25 roughness=0.45

sketch s1 on xy at=[0, 20, 0]:
  rect w=30 h=16
sketch s2 on xy at=[0, 20, 25]:
  rect w=20 h=12
sketch s3 on xy at=[0, 20, 50]:
  rect w=10 h=8

loft half_pod from [s1, s2, s3] smooth=true material=carbon
mirror full_pod from half_pod across xz
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.ok(res.evaluatedBodyCount >= 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.ok(evalRes.bodies.length >= 1);
  const totalVol = evalRes.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
  assert.ok(totalVol > 1000, `expected mirrored loft total volume > 1000, got ${totalVol}`);
  for (const body of evalRes.bodies) {
    assert.ok(res.doc.bodies?.[body.key], `expected doc.bodies entry for mirrored loft key "${body.key}"`);
    assert.ok(res.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances entry for mirrored loft key "${body.key}"`);
  }
});

test('compiles booleans (union, subtract, intersect) and edge ops (fillet, chamfer) with expected volume deltas', () => {
  const subtractSrc = `
box block size=[40, 40, 20]
cylinder hole r=10 h=30 axis=z
subtract block hole
fillet block r=1.5
`;
  const subRes = compileBarocad(subtractSrc);
  assert.equal(subRes.ok, true, subRes.ok ? '' : subRes.errors.join('; '));
  if (!subRes.ok) return;
  const subEval = evaluateDoc(subRes.doc, 1);
  assert.equal(subEval.ok, true);
  if (!subEval.ok) return;
  assert.equal(subEval.bodies.length, 1);
  const blockVol = 40 * 40 * 20;
  const holeVol = Math.PI * 10 * 10 * 20;
  assert.ok(subEval.bodies[0].volume < blockVol - holeVol * 0.8, `expected subtracted volume < ${blockVol - holeVol * 0.8}, got ${subEval.bodies[0].volume}`);

  const unionIntersectSrc = `
box a size=[20, 20, 20] at=[0, 0, 0]
box b size=[20, 20, 20] at=[10, 0, 0]
union a b as joined
chamfer joined d=1
`;
  const uiRes = compileBarocad(unionIntersectSrc);
  assert.equal(uiRes.ok, true, uiRes.ok ? '' : uiRes.errors.join('; '));
  if (!uiRes.ok) return;
  const uiEval = evaluateDoc(uiRes.doc, 1);
  assert.equal(uiEval.ok, true);
  if (!uiEval.ok) return;
  assert.equal(uiEval.bodies.length, 1);
  assert.ok(uiEval.bodies[0].volume > 20 * 20 * 20, 'union volume must exceed single box');

  const interSrc = `
box a size=[20, 20, 20] at=[0, 0, 0]
box b size=[20, 20, 20] at=[10, 0, 0]
intersect a b as overlap
`;
  const interRes = compileBarocad(interSrc);
  assert.equal(interRes.ok, true, interRes.ok ? '' : interRes.errors.join('; '));
  if (!interRes.ok) return;
  const interEval = evaluateDoc(interRes.doc, 1);
  assert.equal(interEval.ok, true);
  if (!interEval.ok) return;
  assert.equal(interEval.bodies.length, 1);
  assert.ok(Math.abs(interEval.bodies[0].volume - 10 * 20 * 20) < 50, `expected overlap volume ~4000, got ${interEval.bodies[0].volume}`);
});

test('compiles shell enclosure with open=top to exact hollow B-Rep volume', () => {
  const src = `
material abs base="#e5e7eb" metalness=0.05 roughness=0.4
box enclosure size=[60, 40, 30] material=abs
shell enclosure t=2 open=top
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.equal(evalRes.bodies.length, 1);
  const expectedVol = 60 * 40 * 30 - 56 * 36 * 28; // 72000 - 56448 = 15552 mm^3
  assert.ok(
    Math.abs(evalRes.bodies[0].volume - expectedVol) < 1e-1,
    `expected hollow shell volume ${expectedVol}, got ${evalRes.bodies[0].volume}`,
  );
  assert.ok(res.doc.bodies?.[evalRes.bodies[0].key], 'doc.bodies must key shelled body');
  assert.ok(res.render?.bodyAppearances?.[evalRes.bodies[0].key], 'render.bodyAppearances must key shelled body');

  // Open top & bottom (hollow rectangular tube)
  const tubeRes = compileBarocad(`
box tube size=[60, 40, 30]
shell tube t=2 open=top,bottom
`);
  assert.equal(tubeRes.ok, true, tubeRes.ok ? '' : tubeRes.errors.join('; '));
  if (tubeRes.ok) {
    const tubeEval = evaluateDoc(tubeRes.doc, 1);
    assert.equal(tubeEval.ok, true);
    if (tubeEval.ok) {
      const expectedTube = 60 * 40 * 30 - 56 * 36 * 30; // 11520 mm^3
      assert.ok(
        Math.abs(tubeEval.bodies[0].volume - expectedTube) < 1e-1,
        `expected open top+bottom shell volume ${expectedTube}, got ${tubeEval.bodies[0].volume}`,
      );
    }
  }

  // Invalid shell inputs are refused cleanly
  const badShellOpen = compileBarocad('box b size=[20,20,20]\nshell b t=2 open=diagonal');
  assert.equal(badShellOpen.ok, false);
  const badShellT = compileBarocad('box b size=[20,20,20]\nshell b t=0 open=top');
  assert.equal(badShellT.ok, false);
});

test('compiles sweep along polyline path with 100% terminal nodeIdx body key parity and round-trips', () => {
  const src = `
material steel base="#94a3b8" metalness=0.9 roughness=0.25
sketch sec on xy:
  circle r=4
sketch spine on xy:
  path [[0, 0], [40, 0], [40, 30]]
sweep pipe profile=sec path=spine at=[10, 0, 0] material=steel
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.equal(evalRes.bodies.length, 1);
  const body = evalRes.bodies[0];
  assert.ok(body.volume > 2500 && body.volume < 4500, `expected swept pipe volume ~3500, got ${body.volume}`);
  assert.ok(res.doc.bodies?.[body.key], `expected doc.bodies entry for sweep key "${body.key}"`);
  assert.ok(res.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances entry for sweep key "${body.key}"`);

  // Round-trip decompile -> compile -> evaluateDoc
  const decompiled = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiled, /sweep /);
  const rt = compileBarocad(decompiled);
  assert.equal(rt.ok, true, rt.ok ? '' : `${rt.errors.join('; ')}\n${decompiled}`);
  if (!rt.ok) return;
  const rtEval = evaluateDoc(rt.doc, 1);
  assert.equal(rtEval.ok, true);
  if (!rtEval.ok) return;
  const relErr = Math.abs(rtEval.bodies[0].volume - body.volume) / body.volume;
  assert.ok(relErr < 1e-3, `sweep round-trip volume mismatch: ${relErr.toExponential(2)}`);

  // Refuses extruding an open path sketch or sweeping along a closed sketch
  const badExt = compileBarocad('sketch p on xy:\n  path [[0,0],[20,0]]\nextrude e from p depth=5');
  assert.equal(badExt.ok, false);
  const badPath = compileBarocad('sketch c on xy:\n  circle r=4\nsweep s profile=c path=c');
  assert.equal(badPath.ok, false);
});

test('compiles draft angle on box with 100% terminal nodeIdx body key parity and refuses invalid angles', () => {
  const src = `
material abs_red base="#dc2626" metalness=0.05 roughness=0.4
box housing size=[40, 30, 20] material=abs_red
draft housing angle=5 axis=z
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const body = evalRes.bodies[0];
  assert.ok(body.volume > 0 && body.volume !== 40 * 30 * 20, `expected drafted volume != 24000, got ${body.volume}`);
  assert.ok(res.doc.bodies?.[body.key], `expected doc.bodies entry for draft key "${body.key}"`);
  assert.ok(res.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances entry for draft key "${body.key}"`);

  // Round-trip decompile -> compile -> evaluateDoc
  const decompiled = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiled, /draft /);
  const rt = compileBarocad(decompiled);
  assert.equal(rt.ok, true, rt.ok ? '' : `${rt.errors.join('; ')}\n${decompiled}`);
  if (!rt.ok) return;
  const rtEval = evaluateDoc(rt.doc, 1);
  assert.equal(rtEval.ok, true);
  if (!rtEval.ok) return;
  assert.ok(Math.abs(rtEval.bodies[0].volume - body.volume) / body.volume < 1e-3);

  // Refuses zero or out-of-range draft angles
  assert.equal(compileBarocad('box b size=[20,20,20]\ndraft b angle=0').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,20]\ndraft b angle=50').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,20]\ndraft b angle=-50').ok, false);
});

test('v5: selective edge filtering on fillet and chamfer (top, bottom, vertical, outer, and 0-match diagnostic)', () => {
  const baseVol = 40 * 30 * 20;

  // 1. fillet edges=top vs edges=all
  const resTop = compileBarocad(`
box b size=[40, 30, 20]
fillet b r=2 edges=top
`);
  assert.equal(resTop.ok, true, resTop.ok ? '' : resTop.errors.join('; '));
  if (!resTop.ok) return;
  const topFilletNode = resTop.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(topFilletNode && topFilletNode.kind === 'fillet');
  assert.equal(topFilletNode.edges.length, 4, 'top filter on box must select exactly 4 top edges');

  const resAll = compileBarocad(`
box b size=[40, 30, 20]
fillet b r=2 edges=all
`);
  assert.equal(resAll.ok, true);
  if (!resAll.ok) return;
  const allFilletNode = resAll.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(allFilletNode && allFilletNode.kind === 'fillet');
  assert.equal(allFilletNode.edges.length, 12, 'all filter on box must select all 12 edges');

  const evalTop = evaluateDoc(resTop.doc, 1);
  const evalAll = evaluateDoc(resAll.doc, 1);
  assert.equal(evalTop.ok, true);
  assert.equal(evalAll.ok, true);
  if (!evalTop.ok || !evalAll.ok) return;
  assert.equal(evalTop.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'top-filleted box must be watertight');
  assert.ok(
    evalTop.bodies[0].volume > evalAll.bodies[0].volume && evalTop.bodies[0].volume < baseVol,
    `expected allVol(${evalAll.bodies[0].volume}) < topVol(${evalTop.bodies[0].volume}) < baseVol(${baseVol})`,
  );

  // 2. fillet edges=vertical exact analytic volume check: (w*d - (4 - pi)*r^2) * h
  const resVert = compileBarocad(`
box b size=[40, 30, 20]
fillet b r=3 edges=vertical
`);
  assert.equal(resVert.ok, true, resVert.ok ? '' : resVert.errors.join('; '));
  if (!resVert.ok) return;
  const vertFilletNode = resVert.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(vertFilletNode && vertFilletNode.kind === 'fillet');
  assert.equal(vertFilletNode.edges.length, 4, 'vertical filter on box must select exactly 4 vertical edges');
  const evalVert = evaluateDoc(resVert.doc, 1);
  assert.equal(evalVert.ok, true);
  if (!evalVert.ok) return;
  const expectedVertVol = (40 * 30 - (4 - Math.PI) * 9) * 20;
  assert.ok(
    Math.abs(evalVert.bodies[0].volume - expectedVertVol) < 2.0,
    `expected vertical-fillet volume ~${expectedVertVol.toFixed(2)}, got ${evalVert.bodies[0].volume.toFixed(2)}`,
  );
  assert.equal(evalVert.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);

  // 3. chamfer edges=bottom
  const resBot = compileBarocad(`
box b size=[40, 30, 20]
chamfer b d=2 edges=bottom
`);
  assert.equal(resBot.ok, true, resBot.ok ? '' : resBot.errors.join('; '));
  if (!resBot.ok) return;
  const botChamferNode = resBot.doc.nodes.find((n) => n.kind === 'chamfer');
  assert.ok(botChamferNode && botChamferNode.kind === 'chamfer');
  assert.equal(botChamferNode.edges.length, 4, 'bottom filter on box must select exactly 4 bottom edges');
  const evalBot = evaluateDoc(resBot.doc, 1);
  assert.equal(evalBot.ok, true);
  if (!evalBot.ok) return;
  assert.equal(evalBot.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
  assert.ok(evalBot.bodies[0].volume < baseVol && evalBot.bodies[0].volume > baseVol - 500);

  // 4. fillet edges=outer on holed plate excludes inner bore edges
  const resOuter = compileBarocad(`
box plate size=[60, 40, 10]
hole plate d=16 through=true at=[0, 0, 0]
fillet plate r=1.5 edges=outer
`);
  assert.equal(resOuter.ok, true, resOuter.ok ? '' : resOuter.errors.join('; '));
  if (!resOuter.ok) return;
  const outerFilletNode = resOuter.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(outerFilletNode && outerFilletNode.kind === 'fillet');
  assert.equal(outerFilletNode.edges.length, 12, 'outer filter on holed plate must select 12 outer box edges and exclude inner bore rims');
  const evalOuter = evaluateDoc(resOuter.doc, 1);
  assert.equal(evalOuter.ok, true);
  if (!evalOuter.ok) return;
  assert.equal(evalOuter.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);

  // 5. 0-match filter emits a clear diagnostic warning instead of silent failure
  const resZero = compileBarocad(`
cylinder c r=10 h=20
fillet c r=1 edges=vertical
`);
  assert.equal(resZero.ok, true);
  if (resZero.ok) {
    assert.ok(
      resZero.warnings.some((w) => /edges=vertical matched 0 edges/.test(w)),
      `expected 0-match warning, got: ${resZero.warnings.join('; ')}`,
    );
  }

  // 6. Invalid edges filter is refused cleanly
  const resBad = compileBarocad(`
box b size=[20, 20, 20]
fillet b r=1 edges=diagonal
`);
  assert.equal(resBad.ok, false);
  if (!resBad.ok) {
    assert.match(resBad.errors[0], /Invalid fillet edges filter/);
  }
});

test('v5: fast watertight shell fallback on 3-section smooth NURBS loft completes in <3s with 0 boundary edges', () => {
  const outerLoftSrc = `
sketch s1 on xy at=[0, 0, 0]:
  circle r=25
sketch s2 on xy at=[0, 0, 40]:
  ellipse rx=35 ry=28
sketch s3 on xy at=[0, 0, 90]:
  circle r=20
loft vase from [s1, s2, s3] smooth=true
`;
  const shellLoftSrc = `${outerLoftSrc}shell vase t=3.5 open=top\n`;

  const outerRes = compileBarocad(outerLoftSrc);
  assert.equal(outerRes.ok, true, outerRes.ok ? '' : outerRes.errors.join('; '));
  if (!outerRes.ok) return;
  const outerEval = evaluateDoc(outerRes.doc, 1);
  assert.equal(outerEval.ok, true);
  if (!outerEval.ok) return;
  const outerVol = outerEval.bodies[0].volume;

  const t0 = performance.now();
  const shellRes = compileBarocad(shellLoftSrc);
  const compileAndEvalMs = performance.now() - t0;
  assert.equal(shellRes.ok, true, shellRes.ok ? '' : shellRes.errors.join('; '));
  if (!shellRes.ok) return;
  const budgetMs = process.env.CI ? 8000 : 3000;
  assert.ok(
    compileAndEvalMs < budgetMs,
    `smooth NURBS loft shell must complete in <${budgetMs}ms (was 47.7s failure), took ${compileAndEvalMs.toFixed(1)}ms`,
  );
  assert.equal(shellRes.kernelErrors.length, 0);

  const shellEval = evaluateDoc(shellRes.doc, 1);
  assert.equal(shellEval.ok, true);
  if (!shellEval.ok) return;
  const vaseBody = shellEval.bodies[0];
  const boundaryEdges = vaseBody.mesh.edges.filter((e) => e.boundary).length;
  assert.equal(boundaryEdges, 0, 'shelled smooth NURBS loft must be 100% watertight (0 boundary edges)');
  assert.ok(
    vaseBody.volume > 0 && vaseBody.volume < outerVol * 0.6,
    `expected hollow loft volume strictly less than outer loft (${outerVol.toFixed(0)}), got ${vaseBody.volume.toFixed(0)}`,
  );

  // Also verify open=top,bottom (open-ended hollow loft tube)
  const tubeLoftRes = compileBarocad(`${outerLoftSrc}shell vase t=3 open=top,bottom\n`);
  assert.equal(tubeLoftRes.ok, true, tubeLoftRes.ok ? '' : tubeLoftRes.errors.join('; '));
  if (tubeLoftRes.ok) {
    const tubeEval = evaluateDoc(tubeLoftRes.doc, 1);
    assert.equal(tubeEval.ok, true);
    if (tubeEval.ok) {
      assert.equal(tubeEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
      assert.ok(tubeEval.bodies[0].volume > 0 && tubeEval.bodies[0].volume < vaseBody.volume);
    }
  }

  // Adversarial: shell thickness exceeding loft height is refused cleanly
  const tooThick = compileBarocad(`${outerLoftSrc}shell vase t=95 open=top\n`);
  assert.equal(tooThick.ok, false);
  if (!tooThick.ok) assert.match(tooThick.errors[0], /exceeds loft height/);

  // Adversarial (P1): shell thickness exceeding narrowest section radius is refused (no silent clamp!)
  const narrowLoftSrc = `
sketch s1 on xy at=[0, 0, 0]:
  circle r=25
sketch s2 on xy at=[0, 0, 60]:
  circle r=10
loft cone_vase from [s1, s2] smooth=true
shell cone_vase t=12 open=top
`;
  const tooThickRadial = compileBarocad(narrowLoftSrc);
  assert.equal(tooThickRadial.ok, false, 'shell t=12 on r=10 loft section must be refused instead of silently clamped');
  if (!tooThickRadial.ok) assert.match(tooThickRadial.errors[0], /too large for loft circle section/);

  // Adversarial (P1): xz-plane loft with shell open=top must NOT take the XY inner-loft fast path (must open world +Z, not -Y)
  const xzLoftRes = compileBarocad(`
sketch s1 on xz at=[0, 0, 0]:
  rect w=30 h=20
sketch s2 on xz at=[0, -40, 0]:
  rect w=30 h=20
loft beam from [s1, s2] smooth=false
shell beam t=2 open=top
`);
  assert.equal(xzLoftRes.ok, true, xzLoftRes.ok ? '' : xzLoftRes.errors.join('; '));
  if (xzLoftRes.ok) {
    assert.ok(
      xzLoftRes.doc.nodes.some((n) => n.kind === 'shell'),
      'xz-plane loft with open=top must use world-normal B-Rep shell rather than XY-axis inner loft subtract',
    );
    const xzEval = evaluateDoc(xzLoftRes.doc, 1);
    assert.equal(xzEval.ok, true);
    if (xzEval.ok) {
      assert.equal(xzEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
    }
  }
});

test('grazing tangent subtract recovers watertight manifold B-Rep via 0.025 mm micro-shift with explicit diagnostic warning', () => {
  // 1. Cylindrical hole tool tangent to r=23 cylinder outer wall at x=23 (19 + 4 = 23)
  const tangentCylSrc = `
cylinder cyl r=23 h=16
cylinder hole_cut r=4 h=20 at=[19, 0, 0]
subtract cyl hole_cut
`;
  const cylRes = compileBarocad(tangentCylSrc);
  assert.equal(cylRes.ok, true, cylRes.ok ? '' : cylRes.errors.join('; '));
  if (!cylRes.ok) return;
  assert.equal(cylRes.kernelErrors.length, 0);
  assert.equal(cylRes.evaluatedBodyCount, 1);
  assert.ok(
    cylRes.warnings.includes(
      'Auto-shifted grazing subtract tool "hole_cut" by 0.025 mm to resolve tangent boundary contact',
    ),
    `expected explicit 0.025 mm shift warning, got: ${JSON.stringify(cylRes.warnings)}`,
  );
  const cylEval = evaluateDoc(cylRes.doc, 1);
  assert.equal(cylEval.ok, true);
  if (!cylEval.ok) return;
  const cylTopo = countNonManifoldMeshEdges(cylEval.bodies[0].mesh.indices, cylEval.bodies[0].mesh.positions);
  assert.equal(cylTopo.boundaryEdges, 0);
  assert.equal(cylTopo.nonManifoldEdges, 0);
  const expectedVol = Math.PI * (23 * 23 - 4 * 4) * 16;
  assert.ok(
    Math.abs((cylEval.bodies[0].volume ?? 0) - expectedVol) / expectedVol < 5e-3,
    `recovered volume ${cylEval.bodies[0].volume} must stay within 0.5% of ${expectedVol}`,
  );
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(cylRes.doc, { name: 'grazing_cyl' }).text).valid, true);

  // 2. Box tool tangent to cylindrical wall at x=23 (`box` width 46 -> x in [-23, 23], cylinder at x=18, r=5 -> tangent at x=23; and box tangent to bored r=23 ring)
  const tangentBoxOnRingSrc = `
cylinder ring r=23 h=16
hole ring d=20 through=true at=[0, 0, 0]
box slot_box size=[16, 10, 20] at=[0, 15, 0]
subtract ring slot_box
`;
  const boxRes = compileBarocad(tangentBoxOnRingSrc);
  assert.equal(boxRes.ok, true, boxRes.ok ? '' : boxRes.errors.join('; '));
  if (!boxRes.ok) return;
  assert.ok(
    boxRes.warnings.includes(
      'Auto-shifted grazing subtract tool "slot_box" by 0.025 mm to resolve tangent boundary contact',
    ),
    `expected explicit 0.025 mm shift warning for slot_box, got: ${JSON.stringify(boxRes.warnings)}`,
  );
  const boxEval = evaluateDoc(boxRes.doc, 1);
  assert.equal(boxEval.ok, true);
  if (!boxEval.ok) return;
  const boxTopo = countNonManifoldMeshEdges(boxEval.bodies[0].mesh.indices, boxEval.bodies[0].mesh.positions);
  assert.equal(boxTopo.boundaryEdges, 0);
  assert.equal(boxTopo.nonManifoldEdges, 0);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(boxRes.doc, { name: 'grazing_box' }).text).valid, true);

  // 3. Direct `hole` feature tangent to outer wall at x=23 on r=23 cylinder (`19 + 8/2 = 23`) also recovers via fallback subtract
  const tangentHoleRes = compileBarocad(`
cylinder hub r=23 h=16
hole hub d=8 through=true at=[19, 0, 0]
`);
  assert.equal(tangentHoleRes.ok, true, tangentHoleRes.ok ? '' : tangentHoleRes.errors.join('; '));
  if (!tangentHoleRes.ok) return;
  assert.ok(
    tangentHoleRes.warnings.some((w) => /Auto-shifted grazing subtract tool "hub_hole" by 0\.025 mm/.test(w)),
    `expected explicit 0.025 mm shift warning for tangent hole fallback, got: ${JSON.stringify(tangentHoleRes.warnings)}`,
  );

  // 4. Clean non-grazing subtract emits 0 shift warnings and 0 extra micro-shift translate nodes
  const cleanRes = compileBarocad(`
cylinder cyl r=23 h=16
cylinder cut r=4 h=20
subtract cyl cut
`);
  assert.equal(cleanRes.ok, true);
  if (!cleanRes.ok) return;
  assert.equal(cleanRes.warnings.length, 0);
  assert.equal(cleanRes.doc.nodes.filter((n) => n.kind === 'translate').length, 0);
});

test('v10.5: multi-open-face shell (open=none, open=[], open=top, open=[top, bottom], open=[top, front, right], 5-face tray, and drafted fallback) matches exact closed-form volumes and round-trips 1:1', () => {
  const shellCases: readonly {
    readonly openClause: string;
    readonly expectedVol: number;
    readonly expectedDecompRe: RegExp;
    readonly expectedInnerShells: number;
  }[] = [
    {
      openClause: 'open=none',
      expectedVol: 40 * 30 * 20 - 36 * 26 * 16, // 9024
      expectedDecompRe: /shell b t=2 open=none/,
      expectedInnerShells: 1,
    },
    {
      openClause: 'open=[]',
      expectedVol: 40 * 30 * 20 - 36 * 26 * 16, // 9024
      expectedDecompRe: /shell b t=2 open=none/,
      expectedInnerShells: 1,
    },
    {
      openClause: 'open=top',
      expectedVol: 40 * 30 * 20 - 36 * 26 * 18, // 7152
      expectedDecompRe: /shell b t=2 open=top\b/,
      expectedInnerShells: 0,
    },
    {
      openClause: 'open=[top, bottom]',
      expectedVol: (40 * 30 - 36 * 26) * 20, // 5280
      expectedDecompRe: /shell b t=2 open=\[top, bottom\]/,
      expectedInnerShells: 0,
    },
    {
      openClause: 'open=[top, front, right]',
      expectedVol: 40 * 30 * 20 - 38 * 28 * 18, // 4848
      expectedDecompRe: /shell b t=2 open=\[top, front, right\]/,
      expectedInnerShells: 0,
    },
    {
      openClause: 'open=[top, front, back, left, right]',
      expectedVol: 40 * 30 * 2, // 2400 (only bottom floor plate remains!)
      expectedDecompRe: /shell b t=2 open=\[top, front, back, left, right\]/,
      expectedInnerShells: 0,
    },
  ];

  for (const tc of shellCases) {
    const src = `box b size=[40, 30, 20]\nshell b t=2 ${tc.openClause}`;
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${tc.openClause}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) return;
    const shellNode = res.doc.nodes.find((n) => n.kind === 'shell');
    assert.ok(shellNode && shellNode.kind === 'shell');
    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true);
    if (!ev.ok) return;
    const body = ev.bodies[0];
    assert.ok(
      Math.abs((body.volume ?? 0) - tc.expectedVol) < 1e-6,
      `${tc.openClause}: expected ${tc.expectedVol}, got ${body.volume}`,
    );
    assert.equal(body.innerShells ?? 0, tc.expectedInnerShells);
    assert.equal(body.mesh.edges.filter((e) => e.boundary).length, 0);

    const dec = decompileStudioDocToBarocad(res.doc);
    assert.match(dec, tc.expectedDecompRe, `${tc.openClause}: unexpected decompile:\n${dec}`);
    const rt = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${tc.openClause}: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-12);
  }

  // Drafted box with 35° wall angle (cos(35°)=0.819 < 0.85) deterministically exercises the `nd > 0.55` fallback in compiler & decompiler!
  const draftedShellSrc = `
box tray size=[50, 40, 16]
draft tray angle=32 axis=z
shell tray t=2 open=[top, front]
`;
  const rtDraftShell = verifyBarocadScript(draftedShellSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtDraftShell.ok, true, rtDraftShell.errors.join('; '));
  assert.ok((rtDraftShell.roundTripVolRelErr ?? 1) < 1e-9);

  // Strict refusals for multi-open shell
  for (const badShell of [
    'box b size=[20,20,20]\nshell b t=2 open=[top, top]',
    'box b size=[20,20,20]\nshell b t=2 open=[top, bottom, front, back, left, right]',
    'box b size=[20,20,20]\nshell b t=2 open=[top, bottom',
    'box b size=[20,20,20]\nshell b t=2 open=top]',
    'box b size=[20,20,20]\nshell b t=2 open=[none]',
    'box b size=[20,20,20]\nshell b t=2 open=[top, none]',
    'cylinder c r=10 h=20\nshell c t=2 open=[top, bottom, front]',
    'box b size=[20,20,20]\nshell b t=2 open=top bogus=1',
  ]) {
    assert.equal(compileBarocad(badShell).ok, false, `expected refusal for:\n${badShell}`);
  }
});

test('#5561, #5562, #5574 & #5579: self-boolean refusal, batched emboss/engrave binary union tree, shell open=[] guidance warning, and strict modifier kv validation', () => {
  // 1. #5561: Self-boolean refusal across union, subtract, intersect (with and without `as`)
  for (const op of ['union', 'subtract', 'intersect'] as const) {
    const r1 = compileBarocad(`box b1 size=[20, 20, 20]\n${op} b1 b1`);
    assert.equal(r1.ok, false, `expected self-${op} refusal`);
    if (!r1.ok) {
      assert.match(r1.errors[0], new RegExp(`Cannot ${op} body "b1" with itself`));
    }
    const r2 = compileBarocad(`box b1 size=[20, 20, 20]\n${op} b1 b1 as b2`);
    assert.equal(r2.ok, false, `expected self-${op} with alias refusal`);
  }

  // 2. #5562: Batched emboss & engrave perform exactly ONE boolean against target body (balanced union tree of strokes first)
  const emboss11 = compileBarocad('box plate size=[80, 24, 8]\nemboss plate text="BAROCAD V10" depth=1.2 size=5 face=top');
  assert.equal(emboss11.ok, true, emboss11.ok ? '' : emboss11.errors.join('; '));
  if (emboss11.ok) {
    // `plate` extrude is node 1; only the single final union node may reference node 1!
    const refsToTarget = emboss11.doc.nodes.filter(
      (n) =>
        (n.kind === 'union' && (n.left.node === 1 || n.right.node === 1)) ||
        (n.kind === 'difference' && (n.parent.node === 1 || n.tool.node === 1)),
    );
    assert.equal(
      refsToTarget.length,
      1,
      `expected exactly 1 final boolean referencing target plate (node 1), got ${refsToTarget.length}`,
    );
    const vEmboss = verifyBarocadScript(
      'box plate size=[80, 24, 8]\nemboss plate text="BAROCAD V10" depth=1.2 size=5 face=top',
      { checkRoundTrip: true, strictBrep: true },
    );
    assert.equal(vEmboss.ok, true, vEmboss.errors.join('; '));
  }

  const engraveMulti = compileBarocad('box plate size=[60, 20, 8]\nengrave plate text="SN-042" depth=1.0 size=5 face=top');
  assert.equal(engraveMulti.ok, true, engraveMulti.ok ? '' : engraveMulti.errors.join('; '));
  if (engraveMulti.ok) {
    const diffNodes = engraveMulti.doc.nodes.filter((n) => n.kind === 'difference');
    assert.equal(diffNodes.length, 1, `expected batched engrave to emit 1 difference node, got ${diffNodes.length}`);
  }

  // 3. #5574: shell open=[] emits explicit open=none guidance warning while keeping closed hollow volume
  const emptyOpenShell = compileBarocad('box b size=[40, 30, 20]\nshell b t=2 open=[]');
  assert.equal(emptyOpenShell.ok, true);
  if (emptyOpenShell.ok) {
    assert.ok(
      emptyOpenShell.warnings.some((w) => w.includes('open=none')),
      `expected open=none guidance warning for open=[], got: ${JSON.stringify(emptyOpenShell.warnings)}`,
    );
  }

  // 4. #5579: Unknown kv keys & invalid boolean literals on draft and all body modifiers are strictly refused
  const badModifiers = [
    'box b size=[20,20,20]\ndraft b angle=5 pull=z',
    'box b size=[20,20,20]\ndraft b angle=5 bogus=1',
    'box b size=[20,20,20]\nmirror m from b across xz keep=maybe',
    'box b size=[20,20,20]\nmirror m from b across xz bogus=1',
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=6 bogus=1',
    'box b size=[20,20,10]\nemboss b text="A" depth=1 font=arial',
    'box b size=[20,20,10]\nengrave b text="A" depth=1 bogus=1',
    'box b size=[20,20,10]\nhole b d=6 through=maybe at=[0,0,0]',
    'box b size=[20,20,10]\nhole b d=6 through=false at=[0,0,0]',
    'box b size=[20,20,10]\nhole b d=6 at=[0,0,0] side= diagonal',
    'box b size=[20,20,10]\nhole b d=6 at=[0,0,0] bogus=1',
    'box b size=[10,10,10]\npattern p from b linear count=3 step=[15,0,0] separate=yes',
    'box b size=[10,10,10]\npattern p from b linear count=3 step=[15,0,0] bogus=1',
    'box b size=[10,10,10]\npattern p from b circular count=3 axis=z bogus=1',
    'box b size=[10,10,10]\ntransform b at=[5,0,0] scale=2',
    'box b size=[20,20,20]\nfillet b r=2 bogus=1',
    'box b size=[20,20,20]\nchamfer b d=2 bogus=1',
  ];
  for (const src of badModifiers) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected modifier kv refusal for:\n${src}`);
  }
});

test('Wave 6A sculpting: guided loft (1/2/3/4 rails, sketch ref, xz frame), twisted/tapered sweep, and surface_sweep round-trip', () => {
  // 1. Prompt stays concise (<= 31k chars) and documents Wave 6A grammar
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, 'prompt.ts must remain <= 48000 chars');
  assert.match(BAROCAD_SYSTEM_PROMPT, /surface_sweep/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /guide=/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /twist=/);

  const checkRoundTripExact = (label: string, src: string, expectedVolTol = 1e-6) => {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) return null;
    assert.equal(c1.warnings.length, 0, `${label} warnings: ${c1.warnings.join(' | ')}`);
    assert.equal(c1.kernelErrors.length, 0, `${label} kernelErrors: ${c1.kernelErrors.join(' | ')}`);
    for (const { key, brep } of partBreps(c1.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const d1 = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}\n${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) return null;
    assert.equal(c2.kernelErrors.length, 0, `${label} recompile kernelErrors: ${c2.kernelErrors.join(' | ')}`);
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const relErr = Math.abs(vol1 - vol2) / Math.max(1e-6, vol1);
    assert.ok(relErr <= expectedVolTol, `${label} round-trip relErr=${relErr} (${vol1} vs ${vol2})\n${d1}`);
    return { c1, c2, d1, vol1, vol2, relErr };
  };

  // 2. Single quadratic-bezier guide loft on xy (and baseline comparison against unguided loft)
  const baseLoft = compileBarocad([
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 24]:',
    '  circle r=8',
    'loft l from [s0, s1]',
  ].join('\n'));
  assert.equal(baseLoft.ok, true);
  const quadGuided = checkRoundTripExact('loft_1guide_quad_xy', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 24]:',
    '  circle r=8',
    'loft l from [s0, s1] guide=[[10, 0, 0], [16, 4, 12], [8, 0, 24]]',
  ].join('\n'), 1e-6);
  assert.ok(quadGuided && quadGuided.d1.includes('guide=[[10, 0, 0], [16, 4, 12], [8, 0, 24]]'));
  const baseVol = baseLoft.ok ? baseLoft.evalResult!.bodies[0].volume ?? 0 : 0;
  // Same transverse shift leaves cross-sectional area at every height z unchanged (Cavalieri's principle), so compare centroid X shift!
  assert.ok(quadGuided!.c1.evalResult!.bodies[0].mesh.bounds.max[0] > (baseLoft.ok ? baseLoft.evalResult!.bodies[0].mesh.bounds.max[0] + 2 : 12));
  assert.ok(Math.abs(quadGuided!.vol1 - baseVol) / baseVol < 5e-3, `Cavalieri volume check: ${quadGuided!.vol1} vs ${baseVol}`);

  // 3. Single cubic-bezier guide loft via sketch path ref on off-origin xz plane
  const cubicRef = checkRoundTripExact('loft_1guide_cubic_xz_ref', [
    'sketch s0 on xz at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xz at=[0, -30, 0]:',
    '  circle r=8',
    'sketch g1 on xy:',
    '  path [[10, 0, 0], [16, -10, 0], [14, -20, 0], [8, -30, 0]]',
    'loft l from [s0, s1] guide=g1',
  ].join('\n'), 1e-6);
  assert.ok(cubicRef && cubicRef.d1.includes('guide='));

  // 4. Two-guide ruled loft (guides defaults smooth to false)
  const twoGuide = checkRoundTripExact('loft_2guide_ruled', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  rect w=10 h=6 cx=5 cy=3',
    'sketch s1 on xy at=[0, 0, 20]:',
    '  rect w=12 h=6 cx=6 cy=3',
    'loft l from [s0, s1] guides=[[[0, 0, 0], [-4, 0, 10], [0, 0, 20]], [[10, 0, 0], [16, 0, 10], [12, 0, 20]]]',
  ].join('\n'), 1e-6);
  assert.ok(twoGuide && twoGuide.d1.includes('guides=') && !twoGuide.d1.includes('smooth=true'));
  // Widened mid-span ([-4..16] = 20 mm vs linear [0..11] = 11 mm) strictly increases volume over unguided box frustum (660 mm^3)
  assert.ok(twoGuide!.vol1 > 660 * 1.15, `expected widened two-guide volume > 759, got ${twoGuide!.vol1}`);

  // 5. 3-rail quadratic & 4-rail cubic multi-rail single-wall C2 NURBS loft (3 faces total!)
  const a3 = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
  const mr3 = [14.5, 6.5, 13.0];
  const rails3Str = a3
    .map((ang, i) => `[[${10 * Math.cos(ang)}, ${10 * Math.sin(ang)}, 0], [${mr3[i] * Math.cos(ang)}, ${mr3[i] * Math.sin(ang)}, 12], [${8 * Math.cos(ang)}, ${8 * Math.sin(ang)}, 24]]`)
    .join(', ');
  const threeRail = checkRoundTripExact('loft_3rail_single_wall', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 24]:',
    '  circle r=8',
    `loft l from [s0, s1] guides=[${rails3Str}]`,
  ].join('\n'), 1e-5);
  assert.ok(threeRail);
  const breps3 = partBreps(threeRail!.c1.doc);
  assert.equal(breps3[0].brep.faces.length, 3, '3-rail loft must emit 1 continuous side wall (3 faces total)');

  // 6. Twisted & tapered solid sweep on straight 2-point cubic-elevated rail (quantitative frustum check)
  const baseSweep = compileBarocad([
    'sketch prof on xy:',
    '  rect w=6 h=6',
    'sketch rail on xz:',
    '  path [[0, 0], [0, 35]] smooth=true',
    'sweep sw profile=prof path=rail',
  ].join('\n'));
  assert.equal(baseSweep.ok, true);
  const baseSwVol = baseSweep.ok ? baseSweep.evalResult!.bodies[0].volume ?? 0 : 0;

  const twistedTapered = checkRoundTripExact('sweep_straight_twist_scale', [
    'sketch prof on xy:',
    '  rect w=6 h=6',
    'sketch rail on xz:',
    '  path [[0, 0], [0, 35]]',
    'sweep sw profile=prof path=rail twist=90deg scale=0.6',
  ].join('\n'), 1e-6);
  assert.ok(twistedTapered && twistedTapered.d1.includes('twist=90') && twistedTapered.d1.includes('scale=0.6'));
  // Midpoint scale law: s(t) = 1 + (0.6 - 1) * (1 - cos(2*pi*t))/2, integral of s(t)^2 = (1 + 0.6)^2/4 + (1 - 0.6)^2/8 = 0.66
  const expectedStraightLawRatio = ((1 + 0.6) ** 2) / 4 + ((1 - 0.6) ** 2) / 8;
  assert.ok(
    Math.abs(twistedTapered!.vol1 / baseSwVol - expectedStraightLawRatio) < 0.03,
    `straight twist+scale vol ratio ${twistedTapered!.vol1 / baseSwVol} vs ~${expectedStraightLawRatio}`,
  );

  // 7. Twisted & tapered solid sweep on curved 3D smooth cubic spline rail
  const curvedLaw = checkRoundTripExact('sweep_curved_3d_twist_scale', [
    'sketch prof on xy rot=[0, 90, 0]:',
    '  rect w=6 h=6',
    'sketch rail on xy:',
    '  path [[0, 0, 0], [30, 0, 12], [60, 26, 36], [90, 26, 58]] smooth=true',
    'sweep sw profile=prof path=rail twist=45 scale=0.75',
  ].join('\n'), 1e-5);
  assert.ok(curvedLaw && curvedLaw.d1.includes('twist=45') && curvedLaw.d1.includes('scale=0.75'));

  // 8. Open-sheet surface_sweep (sketch ref + inline path + orientation + twist + scale + exact round-trip + thicken)
  const surfPlain = compileBarocad([
    'sketch prof on xy:',
    '  path [[-8, 0], [8, 0]]',
    'sketch rail on xz:',
    '  path [[0, 0], [0, 40]]',
    'surface_sweep blade profile=prof path=rail',
  ].join('\n'));
  assert.equal(surfPlain.ok, true, surfPlain.ok ? '' : surfPlain.errors.join('; '));

  const surfTwistSrc = [
    'sketch prof on xy:',
    '  path [[-8, 0], [8, 0]]',
    'surface_sweep blade profile=prof path=[[0, 0, 0], [0, 0, 40]] twist=120deg scale=0.5 orientation=perpendicular',
  ].join('\n');
  const surf1 = compileBarocad(surfTwistSrc);
  assert.equal(surf1.ok, true, surf1.ok ? '' : surf1.errors.join('; '));
  if (!surf1.ok) return;
  assert.equal(surf1.warnings.length, 0, surf1.warnings.join(' | '));
  assert.equal(surf1.kernelErrors.length, 0, surf1.kernelErrors.join(' | '));
  const surfBreps1 = partBreps(surf1.doc);
  assert.equal(surfBreps1.length, 1);
  assert.equal(checkBrep(surfBreps1[0].brep, { strict: true }).valid, true);
  assert.equal(surfBreps1[0].brep.bodies[0].kind, 'sheet');
  const surfD1 = decompileStudioDocToBarocad(surf1.doc);
  assert.match(surfD1, /surface_sweep\s+blade\s+profile=sk_\d+\s+path=sk_\d+\s+twist=120\s+scale=0\.5/);
  const surf2 = compileBarocad(surfD1);
  assert.equal(surf2.ok, true, `surface_sweep recompile failed:\n${surfD1}\n${surf2.ok ? '' : surf2.errors.join('; ')}`);
  if (!surf2.ok) return;
  const b1 = surf1.evalResult!.bodies[0].mesh.bounds;
  const b2 = surf2.evalResult!.bodies[0].mesh.bounds;
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(b1.min[k] - b2.min[k]) < 1e-4 && Math.abs(b1.max[k] - b2.max[k]) < 1e-4, `surface_sweep bound mismatch axis ${k}`);
  }

  // Parallel orientation also compiles & round-trips cleanly
  const surfParSrc = [
    'sketch prof on xy:',
    '  path [[-6, 0], [6, 0]]',
    'sketch rail on xz:',
    '  path [[0, 0], [20, 20], [40, 40]]',
    'surface_sweep ribbon profile=prof path=rail orientation=parallel twist=30 scale=1.2',
  ].join('\n');
  const surfPar1 = compileBarocad(surfParSrc);
  assert.equal(surfPar1.ok, true, surfPar1.ok ? '' : surfPar1.errors.join('; '));
  if (!surfPar1.ok) return;
  const surfParD1 = decompileStudioDocToBarocad(surfPar1.doc);
  assert.match(surfParD1, /orientation=parallel twist=30 scale=1\.2/);
  assert.equal(compileBarocad(surfParD1).ok, true);

  // Thickened surface_sweep produces a strict watertight manifold solid
  const thickenedBlade = compileBarocad([
    'sketch prof on xy:',
    '  path [[-8, 0], [8, 0]]',
    'surface_sweep blade profile=prof path=[[0, 0, 0], [0, 0, 40]] twist=90 scale=0.6',
    'thicken blade t=1.5 dir=both',
  ].join('\n'));
  assert.equal(thickenedBlade.ok, true, thickenedBlade.ok ? '' : thickenedBlade.errors.join('; '));
  if (!thickenedBlade.ok) return;
  assert.ok((thickenedBlade.evalResult!.bodies[0].volume ?? 0) > 200);
  for (const { key, brep } of partBreps(thickenedBlade.doc)) {
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `thickened surface_sweep strict failed on ${key}`);
  }

  // 9. Critic regression: multi-span spline closed=false NURBS guides (multiplicity-3 non-uniform knots & weights)
  //    round-trip with exact dV = 0.00e+0 and dMaxX = 0.00e+0 on both 1-guide and 3-rail lofts!
  const assertExactNurbsGuideRoundTrip = (label: string, src: string) => {
    const rt = checkRoundTripExact(label, src, 0);
    assert.ok(rt, `${label} failed`);
    assert.match(rt!.d1, /nurbs\(pts=/, `${label} expected nurbs(...) serialization to preserve non-uniform knots:\n${rt!.d1}`);
    const b1 = rt!.c1.evalResult!.bodies[0].mesh.bounds;
    const b2 = rt!.c2.evalResult!.bodies[0].mesh.bounds;
    assert.equal(b2.max[0] - b1.max[0], 0, `${label} lateral maxX drift: ${b1.max[0]} -> ${b2.max[0]}`);
    assert.equal(rt!.vol2 - rt!.vol1, 0, `${label} volume drift: ${rt!.vol1} -> ${rt!.vol2}`);
  };
  assertExactNurbsGuideRoundTrip('loft_1guide_spline7_nurbs', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 30]:',
    '  circle r=8',
    'sketch g0 on xz:',
    '  spline [[10, 0], [16, 10], [13, 20], [8, 30]] closed=false',
    'loft l from [s0, s1] guide=g0',
  ].join('\n'));
  assertExactNurbsGuideRoundTrip('loft_3rail_spline7_nurbs', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 30]:',
    '  circle r=8',
    'sketch g0 on xz:',
    '  spline [[10, 0], [16, 10], [13, 20], [8, 30]] closed=false',
    'sketch g1 on xz rot=[0, 0, 120]:',
    '  spline [[10, 0], [7, 10], [11, 20], [8, 30]] closed=false',
    'sketch g2 on xz rot=[0, 0, 240]:',
    '  spline [[10, 0], [14, 10], [9, 20], [8, 30]] closed=false',
    'loft l from [s0, s1] guides=[g0, g1, g2]',
  ].join('\n'));

  // Weighted 3-rail NURBS guide round-trip preserves weights exactly too
  const w3Src = [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 24]:',
    '  circle r=8',
    `loft l from [s0, s1] guides=[nurbs(pts=[[10, 0, 0], [15, 0, 12], [8, 0, 24]], knots=[0, 0, 0, 1, 1, 1], degree=2, weights=[1, 1.4, 1]), ${a3.slice(1).map((ang, i) => `[[${10 * Math.cos(ang)}, ${10 * Math.sin(ang)}, 0], [${mr3[i + 1] * Math.cos(ang)}, ${mr3[i + 1] * Math.sin(ang)}, 12], [${8 * Math.cos(ang)}, ${8 * Math.sin(ang)}, 24]]`).join(', ')}]`,
  ].join('\n');
  const w3Rt = checkRoundTripExact('loft_3rail_weighted_nurbs', w3Src, 0);
  assert.ok(w3Rt && w3Rt.d1.includes('weights=[1, 1.4, 1]'), `expected weights preservation:\n${w3Rt?.d1}`);
});

test('3-station ruled loft (smooth=false or omitted) preserves faceted topology and zero volume drift on decompile round-trip', () => {
  const mkLoftSrc = (smoothOpt: string) => `
sketch s0 on xy at=[0, 0, 0]:
  polygon [[-13, -10.5], [12, -10.5], [14.5, -6.5], [14.5, 6.5], [12, 10.5], [-13, 10.5], [-16, 6.5], [-16, -6.5]]
sketch s1 on xy at=[0, 0, 30]:
  polygon [[-21, -13.5], [14.5, -13.5], [17.5, -8.5], [17.5, 8.5], [14.5, 13.5], [-21, 13.5], [-25, 8.5], [-25, -8.5]]
sketch s2 on xy at=[0, 0, 63]:
  polygon [[-14, -12], [13.5, -12], [16, -7.5], [16, 7.5], [13.5, 12], [-14, 12], [-18, 7.5], [-18, -7.5]]
loft shin from [s0, s1, s2]${smoothOpt}
`.trim();

  for (const [label, smoothOpt, expectSmoothFlag, expectFaces] of [
    ['explicit smooth=false', ' smooth=false', 'smooth=false', 18],
    ['omitted smooth (barocad default smooth=true)', '', 'smooth=true', null],
    ['explicit smooth=true', ' smooth=true', 'smooth=true', null],
  ] as const) {
    const res1 = compileBarocad(mkLoftSrc(smoothOpt));
    assert.equal(res1.ok, true, `${label} compile failed: ${res1.ok ? '' : res1.errors.join('; ')}`);
    if (!res1.ok) continue;

    const decompiled = decompileStudioDocToBarocad(res1.doc);
    assert.ok(
      decompiled.includes(expectSmoothFlag),
      `${label}: expected decompiled loft to contain "${expectSmoothFlag}", got:\n${decompiled}`,
    );

    const res2 = compileBarocad(decompiled);
    assert.equal(res2.ok, true, `${label} recompile failed: ${res2.ok ? '' : res2.errors.join('; ')}`);
    if (!res2.ok) continue;

    const b1 = partBreps(res1.doc);
    const b2 = partBreps(res2.doc);
    assert.equal(b1.length, 1);
    assert.equal(b2.length, 1);
    assert.equal(checkBrep(b1[0]!.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(b2[0]!.brep, { strict: true }).valid, true);
    if (expectFaces !== null) {
      assert.equal(b1[0]!.brep.faces.length, expectFaces, `${label} original face count`);
    }
    assert.equal(b2[0]!.brep.faces.length, b1[0]!.brep.faces.length, `${label} round-trip face count parity`);
    assert.equal(b2[0]!.brep.edges.length, b1[0]!.brep.edges.length, `${label} round-trip edge count parity`);
    assert.equal(b2[0]!.brep.vertices.length, b1[0]!.brep.vertices.length, `${label} round-trip vertex count parity`);

    const v1 = evaluateDoc(res1.doc).bodies.reduce((sum, b) => sum + Math.abs(b.volume), 0);
    const v2 = evaluateDoc(res2.doc).bodies.reduce((sum, b) => sum + Math.abs(b.volume), 0);
    const relErr = Math.abs(v2 - v1) / Math.max(Math.abs(v1), 1e-9);
    assert.equal(relErr, 0, `${label} expected exact 0 volume drift, got relErr=${relErr}`);
  }

  // Raw StudioDoc loft with smooth: undefined (kernel ruled default) must also decompile as smooth=false
  const ruledRaw = compileBarocad(mkLoftSrc(' smooth=false'));
  assert.equal(ruledRaw.ok, true);
  if (ruledRaw.ok) {
    const rawDoc = {
      ...ruledRaw.doc,
      nodes: ruledRaw.doc.nodes.map((n) => {
        if (n.kind !== 'loft') return n;
        const copy = { ...n };
        delete (copy as { smooth?: boolean }).smooth;
        return copy;
      }),
    };
    assert.ok(decompileStudioDocToBarocad(rawDoc).includes('smooth=false'));
  }
});

test('#5675: Wave 6A sweep twist/scale supports non-square rect, circle, slot, L/U, CW, and curved 3D paths with exact frustum volumes', () => {
  const frustum = (area0: number, lenMm: number, scale: number) => (lenMm * area0 * (1 + scale + scale * scale)) / 3;
  const cases: readonly [string, string, number | null][] = [
    ['rect_twist_scale', 'sketch prof on xy:\n  rect w=16 h=10\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90 scale=0.6', frustum(160, 60, 0.6)],
    ['rect_twist_only', 'sketch prof on xy:\n  rect w=16 h=10\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90', frustum(160, 60, 1)],
    ['circle_twist_scale', 'sketch prof on xy:\n  circle r=8\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90 scale=0.6', frustum(Math.PI * 64, 60, 0.6)],
    ['slot_twist_scale', 'sketch prof on xy:\n  slot w=20 h=10\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90 scale=0.6', frustum(100 + Math.PI * 25, 60, 0.6)],
    ['lshape_cw_twist_scale', 'sketch prof on xy:\n  polygon [[-8,8],[-2,8],[-2,-2],[8,-2],[8,-8],[-8,-8]]\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90 scale=0.6', frustum(156, 60, 0.6)],
    ['circle_curved_twist_scale', 'sketch prof on xy rot=[0,90,0]:\n  circle r=5\nsketch path1 on xy:\n  path [[0,0,0],[30,0,10],[60,25,30],[90,25,55]] smooth=true\nsweep sw1 profile=prof path=path1 twist=90 scale=0.7', null],
  ];
  for (const [label, src, expectedVol] of cases) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
    assert.equal(v.ok, true, `${label} failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `${label} rtErr=${v.roundTripVolRelErr}`);
    if (expectedVol !== null) {
      assert.ok(Math.abs(v.totalVolumeMm3 - expectedVol) / expectedVol < 1e-4, `${label} vol=${v.totalVolumeMm3} vs ${expectedVol}`);
    }
  }
});

test('#5688 & unplaced subassembly dotted-alias: chamfer edges=top, partial edge lists, and nested unplaced subassemblies round-trip cleanly', () => {
  // 1. #5688 S1: subassembly containing multi-body chamfered boxes + cylinder chamfer (previously lost edges=top on link b16)
  const srcS1 = [
    'part base_arm:',
    '  box chassis size=[100, 80, 40] at=[0, 0, 20]',
    '  chamfer chassis d=3 edges=top',
    '  box jbox size=[40, 30, 25] at=[60, 0, 12.5]',
    '  chamfer jbox d=4 edges=top',
    'part link:',
    '  cylinder c r=10 h=30',
    '  chamfer c d=1 edges=top',
    'subassembly robot_base:',
    '  place base_arm as b1 at=[0, 0, 0]',
    '  place link as l1 at=[0, 0, 40]',
    'place robot_base as r1 at=[100, 50, 0] rot=[0, 0, 30]',
  ].join('\n');
  const vS1 = verifyBarocadScript(srcS1, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vS1.ok, true, `S1 failed: ${vS1.errors.join('; ')}`);
  assert.ok((vS1.roundTripVolRelErr ?? Infinity) <= 1e-6, `S1 rtErr=${vS1.roundTripVolRelErr}`);
  const cS1 = compileBarocad(srcS1);
  assert.equal(cS1.ok, true);
  if (cS1.ok) {
    const dS1 = decompileStudioDocToBarocad(cS1.doc);
    assert.match(dS1, /chamfer chassis d=3 edges=top/);
    assert.match(dS1, /chamfer jbox d=4 edges=top/);
    assert.match(dS1, /chamfer c d=1 edges=top/);
  }

  // 2. #5688 S2: preceding sibling box whose translate wrapper is stripped shifts n4->n3 and n8->n7 inside subDoc
  const srcS2 = [
    'part base_arm:',
    '  box a size=[20, 20, 10] at=[0, 0, 5]',
    '  box chassis size=[100, 80, 40] at=[0, 0, 20]',
    '  chamfer chassis d=3 edges=top',
    '  box jbox size=[40, 30, 25] at=[60, 0, 12.5]',
    '  chamfer jbox d=4 edges=top',
    'subassembly robot_base:',
    '  place base_arm as b1 at=[0, 0, 0]',
    'place robot_base as r1 at=[100, 50, 0]',
  ].join('\n');
  const vS2 = verifyBarocadScript(srcS2, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vS2.ok, true, `S2 failed: ${vS2.errors.join('; ')}`);
  assert.ok((vS2.roundTripVolRelErr ?? Infinity) <= 1e-6, `S2 rtErr=${vS2.roundTripVolRelErr}`);
  const cS2 = compileBarocad(srcS2);
  assert.equal(cS2.ok, true);
  if (cS2.ok) {
    const dS2 = decompileStudioDocToBarocad(cS2.doc);
    assert.match(dS2, /chamfer chassis d=3 edges=top/);
    assert.match(dS2, /chamfer jbox d=4 edges=top/);
  }

  // 3. Partial subset (2 of 4 top edges) never expands to edges=all; emits explicit edge list and round-trips exactly
  const baseBox = compileBarocad('box b size=[40, 30, 20] at=[0, 0, 10]\nchamfer b d=2 edges=top');
  assert.equal(baseBox.ok, true);
  if (baseBox.ok) {
    const partialDoc = JSON.parse(JSON.stringify(baseBox.doc));
    const ch = partialDoc.nodes.find((n: { kind: string }) => n.kind === 'chamfer');
    ch.edges = ch.edges.slice(0, 2);
    const ev1 = evaluateDoc(partialDoc, 1);
    assert.equal(ev1.ok, true);
    if (ev1.ok) {
      const vol1 = ev1.bodies[0].volume!;
      const dPartial = decompileStudioDocToBarocad(partialDoc);
      assert.match(dPartial, /chamfer b d=2 edges=\["[^"]+", "[^"]+"\]/, dPartial);
      const rPartial = compileBarocad(dPartial);
      assert.equal(rPartial.ok, true, `partial recompile failed:\n${dPartial}\n${rPartial.ok ? '' : rPartial.errors.join('; ')}`);
      if (rPartial.ok) {
        const vol2 = rPartial.evalResult!.bodies[0].volume!;
        assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) <= 1e-12, `partial vol mismatch: ${vol1} vs ${vol2}`);
        assert.equal(partBreps(rPartial.doc)[0].brep.faces.length, 8);
      }
    }
  }

  // Negative: empty edges=[] list is rejected explicitly
  const badEmpty = compileBarocad('box b size=[20, 20, 20]\nchamfer b d=2 edges=[]');
  assert.equal(badEmpty.ok, false);
  if (!badEmpty.ok) assert.match(badEmpty.errors.join('\n'), /must contain at least one edge key/);

  // 4. V8 DOHC unplaced subassembly with nested subassembly & at/rot + check clearance
  const srcUnplaced = [
    'part pin:',
    '  cylinder p r=3 h=10',
    'subassembly head:',
    '  place pin as p1 at=[0, 0, 0]',
    '  place pin as p2 at=[10, 0, 0]',
    'subassembly bank_l at=[0, 20, 0] rot=[30, 0, 0]:',
    '  place head as h1 at=[0, 0, 0]',
    '  place head as h2 at=[30, 0, 0]',
    'check clearance(bank_l.h1, bank_l.h2) >= 0',
  ].join('\n');
  const cUnplaced = compileBarocad(srcUnplaced);
  assert.equal(cUnplaced.ok, true, cUnplaced.ok ? '' : cUnplaced.errors.join('; '));
  if (cUnplaced.ok) {
    const dUnplaced = decompileStudioDocToBarocad(cUnplaced.doc);
    assert.doesNotMatch(dUnplaced, /place\s+\w+\s+as\s+[^ \n]*\./, `dotted alias leaked:\n${dUnplaced}`);
    assert.match(dUnplaced, /place head as bank_l_h1\b/, dUnplaced);
    assert.match(dUnplaced, /place head as bank_l_h2\b/, dUnplaced);
    const rUnplaced = compileBarocad(dUnplaced);
    assert.equal(rUnplaced.ok, true, `unplaced subasm recompile failed:\n${dUnplaced}\n${rUnplaced.ok ? '' : rUnplaced.errors.join('; ')}`);
    if (rUnplaced.ok) {
      assert.equal(rUnplaced.instances.length, cUnplaced.instances.length);
      assert.equal(rUnplaced.evalResult!.bodies.length, cUnplaced.evalResult!.bodies.length);
      const v1 = cUnplaced.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      const v2 = rUnplaced.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(v1 - v2) / Math.max(1e-6, v1) <= 1e-12, `unplaced subasm vol mismatch: ${v1} vs ${v2}`);
      assert.ok(rUnplaced.checks.every((c) => c.passed));
    }
  }
});

test('Wave 6C-2 direct shaping & G2 fillet DSL: split, offset_face, delete_face, and fillet continuity/corner G2 compile strictBrep and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string, number])[] = [
    [
      'split_positive_negative_and_both',
      `
box b1 size=[40, 20, 20] at=[0, 0, 10]
split b1 plane=xy at=8 keep=positive
box b2 size=[40, 20, 20] at=[60, 0, 10]
split b2 axis=x at=60 keep=negative as b2_left
box b3 size=[40, 20, 20] at=[0, 50, 10]
split b3 plane=yz at=5 keep=both as b3_cut
`,
      4,
    ],
    [
      'split_oblique_normal',
      `
box ob size=[30, 30, 30] at=[0, 0, 15]
split ob normal=[1, 0, 1] at=15 keep=positive
`,
      1,
    ],
    [
      'offset_face_semantic_and_alias',
      `
box blk size=[40, 30, 20]
offset_face blk face=top d=5 as blk_tall
box blk2 size=[40, 30, 20]
offset_face blk2 face=right d=-4
transform blk2 at=[60, 0, 0]
`,
      2,
    ],
    [
      'delete_face_heal_through_hole_and_chamfer',
      `
box plate size=[40, 40, 12]
hole plate d=8 through=true at=[0, 0, 0]
delete_face plate face="n2.side0" generalized=true as plate_healed
box ch size=[30, 30, 20]
chamfer ch d=3 edges=["n5.side0|n5.top"]
delete_face ch face="n6.face"
transform ch at=[60, 0, 0]
`,
      2,
    ],
    [
      'fillet_g2_continuity_and_corner_g2',
      `
box g2a size=[40, 40, 25]
fillet g2a r=3 edges=["n1.side0|n1.top"] continuity=g2
box g2b size=[40, 40, 25]
fillet g2b r=4 edges=["n4.side0|n4.top", "n4.side1|n4.top", "n4.side0|n4.side1"] corner=g2 setback=8
transform g2b at=[60, 0, 0]
`,
      2,
    ],
    [
      'subassembly_offset_face_instance_round_trip',
      `
part pad:
  box p size=[24, 24, 10]
  offset_face p face=top d=4
place pad as p1 at=[0, 0, 0]
place pad as p2 at=[50, 0, 0]
`,
      2,
    ],
    [
      'placed_rotated_part_split_keep_both',
      `
part sp:
  box blk size=[20, 20, 20] at=[0, 0, 10]
  split blk plane=yz at=0 keep=both as h
place sp as a at=[0, 0, 0]
place sp as b at=[50, 0, 0] rot=[0, 0, 90]
`,
      4,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const verified = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(verified.ok, true, `${label} verify failed: ${verified.errors.join('; ')}`);
    assert.equal(verified.bodyCount, expectedBodies, `${label} body count`);
    if (label === 'split_positive_negative_and_both') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const total = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
        const expected = 40 * 20 * 12 + 20 * 20 * 20 + 40 * 20 * 20;
        assert.ok(Math.abs(total - expected) / expected < 1e-6, `split vol=${total} vs ${expected}`);
      }
    }
    if (label === 'offset_face_semantic_and_alias') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const v1 = c1.evalResult!.bodies[0].volume!;
        const v2 = c1.evalResult!.bodies[1].volume!;
        assert.ok(Math.abs(v1 - 40 * 30 * 25) < 1e-3, `blk_tall vol=${v1}`);
        assert.ok(Math.abs(v2 - 40 * 26 * 20) < 1e-3, `blk2 vol=${v2}`);
      }
    }
    if (label === 'delete_face_heal_through_hole_and_chamfer') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const v1 = c1.evalResult!.bodies[0].volume!;
        const v2 = c1.evalResult!.bodies[1].volume!;
        assert.ok(Math.abs(v1 - 40 * 40 * 12) < 1e-2, `healed plate vol=${v1}`);
        assert.ok(Math.abs(v2 - 30 * 30 * 20) < 1e-2, `healed chamfer vol=${v2}`);
      }
    }
    if (label === 'placed_rotated_part_split_keep_both') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        assert.equal(c1.evalResult!.bodies.length, 4);
        const total = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
        assert.ok(Math.abs(total - 16000) / 16000 < 1e-6, `placed split keep=both vol=${total} vs 16000`);
        const flatDoc = { ...c1.doc };
        const flatDecomp = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(flatDoc)));
        const cFlat = compileBarocad(flatDecomp);
        assert.equal(cFlat.ok, true, `flattened split keep=both recompile failed: ${cFlat.ok ? '' : cFlat.errors.join('; ')}\n---\n${flatDecomp}`);
        if (cFlat.ok) {
          assert.equal(cFlat.evalResult!.bodies.length, 4);
          const vFlat = cFlat.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
          assert.ok(Math.abs(vFlat - 16000) / 16000 < 1e-6, `flat split keep=both vol=${vFlat} vs 16000`);
        }
      }
    }
  }
});

test('split keep=positive dotted name sanitization, mirror of split half body parity, and split keep=both material-only transform round-trip', () => {
  // Bug 1: split keep=positive inside an unplaced part produces dotted body name (e.g. sidepod_l.pod_shell_w);
  // decompiler must sanitize dots to valid BaroCAD identifier instead of emitting invalid `as sidepod_l.pod_shell_w`.
  const dottedKeepPos = [
    'material shell_white base="#f8fafc" metalness=0.1 roughness=0.25',
    'part sidepod_l:',
    '  box pod_shell_w size=[40, 24, 16] at=[0, 20, 8] material=shell_white',
    '  split pod_shell_w plane=xy at=8 keep=positive',
  ].join('\n');
  const c1 = compileBarocad(dottedKeepPos);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (c1.ok) {
    const dsl1 = decompileStudioDocToBarocad(c1.doc);
    assert.doesNotMatch(dsl1, /keep=positive\s+as\s+[A-Za-z0-9_]*\.[A-Za-z0-9_]/, `dotted alias leaked:\n${dsl1}`);
    const rc1 = compileBarocad(dsl1);
    assert.equal(rc1.ok, true, rc1.ok ? '' : `${rc1.errors.join('; ')}\n---\n${dsl1}`);
    const rt1 = verifyBarocadScript(dottedKeepPos, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt1.ok, true, `dottedKeepPos verify failed: ${rt1.errors.join('; ')}`);
    assert.ok((rt1.roundTripVolRelErr ?? 1) <= 1e-6);
    if (rc1.ok) {
      assert.equal(Object.keys(rc1.doc.render?.appearances ?? {}).length, Object.keys(c1.doc.render?.appearances ?? {}).length);
    }
  }

  // Bug 2: mirror of a split keep=both half must mirror strictly that side (not side:'solid').
  const mirrorSplitHalf = [
    'material white base="#f8fafc" metalness=0.1 roughness=0.24',
    'material carbon base="#1f2329" metalness=0.18 roughness=0.35',
    'box pod_l_raw size=[60, 24, 20] at=[0, 30, 10]',
    'split pod_l_raw plane=xy at=10 keep=both as pod_l',
    'transform pod_l_pos material=white',
    'transform pod_l_neg material=carbon',
    'mirror pod_r_pos from pod_l_pos across xz material=white',
    'mirror pod_r_neg from pod_l_neg across xz material=carbon',
  ].join('\n');
  const c2 = compileBarocad(mirrorSplitHalf);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (c2.ok) {
    assert.equal(c2.evalResult!.bodies.length, 2);
    assert.equal(Object.keys(c2.doc.bodies ?? {}).length, 2);
    assert.equal(Object.keys(c2.doc.render?.appearances ?? {}).length, 2);
    for (const b of c2.evalResult!.bodies) {
      assert.ok(c2.doc.bodies?.[b.key]?.name, `missing doc.bodies metadata for ${b.key}`);
      assert.ok(Math.abs((b.volume ?? 0) - 28800) <= 1e-3, `expected mirrored half pair volume 28800, got ${b.volume}`);
    }
    const rt2 = verifyBarocadScript(mirrorSplitHalf, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt2.ok, true, `mirrorSplitHalf verify failed: ${rt2.errors.join('; ')}`);
    assert.ok((rt2.roundTripVolRelErr ?? 1) <= 1e-6);
  }
  const mirrorSplitSingle = [
    'material white base="#f8fafc" metalness=0.1 roughness=0.24',
    'box pod_l_raw size=[60, 24, 20] at=[0, 30, 10]',
    'split pod_l_raw plane=xy at=10 keep=both as pod_l',
    'transform pod_l_pos material=white',
    'mirror pod_r_pos from pod_l_pos across xz keep=false material=white',
  ].join('\n');
  const c2b = compileBarocad(mirrorSplitSingle);
  assert.equal(c2b.ok, true, c2b.ok ? '' : c2b.errors.join('; '));
  if (c2b.ok) {
    assert.equal(c2b.evalResult!.bodies.length, 2);
    assert.equal(Object.keys(c2b.doc.bodies ?? {}).length, 2);
    for (const b of c2b.evalResult!.bodies) {
      assert.ok(c2b.doc.bodies?.[b.key]?.name, `missing doc.bodies metadata for ${b.key}`);
      assert.ok(Math.abs((b.volume ?? 0) - 14400) <= 1e-3, `expected single half volume 14400, got ${b.volume}`);
    }
    const rt2b = verifyBarocadScript(mirrorSplitSingle, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt2b.ok, true, `mirrorSplitSingle verify failed: ${rt2b.errors.join('; ')}`);
    assert.ok((rt2b.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // Bug 3: split keep=both followed by material-only transform (no translate/rotate) must preserve appearances on round-trip.
  const splitMatOnly = [
    'material aero_white base="#f8fafc" metalness=0.1 roughness=0.25 clearcoat=0.4',
    'material carbon_weave_mat base="#1f2329" metalness=0.18 roughness=0.35 clearcoat=0.3',
    'box nose_monocoque size=[80, 30, 24] at=[0, 0, 12]',
    'split nose_monocoque normal=[0.3413, 0, 0.94] at=12 keep=both as nose_split',
    'transform nose_split_pos material=aero_white',
    'transform nose_split_neg material=carbon_weave_mat',
  ].join('\n');
  const c3 = compileBarocad(splitMatOnly);
  assert.equal(c3.ok, true, c3.ok ? '' : c3.errors.join('; '));
  if (c3.ok) {
    assert.equal(Object.keys(c3.doc.render?.appearances ?? {}).length, 2);
    const dsl3 = decompileStudioDocToBarocad(c3.doc);
    assert.match(dsl3, /transform nose_split_neg material=/);
    assert.match(dsl3, /transform nose_split_pos material=/);
    const rc3 = compileBarocad(dsl3);
    assert.equal(rc3.ok, true, rc3.ok ? '' : `${rc3.errors.join('; ')}\n---\n${dsl3}`);
    if (rc3.ok) {
      assert.equal(Object.keys(rc3.doc.render?.appearances ?? {}).length, 2);
    }
    const rt3 = verifyBarocadScript(splitMatOnly, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt3.ok, true, `splitMatOnly verify failed: ${rt3.errors.join('; ')}`);
    assert.ok((rt3.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // Bonus: split_face face=all curve=<path> dir=[dx,dy,dz] projects a 3D S-curve across a multi-face lofted nose cone
  // and keeps both white/carbon face paints alive across round-trip recompile with 0 unused project-curve nodes.
  const loftSCurve = [
    'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
    'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
    'sketch s0 on yz at=[0, 0, 0]:',
    '  ellipse rx=24 ry=18',
    'sketch s1 on yz at=[55, 0, 0]:',
    '  ellipse rx=16 ry=11',
    'sketch s2 on yz at=[110, 0, 0]:',
    '  ellipse rx=6 ry=4',
    'loft nose from [s0, s1, s2] smooth=true',
    'sketch scurve on xz at=[0, 40, 0]:',
    '  path [[-10, 12], [35, 6], [75, -2], [120, -6]] smooth=true',
    'split_face nose face=all curve=scurve dir=[0, -1, 0]',
    'paint_face nose face=all side=+z material=white',
    'paint_face nose face=all side=-z material=carbon',
  ].join('\n');
  const c4 = compileBarocad(loftSCurve);
  assert.equal(c4.ok, true, c4.ok ? '' : c4.errors.join('; '));
  if (c4.ok) {
    const b4 = c4.evalResult!.bodies[0];
    assert.equal(b4.mesh.faces.length, 10);
    const countColors = (docArg: typeof c4.doc, keyArg: string): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const hex of Object.values(docArg.bodies?.[keyArg]?.faces ?? {})) {
        out[hex] = (out[hex] ?? 0) + 1;
      }
      return out;
    };
    const cols1 = countColors(c4.doc, b4.key);
    assert.deepEqual(cols1, { '#1f2937': 4, '#f8fafc': 4 });
    // Ensure skipped non-intersected faces did not leak orphan project-curve nodes.
    const usedProjNodes = new Set(
      (c4.doc.nodes ?? [])
        .filter((n): n is Extract<NonNullable<typeof n>, { kind: 'split-face' }> => n?.kind === 'split-face' && n.curveNode !== undefined)
        .map((n) => n.curveNode),
    );
    const allProjNodes = (c4.doc.nodes ?? []).map((n, idx) => (n?.kind === 'project-curve' ? idx : -1)).filter((idx) => idx >= 0);
    assert.equal(allProjNodes.length, usedProjNodes.size, 'orphan project-curve node leaked during face=all curve projection');
    const rt4 = verifyBarocadScript(loftSCurve, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt4.ok, true, `loftSCurve verify failed: ${rt4.errors.join('; ')}`);
    assert.ok((rt4.roundTripVolRelErr ?? 1) <= 1e-6);
    const dsl4 = decompileStudioDocToBarocad(c4.doc);
    assert.doesNotMatch(dsl4, /project_curve|project-curve/);
    const rc4 = compileBarocad(dsl4);
    assert.equal(rc4.ok, true, rc4.ok ? '' : `${rc4.errors.join('; ')}\n---\n${dsl4}`);
    if (rc4.ok) {
      assert.deepEqual(countColors(rc4.doc, rc4.evalResult!.bodies[0].key), { '#1f2937': 4, '#f8fafc': 4 });
    }
  }
});

test('hollow chamfered/filleted cylinders in subassembly preserve rims and chained separate patterns track exact partCount', () => {
  // 1. Subassembly with hollow chamfered cylinders + sibling circular pattern (#5745)
  const subChamferSrc = [
    'material mat_white base="#e8edf2" metalness=0.14 roughness=0.28',
    'material mat_red base="#b52a2a" metalness=0.55 roughness=0.34',
    'part dew_shield:',
    '  cylinder ds_ext r=36.5 h=70 at=[0, 0, 126] material=mat_white',
    '  cylinder ds_bore r=33 h=74 at=[0, 0, 128]',
    '  subtract ds_ext ds_bore',
    '  chamfer ds_ext d=1.0 edges=top',
    '  cylinder ds_trim r=37.5 h=6 at=[0, 0, 160] material=mat_red',
    '  cylinder ds_t_b r=33.5 h=10 at=[0, 0, 160]',
    '  subtract ds_trim ds_t_b',
    '  chamfer ds_trim d=0.6 edges=top',
    'part ota_main_tube:',
    '  cylinder ota_ext r=33 h=190 at=[0, 0, 0] material=mat_white',
    '  cylinder ota_bore r=29 h=196 at=[0, 0, 0]',
    '  subtract ota_ext ota_bore',
    '  chamfer ota_ext d=1.0 edges=all',
    'part knurl_rib:',
    '  box kr size=[1.6, 1.6, 8] at=[37.6, 0, 160] material=mat_red',
    'subassembly ota_min:',
    '  place ota_main_tube at=[0, 0, 0]',
    '  place dew_shield at=[0, 0, 0]',
    '  place knurl_rib at=[0, 0, 0] pattern=circular(count=24, axis=z, span=360, center=[0, 0, 160])',
    'place ota_min at=[0, 0, 0]',
  ].join('\n');
  const vSub = verifyBarocadScript(subChamferSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSub.ok, true, `subassembly chamfer failed: ${vSub.errors.join('; ')}`);
  assert.equal(vSub.bodyCount, 27);
  assert.ok((vSub.roundTripVolRelErr ?? 1) < 1e-6);

  // 2. Single concentric rim selected explicitly after shifted prior part resolves unambiguously
  const singleRimSrc = [
    'part ota_main_tube:',
    '  cylinder ota_ext r=33 h=190 at=[0, 0, 0]',
    '  cylinder ota_bore r=29 h=196 at=[0, 0, 0]',
    '  subtract ota_ext ota_bore',
    '  chamfer ota_ext d=1.0 edges=all',
    'part dew_shield:',
    '  cylinder ds_ext r=36.5 h=70 at=[0, 0, 126]',
    '  cylinder ds_bore r=33 h=74 at=[0, 0, 128]',
    '  subtract ds_ext ds_bore',
    '  chamfer ds_ext d=1.0 edges=["n1.side0#2|n1.top"]',
    'place ota_main_tube at=[0, 0, 0]',
    'place dew_shield at=[0, 0, 0]',
  ].join('\n');
  const cSingleRim = compileBarocad(singleRimSrc, 'single-rim.barocad');
  assert.equal(cSingleRim.ok, true);
  assert.deepEqual(cSingleRim.warnings, []);
  const vSingleRim = verifyBarocadScript(singleRimSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSingleRim.ok, true, `single rim failed: ${vSingleRim.errors.join('; ')}`);

  // 3. Fillet on hollow cylinder inside subassembly with sibling linear pattern
  const subFilletSrc = [
    'part collar:',
    '  cylinder c_ext r=20 h=30 at=[0, 0, 40]',
    '  cylinder c_bore r=14 h=36 at=[0, 0, 40]',
    '  subtract c_ext c_bore',
    '  fillet c_ext r=1.0 edges=top',
    'part post:',
    '  cylinder p_ext r=14 h=40 at=[0, 0, 0]',
    '  cylinder p_bore r=10 h=46 at=[0, 0, 0]',
    '  subtract p_ext p_bore',
    '  chamfer p_ext d=0.8 edges=all',
    'part lug:',
    '  box l size=[4, 4, 6] at=[24, 0, 40]',
    'subassembly asm:',
    '  place post at=[0, 0, 0]',
    '  place collar at=[0, 0, 0]',
    '  place lug at=[0, 0, 0] pattern=linear(count=3, step=[0, 8, 0])',
    'place asm at=[0, 0, 0]',
  ].join('\n');
  const vFillet = verifyBarocadScript(subFilletSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vFillet.ok, true, `subassembly fillet failed: ${vFillet.errors.join('; ')}`);
  assert.equal(vFillet.bodyCount, 5);

  // 4. Chained linear x linear (4x3 = 12), 3D (2x3x2 = 12), linear x circular (4x3 = 12), separate->merged, separate+mirror (#5740)
  const chained4x3 = [
    'part vent_panel:',
    '  box slat size=[10, 4, 2] at=[0, 0, 1]',
    '  pattern row from slat linear count=4 step=[0, 8, 0] separate=true',
    '  pattern grid from row linear count=3 step=[0, 0, 6] separate=true',
    'place vent_panel as vp at=[0, 0, 0]',
  ].join('\n');
  const v4x3 = verifyBarocadScript(chained4x3, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v4x3.ok, true, `4x3 chained pattern failed: ${v4x3.errors.join('; ')}`);
  assert.equal(v4x3.bodyCount, 12);
  const c4x3 = compileBarocad(chained4x3, 'chained4x3.barocad');
  assert.equal(c4x3.ok, true);
  assert.equal(Object.keys(c4x3.doc.bodies ?? {}).length, 12);

  // Placed with non-zero offset + rotation: must not double-transform chained separate patterns
  const chainedPlaced = [
    'part vent_panel:',
    '  box slat size=[10, 4, 2] at=[0, 0, 1]',
    '  pattern row from slat linear count=3 step=[0, 8, 0] separate=true',
    '  pattern grid from row linear count=2 step=[0, 0, 6] separate=true',
    'place vent_panel as vp at=[50, 0, 0] rot=[0, 0, 90]',
  ].join('\n');
  const cPlaced = compileBarocad(chainedPlaced, 'chainedPlaced.barocad');
  assert.equal(cPlaced.ok, true);
  assert.equal(Object.keys(cPlaced.doc.bodies ?? {}).length, 6);
  const vPlaced = verifyBarocadScript(chainedPlaced, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vPlaced.ok, true, `placed chained pattern failed: ${vPlaced.errors.join('; ')}`);
  assert.equal(vPlaced.bodyCount, 6);
  const placedXs = cPlaced.evalResult!.bodies.map((b) => b.centroid![0]);
  assert.ok(placedXs.every((x) => x > 30 && x < 70), `unexpected double-transformed centroids: ${placedXs}`);

  // 3D chained 2x3x2 = 12
  const chained3d = [
    'part rack:',
    '  box cell size=[4, 4, 4] at=[0, 0, 2]',
    '  pattern px from cell linear count=2 step=[10, 0, 0] separate=true',
    '  pattern pxy from px linear count=3 step=[0, 10, 0] separate=true',
    '  pattern pxyz from pxy linear count=2 step=[0, 0, 10] separate=true',
    'place rack as r at=[0, 0, 0]',
  ].join('\n');
  const c3d = compileBarocad(chained3d, 'chained3d.barocad');
  assert.equal(c3d.ok, true);
  assert.equal(Object.keys(c3d.doc.bodies ?? {}).length, 12);
  const v3d = verifyBarocadScript(chained3d, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v3d.ok, true, `3D chained pattern failed: ${v3d.errors.join('; ')}`);

  // Chained linear(separate=true) x circular(separate=true) = 2x3 = 6
  const chainedLinCirc = [
    'part ring_pins:',
    '  cylinder pin r=2 h=6 at=[20, 0, 3]',
    '  pattern stack from pin linear count=2 step=[0, 0, 10] separate=true',
    '  pattern ring from stack circular count=3 axis=z angle=360 center=[0, 0, 0] separate=true',
    'place ring_pins as rp at=[0, 0, 0]',
  ].join('\n');
  const cLinCirc = compileBarocad(chainedLinCirc, 'lincirc.barocad');
  assert.equal(cLinCirc.ok, true);
  assert.equal(Object.keys(cLinCirc.doc.bodies ?? {}).length, 6);
  const vLinCirc = verifyBarocadScript(chainedLinCirc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vLinCirc.ok, true, `linear x circular pattern failed: ${vLinCirc.errors.join('; ')}`);

  // separate=true followed by separate=false (merged back into 1 body)
  const sepThenMerged = [
    'part merged_grid:',
    '  box cell size=[10, 6, 4] at=[0, 0, 2]',
    '  pattern row from cell linear count=3 step=[8, 0, 0] separate=true',
    '  pattern slab from row linear count=2 step=[0, 4, 0] separate=false',
    'place merged_grid as mg at=[0, 0, 0]',
  ].join('\n');
  const cMerged = compileBarocad(sepThenMerged, 'merged.barocad');
  assert.equal(cMerged.ok, true);
  assert.equal(Object.keys(cMerged.doc.bodies ?? {}).length, 1);
  const vMerged = verifyBarocadScript(sepThenMerged, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMerged.ok, true, `separate->merged failed: ${vMerged.errors.join('; ')}`);

  // Chained separate=true (2x3 = 6) + mirror(keep=true) => 12 bodies
  const chainedMirror = [
    'part twin_vents:',
    '  box slat size=[6, 4, 2] at=[15, 0, 1]',
    '  pattern row from slat linear count=2 step=[0, 8, 0] separate=true',
    '  pattern grid from row linear count=3 step=[0, 0, 6] separate=true',
    '  mirror grid_r from grid across yz keep=true',
    'place twin_vents as tv at=[0, 0, 0]',
  ].join('\n');
  const cMirror = compileBarocad(chainedMirror, 'chained-mirror.barocad');
  assert.equal(cMirror.ok, true);
  assert.equal(Object.keys(cMirror.doc.bodies ?? {}).length, 12);
  const vMirror = verifyBarocadScript(chainedMirror, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMirror.ok, true, `chained pattern + mirror failed: ${vMirror.errors.join('; ')}`);
  assert.equal(vMirror.bodyCount, 12);

  // 5. Critic R1 placed+rotated ground-truth centroid parity (separate=true vs separate=false, < 1e-6 mm)
  const avgCentroid = (src: string): [number, number, number] => {
    const c = compileBarocad(src, 'centroid.barocad');
    assert.equal(c.ok, true, `compile failed: ${src}\n${(c as { errors?: string[] }).errors?.join('\n')}`);
    const bs = c.evalResult!.bodies;
    let x = 0, y = 0, z = 0;
    for (const b of bs) { x += b.centroid![0]; y += b.centroid![1]; z += b.centroid![2]; }
    return [x / bs.length, y / bs.length, z / bs.length];
  };
  const assertCentroidParity = (label: string, sepSrc: string, mergedSrc: string, expected: [number, number, number], expectedCount: number) => {
    const cSep = compileBarocad(sepSrc, `${label}-sep.barocad`);
    assert.equal(cSep.ok, true, `${label} sep compile failed`);
    assert.equal(cSep.evalResult!.bodies.length, expectedCount, `${label} body count`);
    assert.equal(Object.keys(cSep.doc.bodies ?? {}).length, expectedCount, `${label} doc.bodies count`);
    const gotSep = avgCentroid(sepSrc);
    const gotMerged = avgCentroid(mergedSrc);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(gotSep[k] - gotMerged[k]) < 1e-6, `${label} sep vs merged axis ${k}: ${gotSep} vs ${gotMerged}`);
      assert.ok(Math.abs(gotSep[k] - expected[k]) < 1e-2, `${label} sep vs expected axis ${k}: ${gotSep} vs ${expected}`);
    }
    const vSep = verifyBarocadScript(sepSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vSep.ok, true, `${label} round-trip failed: ${vSep.errors.join('; ')}`);
  };

  // 2A: chained separate linear with local at+rot inside placed+rotated part
  const mk2A = (sep: boolean) => [
    'part p:',
    '  box slat size=[4, 4, 2] at=[0, 0, 1]',
    `  pattern row from slat linear count=3 step=[0, 8, 0] separate=${sep}`,
    `  pattern grid from row linear count=2 step=[0, 0, 6] separate=${sep} at=[5, 0, 0] rot=[0, 0, 45]`,
    'place p as inst at=[50, 20, 10] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2A', mk2A(true), mk2A(false), [44.343, 19.343, 14], 6);

  // 2A2: chained separate linear with local at (no rot) inside placed+rotated part
  const mk2A2 = (sep: boolean) => [
    'part p:',
    '  box slat size=[4, 4, 2] at=[0, 0, 1]',
    `  pattern row from slat linear count=2 step=[10, 0, 0] separate=${sep}`,
    `  pattern grid from row linear count=2 step=[0, 10, 0] separate=${sep} at=[0, 20, 0]`,
    'place p as inst at=[50, 0, 0] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2A2', mk2A2(true), mk2A2(false), [25, 5, 1], 4);

  // 2B: linear(separate) -> circular(separate) inside placed+rotated part
  const mk2B = (sep: boolean) => [
    'part p:',
    '  cylinder pin r=2 h=6 at=[20, 0, 3]',
    `  pattern stack from pin linear count=2 step=[0, 0, 10] separate=${sep}`,
    `  pattern ring from stack circular count=3 axis=z angle=360 center=[0, 0, 0] separate=${sep}`,
    'place p as inst at=[50, 30, 10] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2B', mk2B(true), mk2B(false), [50, 30, 18], 6);

  // 2D: linear(separate) -> linear(separate=false) with local at inside placed+rotated part
  const mk2D = (firstSep: boolean) => [
    'part p:',
    '  box cell size=[4, 4, 4] at=[0, 0, 2]',
    `  pattern row from cell linear count=3 step=[8, 0, 0] separate=${firstSep}`,
    '  pattern slab from row linear count=2 step=[0, 4, 0] separate=false at=[0, 10, 0]',
    'place p as inst at=[50, 20, 0] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2D', mk2D(true), mk2D(false), [38, 28, 2], 1);

  // 2G: chained separate -> mirror across yz inside placed+rotated part
  const mk2G = (sep: boolean) => [
    'part p:',
    '  box slat size=[4, 4, 2] at=[15, 0, 1]',
    `  pattern row from slat linear count=2 step=[0, 8, 0] separate=${sep}`,
    `  pattern grid from row linear count=3 step=[0, 0, 6] separate=${sep}`,
    '  mirror grid_r from grid across yz keep=true',
    'place p as inst at=[50, 20, 10] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2G', mk2G(true), mk2G(false), [46, 20, 17], 12);
});

test('edges=junction, concave, and convex classify boolean seams, dihedral signs, SE(3) transforms, and tangent deadzones', () => {
  const assertStrictAndRoundTrip = (label: string, src: string) => {
    const vr = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(vr.ok, true, `${label} verify failed: ${vr.errors.join('; ')}`);
    assert.ok(
      vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6,
      `${label} roundTripVolRelErr=${vr.roundTripVolRelErr}`,
    );
    return vr;
  };

  // 1. Box + rectangular boss union -> fillet ONLY the 4 base junction edges.
  const boxBossSrc = [
    'box base size=[40, 40, 10] at=[0, 0, 5]',
    'box boss size=[16, 16, 12] at=[0, 0, 16]',
    'union base boss',
    'fillet base r=2 edges=junction',
  ].join('\n');
  const boxBossRes = compileBarocad(boxBossSrc);
  assert.equal(boxBossRes.ok, true);
  const boxBossFillet = boxBossRes.doc.nodes.find((n) => n.kind === 'fillet');
  assert.equal(boxBossFillet?.edges?.length, 4);
  assert.ok(
    boxBossFillet?.edges?.every((e) => e.includes('n1.top|n4.side')),
    `expected 4 base junction edges, got ${JSON.stringify(boxBossFillet?.edges)}`,
  );
  const bbVol = assertStrictAndRoundTrip('boxBossJunction', boxBossSrc).totalVolumeMm3;
  const bbRawVol = 40 * 40 * 10 + 16 * 16 * 12;
  assert.ok(bbVol > bbRawVol + 50 && bbVol < bbRawVol + 65, `unexpected filleted junction volume ${bbVol}`);
  assert.match(decompileStudioDocToBarocad(boxBossRes.doc), /fillet\s+\S+\s+r=2\s+edges=junction/);

  // After filleting the 4 concave junction seams, the 1° deadzone ignores smooth tangent fillet edges.
  const afterFilletMesh = boxBossRes.evalResult!.bodies[0].mesh;
  assert.equal(filterTargetEdges(afterFilletMesh, 'concave').length, 0);
  assert.equal(filterTargetEdges(afterFilletMesh, 'convex').length, 20);

  // 2. Box + cylinder boss union -> curved circular junction seam.
  const boxCylSrc = [
    'box base size=[40, 40, 10] at=[0, 0, 5]',
    'cylinder boss r=8 h=12 at=[0, 0, 16]',
    'union base boss',
    'fillet base r=2 edges=junction',
  ].join('\n');
  const boxCylRes = compileBarocad(boxCylSrc);
  assert.equal(boxCylRes.ok, true);
  const bcFillet = boxCylRes.doc.nodes.find((n) => n.kind === 'fillet');
  assert.equal(bcFillet?.edges?.length, 1);
  assert.match(bcFillet!.edges![0], /^n1\.top\|n4\.side0/);
  const bcVol = assertStrictAndRoundTrip('boxCylJunction', boxCylSrc).totalVolumeMm3;
  const bcRawVol = 40 * 40 * 10 + Math.PI * 8 * 8 * 12;
  // Pappus-Guldinus circular concave R=2 fillet around cylinder R=8 adds ~45.558 mm³.
  assert.ok(Math.abs(bcVol - (bcRawVol + 45.558)) < 0.5, `unexpected boxCyl fillet vol ${bcVol}`);
  assert.match(decompileStudioDocToBarocad(boxCylRes.doc), /fillet\s+\S+\s+r=2\s+edges=junction/);

  // 3. Box - blind rectangular pocket -> concave fillet (8 pocket edges) & convex chamfer (16 outer + lip edges).
  const pocketConcaveSrc = [
    'box base size=[40, 40, 20] at=[0, 0, 10]',
    'box pocket size=[20, 16, 12] at=[0, 0, 16]',
    'subtract base pocket',
    'fillet base r=2 edges=concave',
  ].join('\n');
  const pocketConcaveRes = compileBarocad(pocketConcaveSrc);
  assert.equal(pocketConcaveRes.ok, true);
  assert.equal(pocketConcaveRes.doc.nodes.find((n) => n.kind === 'fillet')?.edges?.length, 8);
  const pocketRawVol = 40 * 40 * 20 - 20 * 16 * 10;
  const pcVol = assertStrictAndRoundTrip('pocketConcave', pocketConcaveSrc).totalVolumeMm3;
  assert.ok(pcVol > pocketRawVol + 60, `concave fillet should add material inside pocket, got ${pcVol}`);
  assert.match(decompileStudioDocToBarocad(pocketConcaveRes.doc), /fillet\s+\S+\s+r=2\s+edges=concave/);

  const pocketConvexSrc = [
    'box base size=[40, 40, 20] at=[0, 0, 10]',
    'box pocket size=[20, 16, 12] at=[0, 0, 16]',
    'subtract base pocket',
    'chamfer base d=1 edges=convex',
  ].join('\n');
  const pocketConvexRes = compileBarocad(pocketConvexSrc);
  assert.equal(pocketConvexRes.ok, true);
  assert.equal(pocketConvexRes.doc.nodes.find((n) => n.kind === 'chamfer')?.edges?.length, 16);
  const pxVol = assertStrictAndRoundTrip('pocketConvex', pocketConvexSrc).totalVolumeMm3;
  assert.ok(pxVol < pocketRawVol - 200, `convex chamfer should remove bevel material, got ${pxVol}`);
  assert.match(decompileStudioDocToBarocad(pocketConvexRes.doc), /chamfer\s+\S+\s+d=1\s+edges=convex/);

  // 4. Blind cylindrical hole: junction = top lip (1), concave = floor rim (1), convex = 12 outer + 1 top lip (13).
  const holeMesh = compileBarocad([
    'box plate size=[40, 40, 16] at=[0, 0, 8]',
    'cylinder hole r=7 h=10 at=[0, 0, 14]',
    'subtract plate hole',
  ].join('\n')).evalResult!.bodies[0].mesh;
  assert.equal(filterTargetEdges(holeMesh, 'junction').length, 1);
  assert.equal(filterTargetEdges(holeMesh, 'concave').length, 1);
  assert.equal(filterTargetEdges(holeMesh, 'convex').length, 13);

  // 5. SE(3) invariance: translated + rotated solid BEFORE concave fillet gives identical counts and volume.
  const axisAlignedVol = compileBarocad([
    'box base size=[40, 40, 20] at=[0, 0, 10]',
    'box boss size=[16, 16, 12] at=[0, 0, 26]',
    'union base boss',
    'fillet base r=2 edges=concave',
  ].join('\n')).evalResult!.bodies[0].volume!;
  const rotBeforeFilletSrc = [
    'box base size=[40, 40, 20] at=[0, 0, 10]',
    'box boss size=[16, 16, 12] at=[0, 0, 26]',
    'union base boss',
    'transform base at=[40, -30, 20] rot=[25, -15, 60]',
    'fillet base r=2 edges=concave',
  ].join('\n');
  const rotVol = assertStrictAndRoundTrip('rotBeforeFillet', rotBeforeFilletSrc).totalVolumeMm3;
  assert.ok(Math.abs(rotVol - axisAlignedVol) / axisAlignedVol < 1e-8, `SE(3) drift: ${rotVol} vs ${axisAlignedVol}`);
  const rotMesh = compileBarocad([
    'part p:',
    '  box base size=[40, 40, 20] at=[0, 0, 10]',
    '  box boss size=[16, 16, 12] at=[0, 0, 26]',
    '  union base boss',
    'place p as p1 at=[40, -30, 20] rot=[25, -15, 60]',
  ].join('\n')).evalResult!.bodies[0].mesh;
  assert.equal(filterTargetEdges(rotMesh, 'junction').length, 4);
  assert.equal(filterTargetEdges(rotMesh, 'concave').length, 4);
  assert.equal(filterTargetEdges(rotMesh, 'convex').length, 20);

  // 6. Plain box & plain cylinder gracefully skip edges=junction with warning; unknown filter fails cleanly.
  const plainBox = compileBarocad('box b size=[20, 20, 20] at=[0, 0, 10]\nfillet b r=2 edges=junction');
  assert.equal(plainBox.ok, true);
  assert.ok(plainBox.warnings.some((w) => w.includes('edges=junction matched 0 edges')));
  assert.equal(plainBox.evalResult!.bodies[0].volume, 8000);

  const plainCyl = compileBarocad('cylinder c r=10 h=20 at=[0, 0, 10]\nfillet c r=2 edges=junction');
  assert.equal(plainCyl.ok, true);
  assert.ok(plainCyl.warnings.some((w) => w.includes('edges=junction matched 0 edges')));
  assert.ok(Math.abs(plainCyl.evalResult!.bodies[0].volume! - Math.PI * 100 * 20) < 1e-2);

  const badFilter = compileBarocad('box b size=[20, 20, 20]\nfillet b r=2 edges=diagonal');
  assert.equal(badFilter.ok, false);
  assert.ok(badFilter.errors.some((e) => e.includes('junction | concave | convex')));
});

test('hollow_fill and optical-glass containment exemption work across shelled/solid/cylindrical tanks and opaque regressions (#5776)', () => {
  // 1. Shelled optical-glass box tank (bottom fillet) + hollow_fill: 0.000 mm^3 interference & strict round-trip.
  const shelledBottomSrc = `
material tank_glass base="#dbeafe" metalness=0.04 roughness=0.06 transmission=0.88 ior=1.52 clearcoat=0.9
material brake_fluid base="#d8cfa8" metalness=0.02 roughness=0.12 opacity=0.82
box res_tank size=[60, 40, 40] at=[0, 0, 20] material=tank_glass
fillet res_tank r=8 edges=bottom
shell res_tank t=3 open=top
hollow_fill fluid tank=res_tank wall=3 fill_ratio=0.55 material=brake_fluid
`;
  const vrShelled = verifyBarocadScript(shelledBottomSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrShelled.ok, true, vrShelled.errors.join('; '));
  assert.ok(vrShelled.roundTripVolRelErr !== null && vrShelled.roundTripVolRelErr <= 1e-6);
  const cShelled = compileBarocad(shelledBottomSrc);
  assert.equal(cShelled.ok, true, cShelled.ok ? '' : cShelled.errors.join('; '));
  if (cShelled.ok) {
    const clr = analyzeBarocadAssemblyClearance(cShelled);
    assert.equal(clr.hasInterference, false, JSON.stringify(clr.overlappingPairs));
    assert.equal(clr.overlappingPairs.length, 0);
    assert.equal(clr.totalInterferenceVolumeMm3, 0);
    assert.ok(clr.minClearanceMm !== null && clr.minClearanceMm >= 0.35, `expected ~0.4 mm gap, got ${clr.minClearanceMm}`);
  }

  // 2. Shelled optical-glass tank with all-edge fillet (bottom + vertical) + hollow_fill stays clear of inner fillets.
  const shelledAllSrc = `
material res_glass base="#dce6e8" metalness=0.0 roughness=0.10 transmission=0.68 ior=1.49
material brake_fluid base="#d8cfa8" metalness=0.02 roughness=0.12 opacity=0.85
box res_tank size=[58, 98, 56] at=[0, 91, 194] material=res_glass
fillet res_tank r=8
shell res_tank t=3 open=top
hollow_fill res_fluid tank=res_tank wall=3 fill_ratio=0.55 material=brake_fluid
`;
  const vrShelledAll = verifyBarocadScript(shelledAllSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrShelledAll.ok, true, vrShelledAll.errors.join('; '));
  const cShelledAll = compileBarocad(shelledAllSrc);
  assert.equal(cShelledAll.ok, true, cShelledAll.ok ? '' : cShelledAll.errors.join('; '));
  if (cShelledAll.ok) {
    const clrAll = analyzeBarocadAssemblyClearance(cShelledAll);
    assert.equal(clrAll.hasInterference, false, JSON.stringify(clrAll.overlappingPairs));
    assert.equal(clrAll.overlappingPairs.length, 0);
    assert.equal(clrAll.totalInterferenceVolumeMm3, 0);
  }

  // 3. Unfilleted shelled tank + hollow_fill matches exact closed-form cavity volume & explicit corner_r works.
  const plainSrc = `
material glass base="#dbeafe" transmission=0.75 ior=1.5
box res_tank size=[50, 40, 30] at=[10, -5, 15] material=glass
shell res_tank t=2.5 open=top
hollow_fill fluid tank=res_tank wall=2.5 fill_ratio=0.6 clearance=0.5
`;
  const cPlain = compileBarocad(plainSrc);
  assert.equal(cPlain.ok, true, cPlain.ok ? '' : cPlain.errors.join('; '));
  if (cPlain.ok) {
    const expectedVol = (50 - 6) * (40 - 6) * ((30 - 6) * 0.6);
    const fluidBody = cPlain.evalResult!.bodies.find((b) => cPlain.doc.bodies?.[b.key]?.name === 'fluid');
    assert.ok(fluidBody && typeof fluidBody.volume === 'number');
    assert.ok(Math.abs(fluidBody.volume - expectedVol) / expectedVol <= 1e-6, `got ${fluidBody.volume} vs ${expectedVol}`);
    assert.equal(analyzeBarocadAssemblyClearance(cPlain).hasInterference, false);
  }

  // 3b. #6589: hollow_fill omitting `wall=` inherits upstream `shell t=` (including vertical fillets, param `t`, uniform `scale`, post-shell `hole`, and tilted cylinder) with 0 mm^3 interference.
  for (const [label, src] of [
    [
      'vertical_fillet_explicit_corner_r',
      'box tank size=[56, 44, 34] at=[-12, -26, 21]\nfillet tank r=6 edges=vertical\nshell tank t=3.0 open=top\nhollow_fill coolant tank=tank fill_ratio=0.65 clearance=0.0 corner_r=3.0',
    ],
    [
      'vertical_fillet_inferred_corner_r',
      'box tank size=[56, 44, 34] at=[-12, -26, 21]\nfillet tank r=6 edges=vertical\nshell tank t=3.0 open=top\nhollow_fill coolant tank=tank fill_ratio=0.65 clearance=0.0',
    ],
    [
      'parametric_shell_thickness',
      'param wt = 4.0\nbox tank size=[60, 50, 40]\nshell tank t=wt open=top\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'uniform_scaled_shell',
      'box tank size=[30, 25, 20] at=[0, 0, 10]\nshell tank t=2.0 open=top\nscale tank factor=2.0\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'shell_then_hole',
      'box tank size=[60, 50, 40] at=[0, 0, 20]\nshell tank t=3.5 open=top\nhole tank d=6 at=[0, 0, 34] axis=y depth=10\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'tilted_cyl_shell',
      'cylinder tank d=40 h=60 axis=x at=[0, 0, 25]\nshell tank t=3.5 open=front\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'nonuniform_scale_after_shell',
      'box tank size=[40, 40, 40] at=[0, 0, 20]\nshell tank t=3.0 open=top\nscale tank x=2 y=1 z=1\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'shell_walls_thick_floor',
      'box tank size=[60, 50, 40] at=[0, 0, 20]\nshell tank t=2.5 floor_t=6.0 open=top\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'shell_walls_thick_sides',
      'box tank size=[60, 50, 40] at=[0, 0, 20]\nshell tank t=5.0 floor_t=2.0 open=top\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'shell_scale_mirror',
      'box tank size=[30, 25, 20] at=[20, 0, 10]\nshell tank t=2.0 open=top\nscale tank factor=2.0\nmirror tank2 from tank across yz keep=false\nhollow_fill coolant tank=tank2 fill_ratio=0.5 clearance=0.0',
    ],
    [
      'scaled_upright_cyl',
      'cylinder tank d=20 h=30 at=[0, 0, 15]\nshell tank t=2.0 open=top\nscale tank factor=2.0\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'holed_upright_cyl',
      'cylinder tank d=40 h=50 at=[0, 0, 25]\nshell tank t=3.5 open=top\nhole tank d=6 at=[0, 0, 42] axis=y depth=10\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'tilted_scaled_cyl',
      'cylinder tank d=20 h=30 axis=x at=[0, 0, 15]\nshell tank t=2.0 open=front\nscale tank factor=2.0\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
    [
      'shell_then_union_lug',
      'box tank size=[60, 50, 40] at=[0, 0, 20]\nshell tank t=3.5 open=top\nbox lug size=[8, 8, 8] at=[34, 0, 36]\nunion tank lug\nhollow_fill coolant tank=tank fill_ratio=0.5 clearance=0.0',
    ],
  ] as const) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `[#6589 ${label}] compile failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    const clr = analyzeBarocadAssemblyClearance(res);
    assert.equal(clr.hasInterference, false, `[#6589 ${label}] unexpected interference: ${JSON.stringify(clr.overlappingPairs)}`);
    assert.equal(clr.totalInterferenceVolumeMm3, 0, `[#6589 ${label}] non-zero interference: ${clr.totalInterferenceVolumeMm3}`);
  }
  // Explicit `wall=` still overrides upstream `shell t=`
  const overrideRes = compileBarocad('box tank size=[60, 50, 40]\nshell tank t=3.0 open=top\nhollow_fill coolant tank=tank wall=4.0 fill_ratio=0.5 clearance=0.0');
  assert.equal(overrideRes.ok, true, overrideRes.ok ? '' : overrideRes.errors.join('; '));
  if (overrideRes.ok) {
    const clr = analyzeBarocadAssemblyClearance(overrideRes);
    assert.equal(clr.hasInterference, false);
    assert.ok(clr.minClearanceMm !== null && clr.minClearanceMm >= 0.95, `expected ~1.0 mm gap from explicit wall=4 over t=3, got ${clr.minClearanceMm}`);
  }

  // 3c. #6701: cylindrical shell + crush_rib / boss / rib + hollow_fill preserves cylinder cavity, carves internal protrusions cleanly (0 mm^3 interference), passes strict B-Rep & 3-stage RT fixed-point
  for (const [label, extra] of [
    ['cyl_crush_rib', 'crush_rib pod h=0.6 w=1.0 len=10 count=4 face=inner'],
    ['cyl_boss', 'boss pod od=6 id=3 h=8 at=[0,0] face=floor'],
    ['cyl_rib', 'rib pod from=[-10,0] to=[10,0] t=1.5 h=6 face=floor'],
  ] as const) {
    const src = `cylinder pod r=14 h=18 anchor=base\nshell pod t=2.0 open=top\n${extra}\nhollow_fill gel tank=pod wall=2.0 fill_ratio=0.65 clearance=0.15`;
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `[#6701 ${label}] compile failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    const clr = analyzeBarocadAssemblyClearance(res);
    assert.equal(clr.hasInterference, false, `[#6701 ${label}] interference: ${JSON.stringify(clr.overlappingPairs)}`);
    assert.equal(clr.totalInterferenceVolumeMm3, 0, `[#6701 ${label}] non-zero interference: ${clr.totalInterferenceVolumeMm3}`);
    const gelBody = res.evalResult!.bodies.find((b) => res.doc.bodies?.[b.key]?.name === 'gel');
    assert.ok(gelBody && typeof gelBody.volume === 'number' && gelBody.volume > 3500 && gelBody.volume < 3930, `[#6701 ${label}] expected carved cylinder vol < 3928.44, got ${gelBody?.volume}`);
    const vr = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vr.ok, true, `[#6701 ${label}] strictBrep/RT failed: ${vr.errors.join('; ')}`);
  }
  // Non-aliased zero-offset translate tool with its own appearance in `difference(keepTool: false)` must be consumed (no ghost body)
  const ghostCheckDoc = {
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10], plane: { origin: [0, 0, -10], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { kind: 'extrude', sketch: 0, height: 20 },
      { kind: 'sketch', profile: 'rectangle', min: [0, -5], max: [10, 5], plane: { origin: [0, 0, -5], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { kind: 'extrude', sketch: 2, height: 10 },
      { kind: 'translate', parent: { node: 3, side: 'solid' }, offset: [0, 0, 0] },
      { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 4, side: 'solid' }, keepTool: false },
      { kind: 'sketch', profile: 'rectangle', min: [12, -2.5], max: [17, 2.5], plane: { origin: [0, 0, -2.5], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { kind: 'extrude', sketch: 6, height: 5 },
      { kind: 'union', left: { node: 3, side: 'solid' }, right: { node: 7, side: 'solid' } },
    ],
    bodies: {
      b4: { name: 'b_colored', color: '#ff0000' },
      b5: { name: 'res' },
      b8: { name: 'u' },
    },
  };
  const ghostDec = decompileStudioDocToBarocad(ghostCheckDoc as never);
  const ghostRe = compileBarocad(ghostDec);
  assert.equal(ghostRe.ok, true, ghostRe.ok ? '' : ghostRe.errors.join('; '));
  if (ghostRe.ok) {
    assert.equal(ghostRe.evalResult!.bodies.length, 2, `expected 2 bodies (no ghost b_colored), got ${ghostRe.evalResult!.bodies.length}:\n${ghostDec}`);
  }

  // 4. Vertical cylindrical sight-glass tank + hollow_fill matches exact closed-form cylinder volume.
  const cylSrc = `
material sight_glass base="#e0f2fe" transmission=0.8 ior=1.5
cylinder gauge r=15 h=40 at=[0, 0, 20] material=sight_glass
shell gauge t=2 open=top
hollow_fill oil tank=gauge wall=2 fill_ratio=0.5 clearance=0.5
`;
  const vrCyl = verifyBarocadScript(cylSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrCyl.ok, true, vrCyl.errors.join('; '));
  const cCyl = compileBarocad(cylSrc);
  assert.equal(cCyl.ok, true, cCyl.ok ? '' : cCyl.errors.join('; '));
  if (cCyl.ok) {
    const expectedCylVol = Math.PI * (12.5 * 12.5) * (35 * 0.5);
    const oilBody = cCyl.evalResult!.bodies.find((b) => cCyl.doc.bodies?.[b.key]?.name === 'oil');
    assert.ok(oilBody && typeof oilBody.volume === 'number');
    assert.ok(Math.abs(oilBody.volume - expectedCylVol) / expectedCylVol <= 1e-3, `got ${oilBody.volume} vs ${expectedCylVol}`);
    assert.equal(analyzeBarocadAssemblyClearance(cCyl).hasInterference, false);
  }

  // 5. Solid optical-glass box (transmission=0.7) enclosing fluid core -> containedPairs=1, overlappingPairs=0.
  const solidGlassSrc = `
material res_glass base="#dce6e8" transmission=0.7 ior=1.49
box res_tank size=[58, 98, 56] at=[0, 91, 194] material=res_glass
box res_fluid size=[48, 86, 24] at=[0, 91, 180] color="#d8cfa8"
`;
  const cGlass = compileBarocad(solidGlassSrc);
  assert.equal(cGlass.ok, true, cGlass.ok ? '' : cGlass.errors.join('; '));
  if (cGlass.ok) {
    const clrGlass = analyzeBarocadAssemblyClearance(cGlass);
    assert.equal(clrGlass.hasInterference, false);
    assert.equal(clrGlass.overlappingPairs.length, 0);
    assert.equal(clrGlass.containedPairs.length, 1);
    assert.equal(clrGlass.containedPairs[0].status, 'contained');
    assert.equal(clrGlass.totalInterferenceVolumeMm3, 0);
    assert.equal(clrGlass.minClearanceMm, null);
  }

  // 6. Identical opaque box enclosing the same core MUST still report structural interference.
  const solidOpaqueSrc = `
material steel base="#64748b" metalness=0.8 roughness=0.3
box res_tank size=[58, 98, 56] at=[0, 91, 194] material=steel
box res_fluid size=[48, 86, 24] at=[0, 91, 180] color="#d8cfa8"
`;
  const cOpaque = compileBarocad(solidOpaqueSrc);
  assert.equal(cOpaque.ok, true, cOpaque.ok ? '' : cOpaque.errors.join('; '));
  if (cOpaque.ok) {
    const clrOpaque = analyzeBarocadAssemblyClearance(cOpaque);
    assert.equal(clrOpaque.hasInterference, true);
    assert.equal(clrOpaque.overlappingPairs.length, 1);
    assert.equal(clrOpaque.containedPairs.length, 0);
    assert.ok(clrOpaque.totalInterferenceVolumeMm3 > 90000);
  }

  // 7. Rod piercing straight through optical-glass box is NOT strictly enclosed -> still interference.
  const pierceSrc = `
material res_glass base="#dce6e8" transmission=0.7 ior=1.49
box res_tank size=[40, 40, 40] at=[0, 0, 20] material=res_glass
box rod size=[60, 10, 10] at=[0, 0, 20]
`;
  const cPierce = compileBarocad(pierceSrc);
  assert.equal(cPierce.ok, true, cPierce.ok ? '' : cPierce.errors.join('; '));
  if (cPierce.ok) {
    const clrPierce = analyzeBarocadAssemblyClearance(cPierce);
    assert.equal(clrPierce.hasInterference, true);
    assert.equal(clrPierce.overlappingPairs.length, 1);
    assert.equal(clrPierce.containedPairs.length, 0);
  }

  // 8. Placed optical-glass part units exempt contained fluid pairs; solid opaque hollow_fill is NOT blindly exempted.
  const placedOpticalHfSrc = `
material res_glass base="#dce6e8" transmission=0.7 ior=1.49
part unit:
  box res_tank size=[40, 30, 30] at=[0, 0, 15] material=res_glass
  hollow_fill fluid tank=res_tank wall=3 fill_ratio=0.6
place unit as u1 at=[0, 0, 0]
place unit as u2 at=[80, 0, 0]
`;
  const cOpticalHf = compileBarocad(placedOpticalHfSrc);
  assert.equal(cOpticalHf.ok, true, cOpticalHf.ok ? '' : cOpticalHf.errors.join('; '));
  if (cOpticalHf.ok) {
    const clrHf = analyzeBarocadAssemblyClearance(cOpticalHf);
    assert.equal(clrHf.hasInterference, false);
    assert.equal(clrHf.overlappingPairs.length, 0);
    assert.equal(clrHf.containedPairs.length, 2);
    assert.equal(clrHf.totalInterferenceVolumeMm3, 0);
  }
  const solidOpaqueHfSrc = `
box res_tank size=[40, 30, 30] at=[0, 0, 15]
hollow_fill fluid tank=res_tank wall=3 fill_ratio=0.6
`;
  const cOpaqueHf = compileBarocad(solidOpaqueHfSrc);
  assert.equal(cOpaqueHf.ok, true, cOpaqueHf.ok ? '' : cOpaqueHf.errors.join('; '));
  if (cOpaqueHf.ok) {
    const clrOpaqueHf = analyzeBarocadAssemblyClearance(cOpaqueHf);
    assert.equal(clrOpaqueHf.hasInterference, true);
    assert.equal(clrOpaqueHf.overlappingPairs.length, 1);
    assert.equal(clrOpaqueHf.containedPairs.length, 0);
  }

  // 9. Z-rotated rectangular tank + shell + hollow_fill stays inside diagonal walls (0.000 mm^3 before & after round-trip).
  const rotBoxSrc = `
material glass base="#dbeafe" transmission=0.75 ior=1.5
box rot_tank size=[80, 30, 40] at=[0, 0, 20] rot=[0, 0, 45] material=glass
shell rot_tank t=2 open=top
hollow_fill rot_fluid tank=rot_tank wall=2 fill_ratio=0.55
`;
  const vrRot = verifyBarocadScript(rotBoxSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrRot.ok, true, vrRot.errors.join('; '));
  const cRot = compileBarocad(rotBoxSrc);
  assert.equal(cRot.ok, true, cRot.ok ? '' : cRot.errors.join('; '));
  if (cRot.ok) {
    const clrRot = analyzeBarocadAssemblyClearance(cRot);
    assert.equal(clrRot.hasInterference, false, JSON.stringify(clrRot.overlappingPairs));
    assert.equal(clrRot.overlappingPairs.length, 0);
    assert.equal(clrRot.totalInterferenceVolumeMm3, 0);
    const rtRot = compileBarocad(decompileStudioDocToBarocad(cRot.doc));
    assert.equal(rtRot.ok, true, rtRot.ok ? '' : rtRot.errors.join('; '));
    if (rtRot.ok) {
      const clrRt = analyzeBarocadAssemblyClearance(rtRot);
      assert.equal(clrRt.hasInterference, false, JSON.stringify(clrRt.overlappingPairs));
      assert.equal(clrRt.overlappingPairs.length, 0);
      assert.equal(clrRt.totalInterferenceVolumeMm3, 0);
    }
  }
});

test('conical frustum chamfer edges=all succeeds across axis=x|y|z, r1>r2 and r2>r1, off-origin, with exact volume and round-trip (#5790)', () => {
  const pi = Math.PI;
  const expVol = (r1: number, r2: number, h: number, d: number): number => {
    const L = Math.hypot(r2 - r1, h);
    const sinA = Math.abs(r2 - r1) / L;
    const cosA = h / L;
    const rem = (r: number, isLarge: boolean) =>
      2 * pi * ((r + (r - d) + (r + (isLarge ? -sinA : sinA) * d)) / 3) * (0.5 * d * d * cosA);
    return (pi * h / 3) * (r1 * r1 + r1 * r2 + r2 * r2) - rem(r1, r1 > r2) - rem(r2, r2 > r1);
  };
  const exactRepro = `
cone eye_flare r1=13.5 r2=19 h=18 axis=y at=[0,231,188] color="#22262c"
chamfer eye_flare d=1 edges=all
`;
  const vr = verifyBarocadScript(exactRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-10);
  const compiled = compileBarocad(exactRepro);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (compiled.ok) {
    assert.equal(compiled.warnings.length, 0, compiled.warnings.join('; '));
    const ev = expVol(13.5, 19, 18, 1);
    const actual = compiled.evalResult!.bodies[0].volume ?? 0;
    assert.ok(Math.abs(actual - ev) / ev <= 1e-10, `got ${actual} vs ${ev}`);
  }
  const multiSrc = `
cone cx r1=19 r2=13.5 h=18 axis=x at=[-40, 0, 0]
chamfer cx d=1 edges=all
cone cz r1=13.5 r2=19 h=18 axis=z at=[40, 0, 0]
chamfer cz d=1 edges=all
`;
  const vrMulti = verifyBarocadScript(multiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrMulti.ok, true, vrMulti.errors.join('; '));
  const cMulti = compileBarocad(multiSrc);
  assert.equal(cMulti.ok, true, cMulti.ok ? '' : cMulti.errors.join('; '));
  if (cMulti.ok) {
    assert.equal(cMulti.warnings.length, 0, cMulti.warnings.join('; '));
    const ev = expVol(13.5, 19, 18, 1);
    for (const b of cMulti.evalResult!.bodies) {
      assert.ok(Math.abs((b.volume ?? 0) - ev) / ev <= 1e-10, `got ${b.volume} vs ${ev}`);
    }
  }
});

test('thin_extrude honors analytic path corner_r with exact round-trip parity and strict refusals', () => {
  // 1. U-shaped watch strap path on offset xz plane (`at=[0, 23, 0]`)
  const strapSrc = [
    'sketch strap_path on xz at=[0, 23, 0]:',
    '  path [[-58, 11], [-58, 58], [58, 58], [58, 11]] corner_r=30.8',
    'thin_extrude leather_strap from strap_path t=4.2 depth=38 end_cap=round',
  ].join('\n');
  const compiled = compileBarocad(strapSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  const skNode = compiled.doc.nodes[0];
  assert.equal(skNode.kind, 'sketch');
  if (skNode.kind === 'sketch') {
    assert.equal(skNode.profile, 'loop');
    assert.equal(skNode.closed, false);
    if (skNode.profile === 'loop') {
      assert.equal(skNode.segments.length, 5, 'expected line + arc + line + arc + line');
      assert.equal(skNode.segments.filter((s) => s.kind === 'arc').length, 2);
    }
  }
  const ev = evaluateDoc(compiled.doc, 1);
  assert.equal(ev.ok, true, ev.ok ? '' : JSON.stringify(ev.diagnostics));
  if (!ev.ok) return;
  const body = ev.bodies[0];
  const topo = countNonManifoldMeshEdges(body.mesh.indices, body.mesh.positions);
  assert.equal(topo.boundaryEdges, 0);
  assert.equal(topo.nonManifoldEdges, 0);
  const brep = partBreps(compiled.doc)[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const cylFaces = brep.faces.filter((f) => f.analytic?.kind === 'cylinder');
  assert.ok(cylFaces.length >= 4, `expected curved cylindrical bend + round-cap faces, got ${cylFaces.length}`);
  // Closed-form arc-length volume: default `wall_side=one-side` offsets outward by +t/2 (2.1 mm) along CW bends,
  // giving effective centerline bend radius 30.8 + 2.1 = 32.9 mm (exact 1e-5 check), plus two semicircular end caps.
  const expectedOneSideLen = 86.8 + (30.8 + 2.1) * Math.PI;
  const expectedVol = (expectedOneSideLen * 4.2 + Math.PI * 2.1 * 2.1) * 38;
  const volRelErr = Math.abs((body.volume ?? 0) - expectedVol) / expectedVol;
  assert.ok(volRelErr < 1e-5, `strap volume relErr=${volRelErr} exceeded 1e-5 (got ${body.volume}, expected ${expectedVol})`);

  // `wall_side=symmetric` centers the strap directly on bend radius 30.8 mm
  const symSrc = strapSrc.replace('end_cap=round', 'wall_side=symmetric end_cap=round');
  const symCompiled = compileBarocad(symSrc);
  assert.equal(symCompiled.ok, true, symCompiled.ok ? '' : symCompiled.errors.join('; '));
  if (symCompiled.ok) {
    const symEv = evaluateDoc(symCompiled.doc, 1);
    assert.equal(symEv.ok, true);
    if (symEv.ok) {
      const expectedSymVol = ((86.8 + 30.8 * Math.PI) * 4.2 + Math.PI * 2.1 * 2.1) * 38;
      const symErr = Math.abs((symEv.bodies[0].volume ?? 0) - expectedSymVol) / expectedSymVol;
      assert.ok(symErr < 1e-5, `symmetric strap volume relErr=${symErr} exceeded 1e-5`);
    }
    const symRt = verifyBarocadScript(symSrc, { checkRoundTrip: true });
    assert.equal(symRt.ok, true, symRt.errors.join('; '));
    assert.ok((symRt.roundTripVolRelErr ?? 1) <= 1e-6, `symmetric rtErr=${symRt.roundTripVolRelErr}`);
  }

  // Decompile round-trip preserves `path [...] corner_r=30.8` with 0.00e+0 drift
  const decompiled = decompileStudioDocToBarocad(compiled.doc);
  assert.match(decompiled, /path \[\[-58, 11\], \[-58, 58\], \[58, 58\], \[58, 11\]\] corner_r=30\.8/);
  const rt = verifyBarocadScript(strapSrc, { checkRoundTrip: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `expected exact round-trip parity, got ${rt.roundTripVolRelErr}`);

  // 2. S-curve (mixed CCW + CW tangent reversals) and exact-tangent zero-line-segment start
  const sCurveSrc = [
    'sketch s on xy:',
    '  path [[0, 0], [30, 0], [30, 40], [70, 40]] corner_r=12',
    'thin_extrude strip from s t=2 depth=10',
  ].join('\n');
  const sRt = verifyBarocadScript(sCurveSrc, { checkRoundTrip: true });
  assert.equal(sRt.ok, true, sRt.errors.join('; '));
  assert.ok((sRt.roundTripVolRelErr ?? 1) <= 1e-6, `S-curve rtErr=${sRt.roundTripVolRelErr}`);

  // Exact tangent collapse (`corner_r=20` on 20 mm leg -> starts directly on arc)
  const exactLegSrc = [
    'sketch s on xy:',
    '  path [[0, 0], [20, 0], [20, 20]] corner_r=20',
    'thin_extrude strip from s t=2 depth=8',
  ].join('\n');
  const exactRt = verifyBarocadScript(exactLegSrc, { checkRoundTrip: true });
  assert.equal(exactRt.ok, true, exactRt.errors.join('; '));
  assert.ok((exactRt.roundTripVolRelErr ?? 1) <= 1e-6, `exact-leg rtErr=${exactRt.roundTripVolRelErr}`);
  const exactCompiled = compileBarocad(exactLegSrc);
  assert.equal(exactCompiled.ok, true);
  if (exactCompiled.ok) {
    assert.match(decompileStudioDocToBarocad(exactCompiled.doc), /path \[\[0, 0\], \[20, 0\], \[20, 20\]\] corner_r=20/);
  }

  // 3. Major arc (> 180 deg) open loop must NOT be misclassified as a corner_r fillet path
  const majorArcDoc = {
    ...compiled.doc,
    nodes: [
      {
        id: 'n0',
        kind: 'sketch' as const,
        profile: 'loop' as const,
        closed: false,
        segments: [
          { kind: 'line' as const, start: [-20, 0] as [number, number] },
          { kind: 'arc' as const, start: [0, 0] as [number, number], center: [10, 0] as [number, number], direction: 'ccw' as const },
        ],
        end: [10, 10] as [number, number], // 270 deg CCW sweep
        plane: { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] },
      },
      { id: 'n1', kind: 'thin-extrude' as const, sketch: 0, wallThickness: 2, height: 6 },
    ],
  };
  assert.doesNotMatch(decompileStudioDocToBarocad(majorArcDoc), /corner_r=/);

  // 4. Strict invalid refusals
  for (const [bad, pattern] of [
    ['sketch s on xy:\n  path [[0,0],[40,0],[40,40]] corner_r=-5\nthin_extrude b from s t=2 depth=5', /positive finite/i],
    ['sketch s on xy:\n  path [[0,0],[40,0],[40,40]] corner_r=NaN\nthin_extrude b from s t=2 depth=5', /finite|number|NaN/i],
    ['sketch s on xy:\n  path [[0,0],[20,0],[20,20]] corner_r=25\nthin_extrude b from s t=2 depth=5', /too large for segment/i],
    ['sketch s on xy:\n  path [[0,0],[20,0],[0,0]] corner_r=5\nthin_extrude b from s t=2 depth=5', /hairpin|180/i],
    ['sketch s on xy:\n  path [[0,0,0],[40,0,0],[40,40,10]] corner_r=5\nthin_extrude b from s t=2 depth=5', /lie on the sketch plane/i],
  ] as const) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for:\n${bad}`);
    assert.match(r.errors.join(' '), pattern, `unexpected error for:\n${bad}\ngot: ${r.errors.join(' ')}`);
  }
});

test('#5857 hollow_fill supports horizontal (axis=x/y), tilted, and rotated box tanks with exact volume and zero clearance overlap', () => {
  const rIn = 14 - 2.9;
  const hIn = 50 - 5.8;
  const hLiq = 2 * rIn * 0.62;
  const cylSegArea = rIn * rIn * Math.acos((rIn - hLiq) / rIn) - (rIn - hLiq) * Math.sqrt(2 * rIn * hLiq - hLiq * hLiq);
  const tankCylVol = Math.PI * 14 * 14 * 50;

  const cases: readonly [string, string, number | null, boolean][] = [
    [
      'axis=x solid cylinder',
      'material glass_mat base="#e8f4ff" metalness=0.0 roughness=0.04 transmission=0.90 ior=1.50\nmaterial coolant_mat base="#28b8e8" metalness=0.0 roughness=0.14 transmission=0.65 ior=1.33\ncylinder sight_tube d=28 h=50 at=[0,0,20] axis=x material=glass_mat\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.62 material=coolant_mat',
      cylSegArea * hIn + tankCylVol,
      false,
    ],
    [
      'axis=y solid cylinder',
      'cylinder sight_tube d=28 h=50 at=[10,-5,20] axis=y\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.62',
      cylSegArea * hIn + tankCylVol,
      false,
    ],
    [
      'axis=z upright cylinder regression',
      'cylinder sight_tube d=28 h=50 at=[0,0,25]\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.62',
      Math.PI * rIn * rIn * hIn * 0.62 + tankCylVol,
      false,
    ],
    [
      'tilted cylinder rot=[0,35,20] fill=0.5',
      'cylinder sight_tube d=28 h=50 at=[0,0,30] rot=[0,35,20]\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.5',
      Math.PI * rIn * rIn * hIn * 0.5 + tankCylVol,
      false,
    ],
    [
      'horizontal rotated box tank',
      'box btank size=[60,40,30] at=[0,0,35] rot=[90,0,0]\nhollow_fill water tank=btank wall=2.0 clearance=0.5 fill_ratio=0.4',
      (60 - 5) * (40 - 5) * (30 - 5) * 0.4 + 60 * 40 * 30,
      false,
    ],
    [
      'shelled axis=x cylinder zero interference',
      'cylinder sight_tube d=28 h=50 at=[0,0,20] axis=x\nshell sight_tube t=2.5\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.62',
      null,
      true,
    ],
    [
      'shelled tilted box rot=[30,20,15] zero interference',
      'box btank size=[60,40,30] at=[0,0,35] rot=[30,20,15]\nshell btank t=2.0\nhollow_fill water tank=btank wall=2.0 clearance=0.4 fill_ratio=0.4',
      null,
      true,
    ],
  ];

  for (const [label, src, expectedVol, checkClr] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5857 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 2, `#5857 [${label}] bodyCount`);
    if (expectedVol !== null) {
      const relErr = Math.abs((res.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol;
      assert.ok(relErr <= 1e-6, `#5857 [${label}] vol=${res.totalVolumeMm3} expected=${expectedVol} relErr=${relErr}`);
    }
    if (checkClr) {
      const compiled = compileBarocad(src);
      assert.equal(compiled.ok, true, `#5857 [${label}] compile for clearance`);
      if (compiled.ok) {
        const rep = analyzeBarocadAssemblyClearance(compiled);
        assert.equal(rep.hasInterference, false, `#5857 [${label}] unexpected interference: ${JSON.stringify(rep.overlappingPairs)}`);
        assert.equal(rep.totalInterferenceVolumeMm3, 0, `#5857 [${label}] non-zero interference volume`);
      }
    }
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5857 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5900 split keep=both supports group paint_face side=+x, <base>_pos/<base>_neg, and explicit as [pos, neg] 2-tuple with modifiers & lossless round-trip', () => {
  // 1. Exact #5900 repro: split keep=both as halves + paint_face halves face=top side=+x
  const repro = [
    'material m1 base="#d0d0d0" metalness=0.8 roughness=0.3',
    'material m2 base="#2255aa" metalness=0.1 roughness=0.5',
    'part p:',
    '  box b size=[40, 20, 10] at=[0, 0, 5] material=m1',
    '  split b plane=yz at=0 keep=both as halves',
    '  paint_face halves face=top side=+x material=m2',
  ].join('\n');
  const reproRes = verifyBarocadScript(repro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(reproRes.ok, true, reproRes.errors.join('; '));
  assert.equal(reproRes.bodyCount, 2);
  assert.ok(Math.abs(reproRes.totalVolumeMm3 - 40 * 20 * 10) <= 1e-2, `vol=${reproRes.totalVolumeMm3}`);
  assert.ok((reproRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${reproRes.roundTripVolRelErr}`);

  // 2. Direct modifiers on halves_pos and halves_neg
  const namedHalves = [
    'material m1 base="#d0d0d0" metalness=0.8 roughness=0.3',
    'material m2 base="#cc3322" metalness=0.1 roughness=0.5',
    'part p:',
    '  box b size=[40, 20, 16] at=[0, 0, 8] material=m1',
    '  split b plane=yz at=0 keep=both as halves',
    '  fillet halves_pos r=2 edges=top',
    '  chamfer halves_neg d=1.5 edges=top',
    '  paint_face halves_neg face=top material=m2',
  ].join('\n');
  const namedRes = verifyBarocadScript(namedHalves, { strictBrep: true, checkRoundTrip: true });
  assert.equal(namedRes.ok, true, namedRes.errors.join('; '));
  assert.equal(namedRes.bodyCount, 2);
  assert.ok((namedRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${namedRes.roundTripVolRelErr}`);

  // 3. Explicit 2-tuple syntax as [right_half, left_half] with fillet + shell + transform + paint_face
  const tupleSrc = [
    'material m1 base="#d0d0d0" metalness=0.8 roughness=0.3',
    'material m2 base="#2255aa" metalness=0.1 roughness=0.5',
    'part p:',
    '  box b size=[40, 20, 16] at=[0, 0, 8] material=m1',
    '  split b plane=yz at=0 keep=both as [right_half, left_half]',
    '  fillet right_half r=2 edges=top',
    '  shell left_half t=2 open=top',
    '  transform right_half at=[5, 0, 0]',
    '  paint_face right_half face=top material=m2',
  ].join('\n');
  const tupleRes = verifyBarocadScript(tupleSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(tupleRes.ok, true, tupleRes.errors.join('; '));
  assert.equal(tupleRes.bodyCount, 2);
  assert.ok((tupleRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${tupleRes.roundTripVolRelErr}`);
});

test('#5906, #5897, #5896, #5832: P1 kernel blend/fillet/chamfer edge fixes compile watertight with verified volume deltas', () => {
  // 1. #5906: rect(r=2.5) top/bottom chamfer with d > corner_r (5.5 and 4.8 mm)
  const src5906 = [
    'sketch s on xy at=[0,0,0]:',
    '  rect w=196 h=240 r=2.5',
    'extrude plinth from s depth=25',
    'chamfer plinth d=5.5 edges=top',
    'chamfer plinth d=4.8 edges=bottom',
  ].join('\n');
  const c5906 = compileBarocad(src5906);
  assert.equal(c5906.ok, true, c5906.ok ? '' : c5906.errors.join('; '));
  if (c5906.ok) {
    assert.equal(c5906.warnings.length, 0, `unexpected #5906 warnings: ${c5906.warnings.join('; ')}`);
    const v5906 = verifyBarocadScript(src5906, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v5906.ok, true, v5906.errors.join('; '));
    assert.ok(Math.abs(v5906.totalVolumeMm3 - 1153047.0414) < 0.05, `#5906 vol=${v5906.totalVolumeMm3}`);
    assert.ok((v5906.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5906 rtErr=${v5906.roundTripVolRelErr}`);
  }

  // 2. #5896: 3-section smooth loft + shell t=2.5 open=top + fillet r=1.0 edges=top (both outer & inner rims!)
  const base5896 = [
    'sketch a on xy at=[0,0,0]:',
    '  rect w=60 h=40 r=8',
    'sketch b on xy at=[0,0,25]:',
    '  rect w=48 h=34 r=6',
    'sketch c on xy at=[0,0,50]:',
    '  circle d=28',
    'loft body_l from [a, b, c] smooth=true',
    'shell body_l t=2.5 open=top',
  ].join('\n');
  const src5896 = `${base5896}\nfillet body_l r=1.0 edges=top`;
  const vBase5896 = verifyBarocadScript(base5896, { strictBrep: true });
  const c5896 = compileBarocad(src5896);
  assert.equal(c5896.ok, true, c5896.ok ? '' : c5896.errors.join('; '));
  if (c5896.ok) {
    assert.equal(c5896.warnings.length, 0, `unexpected #5896 warnings: ${c5896.warnings.join('; ')}`);
    const v5896 = verifyBarocadScript(src5896, { strictBrep: true });
    assert.equal(v5896.ok, true, v5896.errors.join('; '));
    const delta5896 = v5896.totalVolumeMm3 - vBase5896.totalVolumeMm3;
    assert.ok(delta5896 < -40 && delta5896 > -55, `expected both outer+inner top rim fillets (~-45.7 mm^3), got ${delta5896.toFixed(3)}`);
  }

  // 3. #5897: shelled gearbox housing + crossing rib + boss(ribs=4) + fillet r=1.5 edges=concave
  const base5897 = [
    'material iron preset=gunmetal_satin',
    'sketch h_sk on xy at=[0,0,0]:',
    '  rect w=80 h=60 r=6.0',
    'extrude housing from h_sk depth=30 material=iron',
    'shell housing thickness=4.0 open=top',
    'rib housing from=[-30,18] to=[30,18] t=3.2 h=10 at_z=4.0',
    'boss housing od=20 id=10 h=8 at=[0,0,4.0] ribs=4',
  ].join('\n');
  const src5897 = `${base5897}\nfillet housing r=1.5 edges=concave`;
  const vBase5897 = verifyBarocadScript(base5897, { strictBrep: true });
  const v5897 = verifyBarocadScript(src5897, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v5897.ok, true, v5897.errors.join('; '));
  assert.ok(v5897.totalVolumeMm3 - vBase5897.totalVolumeMm3 > 100, `expected positive concave fillet volume (>100 mm^3), got ${(v5897.totalVolumeMm3 - vBase5897.totalVolumeMm3).toFixed(3)}`);
  assert.ok((v5897.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5897 rtErr=${v5897.roundTripVolRelErr}`);

  // 4. #5832: split clamp (revolve axis=x -> subtract slit -> union ear lug -> fillet r=1.0 edges=concave)
  const base5832 = [
    'material clamp_mat base="#6c7580" metalness=0.88 roughness=0.28',
    'sketch clamp_sk on xy:',
    '  polygon [[-8,28],[8,28],[8,34],[-8,34]]',
    'revolve split_clamp from clamp_sk axis=x material=clamp_mat',
    'box clamp_slit size=[18,2.6,12] at=[0,0,34]',
    'subtract split_clamp clamp_slit',
    'box clamp_ear_l size=[14,6.5,11] at=[0,-4.6,37.0] material=clamp_mat',
    'union split_clamp clamp_ear_l',
  ].join('\n');
  const src5832 = `${base5832}\nfillet split_clamp r=1.0 edges=concave`;
  const vBase5832 = verifyBarocadScript(base5832, { strictBrep: true });
  const c5832 = compileBarocad(src5832);
  assert.equal(c5832.ok, true, c5832.ok ? '' : c5832.errors.join('; '));
  if (c5832.ok) {
    const v5832 = verifyBarocadScript(src5832, { strictBrep: true });
    assert.equal(v5832.ok, true, v5832.errors.join('; '));
    // All 5 feasible concave edges (2 slit floor + 3 ear-cylinder junctions) must be filleted (~+34.4 mm^3)
    const dV = v5832.totalVolumeMm3 - vBase5832.totalVolumeMm3;
    assert.ok(dV > 30, `expected slit + ear concave fillets (>30 mm^3), got ${dV.toFixed(3)}`);
    assert.ok(c5832.warnings.some((w) => /partially applied fillet on "split_clamp" \(5\/6 edges; skipped 1:/.test(w)), `unexpected #5832 warnings: ${c5832.warnings.join('; ')}`);
  }
});

test('#5914/#5911/#5902/#5870: orthogonal rounded-rect junction fillet, symmetric cusp mirror fillet, analytic sphere 3-way boolean fillet, and filleted ellipse shell', () => {
  // 1. #5902: exact analytic sphere volume & lossless `sphere` decompile
  const sphRes = compileBarocad('sphere s r=20');
  assert.equal(sphRes.ok, true);
  if (sphRes.ok) {
    const sphBrep = partBreps(sphRes.doc)[0]?.brep;
    assert.ok(sphBrep);
    assert.equal(checkBrep(sphBrep, { strict: true }).valid, true);
    assert.equal(sphBrep.faces.length, 2);
    assert.ok(sphBrep.faces.every((f) => f.analytic?.kind === 'sphere'));
    const exactVol = (4 / 3) * Math.PI * 20 ** 3;
    const measVol = sphRes.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(measVol - exactVol) / exactVol < 1e-6, `sphere vol=${measVol} vs exact=${exactVol}`);
    assert.match(decompileStudioDocToBarocad(sphRes.doc), /^sphere s r=20$/m);
  }

  // 2. #5902: sphere + 2 orthogonal cylinders union + junction fillet, and cube ∩ sphere all-edge fillet
  const sphere2Cyl = `
sphere hub r=18
cylinder arm1 r=10 h=36 axis=x
cylinder arm2 r=10 h=36 axis=y
union hub arm1
union hub arm2
fillet hub r=2.0 edges=junction
`;
  const cHub = compileBarocad(sphere2Cyl);
  assert.equal(cHub.ok, true);
  if (cHub.ok) {
    assert.deepEqual(cHub.warnings, []);
    const b = partBreps(cHub.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    assert.ok(b.faces.length > 10, `expected filleted faces, got ${b.faces.length}`);
  }
  const rtHub = verifyBarocadRoundTripFixedPoint(sphere2Cyl);
  assert.equal(rtHub.ok, true, `5902 hub rt failed: ${rtHub.errors.join('; ')}`);

  const cubeSphere = `
box b size=[30, 30, 30]
sphere s r=20
intersect b s
fillet b r=1.0 edges=all
`;
  const cDice = compileBarocad(cubeSphere);
  assert.equal(cDice.ok, true);
  if (cDice.ok) {
    assert.deepEqual(cDice.warnings, []);
    const b = partBreps(cDice.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    const vol = cDice.evalResult!.bodies[0].volume!;
    assert.ok(vol > 24500 && vol < 25200, `5902 dice vol=${vol}`);
  }
  const rtDice = verifyBarocadRoundTripFixedPoint(cubeSphere);
  assert.equal(rtDice.ok, true, `5902 dice rt failed: ${rtDice.errors.join('; ')}`);

  // Over-large radius on r=21 sphere bridge (0.43 mm bridge) refuses accurately as CONTACT_LEAVES_FACE (never bogus VERTEX_BLEND_UNSUPPORTED)
  const diceOver = compileBarocad('box b size=[30, 30, 30]\nsphere s r=21\nintersect b s\nfillet b r=1.5 edges=all');
  assert.equal(diceOver.ok, true);
  if (diceOver.ok) {
    assert.ok(diceOver.warnings.some((w) => /CONTACT_LEAVES_FACE|RADIUS_EXCEEDS_FACE/.test(w)), `got warnings: ${diceOver.warnings}`);
    assert.ok(diceOver.warnings.every((w) => !/VERTEX_BLEND_UNSUPPORTED/.test(w)));
  }

  // 3. #5911: mirrored rounded half-sketch with 180-deg tangent cusp at yz mirror seam + top fillet
  const symShell = `
part sym_shell:
  sketch half_s on xy at=[0, 0, 0]:
    polygon [[0, -20], [32, -16], [36, 0], [28, 22], [0, 24]] corner_r=4
  extrude half_r from half_s depth=18
  mirror half_l from half_r across yz keep=true
  fillet half_l r=2.5 edges=top
`;
  const cSym = compileBarocad(symShell);
  assert.equal(cSym.ok, true);
  if (cSym.ok) {
    assert.deepEqual(cSym.warnings, []);
    const b = partBreps(cSym.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    assert.ok(b.faces.length > 40, `expected filleted sym_shell faces, got ${b.faces.length}`);
    const vol = cSym.evalResult!.bodies[0].volume!;
    assert.ok(vol > 47500 && vol < 47620, `sym_shell filleted vol=${vol}`);
  }
  const rtSym = verifyBarocadRoundTripFixedPoint(symShell);
  assert.equal(rtSym.ok, true, `5911 sym_shell rt failed: ${rtSym.errors.join('; ')}`);

  // 4. #5914: orthogonal rounded-rect union + edges=junction applies valid 4/8 junction edges instead of silently skipping all 8
  const orthoJunction = `
sketch a on xy:
  rect w=50 h=24 r=6
extrude b1 from a depth=30
sketch c on yz:
  rect w=24 h=30 r=6
extrude b2 from c depth=40 at=[-20,0,0]
union b1 b2
fillet b1 r=1.2 edges=junction
`;
  const cOrtho = compileBarocad(orthoJunction);
  assert.equal(cOrtho.ok, true);
  if (cOrtho.ok) {
    const b = partBreps(cOrtho.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    assert.equal(b.faces.length, 30);
    assert.ok(cOrtho.warnings.some((w) => /partially applied fillet on "b1" \(4\/8 edges; skipped 4:/.test(w)), `warnings=${cOrtho.warnings}`);
    assert.ok(cOrtho.warnings.every((w) => !/skipped fillet/.test(w)));
  }
  const rtOrtho = verifyBarocadRoundTripFixedPoint(orthoJunction);
  assert.equal(rtOrtho.ok, true, `5914 ortho junction rt failed: ${rtOrtho.errors.join('; ')}`);

  // Narrower orthogonal rounded-rect union (no 0.084 mm sliver) applies 100% of junction edges with zero warnings
  const orthoFull = `
sketch a on xy:
  rect w=50 h=24 r=6
extrude b1 from a depth=30
sketch c on yz:
  rect w=20 h=30 r=6
extrude b2 from c depth=40 at=[-20,0,0]
union b1 b2
fillet b1 r=1.2 edges=junction
`;
  const cOrthoFull = compileBarocad(orthoFull);
  assert.equal(cOrthoFull.ok, true);
  if (cOrthoFull.ok) {
    assert.deepEqual(cOrthoFull.warnings, []);
    const b = partBreps(cOrthoFull.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
  }

  // 5. #5870: filleted elliptical extrusion + shell open=top and closed shell with lossless round-trip
  const ellTray = `
sketch ell on xy:
  ellipse rx=36 ry=22
extrude tray from ell depth=24
fillet tray r=3.0 edges=bottom
shell tray t=2.5 open=top
`;
  const cEll = compileBarocad(ellTray);
  assert.equal(cEll.ok, true);
  if (cEll.ok) {
    assert.deepEqual(cEll.warnings, []);
    const b = partBreps(cEll.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    const vol = cEll.evalResult!.bodies[0].volume!;
    assert.ok(vol > 15200 && vol < 15600, `5870 open vol=${vol}`);
  }
  const rtEll = verifyBarocadRoundTripFixedPoint(ellTray);
  assert.equal(rtEll.ok, true, `5870 ell tray rt failed: ${rtEll.errors.join('; ')}`);
});

test('#5910 thin annular hollow cylinder refuses fillet r=1.2 immediately (<50ms), passes r=0.6 cleanly, and short-circuits budget round-trips', () => {
  const badAnnularSrc = [
    'part hollow_tube:',
    '  cylinder barrel_out r=6.6 h=84 axis=x at=[0, 0, 10]',
    '  cylinder barrel_in r=4.8 h=90 axis=x at=[0, 0, 10]',
    '  subtract barrel_out barrel_in',
    '  fillet barrel_out r=1.2 edges=all',
  ].join('\n');
  const tBad = performance.now();
  const cBad = compileBarocad(badAnnularSrc);
  const badMs = performance.now() - tBad;
  assert.ok(badMs < 1500, `annular fillet refusal should be fast, took ${badMs.toFixed(1)} ms`);
  const allBadMsgs = cBad.ok ? [...cBad.kernelErrors, ...cBad.warnings] : cBad.errors;
  assert.ok(
    allBadMsgs.some((e) => /RADIUS_EXCEEDS_FACE/.test(e) && /max radius 0\.9 mm/i.test(e)),
    `expected RADIUS_EXCEEDS_FACE refusal with max radius 0.9 mm, got: ${JSON.stringify(allBadMsgs)}`,
  );

  // Valid r=0.6 (0.6 + 0.6 = 1.2 < 1.8 mm wall) passes strict B-Rep + round-trip cleanly.
  const okAnnularSrc = badAnnularSrc.replace('r=1.2', 'r=0.6');
  const vrOk = verifyBarocadScript(okAnnularSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrOk.ok, true, vrOk.errors.join('; '));
  assert.equal(vrOk.bodyCount, 1);
  assert.ok((vrOk.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${vrOk.roundTripVolRelErr}`);

  // Round-trip short-circuit: if Stage 1 compiled result already has FILLET_BUDGET_EXCEEDED, verifyBarocadScript
  // must skip Stage 1 strictBrep re-evaluation and round-trip recompilation in < 50 ms.
  const okComp = compileBarocad('box b size=[10, 10, 10]');
  assert.equal(okComp.ok, true);
  if (okComp.ok) {
    const fakeBudgetCompiled = {
      ...okComp,
      kernelErrors: ['n7: [FILLET_BUDGET_EXCEEDED] fillet of 1.2 mm exceeded its 12000 ms budget'],
    };
    const tShort = performance.now();
    const shortRes = verifyBarocadScript('box b size=[10, 10, 10]', {
      strictBrep: true,
      checkRoundTrip: true,
      compiled: fakeBudgetCompiled,
    });
    const shortMs = performance.now() - tShort;
    assert.equal(shortRes.ok, false);
    assert.equal(shortRes.roundTripVolRelErr, null);
    assert.ok(shortMs < 50, `expected <50ms short-circuit, took ${shortMs.toFixed(1)} ms`);
    assert.ok(shortRes.errors.some((e) => /FILLET_BUDGET_EXCEEDED/.test(e)));
    assert.ok(shortRes.errors.some((e) => /strict checkBrep skipped: prior kernel budget exceeded/.test(e)));
  }
});

test('#5966, #5945, #5916 & #5915: G2 rounded-rect rim, 3-face full_round + diagnostic kind, molded draft+fillet+shell, and axis=x|y cylinder chamfer/fillet', () => {
  // 1. #5966: rect r= extrusion top rim with fillet continuity=g2 succeeds with strict B-Rep & lossless round-trip
  const g2RectSrc = [
    'material mat_chrome preset=chrome_mirror',
    'part t1:',
    '  sketch base_sk on xy:',
    '    rect w=60 h=40 r=8 cx=0 cy=0',
    '  extrude cap from base_sk depth=30 at=[0, 0, 0] material=mat_chrome',
    '  fillet cap r=5 edges=top continuity=g2',
  ].join('\n');
  const g2Compiled = compileBarocad(g2RectSrc);
  assert.equal(g2Compiled.ok, true, g2Compiled.ok ? '' : g2Compiled.errors.join('; '));
  if (g2Compiled.ok) assert.equal(g2Compiled.warnings.length, 0);
  const g2Verified = verifyBarocadScript(g2RectSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(g2Verified.ok, true, `G2 rect r= failed: ${g2Verified.errors.join('; ')}`);
  assert.ok((g2Verified.roundTripVolRelErr ?? 1) <= 1e-6, `G2 rect r= rtErr=${g2Verified.roundTripVolRelErr}`);

  const g2SlotRt = verifyBarocadScript(
    'sketch sk on xy:\n  slot w=60 h=24\nextrude cap from sk depth=20\nfillet cap r=3 edges=top continuity=g2',
    { strictBrep: true, checkRoundTrip: true },
  );
  assert.equal(g2SlotRt.ok, true, `G2 slot failed: ${g2SlotRt.errors.join('; ')}`);
  assert.ok((g2SlotRt.roundTripVolRelErr ?? 1) <= 1e-6);

  // 2. #5945: 3-face full_round (faces=[left, top, right] & faces=[front, top, back]) + geometry_refused diagnostic
  const expectedLtr = 40 * 12 * 24 - (12 * 6 - (Math.PI * 36) / 2) * 40;
  const expectedFtb = 40 * 12 * 24 - (40 * 20 - (Math.PI * 400) / 2) * 12;
  for (const [facesArg, expectedVol] of [
    ['[left, top, right]', expectedLtr],
    ['[right, top, left]', expectedLtr],
    ['[front, top, back]', expectedFtb],
  ] as const) {
    const src = `part rounded_tab:\n  box tab size=[40, 12, 24] at=[0, 0, 12]\n  full_round tab faces=${facesArg}`;
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `full_round faces=${facesArg} failed: ${v.errors.join('; ')}`);
    assert.ok(Math.abs(v.totalVolumeMm3 - expectedVol) < 1e-2, `faces=${facesArg} vol=${v.totalVolumeMm3}, expected=${expectedVol}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6);
  }
  const shortTabFail = compileBarocad('part bad_tab:\n  box tab size=[40, 12, 4] at=[0, 0, 2]\n  full_round tab faces=[left, top, right]');
  assert.equal(shortTabFail.ok, false);
  if (!shortTabFail.ok) {
    const diag = classifyBarocadError(shortTabFail.errors[0]);
    assert.equal(diag.kind, 'geometry_refused', `expected geometry_refused for FULL_ROUND_NOT_CLEAR, got ${diag.kind}`);
  }

  // 3. #5916: Injection-molding combo (rect r= -> extrude -> draft -> fillet edges=bottom -> shell open=top)
  const moldedSrc = [
    'part molded_enclosure:',
    '  sketch s_base on xy at=[0, 0, 0]:',
    '    rect w=96 h=64 r=10',
    '  extrude body from s_base depth=32',
    '  draft body angle=3 axis=z',
    '  fillet body r=3.0 edges=bottom',
    '  shell body t=2.6 open=top',
  ].join('\n');
  const moldedCompiled = compileBarocad(moldedSrc);
  assert.equal(moldedCompiled.ok, true, moldedCompiled.ok ? '' : moldedCompiled.errors.join('; '));
  if (moldedCompiled.ok) assert.equal(moldedCompiled.warnings.length, 0, `unexpected warnings: ${moldedCompiled.warnings.join('; ')}`);
  const moldedVerified = verifyBarocadScript(moldedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(moldedVerified.ok, true, `molded_enclosure failed: ${moldedVerified.errors.join('; ')}`);
  assert.ok((moldedVerified.roundTripVolRelErr ?? 1) <= 1e-6);

  // Pure cylinder draft + bottom fillet also works cleanly
  const cylDraftRt = verifyBarocadScript(
    'cylinder c r=20 h=30\ndraft c angle=3 axis=z\nfillet c r=2 edges=bottom',
    { strictBrep: true, checkRoundTrip: true },
  );
  assert.equal(cylDraftRt.ok, true, `cylinder draft failed: ${cylDraftRt.errors.join('; ')}`);
  assert.ok((cylDraftRt.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. #5915: cylinder axis=x|y chamfer & fillet edges=top|bottom match axial caps with exact volume parity to axis=z
  const vCylFull = Math.PI * 25 * 25 * 20;
  const vChamferCap = Math.PI * 2 * (25 * 25 - (25 * 25 + 25 * 23 + 23 * 23) / 3);
  const expectedOneCap = vCylFull - vChamferCap;
  const expectedTwoCaps = vCylFull - 2 * vChamferCap;
  for (const [axis, edges, expectedVol] of [
    ['z', ['top'], expectedOneCap],
    ['y', ['top'], expectedOneCap],
    ['y', ['bottom'], expectedOneCap],
    ['x', ['top'], expectedOneCap],
    ['x', ['top', 'bottom'], expectedTwoCaps],
  ] as const) {
    const src = [
      `cylinder c r=25 h=20 at=[0, 0, 0] axis=${axis}`,
      ...edges.map((ed) => `chamfer c d=2.0 edges=${ed}`),
    ].join('\n');
    const c = compileBarocad(src);
    assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
    if (c.ok) assert.equal(c.warnings.length, 0, `axis=${axis} edges=${edges.join(',')} warnings: ${c.warnings.join('; ')}`);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `axis=${axis} chamfer failed: ${v.errors.join('; ')}`);
    assert.ok(Math.abs(v.totalVolumeMm3 - expectedVol) < 1e-2, `axis=${axis} vol=${v.totalVolumeMm3}, expected=${expectedVol}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6);
  }
  const cylYFillet = verifyBarocadScript('cylinder c r=25 h=20 axis=y\nfillet c r=2.0 edges=top', { strictBrep: true, checkRoundTrip: true });
  assert.equal(cylYFillet.ok, true, cylYFillet.errors.join('; '));
  assert.ok(cylYFillet.totalVolumeMm3 < vCylFull - 100);
  assert.ok((cylYFillet.roundTripVolRelErr ?? 1) <= 1e-6);
});

test('#5955 loft and surface_loft resolve offset_plane, plane_along_path (general 3D frame), and twisted parallel construction planes cleanly', () => {
  const diagSrc = [
    'sketch spine on xz:',
    '  path [[0, 0], [30, 40]]',
    'plane_along_path p0 path=spine t=0',
    'plane_along_path p1 path=spine t=0.5',
    'plane_along_path p2 path=spine t=1',
    'sketch c0 on p0:',
    '  circle r=10',
    'sketch c1 on p1:',
    '  circle r=15',
    'sketch c2 on p2:',
    '  circle r=8',
    'loft diag_duct from [c0, c1, c2] smooth=true',
  ].join('\n');
  const twistedSrc = [
    'offset_plane p0 from=xy offset=0',
    'offset_plane p1 from=xy offset=30',
    'sketch c0 on p0:',
    '  rect w=24 h=12',
    'sketch c1 on p1 rot=45:',
    '  rect w=24 h=12',
    'loft twist_col from [c0, c1] smooth=false',
  ].join('\n');
  const cases: readonly [string, string][] = [
    [
      'offset_plane XY 3-section smooth loft',
      [
        'part off_loft:',
        '  offset_plane p0 from=xy offset=0',
        '  offset_plane p1 from=xy offset=25',
        '  offset_plane p2 from=xy offset=50',
        '  sketch c0 on p0:',
        '    circle r=10',
        '  sketch c1 on p1:',
        '    circle r=16',
        '  sketch c2 on p2:',
        '    circle r=12',
        '  loft duct from [c0, c1, c2] smooth=true',
      ].join('\n'),
    ],
    ['plane_along_path 3D diagonal straight path loft', diagSrc],
    ['twisted parallel construction planes loft', twistedSrc],
    [
      'surface_loft on offset_plane + thicken',
      [
        'offset_plane p0 from=xy offset=0',
        'offset_plane p1 from=xy offset=25',
        'offset_plane p2 from=xy offset=50',
        'sketch c0 on p0:',
        '  circle r=10',
        'sketch c1 on p1:',
        '  circle r=16',
        'sketch c2 on p2:',
        '  circle r=12',
        'surface_loft skin from [c0, c1, c2] smooth=true',
        'thicken skin t=2 dir=in as wall',
      ].join('\n'),
    ],
  ];

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5955 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1);
    assert.ok((res.totalVolumeMm3 ?? 0) > 5000);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5955 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }

  // Verify general 3D frame orientation along diagonal XZ spine [0,0,0] -> [30,0,40]
  const diagComp = compileBarocad(diagSrc, { strictBrep: true });
  assert.equal(diagComp.ok, true);
  if (diagComp.ok) {
    const b = diagComp.evalResult.bodies[0].mesh.bounds;
    assert.ok(b.max[0] > 32 && b.max[2] > 42, `expected diagonal loft to span X>32, Z>42; got max=${JSON.stringify(b.max)}`);
    assert.ok(b.min[0] < -5 && b.min[2] < -4, `expected diagonal base circle tilt; got min=${JSON.stringify(b.min)}`);
  }

  // Verify 45-degree twisted parallel construction plane rotates top 24x12 rect in-plane (maxY = (12+6)/sqrt(2) ~= 12.73 > 6)
  const twistComp = compileBarocad(twistedSrc, { strictBrep: true });
  assert.equal(twistComp.ok, true);
  if (twistComp.ok) {
    const b = twistComp.evalResult.bodies[0].mesh.bounds;
    const expectedRotHalf = (12 + 6) / Math.SQRT2;
    assert.ok(Math.abs(b.max[1] - expectedRotHalf) < 0.05, `expected rotated Y half-extent ~${expectedRotHalf.toFixed(2)}, got ${b.max[1]}`);
  }
});

test('#5934 rotated cylinder, cone, bellows, and slender box match full cap rims on edges=top and edges=bottom', () => {
  const src = [
    'cylinder lid r=34 h=15 rot=[0, 13, 0] at=[0, 0, 20]',
    'fillet lid r=2.5 edges=top',
    'cone cap r1=34 r2=24 h=30 rot=[0, 13, 0] at=[90, 0, 20]',
    'fillet cap r=2.0 edges=top',
    'bellows hop r_base=30 r_tip=30 ribs=4 length=40 amplitude=3 profile=round rot=[0, 13, 0] at=[180, 0, 20]',
    'fillet hop r=1.0 edges=top',
    'box slab size=[80, 30, 10] rot=[0, 13, 0] at=[0, 80, 20]',
    'chamfer slab d=1.5 edges=top',
    'cylinder bot_cyl r=20 h=15 rot=[25, -15, 0] at=[120, 80, 20]',
    'fillet bot_cyl r=2.0 edges=bottom',
  ].join('\n');
  const comp = compileBarocad(src);
  assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
  if (comp.ok && comp.evalResult?.ok) {
    assert.equal(comp.warnings.length, 0, `unexpected warnings: ${comp.warnings.join(' | ')}`);
    // Slender tilted box slab (80x30x10) with all 4 top edges chamfered at d=1.5 has exact volume 24000 - 243 = 23757 mm^3
    const slabVol = comp.evalResult.bodies[3].volume ?? 0;
    assert.ok(Math.abs(slabVol - 23757) < 1e-2, `expected all 4 tilted top edges chamfered (23757 mm^3), got ${slabVol}`);
  }
  const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(res.bodyCount, 5);
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);
});

test('#6024 & #6041: arc via= extrude + fillet r=4 edges=all round-trips with exact topology and box(20x20x10) fillet r=8 refuses symmetrically', () => {
  // 1. #6024 exact cradle pad repro: arc via= extrusion + fillet r=4 edges=all preserves exact face/edge/vertex topology & 0 vol drift
  const cradleSrc = [
    'sketch cradle_prof on yz:',
    '  move [-61, 167]',
    '  arc to=[61, 167] via=[0, 182.5]',
    '  line [61, 176]',
    '  arc to=[-61, 176] via=[0, 195]',
    '  close',
    'extrude hps_cradle from cradle_prof depth=32 symmetric=true',
    'fillet hps_cradle r=4 edges=all',
  ].join('\n');
  const rt = verifyBarocadRoundTripFixedPoint(cradleSrc);
  assert.equal(rt.ok, true, `#6024 fixed-point RT failed: ${rt.errors.join('; ')}`);
  const v = verifyBarocadScript(cradleSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, `#6024 verify failed: ${v.errors.join('; ')}`);
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtVolErr=${v.roundTripVolRelErr}`);

  // 2. #6041 whole-body fillet exceeding half box height (r=8 > h/2=5) skips symmetrically (never greedily fillets 3/12 edges)
  const overFillet = compileBarocad('box b2 size=[20, 20, 10] at=[0, 0, 5]\nfillet b2 r=8');
  assert.equal(overFillet.ok, true);
  if (overFillet.ok) {
    assert.equal(overFillet.evalResult.bodies[0].volume, 4000, 'whole-body RADIUS_EXCEEDS_FACE must keep symmetrical un-carved box');
    assert.ok(overFillet.warnings.some((w) => /skipped fillet on "b2".*\[RADIUS_EXCEEDS_FACE\].*max radius 5 mm/i.test(w)));
    assert.equal(overFillet.warnings.some((w) => /partially applied/i.test(w)), false);
    const diag = overFillet.warningDiagnostics?.[0];
    assert.equal(diag?.kind, 'geometry_refused');
    assert.equal(diag?.remediation?.action, 'adjust_value');
    assert.equal(diag?.remediation?.suggestedValue, 4.5);
  }
});

test('#6067, #6043, #6053: planar split gap=, transform pivot=center/[px,py,pz], and closed-spline extrusion chamfer smooth-seam filtering', () => {
  // 1. #6067: Planar split keep=both gap=<mm> across plane=xz, plane=xy, and tilted normal=[1,1,0]
  const splitXzSrc = [
    'box blk size=[40, 20, 10] at=[0, 0, 5]',
    'split blk plane=xz at=0 keep=both gap=0.9 as [half_pos, half_neg]',
  ].join('\n');
  const cSplitXz = compileBarocad(splitXzSrc);
  assert.equal(cSplitXz.ok, true, `#6067 plane=xz gap=0.9 failed: ${cSplitXz.ok ? '' : cSplitXz.errors.join('; ')}`);
  if (cSplitXz.ok) {
    assert.equal(cSplitXz.evalResult.bodies.length, 2);
    // Exact volume: each half is 40 * (10 - 0.45) * 10 = 3820 mm^3 -> total 7640 mm^3
    const totalVol = cSplitXz.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(totalVol - 7640) < 1e-3, `expected exact planar gap volume 7640 mm^3, got ${totalVol}`);
    const clr = analyzeBarocadAssemblyClearance(cSplitXz);
    assert.equal(clr.hasInterference, false);
    assert.equal(clr.totalInterferenceVolumeMm3, 0);
    assert.ok(clr.minClearanceMm !== null && Math.abs(clr.minClearanceMm - 0.9) < 1e-3, `expected 0.9 mm gap, got ${clr.minClearanceMm}`);
  }
  const rtSplitXz = verifyBarocadScript(splitXzSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtSplitXz.ok, true, `#6067 plane=xz RT failed: ${rtSplitXz.errors.join('; ')}`);
  assert.ok((rtSplitXz.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Planar split gap= with single alias (`as halves` -> halves_pos / halves_neg + paint_face side=) & tilted normal
  const splitNormSrc = [
    'box cube size=[30, 30, 10] at=[0, 0, 5]',
    'split cube normal=[1, 1, 0] at=0 keep=both gap=2.0 as halves',
    'paint_face halves_pos face=top color="#ef4444"',
    'paint_face halves_neg face=top color="#3b82f6"',
  ].join('\n');
  const cSplitNorm = compileBarocad(splitNormSrc);
  assert.equal(cSplitNorm.ok, true, `#6067 normal gap=2.0 failed: ${cSplitNorm.ok ? '' : cSplitNorm.errors.join('; ')}`);
  if (cSplitNorm.ok) {
    const clr = analyzeBarocadAssemblyClearance(cSplitNorm);
    assert.equal(clr.hasInterference, false);
    assert.ok(clr.minClearanceMm !== null && Math.abs(clr.minClearanceMm - 2.0) < 2e-2, `expected 2.0 mm gap, got ${clr.minClearanceMm}`);
  }
  const rtSplitNorm = verifyBarocadScript(splitNormSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtSplitNorm.ok, true, `#6067 normal RT failed: ${rtSplitNorm.errors.join('; ')}`);
  assert.ok((rtSplitNorm.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 2. #6043: transform pivot=center and pivot=[px,py,pz] rotate off-origin bodies in place (0 mm centroid drift)
  const pivotCenterSrc = [
    'box lug size=[10, 6, 4] at=[15, 25, 10]',
    'transform lug rot=[0, -14, 0] pivot=center',
  ].join('\n');
  const cPivotCenter = compileBarocad(pivotCenterSrc);
  assert.equal(cPivotCenter.ok, true, `#6043 pivot=center failed: ${cPivotCenter.ok ? '' : cPivotCenter.errors.join('; ')}`);
  if (cPivotCenter.ok) {
    const c = cPivotCenter.evalResult.bodies[0].centroid!;
    assert.ok(Math.hypot(c[0] - 15, c[1] - 25, c[2] - 10) < 1e-4, `pivot=center drifted centroid: ${JSON.stringify(c)}`);
    assert.ok(Math.abs((cPivotCenter.evalResult.bodies[0].volume ?? 0) - 240) < 1e-4);
  }
  const rtPivotCenter = verifyBarocadScript(pivotCenterSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtPivotCenter.ok, true, `#6043 pivot=center RT failed: ${rtPivotCenter.errors.join('; ')}`);
  assert.ok((rtPivotCenter.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Explicit pivot=[px,py,pz] combined with at=[dx,dy,dz] + default pivot=origin backward compatibility
  const pivotPointSrc = [
    'box b1 size=[4, 4, 4] at=[20, 0, 0]',
    'transform b1 rot=[0, 0, 90] pivot=[10, 0, 0] at=[5, 0, 0]',
    'box b2 size=[4, 4, 4] at=[20, 0, 0]',
    'transform b2 rot=[0, 0, 90]',
  ].join('\n');
  const cPivotPt = compileBarocad(pivotPointSrc);
  assert.equal(cPivotPt.ok, true, `#6043 pivot=[10,0,0] failed: ${cPivotPt.ok ? '' : cPivotPt.errors.join('; ')}`);
  if (cPivotPt.ok) {
    // b1 center [20,0,0] rotated +90 deg about [10,0,0] -> [10,10,0], then shifted +[5,0,0] -> [15,10,0]
    const c1 = cPivotPt.evalResult.bodies[0].centroid!;
    assert.ok(Math.hypot(c1[0] - 15, c1[1] - 10, c1[2] - 0) < 1e-4, `pivot=[10,0,0] centroid=${JSON.stringify(c1)}`);
    // b2 default pivot=origin rotates [20,0,0] +90 deg -> [0,20,0]
    const c2 = cPivotPt.evalResult.bodies[1].centroid!;
    assert.ok(Math.hypot(c2[0] - 0, c2[1] - 20, c2[2] - 0) < 1e-4, `default origin centroid=${JSON.stringify(c2)}`);
  }

  // Critic R1 regression: transform pivot=center on split keep=both halves passes target.side so hp/hn rotate in place
  const splitPivotSrc = [
    'box blk size=[40, 20, 10] at=[0, 0, 5]',
    'split blk plane=yz at=0 keep=both as [hp, hn]',
    'transform hp rot=[0, 0, 90] pivot=center',
    'transform hn rot=[0, 0, -90] pivot=center',
  ].join('\n');
  const cSplitPivot = compileBarocad(splitPivotSrc);
  assert.equal(cSplitPivot.ok, true, `#6043 split-half pivot=center failed: ${cSplitPivot.ok ? '' : cSplitPivot.errors.join('; ')}`);
  if (cSplitPivot.ok) {
    const byName = new Map(cSplitPivot.evalResult.bodies.map((b) => [cSplitPivot.doc.bodies?.[b.key]?.name, b]));
    const hpC = byName.get('hp')!.centroid!;
    const hnC = byName.get('hn')!.centroid!;
    assert.ok(Math.hypot(hpC[0] - 10, hpC[1] - 0, hpC[2] - 5) < 1e-4, `hp pivot=center drifted: ${JSON.stringify(hpC)}`);
    assert.ok(Math.hypot(hnC[0] - -10, hnC[1] - 0, hnC[2] - 5) < 1e-4, `hn pivot=center drifted: ${JSON.stringify(hnC)}`);
  }
  const rtSplitPivot = verifyBarocadScript(splitPivotSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtSplitPivot.ok, true, `#6043 split-half pivot=center RT failed: ${rtSplitPivot.errors.join('; ')}`);
  assert.ok((rtSplitPivot.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 3. #6053: Closed-spline extrusion chamfer edges=all filters smooth (< 2 deg) tangent seam edge cleanly
  const watchLugSrc = [
    'sketch lug_sk on xy:',
    '  spline [[0, -6], [10, -5], [16, -2.5], [16, 2.5], [10, 5], [0, 6], [-4, 3], [-4, -3]] closed=true',
    'extrude watch_lug from lug_sk h=8',
    'chamfer watch_lug d=0.5 edges=all',
  ].join('\n');
  const cLug = compileBarocad(watchLugSrc);
  assert.equal(cLug.ok, true, `#6053 watch_lug failed: ${cLug.ok ? '' : cLug.errors.join('; ')}`);
  if (cLug.ok) {
    assert.equal(cLug.warnings.length, 0, `#6053 unexpected warnings: ${cLug.warnings.join(' | ')}`);
    const brep = partBreps(cLug.doc)[0].brep;
    assert.equal(checkBrep(brep, { strict: true }).valid, true);
    assert.equal(brep.shells.filter((s) => !s.closed).length, 0);
  }
  const rtLug = verifyBarocadScript(watchLugSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtLug.ok, true, `#6053 watch_lug RT failed: ${rtLug.errors.join('; ')}`);
  assert.ok((rtLug.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#5872: rotated body edges=top|bottom|vertical and 180-deg half-revolve shell edges=top apply cleanly with zero warnings and lossless round-trip', () => {
  // 1. Rotated box: edges=top, bottom, and vertical all resolve in the body local frame with exact closed-form volume
  const rotCases: readonly (readonly [string, string, number])[] = [
    ['chamfer top', 'box tilted size=[40, 30, 20] rot=[30, 15, 0] at=[0, 0, 25]\nchamfer tilted d=2.0 edges=top', 24_000 - 2 * (40 + 30) * 2 + 4 * (8 / 3)],
    ['chamfer bottom', 'box tilted size=[40, 30, 20] rot=[30, 15, 0] at=[0, 0, 25]\nchamfer tilted d=2.0 edges=bottom', 24_000 - 2 * (40 + 30) * 2 + 4 * (8 / 3)],
    ['chamfer vertical', 'box tilted size=[40, 30, 20] rot=[30, 15, 0] at=[0, 0, 25]\nchamfer tilted d=2.0 edges=vertical', 24_000 - 4 * (0.5 * 2 * 2 * 20)],
    ['fillet vertical', 'box tilted size=[40, 30, 20] rot=[30, 15, 0] at=[0, 0, 25]\nfillet tilted r=2.0 edges=vertical', 24_000 - 4 * (4 - Math.PI) * 20],
  ];
  for (const [label, src, expectedVol] of rotCases) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `#5872 [${label}] failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (c.ok) {
      assert.deepEqual(c.warnings, [], `#5872 [${label}] unexpected warnings: ${c.warnings.join(' | ')}`);
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5872 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok(Math.abs((v.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol <= 1e-4, `#5872 [${label}] vol=${v.totalVolumeMm3} expected=${expectedVol}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5872 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }

  // 2. 180-deg half-revolve dome + shell open=bottom + fillet edges=top selects horizontal top shoulder rim (0 warnings)
  const halfRevolveSrc = [
    'sketch prof on xz:',
    '  polygon [[0, 0], [28, 0], [28, 18], [20, 32], [0, 36]]',
    'revolve shell_half from prof axis=z angle=180',
    'shell shell_half t=2.5 open=bottom',
    'fillet shell_half r=1.2 edges=top',
  ].join('\n');
  const cHalf = compileBarocad(halfRevolveSrc);
  assert.equal(cHalf.ok, true, `#5872 half-revolve failed: ${cHalf.ok ? '' : cHalf.errors.join('; ')}`);
  if (cHalf.ok) {
    assert.deepEqual(cHalf.warnings, [], `#5872 half-revolve unexpected warnings: ${cHalf.warnings.join(' | ')}`);
  }
  const vHalf = verifyBarocadScript(halfRevolveSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vHalf.ok, true, `#5872 half-revolve verify failed: ${vHalf.errors.join('; ')}`);
  assert.equal(vHalf.bodyCount, 1);
  assert.ok((vHalf.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5872 half-revolve rtErr=${vHalf.roundTripVolRelErr}`);
});

test('#6118: fillet and chamfer edges=front|back|left|right resolve directional planar loops on axis-aligned and rotated bodies with byte-identical round-trip', () => {
  const chamferVol = (w: number, d: number, h: number, c: number, perim: number) => w * d * h - 0.5 * c * c * perim + 4 * ((c * c * c) / 3);
  const cases: readonly (readonly [string, string, number, RegExp])[] = [
    ['fillet front (+X cheek outer face)', 'box cheek size=[18, 40, 30] at=[50, 0, 15]\nfillet cheek r=2 edges=front', 21482.89, /\bfillet cheek r=2 edges=front\b/],
    ['fillet back (-X)', 'box cheek size=[18, 40, 30] at=[50, 0, 15]\nfillet cheek r=2 edges=back', 21482.89, /\bfillet cheek r=2 edges=back\b/],
    ['fillet left (+Y)', 'box cheek size=[18, 40, 30] at=[50, 0, 15]\nfillet cheek r=2 edges=left', 21520.66, /\bfillet cheek r=2 edges=left\b/],
    ['fillet right (-Y)', 'box cheek size=[18, 40, 30] at=[50, 0, 15]\nfillet cheek r=2 edges=right', 21520.66, /\bfillet cheek r=2 edges=right\b/],
    ['chamfer front (+X)', 'box cheek size=[18, 40, 30] at=[50, 0, 15]\nchamfer cheek d=2 edges=front', chamferVol(18, 40, 30, 2, 2 * (40 + 30)), /\bchamfer cheek d=2 edges=front\b/],
    ['chamfer back (-X)', 'box cheek size=[18, 40, 30] at=[50, 0, 15]\nchamfer cheek d=2 edges=back', chamferVol(18, 40, 30, 2, 2 * (40 + 30)), /\bchamfer cheek d=2 edges=back\b/],
    ['chamfer left (+Y)', 'box cheek size=[18, 40, 30] at=[50, 0, 15]\nchamfer cheek d=2 edges=left', chamferVol(18, 40, 30, 2, 2 * (18 + 30)), /\bchamfer cheek d=2 edges=left\b/],
    ['chamfer right (-Y)', 'box cheek size=[18, 40, 30] at=[50, 0, 15]\nchamfer cheek d=2 edges=right', chamferVol(18, 40, 30, 2, 2 * (18 + 30)), /\bchamfer cheek d=2 edges=right\b/],
    ['rotated fillet front', 'box cheek size=[18, 40, 30] rot=[0, 0, 25] at=[50, 0, 15]\nfillet cheek r=2 edges=front', 21482.89, /\bfillet cheek r=2 edges=front\b/],
    ['rotated chamfer left', 'box cheek size=[18, 40, 30] rot=[15, 10, 0] at=[0, 0, 20]\nchamfer cheek d=2 edges=left', chamferVol(18, 40, 30, 2, 2 * (18 + 30)), /\bchamfer cheek d=2 edges=left\b/],
  ];
  for (const [label, src, expectedVol, decRe] of cases) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `#6118 [${label}] compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) continue;
    assert.deepEqual(c.warnings, [], `#6118 [${label}] unexpected warnings: ${c.warnings.join(' | ')}`);
    const d1 = decompileStudioDocToBarocad(c.doc);
    assert.match(d1, decRe, `#6118 [${label}] decompiled text:\n${d1}`);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true);
    if (c2.ok) assert.equal(decompileStudioDocToBarocad(c2.doc), d1, `#6118 [${label}] double RT must be byte-identical`);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6118 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok(Math.abs((v.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol <= 1e-4, `#6118 [${label}] vol=${v.totalVolumeMm3} expected=${expectedVol}`);
    assert.equal(v.roundTripVolRelErr, 0, `#6118 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#6082: precision edge selectors (near, overrun recovery, pair/between, pocket_rim, horizontal, let edge sets) and asymmetric chamfer (d1/d2/angle/along) with strict B-Rep & lossless RT', () => {
  // 1. edges=near(...) multi-point exact match + parametric expressions
  const nearExactSrc = [
    'param w = 40',
    'param h = 20',
    'box housing size=[w, w, h] at=[0, 0, h / 2]',
    'fillet housing r=2.0 edges=near([w / 2, 0, h], [-w / 2, 0, h])',
  ].join('\n');
  const nearExactV = verifyBarocadScript(nearExactSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(nearExactV.ok, true, `near exact verify failed: ${nearExactV.errors.join('; ')}`);
  const expectedTwoFilletVol = 40 * 40 * 20 - 2 * (4 - Math.PI) * 40;
  assert.ok(
    Math.abs((nearExactV.totalVolumeMm3 ?? 0) - expectedTwoFilletVol) < 1e-2,
    `near exact vol=${nearExactV.totalVolumeMm3} expected=${expectedTwoFilletVol}`,
  );
  assert.equal(nearExactV.roundTripVolRelErr, 0);

  // 2. edges=near(...) exact analytic NURBS curved-edge match on large R=50 cylinder (beats 0.098 mm mesh chord sag)
  const cx = 50 * Math.cos(0.37);
  const cy = 50 * Math.sin(0.37);
  const nearCurvedSrc = [
    'cylinder drum r=50 h=20 at=[0, 0, 10]',
    `chamfer drum d=1.5 edges=near([${cx.toFixed(6)}, ${cy.toFixed(6)}, 20])`,
  ].join('\n');
  const nearCurvedV = verifyBarocadScript(nearCurvedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(nearCurvedV.ok, true, `near curved verify failed: ${nearCurvedV.errors.join('; ')}`);
  assert.equal(nearCurvedV.roundTripVolRelErr, 0);

  // 3. edges=near(...) 1.0 mm linear sharp-edge overrun recovery (axis-aligned & rotated SE(3))
  const overrunSrc = [
    'box housing size=[40, 40, 20] at=[0, 0, 10]',
    'fillet housing r=2.0 edges=near([20, 20.5, 20])',
  ].join('\n');
  const overrunC = compileBarocad(overrunSrc);
  assert.equal(overrunC.ok, true, overrunC.ok ? '' : overrunC.errors.join('; '));
  if (overrunC.ok) {
    assert.equal(overrunC.warnings.length, 1);
    assert.match(overrunC.warnings[0], /Line 2, Col \d+ \(2:\d+\):.*0\.500 mm <= 1\.0 mm; recommended midpoint \[20, 0, 20\]/);
    assert.equal(overrunC.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }
  const overrunV = verifyBarocadScript(overrunSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(overrunV.ok, true, `overrun verify failed: ${overrunV.errors.join('; ')}`);
  assert.equal(overrunV.roundTripVolRelErr, 0);

  // SE(3) rotated box 0.6 mm linear overrun along rotated +X/+Z edge
  const rad = (30 * Math.PI) / 180;
  const rx = 20 * Math.cos(rad) - 20.6 * Math.sin(rad);
  const ry = 20 * Math.sin(rad) + 20.6 * Math.cos(rad);
  const rotOverrunSrc = [
    'box housing size=[40, 40, 20] rot=[0, 0, 30] at=[0, 0, 10]',
    `fillet housing r=1.5 edges=near([${rx.toFixed(6)}, ${ry.toFixed(6)}, 20])`,
  ].join('\n');
  const rotOverrunC = compileBarocad(rotOverrunSrc);
  assert.equal(rotOverrunC.ok, true, rotOverrunC.ok ? '' : rotOverrunC.errors.join('; '));
  if (rotOverrunC.ok) {
    assert.equal(rotOverrunC.warnings.length, 1);
    assert.match(rotOverrunC.warnings[0], /0\.600 mm <= 1\.0 mm/);
  }

  // 4. edges=pair(featureA, featureB) & edges=between(faceA, faceB)
  const pairBossSrc = [
    'box body_main size=[40, 40, 10] at=[0, 0, 5]',
    'cylinder boss_a r=8 h=12 at=[0, 0, 10]',
    'union body_main boss_a as housing',
    'fillet housing r=1.5 edges=pair(body_main, boss_a)',
  ].join('\n');
  const pairBossV = verifyBarocadScript(pairBossSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pairBossV.ok, true, `pair(body_main, boss_a) failed: ${pairBossV.errors.join('; ')}`);
  assert.ok((pairBossV.totalVolumeMm3 ?? 0) > 40 * 40 * 10 + Math.PI * 64 * 6, 'concave junction fillet must add material');
  assert.equal(pairBossV.roundTripVolRelErr, 0);

  const betweenSrc = [
    'box housing size=[40, 40, 20] at=[0, 0, 10]',
    'chamfer housing d=2.0 edges=between(top, front)',
  ].join('\n');
  const betweenV = verifyBarocadScript(betweenSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(betweenV.ok, true, `between(top, front) failed: ${betweenV.errors.join('; ')}`);
  assert.ok(Math.abs((betweenV.totalVolumeMm3 ?? 0) - (32000 - 0.5 * 2 * 2 * 40)) < 1e-4);
  assert.equal(betweenV.roundTripVolRelErr, 0);

  // 5. edges=pocket_rim(cut_1) on blind pocket & through-bore (excludes pocket floor)
  const blindPocketSrc = [
    'box housing size=[60, 40, 20] at=[0, 0, 10]',
    'box cut_1 size=[24, 16, 10] at=[0, 0, 15]',
    'subtract housing cut_1',
    'fillet housing r=1.5 edges=pocket_rim(cut_1)',
  ].join('\n');
  const blindPocketV = verifyBarocadScript(blindPocketSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(blindPocketV.ok, true, `pocket_rim blind failed: ${blindPocketV.errors.join('; ')}`);
  const basePocketVol = 60 * 40 * 20 - 24 * 16 * 10; // 44160
  // Filleting convex rim removes material (< basePocketVol); floor edges would have added material.
  assert.ok((blindPocketV.totalVolumeMm3 ?? 0) < basePocketVol - 30, `expected rim fillet removal, got ${blindPocketV.totalVolumeMm3}`);
  assert.equal(blindPocketV.roundTripVolRelErr, 0);

  const throughBoreSrc = [
    'box housing size=[60, 40, 20] at=[0, 0, 10]',
    'cylinder bore_cut r=6 h=30 at=[0, 0, -5]',
    'subtract housing bore_cut',
    'chamfer housing d=1.0 edges=pocket_rim(bore_cut)',
  ].join('\n');
  const throughBoreV = verifyBarocadScript(throughBoreSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(throughBoreV.ok, true, `pocket_rim through-bore failed: ${throughBoreV.errors.join('; ')}`);
  assert.equal(throughBoreV.roundTripVolRelErr, 0);

  // 6. edges=horizontal & edges=horizontal(flange)
  const horizAllSrc = [
    'box housing size=[40, 30, 20] at=[0, 0, 10]',
    'chamfer housing d=1.0 edges=horizontal',
  ].join('\n');
  const horizAllC = compileBarocad(horizAllSrc);
  assert.equal(horizAllC.ok, true);
  if (horizAllC.ok) {
    assert.match(decompileStudioDocToBarocad(horizAllC.doc), /\bchamfer housing d=1 edges=horizontal\b/);
  }
  const horizAllV = verifyBarocadScript(horizAllSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(horizAllV.ok, true, `horizontal failed: ${horizAllV.errors.join('; ')}`);
  const expectedHorizBoxVol = 24000 - 2 * (0.5 * 1 * 1 * 140 - 4 / 3);
  assert.ok(Math.abs((horizAllV.totalVolumeMm3 ?? 0) - expectedHorizBoxVol) < 1e-3);
  assert.equal(horizAllV.roundTripVolRelErr, 0);

  const horizFlangeSrc = [
    'box body_main size=[40, 40, 10] at=[0, 0, 5]',
    'box flange size=[20, 20, 10] at=[0, 0, 15]',
    'union body_main flange',
    'chamfer body_main d=1.0 edges=horizontal(flange)',
  ].join('\n');
  const horizFlangeV = verifyBarocadScript(horizFlangeSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(horizFlangeV.ok, true, `horizontal(flange) failed: ${horizFlangeV.errors.join('; ')}`);
  assert.ok(Math.abs((horizFlangeV.totalVolumeMm3 ?? 0) - (20000 + 8 / 3)) < 1e-3);
  assert.equal(horizFlangeV.roundTripVolRelErr, 0);

  // 7. Reusable let edge-set bindings (+ union, - set difference, top-level & inside part:)
  const letEdgeSetSrc = [
    'let top_set = edges(top)',
    'let partial_top = top_set - edges(near([20, 0, 10]))',
    'let combo = partial_top + edges(near([20, 15, 5]))',
    'part bracket:',
    '  box base size=[40, 30, 10] at=[0, 0, 5]',
    '  fillet base r=1.5 edges=combo',
    'place bracket as b1',
  ].join('\n');
  const letEdgeSetV = verifyBarocadScript(letEdgeSetSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(letEdgeSetV.ok, true, `let edge-set binding failed: ${letEdgeSetV.errors.join('; ')}`);
  assert.equal(letEdgeSetV.roundTripVolRelErr, 0);

  // 8. Asymmetric 2-distance (d1, d2, along) & distance-angle (d, angle, along) chamfer with exact leg orientation & byte-identical RT
  const asymTopSrc = [
    'box plate size=[40, 30, 10] at=[0, 0, 5]',
    'chamfer plate d1=1.0 d2=3.0 along=top edges=top',
  ].join('\n');
  const asymTopC = compileBarocad(asymTopSrc);
  assert.equal(asymTopC.ok, true, asymTopC.ok ? '' : asymTopC.errors.join('; '));
  if (asymTopC.ok) {
    const d1Txt = decompileStudioDocToBarocad(asymTopC.doc);
    assert.match(d1Txt, /\bchamfer plate d1=1 d2=3 flip=true edges=top\b/);
    const c2 = compileBarocad(d1Txt);
    assert.equal(c2.ok, true);
    if (c2.ok) assert.equal(decompileStudioDocToBarocad(c2.doc), d1Txt, 'asymmetric chamfer double RT must be byte-identical');
  }
  const asymTopV = verifyBarocadScript(asymTopSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(asymTopV.ok, true, `asym chamfer along=top failed: ${asymTopV.errors.join('; ')}`);
  // Closed-form: V = 12000 - 0.5*d1*d2*140 + 4*(d1^2*d2/3) = 11794.0 (flipped would be 11802.0)
  assert.ok(Math.abs((asymTopV.totalVolumeMm3 ?? 0) - 11794.0) < 1e-3, `vol=${asymTopV.totalVolumeMm3} expected=11794`);
  assert.equal(asymTopV.roundTripVolRelErr, 0);

  // Verify along=top vs along=front swap actual bevel leg lengths on vertices
  const cAlongTop = compileBarocad('box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d1=1.0 d2=3.0 along=top edges=between(top, front)');
  const cAlongFront = compileBarocad('box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d1=1.0 d2=3.0 along=front edges=between(top, front)');
  assert.equal(cAlongTop.ok, true);
  assert.equal(cAlongFront.ok, true);
  if (cAlongTop.ok && cAlongFront.ok) {
    const bTop = partBreps(cAlongTop.doc)[0].brep;
    const bFront = partBreps(cAlongFront.doc)[0].brep;
    assert.equal(checkBrep(bTop, { strict: true }).valid, true);
    assert.equal(checkBrep(bFront, { strict: true }).valid, true);
    const maxXTop = Math.max(...bTop.vertices.filter((v) => Math.abs(v.point[2] - 10) < 1e-4).map((v) => v.point[0]));
    const maxZFront = Math.max(...bTop.vertices.filter((v) => Math.abs(v.point[0] - 20) < 1e-4).map((v) => v.point[2]));
    assert.ok(Math.abs(maxXTop - 19) < 1e-4 && Math.abs(maxZFront - 7) < 1e-4, `along=top got (${maxXTop}, ${maxZFront})`);
    const maxXTop2 = Math.max(...bFront.vertices.filter((v) => Math.abs(v.point[2] - 10) < 1e-4).map((v) => v.point[0]));
    const maxZFront2 = Math.max(...bFront.vertices.filter((v) => Math.abs(v.point[0] - 20) < 1e-4).map((v) => v.point[2]));
    assert.ok(Math.abs(maxXTop2 - 17) < 1e-4 && Math.abs(maxZFront2 - 9) < 1e-4, `along=front got (${maxXTop2}, ${maxZFront2})`);
  }

  // Distance + angle chamfer
  const angleChamferSrc = [
    'box plate size=[40, 30, 10] at=[0, 0, 5]',
    'chamfer plate d=2.0 angle=30 along=top edges=top',
  ].join('\n');
  const angleChamferV = verifyBarocadScript(angleChamferSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(angleChamferV.ok, true, `angle chamfer failed: ${angleChamferV.errors.join('; ')}`);
  const dB = 2 / Math.sqrt(3);
  const expectedAngleVol = 12000 - 0.5 * 2 * dB * 140 + 4 * ((4 * dB) / 3);
  assert.ok(Math.abs((angleChamferV.totalVolumeMm3 ?? 0) - expectedAngleVol) < 1e-3);
  assert.equal(angleChamferV.roundTripVolRelErr, 0);

  // Issue #6082 outer asymmetric chamfer syntax
  const asymOuterV = verifyBarocadScript(
    'box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d1=1.0 d2=2.0 along=top edges=outer',
    { strictBrep: true, checkRoundTrip: true },
  );
  assert.equal(asymOuterV.ok, true, `asym outer failed: ${asymOuterV.errors.join('; ')}`);
  assert.equal(asymOuterV.roundTripVolRelErr, 0);
});

test('#6146: composite XZ bezier+line extruded C-handles fillet 100% of edges=left and edges=right with zero [CONTACT_LEAVES_FACE] skips', () => {
  const cases: readonly [string, string][] = [
    [
      '10-edge walnut C-handle with subtle 7.6deg convex & 6.3deg reflex G0 bezier+line junctions',
      [
        'sketch s_hnd on xz:',
        '  move [55, 168]',
        '  line [78, 168]',
        '  bezier c1=[108, 168] c2=[118, 145] to=[118, 112]',
        '  bezier c1=[118, 78] c2=[108, 52] to=[78, 48]',
        '  line [55, 48]',
        '  line [55, 62]',
        '  line [76, 62]',
        '  bezier c1=[94, 64] c2=[102, 82] to=[102, 112]',
        '  bezier c1=[102, 140] c2=[94, 154] to=[76, 154]',
        '  line [55, 154]',
        '  close',
        'extrude hnd from s_hnd depth=14 at=[0, -7, 0]',
        'fillet hnd r=4.6 edges=left',
        'fillet hnd r=4.6 edges=right',
      ].join('\n'),
    ],
    [
      '10-edge depth=12 C-handle with mixed G0 bezier-bezier + bezier-line junctions',
      [
        'sketch s_hnd on xz:',
        '  move [52, 170]',
        '  line [72, 170]',
        '  bezier c1=[95, 172] c2=[115, 150] to=[116, 115]',
        '  bezier c1=[117, 80] c2=[102, 54] to=[74, 48]',
        '  line [52, 48]',
        '  line [52, 62]',
        '  line [72, 62]',
        '  bezier c1=[90, 64] c2=[100, 86] to=[100, 112]',
        '  bezier c1=[100, 138] c2=[90, 154] to=[72, 156]',
        '  line [52, 156]',
        '  close',
        'extrude hnd from s_hnd depth=12 at=[0, -6, 0]',
        'fillet hnd r=4.6 edges=left',
        'fillet hnd r=4.6 edges=right',
      ].join('\n'),
    ],
    [
      '6-edge C-handle with G1 bezier-bezier seams & sharp G0 bezier-line corners',
      [
        'sketch s_hnd on xz:',
        '  move [55, 168]',
        '  bezier c1=[98, 172] c2=[122, 148] to=[122, 110]',
        '  bezier c1=[122, 72] c2=[98, 48] to=[55, 52]',
        '  line [55, 66]',
        '  bezier c1=[88, 63] c2=[106, 82] to=[106, 110]',
        '  bezier c1=[106, 138] c2=[88, 157] to=[55, 154]',
        '  close',
        'extrude hnd from s_hnd depth=14 at=[0, -7, 0]',
        'fillet hnd r=4.6 edges=left',
        'fillet hnd r=4.6 edges=right',
      ].join('\n'),
    ],
  ];

  for (const [label, src] of cases) {
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true, `#6146 [${label}] compile failed: ${compiled.ok ? '' : compiled.errors.join('; ')}`);
    if (compiled.ok) {
      assert.equal(compiled.warnings.length, 0, `#6146 [${label}] unexpected warnings: ${compiled.warnings.join('; ')}`);
      const b = partBreps(compiled.doc)[0].brep;
      assert.equal(checkBrep(b, { strict: true }).valid, true, `#6146 [${label}] strict B-Rep invalid`);
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6146 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.equal(v.roundTripVolRelErr, 0, `#6146 [${label}] round-trip drift: ${v.roundTripVolRelErr}`);
  }
});

test('#6221: mixed-point closed spline loft + fillet compiles without APPROX_TOLERANCE_NOT_MET skip and chains with shell cleanly', () => {
  const mixedLoftFilletSrc = [
    'sketch s0 on yz at=[-30,0,0]:',
    '  spline [[-14,0],[0,0],[14,0],[12,18],[-12,18]] closed=true',
    'sketch s1 on yz at=[0,0,0]:',
    '  spline [[-20,0],[-8,0],[8,0],[20,0],[18,24],[0,28],[-18,24]] closed=true',
    'sketch s2 on yz at=[30,0,0]:',
    '  spline [[-12,0],[0,0],[12,0],[10,16],[-10,16]] closed=true',
    'loft hull from [s0,s1,s2] smooth=true',
    'fillet hull r=1.5 edges=top',
  ].join('\n');

  const compiled = compileBarocad(mixedLoftFilletSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  assert.equal(
    compiled.warnings.some((w) => /APPROX_TOLERANCE_NOT_MET|skipped fillet/i.test(w)),
    false,
    `expected zero skipped-fillet warnings, got: ${compiled.warnings.join('; ')}`,
  );
  const brep = partBreps(compiled.doc)[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  assert.equal(brep.faces.length, 52);

  const verified = verifyBarocadScript(mixedLoftFilletSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(verified.ok, true, verified.errors.join('; '));
  assert.ok((verified.roundTripVolRelErr ?? 1) <= 1e-6, `round-trip drift ${verified.roundTripVolRelErr}`);

  // Valid loft -> shell -> fillet chain on 6->12->8 mixed-point spline loft
  const shellThenFilletSrc = [
    'sketch s1 on xy at=[0, 0, 0]:',
    '  spline [[20,0],[10,12.12],[-10,12.12],[-20,0],[-10,-12.12],[10,-12.12]] closed=true',
    'sketch s2 on xy at=[0, 0, 25]:',
    '  spline [[28,0],[24.25,11],[14,19.05],[0,22],[-14,19.05],[-24.25,11],[-28,0],[-24.25,-11],[-14,-19.05],[0,-22],[14,-19.05],[24.25,-11]] closed=true',
    'sketch s3 on xy at=[0, 0, 50]:',
    '  spline [[18,0],[12.73,9.19],[0,13],[-12.73,9.19],[-18,0],[-12.73,-9.19],[0,-13],[12.73,-9.19]] closed=true',
    'loft vessel from [s1, s2, s3] smooth=true',
    'shell vessel t=3 open=top',
    'fillet vessel r=1.0 edges=bottom',
  ].join('\n');
  const shCompiled = compileBarocad(shellThenFilletSrc);
  assert.equal(shCompiled.ok, true, shCompiled.ok ? '' : shCompiled.errors.join('; '));
  if (shCompiled.ok) {
    assert.equal(shCompiled.warnings.length, 0, shCompiled.warnings.join('; '));
    const shBrep = partBreps(shCompiled.doc)[0].brep;
    assert.equal(checkBrep(shBrep, { strict: true }).valid, true);
  }
});

test('#6231 & #6232: tapered rounded-rect loft bottom fillet + shell converges without skipped blends and mixed-spline loft->fillet->shell stays fast', () => {
  // #6231 exact repro: tapered rounded-rect loft smooth=true + fillet r=3 edges=bottom + shell t=2.5 open=top
  const repro6231 = [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  rect w=50 h=30 r=4',
    'sketch s1 on xy at=[0, 0, 35]:',
    '  rect w=36 h=22 r=6',
    'loft body from [s0, s1] smooth=true',
    'fillet body r=3 edges=bottom',
    'shell body t=2.5 open=top',
  ].join('\n');
  const t0 = performance.now();
  const c6231 = compileBarocad(repro6231);
  const ms6231 = performance.now() - t0;
  assert.equal(c6231.ok, true, c6231.ok ? '' : c6231.errors.join('; '));
  if (!c6231.ok) return;
  assert.equal(
    c6231.warnings.some((w) => /APPROX_TOLERANCE_NOT_MET|skipped/i.test(w)),
    false,
    `#6231 unexpected skipped-blend warning: ${c6231.warnings.join('; ')}`,
  );
  assert.ok(ms6231 < 8000, `#6231 compile took ${ms6231.toFixed(0)} ms`);
  const b6231 = partBreps(c6231.doc)[0].brep;
  assert.equal(checkBrep(b6231, { strict: true }).valid, true);
  const v6231 = verifyBarocadScript(repro6231, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6231.ok, true, v6231.errors.join('; '));
  assert.ok((v6231.roundTripVolRelErr ?? 1) <= 1e-6, `#6231 RT drift ${v6231.roundTripVolRelErr}`);

  // #6231 variants: edges=top + shell open=bottom, r=2/r=4, and t=3.5 >= r=3 [OFFSET_FOLDS] refusal
  const topVariant = [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  rect w=50 h=30 r=4',
    'sketch s1 on xy at=[0, 0, 35]:',
    '  rect w=36 h=22 r=6',
    'loft body from [s0, s1] smooth=true',
    'fillet body r=3 edges=top',
    'shell body t=2.5 open=bottom',
  ].join('\n');
  const cTop = compileBarocad(topVariant);
  assert.equal(cTop.ok, true, cTop.ok ? '' : cTop.errors.join('; '));
  if (cTop.ok) {
    assert.equal(cTop.warnings.length, 0, cTop.warnings.join('; '));
    assert.equal(checkBrep(partBreps(cTop.doc)[0].brep, { strict: true }).valid, true);
  }

  const ref6231 = repro6231.replace('shell body t=2.5 open=top', 'shell body t=3.5 open=top');
  const cRef6231 = compileBarocad(ref6231);
  assert.equal(cRef6231.ok, false, '#6231 t=3.5 >= r=3 must refuse with OFFSET_FOLDS');
  if (!cRef6231.ok) {
    assert.match(cRef6231.errors.join(' '), /OFFSET_FOLDS/);
  }

  // #6232 exact repro (t=2 >= r=1.5 refuses cleanly & fast with OFFSET_FOLDS) + valid t=1.0 < r=1.5
  const base6232 = [
    'sketch s0 on yz at=[-30,0,0]:',
    '  spline [[-14,0],[0,0],[14,0],[12,18],[-12,18]] closed=true',
    'sketch s1 on yz at=[0,0,0]:',
    '  spline [[-20,0],[-8,0],[8,0],[20,0],[18,24],[0,28],[-18,24]] closed=true',
    'sketch s2 on yz at=[30,0,0]:',
    '  spline [[-12,0],[0,0],[12,0],[10,16],[-10,16]] closed=true',
    'loft hull from [s0,s1,s2] smooth=true',
    'fillet hull r=1.5 edges=top',
  ].join('\n');
  const tRef0 = performance.now();
  const c6232Ref = compileBarocad(`${base6232}\nshell hull t=2 open=top`);
  const ms6232Ref = performance.now() - tRef0;
  assert.equal(c6232Ref.ok, false, '#6232 t=2 >= r=1.5 must refuse with OFFSET_FOLDS');
  if (!c6232Ref.ok) {
    assert.match(c6232Ref.errors.join(' '), /OFFSET_FOLDS/);
  }
  assert.ok(ms6232Ref < 8000, `#6232 refusal took ${ms6232Ref.toFixed(0)} ms`);

  const c6232Ok = compileBarocad(`${base6232}\nshell hull t=1.0 open=top`);
  assert.equal(c6232Ok.ok, true, c6232Ok.ok ? '' : c6232Ok.errors.join('; '));
  if (c6232Ok.ok) {
    assert.equal(c6232Ok.warnings.length, 0, c6232Ok.warnings.join('; '));
    const b6232 = partBreps(c6232Ok.doc)[0].brep;
    assert.equal(checkBrep(b6232, { strict: true }).valid, true);
    assert.ok(b6232.faces.length < 300, `expected compact offset cell count (< 300), got ${b6232.faces.length}`);
  }
});

test('chamfered split-hub unioned with spine/oblique box and rotated chamfered socket bolt preserve exact round-trip topology', () => {
  // 1. Conical chamfer intersected by spine & ears + through-bore (previously 151 !== 150 display edges on RT)
  const clampSrc = `
cylinder cl_jaw_lo r=11.0 h=10.5 at=[48.0, 0.0, 146.5]
fillet cl_jaw_lo r=0.8 edges=bottom
chamfer cl_jaw_lo d=0.55 edges=top
cylinder cl_jaw_hi r=11.0 h=10.5 at=[48.0, 0.0, 159.0]
fillet cl_jaw_hi r=0.8 edges=top
chamfer cl_jaw_hi d=0.55 edges=bottom
box cl_rear_spine size=[10.0, 12.0, 23.0] at=[56.0, 0.0, 158.0]
box cl_ear_a size=[14.0, 4.5, 22.0] at=[35.0, 4.2, 158.0]
box cl_ear_b size=[14.0, 4.5, 22.0] at=[35.0, -4.2, 158.0]
union cl_jaw_lo cl_jaw_hi
union cl_jaw_lo cl_rear_spine
union cl_jaw_lo cl_ear_a
union cl_jaw_lo cl_ear_b
cylinder cl_bore r=6.6 h=40.0 at=[48.0, 0.0, 138.0]
subtract cl_jaw_lo cl_bore
`;
  const rtClamp = verifyBarocadScript(clampSrc, { checkRoundTrip: true });
  assert.equal(rtClamp.ok, true, rtClamp.errors.join('; '));
  assert.ok((rtClamp.roundTripVolRelErr ?? Infinity) < 1e-9);
  const fpClamp = verifyBarocadRoundTripFixedPoint(clampSrc);
  assert.equal(fpClamp.ok, true, fpClamp.errors.join('; '));
  assert.equal(fpClamp.exactTextFixedPoint, true);

  // 2. Conical chamfer directly crossed by an oblique rotated box
  const obliqueSrc = `
cylinder cl_jaw_lo r=11.0 h=10.5 at=[48.0, 0.0, 146.5]
fillet cl_jaw_lo r=0.8 edges=bottom
chamfer cl_jaw_lo d=0.55 edges=top
cylinder cl_jaw_hi r=11.0 h=10.5 at=[48.0, 0.0, 159.0]
fillet cl_jaw_hi r=0.8 edges=top
chamfer cl_jaw_hi d=0.55 edges=bottom
box cl_oblique size=[12.0, 8.0, 14.0] at=[55.0, 2.0, 157.0] rot=[15, -20, 25]
union cl_jaw_lo cl_jaw_hi
union cl_jaw_lo cl_oblique
`;
  const rtOblique = verifyBarocadScript(obliqueSrc, { checkRoundTrip: true });
  assert.equal(rtOblique.ok, true, rtOblique.errors.join('; '));
  assert.ok((rtOblique.roundTripVolRelErr ?? Infinity) < 1e-9);

  // 3. Cylinder + chamfer + hex polygon subtraction placed under a rigid 3D transform
  const socketBoltSrc = `
part socket_head:
  cylinder head r=8 h=10
  chamfer head d=1.2 edges=top
  sketch hex on xy at=[0, 0, 4]:
    ngon sides=6 r=4
  extrude pocket from hex h=8
  subtract head pocket
place socket_head as b1 at=[25, -15, 40] rot=[30, 45, 60]
`;
  const rtBolt = verifyBarocadScript(socketBoltSrc, { checkRoundTrip: true });
  assert.equal(rtBolt.ok, true, rtBolt.errors.join('; '));
  assert.ok((rtBolt.roundTripVolRelErr ?? Infinity) < 1e-8);
  const fpBolt = verifyBarocadRoundTripFixedPoint(socketBoltSrc);
  assert.equal(fpBolt.ok, true, fpBolt.errors.join('; '));
  assert.equal(fpBolt.exactTextFixedPoint, true);
});

test('compiles hollow axis-touching revolve glass bulb into valid 2-shell solid with round-trip fixed point (#6290)', () => {
  const src = `
part glass_bulb:
  sketch gb_sk on xz:
    polygon [[0, 0], [26, 0], [31, 26], [4, 73], [31, 120], [26, 146], [0, 146], [0, 144.5], [24, 144.5], [29, 120], [2.4, 73], [29, 26], [24, 1.5], [0, 1.5]]
  revolve gb_body from gb_sk axis=z angle=360
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  assert.equal(ev.bodies.length, 1);
  const expectedVol = 42783.42350574514;
  assert.ok(Math.abs(ev.bodies[0].volume - expectedVol) < 1e-5, `expected ${expectedVol}, got ${ev.bodies[0].volume}`);
  const breps = partBreps(res.doc);
  assert.ok(breps.length >= 1);
  for (const pb of breps) {
    const chk = checkBrep(pb.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
    assert.equal(pb.brep.shells.length, 2);
  }
  const rt = verifyBarocadRoundTripFixedPoint(src);
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.equal(rt.exactTextFixedPoint, true);
});

test('assembly-wide solid cutaway slices plane half-spaces with exact volume and strict B-Rep validity (#6307)', () => {
  // 1. Half cutaway on a centered 40x40x40 box along plane=y offset=0 keep=positive -> 32,000 mm^3
  const halfSrc = `
box block size=[40, 40, 40] at=[0, 0, 0]
cutaway plane=y offset=0 keep=positive
`;
  const halfRes = compileBarocad(halfSrc);
  assert.equal(halfRes.ok, true, halfRes.ok ? '' : halfRes.errors.join('; '));
  if (!halfRes.ok) return;
  assert.equal(halfRes.kernelErrors.length, 0);
  const halfEv = evaluateDoc(halfRes.doc, 1);
  assert.equal(halfEv.ok, true);
  if (!halfEv.ok) return;
  assert.equal(halfEv.bodies.length, 1);
  const halfVol = halfEv.bodies[0].volume;
  assert.ok(Math.abs(halfVol - 32000) < 1e-2, `expected half cutaway volume 32000 mm^3, got ${halfVol}`);
  for (const pb of partBreps(halfRes.doc)) {
    const chk = checkBrep(pb.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
  }

  // 2. Non-zero offset with keep=negative: x in [-20, 5] -> 25 * 40 * 40 = 40,000 mm^3
  const offsetSrc = `
param cut_x = 5
box block size=[40, 40, 40] at=[0, 0, 0]
cutaway plane=x offset=cut_x keep=negative
`;
  const offRes = compileBarocad(offsetSrc);
  assert.equal(offRes.ok, true, offRes.ok ? '' : offRes.errors.join('; '));
  if (!offRes.ok) return;
  assert.equal(offRes.kernelErrors.length, 0);
  const offEv = evaluateDoc(offRes.doc, 1);
  assert.equal(offEv.ok, true);
  if (!offEv.ok) return;
  assert.equal(offEv.bodies.length, 1);
  const offVol = offEv.bodies[0].volume;
  assert.ok(Math.abs(offVol - 40000) < 1e-2, `expected offset cutaway volume 40000 mm^3, got ${offVol}`);
  for (const pb of partBreps(offRes.doc)) {
    const chk = checkBrep(pb.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
  }

  // 3. Disjoint body outside the cut zone keeps 100% original volume
  const disjointSrc = `
box near_box size=[40, 40, 40] at=[0, 0, 0]
box far_box size=[10, 10, 10] at=[0, 80, 0]
cutaway plane=y offset=0 keep=positive
`;
  const djRes = compileBarocad(disjointSrc);
  assert.equal(djRes.ok, true, djRes.ok ? '' : djRes.errors.join('; '));
  if (!djRes.ok) return;
  const djEv = evaluateDoc(djRes.doc, 1);
  assert.equal(djEv.ok, true);
  if (!djEv.ok) return;
  assert.equal(djEv.bodies.length, 2);
  const vols = djEv.bodies.map((b) => b.volume).sort((a, b) => a - b);
  assert.ok(Math.abs(vols[0] - 1000) < 1e-2, `expected disjoint far_box volume 1000 mm^3, got ${vols[0]}`);
  assert.ok(Math.abs(vols[1] - 32000) < 1e-2, `expected near_box cutaway volume 32000 mm^3, got ${vols[1]}`);
  for (const pb of partBreps(djRes.doc)) {
    const chk = checkBrep(pb.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
  }
});

test('assembly-wide solid cutaway quadrant removes exact 1/4 volume and honors exclude (#6307)', () => {
  const baseSrc = `
cylinder outer_tube r=20 h=30 axis=z at=[0, 0, 0]
cylinder inner_bore r=12 h=40 axis=z at=[0, 0, 0]
subtract outer_tube inner_bore
cylinder shaft r=8 h=50 axis=z at=[0, 0, 0]
`;
  const baseRes = compileBarocad(baseSrc);
  assert.equal(baseRes.ok, true, baseRes.ok ? '' : baseRes.errors.join('; '));
  if (!baseRes.ok) return;
  const baseEv = evaluateDoc(baseRes.doc, 1);
  assert.equal(baseEv.ok, true);
  if (!baseEv.ok) return;
  assert.equal(baseEv.bodies.length, 2);
  const origTubeVol = Math.max(...baseEv.bodies.map((b) => b.volume));
  const origShaftVol = Math.min(...baseEv.bodies.map((b) => b.volume));

  const cutSrc = `${baseSrc}
cutaway quadrant=[+x, -y] offset=[0, 0] exclude=[shaft]
`;
  const cutRes = compileBarocad(cutSrc);
  assert.equal(cutRes.ok, true, cutRes.ok ? '' : cutRes.errors.join('; '));
  if (!cutRes.ok) return;
  assert.equal(cutRes.kernelErrors.length, 0);
  const cutEv = evaluateDoc(cutRes.doc, 1);
  assert.equal(cutEv.ok, true);
  if (!cutEv.ok) return;
  assert.equal(cutEv.bodies.length, 2);

  const byName = new Map<string, number>();
  for (const b of cutEv.bodies) {
    const name = cutRes.doc.bodies?.[b.key]?.name ?? b.key;
    byName.set(name, b.volume);
  }
  const tubeVol = byName.get('outer_tube');
  const shaftVol = byName.get('shaft');
  assert.ok(tubeVol !== undefined && shaftVol !== undefined, `expected outer_tube and shaft bodies, got ${[...byName.keys()].join(', ')}`);
  const tubeRatio = tubeVol / origTubeVol;
  const shaftRatio = shaftVol / origShaftVol;
  assert.ok(Math.abs(tubeRatio - 0.75) < 1e-3, `expected outer_tube 75% volume remaining, got ${(tubeRatio * 100).toFixed(4)}%`);
  assert.ok(Math.abs(shaftRatio - 1.0) < 1e-6, `expected excluded shaft 100% volume remaining, got ${(shaftRatio * 100).toFixed(6)}%`);
  for (const pb of partBreps(cutRes.doc)) {
    const chk = checkBrep(pb.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
  }
});

test('assembly-wide solid cutaway rejects invalid directive combinations (#6307)', () => {
  const cases: { name: string; directive: string }[] = [
    { name: 'plane + quadrant', directive: 'cutaway plane=x quadrant=[+x, -y]' },
    { name: 'invalid keep', directive: 'cutaway plane=y keep=sideways' },
    { name: 'duplicate quadrant axis', directive: 'cutaway quadrant=[+x, -x]' },
    { name: 'non-finite offset', directive: 'cutaway plane=z offset=Infinity' },
    { name: 'NaN offset', directive: 'cutaway plane=z offset=NaN' },
    { name: 'unknown key', directive: 'cutaway plane=x bogus=1' },
    { name: 'missing plane and quadrant', directive: 'cutaway offset=5' },
    { name: 'keep with quadrant', directive: 'cutaway quadrant=[+x, +y] keep=positive' },
  ];
  for (const tc of cases) {
    const res = compileBarocad(`box b size=[20, 20, 20]\n${tc.directive}`);
    assert.equal(res.ok, false, `expected failure for ${tc.name}`);
  }
});

test('cutaway culls fully enclosed bodies cleanly without false floating_parts (#6323, #6325)', () => {
  // 1. Exact minimal repro from #6323
  const repro6323 = compileBarocad(`
box base size=[60, 60, 10] at=[0, 0, 5]
cylinder bolt_neg_y r=4 h=5 at=[0, -20, 12.5]
cutaway plane=y offset=0 keep=positive
check min_z == 0
check floating_parts == 0
`);
  assert.equal(repro6323.ok, true, repro6323.ok ? '' : repro6323.errors.join('; '));
  if (!repro6323.ok) return;
  assert.equal(repro6323.kernelErrors.length, 0);
  assert.equal(repro6323.warnings.length, 0, `unexpected warnings: ${repro6323.warnings.join(' | ')}`);
  assert.equal(repro6323.checks.length, 2);
  for (const chk of repro6323.checks) {
    assert.equal(chk.passed, true, `expected PASS for "${chk.expr}" (lhs=${chk.lhs}, rhs=${chk.rhs}, note=${chk.note})`);
  }
  const ev6323 = evaluateDoc(repro6323.doc, 1);
  assert.equal(ev6323.ok, true);
  if (!ev6323.ok) return;
  assert.equal(ev6323.bodies.length, 1);
  const bodyNames6323 = Object.values(repro6323.doc.bodies ?? {}).map((b) => b.name);
  assert.deepEqual(bodyNames6323, ['base']);
  assert.ok(Math.abs(ev6323.bodies[0].volume - 18000) < 1e-2, `expected half base volume 18000 mm^3, got ${ev6323.bodies[0].volume}`);
  for (const pb of partBreps(repro6323.doc)) {
    const chk = checkBrep(pb.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
  }

  // 2. Exact minimal repro from #6325 (placed part + bolt instance on removed side)
  const repro6325 = compileBarocad(`
part base:
  box b size=[40,40,10] at=[0,0,5]
part bolt:
  cylinder h r=3 h=4 axis=z at=[0,0,2]
place base as p at=[0,0,0]
place bolt as b_neg on p.top flush=true at=[0,-12,0]
cutaway plane=y offset=0 keep=positive
check floating_parts == 0
check min_z == 0
`);
  assert.equal(repro6325.ok, true, repro6325.ok ? '' : repro6325.errors.join('; '));
  if (!repro6325.ok) return;
  assert.equal(repro6325.kernelErrors.length, 0);
  assert.equal(repro6325.warnings.length, 0, `unexpected warnings: ${repro6325.warnings.join(' | ')}`);
  assert.equal(repro6325.checks.length, 2);
  for (const chk of repro6325.checks) {
    assert.equal(chk.passed, true, `expected PASS for "${chk.expr}" (lhs=${chk.lhs}, rhs=${chk.rhs}, note=${chk.note})`);
  }
  const ev6325 = evaluateDoc(repro6325.doc, 1);
  assert.equal(ev6325.ok, true);
  if (!ev6325.ok) return;
  assert.equal(ev6325.bodies.length, 1);
  assert.ok(Math.abs(ev6325.bodies[0].volume - 8000) < 1e-2, `expected half base volume 8000 mm^3, got ${ev6325.bodies[0].volume}`);
  for (const pb of partBreps(repro6325.doc)) {
    const chk = checkBrep(pb.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
  }

  // 3. exclude=[bolt_neg_y] preserves enclosed body with exact volume
  const excludedRes = compileBarocad(`
box base size=[60, 60, 10] at=[0, 0, 5]
cylinder bolt_neg_y r=4 h=5 at=[0, -20, 12.5]
cutaway plane=y offset=0 keep=positive exclude=[bolt_neg_y]
`);
  assert.equal(excludedRes.ok, true, excludedRes.ok ? '' : excludedRes.errors.join('; '));
  if (!excludedRes.ok) return;
  assert.equal(excludedRes.warnings.length, 0, `unexpected warnings: ${excludedRes.warnings.join(' | ')}`);
  const evExcl = evaluateDoc(excludedRes.doc, 1);
  assert.equal(evExcl.ok, true);
  if (!evExcl.ok) return;
  assert.equal(evExcl.bodies.length, 2);
  const exclByName = new Map<string, number>();
  for (const b of evExcl.bodies) {
    const name = excludedRes.doc.bodies?.[b.key]?.name ?? b.key;
    exclByName.set(name, b.volume);
  }
  assert.ok(Math.abs((exclByName.get('base') ?? 0) - 18000) < 1e-2);
  assert.ok(Math.abs((exclByName.get('bolt_neg_y') ?? 0) - Math.PI * 16 * 5) < 1e-1);

  // 4. Adversarial guard: when ALL active bodies are completely enclosed, warn and retain instead of empty assembly
  const allEnclosedRes = compileBarocad(`
box only_a size=[10, 10, 10] at=[0, -20, 5]
box only_b size=[10, 10, 10] at=[0, -40, 5]
cutaway plane=y offset=0 keep=positive
`);
  assert.equal(allEnclosedRes.ok, true, allEnclosedRes.ok ? '' : allEnclosedRes.errors.join('; '));
  if (!allEnclosedRes.ok) return;
  assert.ok(
    allEnclosedRes.warnings.some((w) => /completely encloses all active bodies/i.test(w)),
    `expected all-enclosed warning, got: ${allEnclosedRes.warnings.join(' | ')}`,
  );
  const evAll = evaluateDoc(allEnclosedRes.doc, 1);
  assert.equal(evAll.ok, true);
  if (!evAll.ok) return;
  assert.equal(evAll.bodies.length, 2);
});

test('min_z comparison absorbs 1e-6 mm cutaway drift while rejecting genuine offsets (#6323)', () => {
  assert.equal(MIN_Z_COMPARE_EPS_MM, 1e-5);
  const runChecks = (minZ: number, exprs: readonly [string, string, string][]) => {
    const checksOut: { expr: string; passed: boolean; lhs: number; rhs: number; note?: string }[] = [];
    const errorsOut: string[] = [];
    evaluateDeferredAssemblyChecksImpl(
      exprs.map(([lhsRaw, op, rhsRaw], i) => ({
        lineNo: i + 1,
        expr: `${lhsRaw} ${op} ${rhsRaw}`,
        lhsRaw,
        op,
        rhsRaw,
        env: {},
      })),
      { nodes: [] } as never,
      new Map(),
      { ok: true, bodies: [] } as never,
      checksOut,
      errorsOut,
      {
        buildPreparedBodies: () => [{
          id: 'base',
          key: 'n0:solid',
          aabb: { minX: -10, minY: -10, minZ, maxX: 10, maxY: 10, maxZ: 10 },
        }],
        measurePair: () => null,
        pairKey: (a, b) => `${a}|${b}`,
        touchTolMm: 0.25,
        interferenceVolTolMm3: 1e-3,
      },
    );
    assert.equal(errorsOut.length, 0, errorsOut.join('; '));
    return checksOut;
  };

  // -1e-6 mm drift from B-Rep boolean/cutaway passes min_z == 0 and min_z >= 0
  const driftRes = runChecks(-0.000001, [
    ['min_z', '==', '0'],
    ['min_z', '>=', '0'],
    ['min_z', '!=', '0'],
  ]);
  assert.equal(driftRes[0].passed, true);
  assert.equal(driftRes[0].lhs, -0.000001);
  assert.equal(driftRes[1].passed, true);
  assert.equal(driftRes[2].passed, false);

  // Genuine -1e-4 mm offset (10x above tolerance) still fails
  const realOffsetRes = runChecks(-0.0001, [
    ['min_z', '==', '0'],
    ['min_z', '>=', '0'],
    ['min_z', '<', '0'],
  ]);
  assert.equal(realOffsetRes[0].passed, false);
  assert.equal(realOffsetRes[1].passed, false);
  assert.equal(realOffsetRes[2].passed, true);
});

test('filleted box check min_z and grounded use exact mesh Z instead of NURBS control-point AABB (#6346)', () => {
  const src = `
part base_plate:
  box base_body size=[160, 110, 10] at=[0, 0, 5]
  fillet base_body r=2.0
place base_plate as base
check min_z == 0
check grounded == true
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.checks.length, 2);
  assert.equal(res.checks[0].passed, true, `min_z check failed: ${JSON.stringify(res.checks[0])}`);
  assert.ok(Math.abs(res.checks[0].lhs) < 1e-6, `expected min_z ≈ 0, got ${res.checks[0].lhs}`);
  assert.equal(res.checks[1].passed, true, `grounded check failed: ${JSON.stringify(res.checks[1])}`);
  assert.equal(res.checks[1].lhs, 1);
});

test('explode grid=true z_ground=true keeps rotated filleted/revolved bodies grounded (#6348)', () => {
  const src = `
part walnut_housing:
  sketch sk_outer on xy:
    rect w=120 h=120 r=22
  extrude housing from sk_outer depth=68
  fillet housing r=2 edges=bottom
  shell housing t=9 open=top

part brass_insert:
  sketch sk_ins on xz:
    polygon [[2.6, 0], [4.45, 0], [4.45, 9.6], [4.05, 10.4], [2.6, 10.4]]
  revolve ins_body from sk_ins axis=z angle=360

explode grid=true z_ground=true gap=22

place walnut_housing as housing at=[0, 34, 60] rot=[90, 0, 0]
place brass_insert   as ins_tr  at=[40.5, -17.5, 100.5] rot=[90, 0, 0]

check min_z >= 0
check grounded == true
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.checks.length, 2);
  assert.equal(res.checks[0].passed, true, `min_z check failed: ${JSON.stringify(res.checks[0])}`);
  assert.ok(res.checks[0].lhs >= -1e-6, `expected min_z >= 0, got ${res.checks[0].lhs}`);
  assert.equal(res.checks[1].passed, true, `grounded check failed: ${JSON.stringify(res.checks[1])}`);
  assert.equal(res.checks[1].lhs, 1);
});

test('explode grid=true keeps engrave mode=decal text attached to its host part (#6347)', () => {
  const src = `
material ink_white base="#f0f2f5" metalness=0.0 roughness=0.45
part base_plate:
  box base_body size=[60, 50, 8] at=[0, 0, 4]
part lid_plate:
  box lid_body size=[48, 40, 4] at=[0, 0, 2]
  engrave lid_body text="PMU-1" face=top size=9 depth=0.3 mode=decal material=ink_white at=[0, 0]
place base_plate as base
place lid_plate as lid on base.top flush
explode grid=true z_ground=true gap=22
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;

  const boxOf = (nameSubstr: string) => {
    const b = evalRes.bodies.find((entry) => (res.doc.bodies?.[entry.key]?.name ?? '').includes(nameSubstr));
    assert.ok(b, `missing body matching "${nameSubstr}"`);
    const pos = b.mesh.positions;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      if (pos[i] < minX) minX = pos[i];
      if (pos[i] > maxX) maxX = pos[i];
      if (pos[i + 1] < minY) minY = pos[i + 1];
      if (pos[i + 1] > maxY) maxY = pos[i + 1];
      if (pos[i + 2] < minZ) minZ = pos[i + 2];
      if (pos[i + 2] > maxZ) maxZ = pos[i + 2];
    }
    return { key: b.key, minX, minY, minZ, maxX, maxY, maxZ };
  };

  const base = boxOf('base.base_body');
  const lid = boxOf('lid.lid_body');
  const decal = boxOf('__text_decal_lid_body');

  // With only 2 host parts in a grid (cols=2, rows=1), lid sits in cell (1,0) next to base
  // with gap=22 mm, and both hosts are grounded at z = 0.
  assert.ok(Math.abs(base.minZ) < 1e-5, `expected base minZ=0, got ${base.minZ}`);
  assert.ok(Math.abs(lid.minZ) < 1e-5, `expected lid minZ=0, got ${lid.minZ}`);
  assert.ok(Math.abs(lid.minX - (base.maxX + 22)) < 1e-3, `expected lid next to base at x=${base.maxX + 22}, got ${lid.minX}`);

  // Decal must ride inside the lid XY footprint and sit on top of lid.maxZ, not on z=0 in its own cell.
  assert.ok(decal.minX >= lid.minX - 1e-3 && decal.maxX <= lid.maxX + 1e-3, `decal X [${decal.minX}, ${decal.maxX}] outside lid X [${lid.minX}, ${lid.maxX}]`);
  assert.ok(decal.minY >= lid.minY - 1e-3 && decal.maxY <= lid.maxY + 1e-3, `decal Y [${decal.minY}, ${decal.maxY}] outside lid Y [${lid.minY}, ${lid.maxY}]`);
  assert.ok(decal.minZ >= lid.maxZ - 0.1 && decal.minZ <= lid.maxZ + 0.5, `decal Z ${decal.minZ} not seated on lid top ${lid.maxZ}`);

  // barocad:decal metadata must stay linked to the exploded lid body key.
  assert.equal(res.doc.render?.materials?.[`barocad:decal:${decal.key}`], lid.key);
});

test('computeAssemblyMinZ prefers exact mesh positions over conservative control-point AABB and falls back when mesh absent', () => {
  const run = (body: Record<string, unknown>) => {
    const checksOut: { expr: string; passed: boolean; lhs: number; rhs: number }[] = [];
    const errorsOut: string[] = [];
    evaluateDeferredAssemblyChecksImpl(
      [{ lineNo: 1, expr: 'min_z == 0', lhsRaw: 'min_z', op: '==', rhsRaw: '0', env: {} }],
      { nodes: [] } as never,
      new Map(),
      { ok: true, bodies: [] } as never,
      checksOut,
      errorsOut,
      {
        buildPreparedBodies: () => [body as never],
        measurePair: () => null,
        pairKey: (a, b) => `${a}|${b}`,
        touchTolMm: 0.25,
        interferenceVolTolMm3: 1e-3,
      },
    );
    assert.equal(errorsOut.length, 0, errorsOut.join('; '));
    return checksOut[0];
  };

  const withMeshAndOvershootAabb = run({
    id: 'filleted',
    key: 'n0:solid',
    aabb: { minX: -10, minY: -10, minZ: -1.012, maxX: 10, maxY: 10, maxZ: 10 },
    mesh: { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 10]), indices: new Uint32Array([0, 1, 2]) },
  });
  assert.equal(withMeshAndOvershootAabb.lhs, 0);
  assert.equal(withMeshAndOvershootAabb.passed, true);

  const withoutMeshFallsBackToAabb = run({
    id: 'synthetic',
    key: 'n1:solid',
    aabb: { minX: -10, minY: -10, minZ: -0.5, maxX: 10, maxY: 10, maxZ: 10 },
  });
  assert.equal(withoutMeshFallsBackToAabb.lhs, -0.5);
  assert.equal(withoutMeshFallsBackToAabb.passed, false);
});

test('explode axis=z keeps bottom parts grounded by default and honors z_ground=false and from= (#6362)', () => {
  const reproBase = `
part housing:
  box h_box size=[100,64,26] anchor=base
  shell h_box t=3 open=top
part shaft:
  cylinder s r=2.9 h=36 anchor=base

place housing as h1
place shaft as s1 at=[-18,0,0]
`;

  const boundsOf = (doc: ReturnType<typeof compileBarocad> extends { doc: infer D } ? D : never, nameSubstr: string) => {
    const evalRes = evaluateDoc(doc, 1);
    assert.equal(evalRes.ok, true);
    if (!evalRes.ok) throw new Error('eval failed');
    const b = evalRes.bodies.find((entry) => (doc.bodies?.[entry.key]?.name ?? '').includes(nameSubstr));
    assert.ok(b, `missing body matching "${nameSubstr}"`);
    const pos = b.mesh.positions;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 2; i < pos.length; i += 3) {
      if (pos[i] < minZ) minZ = pos[i];
      if (pos[i] > maxZ) maxZ = pos[i];
    }
    return { minZ, maxZ };
  };

  // 1. Default axis=z (z_ground=true): exact #6362 repro passes min_z >= 0 and grounded == true.
  const defaultRes = compileBarocad(`${reproBase}
explode axis=z factor=1.6
check min_z >= 0
check grounded == true
`);
  assert.equal(defaultRes.ok, true, defaultRes.ok ? '' : defaultRes.errors.join('; '));
  if (!defaultRes.ok) return;
  assert.equal(defaultRes.kernelErrors.length, 0);
  assert.equal(defaultRes.checks[0].passed, true, `min_z check failed: ${JSON.stringify(defaultRes.checks[0])}`);
  assert.ok(Math.abs(defaultRes.checks[0].lhs) < 1e-6, `expected min_z ≈ 0, got ${defaultRes.checks[0].lhs}`);
  assert.equal(defaultRes.checks[1].passed, true, `grounded check failed: ${JSON.stringify(defaultRes.checks[1])}`);
  assert.equal(defaultRes.checks[1].lhs, 1);

  // Relative spacing preserved: c0=18, h1 c=13 -> raw delta -3, s1 c=18 -> raw delta 0; lifted by +3.
  const hDefault = boundsOf(defaultRes.doc, 'h1.');
  const sDefault = boundsOf(defaultRes.doc, 's1.');
  assert.ok(Math.abs(hDefault.minZ - 0) < 1e-4, `expected h1 minZ=0, got ${hDefault.minZ}`);
  assert.ok(Math.abs(sDefault.minZ - 3) < 1e-4, `expected s1 minZ=3, got ${sDefault.minZ}`);

  // 2. Explicit z_ground=false preserves raw symmetric expansion around assembly center (h1 -> minZ=-3).
  const rawRes = compileBarocad(`${reproBase}
explode axis=z factor=1.6 z_ground=false
`);
  assert.equal(rawRes.ok, true, rawRes.ok ? '' : rawRes.errors.join('; '));
  if (!rawRes.ok) return;
  const hRaw = boundsOf(rawRes.doc, 'h1.');
  const sRaw = boundsOf(rawRes.doc, 's1.');
  assert.ok(Math.abs(hRaw.minZ - -3) < 1e-4, `expected raw h1 minZ=-3, got ${hRaw.minZ}`);
  assert.ok(Math.abs(sRaw.minZ - 0) < 1e-4, `expected raw s1 minZ=0, got ${sRaw.minZ}`);

  // 3a. axis=z with bottom anchor from=h1 keeps h1 stationary at z=0 and lifts s1 to z=3.
  const fromBottomRes = compileBarocad(`${reproBase}
explode axis=z factor=1.6 from=h1
check min_z >= 0
check grounded == true
`);
  assert.equal(fromBottomRes.ok, true, fromBottomRes.ok ? '' : fromBottomRes.errors.join('; '));
  if (!fromBottomRes.ok) return;
  assert.equal(fromBottomRes.checks[0].passed, true);
  assert.equal(fromBottomRes.checks[1].passed, true);
  const hFromBottom = boundsOf(fromBottomRes.doc, 'h1.');
  const sFromBottom = boundsOf(fromBottomRes.doc, 's1.');
  assert.ok(Math.abs(hFromBottom.minZ - 0) < 1e-4, `expected h1 minZ=0, got ${hFromBottom.minZ}`);
  assert.ok(Math.abs(sFromBottom.minZ - 3) < 1e-4, `expected s1 minZ=3, got ${sFromBottom.minZ}`);

  // 3b. axis=z with upper anchor from=s1 still stays grounded by default (lifts both so h1 minZ=0, s1 minZ=3).
  const fromTopGrounded = compileBarocad(`${reproBase}
explode axis=z factor=1.6 from=s1
check min_z >= 0
check grounded == true
`);
  assert.equal(fromTopGrounded.ok, true, fromTopGrounded.ok ? '' : fromTopGrounded.errors.join('; '));
  if (!fromTopGrounded.ok) return;
  assert.equal(fromTopGrounded.checks[0].passed, true);
  assert.equal(fromTopGrounded.checks[1].passed, true);
  const hFromTop = boundsOf(fromTopGrounded.doc, 'h1.');
  const sFromTop = boundsOf(fromTopGrounded.doc, 's1.');
  assert.ok(Math.abs(hFromTop.minZ - 0) < 1e-4, `expected h1 minZ=0, got ${hFromTop.minZ}`);
  assert.ok(Math.abs(sFromTop.minZ - 3) < 1e-4, `expected s1 minZ=3, got ${sFromTop.minZ}`);

  // 3c. axis=z with upper anchor from=s1 and z_ground=false keeps anchor s1 stationary and drops h1 to -3.
  const fromTopRaw = compileBarocad(`${reproBase}
explode axis=z factor=1.6 from=s1 z_ground=false
`);
  assert.equal(fromTopRaw.ok, true, fromTopRaw.ok ? '' : fromTopRaw.errors.join('; '));
  if (!fromTopRaw.ok) return;
  const hFromTopRaw = boundsOf(fromTopRaw.doc, 'h1.');
  const sFromTopRaw = boundsOf(fromTopRaw.doc, 's1.');
  assert.ok(Math.abs(hFromTopRaw.minZ - -3) < 1e-4, `expected raw h1 minZ=-3, got ${hFromTopRaw.minZ}`);
  assert.ok(Math.abs(sFromTopRaw.minZ - 0) < 1e-4, `expected raw s1 minZ=0, got ${sFromTopRaw.minZ}`);
});

test('#6364: asymmetric chamfer accepts d= d2= alias alongside d1= d2= and d= angle=, validates bounds, round-trips, and updates prompt', () => {
  // 1. Symmetric d= remains unchanged
  const symRes = verifyBarocadScript(
    'box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d=2 edges=top',
    { strictBrep: true, checkRoundTrip: true },
  );
  assert.equal(symRes.ok, true, symRes.errors.join('; '));
  // Closed-form: V = 12000 - 0.5*2*2*140 + 4*(8/3)
  const expectedSymVol = 12000 - 2 * 140 + (32 / 3);
  assert.ok(Math.abs((symRes.totalVolumeMm3 ?? 0) - expectedSymVol) < 1e-3, `sym vol=${symRes.totalVolumeMm3}`);
  assert.equal(symRes.roundTripVolRelErr, 0);

  // 2. Two-distance d= d2= matches d1= d2= exactly (both closed-form volume and node fields)
  const dD2Src = 'box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d=1.0 d2=3.0 along=top edges=top';
  const d1D2Src = 'box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d1=1.0 d2=3.0 along=top edges=top';
  const dD2C = compileBarocad(dD2Src);
  const d1D2C = compileBarocad(d1D2Src);
  assert.equal(dD2C.ok, true, dD2C.ok ? '' : dD2C.errors.join('; '));
  assert.equal(d1D2C.ok, true, d1D2C.ok ? '' : d1D2C.errors.join('; '));
  if (dD2C.ok && d1D2C.ok) {
    const nA = dD2C.doc.nodes.find((n) => n.kind === 'chamfer');
    const nB = d1D2C.doc.nodes.find((n) => n.kind === 'chamfer');
    assert.deepEqual(nA, nB, 'd= d2= must compile to the exact same chamfer node as d1= d2=');
    const dD2V = verifyBarocadScript(dD2Src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(dD2V.ok, true, dD2V.errors.join('; '));
    // Closed-form: V = 12000 - 0.5*1*3*140 + 4*(1^2*3/3) = 11794.0
    assert.ok(Math.abs((dD2V.totalVolumeMm3 ?? 0) - 11794.0) < 1e-3, `d= d2= vol=${dD2V.totalVolumeMm3}`);
    assert.equal(dD2V.roundTripVolRelErr, 0);
  }

  // 3. Two-distance d= d2= with flip=true/false swaps legs
  const flipFalseV = verifyBarocadScript(
    'box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d=1.0 d2=3.0 flip=false edges=top',
    { strictBrep: true, checkRoundTrip: true },
  );
  const flipTrueV = verifyBarocadScript(
    'box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d=1.0 d2=3.0 flip=true edges=top',
    { strictBrep: true, checkRoundTrip: true },
  );
  assert.equal(flipFalseV.ok, true, flipFalseV.errors.join('; '));
  assert.equal(flipTrueV.ok, true, flipTrueV.errors.join('; '));
  assert.ok(Math.abs((flipFalseV.totalVolumeMm3 ?? 0) - (flipTrueV.totalVolumeMm3 ?? 0)) > 1.0, 'flip=true must swap asymmetric legs');
  assert.equal(flipFalseV.roundTripVolRelErr, 0);
  assert.equal(flipTrueV.roundTripVolRelErr, 0);

  // 4. Distance + angle without along= (flip=true round-trip)
  const angleFlipC = compileBarocad('box plate size=[40, 30, 10] at=[0, 0, 5]\nchamfer plate d=2.0 angle=30 flip=true edges=top');
  assert.equal(angleFlipC.ok, true, angleFlipC.ok ? '' : angleFlipC.errors.join('; '));
  if (angleFlipC.ok) {
    const dec = decompileStudioDocToBarocad(angleFlipC.doc);
    assert.match(dec, /\bchamfer plate d=2 angle=30 flip=true edges=top\b/);
    const rt = compileBarocad(dec);
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  }

  // 5. Strict validation refusals
  for (const [badSrc, pattern] of [
    ['box p size=[40,30,10]\nchamfer p d=1 d2=2 angle=30 edges=top', /cannot combine angle= with d1\/d2|cannot combine angle= with d1=\/d2=/i],
    ['box p size=[40,30,10]\nchamfer p d=1 d1=1 d2=2 edges=top', /cannot combine d= with d1=/i],
    ['box p size=[40,30,10]\nchamfer p d2=2 edges=top', /requires d=<mm> and d2=<mm>/i],
    ['box p size=[40,30,10]\nchamfer p d1=1 edges=top', /requires both d1=<mm> and d2=<mm>/i],
    ['box p size=[40,30,10]\nchamfer p d=1 angle=0 edges=top', /strictly between 0 and 90/i],
    ['box p size=[40,30,10]\nchamfer p d=1 angle=-15 edges=top', /strictly between 0 and 90/i],
    ['box p size=[40,30,10]\nchamfer p d=1 angle=90 edges=top', /strictly between 0 and 90/i],
    ['box p size=[40,30,10]\nchamfer p d=1 angle=120 edges=top', /strictly between 0 and 90/i],
    ['box p size=[40,30,10]\nchamfer p d=1 angle=1/0 edges=top', /division by zero|finite|strictly between 0 and 90/i],
    ['box p size=[40,30,10]\nchamfer p d=0 d2=2 edges=top', /positive d/i],
    ['box p size=[40,30,10]\nchamfer p d=-1 d2=2 edges=top', /positive d/i],
    ['box p size=[40,30,10]\nchamfer p d=1 d2=0 edges=top', /positive d2/i],
    ['box p size=[40,30,10]\nchamfer p d=1 d2=-2 edges=top', /positive d2/i],
  ] as const) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.match(res.errors[0]!, pattern, `unexpected error for "${badSrc}": ${res.errors[0]}`);
      assert.equal(res.diagnostic?.kind, 'invalid_params', `got ${res.diagnostic?.kind} for: ${badSrc}`);
    }
  }

  // 6. Prompt documents asymmetric chamfer within budget
  assert.match(BAROCAD_SYSTEM_PROMPT, /chamfer <targetId> d=<e> \[d2=<e>\|angle=<deg>\] \[flip=true\|false\|along=<face>\]/);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
});

test('extrude draft= and rib draft= closed-form volumes, draft=0 parity, round-trip, and refusals (Part of #6370)', () => {
  // 1. Rect extrude draft=0 matches omitted draft
  const rectBaseSrc = 'sketch s on xy:\n  rect w=40 h=30\nextrude p from s depth=20';
  const rectZeroSrc = 'sketch s on xy:\n  rect w=40 h=30\nextrude p from s depth=20 draft=0';
  const rectBaseV = verifyBarocadScript(rectBaseSrc, { strictBrep: true, checkRoundTrip: true });
  const rectZeroV = verifyBarocadScript(rectZeroSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rectBaseV.ok, true, rectBaseV.errors.join('; '));
  assert.equal(rectZeroV.ok, true, rectZeroV.errors.join('; '));
  assert.ok(Math.abs((rectBaseV.totalVolumeMm3 ?? 0) - 40 * 30 * 20) < 1e-3);
  assert.ok(Math.abs((rectZeroV.totalVolumeMm3 ?? 0) - (rectBaseV.totalVolumeMm3 ?? 0)) < 1e-6);

  // 2. Rect extrude positive (inward) & negative (outward) draft closed-form frustum volume + round-trip
  for (const deg of [5, -5]) {
    const src = `sketch s on xy:\n  rect w=40 h=30\nextrude p from s depth=20 draft=${deg}`;
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `draft=${deg}: ${v.errors.join('; ')}`);
    const d = 20 * Math.tan((deg * Math.PI) / 180);
    const aBot = 40 * 30;
    const aMid = (40 - d) * (30 - d);
    const aTop = (40 - 2 * d) * (30 - 2 * d);
    const expectedVol = (20 / 6) * (aBot + 4 * aMid + aTop);
    assert.ok(
      Math.abs((v.totalVolumeMm3 ?? 0) - expectedVol) < 1e-2,
      `rect draft=${deg}: expected ${expectedVol}, got ${v.totalVolumeMm3}`,
    );
    assert.ok((v.roundTripVolRelErr ?? 1) < 1e-5, `rect draft=${deg} RT err=${v.roundTripVolRelErr}`);
    const c = compileBarocad(src);
    assert.equal(c.ok, true);
    if (c.ok) {
      const dec = decompileStudioDocToBarocad(c.doc);
      assert.match(dec, new RegExp(`\\bextrude\\s+\\S+\\s+from\\s+\\S+\\s+depth=20\\s+draft=${deg}\\b`));
    }
  }

  // 3. Circle extrude draft= exact cone frustum volume; decompile must NOT collapse to cylinder
  const circDeg = 10;
  const circSrc = `sketch s on xy:\n  circle r=15\nextrude cone from s depth=20 draft=${circDeg}`;
  const circV = verifyBarocadScript(circSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(circV.ok, true, circV.errors.join('; '));
  const rTop = 15 - 20 * Math.tan((circDeg * Math.PI) / 180);
  const expectedConeVol = ((Math.PI * 20) / 3) * (15 * 15 + 15 * rTop + rTop * rTop);
  assert.ok(
    Math.abs((circV.totalVolumeMm3 ?? 0) - expectedConeVol) < 1e-1,
    `circle draft=${circDeg}: expected ${expectedConeVol}, got ${circV.totalVolumeMm3}`,
  );
  assert.ok((circV.roundTripVolRelErr ?? 1) < 1e-5, `circle draft RT err=${circV.roundTripVolRelErr}`);
  const circC = compileBarocad(circSrc);
  assert.equal(circC.ok, true);
  if (circC.ok) {
    const dec = decompileStudioDocToBarocad(circC.doc);
    assert.match(dec, /\bdraft=10\b/);
    assert.doesNotMatch(dec, /\bcylinder\b/);
  }

  // 4. extrude symmetric=true draft= keeps volume and round-trips
  const symDraftSrc = 'sketch s on xy:\n  rect w=40 h=30\nextrude p from s depth=20 symmetric=true draft=5';
  const symDraftV = verifyBarocadScript(symDraftSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(symDraftV.ok, true, symDraftV.errors.join('; '));
  const dSym = 20 * Math.tan((5 * Math.PI) / 180);
  const expectedSymVol = (20 / 6) * (40 * 30 + 4 * (40 - dSym) * (30 - dSym) + (40 - 2 * dSym) * (30 - 2 * dSym));
  assert.ok(Math.abs((symDraftV.totalVolumeMm3 ?? 0) - expectedSymVol) < 1e-2);
  assert.ok((symDraftV.roundTripVolRelErr ?? 1) < 1e-5);

  // 5. extrude draft= refusals
  for (const [badSrc, pattern] of [
    ['sketch s on xy:\n  rect w=20 h=20\nextrude p from s depth=10 draft=89', /strictly between -89 and 89/i],
    ['sketch s on xy:\n  rect w=20 h=20\nextrude p from s depth=10 draft=-89', /strictly between -89 and 89/i],
    ['sketch s on xy:\n  rect w=20 h=20\nextrude p from s depth=10 draft=95', /strictly between -89 and 89/i],
    ['sketch s on xy:\n  rect w=20 h=20\nextrude p from s depth=10 draft=1/0', /division by zero|finite|strictly between -89 and 89/i],
  ] as const) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.match(res.errors[0]!, pattern, `unexpected error for "${badSrc}": ${res.errors[0]}`);
    }
  }

  // 6. rib draft=0 parity with omitted draft (legacy rib node preserved)
  const shellSrc = 'box b size=[60, 40, 20] at=[0, 0, 10]\nshell b t=2 open=top';
  const shellV = verifyBarocadScript(shellSrc, { strictBrep: true });
  assert.equal(shellV.ok, true, shellV.errors.join('; '));
  const ribOmitSrc = `${shellSrc}\nrib b from=[-28, 0] to=[28, 0] t=4 h=10 face=floor`;
  const ribZeroSrc = `${shellSrc}\nrib b from=[-28, 0] to=[28, 0] t=4 h=10 draft=0 face=floor`;
  const ribOmitC = compileBarocad(ribOmitSrc);
  const ribZeroC = compileBarocad(ribZeroSrc);
  assert.equal(ribOmitC.ok, true, ribOmitC.ok ? '' : ribOmitC.errors.join('; '));
  assert.equal(ribZeroC.ok, true, ribZeroC.ok ? '' : ribZeroC.errors.join('; '));
  if (ribOmitC.ok && ribZeroC.ok) {
    assert.deepEqual(
      ribOmitC.doc.nodes.find((n) => n.kind === 'rib'),
      ribZeroC.doc.nodes.find((n) => n.kind === 'rib'),
    );
  }
  const ribOmitV = verifyBarocadScript(ribOmitSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(ribOmitV.ok, true, ribOmitV.errors.join('; '));

  // 7. rib draft=5 exact trapezoidal volume delta + round-trip
  const ribDraftDeg = 5;
  const ribDraftSrc = `${shellSrc}\nrib b from=[-28, 0] to=[28, 0] t=4 h=10 draft=${ribDraftDeg} face=floor`;
  const ribDraftV = verifyBarocadScript(ribDraftSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(ribDraftV.ok, true, ribDraftV.errors.join('; '));
  const expectedRibAdded = 56 * 10 * (4 - 10 * Math.tan((ribDraftDeg * Math.PI) / 180));
  const actualRibAdded = (ribDraftV.totalVolumeMm3 ?? 0) - (shellV.totalVolumeMm3 ?? 0);
  assert.ok(
    Math.abs(actualRibAdded - expectedRibAdded) < 1e-1,
    `rib draft=${ribDraftDeg}: expected added ${expectedRibAdded}, got ${actualRibAdded}`,
  );
  assert.ok(
    (ribDraftV.totalVolumeMm3 ?? 0) < (ribOmitV.totalVolumeMm3 ?? 0),
    'drafted rib must have strictly smaller volume than undrafted rib',
  );
  assert.ok((ribDraftV.roundTripVolRelErr ?? 1) < 1e-4, `rib draft RT err=${ribDraftV.roundTripVolRelErr}`);

  // 8. rib draft= refusals
  for (const [badSrc, pattern] of [
    [`${shellSrc}\nrib b from=[-20,0] to=[20,0] t=4 h=10 draft=-2 face=floor`, /\[0, 45\)/i],
    [`${shellSrc}\nrib b from=[-20,0] to=[20,0] t=4 h=10 draft=45 face=floor`, /\[0, 45\)/i],
    [`${shellSrc}\nrib b from=[-20,0] to=[20,0] t=4 h=10 draft=1/0 face=floor`, /division by zero|finite|\[0, 45\)/i],
    [`${shellSrc}\nrib b from=[-20,0] to=[20,0] t=2 h=10 draft=10 face=floor`, /pinches thickness/i],
  ] as const) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.match(res.errors[0]!, pattern, `unexpected error for "${badSrc}": ${res.errors[0]}`);
    }
  }
});

test('explode radial=true scales 3D vectors from center or from= anchor, grounds by default, moves attached decals, and validates options (#6386)', () => {
  const boundsOf = (doc: ReturnType<typeof compileBarocad> extends { doc: infer D } ? D : never, nameSubstr: string) => {
    const evalRes = evaluateDoc(doc, 1);
    assert.equal(evalRes.ok, true);
    if (!evalRes.ok) throw new Error('eval failed');
    const b = evalRes.bodies.find((entry) => (doc.bodies?.[entry.key]?.name ?? '').includes(nameSubstr));
    assert.ok(b, `missing body matching "${nameSubstr}"`);
    const pos = b.mesh.positions;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      if (pos[i] < minX) minX = pos[i];
      if (pos[i] > maxX) maxX = pos[i];
      if (pos[i + 1] < minY) minY = pos[i + 1];
      if (pos[i + 1] > maxY) maxY = pos[i + 1];
      if (pos[i + 2] < minZ) minZ = pos[i + 2];
      if (pos[i + 2] > maxZ) maxZ = pos[i + 2];
    }
    return {
      key: b.key,
      minX, minY, minZ,
      maxX, maxY, maxZ,
      cx: 0.5 * (minX + maxX),
      cy: 0.5 * (minY + maxY),
      cz: 0.5 * (minZ + maxZ),
    };
  };

  // 1. Radial ring distance scaling around assembly center (default factor=1.5 and explicit factor=2.0)
  const ringBase = `
part arm:
  box b size=[10, 10, 10] anchor=base
place arm as p_px at=[20, 0, 0]
place arm as p_nx at=[-20, 0, 0]
place arm as p_py at=[0, 20, 0]
place arm as p_ny at=[0, -20, 0]
`;
  const ringDefault = compileBarocad(`${ringBase}\nexplode radial=true\n`);
  assert.equal(ringDefault.ok, true, ringDefault.ok ? '' : ringDefault.errors.join('; '));
  if (ringDefault.ok) {
    assert.equal(ringDefault.kernelErrors.length, 0);
    // factor=1.5 -> center (0,0,5) -> [20,0,5] moves by (20-0)*0.5 = +10 -> cx=30
    assert.ok(Math.abs(boundsOf(ringDefault.doc, 'p_px.').cx - 30) < 1e-3);
    assert.ok(Math.abs(boundsOf(ringDefault.doc, 'p_nx.').cx - -30) < 1e-3);
    assert.ok(Math.abs(boundsOf(ringDefault.doc, 'p_py.').cy - 30) < 1e-3);
    assert.ok(Math.abs(boundsOf(ringDefault.doc, 'p_ny.').cy - -30) < 1e-3);
    assert.ok(Math.abs(boundsOf(ringDefault.doc, 'p_px.').minZ - 0) < 1e-4);
  }

  const ringFactor2 = compileBarocad(`${ringBase}\nexplode radial=true factor=2\n`);
  assert.equal(ringFactor2.ok, true, ringFactor2.ok ? '' : ringFactor2.errors.join('; '));
  if (ringFactor2.ok) {
    assert.ok(Math.abs(boundsOf(ringFactor2.doc, 'p_px.').cx - 40) < 1e-3);
    assert.ok(Math.abs(boundsOf(ringFactor2.doc, 'p_ny.').cy - -40) < 1e-3);
  }

  // 2. from= anchor stays fixed when it is the lowest part
  const anchorRes = compileBarocad(`
part hub:
  box h size=[10, 10, 10] anchor=base
part sat:
  box s size=[10, 10, 10] anchor=base
place hub as h0 at=[0, 0, 0]
place sat as s1 at=[20, 0, 10]
place sat as s2 at=[0, 20, 20]
explode radial=true factor=2 from=h0
check min_z >= 0
check grounded == true
`);
  assert.equal(anchorRes.ok, true, anchorRes.ok ? '' : anchorRes.errors.join('; '));
  if (anchorRes.ok) {
    assert.equal(anchorRes.checks[0].passed, true);
    assert.equal(anchorRes.checks[1].passed, true);
    const h0 = boundsOf(anchorRes.doc, 'h0.');
    const s1 = boundsOf(anchorRes.doc, 's1.');
    const s2 = boundsOf(anchorRes.doc, 's2.');
    // h0 center (0,0,5) stays fixed at (0,0,5)
    assert.ok(Math.abs(h0.cx - 0) < 1e-3 && Math.abs(h0.cy - 0) < 1e-3 && Math.abs(h0.cz - 5) < 1e-3);
    // s1 center (20,0,15) -> delta=(20,0,10) -> (40,0,25)
    assert.ok(Math.abs(s1.cx - 40) < 1e-3 && Math.abs(s1.cy - 0) < 1e-3 && Math.abs(s1.cz - 25) < 1e-3);
    // s2 center (0,20,25) -> delta=(0,20,20) -> (0,40,45)
    assert.ok(Math.abs(s2.cx - 0) < 1e-3 && Math.abs(s2.cy - 40) < 1e-3 && Math.abs(s2.cz - 45) < 1e-3);
  }

  // 3. z_ground=true (default) vs z_ground=false when an upper anchor pushes lower part below z=0
  const levelBase = `
part base_p:
  box b size=[20, 20, 10] anchor=base
part top_p:
  box t size=[10, 10, 10] anchor=base
place base_p as b0 at=[0, 0, 0]
place top_p as t0 at=[10, 0, 20]
`;
  const zGrounded = compileBarocad(`${levelBase}\nexplode radial=true factor=2 from=t0\ncheck min_z >= 0\ncheck grounded == true\n`);
  assert.equal(zGrounded.ok, true, zGrounded.ok ? '' : zGrounded.errors.join('; '));
  if (zGrounded.ok) {
    assert.equal(zGrounded.checks[0].passed, true);
    assert.equal(zGrounded.checks[1].passed, true);
    const b0 = boundsOf(zGrounded.doc, 'b0.');
    const t0 = boundsOf(zGrounded.doc, 't0.');
    // Raw delta for b0 is (0-10, 0-0, 5-25) = (-10, 0, -20) -> minZ=-20 -> zLift=+20
    assert.ok(Math.abs(b0.minZ - 0) < 1e-3, `expected b0 minZ=0, got ${b0.minZ}`);
    assert.ok(Math.abs(b0.cx - -10) < 1e-3, `expected b0 cx=-10, got ${b0.cx}`);
    assert.ok(Math.abs(t0.minZ - 40) < 1e-3, `expected t0 minZ=40, got ${t0.minZ}`);
  }

  const zRaw = compileBarocad(`${levelBase}\nexplode radial=true factor=2 from=t0 z_ground=false\n`);
  assert.equal(zRaw.ok, true, zRaw.ok ? '' : zRaw.errors.join('; '));
  if (zRaw.ok) {
    const b0 = boundsOf(zRaw.doc, 'b0.');
    const t0 = boundsOf(zRaw.doc, 't0.');
    assert.ok(Math.abs(b0.minZ - -20) < 1e-3, `expected raw b0 minZ=-20, got ${b0.minZ}`);
    assert.ok(Math.abs(t0.minZ - 20) < 1e-3, `expected raw t0 minZ=20, got ${t0.minZ}`);
  }

  // 4. Attached decal stays glued to its radially exploded host
  const decalRes = compileBarocad(`
material ink_white base="#f0f2f5" metalness=0.0 roughness=0.45
part base_plate:
  box base_body size=[60, 50, 8] at=[0, 0, 4]
part lid_plate:
  box lid_body size=[48, 40, 4] at=[0, 0, 2]
  engrave lid_body text="RAD" face=top size=9 depth=0.3 mode=decal material=ink_white at=[0, 0]
place base_plate as base
place lid_plate as lid at=[30, 0, 8]
explode radial=true factor=2 from=base
`);
  assert.equal(decalRes.ok, true, decalRes.ok ? '' : decalRes.errors.join('; '));
  if (decalRes.ok) {
    const base = boundsOf(decalRes.doc, 'base.base_body');
    const lid = boundsOf(decalRes.doc, 'lid.lid_body');
    const decal = boundsOf(decalRes.doc, '__text_decal_lid_body');
    assert.ok(Math.abs(base.cx - 0) < 1e-3);
    assert.ok(Math.abs(lid.cx - 60) < 1e-3, `expected lid cx=60, got ${lid.cx}`);
    assert.ok(decal.minX >= lid.minX - 1e-3 && decal.maxX <= lid.maxX + 1e-3, `decal X outside lid`);
    assert.ok(decal.minY >= lid.minY - 1e-3 && decal.maxY <= lid.maxY + 1e-3, `decal Y outside lid`);
    assert.ok(decal.minZ >= lid.maxZ - 0.1 && decal.minZ <= lid.maxZ + 0.5, `decal Z ${decal.minZ} not on lid top ${lid.maxZ}`);
    assert.equal(decalRes.doc.render?.materials?.[`barocad:decal:${decal.key}`], lid.key);
  }

  // 5. Validation refusals
  for (const [badSrc, pattern] of [
    ['box a size=[10,10,10]\nexplode radial=true grid=true', /cannot combine radial=true with grid=true or axis=/i],
    ['box a size=[10,10,10]\nexplode radial=true axis=x', /cannot combine radial=true with grid=true or axis=/i],
    ['box a size=[10,10,10]\nexplode radial=true gap=10', /does not accept gap=/i],
    ['box a size=[10,10,10]\nexplode radial=true factor=0.5', /finite scalar >= 1\.0/i],
    ['box a size=[10,10,10]\nexplode radial=true from=missing', /did not match any solid body/i],
    ['box a size=[10,10,10]\nexplode radial=true from=""', /non-empty part or instance id/i],
    ['box a size=[10,10,10]\nexplode radial=false', /requires either grid=true, radial=true, or axis=/i],
  ] as const) {
    const bad = compileBarocad(badSrc);
    assert.equal(bad.ok, false, `expected failure for: ${badSrc}`);
    if (!bad.ok) {
      assert.match(bad.errors[0]!, pattern, `unexpected error for "${badSrc}": ${bad.errors[0]}`);
    }
  }
});

test('explode radial/axis round-trip preserves exact BBox for multi-instance place, mirror, subassembly, and decals (#6396)', () => {
  // 1. Exact #6396 repro: multi-instance bolts with mirror=yz mirror_keep=false under explode radial=true factor=1.6
  const mirroredBoltsSrc = `
part base:
  box b size=[120, 120, 10] at=[0, 0, 5]

part bolt_m6:
  cylinder s r=5 h=20 at=[0, 0, 10]

place base as base_1 at=[0, 0, 0]
place bolt_m6 as bolt_1 at=[-42, -42, 10]
place bolt_m6 as bolt_2 at=[42, -42, 10]
place bolt_m6 as bolt_3 at=[-42, 42, 10]
place bolt_m6 as bolt_4 at=[42, 42, 10] mirror=yz mirror_keep=false

explode radial=true factor=1.6
`;
  const rtMirrored = verifyBarocadRoundTripFixedPoint(mirroredBoltsSrc, { maxAabbDiffMm: 1e-3 });
  assert.equal(rtMirrored.ok, true, `mirrored bolts explode radial failed: ${rtMirrored.errors.join('; ')}`);
  assert.ok(rtMirrored.maxAabbDiffMm <= 1e-3, `maxAabbDiffMm=${rtMirrored.maxAabbDiffMm}`);
  assert.ok(rtMirrored.volRelErr <= 1e-6, `volRelErr=${rtMirrored.volRelErr}`);

  // 2. Multi-instance part (origin-centered) keeps clean part/place grouping on radial explode
  const cleanInstSrc = `
part base:
  box b size=[120, 120, 10] at=[0, 0, 5]

part bolt_m6:
  cylinder s r=5 h=20

place base as base_1 at=[0, 0, 0]
place bolt_m6 as bolt_1 at=[-42, -42, 20]
place bolt_m6 as bolt_2 at=[42, -42, 20]
place bolt_m6 as bolt_3 at=[-42, 42, 20]
place bolt_m6 as bolt_4 at=[42, 42, 20] mirror=yz mirror_keep=false

explode radial=true factor=1.6
`;
  const cClean = compileBarocad(cleanInstSrc);
  assert.equal(cClean.ok, true, cClean.ok ? '' : cClean.errors.join('; '));
  if (cClean.ok) {
    const decClean = decompileStudioDocToBarocad(cClean.doc);
    assert.match(decClean, /part bolt_m6:/);
    assert.match(decClean, /mirror=yz mirror_keep=false/);
    assert.ok(
      cClean.instances.every((i) => i.instanceName !== 'bolt_1' || Math.abs(i.at[0] - -67.2) < 1e-3),
      `expected bolt_1 shifted to x=-67.2, got ${JSON.stringify(cClean.instances)}`,
    );
  }
  const rtClean = verifyBarocadRoundTripFixedPoint(cleanInstSrc, { maxAabbDiffMm: 1e-3 });
  assert.equal(rtClean.ok, true, `clean inst explode radial failed: ${rtClean.errors.join('; ')}`);

  // 3. Multi-instance part at different Z heights under explode axis=z factor=1.8
  const diffZSrc = `
part base:
  box b size=[100, 100, 10] at=[0, 0, 5]
part spacer:
  cylinder s r=8 h=10 at=[0, 0, 5]
place base as base_1 at=[0, 0, 0]
place spacer as sp_1 at=[-30, 0, 10]
place spacer as sp_2 at=[30, 0, 30]
place spacer as sp_3 at=[0, 30, 50] mirror=xz mirror_keep=false
explode axis=z factor=1.8
`;
  const rtDiffZ = verifyBarocadRoundTripFixedPoint(diffZSrc, { maxAabbDiffMm: 1e-3 });
  assert.equal(rtDiffZ.ok, true, `diff-Z explode axis=z failed: ${rtDiffZ.errors.join('; ')}`);
  assert.ok(rtDiffZ.maxAabbDiffMm <= 1e-3, `maxAabbDiffMm=${rtDiffZ.maxAabbDiffMm}`);

  // 4. Two instances of the same subassembly exploding radially diverge child poses cleanly
  const subAsmSrc = `
part flange:
  box f size=[24, 24, 6] at=[0, 0, 3]
part pin:
  cylinder p r=4 h=12 at=[0, 0, 6]
subassembly pair:
  place flange as fl at=[0, 0, 0]
  place pin as pn at=[0, 0, 6]
place pair as pair_1 at=[-40, 0, 0]
place pair as pair_2 at=[40, 0, 0]
explode radial=true factor=1.6
`;
  const rtSub = verifyBarocadRoundTripFixedPoint(subAsmSrc, { maxAabbDiffMm: 1e-3 });
  assert.equal(rtSub.ok, true, `subassembly explode radial failed: ${rtSub.errors.join('; ')}`);
  assert.ok(rtSub.maxAabbDiffMm <= 1e-3, `maxAabbDiffMm=${rtSub.maxAabbDiffMm}`);

  // 5. Multi-instance part with attached decal stays glued and round-trips accurately
  const decalMultiSrc = `
material ink_white base="#f0f2f5" metalness=0.0 roughness=0.45
part tag:
  box body size=[30, 20, 4] at=[0, 0, 2]
  engrave body text="OK" face=top size=6 depth=0.3 mode=decal material=ink_white at=[0, 0]
place tag as t1 at=[-40, -20, 0]
place tag as t2 at=[40, 20, 10]
explode radial=true factor=1.6
`;
  const rtDecal = verifyBarocadRoundTripFixedPoint(decalMultiSrc, { maxAabbDiffMm: 1e-3 });
  assert.equal(rtDecal.ok, true, `decal multi-instance explode radial failed: ${rtDecal.errors.join('; ')}`);
  assert.ok(rtDecal.maxAabbDiffMm <= 1e-3, `maxAabbDiffMm=${rtDecal.maxAabbDiffMm}`);
});

test('surface_extrude(line+arc) thicken produces exact analytic solid and fillets top edges without RADIUS_EXCEEDS_FACE (#6389)', () => {
  // Exact #6389 repro: line + non-tangent arc (~5 deg C0 kink) thickened both sides, then filleted on top.
  const makeThickenedSrc = (plane: string, side: 'normal' | 'reverse' | 'both') => `
sketch sk on ${plane}:
  move [0,0]
  line [30,0]
  arc to=[45,15] via=[41,4]
surface_extrude se from sk depth=20
thicken se t=3 dir=${side} as solid_wall
`;

  const vols: Record<string, number> = {};
  for (const side of ['normal', 'reverse', 'both'] as const) {
    const res = compileBarocad(makeThickenedSrc('xy', side));
    assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
    if (!res.ok) return;
    assert.equal(res.kernelErrors.length, 0);
    const breps = partBreps(res.doc);
    assert.equal(breps.length, 1);
    const b = breps[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    assert.equal(b.faces.length, 8, `side=${side}: expected 8 exact faces (6 planes + 2 cylinders), got ${b.faces.length}`);
    assert.equal(b.faces.filter((f) => /\.facet\d+$/.test(f.name ?? '')).length, 0, 'must not fall back to faceted mesh thickening');
    const planes = b.faces.filter((f) => f.analytic?.kind === 'plane').length;
    const cylinders = b.faces.filter((f) => f.analytic?.kind === 'cylinder').length;
    assert.equal(planes, 6);
    assert.equal(cylinders, 2);
    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true);
    if (!ev.ok) return;
    vols[side] = ev.bodies[0].volume;
  }
  assert.ok(
    Math.abs(vols.both - 0.5 * (vols.normal + vols.reverse)) < 0.05,
    `expected vol(both)=${vols.both} to match midpoint of normal=${vols.normal} and reverse=${vols.reverse}`,
  );

  // Off-XY plane (xz) produces identical exact volume and analytic topology.
  const xzRes = compileBarocad(makeThickenedSrc('xz', 'both'));
  assert.equal(xzRes.ok, true, xzRes.ok ? '' : xzRes.errors.join('; '));
  if (!xzRes.ok) return;
  const xzEval = evaluateDoc(xzRes.doc, 1);
  assert.equal(xzEval.ok, true);
  if (!xzEval.ok) return;
  assert.ok(Math.abs(xzEval.bodies[0].volume - vols.both) < 0.1, `xz vol=${xzEval.bodies[0].volume} vs xy vol=${vols.both}`);

  // Fillet r=0.8 on top edges: must not emit RADIUS_EXCEEDS_FACE from tiny faceted strips.
  const filletSrc = `${makeThickenedSrc('xy', 'both')}\nfillet solid_wall r=0.8 edges=top\n`;
  const filletRes = compileBarocad(filletSrc);
  assert.equal(filletRes.ok, true, filletRes.ok ? '' : filletRes.errors.join('; '));
  if (!filletRes.ok) return;
  assert.equal(filletRes.kernelErrors.length, 0);
  const filletWarnings = filletRes.warnings.join('\n');
  assert.equal(/RADIUS_EXCEEDS_FACE/.test(filletWarnings), false, `unexpected RADIUS_EXCEEDS_FACE warning: ${filletWarnings}`);
  assert.equal(/\(1\/24 edges/.test(filletWarnings), false, `must not regress to 1/24 faceted edges: ${filletWarnings}`);
  assert.ok(
    filletWarnings.length === 0 || /\(4\/6 edges/.test(filletWarnings),
    `expected full fillet or 4/6 exact-edge parity, got: ${filletWarnings}`,
  );
  const filletBrep = partBreps(filletRes.doc)[0].brep;
  assert.equal(checkBrep(filletBrep, { strict: true }).valid, true);
});

test('selector DSL parses edge/face where(...) and min/max predicates and rejects malformed inputs (#6380)', () => {
  assert.deepEqual(parseEdgeWhereSelector('axis=z, x>0', 'where(axis=z, x>0)'), [
    { kind: 'axis', axis: 'z' },
    { kind: 'coord', axis: 'x', op: '>', value: 0 },
  ]);
  assert.deepEqual(parseEdgeWhereSelector('concave, z>=10, y=max', 'where(concave, z>=10, y=max)'), [
    { kind: 'dihedral', sign: 'concave' },
    { kind: 'coord', axis: 'z', op: '>=', value: 10 },
    { kind: 'extremum', axis: 'y', extremum: 'max' },
  ]);
  assert.deepEqual(parseEdgeWhereSelector('convex, x!=0, z<=20', 'where(convex, x!=0, z<=20)'), [
    { kind: 'dihedral', sign: 'convex' },
    { kind: 'coord', axis: 'x', op: '!=', value: 0 },
    { kind: 'coord', axis: 'z', op: '<=', value: 20 },
  ]);

  assert.equal(isFaceSelectorDsl('max(z)'), true);
  assert.equal(isFaceSelectorDsl('min(x)'), true);
  assert.equal(isFaceSelectorDsl('where(planar, normal=+z, z=max)'), true);
  assert.equal(isFaceSelectorDsl('top'), false);
  assert.equal(isFaceSelectorDsl('all'), false);

  assert.deepEqual(parseFaceSelectorDsl('max(z)'), { kind: 'extremum', axis: 'z', extremum: 'max', raw: 'max(z)' });
  assert.deepEqual(parseFaceSelectorDsl('min(y)'), { kind: 'extremum', axis: 'y', extremum: 'min', raw: 'min(y)' });
  assert.deepEqual(parseFaceSelectorDsl('where(planar, normal=+z, z=max)'), {
    kind: 'where',
    predicates: [
      { kind: 'surface', surface: 'planar' },
      { kind: 'normal', axis: 'z', sign: 1 },
      { kind: 'extremum', axis: 'z', extremum: 'max' },
    ],
    raw: 'where(planar, normal=+z, z=max)',
  });
  assert.deepEqual(parseFaceSelectorDsl('where(cylindrical, x<5)'), {
    kind: 'where',
    predicates: [
      { kind: 'surface', surface: 'cylindrical' },
      { kind: 'coord', axis: 'x', op: '<', value: 5 },
    ],
    raw: 'where(cylindrical, x<5)',
  });

  // Malformed / empty / unknown / non-finite / min-max with non-"=" operators.
  assert.throws(() => parseEdgeWhereSelector('', 'where()'), /empty/i);
  assert.throws(() => parseEdgeWhereSelector('   ', 'where(   )'), /empty/i);
  assert.throws(() => parseEdgeWhereSelector('axis=z, ', 'where(axis=z, )'), /empty|trailing/i);
  assert.throws(() => parseEdgeWhereSelector('axis=w', 'where(axis=w)'), /unknown edge predicate/i);
  assert.throws(() => parseEdgeWhereSelector('bogus', 'where(bogus)'), /unknown edge predicate/i);
  assert.throws(() => parseEdgeWhereSelector('x>NaN', 'where(x>NaN)'), /finite/i);
  assert.throws(() => parseEdgeWhereSelector('y<Infinity', 'where(y<Infinity)'), /finite/i);
  assert.throws(() => parseEdgeWhereSelector('z=-Infinity', 'where(z=-Infinity)'), /finite/i);
  assert.throws(() => parseEdgeWhereSelector('z=1e999', 'where(z=1e999)'), /non-finite/i);
  assert.throws(() => parseEdgeWhereSelector('z>max', 'where(z>max)'), /only supports "="/i);

  assert.throws(() => parseFaceSelectorDsl('max(w)'), /expected axis/i);
  assert.throws(() => parseFaceSelectorDsl('min()'), /expected axis/i);
  assert.throws(() => parseFaceSelectorDsl('where()'), /empty/i);
  assert.throws(() => parseFaceSelectorDsl('where(unclosed'), /Invalid face selector/i);
  assert.throws(() => parseFaceSelectorDsl('where(unknown_pred)'), /unknown face predicate/i);
  assert.throws(() => parseFaceSelectorDsl('where(normal=+w)'), /unknown face predicate/i);
  assert.throws(() => parseFaceSelectorDsl('where(z>=NaN)'), /finite/i);
  assert.throws(() => parseFaceSelectorDsl('where(z!=min)'), /only supports "="/i);
});

test('selector DSL end-to-end fillet/chamfer edges=where(...) and paint_face face=max/min/where (#6380)', () => {
  // 1. fillet edges=where(axis=z, x>0) fillets only the 2 +X vertical edges of a centered box.
  const filletSrc = `
box b size=[40, 30, 20]
fillet b r=2 edges=where(axis=z, x>0)
`;
  const filletRes = compileBarocad(filletSrc);
  assert.equal(filletRes.ok, true, filletRes.ok ? '' : filletRes.errors.join('; '));
  if (!filletRes.ok) return;
  assert.equal(filletRes.kernelErrors.length, 0);
  const filletEv = evaluateDoc(filletRes.doc, 1);
  assert.equal(filletEv.ok, true);
  if (!filletEv.ok) return;
  const expectedFilletVol = 40 * 30 * 20 - 2 * 20 * (4 - Math.PI);
  assert.ok(
    Math.abs(filletEv.bodies[0].volume - expectedFilletVol) < 0.5,
    `expected volume ~${expectedFilletVol.toFixed(2)}, got ${filletEv.bodies[0].volume.toFixed(2)}`,
  );

  // 2. chamfer edges=where(concave, z>4) on an L-shaped unioned solid selects the interior concave edge at z=5.
  const chamferSrc = `
box base size=[40, 30, 10]
box riser size=[15, 30, 12] at=[12.5, 0, 11]
union base riser as l_part
chamfer l_part d=1.5 edges=where(concave, z>4)
`;
  const chamferRes = compileBarocad(chamferSrc);
  assert.equal(chamferRes.ok, true, chamferRes.ok ? '' : chamferRes.errors.join('; '));
  if (!chamferRes.ok) return;
  assert.equal(chamferRes.kernelErrors.length, 0);
  assert.equal(chamferRes.warnings.length, 0, `unexpected warnings: ${chamferRes.warnings.join('; ')}`);
  const chamferEv = evaluateDoc(chamferRes.doc, 1);
  assert.equal(chamferEv.ok, true);
  if (!chamferEv.ok) return;
  // Adding a concave chamfer fills the valley, strictly increasing volume over base+riser.
  const baseVol = 40 * 30 * 10 + 15 * 30 * 12;
  assert.ok(chamferEv.bodies[0].volume > baseVol, `expected volume > ${baseVol}, got ${chamferEv.bodies[0].volume}`);

  // 3. paint_face with face=where(planar, normal=+z, z=max), face=min(z), and face=where(cylindrical).
  const paintSrc = `
material alu base="#c0c8d0" metalness=0.9 roughness=0.2
box b size=[40, 30, 20]
paint_face b face=where(planar, normal=+z, z=max) material=alu
paint_face b face=min(z) color="#224466"
cylinder c d=16 h=25
paint_face c face=where(cylindrical) color="#ff5500"
`;
  const paintRes = compileBarocad(paintSrc);
  assert.equal(paintRes.ok, true, paintRes.ok ? '' : paintRes.errors.join('; '));
  if (!paintRes.ok) return;
  assert.equal(paintRes.kernelErrors.length, 0);
  const paintBodies = Object.values(paintRes.doc.bodies ?? {});
  const boxBody = paintBodies.find((p) => p.name === 'b');
  const cylBody = paintBodies.find((p) => p.name === 'c');
  assert.ok(boxBody?.faces, 'expected painted faces on box "b"');
  const boxColors = Object.values(boxBody.faces);
  assert.equal(boxColors.length, 2, 'expected exactly top (+Z) and bottom (-Z) faces painted on box');
  assert.ok(boxColors.includes('#c0c8d0'));
  assert.ok(boxColors.includes('#224466'));
  assert.ok(cylBody?.faces, 'expected painted faces on cylinder "c"');
  const cylColors = Object.values(cylBody.faces);
  assert.ok(cylColors.length >= 1 && cylColors.every((c) => c === '#ff5500'));

  // 4. Zero-match, unknown predicate, malformed, and non-finite cases MUST fail loudly.
  const badCases: readonly { readonly src: string; readonly re: RegExp }[] = [
    { src: 'box b size=[20,20,20]\nfillet b r=1 edges=where(axis=z, x>999)', re: /matched 0 edges/i },
    { src: 'box b size=[20,20,20]\nchamfer b d=1 edges=where(concave)', re: /matched 0 edges/i },
    { src: 'box b size=[20,20,20]\nfillet b r=1 edges=where()', re: /empty/i },
    { src: 'box b size=[20,20,20]\nfillet b r=1 edges=where(nope=1)', re: /unknown edge predicate/i },
    { src: 'box b size=[20,20,20]\nfillet b r=1 edges=where(x>NaN)', re: /finite/i },
    { src: 'box b size=[20,20,20]\nfillet b r=1 edges=where(axis=z, x>0', re: /Unterminated/i },
    { src: 'box b size=[20,20,20]\npaint_face b face=where(cylindrical) color="#ff0000"', re: /matched 0 faces/i },
    { src: 'box b size=[20,20,20]\npaint_face b face=where(normal=+z, z>999) color="#ff0000"', re: /matched 0 faces/i },
    { src: 'box b size=[20,20,20]\npaint_face b face=max(q) color="#ff0000"', re: /expected axis/i },
    { src: 'box b size=[20,20,20]\npaint_face b face=where(bogus) color="#ff0000"', re: /unknown face predicate/i },
  ];
  for (const tc of badCases) {
    const r = compileBarocad(tc.src);
    assert.equal(r.ok, false, `expected failure for:\n${tc.src}`);
    if (!r.ok) {
      assert.match(r.errors.join('\n'), tc.re, `unexpected error for:\n${tc.src}`);
    }
  }
});

test('#6387: shell multi-thickness (floor_t, ceiling_t, face_thickness) matches exact closed-form volumes, round-trips losslessly, and refuses invalid specs', () => {
  // 1. Open-top box 40x30x20, side wall t=2, floor_t=4
  const floorSrc = 'box b size=[40, 30, 20]\nshell b t=2 open=top floor_t=4';
  const floorRes = compileBarocad(floorSrc);
  assert.equal(floorRes.ok, true, floorRes.ok ? '' : floorRes.errors.join('; '));
  if (!floorRes.ok) return;
  const floorEval = evaluateDoc(floorRes.doc);
  assert.equal(floorEval.ok, true, floorEval.ok ? '' : floorEval.error.message);
  if (!floorEval.ok) return;
  const expectedFloorVol = 40 * 30 * 20 - (40 - 4) * (30 - 4) * (20 - 4);
  assert.ok(
    Math.abs(floorEval.bodies[0].volume - expectedFloorVol) < 1e-2,
    `expected floor_t shell volume ${expectedFloorVol}, got ${floorEval.bodies[0].volume}`,
  );
  const floorDecomp = decompileStudioDocToBarocad(floorRes.doc);
  assert.match(floorDecomp, /shell b t=2 open=top floor_t=4\b/);
  const floorRt = verifyBarocadScript(floorSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(floorRt.ok, true, floorRt.errors.join('; '));
  assert.ok((floorRt.roundTripVolRelErr ?? 1) < 1e-4, `floor_t RT err=${floorRt.roundTripVolRelErr}`);

  // 2. Closed box 40x30x20, side wall t=2, floor_t=5, ceiling_t=3
  const closedSrc = 'box b size=[40, 30, 20]\nshell b t=2 open=none floor_t=5 ceiling_t=3';
  const closedRes = compileBarocad(closedSrc);
  assert.equal(closedRes.ok, true, closedRes.ok ? '' : closedRes.errors.join('; '));
  if (!closedRes.ok) return;
  const closedEval = evaluateDoc(closedRes.doc);
  assert.equal(closedEval.ok, true, closedEval.ok ? '' : closedEval.error.message);
  if (!closedEval.ok) return;
  const expectedClosedVol = 40 * 30 * 20 - (40 - 4) * (30 - 4) * (20 - 5 - 3);
  assert.ok(
    Math.abs(closedEval.bodies[0].volume - expectedClosedVol) < 1e-2,
    `expected closed caps shell volume ${expectedClosedVol}, got ${closedEval.bodies[0].volume}`,
  );
  const closedDecomp = decompileStudioDocToBarocad(closedRes.doc);
  assert.match(closedDecomp, /shell b t=2 open=none floor_t=5 ceiling_t=3\b/);
  const closedRt = verifyBarocadScript(closedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(closedRt.ok, true, closedRt.errors.join('; '));
  assert.ok((closedRt.roundTripVolRelErr ?? 1) < 1e-4, `closed caps RT err=${closedRt.roundTripVolRelErr}`);

  // 3. Asymmetric box 50x40x30, open=top, face_thickness map on all 5 kept walls
  const mapSrc = 'box b size=[50, 40, 30]\nshell b t=2 open=top face_thickness={bottom=5, left=3, right=4, front=2.5, back=3.5}';
  const mapRes = compileBarocad(mapSrc);
  assert.equal(mapRes.ok, true, mapRes.ok ? '' : mapRes.errors.join('; '));
  if (!mapRes.ok) return;
  const mapEval = evaluateDoc(mapRes.doc);
  assert.equal(mapEval.ok, true, mapEval.ok ? '' : mapEval.error.message);
  if (!mapEval.ok) return;
  const expectedMapVol = 50 * 40 * 30 - (50 - 2.5 - 3.5) * (40 - 3 - 4) * (30 - 5);
  assert.ok(
    Math.abs(mapEval.bodies[0].volume - expectedMapVol) < 1e-2,
    `expected asymmetric face_thickness volume ${expectedMapVol}, got ${mapEval.bodies[0].volume}`,
  );
  const mapDecomp = decompileStudioDocToBarocad(mapRes.doc);
  const mapRtCompile = compileBarocad(mapDecomp);
  assert.equal(mapRtCompile.ok, true, mapRtCompile.ok ? '' : mapRtCompile.errors.join('; '));
  if (!mapRtCompile.ok) return;
  const mapRtEval = evaluateDoc(mapRtCompile.doc);
  assert.equal(mapRtEval.ok, true, mapRtEval.ok ? '' : mapRtEval.error.message);
  if (!mapRtEval.ok) return;
  assert.ok(
    Math.abs(mapRtEval.bodies[0].volume - expectedMapVol) < 1e-2,
    `round-tripped asymmetric volume ${mapRtEval.bodies[0].volume} != ${expectedMapVol}\ndecompiled:\n${mapDecomp}`,
  );

  // 4. Parametric expression support for floor_t
  const paramRes = compileBarocad('param tb = 4\nbox b size=[40, 30, 20]\nshell b t=2 open=top floor_t=tb');
  assert.equal(paramRes.ok, true, paramRes.ok ? '' : paramRes.errors.join('; '));
  if (paramRes.ok) {
    const paramEval = evaluateDoc(paramRes.doc);
    assert.equal(paramEval.ok, true, paramEval.ok ? '' : paramEval.error.message);
    if (paramEval.ok) {
      assert.ok(Math.abs(paramEval.bodies[0].volume - expectedFloorVol) < 1e-2);
    }
  }

  // 5. Invalid / negative / non-finite / unknown-face / prototype-key / conflict refusals
  const badShells: readonly { readonly src: string; readonly re: RegExp }[] = [
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top floor_t=0', re: /positive finite/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top floor_t=-2', re: /positive finite/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top floor_t=1/0', re: /division by zero|positive finite/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=none ceiling_t=-1', re: /positive finite/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={}', re: /cannot be empty/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={diagonal=3}', re: /Unknown shell face_thickness face/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={__proto__=3}', re: /Invalid shell face_thickness face key/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={constructor=3}', re: /Invalid shell face_thickness face key/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={bottom=3, bottom=4}', re: /Duplicate shell thickness override/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top floor_t=3 face_thickness={bottom=4}', re: /Duplicate shell thickness override/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top ceiling_t=3', re: /cannot set thickness for open face "top"/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness=bottom=3', re: /expected \{face=thickness/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={{bottom=3}}', re: /nested braces/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={bottom=0}', re: /positive finite/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={bottom=-2}', re: /positive finite/i },
    { src: 'box b size=[20,20,20]\nshell b t=2 open=top face_thickness={bottom=1/0}', re: /division by zero|positive finite/i },
  ];
  for (const tc of badShells) {
    const r = compileBarocad(tc.src);
    assert.equal(r.ok, false, `expected failure for:\n${tc.src}`);
    if (!r.ok) {
      assert.match(r.errors.join('\n'), tc.re, `unexpected error for:\n${tc.src}`);
    }
  }
});

test('variable-radius fillet r1=/r2= compiles genuine radii stations, passes strict B-Rep, decompiles, and refuses invalid inputs (#6388)', () => {
  const evalSingleVol = (src: string): { vol: number; res: Extract<ReturnType<typeof compileBarocad>, { ok: true }> } => {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, res.ok ? '' : `compile failed for:\n${src}\n${res.errors.join('; ')}`);
    assert.equal(res.kernelErrors.length, 0, `kernel errors for:\n${src}\n${res.kernelErrors.join('; ')}`);
    assert.equal(res.warnings.length, 0, `unexpected warnings for:\n${src}\n${res.warnings.join('; ')}`);
    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true);
    if (!ev.ok) throw new Error('eval failed');
    assert.equal(ev.bodies.length, 1);
    const breps = partBreps(res.doc);
    assert.ok(breps.length >= 1);
    for (const { brep } of breps) {
      assert.equal(checkBrep(brep, { strict: true }).valid, true, `strict B-Rep failed for:\n${src}`);
    }
    return { vol: ev.bodies[0].volume, res };
  };

  // 1. Single vertical edge: r1=1 -> r2=4 vs uniform r=1, r=2.5 (average), r=4.
  const boxVol = 40 * 40 * 30;
  const rSmall = evalSingleVol('box b size=[40,40,30]\nfillet b r=1 edges=where(axis=z, x>0, y>0)');
  const rAvg = evalSingleVol('box b size=[40,40,30]\nfillet b r=2.5 edges=where(axis=z, x>0, y>0)');
  const rLarge = evalSingleVol('box b size=[40,40,30]\nfillet b r=4 edges=where(axis=z, x>0, y>0)');
  const rVar = evalSingleVol('box b size=[40,40,30]\nfillet b r1=1 r2=4 edges=where(axis=z, x>0, y>0)');

  assert.ok(rLarge.vol < rVar.vol, `expected vol(r=4)=${rLarge.vol} < vol(r1=1,r2=4)=${rVar.vol}`);
  assert.ok(rVar.vol < rSmall.vol, `expected vol(r1=1,r2=4)=${rVar.vol} < vol(r=1)=${rSmall.vol}`);
  assert.ok(rSmall.vol < boxVol, `expected vol(r=1)=${rSmall.vol} < boxVol=${boxVol}`);

  // Verify the node stores true variable radii stations (not uniform average).
  const filletNode = rVar.res.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(filletNode && filletNode.kind === 'fillet', 'expected fillet node');
  assert.ok(Array.isArray(filletNode.radii) && filletNode.radii.length === 2, 'expected 2 radii stations');
  assert.equal(filletNode.radii[0].radius, 1);
  assert.equal(filletNode.radii[1].radius, 4);
  assert.equal(filletNode.radii[0].atEnd, true);
  assert.equal(filletNode.radii[1].atEnd, true);

  // Analytic linear-taper volume check: integral of (1 - pi/4) * r(t)^2 dt over L=30,
  // where r(t) = r1 + (r2 - r1) * t => mean(r^2) = (r1^2 + r1*r2 + r2^2) / 3 = 7,
  // vs uniform average r_avg = 2.5 => r_avg^2 = 6.25 (strictly smaller cut than tapered!).
  assert.ok(
    rVar.vol < rAvg.vol - 1,
    `expected tapered vol(${rVar.vol}) < uniform-average vol(${rAvg.vol}) since (r1^2+r1*r2+r2^2)/3=7 > 2.5^2=6.25`,
  );
  const expectedCut = (1 - Math.PI / 4) * 30 * (1 * 1 + 1 * 4 + 4 * 4) / 3;
  const actualCut = boxVol - rVar.vol;
  assert.ok(
    Math.abs(actualCut - expectedCut) < expectedCut * 0.08,
    `expected variable fillet cut ~${expectedCut.toFixed(2)} mm^3, got ${actualCut.toFixed(2)} mm^3`,
  );

  // Decompiler must preserve r1/r2 instead of collapsing to r=.
  const decompiled = decompileStudioDocToBarocad(rVar.res.doc);
  assert.match(decompiled, /\bfillet\s+b\s+r1=1\s+r2=4\b/, `decompiler dropped r1/r2:\n${decompiled}`);

  // 2. Parametric expressions for r1/r2.
  const rParam = evalSingleVol('param ra = 1mm\nparam rb = 4mm\nbox b size=[40,40,30]\nfillet b r1=ra r2=rb edges=where(axis=z, x>0, y>0)');
  assert.ok(Math.abs(rParam.vol - rVar.vol) < 1e-4, 'parametric r1/r2 must match literal r1/r2 volume');

  // 3. Disjoint multi-edge variable-radius fillet (4 vertical edges of box).
  const multiSmall = evalSingleVol('box b size=[40,40,30]\nfillet b r=1 edges=vertical');
  const multiLarge = evalSingleVol('box b size=[40,40,30]\nfillet b r=3 edges=vertical');
  const multiVar = evalSingleVol('box b size=[40,40,30]\nfillet b r1=1 r2=3 edges=vertical');
  assert.ok(
    multiLarge.vol < multiVar.vol && multiVar.vol < multiSmall.vol,
    `expected multi-edge monotonic volumes: ${multiLarge.vol} < ${multiVar.vol} < ${multiSmall.vol}`,
  );

  // 4. Strict validation refusals.
  const badVarCases: readonly { readonly src: string; readonly re: RegExp }[] = [
    { src: 'box b size=[20,20,20]\nfillet b r=2 r1=1 r2=3 edges=where(axis=z, x>0, y>0)', re: /cannot combine r=\/radius= with variable-radius r1=\/r2=/i },
    { src: 'box b size=[20,20,20]\nfillet b radius=2 r1=1 r2=3 edges=where(axis=z, x>0, y>0)', re: /cannot combine r=\/radius= with variable-radius r1=\/r2=/i },
    { src: 'box b size=[20,20,20]\nfillet b r1=2 edges=where(axis=z, x>0, y>0)', re: /requires both r1= and r2=/i },
    { src: 'box b size=[20,20,20]\nfillet b r2=2 edges=where(axis=z, x>0, y>0)', re: /requires both r1= and r2=/i },
    { src: 'box b size=[20,20,20]\nfillet b r1=0 r2=2 edges=where(axis=z, x>0, y>0)', re: /positive finite r1/i },
    { src: 'box b size=[20,20,20]\nfillet b r1=-1 r2=2 edges=where(axis=z, x>0, y>0)', re: /positive finite r1/i },
    { src: 'box b size=[20,20,20]\nfillet b r1=2 r2=0 edges=where(axis=z, x>0, y>0)', re: /positive finite r2/i },
    { src: 'box b size=[20,20,20]\nfillet b r1=2 r2=-3 edges=where(axis=z, x>0, y>0)', re: /positive finite r2/i },
    { src: 'box b size=[20,20,20]\nfillet b r1=1/0 r2=2 edges=where(axis=z, x>0, y>0)', re: /Division by zero|positive finite r1/i },
    { src: 'box b size=[20,20,20]\nfillet b r1=2 r2=0/0 edges=where(axis=z, x>0, y>0)', re: /Division by zero|positive finite r2/i },
    { src: 'cylinder c r=10 h=20\nfillet c r1=1 r2=3 edges=top', re: /closed loop|two distinct endpoints/i },
  ];
  for (const tc of badVarCases) {
    const r = compileBarocad(tc.src);
    assert.equal(r.ok, false, `expected failure for:\n${tc.src}`);
    if (!r.ok) {
      assert.match(r.errors.join('\n'), tc.re, `unexpected error for:\n${tc.src}`);
    }
  }
});

test('#6428 #6429: multi-thickness shell works on n10+ node IDs and after vertical fillet with exact B-Rep face names', () => {
  // #6428: 10 preceding boxes assign n30+ to bay; sliceMeshRemap must remap shell-walls open/walls/sigs.
  const src6428 = [
    ...Array.from({ length: 10 }, (_, i) => `box d${i} size=[5,5,5] at=[${i * 10},0,0] anchor=base`),
    'box bay size=[28,36,20] anchor=base at=[87,0,0]',
    'shell bay t=3 floor_t=5 face_thickness={left=4} open=top',
  ].join('\n');
  const r1 = compileBarocad(src6428);
  assert.equal(r1.ok, true, r1.ok ? '' : r1.errors.join('\n'));
  if (r1.ok) {
    const bay = partBreps(r1.doc).at(-1)!;
    const vol1 = brepMassProperties(bay.brep, 1).volume;
    assert.ok(Math.abs(vol1 - 10590) < 1e-4, `expected 10590 mm^3, got ${vol1}`);
    assert.equal(checkBrep(bay.brep, { strict: true }).valid, true);
    const r1Rt = compileBarocad(decompileStudioDocToBarocad(r1.doc));
    assert.equal(r1Rt.ok, true, r1Rt.ok ? '' : r1Rt.errors.join('\n'));
    if (r1Rt.ok) {
      const vol1Rt = brepMassProperties(partBreps(r1Rt.doc).at(-1)!.brep, 1).volume;
      assert.ok(Math.abs(vol1Rt - vol1) < 1e-4, `round-trip volume drift: ${vol1} vs ${vol1Rt}`);
    }
  }

  // #6429: fillet r=6 > wall t=4 preserves n3.face#1..#4 into shell-walls v2 & perFaceShell.
  const src6429Ok = [
    'box ch size=[110,72,22] anchor=base at=[0,0,4]',
    'fillet ch r=6 edges=vertical',
    'shell ch t=4 floor_t=6 open=top',
  ].join('\n');
  const r2 = compileBarocad(src6429Ok);
  assert.equal(r2.ok, true, r2.ok ? '' : r2.errors.join('\n'));
  if (r2.ok) {
    const ch = partBreps(r2.doc)[0];
    const vol2 = brepMassProperties(ch.brep, 1).volume;
    assert.equal(checkBrep(ch.brep, { strict: true }).valid, true);
    const r2Rt = compileBarocad(decompileStudioDocToBarocad(r2.doc));
    assert.equal(r2Rt.ok, true, r2Rt.ok ? '' : r2Rt.errors.join('\n'));
    if (r2Rt.ok) {
      const vol2Rt = brepMassProperties(partBreps(r2Rt.doc)[0].brep, 1).volume;
      assert.ok(Math.abs(vol2Rt - vol2) < 1e-4, `round-trip volume drift: ${vol2} vs ${vol2Rt}`);
    }
  }

  // #6429: fillet r=4 == wall t=4 must resolve n3.face#1..#4 and report [OFFSET_FOLDS], not unknown face "n3.face".
  const src6429Fold = [
    'box ch size=[110,72,22] anchor=base at=[0,0,4]',
    'fillet ch r=4 edges=vertical',
    'shell ch t=4 floor_t=6 open=top',
  ].join('\n');
  const r3 = compileBarocad(src6429Fold);
  assert.equal(r3.ok, false);
  if (!r3.ok) {
    assert.match(r3.errors.join('\n'), /OFFSET_FOLDS/);
    assert.equal(/unknown face "n3\.face"/i.test(r3.errors.join('\n')), false);
  }

  // #6446: variable fillet(r1/r2) followed by multi-thickness shell emits explicit refusal code + actionable guidance.
  const src6446 = [
    'box h size=[80,60,30] at=[0,0,15]',
    'fillet h r1=2.0 r2=6.0 edges=vertical',
    'shell h t=3.0 open=top floor_t=5.0 face_thickness={left=4.5}',
  ].join('\n');
  const r4 = compileBarocad(src6446, 'issue-6446', { strictChecks: false });
  assert.equal(r4.ok, false);
  if (!r4.ok) {
    const msg = r4.errors.join('\n');
    assert.match(msg, /SHELL_GENERAL_FACE_UNSUPPORTED/);
    assert.match(msg, /constant-radius|uniform shell|after shelling/i);
  }
});

test('#6388 sweep guide=<sketchId> compiles closed cubic rail + guide with lossless RT and refuses invalid guides', () => {
  const railPts: [number, number, number][] = [
    [160, 5, 35], [160, 40, 40], [80, 80, 80], [30, 80, 75], [-20, 80, 70], [-40, 40, 20], [-40, 5, 15],
    [-40, -30, 10], [-20, -60, 50], [30, -60, 55], [80, -60, 60], [160, -30, 30], [160, 5, 35],
  ];
  const guidePts: [number, number, number][] = railPts.map(([x, y, z]) => [x + 8, y, z + 12]);
  const knots = [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 4];
  const fmtNurbs = (pts: [number, number, number][]) =>
    `nurbs(pts=${JSON.stringify(pts)}, knots=${JSON.stringify(knots)}, degree=3)`;

  // Closed C2 cubic rail + offset closed C2 cubic guide -> exact manifold solid & lossless round-trip
  const okSrc = [
    'sketch prof on xz at=[160,5,35]:',
    '  rect w=2 h=2',
    'sketch rail on xy:',
    `  path ${fmtNurbs(railPts)}`,
    'sketch g on xy:',
    `  path ${fmtNurbs(guidePts)}`,
    'sweep ring profile=prof path=rail guide=g',
  ].join('\n');
  const okRes = compileBarocad(okSrc);
  assert.equal(okRes.ok, true, okRes.ok ? '' : okRes.errors.join('\n'));
  if (okRes.ok) {
    const ring = partBreps(okRes.doc)[0];
    assert.equal(checkBrep(ring.brep, { strict: true }).valid, true);
    const vol = brepMassProperties(ring.brep, 1).volume;
    assert.ok(Number.isFinite(vol) && vol > 0, `expected positive volume, got ${vol}`);
    const rtSrc = decompileStudioDocToBarocad(okRes.doc);
    assert.match(rtSrc, /sweep\s+ring\b.*\bguide=sk_\d+/);
    const rtRes = compileBarocad(rtSrc);
    assert.equal(rtRes.ok, true, rtRes.ok ? '' : rtRes.errors.join('\n'));
    if (rtRes.ok) {
      const volRt = brepMassProperties(partBreps(rtRes.doc)[0].brep, 1).volume;
      assert.ok(Math.abs(volRt - vol) < 1e-4, `round-trip volume drift: ${vol} vs ${volRt}`);
    }
  }

  // Open rail + guide= -> clean [SWEEP_GUIDE] refusal
  const openSrc = [
    'sketch prof on xz:',
    '  rect w=4 h=2',
    'sketch rail on xy:',
    '  path [[0,0], [20,0], [40,10]] smooth=true',
    'sketch g on xy:',
    '  path [[0,6], [20,6], [40,16]] smooth=true',
    'sweep bad profile=prof path=rail guide=g',
  ].join('\n');
  const openRes = compileBarocad(openSrc);
  assert.equal(openRes.ok, false);
  if (!openRes.ok) assert.match(openRes.errors.join('\n'), /SWEEP_GUIDE/);

  // Unknown guide sketch -> clean error
  const missingRes = compileBarocad([
    'sketch prof on xz at=[160,5,35]:',
    '  rect w=2 h=2',
    'sketch rail on xy:',
    `  path ${fmtNurbs(railPts)}`,
    'sweep bad profile=prof path=rail guide=nope',
  ].join('\n'));
  assert.equal(missingRes.ok, false);
  if (!missingRes.ok) assert.match(missingRes.errors.join('\n'), /Unknown guide sketch "nope"/);

  // Non-identifier guide value -> clean error
  const badIdentRes = compileBarocad([
    'sketch prof on xz at=[160,5,35]:',
    '  rect w=2 h=2',
    'sketch rail on xy:',
    `  path ${fmtNurbs(railPts)}`,
    'sweep bad profile=prof path=rail guide=123',
  ].join('\n'));
  assert.equal(badIdentRes.ok, false);
  if (!badIdentRes.ok) assert.match(badIdentRes.errors.join('\n'), /Invalid identifier "123"/);
});

test('B6 shell, blend & thread regressions (#6481, #6494, #6503, #6506, #6462, #6498): flush open loft/rail-revolve rims, replace_face fillet shell, multi-thickness tray shell, tangent corner bosses, and hollow external face_thread', () => {
  // 1. #6481: tapered smooth loft + shell open=[top, bottom] preserves exact grounding min_z == 0, max_z == 44
  const src6481 = [
    'sketch s0 on xy:',
    '  rect w=90 h=60 r=12',
    'sketch s1 on xy at=[0, 0, 22]:',
    '  rect w=76 h=48 r=10',
    'sketch s2 on xy at=[0, 0, 44]:',
    '  rect w=62 h=38 r=8',
    'loft shroud from [s0, s1, s2] smooth=true',
    'shell shroud t=2 open=[top, bottom]',
    'check min_z == 0',
  ].join('\n');
  const v6481 = verifyBarocadScript(src6481, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6481.ok, true, `#6481 failed: ${v6481.errors.join('; ')}`);
  assert.ok((v6481.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 2. #6494: rail_revolve dome (open=bottom) & cup (open=top) expand #1..#4 subfaces and keep flush rims
  const src6494Dome = [
    'sketch prof on xz:',
    '  move [0, 0]',
    '  line [24, 0]',
    '  bezier to=[0, 26] c1=[24, 14] c2=[12, 26]',
    '  close',
    'sketch rail on xy:',
    '  ellipse rx=24 ry=18',
    'rail_revolve bell_dome profile=prof rail=rail axis=z',
    'shell bell_dome t=2 open=bottom',
    'check min_z == 0',
  ].join('\n');
  const v6494 = verifyBarocadScript(src6494Dome, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6494.ok, true, `#6494 dome failed: ${v6494.errors.join('; ')}`);
  assert.ok((v6494.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 3. #6503: replace_face freeform crown + convex fillet r=3 + shell t=2 open=bottom
  const src6503 = [
    'box blk size=[56, 46, 26] anchor=base',
    'network_surface cap_s width=76 depth=66 u_crown=0 v_crown=0 mode=smooth u_samples=7 v_samples=7',
    'transform cap_s at=[0, 0, 26]',
    'replace_face blk face=top sheet=cap_s',
    'fillet blk r=3.0 edges=vertical',
    'shell blk t=2.0 open=bottom',
  ].join('\n');
  const v6503 = verifyBarocadScript(src6503, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6503.ok, true, `#6503 failed: ${v6503.errors.join('; ')}`);
  assert.ok((v6503.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 4. #6506: rounded-rect extrude + bottom fillet r=2 + multi-thickness shell (both floor_t=4 and floor_t=5) + boss face=floor
  for (const [tSide, floorT] of [[4, 4], [3, 5]] as const) {
    const src6506 = [
      'sketch s on xy:',
      '  rect w=110 h=70 r=8',
      'extrude tray from s depth=35',
      'fillet tray r=2 edges=bottom',
      `shell tray t=${tSide} open=top floor_t=${floorT}`,
      'boss tray od=10 id=4 h=12 at=[30, 15] face=floor',
    ].join('\n');
    const v6506 = verifyBarocadScript(src6506, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v6506.ok, true, `#6506 (t=${tSide}, floor_t=${floorT}) failed: ${v6506.errors.join('; ')}`);
    assert.ok((v6506.roundTripVolRelErr ?? Infinity) <= 1e-6);
  }

  // 5. #6462: vertical-filleted shell + 4 wall-tangent corner bosses (and asymmetric face_thickness={left=5})
  const src6462 = [
    'box ch size=[110, 72, 22] anchor=base at=[0, 0, 4]',
    'with ch:',
    '  fillet r=6 edges=vertical',
    '  shell t=4 floor_t=6 open=top',
    '  boss od=8 id=3.2 h=14 at=[47, 28] face=floor style=corner',
    '  boss od=8 id=3.2 h=14 at=[-47, 28] face=floor style=corner',
    '  boss od=8 id=3.2 h=14 at=[-47, -28] face=floor style=corner',
    '  boss od=8 id=3.2 h=14 at=[47, -28] face=floor style=corner',
  ].join('\n');
  const v6462 = verifyBarocadScript(src6462, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6462.ok, true, `#6462 failed: ${v6462.errors.join('; ')}`);
  assert.ok((v6462.roundTripVolRelErr ?? Infinity) <= 1e-6);

  const asym6462 = [
    'box ch size=[110, 72, 22] anchor=base at=[0, 0, 4]',
    'fillet ch r=6 edges=vertical',
    'shell ch t=4 floor_t=6 face_thickness={left=5} open=top',
    'boss ch od=8 id=3.2 h=14 at=[47, 27] face=floor style=corner',
  ].join('\n');
  const vAsym6462 = verifyBarocadScript(asym6462, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vAsym6462.ok, true, `#6462 asymmetric failed: ${vAsym6462.errors.join('; ')}`);

  // 6. #6498: hollow tube external face_thread mode=modeled preserves inner bore volume cleanly
  const src6498 = [
    'tube mnt od=36 id=16 h=20 anchor=base',
    'face_thread mnt face=outer mode=modeled pitch=1.5 len=12',
  ].join('\n');
  const solidRef6498 = [
    'cylinder mnt r=18 h=20 anchor=base',
    'face_thread mnt face=outer mode=modeled pitch=1.5 len=12',
  ].join('\n');
  const v6498 = verifyBarocadScript(src6498, { strictBrep: true, checkRoundTrip: true });
  const vSolid6498 = verifyBarocadScript(solidRef6498, { strictBrep: true });
  assert.equal(v6498.ok, true, `#6498 failed: ${v6498.errors.join('; ')}`);
  assert.equal(vSolid6498.ok, true);
  const expectedBoreVol = Math.PI * 8 * 8 * 20;
  assert.ok(Math.abs((vSolid6498.totalVolumeMm3 - v6498.totalVolumeMm3) - expectedBoreVol) <= 1e-2);
});

test('#6724: disjoint mirror ... keep=true preserves original + reflected bodies and decompiles keep=true cleanly', () => {
  const boxSrc = [
    'box b_l size=[20,20,20] at=[-40,0,10]',
    'mirror b_r from b_l across yz keep=true',
  ].join('\n');
  const cBox = compileBarocad(boxSrc);
  assert.equal(cBox.ok, true, cBox.ok ? '' : cBox.errors.join('; '));
  if (cBox.ok) {
    assert.deepEqual(cBox.warnings, []);
    assert.equal(cBox.evaluatedBodyCount, 2);
    assert.equal(Object.keys(cBox.doc.bodies ?? {}).length, 2);
    const names = Object.values(cBox.doc.bodies ?? {}).map((b) => b.name).sort();
    assert.deepEqual(names, ['b_l', 'b_r']);
    const dsl = decompileStudioDocToBarocad(cBox.doc);
    assert.match(dsl, /mirror b_r from b_l across yz keep=true/);
  }
  const fpBox = verifyBarocadRoundTripFixedPoint(boxSrc);
  assert.equal(fpBox.ok, true, `#6724 box fp failed: ${fpBox.errors.join('; ')}`);
  assert.equal(fpBox.bodyCount, 2);

  // Cylinder, sheet+flange+hem, drivetrain (3 -> 6), scale+mirror, and datum xy z=25
  for (const [label, src, expectedBodies] of [
    ['cylinder', 'cylinder c_l r=8 h=20 at=[-30,0,10]\nmirror c_r from c_l across yz keep=true', 2],
    [
      'sheet+flange+hem',
      'sketch s on xy at=[30,0,0]:\n  rect w=20 h=20\nsheet sh from s t=2 r=2\nflange sh edge=right len=15 angle=90\nhem sh edge=left len=6 gap=1\nmirror sh_m from sh across yz keep=true',
      2,
    ],
    [
      'drivetrain 3->6',
      'shaft s1 steps=[[10,30]] at=[40,0,0]\nbearing brg1 od=22 id=10 w=7 at=[40,0,10]\ngear g1 teeth=16 module=1.5 h=8 bore=10 at=[40,0,20]\nmirror s2 from s1 across yz keep=true\nmirror brg2 from brg1 across yz keep=true\nmirror g2 from g1 across yz keep=true',
      6,
    ],
    ['scale+mirror', 'box b_l size=[20,20,20] at=[-40,0,10]\nscale b_l factor=1.2\nmirror b_r from b_l across yz keep=true', 2],
    ['datum xy z=25', 'datum mid_z plane=xy z=25\nbox b_l size=[20,20,20] at=[0,0,0]\nmirror b_r from b_l across mid_z keep=true', 2],
  ] as const) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `${label} compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (c.ok) {
      assert.equal(c.evaluatedBodyCount, expectedBodies, `${label}: expected ${expectedBodies} bodies`);
      assert.match(decompileStudioDocToBarocad(c.doc), /mirror\s+\w+\s+from\s+\w+\s+across\s+\w+\s+keep=true/);
    }
    const fp = verifyBarocadRoundTripFixedPoint(src);
    assert.equal(fp.ok, true, `${label} fp failed: ${fp.errors.join('; ')}`);
    assert.equal(fp.bodyCount, expectedBodies, `${label}: expected fp bodyCount=${expectedBodies}`);
  }
});

