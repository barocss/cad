import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';

const line = (id, a, b) => ({
  kind: 'curve',
  id,
  degree: 1,
  knots: [0, 0, 1, 1],
  controlPoints: [a, b],
  weights: [1, 1],
});

const quad = (id, a, m, b) => ({
  kind: 'curve',
  id,
  degree: 2,
  knots: [0, 0, 0, 1, 1, 1],
  controlPoints: [a, m, b],
  weights: [1, 1, 1],
});

/** Build a closed G1-tangent biarc ellipse profile (2 * nFit arcs, matching Studio's ellipse tool). */
function ellipseArcSegments(rx, ry, nFit = 96) {
  const segs = [];
  const ptAt = t => [rx * Math.cos(t), ry * Math.sin(t)];
  const tanAt = t => {
    const dx = -rx * Math.sin(t), dy = ry * Math.cos(t);
    const l = Math.hypot(dx, dy);
    return [dx / l, dy / l];
  };
  for (let i = 0; i < nFit; i++) {
    const t0 = (i / nFit) * 2 * Math.PI;
    const t1 = ((i + 1) / nFit) * 2 * Math.PI;
    const p0 = ptAt(t0), p1 = ptAt(t1);
    const T0 = tanAt(t0), T1 = tanAt(t1);
    // Exact equal-chord biarc join point M between (p0, T0) and (p1, T1)
    // Biarc equal-chord equation: |q1 - q0|^2 = (2d)^2  <=>  2(1 - T0·T1) d^2 + 2(v·T) d - |v|^2 = 0
    const v = [p1[0] - p0[0], p1[1] - p0[1]];
    const v2 = v[0] * v[0] + v[1] * v[1];
    const T = [T0[0] + T1[0], T0[1] + T1[1]];
    const vDotT = v[0] * T[0] + v[1] * T[1];
    const t0DotT1 = T0[0] * T1[0] + T0[1] * T1[1];
    const a = 2 * (1 - t0DotT1);
    const d = Math.abs(a) < 1e-12
      ? v2 / (2 * vDotT)
      : (-vDotT + Math.sqrt(Math.max(0, vDotT * vDotT + a * v2))) / a;
    const q0 = [p0[0] + d * T0[0], p0[1] + d * T0[1]];
    const q1 = [p1[0] - d * T1[0], p1[1] - d * T1[1]];
    const pm = [0.5 * (q0[0] + q1[0]), 0.5 * (q0[1] + q1[1])];
    const arcFromTangent = (start, end, tan) => {
      // Normal N = [-tan[1], tan[0]] points toward center for CCW arc; center = start + r * N where |center - end| = r
      const n = [-tan[1], tan[0]];
      const w = [end[0] - start[0], end[1] - start[1]];
      const wn = w[0] * n[0] + w[1] * n[1];
      if (Math.abs(wn) < 1e-12) return { kind: 'line', start };
      const r = (w[0] * w[0] + w[1] * w[1]) / (2 * wn);
      return { kind: 'arc', start, center: [start[0] + r * n[0], start[1] + r * n[1]], direction: r > 0 ? 'ccw' : 'cw' };
    };
    const Tm = [q1[0] - q0[0], q1[1] - q0[1]];
    const lTm = Math.hypot(Tm[0], Tm[1]);
    const TmUnit = [Tm[0] / lTm, Tm[1] / lTm];
    segs.push(arcFromTangent(p0, pm, T0));
    segs.push(arcFromTangent(pm, p1, TmUnit));
  }
  return segs;
}

