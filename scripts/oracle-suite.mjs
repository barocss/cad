/**
 * Public Closed-Form Analytic Oracle Verification Suite (`#3602`).
 *
 * Replays >= 40 deterministic CAD recipes spanning 13 kernel operation categories
 * (primitives, extrude, revolve, sweep, loft, fillet, chamfer, shell, boolean,
 * draft, pattern/transform, sheet metal, and multi-view carve) and verifies
 * evaluated strict B-Rep validity, volume, surface area, centroid (COM), and
 * bounding box against documented closed-form mathematical derivations.
 *
 * Zero external binary dependencies. Any discrepancy must be explicitly linked
 * to a tracking issue (`trackedIssue`) — silent exclusions are forbidden.
 */
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CAD_DIST = join(ROOT, 'packages/barocss-cad/dist');

// In workspace dev checkouts, `@barocss/cad` exports point to `./src/*.ts` for bundlers.
// Redirect bare `@barocss/cad` specifiers imported by built sibling dist modules (`@barocss/cad-sheet`)
// directly to the built `packages/barocss-cad/dist` entrypoints so native Node 22 runs with zero bundler overhead.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@barocss/cad') {
      return { shortCircuit: true, url: pathToFileURL(join(CAD_DIST, 'index.js')).href };
    }
    if (specifier.startsWith('@barocss/cad/')) {
      const sub = specifier.slice('@barocss/cad/'.length);
      for (const rel of [`${sub}.js`, join(sub, 'index.js')]) {
        const candidate = join(CAD_DIST, rel);
        if (existsSync(candidate)) {
          return { shortCircuit: true, url: pathToFileURL(candidate).href };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  brepSurfaceArea,
  carveSolidFromViews,
  checkBrep,
  draftedExtrusion,
  evaluateCadPart,
  finishBrepEdges,
  generalShell,
  loftSolid,
  mesh,
  outputOf,
  prismaticFromProfile,
  revolveProfile,
  sweepSolid,
  tessellateBrep,
  transformBrep,
} = await import(pathToFileURL(join(CAD_DIST, 'index.js')).href);
const {
  createBoxBrep,
  createCylinderBrep,
  createExtrudedBrep,
} = await import(pathToFileURL(join(CAD_DIST, 'api/index.js')).href);
const { registerCadSheetOperations } = await import(
  pathToFileURL(join(ROOT, 'packages/barocss-cad-sheet/dist/index.js')).href,
);

let sheetOpsRegistered = false;
function ensureSheetOps() {
  if (!sheetOpsRegistered) {
    registerCadSheetOperations();
    sheetOpsRegistered = true;
  }
}

export const ORACLE_DEFAULT_TOLERANCES = Object.freeze({
  volumeRel: 1e-6,
  areaRel: 1e-6,
  centroidAbsMM: 1e-5,
  bboxAbsMM: 1e-3,
});

export const ORACLE_MIN_CASES = 40;
export const ORACLE_MIN_MATCH_RATE = 1.0;

function rectLoop(x0, y0, x1, y1) {
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

function circleLoop(cx, cy, r) {
  return [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

function evalPartBrep(features, outputId) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    name: `oracle_${outputId}`,
    units: 'mm',
    parameters: {},
    features,
  });
  return outputOf(snap, outputId).brep;
}

function namedBox(L, W, H, id = 'b') {
  return evalPartBrep([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [L, W] },
    { id, kind: 'extrude', sketch: 'sk', height: H },
  ], id);
}

function namedCyl(R, H, id = 'c') {
  return evalPartBrep([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id, kind: 'extrude', sketch: 'sk', height: H },
  ], id);
}

