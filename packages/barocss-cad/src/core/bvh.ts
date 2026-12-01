// Lightweight, flat typed-array AABB BVH (3D & 2D) and 3D spatial hash for kernel broad-phase queries.
// Zero per-node JS object allocation; iterative stack traversal; NaN-safe (unbounded items always tested).

const DEFAULT_LEAF_SIZE = 4;
const MAX_CENTROID_SPLIT_DEPTH = 48;

function box3Overlaps(
  a: Float64Array, ao: number,
  b: Float64Array, bo: number,
  pad: number,
): boolean {
  return a[ao] <= b[bo + 3] + pad && b[bo] <= a[ao + 3] + pad
    && a[ao + 1] <= b[bo + 4] + pad && b[bo + 1] <= a[ao + 4] + pad
    && a[ao + 2] <= b[bo + 5] + pad && b[bo + 2] <= a[ao + 5] + pad;
}

function box3HalfPerimeter(b: Float64Array, o: number): number {
  return (b[o + 3] - b[o]) + (b[o + 4] - b[o + 1]) + (b[o + 5] - b[o + 2]);
}

function rayHitsBox3(
  b: Float64Array, o: number,
  ox: number, oy: number, oz: number,
  invDx: number, invDy: number, invDz: number,
  pad: number,
): boolean {
  let near = -pad;
  let far = Infinity;

  const ax0 = b[o] - pad, ax1 = b[o + 3] + pad;
  if (invDx === 0) {
    if (ox < ax0 || ox > ax1) return false;
  } else {
    let t0 = (ax0 - ox) * invDx, t1 = (ax1 - ox) * invDx;
    if (invDx < 0) { const t = t0; t0 = t1; t1 = t; }
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return false;
  }

  const ay0 = b[o + 1] - pad, ay1 = b[o + 4] + pad;
  if (invDy === 0) {
    if (oy < ay0 || oy > ay1) return false;
  } else {
    let t0 = (ay0 - oy) * invDy, t1 = (ay1 - oy) * invDy;
    if (invDy < 0) { const t = t0; t0 = t1; t1 = t; }
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return false;
  }

  const az0 = b[o + 2] - pad, az1 = b[o + 5] + pad;
  if (invDz === 0) {
    if (oz < az0 || oz > az1) return false;
  } else {
    let t0 = (az0 - oz) * invDz, t1 = (az1 - oz) * invDz;
    if (invDz < 0) { const t = t0; t0 = t1; t1 = t; }
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return false;
  }

  return true;
}

/** Flat 3D AABB BVH supporting box, point, ray, dual-tree pair, and self-pair queries. */
export class Bvh3 {
  readonly count: number;
  readonly itemBounds: Float64Array;
  private readonly nodeBounds: Float64Array;
  private readonly nodeLeft: Int32Array;
  private readonly nodeRight: Int32Array;
  private readonly order: Int32Array;
  private readonly unbounded: Int32Array;
  private readonly hasRoot: boolean;
  private stack: Int32Array;
  private pairStackA: Int32Array;
  private pairStackB: Int32Array;

  private constructor(
    count: number,
    itemBounds: Float64Array,
    nodeBounds: Float64Array,
    nodeLeft: Int32Array,
    nodeRight: Int32Array,
    order: Int32Array,
    unbounded: Int32Array,
    hasRoot: boolean,
  ) {
    this.count = count;
    this.itemBounds = itemBounds;
    this.nodeBounds = nodeBounds;
    this.nodeLeft = nodeLeft;
    this.nodeRight = nodeRight;
    this.order = order;
    this.unbounded = unbounded;
    this.hasRoot = hasRoot;
    this.stack = new Int32Array(128);
    this.pairStackA = new Int32Array(128);
    this.pairStackB = new Int32Array(128);
  }

