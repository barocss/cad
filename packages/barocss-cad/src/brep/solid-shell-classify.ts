// Layer 2 SSOT for order-independent multi-shell closed solid classification (#3775).
// Eliminates fragile `body.shells[0]` outer-shell assumptions across fillet, heal, shell, and boolean modules.
import {
  type Brep,
  type BrepCoedge,
  type BrepFace,
  type BrepLoop,
  type BrepShell,
} from './brep-core.js';
import { brepQuadratureIntegrals } from './brep-mass-quadrature.js';
import { tessellateBrep } from './brep-tessellate.js';
import { polyhedralIntegrals } from './solid-mass.js';

export type ClassifiedShellRole = 'outer' | 'void' | 'degenerate' | 'open';

export interface ClassifiedShellEntry {
  readonly shell: BrepShell;
  readonly closed: boolean;
  readonly signedVolume: number;
  readonly role: ClassifiedShellRole;
}

export interface ClosedSolidShellClassification {
  /** True iff `body` is a single solid with all shells closed, exactly 1 outer shell, all remaining shells voids, and `netVolume > volTol`. */
  readonly valid: boolean;
  readonly allClosed: boolean;
  readonly outerShell: BrepShell | null;
  readonly outerCount: number;
  readonly voidShells: readonly BrepShell[];
  readonly degenerateShells: readonly BrepShell[];
  readonly openShells: readonly BrepShell[];
  readonly netVolume: number;
  readonly shells: readonly ClassifiedShellEntry[];
}

export interface FullyDeletedShellSummary {
  readonly fullyDeletedShellIds: readonly string[];
  readonly fullyDeletedVoidShellIds: readonly string[];
  readonly deletesOuterShell: boolean;
  readonly expectedShellCount: number;
  readonly facesInDeletedShells: number;
}

/**
 * Verify that `shell` inside `body` is a closed, single-component 2-manifold shell:
 * `shell.closed` is true, every face belongs to `shell`, every edge inside `shell` is used
 * once forward and once reversed with symmetric internal twins, and face adjacency is connected.
 */
export function isClosedShell(body: Brep, shell: BrepShell): boolean {
  if (!shell.closed || shell.faces.length === 0) return false;
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < body.faces.length; i++) faceById.set(body.faces[i].id, body.faces[i]);
  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < body.loops.length; i++) loopById.set(body.loops[i].id, body.loops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < body.coedges.length; i++) coedgeById.set(body.coedges[i].id, body.coedges[i]);

  const faceIdx = new Map<string, number>();
  const shellCoedgeIds = new Set<string>();
  const coedgeFaceIdx = new Map<string, number>();
  const edgeUses = new Map<string, { fwd: number; rev: number }>();

  for (let fi = 0; fi < shell.faces.length; fi++) {
    const fid = shell.faces[fi];
    if (faceIdx.has(fid)) return false;
    const face = faceById.get(fid);
    if (!face || face.shell !== shell.id || face.loops.length === 0) return false;
    faceIdx.set(fid, fi);

    for (let li = 0; li < face.loops.length; li++) {
      const lp = loopById.get(face.loops[li]);
      if (!lp || lp.face !== fid || lp.coedges.length === 0) return false;
      for (let ci = 0; ci < lp.coedges.length; ci++) {
        const cid = lp.coedges[ci];
        const co = coedgeById.get(cid);
        if (!co || co.loop !== lp.id || shellCoedgeIds.has(cid)) return false;
        shellCoedgeIds.add(cid);
        coedgeFaceIdx.set(cid, fi);
        let counts = edgeUses.get(co.edge);
        if (!counts) {
          counts = { fwd: 0, rev: 0 };
          edgeUses.set(co.edge, counts);
        }
        if (co.sense === 'forward') counts.fwd += 1;
        else counts.rev += 1;
      }
    }
  }

  if (edgeUses.size === 0) return false;
  for (const counts of edgeUses.values()) {
    if (counts.fwd !== 1 || counts.rev !== 1) return false;
  }

  const nFaces = shell.faces.length;
  const parent = new Int32Array(nFaces);
  for (let i = 0; i < nFaces; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) {
      parent[r] = parent[parent[r]];
      r = parent[r];
    }
    return r;
  };
  let components = nFaces;

  for (const cid of shellCoedgeIds) {
    const co = coedgeById.get(cid)!;
    if (co.twin === null || !shellCoedgeIds.has(co.twin)) return false;
    const twin = coedgeById.get(co.twin)!;
    if (twin.twin !== cid || twin.edge !== co.edge || twin.sense === co.sense) return false;
    const a = coedgeFaceIdx.get(cid)!;
    const b = coedgeFaceIdx.get(co.twin)!;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[ra] = rb;
      components -= 1;
    }
  }

  return components === 1;
}

