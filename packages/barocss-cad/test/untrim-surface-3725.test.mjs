import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrep,
  checkBrep,
  evaluateCadPart,
  extractSurfaceIsoCurve,
  untrimSurfaceSheet,
} from '../dist/index.js';

const evalOut = (features, id) => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  const out = res.outputs.find(o => o.id === id);
  assert.ok(out, `expected output "${id}", got [${res.outputs.map(o => o.id).join(', ')}]`);
  return out;
};

/** Build a periodic freeform cubic NURBS tube whose seam (u=0 vs u=1) has controlled endpoint gap `seamGapMM`. */
function buildSmallGapPeriodicNurbsSheet(seamGapMM) {
  const r = 10;
  const h = 20;
  const nU = 9;
  const controlPoints = [];
  for (let i = 0; i < nU; i++) {
    const theta = (2 * Math.PI * i) / (nU - 1);
    const isLast = i === nU - 1;
    const x = r * Math.cos(theta) + (isLast ? seamGapMM : 0);
    const y = r * Math.sin(theta);
    controlPoints.push([
      [x, y, 0],
      [x + 0.4 * Math.cos(theta), y + 0.4 * Math.sin(theta), h / 3],
      [x - 0.3 * Math.cos(theta), y - 0.3 * Math.sin(theta), (2 * h) / 3],
      [x, y, h],
    ]);
  }
  const knotsU = [0, 0, 0, 0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1, 1, 1, 1];
  const knotsV = [0, 0, 0, 0, 1, 1, 1, 1];
  const surface = {
    kind: 'surface',
    id: 'freeform_seam_gap_surf',
    degreeU: 3,
    degreeV: 3,
    knotsU,
    knotsV,
    controlPoints,
    weights: controlPoints.map(row => row.map(() => 1)),
  };

  // Build an initial valid single-face open sheet on a sub-domain of the surface (using u0..u1, v0..v1 with generous initial tol).
  const cV0 = extractSurfaceIsoCurve(surface, { fixedAxis: 'v', parameter: 0, curveId: 'init_v0' }).curve;
  const cU1 = extractSurfaceIsoCurve(surface, { fixedAxis: 'u', parameter: 1, curveId: 'init_u1' }).curve;
  const cV1 = extractSurfaceIsoCurve(surface, { fixedAxis: 'v', parameter: 1, curveId: 'init_v1' }).curve;
  const p0 = controlPoints[0][0];
  const p1 = controlPoints[0][3];
  const initTol = Math.max(1e-4, seamGapMM * 4);
  const brep = buildBrep({
    source: { family: 'test', id: 'freeform_seam_gap_init' },
    vertices: [
      { id: 'v0', point: p0, tolerance: initTol },
      { id: 'v1', point: p1, tolerance: initTol },
    ],
    edges: [
      { id: 'e0', curve: cV0, vertices: ['v0', 'v0'], tolerance: initTol },
      { id: 'e1', curve: cU1, vertices: ['v0', 'v1'], tolerance: initTol },
      { id: 'e2', curve: cV1, vertices: ['v1', 'v1'], tolerance: initTol },
    ],
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 'sh0',
        closed: false,
        faces: [{
          id: 'f0',
          name: 'freeform.patch',
          surface,
          sense: 'forward',
          loops: [{
            kind: 'outer',
            uses: [
              { edge: 'e0', sense: 'forward' },
              { edge: 'e1', sense: 'forward' },
              { edge: 'e2', sense: 'reversed' },
              { edge: 'e1', sense: 'reversed' },
            ],
          }],
        }],
      }],
    }],
    tolerance: initTol,
  });
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  return brep;
}