  /** Build a 3D BVH from a flat Float64Array of [minX, minY, minZ, maxX, maxY, maxZ] boxes. */
  static fromBoxes(itemBounds: Float64Array, count: number, leafSize = DEFAULT_LEAF_SIZE): Bvh3 {
    const leaf = Math.max(1, leafSize | 0);
    const boundedList = new Int32Array(count);
    const unboundedTmp: number[] = [];
    let boundedCount = 0;
    for (let i = 0; i < count; i++) {
      const o = i * 6;
      const x0 = itemBounds[o], y0 = itemBounds[o + 1], z0 = itemBounds[o + 2];
      const x1 = itemBounds[o + 3], y1 = itemBounds[o + 4], z1 = itemBounds[o + 5];
      if (x0 <= x1 && y0 <= y1 && z0 <= z1
        && Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(z0)
        && Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(z1)) {
        boundedList[boundedCount++] = i;
      } else {
        unboundedTmp.push(i);
      }
    }
    const order = boundedList.subarray(0, boundedCount);
    const unbounded = Int32Array.from(unboundedTmp);
    if (boundedCount === 0) {
      return new Bvh3(count, itemBounds, new Float64Array(0), new Int32Array(0), new Int32Array(0), order, unbounded, false);
    }
    const maxNodes = Math.max(1, 2 * boundedCount);
    const nodeBounds = new Float64Array(maxNodes * 6);
    const nodeLeft = new Int32Array(maxNodes);
    const nodeRight = new Int32Array(maxNodes);
    let nextNode = 0;

    const buildNode = (start: number, end: number, depth: number): number => {
      const node = nextNode++;
      const no = node * 6;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
      let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
      for (let k = start; k < end; k++) {
        const io = order[k] * 6;
        const x0 = itemBounds[io], y0 = itemBounds[io + 1], z0 = itemBounds[io + 2];
        const x1 = itemBounds[io + 3], y1 = itemBounds[io + 4], z1 = itemBounds[io + 5];
        if (x0 < minX) minX = x0; if (y0 < minY) minY = y0; if (z0 < minZ) minZ = z0;
        if (x1 > maxX) maxX = x1; if (y1 > maxY) maxY = y1; if (z1 > maxZ) maxZ = z1;
        const cx = 0.5 * (x0 + x1), cy = 0.5 * (y0 + y1), cz = 0.5 * (z0 + z1);
        if (cx < cMinX) cMinX = cx; if (cy < cMinY) cMinY = cy; if (cz < cMinZ) cMinZ = cz;
        if (cx > cMaxX) cMaxX = cx; if (cy > cMaxY) cMaxY = cy; if (cz > cMaxZ) cMaxZ = cz;
      }
      nodeBounds[no] = minX; nodeBounds[no + 1] = minY; nodeBounds[no + 2] = minZ;
      nodeBounds[no + 3] = maxX; nodeBounds[no + 4] = maxY; nodeBounds[no + 5] = maxZ;

      const span = end - start;
      if (span <= leaf) {
        nodeLeft[node] = ~start;
        nodeRight[node] = span;
        return node;
      }

      let mid: number;
      if (depth >= MAX_CENTROID_SPLIT_DEPTH) {
        mid = (start + end) >> 1;
      } else {
        const ex = cMaxX - cMinX, ey = cMaxY - cMinY, ez = cMaxZ - cMinZ;
        const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
        const split = axis === 0 ? 0.5 * (cMinX + cMaxX) : axis === 1 ? 0.5 * (cMinY + cMaxY) : 0.5 * (cMinZ + cMaxZ);
        let lo = start, hi = end - 1;
        while (lo <= hi) {
          const io = order[lo] * 6 + axis;
          if (0.5 * (itemBounds[io] + itemBounds[io + 3]) < split) {
            lo++;
          } else {
            const tmp = order[lo];
            order[lo] = order[hi];
            order[hi] = tmp;
            hi--;
          }
        }
        mid = lo === start || lo === end ? (start + end) >> 1 : lo;
      }

      const left = buildNode(start, mid, depth + 1);
      const right = buildNode(mid, end, depth + 1);
      nodeLeft[node] = left;
      nodeRight[node] = right;
      return node;
    };

    buildNode(0, boundedCount, 0);
    return new Bvh3(
      count,
      itemBounds,
      nodeBounds.subarray(0, nextNode * 6),
      nodeLeft.subarray(0, nextNode),
      nodeRight.subarray(0, nextNode),
      order,
      unbounded,
      true,
    );
  }

