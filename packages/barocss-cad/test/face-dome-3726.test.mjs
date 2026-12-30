import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FaceDomeError,
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  buildDomeOnFace,
  buildFaceDomeSolid,
  checkBrep,
  curveDomain,
  evaluateCadPart,
  evaluateCurve,
  evaluateSurfaceD1,
  exportStep,
  extractPlanarFaceLoop2D,
  importStep,
  isFacetFace,
  prismaticFromProfile,
  revolveProfile,
  smoothOffsetBody,
  surfaceDomain,
} from '../dist/index.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';

function isInsideLShape2D(x, y, eps = 1e-4) {
  const inBottomLeg = x >= -eps && x <= 40 + eps && y >= -eps && y <= 10 + eps;
  const inLeftLeg = x >= -eps && x <= 10 + eps && y >= -eps && y <= 40 + eps;
  return inBottomLeg || inLeftLeg;
}

test('face-dome (#3726): non-convex L-shape places apex inside star-kernel with zero escaped vertices, and non-star U-shape refuses with GEOMETRY', () => {
  // L-shape whose area centroid (13.57, 13.57) lies OUTSIDE the polygon in empty space (x > 10, y > 10)
  const lBoundary = [
    [0, 0],
    [40, 0],
    [40, 10],
    [10, 10],
    [10, 40],
    [0, 40],
  ];

  const { brep, faceArea } = buildFaceDomeSolid({
    id: 'l_dome',
    boundary2D: lBoundary,
    height: 5,
    shape: 'elliptical',
    direction: 'convex',
    inset: 1,
  });

  assert.ok(Math.abs(faceArea - 700) < 1e-6, `expected L-shape area 700, got ${faceArea}`);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);

  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 0, `expected positive dome volume, got ${vol}`);

  // Apex must sit strictly inside the L-shape star-kernel (0, 10) x (0, 10), never at outside centroid (13.57, 13.57)
  const apex = brep.vertices.reduce((best, v) => (v.point[2] > best.point[2] ? v : best), brep.vertices[0]);
  assert.ok(Math.abs(apex.point[2] - 5) < 1e-4, `expected apex z=5, got ${apex.point[2]}`);
  assert.ok(
    apex.point[0] > 1 && apex.point[0] < 9 && apex.point[1] > 1 && apex.point[1] < 9,
    `expected apex strictly inside L-shape star-kernel (1..9, 1..9), got (${apex.point[0]}, ${apex.point[1]})`,
  );

  // Every single vertex of the dome must stay strictly inside the L-shape footprint (zero self-intersection escape)
  for (const v of brep.vertices) {
    assert.ok(
      isInsideLShape2D(v.point[0], v.point[1]),
      `vertex (${v.point[0].toFixed(3)}, ${v.point[1].toFixed(3)}, ${v.point[2].toFixed(3)}) escaped outside L-shape`,
    );
  }

  // End-to-end evaluateCadPart on an extruded L-prism top face must also succeed strict with interior apex
  const lPart = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'skL',
        kind: 'sketch',
        profile: 'loop',
        segments: lBoundary.map(p => ({ kind: 'line', start: p })),
      },
      { id: 'lprism', kind: 'extrude', sketch: 'skL', height: 20 },
      {
        id: 'dmL',
        kind: 'face-dome',
        target: 'lprism',
        face: 'lprism.top',
        height: 5,
        shape: 'elliptical',
        direction: 'convex',
        inset: 1,
      },
    ],
  });
  const lOut = lPart.outputs.find(o => o.id === 'dmL');
  assert.ok(lOut, 'expected dmL output');
  assert.equal(checkBrep(lOut.brep, { strict: true }).valid, true);
  const lApex = lOut.brep.vertices.reduce((best, v) => (v.point[2] > best.point[2] ? v : best), lOut.brep.vertices[0]);
  assert.ok(Math.abs(lApex.point[2] - 25) < 0.05, `expected L-prism dome apex at z=25, got ${lApex.point[2]}`);
  assert.ok(
    lApex.point[0] > 1 && lApex.point[0] < 9 && lApex.point[1] > 1 && lApex.point[1] < 9,
    `expected L-prism dome apex strictly inside star-kernel (1..9, 1..9), got (${lApex.point[0]}, ${lApex.point[1]})`,
  );

  // Non-star-shaped U-shape (empty star-kernel) must throw structured FaceDomeError('GEOMETRY')
  const uBoundary = [
    [0, 0],
    [40, 0],
    [40, 30],
    [30, 30],
    [30, 10],
    [10, 10],
    [10, 30],
    [0, 30],
  ];
  assert.throws(
    () => buildFaceDomeSolid({
      id: 'u_dome',
      boundary2D: uBoundary,
      height: 5,
      shape: 'elliptical',
      direction: 'convex',
    }),
    err => err instanceof FaceDomeError && err.refusal === 'GEOMETRY',
  );
});

test('face-dome (#3726): 100x10 rectangle uniform inward edge-offset produces 98x8 rim (inset=1), supports inset=3.5 via extractPlanarFaceLoop2D, and rejects inset=6', () => {
  const rect4 = [
    [-50, -5],
    [50, -5],
    [50, 5],
    [-50, 5],
  ];

  // Case A: direct 4-corner 100x10 with inset=1 -> exact 98x8 rim (x in [-49, 49], y in [-4, 4])
  const { brep } = buildFaceDomeSolid({
    id: 'rect_100x10',
    boundary2D: rect4,
    height: 4,
    shape: 'elliptical',
    direction: 'convex',
    inset: 1,
  });
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(brep, 1).volume > 0);

  const rimVerts = brep.vertices.filter(v => Math.abs(v.point[2]) < 1e-4);
  const minX = Math.min(...rimVerts.map(v => v.point[0]));
  const maxX = Math.max(...rimVerts.map(v => v.point[0]));
  const minY = Math.min(...rimVerts.map(v => v.point[1]));
  const maxY = Math.max(...rimVerts.map(v => v.point[1]));
  assert.ok(Math.abs(minX - -49) < 1e-4 && Math.abs(maxX - 49) < 1e-4, `expected X in [-49, 49] (98 mm), got [${minX}, ${maxX}]`);
  assert.ok(Math.abs(minY - -4) < 1e-4 && Math.abs(maxY - 4) < 1e-4, `expected Y in [-4, 4] (8 mm), got [${minY}, ${maxY}]`);

  // Case B: direct 4-corner 100x10 with inset=6 (> 5 mm half-width) must be rejected with PARAMETER
  assert.throws(
    () => buildFaceDomeSolid({
      id: 'rect_oversize_inset',
      boundary2D: rect4,
      height: 4,
      shape: 'elliptical',
      direction: 'convex',
      inset: 6,
    }),
    err => err instanceof FaceDomeError && err.refusal === 'PARAMETER',
  );

  // Case C: end-to-end via evaluateCadPart (subdivided 16-pt loop from extractPlanarFaceLoop2D) with inset=1 and inset=3.5
  for (const inset of [1, 3.5]) {
    const part = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-50, -5], max: [50, 5] },
        { id: 'bar', kind: 'extrude', sketch: 'sk', height: 20 },
        { id: 'dm', kind: 'face-dome', target: 'bar', face: 'bar.top', height: 4, shape: 'elliptical', direction: 'convex', inset },
      ],
    });
    const out = part.outputs.find(o => o.id === 'dm');
    assert.ok(out, `expected dm output for inset=${inset}`);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const domeVerts = out.brep.vertices.filter(v => v.point[2] > 20.01);
    assert.ok(domeVerts.length > 0, `expected raised dome vertices for inset=${inset}`);
    const maxDomeX = Math.max(...domeVerts.map(v => Math.abs(v.point[0])));
    assert.ok(
      maxDomeX <= 50 - inset + 1e-3 && maxDomeX > 50 - inset - 8,
      `expected uniform X inset ${inset} mm (near ${50 - inset}), got maxDomeX=${maxDomeX.toFixed(3)}`,
    );
  }
});

