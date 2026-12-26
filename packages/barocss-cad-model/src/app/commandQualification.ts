// Command-layer geometric pre-qualification helpers (#146):
// - Smart interior default center for `hole` on annular/pocketed planar faces
// - Exact B-rep face-name expansion & straight-wall qualification for `shell`
// - Hole-loop rejection & tangent-chain expansion for `draft`
import { evaluateSurfaceD1, surfaceDomain, type Brep, type BrepFace, type Point } from '@barocss/cad';
import { resolveDim } from '../doc/dim';
import { nodeIndexOf } from '../doc/ids';
import type { BodyRef, StudioDoc } from '../doc/types';
import { partBreps, type BodyResult } from '../engine/evaluate';
import type { DisplayFace, DisplayMesh } from '../engine/mesh';

function brepForBody(doc: StudioDoc, body: BodyResult): Brep | undefined {
  try {
    return partBreps(doc).find(entry => entry.key === body.key)?.brep;
  } catch {
    return undefined;
  }
}

function pointInTri2D(
  px: number, py: number,
  ax: number, ay: number,
  bx: number, by: number,
  cx: number, cy: number,
): boolean {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = px - ax, v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) <= 1e-18) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6;
}

function pointSegmentDist2D(
  px: number, py: number,
  ax: number, ay: number,
  bx: number, by: number,
): number {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Returns a guaranteed-interior 2D center `[u, v]` on a planar face for `holeCommand.defaults()`.
 * Preserves `face.centroid` whenever it already lies inside the face's triangulation (zero change for simple faces);
 * on annular/pocketed/holed faces where `face.centroid` falls in a central void, picks the triangle centroid with
 * maximum clearance from all boundary edges of the face.
 */
export function smartHoleCenter2D(
  mesh: DisplayMesh,
  faceIndex: number,
  axisA: number,
  axisB: number,
): [number, number] {
  const face = mesh.faces[faceIndex];
  const fallback: [number, number] = [face.centroid[axisA], face.centroid[axisB]];
  const { positions, indices, faceOfVertex } = mesh;

  // Collect all triangles belonging to faceIndex
  const tris: number[] = [];
  const edgeCounts = new Map<string, { a: number; b: number; count: number }>();
  const quantKey = (vi: number) => `${Math.round(positions[vi * 3 + axisA] * 1e4)},${Math.round(positions[vi * 3 + axisB] * 1e4)}`;
  const addEdge = (v0: number, v1: number) => {
    const k0 = quantKey(v0), k1 = quantKey(v1);
    const key = k0 < k1 ? `${k0}|${k1}` : `${k1}|${k0}`;
    const existing = edgeCounts.get(key);
    if (existing) existing.count++;
    else edgeCounts.set(key, { a: v0, b: v1, count: 1 });
  };

  let centroidInside = false;
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t], i1 = indices[t + 1], i2 = indices[t + 2];
    if (faceOfVertex[i0] !== faceIndex) continue;
    tris.push(i0, i1, i2);
    addEdge(i0, i1);
    addEdge(i1, i2);
    addEdge(i2, i0);
    if (!centroidInside) {
      if (pointInTri2D(
        fallback[0], fallback[1],
        positions[i0 * 3 + axisA], positions[i0 * 3 + axisB],
        positions[i1 * 3 + axisA], positions[i1 * 3 + axisB],
        positions[i2 * 3 + axisA], positions[i2 * 3 + axisB],
      )) {
        centroidInside = true;
      }
    }
  }
  if (tris.length === 0) return fallback;

  // Extract boundary segments (edges belonging to exactly 1 triangle of this face)
  const boundary: Array<[number, number, number, number]> = [];
  for (const e of edgeCounts.values()) {
    if (e.count === 1) {
      boundary.push([
        positions[e.a * 3 + axisA], positions[e.a * 3 + axisB],
        positions[e.b * 3 + axisA], positions[e.b * 3 + axisB],
      ]);
    }
  }

  const clearanceOf = (x: number, y: number): number => {
    if (boundary.length === 0) return Infinity;
    let best = Infinity;
    for (let i = 0; i < boundary.length; i++) {
      const seg = boundary[i];
      const d = pointSegmentDist2D(x, y, seg[0], seg[1], seg[2], seg[3]);
      if (d < best) best = d;
    }
    return best;
  };

  // Preserve exact centroid whenever it is strictly inside and has reasonable edge clearance (>= 0.25 mm)
  if (centroidInside && clearanceOf(fallback[0], fallback[1]) >= 0.25) {
    return fallback;
  }

  // Otherwise choose the triangle centroid (or edge-midpoint-biased interior point) with maximum clearance to boundary
  let bestPt: [number, number] = fallback;
  let bestClearance = centroidInside ? clearanceOf(fallback[0], fallback[1]) : -1;

  for (let i = 0; i < tris.length; i += 3) {
    const i0 = tris[i], i1 = tris[i + 1], i2 = tris[i + 2];
    const ax = positions[i0 * 3 + axisA], ay = positions[i0 * 3 + axisB];
    const bx = positions[i1 * 3 + axisA], by = positions[i1 * 3 + axisB];
    const cx = positions[i2 * 3 + axisA], cy = positions[i2 * 3 + axisB];
    // Sample triangle centroid + 3 vertices shifted 2/3 toward opposite midpoints for thin annular triangles
    const mx = (ax + bx + cx) / 3;
    const my = (ay + by + cy) / 3;
    const c = clearanceOf(mx, my);
    if (c > bestClearance) {
      bestClearance = c;
      bestPt = [mx, my];
    }
    // Also test midpoints of interior diagonals (edges with count === 2)
    for (const [x0, y0, x1, y1] of [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]] as const) {
      const ex = (x0 + x1) / 2, ey = (y0 + y1) / 2;
      const ec = clearanceOf(ex, ey);
      if (ec > bestClearance) {
        bestClearance = ec;
        bestPt = [ex, ey];
      }
    }
  }
  return bestPt;
}

