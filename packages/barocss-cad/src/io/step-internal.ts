// Internal shared STEP Part 21 writer helpers used by both single-part exportStep and assembly exportStepAssembly.
import { assertBoundaryBindings } from '../brep/brep-boundary-binding-internal.js';
import { facetedCopy } from '../mesh/facet-copy-internal.js';
import { type Brep, isLineCurve, brepInput, brepGeometry, isForward, brepEdgeMaps } from '../brep/brep-core.js';
import { checkBrepTopology } from '../brep/brep-check-topology.js';
import { measureMaximumEdgeSurfaceGap } from '../brep/brep-edge-surface-gap.js';
import { readFaceGeometry as faceGeometry } from '../brep/analytic-surface.js';
import { brepMassProperties, brepSurfaceArea } from '../brep/solid-mass.js';
import { stepValidationBounds } from '../brep/brep-bounds.js';
import { dot, len, sub, unit, subScaled, dir3, div3 } from '../core/vec3.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import { brepFromTriangles } from '../mesh/mesh-brep.js';
import { withCavities } from '../brep/brep-glue.js';
import { weldVertices } from '../mesh/facet-brep.js';
import { indexById, appendToMapArray } from '../core/kernel-ssot-utils.js';

export const STEP_BASE_ACCURACY_MM = 1e-6;
export const AP214 = 'AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }';
export const AP242 = 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }';

export function writeStepApplicationContext(add: (entity: string) => string, schema: typeof AP214 | typeof AP242): string {
  const context = schema === AP242
    ? add("APPLICATION_CONTEXT('managed model based 3d engineering')")
    : add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  const protocol = schema === AP242 ? "'ap242_managed_model_based_3d_engineering',2014" : "'automotive_design',2000";
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard',${protocol},${context})`);
  return context;
}