/**
 * Compute the exact signed enclosed volume (mm³) of a single closed shell inside `body`:
 * positive (`> 0`) for an outward-oriented outer shell, negative (`< 0`) for an inward-oriented
 * inner void shell, and `0` for degenerate zero-volume shells.
 */
export function computeShellSignedVolume(body: Brep, shell: BrepShell): number {
  if (shell.faces.length === 0) return 0;
  const faceSet = new Set(shell.faces);
  const shellFaces = body.faces.filter(f => faceSet.has(f.id));
  if (shellFaces.length !== shell.faces.length) return 0;

  const loopSet = new Set<string>();
  for (let i = 0; i < shellFaces.length; i++) {
    for (let j = 0; j < shellFaces[i].loops.length; j++) loopSet.add(shellFaces[i].loops[j]);
  }
  const shellLoops = body.loops.filter(l => loopSet.has(l.id));

  const coedgeSet = new Set<string>();
  for (let i = 0; i < shellLoops.length; i++) {
    for (let j = 0; j < shellLoops[i].coedges.length; j++) coedgeSet.add(shellLoops[i].coedges[j]);
  }
  const shellCoedges = body.coedges.filter(c => coedgeSet.has(c.id));

  const edgeSet = new Set<string>();
  for (let i = 0; i < shellCoedges.length; i++) edgeSet.add(shellCoedges[i].edge);
  const shellEdges = body.edges.filter(e => edgeSet.has(e.id));

  const vertexSet = new Set<string>();
  for (let i = 0; i < shellEdges.length; i++) {
    vertexSet.add(shellEdges[i].vertices[0]);
    vertexSet.add(shellEdges[i].vertices[1]);
  }
  const shellVertices = body.vertices.filter(v => vertexSet.has(v.id));

  const ownerBody = body.bodies.find(b => b.id === shell.body) ?? body.bodies[0];
  const shellView: Brep = {
    ...body,
    bodies: ownerBody ? [{ ...ownerBody, shells: [shell.id] }] : body.bodies,
    shells: [shell],
    faces: shellFaces,
    loops: shellLoops,
    coedges: shellCoedges,
    edges: shellEdges,
    vertices: shellVertices,
  };

  try {
    const poly = polyhedralIntegrals(shellView);
    if (poly && Number.isFinite(poly[0])) return poly[0];
  } catch { /* fall through to quadrature */ }

  try {
    const quad = brepQuadratureIntegrals(shellView, 8);
    if (quad && Number.isFinite(quad.integrals[0])) return quad.integrals[0];
  } catch { /* fall through to signed tetrahedral mesh volume */ }

  try {
    const mesh = tessellateBrep(shellView, { segmentsPerQuarter: 32 });
    const p = mesh.positions;
    const ix = mesh.indices;
    if (p.length < 9 || ix.length < 3) return 0;
    const ox = p[0], oy = p[1], oz = p[2];
    let sixVol = 0;
    for (let t = 0; t < ix.length; t += 3) {
      const i0 = ix[t] * 3, i1 = ix[t + 1] * 3, i2 = ix[t + 2] * 3;
      const ax = p[i0] - ox, ay = p[i0 + 1] - oy, az = p[i0 + 2] - oz;
      const bx = p[i1] - ox, by = p[i1 + 1] - oy, bz = p[i1 + 2] - oz;
      const cx = p[i2] - ox, cy = p[i2 + 1] - oy, cz = p[i2 + 2] - oz;
      sixVol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    }
    const vol = sixVol / 6;
    return Number.isFinite(vol) ? vol : 0;
  } catch {
    return 0;
  }
}

/**
 * Order-independent shell classifier for a closed solid B-Rep:
 * evaluates topological closure and exact signed volume for every shell regardless of `body.shells` order,
 * identifying `{ outerShell, voidShells, netVolume }` without assuming `body.shells[0]` is outer.
 */
