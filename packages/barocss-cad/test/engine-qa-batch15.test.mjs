import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSketch3DArcCurve,
  buildSketch3DSplineCurve,
  checkBrep,
  coTessellateBrepWatertight,
  evaluateCadPart,
  extendSurfaceSheet,
  filletEdgesConicRho,
  importGeneralIGES,
  importStep,
  lineCurve,
  loftSurfaceSheet,
  shellSolidResilient,
  sweepSurfaceSheet,
  trimSurfaceSheet,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const igesLine = (body, sec, seq) =>
  body.padEnd(72, ' ').slice(0, 72) + sec + String(seq).padStart(7, ' ');

test('#4424 [P0]: importGeneralIGES rejects oversized/truncated Type 126, Type 128, and Type 102 parameter counts before allocation (no OOM)', () => {
  const iges128 = [
    igesLine('OOM', 'S', 1),
    igesLine('1H,,1H;,,,,,,1,0,0,1.0,2,2HMM,1,0.0,15H20260101.000000,1e-6,1000.0;', 'G', 1),
    igesLine('     128       1       0       0       0       0       0       000000000', 'D', 1),
    igesLine('     128       0       0       1       0', 'D', 2),
    igesLine('128,999999,999999,500,500,0,0,0,0,0,0,1;                        ' + '       1', 'P', 1),
    igesLine('S      1G      1D      2P      1', 'T', 1),
  ].join('\n') + '\n';

  assert.throws(
    () => importGeneralIGES(iges128),
    (err) => err && err.code === 'BAD_PARAMETER',
  );

  const iges126 = [
    igesLine('OOM', 'S', 1),
    igesLine('1H,,1H;,,,,,,1,0,0,1.0,2,2HMM,1,0.0,15H20260101.000000,1e-6,1000.0;', 'G', 1),
    igesLine('     126       1       0       0       0       0       0       000000000', 'D', 1),
    igesLine('     126       0       0       1       0', 'D', 2),
    igesLine('126,50000000,3,0,0,1,0,0;                                       ' + '       1', 'P', 1),
    igesLine('S      1G      1D      2P      1', 'T', 1),
  ].join('\n') + '\n';

  assert.throws(
    () => importGeneralIGES(iges126),
    (err) => err && err.code === 'BAD_PARAMETER',
  );

  const iges102 = [
    igesLine('OOM', 'S', 1),
    igesLine('1H,,1H;,,,,,,1,0,0,1.0,2,2HMM,1,0.0,15H20260101.000000,1e-6,1000.0;', 'G', 1),
    igesLine('     102       1       0       0       0       0       0       000000000', 'D', 1),
    igesLine('     102       0       0       1       0', 'D', 2),
    igesLine('102,99999999,1;                                                 ' + '       1', 'P', 1),
    igesLine('S      1G      1D      2P      1', 'T', 1),
  ].join('\n') + '\n';

  assert.throws(
    () => importGeneralIGES(iges102),
    (err) => err && err.code === 'BAD_PARAMETER',
  );
});