  /** Build a 3D BVH from items exposing `{ min, max }`. */
  static fromItems<T>(
    items: readonly T[],
    boundsOf: (item: T) => { readonly min: readonly number[]; readonly max: readonly number[] },
    leafSize = DEFAULT_LEAF_SIZE,
  ): Bvh3 {
    const n = items.length;
    const boxes = new Float64Array(n * 6);
    for (let i = 0; i < n; i++) {
      const b = boundsOf(items[i]);
      const o = i * 6;
      boxes[o] = b.min[0]; boxes[o + 1] = b.min[1]; boxes[o + 2] = b.min[2];
      boxes[o + 3] = b.max[0]; boxes[o + 4] = b.max[1]; boxes[o + 5] = b.max[2];
    }
    return Bvh3.fromBoxes(boxes, n, leafSize);
  }

  private pushStack(sp: number, value: number): number {
    if (sp >= this.stack.length) {
      const grown = new Int32Array(this.stack.length * 2);
      grown.set(this.stack);
      this.stack = grown;
    }
    this.stack[sp] = value;
    return sp + 1;
  }

  private pushPair(sp: number, a: number, b: number): number {
    if (sp >= this.pairStackA.length) {
      const nextLen = this.pairStackA.length * 2;
      const grownA = new Int32Array(nextLen);
      const grownB = new Int32Array(nextLen);
      grownA.set(this.pairStackA);
      grownB.set(this.pairStackB);
      this.pairStackA = grownA;
      this.pairStackB = grownB;
    }
    this.pairStackA[sp] = a;
    this.pairStackB[sp] = b;
    return sp + 1;
  }

  /** Collect all item indices whose AABB overlaps [min - pad, max + pad]. */
  queryBox(
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number,
    pad: number,
    out: number[],
  ): number[] {
    for (let i = 0; i < this.unbounded.length; i++) out.push(this.unbounded[i]);
    if (!this.hasRoot) return out;
    const qMinX = minX - pad, qMinY = minY - pad, qMinZ = minZ - pad;
    const qMaxX = maxX + pad, qMaxY = maxY + pad, qMaxZ = maxZ + pad;
    const nb = this.nodeBounds, nl = this.nodeLeft, nr = this.nodeRight;
    const ib = this.itemBounds, ord = this.order;
    let sp = 0;
    sp = this.pushStack(sp, 0);
    while (sp > 0) {
      const node = this.stack[--sp];
      const no = node * 6;
      if (nb[no + 3] < qMinX || nb[no] > qMaxX || nb[no + 4] < qMinY || nb[no + 1] > qMaxY || nb[no + 5] < qMinZ || nb[no + 2] > qMaxZ) continue;
      const left = nl[node];
      if (left < 0) {
        const start = ~left, end = start + nr[node];
        for (let k = start; k < end; k++) {
          const idx = ord[k], io = idx * 6;
          if (ib[io + 3] >= qMinX && ib[io] <= qMaxX && ib[io + 4] >= qMinY && ib[io + 1] <= qMaxY && ib[io + 5] >= qMinZ && ib[io + 2] <= qMaxZ) {
            out.push(idx);
          }
        }
      } else {
        sp = this.pushStack(sp, nr[node]);
        sp = this.pushStack(sp, left);
      }
    }
    return out;
  }