export function classifyClosedSolidShells(
  body: Brep,
  volTol = 1e-12,
): ClosedSolidShellClassification {
  const safeTol = Number.isFinite(volTol) && volTol > 0 ? volTol : 1e-12;
  const entries: ClassifiedShellEntry[] = [];
  const voidShells: BrepShell[] = [];
  const degenerateShells: BrepShell[] = [];
  const openShells: BrepShell[] = [];
  let outerShell: BrepShell | null = null;
  let outerCount = 0;
  let netVolume = 0;
  let allClosed = body.shells.length > 0;

  for (let i = 0; i < body.shells.length; i++) {
    const sh = body.shells[i];
    const closed = isClosedShell(body, sh);
    if (!closed) {
      allClosed = false;
      openShells.push(sh);
      entries.push({ shell: sh, closed: false, signedVolume: 0, role: 'open' });
      continue;
    }
    const signedVolume = computeShellSignedVolume(body, sh);
    if (!Number.isFinite(signedVolume) || Math.abs(signedVolume) <= safeTol) {
      degenerateShells.push(sh);
      entries.push({ shell: sh, closed: true, signedVolume: Number.isFinite(signedVolume) ? signedVolume : 0, role: 'degenerate' });
      continue;
    }
    netVolume += signedVolume;
    if (signedVolume > safeTol) {
      outerCount += 1;
      if (!outerShell) outerShell = sh;
      entries.push({ shell: sh, closed: true, signedVolume, role: 'outer' });
    } else {
      voidShells.push(sh);
      entries.push({ shell: sh, closed: true, signedVolume, role: 'void' });
    }
  }

  let bodyMatches = false;
  if (body.bodies.length === 1 && body.bodies[0].kind === 'solid' && body.shells.length >= 1) {
    const primaryBody = body.bodies[0];
    const listedShellIds = new Set(primaryBody.shells);
    bodyMatches =
      primaryBody.shells.length === body.shells.length
      && listedShellIds.size === body.shells.length
      && body.shells.every(sh => sh.body === primaryBody.id && listedShellIds.has(sh.id));
  }

  const valid =
    bodyMatches
    && allClosed
    && degenerateShells.length === 0
    && openShells.length === 0
    && outerCount === 1
    && netVolume > safeTol;

  return {
    valid,
    allClosed,
    outerShell: outerCount === 1 ? outerShell : null,
    outerCount,
    voidShells,
    degenerateShells,
    openShells,
    netVolume,
    shells: entries,
  };
}

/**
 * Inspect which complete shells in `original` are wholly covered by `deleteFaceIds`,
 * explicitly separating inner void-shell deletions from outer-shell deletions regardless of shell order.
 */
export function countFullyDeletedShells(
  original: Brep,
  deleteFaceIds: ReadonlySet<string>,
  options: { readonly allowOuterDeletion?: boolean; readonly volTol?: number } = {},
): FullyDeletedShellSummary {
  const fullyDeletedShellIds: string[] = [];
  let facesInDeletedShells = 0;
  for (let i = 0; i < original.shells.length; i++) {
    const sh = original.shells[i];
    if (sh.faces.length > 0 && sh.faces.every(fid => deleteFaceIds.has(fid))) {
      fullyDeletedShellIds.push(sh.id);
      facesInDeletedShells += sh.faces.length;
    }
  }
  if (fullyDeletedShellIds.length === 0) {
    return {
      fullyDeletedShellIds,
      fullyDeletedVoidShellIds: [],
      deletesOuterShell: false,
      expectedShellCount: original.shells.length,
      facesInDeletedShells: 0,
    };
  }
  const classified = classifyClosedSolidShells(original, options.volTol);
  const voidIds = new Set(classified.voidShells.map(sh => sh.id));
  const outerIds = new Set(classified.shells.filter(e => e.role === 'outer').map(e => e.shell.id));
  const fullyDeletedVoidShellIds: string[] = [];
  let deletesOuterShell = false;
  for (const sid of fullyDeletedShellIds) {
    if (outerIds.has(sid)) deletesOuterShell = true;
    if (voidIds.has(sid)) fullyDeletedVoidShellIds.push(sid);
  }
  const allowedDeleted = options.allowOuterDeletion
    ? fullyDeletedShellIds.length
    : (deletesOuterShell ? 0 : fullyDeletedVoidShellIds.length);
  return {
    fullyDeletedShellIds,
    fullyDeletedVoidShellIds,
    deletesOuterShell,
    expectedShellCount: original.shells.length - allowedDeleted,
    facesInDeletedShells,
  };
}
