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
  evaluateCadPart,
  extractPlanarFaceLoop2D,
  prismaticFromProfile,
  revolveProfile,
} from '../dist/index.js';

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
