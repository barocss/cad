import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  checkBrep,
  evaluateCadPart,
  extrudeProfileWithHoles,
  outputOf,
} from '@barocss/cad';
import { dot, faceGeometry, unit } from '@barocss/cad/plugin';
import {
  bendAllowance,
  buildSheetConvert,
  recognizeSheetBends,
  registerCadSheetOperations,
} from '../src/index.ts';

registerCadSheetOperations();

const failThrow = (code, msg) => {
  throw new Error(`[${code}] ${msg}`);
};

test('#3852 [1]: reconverting a bendTable sheet to kFactor strips stale per-bend table provenance', () => {
  const tableA = {
    id: 'shop-steel-a',
    material: 'CRS 1008',
    rows: [{ thickness: 2, radius: 2, angle: 90, kFactor: 0.36, estimate: true }],
  };
  const tableB = {
    id: 'shop-steel-b',
    material: 'CRS 1008',
    rows: [{ thickness: 2, radius: 2, angle: 90, kFactor: 0.41, estimate: true }],
  };

  // Start with a bendTable-governed flanged sheet body
  const initialRes = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, bendTable: tableA },
      { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 22, angle: 90 },
    ],
  });
  const flanged = outputOf(initialRes, 'fl');
  assert.equal(flanged.sheet.bends.length, 1);
  assert.equal(flanged.sheet.bends[0].table?.table, 'shop-steel-a');
  assert.equal(flanged.sheet.bends[0].kFactor, 0.36);

  // Re-convert to a direct kFactor via buildSheetConvert -> stale bend.table MUST be removed
  const reconvDirect = buildSheetConvert({
    targetBrep: flanged.brep,
    existingSheet: flanged.sheet,
    faceName: 'base.top',
    bendRadius: 2,
    rules: { kFactor: 0.44 },
    fail: failThrow,
  });
  assert.equal(reconvDirect.sheet.kFactor, 0.44);
  assert.equal(reconvDirect.sheet.bendTable, undefined);
  assert.equal(reconvDirect.sheet.bends.length, 1);
  assert.equal(reconvDirect.sheet.bends[0].kFactor, 0.44);
  assert.equal(reconvDirect.sheet.bends[0].table, undefined);
  assert.equal('table' in reconvDirect.sheet.bends[0], false, 'stale table key must be stripped');
  const expectedBa = bendAllowance(Math.PI / 2, 2, 2, 0.44);
  assert.ok(Math.abs(reconvDirect.sheet.bends[0].allowance - expectedBa) < 1e-5);

  // Re-convert via full evaluateCadPart sheet-convert feature -> stale bend.table MUST also be stripped
  const reconvFeatureRes = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, bendTable: tableA },
      { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 22, angle: 90 },
      { id: 'cv', kind: 'sheet-convert', target: 'fl', face: 'base.top', bendRadius: 2, kFactor: 0.44 },
    ],
  });
  const reconvOut = outputOf(reconvFeatureRes, 'cv');
  assert.equal(reconvOut.sheet.bends[0].kFactor, 0.44);
  assert.equal('table' in reconvOut.sheet.bends[0], false);

  // Re-converting from tableA to tableB replaces provenance cleanly
  const reconvTableB = buildSheetConvert({
    targetBrep: flanged.brep,
    existingSheet: flanged.sheet,
    faceName: 'base.top',
    bendRadius: 2,
    rules: { bendTable: tableB },
    fail: failThrow,
  });
  assert.equal(reconvTableB.sheet.bends[0].kFactor, 0.41);
  assert.equal(reconvTableB.sheet.bends[0].table?.table, 'shop-steel-b');
});

