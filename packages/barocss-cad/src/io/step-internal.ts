// Internal shared STEP Part 21 writer helpers used by both single-part exportStep and assembly exportStepAssembly.
import { assertBoundaryBindings } from '../brep/brep-boundary-binding-internal.js';
import { facetedCopy } from '../mesh/facet-boolean.js';
import { BrepError, checkBrep, type Brep } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { brepMassProperties, brepSurfaceArea } from '../brep/solid-mass.js';
import { stepValidationBounds } from '../brep/brep-bounds.js';
import { dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import { brepFromTriangles } from '../mesh/mesh-brep.js';
import { withCavities } from '../brep/brep-glue.js';
import { weldVertices } from '../mesh/facet-brep.js';

export const STEP_BASE_ACCURACY_MM = 1e-6;
export const AP214 = 'AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }';
export const AP242 = 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }';
export const MESH_PLANAR_TRIANGLES = 5000;
export const MESH_PLANAR_LIMIT = 250_000;

export const real = (x: number): string => {
  if (!Number.isFinite(x)) throw new BrepError('INPUT', 'STEP: a coordinate is not finite');
  const v = Object.is(x, -0) ? 0 : x, s = String(v);
  if (/e/i.test(s)) { const [m, e] = s.split(/e/i); return (m.includes('.') ? m : m + '.') + 'E' + e; }
  return s.includes('.') ? s : s + '.';
};

export const escapeStepText = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "''");
export const text = (s: string) => `'${escapeStepText(s).replace(/[^\x20-\x7e]/g, '_')}'`;
export const replaceNameControls = (s: string) => s.replace(/[\p{Cc}\p{Cs}]/gu, '_');

/** Part 21 extended four-octet characters keep the file's existing ASCII encoding level. */
export function unicodeNameText(s: string): string {
  const printable = escapeStepText(replaceNameControls(s));
  const encoded = printable.replace(/[^\x20-\x7e]+/gu, run => {
    const scalars = Array.from(run, glyph => glyph.codePointAt(0)!.toString(16).toUpperCase().padStart(8, '0')).join('');
    return `\\X4\\${scalars}\\X0\\`;
  });
  return `'${encoded}'`;
}

function knotPairs(knots: readonly number[]): { values: number[]; mults: number[] } {
  const values: number[] = [], mults: number[] = [];
  for (const k of knots) { if (values.length && k === values[values.length - 1]) mults[mults.length - 1]++; else { values.push(k); mults.push(1); } }
  return { values, mults };
}

export const facetOnly = (b: Brep) => b.faces.length > 0 && b.faces.every(f => f.surface.kind === 'facets');
export const facetTriangles = (b: Brep) => b.faces.reduce((n, f) => n + (f.surface.kind === 'facets' ? f.surface.indices.length / 3 : 0), 0);

/** A body whose faces are all facets, as the planar B-rep of its triangles (others as they are; mixed refused). */
export function planarFacets(brep: Brep): Brep {
  if (!brep.faces.some(f => f.surface.kind === 'facets')) return brep;
  if (!brep.faces.every(f => f.surface.kind === 'facets')) throw new BrepError('GEOMETRY', 'STEP: a body mixing mesh and other faces cannot be written yet');
  const planar = (faces: readonly Brep['faces'][number][], id: string) => {
    const positions: number[] = [], indices: number[] = [];
    for (const f of faces) {
      const F = f.surface as FacetPatch, base = positions.length / 3, X = F.indices, fw = f.sense === 'forward';
      for (let i = 0; i < F.positions.length; i++) positions.push(F.positions[i]);
      for (let t = 0; t < X.length; t += 3) indices.push(base + X[t], base + (fw ? X[t + 1] : X[t + 2]), base + (fw ? X[t + 2] : X[t + 1]));
    }
    return brepFromTriangles(positions, indices, { id, maximumTriangles: Infinity });
  };
  if (brep.bodies.length === 1 && brep.bodies[0].shells.length > 1) {
    const [outer, ...voids] = brep.bodies[0].shells.map(sh => brep.faces.filter(f => f.shell === sh)), id = brep.bodies[0].id;
    return voids.reduce((acc, fs, k) => withCavities(acc, planar(fs, `${id}_v${k}`), { family: brep.source.family, id }), planar(outer, id));
  }
  return planar(brep.faces, brep.bodies[0]?.id ?? brep.source.id);
}