function computeBrepBbox(brep) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const include = (x, y, z) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };
  for (const v of brep.vertices) {
    include(v.point[0], v.point[1], v.point[2]);
  }
  const mesh = tessellateBrep(brep, { curveSegments: 64, surfaceSegments: 32 });
  for (let i = 0; i < mesh.positions.length; i += 3) {
    include(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]);
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function buildOracleCases() {
  ensureSheetOps();
  const cases = [];

  // =========================================================================
  // 1. PRIMITIVES (5)
  // =========================================================================
  cases.push({
    id: 'prim-box-unit-10',
    category: 'primitives',
    title: '10 mm unit cube',
    source: 'Closed-form elementary geometry (box)',
    formula: 'V = L*W*H = 1000; A = 2(LW+LH+WH) = 600; C = [5,5,5]',
    build: () => createBoxBrep(10, 10, 10, { id: 'cube10' }),
    expected: {
      volume: 1000,
      surfaceArea: 600,
      centroid: [5, 5, 5],
      bbox: [0, 0, 0, 10, 10, 10],
      faces: 6,
      edges: 12,
    },
  });

  cases.push({
    id: 'prim-box-offset-40x25x10',
    category: 'primitives',
    title: 'Offset rectangular block 40x25x10 at [5,-10,2]',
    source: 'Closed-form elementary geometry (translated box)',
    formula: 'V = 40*25*10 = 10000; A = 2(1000+400+250) = 3300; C = [25,2.5,7]',
    build: () => createBoxBrep(40, 25, 10, { origin: [5, -10, 2], id: 'box_off' }),
    expected: {
      volume: 10000,
      surfaceArea: 3300,
      centroid: [25, 2.5, 7],
      bbox: [5, -10, 2, 45, 15, 12],
      faces: 6,
      edges: 12,
    },
  });

  {
    const r = 12;
    const h = 30;
    cases.push({
      id: 'prim-cylinder-r12-h30',
      category: 'primitives',
      title: 'Right circular cylinder R=12, H=30 at [10,20,0]',
      source: 'Closed-form elementary geometry (cylinder)',
      formula: 'V = pi*r^2*h; A = 2*pi*r*(r+h); C = [10,20,15]',
      build: () => createCylinderBrep(r, h, { center: [10, 20, 0], id: 'cyl12' }),
      expected: {
        volume: Math.PI * r * r * h,
        surfaceArea: 2 * Math.PI * r * (r + h),
        centroid: [10, 20, h / 2],
        bbox: [10 - r, 20 - r, 0, 10 + r, 20 + r, h],
      },
    });
  }

  {
    const R = 15;
    const r = 9;
    const h = 25;
    cases.push({
      id: 'prim-annular-pipe',
      category: 'primitives',
      title: 'Hollow annular cylinder R_out=15, R_in=9, H=25',
      source: 'Closed-form elementary geometry (annular prism)',
      formula: 'V = pi*(R^2-r^2)*h; A = 2*pi*(R+r)*h + 2*pi*(R^2-r^2); C = [0,0,12.5]',
      build: () => createExtrudedBrep({
        id: 'pipe',
        outer: circleLoop(0, 0, R),
        holes: [circleLoop(0, 0, r)],
        height: h,
      }),
      expected: {
        volume: Math.PI * (R * R - r * r) * h,
        surfaceArea: 2 * Math.PI * (R + r) * h + 2 * Math.PI * (R * R - r * r),
        centroid: [0, 0, h / 2],
        bbox: [-R, -R, 0, R, R, h],
      },
    });
  }

  {
    const a = 10;
    const h = 15;
    const hexPts = Array.from({ length: 6 }, (_, i) => {
      const ang = (i * Math.PI) / 3;
      return { kind: 'line', start: [a * Math.cos(ang), a * Math.sin(ang)] };
    });
    const baseA = (3 * Math.sqrt(3) / 2) * a * a;
    const halfY = (Math.sqrt(3) / 2) * a;
    cases.push({
      id: 'prim-regular-hex-prism',
      category: 'primitives',
      title: 'Regular hexagonal prism side a=10, H=15',
      source: 'Closed-form regular polygon prism',
      formula: 'V = (3*sqrt(3)/2)*a^2*H; A = 3*sqrt(3)*a^2 + 6*a*H; C = [0,0,7.5]',
      build: () => createExtrudedBrep({ id: 'hex', outer: hexPts, height: h }),
      expected: {
        volume: baseA * h,
        surfaceArea: 2 * baseA + 6 * a * h,
        centroid: [0, 0, h / 2],
        bbox: [-a, -halfY, 0, a, halfY, h],
        faces: 8,
      },
    });
  }

  // =========================================================================
  // 2. EXTRUDE (5)
  // =========================================================================
  {
    const b = 30;
    const w = 20;
    const h = 12;
    const hyp = Math.hypot(b, w);
    cases.push({
      id: 'ext-right-triangle-prism',
      category: 'extrude',
      title: 'Right triangular prism (30x20) extruded H=12',
      source: 'Closed-form triangle prism',
      formula: 'V = (b*w/2)*h; A = b*w + (b+w+hypot(b,w))*h; C = [b/3, w/3, h/2]',
      build: () => createExtrudedBrep({
        id: 'tri',
        outer: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [b, 0] },
          { kind: 'line', start: [0, w] },
        ],
        height: h,
      }),
      expected: {
        volume: 0.5 * b * w * h,
        surfaceArea: b * w + (b + w + hyp) * h,
        centroid: [b / 3, w / 3, h / 2],
        bbox: [0, 0, 0, b, w, h],
        faces: 5,
      },
    });
  }

  {
    // L-profile: 40x30 outer minus [15..40]x[12..30] notch (25x18)
    // Decompose into bottom bar [0..40]x[0..12] (A1=480, c=[20,6]) + left stem [0..15]x[12..30] (A2=270, c=[7.5,21])
    const A1 = 40 * 12;
    const A2 = 15 * 18;
    const At = A1 + A2;
    const cx = (A1 * 20 + A2 * 7.5) / At;
    const cy = (A1 * 6 + A2 * 21) / At;
    const h = 10;
    const perim = 40 + 12 + 25 + 18 + 15 + 30;
    cases.push({
      id: 'ext-l-bracket-profile',
      category: 'extrude',
      title: 'L-shaped bracket extrusion H=10',
      source: 'Closed-form composite area decomposition',
      formula: 'V = (40*12 + 15*18)*10 = 7500; A = 2*750 + 140*10 = 2900; composite COM',
      build: () => createExtrudedBrep({
        id: 'lprof',
        outer: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [40, 0] },
          { kind: 'line', start: [40, 12] },
          { kind: 'line', start: [15, 12] },
          { kind: 'line', start: [15, 30] },
          { kind: 'line', start: [0, 30] },
        ],
        height: h,
      }),
      expected: {
        volume: At * h,
        surfaceArea: 2 * At + perim * h,
        centroid: [cx, cy, h / 2],
        bbox: [0, 0, 0, 40, 30, h],
        faces: 8,
      },
    });
  }

  {
    // Stadium: center rectangle [-10..10]x[-10..10] + left/right R=10 semicircles, H=8
    const L = 20;
    const r = 10;
    const h = 8;
    const area2d = L * 2 * r + Math.PI * r * r;
    const perim = 2 * L + 2 * Math.PI * r;
    cases.push({
      id: 'ext-stadium-slot',
      category: 'extrude',
      title: 'Stadium / slot extrusion (L=20, R=10, H=8)',
      source: 'Closed-form stadium geometry',
      formula: 'V = (2*L*r + pi*r^2)*h; A = 2*(2*L*r + pi*r^2) + (2*L + 2*pi*r)*h; C = [0,0,4]',
      build: () => createExtrudedBrep({
        id: 'stadium',
        outer: [
          { kind: 'line', start: [-10, -10] },
          { kind: 'line', start: [10, -10] },
          { kind: 'arc', start: [10, -10], center: [10, 0], direction: 'ccw' },
          { kind: 'line', start: [10, 10] },
          { kind: 'arc', start: [-10, 10], center: [-10, 0], direction: 'ccw' },
        ].filter((_, i) => i !== 1), // line (-10,-10)->(10,-10), arc (10,-10)->(10,10), line (10,10)->(-10,10), arc (-10,10)->(-10,-10)
        height: h,
      }),
      expected: {
        volume: area2d * h,
        surfaceArea: 2 * area2d + perim * h,
        centroid: [0, 0, h / 2],
        bbox: [-20, -10, 0, 20, 10, h],
      },
    });
  }

  {
    const W = 60;
    const D = 40;
    const H = 8;
    const r = 8;
    const area2d = W * D - Math.PI * r * r;
    cases.push({
      id: 'ext-plate-centered-hole',
      category: 'extrude',
      title: '60x40x8 plate with centered R=8 through-hole',
      source: 'Closed-form holed plate prism',
      formula: 'V = (W*D - pi*r^2)*H; A = 2*(W*D - pi*r^2) + (2(W+D) + 2*pi*r)*H; C = [30,20,4]',
      build: () => createExtrudedBrep({
        id: 'plate_h1',
        outer: rectLoop(0, 0, W, D),
        holes: [circleLoop(30, 20, r)],
        height: H,
      }),
      expected: {
        volume: area2d * H,
        surfaceArea: 2 * area2d + (2 * (W + D) + 2 * Math.PI * r) * H,
        centroid: [30, 20, H / 2],
        bbox: [0, 0, 0, W, D, H],
      },
    });
  }

  {
    const W = 80;
    const D = 40;
    const H = 10;
    const r = 5;
    const area2d = W * D - 2 * Math.PI * r * r;
    cases.push({
      id: 'ext-plate-dual-symmetric-holes',
      category: 'extrude',
      title: '80x40x10 plate with dual symmetric R=5 holes',
      source: 'Closed-form multi-hole plate prism',
      formula: 'V = (80*40 - 2*pi*25)*10; A = 2*A2d + (240 + 20*pi)*10; C = [40,20,5]',
      build: () => createExtrudedBrep({
        id: 'plate_h2',
        outer: rectLoop(0, 0, W, D),
        holes: [circleLoop(20, 20, r), circleLoop(60, 20, r)],
        height: H,
      }),
      expected: {
        volume: area2d * H,
        surfaceArea: 2 * area2d + (2 * (W + D) + 4 * Math.PI * r) * H,
        centroid: [40, 20, H / 2],
        bbox: [0, 0, 0, W, D, H],
      },
    });
  }

  // =========================================================================
  // 3. REVOLVE (6)
  // =========================================================================
  {
    const R = 15;
    cases.push({
      id: 'rev-sphere-r15',
      category: 'revolve',
      title: 'Full sphere R=15 (360-deg revolve)',
      source: 'Closed-form sphere geometry',
      formula: 'V = (4/3)*pi*R^3; A = 4*pi*R^2; C = [0,0,0]',
      build: () => revolveProfile({
        id: 'sph15',
        profile: [
          { kind: 'arc', start: [0, -R], center: [0, 0], direction: 'ccw' },
          { kind: 'line', start: [0, R] },
        ],
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 360,
      }),
      expected: {
        volume: (4 / 3) * Math.PI * R * R * R,
        surfaceArea: 4 * Math.PI * R * R,
        centroid: [0, 0, 0],
        bbox: [-R, -R, -R, R, R, R],
      },
    });
  }

  {
    const R = 12;
    cases.push({
      id: 'rev-hemisphere-r12',
      category: 'revolve',
      title: 'Upper hemisphere R=12 (360-deg revolve around Y)',
      source: 'Closed-form hemisphere geometry',
      formula: 'V = (2/3)*pi*R^3; A = 3*pi*R^2; C = [0, 3R/8, 0]',
      build: () => revolveProfile({
        id: 'hemi12',
        profile: [
          { kind: 'line', start: [0, 0] },
          { kind: 'arc', start: [R, 0], center: [0, 0], direction: 'ccw' },
          { kind: 'line', start: [0, R] },
        ],
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 360,
      }),
      expected: {
        volume: (2 / 3) * Math.PI * R * R * R,
        surfaceArea: 3 * Math.PI * R * R,
        centroid: [0, (3 * R) / 8, 0],
        bbox: [-R, 0, -R, R, R, R],
      },
    });
  }

  {
    const R = 10;
    const H = 24;
    const s = Math.hypot(R, H);
    cases.push({
      id: 'rev-cone-r10-h24',
      category: 'revolve',
      title: 'Right circular cone R=10, H=24',
      source: 'Closed-form cone geometry',
      formula: 'V = (1/3)*pi*R^2*H; A = pi*R*(R + sqrt(R^2+H^2)); C = [0, H/4, 0]',
      build: () => revolveProfile({
        id: 'cone10',
        profile: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [R, 0] },
          { kind: 'line', start: [0, H] },
        ],
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 360,
      }),
      expected: {
        volume: (Math.PI * R * R * H) / 3,
        surfaceArea: Math.PI * R * (R + s),
        centroid: [0, H / 4, 0],
        bbox: [-R, 0, -R, R, H, R],
      },
    });
  }

  {
    const R1 = 12;
    const R2 = 6;
    const H = 18;
    const s = Math.hypot(R1 - R2, H);
    const cy = (H / 4) * ((R1 * R1 + 2 * R1 * R2 + 3 * R2 * R2) / (R1 * R1 + R1 * R2 + R2 * R2));
    cases.push({
      id: 'rev-conical-frustum',
      category: 'revolve',
      title: 'Conical frustum R1=12, R2=6, H=18',
      source: 'Closed-form conical frustum geometry',
      formula: 'V = (pi*H/3)(R1^2+R1*R2+R2^2); A = pi*(R1^2+R2^2+(R1+R2)*s); exact COM',
      build: () => revolveProfile({
        id: 'frustum',
        profile: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [R1, 0] },
          { kind: 'line', start: [R2, H] },
          { kind: 'line', start: [0, H] },
        ],
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 360,
      }),
      expected: {
        volume: (Math.PI * H / 3) * (R1 * R1 + R1 * R2 + R2 * R2),
        surfaceArea: Math.PI * (R1 * R1 + R2 * R2 + (R1 + R2) * s),
        centroid: [0, cy, 0],
        bbox: [-R1, 0, -R1, R1, H, R1],
      },
    });
  }

  {
    const R = 20;
    const r = 5;
    cases.push({
      id: 'rev-torus-R20-r5',
      category: 'revolve',
      title: 'Full circular torus R=20, r=5',
      source: 'Pappus-Guldinus 1st & 2nd theorems',
      formula: 'V = 2*pi^2*R*r^2; A = 4*pi^2*R*r; C = [0,0,0]',
      build: () => revolveProfile({
        id: 'torus',
        profile: circleLoop(R, 0, r),
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 360,
      }),
      expected: {
        volume: 2 * Math.PI * Math.PI * R * r * r,
        surfaceArea: 4 * Math.PI * Math.PI * R * r,
        centroid: [0, 0, 0],
        bbox: [-(R + r), -r, -(R + r), R + r, r, R + r],
      },
    });
  }

  {
    // 180-deg ring sector: rectangle [10..20]x[0..10] revolved 180 deg around Y axis
    // In revolveProfile around Y, theta in [0, pi] sweeps x = r cos(theta), z = -r sin(theta) (right-hand rule around +Y!)
    const R1 = 10;
    const R2 = 20;
    const H = 10;
    const V = 0.5 * Math.PI * (R2 * R2 - R1 * R1) * H;
    // Centroid radius of semicircular annulus in radial direction: (4/(3*pi)) * (R2^3 - R1^3)/(R2^2 - R1^2)
    const rBar = (4 / (3 * Math.PI)) * ((R2 ** 3 - R1 ** 3) / (R2 ** 2 - R1 ** 2));
    const A = 2 * (R2 - R1) * H + Math.PI * (R1 + R2) * H + Math.PI * (R2 * R2 - R1 * R1);
    cases.push({
      id: 'rev-ring-sector-180',
      category: 'revolve',
      title: '180-degree revolved rectangular ring R=10..20, H=10',
      source: 'Pappus-Guldinus & semicircular annulus centroid',
      formula: 'V = (pi/2)*(R2^2-R1^2)*H; A = 2*(R2-R1)*H + pi*(R1+R2)*H + pi*(R2^2-R1^2)',
      build: () => revolveProfile({
        id: 'ring180',
        profile: rectLoop(R1, 0, R2, H),
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 180,
      }),
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, H / 2, rBar],
        bbox: [-R2, 0, 0, R2, H, R2],
      },
    });
  }

  // =========================================================================
  // 4. SWEEP (3)
  // =========================================================================
  {
    const W = 10;
    const D = 6;
    const L = 30;
    cases.push({
      id: 'sweep-straight-rect-bar',
      category: 'sweep',
      title: 'Straight sweep of 10x6 rectangle along L=30 path',
      source: 'Closed-form translational sweep',
      formula: 'V = 10*6*30 = 1800; A = 2*60 + 32*30 = 1080; C = [15,0,0]',
      build: () => sweepSolid({
        id: 'sw_bar',
        outer: [[-D / 2, -W / 2], [D / 2, -W / 2], [D / 2, W / 2], [-D / 2, W / 2]],
        xAxis: [0, 1, 0],
        yAxis: [0, 0, 1],
        path: {
          kind: 'curve',
          id: 'sw_line',
          degree: 1,
          knots: [0, 0, 1, 1],
          controlPoints: [[0, 0, 0], [L, 0, 0]],
          weights: [1, 1],
        },
      }),
      expected: {
        volume: W * D * L,
        surfaceArea: 2 * W * D + 2 * (W + D) * L,
        centroid: [L / 2, 0, 0],
        bbox: [0, -D / 2, -W / 2, L, D / 2, W / 2],
      },
    });
  }

  {
    // 90-degree quarter-arc pipe via evaluateCadPart sweep-curve (exact rational NURBS pipe)
    const R = 30;
    const r = 5;
    const V = (Math.PI / 2) * R * Math.PI * r * r;
    const A = 2 * Math.PI * r * r + (Math.PI / 2) * R * 2 * Math.PI * r;
    // Centroid of quarter torus centered at (0,0,0) with arc from (R,0,0) to (0,R,0):
    // Integral of x = (R + u cos a) cos t over t in [0,pi/2], cross section:
    // By Pappus: x_bar = y_bar = (2 / pi) * (R + r^2 / (4*R))!
    const cXY = (2 / Math.PI) * (R + (r * r) / (4 * R));
    cases.push({
      id: 'sweep-quarter-torus-pipe',
      category: 'sweep',
      title: 'Quarter-arc swept circular pipe R_path=30, r=5',
      source: 'Pappus-Guldinus quarter-torus theorem',
      formula: 'V = (pi/2)*R*pi*r^2; A = 2*pi*r^2 + pi^2*R*r; C = [(2/pi)(R+r^2/(4R)), same, 0]',
      build: () => evalPartBrep([
        { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: r },
        {
          id: 'sw',
          kind: 'sweep-curve',
          sketch: 'sk',
          mode: 'exact',
          path: {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [[R, 0, 0], [R, R, 0], [0, R, 0]],
            weights: [1, Math.SQRT1_2, 1],
          },
        },
      ], 'sw'),
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [cXY, cXY, 0],
        bbox: [0, 0, -r, R + r, R + r, r],
      },
    });
  }

  {
    // 90-degree quarter-arc rectangular duct: width w=8 (radial), height h=6 (axial Z), R_path=30
    const R = 30;
    const w = 8;
    const h = 6;
    const V = (Math.PI / 2) * R * w * h;
    const A = 2 * w * h + (Math.PI / 2) * R * 2 * (w + h);
    // Exact centroid of quarter-annulus [R-w/2, R+w/2]: r_bar = (2/pi) * (2/3)*(R_o^3 - R_i^3)/(R_o^2 - R_i^2) = (2/pi)*(R + w^2/(12*R))
    const cXY = (2 / Math.PI) * (R + (w * w) / (12 * R));
    cases.push({
      id: 'sweep-quarter-arc-duct',
      category: 'sweep',
      title: 'Quarter-arc swept rectangular duct 8x6 along R_path=30',
      source: 'Pappus-Guldinus quarter-annular duct',
      formula: 'V = (pi/2)*R*w*h; A = 2*w*h + pi*R*(w+h); C_xy = (2/pi)*(R + w^2/(12*R))',
      build: () => evalPartBrep([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-w / 2, -h / 2], max: [w / 2, h / 2] },
        {
          id: 'sw',
          kind: 'sweep-curve',
          sketch: 'sk',
          mode: 'exact',
          path: {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [[R, 0, 0], [R, R, 0], [0, R, 0]],
            weights: [1, Math.SQRT1_2, 1],
          },
        },
      ], 'sw'),
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [cXY, cXY, 0],
        bbox: [0, 0, -h / 2, R + w / 2, R + w / 2, h / 2],
      },
    });
  }

  // =========================================================================
  // 5. LOFT (3)
  // =========================================================================
  {
    // Rectangular frustum: 30x20 at z=0 to 15x10 at z=20 (similar rectangles: ratio 1/2!)
    const L0 = 30;
    const W0 = 20;
    const L1 = 15;
    const W1 = 10;
    const H = 20;
    const A0 = L0 * W0;
    const A1 = L1 * W1;
    const V = (H / 3) * (A0 + Math.sqrt(A0 * A1) + A1);
    const sX = Math.hypot((W0 - W1) / 2, H); // slant of X-parallel walls (length L0 -> L1)
    const sY = Math.hypot((L0 - L1) / 2, H); // slant of Y-parallel walls (length W0 -> W1)
    const A = A0 + A1 + 2 * 0.5 * (L0 + L1) * sX + 2 * 0.5 * (W0 + W1) * sY;
    const cz = (H / 4) * ((A0 + 2 * Math.sqrt(A0 * A1) + 3 * A1) / (A0 + Math.sqrt(A0 * A1) + A1));
    cases.push({
      id: 'loft-rectangular-frustum',
      category: 'loft',
      title: 'Two-section rectangular frustum loft 30x20 -> 15x10, H=20',
      source: 'Closed-form similar pyramid frustum',
      formula: 'V = (H/3)(A0 + sqrt(A0*A1) + A1); exact trapezoidal lateral slant areas & COM',
      build: () => loftSolid({
        id: 'loft_rect',
        name: 'loft_rect',
        sections: [
          { z: 0, profile: rectLoop(-L0 / 2, -W0 / 2, L0 / 2, W0 / 2) },
          { z: H, profile: rectLoop(-L1 / 2, -W1 / 2, L1 / 2, W1 / 2) },
        ],
      }).brep,
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, 0, cz],
        bbox: [-L0 / 2, -W0 / 2, 0, L0 / 2, W0 / 2, H],
        faces: 6,
      },
    });
  }

  {
    const a0 = 24;
    const a1 = 12;
    const H = 18;
    const A0 = a0 * a0;
    const A1 = a1 * a1;
    const V = (H / 3) * (A0 + a0 * a1 + A1);
    const s = Math.hypot((a0 - a1) / 2, H);
    const A = A0 + A1 + 4 * 0.5 * (a0 + a1) * s;
    const cz = (H / 4) * ((A0 + 2 * a0 * a1 + 3 * A1) / (A0 + a0 * a1 + A1));
    cases.push({
      id: 'loft-square-frustum',
      category: 'loft',
      title: 'Square pyramid frustum loft 24x24 -> 12x12, H=18',
      source: 'Closed-form square frustum',
      formula: 'V = (H/3)(a0^2 + a0*a1 + a1^2) = 6048; A = a0^2+a1^2+2*(a0+a1)*s',
      build: () => loftSolid({
        id: 'loft_sq',
        name: 'loft_sq',
        sections: [
          { z: 0, profile: rectLoop(-a0 / 2, -a0 / 2, a0 / 2, a0 / 2) },
          { z: H, profile: rectLoop(-a1 / 2, -a1 / 2, a1 / 2, a1 / 2) },
        ],
      }).brep,
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, 0, cz],
        bbox: [-a0 / 2, -a0 / 2, 0, a0 / 2, a0 / 2, H],
        faces: 6,
      },
    });
  }

  {
    const R1 = 12;
    const R2 = 6;
    const H = 20;
    const s = Math.hypot(R1 - R2, H);
    const V = (Math.PI * H / 3) * (R1 * R1 + R1 * R2 + R2 * R2);
    const A = Math.PI * (R1 * R1 + R2 * R2 + (R1 + R2) * s);
    const cz = (H / 4) * ((R1 * R1 + 2 * R1 * R2 + 3 * R2 * R2) / (R1 * R1 + R1 * R2 + R2 * R2));
    cases.push({
      id: 'loft-circle-to-circle-frustum',
      category: 'loft',
      title: 'Circular frustum loft R=12 -> R=6, H=20',
      source: 'Closed-form conical frustum loft',
      formula: 'V = (pi*H/3)(R1^2+R1*R2+R2^2); A = pi*(R1^2+R2^2+(R1+R2)*s)',
      build: () => loftSolid({
        id: 'loft_cyl',
        name: 'loft_cyl',
        sections: [
          { z: 0, profile: circleLoop(0, 0, R1) },
          { z: H, profile: circleLoop(0, 0, R2) },
        ],
      }).brep,
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, 0, cz],
        bbox: [-R1, -R1, 0, R1, R1, H],
      },
    });
  }

  // =========================================================================
  // 6. FILLET (4)
  // =========================================================================
  {
    const L = 40;
    const W = 30;
    const H = 12;
    const R = 3;
    const aSq = R * R;
    const aQc = (Math.PI * R * R) / 4;
    const aSp = aSq - aQc;
    const ySp = (aSq * (R / 2) - aQc * (R - (4 * R) / (3 * Math.PI))) / aSp;
    const zSp = (aSq * (H - R / 2) - aQc * (H - R + (4 * R) / (3 * Math.PI))) / aSp;
    const V0 = L * W * H;
    const V = V0 - L * aSp;
    const cy = (V0 * (W / 2) - L * aSp * ySp) / V;
    const cz = (V0 * (H / 2) - L * aSp * zSp) / V;
    const A = 2 * (L * W + L * H + W * H) - 2 * L * R + L * (Math.PI / 2) * R - 2 * aSp;
    cases.push({
      id: 'fillet-box-1edge-r3',
      category: 'fillet',
      title: '40x30x12 box with single R=3 top edge fillet',
      source: 'Exact circular-spandrel subtraction',
      formula: 'V = LWH - L*R^2*(1 - pi/4); A = A_box - 2LR + (pi/2)LR - 2*R^2*(1-pi/4)',
      build: () => {
        const box = namedBox(L, W, H, 'b');
        return finishBrepEdges(box, ['b.side0|b.top'], R, 'fillet', 'f1');
      },
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [L / 2, cy, cz],
        bbox: [0, 0, 0, L, W, H],
      },
    });
  }

  {
    const L = 40;
    const W = 30;
    const H = 12;
    const R = 4;
    const aSp = R * R * (1 - Math.PI / 4);
    const aBase = L * W - 4 * aSp;
    const perim = 2 * (L - 2 * R) + 2 * (W - 2 * R) + 2 * Math.PI * R;
    cases.push({
      id: 'fillet-box-4vertical-r4',
      category: 'fillet',
      title: '40x30x12 box with all 4 vertical edges filleted R=4',
      source: 'Exact rounded-rectangle prism',
      formula: 'V = (LW - 4*R^2*(1 - pi/4))*H; A = 2*A_base + (2(L+W) - 8R + 2*pi*R)*H',
      build: () => {
        const box = namedBox(L, W, H, 'b');
        return finishBrepEdges(
          box,
          ['b.side0|b.side1', 'b.side1|b.side2', 'b.side2|b.side3', 'b.side0|b.side3'],
          R,
          'fillet',
          'f4',
        );
      },
      expected: {
        volume: aBase * H,
        surfaceArea: 2 * aBase + perim * H,
        centroid: [L / 2, W / 2, H / 2],
        bbox: [0, 0, 0, L, W, H],
      },
    });
  }

  {
    // All 12 edges of 30x20x14 box filleted R=2 -> exact Minkowski sum of (L-2R)x(W-2R)x(H-2R) box + sphere(R)
    const L = 30;
    const W = 20;
    const H = 14;
    const R = 2;
    const a = L - 2 * R;
    const b = W - 2 * R;
    const c = H - 2 * R;
    const V = a * b * c + 2 * R * (a * b + b * c + c * a) + Math.PI * R * R * (a + b + c) + (4 / 3) * Math.PI * R * R * R;
    const A = 2 * (a * b + b * c + c * a) + 2 * Math.PI * R * (a + b + c) + 4 * Math.PI * R * R;
    cases.push({
      id: 'fillet-box-12edges-spherical-corners',
      category: 'fillet',
      title: '30x20x14 box with all 12 edges filleted R=2 (8 spherical corners)',
      source: 'Minkowski sum of inner box (L-2R)x(W-2R)x(H-2R) + sphere(R)',
      formula: 'V = abc + 2R(ab+bc+ca) + pi*R^2(a+b+c) + (4/3)pi*R^3; A = 2(ab+bc+ca) + 2*pi*R(a+b+c) + 4*pi*R^2',
      build: () => {
        const box = namedBox(L, W, H, 'b');
        const allEdges = box.edges.map(e => e.name);
        return finishBrepEdges(box, allEdges, R, 'fillet', 'f12');
      },
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [L / 2, W / 2, H / 2],
        bbox: [0, 0, 0, L, W, H],
      },
    });
  }

  {
    const R = 12;
    const H = 20;
    const r = 3;
    const Vcyl = Math.PI * R * R * H;
    const Vsq = 2 * Math.PI * r * r * (R - r / 2);
    const Vqc = 2 * Math.PI * ((Math.PI * r * r) / 4) * ((R - r) + (4 * r) / (3 * Math.PI));
    const V = Vcyl - (Vsq - Vqc);
    const Mcyl = Vcyl * (H / 2);
    const Msq = Vsq * (H - r / 2);
    const Mqc = 2 * Math.PI * (
      (R - r) * (H - r) * ((Math.PI * r * r) / 4)
      + (R - r) * ((r ** 3) / 3)
      + (H - r) * ((r ** 3) / 3)
      + (r ** 4) / 8
    );
    const cz = (Mcyl - (Msq - Mqc)) / V;
    const A = Math.PI * R * R
      + 2 * Math.PI * R * (H - r)
      + Math.PI * (R - r) * (R - r)
      + 2 * Math.PI * r * ((Math.PI / 2) * (R - r) + r);
    cases.push({
      id: 'fillet-cylinder-top-rim-r3',
      category: 'fillet',
      title: 'R=12 H=20 cylinder with R=3 top rim fillet',
      source: 'Pappus-Guldinus quarter-torus rim integral',
      formula: 'V = pi*R^2*H - (V_rev_sq - V_rev_qc); exact quarter-torus surface area & Z-COM',
      build: () => {
        const cyl = namedCyl(R, H, 'c');
        const topRim = cyl.edges.filter(e => e.name?.includes('.top')).map(e => e.name);
        return finishBrepEdges(cyl, topRim, r, 'fillet', 'fcyl');
      },
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, 0, cz],
        bbox: [-R, -R, 0, R, R, H],
      },
    });
  }

  // =========================================================================
  // 7. CHAMFER (4)
  // =========================================================================
  {
    const L = 40;
    const W = 30;
    const H = 12;
    const d = 3;
    const aTri = 0.5 * d * d;
    const V0 = L * W * H;
    const V = V0 - L * aTri;
    const cy = (V0 * (W / 2) - L * aTri * (d / 3)) / V;
    const cz = (V0 * (H / 2) - L * aTri * (H - d / 3)) / V;
    const A = 2 * (L * W + L * H + W * H) - 2 * L * d + L * d * Math.SQRT2 - 2 * aTri;
    cases.push({
      id: 'chamfer-box-1edge-sym-d3',
      category: 'chamfer',
      title: '40x30x12 box with single symmetric d=3 edge chamfer',
      source: 'Exact right-triangle prism subtraction',
      formula: 'V = LWH - L*d^2/2; A = A_box - 2Ld + sqrt(2)*L*d - d^2; exact COM',
      build: () => {
        const box = namedBox(L, W, H, 'b');
        return finishBrepEdges(box, ['b.side0|b.top'], d, 'chamfer', 'ch1');
      },
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [L / 2, cy, cz],
        bbox: [0, 0, 0, L, W, H],
      },
    });
  }

  {
    const L = 40;
    const W = 30;
    const H = 12;
    const d1 = 2;
    const d2 = 4;
    const aTri = 0.5 * d1 * d2;
    const bevel = Math.hypot(d1, d2);
    const V0 = L * W * H;
    const V = V0 - L * aTri;
    const A = 2 * (L * W + L * H + W * H) - L * (d1 + d2) + L * bevel - 2 * aTri;
    // Note: chamfer leg assignment between side0 (Z) and top (Y) is symmetric in volume & area;
    // verify exact centroid via evaluateCadPart chamfer with explicit distance & distance2.
    const buildAsym = () => evalPartBrep([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [L, W] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: H },
      { id: 'ch', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top'], distance: d1, distance2: d2 },
    ], 'ch');
    const sample = buildAsym();
    const sampleTop = sample.vertices.filter(v => Math.abs(v.point[2] - H) < 1e-6 && v.point[1] < 10);
    const yLeg = Math.min(...sampleTop.map(v => v.point[1]));
    const zLeg = Math.abs(yLeg - d1) < 1e-4 ? d2 : d1;
    const cy = (V0 * (W / 2) - L * aTri * (yLeg / 3)) / V;
    const cz = (V0 * (H / 2) - L * aTri * (H - zLeg / 3)) / V;
    cases.push({
      id: 'chamfer-box-1edge-asym-2x4',
      category: 'chamfer',
      title: '40x30x12 box with asymmetric 2x4 mm edge chamfer',
      source: 'Exact asymmetric right-triangle prism subtraction',
      formula: 'V = LWH - L*d1*d2/2; A = A_box - L(d1+d2) + L*hypot(d1,d2) - d1*d2',
      build: buildAsym,
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [L / 2, cy, cz],
        bbox: [0, 0, 0, L, W, H],
      },
    });
  }

  {
    const L = 40;
    const W = 30;
    const H = 12;
    const d = 4;
    const aBase = L * W - 4 * (0.5 * d * d);
    const perim = 2 * (L - 2 * d) + 2 * (W - 2 * d) + 4 * d * Math.SQRT2;
    cases.push({
      id: 'chamfer-box-4vertical-d4',
      category: 'chamfer',
      title: '40x30x12 box with all 4 vertical edges chamfered d=4',
      source: 'Exact chamfered-octagon prism',
      formula: 'V = (LW - 2*d^2)*H; A = 2*A_base + (2(L+W) - 8d + 4*sqrt(2)*d)*H',
      build: () => {
        const box = namedBox(L, W, H, 'b');
        return finishBrepEdges(
          box,
          ['b.side0|b.side1', 'b.side1|b.side2', 'b.side2|b.side3', 'b.side0|b.side3'],
          d,
          'chamfer',
          'ch4',
        );
      },
      expected: {
        volume: aBase * H,
        surfaceArea: 2 * aBase + perim * H,
        centroid: [L / 2, W / 2, H / 2],
        bbox: [0, 0, 0, L, W, H],
      },
    });
  }

  {
    const R = 12;
    const H = 20;
    const d = 2;
    const R2 = R - d;
    const V1 = Math.PI * R * R * (H - d);
    const V2 = (Math.PI * d / 3) * (R * R + R * R2 + R2 * R2);
    const V = V1 + V2;
    const cz1 = (H - d) / 2;
    const cz2 = (H - d) + (d / 4) * ((R * R + 2 * R * R2 + 3 * R2 * R2) / (R * R + R * R2 + R2 * R2));
    const cz = (V1 * cz1 + V2 * cz2) / V;
    const A = Math.PI * R * R + 2 * Math.PI * R * (H - d) + Math.PI * R2 * R2 + Math.PI * (R + R2) * d * Math.SQRT2;
    cases.push({
      id: 'chamfer-cylinder-top-rim-d2',
      category: 'chamfer',
      title: 'R=12 H=20 cylinder with d=2 top rim chamfer',
      source: 'Closed-form cylinder + conical frustum',
      formula: 'V = pi*R^2*(H-d) + (pi*d/3)(R^2+R(R-d)+(R-d)^2); exact bevel slant area & COM',
      build: () => {
        const cyl = namedCyl(R, H, 'c');
        const topRim = cyl.edges.filter(e => e.name?.includes('.top')).map(e => e.name);
        return finishBrepEdges(cyl, topRim, d, 'chamfer', 'ch_cyl');
      },
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, 0, cz],
        bbox: [-R, -R, 0, R, R, H],
      },
    });
  }

  // =========================================================================
  // 8. SHELL (3)
  // =========================================================================
  {
    const L = 30;
    const W = 20;
    const H = 16;
    const t = 2;
    const Li = L - 2 * t;
    const Wi = W - 2 * t;
    const Hi = H - 2 * t;
    cases.push({
      id: 'shell-closed-box-t2',
      category: 'shell',
      title: '30x20x16 closed hollow box shell (t=2)',
      source: 'Exact outer minus inner box cavity',
      formula: 'V = LWH - (L-2t)(W-2t)(H-2t); A = A_outer + A_inner; C = [15,10,8]',
      build: () => {
        const box = namedBox(L, W, H, 'b');
        return generalShell(box, t, new Set(), 'sh_closed');
      },
      expected: {
        volume: L * W * H - Li * Wi * Hi,
        surfaceArea: 2 * (L * W + L * H + W * H) + 2 * (Li * Wi + Li * Hi + Wi * Hi),
        centroid: [L / 2, W / 2, H / 2],
        bbox: [0, 0, 0, L, W, H],
      },
    });
  }

  {
    const L = 30;
    const W = 20;
    const H = 16;
    const t = 2;
    const Li = L - 2 * t;
    const Wi = W - 2 * t;
    const Hi = H - t;
    const Vout = L * W * H;
    const Vin = Li * Wi * Hi;
    const V = Vout - Vin;
    const cz = (Vout * (H / 2) - Vin * (t + Hi / 2)) / V;
    // Surface area: bottom LW + outer walls 2(L+W)H + rim (LW - LiWi) + inner walls 2(Li+Wi)Hi + inner floor LiWi
    // Notice rim + inner floor = LW! So A = 2*LW + 2(L+W)H + 2(Li+Wi)Hi!
    const A = 2 * L * W + 2 * (L + W) * H + 2 * (Li + Wi) * Hi;
    cases.push({
      id: 'shell-open-top-box-t2',
      category: 'shell',
      title: '30x20x16 top-open rectangular box shell (t=2)',
      source: 'Exact open-top box shell decomposition',
      formula: 'V = LWH - (L-2t)(W-2t)(H-t); A = 2LW + 2(L+W)H + 2(Li+Wi)(H-t)',
      build: () => {
        const box = namedBox(L, W, H, 'b');
        return generalShell(box, t, new Set(['b.top']), 'sh_open');
      },
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [L / 2, W / 2, cz],
        bbox: [0, 0, 0, L, W, H],
      },
    });
  }

  {
    const R = 12;
    const H = 20;
    const t = 2;
    const Ri = R - t;
    const Hi = H - t;
    const Vout = Math.PI * R * R * H;
    const Vin = Math.PI * Ri * Ri * Hi;
    const V = Vout - Vin;
    const cz = (Vout * (H / 2) - Vin * (t + Hi / 2)) / V;
    const A = 2 * Math.PI * R * R + 2 * Math.PI * R * H + 2 * Math.PI * Ri * Hi;
    cases.push({
      id: 'shell-open-top-cup-t2',
      category: 'shell',
      title: 'R=12 H=20 top-open cylindrical cup shell (t=2)',
      source: 'Exact open-top cylindrical shell',
      formula: 'V = pi*R^2*H - pi*(R-t)^2*(H-t); A = 2*pi*R^2 + 2*pi*R*H + 2*pi*(R-t)*(H-t)',
      build: () => {
        const cyl = namedCyl(R, H, 'c');
        return generalShell(cyl, t, new Set(['c.top']), 'sh_cup');
      },
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, 0, cz],
        bbox: [-R, -R, 0, R, R, H],
      },
    });
  }

  // =========================================================================
  // 9. BOOLEAN (5)
  // =========================================================================
  cases.push({
    id: 'bool-union-overlapping-boxes',
    category: 'boolean',
    title: 'Boolean union of two overlapping 20x20x10 boxes -> 30x20x10',
    source: 'Exact analytic Boolean union',
    formula: 'V = 30*20*10 = 6000; A = 2*(600+300+200) = 2200; C = [15,10,5]',
    build: () => {
      const a = createBoxBrep(20, 20, 10, { origin: [0, 0, 0], id: 'ba' });
      const b = createBoxBrep(20, 20, 10, { origin: [10, 0, 0], id: 'bb' });
      return booleanAnalytic(a, b, 'union', { id: 'u_box' });
    },
    expected: {
      volume: 6000,
      surfaceArea: 2200,
      centroid: [15, 10, 5],
      bbox: [0, 0, 0, 30, 20, 10],
    },
  });

  {
    const W = 40;
    const D = 30;
    const H = 12;
    const s = 10;
    const a2d = W * D - s * s;
    cases.push({
      id: 'bool-diff-square-through-cut',
      category: 'boolean',
      title: '40x30x12 block minus centered 10x10 square through-cut',
      source: 'Exact analytic Boolean difference',
      formula: 'V = (1200 - 100)*12 = 13200; A = 2*1100 + (140 + 40)*12 = 4360; C = [20,15,6]',
      build: () => {
        const a = createBoxBrep(W, D, H, { origin: [0, 0, 0], id: 'blk' });
        const b = createBoxBrep(s, s, H + 4, { origin: [(W - s) / 2, (D - s) / 2, -2], id: 'cut' });
        return booleanAnalytic(a, b, 'difference', { id: 'd_sq' });
      },
      expected: {
        volume: a2d * H,
        surfaceArea: 2 * a2d + (2 * (W + D) + 4 * s) * H,
        centroid: [W / 2, D / 2, H / 2],
        bbox: [0, 0, 0, W, D, H],
      },
    });
  }

  {
    const W = 40;
    const D = 30;
    const H = 12;
    const r = 6;
    const a2d = W * D - Math.PI * r * r;
    cases.push({
      id: 'bool-diff-cylinder-through-bore',
      category: 'boolean',
      title: '40x30x12 block minus centered R=6 cylindrical through-bore',
      source: 'Exact analytic curved Boolean difference',
      formula: 'V = (1200 - 36*pi)*12; A = 2*A2d + (140 + 12*pi)*12; C = [20,15,6]',
      build: () => {
        const a = createBoxBrep(W, D, H, { origin: [0, 0, 0], id: 'blk' });
        const c = createCylinderBrep(r, H + 4, { center: [W / 2, D / 2, -2], id: 'bore' });
        return booleanAnalytic(a, c, 'difference', { id: 'd_cyl' });
      },
      expected: {
        volume: a2d * H,
        surfaceArea: 2 * a2d + (2 * (W + D) + 2 * Math.PI * r) * H,
        centroid: [W / 2, D / 2, H / 2],
        bbox: [0, 0, 0, W, D, H],
      },
    });
  }

  {
    // Steinmetz bicylinder: intersection of two orthogonal R=10 cylinders along Z and X
    const r = 10;
    cases.push({
      id: 'bool-intersect-steinmetz-bicylinder',
      category: 'boolean',
      title: 'Steinmetz bicylinder (orthogonal R=10 cylinder intersection)',
      source: 'Closed-form Steinmetz solid theorem',
      formula: 'V = (16/3)*r^3 = 5333.3333...; A = 16*r^2 = 1600; C = [0,0,0]',
      build: () => {
        const cz = createCylinderBrep(r, 40, { center: [0, 0, -20], id: 'cz' });
        const cx = transformBrep(createCylinderBrep(r, 40, { center: [0, 0, -20], id: 'cx' }), {
          // Rotate Z axis onto X axis: (x, y, z) -> (z, y, -x)
          matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
          offset: [0, 0, 0],
        });
        return booleanAnalytic(cz, cx, 'intersection', { id: 'steinmetz' });
      },
      expected: {
        volume: (16 / 3) * r * r * r,
        surfaceArea: 16 * r * r,
        centroid: [0, 0, 0],
        bbox: [-r, -r, -r, r, r, r],
      },
    });
  }

  {
    const W = 40;
    const D = 30;
    const H1 = 10;
    const r = 8;
    const H2 = 12;
    const V1 = W * D * H1;
    const V2 = Math.PI * r * r * H2;
    const V = V1 + V2;
    const cz = (V1 * (H1 / 2) + V2 * (H1 + H2 / 2)) / V;
    const A = 2 * (W * D + W * H1 + D * H1) + 2 * Math.PI * r * H2;
    cases.push({
      id: 'bool-union-boss-on-plate',
      category: 'boolean',
      title: '40x30x10 plate union centered R=8 H=12 cylindrical boss',
      source: 'Exact analytic curved Boolean union',
      formula: 'V = 40*30*10 + pi*64*12; A = A_plate + 2*pi*8*12; composite Z-COM',
      build: () => {
        const plate = createBoxBrep(W, D, H1, { origin: [0, 0, 0], id: 'pl' });
        const boss = createCylinderBrep(r, H2 + 2, { center: [W / 2, D / 2, H1 - 2], id: 'bs' });
        return booleanAnalytic(plate, boss, 'union', { id: 'u_boss' });
      },
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [W / 2, D / 2, cz],
        bbox: [0, 0, 0, W, D, H1 + H2],
      },
    });
  }

  // =========================================================================
  // 10. DRAFT (2)
  // =========================================================================
  {
    const L0 = 40;
    const W0 = 30;
    const H = 15;
    const deg = 5;
    const rad = (deg * Math.PI) / 180;
    const d = H * Math.tan(rad);
    const L1 = L0 - 2 * d;
    const W1 = W0 - 2 * d;
    // Exact integral of A(z) = (L0 - 2dt)(W0 - 2dt) for t = z/H in [0,1]:
    const V = H * (L0 * W0 - d * (L0 + W0) + (4 / 3) * d * d);
    const Mz = H * H * (0.5 * L0 * W0 - (2 / 3) * d * (L0 + W0) + d * d);
    const cz = Mz / V;
    const slant = H / Math.cos(rad);
    const A = L0 * W0 + L1 * W1 + slant * ((L0 + L1) + (W0 + W1));
    cases.push({
      id: 'draft-box-4walls-5deg',
      category: 'draft',
      title: '40x30x15 rectangular extrusion with 5-degree inward draft',
      source: 'Exact uniform-inset rectangular prismoid integral',
      formula: 'd = H*tan(5 deg); V = H*(LW - d(L+W) + (4/3)d^2); exact slant area & Z-COM',
      build: () => draftedExtrusion({
        id: 'dr_box',
        tag: 'dr_box',
        profile: rectLoop(-L0 / 2, -W0 / 2, L0 / 2, W0 / 2),
        z0: 0,
        z1: H,
        draft: deg,
      }),
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, 0, cz],
        bbox: [-L0 / 2, -W0 / 2, 0, L0 / 2, W0 / 2, H],
        faces: 6,
      },
    });
  }

  {
    const R0 = 12;
    const H = 20;
    const deg = 10;
    const rad = (deg * Math.PI) / 180;
    const R1 = R0 - H * Math.tan(rad);
    const s = H / Math.cos(rad);
    const V = (Math.PI * H / 3) * (R0 * R0 + R0 * R1 + R1 * R1);
    const A = Math.PI * (R0 * R0 + R1 * R1 + (R0 + R1) * s);
    const cz = (H / 4) * ((R0 * R0 + 2 * R0 * R1 + 3 * R1 * R1) / (R0 * R0 + R0 * R1 + R1 * R1));
    cases.push({
      id: 'draft-cylinder-10deg',
      category: 'draft',
      title: 'R=12 H=20 circular extrusion with 10-degree inward draft',
      source: 'Exact conical frustum draft integral',
      formula: 'R1 = R0 - H*tan(10 deg); V = (pi*H/3)(R0^2+R0*R1+R1^2); exact slant area & COM',
      build: () => draftedExtrusion({
        id: 'dr_cyl',
        tag: 'dr_cyl',
        profile: circleLoop(0, 0, R0),
        z0: 0,
        z1: H,
        draft: deg,
      }),
      expected: {
        volume: V,
        surfaceArea: A,
        centroid: [0, 0, cz],
        bbox: [-R0, -R0, 0, R0, R0, H],
      },
    });
  }

  // =========================================================================
  // 11. PATTERN & TRANSFORM (3)
  // =========================================================================
  cases.push({
    id: 'pattern-linear-3boxes',
    category: 'pattern',
    title: 'Linear pattern: 3x (10x10x8) boxes spaced 20 mm along X',
    source: 'Exact multi-body disjoint linear array',
    formula: 'V = 3*800 = 2400; A = 3*520 = 1560; C = [25,5,4]',
    build: () => evalPartBrep([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'b1', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'pat', kind: 'linear-pattern', target: 'b1', axis: 'x', count: 3, spacing: 20 },
    ], 'pat'),
    expected: {
      volume: 2400,
      surfaceArea: 1560,
      centroid: [25, 5, 4],
      bbox: [0, 0, 0, 50, 10, 8],
    },
  });

  {
    const r = 3;
    const h = 10;
    const R = 15;
    cases.push({
      id: 'pattern-circular-4cyls',
      category: 'pattern',
      title: 'Circular pattern: 4x (R=3, H=10) pins at radius 15 around Z',
      source: 'Exact 4-fold symmetric circular array',
      formula: 'V = 4*pi*r^2*h; A = 4*2*pi*r*(r+h); C = [0,0,5]',
      build: () => evalPartBrep([
        { id: 'sk', kind: 'sketch', profile: 'circle', center: [R, 0], radius: r },
        { id: 'p1', kind: 'extrude', sketch: 'sk', height: h },
        { id: 'cpat', kind: 'circular-pattern', target: 'p1', axis: 'z', angle: 90, count: 4 },
      ], 'cpat'),
      expected: {
        volume: 4 * Math.PI * r * r * h,
        surfaceArea: 4 * 2 * Math.PI * r * (r + h),
        centroid: [0, 0, h / 2],
        bbox: [-(R + r), -(R + r), 0, R + r, R + r, h],
      },
    });
  }

  cases.push({
    id: 'pattern-mirror-box-yz',
    category: 'pattern',
    title: 'Mirror of 10x12x8 block at x=[5,15] across YZ plane',
    source: 'Exact planar mirror transform',
    formula: 'V = 2*960 = 1920; A = 2*592 = 1184; C = [0,6,4]',
    build: () => evalPartBrep([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [5, 0], max: [15, 12] },
      { id: 'b1', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'm1', kind: 'mirror', target: 'b1', plane: 'yz', keep: true },
    ], 'm1'),
    expected: {
      volume: 1920,
      surfaceArea: 1184,
      centroid: [0, 6, 4],
      bbox: [-15, 0, 0, 15, 12, 8],
    },
  });

  // =========================================================================
  // 12. SHEET METAL (2)
  // =========================================================================
  cases.push({
    id: 'sheet-base-plate-60x40-t2',
    category: 'sheet-metal',
    title: '60x40 sheet-metal base flange (thickness t=2)',
    source: 'Exact flat sheet-metal plate',
    formula: 'V = 60*40*2 = 4800; A = 2*(2400+120+80) = 5200; C = [30,20,1]',
    build: () => evalPartBrep([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'sh', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.4 },
    ], 'sh'),
    expected: {
      volume: 4800,
      surfaceArea: 5200,
      centroid: [30, 20, 1],
      bbox: [0, 0, 0, 60, 40, 2],
      faces: 6,
    },
  });

  {
    // 60x40 sheet base (t=2, R=2) + 90-deg edge flange length=20 (material-inside, outer measure):
    // Base flat X in [0, 60 - (R+T)] = [0, 56], Z in [0, 2];
    // Quarter bend centered at (x=56, z=4), inner R=2, outer R+T=4;
    // Vertical leg X in [58, 60], Z in [4, 20] (length = 20 - 4 = 16).
    const A = 60;
    const B = 40;
    const T = 2;
    const R = 2;
    const Lout = 20;
    const setback = R + T; // 4
    const Lbase = A - setback; // 56
    const Lleg = Lout - setback; // 16
    const Vbase = Lbase * B * T;
    const Vbend = B * (Math.PI / 2) * T * (R + T / 2);
    const Vleg = Lleg * B * T;
    const V = Vbase + Vbend + Vleg;
    // Cross-section in XZ plane for centroid (Y is uniform [0, B], cy = B/2):
    const cxBase = Lbase / 2;
    const czBase = T / 2;
    // Quarter-annulus centered at (Lbase, R+T) in (+x, -z) quadrant:
    const rOut = R + T;
    const rIn = R;
    const rBar = (4 / (3 * Math.PI)) * ((rOut ** 3 - rIn ** 3) / (rOut ** 2 - rIn ** 2));
    const cxBend = Lbase + rBar;
    const czBend = (R + T) - rBar;
    const cxLeg = A - T / 2;
    const czLeg = setback + Lleg / 2;
    const cx = (Vbase * cxBase + Vbend * cxBend + Vleg * cxLeg) / V;
    const cz = (Vbase * czBase + Vbend * czBend + Vleg * czLeg) / V;
    // Surface area:
    // Top+bottom faces of base (2*Lbase*B) + outer+inner bend arcs (B*(pi/2)*(rIn+rOut)) + inner+outer faces of leg (2*Lleg*B)
    // + 2 end edges (2*T*B) + 2 XZ side profiles (2 * V/B)
    const surfArea = B * (2 * Lbase + (Math.PI / 2) * (rIn + rOut) + 2 * Lleg + 2 * T) + 2 * (V / B);
    cases.push({
      id: 'sheet-l-flange-90deg',
      category: 'sheet-metal',
      title: '60x40 sheet-metal L-bracket (t=2, R=2, 90-deg flange L=20)',
      source: 'Exact sheet-metal flat + quarter-annulus bend geometry',
      formula: 'V = B*T*(L_base + (pi/2)*(R+T/2) + L_leg); exact XZ centroid & total surface area',
      build: () => evalPartBrep([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [A, B] },
        { id: 'b', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: 0.4 },
        { id: 'fl', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: Lout, angle: 90, position: 'material-inside', measure: 'outer' },
      ], 'fl'),
      expected: {
        volume: V,
        surfaceArea: surfArea,
        centroid: [cx, B / 2, cz],
        bbox: [0, 0, 0, A, B, Lout],
      },
    });
  }

  // =========================================================================
  // 13. MULTI-VIEW SILHOUETTE CARVE (3)
  // =========================================================================
  {
    const r = 10;
    cases.push({
      id: 'carve-2view-steinmetz',
      category: 'carve',
      title: '2-view silhouette carve: Front R=10 circle x Side R=10 circle (Steinmetz)',
      source: 'Closed-form Steinmetz solid via 2-view silhouette intersection',
      formula: 'V = (16/3)*r^3; A = 16*r^2; C = [0,0,0]',
      build: () => carveSolidFromViews([
        { plane: 'front', outer: circleLoop(0, 0, r) },
        { plane: 'side', outer: circleLoop(0, 0, r) },
      ], { id: 'cv_st' }).brep,
      expected: {
        volume: (16 / 3) * r * r * r,
        surfaceArea: 16 * r * r,
        centroid: [0, 0, 0],
        bbox: [-r, -r, -r, r, r, r],
      },
    });
  }

  cases.push({
    id: 'carve-3view-rect-block',
    category: 'carve',
    title: '3-view silhouette carve: Front 40x20 x Top 40x30 x Side 30x20',
    source: 'Exact orthographic 3-view intersection box',
    formula: 'V = 40*30*20 = 24000; A = 2*(1200+800+600) = 5200; C = [0,0,0]',
    build: () => carveSolidFromViews([
      { plane: 'front', outer: rectLoop(-20, -10, 20, 10) },
      { plane: 'top', outer: rectLoop(-20, -15, 20, 15) },
      { plane: 'side', outer: rectLoop(-15, -10, 15, 10) },
    ], { id: 'cv_box' }).brep,
    expected: {
      volume: 24000,
      surfaceArea: 5200,
      centroid: [0, 0, 0],
      bbox: [-20, -15, -10, 20, 15, 10],
      faces: 6,
    },
  });

  {
    // 2-view carve: Top 30x20 rectangle x Front right-triangle wedge (-15,-10)->(15,-10)->(-15,10)
    // Solid is right triangular prism along Y of width 20: base area = 0.5*30*20 = 300, V = 300*20 = 6000
    const L = 30;
    const W = 20;
    const H = 20;
    const hyp = Math.hypot(L, H);
    cases.push({
      id: 'carve-2view-wedge',
      category: 'carve',
      title: '2-view silhouette carve: Top 30x20 rect x Front 30x20 wedge',
      source: 'Exact orthographic triangular wedge intersection',
      formula: 'V = (1/2)*30*20*20 = 6000; A = 600 + (50 + sqrt(1300))*20; C = [-5,0,-10/3]',
      build: () => carveSolidFromViews([
        { plane: 'top', outer: rectLoop(-L / 2, -W / 2, L / 2, W / 2) },
        {
          plane: 'front',
          outer: [
            { kind: 'line', start: [-L / 2, -H / 2] },
            { kind: 'line', start: [L / 2, -H / 2] },
            { kind: 'line', start: [-L / 2, H / 2] },
          ],
        },
      ], { id: 'cv_wedge' }).brep,
      expected: {
        volume: 0.5 * L * H * W,
        surfaceArea: L * H + (L + H + hyp) * W,
        centroid: [-L / 6, 0, -H / 6],
        bbox: [-L / 2, -W / 2, -H / 2, L / 2, W / 2, H / 2],
        faces: 5,
      },
    });
  }

  // --------------------------------------------------------------------------
  // Category 14: Mesh-to-CAD Analytic B-Rep Reconstruction (`mesh.convert`, #3608)
  // --------------------------------------------------------------------------
  {
    const L = 30, W = 20, H = 10;
    cases.push({
      id: 'mesh-convert-box',
      category: 'mesh-convert',
      title: 'mesh.convert: watertight triangle mesh of 30x20x10 box -> exact 6-plane B-Rep',
      source: 'Watertight triangle mesh reconstructed to exact analytic planes (#3608)',
      formula: 'V = 30*20*10 = 6000; A = 2*(600+300+200) = 2200; C = [15,10,5]',
      build: () => {
        const src = createBoxBrep(L, W, H, 'mc_box_src');
        const m = tessellateBrep(src);
        const res = mesh.convert({ positions: m.positions, indices: m.indices }, { id: 'mc_box' });
        if (!res.ok || !res.body) throw new Error(`mesh.convert failed: ${res.diagnostic?.diagnosticCode}`);
        if (res.recognizedFaces.plane !== 6 || res.unrecognizedTriangleCount !== 0) {
          throw new Error(`expected 6 planes / 0 unrecognized, got ${JSON.stringify(res.recognizedFaces)} / ${res.unrecognizedTriangleCount}`);
        }
        return res.body;
      },
      expected: {
        volume: L * W * H,
        surfaceArea: 2 * (L * W + L * H + W * H),
        centroid: [L / 2, W / 2, H / 2],
        bbox: [0, 0, 0, L, W, H],
        faces: 6,
      },
    });
  }

  {
    const r = 10, H = 25;
    cases.push({
      id: 'mesh-convert-cylinder',
      category: 'mesh-convert',
      title: 'mesh.convert: watertight triangle mesh of R=10, H=25 cylinder -> exact analytic B-Rep',
      source: 'Watertight cylinder mesh reconstructed to exact 2-plane + 2-cylinder B-Rep (#3608)',
      formula: 'V = pi*10^2*25; A = 2*pi*10^2 + 2*pi*10*25; C = [0,0,12.5]',
      build: () => {
        const src = createCylinderBrep(r, H, 'mc_cyl_src');
        const m = tessellateBrep(src, { linearDeflection: 0.05, angularDeflection: 0.15 });
        const res = mesh.convert({ positions: m.positions, indices: m.indices }, { id: 'mc_cyl' });
        if (!res.ok || !res.body) throw new Error(`mesh.convert failed: ${res.diagnostic?.diagnosticCode}`);
        if (res.recognizedFaces.plane !== 2 || res.recognizedFaces.cylinder !== 2 || res.unrecognizedTriangleCount !== 0) {
          throw new Error(`expected 2 planes + 2 cylinders / 0 unrecognized, got ${JSON.stringify(res.recognizedFaces)} / ${res.unrecognizedTriangleCount}`);
        }
        return res.body;
      },
      expected: {
        volume: Math.PI * r * r * H,
        surfaceArea: 2 * Math.PI * r * r + 2 * Math.PI * r * H,
        centroid: [0, 0, H / 2],
        bbox: [-r, -r, 0, r, r, H],
        faces: 4,
      },
    });
  }

  {
    const r = 12;
    cases.push({
      id: 'mesh-convert-sphere',
      category: 'mesh-convert',
      title: 'mesh.convert: watertight triangle mesh of R=12 sphere -> exact analytic B-Rep',
      source: 'Watertight sphere mesh reconstructed to exact spherical B-Rep (#3608)',
      formula: 'V = (4/3)*pi*12^3; A = 4*pi*12^2; C = [0,0,0]',
      build: () => {
        const src = revolveProfile({
          id: 'mc_sph_src',
          profile: [
            { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' },
            { kind: 'line', start: [0, r] },
          ],
          axis: { origin: [0, 0], direction: [0, 1] },
          angle: 360,
        });
        const m = tessellateBrep(src, { linearDeflection: 0.05, angularDeflection: 0.15 });
        const res = mesh.convert({ positions: m.positions, indices: m.indices }, { id: 'mc_sph' });
        if (!res.ok || !res.body) throw new Error(`mesh.convert failed: ${res.diagnostic?.diagnosticCode}`);
        if (res.recognizedFaces.sphere !== 2 || res.unrecognizedTriangleCount !== 0) {
          throw new Error(`expected 2 sphere faces / 0 unrecognized, got ${JSON.stringify(res.recognizedFaces)} / ${res.unrecognizedTriangleCount}`);
        }
        return res.body;
      },
      expected: {
        volume: (4 / 3) * Math.PI * r * r * r,
        surfaceArea: 4 * Math.PI * r * r,
        centroid: [0, 0, 0],
        bbox: [-r, -r, -r, r, r, r],
        faces: 2,
      },
    });
  }

  {
    const L = 40, W = 30, H = 12, r = 6;
    cases.push({
      id: 'mesh-convert-box-with-hole',
      category: 'mesh-convert',
      title: 'mesh.convert: 40x30x12 plate with R=6 through-hole mesh -> exact plane+cylinder B-Rep',
      source: 'Watertight holed-plate mesh reconstructed to exact 6-plane + 2-cylinder B-Rep (#3608)',
      formula: 'V = 40*30*12 - pi*6^2*12; A = 2*(1200+480+360) - 2*pi*36 + 2*pi*6*12; C = [0,0,6]',
      build: () => {
        const plate = brepFromPrismatic(prismaticFromProfile({ outer: rectLoop(-L / 2, -W / 2, L / 2, W / 2), from: 0, height: H, tag: 'pl' }), { id: 'pl' });
        const bore = brepFromPrismatic(prismaticFromProfile({ outer: circleLoop(0, 0, r), from: -2, height: H + 4, tag: 'br' }), { id: 'br' });
        const src = booleanAnalytic(plate, bore, 'difference', { id: 'mc_holed_src' });
        const m = tessellateBrep(src, { linearDeflection: 0.05, angularDeflection: 0.15 });
        const res = mesh.convert({ positions: m.positions, indices: m.indices }, { id: 'mc_holed' });
        if (!res.ok || !res.body) throw new Error(`mesh.convert failed: ${res.diagnostic?.diagnosticCode}`);
        if (res.recognizedFaces.plane !== 6 || res.recognizedFaces.cylinder !== 2 || res.unrecognizedTriangleCount !== 0) {
          throw new Error(`expected 6 planes + 2 cylinders / 0 unrecognized, got ${JSON.stringify(res.recognizedFaces)} / ${res.unrecognizedTriangleCount}`);
        }
        return res.body;
      },
      expected: {
        volume: L * W * H - Math.PI * r * r * H,
        surfaceArea: 2 * (L * W + L * H + W * H) - 2 * Math.PI * r * r + 2 * Math.PI * r * H,
        centroid: [0, 0, H / 2],
        bbox: [-L / 2, -W / 2, 0, L / 2, W / 2, H],
        faces: 8,
      },
    });
  }

  {
    const L = 40, W = 30, H1 = 10, r = 8, H2 = 15;
    const vBox = L * W * H1;
    const vBoss = Math.PI * r * r * H2;
    const cz = (vBox * (H1 / 2) + vBoss * (H1 + H2 / 2)) / (vBox + vBoss);
    cases.push({
      id: 'mesh-convert-box-plus-cylinder-boss',
      category: 'mesh-convert',
      title: 'mesh.convert: 40x30x10 box union R=8 H=15 cylinder boss mesh -> exact plane+cylinder B-Rep',
      source: 'Watertight box+cylinder union mesh reconstructed to exact 7-plane + 2-cylinder B-Rep (#3608)',
      formula: 'V = 40*30*10 + pi*8^2*15; A = 2*(1200+400+300) + 2*pi*8*15; C = [0,0,cz]',
      build: () => {
        const base = brepFromPrismatic(prismaticFromProfile({ outer: rectLoop(-L / 2, -W / 2, L / 2, W / 2), from: 0, height: H1, tag: 'bs' }), { id: 'bs' });
        const boss = brepFromPrismatic(prismaticFromProfile({ outer: circleLoop(0, 0, r), from: H1, height: H2, tag: 'bo' }), { id: 'bo' });
        const src = booleanAnalytic(base, boss, 'union', { id: 'mc_boss_src' });
        const m = tessellateBrep(src, { linearDeflection: 0.05, angularDeflection: 0.15 });
        const res = mesh.convert({ positions: m.positions, indices: m.indices }, { id: 'mc_boss' });
        if (!res.ok || !res.body) throw new Error(`mesh.convert failed: ${res.diagnostic?.diagnosticCode}`);
        if (res.recognizedFaces.plane !== 7 || res.recognizedFaces.cylinder !== 2 || res.unrecognizedTriangleCount !== 0) {
          throw new Error(`expected 7 planes + 2 cylinders / 0 unrecognized, got ${JSON.stringify(res.recognizedFaces)} / ${res.unrecognizedTriangleCount}`);
        }
        return res.body;
      },
      expected: {
        volume: vBox + vBoss,
        surfaceArea: 2 * (L * W + L * H1 + W * H1) + 2 * Math.PI * r * H2,
        centroid: [0, 0, cz],
        bbox: [-L / 2, -W / 2, 0, L / 2, W / 2, H1 + H2],
        faces: 9,
      },
    });
  }

  return Object.freeze(cases);
}

