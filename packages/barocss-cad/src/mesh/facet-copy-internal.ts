// Leaf helper for converting mixed exact+facet B-rep bodies into facet-only copies for STEP/mesh export
// without pulling the full facet-boolean / analytic-boolean stack into export-only bundles.
import { isFacetFace, mergeBreps, brepEdgeMaps, type Brep } from '../brep/brep-core.js';
import { checkBrepTopology } from '../brep/brep-check-topology.js';
import { checkFacetBrepStrictGeometry } from '../brep/brep-edge-surface-gap.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { withCavities } from '../brep/brep-glue.js';
import { classifyPointInFacets } from './facet-bvh.js';
import { orientedFacetPieces, weldVertices, type FacetBrepOptions } from './facet-brep.js';
import { facetSoup } from './facet-split.js';
import type { Surface } from '../types.js';
import { isFrom, kernelRefusal, type KernelError } from '../core/barocss-error.js';

/** This module's refusal (R7.3a batch 2: the FacetBooleanError class folded, D279): a BarocssError, `details.source` 'facet-boolean'. */
export const facetBooleanError = (code: 'CAPABILITY' | 'GEOMETRY', detail: string) => kernelRefusal('facet-boolean', code, detail) as KernelError & { readonly code: 'CAPABILITY' | 'GEOMETRY' };
/** Whether something thrown is this module's refusal. */
export const isFacetBooleanError = (e: unknown): e is KernelError & { readonly code: 'CAPABILITY' | 'GEOMETRY' } => isFrom<'CAPABILITY' | 'GEOMETRY'>(e, 'facet-boolean');

/** Where a face came from: its name, and its exact surface (null for a mesh face). */
export interface FacetSource { readonly name: string; readonly surface: Surface | null; readonly originalGroup?: number }
/** Triangles (outward), each with its source's index. */
export interface FacetSoup { P: number[]; I: number[]; G: number[] }

export function appendMeshFace(
  soup: FacetSoup,
  P: Float64Array,
  I: Uint32Array,
  mf: { vertexOffset: number; vertexCount: number; indexOffset: number; indexCount: number },
  g: number,
): void {
  const base = soup.P.length / 3;
  for (let v = 0; v < mf.vertexCount; v++) soup.P.push(P[3 * (mf.vertexOffset + v)], P[3 * (mf.vertexOffset + v) + 1], P[3 * (mf.vertexOffset + v) + 2]);
  for (let t = mf.indexOffset; t < mf.indexOffset + mf.indexCount; t += 3) { soup.I.push(base + I[t] - mf.vertexOffset, base + I[t + 1] - mf.vertexOffset, base + I[t + 2] - mf.vertexOffset); soup.G.push(g); }
}

/** The final weld: the soup is welded already, so thin rim triangles are preserved. */
export function soupWeld(soup: FacetSoup): number {
  let size = 0;
  for (const x of soup.P) size = Math.max(size, Math.abs(x));
  return Math.max(1e-12, size * 1e-12);
}

/** Reattach inward components of the Boolean boundary to the nearest enclosing material shell. */
export function materialBody(positions: ArrayLike<number>, indices: ArrayLike<number>, options: FacetBrepOptions & { id: string }, sourceId = options.id): Brep {
  const pieces = orientedFacetPieces(positions, indices, options);
  const source = { family: 'mesh', id: sourceId } as const;
  const outers = pieces.filter(piece => piece.signedVolume > 0);
  const holes = new Map<Brep, Brep[]>();
  for (const piece of pieces) {
    if (piece.signedVolume > 0) continue;
    if (!(piece.signedVolume < 0)) throw facetBooleanError('GEOMETRY', 'a result shell has no signed volume');
    let owner: typeof piece | undefined;
    for (const outer of outers) {
      const relation = classifyPointInFacets(outer.brep, piece.brep.vertices[0].point);
      if (relation === 'on') throw facetBooleanError('GEOMETRY', 'a cavity touches another result shell');
      if (relation === 'inside' && (!owner || outer.signedVolume < owner.signedVolume)) owner = outer;
    }
    if (!owner) throw facetBooleanError('GEOMETRY', 'a cavity has no enclosing material shell');
    const cavities = holes.get(owner.brep) ?? [];
    cavities.push(piece.brep);
    holes.set(owner.brep, cavities);
  }
  const bodies = outers.map(({ brep }) => {
    const cavities = holes.get(brep);
    return cavities ? withCavities(brep, mergeBreps(cavities, source), source) : brep;
  });
  return bodies.length === 1 ? bodies[0] : mergeBreps(bodies, source);
}

/** A mesh body as one welded soup (P, I, G), each triangle grouped by its source (sources gets one per face). */
export function soupOf(a: Brep, sources: FacetSource[], q: number): FacetSoup {
  const base = sources.length;
  a.faces.forEach((f, i) => sources.push({ name: f.name ?? `face${i}`, surface: isFacetFace(f) ? null : f.surface as Surface }));
  if (a.faces.every(isFacetFace)) { const s = facetSoup(a); return { P: Array.from(s.P), I: Array.from(s.I), G: Array.from(s.G, g => base + g) }; }
  const out: FacetSoup = { P: [], I: [], G: [] }, mesh = tessellateBrep(a, { segmentsPerQuarter: q }), index = new Map(a.faces.map((f, i) => [f.id, i]));
  for (const mf of mesh.faces) appendMeshFace(out, mesh.positions, mesh.indices, mf, base + index.get(mf.faceId)!);
  let size = 0; for (const x of out.P) size = Math.max(size, Math.abs(x));
  const { P, remap } = weldVertices(out.P, out.P.length / 3, Math.max(1e-12, size * 1e-12));
  return { P: Array.from(P), I: out.I.map(v => remap[v]), G: out.G };
}

/**
 * A mixed body (mesh faces and exact ones, an earlier F2) as mesh faces only, each face its name: the exact faces
 * sampled at `segmentsPerQuarter` (STEP writes a mesh body tessellated or as planar faces; the exact faces' surfaces
 * have no tessellated form beside them).
 */
export function facetedCopy(a: Brep, segmentsPerQuarter = 32): Brep {
  const sources: FacetSource[] = [], mesh = soupOf(a, sources, segmentsPerQuarter), id = a.bodies[0]?.id ?? a.source.id;
  const body = materialBody(mesh.P, mesh.I, { id, groups: mesh.G, groupName: g => `t${g}`, maximumTriangles: Infinity, maximumRegions: Infinity, crease: 180, weldDistance: soupWeld(mesh) });
  const count = new Map<string, number>();
  const faces = body.faces.map(f => {
    const src = sources[Number(/^t(\d+)/.exec(f.name ?? '')![1])], k = count.get(src.name) ?? 0;
    count.set(src.name, k + 1);
    return Object.assign({}, f, { name: k ? `${src.name}#${k + 1}` : src.name });
  });
  const out: Brep = { ...body, faces };
  const report = checkBrepTopology(out);
  const issues = [...report.issues];
  if (out.faces.length === 0) issues.push('topology: B-rep has no faces (empty result)');
  checkFacetBrepStrictGeometry(out, brepEdgeMaps(out), (kind, detail) => {
    if (issues.length < 32) issues.push(`${kind}: ${detail}`);
  });
  if (issues.length > 0) throw facetBooleanError('GEOMETRY', `the result is not valid: ${issues[0]}`);
  return out;
}