  /** Collect all item indices whose AABB padded by `pad` contains `(x, y, z)`. */
  queryPoint(x: number, y: number, z: number, pad: number, out: number[]): number[] {
    return this.queryBox(x, y, z, x, y, z, pad, out);
  }

  /** Return true immediately if any item whose AABB padded by `pad` contains `(x, y, z)` satisfies `predicate`. */
  queryPointAny(x: number, y: number, z: number, pad: number, predicate: (index: number) => boolean): boolean {
    for (let i = 0; i < this.unbounded.length; i++) if (predicate(this.unbounded[i])) return true;
    if (!this.hasRoot) return false;
    const nb = this.nodeBounds, nl = this.nodeLeft, nr = this.nodeRight;
    const ib = this.itemBounds, ord = this.order;
    const qMinX = x - pad, qMaxX = x + pad, qMinY = y - pad, qMaxY = y + pad, qMinZ = z - pad, qMaxZ = z + pad;
    if (nb[3] < qMinX || nb[0] > qMaxX || nb[4] < qMinY || nb[1] > qMaxY || nb[5] < qMinZ || nb[2] > qMaxZ) return false;
    let sp = 0;
    sp = this.pushStack(sp, 0);
    while (sp > 0) {
      const node = this.stack[--sp];
      const no = node * 6;
      if (nb[no + 3] < qMinX || nb[no] > qMaxX || nb[no + 4] < qMinY || nb[no + 1] > qMaxY || nb[no + 5] < qMinZ || nb[no + 2] > qMaxZ) continue;
      const left = nl[node];
      if (left < 0) {
        const start = ~left, end = start + nr[node];
        for (let k = start; k < end; k++) {
          const idx = ord[k], io = idx * 6;
          if (ib[io + 3] >= qMinX && ib[io] <= qMaxX && ib[io + 4] >= qMinY && ib[io + 1] <= qMaxY && ib[io + 5] >= qMinZ && ib[io + 2] <= qMaxZ) {
            if (predicate(idx)) return true;
          }
        }
      } else {
        sp = this.pushStack(sp, nr[node]);
        sp = this.pushStack(sp, left);
      }
    }
    return false;
  }

  /** Collect all item indices whose AABB padded by `pad` is intersected by the half-line o + t·d (t ≥ -pad). */
  queryRay(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    pad: number,
    out: number[],
  ): number[] {
    for (let i = 0; i < this.unbounded.length; i++) out.push(this.unbounded[i]);
    if (!this.hasRoot) return out;
    const invDx = Math.abs(dx) < 1e-300 ? 0 : 1 / dx;
    const invDy = Math.abs(dy) < 1e-300 ? 0 : 1 / dy;
    const invDz = Math.abs(dz) < 1e-300 ? 0 : 1 / dz;
    const nb = this.nodeBounds, nl = this.nodeLeft, nr = this.nodeRight;
    const ib = this.itemBounds, ord = this.order;
    let sp = 0;
    sp = this.pushStack(sp, 0);
    while (sp > 0) {
      const node = this.stack[--sp];
      if (!rayHitsBox3(nb, node * 6, ox, oy, oz, invDx, invDy, invDz, pad)) continue;
      const left = nl[node];
      if (left < 0) {
        const start = ~left, end = start + nr[node];
        for (let k = start; k < end; k++) {
          const idx = ord[k];
          if (rayHitsBox3(ib, idx * 6, ox, oy, oz, invDx, invDy, invDz, pad)) out.push(idx);
        }
      } else {
        sp = this.pushStack(sp, nr[node]);
        sp = this.pushStack(sp, left);
      }
    }
    return out;
  }