/** Resolves actual B-rep face names for a picked display face when opening it in `Shell`. */
export function resolveShellOpenFaceNames(doc: StudioDoc, body: BodyResult, meshFace: DisplayFace): string[] {
  if (meshFace.nativeFaces?.length) {
    return meshFace.nativeFaces.map(nf => nf.name);
  }
  const rawNames = meshFace.name.split('+').filter(Boolean);
  const brep = brepForBody(doc, body);
  if (!brep) return rawNames;
  const exactSet = new Set(brep.faces.map(f => f.name).filter((n): n is string => typeof n === 'string' && n.length > 0));
  const resolved: string[] = [];
  for (const name of rawNames) {
    if (exactSet.has(name)) {
      resolved.push(name);
      continue;
    }
    // Expand split piece names (e.g. sweep/cylinder wall `n1.s0.side0` -> `n1.s0.side0#1`, `n1.s0.side0#2`)
    const prefix = `${name}#`;
    const pieces = brep.faces
      .map(f => f.name)
      .filter((n): n is string => typeof n === 'string' && n.startsWith(prefix));
    if (pieces.length > 0) {
      resolved.push(...pieces);
    } else {
      resolved.push(name);
    }
  }
  return [...new Set(resolved)];
}

/**
 * Checks whether a display face can be opened by `Shell`. Planar faces, straight-ruled walls,
 * and double-curved / freeform / SubD faces are allowed provided they map to valid B-rep face(s)
 * on the solid; fillet/chamfer blend faces remain rejected.
 */
