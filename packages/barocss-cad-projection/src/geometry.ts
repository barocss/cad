import { assertValidBrep, buildBrep, lineCurve, tessellateBrep } from '@barocss/cad/brep';
import { facetBrepsFromTriangles } from '@barocss/cad/mesh';
import { curveDomain, extractSurfaceBoundary, surfaceDomain, surfaceEvaluator, type Brep, type HiddenLineCurve, type Point, type Surface } from '@barocss/cad';
import type { ProjectionItem, ProjectionTrimLoop } from './scene-types.js';

export interface AdaptedProjectionItem {
  breps: Brep[];
  curves: HiddenLineCurve[];
  diagnostics: { code: string; message: string }[];
  empty?: string;
}
export interface GeometryAdapterOptions { chordTolerance?: number; surfaceSegments?: number }
type UV = readonly [number, number];
type Segment = { a: UV; b: UV };
const cross = (a: UV, b: UV) => a[0] * b[1] - a[1] * b[0];
const delta = (a: UV, b: UV): UV => [a[0] - b[0], a[1] - b[1]];

/** Empty results carry an explicit explanation, independent of hidden objects. */
export function projectionEmptyReason(reason: unknown): string {
  if (typeof reason !== 'string' || !reason.trim()) throw new Error('An empty projection item requires a nonempty textual reason.');
  return reason.trim();
}

/** Adapt actual geometry; free curves remain curves, and open surfaces remain sheets. */
export function adaptProjectionItem(item: ProjectionItem, options: GeometryAdapterOptions = {}): AdaptedProjectionItem {
  const result: AdaptedProjectionItem = { breps: [], curves: [], diagnostics: [] }, name = encodeURIComponent(item.id);
  if (item.kind === 'empty') return { ...result, empty: projectionEmptyReason(item.reason) };
  if (item.kind === 'hidden' || item.hidden) return { ...result, empty: 'The item is hidden.' };
  if (item.kind === 'brep') {
    try {
      assertValidBrep(item.brep);
    } catch (cause) {
      const details = (cause as { details?: { issues?: readonly string[] } } | null)?.details;
      const reason = Array.isArray(details?.issues) && details.issues.length
        ? details.issues.join('; ')
        : (cause instanceof Error ? cause.message : String(cause));
      throw new Error(`Invalid native B-rep: ${reason}`);
    }
    if ([item.brep.bodies, item.brep.shells, item.brep.faces, item.brep.loops, item.brep.coedges, item.brep.edges, item.brep.vertices].every(topology => topology.length === 0)) return { ...result, empty: 'The valid native B-rep is an empty result.' };
    if (!item.brep.faces.length && !item.brep.edges.length) throw new Error('The native B-rep contains no geometry.');
    result.breps.push(item.brep); return result;
  }
  if (item.kind === 'curve') {
    const domain = curveDomain(item.curve), interval = item.interval ?? domain;
    if (interval.length !== 2 || !interval.every(Number.isFinite) || Math.min(...interval) < domain[0] || Math.max(...interval) > domain[1] || interval[0] === interval[1]) throw new Error('The curve interval must have positive extent inside its native domain.');
    result.curves.push({ name: `${name}/curve`, curve: item.curve, interval, ...(options.chordTolerance === undefined ? {} : { chordTolerance: options.chordTolerance }) });
    return result;
  }
  if (item.kind === 'mesh') {
    const mesh = checkedMesh(item.positions, item.indices);
    result.breps = meshBreps(mesh.positions, mesh.indices, item.open !== false, result.diagnostics);
    result.diagnostics.push({ code: 'TRIANGLE_GEOMETRY', message: 'The input is rendered as triangle geometry, without analytic surface reconstruction. Native facet normalization may weld vertices within 1e-12 mm; dropped nonzero triangles trigger an explicit fallback or failure.' });
    return result;
  }
  const domain = surfaceDomain(item.surface);
  const n = options.surfaceSegments ?? 24;
  if (!Number.isInteger(n) || n < 2 || n > 128) throw new Error('surfaceSegments must be an integer from 2 to 128.');
  if (!item.trims?.length) {
    try {
      const sheet = untrimmedSheet(item.surface);
      assertValidBrep(sheet);
      tessellateBrep(sheet, { segmentsPerQuarter: 4 });
      result.breps.push(sheet); return result;
    } catch (cause) {
      result.diagnostics.push({ code: 'SURFACE_NATIVE_FALLBACK', message: `The whole-domain native sheet needs sampled geometry: ${cause instanceof Error ? cause.message : String(cause)}` });
    }
  }
  const uvMesh = trimmedSurfaceMesh(item.surface, item.trims ?? [], n);
  if (!uvMesh.indices.length) return { ...result, empty: 'The intersection of the requested kept UV regions is empty.' };
  if (uvMesh.collapsedTriangles) result.diagnostics.push({ code: 'COLLAPSED_SURFACE_TRIANGLES', message: `${uvMesh.collapsedTriangles} generated triangles collapse to zero physical area at the surface parameterization and are omitted; nonzero-area triangles are retained.` });
  result.breps = meshBreps(uvMesh.positions, uvMesh.indices, true, result.diagnostics);
  result.diagnostics.push({ code: 'SURFACE_TESSELLATION', message: 'UV trim polygons are split at all boundary intersections before surface sampling. Curved surface triangles and trim traces are sampled geometry, not exact NURBS silhouettes or certified error bounds.' });
  // Keep the validated native domain in this adapter's execution path even for empty/trimmed inputs.
  void domain;
  return result;
}

