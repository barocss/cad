import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, massPropertiesOf, brepMassProperties, checkBrep, checkOutput, saveCadPart, loadCadPart, reevaluate, tessellateBrep, exportStep, exportStl, CadPartError, prismaticFromProfile, brepFromPrismatic, readNativeSIInertia } from '../dist/index.js';
import { part, BarocssError } from '../dist/api/index.js';
import { buildCylindricalWrapClosedReference } from '../dist/features/cylindrical-wrap-closed-reference.js';
import { cylindricalWrapFeature } from '../dist/features/cylindrical-wrap-feature.js';
import { buildGeneralCylindricalWrap } from '../dist/features/cylindrical-wrap-general.js';

const bounds = { u: [0.1, 0.4], v: [0.2, 0.7] };
const document = (edit = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { Height: 10 }, features: [
  { id: 'circle', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
  { id: 'post', kind: 'extrude', sketch: 'circle', height: 30, from: -7 },
  { id: 'wrap', kind: 'cylindrical-wrap', target: 'post', faces: ['post.side0#2'], rectangle: structuredClone(bounds), height: { parameter: 'Height' }, ...edit },
] });
const close = (a, b, tolerance = 1e-8) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
function angle(u) {
  const t = 2 * u, s = 1 - t, w = Math.SQRT1_2;
  return Math.atan2(2 * w * s * t + t * t, s * s + 2 * w * s * t);
}
// Independent ideal-cylinder annular-sector integrals. The native radial shell error is <1e-8 here.
function oracle(density, z0 = -7) {
  const a = angle(bounds.u[0]), b = angle(bounds.u[1]), d = b - a, z1 = z0 + 30 * bounds.v[0], z2 = z0 + 30 * bounds.v[1], h = z2 - z1;
  const baseV = Math.PI * 100 * 30, padV = 150 * d * h, V = baseV + padV;
  const X = 7000 / 3 * (Math.sin(b) - Math.sin(a)) * h, Y = 7000 / 3 * (Math.cos(a) - Math.cos(b)) * h;
  const C = [X / V, Y / V, (baseV * (z0 + 15) + padV * (z1 + z2) / 2) / V];
  const XX = baseV * 25 + 37500 * (d / 2 + (Math.sin(2 * b) - Math.sin(2 * a)) / 4) * h;
  const YY = baseV * 25 + 37500 * (d / 2 - (Math.sin(2 * b) - Math.sin(2 * a)) / 4) * h;
  const XY = 37500 * (Math.sin(b) ** 2 - Math.sin(a) ** 2) / 2 * h;
  const ZZ = baseV * ((z0 + 15) ** 2 + 75) + padV * (z1 * z1 + z1 * z2 + z2 * z2) / 3;
  const XZ = X * (z1 + z2) / 2, YZ = Y * (z1 + z2) / 2, q = density / 1000;
  return { V, C, I: [[(YY + ZZ - V * (C[1] ** 2 + C[2] ** 2)) * q, -(XY - V * C[0] * C[1]) * q, -(XZ - V * C[0] * C[2]) * q],
    [-(XY - V * C[0] * C[1]) * q, (XX + ZZ - V * (C[0] ** 2 + C[2] ** 2)) * q, -(YZ - V * C[1] * C[2]) * q],
    [-(XZ - V * C[0] * C[2]) * q, -(YZ - V * C[1] * C[2]) * q, (XX + YY - V * (C[0] ** 2 + C[1] ** 2)) * q]] };
}
function matches(output, density) {
  const m = massPropertiesOf(output, density), e = oracle(density);
  assert.deepEqual(readNativeSIInertia(m), { ok: false, code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE', reason: 'combined' });
  close(m.volume, e.V); close(m.mass, e.V * density / 1000, 1e-10);
  for (let i = 0; i < 3; i++) { close(m.centroid[i], e.C[i], 1e-10); for (let j = 0; j < 3; j++) close(m.inertia[i][j], e.I[i][j], 1e-7); }
}
function refused(edit, code) {
  const doc = document(edit), before = structuredClone(doc);
  assert.throws(() => evaluateCadPart(doc), e => e instanceof CadPartError && e.feature === 'wrap' && e.code === code);
  assert.deepEqual(doc, before);
}

test('cylindrical wrap: public feature owns one nine-face reference and audits independent asymmetric mass at each density', () => {
  const doc = document(), before = structuredClone(doc), snapshot = evaluateCadPart(doc), [out] = snapshot.outputs;
  assert.equal(snapshot.outputs.length, 1); assert.equal(out.brep.faces.length, 9); assert.equal(out.bodyCount, 1); assert.equal(checkOutput(out).valid, true);
  assert.deepEqual(snapshot.features.at(-1).dependencies, ['post']); assert.equal(out.cylindricalWrap.authority, 'closed-original-radial-reference');
  assert.equal(out.cylindricalWrap.literalStoredBrepMass, false); assert.equal(out.cylindricalWrap.literalStoredBrepClosureCertified, false); assert.equal(out.cylindricalWrap.nativeSIAccuracy, false);
  for (const density of [1, 7.85]) matches(out, density);
  assert.deepEqual(doc, before); doc.features[2].rectangle.u[0] = 0.2; doc.features[1].from = 0;
  matches(out, 7.85); assert.ok(Object.isFrozen(out.brep)); assert.ok(Object.isFrozen(out.cylindricalWrap.rectangle.u));
  for (const density of [0, -1, NaN, Infinity]) assert.throws(() => massPropertiesOf(out, density), e => e instanceof CadPartError && e.code === 'INPUT');
});

test('cylindrical wrap: document save/load and reevaluation restore owned provider; output copies supply no mass authority', () => {
  const snapshot = evaluateCadPart(document()), [out] = snapshot.outputs, text = saveCadPart(snapshot), loaded = loadCadPart(text);
  assert.deepEqual(loaded.document, snapshot.document); assert.deepEqual(loaded.outputs[0].brep, out.brep); matches(loaded.outputs[0], 7.85);
  matches(reevaluate(snapshot, { parameters: {} }).outputs[0], 7.85);
  for (const copy of [{ ...out }, structuredClone(out), JSON.parse(JSON.stringify(out)), { ...out, cylindricalWrap: undefined }]) {
    assert.throws(() => massPropertiesOf(copy, 1), e => e instanceof CadPartError && e.code === 'CAPABILITY' && /live evaluated provider/.test(e.message));
  }
  assert.equal(saveCadPart(snapshot), text);
});

test('cylindrical wrap: native face and strict UV bounds refuse atomically without remapping', () => {
  refused({ faces: ['post.top'] }, 'CAPABILITY'); refused({ faces: ['absent'] }, 'REFERENCE');
  for (const faces of [[], ['post.side0#2', 'post.side0#1'], ['post.side0+post.side1']]) refused({ faces }, 'INPUT');
  for (const rectangle of [{ u: [0, 0.4], v: [0.2, 0.7] }, { u: [0.1, 1], v: [0.2, 0.7] }, { u: [0.4, 0.1], v: [0.2, 0.7] }, { u: [0.1, 0.4], v: [0, 0.7] }]) refused({ rectangle }, 'PARAMETER');
  refused({ height: 0 }, 'PARAMETER'); refused({ height: -3 }, 'PARAMETER');
  refused({ height: 1e-9 }, 'CAPABILITY'); refused({ height: 9995 }, 'CAPABILITY');
  refused({ rectangle: { u: [NaN, 0.4], v: [0.2, 0.7] } }, 'INPUT');
  refused({ expect: { 'post.side0#2': { kind: 'plane', at: [0, 0, 0], dir: [0, 0, 1], size: 1 } } }, 'REFERENCE_MOVED');
});

test('cylindrical wrap: shared public facade writes the same bounded recipe and preserves typed refusal', () => {
  const original = part('wrap').cylinder({ r: 10, h: 30, z: -7 }), before = original.doc;
  const wrap = original.cylindricalWrap(b => b.faces().curved().where(f => f.centroid[1] > 0), { u0: 0.1, u1: 0.4, v0: 0.2, v1: 0.7, height: 10 });
  assert.equal(wrap.doc.features.at(-1).kind, 'cylindrical-wrap'); close(wrap.mass({ density: 7.85 }).volume, oracle(7.85).V); assert.deepEqual(original.doc, before);
  assert.equal(part('loaded', wrap.doc).mass({ density: 7.85 }).mass, wrap.mass({ density: 7.85 }).mass);
  const wrapNegY = original.cylindricalWrap(b => b.faces().curved().where(f => f.centroid[1] < 0), { u0: 0.1, u1: 0.4, v0: 0.2, v1: 0.7, height: 10 });
  close(wrapNegY.mass({ density: 7.85 }).volume, oracle(7.85).V, 1e-6);
  assert.throws(() => original.cylindricalWrap(b => b.faces().curved(), { u0: 0.1, u1: 0.4, v0: 0.2, v1: 0.7, height: 10 }), e => e instanceof BarocssError && e.code === 'SELECTION_ONE');
  assert.throws(() => original.cylindricalWrap(b => b.faces().facing('+z'), { u0: 0.1, u1: 0.4, v0: 0.2, v1: 0.7, height: 10 }), e => e instanceof BarocssError && e.code === 'CAPABILITY');
});

test('cylindrical wrap: actual display triangles retain the strict outer trim, source hole and outward side orientation', () => {
  const [out] = evaluateCadPart(document()).outputs, mesh = tessellateBrep(out.brep, { segmentsPerQuarter: 24 });
  const byId = new Map(out.brep.faces.map(f => [f.id, f])), a = angle(bounds.u[0]), b = angle(bounds.u[1]), z1 = -1, z2 = 14;
  const seen = new Set();
  for (const span of mesh.faces) {
    const face = byId.get(span.faceId), name = face.name; seen.add(name);
    assert.ok(span.indexCount > 0, name);
    for (let i = span.indexOffset; i < span.indexOffset + span.indexCount; i += 3) {
      const points = [0, 1, 2].map(k => Array.from(mesh.positions.slice(3 * mesh.indices[i + k], 3 * mesh.indices[i + k] + 3)));
      const c = [0, 1, 2].map(k => (points[0][k] + points[1][k] + points[2][k]) / 3), theta = Math.atan2(c[1], c[0]);
      const u = points[1].map((x, k) => x - points[0][k]), v = points[2].map((x, k) => x - points[0][k]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (Math.hypot(...n) < 1e-14) continue;
      let outward;
      if (name === 'wrap.outer.c0') {
        for (const p of points) { const t = Math.atan2(p[1], p[0]); assert.ok(t >= a - 1e-12 && t <= b + 1e-12, `outer angle ${t}`); assert.ok(p[2] >= z1 - 1e-12 && p[2] <= z2 + 1e-12, `outer Z ${p[2]}`); close(Math.hypot(p[0], p[1]), 20, 1e-10); }
        outward = n[0] * c[0] + n[1] * c[1];
      } else if (name === 'post.side0#2') {
        assert.ok(!(theta > a + 1e-6 && theta < b - 1e-6 && c[2] > z1 + 1e-6 && c[2] < z2 - 1e-6), 'source triangle covers pad hole');
        outward = n[0] * c[0] + n[1] * c[1];
      } else if (name === 'post.side0#1') outward = n[0] * c[0] + n[1] * c[1];
      else if (name === 'post.top') outward = n[2];
      else if (name === 'post.bottom') outward = -n[2];
      else if (name === 'wrap.side.c0.r0.e0') outward = -n[2];
      else if (name === 'wrap.side.c0.r0.e1') outward = -Math.sin(b) * n[0] + Math.cos(b) * n[1];
      else if (name === 'wrap.side.c0.r0.e2') outward = n[2];
      else if (name === 'wrap.side.c0.r0.e3') outward = Math.sin(a) * n[0] - Math.cos(a) * n[1];
      else assert.fail(`unqualified face ${name}`);
      assert.ok(outward > 0, `inward display triangle on ${name}: ${outward}`);
    }
  }
  assert.equal(seen.size, 9);
});


test('cylindrical wrap: public MMGS data is unchanged while native SI authority stays unavailable at both density branches', () => {
  const [out] = evaluateCadPart(document()).outputs;
  const solid = prismaticFromProfile({ outer: [{ kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' }], height: 30, from: -7, tag: 'post' });
  const source = { solid: { kind: 'upright', solid }, brep: brepFromPrismatic(solid, { id: 'post' }) };
  const components = [{ outer: [[0.1, 0.2], [0.4, 0.2], [0.4, 0.7], [0.1, 0.7]], holes: [] }];
  const budgets = { volume: 1e-8, mass: 1e-10, centroid: [1e-10, 1e-10, 1e-10], inertia: [1e-7, 1e-7, 1e-7, 1e-7, 1e-7, 1e-7] };
  for (const density of [1, 7.85]) {
    const reference = buildCylindricalWrapClosedReference(source, components, { id: 'wrap', height: 10, density, budgets });
    const actual = massPropertiesOf(out, density);
    const { siInertia: actualSI, ...actualMmgs } = actual;
    const { siInertia: referenceSI, ...referenceMmgs } = reference.mass.properties;
    assert.deepEqual(actualMmgs, referenceMmgs, 'all MMGS values and metadata retain the private audited values');
    assert.notEqual(actual, reference.mass.properties);
    assert.equal(referenceSI?.ok, true, 'first-class SI provenance is preserved on reference mass');
    assert.deepEqual(actualSI, { ok: false, code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE', reason: 'combined' });
    assert.equal(readNativeSIInertia(reference.mass.properties).ok, true, 'private entry behavior remains unchanged');
    for (let i = 0; i < 2; i++) assert.deepEqual(readNativeSIInertia(actual), { ok: false, code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE', reason: 'combined' });
    assert.equal(readNativeSIInertia(reference.mass.properties).ok, true, 'public lookup does not change private provenance');
  }
});

// Independent analytical oracle for general off-axis (cx, cy), radius R, arbitrary height h, and Z slab [z0, z0+H].
function generalOracle(cx, cy, r, h, z0, H, rect, density) {
  const a = angle(rect.u[0]), b = angle(rect.u[1]), d = b - a;
  const z1 = z0 + H * rect.v[0], z2 = z0 + H * rect.v[1], hz = z2 - z1, zMid = z0 + H / 2, zBar = (z1 + z2) / 2 - zMid;
  const ro = r + h;
  const ir2 = (ro ** 2 - r ** 2) / 2, ir3 = (ro ** 3 - r ** 3) / 3, ir4 = (ro ** 4 - r ** 4) / 4;
  const baseV = Math.PI * r * r * H, padV = ir2 * d * hz, V = baseV + padV;
  const X = ir3 * (Math.sin(b) - Math.sin(a)) * hz, Y = ir3 * (Math.cos(a) - Math.cos(b)) * hz;
  const Z = padV * zBar;
  const cLocal = [X / V, Y / V, Z / V];
  const XX = Math.PI * (r ** 4) * H / 4 + ir4 * (d / 2 + (Math.sin(2 * b) - Math.sin(2 * a)) / 4) * hz;
  const YY = Math.PI * (r ** 4) * H / 4 + ir4 * (d / 2 - (Math.sin(2 * b) - Math.sin(2 * a)) / 4) * hz;
  const ZZ = Math.PI * r * r * (H ** 3) / 12 + padV * (zBar * zBar + hz * hz / 12);
  const XY = ir4 * (Math.sin(b) ** 2 - Math.sin(a) ** 2) / 2 * hz;
  const XZ = X * zBar, YZ = Y * zBar, q = density / 1000;
  return {
    V,
    C: [cLocal[0] + cx, cLocal[1] + cy, cLocal[2] + zMid],
    I: [
      [(YY + ZZ - V * (cLocal[1] ** 2 + cLocal[2] ** 2)) * q, -(XY - V * cLocal[0] * cLocal[1]) * q, -(XZ - V * cLocal[0] * cLocal[2]) * q],
      [-(XY - V * cLocal[0] * cLocal[1]) * q, (XX + ZZ - V * (cLocal[0] ** 2 + cLocal[2] ** 2)) * q, -(YZ - V * cLocal[1] * cLocal[2]) * q],
      [-(XZ - V * cLocal[0] * cLocal[2]) * q, -(YZ - V * cLocal[1] * cLocal[2]) * q, (XX + YY - V * (cLocal[0] ** 2 + cLocal[1] ** 2)) * q],
    ],
  };
}

test('cylindrical wrap: lifts center.x=0 and height=radius constraints with strict B-rep and exact mass (#1149)', () => {
  const cases = [
    { cx: 25, cy: 12, r: 10, h: 4, z0: -5, H: 30, rect: { u: [0.1, 0.4], v: [0.2, 0.7] } },
    { cx: -35, cy: -18, r: 8, h: 15, z0: 0, H: 24, rect: { u: [0.05, 0.45], v: [0.15, 0.85] } },
    { cx: 40, cy: 0, r: 12, h: 2.5, z0: 10, H: 40, rect: { u: [0.12, 0.38], v: [0.25, 0.75] } },
    { cx: 0, cy: 0, r: 10, h: 3, z0: -7, H: 30, rect: { u: [0.1, 0.4], v: [0.2, 0.7] } },
  ];
  for (const c of cases) {
    const doc = {
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { H: c.h },
      features: [
        { id: 'circle', kind: 'sketch', profile: 'circle', center: [c.cx, c.cy], radius: c.r },
        { id: 'post', kind: 'extrude', sketch: 'circle', height: c.H, from: c.z0 },
        { id: 'wrap', kind: 'cylindrical-wrap', target: 'post', faces: ['post.side0#2'], rectangle: structuredClone(c.rect), height: { parameter: 'H' } },
      ],
    };
    const snapshot = evaluateCadPart(doc), [out] = snapshot.outputs;
    assert.equal(out.brep.faces.length, 9);
    assert.equal(out.bodyCount, 1);
    const strict = checkBrep(out.brep, { strict: true });
    assert.equal(strict.valid, true, strict.issues.join('; '));
    assert.equal(checkOutput(out).valid, true);
    close(out.cylindricalWrap.factor, (c.r + c.h) / c.r, 1e-12);
    assert.equal(out.cylindricalWrap.height, c.h);

    for (const density of [1, 7.85]) {
      const m = massPropertiesOf(out, density), e = generalOracle(c.cx, c.cy, c.r, c.h, c.z0, c.H, c.rect, density);
      const qm = brepMassProperties(out.brep, density, { segmentsPerQuarter: 32 });
      close(m.volume, e.V, 1e-7);
      close(m.volume, qm.volume, 1e-6);
      close(m.mass, e.V * density / 1000, 1e-9);
      for (let i = 0; i < 3; i++) {
        close(m.centroid[i], e.C[i], 1e-9);
        close(m.centroid[i], qm.centroid[i], 1e-8);
        for (let j = 0; j < 3; j++) {
          close(m.inertia[i][j], e.I[i][j], 1e-5);
          close(m.inertia[i][j], qm.inertia[i][j], 1e-4);
        }
      }
    }

    // Verify outer patch tessellation sits at exact radius R+h around (cx, cy) with outward normals.
    const mesh = tessellateBrep(out.brep, { segmentsPerQuarter: 16 });
    const byId = new Map(out.brep.faces.map(f => [f.id, f]));
    const outerSpan = mesh.faces.find(s => byId.get(s.faceId)?.name === 'wrap.outer.c0');
    assert.ok(outerSpan && outerSpan.indexCount > 0);
    for (let i = outerSpan.indexOffset; i < outerSpan.indexOffset + outerSpan.indexCount; i += 3) {
      const pts = [0, 1, 2].map(k => Array.from(mesh.positions.slice(3 * mesh.indices[i + k], 3 * mesh.indices[i + k] + 3)));
      for (const p of pts) close(Math.hypot(p[0] - c.cx, p[1] - c.cy), c.r + c.h, 1e-9);
      const u = pts[1].map((x, k) => x - pts[0][k]), v = pts[2].map((x, k) => x - pts[0][k]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const ctr = [0, 1, 2].map(k => (pts[0][k] + pts[1][k] + pts[2][k]) / 3);
      if (Math.hypot(...n) >= 1e-14) assert.ok(n[0] * (ctr[0] - c.cx) + n[1] * (ctr[1] - c.cy) > 0);
    }

    // Save/load and reevaluate round-trip preserve exact B-rep and live mass provider.
    const loaded = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(loaded.outputs[0].brep, out.brep);
    close(massPropertiesOf(loaded.outputs[0], 7.85).volume, massPropertiesOf(out, 7.85).volume, 1e-12);
    const reeval = reevaluate(snapshot, { parameters: { H: c.h + 1 } });
    assert.equal(checkOutput(reeval.outputs[0]).valid, true);
    assert.ok(massPropertiesOf(reeval.outputs[0], 1).volume > massPropertiesOf(out, 1).volume);
  }
});

test('cylindrical wrap: downstream features (translate, boolean, hole, fillet, export) consume off-axis wrap cleanly (#1149)', () => {
  const baseFeatures = [
    { id: 'circle', kind: 'sketch', profile: 'circle', center: [25, 12], radius: 10 },
    { id: 'post', kind: 'extrude', sketch: 'circle', height: 30, from: -5 },
    { id: 'wrap', kind: 'cylindrical-wrap', target: 'post', faces: ['post.side0#2'], rectangle: { u: [0.1, 0.4], v: [0.2, 0.7] }, height: 4 },
  ];
  const baseOut = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: baseFeatures }).outputs[0];
  const baseVol = massPropertiesOf(baseOut, 1).volume;

  // Translate + Difference boolean + STEP/STL export
  const diffDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...baseFeatures,
      { id: 'moved', kind: 'translate', target: 'wrap', offset: [10, -5, 3] },
      { id: 'cutSk', kind: 'sketch', profile: 'rectangle', min: [32, 4], max: [38, 10] },
      { id: 'cutBox', kind: 'extrude', sketch: 'cutSk', height: 40, from: -10 },
      { id: 'diff', kind: 'difference', target: 'moved', tool: 'cutBox' },
    ],
  };
  const [diffOut] = evaluateCadPart(diffDoc).outputs;
  assert.equal(checkBrep(diffOut.brep, { strict: true }).valid, true);
  close(massPropertiesOf(diffOut, 1).volume, baseVol - 6 * 6 * 30, 1e-6);
  assert.ok(exportStep(diffOut.brep).includes('END-ISO-10303-21;'));
  assert.ok(exportStl(diffOut).byteLength > 84);

  // Union, Hole, Fillet, Scale, Split
  const holeDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...baseFeatures,
      { id: 'bore', kind: 'hole', target: 'wrap', face: 'post.top', type: 'through', radius: 3, center: [25, 12] },
    ],
  };
  const [holeOut] = evaluateCadPart(holeDoc).outputs;
  assert.equal(checkBrep(holeOut.brep, { strict: true }).valid, true);
  close(massPropertiesOf(holeOut, 1).volume, baseVol - Math.PI * 9 * 30, 1e-6);

  const filletDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...baseFeatures,
      { id: 'round', kind: 'fillet', target: 'wrap', edges: ['post.side0#1|post.top'], radius: 1 },
    ],
  };
  const [filletOut] = evaluateCadPart(filletDoc).outputs;
  assert.equal(checkBrep(filletOut.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(filletOut, 1).volume < baseVol);

  const scaleDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...baseFeatures, { id: 'scaled', kind: 'scale', target: 'wrap', factor: 1.5, pivot: [25, 12, 0] }],
  };
  const [scaleOut] = evaluateCadPart(scaleDoc).outputs;
  assert.equal(checkBrep(scaleOut.brep, { strict: true }).valid, true);
  close(massPropertiesOf(scaleOut, 1).volume, baseVol * 1.5 ** 3, 1e-5);

  // Explicit refusals remain preserved on invalid off-axis inputs (out-of-range outer radius, hollow cylinder, box).
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'c', kind: 'sketch', profile: 'circle', center: [9990, 0], radius: 10 },
      { id: 'p', kind: 'extrude', sketch: 'c', height: 20 },
      { id: 'w', kind: 'cylindrical-wrap', target: 'p', faces: ['p.side0#2'], rectangle: { u: [0.1, 0.4], v: [0.2, 0.7] }, height: 5 },
    ],
  }), e => e instanceof CadPartError && e.feature === 'w' && e.code === 'CAPABILITY');

  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'r', kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 30] },
      { id: 'p', kind: 'extrude', sketch: 'r', height: 20 },
      { id: 'w', kind: 'cylindrical-wrap', target: 'p', faces: ['p.side0'], rectangle: { u: [0.1, 0.4], v: [0.2, 0.7] }, height: 4 },
    ],
  }), e => e instanceof CadPartError && e.feature === 'w' && e.code === 'CAPABILITY');
});