export function shellOpenFaceProblem(doc: StudioDoc, body: BodyResult, meshFace: DisplayFace): string | null {
  // Fillet/chamfer blend faces (e.g. n2.face) cannot be left open as Shell caps
  const rawNames = meshFace.nativeFaces?.length ? meshFace.nativeFaces.map(nf => nf.name) : meshFace.name.split('+');
  for (const name of rawNames) {
    const ownerId = name.split('.')[0];
    const ownerIdx = ownerId ? nodeIndexOf(doc.nodes, ownerId) : -1;
    const ownerNode = ownerIdx >= 0 ? doc.nodes[ownerIdx] : undefined;
    if (ownerNode && (ownerNode.kind === 'fillet' || ownerNode.kind === 'chamfer')) {
      return `Fillet or chamfer blend face "${name}" cannot be left open in Shell; select a flat or curved body face instead.`;
    }
  }
  if (meshFace.kind === 'plane' || meshFace.exact?.kind === 'plane') return null;
  const brep = brepForBody(doc, body);
  if (brep) {
    const names = resolveShellOpenFaceNames(doc, body, meshFace);
    const brepNames = new Set(brep.faces.map(f => f.name).filter((n): n is string => typeof n === 'string'));
    if (names.length === 0 || names.some(n => !brepNames.has(n))) {
      return `Selected curved face "${meshFace.name}" does not map to a shell-openable B-rep face.`;
    }
  }
  return null;
}

/**
 * Returns true when opening the selected display faces would remove every B-rep face on the solid,
 * leaving no surviving wall to thicken.
 */
export function shellSelectionLeavesNoWall(doc: StudioDoc, body: BodyResult, selectedFaces: readonly DisplayFace[]): boolean {
  if (selectedFaces.length === 0) return false;
  const brep = brepForBody(doc, body);
  if (!brep || brep.faces.length === 0) return false;
  const opened = new Set<string>();
  for (const face of selectedFaces) {
    for (const name of resolveShellOpenFaceNames(doc, body, face)) {
      opened.add(name);
    }
  }
  if (opened.size < brep.faces.length) return false;
  return brep.faces.every(f => typeof f.name === 'string' && opened.has(f.name));
}

function unit3(v: readonly [number, number, number]): [number, number, number] | null {
  const m = Math.hypot(v[0], v[1], v[2]);
  return m > 1e-12 ? [v[0] / m, v[1] / m, v[2] / m] : null;
}

const SAFE_UV_SAMPLES = Object.freeze([0.001, 0.25, 0.75, 0.999]);

function safeEvaluateSurfaceD1(surface: Extract<BrepFace['surface'], { kind: 'surface' }>, u: number, v: number) {
  try {
    return evaluateSurfaceD1(surface, u, v);
  } catch {
    return null;
  }
}

function faceOutwardNormalAtMid(face: BrepFace): [number, number, number] | null {
  if (face.surface.kind !== 'surface') return null;
  const dom = surfaceDomain(face.surface);
  for (const frac of [0.37, 0.63, 0.25, 0.75]) {
    const u = dom.u[0] + (dom.u[1] - dom.u[0]) * frac;
    const v = dom.v[0] + (dom.v[1] - dom.v[0]) * frac;
    const d1 = safeEvaluateSurfaceD1(face.surface, u, v);
    if (!d1) continue;
    const cx = d1.du[1] * d1.dv[2] - d1.du[2] * d1.dv[1];
    const cy = d1.du[2] * d1.dv[0] - d1.du[0] * d1.dv[2];
    const cz = d1.du[0] * d1.dv[1] - d1.du[1] * d1.dv[0];
    const n = unit3([cx, cy, cz]);
    if (!n) continue;
    const sign = face.sense === 'reversed' ? -1 : 1;
    return [n[0] * sign, n[1] * sign, n[2] * sign];
  }
  return null;
}

function closestUvOnSurface(face: BrepFace, target: Point): [number, number] | null {
  if (face.surface.kind !== 'surface') return null;
  const dom = surfaceDomain(face.surface);
  let bestU = NaN;
  let bestV = NaN;
  let bestD = Infinity;
  for (const fu of SAFE_UV_SAMPLES) {
    const u = dom.u[0] + (dom.u[1] - dom.u[0]) * fu;
    for (const fv of SAFE_UV_SAMPLES) {
      const v = dom.v[0] + (dom.v[1] - dom.v[0]) * fv;
      const d1 = safeEvaluateSurfaceD1(face.surface, u, v);
      if (!d1) continue;
      const p = d1.point;
      const d = Math.hypot(p[0] - target[0], p[1] - target[1], p[2] - target[2]);
      if (d < bestD) { bestD = d; bestU = u; bestV = v; }
    }
  }
  return Number.isFinite(bestU) ? [bestU, bestV] : null;
}

