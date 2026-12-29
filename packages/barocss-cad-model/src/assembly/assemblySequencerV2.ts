/**
 * Structural Assembly Sequencer v2 helpers:
 * - 3D contact/proximity & explicit-mate adjacency graph + grounded-base BFS wave sort
 * - Fastener-to-highest-depth-parent attachment
 * - Swept-AABB collision-free insertion axis selection
 * - Axis-angle to extrinsic Euler XYZ conversion for helical fastener seating
 */
import type { Vec3 } from '../doc/refTypes';

export type Vec3Tuple = readonly [number, number, number];

export interface AssemblyMateHint {
  readonly bodyA: string;
  readonly bodyB: string;
  readonly kind?: string;
  readonly axis?: Vec3Tuple;
}

export interface SequencerBodyNode {
  readonly key: string;
  readonly name: string;
  readonly group: string;
  readonly subassemblyId: string;
  readonly boundsMin: Vec3Tuple;
  readonly boundsMax: Vec3Tuple;
  readonly center: Vec3Tuple;
  readonly size: Vec3Tuple;
  readonly volume: number;
  readonly isFastener: boolean;
  readonly isThreadedFastener: boolean;
  readonly explicitMateAxis?: Vec3Tuple;
  readonly stageIndex: number;
}

export interface SequencerPlanItem {
  readonly index: number;
  readonly waveDepth: number;
  readonly parentIndices: readonly number[];
  readonly insertionAxis: Vec3Tuple;
  readonly standoffDistance: number;
  readonly screwTurns: number;
}

const CANONICAL_AXES: readonly Vec3Tuple[] = [
  [0, 0, 1],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, -1],
];

const THREADED_RE = /(?:^|[\s._/-])(bolt|bolts|screw|screws|setscrew|nut|nuts|stud|studs|eye_bolt|eyebolt|fastener|fasteners)(?:$|[\s._/-]|\d)/i;
const FASTENER_V2_RE = /(?:^|[\s._/-])(bolt|bolts|screw|screws|setscrew|nut|nuts|washer|washers|rivet|rivets|pin|pins|dowel|stud|studs|fastener|fasteners|circlip|clip|snapring|plug|retaining_ring)(?:$|[\s._/-]|\d)/i;
const SIZE_GATED_FASTENER_RE = /(?:^|[\s._/-])(ring|rings|collar|collars)(?:$|[\s._/-]|\d)/i;
const CORE_PRIORITY_RE = /(?:^|[\s._/-])(chassis|frame|base|rail|stand|bed|crankcase|subframe|foundation|spine|core|skeleton|block)(?:$|[\s._/-]|\d)/i;

function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function isFastenerLabel(label: string, maxDim?: number, globalMaxDim?: number): boolean {
  if (FASTENER_V2_RE.test(label)) return true;
  if (SIZE_GATED_FASTENER_RE.test(label)) {
    return maxDim !== undefined && globalMaxDim !== undefined && globalMaxDim > 0 && maxDim <= 0.14 * globalMaxDim;
  }
  return false;
}

export function isThreadedFastenerLabel(label: string): boolean {
  return THREADED_RE.test(label);
}

export function inferSubassemblyId(key: string, name: string, group: string, explicit?: string): string {
  if (explicit && explicit.length > 0) return explicit;
  for (const s of [name, key]) {
    const dot = s.indexOf('.');
    if (dot > 0) return s.slice(0, dot);
  }
  return group || 'root';
}

export function normalizeAxisOption(axis: Vec3Tuple | undefined, label: string): Vec3Tuple | undefined {
  if (axis === undefined) return undefined;
  if (!Array.isArray(axis) || axis.length !== 3) {
    throw new RangeError(`Assembly ${label} must be a 3-element tuple.`);
  }
  for (let i = 0; i < 3; i++) {
    if (typeof axis[i] !== 'number' || !Number.isFinite(axis[i])) {
      throw new RangeError(`Assembly ${label}[${i}] must be a finite number, got ${String(axis[i])}.`);
    }
  }
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(len > 1e-9)) {
    throw new RangeError(`Assembly ${label} must be a non-zero vector.`);
  }
  return [axis[0] / len || 0, axis[1] / len || 0, axis[2] / len || 0];
}

