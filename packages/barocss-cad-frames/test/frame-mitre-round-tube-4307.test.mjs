import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';

registerCadFramesOperations();

const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

test('#4307: 3D non-horizontal round-tube and circular-sketch mitre corners succeed without false MITRE_SECTIONS_DIFFER', () => {
  const tubeSection = { kind: 'round-tube', diameter: 42.4, wall: 3.2 };

  // 3D tilted / vertical-to-horizontal triangle of round-tube members
  const resTube = evaluateCadPart(doc([
    {
      id: 'ftube',
      kind: 'frame',
      points: [[0, 0, 0], [300, 0, 0], [300, 200, 250]],
      segments: [[0, 1], [1, 2], [2, 0]],
      section: tubeSection,
      corners: { default: 'mitre' },
    },
  ]));
  assert.equal(resTube.outputs.length, 3);
  for (const out of resTube.outputs) {
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${out.id} strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
  }

  // Vertical-to-horizontal 3D round-tube L-corner (where vertical fallback up-vector rotates seam 90 deg)
  const resVert = evaluateCadPart(doc([
    {
      id: 'fvert',
      kind: 'frame',
      points: [[0, 0, 0], [0, 0, 200], [180, 120, 200]],
      segments: [[0, 1], [1, 2]],
      section: tubeSection,
      corners: { default: 'mitre' },
    },
  ]));
  assert.equal(resVert.outputs.length, 2);
  for (const out of resVert.outputs) {
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${out.id} strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
  }

  // Genuinely mismatched circular diameters MUST still be refused with MITRE_SECTIONS_DIFFER
  assert.throws(
    () => evaluateCadPart(doc([
      {
        id: 'fmismatch',
        kind: 'frame',
        points: [[0, 0, 0], [200, 0, 0], [200, 0, 200]],
        segments: [[0, 1], [1, 2]],
        section: { kind: 'round-tube', diameter: 42.4, wall: 3.2 },
        overrides: [{ member: 1, section: { kind: 'round-tube', diameter: 48.3, wall: 3.2 } }],
        corners: { default: 'mitre' },
      },
    ])),
    err => /MITRE_SECTIONS_DIFFER|different sections|do not match/.test(err?.message ?? ''),
  );
});

test('#6548: hybrid polygon-outer + circular-bore section (tslot & custom cross) mitres across 3D vertical-horizontal corners while refusing asymmetric L-profiles', async () => {
  const { brepMassProperties } = await import('@barocss/cad');
  const { makeLShapePolygon2D } = await import('../../barocss-cad/test/helpers/adversarial-fixtures.mjs');

  const tslot20 = {
    kind: 'tslot',
    size: 20,
    cells: 1,
    openSlots: 4,
    opening: 6,
    lip: 1.8,
    undercut: 11,
    depth: 6,
    bore: 4.2,
  };

  // 1. XZ vertical-to-horizontal 3-member U-portal (`[0,0,0] -> [0,0,80] -> [80,0,80] -> [80,0,0]`)
  const portalRes = evaluateCadPart(doc([
    {
      id: 'portal',
      kind: 'frame',
      points: [[0, 0, 0], [0, 0, 80], [80, 0, 80], [80, 0, 0]],
      segments: [[0, 1], [1, 2], [2, 3]],
      section: tslot20,
      corners: { default: 'mitre' },
    },
  ]));
  assert.equal(portalRes.outputs.length, 3);
  for (const out of portalRes.outputs) {
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${out.id} strict check failed: ${chk.issues.join('; ')}`);
  }
  // Signed opposing miter plane normals on member 0 end and member 1 start (`n0 · n1 === -1`)
  const m0Mitre = portalRes.outputs[0].brep.faces.find(f => f.name?.endsWith('.end.mitre') && f.analytic?.kind === 'plane');
  const m1Mitre = portalRes.outputs[1].brep.faces.find(f => f.name?.endsWith('.start.mitre') && f.analytic?.kind === 'plane');
  assert.ok(m0Mitre?.analytic?.kind === 'plane' && m1Mitre?.analytic?.kind === 'plane');
  const nOf = f => {
    const s = f.sense === 'reversed' ? -1 : 1;
    return f.analytic.normal.map(c => c * s);
  };
  const n0 = nOf(m0Mitre), n1 = nOf(m1Mitre);
  const signedOppositeDot = -(n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]);
  assert.ok(signedOppositeDot >= 1 - 1e-6, `expected opposing miter plane normals, got -dot=${signedOppositeDot}`);

  // Volume invariance: 2-leg 90° mitered L-frame (`80 + 80 = 160 mm` centerline) equals single straight `160 mm` extrusion
  const lRes = evaluateCadPart(doc([
    {
      id: 'lframe',
      kind: 'frame',
      points: [[0, 0, 0], [0, 0, 80], [80, 0, 80]],
      segments: [[0, 1], [1, 2]],
      section: tslot20,
      corners: { default: 'mitre' },
    },
  ]));
  const straightRes = evaluateCadPart(doc([
    {
      id: 'sframe',
      kind: 'frame',
      points: [[0, 0, 0], [160, 0, 0]],
      segments: [[0, 1]],
      section: tslot20,
      corners: { default: 'mitre' },
    },
  ]));
  const lVol = lRes.outputs.reduce((acc, o) => acc + brepMassProperties(o.brep, 1).volume, 0);
  const sVol = brepMassProperties(straightRes.outputs[0].brep, 1).volume;
  assert.ok(Math.abs(lVol - sVol) / sVol <= 1e-5, `mitered L volume (${lVol}) must equal 160 mm centerline volume (${sVol})`);

  // 2. Negative control: non-convex asymmetric L-polygon (`makeLShapePolygon2D`) across vertical-horizontal corner MUST refuse
  const lPts = makeLShapePolygon2D().map(([x, y]) => [x - 10, y - 10]);
  assert.throws(
    () => evaluateCadPart(doc([
      {
        id: 'skL',
        kind: 'sketch',
        profile: 'polygon',
        points: lPts,
      },
      {
        id: 'badL',
        kind: 'frame',
        points: [[0, 0, 0], [0, 0, 120], [120, 0, 120]],
        segments: [[0, 1], [1, 2]],
        section: { kind: 'sketch', sketch: 'skL' },
        corners: { default: 'mitre' },
      },
    ])),
    err => /MITRE_SECTIONS_DIFFER/.test(err?.message ?? ''),
  );
});