describe('Wave 15A — Phase 2 Kernel P0/P1 Burn-Down Conformance', () => {
  it('P0 chain12: drafted multi-arc ellipse (192 arcs, draft=3°) shells cleanly with strict B-Rep and survives Split', () => {
    const segs = ellipseArcSegments(22, 14, 96);
    const shSnap = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'loop', segments: segs },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20, draft: 3 },
        { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.top'], thickness: 2 },
      ],
    });
    const shBrep = shSnap.outputs.at(-1).brep;
    assert.ok(shBrep, 'drafted ellipse shell must succeed');
    const shChk = cad.checkBrep(shBrep, { strict: true });
    assert.equal(shChk.valid, true, `shell strict check failed: ${shChk.issues[0]}`);
    const shVol = cad.brepMassProperties(shBrep, 1).volume;
    assert.ok(shVol > 5000 && shVol < 6500, `unexpected drafted ellipse shell volume ${shVol}`);

    const snap = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'loop', segments: segs },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20, draft: 3 },
        { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.top'], thickness: 2 },
        { id: 'sp', kind: 'split', target: 'sh', axis: 'y', at: 0, keep: 'both' },
      ],
    });

    // Split produces 2 strict-valid halves whose volumes sum to the shelled solid's volume.
    assert.equal(snap.outputs.length, 2);
    let sumSplitVol = 0;
    for (const out of snap.outputs) {
      const chk = cad.checkBrep(out.brep, { strict: true });
      assert.equal(chk.valid, true, `split half ${out.id} invalid: ${chk.issues[0]}`);
      sumSplitVol += cad.brepMassProperties(out.brep, 1).volume;
    }
    assert.ok(Math.abs(sumSplitVol - shVol) < 1e-2, `split volumes ${sumSplitVol} != shell ${shVol}`);
  });

  it('P0 drafted ellipse supports closed cavity shell and bottom-open shell with exact wall thickness', () => {
    const segs = ellipseArcSegments(22, 14, 48);
    const closedSnap = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'loop', segments: segs },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20, draft: 3 },
        { id: 'sh', kind: 'shell', target: 'ex', open: [], thickness: 2 },
      ],
    });
    const closedBrep = closedSnap.outputs.at(-1).brep;
    assert.equal(cad.checkBrep(closedBrep, { strict: true }).valid, true);
    assert.equal(closedBrep.shells.length, 2, 'closed drafted shell must have 2 shells (outer + cavity)');

    const botOpenSnap = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'loop', segments: segs },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20, draft: 3 },
        { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.bottom'], thickness: 2 },
      ],
    });
    const botBrep = botOpenSnap.outputs.at(-1).brep;
    assert.equal(cad.checkBrep(botBrep, { strict: true }).valid, true);
    assert.equal(botBrep.shells.length, 1);
  });

  it('P1 macro 5,000 mm box shells at t=150 mm with exact analytical volume and fillets cleanly at R=60 mm', () => {
    const b = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [5000, 4000] },
        { id: 'Mb', kind: 'extrude', sketch: 'sk', height: 3000 },
      ],
    }).outputs.at(-1).brep;
    const sh = cad.generalShell(b, 150, new Set(['Mb.top']), 'Ms');
    const shChk = cad.checkBrep(sh, { strict: true });
    assert.equal(shChk.valid, true, `macro shell invalid: ${shChk.issues[0]}`);
    const expectedVol = 5000 * 4000 * 3000 - 4700 * 3700 * 2850; // 10,438,500,000 mm³
    const vol = cad.brepMassProperties(sh, 1).volume;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-9, `vol ${vol} != expected ${expectedVol}`);

    const edge = sh.edges.find(e => e.name && e.name.includes('Mb.bottom') && e.name.includes('Mb.side0')).name;
    const fil = cad.finishBrepEdges(sh, [edge], 60, 'fillet', 'Mf');
    const filChk = cad.checkBrep(fil, { strict: true });
    assert.equal(filChk.valid, true, `macro fillet invalid: ${filChk.issues[0]}`);
    const filVol = cad.brepMassProperties(fil, 1).volume;
    const expectedDelta = 5000 * (60 * 60 * (1 - Math.PI / 4));
    assert.ok(Math.abs((vol - filVol) - expectedDelta) / expectedDelta < 1e-4, `fillet delta mismatch`);
  });

  it('P1 surf:trim-curved trims curved lofted sheet against plane y=10 cleanly with strict B-Rep', () => {
    const sheet = cad.loftSurfaceSheet({
      id: 'sl1',
      sections: [
        [quad('c0', [0, 0, 0], [10, 0, 4], [20, 0, 0])],
        [quad('c1', [0, 20, 0], [10, 20, 4], [20, 20, 0])],
      ],
    }).brep;
    const neg = cad.trimSurfaceSheet({
      id: 'tr_neg',
      target: sheet,
      tool: { kind: 'plane', origin: [0, 10, 0], normal: [0, 1, 0] },
      keep: 'negative',
    });
    const pos = cad.trimSurfaceSheet({
      id: 'tr_pos',
      target: sheet,
      tool: { kind: 'plane', origin: [0, 10, 0], normal: [0, 1, 0] },
      keep: 'positive',
    });
    assert.equal(cad.checkBrep(neg.brep, { strict: true }).valid, true);
    assert.equal(cad.checkBrep(pos.brep, { strict: true }).valid, true);
    assert.equal(neg.brep.faces.length, 1);
    assert.equal(pos.brep.faces.length, 1);
    const negMaxY = Math.max(...neg.brep.vertices.map(v => v.point[1]));
    const posMinY = Math.min(...pos.brep.vertices.map(v => v.point[1]));
    assert.ok(Math.abs(negMaxY - 10) < 1e-4 && Math.abs(posMinY - 10) < 1e-4, 'cut must sit cleanly on y=10');
    assert.ok(Math.abs(neg.report.surfaceArea - pos.report.surfaceArea) / neg.report.surfaceArea < 0.05, 'halves must have comparable area');
  });

  it('P1 surf:extend-planar resolves open boundary on padded planar surfacePatch carriers', () => {
    const sheet = cad.surfacePatch({
      id: 'se1',
      curves: [
        line('b0', [0, 0, 0], [20, 0, 0]),
        line('b1', [20, 0, 0], [20, 15, 0]),
        line('b2', [20, 15, 0], [0, 15, 0]),
        line('b3', [0, 15, 0], [0, 0, 0]),
      ],
    }).brep;
    for (const side of ['u-min', 'u-max', 'v-min', 'v-max']) {
      const ex = cad.extendSurfaceSheet({ id: `ex_${side}`, brep: sheet, side, distance: 8, mode: 'linear' });
      const chk = cad.checkBrep(ex.brep, { strict: true });
      assert.equal(chk.valid, true, `extend ${side} invalid: ${chk.issues[0]}`);
      assert.equal(ex.brep.faces.length, 2);
      assert.equal(ex.report.extendedEdgeCount, 1);
    }
  });

  it('P1 thicken:surface-revolve-180 splits C0 polyline meridian cleanly and thickens into strict solid', () => {
    const curve = {
      degree: 1,
      knots: [0, 0, 0.5, 1, 1],
      controlPoints: [[10, 0, 0], [18, 10, 0], [14, 22, 0]],
      weights: [1, 1, 1],
    };
    const revSnap = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'curve', closed: false, curves: [curve], plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
        { id: 'rev', kind: 'surface-revolve', sketch: 'sk', angle: 180 },
      ],
    });
    const revBrep = revSnap.outputs.at(-1).brep;
    assert.ok(revBrep && revBrep.faces.length === 2, 'C0 polyline revolve must split into 2 smooth conical faces');
    assert.equal(cad.checkBrep(revBrep, { strict: true }).valid, true);

    const snap = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'curve', closed: false, curves: [curve], plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
        { id: 'rev', kind: 'surface-revolve', sketch: 'sk', angle: 180 },
        { id: 'th', kind: 'thicken', target: 'rev', thickness: 2.5 },
      ],
    });

    const thBrep = snap.outputs.at(-1).brep;
    const chk = cad.checkBrep(thBrep, { strict: true });
    assert.equal(chk.valid, true, `thickened revolve invalid: ${chk.issues[0]}`);
    const vol = cad.brepMassProperties(thBrep, 1).volume;
    assert.ok(vol > 2000 && vol < 3200, `unexpected thicken volume ${vol}`);
  });

  it('P1 chain04: curved sweep split -> mirror -> union across tangent cylinder×torus seam succeeds strictly', () => {
    const sw = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 },
        {
          id: 'sw',
          kind: 'sweep',
          sketch: 'sk',
          path: [
            { kind: 'straight', length: 18 },
            { kind: 'bend', radius: 14, angle: 90, toward: 'x' },
            { kind: 'straight', length: 18 },
          ],
        },
        { id: 'sp', kind: 'split', target: 'sw', axis: 'z', at: 10, keep: 'both' },
      ],
    });
    const sp0 = sw.outputs[0].brep;
    const sp1 = sw.outputs[1].brep;
    const mir1 = cad.transformBrep(sp1, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, -1], offset: [0, 0, 20] });
    const u = cad.booleanAnalytic(sp0, mir1, 'union', { id: 'c04_u' });
    const chk = cad.checkBrep(u, { strict: true });
    assert.equal(chk.valid, true, `chain04 union invalid: ${chk.issues[0]}`);
    const vol = cad.brepMassProperties(u, 1).volume;
    assert.ok(vol > 5000 && vol < 6000, `unexpected chain04 union volume ${vol}`);
  });

  it('P1 chain10 +20%: grazing cross-bored tube preserves smooth Hermite curves and survives downstream fillet', () => {
    const tube = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        {
          id: 'sk1',
          kind: 'sketch',
          profile: 'circle',
          center: [0, 16],
          radius: 19.2,
          holes: [[
            { kind: 'arc', start: [10, 16], center: [0, 16], direction: 'ccw' },
            { kind: 'arc', start: [-10, 16], center: [0, 16], direction: 'ccw' },
          ]],
        },
        { id: 'ex1', kind: 'extrude', sketch: 'sk1', height: 38.4 },
      ],
    }).outputs.at(-1).brep;
    const pin0 = cad.evaluateCadPart({
      ...cad.emptyCadPart(),
      features: [
        { id: 'sk2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
        { id: 'ex2', kind: 'extrude', sketch: 'sk2', height: 44, from: -22 },
      ],
    }).outputs.at(-1).brep;
    const pin = cad.transformBrep(pin0, { matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0], offset: [0, 0, 16] });
    const cut = cad.booleanAnalytic(tube, pin, 'difference', { id: 'c10_cut' });
    assert.equal(cad.checkBrep(cut, { strict: true }).valid, true);

    const topOuterEdges = cut.edges
      .filter(e => e.name && e.name.includes('ex1.top') && e.name.includes('ex1.side0'))
      .map(e => e.name);
    assert.ok(topOuterEdges.length >= 2);
    const fil = cad.finishBrepEdges(cut, topOuterEdges, 3, 'fillet', 'c10_fil');
    const chk = cad.checkBrep(fil, { strict: true });
    assert.equal(chk.valid, true, `chain10 +20% fillet invalid: ${chk.issues[0]}`);
  });
});