test('#4426 & #4427 [P0]: importStep rejects huge, negative, fractional, or mismatched B_SPLINE knot_multiplicities with BrepError before allocation (no OOM)', () => {
  const stepHugeSurface = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('t'),'2;1');
FILE_NAME('t.stp','2026-01-01',('a'),('b'),'c','d','e');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(10.,0.,0.));
#3=CARTESIAN_POINT('',(0.,10.,0.));
#4=CARTESIAN_POINT('',(10.,10.,0.));
#5=B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((#1,#2),(#3,#4)),.UNSPECIFIED.,.F.,.F.,.F.,(100000000,100000000),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);
#6=FACE_SURFACE('',(),#5,.T.);
#7=CLOSED_SHELL('',(#6));
#8=MANIFOLD_SOLID_BREP('s',#7);
ENDSEC;
END-ISO-10303-21;`;

  assert.throws(
    () => importStep(stepHugeSurface),
    (err) => err && err.name === 'BrepError',
  );

  const stepHugeCurve = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('x.stp','','','','','','');FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(10.,0.,0.));
#3=B_SPLINE_CURVE_WITH_KNOTS('',1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(50000000,50000000),(0.,1.),.UNSPECIFIED.);
#4=VERTEX_POINT('',#1);
#5=VERTEX_POINT('',#2);
#6=EDGE_CURVE('',#4,#5,#3,.T.);
#7=ORIENTED_EDGE('',*,*,#6,.T.);
#8=EDGE_LOOP('',(#7));
#9=FACE_OUTER_BOUND('',#8,.T.);
#10=DIRECTION('',(0.,0.,1.));
#11=DIRECTION('',(1.,0.,0.));
#12=AXIS2_PLACEMENT_3D('',#1,#10,#11);
#13=PLANE('',#12);
#14=ADVANCED_FACE('',(#9),#13,.T.);
#15=CLOSED_SHELL('',(#14));
#16=MANIFOLD_SOLID_BREP('',#15);
ENDSEC;END-ISO-10303-21;`;

  assert.throws(
    () => importStep(stepHugeCurve),
    (err) => err && err.name === 'BrepError',
  );

  // Negative/fractional multiplicities must throw structured BrepError rather than RangeError
  const stepNegCurve = stepHugeCurve.replace('(50000000,50000000)', '(-2,4)');
  assert.throws(
    () => importStep(stepNegCurve),
    (err) => err && err.name === 'BrepError',
  );
  const stepFracCurve = stepHugeCurve.replace('(50000000,50000000)', '(1.5,2.5)');
  assert.throws(
    () => importStep(stepFracCurve),
    (err) => err && err.name === 'BrepError',
  );
});

test('#4404 [P1]: shellSolidResilient succeeds on conic-rho filleted solid without 1-ULP knot domain crash in surfaceSeedGrid', () => {
  const box = evaluateCadPart(part('p').box({ w: 50, d: 40, h: 30 }).document).outputs[0].brep;
  const bot = box.faces.find(f => (f.sense === 'reversed' ? -1 : 1) * (f.analytic?.normal?.[2] ?? 0) < -0.9).name;
  const topEdges = box.edges.filter(e => {
    const v0 = box.vertices.find(v => v.id === e.vertices[0]).point;
    const v1 = box.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.abs(v0[2] - 30) < 0.01 && Math.abs(v1[2] - 30) < 0.01;
  }).map(e => e.name);

  const cf = filletEdgesConicRho(box, [topEdges[0], topEdges[2]], 5, 0.65);
  const sh = shellSolidResilient(cf.brep, { thicknessMM: 1.0, openFaces: [bot] });
  assert.equal(checkBrep(sh.brep, { strict: true }).valid, true);
});

test('#4425 [P1]: chained trimSurfaceSheet(keep="both") assigns globally unique face names without #2 collision', () => {
  let cid = 0;
  const curves = [];
  for (let i = 0; i <= 4; i++) {
    const x = -30 + (60 * i) / 4;
    const row = [];
    for (let j = 0; j <= 4; j++) {
      const y = -30 + (60 * j) / 4;
      row.push([x, y, 3 * Math.sin((x / 30) * Math.PI) * Math.cos((y / 30) * Math.PI * 0.5)]);
    }
    curves.push([buildSketch3DSplineCurve({ id: `sp_${++cid}`, points: row })]);
  }
  const sheet = loftSurfaceSheet({ sections: curves, smooth: true }).brep;
  const t1 = trimSurfaceSheet({
    id: 'tp1',
    target: sheet,
    tool: { kind: 'plane', origin: [0, 0, 0], normal: [1, 0, 0] },
    keep: 'both',
  });
  const t2 = trimSurfaceSheet({
    id: 'tp2',
    target: t1.brep,
    tool: { kind: 'plane', origin: [0, 0, 0], normal: [0, 1, 0] },
    keep: 'both',
  });
  assert.equal(checkBrep(t2.brep, { strict: true }).valid, true);
  assert.equal(t2.brep.faces.length, 4);
  const uniqueNames = new Set(t2.brep.faces.map(f => f.name));
  assert.equal(uniqueNames.size, 4);
});