// #5291: arbitrary-axis wrap maps the rectangle through the target face's native rational NURBS (u, v) exactly like
// the upright quarter path, so every axis yields the same closed-form annular-sector volume.
const wrapPartDoc = (features, target, face, rectangle, height) => ({
  format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
  features: face ? [...features, { id: 'wrap', kind: 'cylindrical-wrap', target, faces: [face], rectangle, height }] : features,
});
const sectorVolume = (r, h, rect, length) => (angle(rect.u[1]) - angle(rect.u[0])) / 2 * ((r + h) ** 2 - r * r) * length * (rect.v[1] - rect.v[0]);
function wrapDelta(features, target, face, rectangle = bounds, height = 3) {
  const [source] = evaluateCadPart(wrapPartDoc(features, target)).outputs.slice(-1);
  const [wrapped] = evaluateCadPart(wrapPartDoc(features, target, face, rectangle, height)).outputs.slice(-1);
  const report = checkBrep(wrapped.brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
  return { dV: massPropertiesOf(wrapped, 1).volume - massPropertiesOf(source, 1).volume, wrapped };
}
const AXES = {
  z: undefined,
  x: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
  y: { origin: [3, 0, -4], normal: [0, 1, 0], xAxis: [0, 0, 1] },
  tilted: { origin: [15, -10, 5], normal: [-0.8, 0, 0.6], xAxis: [0.6, 0, 0.8] },
};
const tubeFeatures = (plane, bore) => [
  { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, ...(plane ? { plane } : {}) },
  { id: 't', kind: 'extrude', sketch: 'c', height: 30 },
  ...(bore ? [
    { id: 'b', kind: 'sketch', profile: 'circle', center: [0, 0], radius: bore, ...(plane ? { plane } : {}) },
    { id: 'bc', kind: 'extrude', sketch: 'b', height: 30 },
    { id: 'tube', kind: 'difference', target: 't', tool: 'bc' },
  ] : []),
];

test('cylindrical wrap: Z (upright), X, Y and tilted axes accept both halves and agree on native-UV closed-form sector volume (#5291, #5336)', () => {
  const expected = sectorVolume(10, 3, bounds, 30);
  close(expected, 504.2373064594817, 1e-9);
  for (const [name, plane] of Object.entries(AXES)) {
    for (const face of ['t.side0#2', 't.side0#1']) {
      const { dV, wrapped } = wrapDelta(tubeFeatures(plane), 't', face);
      close(dV, expected, 1e-6);
      const isCanonicalZPosY = name === 'z' && face === 't.side0#2';
      assert.equal(wrapped.cylindricalWrap.coordinates, isCanonicalZPosY ? 'original-native-uv-first-positive-y-quarter' : 'target-face-native-uv');
    }
  }
  // Tilted, off-origin R8 x 24 with h = 2.5 keeps its own closed form on both halves.
  const tilted = [
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8, plane: AXES.tilted },
    { id: 't', kind: 'extrude', sketch: 'c', height: 24 },
  ];
  for (const face of ['t.side0#2', 't.side0#1']) {
    close(wrapDelta(tilted, 't', face, bounds, 2.5).dV, sectorVolume(8, 2.5, bounds, 24), 1e-6);
  }
});