  /** Dual-tree traversal invoking `onPair(indexA, indexB)` for every overlapping pair within `pad`. */
  queryPairs(other: Bvh3, pad: number, onPair: (indexA: number, indexB: number) => void): void {
    // Any unbounded item conservatively pairs with every item in the other tree.
    for (let i = 0; i < this.unbounded.length; i++) {
      const ua = this.unbounded[i];
      for (let j = 0; j < other.count; j++) onPair(ua, j);
    }
    if (other.unbounded.length) {
      for (let j = 0; j < other.unbounded.length; j++) {
        const ub = other.unbounded[j];
        for (let i = 0; i < this.order.length; i++) onPair(this.order[i], ub);
      }
    }
    if (!this.hasRoot || !other.hasRoot) return;
    const nbA = this.nodeBounds, nlA = this.nodeLeft, nrA = this.nodeRight, ibA = this.itemBounds, ordA = this.order;
    const nbB = other.nodeBounds, nlB = other.nodeLeft, nrB = other.nodeRight, ibB = other.itemBounds, ordB = other.order;
    let sp = 0;
    sp = this.pushPair(sp, 0, 0);
    while (sp > 0) {
      sp--;
      const na = this.pairStackA[sp], nb = this.pairStackB[sp];
      const ao = na * 6, bo = nb * 6;
      if (!box3Overlaps(nbA, ao, nbB, bo, pad)) continue;
      const la = nlA[na], lb = nlB[nb];
      if (la < 0 && lb < 0) {
        const sa = ~la, ea = sa + nrA[na];
        const sb = ~lb, eb = sb + nrB[nb];
        for (let i = sa; i < ea; i++) {
          const ia = ordA[i], iao = ia * 6;
          for (let j = sb; j < eb; j++) {
            const ib = ordB[j];
            if (box3Overlaps(ibA, iao, ibB, ib * 6, pad)) onPair(ia, ib);
          }
        }
      } else if (la < 0) {
        sp = this.pushPair(sp, na, nrB[nb]);
        sp = this.pushPair(sp, na, lb);
      } else if (lb < 0) {
        sp = this.pushPair(sp, nrA[na], nb);
        sp = this.pushPair(sp, la, nb);
      } else if (box3HalfPerimeter(nbA, ao) >= box3HalfPerimeter(nbB, bo)) {
        sp = this.pushPair(sp, nrA[na], nb);
        sp = this.pushPair(sp, la, nb);
      } else {
        sp = this.pushPair(sp, na, nrB[nb]);
        sp = this.pushPair(sp, na, lb);
      }
    }
  }
}

function box2NotApart(
  a: Float64Array, ao: number,
  b: Float64Array, bo: number,
  pad: number,
): boolean {
  return !(a[ao + 2] + pad < b[bo] || b[bo + 2] + pad < a[ao]
    || a[ao + 3] + pad < b[bo + 1] || b[bo + 3] + pad < a[ao + 1]);
}

function box2HalfPerimeter(b: Float64Array, o: number): number {
  return (b[o + 2] - b[o]) + (b[o + 3] - b[o + 1]);
}

/** Flat 2D AABB BVH for planar box clustering (`clustersOf`) and polyline self-intersection broad-phase (`checkCuts`). */
export class Bvh2 {
  readonly count: number;
  readonly itemBounds: Float64Array;
  private readonly nodeBounds: Float64Array;
  private readonly nodeLeft: Int32Array;
  private readonly nodeRight: Int32Array;
  private readonly order: Int32Array;
  private readonly unbounded: Int32Array;
  private readonly hasRoot: boolean;
  private stack: Int32Array;
  private pairStackA: Int32Array;
  private pairStackB: Int32Array;

  private constructor(
    count: number,
    itemBounds: Float64Array,
    nodeBounds: Float64Array,
    nodeLeft: Int32Array,
    nodeRight: Int32Array,
    order: Int32Array,
    unbounded: Int32Array,
    hasRoot: boolean,
  ) {
    this.count = count;
    this.itemBounds = itemBounds;
    this.nodeBounds = nodeBounds;
    this.nodeLeft = nodeLeft;
    this.nodeRight = nodeRight;
    this.order = order;
    this.unbounded = unbounded;
    this.hasRoot = hasRoot;
    this.stack = new Int32Array(128);
    this.pairStackA = new Int32Array(128);
    this.pairStackB = new Int32Array(128);
  }