test('face-dome (#3726): CW boundary2D is normalized to CCW with positive volume and strict B-rep parity', () => {
  const ccw = [
    [-15, -10],
    [15, -10],
    [15, 10],
    [-15, 10],
  ];
  const cw = [...ccw].reverse();

  for (const direction of ['convex', 'concave']) {
    const resCcw = buildFaceDomeSolid({
      id: `ccw_${direction}`,
      boundary2D: ccw,
      height: 5,
      shape: 'elliptical',
      direction,
      inset: 1,
    });
    const resCw = buildFaceDomeSolid({
      id: `cw_${direction}`,
      boundary2D: cw,
      height: 5,
      shape: 'elliptical',
      direction,
      inset: 1,
    });
    assert.equal(checkBrep(resCw.brep, { strict: true }).valid, true);
    const volCcw = brepMassProperties(resCcw.brep, 1).volume;
    const volCw = brepMassProperties(resCw.brep, 1).volume;
    assert.ok(volCw > 0, `CW ${direction} dome must have positive volume, got ${volCw}`);
    assert.ok(Math.abs(volCw - volCcw) < 1e-4, `CW volume ${volCw} must match CCW volume ${volCcw}`);
  }
});

test('face-dome (#3726): embed <= 0 or non-finite throws FaceDomeError(PARAMETER)', () => {
  const rect = [
    [-15, -10],
    [15, -10],
    [15, 10],
    [-15, 10],
  ];

  for (const badEmbed of [0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => buildFaceDomeSolid({
        id: 'bad_embed',
        boundary2D: rect,
        height: 5,
        shape: 'elliptical',
        direction: 'convex',
        embed: badEmbed,
      }),
      err => err instanceof FaceDomeError && err.refusal === 'PARAMETER',
      `expected PARAMETER refusal for embed=${badEmbed}`,
    );
  }
});

test('face-dome (#3726): planar face with inner through-hole loop refuses with CAPABILITY instead of silently paving over hole', () => {
  // Build a 40x40x16 plate with a central R=6 through-hole
  const plate = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-20, -20] },
        { kind: 'line', start: [20, -20] },
        { kind: 'line', start: [20, 20] },
        { kind: 'line', start: [-20, 20] },
      ],
      from: 0,
      height: 16,
      tag: 'plate',
    }),
    { id: 'plate' },
  );
  const hole = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-6, 0], center: [0, 0], direction: 'ccw' },
      ],
      from: -2,
      height: 20,
      tag: 'hole',
    }),
    { id: 'hole' },
  );
  const holedPlate = booleanAnalytic(plate, hole, 'difference', { id: 'holed' });
  const topFace = holedPlate.faces.find(f => f.name === 'plate.top');
  assert.ok(topFace, 'expected plate.top face on holed plate');

  // Direct extractPlanarFaceLoop2D must refuse with CAPABILITY
  assert.throws(
    () => extractPlanarFaceLoop2D(holedPlate, topFace.id, [0, 0, 16], [1, 0, 0], [0, 1, 0]),
    err => err instanceof FaceDomeError && err.refusal === 'CAPABILITY',
  );

  // End-to-end evaluateCadPart face-dome on holed face must refuse with CAPABILITY (never silently cover the hole)
  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'skP', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
        { id: 'p', kind: 'extrude', sketch: 'skP', height: 16 },
        { id: 'skH', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 },
        { id: 'h', kind: 'extrude', sketch: 'skH', height: 20, from: -2 },
        { id: 'cut', kind: 'difference', target: 'p', tool: 'h' },
        { id: 'dm', kind: 'face-dome', target: 'cut', face: 'p.top', height: 5, shape: 'elliptical', direction: 'convex' },
      ],
    }),
    err => err?.code === 'CAPABILITY' && /inner hole loop/i.test(String(err)),
  );
});

test('face-dome (#5297): 360-deg Revolve cylinder circular cap merges coplanar seam/pole halves for convex & concave domes', () => {
  const sketch = {
    id: 'sk1',
    kind: 'sketch',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    profile: 'rectangle',
    min: [0, 0],
    max: [10, 25],
  };
  const rev = {
    id: 'rev1',
    kind: 'revolve',
    sketch: 'sk1',
    axis: { origin: [0, 0], direction: 'y' },
    angle: 360,
  };
  const cylVol = Math.PI * 10 * 10 * 25;
  const exactEllVol = (2 / 3) * Math.PI * 10 * 10 * 5;

  // Both stripped base name ('rev1.side2', emitted by Studio domeFaceOf) and explicit half ('rev1.side2#1')
  // must merge the coplanar semicircular seam halves and produce full-circle convex & concave domes.
  for (const faceName of ['rev1.side2', 'rev1.side2#1']) {
    const convexSnap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        sketch,
        rev,
        { id: 'd_cx', kind: 'face-dome', target: 'rev1', face: faceName, height: 5, shape: 'elliptical', direction: 'convex' },
      ],
    });
    const convexBrep = convexSnap.outputs.at(-1).brep;
    assert.equal(checkBrep(convexBrep, { strict: true }).valid, true);
    const convexVol = brepMassProperties(convexBrep, 1).volume;
    const convexDelta = convexVol - cylVol;
    assert.ok(convexDelta > 0.85 * exactEllVol && convexDelta <= 1.05 * exactEllVol,
      `expected full-circle convex dome delta near ${exactEllVol.toFixed(1)}, got ${convexDelta.toFixed(1)} for ${faceName}`);

    const concaveSnap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        sketch,
        rev,
        { id: 'd_cv', kind: 'face-dome', target: 'rev1', face: faceName, height: 5, shape: 'elliptical', direction: 'concave' },
      ],
    });
    const concaveBrep = concaveSnap.outputs.at(-1).brep;
    assert.equal(checkBrep(concaveBrep, { strict: true }).valid, true);
    const concaveVol = brepMassProperties(concaveBrep, 1).volume;
    const concaveDelta = cylVol - concaveVol;
    assert.ok(Math.abs(concaveDelta - convexDelta) < 1e-2,
      `convex (${convexDelta.toFixed(2)}) and concave (${concaveDelta.toFixed(2)}) dome volumes must match symmetrically`);
  }

  // Exact analytic buildDomeOnFace on 360-deg revolveProfile must match (2/3)*pi*R^2*h within 1e-3
  const revBrep = revolveProfile({
    id: 'rev2',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [10, 0] },
      { kind: 'line', start: [10, 25] },
      { kind: 'line', start: [0, 25] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const cxExact = buildDomeOnFace({ id: 'bd_cx', brep: revBrep, face: 'rev2.side2', height: 5, shape: 'elliptical', direction: 'convex' });
  assert.equal(cxExact.valid, true);
  assert.ok(Math.abs(cxExact.volumeDelta - exactEllVol) < 1e-2, `exact convex delta ${cxExact.volumeDelta} vs ${exactEllVol}`);
  const cvExact = buildDomeOnFace({ id: 'bd_cv', brep: revBrep, face: 'rev2.side2', height: 5, shape: 'elliptical', direction: 'concave' });
  assert.equal(cvExact.valid, true);
  assert.ok(Math.abs(cvExact.volumeDelta + exactEllVol) < 1e-2, `exact concave delta ${cvExact.volumeDelta} vs ${-exactEllVol}`);
});