function faceNormalNearPoint(face: BrepFace, pt: Point): [number, number, number] | null {
  if (face.surface.kind !== 'surface') return null;
  const uv = closestUvOnSurface(face, pt);
  if (!uv) return null;
  const d1 = safeEvaluateSurfaceD1(face.surface, uv[0], uv[1]);
  if (!d1) return null;
  const cx = d1.du[1] * d1.dv[2] - d1.du[2] * d1.dv[1];
  const cy = d1.du[2] * d1.dv[0] - d1.du[0] * d1.dv[2];
  const cz = d1.du[0] * d1.dv[1] - d1.du[1] * d1.dv[0];
  const n = unit3([cx, cy, cz]);
  if (!n) return null;
  const sign = face.sense === 'reversed' ? -1 : 1;
  return [n[0] * sign, n[1] * sign, n[2] * sign];
}

function edgeMidpoint(brep: Brep, edgeId: string): Point | null {
  const edge = brep.edges.find(e => e.id === edgeId);
  if (!edge) return null;
  const cps = edge.curve.controlPoints;
  if (!cps.length) return null;
  return cps[Math.floor(cps.length / 2)];
}

function edgeDirection(brep: Brep, edgeId: string): [number, number, number] | null {
  const edge = brep.edges.find(e => e.id === edgeId);
  if (!edge || edge.curve.controlPoints.length < 2) return null;
  const a = edge.curve.controlPoints[0];
  const b = edge.curve.controlPoints[edge.curve.controlPoints.length - 1];
  return unit3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
}

export interface DraftQualificationResult {
  readonly ok: true;
  readonly faces: string[];
}

export interface DraftQualificationProblem {
  readonly ok: false;
  readonly reason: string;
}

/**
 * Pre-qualifies a `draft` face selection against the body's live B-rep for `draftCommand.available()`:
 * 1. Rejects faces with interior holes (`face.loops.length > 1`) — kernel requires side faces without holes.
 * 2. Rejects unsupported revolve/sweep bodies.
 * 3. Rejects incomplete partial tangent chains along pull-parallel smooth G1 joints (e.g., selecting only 1 wall
 *    of a Slot / Obround / Closed-Spline extrusion without its tangent neighbors).
 */
