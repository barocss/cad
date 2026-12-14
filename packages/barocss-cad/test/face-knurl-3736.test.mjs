import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  buildKnurlSleeveBrep,
  checkBrep,
} from '../dist/index.js';

/** Compute bilinear surface (u, v) in [0, 1] x [0, 1] for a point on a planar bilinear NURBS surface. */
function bilinearPlaneUV(surface, pt) {
  const p00 = surface.controlPoints[0][0];
  const p10 = surface.controlPoints[1][0];
  const p01 = surface.controlPoints[0][1];
  const du = [p10[0] - p00[0], p10[1] - p00[1], p10[2] - p00[2]];
  const dv = [p01[0] - p00[0], p01[1] - p00[1], p01[2] - p00[2]];
  const rel = [pt[0] - p00[0], pt[1] - p00[1], pt[2] - p00[2]];
  const u = (rel[0] * du[0] + rel[1] * du[1] + rel[2] * du[2]) / (du[0] ** 2 + du[1] ** 2 + du[2] ** 2);
  const v = (rel[0] * dv[0] + rel[1] * dv[1] + rel[2] * dv[2]) / (dv[0] ** 2 + dv[1] ** 2 + dv[2] ** 2);
  return [u, v];
}

test('(a) diagonal knurl inner bore stays untwisted vertical cylinder with zero hourglass collapse (#3736)', () => {
  const cases = [
    { label: 'L60_30deg_right', rV: 10, rIn: 8, depth: 0.5, z0: 0, z1: 60, count: 24, pattern: 'diagonal-right', helixAngleDeg: 30 },
    { label: 'L60_30deg_left', rV: 10, rIn: 8, depth: 0.5, z0: 0, z1: 60, count: 24, pattern: 'diagonal-left', helixAngleDeg: 30 },
    { label: 'L30_45deg_right', rV: 10, rIn: 8, depth: 0.5, z0: 0, z1: 30, count: 24, pattern: 'diagonal-right', helixAngleDeg: 45 },
    { label: 'L30_45deg_left', rV: 10, rIn: 8, depth: 0.5, z0: 0, z1: 30, count: 24, pattern: 'diagonal-left', helixAngleDeg: 45 },
  ];

  for (const c of cases) {
    const brep = buildKnurlSleeveBrep({
      id: `k_${c.label}`,
      valleyRadius: c.rV,
      innerRadius: c.rIn,
      depth: c.depth,
      z0: c.z0,
      z1: c.z1,
      count: c.count,
      pattern: c.pattern,
      helixAngleDeg: c.helixAngleDeg,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${c.label} strict B-Rep failed: ${chk.issues.join('; ')}`);

    const K = c.count * 2;
    const minExpectedInnerR = c.rIn * Math.cos(Math.PI / K) - 1e-3;
    const loopById = new Map(brep.loops.map(l => [l.id, l]));
    const coedgeById = new Map(brep.coedges.map(ce => [ce.id, ce]));
    const edgeById = new Map(brep.edges.map(e => [e.id, e]));
    const vertById = new Map(brep.vertices.map(v => [v.id, v]));

    const innerFaces = brep.faces.filter(f => (f.name ?? '').includes('.inner_'));
    assert.equal(innerFaces.length, K, `${c.label} should have ${K} planar vertical inner bore faces`);

    let minObservedInnerR = Infinity;
    for (const f of innerFaces) {
      for (const lid of f.loops) {
        const lp = loopById.get(lid);
        for (const cid of lp.coedges) {
          const e = edgeById.get(coedgeById.get(cid).edge);
          const p0 = vertById.get(e.vertices[0]).point;
          const p1 = vertById.get(e.vertices[1]).point;
          const mid = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];
          const rMid = Math.hypot(mid[0], mid[1]);
          if (rMid < minObservedInnerR) minObservedInnerR = rMid;
        }
      }
    }
    assert.ok(
      minObservedInnerR >= minExpectedInnerR,
      `${c.label} inner bore pinched to ${minObservedInnerR.toFixed(4)} mm (expected >= ${minExpectedInnerR.toFixed(4)} mm)`,
    );

    const vol = brepMassProperties(brep, 1).volume;
    const baseAnnulusVol = Math.PI * (c.rV * c.rV - c.rIn * c.rIn) * (c.z1 - c.z0);
    assert.ok(vol > baseAnnulusVol * 0.98, `${c.label} volume ${vol.toFixed(1)} unexpectedly low vs base ${baseAnnulusVol.toFixed(1)}`);
  }
});

test('(b) all cap_top and cap_bot loop vertices lie strictly inside the planar NURBS UV domain (#3736)', () => {
  for (const rV of [10, 25]) {
    for (const pattern of ['diamond', 'straight', 'diagonal-right', 'diagonal-left']) {
      const brep = buildKnurlSleeveBrep({
        id: `cap_${pattern}_${rV}`,
        valleyRadius: rV,
        innerRadius: rV - 2,
        depth: 0.6,
        z0: 0,
        z1: 20,
        count: 20,
        pattern,
        helixAngleDeg: 30,
      });
      const loopById = new Map(brep.loops.map(l => [l.id, l]));
      const coedgeById = new Map(brep.coedges.map(ce => [ce.id, ce]));
      const edgeById = new Map(brep.edges.map(e => [e.id, e]));
      const vertById = new Map(brep.vertices.map(v => [v.id, v]));

      const caps = brep.faces.filter(f => (f.name ?? '').endsWith('.cap_top') || (f.name ?? '').endsWith('.cap_bot'));
      assert.equal(caps.length, 2, `${pattern} rV=${rV} should have cap_top & cap_bot`);
      for (const cap of caps) {
        assert.equal(cap.analytic?.kind, 'plane');
        assert.ok(Math.abs(cap.analytic.origin[0]) < 1e-12 && Math.abs(cap.analytic.origin[1]) < 1e-12, 'cap plane origin must be centered on Z axis');
        for (const lid of cap.loops) {
          for (const cid of loopById.get(lid).coedges) {
            const e = edgeById.get(coedgeById.get(cid).edge);
            for (const vid of e.vertices) {
              const [u, v] = bilinearPlaneUV(cap.surface, vertById.get(vid).point);
              assert.ok(
                u > 0.01 && u < 0.99 && v > 0.01 && v < 0.99,
                `${pattern} rV=${rV} ${cap.name} vertex ${vid} outside planar UV domain: u=${u.toFixed(4)}, v=${v.toFixed(4)}`,
              );
            }
          }
        }
      }
    }
  }
});

test('(c) long steep diagonal knurl (L=60, 45deg) scales toothSlices by twist angle without gouging valleyRadius (#3736)', () => {
  for (const pattern of ['diagonal-right', 'diagonal-left']) {
    const rV = 10;
    const rIn = 8;
    const depth = 0.5;
    const brep = buildKnurlSleeveBrep({
      id: `steep_${pattern}`,
      valleyRadius: rV,
      innerRadius: rIn,
      depth,
      z0: 0,
      z1: 60,
      count: 24,
      pattern,
      helixAngleDeg: 45,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${pattern} L=60 45° strict B-Rep failed: ${chk.issues.join('; ')}`);

    const loopById = new Map(brep.loops.map(l => [l.id, l]));
    const coedgeById = new Map(brep.coedges.map(ce => [ce.id, ce]));
    const edgeById = new Map(brep.edges.map(e => [e.id, e]));
    const vertById = new Map(brep.vertices.map(v => [v.id, v]));

    const outerFaces = brep.faces.filter(f => (f.name ?? '').includes('.triA_') || (f.name ?? '').includes('.triB_'));
    assert.ok(outerFaces.length > 24 * 2 * 20, `${pattern} L=60 45° must subdivide well beyond old 12-slice hard cap`);

    let minOuterMidR = Infinity;
    for (const f of outerFaces) {
      for (const lid of f.loops) {
        for (const cid of loopById.get(lid).coedges) {
          const e = edgeById.get(coedgeById.get(cid).edge);
          const p0 = vertById.get(e.vertices[0]).point;
          const p1 = vertById.get(e.vertices[1]).point;
          const midR = Math.hypot((p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5);
          if (midR < minOuterMidR) minOuterMidR = midR;
        }
      }
    }
    assert.ok(
      minOuterMidR >= rV - 0.05,
      `${pattern} L=60 45° outer tooth chord gouged to ${minOuterMidR.toFixed(4)} mm (expected >= ${(rV - 0.05).toFixed(2)} mm)`,
    );

    const vol = brepMassProperties(brep, 1).volume;
    const baseAnnulusVol = Math.PI * (rV * rV - rIn * rIn) * 60;
    const fullCrestVol = Math.PI * ((rV + depth) ** 2 - rIn * rIn) * 60;
    assert.ok(
      vol > baseAnnulusVol && vol < fullCrestVol,
      `${pattern} L=60 45° volume ${vol.toFixed(1)} must sit strictly between valley (${baseAnnulusVol.toFixed(1)}) and crest (${fullCrestVol.toFixed(1)})`,
    );
  }
});