test('face-dome (#5372): circular planar cap produces smooth rational NURBS / analytic sphere dome (zero faceted polygons) on frustum U torus', () => {
  // Exact #5372 repro: cone frustum (bottom R20, top R6, height 35) U torus (major R18, minor R6, Z=15) -> dome height 5 on top circular face
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'skFrustum',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [20, 0] },
          { kind: 'line', start: [6, 35] },
          { kind: 'line', start: [0, 35] },
        ],
      },
      { id: 'frustum', kind: 'revolve', sketch: 'skFrustum', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      { id: 'skTorus', kind: 'sketch', profile: 'circle', center: [18, 15], radius: 6 },
      { id: 'torus', kind: 'revolve', sketch: 'skTorus', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      { id: 'u1', kind: 'union', target: 'frustum', tool: 'torus' },
      { id: 'dEll', kind: 'face-dome', target: 'u1', face: 'frustum.side2', height: 5, shape: 'elliptical', direction: 'convex' },
    ],
  });
  const out = res.outputs.find(o => o.id === 'dEll');
  assert.ok(out, 'expected dEll output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  // Dome cap faces must be smooth degree-2 rational NURBS surfaces, NOT planar addPolyFace facets!
  const domeNurbsFaces = out.brep.faces.filter(
    f => f.surface.kind === 'surface' && f.surface.degreeU === 2 && f.surface.degreeV === 2 && f.name?.includes('dEll'),
  );
  assert.equal(domeNurbsFaces.length, 2, `expected 2 smooth NURBS ellipsoid dome halves, got ${domeNurbsFaces.length}`);
  const domeFlatFacets = out.brep.faces.filter(f => f.name?.includes('bandA_') || f.name?.includes('crown_'));
  assert.equal(domeFlatFacets.length, 0, 'circular continuous dome must emit 0 polyhedral facet faces');

  // Verify exact spherical circular dome emits analytic sphere descriptor & matches closed-form spherical cap volume
  const rRim = 10 - 0.25 / Math.cos(Math.PI / 24); // exact miter-offset vertex radius of 24-gon inscribed in R=10 with effInset=0.25
  const h = 4;
  const embed = 0.45;
  const Rs = (rRim * rRim + h * h) / (2 * h);
  const expectedSphericalVol = Math.PI * rRim * rRim * embed + (Math.PI * h * h * (3 * Rs - h)) / 3;
  const circle24 = Array.from({ length: 24 }, (_, i) => {
    const a = (2 * Math.PI * i) / 24;
    return [10 * Math.cos(a), 10 * Math.sin(a)];
  });
  const sph = buildFaceDomeSolid({
    id: 'sph_exact',
    boundary2D: circle24,
    height: h,
    shape: 'spherical',
    direction: 'convex',
    embed,
  });
  assert.equal(checkBrep(sph.brep, { strict: true }).valid, true);
  const sphereFaces = sph.brep.faces.filter(f => f.analytic?.kind === 'sphere');
  assert.equal(sphereFaces.length, 2, `expected 2 exact analyticSphere faces, got ${sphereFaces.length}`);
  const sphVol = brepMassProperties(sph.brep, 1).volume;
  assert.ok(
    Math.abs(sphVol - expectedSphericalVol) <= 1e-2,
    `spherical dome volume ${sphVol.toFixed(4)} must match exact closed-form ${expectedSphericalVol.toFixed(4)}`,
  );

  // Verify elliptical circular dome matches exact closed-form (2/3)*pi*R^2*h + pi*R^2*embed
  const expectedEllVol = Math.PI * rRim * rRim * embed + (2 / 3) * Math.PI * rRim * rRim * h;
  const ell = buildFaceDomeSolid({
    id: 'ell_exact',
    boundary2D: circle24,
    height: h,
    shape: 'elliptical',
    direction: 'convex',
    embed,
  });
  assert.equal(checkBrep(ell.brep, { strict: true }).valid, true);
  const ellVol = brepMassProperties(ell.brep, 1).volume;
  assert.ok(
    Math.abs(ellVol - expectedEllVol) <= 1e-2,
    `elliptical dome volume ${ellVol.toFixed(4)} must match exact closed-form ${expectedEllVol.toFixed(4)}`,
  );

  // Explicit continuous: false must still emit polyhedral architectural facets
  const faceted = buildFaceDomeSolid({
    id: 'faceted_arch',
    boundary2D: circle24,
    height: h,
    shape: 'spherical',
    direction: 'convex',
    continuous: false,
    embed,
  });
  assert.equal(checkBrep(faceted.brep, { strict: true }).valid, true);
  assert.ok(faceted.brep.faces.some(f => f.name?.includes('crown_')), 'continuous:false must keep polyhedral architectural dome');
});