test('cylindrical wrap: thin tube (R10, bore R9.7) never fills the bore under the pad on any axis (#5291)', () => {
  const expected = sectorVolume(10, 3, bounds, 30);
  for (const plane of [AXES.z, AXES.x, AXES.tilted]) {
    const { dV, wrapped } = wrapDelta(tubeFeatures(plane, 9.7), 'tube', 't.side0#2');
    close(dV, expected, 1e-6);
    close(dV, 504.2373064594817, 1e-6);
    // Only the original wall/bore radii and the pad outer radius remain: no embedded r = 9.5 band face.
    for (const f of wrapped.brep.faces) {
      if (f.analytic?.kind !== 'cylinder') continue;
      const r = f.analytic.radius;
      assert.ok([9.7, 10, 13].some(k => Math.abs(r - k) < 1e-9), `unexpected cylinder radius ${r}`);
    }
  }
});

test('cylindrical wrap: mounting boss on shelled housing adds the exact sector; refusals for bore walls, cut ends and collisions (#5291)', () => {
  const housing = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 24 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 2 },
    { id: 'bossSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: { origin: [0, 0, 2], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'bossCyl', kind: 'extrude', sketch: 'bossSk', height: 14 },
    { id: 'housing', kind: 'union', target: 'sh', tool: 'bossCyl' },
  ];
  const [h] = evaluateCadPart(wrapPartDoc(housing)).outputs;
  const bossWall = h.brep.faces.find(f => f.analytic?.kind === 'cylinder' && Math.abs(f.analytic.radius - 5) < 0.01)?.name;
  assert.ok(bossWall, 'mounting boss outer cylindrical wall must exist on shelled housing');
  close(wrapDelta(housing, 'housing', bossWall, bounds, 2).dV, sectorVolume(5, 2, bounds, 14), 1e-6);

  const refusedWrap = (features, target, face, rectangle = bounds, height = 3, pattern) => {
    const doc = wrapPartDoc(features, target, face, rectangle, height), before = structuredClone(doc);
    assert.throws(() => evaluateCadPart(doc), e => e instanceof CadPartError && e.feature === 'wrap' && (!pattern || pattern.test(e.message)));
    assert.deepEqual(doc, before);
  };
  // Inner bore wall: material lies just outside R.
  refusedWrap(tubeFeatures(AXES.z, 9.7), 'tube', 'bc.side0#2', bounds, 3, /outward-facing/);
  // Ink hanging past a slanted cut end of the wall: no material just inside R.
  const slant = [...tubeFeatures(AXES.x),
    { id: 'ks', kind: 'sketch', profile: 'rectangle', min: [-40, -40], max: [40, 40], plane: { origin: [22, 0, 0], normal: [Math.SQRT1_2, 0, Math.SQRT1_2], xAxis: [0, 1, 0] } },
    { id: 'k', kind: 'extrude', sketch: 'ks', height: 40 },
    { id: 'cut', kind: 'difference', target: 't', tool: 'k' }];
  refusedWrap(slant, 'cut', 't.side0#2', { u: [0.1, 0.4], v: [0.5, 0.95] }, 3, /outward-facing/);
  close(wrapDelta(slant, 'cut', 't.side0#2').dV, sectorVolume(10, 3, bounds, 30), 1e-6);
  // A plate floating 1 mm above the wall (joined by a web) collides with the raised pad: closed-form audit refuses.
  const X = AXES.x;
  const plate = [...tubeFeatures(X),
    { id: 'ws', kind: 'sketch', profile: 'rectangle', min: [-1, 9], max: [1, 12], plane: X }, { id: 'web', kind: 'extrude', sketch: 'ws', height: 30 },
    { id: 'u1', kind: 'union', target: 't', tool: 'web' },
    { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [-20, 11], max: [20, 13], plane: X }, { id: 'pl', kind: 'extrude', sketch: 'ps', height: 30 },
    { id: 'u2', kind: 'union', target: 'u1', tool: 'pl' }];
  refusedWrap(plate, 'u2', 't.side0', { u: [0.01, 0.1], v: [0.2, 0.7] }, 3, /exact pad sector/);
});