function untrimmedSheet(surface: Surface): Brep {
  const boundaries = ['v-min', 'u-max', 'v-max', 'u-min'] as const;
  const curves = boundaries.map((boundary, i) => extractSurfaceBoundary(surface, { boundary, id: `boundary_${i}` }));
  const vertices = curves.map((curve, i) => ({ id: `v${i}`, point: [...curve.controlPoints[0]] as Point }));
  return buildBrep({ source: { family: 'projection-surface', id: surface.id }, vertices,
    edges: curves.map((curve, i) => ({ id: `e${i}`, name: `boundary${i}`, curve, vertices: [`v${i}`, `v${(i + 1) % 4}`] as const })),
    bodies: [{ id: 'sheet', kind: 'sheet', shells: [{ id: 'open', closed: false, faces: [{ id: 'surface', name: surface.id, surface, sense: 'forward', loops: [{ kind: 'outer', uses: curves.map((_, i) => ({ edge: `e${i}`, sense: 'forward' as const })) }] }] }] }] });
}

function checkedMesh(positions: ArrayLike<number>, indices: ArrayLike<number> | null) {
  if (!positions || !Number.isInteger(positions.length) || positions.length < 9 || positions.length % 3 || positions.length > 3000000) throw new Error('Mesh positions require finite XYZ triples within the projection vertex budget.');
  const pLen = positions.length, vCount = pLen / 3;
  const p = new Float64Array(pLen);
  for (let i = 0; i < pLen; i++) {
    const v = positions[i];
    if (!Number.isFinite(v) || Math.abs(v) > 1e6) throw new Error('Mesh coordinates must be finite and within 1e6 mm.');
    p[i] = v;
  }
  let idx: Uint32Array;
  if (indices === null) {
    if (vCount % 3 || vCount > 600000) throw new Error('Mesh indices must reference existing vertices and stay within the triangle budget.');
    idx = new Uint32Array(vCount);
    for (let i = 0; i < vCount; i++) idx[i] = i;
  } else {
    if (!indices || !Number.isInteger(indices.length) || !indices.length || indices.length % 3) throw new Error('Mesh indices require triangle triples.');
    const iLen = indices.length;
    if (iLen > 600000) throw new Error('Mesh indices must reference existing vertices and stay within the triangle budget.');
    idx = new Uint32Array(iLen);
    for (let i = 0; i < iLen; i++) {
      const v = indices[i];
      if (!Number.isInteger(v) || v < 0 || v >= vCount) throw new Error('Mesh indices must reference existing vertices and stay within the triangle budget.');
      idx[i] = v;
    }
  }
  for (let k = 0; k < idx.length; k += 3) {
    const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3;
    const x0 = p[b] - p[a], x1 = p[b + 1] - p[a + 1], x2 = p[b + 2] - p[a + 2];
    const y0 = p[c] - p[a], y1 = p[c + 1] - p[a + 1], y2 = p[c + 2] - p[a + 2];
    if (!(Math.hypot(x1 * y2 - x2 * y1, x2 * y0 - x0 * y2, x0 * y1 - x1 * y0) > 0)) throw new Error(`Mesh triangle ${k / 3} is degenerate.`);
  }
  return { positions: p, indices: idx };
}

