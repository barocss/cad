import test from 'node:test';
import assert from 'node:assert/strict';
import { dimNumber, dimParameterNames, dimUsesParameter, renameDimParameter } from '../src/doc/dim';
import { emptyDoc, type SketchNode } from '../src/engine/doc';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc } from '../src/engine/evaluate';
import { renameParameter, removeParameter, parameterUses, parameterUsages, withParameters } from '../src/engine/parameters';
import { evaluatePlaneAlongPathNode } from '../src/engine/planeAlongPath';
import { CoreModelNodeSchema } from '../src/schema/nodes';
import { checkNode } from '../src/chat/features';
import { profileOf } from '../src/sketch/loops';
import { rebindDims, sketchShapes } from '../src/sketch/reopen';
import { sketchDxf } from '../src/sketch/dxf';
import { shapeSnaps } from '../src/sketch/osnap';
import { profileMiddle, profileRings } from '../src/app/profiles';
import type { SketchShape } from '../src/sketch/types';

test('dim.ts supports trig, hyperbolic, exponents, constants, and safe parameter renaming', () => {
  const expr = { expr: 'amp * sin(pi / 6) + cosh(0) + base^2' };
  assert.ok(Math.abs(dimNumber(expr, { amp: 10, base: 3 }) - 15) < 1e-12);
  assert.deepEqual([...dimParameterNames(expr)].sort(), ['amp', 'base']);
  assert.equal(dimUsesParameter(expr, 'amp'), true);
  assert.equal(dimUsesParameter(expr, 'sin'), false);
  assert.deepEqual(renameDimParameter(expr, 'amp', 'radius'), { expr: 'radius * sin(pi / 6) + cosh(0) + base^2' });
});

test('Zod schemas validate equation-curve sketch nodes and reject angular units in explicit mode', () => {
  const okParam = CoreModelNodeSchema.safeParse({
    kind: 'sketch',
    profile: 'equation-curve',
    mode: 'parametric',
    xExpr: '20 * cos(t)',
    yExpr: '20 * sin(t)',
    tMin: 0,
    tMax: 6.283185307179586,
    rangeUnit: 'rad',
    samples: 64,
    close: 'none',
  });
  assert.equal(okParam.success, true);

  const okExplicit = CoreModelNodeSchema.safeParse({
    kind: 'sketch',
    profile: 'equation-curve',
    mode: 'explicit',
    yExpr: '10 * sin(x / 10) + 15',
    xMin: 0,
    xMax: 60,
    rangeUnit: 'mm',
    close: 'x-axis',
  });
  assert.equal(okExplicit.success, true);

  const badExplicitUnit = CoreModelNodeSchema.safeParse({
    kind: 'sketch',
    profile: 'equation-curve',
    mode: 'explicit',
    yExpr: '10 * sin(x / 10) + 15',
    xMin: 0,
    xMax: 60,
    rangeUnit: 'deg',
    close: 'x-axis',
  });
  assert.equal(badExplicitUnit.success, false);
});