describe('Surface -> Edit -> Untrim multi-shell & weld tolerance parity (#3725)', () => {
  const holePlateBase = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
    { id: 'hole', kind: 'hole', target: 'plate', face: 'plate.top', center: [30, 20], radius: 7 },
  ];

  it('(a) untrims non-adjacent 2-face solid selection (plate.top + plate.bottom) in mode=internal into 2 valid open shells', () => {
    const holeSolid = evalOut(holePlateBase, 'hole');
    const res = untrimSurfaceSheet({
      id: 'untrim_nonadj_solid',
      brep: holeSolid.brep,
      faces: ['plate.top', 'plate.bottom'],
      mode: 'internal',
    });
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
    assert.equal(res.brep.bodies.length, 1);
    assert.equal(res.brep.bodies[0].kind, 'sheet');
    assert.equal(res.brep.bodies[0].shells.length, 2, 'non-adjacent faces must split into 2 open shells');
    assert.equal(res.brep.faces.length, 2);
    assert.equal(res.brep.loops.filter(l => l.kind === 'inner').length, 0);
    assert.equal(res.report.untrimmedFaceCount, 2);
    assert.equal(res.report.removedInnerLoopCount, 2);
  });

  it('(b) untrims 2-face & 3-face connected sheets in mode=all (full and single-face partial targets) with strict shell partitioning', () => {
    const twoFaceSheet = evalOut([
      ...holePlateBase,
      { id: 'two_sheet', kind: 'offset-surface', target: 'plate', faces: ['plate.top', 'plate.side0'], distance: 0 },
    ], 'two_sheet');
    assert.equal(twoFaceSheet.brep.bodies[0].shells.length, 1, 'input 2-face sheet is a single connected shell');

    // Full mode=all across both faces -> 2 independent open shells
    const fullAll = untrimSurfaceSheet({
      id: 'untrim_two_all_full',
      brep: twoFaceSheet.brep,
      mode: 'all',
    });
    assert.equal(checkBrep(fullAll.brep, { strict: true }).valid, true);
    assert.equal(fullAll.brep.bodies[0].shells.length, 2);
    assert.equal(fullAll.report.untrimmedFaceCount, 2);
    assert.equal(fullAll.report.totalFaces, 2);

    // Partial mode=all targeting only 1 face -> 2 shells (untrimmed face + untouched face)
    const firstFaceName = twoFaceSheet.brep.faces[0].name ?? twoFaceSheet.brep.faces[0].id;
    const partialAll = untrimSurfaceSheet({
      id: 'untrim_two_all_partial',
      brep: twoFaceSheet.brep,
      faces: [firstFaceName],
      mode: 'all',
    });
    assert.equal(checkBrep(partialAll.brep, { strict: true }).valid, true);
    assert.equal(partialAll.brep.bodies[0].shells.length, 2);
    assert.equal(partialAll.report.untrimmedFaceCount, 1);
    assert.equal(partialAll.report.totalFaces, 2);

    // 3-face connected sheet (top + side0 + bottom), partial mode=all on top -> side0 & bottom remain stitched in 1 shell + top in 2nd shell
    const threeFaceSheet = evalOut([
      ...holePlateBase,
      { id: 'three_sheet', kind: 'offset-surface', target: 'plate', faces: ['plate.top', 'plate.side0', 'plate.bottom'], distance: 0 },
    ], 'three_sheet');
    assert.equal(threeFaceSheet.brep.bodies[0].shells.length, 1);
    const threePartial = untrimSurfaceSheet({
      id: 'untrim_three_partial',
      brep: threeFaceSheet.brep,
      faces: [threeFaceSheet.brep.faces[0].name ?? threeFaceSheet.brep.faces[0].id],
      mode: 'all',
    });
    assert.equal(checkBrep(threePartial.brep, { strict: true }).valid, true);
    assert.equal(threePartial.brep.bodies[0].shells.length, 2);
    const shellSizes = threePartial.brep.shells.map(s => s.faces.length).sort((a, b) => a - b);
    assert.deepEqual(shellSizes, [1, 2], 'untouched connected faces must remain stitched together');
  });

  it('(c) untrims multi-shell sheet in mode=internal while preserving separate open shells', () => {
    const multiShell = evalOut([
      ...holePlateBase,
      { id: 'dual_sheet', kind: 'offset-surface', target: 'hole', faces: ['plate.top', 'plate.bottom'], distance: 0 },
    ], 'dual_sheet');
    assert.equal(multiShell.brep.bodies[0].shells.length, 2);
    assert.equal(multiShell.brep.loops.filter(l => l.kind === 'inner').length, 2);

    const res = untrimSurfaceSheet({
      id: 'untrim_multishell_internal',
      brep: multiShell.brep,
      mode: 'internal',
    });
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
    assert.equal(res.brep.bodies[0].shells.length, 2);
    assert.equal(res.brep.loops.filter(l => l.kind === 'inner').length, 0);
    assert.equal(res.report.removedInnerLoopCount, 2);
    assert.equal(res.report.untrimmedFaceCount, 2);
  });

  it('(d) widens edge endpoint tolerance when tol < seam/vertex weld gap <= weldTol on freeform NURBS mode=all', () => {
    const seamGap = 1.5e-6; // strictly > tol (5e-7) and <= weldTol (1e-5)
    const tol = 5e-7;
    const sheet = buildSmallGapPeriodicNurbsSheet(seamGap);

    const res = untrimSurfaceSheet({
      id: 'untrim_nurbs_small_tol',
      brep: sheet,
      mode: 'all',
      tolerance: tol,
    });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `expected valid strict B-Rep, got: ${chk.issues.join('; ')}`);
    const maxEdgeTol = Math.max(...res.brep.edges.map(e => e.tolerance));
    assert.ok(
      maxEdgeTol >= seamGap * 2 - 1e-12,
      `expected welded edge tolerance >= ${seamGap * 2}, got ${maxEdgeTol}`,
    );
  });

  it('(e) rejects non-positive or non-finite tolerance parameter', () => {
    const holeSolid = evalOut(holePlateBase, 'hole');
    assert.throws(
      () => untrimSurfaceSheet({ brep: holeSolid.brep, faces: ['plate.top'], mode: 'internal', tolerance: 0 }),
      /finite positive/i,
    );
    assert.throws(
      () => untrimSurfaceSheet({ brep: holeSolid.brep, faces: ['plate.top'], mode: 'internal', tolerance: Number.NaN }),
      /finite positive/i,
    );
  });

  it('(f) #6590: untrim mode=internal and mode=all drop co-surfacial island caps left by dome+cylinder trim so mesh stays manifold and thicken succeeds', async () => {
    const { tessellateBrep, massPropertiesOf } = await import('../dist/index.js');
    const { weldPositions27 } = await import('../dist/core/spatial-vertex-welder.js');
    const countManifold = (mesh) => {
      const { remap } = weldPositions27(mesh.positions, 1e-4);
      const counts = new Map();
      for (let t = 0; t < mesh.indices.length; t += 3) {
        const tri = [remap[mesh.indices[t]], remap[mesh.indices[t + 1]], remap[mesh.indices[t + 2]]];
        for (let e = 0; e < 3; e++) {
          const a = tri[e], b = tri[(e + 1) % 3];
          const k = a < b ? `${a}|${b}` : `${b}|${a}`;
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
      }
      let nm = 0, bnd = 0;
      for (const c of counts.values()) {
        if (c > 2) nm++;
        else if (c === 1) bnd++;
      }
      return { nm, bnd };
    };

    // Dome network_surface (width=44, depth=32, uCrown=5, vCrown=3, translated +8 -> apex Z=24 > cylinder top Z=23)
    const domeTrimBase = [
      { id: 'sheet_raw', kind: 'network-surface', width: 44, depth: 32, uCrown: 5, vCrown: 3, mode: 'smooth' },
      { id: 'sheet_a', kind: 'translate', target: 'sheet_raw', offset: [0, 0, 8] },
      { id: 'cyl_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'cutter', kind: 'extrude', sketch: 'cyl_sk', from: -7, height: 30 },
      { id: 'perf_sheet', kind: 'trim-surface', target: 'sheet_a', tool: { kind: 'target', target: 'cutter' }, keep: 'outside' },
    ];

    // Verify input trimmed sheet really has the 2 co-surfacial faces (punctured outer + apex island cap)
    const trimmed = evalOut(domeTrimBase, 'perf_sheet');
    assert.equal(trimmed.brep.faces.length, 2, 'trimmed dome should contain outer punctured face + apex island cap');

    // 1. untrim mode=internal drops the subsumed island cap -> 1 manifold face -> thicken succeeds cleanly
    const healedInternal = evalOut([
      ...domeTrimBase,
      { id: 'healed_sheet', kind: 'untrim-surface', target: 'perf_sheet', mode: 'internal' },
    ], 'healed_sheet');
    assert.equal(checkBrep(healedInternal.brep, { strict: true }).valid, true);
    assert.equal(healedInternal.brep.faces.length, 1, 'co-surfacial apex island cap must be removed on untrim');
    assert.equal(healedInternal.brep.loops.filter(l => l.kind === 'inner').length, 0);
    assert.equal(countManifold(tessellateBrep(healedInternal.brep)).nm, 0, 'healed_sheet must have 0 non-manifold edges');

    const thickened = evalOut([
      ...domeTrimBase,
      { id: 'healed_sheet', kind: 'untrim-surface', target: 'perf_sheet', mode: 'internal' },
      { id: 'healed_solid', kind: 'thicken', target: 'healed_sheet', thickness: 2.2, side: 'both' },
    ], 'healed_solid');
    assert.equal(checkBrep(thickened.brep, { strict: true }).valid, true);
    const thickTopo = countManifold(tessellateBrep(thickened.brep));
    assert.equal(thickTopo.nm, 0, 'thickened solid must have 0 non-manifold edges');
    assert.equal(thickTopo.bnd, 0, 'thickened solid must be watertight (0 boundary edges)');
    assert.ok(massPropertiesOf(thickened).volume > 3000, `expected positive dome shell volume, got ${massPropertiesOf(thickened).volume}`);

    // 2. untrim mode=all also deduplicates co-surfacial fragments into 1 clean face
    const healedAll = evalOut([
      ...domeTrimBase,
      { id: 'healed_all', kind: 'untrim-surface', target: 'perf_sheet', mode: 'all' },
    ], 'healed_all');
    assert.equal(checkBrep(healedAll.brep, { strict: true }).valid, true);
    assert.equal(healedAll.brep.faces.length, 1);
    assert.equal(countManifold(tessellateBrep(healedAll.brep)).nm, 0);
  });
});