test('#3852 [2]: buildSheetConvert and recognizeSheetBends validate kFactor in [0, 1] and finite', () => {
  const bentRes = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 20, angle: 90 },
    ],
  });
  const bent = outputOf(bentRes, 'fl');

  const flatRes = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 2 },
    ],
  });
  const flat = outputOf(flatRes, 'ex');

  for (const badK of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.01, -1, 1.01, 2]) {
    // 1. recognizeSheetBends without fail callback throws RangeError
    assert.throws(
      () => recognizeSheetBends(bent.brep, 2, { kFactor: badK }),
      err => err instanceof RangeError && /kFactor.*must be finite and in \[0, 1\]/.test(err.message),
      `recognizeSheetBends(bent, kFactor=${String(badK)}) must throw RangeError`,
    );
    assert.throws(
      () => recognizeSheetBends(flat.brep, 2, { kFactor: badK }),
      err => err instanceof RangeError && /kFactor.*must be finite and in \[0, 1\]/.test(err.message),
      `recognizeSheetBends(flat, kFactor=${String(badK)}) must throw RangeError`,
    );

    // 2. recognizeSheetBends with fail callback invokes fail('PARAMETER', ...)
    assert.throws(
      () => recognizeSheetBends(bent.brep, 2, { kFactor: badK }, failThrow),
      /\[PARAMETER\].*kFactor.*must be finite and in \[0, 1\]/,
    );

    // 3. buildSheetConvert rejects invalid kFactor on both bent solids AND 0-bend flat plates
    assert.throws(
      () => buildSheetConvert({
        targetBrep: bent.brep,
        existingSheet: undefined,
        faceName: 'base.top',
        bendRadius: 2,
        rules: { kFactor: badK },
        fail: failThrow,
      }),
      /\[PARAMETER\].*kFactor.*must be finite and in \[0, 1\]/,
    );
    assert.throws(
      () => buildSheetConvert({
        targetBrep: flat.brep,
        existingSheet: undefined,
        faceName: 'ex.top',
        bendRadius: 2,
        rules: { kFactor: badK },
        fail: failThrow,
      }),
      /\[PARAMETER\].*kFactor.*must be finite and in \[0, 1\]/,
    );
  }

  // Exact boundary kFactor values 0 and 1 must be accepted
  for (const okK of [0, 1]) {
    const rec = recognizeSheetBends(bent.brep, 2, { kFactor: okK });
    assert.equal(rec.length, 1);
    assert.equal(rec[0].kFactor, okK);
    const conv = buildSheetConvert({
      targetBrep: flat.brep,
      existingSheet: undefined,
      faceName: 'ex.top',
      bendRadius: 2,
      rules: { kFactor: okK },
      fail: failThrow,
    });
    assert.equal(conv.sheet.kFactor, okK);
  }
});

test('#3852 [3]: measureBendAngleRad excludes perpendicular relief-notch cut walls adjacent to a 45° bend cylinder', () => {
  for (const targetAngle of [30, 45, 135]) {
    // Build a uniform 2 mm plate (100 × 60 mm) with a flange bent at targetAngle° along x = 100 (bend axis along Y).
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
        { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
        { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 30, angle: targetAngle },
      ],
    });
    const flanged = outputOf(res, 'fl');
    assert.equal(checkBrep(flanged.brep, { strict: true }).valid, true);

    // Locate the inner bend cylinder center so the relief-notch cut wall slices directly through
    // the inner bend cylinder regardless of bend setback (30°/45°/135°)!
    const origInner = flanged.brep.faces
      .map(f => faceGeometry(f))
      .find(g => g.kind === 'cylinder' && g.out === -1);
    assert.ok(origInner && origInner.kind === 'cylinder', `expected inner bend cylinder for ${targetAngle}°`);
    const notchX = origInner.c[0] + origInner.r * 0.25;

    // Cut a vertical relief notch across the bend zone (y ∈ [22, 38], slicing through the bend cylinder)
    // whose planar cut wall at x = notchX has normal (-1, 0, 0) — perpendicular to the bend axis (0, 1, 0)!
    // Before #3852, measureBendAngleRad treated that perpendicular cut wall as a skin face and returned 90°/135° instead of 30°/45°.
    const notch = extrudeProfileWithHoles({
      id: 'bend_relief_notch',
      outer: [
        { kind: 'line', start: [notchX, 22], end: [notchX + 25, 22] },
        { kind: 'line', start: [notchX + 25, 22], end: [notchX + 25, 38] },
        { kind: 'line', start: [notchX + 25, 38], end: [notchX, 38] },
        { kind: 'line', start: [notchX, 38], end: [notchX, 22] },
      ],
      from: -10,
      height: 50,
    });
    const notched = booleanAnalytic(flanged.brep, notch, 'difference');
    assert.equal(checkBrep(notched, { strict: true }).valid, true);

    // Verify the test geometry genuinely created a non-tangent planar wall perpendicular to cyl.a touching the inner bend cylinder!
    const loopById = new Map(notched.loops.map(l => [l.id, l]));
    const coedgeById = new Map(notched.coedges.map(c => [c.id, c]));
    const edgeToFaces = new Map();
    for (const face of notched.faces) {
      for (const loopId of face.loops) {
        const loop = loopById.get(loopId);
        if (!loop) continue;
        for (const cid of loop.coedges) {
          const ce = coedgeById.get(cid);
          if (!ce) continue;
          const list = edgeToFaces.get(ce.edge) ?? [];
          if (!list.includes(face)) list.push(face);
          edgeToFaces.set(ce.edge, list);
        }
      }
    }
    const innerCyls = notched.faces.filter(f => {
      const g = faceGeometry(f);
      return g.kind === 'cylinder' && g.out === -1;
    });
    assert.ok(innerCyls.length >= 1, `expected at least 1 inner bend cylinder for ${targetAngle}° notched bracket`);

    let sawPerpCutWall = false;
    for (const cylFace of innerCyls) {
      const cg = faceGeometry(cylFace);
      if (cg.kind !== 'cylinder') continue;
      const axis = unit(cg.a);
      for (const loopId of cylFace.loops) {
        const loop = loopById.get(loopId);
        if (!loop) continue;
        for (const cid of loop.coedges) {
          const ce = coedgeById.get(cid);
          if (!ce) continue;
          for (const adj of edgeToFaces.get(ce.edge) ?? []) {
            if (adj.id === cylFace.id) continue;
            const ag = faceGeometry(adj);
            if (ag.kind !== 'plane') continue;
            const an = unit(ag.n);
            // Cut wall at x=99 has |dot(an, axis)| === 0 and |dot(an, [1,0,0])| === 1
            if (Math.abs(dot(an, axis)) <= 0.05 && Math.abs(Math.abs(an[0]) - 1) < 1e-4) {
              sawPerpCutWall = true;
            }
          }
        }
      }
    }
    assert.equal(sawPerpCutWall, true, `notched ${targetAngle}° bend must have a perpendicular cut wall touching the bend cylinder`);

    const recognized = recognizeSheetBends(notched, 2, { kFactor: 0.44 });
    assert.ok(recognized.length >= 1, `expected recognized bend(s) for ${targetAngle}° notched bracket`);
    for (const bend of recognized) {
      assert.ok(
        Math.abs(bend.angle - targetAngle) < 1e-2,
        `expected exact ${targetAngle}° bend angle despite adjacent relief wall, got ${bend.angle}°`,
      );
      assert.ok(Math.abs(bend.radius - 2) < 1e-3, `expected 2 mm inner bend radius, got ${bend.radius}`);
    }

    const converted = buildSheetConvert({
      targetBrep: notched,
      existingSheet: undefined,
      faceName: 'base.top',
      bendRadius: 2,
      rules: { kFactor: 0.44 },
      fail: failThrow,
    });
    assert.ok(converted.sheet.bends.length >= 1);
    for (const bend of converted.sheet.bends) {
      assert.ok(
        Math.abs(bend.angle - targetAngle) < 1e-2,
        `buildSheetConvert expected exact ${targetAngle}°, got ${bend.angle}°`,
      );
    }
  }
});

