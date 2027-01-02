import type { WeightedGlyphSeg } from './glyphsHangul.js';

/**
 * Pure, deterministic geometric sans-serif vector glyph contours for rounded digits,
 * rounded Latin letters, degree (`°`), and diameter (`Ø`).
 *
 * Every contour is emitted as a strictly simple CCW outer polygon with optional
 * strictly simple CW inner counter-hole polygons (uniform stroke weight `T = 0.13`
 * on `[0..width] x [0..1]`), avoiding orthogonal 7-segment block artifacts and
 * minimizing boolean unions during B-Rep extrusion.
 */

export type Pt2 = readonly [number, number];

export interface GlyphContourDef {
  readonly outer: readonly Pt2[];
  readonly holes?: readonly (readonly Pt2[])[];
}

export interface GeometricGlyphDef {
  readonly width: number;
  readonly segs: readonly WeightedGlyphSeg[];
  readonly contours?: readonly GlyphContourDef[];
}

const W = 0.6;
const T = 0.13;
const HALF_T = T / 2;

function signedArea2(pts: readonly Pt2[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    sum += x0 * y1 - x1 * y0;
  }
  return sum;
}

function dedupeClosed(pts: readonly Pt2[]): Pt2[] {
  const out: Pt2[] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-5) {
      out.push(p);
    }
  }
  while (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-5) {
      out.pop();
    } else {
      break;
    }
  }
  return out;
}

function ensureWinding(pts: readonly Pt2[], ccw: boolean): Pt2[] {
  const clean = dedupeClosed(pts);
  const a2 = signedArea2(clean);
  if ((ccw && a2 < 0) || (!ccw && a2 > 0)) {
    return clean.slice().reverse();
  }
  return clean;
}

function arcPts(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startDeg: number,
  endDeg: number,
  steps: number,
): Pt2[] {
  const pts: Pt2[] = [];
  for (let i = 0; i <= steps; i++) {
    const deg = startDeg + ((endDeg - startDeg) * i) / steps;
    const rad = (deg * Math.PI) / 180;
    pts.push([cx + rx * Math.cos(rad), cy + ry * Math.sin(rad)]);
  }
  return pts;
}

function cubicPts(p0: Pt2, p1: Pt2, p2: Pt2, p3: Pt2, steps: number): Pt2[] {
  const pts: Pt2[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
    pts.push([x, y]);
  }
  return pts;
}

function dedupeOpen(pts: readonly Pt2[]): Pt2[] {
  const out: Pt2[] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-5) {
      out.push(p);
    }
  }
  return out;
}

function buildOffsetRibbon(rawCenter: readonly Pt2[], halfT = HALF_T): Pt2[] {
  const pts = dedupeOpen(rawCenter);
  const n = pts.length;
  const segNormals: [number, number][] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const len = Math.hypot(dx, dy);
    segNormals.push([-dy / len, dx / len]);
  }
  const left: Pt2[] = [];
  const right: Pt2[] = [];
  for (let i = 0; i < n; i++) {
    let mx: number;
    let my: number;
    if (i === 0) {
      [mx, my] = segNormals[0];
    } else if (i === n - 1) {
      [mx, my] = segNormals[n - 2];
    } else {
      const [n0x, n0y] = segNormals[i - 1];
      const [n1x, n1y] = segNormals[i];
      const denom = 1 + n0x * n1x + n0y * n1y;
      if (denom > 0.35) {
        mx = (n0x + n1x) / denom;
        my = (n0y + n1y) / denom;
        const mLen = Math.hypot(mx, my);
        if (mLen > 1.35) {
          mx = (mx / mLen) * 1.35;
          my = (my / mLen) * 1.35;
        }
      } else {
        const bx = n0x + n1x;
        const by = n0y + n1y;
        const bLen = Math.hypot(bx, by) || 1;
        mx = bx / bLen;
        my = by / bLen;
      }
    }
    left.push([pts[i][0] + mx * halfT, pts[i][1] + my * halfT]);
    right.push([pts[i][0] - mx * halfT, pts[i][1] - my * halfT]);
  }
  return ensureWinding([...right, ...left.reverse()], true);
}