/** Validate and classify a list of B-reps into exact B-rep solids and AP242 tessellated meshes. */
export function prepareStepBreps(originals: readonly Brep[], mode: 'auto' | 'tessellated' | 'planar'): {
  given: Brep[];
  breps: Brep[];
  meshes: Brep[];
} {
  for (const brep of originals) {
    assertBoundaryBindings(brep);
    if (brep.source.family !== 'sew') continue;
    const measured = checkBrep(brep, { strict: true });
    const gap = Math.max(measured.maximumVertexGap, measured.maximumEdgeSurfaceGap);
    if (gap > STEP_BASE_ACCURACY_MM)
      throw new BrepError('GEOMETRY', `STEP: Sewn boundary gap is about ${+gap.toPrecision(6)} mm. STEP needs a gap of ${STEP_BASE_ACCURACY_MM} mm or less. Align the surface edges before exporting STEP.`);
  }
  const mixed = new Set<Brep>();
  const given = originals.map(b => {
    if (!b.faces.some(f => f.surface.kind === 'facets') || facetOnly(b)) return b;
    if (mode === 'planar') throw new BrepError('INPUT', 'STEP: a body with mesh and exact faces goes out tessellated (AP242) only');
    const copy = facetedCopy(b, 64); mixed.add(copy); return copy;
  });
  const tessellate = (b: Brep) => facetOnly(b) && (mode === 'tessellated' || mixed.has(b) || b.bodies.some(x => x.kind === 'sheet') || (mode === 'auto' && facetTriangles(b) > MESH_PLANAR_TRIANGLES));
  const meshes = given.filter(tessellate);
  for (const b of given) if (!tessellate(b) && facetOnly(b) && facetTriangles(b) > MESH_PLANAR_LIMIT) throw new BrepError('INPUT', `STEP: a mesh body of ${facetTriangles(b)} triangles is too large for planar faces (at most ${MESH_PLANAR_LIMIT}); write it tessellated (AP242)`);
  const breps = given.filter(b => !tessellate(b)).map(planarFacets);
  return { given, breps, meshes };
}

export interface StepEntityBuilder {
  readonly lines: string[];
  add_(entity: string): string;
  point(p: readonly number[]): string;
  direction(d: readonly number[]): string;
  placement(o: Point, z: Point, x: Point, label?: string): string;
  solidsOf(brep: Brep): string[];
  tessellatedOf(b: Brep): string[];
}