test('face-dome (#6031): rounded-rect & stadium planar loops produce smooth G1 Class-A NURBS domes with exact volume, STEP RT, SE(3) invariance, and non-finite guards', () => {
  const roundedRectSegs = (w, hh, r) => {
    const hw = w / 2, h2 = hh / 2;
    if (Math.abs(hw - r) < 1e-6) {
      const cy = h2 - r;
      return [
        { kind: 'line', start: [hw, -cy] },
        { kind: 'arc', start: [hw, cy], center: [0, cy], direction: 'ccw' },
        { kind: 'line', start: [-hw, cy] },
        { kind: 'arc', start: [-hw, -cy], center: [0, -cy], direction: 'ccw' },
      ];
    }
    const cx = hw - r, cy = h2 - r;
    return [
      { kind: 'line', start: [-cx, -h2] },
      { kind: 'arc', start: [cx, -h2], center: [cx, -cy], direction: 'ccw' },
      { kind: 'line', start: [hw, -cy] },
      { kind: 'arc', start: [hw, cy], center: [cx, cy], direction: 'ccw' },
      { kind: 'line', start: [cx, h2] },
      { kind: 'arc', start: [-cx, h2], center: [-cx, cy], direction: 'ccw' },
      { kind: 'line', start: [-hw, cy] },
      { kind: 'arc', start: [-hw, -cy], center: [-cx, -cy], direction: 'ccw' },
    ];
  };

  const runDome = (segs, height, shape, direction, inset = 0, plane = undefined) => {
    const out = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'loop', segments: segs, ...(plane ? { plane } : {}) },
        { id: 'ext', kind: 'extrude', sketch: 'sk', height: 22 },
        { id: 'dm', kind: 'face-dome', target: 'ext', face: 'ext.top', height, shape, direction, inset },
      ],
    }).outputs.find(o => o.id === 'dm');
    assert.ok(out, 'expected dm output');
    return out.brep;
  };

  const evalSignedNormal = (f, u, v) => {
    const d = evaluateSurfaceD1(f.surface, u, v);
    const cx = d.du[1] * d.dv[2] - d.du[2] * d.dv[1];
    const cy = d.du[2] * d.dv[0] - d.du[0] * d.dv[2];
    const cz = d.du[0] * d.dv[1] - d.du[1] * d.dv[0];
    const l = Math.hypot(cx, cy, cz);
    const s = f.sense === 'reversed' ? -1 : 1;
    return [s * cx / l, s * cy / l, s * cz / l];
  };

  // 1. Exact #6031 Case 2 repro: rect w=66 h=116 r=28, extrude h=22, face_dome height=18 (zero minBezel for continuous=true, inset=0, #6177)
  const w = 66, hh = 116, r = 28, h = 18;
  const segs66 = roundedRectSegs(w, hh, r);
  const baseArea = w * hh - (4 - Math.PI) * r * r;
  const baseVol = baseArea * 22;
  const exactEllDelta = (2 / 3) * baseArea * h;

  const ellCx = runDome(segs66, h, 'elliptical', 'convex', 0);
  assert.equal(checkBrep(ellCx, { strict: true }).valid, true);
  assert.equal(ellCx.faces.length, 17, `expected 17 total faces (9 extrude + 8 zero-bezel smooth NURBS dome), got ${ellCx.faces.length}`);
  assert.equal(ellCx.faces.filter(f => f.name?.includes('bandA_') || f.name?.includes('crown_')).length, 0);
  const ellVol = brepMassProperties(ellCx, 1).volume;
  assert.ok(
    Math.abs((ellVol - baseVol) - exactEllDelta) / exactEllDelta < 1e-6,
    `elliptical dome delta ${(ellVol - baseVol).toFixed(4)} must match exact (2/3)*A_cap*h = ${exactEllDelta.toFixed(4)}`,
  );

  // Verify STEP roundtrip exactness (<= 1e-6)
  const rtEll = importStep(exportStep(ellCx, { name: 'dome_r28' }));
  assert.equal(checkBrep(rtEll, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(rtEll, 1).volume - ellVol) / ellVol <= 1e-6);

  // Verify signed G1 normal continuity across every shared dome-to-dome meridian seam & outward dome normals
  const loopFace = new Map(ellCx.loops.map(l => [l.id, l.face]));
  const faceById = new Map(ellCx.faces.map(f => [f.id, f]));
  const edgeFaces = new Map();
  for (const ce of ellCx.coedges) {
    const fid = loopFace.get(ce.loop);
    edgeFaces.set(ce.edge, [...(edgeFaces.get(ce.edge) ?? []), fid]);
  }
  let checkedSeams = 0;
  for (const e of ellCx.edges) {
    const fs = edgeFaces.get(e.id) ?? [];
    if (fs.length !== 2) continue;
    const f0 = faceById.get(fs[0]), f1 = faceById.get(fs[1]);
    if (!f0.name?.includes('dm.dome_') || !f1.name?.includes('dm.dome_')) continue;
    const dom0 = surfaceDomain(f0.surface), dom1 = surfaceDomain(f1.surface);
    const v0 = dom0.v[0] + 0.37 * (dom0.v[1] - dom0.v[0]);
    const v1 = dom1.v[0] + 0.37 * (dom1.v[1] - dom1.v[0]);
    let bestD = Infinity, bestSignedDot = -2;
    for (const u0 of [dom0.u[0] + 1e-4, dom0.u[1] - 1e-4]) {
      for (const u1 of [dom1.u[0] + 1e-4, dom1.u[1] - 1e-4]) {
        const p0 = evaluateSurfaceD1(f0.surface, u0, v0).point;
        const p1 = evaluateSurfaceD1(f1.surface, u1, v1).point;
        const d = Math.hypot(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]);
        if (d < bestD) {
          bestD = d;
          const n0 = evalSignedNormal(f0, u0, v0), n1 = evalSignedNormal(f1, u1, v1);
          bestSignedDot = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
        }
      }
    }
    assert.ok(bestSignedDot >= Math.cos((0.1 * Math.PI) / 180), `G1 seam crease too large: signed dot=${bestSignedDot}`);
    checkedSeams++;
  }
  assert.equal(checkedSeams, 8, 'expected 8 shared G1 meridian seams around the rounded-rect dome');
  for (const f of ellCx.faces.filter(fc => fc.name?.includes('dm.dome_'))) {
    const dom = surfaceDomain(f.surface);
    const n = evalSignedNormal(f, dom.u[0] + 0.41 * (dom.u[1] - dom.u[0]), dom.v[0] + 0.37 * (dom.v[1] - dom.v[0]));
    assert.ok(n[2] > 0, `convex dome outward normal must have positive +Z component, got ${n[2]}`);
  }

  // 2. Spherical convex (inset=0 -> zero bezel, 17 faces), elliptical/spherical concave with explicit inset (>0 -> retains rim, 18 faces)
  for (const [shape, dir, ht, ins, expFaces] of [
    ['spherical', 'convex', 18, 0, 17],
    ['elliptical', 'concave', 12, 2, 18],
    ['spherical', 'concave', 10, 3, 18],
  ]) {
    const b = runDome(segs66, ht, shape, dir, ins);
    assert.equal(checkBrep(b, { strict: true }).valid, true, `${shape} ${dir} must be strict valid`);
    assert.equal(b.faces.length, expFaces);
    const vol = brepMassProperties(b, 1).volume;
    assert.ok(dir === 'convex' ? vol > baseVol : vol < baseVol);
    const rt = importStep(exportStep(b, { name: `dome_${shape}_${dir}` }));
    assert.ok(Math.abs(brepMassProperties(rt, 1).volume - vol) / vol <= 1e-6);
  }

  // 3. Stadium / pill (zero bezel keeps native 2 lines + 2 semicircles -> 9 faces) & slender 100x12 r=4 (inset=0.5 -> 18 faces)
  const stadium = runDome(roundedRectSegs(66, 116, 33), 16, 'elliptical', 'convex', 0);
  assert.equal(checkBrep(stadium, { strict: true }).valid, true);
  assert.equal(stadium.faces.length, 9);
  const slender = runDome(roundedRectSegs(100, 12, 4), 5, 'elliptical', 'convex', 0.5);
  assert.equal(checkBrep(slender, { strict: true }).valid, true);
  assert.equal(slender.faces.length, 18);

  // 4. SE(3) translated + tilted plane invariance (convex & concave)
  const tilted = { origin: [25, -18, 12], normal: [-0.6, 0.48, 0.64], xAxis: [0.8, 0.36, 0.48] };
  const tiltedCx = runDome(segs66, h, 'elliptical', 'convex', 0, tilted);
  assert.equal(checkBrep(tiltedCx, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(tiltedCx, 1).volume - ellVol) / ellVol <= 1e-9);
  const tiltedCv = runDome(segs66, 12, 'elliptical', 'concave', 2, tilted);
  assert.equal(checkBrep(tiltedCv, { strict: true }).valid, true);
  const exactCvDelta = -(2 / 3) * ((w - 4) * (hh - 4) - (4 - Math.PI) * (r - 2) * (r - 2)) * 12;
  assert.ok(Math.abs((brepMassProperties(tiltedCv, 1).volume - baseVol) - exactCvDelta) / Math.abs(exactCvDelta) <= 1e-6);

  // 5. Non-finite height / inset admission guards
  const rect4 = [[-15, -10], [15, -10], [15, 10], [-15, 10]];
  for (const bad of [...makeNonFiniteValues(), 0, -5]) {
    assert.throws(
      () => buildFaceDomeSolid({ id: 'bad_h', boundary2D: rect4, height: bad, shape: 'elliptical', direction: 'convex' }),
      err => err instanceof FaceDomeError && err.refusal === 'PARAMETER',
    );
  }
  for (const bad of [...makeNonFiniteValues().filter(v => v !== 0), -1]) {
    assert.throws(
      () => buildFaceDomeSolid({ id: 'bad_i', boundary2D: rect4, height: 5, inset: bad, shape: 'elliptical', direction: 'convex' }),
      err => err instanceof FaceDomeError && err.refusal === 'PARAMETER',
    );
  }
});