test('cylindrical wrap: upright Z cylinders with non-canonical half-turns (CW, shifted seam, Z-rotated) and side0#1 succeed with exact closed-form dV (#5467, #5336)', () => {
  const expected15 = sectorVolume(15, 15, bounds, 40);
  close(expected15, 6577.008344651946, 1e-6);
  const cases = [
    {
      label: 'origin R15x40 side0#1 (height === radius)',
      features: [
        { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
        { id: 'p', kind: 'extrude', sketch: 'c', height: 40 },
      ],
      target: 'p', face: 'p.side0#1',
    },
    {
      label: 'offset [0,16] R15x40 side0#1',
      features: [
        { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 16], radius: 15 },
        { id: 'p', kind: 'extrude', sketch: 'c', height: 40 },
      ],
      target: 'p', face: 'p.side0#1',
    },
    {
      label: 'CW circle R15x40 side0#2',
      features: [
        { id: 'c', kind: 'sketch', profile: 'loop', segments: [{ kind: 'arc', start: [15, 16], center: [0, 16], direction: 'cw' }] },
        { id: 'p', kind: 'extrude', sketch: 'c', height: 40 },
      ],
      target: 'p', face: 'p.side0#2',
    },
    {
      label: 'shifted seam start [10,31] R15x40 side0#2',
      features: [
        { id: 'c', kind: 'sketch', profile: 'loop', segments: [{ kind: 'arc', start: [10, 31], center: [10, 16], direction: 'ccw' }] },
        { id: 'p', kind: 'extrude', sketch: 'c', height: 40 },
      ],
      target: 'p', face: 'p.side0#2',
    },
    {
      label: 'Z-rotated 45deg R15x40 side0#2',
      features: [
        { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 16], radius: 15 },
        { id: 'p', kind: 'extrude', sketch: 'c', height: 40 },
        { id: 'rot', kind: 'rotate', target: 'p', axis: 'z', angle: 45 },
      ],
      target: 'rot', face: 'p.side0#2',
    },
  ];
  for (const tc of cases) {
    const { dV, wrapped } = wrapDelta(tc.features, tc.target, tc.face, bounds, 15);
    close(dV, expected15, 1e-6);
    assert.equal(checkOutput(wrapped).valid, true, tc.label);
  }
});