test('#4407 [P2]: chained extendSurfaceSheet without id auto-generates collision-free edge/vertex/face IDs', () => {
  const s1 = sweepSurfaceSheet({
    id: 's1',
    profile: [lineCurve('p0', [0, -15, 0], [0, 15, 0])],
    path: [lineCurve('path0', [0, 0, 0], [30, 0, 0])],
  });
  const ext1 = extendSurfaceSheet({ brep: s1.brep, side: 'u-min', distance: 5, mode: 'linear' });
  const ext2 = extendSurfaceSheet({ brep: ext1.brep, side: 'u-max', distance: 5, mode: 'linear' });
  const ext3 = extendSurfaceSheet({ brep: ext2.brep, side: 'v-min', distance: 5, mode: 'linear' });
  assert.equal(checkBrep(ext3.brep, { strict: true }).valid, true);
});

test('#4421 [P1]: loftSurfaceSheet default alignment preserves frame orientation on 90-degree closed arc torus without 180-degree flip', () => {
  const R = 30, r = 8;
  const ringSec = (idx, theta, rev = false) => {
    const c = Math.cos(theta), s = Math.sin(theta);
    const pt = (phi) => [(R + r * Math.cos(phi)) * c, (R + r * Math.cos(phi)) * s, r * Math.sin(phi)];
    const arcs = [0, 1, 2, 3].map((k) => {
      const a0 = (k * Math.PI) / 2, a1 = ((k + 1) * Math.PI) / 2;
      return buildSketch3DArcCurve({
        id: `arc_${idx}_${k}`,
        startPoint: pt(a0),
        midPoint: pt(0.5 * (a0 + a1)),
        endPoint: pt(a1),
      });
    });
    if (!rev) return arcs;
    return [3, 2, 1, 0].map((k) => {
      const a0 = ((k + 1) * Math.PI) / 2, a1 = (k * Math.PI) / 2;
      return buildSketch3DArcCurve({
        id: `arc_r_${idx}_${k}`,
        startPoint: pt(a0),
        midPoint: pt(0.5 * (a0 + a1)),
        endPoint: pt(a1),
      });
    });
  };

  // Standard 4-section closed torus with default options (preserveAlignment omitted)
  const secs = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2].map((t, i) => ringSec(i, t));
  const resDefault = loftSurfaceSheet({ sections: secs, smooth: true, closed: true });
  assert.equal(checkBrep(resDefault.brep, { strict: true }).valid, true);
  const ver = coTessellateBrepWatertight(resDefault.brep).verification;
  assert.equal(ver.isWatertight, true);
  assert.equal(ver.isManifold, true);
  assert.equal(ver.nonManifoldEdgeCount, 0);
  assert.equal(ver.tJunctionCount, 0);
  assert.equal(ver.eulerCharacteristic, 0);

  // Also verify automatic winding recovery when one section has reversed winding
  const secsWithRev = [
    ringSec(0, 0, false),
    ringSec(1, Math.PI / 2, true),
    ringSec(2, Math.PI, false),
    ringSec(3, (3 * Math.PI) / 2, false),
  ];
  const resRecovered = loftSurfaceSheet({ sections: secsWithRev, smooth: true, closed: true });
  assert.equal(checkBrep(resRecovered.brep, { strict: true }).valid, true);
  const verRec = coTessellateBrepWatertight(resRecovered.brep).verification;
  assert.equal(verRec.isWatertight, true);
  assert.equal(verRec.isManifold, true);
  assert.equal(verRec.tJunctionCount, 0);
  assert.equal(verRec.eulerCharacteristic, 0);
});