function meshBreps(positions: Float64Array, indices: Uint32Array, open: boolean, diagnostics: AdaptedProjectionItem['diagnostics']): Brep[] {
  let dropped = false;
  try {
    const breps = facetBrepsFromTriangles(positions, indices, { id: 'projection_mesh', open, weldDistance: 1e-12, maximumTriangles: 200000 });
    const retained = breps.reduce((sum, brep) => sum + brep.faces.reduce((n, face) => n + (face.surface.kind === 'facets' ? face.surface.indices.length / 3 : 0), 0), 0);
    if (retained !== indices.length / 3) { dropped = true; throw new Error('Native mesh welding would omit one or more supplied triangles.'); }
    return breps;
  } catch (cause) {
    // A triangle soup can be a valid display representation without being a manifold shell.
    if (!open && !dropped) throw cause;
    if (indices.length / 3 > 20000) throw new Error('The non-manifold triangle-sheet fallback exceeds 20000 triangles.');
    diagnostics.push({ code: 'TRIANGLE_SHEETS', message: `The mesh is represented by independent open triangle sheets, without a manifold/solid claim: ${cause instanceof Error ? cause.message : String(cause)}` });
    return Array.from({ length: indices.length / 3 }, (_, t) => {
      const p = [0, 1, 2].map(k => Array.from(positions.subarray(indices[3 * t + k] * 3, indices[3 * t + k] * 3 + 3)) as Point);
      const id = `triangle${t}`, edgeIds = p.map((_, k) => `${id}_e${k}`), bounds = new Float64Array(6);
      for (let k = 0; k < 3; k++) { bounds[k] = Math.min(...p.map(q => q[k])); bounds[k + 3] = Math.max(...p.map(q => q[k])); }
      return buildBrep({ source: { family: 'projection-triangle-sheet', id }, vertices: p.map((point, k) => ({ id: `${id}_v${k}`, point })),
        edges: p.map((a, k) => ({ id: edgeIds[k], name: `${id}.edge${k}`, curve: lineCurve(`${id}_c${k}`, a, p[(k + 1) % 3]), vertices: [`${id}_v${k}`, `${id}_v${(k + 1) % 3}`] as const })),
        bodies: [{ id, kind: 'sheet', shells: [{ id: 'open', closed: false, faces: [{ id: 'face', name: `${id}.face`, sense: 'forward', surface: { kind: 'facets', id: `${id}_patch`, positions: Float64Array.from(p.flat()), indices: Uint32Array.of(0, 1, 2), bounds }, loops: [{ kind: 'outer', uses: edgeIds.map(edge => ({ edge, sense: 'forward' as const })) }] }] }] }] });
    });
  }
}

function inside(loop: readonly UV[], p: UV): boolean {
  let hit = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i], b = loop[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}
const yAt = (s: Segment, x: number) => s.a[1] + (s.b[1] - s.a[1]) * (x - s.a[0]) / (s.b[0] - s.a[0]);