export function createStepEntityBuilder(): StepEntityBuilder {
  const lines: string[] = [];
  let next = 1;
  const add_ = (entity: string): string => { const id = `#${next++}`; lines.push(`${id}=${entity};`); return id; };
  const points = new Map<string, string>();
  const point = (p: readonly number[]) => { const k = p.map(real).join(','); let id = points.get(k); if (!id) { id = add_(`CARTESIAN_POINT('',(${k}))`); points.set(k, id); } return id; };
  const directions = new Map<string, string>();
  const direction = (d: readonly number[]) => { const k = d.map(real).join(','); let id = directions.get(k); if (!id) { id = add_(`DIRECTION('',(${k}))`); directions.set(k, id); } return id; };
  const placement = (o: Point, z: Point, x: Point, label = '') => add_(`AXIS2_PLACEMENT_3D(${label ? unicodeNameText(label) : "''"},${point(o)},${direction(z)},${direction(x)})`);

  function bsplineCurve(c: Curve): string {
    const { values, mults } = knotPairs(c.knots), cps = c.controlPoints.map(point).join(',');
    const rational = c.weights.some(w => w !== 1);
    if (!rational) return add_(`B_SPLINE_CURVE_WITH_KNOTS('',${c.degree},(${cps}),.UNSPECIFIED.,.F.,.F.,(${mults.join(',')}),(${values.map(real).join(',')}),.UNSPECIFIED.)`);
    return add_(`(BOUNDED_CURVE()B_SPLINE_CURVE(${c.degree},(${cps}),.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS((${mults.join(',')}),(${values.map(real).join(',')}),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${c.weights.map(real).join(',')}))REPRESENTATION_ITEM(''))`);
  }

  function bsplineSurface(S: Surface): string {
    const u = knotPairs(S.knotsU), v = knotPairs(S.knotsV), cps = S.controlPoints.map(row => `(${row.map(point).join(',')})`).join(',');
    const rational = S.weights.some(row => row.some(w => w !== 1)), knots = `(${u.mults.join(',')}),(${v.mults.join(',')}),(${u.values.map(real).join(',')}),(${v.values.map(real).join(',')}),.UNSPECIFIED.`;
    if (!rational) return add_(`B_SPLINE_SURFACE_WITH_KNOTS('',${S.degreeU},${S.degreeV},(${cps}),.UNSPECIFIED.,.F.,.F.,.F.,${knots})`);
    return add_(`(BOUNDED_SURFACE()B_SPLINE_SURFACE(${S.degreeU},${S.degreeV},(${cps}),.UNSPECIFIED.,.F.,.F.,.F.)B_SPLINE_SURFACE_WITH_KNOTS(${knots})GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${S.weights.map(row => `(${row.map(real).join(',')})`).join(',')}))REPRESENTATION_ITEM('')SURFACE())`);
  }

  function tessellatedOf(b: Brep): string[] {
    const faceOf = new Map<string, Brep['faces'][number][]>(); for (const f of b.faces) { const l = faceOf.get(f.shell); if (l) l.push(f); else faceOf.set(f.shell, [f]); }
    return b.bodies.map(body => {
      const fs = body.shells.flatMap(sh => faceOf.get(sh) ?? []), all: number[] = [];
      for (const f of fs) { const P = (f.surface as FacetPatch).positions; for (let i = 0; i < P.length; i++) all.push(P[i]); }
      let size = 1; for (const x of all) size = Math.max(size, Math.abs(x));
      const w = weldVertices(all, all.length / 3, 1e-12 * size), coords: string[] = [];
      for (let v = 0; v < w.P.length / 3; v++) coords.push(`(${real(w.P[3 * v])},${real(w.P[3 * v + 1])},${real(w.P[3 * v + 2])})`);
      const list = add_(`COORDINATES_LIST('',${coords.length},(${coords.join(',')}))`);
      let base = 0;
      const faces = fs.map(f => {
        const F = f.surface as FacetPatch, nv = F.positions.length / 3, fw = f.sense === 'forward', pn: number[] = [], tris: string[] = [];
        for (let v = 0; v < nv; v++) pn.push(w.remap[base + v] + 1);
        for (let t = 0; t < F.indices.length; t += 3) tris.push(`(${F.indices[t] + 1},${(fw ? F.indices[t + 1] : F.indices[t + 2]) + 1},${(fw ? F.indices[t + 2] : F.indices[t + 1]) + 1})`);
        base += nv;
        return add_(`TRIANGULATED_FACE(${text(f.name ?? '')},${list},${nv},(),$,(${pn.join(',')}),(${tris.join(',')}))`);
      });
      return add_(`${body.kind === 'sheet' ? 'TESSELLATED_SHELL' : 'TESSELLATED_SOLID'}(${text(body.id)},(${faces.join(',')}),$)`);
    });
  }

  function solidsOf(brep: Brep): string[] {
    const vertexId = new Map<string, string>();
    for (const v of brep.vertices) vertexId.set(v.id, add_(`VERTEX_POINT('',${point(v.point)})`));
    const edgeId = new Map<string, string>();
    for (const e of brep.edges) {
      const c = e.curve;
      let geometry: string;
      if (c.degree === 1 && c.controlPoints.length === 2) {
        const [a, b] = c.controlPoints, d = sub(b as Point, a as Point), l = len(d);
        geometry = add_(`LINE('',${point(a)},${add_(`VECTOR('',${direction(unit(d))},${real(l)})`)})`);
      } else geometry = bsplineCurve(c);
      edgeId.set(e.id, add_(`EDGE_CURVE(${unicodeNameText(e.name ?? '')},${vertexId.get(e.vertices[0])},${vertexId.get(e.vertices[1])},${geometry},.T.)`));
    }
    const voidShells = new Set(brep.bodies.filter(body => body.kind === 'solid').flatMap(body => body.shells.slice(1)));
    const loops = new Map(brep.loops.map(l => [l.id, l])), coedges = new Map(brep.coedges.map(c => [c.id, c]));
    const faceId = new Map<string, string>();
    for (const f of brep.faces) {
      const voidShell = voidShells.has(f.shell);
      const S = f.surface as Surface, g = S.degreeU === 1 && S.degreeV === 1 && S.controlPoints.length === 2 && S.controlPoints[0].length === 2 ? faceGeometry(f) : { kind: 'other' as const };
      let surface: string, sameSense: boolean;
      if (g.kind === 'plane') {
        const e1 = unit(sub(S.controlPoints[1][0] as Point, S.controlPoints[0][0] as Point));
        surface = add_(`PLANE('',${placement(g.o, g.n, unit(sub(e1, scale(g.n, dot(e1, g.n)))))})`); sameSense = true;
      } else { surface = bsplineSurface(S); sameSense = f.sense === 'forward'; }
      const bounds = f.loops.map(lid => {
        const l = loops.get(lid)!, edges = l.coedges.map(cid => { const c = coedges.get(cid)!; return add_(`ORIENTED_EDGE('',*,*,${edgeId.get(c.edge)},${c.sense === 'forward' ? '.T.' : '.F.'})`); });
        const loop = add_(`EDGE_LOOP('',(${edges.join(',')}))`);
        return add_(`${l.kind === 'outer' ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',${loop},${voidShell ? '.F.' : '.T.'})`);
      });
      faceId.set(f.id, add_(`ADVANCED_FACE(${unicodeNameText(f.name ?? '')},(${bounds.join(',')}),${surface},${sameSense !== voidShell ? '.T.' : '.F.'})`));
    }
    const shellOf = new Map(brep.shells.map(s => [s.id, s]));
    return brep.bodies.filter(b => b.kind === 'solid').map(b => {
      const shells = b.shells.map(sid => add_(`CLOSED_SHELL('',(${shellOf.get(sid)!.faces.map(fid => faceId.get(fid)).join(',')}))`));
      if (shells.length === 1) return add_(`MANIFOLD_SOLID_BREP(${text(b.id)},${shells[0]})`);
      const voids = shells.slice(1).map(s => add_(`ORIENTED_CLOSED_SHELL('',*,${s},.F.)`));
      return add_(`BREP_WITH_VOIDS(${text(b.id)},${shells[0]},(${voids.join(',')}))`);
    });
  }

  return { lines, add_, point, direction, placement, solidsOf, tessellatedOf };
}