test('face-dome (#6129): closed-spline loft & freeform NURBS caps build fast 2-patch Class-A domes with G1 seams, smooth pole, and SE(3) parity', () => {
  const mkBez = (p0, p1, p2, p3) => ({
    kind: 'nurbs', start: p0, degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [p0, p1, p2, p3],
  });
  const mkQuad = (p0, p1, p2, w1 = 1) => ({
    kind: 'nurbs', start: p0, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, p1, p2], weights: [1, w1, 1],
  });
  const ellCubic = (rx, ry, cw = false) => {
    const k = (4 * (Math.SQRT2 - 1)) / 3;
    const segs = [
      mkBez([rx, 0], [rx, ry * k], [rx * k, ry], [0, ry]),
      mkBez([0, ry], [-rx * k, ry], [-rx, ry * k], [-rx, 0]),
      mkBez([-rx, 0], [-rx, -ry * k], [-rx * k, -ry], [0, -ry]),
      mkBez([0, -ry], [rx * k, -ry], [rx, -ry * k], [rx, 0]),
    ];
    return cw ? segs.reverse().map(s => mkBez(s.controlPoints[3], s.controlPoints[2], s.controlPoints[1], s.controlPoints[0])) : segs;
  };
  const ellQuad8 = (rx, ry) => {
    const c = Math.SQRT1_2, t = Math.tan(Math.PI / 8), w1 = Math.cos(Math.PI / 8);
    const pts = Array.from({ length: 8 }, (_, i) => {
      const a = (i * Math.PI) / 4;
      return [rx * Math.cos(a), ry * Math.sin(a)];
    });
    return Array.from({ length: 8 }, (_, i) => {
      const a0 = (i * Math.PI) / 4, a1 = ((i + 1) * Math.PI) / 4;
      const p0 = pts[i], p2 = pts[(i + 1) % 8];
      const p1 = [p0[0] - rx * Math.sin(a0) * t, p0[1] + ry * Math.cos(a0) * t];
      void c; void a1;
      return mkQuad(p0, p1, p2, w1);
    });
  };
  const evalSignedNormal = (face, u, v) => {
    const { du, dv } = evaluateSurfaceD1(face.surface, u, v);
    const nx = du[1] * dv[2] - du[2] * dv[1], ny = du[2] * dv[0] - du[0] * dv[2], nz = du[0] * dv[1] - du[1] * dv[0];
    const l = Math.hypot(nx, ny, nz), s = face.sense === 'reversed' ? -1 : 1;
    return [s * nx / l, s * ny / l, s * nz / l];
  };

  // 1. 8-span rational quadratic spline loft (exact #6129 topology): merges into 2 Class-A dome faces, < 1s, G1 <= 0.05 deg, smooth pole
  const pl0 = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const loftBase = [
    { id: 's0', kind: 'sketch', plane: pl0, profile: 'loop', segments: ellQuad8(20, 14) },
    { id: 's1', kind: 'sketch', plane: pl0, profile: 'loop', segments: ellQuad8(16, 11) },
    { id: 'lf', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 30 }], smooth: true },
  ];
  const baseVol = brepMassProperties(
    evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: loftBase }).outputs.at(-1).brep,
    1,
  ).volume;
  const t0 = performance.now();
  const domeBrep = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...loftBase, { id: 'dm', kind: 'face-dome', target: 'lf', face: 'lf.top', height: 6, shape: 'elliptical', direction: 'convex', continuous: true }],
  }).outputs.at(-1).brep;
  const evalMs = performance.now() - t0;
  assert.ok(evalMs < 1500, `spline loft dome took ${evalMs.toFixed(1)} ms (expected < 1500 ms)`);
  assert.equal(checkBrep(domeBrep, { strict: true }).valid, true);
  const domeFaces = domeBrep.faces.filter(f => f.name?.includes('dm.dome_'));
  assert.equal(domeFaces.length, 2, `expected 2 merged Class-A dome patches, got ${domeFaces.length}`);
  assert.equal(domeBrep.faces.length, 11, `expected 11 total zero-bezel faces (not 394), got ${domeBrep.faces.length}`);
  assert.equal(domeBrep.faces.some(f => f.name === 'lf.top'), false, 'zero-bezel dome must replace planar lf.top');
  const domeVol = brepMassProperties(domeBrep, 1).volume;
  // Wall-tangent tapered elliptical dome on 16x11 cap (tapered from 20x14 over 30 mm) adds slightly less volume than a vertical-rim dome
  const verticalCapRef = (2 / 3) * Math.PI * 16 * 11 * 6;
  assert.ok(domeVol - baseVol > 0.75 * verticalCapRef && domeVol - baseVol < verticalCapRef, `tapered dome addedVol=${domeVol - baseVol} vs vertical ref ${verticalCapRef}`);
  const rtVol = brepMassProperties(importStep(exportStep(domeBrep)), 1).volume;
  assert.ok(Math.abs(rtVol - domeVol) / domeVol < 1e-6);
  // Signed G1 continuity across the 2 dome seams & smooth pole normal (+Z)
  for (let k = 0; k < 2; k++) {
    const fA = domeFaces[k], fB = domeFaces[(k + 1) % 2];
    for (const v of [0.2, 0.5, 0.8]) {
      const nA = evalSignedNormal(fA, 1, v), nB = evalSignedNormal(fB, 0, v);
      assert.ok(nA[0] * nB[0] + nA[1] * nB[1] + nA[2] * nB[2] >= Math.cos((0.05 * Math.PI) / 180));
    }
    for (const uk of [0.25, 0.5, 0.75]) {
      const nL = evalSignedNormal(fA, uk - 1e-4, 0.5), nR = evalSignedNormal(fA, uk + 1e-4, 0.5);
      assert.ok(nL[0] * nR[0] + nL[1] * nR[1] + nL[2] * nR[2] >= Math.cos((0.1 * Math.PI) / 180));
    }
    for (const uPole of [0.125, 0.375, 0.625, 0.875]) {
      const nPole = evalSignedNormal(fA, uPole, 0.9999);
      assert.ok(nPole[2] >= Math.cos((0.05 * Math.PI) / 180), `pole normal tilt too large at u=${uPole}: nz=${nPole[2]}`);
    }
  }

  // 2. Concave dish (zero bezel -> 11 faces), spherical + inset=2 (explicit rim -> 12 faces), and continuous=false on spline loft cap
  const dishBrep = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...loftBase, { id: 'dm', kind: 'face-dome', target: 'lf', face: 'lf.top', height: 5, shape: 'elliptical', direction: 'concave', continuous: true }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(dishBrep, { strict: true }).valid, true);
  assert.equal(dishBrep.faces.length, 11);
  assert.ok(brepMassProperties(dishBrep, 1).volume < baseVol - 1000);

  const sphIns = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...loftBase, { id: 'dm', kind: 'face-dome', target: 'lf', face: 'lf.top', height: 5, shape: 'spherical', direction: 'convex', inset: 2, continuous: true }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(sphIns, { strict: true }).valid, true);
  assert.equal(sphIns.faces.length, 12);

  const facBrep = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...loftBase, { id: 'dm', kind: 'face-dome', target: 'lf', face: 'lf.top', height: 6, shape: 'elliptical', direction: 'convex', continuous: false }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(facBrep, { strict: true }).valid, true);

  // 3. SE(3) tilted frame + CW-winding invariance on cubic-Bezier extrusion cap
  const tilted = { origin: [25, -18, 12], normal: [0.6, 0, 0.8], xAxis: [0.8, 0, -0.6] };
  const mkBezPart = (plane, cw) => ({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane, profile: 'loop', segments: ellCubic(16, 11, cw) },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 24 },
      { id: 'dm', kind: 'face-dome', target: 'ex', face: 'ex.top', height: 6, shape: 'elliptical', direction: 'convex', continuous: true },
    ],
  });
  const ccwOut = evaluateCadPart(mkBezPart(pl0, false)).outputs.at(-1).brep;
  const cwOut = evaluateCadPart(mkBezPart(pl0, true)).outputs.at(-1).brep;
  const tiltOut = evaluateCadPart(mkBezPart(tilted, false)).outputs.at(-1).brep;
  const vCcw = brepMassProperties(ccwOut, 1).volume;
  assert.equal(checkBrep(ccwOut, { strict: true }).valid, true);
  assert.equal(checkBrep(cwOut, { strict: true }).valid, true);
  assert.equal(checkBrep(tiltOut, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(cwOut, 1).volume - vCcw) / vCcw < 1e-6);
  assert.ok(Math.abs(brepMassProperties(tiltOut, 1).volume - vCcw) / vCcw < 1e-6);
  assert.ok(Math.abs(brepMassProperties(importStep(exportStep(tiltOut)), 1).volume - vCcw) / vCcw < 1e-6);

  // 4. Pillar 4: Mixed line+Bezier (non-allSmooth multi-run) & 1-cusp teardrop (single-run split guard)
  const mixedSegs = [
    { kind: 'line', start: [-15, -10] },
    mkBez([15, -10], [22, -4], [22, 4], [15, 10]),
    mkBez([15, 10], [5, 15], [-5, 15], [-15, 10]),
    { kind: 'line', start: [-15, 10] },
  ];
  const mixedOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: pl0, profile: 'loop', segments: mixedSegs },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'dm', kind: 'face-dome', target: 'ex', face: 'ex.top', height: 5, shape: 'elliptical', direction: 'convex', continuous: true },
    ],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(mixedOut, { strict: true }).valid, true);
  assert.equal(mixedOut.faces.length, 9);

  const teardropSegs = [
    mkBez([0, 18], [-14, 10], [-16, -6], [-8, -14]),
    mkBez([-8, -14], [-2, -18], [2, -18], [8, -14]),
    mkBez([8, -14], [16, -6], [14, 10], [0, 18]),
  ];
  const tearOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: pl0, profile: 'loop', segments: teardropSegs },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 15 },
      { id: 'dm', kind: 'face-dome', target: 'ex', face: 'ex.top', height: 4, shape: 'elliptical', direction: 'convex', continuous: true },
    ],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(tearOut, { strict: true }).valid, true);
  assert.equal(tearOut.faces.length, 7);

  // 5. Pillar 3: Invalid / non-finite boundaryCurves2D refused with FaceDomeError(PARAMETER)
  const rect4 = [[-15, -10], [15, -10], [15, 10], [-15, 10]];
  assert.throws(
    () => buildFaceDomeSolid({
      id: 'bad_curves',
      boundary2D: rect4,
      boundaryCurves2D: [
        { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 1, 1, 1], pts2: [[NaN, 0], [0, 10], [-15, 0]], weights: [1, 1, 1] },
        { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 1, 1, 1], pts2: [[-15, 0], [0, -10], [15, 0]], weights: [1, 1, 1] },
      ],
      height: 5,
      shape: 'elliptical',
      direction: 'convex',
    }),
    err => err instanceof FaceDomeError && err.refusal === 'PARAMETER',
  );
  assert.throws(
    () => buildFaceDomeSolid({
      id: 'bad_w',
      boundary2D: rect4,
      boundaryCurves2D: [
        { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 1, 1, 1], pts2: [[15, 0], [0, 10], [-15, 0]], weights: [1, 0, 1] },
        { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 1, 1, 1], pts2: [[-15, 0], [0, -10], [15, 0]], weights: [1, 1, 1] },
      ],
      height: 5,
      shape: 'elliptical',
      direction: 'convex',
    }),
    err => err instanceof FaceDomeError && err.refusal === 'PARAMETER',
  );
});

