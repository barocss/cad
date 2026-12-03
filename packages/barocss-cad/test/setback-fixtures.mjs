// Planar polyhedron B-rep fixtures for setback-corner tests (#829): every face a plane, every edge a line,
// shared vertices/edges and twin coedges built from CCW-from-outside polygon faces.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(...a); return a.map(x => x / l); };

/** A flat bilinear patch spanning the polygon's bounding rectangle in its own plane. */
function planeSurface(id, pts) {
  const o = pts[0], n = norm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
  const u = norm(sub(pts[1], pts[0])), v = cross(n, u);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of pts) {
    const d = sub(p, o), a = d[0] * u[0] + d[1] * u[1] + d[2] * u[2], b = d[0] * v[0] + d[1] * v[1] + d[2] * v[2];
    u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b);
  }
  const m = 1, at = (a, b) => [o[0] + a * u[0] + b * v[0], o[1] + a * u[1] + b * v[1], o[2] + a * u[2] + b * v[2]];
  return {
    surface: { kind: 'surface', id, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
      controlPoints: [[at(u0 - m, v0 - m), at(u0 - m, v1 + m)], [at(u1 + m, v0 - m), at(u1 + m, v1 + m)]], weights: [[1, 1], [1, 1]] },
    analytic: { kind: 'plane', origin: o, normal: n },
  };
}

/**
 * `points`: vertex positions; `faces`: { name, loop: [i, j, ...] } counter-clockwise seen from outside.
 * Edge names follow the kernel convention `faceA|faceB` (sorted).
 */
function polyhedron({ buildBrep, lineCurve }, tag, points, faces) {
  const vertices = points.map((p, i) => ({ id: `${tag}v${i}`, point: p }));
  const edgeOf = new Map(), edges = [], faceNamesOf = new Map();
  for (const f of faces) for (let k = 0; k < f.loop.length; k++) {
    const a = f.loop[k], b = f.loop[(k + 1) % f.loop.length], key = a < b ? `${a}_${b}` : `${b}_${a}`;
    const list = faceNamesOf.get(key) ?? []; list.push(f.name); faceNamesOf.set(key, list);
  }
  const faceInputs = faces.map((f, fi) => {
    const uses = f.loop.map((a, k) => {
      const b = f.loop[(k + 1) % f.loop.length], key = a < b ? `${a}_${b}` : `${b}_${a}`;
      let e = edgeOf.get(key);
      if (!e) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        e = { id: `${tag}e${edges.length}`, name: `${tag}.${[...faceNamesOf.get(key)].sort().join(`|${tag}.`)}`, vertices: [vertices[lo].id, vertices[hi].id], curve: lineCurve(`${tag}c${edges.length}`, points[lo], points[hi]) };
        edgeOf.set(key, e); edges.push(e);
      }
      return { edge: e.id, sense: a < b ? 'forward' : 'reversed' };
    });
    const { surface, analytic } = planeSurface(`${tag}s${fi}`, f.loop.map(i => points[i]));
    return { id: `f${fi}`, name: `${tag}.${f.name}`, surface, sense: 'forward', analytic, loops: [{ kind: 'outer', uses }] };
  });
  return buildBrep({ source: { family: 'test', id: tag }, vertices, edges, bodies: [{ id: tag, kind: 'solid', shells: [{ id: 's', closed: true, faces: faceInputs }] }] });
}

/** Four triangular roof faces meet at the saddle. Radial edges alternate between ridges and valleys. */
export function saddleBlock(kernel, tag, side, h, rise) {
  const c = side / 2;
  const ring = [[0, -c], [c, 0], [0, c], [-c, 0]];
  const points = [
    ...ring.map(([x, y]) => [x, y, 0]),
    ...ring.map(([x, y], i) => [x, y, h + (i % 2 ? -rise : rise)]),
    [0, 0, h],
  ];
  const faces = [{ name: 'bottom', loop: [3, 2, 1, 0] }];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    faces.push({ name: 'side' + i, loop: [i, j, j + 4, i + 4] });
    faces.push({ name: 'roof' + i, loop: [i + 4, j + 4, 8] });
  }
  return polyhedron(kernel, tag, points, faces);
}