export const real = (x: number): string => {
  if (!Number.isFinite(x)) brepInput('STEP: a coordinate is not finite');
  if (x === 0) return '0.';
  const ax = x < 0 ? -x : x;
  if (ax >= 1e-6 && ax < 1e21) {
    if ((x | 0) === x) return `${x}.`;
    const s = String(x);
    return s.indexOf('.') >= 0 ? s : s + '.';
  }
  const s = String(x);
  const ei = s.indexOf('e');
  if (ei >= 0) {
    const m = s.slice(0, ei);
    return (m.indexOf('.') >= 0 ? m : m + '.') + 'E' + s.slice(ei + 1);
  }
  return s.indexOf('.') >= 0 ? s : s + '.';
};
export const formatReals = (nums: readonly number[]): string => {
  const n = nums.length;
  if (n === 0) return '';
  if (n === 1) return real(nums[0]);
  const out = new Array<string>(n);
  for (let i = 0; i < n; i++) out[i] = real(nums[i]);
  return out.join(',');
};
export function estimateStepPointCap(breps: readonly Brep[]): number {
  let est = 0;
  for (let b = 0; b < breps.length; b++) {
    const brep = breps[b];
    est += brep.vertices.length;
    const edges = brep.edges;
    for (let i = 0; i < edges.length; i++) est += edges[i].curve.controlPoints.length;
    const faces = brep.faces;
    for (let i = 0; i < faces.length; i++) {
      const s = faces[i].surface;
      if (s.kind === 'surface') est += s.controlPoints.length * (s.controlPoints[0]?.length ?? 0);
    }
  }
  let cap = 256;
  const target = est * 2;
  while (cap < target && cap < 1 << 22) cap <<= 1;
  return cap;
}
const _hashF64 = new Float64Array(3);
const _hashI32 = new Int32Array(_hashF64.buffer);
export function createVec3EntityCache(prefix: string, add_: (e: string) => string, initialCap = 256): (p: readonly number[]) => string {
  let cap = 64;
  while (cap < initialCap) cap <<= 1;
  let mask = cap - 1;
  let count = 0;
  let coords = new Float64Array(cap * 3);
  let slots = new Int32Array(cap);
  const idList: string[] = [];
  let fallback: Map<string, string> | null = null;
  const hash3 = (x: number, y: number, z: number): number => {
    _hashF64[0] = x; _hashF64[1] = y; _hashF64[2] = z;
    return (Math.imul(_hashI32[0] ^ _hashI32[1], 2654435761) ^ Math.imul(_hashI32[2] ^ _hashI32[3], 2246822519) ^ Math.imul(_hashI32[4] ^ _hashI32[5], 3266489917)) & mask;
  };
  const grow = () => {
    const oldCap = cap, oldCoords = coords, oldSlots = slots;
    cap = oldCap << 1;
    mask = cap - 1;
    coords = new Float64Array(cap * 3);
    slots = new Int32Array(cap);
    for (let i = 0; i < oldCap; i++) {
      const slotId = oldSlots[i];
      if (slotId === 0) continue;
      const o = i * 3;
      const x = oldCoords[o], y = oldCoords[o + 1], z = oldCoords[o + 2];
      let h = hash3(x, y, z);
      while (slots[h] !== 0) h = (h + 1) & mask;
      const no = h * 3;
      coords[no] = x; coords[no + 1] = y; coords[no + 2] = z; slots[h] = slotId;
    }
  };
  return (p: readonly number[]): string => {
    if (p.length !== 3) {
      if (!fallback) fallback = new Map();
      const k = formatReals(p);
      let id = fallback.get(k);
      if (!id) { id = add_(`${prefix}(${k}))`); fallback.set(k, id); }
      return id;
    }
    const x = p[0] === 0 ? 0 : p[0], y = p[1] === 0 ? 0 : p[1], z = p[2] === 0 ? 0 : p[2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) brepInput('STEP: a coordinate is not finite');
    let h = hash3(x, y, z);
    while (true) {
      const slotId = slots[h];
      if (slotId === 0) break;
      const o = h * 3;
      if (coords[o] === x && coords[o + 1] === y && coords[o + 2] === z) return idList[slotId - 1];
      h = (h + 1) & mask;
    }
    if ((count + 1) * 2 > cap) {
      grow();
      h = hash3(x, y, z);
      while (slots[h] !== 0) h = (h + 1) & mask;
    }
    const id = add_(`${prefix}(${real(x)},${real(y)},${real(z)}))`);
    const o = h * 3;
    coords[o] = x; coords[o + 1] = y; coords[o + 2] = z;
    idList.push(id);
    slots[h] = idList.length;
    count++;
    return id;
  };
}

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
  if (!brep.faces.every(f => f.surface.kind === 'facets')) brepGeometry('STEP: a body mixing mesh and other faces cannot be written yet');
  const planar = (faces: readonly Brep['faces'][number][], id: string) => {
    const positions: number[] = [], indices: number[] = [];
    for (const f of faces) {
      const F = f.surface as FacetPatch, base = positions.length / 3, X = F.indices, fw = isForward(f);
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

/** Validate and classify a list of B-reps into exact B-rep solids/sheets and AP242 tessellated meshes. */
export function prepareStepBreps(
  originals: readonly Brep[],
  mode: 'auto' | 'tessellated' | 'planar',
  planarTriangles = 5000,
  planarLimit = 250_000,
): {
  given: Brep[];
  breps: Brep[];
  meshes: Brep[];
} {
  for (const brep of originals) {
    assertBoundaryBindings(brep);
    if (brep.source.family !== 'sew') continue;
    const measured = checkBrepTopology(brep);
    const edgeGap = measureMaximumEdgeSurfaceGap(brep, brepEdgeMaps(brep));
    const gap = Math.max(measured.maximumVertexGap, edgeGap);
    if (gap > STEP_BASE_ACCURACY_MM)
      brepGeometry(`STEP: Sewn boundary gap is about ${+gap.toPrecision(6)} mm. STEP needs a gap of ${STEP_BASE_ACCURACY_MM} mm or less. Align the surface edges before exporting STEP.`);
  }
  const mixed = new Set<Brep>();
  const given = originals.map(b => {
    if (!b.faces.some(f => f.surface.kind === 'facets') || facetOnly(b)) return b;
    if (mode === 'planar') brepInput('STEP: a body with mesh and exact faces goes out tessellated (AP242) only');
    const copy = facetedCopy(b, 64); mixed.add(copy); return copy;
  });
  const tessellate = (b: Brep) => facetOnly(b) && (mode === 'tessellated' || mixed.has(b) || b.bodies.some(x => x.kind === 'sheet') || (mode === 'auto' && facetTriangles(b) > planarTriangles));
  const meshes = given.filter(tessellate);
  for (const b of given) if (!tessellate(b) && facetOnly(b) && facetTriangles(b) > planarLimit) brepInput(`STEP: a mesh body of ${facetTriangles(b)} triangles is too large for planar faces (at most ${planarLimit}); write it tessellated (AP242)`);
  const breps = given.filter(b => !tessellate(b)).map(planarFacets);
  return { given, breps, meshes };
}

export interface StepShapes {
  readonly solids: string[];
  readonly surfaces: string[];
  readonly faceIds: ReadonlyMap<string, string>;
  readonly lossNotes?: readonly string[];
}

export interface StepEntityBuilder {
  readonly lines: string[];
  add_(entity: string): string;
  point(p: readonly number[]): string;
  direction(d: readonly number[]): string;
  placement(o: Point, z: Point, x: Point, label?: string): string;
  shapesOf(brep: Brep): StepShapes;
  solidsOf(brep: Brep): string[];
  tessellatedOf(b: Brep): string[];
}

interface StepBuilderCore {
  add_(entity: string): string;
  point(p: readonly number[]): string;
  direction(d: readonly number[]): string;
  placement(o: Point, z: Point, x: Point, label?: string): string;
}

function stepBsplineCurve(core: StepBuilderCore, c: Curve): string {
  const { values, mults } = knotPairs(c.knots);
  const pts = c.controlPoints, nPts = pts.length;
  const ptIds = new Array<string>(nPts);
  for (let i = 0; i < nPts; i++) ptIds[i] = core.point(pts[i]);
  const cps = ptIds.join(',');
  const weights = c.weights;
  let rational = false;
  for (let i = 0; i < weights.length; i++) if (weights[i] !== 1) { rational = true; break; }
  const knotStr = `(${mults.join(',')}),(${formatReals(values)}),.UNSPECIFIED.`;
  if (!rational) return core.add_(`B_SPLINE_CURVE_WITH_KNOTS('',${c.degree},(${cps}),.UNSPECIFIED.,.F.,.F.,${knotStr})`);
  return core.add_(`(BOUNDED_CURVE()B_SPLINE_CURVE(${c.degree},(${cps}),.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS(${knotStr})CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${formatReals(weights)}))REPRESENTATION_ITEM(''))`);
}

function stepBsplineSurface(core: StepBuilderCore, S: Surface): string {
  const u = knotPairs(S.knotsU), v = knotPairs(S.knotsV);
  const rows = S.controlPoints, nRows = rows.length;
  const rowStrs = new Array<string>(nRows);
  for (let i = 0; i < nRows; i++) {
    const row = rows[i], nCols = row.length;
    const colIds = new Array<string>(nCols);
    for (let j = 0; j < nCols; j++) colIds[j] = core.point(row[j]);
    rowStrs[i] = `(${colIds.join(',')})`;
  }
  const cps = rowStrs.join(',');
  const wRows = S.weights;
  let rational = false;
  for (let i = 0; i < wRows.length && !rational; i++) {
    const wr = wRows[i];
    for (let j = 0; j < wr.length; j++) if (wr[j] !== 1) { rational = true; break; }
  }
  const knots = `(${u.mults.join(',')}),(${v.mults.join(',')}),(${formatReals(u.values)}),(${formatReals(v.values)}),.UNSPECIFIED.`;
  if (!rational) return core.add_(`B_SPLINE_SURFACE_WITH_KNOTS('',${S.degreeU},${S.degreeV},(${cps}),.UNSPECIFIED.,.F.,.F.,.F.,${knots})`);
  const wStrs = new Array<string>(wRows.length);
  for (let i = 0; i < wRows.length; i++) wStrs[i] = `(${formatReals(wRows[i])})`;
  return core.add_(`(BOUNDED_SURFACE()B_SPLINE_SURFACE(${S.degreeU},${S.degreeV},(${cps}),.UNSPECIFIED.,.F.,.F.,.F.)B_SPLINE_SURFACE_WITH_KNOTS(${knots})GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${wStrs.join(',')}))REPRESENTATION_ITEM('')SURFACE())`);
}

function stepTessellatedOf(core: StepBuilderCore, b: Brep): string[] {
  const faceOf = new Map<string, Brep['faces'][number][]>(); for (const f of b.faces) { appendToMapArray(faceOf, f.shell, f); }
  return b.bodies.map(body => {
    const fs = body.shells.flatMap(sh => faceOf.get(sh) ?? []), all: number[] = [];
    for (const f of fs) { const P = (f.surface as FacetPatch).positions; for (let i = 0; i < P.length; i++) all.push(P[i]); }
    let size = 1; for (const x of all) size = Math.max(size, Math.abs(x));
    const w = weldVertices(all, all.length / 3, 1e-12 * size), coords: string[] = [];
    for (let v = 0; v < w.P.length / 3; v++) coords.push(`(${real(w.P[3 * v])},${real(w.P[3 * v + 1])},${real(w.P[3 * v + 2])})`);
    const list = core.add_(`COORDINATES_LIST('',${coords.length},(${coords.join(',')}))`);
    let base = 0;
    const faces = fs.map(f => {
      const F = f.surface as FacetPatch, nv = F.positions.length / 3, fw = isForward(f), pn: number[] = [], tris: string[] = [];
      for (let v = 0; v < nv; v++) pn.push(w.remap[base + v] + 1);
      for (let t = 0; t < F.indices.length; t += 3) tris.push(`(${F.indices[t] + 1},${(fw ? F.indices[t + 1] : F.indices[t + 2]) + 1},${(fw ? F.indices[t + 2] : F.indices[t + 1]) + 1})`);
      base += nv;
      return core.add_(`TRIANGULATED_FACE(${text(f.name ?? '')},${list},${nv},(),$,(${pn.join(',')}),(${tris.join(',')}))`);
    });
    return core.add_(`${body.kind === 'sheet' ? 'TESSELLATED_SHELL' : 'TESSELLATED_SOLID'}(${text(body.id)},(${faces.join(',')}),$)`);
  });
}

function stepShapesOf(core: StepBuilderCore, brep: Brep): StepShapes {
  const vertexId = new Map<string, string>();
  for (const v of brep.vertices) vertexId.set(v.id, core.add_(`VERTEX_POINT('',${core.point(v.point)})`));
  const edgeId = new Map<string, string>();
  for (const e of brep.edges) {
    const c = e.curve;
    let geometry: string;
    if (isLineCurve(c)) {
      const [a, b] = c.controlPoints, d = sub(b as Point, a as Point), l = len(d);
      geometry = core.add_(`LINE('',${core.point(a)},${core.add_(`VECTOR('',${core.direction(unit(d))},${real(l)})`)})`);
    } else geometry = stepBsplineCurve(core, c);
    edgeId.set(e.id, core.add_(`EDGE_CURVE(${unicodeNameText(e.name ?? '')},${vertexId.get(e.vertices[0])},${vertexId.get(e.vertices[1])},${geometry},.T.)`));
  }
  const voidShells = new Set(brep.bodies.filter(body => body.kind === 'solid').flatMap(body => body.shells.slice(1)));
  const loops = indexById(brep.loops), coedges = indexById(brep.coedges);
  const faceId = new Map<string, string>();
  for (const f of brep.faces) {
    const voidShell = voidShells.has(f.shell);
    const S = f.surface as Surface, g = S.degreeU === 1 && S.degreeV === 1 && S.controlPoints.length === 2 && S.controlPoints[0].length === 2 ? faceGeometry(f) : { kind: 'other' as const };
    let surface: string, sameSense: boolean;
    if (g.kind === 'plane') {
      const e1 = dir3(S.controlPoints[1][0] as Point, S.controlPoints[0][0] as Point);
      surface = core.add_(`PLANE('',${core.placement(g.o, g.n, unit(subScaled(e1, g.n, dot(e1, g.n))))})`); sameSense = true;
    } else { surface = stepBsplineSurface(core, S); sameSense = isForward(f); }
    const bounds = f.loops.map(lid => {
      const l = loops.get(lid)!, edges = l.coedges.map(cid => { const c = coedges.get(cid)!; return core.add_(`ORIENTED_EDGE('',*,*,${edgeId.get(c.edge)},${isForward(c) ? '.T.' : '.F.'})`); });
      const loop = core.add_(`EDGE_LOOP('',(${edges.join(',')}))`);
      return core.add_(`${l.kind === 'outer' ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',${loop},${voidShell ? '.F.' : '.T.'})`);
    });
    faceId.set(f.id, core.add_(`ADVANCED_FACE(${unicodeNameText(f.name ?? '')},(${bounds.join(',')}),${surface},${sameSense !== voidShell ? '.T.' : '.F.'})`));
  }
  const shellOf = indexById(brep.shells);
  const solids: string[] = [];
  const surfaces: string[] = [];
  const lossNotes: string[] = [];
  for (const b of brep.bodies) {
    if (b.kind === 'solid') {
      const shells = b.shells.map(sid => core.add_(`CLOSED_SHELL('',(${shellOf.get(sid)!.faces.map(fid => faceId.get(fid)).join(',')}))`));
      if (shells.length === 1) solids.push(core.add_(`MANIFOLD_SOLID_BREP(${text(b.id)},${shells[0]})`));
      else {
        const voids = shells.slice(1).map(s => core.add_(`ORIENTED_CLOSED_SHELL('',*,${s},.F.)`));
        solids.push(core.add_(`BREP_WITH_VOIDS(${text(b.id)},${shells[0]},(${voids.join(',')}))`));
      }
    } else if (b.kind === 'general') {
      // #9: Export each closed lump shell of a non-manifold general body as its own MANIFOLD_SOLID_BREP with a loss note.
      const lumpShells = b.shells.map(sid => shellOf.get(sid)!).filter(sh => sh && sh.closed);
      lumpShells.forEach((sh, si) => {
        const closedRef = core.add_(`CLOSED_SHELL('',(${sh.faces.map(fid => faceId.get(fid)).join(',')}))`);
        solids.push(core.add_(`MANIFOLD_SOLID_BREP(${text(`${b.id}_lump${si}`)},${closedRef})`));
      });
      if (lumpShells.length > 0) {
        lossNotes.push(`non-manifold general body ${b.id} exported as ${lumpShells.length} separate MANIFOLD_SOLID_BREP lump(s)`);
      }
    } else if (b.kind === 'sheet') {
      const shells = b.shells.map(sid => {
        const sh = shellOf.get(sid)!;
        return core.add_(`${sh.closed ? 'CLOSED_SHELL' : 'OPEN_SHELL'}('',(${sh.faces.map(fid => faceId.get(fid)).join(',')}))`);
      });
      surfaces.push(core.add_(`SHELL_BASED_SURFACE_MODEL(${text(b.id)},(${shells.join(',')}))`));
    }
  }
  return { solids, surfaces, faceIds: faceId, ...(lossNotes.length ? { lossNotes } : {}) };
}

export function createStepEntityBuilder(pointCap = 256): StepEntityBuilder {
  const lines: string[] = [];
  let next = 1;
  const add_ = (entity: string): string => { const id = `#${next++}`; lines.push(`${id}=${entity};`); return id; };
  const point = createVec3EntityCache("CARTESIAN_POINT('',", add_, pointCap);
  const direction = createVec3EntityCache("DIRECTION('',", add_, 64);
  const placement = (o: Point, z: Point, x: Point, label = '') => add_(`AXIS2_PLACEMENT_3D(${label ? unicodeNameText(label) : "''"},${point(o)},${direction(z)},${direction(x)})`);
  const core: StepBuilderCore = { add_, point, direction, placement };
  const shapesOf = (brep: Brep): StepShapes => stepShapesOf(core, brep);
  const tessellatedOf = (b: Brep): string[] => stepTessellatedOf(core, b);
  return { lines, add_, point, direction, placement, shapesOf, solidsOf: brep => shapesOf(brep).solids, tessellatedOf };
}

/** Extract only solid bodies/shells/faces from a mixed Brep so divergence-theorem mass ignores open sheets. */
export function solidMassSubset(brep: Brep): Brep | null {
  const solidBodies = brep.bodies.filter(body => body.kind === 'solid' || body.kind === 'general');
  if (!solidBodies.length) return null;
  if (solidBodies.length === brep.bodies.length) return brep;
  const solidShellIds = new Set(solidBodies.flatMap(body => body.shells));
  return {
    ...brep,
    bodies: solidBodies,
    shells: brep.shells.filter(shell => solidShellIds.has(shell.id)),
    faces: brep.faces.filter(face => solidShellIds.has(face.shell)),
  };
}

/** Write CAx-IF geometric validation properties (volume/centroid for solids; surface area and bounding box for solids and sheets). */
export function writeValidationPropertyValues(
  values: { volume?: number; area: number; centroid?: Point; box?: { min: Point; max: Point } },
  add_: (e: string) => string,
  shape: string,
  context: string,
  mm: string,
  name: string,
): void {
  const hasVolume = values.volume !== undefined && values.volume > 0;
  if (!hasVolume && !(values.area > 0)) return;
  const property = (what: string, representation: string) => { const def = add_(`PROPERTY_DEFINITION('geometric validation property',${unicodeNameText(`${what} of ${name}`)},${shape})`); add_(`PROPERTY_DEFINITION_REPRESENTATION(${def},${representation})`); };
  if (hasVolume) {
    // Plain derived units keep the mm powers readable by the declared AP214 profile and OCCT's unit select.
    const volumeUnit = add_(`DERIVED_UNIT((${add_(`DERIVED_UNIT_ELEMENT(${mm},3.)`)}))`), areaUnit = add_(`DERIVED_UNIT((${add_(`DERIVED_UNIT_ELEMENT(${mm},2.)`)}))`);
    property('volume', add_(`REPRESENTATION('volume',(${add_(`MEASURE_REPRESENTATION_ITEM('volume measure',VOLUME_MEASURE(${real(values.volume!)}),${volumeUnit})`)}),${context})`));
    property('surface area', add_(`REPRESENTATION('surface area',(${add_(`MEASURE_REPRESENTATION_ITEM('surface area measure',AREA_MEASURE(${real(values.area)}),${areaUnit})`)}),${context})`));
    property('centroid', add_(`REPRESENTATION('centroid',(${add_(`CARTESIAN_POINT('centre point',(${values.centroid!.map(real).join(',')}))`)}),${context})`));
  } else {
    const areaUnit = add_(`DERIVED_UNIT((${add_(`DERIVED_UNIT_ELEMENT(${mm},2.)`)}))`);
    property('surface area', add_(`REPRESENTATION('surface area',(${add_(`MEASURE_REPRESENTATION_ITEM('surface area measure',AREA_MEASURE(${real(values.area)}),${areaUnit})`)}),${context})`));
  }
  if (values.box) property('bounding box', add_(`REPRESENTATION('bounding box',(${add_(`CARTESIAN_POINT('minimum point',(${values.box.min.map(real).join(',')}))`)},${add_(`CARTESIAN_POINT('maximum point',(${values.box.max.map(real).join(',')}))`)}),${context})`));
}

export function writeValidationProperties(breps: readonly Brep[], add_: (e: string) => string, shape: string, context: string, mm: string, name: string): void {
  let volume = 0, area = 0; const moment = [0, 0, 0], lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
  let qualifiedBox = true;
  for (const b of breps) {
    const solidSubset = solidMassSubset(b);
    const hasSheet = b.bodies.some(x => x.kind === 'sheet');
    if (!solidSubset && !hasSheet) continue;
    if (solidSubset) {
      const m = brepMassProperties(solidSubset, 1); volume += m.volume; for (let k = 0; k < 3; k++) moment[k] += m.volume * m.centroid[k];
    }
    area += brepSurfaceArea(b);
    // (The box without a mesh, D151: a tessellation at 16 a quarter took 14 s of the 724-face wheel's 20 s export.)
    const box = stepValidationBounds(b);
    if (box) {
      for (let k = 0; k < 3; k++) { if (box.min[k] < lo[k]) lo[k] = box.min[k]; if (box.max[k] > hi[k]) hi[k] = box.max[k]; }
    } else qualifiedBox = false;
  }
  if (!(volume > 0) && !(area > 0)) return;
  const centroid: Point | undefined = volume > 0 ? div3(moment, volume) : undefined;
  writeValidationPropertyValues({ ...(volume > 0 ? { volume, centroid } : {}), area, ...(qualifiedBox ? { box: { min: lo, max: hi } } : {}) }, add_, shape, context, mm, name);
}