/** Converts an axis-angle rotation (degrees) into extrinsic Euler XYZ (`Rz * Ry * Rx`) degrees. */
export function axisAngleToEulerXYZDeg(axis: Vec3Tuple, angleDeg: number): Vec3 {
  if (Math.abs(angleDeg) <= 1e-12) return [0, 0, 0];
  // Fast exact path for cardinal axes avoids wrapping 540° -> 180° for smooth helical spin.
  if (Math.abs(axis[0]) > 1 - 1e-9) return [Math.sign(axis[0]) * angleDeg, 0, 0];
  if (Math.abs(axis[1]) > 1 - 1e-9) return [0, Math.sign(axis[1]) * angleDeg, 0];
  if (Math.abs(axis[2]) > 1 - 1e-9) return [0, 0, Math.sign(axis[2]) * angleDeg];
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t = 1 - c;
  const [x, y, z] = axis;
  const r00 = t * x * x + c;
  const r01 = t * x * y - s * z;
  const r10 = t * x * y + s * z;
  const r11 = t * y * y + c;
  const r20 = t * x * z - s * y;
  const r21 = t * y * z + s * x;
  const r22 = t * z * z + c;
  const toDeg = 180 / Math.PI;
  const sy = clamp(-r20, -1, 1);
  const ry = Math.asin(sy);
  let rx = 0;
  let rz = 0;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(r21, r22);
    rz = Math.atan2(r10, r00);
  } else {
    rx = sy > 0 ? Math.atan2(r01, r11) : Math.atan2(-r01, r11);
  }
  return [rx * toDeg, ry * toDeg, rz * toDeg];
}

function aabbGap(
  aMin: Vec3Tuple, aMax: Vec3Tuple,
  bMin: Vec3Tuple, bMax: Vec3Tuple,
): number {
  const gx = Math.max(0, aMin[0] - bMax[0], bMin[0] - aMax[0]);
  const gy = Math.max(0, aMin[1] - bMax[1], bMin[1] - aMax[1]);
  const gz = Math.max(0, aMin[2] - bMax[2], bMin[2] - aMax[2]);
  return Math.max(gx, gy, gz);
}

function aabbOverlapVol(
  ax0: number, ay0: number, az0: number,
  ax1: number, ay1: number, az1: number,
  bMin: Vec3Tuple, bMax: Vec3Tuple,
): number {
  const ox = Math.min(ax1, bMax[0]) - Math.max(ax0, bMin[0]);
  if (ox <= 1e-6) return 0;
  const oy = Math.min(ay1, bMax[1]) - Math.max(ay0, bMin[1]);
  if (oy <= 1e-6) return 0;
  const oz = Math.min(az1, bMax[2]) - Math.max(az0, bMin[2]);
  if (oz <= 1e-6) return 0;
  return ox * oy * oz;
}

function resolveMateTargetIndices(ref: string, nodes: readonly SequencerBodyNode[], byKey: ReadonlyMap<string, number>, byName: ReadonlyMap<string, number[]>): number[] {
  const exactKey = byKey.get(ref);
  if (exactKey !== undefined) return [exactKey];
  const exactName = byName.get(ref);
  if (exactName && exactName.length > 0) return exactName;
  const out: number[] = [];
  const prefix = `${ref}.`;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].subassemblyId === ref || nodes[i].name.startsWith(prefix) || nodes[i].key.startsWith(prefix)) {
      out.push(i);
    }
  }
  return out;
}

function pushUniqueAxis(out: { dir: Vec3Tuple; pref: number }[], dir: Vec3Tuple, pref: number): void {
  for (const existing of out) {
    if (dot3(existing.dir, dir) > 0.999) {
      if (pref > existing.pref) existing.pref = pref;
      return;
    }
  }
  out.push({ dir, pref });
}