export const ORACLE_CASES = buildOracleCases();

/**
 * Evaluates a single oracle case against strict B-Rep validation and exact closed-form
 * volume, surface area, centroid, and bounding-box tolerances.
 */
export function evaluateOracleCase(oracleCase, tolerances = ORACLE_DEFAULT_TOLERANCES) {
  const tol = { ...ORACLE_DEFAULT_TOLERANCES, ...(oracleCase.tolerances ?? {}), ...tolerances };
  const t0 = performance.now();
  let brep;
  try {
    brep = oracleCase.build();
  } catch (err) {
    return {
      id: oracleCase.id,
      category: oracleCase.category,
      title: oracleCase.title,
      source: oracleCase.source,
      formula: oracleCase.formula,
      trackedIssue: oracleCase.trackedIssue ?? null,
      status: oracleCase.trackedIssue ? 'tracked-discrepancy' : 'fail',
      passed: false,
      elapsedMs: performance.now() - t0,
      error: err instanceof Error ? err.message : String(err),
      failures: [`build threw: ${err instanceof Error ? err.message : String(err)}`],
      actual: null,
      expected: oracleCase.expected,
      errors: null,
    };
  }

  const check = checkBrep(brep, { strict: true });
  const mass = brepMassProperties(brep, 1);
  const surfaceArea = brepSurfaceArea(brep);
  const bbox = computeBrepBbox(brep);
  const elapsedMs = performance.now() - t0;

  const exp = oracleCase.expected;
  const volumeRelErr = Math.abs(mass.volume - exp.volume) / Math.max(Math.abs(exp.volume), 1e-12);
  const areaRelErr = Math.abs(surfaceArea - exp.surfaceArea) / Math.max(Math.abs(exp.surfaceArea), 1e-12);
  const centroidAbsErr = Math.hypot(
    mass.centroid[0] - exp.centroid[0],
    mass.centroid[1] - exp.centroid[1],
    mass.centroid[2] - exp.centroid[2],
  );
  const bboxMaxErr = Math.max(
    ...bbox.map((v, i) => Math.abs(v - exp.bbox[i])),
  );

  const failures = [];
  if (!check.valid) {
    failures.push(`checkBrep(strict) failed: ${check.issues.slice(0, 3).join('; ')}`);
  }
  if (volumeRelErr > tol.volumeRel) {
    failures.push(`volume rel err ${volumeRelErr.toExponential(3)} > ${tol.volumeRel} (actual=${mass.volume}, expected=${exp.volume})`);
  }
  if (areaRelErr > tol.areaRel) {
    failures.push(`surfaceArea rel err ${areaRelErr.toExponential(3)} > ${tol.areaRel} (actual=${surfaceArea}, expected=${exp.surfaceArea})`);
  }
  if (centroidAbsErr > tol.centroidAbsMM) {
    failures.push(`centroid abs err ${centroidAbsErr.toExponential(3)} mm > ${tol.centroidAbsMM} (actual=[${mass.centroid.map(n => n.toFixed(4)).join(',')}], expected=[${exp.centroid.map(n => n.toFixed(4)).join(',')}])`);
  }
  if (bboxMaxErr > tol.bboxAbsMM) {
    failures.push(`bbox max err ${bboxMaxErr.toExponential(3)} mm > ${tol.bboxAbsMM} (actual=[${bbox.map(n => n.toFixed(3)).join(',')}], expected=[${exp.bbox.map(n => n.toFixed(3)).join(',')}])`);
  }
  if (exp.faces !== undefined && brep.faces.length !== exp.faces) {
    failures.push(`face count ${brep.faces.length} !== expected ${exp.faces}`);
  }
  if (exp.edges !== undefined && brep.edges.length !== exp.edges) {
    failures.push(`edge count ${brep.edges.length} !== expected ${exp.edges}`);
  }

  const passed = failures.length === 0;
  const status = passed
    ? 'pass'
    : oracleCase.trackedIssue
      ? 'tracked-discrepancy'
      : 'fail';

  return {
    id: oracleCase.id,
    category: oracleCase.category,
    title: oracleCase.title,
    source: oracleCase.source,
    formula: oracleCase.formula,
    trackedIssue: oracleCase.trackedIssue ?? null,
    status,
    passed,
    elapsedMs,
    failures,
    actual: {
      valid: check.valid,
      volume: mass.volume,
      surfaceArea,
      centroid: mass.centroid,
      bbox,
      faces: brep.faces.length,
      edges: brep.edges.length,
      massMethod: mass.method,
    },
    expected: exp,
    errors: {
      volumeRelErr,
      areaRelErr,
      centroidAbsErr,
      bboxMaxErr,
    },
  };
}