test('face-dome (#6177): zero-bezel G1 wall-tangent domes on tapered frustums/cones, h_eff auto-clamp, sharp-corner ridges, SE(3), overhang fallback & multi-shell preservation', () => {
  const evalSignedNormal = (face, u, v) => {
    const dom = surfaceDomain(face.surface);
    let d;
    try { d = evaluateSurfaceD1(face.surface, u, v); } catch {
      const epsU = 1.3e-5 * (dom.u[1] - dom.u[0]), epsV = 1.3e-5 * (dom.v[1] - dom.v[0]);
      d = evaluateSurfaceD1(face.surface, Math.min(dom.u[1] - epsU, u + epsU), Math.min(dom.v[1] - epsV, v + epsV));
    }
    const { du, dv } = d;
    const nx = du[1] * dv[2] - du[2] * dv[1], ny = du[2] * dv[0] - du[0] * dv[2], nz = du[0] * dv[1] - du[1] * dv[0];
    const l = Math.hypot(nx, ny, nz), s = face.sense === 'reversed' ? -1 : 1;
    return [s * nx / l, s * ny / l, s * nz / l];
  };
  const closestBoundaryNormal = (face, targetPt) => {
    const dom = surfaceDomain(face.surface);
    let bestD = Infinity, bestUV = [dom.u[0], dom.v[0]];
    const check = (u, v) => {
      let p;
      try { p = evaluateSurfaceD1(face.surface, u, v).point; } catch { return; }
      const d = Math.hypot(p[0] - targetPt[0], p[1] - targetPt[1], p[2] - targetPt[2]);
      if (d < bestD) { bestD = d; bestUV = [u, v]; }
    };
    const N = 47;
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const u = dom.u[0] + f * (dom.u[1] - dom.u[0]);
      const v = dom.v[0] + f * (dom.v[1] - dom.v[0]);
      check(u, dom.v[0] + 1e-4 * (dom.v[1] - dom.v[0]));
      check(u, dom.v[1] - 1e-4 * (dom.v[1] - dom.v[0]));
      check(dom.u[0] + 1e-4 * (dom.u[1] - dom.u[0]), v);
      check(dom.u[1] - 1e-4 * (dom.u[1] - dom.u[0]), v);
    }
    let stepU = (dom.u[1] - dom.u[0]) / N, stepV = (dom.v[1] - dom.v[0]) / N;
    for (let it = 0; it < 12; it++) {
      const [bu, bv] = bestUV;
      for (const du of [-stepU, 0, stepU]) {
        for (const dv of [-stepV, 0, stepV]) {
          const nu = Math.min(dom.u[1] - 1e-5 * (dom.u[1] - dom.u[0]), Math.max(dom.u[0] + 1e-5 * (dom.u[1] - dom.u[0]), bu + du));
          const nv = Math.min(dom.v[1] - 1e-5 * (dom.v[1] - dom.v[0]), Math.max(dom.v[0] + 1e-5 * (dom.v[1] - dom.v[0]), bv + dv));
          check(nu, nv);
        }
      }
      stepU *= 0.5; stepV *= 0.5;
    }
    assert.ok(bestD <= 1e-2, `closest boundary point distance too large on ${face.name}: ${bestD}`);
    return evalSignedNormal(face, bestUV[0], bestUV[1]);
  };
  const maxWallDomeJumpDeg = (brep, domePrefix) => {
    const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
    const faceById = new Map(brep.faces.map(f => [f.id, f]));
    const edgeFaces = new Map();
    for (const ce of brep.coedges) {
      const fid = loopFace.get(ce.loop);
      edgeFaces.set(ce.edge, [...(edgeFaces.get(ce.edge) ?? []), fid]);
    }
    let maxDeg = 0, checked = 0;
    for (const e of brep.edges) {
      const fs = edgeFaces.get(e.id) ?? [];
      if (fs.length !== 2) continue;
      const f0 = faceById.get(fs[0]), f1 = faceById.get(fs[1]);
      const isD0 = f0.name?.startsWith(domePrefix), isD1 = f1.name?.startsWith(domePrefix);
      if (isD0 === isD1) continue;
      const [t0, t1] = curveDomain(e.curve);
      for (const f of [0.25, 0.5, 0.75]) {
        const pt = evaluateCurve(e.curve, t0 + f * (t1 - t0));
        const n0 = closestBoundaryNormal(f0, pt), n1 = closestBoundaryNormal(f1, pt);
        const dotVal = Math.max(-1, Math.min(1, n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]));
        const deg = (Math.acos(dotVal) * 180) / Math.PI;
        if (deg > maxDeg) maxDeg = deg;
        checked++;
      }
    }
    assert.ok(checked > 0, `expected wall-dome shared edges for ${domePrefix}`);
    return maxDeg;
  };

  // 1. 2-arc tapered circular cone frustum (r=20 -> r=10 over h=15, wall taper 33.7°, apex at h_cone=15 mm)
  const mkCircle = r => [
    { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
  ];
  const coneBase = [
    { id: 'c0', kind: 'sketch', profile: 'loop', segments: mkCircle(20) },
    { id: 'c1', kind: 'sketch', profile: 'loop', segments: mkCircle(10) },
    { id: 'fr', kind: 'loft', sections: [{ sketch: 'c0', z: 0 }, { sketch: 'c1', z: 15 }] },
  ];
  // 1a. Normal height (5 < h_cone=15): zero planar bezel, exact G1 wall-tangent continuation
  const coneDome = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...coneBase, { id: 'dm', kind: 'face-dome', target: 'fr', face: 'fr.top', height: 5, shape: 'elliptical', direction: 'convex', continuous: true }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(coneDome, { strict: true }).valid, true);
  assert.equal(coneDome.faces.some(f => f.name === 'fr.top'), false, 'cone frustum top must be replaced with zero bezel');
  assert.ok(maxWallDomeJumpDeg(coneDome, 'dm.dome_') <= 0.1, `cone frustum G1 jump > 0.1 deg`);
  const coneRt = importStep(exportStep(coneDome, { name: 'cone_dome' }));
  assert.ok(Math.abs(brepMassProperties(coneRt, 1).volume - brepMassProperties(coneDome, 1).volume) / brepMassProperties(coneDome, 1).volume <= 1e-6);

  // 1b. Steep height > h_cone (height=30 > 15): Pillar 4 automatic h_eff binary-search clamping preserves G1 & strict B-Rep
  const steepRes = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...coneBase, { id: 'dm', kind: 'face-dome', target: 'fr', face: 'fr.top', height: 30, shape: 'elliptical', direction: 'convex', continuous: true }],
  }).outputs.at(-1);
  assert.equal(checkBrep(steepRes.brep, { strict: true }).valid, true);
  assert.ok(steepRes.dome.height < 15 && steepRes.dome.height > 8, `expected clamped effH in (8, 15), got ${steepRes.dome.height}`);
  assert.ok(maxWallDomeJumpDeg(steepRes.brep, 'dm.dome_') <= 0.1, `clamped cone frustum G1 jump > 0.1 deg`);

  // 2. Tapered square prism frustum (sharp-corner N_prev x N_next ridge tangent) + SE(3) tilted frame + explicit inset=1.5 rim retention
  const sq = s => [{ kind: 'line', start: [-s, -s] }, { kind: 'line', start: [s, -s] }, { kind: 'line', start: [s, s] }, { kind: 'line', start: [-s, s] }];
  const sqBase = plane => [
    { id: 'q0', kind: 'sketch', ...(plane ? { plane } : {}), profile: 'loop', segments: sq(20) },
    { id: 'q1', kind: 'sketch', ...(plane ? { plane } : {}), profile: 'loop', segments: sq(12) },
    { id: 'fr', kind: 'loft', sections: [{ sketch: 'q0', z: 0 }, { sketch: 'q1', z: 20 }] },
  ];
  const sqDome = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...sqBase(null), { id: 'dm', kind: 'face-dome', target: 'fr', face: 'fr.top', height: 6, shape: 'elliptical', direction: 'convex', continuous: true }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(sqDome, { strict: true }).valid, true);
  assert.equal(sqDome.faces.length, 9, `tapered square frustum zero-bezel dome must have 9 faces (1 bottom + 4 sides + 4 dome), got ${sqDome.faces.length}`);
  assert.ok(maxWallDomeJumpDeg(sqDome, 'dm.dome_') <= 0.1, `square frustum G1 jump > 0.1 deg`);

  const tiltedPlane = { origin: [30, -25, 18], normal: [-0.6, 0.48, 0.64], xAxis: [0.8, 0.36, 0.48] };
  const sqTilt = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...sqBase(tiltedPlane), { id: 'dm', kind: 'face-dome', target: 'fr', face: 'fr.top', height: 6, shape: 'elliptical', direction: 'convex', continuous: true }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(sqTilt, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(sqTilt, 1).volume - brepMassProperties(sqDome, 1).volume) / brepMassProperties(sqDome, 1).volume <= 1e-6);

  const sqInset = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...sqBase(null), { id: 'dm', kind: 'face-dome', target: 'fr', face: 'fr.top', height: 6, inset: 1.5, shape: 'elliptical', direction: 'convex', continuous: true }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(sqInset, { strict: true }).valid, true);
  assert.equal(sqInset.faces.some(f => f.name === 'fr.top'), true, 'explicit inset > 0 must retain planar seating rim');

  // 3. Pillar 4 overhang fallback: dome on stepped L-bracket lower shelf must fall back cleanly to Boolean without crashing
  const stepped = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
      { id: 'b0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [12, 20] },
      { id: 'b1', kind: 'extrude', sketch: 's1', from: 10, height: 15 },
      { id: 'u', kind: 'union', target: 'b0', tool: 'b1' },
      { id: 'dm', kind: 'face-dome', target: 'u', face: 'b0.top', height: 4, shape: 'elliptical', direction: 'convex', continuous: true },
    ],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(stepped, { strict: true }).valid, true);

  // 4. Pillar 1 multi-shell preservation: convex zero-bezel dome on a closed hollow box preserves both outer & cavity shells
  const hollowDome = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
      { id: 'b0', kind: 'extrude', sketch: 's0', height: 20 },
      { id: 'sh', kind: 'shell', target: 'b0', thickness: 2, open: [] },
      { id: 'dm', kind: 'face-dome', target: 'sh', face: 'b0.top', height: 6, shape: 'elliptical', direction: 'convex', continuous: true },
    ],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(hollowDome, { strict: true }).valid, true);
  assert.equal(hollowDome.shells.length, 2, 'multi-shell cavity must be preserved by zero-bezel dome replacement');
  assert.equal(hollowDome.faces.some(f => f.name === 'b0.top'), false);

  // 5. Pillar 4 R2 counterexample: overhanging bridge beam with ZERO vertices inside pedestal [0..20]^2 must fall back
  //    to Boolean union (never pierce unsplit through beam.bottom!), and spanning concave tunnel must fall back to Boolean difference.
  const bridgeBase = [
    { id: 's_floor', kind: 'sketch', profile: 'rectangle', min: [-40, 0], max: [60, 20] },
    { id: 'floor', kind: 'extrude', sketch: 's_floor', from: -5, height: 5 },
    { id: 's_ped', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'ped', kind: 'extrude', sketch: 's_ped', from: 0, height: 10 },
    { id: 's_pL', kind: 'sketch', profile: 'rectangle', min: [-40, 2], max: [-30, 18] },
    { id: 'pL', kind: 'extrude', sketch: 's_pL', from: 0, height: 13 },
    { id: 's_pR', kind: 'sketch', profile: 'rectangle', min: [50, 2], max: [60, 18] },
    { id: 'pR', kind: 'extrude', sketch: 's_pR', from: 0, height: 13 },
    { id: 's_beam', kind: 'sketch', profile: 'rectangle', min: [-40, 2], max: [60, 18] },
    { id: 'beam', kind: 'extrude', sketch: 's_beam', from: 13, height: 5 },
    { id: 'u1', kind: 'union', target: 'floor', tool: 'ped' },
    { id: 'u2', kind: 'union', target: 'u1', tool: 'pL' },
    { id: 'u3', kind: 'union', target: 'u2', tool: 'pR' },
    { id: 'u4', kind: 'union', target: 'u3', tool: 'beam' },
  ];
  const bridgeVolBefore = brepMassProperties(
    evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: bridgeBase }).outputs.at(-1).brep,
    1,
  ).volume;
  const bridgeDome = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...bridgeBase, { id: 'dm', kind: 'face-dome', target: 'u4', face: 'ped.top', height: 8, shape: 'elliptical', direction: 'convex', continuous: true }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(bridgeDome, { strict: true }).valid, true);
  const bridgeVolAfter = brepMassProperties(bridgeDome, 1).volume;
  // Unclipped dome volume would add (2/3)*400*8 = 2133.33 mm³ (26,293.33 total), over-counting the overlap inside the beam;
  // Boolean union cleanly trims the upper dome intersecting beam [z=13..18], adding ~1118.3 mm³ (<< 1800 mm³).
  const bridgeDelta = bridgeVolAfter - bridgeVolBefore;
  assert.ok(bridgeDelta > 900 && bridgeDelta < 1400, `bridge dome must clip against overhead beam via Boolean fallback (got delta=${bridgeDelta.toFixed(2)} mm³)`);
  const bridgeRt = importStep(exportStep(bridgeDome, { name: 'bridge_dome' }));
  assert.ok(Math.abs(brepMassProperties(bridgeRt, 1).volume - bridgeVolAfter) / bridgeVolAfter <= 1e-6);

  // Spanning undercut tunnel below top face (vertices at x=-40,+60, outside cap [0..20]): concave dome h=8 must fall back to Boolean
  const tunnelBase = [
    { id: 's_blk', kind: 'sketch', profile: 'rectangle', min: [-40, 0], max: [60, 20] },
    { id: 'blk', kind: 'extrude', sketch: 's_blk', from: 0, height: 15 },
    { id: 's_cap', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'cap', kind: 'extrude', sketch: 's_cap', from: 15, height: 3 },
    { id: 'u', kind: 'union', target: 'blk', tool: 'cap' },
    { id: 's_tun', kind: 'sketch', profile: 'rectangle', min: [-42, 4], max: [62, 16] },
    { id: 'tun', kind: 'extrude', sketch: 's_tun', from: 8, height: 5 },
    { id: 'd_tun', kind: 'difference', target: 'u', tool: 'tun' },
  ];
  const tunVolBefore = brepMassProperties(
    evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: tunnelBase }).outputs.at(-1).brep,
    1,
  ).volume;
  const tunDome = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...tunnelBase, { id: 'dm', kind: 'face-dome', target: 'd_tun', face: 'cap.top', height: 8, shape: 'elliptical', direction: 'concave', continuous: true }],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(tunDome, { strict: true }).valid, true);
  const tunDelta = tunVolBefore - brepMassProperties(tunDome, 1).volume;
  // Unclipped concave dome would subtract ~2133 mm³; intersecting the hollow tunnel [z=8..13] subtracts strictly less!
  assert.ok(tunDelta > 1100 && tunDelta < 1950, `concave tunnel dome must fall back to Boolean difference (got removed=${tunDelta.toFixed(2)} mm³)`);
});