export function qualifyDraftFaces(
  doc: StudioDoc,
  body: BodyResult,
  displayFaces: readonly DisplayFace[],
  pullUnit: readonly [number, number, number],
  checkPartialTangentChain = true,
): DraftQualificationResult | DraftQualificationProblem {
  const brep = brepForBody(doc, body);
  const baseNames = displayFaces.flatMap(f => f.name.split('+'));
  if (!brep) return { ok: true, faces: baseNames };

  const faceByName = new Map<string, BrepFace>();
  for (const bf of brep.faces) {
    if (bf.name) faceByName.set(bf.name, bf);
  }

  // Map each display face name to its B-rep face(s)
  const resolvedBrepFaces: BrepFace[] = [];
  for (const df of displayFaces) {
    const names = df.nativeFaces?.length ? df.nativeFaces.map(nf => nf.name) : df.name.split('+');
    for (const name of names) {
      const bf = faceByName.get(name);
      if (bf) {
        resolvedBrepFaces.push(bf);
      } else {
        const prefix = `${name}#`;
        for (const cand of brep.faces) {
          if (cand.name && cand.name.startsWith(prefix)) {
            resolvedBrepFaces.push(cand);
          }
        }
      }
    }
  }

  // 1. Reject any picked face with interior hole loops (`loops.length > 1`)
  for (const bf of resolvedBrepFaces) {
    if (bf.loops.length > 1) {
      return { ok: false, reason: 'A draft takes side faces square to the pull without holes.' };
    }
  }

  // 1b. Reject pure circular planar caps (outer loop has only curved edges, degree >= 2 — e.g. cylinder/circle caps)
  const loopMap = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeMap = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
  for (const bf of resolvedBrepFaces) {
    if (bf.surface.kind === 'surface' && bf.surface.degreeU === 1 && bf.surface.degreeV === 1) {
      const outer = loopMap.get(bf.loops[0]);
      if (outer && outer.coedges.length > 0) {
        const allCurved = outer.coedges.every(cid => {
          const eid = coedgeMap.get(cid)?.edge;
          const edge = eid ? edgeMap.get(eid) : undefined;
          return edge !== undefined && edge.curve.degree >= 2;
        });
        if (allCurved) {
          return { ok: false, reason: 'Circular end caps cannot be drafted; select the cylindrical side wall instead.' };
        }
      }
    }
  }

  // 2. Reject unsupported revolve/sweep bodies (e.g. cone/torus/sweep caps that fail similarity-in-XY)
  const topNode = body.ref ? doc.nodes[body.ref.node] : undefined;
  if (topNode && (topNode.kind === 'revolve' || topNode.kind === 'sweep' || topNode.kind === 'sweep-curve')) {
    return { ok: false, reason: `Draft is not supported on ${topNode.kind} faces.` };
  }

  if (!checkPartialTangentChain) {
    return { ok: true, faces: baseNames };
  }

  // 3. Build edge adjacency map (used for touching merged-face rejection + partial tangent-chain detection)
  const edgeToFaces = new Map<string, BrepFace[]>();
  const faceToEdges = new Map<string, string[]>();
  for (const bf of brep.faces) {
    const eIds: string[] = [];
    for (const lid of bf.loops) {
      const loop = loopMap.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const co = coedgeMap.get(cid);
        if (!co) continue;
        eIds.push(co.edge);
        let arr = edgeToFaces.get(co.edge);
        if (!arr) { arr = []; edgeToFaces.set(co.edge, arr); }
        if (!arr.includes(bf)) arr.push(bf);
      }
    }
    faceToEdges.set(bf.id, eIds);
  }

  // 3a. Reject merged coplanar display faces whose constituent B-rep faces share a seam edge (kernel refuses touching draft faces)
  for (const df of displayFaces) {
    if (!df.name.includes('+')) continue;
    const members = df.name.split('+').map(n => faceByName.get(n)).filter((f): f is BrepFace => !!f);
    if (members.length < 2) continue;
    const memberSet = new Set(members.map(m => m.id));
    for (const m of members) {
      for (const eid of faceToEdges.get(m.id) ?? []) {
        const adj = edgeToFaces.get(eid);
        if (adj && adj.length === 2 && memberSet.has(adj[0].id) && memberSet.has(adj[1].id) && adj[0].id !== adj[1].id) {
          return {
            ok: false,
            reason: `Merged coplanar face "${df.name}" consists of touching faces (${adj[0].name} and ${adj[1].name}) that cannot be drafted together.`,
          };
        }
      }
    }
  }

  const selectedIds = new Set<string>(resolvedBrepFaces.map(f => f.id));
  for (const cur of resolvedBrepFaces) {
    const eIds = faceToEdges.get(cur.id) ?? [];
    for (const eid of eIds) {
      const adj = edgeToFaces.get(eid);
      if (!adj || adj.length !== 2) continue;
      const other = adj[0] === cur ? adj[1] : adj[0];
      if (selectedIds.has(other.id) || !other.name) continue;
      const ed = edgeDirection(brep, eid);
      if (!ed) continue;
      const mid = edgeMidpoint(brep, eid);
      if (!mid) continue;
      const n1 = faceNormalNearPoint(cur, mid);
      const n2 = faceNormalNearPoint(other, mid);
      if (!n1 || !n2) continue;
      const dotN = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
      if (dotN <= 0.9985) continue;
      const par = Math.abs(ed[0] * pullUnit[0] + ed[1] * pullUnit[1] + ed[2] * pullUnit[2]);
      if (par >= 0.98) {
        const otherMidN = faceOutwardNormalAtMid(other);
        if (!otherMidN || Math.abs(otherMidN[0] * pullUnit[0] + otherMidN[1] * pullUnit[1] + otherMidN[2] * pullUnit[2]) < 0.05) {
          return {
            ok: false,
            reason: `Select all tangent-connected side walls together (including ${other.name}) to draft a smooth tangent chain.`,
          };
        }
      } else {
        // Tangent-connected curved wall along a different extrusion axis (e.g. pulling a Slot side wall along X instead of Z):
        const otherIsCurved = other.surface.kind === 'surface' && (other.surface.degreeU > 1 || other.surface.degreeV > 1);
        const curIsPlanar = cur.surface.kind === 'surface' && cur.surface.degreeU === 1 && cur.surface.degreeV === 1;
        // Exclude top/bottom fillets (which are tangent to both side and cap); detect lateral side-to-side tangent joints
        if (otherIsCurved && curIsPlanar && topNode?.kind === 'extrude') {
          return {
            ok: false,
            reason: `Face ${cur.name} joins curved wall ${other.name} tangentially; draft along the extrusion axis with the full tangent chain selected.`,
          };
        }
      }
    }
  }

  return { ok: true, faces: baseNames };
}