test('cylindrical wrap: thin-walled large-radius shells (R2000 wall 2 mm, R1000 wall 3 mm & 1 mm, R500 wall 3 mm, R10 wall 0.06 mm) succeed with exact closed-form dV and refuse inner bores (#5335)', () => {
  const thinTube = (plane, R, wall, L) => [
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R, ...(plane ? { plane } : {}) },
    { id: 't', kind: 'extrude', sketch: 'c', height: L },
    { id: 'b', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R - wall, ...(plane ? { plane } : {}) },
    { id: 'bc', kind: 'extrude', sketch: 'b', height: L },
    { id: 'tube', kind: 'difference', target: 't', tool: 'bc' },
  ];
  // R1000, wall 3 mm on both Z and X axes, both halves
  const expR1000 = sectorVolume(1000, 3, bounds, 30);
  for (const plane of [AXES.z, AXES.x]) {
    for (const face of ['t.side0#2', 't.side0#1']) {
      const { dV, wrapped } = wrapDelta(thinTube(plane, 1000, 3, 30), 'tube', face, bounds, 3);
      close(dV, expR1000, 1e-4);
      for (const f of wrapped.brep.faces) {
        if (f.analytic?.kind !== 'cylinder') continue;
        assert.ok([997, 1000, 1003].some(r => Math.abs(f.analytic.radius - r) < 1e-6), `unexpected cylinder radius ${f.analytic.radius}`);
      }
    }
  }
  // Sub-chord-sag walls: R2000 wall 2 mm (chordSag = 2.409 mm > 2 mm) on both halves, and R1000 wall 1.0 mm (chordSag = 1.205 mm > 1 mm)
  const expR2000 = sectorVolume(2000, 3, bounds, 30);
  for (const face of ['t.side0#2', 't.side0#1']) {
    const { dV, wrapped } = wrapDelta(thinTube(AXES.x, 2000, 2, 30), 'tube', face, bounds, 3);
    close(dV, expR2000, 1e-3);
    for (const f of wrapped.brep.faces) {
      if (f.analytic?.kind !== 'cylinder') continue;
      assert.ok([1998, 2000, 2003].some(r => Math.abs(f.analytic.radius - r) < 1e-6), `unexpected cylinder radius ${f.analytic.radius}`);
    }
  }
  close(wrapDelta(thinTube(AXES.z, 1000, 1, 30), 'tube', 't.side0#2', bounds, 3).dV, expR1000, 1e-4);
  // Inner bore wall of large thin shell must still be refused cleanly
  assert.throws(
    () => evaluateCadPart(wrapPartDoc(thinTube(AXES.x, 2000, 2, 30), 'tube', 'bc.side0#2', bounds, 3)),
    e => e instanceof CadPartError && e.feature === 'wrap' && e.code === 'CAPABILITY' && /outward-facing/.test(e.message),
  );
  // R500, wall 3 mm and R10, wall 0.06 mm
  close(wrapDelta(thinTube(AXES.x, 500, 3, 30), 'tube', 't.side0#2', bounds, 3).dV, sectorVolume(500, 3, bounds, 30), 1e-5);
  close(wrapDelta(thinTube(AXES.x, 10, 0.06, 30), 'tube', 't.side0#2', bounds, 3).dV, sectorVolume(10, 3, bounds, 30), 1e-6);
});