/** Vertical decomposition of the actual polygon arrangement; grid sampling cannot erase a small hole. */
export function trimmedSurfaceMesh(surface: Surface, trims: readonly ProjectionTrimLoop[], subdivisions = 24): { positions: Float64Array; indices: Uint32Array; collapsedTriangles: number } {
  const domain = surfaceDomain(surface), su = domain.u[1] - domain.u[0], sv = domain.v[1] - domain.v[0], evaluate = surfaceEvaluator(surface);
  if (![su, sv].every(x => Number.isFinite(x) && x > 0)) throw new Error('The surface domain must have finite positive spans.');
  if (!Number.isInteger(subdivisions) || subdivisions < 2 || subdivisions > 128 || trims.length > 64) throw new Error('Surface sampling or trim-loop budget exceeded.');
  const loops = trims.map(loop => {
    if (loop.keep !== 'inside' && loop.keep !== 'outside' || loop.uv.length < 3 || loop.uv.length > 512) throw new Error('A trim needs a simple polygon with at least three UV points and a valid keep side.');
    let uv: UV[] = loop.uv.map(p => {
      if (p.length !== 2 || !p.every(Number.isFinite)) throw new Error('Trim UV coordinates must be finite pairs.');
      const q: UV = [(p[0] - domain.u[0]) / su, (p[1] - domain.v[0]) / sv];
      if (!q.every(x => Number.isFinite(x) && Math.abs(x) <= 1e6)) throw new Error('Trim coordinates exceed the normalized domain budget.');
      return q;
    });
    if (uv[0][0] === uv[uv.length - 1][0] && uv[0][1] === uv[uv.length - 1][1]) uv = uv.slice(0, -1);
    if (uv.length < 3 || uv.some((p, i) => p[0] === uv[(i + 1) % uv.length][0] && p[1] === uv[(i + 1) % uv.length][1])) throw new Error('A trim polygon has a repeated adjacent point.');
    const touches = (a: UV, b: UV, c: UV, d: UV) => {
      const turn = (p: UV, q: UV, r: UV) => cross(delta(q, p), delta(r, p));
      const ac = turn(a, b, c), ad = turn(a, b, d), ca = turn(c, d, a), cb = turn(c, d, b);
      if (ac === 0 && ad === 0) return Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) && Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1]));
      return (ac === 0 || ad === 0 || ac < 0 !== ad < 0) && (ca === 0 || cb === 0 || ca < 0 !== cb < 0);
    };
    for (let i = 0; i < uv.length; i++) for (let j = i + 1; j < uv.length; j++) {
      if (j === i + 1 || i === 0 && j === uv.length - 1) continue;
      if (touches(uv[i], uv[(i + 1) % uv.length], uv[j], uv[(j + 1) % uv.length])) throw new Error('A trim polygon intersects or touches itself.');
    }
    const area = uv.reduce((a, p, i) => a + cross(p, uv[(i + 1) % uv.length]), 0);
    if (area === 0) throw new Error('A trim polygon has no represented signed area.');
    return { uv, keep: loop.keep };
  });
  const segments: Segment[] = [];
  for (const loop of loops) for (let i = 0; i < loop.uv.length; i++) segments.push({ a: loop.uv[i], b: loop.uv[(i + 1) % loop.uv.length] });
  if (segments.length > 1024) throw new Error('Trim segment budget exceeded.');
  const xs = [0, 1], gridY = [0, 1];
  for (let i = 1; i < subdivisions; i++) { xs.push(i / subdivisions); gridY.push(i / subdivisions); }
  for (const u of surface.knotsU) if (u > domain.u[0] && u < domain.u[1]) xs.push((u - domain.u[0]) / su);
  for (const v of surface.knotsV) if (v > domain.v[0] && v < domain.v[1]) gridY.push((v - domain.v[0]) / sv);
  const rectangle: UV[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let i = 0; i < 4; i++) segments.push({ a: rectangle[i], b: rectangle[(i + 1) % 4] });
  for (const y of gridY.slice(2)) segments.push({ a: [0, y], b: [1, y] });
  for (const s of segments) for (const p of [s.a, s.b]) if (p[0] > 0 && p[0] < 1) xs.push(p[0]);
  for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
    const a = segments[i], b = segments[j], r = delta(a.b, a.a), s = delta(b.b, b.a), d = cross(r, s);
    if (d === 0) continue;
    const q = delta(b.a, a.a), t = cross(q, s) / d, u = cross(q, r) / d;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
      const x = t === 0 ? a.a[0] : t === 1 ? a.b[0] : u === 0 ? b.a[0] : u === 1 ? b.b[0] : a.a[0] + t * r[0];
      if (x > 0 && x < 1) xs.push(x);
    }
  }
  const columns = [...new Set(xs)].sort((a, b) => a - b);
  if (columns.length > 8192) throw new Error('UV arrangement column budget exceeded.');
  const levels = (x: number) => [...new Set(segments.flatMap(s => {
    if (x < Math.min(s.a[0], s.b[0]) || x > Math.max(s.a[0], s.b[0])) return [];
    return s.a[0] === s.b[0] ? [s.a[1], s.b[1]] : [yAt(s, x)];
  }).filter(y => y >= 0 && y <= 1).concat([0, 1]))].sort((a, b) => a - b);
  const columnLevels = columns.map(levels), uvPoints: UV[] = [], triangles: number[] = [], seen = new Map<string, number>();
  const vertex = (x: number, y: number) => {
    const key = `${x},${y}`; let index = seen.get(key);
    if (index === undefined) { index = uvPoints.length; seen.set(key, index); uvPoints.push([x, y]); }
    return index;
  };
  const kept = (p: UV) => loops.every(loop => inside(loop.uv, p) === (loop.keep === 'inside'));
  for (let i = 1; i < columns.length; i++) {
    const a = columns[i - 1], b = columns[i], mid = a + (b - a) / 2;
    if (!(mid > a && mid < b)) throw new Error('A UV arrangement slab has no represented interior.');
    const crossings = segments.filter(s => s.a[0] !== s.b[0] && mid > Math.min(s.a[0], s.b[0]) && mid < Math.max(s.a[0], s.b[0])).map(s => ({ segment: s, y: yAt(s, mid) })).filter(p => p.y >= 0 && p.y <= 1).sort((p, q) => p.y - q.y);
    for (let j = 1; j < crossings.length; j++) {
      const low = crossings[j - 1], high = crossings[j];
      if (!(high.y > low.y) || !kept([mid, low.y + (high.y - low.y) / 2])) continue;
      const la = yAt(low.segment, a), lb = yAt(low.segment, b), ha = yAt(high.segment, a), hb = yAt(high.segment, b);
      const left = columnLevels[i - 1].filter(y => y > la && y < ha), right = columnLevels[i].filter(y => y > lb && y < hb);
      const ring: UV[] = [[a, la], [b, lb], ...right.map(y => [b, y] as UV), [b, hb], [a, ha], ...left.reverse().map(y => [a, y] as UV)];
      const center = vertex(mid, low.y + (high.y - low.y) / 2);
      for (let k = 0; k < ring.length; k++) {
        const p = ring[k], q = ring[(k + 1) % ring.length];
        if (p[0] === q[0] && p[1] === q[1]) continue;
        triangles.push(center, vertex(p[0], p[1]), vertex(q[0], q[1]));
        if (triangles.length / 3 > 200000) throw new Error('UV surface triangle budget exceeded.');
      }
    }
  }
  const positions = new Float64Array(uvPoints.length * 3);
  const u0 = domain.u[0], u1 = domain.u[1], v0 = domain.v[0], v1 = domain.v[1];
  for (let i = 0; i < uvPoints.length; i++) {
    const pt = uvPoints[i];
    const p3 = evaluate(pt[0] === 0 ? u0 : pt[0] === 1 ? u1 : u0 + pt[0] * su, pt[1] === 0 ? v0 : pt[1] === 1 ? v1 : v0 + pt[1] * sv);
    const o = i * 3;
    positions[o] = p3[0];
    positions[o + 1] = p3[1];
    positions[o + 2] = p3[2];
  }
  const retained: number[] = [];
  for (let i = 0; i < triangles.length; i += 3) {
    const i0 = triangles[i], i1 = triangles[i + 1], i2 = triangles[i + 2];
    const a = i0 * 3, b = i1 * 3, c = i2 * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) > 0) retained.push(i0, i1, i2);
  }
  if (triangles.length && !retained.length) throw new Error('The surface has no nondegenerate sampled area.');
  return { positions, indices: Uint32Array.from(retained), collapsedTriangles: (triangles.length - retained.length) / 3 };
}
