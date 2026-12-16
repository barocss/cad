import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readObj,
  repairMesh,
  importStep,
  svgToSketchCurves,
  BrepError,
} from '../dist/index.js';

test('#4488: repairMesh handles extreme-coordinate (>=1e80) open triangles without area2 overflow infinite loop or OOM', () => {
  const obj = 'v 0 0 0\nv 1e150 0 0\nv 0 1e150 0\nf 1 2 3\n';
  const parsed = readObj(obj);
  assert.equal(parsed.positions.length / 3, 3);
  assert.equal(parsed.indices.length / 3, 1);

  const t0 = performance.now();
  const rep = repairMesh(parsed.positions, parsed.indices);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 2000, `repairMesh took too long on extreme-coord triangle: ${elapsedMs.toFixed(1)}ms`);
  assert.ok(rep && rep.positions && rep.indices);
});

test('#4486: importStep rejects zero-radius CIRCLE and CYLINDRICAL_SURFACE with structured BrepError', () => {
  const badStep = `ISO-10303-21;
HEADER;FILE_DESCRIPTION(('t'),'2;1');FILE_NAME('t.stp','2026-01-01',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=CYLINDRICAL_SURFACE('',#4,0.);
#6=CIRCLE('',#4,0.);
#7=VERTEX_POINT('',#1);
#8=EDGE_CURVE('',#7,#7,#6,.T.);
#9=ORIENTED_EDGE('',*,*,#8,.T.);
#10=EDGE_LOOP('',(#9));
#11=FACE_OUTER_BOUND('',#10,.T.);
#12=ADVANCED_FACE('',(#11),#5,.T.);
#13=CLOSED_SHELL('',(#12));
#14=MANIFOLD_SOLID_BREP('B',#13);
ENDSEC;
END-ISO-10303-21;`;

  assert.throws(
    () => importStep(badStep),
    (err) => err instanceof BrepError && /radius must be positive/i.test(err.message),
  );
});

test('#4485: svgToSketchCurves handles huge finite arc radius (1e300) without NaN center/radius overflow', () => {
  const r = svgToSketchCurves('<svg><path d="M 0 0 A 1e300 1e300 0 1 1 10 10 Z"/></svg>');
  assert.ok(r.curves.length >= 1);
  for (const c of r.curves) {
    assert.ok(Number.isFinite(c.start[0]) && Number.isFinite(c.start[1]), `non-finite start: ${JSON.stringify(c)}`);
    assert.ok(Number.isFinite(c.end[0]) && Number.isFinite(c.end[1]), `non-finite end: ${JSON.stringify(c)}`);
    if (c.kind === 'arc') {
      assert.ok(Number.isFinite(c.center[0]) && Number.isFinite(c.center[1]) && Number.isFinite(c.radius), `non-finite arc: ${JSON.stringify(c)}`);
    }
  }
});