test('#4197: flatPattern handles non-analytic cut wall with exact C0 interior knot without derivative crash', async () => {
  const { flatPattern } = await import('../dist/index.js');
  // Build a simple 2 mm plate with a through-hole, then replace the side cut face's analytic hint
  // with an equivalent degree-2 multi-span rational surface carrying an exact C0 interior knot at u=0.5.
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.5 },
      { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 20, angle: 90 },
    ],
  });
  const brep = structuredClone(outputOf(res, 'fl').brep);
  // Replace one planar outer thickness side face (not a skin or bend face) with a C0-interior-knot degree-2 NURBS surface
  // spanning the exact same plane so projectedNormal() is exercised across u = 0.5 (C0 knot multiplicity = degree = 2).
  const targetFace = brep.faces.find(f => f.name === 'base.side3' && f.surface.kind === 'surface');
  assert.ok(targetFace, 'expected base.side3 thickness cut face');
  const s = targetFace.surface;
  const p00 = s.controlPoints[0][0], p01 = s.controlPoints[0][1];
  const p10 = s.controlPoints[1][0], p11 = s.controlPoints[1][1];
  const mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  // Degree-2 B-spline in U with double interior knot at 0.5 (C0 knot!) representing the exact flat side wall
  targetFace.analytic = undefined;
  targetFace.surface = {
    kind: 'surface',
    id: s.id,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p00, p01],
      [mid(p00, p10, 0.25), mid(p01, p11, 0.25)],
      [mid(p00, p10, 0.5), mid(p01, p11, 0.5)],
      [mid(p00, p10, 0.75), mid(p01, p11, 0.75)],
      [p10, p11],
    ],
    weights: [[1, 1], [1, 1], [1, 1], [1, 1], [1, 1]],
  };
  const fp = flatPattern(brep, { thickness: 2, kFactor: 0.5, fixedFace: 'base.top' });
  assert.equal(fp.bends.length, 1);
  assert.ok(fp.loops.length >= 1 && fp.area > 0);
});