test('#6210: face-dome continuous=true on tapered closed-spline loft shells cleanly as smooth NURBS (no faceted mesh fallback)', () => {
  const closedSplineLoop = (pts) => {
    const n = pts.length, segs = [];
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n], cur = pts[i], next = pts[(i + 1) % n];
      const p0 = [(prev[0] + cur[0]) / 2, (prev[1] + cur[1]) / 2];
      const p2 = [(cur[0] + next[0]) / 2, (cur[1] + next[1]) / 2];
      segs.push({ kind: 'nurbs', start: p0, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, cur, p2], weights: [1, 1, 1] });
    }
    return segs;
  };
  const s0 = [[25, 0], [18, 18], [0, 25], [-18, 18], [-25, 0], [-18, -18], [0, -25], [18, -18]];
  const s1 = [[28, 0], [20, 20], [0, 28], [-20, 20], [-28, 0], [-20, -20], [0, -28], [20, -20]];
  const s2 = [[20, 0], [14, 14], [0, 20], [-14, 14], [-20, 0], [-14, -14], [0, -20], [14, -14]];
  const p6 = [[20, 0], [10, 17], [-10, 17], [-20, 0], [-10, -17], [10, -17]];
  const p12 = [[28, 0], [24, 14], [14, 24], [0, 28], [-14, 24], [-24, 14], [-28, 0], [-24, -14], [-14, -24], [0, -28], [14, -24], [24, -14]];
  const doc = (features) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

  // 1. 3-section tapered 8->8->8 spline loft + elliptical dome h=14: smoothOffsetBody === true, open & closed shells stay smooth NURBS
  const base3 = [
    { id: 's0', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(s0) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(s1) },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(s2) },
    { id: 'l', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 35 }, { sketch: 's2', z: 65 }] },
    { id: 'dm', kind: 'face-dome', target: 'l', face: 'l.top', height: 14, shape: 'elliptical', direction: 'convex', continuous: true },
  ];
  const domed = evaluateCadPart(doc(base3)).outputs.at(-1).brep;
  assert.equal(smoothOffsetBody(domed, new Set(['l.bottom'])), true, 'G1 continuous dome must satisfy smoothOffsetBody');
  const domedVol = brepMassProperties(domed, 1).volume;

  for (const [label, open, expShells] of [['open-bottom', ['l.bottom'], 1], ['closed', [], 2]]) {
    const sh = evaluateCadPart(doc([...base3, { id: 'sh', kind: 'shell', target: 'dm', thickness: 3, open }])).outputs.at(-1).brep;
    assert.equal(sh.source.family, 'shell', `${label}: expected smooth NURBS shell, got ${sh.source.family}`);
    assert.equal(sh.faces.filter(isFacetFace).length, 0);
    assert.ok(sh.faces.length <= 400, `${label}: expected <= 400 NURBS faces, got ${sh.faces.length}`);
    assert.equal(sh.shells.length, expShells);
    assert.equal(checkBrep(sh, { strict: true }).valid, true);
    const vol = brepMassProperties(sh, 1).volume;
    assert.ok(vol > 0.15 * domedVol && vol < 0.75 * domedVol, `${label}: vol=${vol} vs domed=${domedVol}`);
    const rtVol = brepMassProperties(importStep(exportStep(sh, { name: `dome_sh_${label}` })), 1).volume;
    assert.ok(Math.abs(rtVol - vol) / vol <= 1e-6);
  }

  // 2. Spherical convex dome (h=5, t=2.5) and tight elliptical dome (h=5: t=1.0 succeeds, t=2.5 refuses OFFSET_FOLDS)
  const base2 = (shape) => [
    { id: 's0', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(s0) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(s2) },
    { id: 'l', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 40 }] },
    { id: 'dm', kind: 'face-dome', target: 'l', face: 'l.top', height: 5, shape, direction: 'convex', continuous: true },
  ];
  const sphShell = evaluateCadPart(doc([...base2('spherical'), { id: 'sh', kind: 'shell', target: 'dm', thickness: 2.5, open: ['l.bottom'] }])).outputs.at(-1).brep;
  assert.equal(sphShell.source.family, 'shell');
  assert.ok(sphShell.faces.length <= 200);
  assert.equal(checkBrep(sphShell, { strict: true }).valid, true);

  const ellThin = evaluateCadPart(doc([...base2('elliptical'), { id: 'sh', kind: 'shell', target: 'dm', thickness: 1.0, open: ['l.bottom'] }])).outputs.at(-1).brep;
  assert.equal(ellThin.source.family, 'shell');
  assert.ok(ellThin.faces.length <= 200);
  assert.equal(checkBrep(ellThin, { strict: true }).valid, true);

  assert.throws(
    () => evaluateCadPart(doc([...base2('elliptical'), { id: 'sh', kind: 'shell', target: 'dm', thickness: 2.5, open: ['l.bottom'] }])),
    err => /OFFSET_FOLDS/i.test(String(err?.code) + ' ' + String(err?.message)),
  );

  // 3. Mixed-count closed-spline loft (6->12->8) + continuous face-dome + shell
  const mixedDomeShell = evaluateCadPart(doc([
    { id: 's0', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(p6) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(p12) },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(s2) },
    { id: 'l', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 35 }, { sketch: 's2', z: 65 }] },
    { id: 'dm', kind: 'face-dome', target: 'l', face: 'l.top', height: 14, shape: 'elliptical', direction: 'convex', continuous: true },
    { id: 'sh', kind: 'shell', target: 'dm', thickness: 2.5, open: ['l.bottom'] },
  ])).outputs.at(-1).brep;
  assert.equal(mixedDomeShell.source.family, 'shell');
  assert.ok(mixedDomeShell.faces.length <= 400);
  assert.equal(checkBrep(mixedDomeShell, { strict: true }).valid, true);
});