function selectInsertionAxis(
  node: SequencerBodyNode,
  installedIndices: readonly number[],
  nodes: readonly SequencerBodyNode[],
  standoff: number,
  parentIndices: readonly number[] = [],
  contactTol = 2.0,
): Vec3Tuple {
  const candidates: { dir: Vec3Tuple; pref: number }[] = [];
  if (node.explicitMateAxis) {
    const a = node.explicitMateAxis;
    pushUniqueAxis(candidates, a, 0.55);
    pushUniqueAxis(candidates, [-a[0] || 0, -a[1] || 0, -a[2] || 0], 0.50);
  }
  // Parent contact-normal priority: side-mounted/coaxial children approach outward along their mounting face normal (e.g. ±X / ±Y).
  for (const pIdx of parentIndices) {
    const parent = nodes[pIdx];
    if (!parent) continue;
    const axisSpecs: readonly { k: 0 | 1 | 2; pos: Vec3Tuple; neg: Vec3Tuple }[] = [
      { k: 0, pos: [1, 0, 0], neg: [-1, 0, 0] },
      { k: 1, pos: [0, 1, 0], neg: [0, -1, 0] },
      { k: 2, pos: [0, 0, 1], neg: [0, 0, -1] },
    ];
    for (const sp of axisSpecs) {
      const k = sp.k;
      const o1 = (k + 1) % 3;
      const o2 = (k + 2) % 3;
      const ov1 = Math.min(node.boundsMax[o1], parent.boundsMax[o1]) - Math.max(node.boundsMin[o1], parent.boundsMin[o1]);
      const ov2 = Math.min(node.boundsMax[o2], parent.boundsMax[o2]) - Math.max(node.boundsMin[o2], parent.boundsMin[o2]);
      if (ov1 <= -contactTol || ov2 <= -contactTol) continue;
      const posGap = node.boundsMin[k] - parent.boundsMax[k];
      const negGap = parent.boundsMin[k] - node.boundsMax[k];
      const sidePref = k === 2 ? 0.36 : 0.44;
      if (posGap >= -contactTol && posGap <= contactTol * 2.5 && node.center[k] > parent.center[k]) {
        pushUniqueAxis(candidates, sp.pos, sidePref);
      } else if (negGap >= -contactTol && negGap <= contactTol * 2.5 && node.center[k] < parent.center[k]) {
        pushUniqueAxis(candidates, sp.neg, k === 2 ? 0.14 : sidePref);
      }
    }
  }
  // Principal geometric axis: longest axis for elongated parts, shortest normal for flat discs/cylindrical knobs.
  const [sx, sy, sz] = node.size;
  const dims = [
    { ext: sx, axis: [1, 0, 0] as Vec3Tuple, neg: [-1, 0, 0] as Vec3Tuple },
    { ext: sy, axis: [0, 1, 0] as Vec3Tuple, neg: [0, -1, 0] as Vec3Tuple },
    { ext: sz, axis: [0, 0, 1] as Vec3Tuple, neg: [0, 0, -1] as Vec3Tuple },
  ].sort((a, b) => a.ext - b.ext);
  const minD = dims[0];
  const midD = dims[1];
  const maxD = dims[2];
  const isCircularCrossSection = maxD.ext > 1e-6 && Math.abs(maxD.ext - midD.ext) <= 0.08 * maxD.ext;
  if (maxD.ext >= 1.5 * Math.max(1e-6, midD.ext)) {
    const posPref = maxD.axis[2] === 1 ? 0.32 : 0.26;
    const negPref = maxD.neg[2] === -1 ? 0.08 : 0.24;
    pushUniqueAxis(candidates, maxD.axis, posPref);
    pushUniqueAxis(candidates, maxD.neg, negPref);
  } else if (minD.ext <= (isCircularCrossSection ? 0.85 : 0.55) * Math.max(1e-6, midD.ext)) {
    const posPref = minD.axis[2] === 1 ? 0.32 : 0.25;
    const negPref = minD.neg[2] === -1 ? 0.06 : 0.22;
    pushUniqueAxis(candidates, minD.axis, posPref);
    pushUniqueAxis(candidates, minD.neg, negPref);
  }
  for (const ax of CANONICAL_AXES) {
    const pref = ax[2] === 1 ? 0.16 : ax[2] === -1 ? -0.2 : 0.06;
    pushUniqueAxis(candidates, ax, pref);
  }

  let bestDir: Vec3Tuple = candidates[0].dir;
  let bestScore = Infinity;
  let bestPref = -Infinity;
  let bestMateDir: Vec3Tuple | undefined;
  let bestMateScore = Infinity;
  let bestMatePref = -Infinity;
  const eps = Math.min(0.05, standoff * 0.01);
  const obliqueSamples = 16;

  for (const cand of candidates) {
    const [dx, dy, dz] = cand.dir;
    let overlapVol = 0;
    let hitCount = 0;
    const isCardinal =
      (Math.abs(dx) > 1 - 1e-9 ? 1 : 0)
      + (Math.abs(dy) > 1 - 1e-9 ? 1 : 0)
      + (Math.abs(dz) > 1 - 1e-9 ? 1 : 0) === 1;

    if (isCardinal) {
      // Exact continuous swept AABB along the cardinal pull-out direction (zero thin-wall tunneling).
      const ax0 = dx > 0.5 ? node.boundsMin[0] + eps : dx < -0.5 ? node.boundsMin[0] - standoff : node.boundsMin[0];
      const ax1 = dx > 0.5 ? node.boundsMax[0] + standoff : dx < -0.5 ? node.boundsMax[0] - eps : node.boundsMax[0];
      const ay0 = dy > 0.5 ? node.boundsMin[1] + eps : dy < -0.5 ? node.boundsMin[1] - standoff : node.boundsMin[1];
      const ay1 = dy > 0.5 ? node.boundsMax[1] + standoff : dy < -0.5 ? node.boundsMax[1] - eps : node.boundsMax[1];
      const az0 = dz > 0.5 ? node.boundsMin[2] + eps : dz < -0.5 ? node.boundsMin[2] - standoff : node.boundsMin[2];
      const az1 = dz > 0.5 ? node.boundsMax[2] + standoff : dz < -0.5 ? node.boundsMax[2] - eps : node.boundsMax[2];
      for (let k = 0; k < installedIndices.length; k++) {
        const obs = nodes[installedIndices[k]];
        const ov = aabbOverlapVol(ax0, ay0, az0, ax1, ay1, az1, obs.boundsMin, obs.boundsMax);
        if (ov > 0) {
          overlapVol += ov;
          hitCount++;
        }
      }
    } else {
      for (let sIdx = 1; sIdx <= obliqueSamples; sIdx++) {
        const dist = (sIdx / obliqueSamples) * standoff;
        const ax0 = node.boundsMin[0] + dx * dist;
        const ay0 = node.boundsMin[1] + dy * dist;
        const az0 = node.boundsMin[2] + dz * dist;
        const ax1 = node.boundsMax[0] + dx * dist;
        const ay1 = node.boundsMax[1] + dy * dist;
        const az1 = node.boundsMax[2] + dz * dist;
        for (let k = 0; k < installedIndices.length; k++) {
          const obs = nodes[installedIndices[k]];
          const ov = aabbOverlapVol(ax0, ay0, az0, ax1, ay1, az1, obs.boundsMin, obs.boundsMax);
          if (ov > 0) {
            overlapVol += ov;
            hitCount++;
          }
        }
      }
    }
    const penalty = overlapVol > 1e-6 ? overlapVol * 1000 + hitCount : 0;
    const isMateAxis = Boolean(node.explicitMateAxis && Math.abs(dot3(cand.dir, node.explicitMateAxis)) > 0.999);
    if (
      isMateAxis && (
        penalty < bestMateScore - 1e-9
        || (Math.abs(penalty - bestMateScore) <= 1e-9 && cand.pref > bestMatePref)
      )
    ) {
      bestMateScore = penalty;
      bestMatePref = cand.pref;
      bestMateDir = cand.dir;
    }
    if (
      penalty < bestScore - 1e-9
      || (Math.abs(penalty - bestScore) <= 1e-9 && cand.pref > bestPref)
    ) {
      bestScore = penalty;
      bestPref = cand.pref;
      bestDir = cand.dir;
    }
  }
  if (bestMateDir && Number.isFinite(bestMateScore)) {
    return bestMateDir;
  }
  return bestDir;
}