/**
 * Runs the complete oracle suite (or a caller-supplied list of cases) and returns
 * a deterministic structured report with match rate, per-category stats, and tracked discrepancies.
 */
export function runOracleSuite(cases = ORACLE_CASES, options = {}) {
  const minMatchRate = options.minMatchRate ?? ORACLE_MIN_MATCH_RATE;
  const t0 = performance.now();
  const results = cases.map(c => evaluateOracleCase(c, options.tolerances));
  const totalElapsedMs = performance.now() - t0;

  const passedCount = results.filter(r => r.passed).length;
  const trackedDiscrepancies = results.filter(r => r.status === 'tracked-discrepancy');
  const untrackedFailures = results.filter(r => r.status === 'fail');
  const total = results.length;
  const matchRate = total > 0 ? passedCount / total : 0;

  const byCategoryMap = new Map();
  for (const r of results) {
    const entry = byCategoryMap.get(r.category) ?? { category: r.category, total: 0, passed: 0, tracked: 0, failed: 0 };
    entry.total++;
    if (r.passed) entry.passed++;
    else if (r.status === 'tracked-discrepancy') entry.tracked++;
    else entry.failed++;
    byCategoryMap.set(r.category, entry);
  }
  const byCategory = [...byCategoryMap.values()];

  const maxVolumeRelErr = Math.max(0, ...results.map(r => r.errors?.volumeRelErr ?? 0));
  const maxAreaRelErr = Math.max(0, ...results.map(r => r.errors?.areaRelErr ?? 0));
  const maxCentroidAbsErr = Math.max(0, ...results.map(r => r.errors?.centroidAbsErr ?? 0));
  const maxBboxAbsErr = Math.max(0, ...results.map(r => r.errors?.bboxMaxErr ?? 0));

  const ok = untrackedFailures.length === 0 && matchRate >= minMatchRate && total >= (options.minCases ?? ORACLE_MIN_CASES);

  return {
    schema: 'barocss-cad-analytic-oracle',
    version: 1,
    ok,
    total,
    passed: passedCount,
    trackedDiscrepancyCount: trackedDiscrepancies.length,
    untrackedFailureCount: untrackedFailures.length,
    matchRate,
    minMatchRate,
    totalElapsedMs,
    tolerances: { ...ORACLE_DEFAULT_TOLERANCES, ...(options.tolerances ?? {}) },
    worstErrors: {
      maxVolumeRelErr,
      maxAreaRelErr,
      maxCentroidAbsErr,
      maxBboxAbsErr,
    },
    byCategory,
    trackedDiscrepancies,
    untrackedFailures,
    results,
  };
}

