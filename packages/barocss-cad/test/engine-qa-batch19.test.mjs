import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';
import { part } from '../dist/api/index.js';

describe('Engine QA Batch #19 (#4454, #4462, #4437, #4432, #4376, #4358, #4367)', () => {
  it('#4454: importGeneralIGES rejects exponential Type 102 composite curve DAG without CPU hang or OOM', () => {
    const line = (body, sec, seq) => body.padEnd(72).slice(0, 72) + sec + String(seq).padStart(7);
    const f8 = (n) => String(n).padStart(8);
    const S = [line('Start', 'S', 1)];
    const G = [line('1H,,1H;,1H ,1H ,1H ,1H ,32,38,6,308,15,1H ,1.0,2,2HMM,1,0.0,15H20261216.000000,1e-6,1000,1H ,1H ,11,0,15H20261216.000000;', 'G', 1)];
    const D = [], P = [];
    let dSeq = 1, pSeq = 1;
    const addEnt = (type, param) => {
      const de = dSeq;
      D.push(line(f8(type) + f8(pSeq) + f8(0) + f8(0) + f8(0) + f8(0) + f8(0) + f8(0) + '00000000', 'D', dSeq++));
      D.push(line(f8(type) + f8(0) + f8(0) + f8(1) + f8(0) + '        ' + '        ' + '        ' + f8(0), 'D', dSeq++));
      P.push(line((type + ',' + param + ';').padEnd(64).slice(0, 64) + f8(de), 'P', pSeq++));
      return de;
    };
    let prev = addEnt(110, '0,0,0,10,0,0');
    for (let i = 0; i < 22; i++) prev = addEnt(102, `2,${prev},${prev}`);
    const T = [line(`S${String(S.length).padStart(7, '0')}G${String(G.length).padStart(7, '0')}D${String(D.length).padStart(7, '0')}P${String(P.length).padStart(7, '0')}`, 'T', 1)];
    const iges = [...S, ...G, ...D, ...P, ...T].join('\n') + '\n';

    const t0 = performance.now();
    assert.throws(
      () => cad.importGeneralIGES(iges),
      (err) => err && err.code === 'BAD_PARAMETER',
    );
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 1000, `expected fast DAG budget refusal < 1000ms, got ${elapsed.toFixed(1)}ms`);
  });

  it('#4462: importStep handles large EDGE_LOOP without RangeError call stack overflow in surfaceFor', () => {
    const refs = Array.from({ length: 50000 }, () => '#12').join(',');
    const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('qa'),'2;1');
FILE_NAME('qa.stp','2026',(''),(''),'','','');
FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(10.,0.,0.));
#3=DIRECTION('',(0.,0.,1.));
#4=DIRECTION('',(1.,0.,0.));
#5=AXIS2_PLACEMENT_3D('',#1,#3,#4);
#6=PLANE('',#5);
#7=VERTEX_POINT('',#1);
#8=VERTEX_POINT('',#2);
#9=VECTOR('',#4,10.);
#10=LINE('',#1,#9);
#11=EDGE_CURVE('',#7,#8,#10,.T.);
#12=ORIENTED_EDGE('',*,*,#11,.T.);
#13=EDGE_LOOP('',(${refs}));
#14=FACE_OUTER_BOUND('',#13,.T.);
#15=ADVANCED_FACE('',(#14),#6,.T.);
#16=CLOSED_SHELL('',(#15));
#17=MANIFOLD_SOLID_BREP('',#16);
ENDSEC;
END-ISO-10303-21;`;

    let caught = null;
    try {
      const res = cad.importStep(step);
      assert.ok(res && typeof res === 'object');
    } catch (err) {
      caught = err;
    }
    if (caught !== null) {
      assert.ok(!(caught instanceof RangeError), `must not throw RangeError stack overflow: ${caught}`);
    }
  });
  it('#4437: 3-section ruled loftSurfaceSheet (smooth: false) + capSurfaceSheet builds compact watertight solid', () => {
    let cid = 0;
    const L = (a, b) => cad.lineCurve(`l_${++cid}`, a, b);
    const rect = (cx, cy, z, w, h) => [
      L([cx - w / 2, cy - h / 2, z], [cx + w / 2, cy - h / 2, z]),
      L([cx + w / 2, cy - h / 2, z], [cx + w / 2, cy + h / 2, z]),
      L([cx + w / 2, cy + h / 2, z], [cx - w / 2, cy + h / 2, z]),
      L([cx - w / 2, cy + h / 2, z], [cx - w / 2, cy - h / 2, z]),
    ];

    const lr = cad.loftSurfaceSheet({
      id: 'lr',
      sections: [rect(0, 0, 0, 40, 30), rect(5, 0, 25, 50, 20), rect(0, 5, 50, 30, 35)],
      smooth: false,
    });
    const solid = cad.capSurfaceSheet({ id: 'lrc', brep: lr.brep, mode: 'solid' });
    assert.equal(cad.checkBrep(solid.brep, { strict: true }).valid, true);
    const wt = cad.coTessellateBrepWatertight(solid.brep).verification;
    assert.equal(wt.isWatertight, true, `expected watertight, got ${JSON.stringify(wt)}`);
    assert.equal(wt.nonManifoldEdgeCount, 0);
    assert.equal(wt.tJunctionCount, 0);
    assert.ok(wt.triangleCount < 1000, `expected compact mesh < 1000 tris, got ${wt.triangleCount}`);
  });

  it('#4432: remote-coordinate [9900,9900,9900] variable fillet -> mirror -> split yields closed watertight mesh with 0 holes', () => {
    const vf = part('vf')
      .box({ w: 40, d: 30, h: 20, x: 9900, y: 9900, z: 9900 })
      .fillet(b => b.edges().parallelTo('z').straight().sortBy('x').first().first(), { radius: 2, endRadius: 6 })
      .mirror({ plane: 'yz', at: 9900 })
      .split({ axis: 'x', at: 9900 });

    const b1 = cad.evaluateCadPart(vf.doc).outputs[1].brep;
    assert.equal(cad.checkBrep(b1, { strict: true }).valid, true);
    const t1 = cad.coTessellateBrepWatertight(b1);
    const d1 = cad.diagnoseMesh(t1.mesh.positions, t1.mesh.indices);
    assert.equal(t1.verification.isWatertight, true);
    assert.equal(t1.verification.tJunctionCount, 0);
    assert.equal(d1.degenerate, 0, `expected 0 degenerate triangles, got ${d1.degenerate}`);
    assert.equal(d1.holes.length, 0, `expected 0 holes, got ${d1.holes.length}`);
    assert.equal(d1.closed, true);
  });

  it('#4376: near-tangent sphere-sphere thin lens (r=10, dx=19.99..19.995) tessellates watertight and manifold for STL', () => {
    const mkSphere = (dx) => {
      const b = cad.revolveProfile({
        id: 'sph',
        profile: [
          { kind: 'line', start: [0, -10], end: [0, 10] },
          { kind: 'arc', start: [0, 10], end: [0, -10], center: [0, 0], radius: 10, direction: 'cw' },
        ],
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 360,
      });
      return dx ? cad.transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [dx, 0, 0] }) : b;
    };

    for (const dx of [19.99, 19.995]) {
      const inter = cad.booleanAnalytic(mkSphere(0), mkSphere(dx), 'intersection');
      assert.equal(cad.checkBrep(inter, { strict: true }).valid, true);
      const mesh = cad.tessellateBrep(inter);
      const mv = cad.validateExportMesh(mesh.positions, mesh.indices, { format: 'stl' });
      assert.equal(mv.ok, true, `dx=${dx}: STL validation failed: ${JSON.stringify(mv.issues)}`);
      const wt = cad.coTessellateBrepWatertight(inter).verification;
      assert.equal(wt.isWatertight, true, `dx=${dx}: not watertight: ${JSON.stringify(wt)}`);
      assert.equal(wt.nonManifoldEdgeCount, 0);
    }
  });

  it('#4358: variable-radius fillet refuses immediately beyond face width when overflow is none or omitted', () => {
    const oneEdge = (b) => b.edges().along('z').convex().sortBy((e) => e.a[0] + e.a[1]).first(1);
    const pAtLimit = part('b').box({ w: 40, d: 30, h: 20 }).fillet(oneEdge, { radius: 1, endRadius: 30, overflow: 'none' });
    const oAtLimit = cad.evaluateCadPart(pAtLimit.doc).outputs[0];
    assert.equal(cad.checkBrep(oAtLimit.brep, { strict: true }).valid, true);
    assert.equal(oAtLimit.brep.faces.length, 9);

    for (const endRadius of [30.0001, 30.001, 30.005, 30.01]) {
      for (const opts of [
        { radius: 1, endRadius, overflow: 'none' },
        { radius: 1, endRadius },
      ]) {
        assert.throws(
          () => {
            const p = part('b').box({ w: 40, d: 30, h: 20 }).fillet(oneEdge, opts);
            cad.evaluateCadPart(p.doc);
          },
          /CONTACT_LEAVES_FACE/,
          `expected CONTACT_LEAVES_FACE for endRadius=${endRadius} opts=${JSON.stringify(opts)}`,
        );
      }
    }
  });

  it('#4367: splitFaceAlongIsocline succeeds on 360-deg revolved sphere across diagonal pull directions [1,1,1] and [1,1,0]', () => {
    const sphere = cad.revolveProfile({
      id: 'sph',
      profile: [
        { kind: 'line', start: [0, 10] },
        { kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    const origVol = cad.brepMassProperties(sphere, 1).volume;

    for (const pull of [[1, 1, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1], [2, 1, 3]]) {
      const res = cad.splitFaceAlongIsocline(sphere, sphere.faces[0].name, pull);
      assert.equal(cad.checkBrep(res.brep, { strict: true }).valid, true, `pull=${JSON.stringify(pull)} strict failed`);
      assert.equal(res.brep.faces.length, 3, `pull=${JSON.stringify(pull)} expected 3 faces`);
      const vol = cad.brepMassProperties(res.brep, 1).volume;
      assert.ok(Math.abs(vol - origVol) / origVol < 1e-4, `pull=${JSON.stringify(pull)} vol=${vol} vs ${origVol}`);
    }
  });
});
