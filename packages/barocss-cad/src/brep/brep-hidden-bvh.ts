// Flat typed-array 2D AABB + MaxZ BVH for hidden-line triangle occlusion (#927).
// Eliminates uniform-grid cell clustering on large multi-part assemblies (100+ parts)
// and prunes rear subtrees in O(1) via per-node maxZ.

const LEAF_SIZE = 8;

export interface TriangleBvh2D {
  readonly count: number;
  /** Visit every triangle index whose padded 2D AABB contains (px, py) and whose padded maxZ > depth.
   * Stops immediately when `visitor` returns true.
   */
  visitPoint(px: number, py: number, depth: number, visitor: (triIndex: number) => boolean): boolean;
  /** Return every triangle index whose 2D AABB overlaps [ax, bx] x [ay, by]. */
  inBox(ax: number, ay: number, bx: number, by: number): number[];
}

export function buildTriangleBvh2D(t: readonly number[]): TriangleBvh2D {
  const n = Math.floor(t.length / 9);
  if (n === 0) {
    return {
      count: 0,
      visitPoint: () => false,
      inBox: () => [],
    };
  }

  const triMinX = new Float64Array(n);
  const triMinY = new Float64Array(n);
  const triMaxX = new Float64Array(n);
  const triMaxY = new Float64Array(n);
  const triMaxZ = new Float64Array(n);
  const triCx = new Float64Array(n);
  const triCy = new Float64Array(n);
  const order = new Int32Array(n);

  for (let k = 0; k < n; k++) {
    const o = k * 9;
    const x0 = t[o], y0 = t[o + 1], z0 = t[o + 2];
    const x1 = t[o + 3], y1 = t[o + 4], z1 = t[o + 5];
    const x2 = t[o + 6], y2 = t[o + 7], z2 = t[o + 8];

    const ax = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
    const bx = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
    const ay = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
    const by = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
    const az = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
    const bz = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);

    // Pad slightly beyond the -1e-7 barycentric tolerance used in triangle coverage tests.
    const padXY = 1e-5 * Math.max(1e-6, bx - ax, by - ay);
    const padZ = 1e-5 * Math.max(1e-6, bz - az);

    triMinX[k] = ax - padXY;
    triMaxX[k] = bx + padXY;
    triMinY[k] = ay - padXY;
    triMaxY[k] = by + padXY;
    triMaxZ[k] = bz + padZ;
    triCx[k] = 0.5 * (ax + bx);
    triCy[k] = 0.5 * (ay + by);
    order[k] = k;
  }

  const maxNodes = Math.max(1, 2 * n);
  const nodeMinX = new Float64Array(maxNodes);
  const nodeMinY = new Float64Array(maxNodes);
  const nodeMaxX = new Float64Array(maxNodes);
  const nodeMaxY = new Float64Array(maxNodes);
  const nodeMaxZ = new Float64Array(maxNodes);
  // If count > 0, node is a leaf referencing order[first .. first + count).
  // Otherwise, left = first, right = first + 1 (or stored explicitly in left/right).
  const nodeLeft = new Int32Array(maxNodes);
  const nodeRight = new Int32Array(maxNodes);
  const nodeCount = new Int32Array(maxNodes);
  let nextNode = 0;

  // Iterative build stack: (nodeIdx, start, end)
  const buildNode = new Int32Array(64);
  const buildStart = new Int32Array(64);
  const buildEnd = new Int32Array(64);
  let sp = 0;

  const allocNode = (start: number, end: number): number => {
    const idx = nextNode++;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = start; i < end; i++) {
      const k = order[i];
      if (triMinX[k] < x0) x0 = triMinX[k];
      if (triMinY[k] < y0) y0 = triMinY[k];
      if (triMaxX[k] > x1) x1 = triMaxX[k];
      if (triMaxY[k] > y1) y1 = triMaxY[k];
      if (triMaxZ[k] > z1) z1 = triMaxZ[k];
    }
    nodeMinX[idx] = x0;
    nodeMinY[idx] = y0;
    nodeMaxX[idx] = x1;
    nodeMaxY[idx] = y1;
    nodeMaxZ[idx] = z1;
    return idx;
  };

  const root = allocNode(0, n);
  buildNode[sp] = root;
  buildStart[sp] = 0;
  buildEnd[sp] = n;
  sp++;

  while (sp > 0) {
    sp--;
    const node = buildNode[sp];
    const start = buildStart[sp];
    const end = buildEnd[sp];
    const count = end - start;

    if (count <= LEAF_SIZE) {
      nodeLeft[node] = start;
      nodeCount[node] = count;
      continue;
    }

    // Choose split axis by centroid extent.
    let cMinX = Infinity, cMaxX = -Infinity, cMinY = Infinity, cMaxY = -Infinity;
    for (let i = start; i < end; i++) {
      const k = order[i];
      const cx = triCx[k], cy = triCy[k];
      if (cx < cMinX) cMinX = cx;
      if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cy > cMaxY) cMaxY = cy;
    }
    const splitX = (cMaxX - cMinX) >= (cMaxY - cMinY);
    const centroids = splitX ? triCx : triCy;
    const midCoord = splitX ? 0.5 * (cMinX + cMaxX) : 0.5 * (cMinY + cMaxY);

    let i = start;
    let j = end - 1;
    while (i <= j) {
      if (centroids[order[i]] < midCoord) {
        i++;
      } else {
        const tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
        j--;
      }
    }

    let split = i;
    if (split <= start || split >= end) {
      split = start + (count >> 1);
    }

    const leftIdx = allocNode(start, split);
    const rightIdx = allocNode(split, end);
    nodeLeft[node] = leftIdx;
    nodeRight[node] = rightIdx;
    nodeCount[node] = 0;

    // Push larger child first so stack depth stays O(log N).
    if (split - start >= end - split) {
      buildNode[sp] = leftIdx; buildStart[sp] = start; buildEnd[sp] = split; sp++;
      buildNode[sp] = rightIdx; buildStart[sp] = split; buildEnd[sp] = end; sp++;
    } else {
      buildNode[sp] = rightIdx; buildStart[sp] = split; buildEnd[sp] = end; sp++;
      buildNode[sp] = leftIdx; buildStart[sp] = start; buildEnd[sp] = split; sp++;
    }
  }

  const stack = new Int32Array(128);

  return {
    count: n,
    visitPoint(px: number, py: number, depth: number, visitor: (triIndex: number) => boolean): boolean {
      if (
        px < nodeMinX[0] || px > nodeMaxX[0] ||
        py < nodeMinY[0] || py > nodeMaxY[0] ||
        nodeMaxZ[0] <= depth
      ) {
        return false;
      }
      let top = 1;
      stack[0] = 0;
      while (top > 0) {
        const node = stack[--top];
        const cnt = nodeCount[node];
        if (cnt > 0) {
          const start = nodeLeft[node];
          const end = start + cnt;
          for (let i = start; i < end; i++) {
            const k = order[i];
            if (
              px < triMinX[k] || px > triMaxX[k] ||
              py < triMinY[k] || py > triMaxY[k] ||
              triMaxZ[k] <= depth
            ) {
              continue;
            }
            if (visitor(k)) return true;
          }
        } else {
          const l = nodeLeft[node];
          const r = nodeRight[node];
          const hitL =
            px >= nodeMinX[l] && px <= nodeMaxX[l] &&
            py >= nodeMinY[l] && py <= nodeMaxY[l] &&
            nodeMaxZ[l] > depth;
          const hitR =
            px >= nodeMinX[r] && px <= nodeMaxX[r] &&
            py >= nodeMinY[r] && py <= nodeMaxY[r] &&
            nodeMaxZ[r] > depth;
          if (hitL && hitR) {
            // Visit nearer child first (higher maxZ) to trigger early hit termination faster.
            if (nodeMaxZ[l] >= nodeMaxZ[r]) {
              stack[top++] = r;
              stack[top++] = l;
            } else {
              stack[top++] = l;
              stack[top++] = r;
            }
          } else if (hitL) {
            stack[top++] = l;
          } else if (hitR) {
            stack[top++] = r;
          }
        }
      }
      return false;
    },

    inBox(ax: number, ay: number, bx: number, by: number): number[] {
      if (bx < nodeMinX[0] || ax > nodeMaxX[0] || by < nodeMinY[0] || ay > nodeMaxY[0]) return [];
      const out: number[] = [];
      let top = 1;
      stack[0] = 0;
      while (top > 0) {
        const node = stack[--top];
        const cnt = nodeCount[node];
        if (cnt > 0) {
          const start = nodeLeft[node];
          const end = start + cnt;
          for (let i = start; i < end; i++) {
            const k = order[i];
            if (triMaxX[k] < ax || triMinX[k] > bx || triMaxY[k] < ay || triMinY[k] > by) continue;
            out.push(k);
          }
        } else {
          const l = nodeLeft[node];
          const r = nodeRight[node];
          if (nodeMaxX[l] >= ax && nodeMinX[l] <= bx && nodeMaxY[l] >= ay && nodeMinY[l] <= by) stack[top++] = l;
          if (nodeMaxX[r] >= ax && nodeMinX[r] <= bx && nodeMaxY[r] >= ay && nodeMinY[r] <= by) stack[top++] = r;
        }
      }
      return out;
    },
  };
}