  /** Build a 2D BVH from a flat Float64Array of [minX, minY, maxX, maxY] boxes. */
  static fromBoxes(itemBounds: Float64Array, count: number, leafSize = DEFAULT_LEAF_SIZE): Bvh2 {
    const leaf = Math.max(1, leafSize | 0);
    const boundedList = new Int32Array(count);
    const unboundedTmp: number[] = [];
    let boundedCount = 0;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const x0 = itemBounds[o], y0 = itemBounds[o + 1], x1 = itemBounds[o + 2], y1 = itemBounds[o + 3];
      if (x0 <= x1 && y0 <= y1
        && Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1)) {
        boundedList[boundedCount++] = i;
      } else {
        unboundedTmp.push(i);
      }
    }
    const order = boundedList.subarray(0, boundedCount);
    const unbounded = Int32Array.from(unboundedTmp);
    if (boundedCount === 0) {
      return new Bvh2(count, itemBounds, new Float64Array(0), new Int32Array(0), new Int32Array(0), order, unbounded, false);
    }
    const maxNodes = Math.max(1, 2 * boundedCount);
    const nodeBounds = new Float64Array(maxNodes * 4);
    const nodeLeft = new Int32Array(maxNodes);
    const nodeRight = new Int32Array(maxNodes);
    let nextNode = 0;

    const buildNode = (start: number, end: number, depth: number): number => {
      const node = nextNode++;
      const no = node * 4;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
      for (let k = start; k < end; k++) {
        const io = order[k] * 4;
        const x0 = itemBounds[io], y0 = itemBounds[io + 1], x1 = itemBounds[io + 2], y1 = itemBounds[io + 3];
        if (x0 < minX) minX = x0; if (y0 < minY) minY = y0;
        if (x1 > maxX) maxX = x1; if (y1 > maxY) maxY = y1;
        const cx = 0.5 * (x0 + x1), cy = 0.5 * (y0 + y1);
        if (cx < cMinX) cMinX = cx; if (cy < cMinY) cMinY = cy;
        if (cx > cMaxX) cMaxX = cx; if (cy > cMaxY) cMaxY = cy;
      }
      nodeBounds[no] = minX; nodeBounds[no + 1] = minY; nodeBounds[no + 2] = maxX; nodeBounds[no + 3] = maxY;

      const span = end - start;
      if (span <= leaf) {
        nodeLeft[node] = ~start;
        nodeRight[node] = span;
        return node;
      }

      let mid: number;
      if (depth >= MAX_CENTROID_SPLIT_DEPTH) {
        mid = (start + end) >> 1;
      } else {
        const axis = (cMaxX - cMinX) >= (cMaxY - cMinY) ? 0 : 1;
        const split = axis === 0 ? 0.5 * (cMinX + cMaxX) : 0.5 * (cMinY + cMaxY);
        let lo = start, hi = end - 1;
        while (lo <= hi) {
          const io = order[lo] * 4 + axis;
          if (0.5 * (itemBounds[io] + itemBounds[io + 2]) < split) {
            lo++;
          } else {
            const tmp = order[lo];
            order[lo] = order[hi];
            order[hi] = tmp;
            hi--;
          }
        }
        mid = lo === start || lo === end ? (start + end) >> 1 : lo;
      }

      const left = buildNode(start, mid, depth + 1);
      const right = buildNode(mid, end, depth + 1);
      nodeLeft[node] = left;
      nodeRight[node] = right;
      return node;
    };

    buildNode(0, boundedCount, 0);
    return new Bvh2(
      count,
      itemBounds,
      nodeBounds.subarray(0, nextNode * 4),
      nodeLeft.subarray(0, nextNode),
      nodeRight.subarray(0, nextNode),
      order,
      unbounded,
      true,
    );
  }

  /** Build a 2D BVH from `[minX, minY, maxX, maxY]` tuples. */
  static fromTuples(boxes: readonly (readonly number[])[], leafSize = DEFAULT_LEAF_SIZE): Bvh2 {
    const n = boxes.length;
    const flat = new Float64Array(n * 4);
    for (let i = 0; i < n; i++) {
      const b = boxes[i], o = i * 4;
      flat[o] = b[0]; flat[o + 1] = b[1]; flat[o + 2] = b[2]; flat[o + 3] = b[3];
    }
    return Bvh2.fromBoxes(flat, n, leafSize);
  }

  private pushStack(sp: number, value: number): number {
    if (sp >= this.stack.length) {
      const grown = new Int32Array(this.stack.length * 2);
      grown.set(this.stack);
      this.stack = grown;
    }
    this.stack[sp] = value;
    return sp + 1;
  }

  private pushPair(sp: number, a: number, b: number): number {
    if (sp >= this.pairStackA.length) {
      const nextLen = this.pairStackA.length * 2;
      const grownA = new Int32Array(nextLen);
      const grownB = new Int32Array(nextLen);
      grownA.set(this.pairStackA);
      grownB.set(this.pairStackB);
      this.pairStackA = grownA;
      this.pairStackB = grownB;
    }
    this.pairStackA[sp] = a;
    this.pairStackB[sp] = b;
    return sp + 1;
  }

  /** Invoke `onPair(i, j)` (with `i < j`) once for every overlapping unordered pair within `pad`. */
  querySelfPairs(pad: number, onPair: (i: number, j: number) => void): void {
    const ib = this.itemBounds;
    // Unbounded (e.g. NaN) boxes are checked directly with non-disjointness (NaN axes do not separate).
    for (let u = 0; u < this.unbounded.length; u++) {
      const a = this.unbounded[u], ao = a * 4;
      for (let v = u + 1; v < this.unbounded.length; v++) {
        const b = this.unbounded[v];
        if (box2NotApart(ib, ao, ib, b * 4, pad)) onPair(a < b ? a : b, a < b ? b : a);
      }
      for (let k = 0; k < this.order.length; k++) {
        const b = this.order[k];
        if (box2NotApart(ib, ao, ib, b * 4, pad)) onPair(a < b ? a : b, a < b ? b : a);
      }
    }
    if (!this.hasRoot) return;
    const nb = this.nodeBounds, nl = this.nodeLeft, nr = this.nodeRight, ord = this.order;
    let ssp = 0, psp = 0;
    ssp = this.pushStack(ssp, 0);
    while (ssp > 0) {
      const node = this.stack[--ssp];
      const left = nl[node];
      if (left < 0) {
        const start = ~left, end = start + nr[node];
        for (let p = start; p < end; p++) {
          const ia = ord[p], iao = ia * 4;
          for (let q = p + 1; q < end; q++) {
            const ibIdx = ord[q];
            if (box2NotApart(ib, iao, ib, ibIdx * 4, pad)) {
              onPair(ia < ibIdx ? ia : ibIdx, ia < ibIdx ? ibIdx : ia);
            }
          }
        }
      } else {
        const right = nr[node];
        ssp = this.pushStack(ssp, right);
        ssp = this.pushStack(ssp, left);
        psp = this.pushPair(psp, left, right);
      }
    }
    while (psp > 0) {
      psp--;
      const na = this.pairStackA[psp], nbNode = this.pairStackB[psp];
      const ao = na * 4, bo = nbNode * 4;
      if (!box2NotApart(nb, ao, nb, bo, pad)) continue;
      const la = nl[na], lb = nl[nbNode];
      if (la < 0 && lb < 0) {
        const sa = ~la, ea = sa + nr[na];
        const sb = ~lb, eb = sb + nr[nbNode];
        for (let p = sa; p < ea; p++) {
          const ia = ord[p], iao = ia * 4;
          for (let q = sb; q < eb; q++) {
            const ibIdx = ord[q];
            if (box2NotApart(ib, iao, ib, ibIdx * 4, pad)) {
              onPair(ia < ibIdx ? ia : ibIdx, ia < ibIdx ? ibIdx : ia);
            }
          }
        }
      } else if (la < 0) {
        psp = this.pushPair(psp, na, nr[nbNode]);
        psp = this.pushPair(psp, na, lb);
      } else if (lb < 0) {
        psp = this.pushPair(psp, nr[na], nbNode);
        psp = this.pushPair(psp, la, nbNode);
      } else if (box2HalfPerimeter(nb, ao) >= box2HalfPerimeter(nb, bo)) {
        psp = this.pushPair(psp, nr[na], nbNode);
        psp = this.pushPair(psp, la, nbNode);
      } else {
        psp = this.pushPair(psp, na, nr[nbNode]);
        psp = this.pushPair(psp, na, lb);
      }
    }
  }
}