test('#6049: cylindrical wrap supports wide-angle native UV spans 0 < u0 < u1 < 1 crossing u=0.5 with exact closed-form volume and STEP roundtrip', () => {
  const halfAngle = u => u <= 0.5 ? angle(u) : Math.PI - angle(1 - u);
  const wideSectorVolume = (R, h, rect, L) => 0.5 * (halfAngle(rect.u[1]) - halfAngle(rect.u[0])) * h * (2 * R + h) * (rect.v[1] - rect.v[0]) * L;
  const cases = [
    { label: 'Z side0#2 u=[0.1,0.9]', plane: AXES.z, face: 'c_ex.side0#2', rect: { u: [0.1, 0.9], v: [0.2, 0.8] }, h: 0.8 },
    { label: 'Z side0#2 u=[0.05,0.95]', plane: AXES.z, face: 'c_ex.side0#2', rect: { u: [0.05, 0.95], v: [0.1, 0.9] }, h: 1.5 },
    { label: 'Z side0#2 u=[0.01,0.99]', plane: AXES.z, face: 'c_ex.side0#2', rect: { u: [0.01, 0.99], v: [0.15, 0.85] }, h: 1.0 },
    { label: 'Z side0#2 u=[0.4,0.6]', plane: AXES.z, face: 'c_ex.side0#2', rect: { u: [0.4, 0.6], v: [0.2, 0.8] }, h: 2.0 },
    { label: 'Z side0#2 u=[0.55,0.9]', plane: AXES.z, face: 'c_ex.side0#2', rect: { u: [0.55, 0.9], v: [0.2, 0.8] }, h: 1.2 },
    { label: 'Z side0#2 u=[0.1,0.5]', plane: AXES.z, face: 'c_ex.side0#2', rect: { u: [0.1, 0.5], v: [0.2, 0.8] }, h: 10.0 },
    { label: 'Z side0#1 u=[0.1,0.9]', plane: AXES.z, face: 'c_ex.side0#1', rect: { u: [0.1, 0.9], v: [0.2, 0.8] }, h: 0.8 },
    { label: 'X side0#2 u=[0.1,0.9]', plane: AXES.x, face: 'c_ex.side0#2', rect: { u: [0.1, 0.9], v: [0.2, 0.8] }, h: 0.8 },
    { label: 'SE3 tilted u=[0.1,0.9]', plane: { origin: [15, -20, 30], normal: [0.6, 0, 0.8], xAxis: [0.8, 0, -0.6] }, face: 'c_ex.side0#2', rect: { u: [0.1, 0.9], v: [0.2, 0.8] }, h: 0.8 },
  ];
  for (const tc of cases) {
    const baseFeatures = [
      { id: 'c_sk', kind: 'sketch', plane: tc.plane, profile: 'circle', center: [0, 0], radius: 25 },
      { id: 'c_ex', kind: 'extrude', sketch: 'c_sk', height: 20 },
    ];
    const baseOut = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: baseFeatures }).outputs[0];
    const wrapped = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [...baseFeatures, { id: 'wrap', kind: 'cylindrical-wrap', target: 'c_ex', faces: [tc.face], rectangle: tc.rect, height: tc.h }],
    }).outputs[0];
    const chk = checkBrep(wrapped.brep, { strict: true });
    assert.equal(chk.valid, true, `${tc.label}: ${chk.issues.join('; ')}`);
    assert.equal(wrapped.brep.bodies.length, 1);
    const dV = brepMassProperties(wrapped.brep, 1).volume - brepMassProperties(baseOut.brep, 1).volume;
    const expected = wideSectorVolume(25, tc.h, tc.rect, 20);
    close(dV, expected, 1e-6);
    const step = exportStep(wrapped.brep);
    assert.ok(step.includes('END-ISO-10303-21;'));
  }
  // Public facade part().cylindricalWrap() accepts u1 > 0.5 and refuses u1 >= 1 or non-finite values
  const wideFacade = part('wide').cylinder({ r: 25, h: 20 }).cylindricalWrap(b => b.faces().curved().first(), { u0: 0.1, u1: 0.9, v0: 0.2, v1: 0.8, height: 0.8 });
  close(wideFacade.mass({ density: 1 }).volume - Math.PI * 625 * 20, wideSectorVolume(25, 0.8, { u: [0.1, 0.9], v: [0.2, 0.8] }, 20), 1e-6);
  for (const bad of [{ u0: 0, u1: 0.9 }, { u0: 0.1, u1: 1 }, { u0: 0.1, u1: 1.2 }, { u0: 0.7, u1: 0.7 }, { u0: NaN, u1: 0.9 }, { u0: 0.1, u1: Infinity }]) {
    assert.throws(
      () => part('bad').cylinder({ r: 25, h: 20 }).cylindricalWrap(b => b.faces().curved().first(), { ...bad, v0: 0.2, v1: 0.8, height: 0.8 }),
      e => e instanceof BarocssError && e.code === 'VALUE',
    );
  }
});

