import type { Point } from '../../types.js';
import type { BrepMesh } from '../brep-tessellate.js';
import { appendToMapArray, isFiniteNum } from '../../core/kernel-ssot-utils.js';
import type { WatertightCoTessellationMesh, WatertightVerificationReport, TJunctionDiagnostic } from './types.js';
import { cotessInputError, cotessEdgeKeyPair, cotessDirectedEdgeKey, cotessPointToSegmentDist3 } from './geometry.js';
import { cotessWeldPositionsAndIndices } from './weld.js';

/**
 * Watertight & Zero-T-Junction Verification Gate:
 * Audits any `WatertightCoTessellationMesh` or standard `BrepMesh` for:
 * - Open boundary edges (`openBoundaryEdgeCount`)
 * - Non-manifold edges (`nonManifoldEdgeCount`)
 * - Winding orientation mismatches (`orientationMismatchEdgeCount`)
 * - T-junctions where a vertex lies strictly inside an adjacent edge (`tJunctionCount`)
 * - NaN vertices and degenerate triangles
 */
export function verifyWatertightCoTessellation(
  mesh: WatertightCoTessellationMesh | BrepMesh,
  options: { readonly weldToleranceMM?: number; readonly tJunctionToleranceMM?: number } = {},
): WatertightVerificationReport {
  if (!mesh || !mesh.positions || !mesh.indices) {
    throw cotessInputError('mesh must provide positions and indices typed arrays');
  }

  const meshEffectiveWeldTol = (mesh as WatertightCoTessellationMesh).effectiveWeldToleranceMM;
  const weldTol =
    isFiniteNum(options.weldToleranceMM) && options.weldToleranceMM > 0
      ? options.weldToleranceMM
      : isFiniteNum(meshEffectiveWeldTol) && meshEffectiveWeldTol > 0
        ? meshEffectiveWeldTol
        : 1e-6;
  const tJuncTol =
    isFiniteNum(options.tJunctionToleranceMM) &&
    options.tJunctionToleranceMM > 0
      ? options.tJunctionToleranceMM
      : Math.max(1e-5, weldTol * 10);

  // Check NaN vertices first.
  let nanVertexCount = 0;
  const rawVertexCount = Math.floor(mesh.positions.length / 3);
  for (let i = 0; i < rawVertexCount; i++) {
    if (
      !Number.isFinite(mesh.positions[i * 3]) ||
      !Number.isFinite(mesh.positions[i * 3 + 1]) ||
      !Number.isFinite(mesh.positions[i * 3 + 2])
    ) {
      nanVertexCount++;
    }
  }

  // Weld duplicate positions (preserving per-shell separation when `vertexShellIds` is present, #4468).
  const meshShellIds = (mesh as WatertightCoTessellationMesh).vertexShellIds;
  const welded = cotessWeldPositionsAndIndices(
    mesh.positions,
    mesh.normals ?? new Float64Array(mesh.positions.length),
    mesh.indices,
    weldTol,
    meshShellIds,
  );
  const pos = welded.positions;
  const idx = welded.indices;
  const vCount = Math.floor(pos.length / 3);
  const tCount = Math.floor(idx.length / 3);

  const undirectedEdgeCounts = new Map<string, number>();
  const directedEdgeCounts = new Map<string, number>();
  const edgeIndexByKey = new Map<string, number>();
  const uniqueEdges: [number, number][] = [];
  const edgeOpposites: number[][] = [];
  let degenerateTriangleCount = 0;

  for (let t = 0; t < tCount; t++) {
    const a = idx[t * 3];
    const b = idx[t * 3 + 1];
    const c = idx[t * 3 + 2];
    if (a === b || b === c || c === a) {
      degenerateTriangleCount++;
      continue;
    }
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (!Number.isFinite(area) || area <= 1e-12) {
      degenerateTriangleCount++;
      continue;
    }

    const triEdges: readonly [number, number, number][] = [
      [a, b, c],
      [b, c, a],
      [c, a, b],
    ];
    for (let e = 0; e < 3; e++) {
      const u = triEdges[e][0];
      const v = triEdges[e][1];
      const opp = triEdges[e][2];
      const uKey = cotessEdgeKeyPair(u, v);
      const prev = undirectedEdgeCounts.get(uKey) ?? 0;
      if (prev === 0) {
        edgeIndexByKey.set(uKey, uniqueEdges.length);
        uniqueEdges.push(u < v ? [u, v] : [v, u]);
        edgeOpposites.push([opp]);
      } else {
        edgeOpposites[edgeIndexByKey.get(uKey)!].push(opp);
      }
      undirectedEdgeCounts.set(uKey, prev + 1);

      const dKey = cotessDirectedEdgeKey(u, v);
      directedEdgeCounts.set(dKey, (directedEdgeCounts.get(dKey) ?? 0) + 1);
    }
  }

  let openBoundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let orientationMismatchEdgeCount = 0;
  const openEdgeFlags = new Uint8Array(uniqueEdges.length);
  const openVertexFlags = new Uint8Array(vCount);
  const compParent = new Int32Array(vCount);
  for (let i = 0; i < vCount; i++) compParent[i] = i;
  const findComp = (x: number): number => {
    let r = x;
    while (compParent[r] !== r) r = compParent[r];
    let cur = x;
    while (compParent[cur] !== r) {
      const nxt = compParent[cur];
      compParent[cur] = r;
      cur = nxt;
    }
    return r;
  };
  const unionComp = (a: number, b: number): void => {
    const ra = findComp(a);
    const rb = findComp(b);
    if (ra !== rb) compParent[rb] = ra;
  };

  for (let i = 0; i < uniqueEdges.length; i++) {
    const [u, v] = uniqueEdges[i];
    unionComp(u, v);
    const uKey = cotessEdgeKeyPair(u, v);
    const count = undirectedEdgeCounts.get(uKey) ?? 0;
    if (count === 1) {
      openBoundaryEdgeCount++;
      openEdgeFlags[i] = 1;
      openVertexFlags[u] = 1;
      openVertexFlags[v] = 1;
    } else if (count > 2) {
      nonManifoldEdgeCount++;
    } else if (count === 2) {
      const fwd = directedEdgeCounts.get(cotessDirectedEdgeKey(u, v)) ?? 0;
      const rev = directedEdgeCounts.get(cotessDirectedEdgeKey(v, u)) ?? 0;
      if (fwd !== 1 || rev !== 1) orientationMismatchEdgeCount++;
    }
  }

  // T-junction detection: check if any vertex lies strictly inside the open segment (t in (0.001, 0.999))
  // of any mesh edge within `tJuncTol` using 3D spatial-hash buckets (O(|E| + |V|) instead of O(|E|*|V|), #3667).
  const tJunctionSamples: TJunctionDiagnostic[] = [];
  let tJunctionCount = 0;

  if (vCount > 2 && uniqueEdges.length > 0) {
    let bbMinX = Infinity, bbMinY = Infinity, bbMinZ = Infinity;
    let bbMaxX = -Infinity, bbMaxY = -Infinity, bbMaxZ = -Infinity;
    for (let vi = 0; vi < vCount; vi++) {
      const x = pos[vi * 3], y = pos[vi * 3 + 1], z = pos[vi * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x < bbMinX) bbMinX = x; if (x > bbMaxX) bbMaxX = x;
      if (y < bbMinY) bbMinY = y; if (y > bbMaxY) bbMaxY = y;
      if (z < bbMinZ) bbMinZ = z; if (z > bbMaxZ) bbMaxZ = z;
    }
    const span = Math.max(bbMaxX - bbMinX, bbMaxY - bbMinY, bbMaxZ - bbMinZ, 1e-3);
    let edgeLenSum = 0;
    const sampleStep = Math.max(1, Math.floor(uniqueEdges.length / 512));
    let sampledEdges = 0;
    for (let ei = 0; ei < uniqueEdges.length; ei += sampleStep) {
      const [u, v] = uniqueEdges[ei];
      edgeLenSum += Math.hypot(
        pos[v * 3] - pos[u * 3],
        pos[v * 3 + 1] - pos[u * 3 + 1],
        pos[v * 3 + 2] - pos[u * 3 + 2],
      );
      sampledEdges++;
    }
    const avgEdgeLen = sampledEdges > 0 ? edgeLenSum / sampledEdges : span * 0.1;
    const gridCell = Math.max(
      tJuncTol * 4,
      avgEdgeLen,
      span / Math.max(8, Math.cbrt(vCount) * 2),
      1e-4,
    );
    const invGrid = 1 / gridCell;
    const cellKey = (gx: number, gy: number, gz: number) => `${gx},${gy},${gz}`;
    const vBuckets = new Map<string, number[]>();
    for (let vi = 0; vi < vCount; vi++) {
      const x = pos[vi * 3], y = pos[vi * 3 + 1], z = pos[vi * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const k = cellKey(Math.floor(x * invGrid), Math.floor(y * invGrid), Math.floor(z * invGrid));
      appendToMapArray(vBuckets, k, vi);
    }

    const visitedMark = new Int32Array(vCount);
    let stamp = 0;

    const testVertexAgainstEdge = (
      vi: number,
      u: number,
      v: number,
      edgeComp: number,
      edgeIsOpen: boolean,
      opps: readonly number[],
      minX: number,
      maxX: number,
      minY: number,
      maxY: number,
      minZ: number,
      maxZ: number,
      pA: Point,
      pB: Point,
    ): void => {
      if (vi === u || vi === v || visitedMark[vi] === stamp) return;
      // A topological T-junction requires an open/non-manifold boundary crack: an interior edge
      // with two properly oriented incident triangles and a closed-fan vertex on the same or another
      // closed manifold shell cannot form a topological crack (a small point-to-edge distance there
      // is chord-sagitta proximity on a smooth curved mesh, #4468, #4526).
      if (!edgeIsOpen && openVertexFlags[vi] === 0) return;
      // If vi is already the opposite vertex of a triangle (u, v, vi) incident to edge (u, v),
      // edges (u, vi) and (vi, v) already close the mesh at vi — not a topological T-junction (#4420, #4422).
      for (let oi = 0; oi < opps.length; oi++) {
        if (opps[oi] === vi) return;
      }
      visitedMark[vi] = stamp;
      const px = pos[vi * 3];
      if (px < minX || px > maxX) return;
      const py = pos[vi * 3 + 1];
      if (py < minY || py > maxY) return;
      const pz = pos[vi * 3 + 2];
      if (pz < minZ || pz > maxZ) return;

      const res = cotessPointToSegmentDist3([px, py, pz], pA, pB);
      if (res.dist <= tJuncTol && res.t > 1e-3 && res.t < 1 - 1e-3) {
        tJunctionCount++;
        if (tJunctionSamples.length < 16) {
          tJunctionSamples.push({
            vertexIndex: vi,
            edgeVertexA: u,
            edgeVertexB: v,
            distanceMM: res.dist,
            paramT: res.t,
          });
        }
      }
    };

    for (let ei = 0; ei < uniqueEdges.length; ei++) {
      stamp++;
      const [u, v] = uniqueEdges[ei];
      const edgeComp = findComp(u);
      const edgeIsOpen = openEdgeFlags[ei] === 1;
      const opps = edgeOpposites[ei];
      const ax = pos[u * 3], ay = pos[u * 3 + 1], az = pos[u * 3 + 2];
      const bx = pos[v * 3], by = pos[v * 3 + 1], bz = pos[v * 3 + 2];

      const minX = (ax < bx ? ax : bx) - tJuncTol;
      const maxX = (ax > bx ? ax : bx) + tJuncTol;
      const minY = (ay < by ? ay : by) - tJuncTol;
      const maxY = (ay > by ? ay : by) + tJuncTol;
      const minZ = (az < bz ? az : bz) - tJuncTol;
      const maxZ = (az > bz ? az : bz) + tJuncTol;

      const pA: Point = [ax, ay, az];
      const pB: Point = [bx, by, bz];

      const gx0 = Math.floor(minX * invGrid), gx1 = Math.floor(maxX * invGrid);
      const gy0 = Math.floor(minY * invGrid), gy1 = Math.floor(maxY * invGrid);
      const gz0 = Math.floor(minZ * invGrid), gz1 = Math.floor(maxZ * invGrid);
      const cellVolume = (gx1 - gx0 + 1) * (gy1 - gy0 + 1) * (gz1 - gz0 + 1);

      if (cellVolume <= 256) {
        for (let gx = gx0; gx <= gx1; gx++) {
          for (let gy = gy0; gy <= gy1; gy++) {
            for (let gz = gz0; gz <= gz1; gz++) {
              const list = vBuckets.get(cellKey(gx, gy, gz));
              if (!list) continue;
              for (let k = 0; k < list.length; k++) {
                testVertexAgainstEdge(list[k], u, v, edgeComp, edgeIsOpen, opps, minX, maxX, minY, maxY, minZ, maxZ, pA, pB);
              }
            }
          }
        }
      } else {
        // Long outlier edge spanning many grid cells: march along segment at 0.5*gridCell steps
        // and inspect the 3x3x3 cell neighborhood around each sample.
        const segLen = Math.hypot(bx - ax, by - ay, bz - az);
        const steps = Math.max(1, Math.ceil(segLen / (gridCell * 0.5)));
        const checkedCells = new Set<string>();
        for (let s = 0; s <= steps; s++) {
          const frac = s / steps;
          const sx = ax + (bx - ax) * frac;
          const sy = ay + (by - ay) * frac;
          const sz = az + (bz - az) * frac;
          const cgx = Math.floor(sx * invGrid);
          const cgy = Math.floor(sy * invGrid);
          const cgz = Math.floor(sz * invGrid);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dz = -1; dz <= 1; dz++) {
                const ck = cellKey(cgx + dx, cgy + dy, cgz + dz);
                if (checkedCells.has(ck)) continue;
                checkedCells.add(ck);
                const list = vBuckets.get(ck);
                if (!list) continue;
                for (let k = 0; k < list.length; k++) {
                  testVertexAgainstEdge(list[k], u, v, edgeComp, edgeIsOpen, opps, minX, maxX, minY, maxY, minZ, maxZ, pA, pB);
                }
              }
            }
          }
        }
      }
    }
  }

  const validTriCount = tCount - degenerateTriangleCount;
  const eulerCharacteristic = vCount - uniqueEdges.length + validTriCount;
  const isManifold = nonManifoldEdgeCount === 0 && orientationMismatchEdgeCount === 0;
  const isWatertight =
    nanVertexCount === 0 &&
    degenerateTriangleCount === 0 &&
    openBoundaryEdgeCount === 0 &&
    nonManifoldEdgeCount === 0 &&
    orientationMismatchEdgeCount === 0 &&
    tJunctionCount === 0 &&
    validTriCount > 0;

  return {
    isWatertight,
    isManifold,
    vertexCount: vCount,
    triangleCount: validTriCount,
    uniqueEdgeCount: uniqueEdges.length,
    openBoundaryEdgeCount,
    nonManifoldEdgeCount,
    orientationMismatchEdgeCount,
    tJunctionCount,
    nanVertexCount,
    degenerateTriangleCount,
    eulerCharacteristic,
    tJunctionSamples,
  };
}