/**
 * Builds the deterministic Structural Assembly Sequencer v2 plan:
 * grounded base seeds -> contact/mate BFS structural waves -> fasteners attached to their
 * highest-depth non-fastener parent -> swept-AABB collision-free insertion axes.
 */
export function buildStructuralAssemblyPlan(
  rawNodes: readonly SequencerBodyNode[],
  asmDiag: number,
  globalMinZ: number,
  mates: readonly AssemblyMateHint[] = [],
): SequencerPlanItem[] {
  const n = rawNodes.length;
  if (n === 0) return [];

  const contactTol = Math.max(1.5, 0.015 * asmDiag);
  const baseTol = Math.max(2.0, 0.02 * asmDiag);
  const adj: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const mateAdj: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const mateAxisByNode: (Vec3Tuple | undefined)[] = rawNodes.map((nd) => nd.explicitMateAxis);

  // Contact/proximity adjacency graph (O(n^2) AABB gap check — < 2ms for 120 bodies).
  for (let i = 0; i < n; i++) {
    const a = rawNodes[i];
    for (let j = i + 1; j < n; j++) {
      const b = rawNodes[j];
      if (aabbGap(a.boundsMin, a.boundsMax, b.boundsMin, b.boundsMax) <= contactTol) {
        adj[i].add(j);
        adj[j].add(i);
      }
    }
  }

  // Explicit mate edges (optional).
  const byKey = new Map<string, number>();
  const byName = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    byKey.set(rawNodes[i].key, i);
    const arr = byName.get(rawNodes[i].name);
    if (arr) arr.push(i);
    else byName.set(rawNodes[i].name, [i]);
  }
  for (let m = 0; m < mates.length; m++) {
    const mt = mates[m];
    if (!mt) continue;
    const normAxis = mt.axis ? normalizeAxisOption(mt.axis, `mates[${m}].axis`) : undefined;
    const as = resolveMateTargetIndices(mt.bodyA, rawNodes, byKey, byName);
    const bs = resolveMateTargetIndices(mt.bodyB, rawNodes, byKey, byName);
    for (const ia of as) {
      for (const ib of bs) {
        if (ia === ib) continue;
        adj[ia].add(ib);
        adj[ib].add(ia);
        mateAdj[ia].add(ib);
        mateAdj[ib].add(ia);
        if (normAxis && !mateAxisByNode[ib]) mateAxisByNode[ib] = normAxis;
      }
    }
  }

  const nodes: SequencerBodyNode[] = rawNodes.map((nd, i) => ({
    ...nd,
    explicitMateAxis: mateAxisByNode[i],
  }));

  const structuralIndices: number[] = [];
  const fastenerIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (nodes[i].isFastener) fastenerIndices.push(i);
    else structuralIndices.push(i);
  }
  // Edge case: assembly composed exclusively of fasteners.
  const bfsPool = structuralIndices.length > 0 ? structuralIndices : fastenerIndices;
  const bfsPoolSet = new Set(bfsPool);

  // Pick grounded base seeds touching globalMinZ (favoring core/frame/base footprint).
  const grounded = bfsPool.filter((i) => nodes[i].boundsMin[2] <= globalMinZ + baseTol);
  const seedCandidates = grounded.length > 0 ? grounded : bfsPool;
  let maxFootprint = 0;
  for (const i of seedCandidates) {
    maxFootprint = Math.max(maxFootprint, nodes[i].size[0] * nodes[i].size[1]);
  }
  const hasCoreSeed = seedCandidates.some((i) =>
    CORE_PRIORITY_RE.test(`${nodes[i].group} ${nodes[i].name} ${nodes[i].key}`),
  );
  const seeds = seedCandidates.filter((i) => {
    const nd = nodes[i];
    const isCore = CORE_PRIORITY_RE.test(`${nd.group} ${nd.name} ${nd.key}`);
    const fp = nd.size[0] * nd.size[1];
    if (grounded.length > 0 && hasCoreSeed) {
      return isCore || fp >= maxFootprint * 0.45;
    }
    return grounded.length > 0 ? fp >= maxFootprint * 0.25 : false;
  });
  if (seeds.length === 0) {
    const sortedSeed = [...seedCandidates].sort((a, b) =>
      (nodes[a].boundsMin[2] - nodes[b].boundsMin[2])
      || (nodes[b].size[0] * nodes[b].size[1] - nodes[a].size[0] * nodes[a].size[1])
      || (nodes[a].key < nodes[b].key ? -1 : 1));
    seeds.push(sortedSeed[0]);
  }

  // BFS outward from grounded base seeds across non-fastener contact/mate neighbors.
  const waveDepth = new Array<number>(n).fill(-1);
  const parentIndices: number[][] = Array.from({ length: n }, () => []);
  const queue: number[] = [];
  for (const s of seeds) {
    waveDepth[s] = 0;
    queue.push(s);
  }
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const nextDepth = waveDepth[u] + 1;
    const sortedNbrs = [...adj[u]].sort((a, b) =>
      (nodes[a].stageIndex - nodes[b].stageIndex)
      || (nodes[b].volume - nodes[a].volume)
      || (nodes[a].key < nodes[b].key ? -1 : 1));
    for (const v of sortedNbrs) {
      if (!bfsPoolSet.has(v)) continue;
      if (waveDepth[v] === -1) {
        waveDepth[v] = nextDepth;
        parentIndices[v].push(u);
        queue.push(v);
      } else if (waveDepth[v] === nextDepth && !parentIndices[v].includes(u)) {
        parentIndices[v].push(u);
      }
    }
  }

  let maxWave = 0;
  for (const i of bfsPool) if (waveDepth[i] > maxWave) maxWave = waveDepth[i];
  for (const i of bfsPool) {
    if (waveDepth[i] === -1) waveDepth[i] = maxWave + 1;
  }

  // Sort structural bodies: waveDepth -> (for grounded seeds: lowest minZ, largest ground footprint/volume first!)
  // -> stageIndex -> subassembly -> minZ -> descending volume -> key.
  const orderedStructural = [...bfsPool].sort((a, b) => {
    if (waveDepth[a] !== waveDepth[b]) return waveDepth[a] - waveDepth[b];
    if (waveDepth[a] === 0) {
      const zDiff = nodes[a].boundsMin[2] - nodes[b].boundsMin[2];
      if (Math.abs(zDiff) > baseTol) return zDiff;
      const fpDiff = (nodes[b].size[0] * nodes[b].size[1]) - (nodes[a].size[0] * nodes[a].size[1]);
      if (Math.abs(fpDiff) > 1e-6) return fpDiff;
      const volDiff = nodes[b].volume - nodes[a].volume;
      if (Math.abs(volDiff) > 1e-6) return volDiff;
    } else if (waveDepth[a] > maxWave) {
      const zDiff = nodes[a].boundsMin[2] - nodes[b].boundsMin[2];
      if (Math.abs(zDiff) > 1e-6) return zDiff;
      const volDiff = nodes[b].volume - nodes[a].volume;
      if (Math.abs(volDiff) > 1e-6) return volDiff;
    }
    return (nodes[a].stageIndex - nodes[b].stageIndex)
      || (nodes[a].subassemblyId < nodes[b].subassemblyId ? -1 : nodes[a].subassemblyId > nodes[b].subassemblyId ? 1 : 0)
      || (nodes[a].boundsMin[2] - nodes[b].boundsMin[2])
      || (nodes[b].volume - nodes[a].volume)
      || (nodes[a].key < nodes[b].key ? -1 : nodes[a].key > nodes[b].key ? 1 : 0);
  });

  const structuralRank = new Map<number, number>();
  for (let r = 0; r < orderedStructural.length; r++) structuralRank.set(orderedStructural[r], r);

  // Attach each fastener to its highest-depth (latest-installed) touching non-fastener parent.
  const fastenersByParent = new Map<number, number[]>();
  const orphanFasteners: number[] = [];
  if (structuralIndices.length > 0) {
    for (const f of fastenerIndices) {
      const candParents = [...adj[f]].filter((u) => bfsPoolSet.has(u));
      const mateParents = [...mateAdj[f]].filter((u) => bfsPoolSet.has(u));
      const pickPool = mateParents.length > 0 ? mateParents : candParents;
      if (pickPool.length > 0) {
        pickPool.sort((a, b) =>
          (waveDepth[b] - waveDepth[a])
          || ((structuralRank.get(b) ?? 0) - (structuralRank.get(a) ?? 0))
          || (nodes[a].key < nodes[b].key ? -1 : 1));
        const bestParent = pickPool[0];
        parentIndices[f] = [bestParent];
        waveDepth[f] = waveDepth[bestParent] + 1;
        const list = fastenersByParent.get(bestParent);
        if (list) list.push(f);
        else fastenersByParent.set(bestParent, [f]);
      } else {
        // Fallback: attach to nearest structural body so fastener still arrives after its local zone.
        let bestIdx = -1;
        let bestDist = Infinity;
        for (const u of orderedStructural) {
          const d = aabbGap(nodes[f].boundsMin, nodes[f].boundsMax, nodes[u].boundsMin, nodes[u].boundsMax);
          if (d < bestDist - 1e-6 || (Math.abs(d - bestDist) <= 1e-6 && (structuralRank.get(u) ?? 0) > (structuralRank.get(bestIdx) ?? -1))) {
            bestDist = d;
            bestIdx = u;
          }
        }
        if (bestIdx >= 0) {
          parentIndices[f] = [bestIdx];
          waveDepth[f] = waveDepth[bestIdx] + 1;
          const list = fastenersByParent.get(bestIdx);
          if (list) list.push(f);
          else fastenersByParent.set(bestIdx, [f]);
        } else {
          waveDepth[f] = maxWave + 2;
          orphanFasteners.push(f);
        }
      }
    }
  }

  // Final deterministic sequence: each structural body followed immediately by its attached fasteners.
  const finalOrder: number[] = [];
  for (const sIdx of orderedStructural) {
    finalOrder.push(sIdx);
    const attached = fastenersByParent.get(sIdx);
    if (attached) {
      attached.sort((a, b) =>
        (nodes[a].boundsMin[2] - nodes[b].boundsMin[2])
        || (nodes[a].center[0] - nodes[b].center[0])
        || (nodes[a].center[1] - nodes[b].center[1])
        || (nodes[a].key < nodes[b].key ? -1 : nodes[a].key > nodes[b].key ? 1 : 0));
      for (const fIdx of attached) finalOrder.push(fIdx);
    }
  }
  orphanFasteners.sort((a, b) =>
    (nodes[a].boundsMin[2] - nodes[b].boundsMin[2])
    || (nodes[a].key < nodes[b].key ? -1 : nodes[a].key > nodes[b].key ? 1 : 0));
  for (const fIdx of orphanFasteners) finalOrder.push(fIdx);

  // Pick collision-free swept-AABB insertion axis sequentially against already-installed bodies.
  const installed: number[] = [];
  const plan: SequencerPlanItem[] = [];
  for (const idx of finalOrder) {
    const nd = nodes[idx];
    const maxDim = Math.max(nd.size[0], nd.size[1], nd.size[2]);
    const standoffDistance = nd.isFastener
      ? clamp(Math.max(maxDim * 2.2, 22), 18, Math.max(18, asmDiag * 0.28))
      : clamp(Math.max(maxDim * 1.15, asmDiag * 0.14), 16, Math.max(16, asmDiag * 0.34));
    const insertionAxis = selectInsertionAxis(nd, installed, nodes, standoffDistance, parentIndices[idx], contactTol);
    const screwTurns = nd.isThreadedFastener ? 1.5 : 0;
    plan.push({
      index: idx,
      waveDepth: waveDepth[idx],
      parentIndices: parentIndices[idx],
      insertionAxis,
      standoffDistance,
      screwTurns,
    });
    installed.push(idx);
  }
  return plan;
}