test('cylindrical wrap: direct feature entry snapshots rectangle once and refuses non-finite u/v with INPUT', () => {
  const solid = prismaticFromProfile({ outer: [{ kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' }], height: 30, from: -7, tag: 'post' });
  const source = { solid: { kind: 'upright', solid }, brep: brepFromPrismatic(solid, { id: 'post' }) };
  const fail = (code, detail) => { throw new CadPartError(code, 'wrap', detail); };

  // Non-finite rectangle bounds must refuse with INPUT (never GEOMETRY) on both direct entrypoints
  for (const badRect of [
    { u: [NaN, 0.4], v: [0.2, 0.7] },
    { u: [0.1, Infinity], v: [0.2, 0.7] },
    { u: [0.1, 0.4], v: [-Infinity, 0.7] },
    { u: [0.1, 0.4], v: [0.2, NaN] },
  ]) {
    assert.throws(
      () => cylindricalWrapFeature(source, 'post.side0#2', badRect, 10, 'wrap', fail),
      e => e instanceof CadPartError && e.code === 'INPUT',
    );
    assert.throws(
      () => buildGeneralCylindricalWrap(source, 'post.side0#2', badRect, 10, 'wrap', fail),
      e => e instanceof CadPartError && e.code === 'INPUT',
    );
  }

  // Mutating getter on rectangle.u[1] (switching 0.4 -> 0.6 across reads) must be snapshotted once and never throw TypeError
  let reads = 0;
  const mutatingU = [0.1];
  Object.defineProperty(mutatingU, 1, {
    enumerable: true,
    get() { return ++reads === 1 ? 0.4 : 0.6; },
  });
  const out = cylindricalWrapFeature(source, 'post.side0#2', { u: mutatingU, v: [0.2, 0.7] }, 10, 'wrap', fail);
  assert.equal(reads, 1);
  assert.equal(out.brep.faces.length, 9);
  close(out.mass(1).volume, oracle(1).V);
});