/** Integer cell hash for 3D spatial grids (zero string allocation; callers verify distance). */
export function hashCell3(gx: number, gy: number, gz: number): number {
  return (Math.imul(gx, 73856093) ^ Math.imul(gy, 19349663) ^ Math.imul(gz, 83492791)) >>> 0;
}

/** Lightweight incremental 3D spatial hash for point-proximity queries (radius ≤ cell). */
export class SpatialHash3 {
  private readonly buckets = new Map<number, number[]>();
  readonly invCell: number;

  constructor(readonly cell: number) {
    this.invCell = cell > 0 ? 1 / cell : 1;
  }

  insert(x: number, y: number, z: number, index: number): void {
    const k = hashCell3(Math.floor(x * this.invCell), Math.floor(y * this.invCell), Math.floor(z * this.invCell));
    const list = this.buckets.get(k);
    if (list) list.push(index);
    else this.buckets.set(k, [index]);
  }

  /** Return true if any stored index in cells overlapping [x-r, x+r]³ satisfies `predicate`. */
  queryRadiusAny(x: number, y: number, z: number, r: number, predicate: (index: number) => boolean): boolean {
    const ic = this.invCell;
    const x0 = Math.floor((x - r) * ic), x1 = Math.floor((x + r) * ic);
    const y0 = Math.floor((y - r) * ic), y1 = Math.floor((y + r) * ic);
    const z0 = Math.floor((z - r) * ic), z1 = Math.floor((z + r) * ic);
    for (let gz = z0; gz <= z1; gz++) {
      for (let gy = y0; gy <= y1; gy++) {
        for (let gx = x0; gx <= x1; gx++) {
          const list = this.buckets.get(hashCell3(gx, gy, gz));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            if (predicate(list[i])) return true;
          }
        }
      }
    }
    return false;
  }

  /** Return the lowest-indexed stored item matching `predicate` within radius `r`, or -1. */
  findFirstInRadius(x: number, y: number, z: number, r: number, predicate: (index: number) => boolean): number {
    const ic = this.invCell;
    const x0 = Math.floor((x - r) * ic), x1 = Math.floor((x + r) * ic);
    const y0 = Math.floor((y - r) * ic), y1 = Math.floor((y + r) * ic);
    const z0 = Math.floor((z - r) * ic), z1 = Math.floor((z + r) * ic);
    let best = -1;
    for (let gz = z0; gz <= z1; gz++) {
      for (let gy = y0; gy <= y1; gy++) {
        for (let gx = x0; gx <= x1; gx++) {
          const list = this.buckets.get(hashCell3(gx, gy, gz));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const idx = list[i];
            if ((best < 0 || idx < best) && predicate(idx)) best = idx;
          }
        }
      }
    }
    return best;
  }
}