function fmtPct(v) {
  return `${(v * 100).toFixed(1)}%`;
}

function fmtSci(v) {
  if (!Number.isFinite(v)) return 'n/a';
  if (v === 0) return '0';
  return v.toExponential(2);
}

export function formatOracleSummary(report) {
  const lines = [];
  lines.push('=== BaroCSS CAD Closed-Form Analytic Oracle Verification (#3602) ===');
  lines.push(
    `Match Rate: ${report.passed}/${report.total} (${fmtPct(report.matchRate)}) | `
      + `Tracked Discrepancies: ${report.trackedDiscrepancyCount} | `
      + `Untracked Failures: ${report.untrackedFailureCount} | `
      + `Duration: ${report.totalElapsedMs.toFixed(0)} ms`,
  );
  lines.push(
    `Worst Observed Errors: volRel=${fmtSci(report.worstErrors.maxVolumeRelErr)} (tol ${report.tolerances.volumeRel}), `
      + `areaRel=${fmtSci(report.worstErrors.maxAreaRelErr)} (tol ${report.tolerances.areaRel}), `
      + `centroid=${fmtSci(report.worstErrors.maxCentroidAbsErr)} mm (tol ${report.tolerances.centroidAbsMM}), `
      + `bbox=${fmtSci(report.worstErrors.maxBboxAbsErr)} mm (tol ${report.tolerances.bboxAbsMM})`,
  );
  lines.push('');
  lines.push('| Category | Passed | Total | Match Rate |');
  lines.push('| --- | ---: | ---: | ---: |');
  for (const c of report.byCategory) {
    lines.push(`| ${c.category} | ${c.passed} | ${c.total} | ${fmtPct(c.passed / c.total)} |`);
  }
  if (report.trackedDiscrepancies.length > 0) {
    lines.push('');
    lines.push('Tracked Discrepancies:');
    for (const d of report.trackedDiscrepancies) {
      lines.push(`  - ${d.id} (${d.trackedIssue}): ${d.failures.join(' | ')}`);
    }
  }
  if (report.untrackedFailures.length > 0) {
    lines.push('');
    lines.push('UNTRACKED FAILURES (CI GATE FAILED):');
    for (const f of report.untrackedFailures) {
      lines.push(`  - ${f.id}: ${f.failures.join(' | ')}`);
    }
  }
  return lines.join('\n');
}