test('sketcher profileOf, open+polyline chain closing, reopen/rebindDims, osnap, and DXF export handle equation curves', () => {
  // 1. Standalone closed Equation Curve + circular hole inside it
  const outerEq: SketchShape = {
    kind: 'equation-curve',
    mode: 'parametric',
    xExpr: '22 * cos(t) + 3 * cos(3 * t)',
    yExpr: '22 * sin(t) + 3 * sin(3 * t)',
    tMin: 0,
    tMax: 2 * Math.PI,
    rangeUnit: 'rad',
    samples: 64,
    close: 'none',
  };
  const bore: SketchShape = { kind: 'circle', c: [0, 0], r: 5 };
  const built = profileOf([outerEq, bore]);
  assert.ok(!('error' in built), 'error' in built ? built.error : '');
  assert.equal(built.node.profile, 'equation-curve');
  assert.equal(built.node.holes?.length, 1);

  const dxf = sketchDxf(built.node, {});
  assert.match(dxf.text, /SPLINE/);
  assert.match(dxf.text, /HOLES/);

  // 2. Reopen & rebindDims preserves parameter bindings on bounds
  const storedParameterized: SketchNode = {
    kind: 'sketch',
    profile: 'equation-curve',
    mode: 'parametric',
    xExpr: 'R * cos(t)',
    yExpr: 'R * sin(t)',
    tMin: 0,
    tMax: { parameter: 'span' },
    rangeUnit: 'rad',
    close: 'chord',
    sideTags: built.node.sideTags,
  };
  const reopened = sketchShapes(storedParameterized, { R: 18, span: Math.PI });
  assert.equal(reopened.shape?.kind, 'equation-curve');
  const nextBuilt = profileOf([reopened.shape!], { R: 18, span: Math.PI });
  assert.ok(!('error' in nextBuilt), 'error' in nextBuilt ? nextBuilt.error : '');
  const rebound = rebindDims(storedParameterized, nextBuilt.node, { R: 18, span: Math.PI });
  assert.deepEqual(rebound.dropped, []);
  assert.deepEqual((rebound.node as Extract<SketchNode, { profile: 'equation-curve' }>).tMax, { parameter: 'span' });

  // 3. Open Equation Curve + open polyline meeting its endpoints joins into a closed loop
  const openWave: SketchShape = {
    kind: 'equation-curve',
    mode: 'explicit',
    yExpr: '10 * sin(x / 10) + 15',
    xMin: 0,
    xMax: 20,
    rangeUnit: 'mm',
    close: 'none',
  };
  const endY = 10 * Math.sin(2) + 15;
  const startY = 15;
  const closingPoly: SketchShape = {
    kind: 'polygon',
    points: [[20, endY], [20, 0], [0, 0], [0, startY]],
    closed: false,
  };
  const joined = profileOf([openWave, closingPoly]);
  assert.ok(!('error' in joined), 'error' in joined ? joined.error : '');
  assert.equal(joined.node.profile, 'loop');
  assert.ok(joined.node.profile === 'loop' && joined.node.segments.some(s => s.kind === 'nurbs'));
  assert.ok(joined.node.profile === 'loop' && joined.node.segments.some(s => s.kind === 'line'));

  // 4. Snaps expose start, end, and mid points
  const snaps = shapeSnaps(openWave);
  assert.equal(snaps.filter(s => s.kind === 'end').length, 2);
  assert.equal(snaps.filter(s => s.kind === 'mid').length, 1);
});