/** Write CAx-IF geometric validation properties (volume, surface area, centroid, and optional bounding box). */
export function writeValidationPropertyValues(
  values: { volume: number; area: number; centroid: Point; box?: { min: Point; max: Point } },
  add_: (e: string) => string,
  shape: string,
  context: string,
  mm: string,
  name: string,
): void {
  if (!(values.volume > 0)) return;
  const property = (what: string, representation: string) => { const def = add_(`PROPERTY_DEFINITION('geometric validation property',${unicodeNameText(`${what} of ${name}`)},${shape})`); add_(`PROPERTY_DEFINITION_REPRESENTATION(${def},${representation})`); };
  const volumeUnit = add_(`DERIVED_UNIT((${add_(`DERIVED_UNIT_ELEMENT(${mm},3.)`)}))`), areaUnit = add_(`DERIVED_UNIT((${add_(`DERIVED_UNIT_ELEMENT(${mm},2.)`)}))`);
  property('volume', add_(`REPRESENTATION('volume',(${add_(`MEASURE_REPRESENTATION_ITEM('volume measure',VOLUME_MEASURE(${real(values.volume)}),${volumeUnit})`)}),${context})`));
  property('surface area', add_(`REPRESENTATION('surface area',(${add_(`MEASURE_REPRESENTATION_ITEM('surface area measure',AREA_MEASURE(${real(values.area)}),${areaUnit})`)}),${context})`));
  property('centroid', add_(`REPRESENTATION('centroid',(${add_(`CARTESIAN_POINT('centre point',(${values.centroid.map(real).join(',')}))`)}),${context})`));
  if (values.box) property('bounding box', add_(`REPRESENTATION('bounding box',(${add_(`CARTESIAN_POINT('minimum point',(${values.box.min.map(real).join(',')}))`)},${add_(`CARTESIAN_POINT('maximum point',(${values.box.max.map(real).join(',')}))`)}),${context})`));
}

export function writeValidationProperties(breps: readonly Brep[], add_: (e: string) => string, shape: string, context: string, mm: string, name: string): void {
  let volume = 0, area = 0; const moment = [0, 0, 0], lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
  let qualifiedBox = true;
  for (const b of breps) {
    if (!b.bodies.some(x => x.kind === 'solid')) continue;
    const m = brepMassProperties(b, 1); volume += m.volume; for (let k = 0; k < 3; k++) moment[k] += m.volume * m.centroid[k];
    area += brepSurfaceArea(b);
    const box = stepValidationBounds(b);
    if (box) {
      for (let k = 0; k < 3; k++) { if (box.min[k] < lo[k]) lo[k] = box.min[k]; if (box.max[k] > hi[k]) hi[k] = box.max[k]; }
    } else qualifiedBox = false;
  }
  if (!(volume > 0)) return;
  const centroid: Point = [moment[0] / volume, moment[1] / volume, moment[2] / volume];
  writeValidationPropertyValues({ volume, area, centroid, ...(qualifiedBox ? { box: { min: lo, max: hi } } : {}) }, add_, shape, context, mm, name);
}