/**
 * Walks the active `parent` feature chain of `ref` looking for the nearest unsuppressed
 * `shell`, `shell-corner`, or `shell-walls` ancestor, returning its minimum positive wall
 * thickness (mm), or `null` if the body is not a shelled thin-wall solid.
 */
export function thinWallThicknessOf(doc: StudioDoc, ref: BodyRef): number | null {
  const params = doc.parameters ?? {};
  const visited = new Set<number>();
  let curIdx: number | null = ref.node;
  while (curIdx !== null && Number.isInteger(curIdx) && curIdx >= 0 && curIdx < doc.nodes.length && !visited.has(curIdx)) {
    visited.add(curIdx);
    const node: StudioDoc['nodes'][number] | undefined = doc.nodes[curIdx];
    if (!node) break;
    if (!node.suppressed) {
      if (node.kind === 'shell' || node.kind === 'shell-corner') {
        const candidates: number[] = [];
        const mainT = resolveDim(node.thickness, params);
        if (mainT !== null && Number.isFinite(mainT) && mainT > 0) candidates.push(mainT);
        if (typeof node.floorThickness === 'number' && Number.isFinite(node.floorThickness) && node.floorThickness > 0) {
          candidates.push(node.floorThickness);
        }
        if (typeof node.ceilingThickness === 'number' && Number.isFinite(node.ceilingThickness) && node.ceilingThickness > 0) {
          candidates.push(node.ceilingThickness);
        }
        if (candidates.length > 0) return Math.min(...candidates);
      } else if (node.kind === 'shell-walls') {
        const candidates = Object.values(node.walls).filter(
          (w): w is number => typeof w === 'number' && Number.isFinite(w) && w > 0,
        );
        if (candidates.length > 0) return Math.min(...candidates);
      }
    }
    const parentRef: BodyRef | undefined = (node as { parent?: BodyRef }).parent;
    curIdx = parentRef && typeof parentRef.node === 'number' ? parentRef.node : null;
  }
  return null;
}

/**
 * Clamps a default fillet radius or chamfer distance safely below `wallThickness / 2` when
 * `2 * defaultSize >= wallThickness` on thin-walled shelled bodies, so initial preview succeeds
 * cleanly instead of immediately refusing with `2*R > t`.
 */
export function clampThinWallEdgeSize(defaultSize: number, wallThickness: number | null): number {
  if (wallThickness === null || !(Number.isFinite(wallThickness) && wallThickness > 0)) return defaultSize;
  if (2 * defaultSize < wallThickness) return defaultSize;
  const raw = wallThickness * 0.35;
  const rounded = raw >= 0.25
    ? Math.max(0.25, Math.round(raw * 10) / 10)
    : Math.max(0.05, Math.round(raw * 100) / 100);
  const safe = 2 * rounded >= wallThickness
    ? Math.max(0.05, Math.floor(wallThickness * 0.4 * 100) / 100)
    : rounded;
  return Math.min(defaultSize, safe);
}