test('document parameters track, rename, remove inside xExpr/yExpr, evaluate solids, plane-along-path, and .bcad round-trip', async () => {
  const baseDoc = {
    ...emptyDoc(),
    parameters: { amp: 6, pitch: 10, depth: 12 },
    nodes: [
      {
        kind: 'sketch' as const,
        id: 'sk_eq',
        profile: 'equation-curve' as const,
        mode: 'explicit' as const,
        yExpr: 'amp * sin(x / pitch) + 14',
        xMin: 0,
        xMax: 40,
        rangeUnit: 'mm' as const,
        samples: 48,
        close: 'x-axis' as const,
      },
      {
        kind: 'extrude' as const,
        id: 'ex_eq',
        sketch: 0,
        height: { parameter: 'depth' },
      },
      {
        kind: 'plane-along-path' as const,
        id: 'pl_eq',
        source: { kind: 'sketch' as const, sketch: 0 },
        t: 0.5,
      },
    ],
  };

  assert.equal(parameterUses(baseDoc.nodes, 'amp'), 1);
  assert.equal(parameterUses(baseDoc.nodes, 'pitch'), 1);
  const usages = parameterUsages(baseDoc, 'amp');
  assert.equal(usages.length, 1);
  assert.ok(usages[0].fields.some(f => f.includes('yExpr')));

  // Rename parameter updates formula cleanly without clobbering `sin` or `x`
  const renamed = renameParameter(baseDoc, 'amp', 'waveAmp');
  const skAfterRename = renamed.nodes[0] as Extract<SketchNode, { profile: 'equation-curve' }>;
  assert.equal(skAfterRename.yExpr, 'waveAmp * sin(x / pitch) + 14');

  // Remove parameter inlines numeric value into formula
  const removed = removeParameter(renamed, 'pitch');
  const skAfterRemove = removed.nodes[0] as Extract<SketchNode, { profile: 'equation-curve' }>;
  assert.equal(skAfterRemove.yExpr, 'waveAmp * sin(x / 10) + 14');

  // Evaluate full StudioDoc -> solid geometry + plane along path + profileRings/Middle + chat features checkNode
  const eval1 = evaluateDoc(renamed, 1);
  assert.equal(eval1.ok, true, eval1.ok ? '' : JSON.stringify(eval1.error));
  if (!eval1.ok) return;
  assert.equal(eval1.bodies.length, 1);
  const v1 = eval1.bodies[0].volume!;
  assert.ok(v1 > 5000);

  const taller = evaluateDoc(withParameters(renamed, { depth: 24 }), 2);
  assert.equal(taller.ok, true, taller.ok ? '' : JSON.stringify(taller.error));
  if (!taller.ok) return;
  const vTaller = taller.bodies[0].volume!;
  assert.ok(Math.abs(vTaller / v1 - 2) < 1e-6);

  const largerAmp = evaluateDoc(withParameters(renamed, { waveAmp: 9, depth: 12 }), 3);
  assert.equal(largerAmp.ok, true, largerAmp.ok ? '' : JSON.stringify(largerAmp.error));
  if (!largerAmp.ok) return;
  assert.ok(largerAmp.bodies[0].volume! > v1 * 1.05);

  const rings = profileRings(skAfterRename, renamed.parameters);
  assert.ok(rings[0].length > 20);
  const mid = profileMiddle(skAfterRename, renamed.parameters);
  assert.ok(Number.isFinite(mid[0]) && Number.isFinite(mid[1]));

  const planeRes = evaluatePlaneAlongPathNode(renamed, 2);
  assert.ok(planeRes.totalLength > 40);

  assert.equal(checkNode({
    kind: 'sketch',
    profile: 'equation-curve',
    mode: 'parametric',
    xExpr: 'waveAmp * cos(t)',
    yExpr: 'waveAmp * sin(t)',
    tMin: 0,
    tMax: 6.2831853,
    close: 'none',
  }, renamed.nodes, renamed.parameters), null);
  assert.notEqual(checkNode({
    kind: 'sketch',
    profile: 'equation-curve',
    mode: 'explicit',
    yExpr: 'sin(',
    xMin: 0,
    xMax: 10,
    close: 'x-axis',
  }, renamed.nodes, renamed.parameters), null);

  // .bcad save/open round-trip preserves exact equation-curve node & formulas
  const bytes = encodeStudioFile(renamed);
  const reopenedFile = await readStudioFile(bytes);
  assert.ok(!('error' in reopenedFile), 'error' in reopenedFile ? reopenedFile.error : '');
  const reopenedNode = reopenedFile.doc.nodes[0] as Extract<SketchNode, { profile: 'equation-curve' }>;
  assert.equal(reopenedNode.profile, 'equation-curve');
  assert.equal(reopenedNode.yExpr, 'waveAmp * sin(x / pitch) + 14');
});