export function formatOracleMarkdownDoc(report) {
  const lines = [];
  lines.push('# BaroCSS CAD Analytic Oracle Verification');
  lines.push('');
  lines.push(
    `> **Match Rate: ${report.passed} / ${report.total} (${fmtPct(report.matchRate)})** `
      + `— ${report.byCategory.length} operation categories, 0 external binary dependencies, strict B-Rep manifold verified.`,
  );
  lines.push('');
  lines.push('Every reference part in this suite is replayed deterministically from source using `@barocss/cad` (and `@barocss/cad-sheet` for sheet-metal parts) and checked against exact closed-form analytical derivations for **volume**, **surface area**, **centroid (COM)**, **axis-aligned bounding box**, and **strict B-Rep topology (`checkBrep({ strict: true })`)**.');
  lines.push('');
  lines.push('## Reproducing Locally');
  lines.push('');
  lines.push('```bash');
  lines.push('pnpm build:library');
  lines.push('pnpm check:oracle');
  lines.push('# JSON output:');
  lines.push('pnpm check:oracle -- --json');
  lines.push('```');
  lines.push('');
  lines.push('## Verification Tolerances & Worst Observed Error');
  lines.push('');
  lines.push('| Metric | Tolerance | Worst Observed Across All Passing Parts |');
  lines.push('| --- | ---: | ---: |');
  lines.push(`| Volume (relative) | \`${report.tolerances.volumeRel}\` | \`${fmtSci(report.worstErrors.maxVolumeRelErr)}\` |`);
  lines.push(`| Surface Area (relative) | \`${report.tolerances.areaRel}\` | \`${fmtSci(report.worstErrors.maxAreaRelErr)}\` |`);
  lines.push(`| Centroid / COM (absolute) | \`${report.tolerances.centroidAbsMM} mm\` | \`${fmtSci(report.worstErrors.maxCentroidAbsErr)} mm\` |`);
  lines.push(`| Bounding Box (absolute max) | \`${report.tolerances.bboxAbsMM} mm\` | \`${fmtSci(report.worstErrors.maxBboxAbsErr)} mm\` |`);
  lines.push('| B-Rep Validity | `checkBrep({ strict: true }).valid === true` | `100%` |');
  lines.push('');
  lines.push('## Coverage by Operation Category');
  lines.push('');
  lines.push('| Category | Passed | Total | Match Rate |');
  lines.push('| --- | ---: | ---: | ---: |');
  for (const c of report.byCategory) {
    lines.push(`| \`${c.category}\` | ${c.passed} | ${c.total} | ${fmtPct(c.passed / c.total)} |`);
  }
  lines.push('');
  lines.push('## Tracked Discrepancies');
  lines.push('');
  if (report.trackedDiscrepancies.length === 0) {
    lines.push(`None (${report.passed}/${report.total} exact closed-form matches). Any future discrepancy must be listed here with an active GitHub issue link — silent exclusions are prohibited by CI.`);
  } else {
    lines.push('| Part ID | Issue | Failure Details |');
    lines.push('| --- | --- | --- |');
    for (const d of report.trackedDiscrepancies) {
      lines.push(`| \`${d.id}\` | ${d.trackedIssue} | ${d.failures.join('; ')} |`);
    }
  }
  lines.push('');
  lines.push(`## Full Closed-Form Reference Catalog (${report.total} Parts)`);
  lines.push('');
  lines.push('| # | Part ID | Category | Status | Vol Rel Err | Area Rel Err | COM Err (mm) | Formula / Derivation Source |');
  lines.push('| ---: | --- | --- | --- | ---: | ---: | ---: | --- |');
  report.results.forEach((r, idx) => {
    const statusLabel = r.passed ? 'PASS' : r.trackedIssue ? `TRACKED (${r.trackedIssue})` : 'FAIL';
    const vErr = r.errors ? fmtSci(r.errors.volumeRelErr) : 'n/a';
    const aErr = r.errors ? fmtSci(r.errors.areaRelErr) : 'n/a';
    const cErr = r.errors ? fmtSci(r.errors.centroidAbsErr) : 'n/a';
    lines.push(
      `| ${idx + 1} | \`${r.id}\` | \`${r.category}\` | ${statusLabel} | \`${vErr}\` | \`${aErr}\` | \`${cErr}\` | ${r.formula} _(${r.source})_ |`,
    );
  });
  lines.push('');
  lines.push('---');
  lines.push('_Generated deterministically by `pnpm check:oracle -- --write-doc` (`scripts/oracle-suite.mjs`)._');
  lines.push('');
  return lines.join('\n');
}