function buildRoundedRectLoop(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rx: number,
  ry: number,
  qSteps = 4,
  ccw = true,
): Pt2[] {
  const pts: Pt2[] = [
    ...arcPts(x1 - rx, y0 + ry, rx, ry, -90, 0, qSteps),
    ...arcPts(x1 - rx, y1 - ry, rx, ry, 0, 90, qSteps),
    ...arcPts(x0 + rx, y1 - ry, rx, ry, 90, 180, qSteps),
    ...arcPts(x0 + rx, y0 + ry, rx, ry, 180, 270, qSteps),
  ];
  return ensureWinding(pts, ccw);
}

function buildEllipseLoop(cx: number, cy: number, rx: number, ry: number, sides: number, ccw: boolean): Pt2[] {
  const pts: Pt2[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return ensureWinding(pts, ccw);
}

function rotate180(pts: readonly Pt2[], cx: number, cy: number): Pt2[] {
  return pts.map(([x, y]) => [2 * cx - x, 2 * cy - y] as const);
}

function buildOContour(): GlyphContourDef {
  return {
    outer: buildRoundedRectLoop(0, 0, W, 1, 0.28, 0.28, 4, true),
    holes: [buildRoundedRectLoop(T, T, W - T, 1 - T, 0.15, 0.15, 4, false)],
  };
}

function buildDContour(): GlyphContourDef {
  const outer = ensureWinding(
    [[0, 0], [0.26, 0], ...arcPts(0.26, 0.5, 0.34, 0.5, -90, 90, 8), [0, 1]],
    true,
  );
  const hole = ensureWinding(
    [[T, T], [0.26, T], ...arcPts(0.26, 0.5, 0.21, 0.37, -90, 90, 8), [T, 1 - T]],
    false,
  );
  return { outer, holes: [hole] };
}

function buildPContour(): GlyphContourDef {
  const outer = ensureWinding(
    [
      [0, 0],
      [T, 0],
      [T, 0.44],
      [0.34, 0.44],
      ...arcPts(0.34, 0.72, 0.26, 0.28, -90, 90, 8),
      [0, 1],
    ],
    true,
  );
  const hole = ensureWinding(
    [[T, 0.57], [0.34, 0.57], ...arcPts(0.34, 0.72, 0.13, 0.15, -90, 90, 8), [T, 0.87]],
    false,
  );
  return { outer, holes: [hole] };
}

function buildRContour(): GlyphContourDef {
  const outer = ensureWinding(
    [
      [0, 0],
      [T, 0],
      [T, 0.44],
      [0.29, 0.44],
      [0.46, 0],
      [W, 0],
      ...arcPts(0.33, 0.72, 0.25, 0.28, -68, 90, 7),
      [0, 1],
    ],
    true,
  );
  const hole = ensureWinding(
    [[T, 0.57], [0.33, 0.57], ...arcPts(0.33, 0.72, 0.12, 0.15, -90, 90, 8), [T, 0.87]],
    false,
  );
  return { outer, holes: [hole] };
}

function buildBContour(): GlyphContourDef {
  const outer = ensureWinding(
    [
      [0, 0],
      [0.33, 0],
      ...arcPts(0.33, 0.275, 0.27, 0.275, -90, 70, 7),
      [0.41, 0.535],
      ...arcPts(0.32, 0.76, 0.24, 0.24, -68, 90, 7),
      [0, 1],
    ],
    true,
  );
  const lowHole = ensureWinding(
    [[T, 0.125], [0.33, 0.125], ...arcPts(0.33, 0.29, 0.14, 0.165, -90, 90, 6), [T, 0.455]],
    false,
  );
  const highHole = ensureWinding(
    [[T, 0.58], [0.32, 0.58], ...arcPts(0.32, 0.7275, 0.115, 0.1475, -90, 90, 6), [T, 0.875]],
    false,
  );
  return { outer, holes: [lowHole, highHole] };
}

function buildCContour(): GlyphContourDef {
  const spine: Pt2[] = [
    ...arcPts(0.305, 0.72, 0.24, 0.215, 34, 180, 6),
    ...arcPts(0.305, 0.28, 0.24, 0.215, 180, 326, 6),
  ];
  return { outer: buildOffsetRibbon(spine, HALF_T) };
}

function buildGDef(): GeometricGlyphDef {
  const spine: Pt2[] = [
    ...arcPts(0.3, 0.72, 0.235, 0.215, 34, 180, 6),
    ...arcPts(0.3, 0.28, 0.235, 0.215, 180, 360, 7),
    [0.535, 0.49],
  ];
  return {
    width: W,
    segs: [[0.34, 0.48, 0.535, 0.48]],
    contours: [{ outer: buildOffsetRibbon(spine, HALF_T) }],
  };
}

function buildUContour(): GlyphContourDef {
  const spine: Pt2[] = [
    [HALF_T, 1],
    ...arcPts(0.3, 0.28, 0.235, 0.215, 180, 360, 8),
    [W - HALF_T, 1],
  ];
  return { outer: buildOffsetRibbon(spine, HALF_T) };
}

function buildJContour(): GlyphContourDef {
  const spine: Pt2[] = [
    [0.455, 1],
    ...arcPts(0.245, 0.26, 0.21, 0.195, 0, -158, 7),
  ];
  return { outer: buildOffsetRibbon(spine, HALF_T) };
}

function buildSContour(): GlyphContourDef {
  const upperArc = arcPts(0.3, 0.735, 0.225, 0.2, 26, 195, 7);
  const lowerArc = arcPts(0.3, 0.265, 0.235, 0.2, 15, -158, 7);
  const bridge = cubicPts(upperArc[upperArc.length - 1], [0.13, 0.525], [0.47, 0.475], lowerArc[0], 6);
  return { outer: buildOffsetRibbon([...upperArc, ...bridge, ...lowerArc], HALF_T) };
}

function build2Def(): GeometricGlyphDef {
  const upperArc = arcPts(0.3, 0.735, 0.225, 0.2, 162, -16, 7);
  const diag = cubicPts(upperArc[upperArc.length - 1], [0.46, 0.48], [0.22, 0.28], [0.068, 0.055], 6);
  return {
    width: W,
    segs: [[HALF_T, HALF_T, W - HALF_T, HALF_T]],
    contours: [{ outer: buildOffsetRibbon([...upperArc, ...diag], HALF_T) }],
  };
}

function build3Contour(): GlyphContourDef {
  // Single smooth CCW double-bowl polygon with crisp pinched waist (zero boolean unions).
  const outer = ensureWinding(
    [
      ...arcPts(0.3, 0.295, 0.3, 0.295, -154, 50, 8),
      [0.425, 0.54],
      ...arcPts(0.295, 0.75, 0.265, 0.25, -48, 154, 8),
      ...arcPts(0.295, 0.735, 0.135, 0.135, 154, -90, 7),
      [0.2, 0.6],
      [0.2, 0.46],
      ...arcPts(0.3, 0.295, 0.17, 0.165, 90, -154, 7),
    ],
    true,
  );
  return { outer };
}

function build5Def(): GeometricGlyphDef {
  const lowerSpine: Pt2[] = [
    [0.09, 0.525],
    ...arcPts(0.3, 0.33, 0.235, 0.265, 118, -154, 10),
  ];
  const topStem = ensureWinding(
    [
      [0.05, 0.5],
      [0.18, 0.5],
      [0.18, 1 - T],
      [0.54, 1 - T],
      [0.54, 1],
      [0.05, 1],
    ],
    true,
  );
  return {
    width: W,
    segs: [],
    contours: [{ outer: buildOffsetRibbon(lowerSpine, HALF_T) }, { outer: topStem }],
  };
}

function build6Contour(): GlyphContourDef {
  const outer = ensureWinding(
    [
      ...arcPts(0.3, 0.295, 0.3, 0.295, 180, 484.5, 11),
      [T, 0.69],
      ...arcPts(0.33, 0.69, 0.2, 0.18, 180, 35, 6),
      ...arcPts(0.33, 0.69, 0.33, 0.31, 35, 180, 6),
    ],
    true,
  );
  const hole = buildEllipseLoop(0.3, 0.295, 0.17, 0.165, 12, false);
  return { outer, holes: [hole] };
}

function build9Contour(): GlyphContourDef {
  const six = build6Contour();
  return {
    outer: ensureWinding(rotate180(six.outer, 0.3, 0.5), true),
    holes: [ensureWinding(rotate180(six.holes![0], 0.3, 0.5), false)],
  };
}

function build8Contour(): GlyphContourDef {
  const outer = ensureWinding(
    [
      ...arcPts(0.3, 0.285, 0.3, 0.285, -90, 62.5, 7),
      ...arcPts(0.3, 0.755, 0.265, 0.245, -62, 242, 12),
      ...arcPts(0.3, 0.285, 0.3, 0.285, 117.5, 270, 7),
    ],
    true,
  );
  const lowHole = buildEllipseLoop(0.3, 0.285, 0.17, 0.16, 12, false);
  const highHole = buildEllipseLoop(0.3, 0.735, 0.135, 0.14, 12, false);
  return { outer, holes: [lowHole, highHole] };
}

function buildDegreeContour(): GlyphContourDef {
  return {
    outer: buildEllipseLoop(0.19, 0.79, 0.145, 0.145, 12, true),
    holes: [buildEllipseLoop(0.19, 0.79, 0.075, 0.075, 12, false)],
  };
}

function buildInfinityContour(): GlyphContourDef {
  // Single non-self-overlapping CCW horizontal figure-8 outer contour with two
  // non-touching CW inner eye holes (zero 4-way crossings or overlapping strokes).
  const cy = 0.5;
  const lc = 0.24;
  const rc = 0.62;
  const rOut = 0.22;
  const rIn = 0.11;
  const halfSpan = (rc - lc) * 0.5;
  const pinchDeg = (Math.acos(halfSpan / rOut) * 180) / Math.PI;
  const outer = ensureWinding(
    [
      ...arcPts(lc, cy, rOut, rOut, pinchDeg, 360 - pinchDeg, 14),
      ...arcPts(rc, cy, rOut, rOut, 180 + pinchDeg, 540 - pinchDeg, 14),
    ],
    true,
  );
  const leftHole = buildEllipseLoop(lc, cy, rIn, rIn, 12, false);
  const rightHole = buildEllipseLoop(rc, cy, rIn, rIn, 12, false);
  return { outer, holes: [leftHole, rightHole] };
}

export const GEOMETRIC_GLYPHS: Readonly<Record<string, GeometricGlyphDef>> = {
  B: { width: W, segs: [], contours: [buildBContour()] },
  C: { width: W, segs: [], contours: [buildCContour()] },
  D: { width: W, segs: [], contours: [buildDContour()] },
  G: buildGDef(),
  J: { width: 0.54, segs: [], contours: [buildJContour()] },
  O: { width: W, segs: [], contours: [buildOContour()] },
  P: { width: W, segs: [], contours: [buildPContour()] },
  Q: { width: W, segs: [[0.36, 0.24, 0.56, 0.04, 0.9]], contours: [buildOContour()] },
  R: { width: W, segs: [], contours: [buildRContour()] },
  S: { width: W, segs: [], contours: [buildSContour()] },
  U: { width: W, segs: [], contours: [buildUContour()] },
  '0': { width: W, segs: [[0.11, 0.25, 0.49, 0.75, 0.72]], contours: [buildOContour()] },
  '2': build2Def(),
  '3': { width: W, segs: [], contours: [build3Contour()] },
  '5': build5Def(),
  '6': { width: W, segs: [], contours: [build6Contour()] },
  '8': { width: W, segs: [], contours: [build8Contour()] },
  '9': { width: W, segs: [], contours: [build9Contour()] },
  '°': { width: 0.38, segs: [], contours: [buildDegreeContour()] },
  'Ø': { width: W, segs: [[0.06, 0.08, 0.54, 0.92, 0.82]], contours: [buildOContour()] },
  '∞': { width: 0.86, segs: [], contours: [buildInfinityContour()] },
};
