import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, massPropertiesOf, brepMassProperties, checkBrep, checkOutput, saveCadPart, loadCadPart, reevaluate, tessellateBrep, exportStep, exportStl, CadPartError, prismaticFromProfile, brepFromPrismatic, readNativeSIInertia } from '../dist/index.js';
import { part, BarocssError } from '../dist/api/index.js';
import { buildCylindricalWrapClosedReference } from '../dist/features/cylindrical-wrap-closed-reference.js';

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
  refused({ faces: ['post.side0#1'] }, 'CAPABILITY'); refused({ faces: ['post.top'] }, 'CAPABILITY'); refused({ faces: ['absent'] }, 'REFERENCE');
  for (const faces of [[], ['post.side0#2', 'post.side0#1'], ['post.side0+post.side1']]) refused({ faces }, 'INPUT');
  for (const rectangle of [{ u: [0, 0.4], v: [0.2, 0.7] }, { u: [0.1, 0.5], v: [0.2, 0.7] }, { u: [0.4, 0.1], v: [0.2, 0.7] }, { u: [0.1, 0.4], v: [0, 0.7] }]) refused({ rectangle }, 'PARAMETER');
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
  assert.throws(() => original.cylindricalWrap(b => b.faces().curved(), { u0: 0.1, u1: 0.4, v0: 0.2, v1: 0.7, height: 10 }), e => e instanceof BarocssError && e.code === 'SELECTION_ONE');
  assert.throws(() => original.cylindricalWrap(b => b.faces().curved().where(f => f.centroid[1] < 0), { u0: 0.1, u1: 0.4, v0: 0.2, v1: 0.7, height: 10 }), e => e instanceof BarocssError && e.code === 'CAPABILITY');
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

test('cylindrical wrap: supports arbitrary cylinder axes (+X, +Y, tilted) and mounting boss on shelled housing (#5291)', () => {
  // 1. +X axis cylinder (circle extruded on YZ plane along +X)
  const xDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
      { id: 'cyl', kind: 'extrude', sketch: 'c', height: 30 },
    ],
  };
  const [xCyl] = evaluateCadPart(xDoc).outputs;
  const xWall = xCyl.brep.faces.find(f => f.analytic?.kind === 'cylinder')?.name;
  assert.ok(xWall, 'X-axis cylinder wall must exist');
  const [xWrapped] = evaluateCadPart({
    ...xDoc,
    features: [...xDoc.features, { id: 'wrap', kind: 'cylindrical-wrap', target: 'cyl', faces: [xWall], rectangle: { u: [0.1, 0.4], v: [0.2, 0.7] }, height: 3 }],
  }).outputs;
  assert.equal(checkBrep(xWrapped.brep, { strict: true }).valid, true);
  const baseVol = Math.PI * 100 * 30;
  const xVol = massPropertiesOf(xWrapped, 1).volume;
  assert.ok(xVol > baseVol + 100, `X-axis wrap volume ${xVol} must exceed base ${baseVol}`);

  // 2. Arbitrary tilted cylinder (axis = [-0.8, 0, 0.6], off-origin)
  const tiltDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8, plane: { origin: [15, -10, 5], normal: [-0.8, 0, 0.6], xAxis: [0.6, 0, 0.8] } },
      { id: 'cyl', kind: 'extrude', sketch: 'c', height: 24 },
    ],
  };
  const [tiltCyl] = evaluateCadPart(tiltDoc).outputs;
  const tiltWall = tiltCyl.brep.faces.find(f => f.analytic?.kind === 'cylinder')?.name;
  assert.ok(tiltWall, 'tilted cylinder wall must exist');
  const [tiltWrapped] = evaluateCadPart({
    ...tiltDoc,
    features: [...tiltDoc.features, { id: 'wrap', kind: 'cylindrical-wrap', target: 'cyl', faces: [tiltWall], rectangle: { u: [0.1, 0.4], v: [0.2, 0.7] }, height: 2.5 }],
  }).outputs;
  assert.equal(checkBrep(tiltWrapped.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(tiltWrapped, 1).volume > Math.PI * 64 * 24 + 50);

  // 3. +Z mounting boss on shelled 80x60x24 mm housing (#5291 exact repro)
  const housingDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 24 },
      { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 2 },
      { id: 'bossSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: { origin: [0, 0, 2], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'bossCyl', kind: 'extrude', sketch: 'bossSk', height: 14 },
      { id: 'housing', kind: 'union', target: 'sh', tool: 'bossCyl' },
    ],
  };
  const [housing] = evaluateCadPart(housingDoc).outputs;
  const housingBaseVol = massPropertiesOf(housing, 1).volume;
  const bossWall = housing.brep.faces.find(f => f.analytic?.kind === 'cylinder' && Math.abs(f.analytic.radius - 5) < 0.01)?.name;
  assert.ok(bossWall, 'mounting boss outer cylindrical wall must exist on shelled housing');
  const [bossWrapped] = evaluateCadPart({
    ...housingDoc,
    features: [...housingDoc.features, { id: 'wrap', kind: 'cylindrical-wrap', target: 'housing', faces: [bossWall], rectangle: { u: [0.1, 0.4], v: [0.2, 0.7] }, height: 2 }],
  }).outputs;
  assert.equal(checkBrep(bossWrapped.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(bossWrapped, 1).volume > housingBaseVol + 10);
});