test('Issue #1371: cad-model surfaces EQUATION_CURVE_ACCURACY friendly diagnostic on aliased curve while accepting controls & phase-shifted waves', async () => {
  const aliasedShape: Extract<SketchShape, { kind: 'equation-curve' }> = {
    kind: 'equation-curve',
    mode: 'explicit',
    yExpr: '3 - cos(pi*x)',
    xMin: 0,
    xMax: 128,
    rangeUnit: 'mm',
    samples: 9,
    close: 'x-axis',
  };
  const aliasedSketch = {
    kind: 'sketch' as const,
    id: 'wave',
    profile: 'equation-curve' as const,
    mode: 'explicit' as const,
    yExpr: '3 - cos(pi*x)',
    xMin: 0,
    xMax: 128,
    rangeUnit: 'mm' as const,
    samples: 9,
    close: 'x-axis' as const,
  };
  const aliasedDoc = {
    ...emptyDoc(),
    nodes: [
      aliasedSketch,
      { kind: 'extrude' as const, id: 'solid', sketch: 0, height: 8 },
    ],
  };

  const checkMsg = checkNode(aliasedSketch, aliasedDoc.nodes, aliasedDoc.parameters);
  assert.ok(checkMsg && /\[EQUATION_CURVE_ACCURACY\]/.test(checkMsg), `expected [EQUATION_CURVE_ACCURACY] from checkNode, got ${checkMsg}`);
  const aliasedProfile = profileOf([aliasedShape], aliasedDoc.parameters);
  assert.ok('error' in aliasedProfile && /\[EQUATION_CURVE_ACCURACY\]/.test(aliasedProfile.error), `expected [EQUATION_CURVE_ACCURACY] from profileOf, got ${JSON.stringify(aliasedProfile)}`);

  const aliasedEval = evaluateDoc(aliasedDoc, 1);
  assert.equal(aliasedEval.ok, false);
  if (!aliasedEval.ok) {
    assert.equal(aliasedEval.error.code, 'EQUATION_CURVE_ACCURACY');
    assert.equal(aliasedEval.error.title, 'Equation curve exceeds accuracy tolerance');
    assert.equal(aliasedEval.error.feature, 'wave');
    assert.match(aliasedEval.error.hint, /Increase samples/i);
    assert.equal(aliasedEval.error.diagnostic?.diagnosticCode, 'EQUATION_CURVE_ACCURACY');
    assert.ok((aliasedEval.error.diagnostic?.measured ?? 0) > 1.9);
  }

  for (const { yExpr, expectedVol } of [
    { yExpr: '2', expectedVol: 2048 },
    { yExpr: '3 - cos(pi*x/64)', expectedVol: 3072 },
  ]) {
    const sk = { ...aliasedSketch, yExpr };
    const shape: SketchShape = { ...aliasedShape, yExpr };
    assert.equal(checkNode(sk, [sk], {}), null);
    const prof = profileOf([shape], {});
    assert.ok(!('error' in prof) && prof.node.profile === 'equation-curve', 'error' in prof ? prof.error : '');
    const ctrlEval = evaluateDoc({
      ...emptyDoc(),
      nodes: [sk, { kind: 'extrude' as const, id: 'solid', sketch: 0, height: 8 }],
    }, 2);
    assert.equal(ctrlEval.ok, true, ctrlEval.ok ? '' : JSON.stringify(ctrlEval.error));
    if (ctrlEval.ok) {
      assert.ok(Math.abs((ctrlEval.bodies[0].volume ?? 0) - expectedVol) < expectedVol * 1e-4);
    }
  }

  const shiftedDoc = {
    ...emptyDoc(),
    nodes: [
      {
        kind: 'sketch' as const,
        id: 'wave',
        profile: 'equation-curve' as const,
        mode: 'explicit' as const,
        yExpr: '3 - cos(pi*x + 0.7)',
        xMin: 0,
        xMax: 8,
        rangeUnit: 'mm' as const,
        samples: 48,
        close: 'x-axis' as const,
      },
      { kind: 'extrude' as const, id: 'solid', sketch: 0, height: 8 },
    ],
  };
  const shiftedEval = evaluateDoc(shiftedDoc, 3);
  assert.equal(shiftedEval.ok, true, shiftedEval.ok ? '' : JSON.stringify(shiftedEval.error));
  if (shiftedEval.ok) {
    assert.ok(Math.abs((shiftedEval.bodies[0].volume ?? 0) - 192) < 0.02);
  }
  const encoded = encodeStudioFile(shiftedDoc);
  const decoded = await readStudioFile(encoded);
  assert.ok(!('error' in decoded), 'error' in decoded ? decoded.error : '');
  const reloadedEval = evaluateDoc(decoded.doc, 4);
  assert.equal(reloadedEval.ok, true, reloadedEval.ok ? '' : JSON.stringify(reloadedEval.error));
  if (reloadedEval.ok) {
    assert.ok(Math.abs((reloadedEval.bodies[0].volume ?? 0) - 192) < 0.02);
  }
});
