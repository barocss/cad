/**
 * Pure, zero-side-effect Knolling Flat-Lay Layout and Inside-Out Assembly Sequence engine.
 *
 * - `computeKnollingLayout`: rotates parts flattest (optional exact 90°-snap Euler XYZ),
 *   tiers them into large / medium / fastener bands, and packs them deterministically on
 *   `z = floorZ` with guaranteed zero pairwise AABB overlap.
 * - `computeAssemblySequence`: computes inside-out assembly order (core → internal →
 *   structure → shell → fastener) with staggered `[tStart, tEnd]` windows and smooth lift arcs.
 * - `evaluateAssemblyPoseAt`: evaluates exact per-body pose at any `t ∈ [0, 1]` via quintic
 *   smootherstep and C1 parabolic lift (`t = 0` exact knoll pose, `t = 1` exact assembled pose).
 * - `evaluateAssemblyCameraAt`: transitions smoothly from overhead knolling view (`t = 0`)
 *   through hero tracking (`0..assembleEndT`) to a seamless 360° hero orbit (`assembleEndT..1`).
 */
import type { Vec3 } from '../doc/refTypes';
import {
  axisAngleToEulerXYZDeg,
  buildStructuralAssemblyPlan,
  inferSubassemblyId,
  isFastenerLabel,
  isThreadedFastenerLabel,
  normalizeAxisOption,
  type AssemblyMateHint,
  type SequencerBodyNode,
  type Vec3Tuple,
} from './assemblySequencerV2';

export type { AssemblyMateHint, Vec3Tuple } from './assemblySequencerV2';

export interface KnollingBounds {
  readonly min: Vec3Tuple;
  readonly max: Vec3Tuple;
}

export interface KnollingBodyInput {
  readonly key: string;
  readonly name?: string;
  readonly bounds: KnollingBounds;
  readonly materialKey?: string;
  readonly group?: string;
  readonly volumeMm3?: number;
  /** Optional explicit subassembly grouping identifier (inferred from `name` prefix before `.` when omitted). */
  readonly subassemblyId?: string;
  /** Optional preferred mate/insertion axis vector (normalized; validated finite non-zero). */
  readonly mateAxis?: Vec3Tuple;
  /** Optional explicit fastener override (auto-inferred from label/size when omitted). */
  readonly isFastener?: boolean;
  /** Optional explicit host body key for rigidly attached decals (`scale_ticks`, `emboss mode=decal`). */
  readonly hostKey?: string;
  /** Optional optical transmission in `[0, 1]` (optical glass `> 0.5` is excluded from fastener classification). */
  readonly transmission?: number;
  /** Optional explicit optical glass flag (excluded from fastener classification). */
  readonly isOptical?: boolean;
}

export type KnollingTier = 'large' | 'medium' | 'fastener';
export type AssemblyStage = 'core' | 'internal' | 'structure' | 'shell' | 'fastener';
export type AssemblyCameraPhase = 'knoll' | 'assemble' | 'orbit';
export type AssemblyMotionMode = 'linear-insert' | 'arc';

export interface KnollingLayoutOptions {
  /** Minimum spacing between neighboring knolled AABBs in mm (default: auto-scaled from median footprint). */
  readonly gapMm?: number;
  /** World Z plane on which every knolled part sits flush (`minZ === floorZ`, default: `0`). */
  readonly floorZ?: number;
  /** Rotate tall/thin parts by exact 90° snaps so their smallest extent lies along Z (default: `true`). */
  readonly layFlat?: boolean;
  /** Target width/depth aspect ratio for auto-sized shelf packing (default: `1.45`). */
  readonly targetAspect?: number;
  /** Optional explicit maximum shelf width in mm (overrides `targetAspect` when provided). */
  readonly maxRowWidthMm?: number;
}

export interface KnollingPlacement {
  readonly key: string;
  readonly name: string;
  readonly tier: KnollingTier;
  readonly row: number;
  readonly group: string;
  readonly materialKey: string;
  /** Exact 90°-snapped extrinsic Euler XYZ rotation (deg) applied around `assembledCenter`. */
  readonly knollRotDeg: Vec3Tuple;
  /** Translation delta (mm) added after rotating around `assembledCenter` so `minZ === floorZ`. */
  readonly knollTranslation: Vec3Tuple;
  /** Original assembled AABB center (mm). */
  readonly assembledCenter: Vec3Tuple;
  /** Target knolled AABB center on `z = floorZ` (mm). */
  readonly knollCenter: Vec3Tuple;
  /** Exact world AABB of the body in the knolling layout. */
  readonly knollBounds: KnollingBounds;
  /** Full XYZ extents of the body after applying `knollRotDeg`. */
  readonly knollSize: Vec3Tuple;
  /** Approximate or supplied solid volume in mm³. */
  readonly volumeMm3: number;
}

export interface KnollingLayout {
  readonly floorZ: number;
  readonly gapMm: number;
  readonly layFlat: boolean;
  readonly placements: readonly KnollingPlacement[];
  readonly byKey: ReadonlyMap<string, KnollingPlacement>;
  readonly bounds: KnollingBounds;
  readonly assembledBounds: KnollingBounds;
}

export interface AssemblySequenceOptions {
  /** Normalized end time for assembly docking; `[assembleEndT, 1]` is the hero orbit (default: `0.78`). */
  readonly assembleEndT?: number;
  /** Optional uniform lift arc height in mm (default: auto-scaled from assembly size & stage). */
  readonly liftArcMm?: number;
  /** Optional normalized per-body animation window fraction in `(0, assembleEndT]`. */
  readonly stepDuration?: number;
  /** Optional explicit mate edges linking bodies or subassembly prefixes for contact/mate sequencing. */
  readonly mates?: readonly AssemblyMateHint[];
  /** Approach/seating motion profile (`'linear-insert'` default 2-stage mechanical insertion, or `'arc'` legacy lift arc). */
  readonly motionMode?: AssemblyMotionMode;
}

export interface AssemblyStep {
  readonly key: string;
  readonly name: string;
  readonly order: number;
  readonly stage: AssemblyStage;
  readonly stageIndex: number;
  readonly subassemblyId: string;
  readonly waveDepth: number;
  readonly parentIds: readonly string[];
  readonly insertionAxis: Vec3Tuple;
  readonly standoffDistance: number;
  readonly screwTurns: number;
  readonly isFastener: boolean;
  readonly tStart: number;
  readonly tEnd: number;
  readonly liftArcMm: number;
  readonly knollRotDeg: Vec3Tuple;
  readonly knollTranslation: Vec3Tuple;
  readonly assembledCenter: Vec3Tuple;
  readonly knollCenter: Vec3Tuple;
}

export interface AssemblySequence {
  readonly assembleEndT: number;
  readonly floorZ: number;
  readonly motionMode: AssemblyMotionMode;
  readonly steps: readonly AssemblyStep[];
  readonly byKey: ReadonlyMap<string, AssemblyStep>;
  readonly layoutBounds: KnollingBounds;
  readonly assembledBounds: KnollingBounds;
}

export interface AssemblyBodyPose {
  readonly key: string;
  readonly translation: Vec3;
  readonly rotationDeg: Vec3;
  readonly progress: number;
}

export interface AssemblyCameraPose {
  readonly eye: Vec3;
  readonly target: Vec3;
  readonly up: Vec3;
  readonly phase: AssemblyCameraPhase;
}

const FASTENER_RE = /(?:^|[\s._/-])(bolt|bolts|screw|screws|setscrew|nut|nuts|washer|washers|rivet|rivets|pin|pins|dowel|stud|studs|fastener|fasteners|circlip|clip|snapring|plug)(?:$|[\s._/-]|\d)/i;
const OPTICAL_RE = /(?:^|[\s._/-])(lens|lenses|prism|prisms|mirror|mirrors|window|crystal|glass|optic|optics|eyepiece|objective)(?:$|[\s._/-]|\d)/i;
const CORE_RE = /(?:^|[\s._/-])(chassis|frame|base|block|crankcase|bed|spine|core|skeleton|pcb|board|hub|body_frame|subframe|foundation)(?:$|[\s._/-]|\d)/i;
const INTERNAL_RE = /(?:^|[\s._/-])(gear|gears|pinion|shaft|axle|spindle|bearing|bushing|piston|conrod|rod|crank|cam|rotor|stator|motor|spring|valve|impeller|pulley|sprocket|belt|chain|coil|magnet|worm|spline|sleeve)(?:$|[\s._/-]|\d)/i;
const SHELL_RE = /(?:^|[\s._/-])(shell|shells|housing|cover|lid|case|enclosure|cowl|shroud|guard|hood|door|panel|fairing|canopy|fender|skin|bezel|bumper|cap|outer|casing|body_shell)(?:$|[\s._/-]|\d)/i;
const STAGE_ORDER: readonly AssemblyStage[] = ['core', 'internal', 'structure', 'shell', 'fastener'];

function assertFinite(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`Knolling/assembly ${label} must be a finite number, got ${String(value)}.`);
  }
  return value;
}

function assertVec3Finite(v: Vec3Tuple, label: string): void {
  if (!Array.isArray(v) || v.length !== 3) {
    throw new RangeError(`Knolling/assembly ${label} must be a 3-element tuple.`);
  }
  for (let i = 0; i < 3; i++) assertFinite(v[i], `${label}[${i}]`);
}

function validateBodies(bodies: readonly KnollingBodyInput[]): {
  sizes: Vec3Tuple[];
  centers: Vec3Tuple[];
  volumes: number[];
  assembledBounds: KnollingBounds;
} {
  const seen = new Set<string>();
  const sizes: Vec3Tuple[] = [];
  const centers: Vec3Tuple[] = [];
  const volumes: number[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!b || typeof b.key !== 'string' || b.key.length === 0) {
      throw new RangeError(`Knolling body at index ${i} must have a non-empty string key.`);
    }
    if (seen.has(b.key)) {
      throw new RangeError(`Duplicate knolling body key "${b.key}".`);
    }
    seen.add(b.key);
    if (!b.bounds) {
      throw new RangeError(`Knolling body "${b.key}" is missing bounds.`);
    }
    assertVec3Finite(b.bounds.min, `body "${b.key}" bounds.min`);
    assertVec3Finite(b.bounds.max, `body "${b.key}" bounds.max`);
    const sx = b.bounds.max[0] - b.bounds.min[0];
    const sy = b.bounds.max[1] - b.bounds.min[1];
    const sz = b.bounds.max[2] - b.bounds.min[2];
    if (sx < 0 || sy < 0 || sz < 0) {
      throw new RangeError(`Knolling body "${b.key}" has inverted bounds.`);
    }
    const vol = b.volumeMm3 !== undefined ? assertFinite(b.volumeMm3, `body "${b.key}" volumeMm3`) : sx * sy * sz;
    if (vol < 0) {
      throw new RangeError(`Knolling body "${b.key}" volumeMm3 must be >= 0, got ${vol}.`);
    }
    sizes.push([sx, sy, sz]);
    centers.push([
      0.5 * (b.bounds.min[0] + b.bounds.max[0]),
      0.5 * (b.bounds.min[1] + b.bounds.max[1]),
      0.5 * (b.bounds.min[2] + b.bounds.max[2]),
    ]);
    volumes.push(vol);
    if (b.bounds.min[0] < minX) minX = b.bounds.min[0];
    if (b.bounds.min[1] < minY) minY = b.bounds.min[1];
    if (b.bounds.min[2] < minZ) minZ = b.bounds.min[2];
    if (b.bounds.max[0] > maxX) maxX = b.bounds.max[0];
    if (b.bounds.max[1] > maxY) maxY = b.bounds.max[1];
    if (b.bounds.max[2] > maxZ) maxZ = b.bounds.max[2];
  }

  const assembledBounds: KnollingBounds = bodies.length === 0
    ? { min: [0, 0, 0], max: [0, 0, 0] }
    : { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
  return { sizes, centers, volumes, assembledBounds };
}

function lexicalCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Computes exact right-handed 90°-snap extrinsic Euler XYZ (`Rz * Ry * Rx`) rotation
 * placing the smallest extent along Z and the longest extent along X.
 */
function pickFlatRotation(size: Vec3Tuple): { rotDeg: Vec3Tuple; knollSize: Vec3Tuple } {
  const [sx, sy, sz] = size;
  // Z already smallest.
  if (sz <= sx && sz <= sy) {
    return sx >= sy
      ? { rotDeg: [0, 0, 0], knollSize: [sx, sy, sz] }
      : { rotDeg: [0, 0, 90], knollSize: [sy, sx, sz] };
  }
  // X smallest.
  if (sx <= sy && sx <= sz) {
    return sz >= sy
      ? { rotDeg: [0, 90, 0], knollSize: [sz, sy, sx] }
      : { rotDeg: [0, 90, 90], knollSize: [sy, sz, sx] };
  }
  // Y smallest.
  return sx >= sz
    ? { rotDeg: [90, 0, 0], knollSize: [sx, sz, sy] }
    : { rotDeg: [90, 0, 90], knollSize: [sz, sx, sy] };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function quinticEase(u: number): number {
  return u * u * u * (u * (u * 6 - 15) + 10);
}

function lerpVec3(a: Vec3Tuple, b: Vec3Tuple, s: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * s,
    a[1] + (b[1] - a[1]) * s,
    a[2] + (b[2] - a[2]) * s,
  ];
}

function boundsCenter(b: KnollingBounds): Vec3 {
  return [
    0.5 * (b.min[0] + b.max[0]),
    0.5 * (b.min[1] + b.max[1]),
    0.5 * (b.min[2] + b.max[2]),
  ];
}

function boundsSize(b: KnollingBounds): Vec3 {
  return [
    Math.max(0, b.max[0] - b.min[0]),
    Math.max(0, b.max[1] - b.min[1]),
    Math.max(0, b.max[2] - b.min[2]),
  ];
}

function bodyLabel(b: KnollingBodyInput): string {
  return `${b.group ?? ''} ${b.name ?? ''} ${b.key}`;
}

function isOpticalBody(b: KnollingBodyInput): boolean {
  if (b.isFastener === true) return false;
  if (b.isOptical === true) return true;
  if (typeof b.transmission === 'number' && Number.isFinite(b.transmission) && b.transmission > 0.5) return true;
  return OPTICAL_RE.test(bodyLabel(b));
}

function aabbGap3(a: KnollingBounds, b: KnollingBounds): number {
  const gx = Math.max(0, a.min[0] - b.max[0], b.min[0] - a.max[0]);
  const gy = Math.max(0, a.min[1] - b.max[1], b.min[1] - a.max[1]);
  const gz = Math.max(0, a.min[2] - b.max[2], b.min[2] - a.max[2]);
  return Math.max(gx, gy, gz);
}

/** Resolves rigid decal/ticks children (`*_ticks`, `__text_decal_*`, `*_decal`, or explicit `hostKey`) to their host body key. */
function buildRigidChildHostMap(bodies: readonly KnollingBodyInput[], asmDiag: number): Map<string, string> {
  const byKey = new Map<string, KnollingBodyInput>();
  const byName = new Map<string, KnollingBodyInput[]>();
  for (const b of bodies) {
    byKey.set(b.key, b);
    const nm = b.name ?? b.key;
    const arr = byName.get(nm);
    if (arr) arr.push(b);
    else byName.set(nm, [b]);
  }
  const proxTol = Math.max(5.0, 0.05 * asmDiag);
  const resolveByRef = (ref: string, child: KnollingBodyInput): string | undefined => {
    const exact = byKey.get(ref);
    if (exact && exact.key !== child.key) return exact.key;
    const list = byName.get(ref);
    if (list && list.length > 0) {
      let best: KnollingBodyInput | undefined;
      let bestGap = Infinity;
      for (const cand of list) {
        if (cand.key === child.key) continue;
        const g = aabbGap3(child.bounds, cand.bounds);
        if (g < bestGap) { bestGap = g; best = cand; }
      }
      if (best) return best.key;
    }
    return undefined;
  };

  const hostMap = new Map<string, string>();
  for (const b of bodies) {
    if (b.hostKey && b.hostKey !== b.key && byKey.has(b.hostKey)) {
      hostMap.set(b.key, b.hostKey);
      continue;
    }
    for (const raw of [b.name ?? '', b.key]) {
      if (!raw) continue;
      const lastDot = raw.lastIndexOf('.');
      const prefix = lastDot >= 0 ? raw.slice(0, lastDot + 1) : '';
      const leaf = lastDot >= 0 ? raw.slice(lastDot + 1) : raw;
      const candidates: string[] = [];
      const ticksMatch = leaf.match(/^(.+?)_ticks(?:_\d+)?$/i);
      if (ticksMatch) candidates.push(`${prefix}${ticksMatch[1]}`, ticksMatch[1]);
      const textDecalMatch = leaf.match(/^__text_decal_(.+?)_\d+$/i);
      if (textDecalMatch) candidates.push(`${prefix}${textDecalMatch[1]}`, textDecalMatch[1]);
      const decalMatch = leaf.match(/^(.+?)_(?:decal|silkscreen)(?:_\d+)?$/i);
      if (decalMatch) candidates.push(`${prefix}${decalMatch[1]}`, decalMatch[1]);
      let found: string | undefined;
      for (const candRef of candidates) {
        const hostKey = resolveByRef(candRef, b);
        if (!hostKey) continue;
        const hostBody = byKey.get(hostKey)!;
        if (aabbGap3(b.bounds, hostBody.bounds) <= proxTol) {
          found = hostKey;
          break;
        }
      }
      if (found) {
        hostMap.set(b.key, found);
        break;
      }
    }
  }
  // Break any accidental cycles deterministically.
  for (const [childKey, hostKey] of [...hostMap.entries()]) {
    if (hostMap.has(hostKey)) {
      let cur: string | undefined = hostKey;
      const visited = new Set<string>([childKey]);
      while (cur && hostMap.has(cur)) {
        if (visited.has(cur)) { hostMap.delete(childKey); cur = undefined; break; }
        visited.add(cur);
        cur = hostMap.get(cur);
      }
      if (cur) hostMap.set(childKey, cur);
    }
  }
  return hostMap;
}

function classifyTier(
  b: KnollingBodyInput,
  size: Vec3Tuple,
  volume: number,
  globalMaxDim: number,
  maxVolume: number,
): KnollingTier {
  if (isOpticalBody(b)) {
    const maxDim = Math.max(size[0], size[1], size[2]);
    if ((globalMaxDim > 0 && maxDim >= globalMaxDim * 0.45) || (maxVolume > 0 && volume >= maxVolume * 0.18)) {
      return 'large';
    }
    return 'medium';
  }
  if (FASTENER_RE.test(bodyLabel(b))) return 'fastener';
  const maxDim = Math.max(size[0], size[1], size[2]);
  if (globalMaxDim > 0 && maxDim <= globalMaxDim * 0.14 && (maxVolume <= 0 || volume <= maxVolume * 0.004)) {
    return 'fastener';
  }
  if ((globalMaxDim > 0 && maxDim >= globalMaxDim * 0.45) || (maxVolume > 0 && volume >= maxVolume * 0.18)) {
    return 'large';
  }
  return 'medium';
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return (sorted.length & 1) === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Computes a deterministic, zero-overlap overhead knolling flat-lay layout on `z = floorZ`.
 * Tiers are ordered front-to-back: `large` (front) → `medium` (middle) → `fastener` (back).
 */
export function computeKnollingLayout(
  bodies: readonly KnollingBodyInput[],
  options: KnollingLayoutOptions = {},
): KnollingLayout {
  const floorZ = options.floorZ !== undefined ? assertFinite(options.floorZ, 'floorZ') : 0;
  const layFlat = options.layFlat ?? true;
  const targetAspect = options.targetAspect !== undefined
    ? assertFinite(options.targetAspect, 'targetAspect')
    : 1.45;
  if (!(targetAspect > 0)) {
    throw new RangeError(`Knolling targetAspect must be > 0, got ${targetAspect}.`);
  }
  const explicitGap = options.gapMm !== undefined ? assertFinite(options.gapMm, 'gapMm') : undefined;
  if (explicitGap !== undefined && explicitGap < 0) {
    throw new RangeError(`Knolling gapMm must be >= 0, got ${explicitGap}.`);
  }
  const explicitMaxRow = options.maxRowWidthMm !== undefined
    ? assertFinite(options.maxRowWidthMm, 'maxRowWidthMm')
    : undefined;
  if (explicitMaxRow !== undefined && !(explicitMaxRow > 0)) {
    throw new RangeError(`Knolling maxRowWidthMm must be > 0, got ${explicitMaxRow}.`);
  }

  const { sizes, centers, volumes, assembledBounds } = validateBodies(bodies);
  if (bodies.length === 0) {
    const emptyBounds: KnollingBounds = { min: [0, 0, floorZ], max: [0, 0, floorZ] };
    return {
      floorZ,
      gapMm: explicitGap ?? 0,
      layFlat,
      placements: [],
      byKey: new Map(),
      bounds: emptyBounds,
      assembledBounds,
    };
  }

  const asmSize0 = boundsSize(assembledBounds);
  const asmDiag0 = Math.max(1e-3, Math.hypot(asmSize0[0], asmSize0[1], asmSize0[2]));
  const rigidHostMap = buildRigidChildHostMap(bodies, asmDiag0);

  let globalMaxDim = 0;
  let maxVolume = 0;
  const rigidChildren: { input: KnollingBodyInput; hostKey: string; size: Vec3Tuple; volume: number }[] = [];
  const prepared: {
    input: KnollingBodyInput;
    assembledCenter: Vec3Tuple;
    rotDeg: Vec3Tuple;
    knollSize: Vec3Tuple;
    footprint: number;
    volume: number;
    group: string;
    materialKey: string;
    tier: KnollingTier;
  }[] = [];
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    const size = sizes[i];
    const volume = volumes[i];
    const hostKey = rigidHostMap.get(b.key);
    if (hostKey) {
      rigidChildren.push({ input: b, hostKey, size, volume });
      continue;
    }
    const flat = layFlat ? pickFlatRotation(size) : { rotDeg: [0, 0, 0] as Vec3Tuple, knollSize: size };
    globalMaxDim = Math.max(globalMaxDim, size[0], size[1], size[2]);
    maxVolume = Math.max(maxVolume, volume);
    prepared.push({
      input: b,
      assembledCenter: centers[i],
      rotDeg: flat.rotDeg,
      knollSize: flat.knollSize,
      footprint: flat.knollSize[0] * flat.knollSize[1],
      volume,
      group: b.group ?? '',
      materialKey: b.materialKey ?? '',
      tier: 'medium' as KnollingTier,
    });
  }

  for (const item of prepared) {
    item.tier = classifyTier(item.input, item.knollSize, item.volume, globalMaxDim, maxVolume);
  }

  const medianSpan = computeMedian(prepared.map((p) => Math.max(p.knollSize[0], p.knollSize[1])));
  const gapMm = explicitGap ?? (
    globalMaxDim > 0
      ? clamp(medianSpan * 0.28, globalMaxDim * 0.03, globalMaxDim * 0.18)
      : 0
  );

  // Order within each tier: large by descending footprint, medium by group then footprint, fasteners tightly grouped.
  const large = prepared.filter((p) => p.tier === 'large').sort((a, b) =>
    (b.footprint - a.footprint)
    || lexicalCmp(a.materialKey, b.materialKey)
    || lexicalCmp(a.group, b.group)
    || lexicalCmp(a.input.key, b.input.key));
  const medium = prepared.filter((p) => p.tier === 'medium').sort((a, b) =>
    lexicalCmp(a.group, b.group)
    || lexicalCmp(a.materialKey, b.materialKey)
    || (b.footprint - a.footprint)
    || lexicalCmp(a.input.key, b.input.key));
  const fastener = prepared.filter((p) => p.tier === 'fastener').sort((a, b) =>
    lexicalCmp(a.group, b.group)
    || lexicalCmp(a.materialKey, b.materialKey)
    || (b.footprint - a.footprint)
    || lexicalCmp(a.input.key, b.input.key));

  let maxBodyW = 0;
  let totalAreaWithGaps = 0;
  for (const p of prepared) {
    if (p.knollSize[0] > maxBodyW) maxBodyW = p.knollSize[0];
    totalAreaWithGaps += (p.knollSize[0] + gapMm) * (p.knollSize[1] + gapMm);
  }
  const rowWidth = explicitMaxRow !== undefined
    ? Math.max(maxBodyW, explicitMaxRow)
    : Math.max(maxBodyW, Math.sqrt(totalAreaWithGaps * targetAspect));

  interface RawPlaced {
    readonly item: (typeof prepared)[number];
    readonly x: number;
    readonly y: number;
    readonly row: number;
  }

  const rawPlaced: RawPlaced[] = [];
  let cursorY = 0;
  let globalRow = 0;
  let layoutMaxX = 0;

  for (const tierItems of [large, medium, fastener]) {
    if (tierItems.length === 0) continue;
    let cursorX = 0;
    let rowDepth = 0;
    for (const item of tierItems) {
      const [kx, ky] = item.knollSize;
      if (cursorX > 0 && cursorX + kx > rowWidth) {
        cursorX = 0;
        cursorY += rowDepth + gapMm;
        rowDepth = 0;
        globalRow++;
      }
      rawPlaced.push({ item, x: cursorX, y: cursorY, row: globalRow });
      if (cursorX + kx > layoutMaxX) layoutMaxX = cursorX + kx;
      cursorX += kx + gapMm;
      if (ky > rowDepth) rowDepth = ky;
    }
    cursorY += rowDepth + gapMm;
    globalRow++;
  }

  // Center the knolling layout in XY around the assembly's own XY center.
  const totalDepth = Math.max(0, cursorY - gapMm);
  const asmCenter = boundsCenter(assembledBounds);
  const offsetX = asmCenter[0] - 0.5 * layoutMaxX;
  const offsetY = asmCenter[1] - 0.5 * totalDepth;

  let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
  let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
  const placements: KnollingPlacement[] = [];
  const byKey = new Map<string, KnollingPlacement>();

  for (const r of rawPlaced) {
    const [kx, ky, kz] = r.item.knollSize;
    const minX = offsetX + r.x;
    const minY = offsetY + r.y;
    const minZ = floorZ;
    const maxX = minX + kx;
    const maxY = minY + ky;
    const maxZ = floorZ + kz;
    const knollCenter: Vec3Tuple = [0.5 * (minX + maxX), 0.5 * (minY + maxY), floorZ + 0.5 * kz];
    const ac = r.item.assembledCenter;
    const knollTranslation: Vec3Tuple = [
      knollCenter[0] - ac[0],
      knollCenter[1] - ac[1],
      knollCenter[2] - ac[2],
    ];
    const placement: KnollingPlacement = {
      key: r.item.input.key,
      name: r.item.input.name ?? r.item.input.key,
      tier: r.item.tier,
      row: r.row,
      group: r.item.group,
      materialKey: r.item.materialKey,
      knollRotDeg: r.item.rotDeg,
      knollTranslation,
      assembledCenter: ac,
      knollCenter,
      knollBounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
      knollSize: r.item.knollSize,
      volumeMm3: r.item.volume,
    };
    placements.push(placement);
    byKey.set(placement.key, placement);
    if (minX < bMinX) bMinX = minX;
    if (minY < bMinY) bMinY = minY;
    if (minZ < bMinZ) bMinZ = minZ;
    if (maxX > bMaxX) bMaxX = maxX;
    if (maxY > bMaxY) bMaxY = maxY;
    if (maxZ > bMaxZ) bMaxZ = maxZ;
  }

  // Rigidly attach decals (`scale_ticks`, `emboss mode=decal`) to their host's exact knolling transform & pivot.
  for (const child of rigidChildren) {
    const host = byKey.get(child.hostKey);
    if (!host) continue;
    const placement: KnollingPlacement = {
      key: child.input.key,
      name: child.input.name ?? child.input.key,
      tier: host.tier,
      row: host.row,
      group: child.input.group ?? host.group,
      materialKey: child.input.materialKey ?? host.materialKey,
      knollRotDeg: host.knollRotDeg,
      knollTranslation: host.knollTranslation,
      assembledCenter: host.assembledCenter,
      knollCenter: host.knollCenter,
      knollBounds: host.knollBounds,
      knollSize: host.knollSize,
      volumeMm3: child.volume,
    };
    placements.push(placement);
    byKey.set(placement.key, placement);
  }

  return {
    floorZ,
    gapMm,
    layFlat,
    placements,
    byKey,
    bounds: { min: [bMinX, bMinY, bMinZ], max: [bMaxX, bMaxY, bMaxZ] },
    assembledBounds,
  };
}

function classifyAssemblyStage(
  placement: KnollingPlacement,
  radialNorm: number,
  isPrimaryCore: boolean,
): AssemblyStage {
  if (placement.tier === 'fastener') return 'fastener';
  const label = `${placement.group} ${placement.name} ${placement.key}`;
  if (isPrimaryCore || CORE_RE.test(label)) return 'core';
  if (INTERNAL_RE.test(label)) return 'internal';
  if (SHELL_RE.test(label)) return 'shell';
  if (placement.tier === 'large' && radialNorm >= 0.4) return 'shell';
  if (radialNorm < 0.45) return 'internal';
  return 'structure';
}

/**
 * Computes a structural contact/mate-graph assembly sequence from a knolling layout back to
 * assembled pose: grounded base seeds → contact/mate BFS waves → fasteners attached immediately
 * after their highest-depth touching parent → swept-AABB collision-free insertion axes.
 */
export function computeAssemblySequence(
  bodies: readonly KnollingBodyInput[],
  layout: KnollingLayout,
  options: AssemblySequenceOptions = {},
): AssemblySequence {
  const assembleEndT = options.assembleEndT !== undefined
    ? assertFinite(options.assembleEndT, 'assembleEndT')
    : 0.78;
  if (!(assembleEndT > 0 && assembleEndT <= 1)) {
    throw new RangeError(`Assembly assembleEndT must be in (0, 1], got ${assembleEndT}.`);
  }
  const explicitLift = options.liftArcMm !== undefined
    ? assertFinite(options.liftArcMm, 'liftArcMm')
    : undefined;
  if (explicitLift !== undefined && explicitLift < 0) {
    throw new RangeError(`Assembly liftArcMm must be >= 0, got ${explicitLift}.`);
  }
  const explicitDuration = options.stepDuration !== undefined
    ? assertFinite(options.stepDuration, 'stepDuration')
    : undefined;
  if (explicitDuration !== undefined && !(explicitDuration > 0 && explicitDuration <= assembleEndT)) {
    throw new RangeError(`Assembly stepDuration must be in (0, ${assembleEndT}], got ${explicitDuration}.`);
  }
  const motionMode: AssemblyMotionMode = options.motionMode ?? 'linear-insert';
  if (motionMode !== 'linear-insert' && motionMode !== 'arc') {
    throw new RangeError(`Assembly motionMode must be "linear-insert" or "arc", got "${String(motionMode)}".`);
  }

  const { sizes } = validateBodies(bodies);
  if (bodies.length === 0) {
    return {
      assembleEndT,
      floorZ: layout.floorZ,
      motionMode,
      steps: [],
      byKey: new Map(),
      layoutBounds: layout.bounds,
      assembledBounds: layout.assembledBounds,
    };
  }

  const asmCenter = boundsCenter(layout.assembledBounds);
  const asmSize = boundsSize(layout.assembledBounds);
  const asmDiag = Math.max(1e-3, Math.hypot(asmSize[0], asmSize[1], asmSize[2]));
  const asmRadius = Math.max(1e-6, 0.5 * asmDiag);
  const baseArc = Math.max(1e-3, Math.max(asmSize[2], Math.hypot(asmSize[0], asmSize[1]) * 0.25));

  const rigidHostMap = buildRigidChildHostMap(bodies, asmDiag);
  const rigidChildrenByHost = new Map<string, KnollingBodyInput[]>();
  const independentBodies: { input: KnollingBodyInput; size: Vec3Tuple }[] = [];
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    const hostKey = rigidHostMap.get(b.key);
    if (hostKey) {
      const list = rigidChildrenByHost.get(hostKey);
      if (list) list.push(b);
      else rigidChildrenByHost.set(hostKey, [b]);
    } else {
      independentBodies.push({ input: b, size: sizes[i] });
    }
  }

  let globalMaxDim = 0;
  for (const item of independentBodies) {
    globalMaxDim = Math.max(globalMaxDim, item.size[0], item.size[1], item.size[2]);
  }
  const entries = independentBodies.map(({ input: b, size }) => {
    const p = layout.byKey.get(b.key);
    if (!p) {
      throw new RangeError(`Assembly sequence body "${b.key}" is missing from the provided KnollingLayout.`);
    }
    const explicitMateAxis = normalizeAxisOption(b.mateAxis, `body "${b.key}" mateAxis`);
    const dx = p.assembledCenter[0] - asmCenter[0];
    const dy = p.assembledCenter[1] - asmCenter[1];
    const dz = p.assembledCenter[2] - asmCenter[2];
    const dist = Math.hypot(dx, dy, dz);
    const radialNorm = dist / asmRadius;
    const label = `${b.group ?? ''} ${p.name} ${p.key}`;
    const bodyMaxDim = Math.max(size[0], size[1], size[2]);
    const optical = isOpticalBody(b);
    const isFastener = b.isFastener ?? (!optical && (p.tier === 'fastener' || isFastenerLabel(label, bodyMaxDim, globalMaxDim)));
    const isThreadedFastener = isFastener && isThreadedFastenerLabel(label);
    const subassemblyId = inferSubassemblyId(p.key, p.name, p.group, b.subassemblyId);
    return {
      input: b,
      placement: p,
      size,
      dist,
      radialNorm,
      volume: p.volumeMm3,
      optical,
      isFastener,
      isThreadedFastener,
      subassemblyId,
      explicitMateAxis,
    };
  });

  // Always guarantee at least one core anchor even when part names are generic.
  let hasNamedCore = entries.some((e) =>
    !e.isFastener && CORE_RE.test(`${e.placement.group} ${e.placement.name} ${e.placement.key}`),
  );
  let primaryCoreKey = '';
  if (!hasNamedCore) {
    let bestScore = -Infinity;
    for (const e of entries) {
      if (e.isFastener) continue;
      const score = e.volume / Math.pow(1 + e.radialNorm, 1.5);
      if (score > bestScore) {
        bestScore = score;
        primaryCoreKey = e.placement.key;
      }
    }
    hasNamedCore = primaryCoreKey.length > 0;
  }

  const staged = entries.map((e) => {
    const stage = e.isFastener
      ? 'fastener'
      : e.optical
        ? 'internal'
        : classifyAssemblyStage(e.placement, e.radialNorm, e.placement.key === primaryCoreKey);
    const stageIndex = STAGE_ORDER.indexOf(stage);
    return { ...e, stage, stageIndex };
  });

  const seqNodes: SequencerBodyNode[] = staged.map((s) => ({
    key: s.placement.key,
    name: s.placement.name,
    group: s.placement.group,
    subassemblyId: s.subassemblyId,
    boundsMin: s.input.bounds.min,
    boundsMax: s.input.bounds.max,
    center: s.placement.assembledCenter,
    size: s.size,
    volume: s.volume,
    isFastener: s.isFastener,
    isThreadedFastener: s.isThreadedFastener,
    explicitMateAxis: s.explicitMateAxis,
    stageIndex: s.stageIndex,
  }));

  const plan = buildStructuralAssemblyPlan(
    seqNodes,
    asmDiag,
    layout.assembledBounds.min[2],
    options.mates ?? [],
  );

  const n = plan.length;
  const stepWindow = explicitDuration ?? (
    n === 1 ? assembleEndT : clamp((2.4 / n) * assembleEndT, assembleEndT * 0.08, assembleEndT * 0.34)
  );
  const startSpan = Math.max(0, assembleEndT - stepWindow);

  const steps: AssemblyStep[] = [];
  const byKey = new Map<string, AssemblyStep>();
  let orderCounter = 0;
  for (let i = 0; i < n; i++) {
    const item = plan[i];
    const s = staged[item.index];
    const tStart = n === 1 ? 0 : (i / (n - 1)) * startSpan;
    const tEnd = n === 1 ? assembleEndT : Math.min(assembleEndT, tStart + stepWindow);
    const stageRatio = s.stageIndex / Math.max(1, STAGE_ORDER.length - 1);
    const liftArcMm = explicitLift ?? baseArc * (0.55 + 0.65 * stageRatio);
    const step: AssemblyStep = {
      key: s.placement.key,
      name: s.placement.name,
      order: orderCounter++,
      stage: s.stage,
      stageIndex: s.stageIndex,
      subassemblyId: s.subassemblyId,
      waveDepth: item.waveDepth,
      parentIds: item.parentIndices.map((pIdx) => staged[pIdx].placement.key),
      insertionAxis: item.insertionAxis,
      standoffDistance: item.standoffDistance,
      screwTurns: item.screwTurns,
      isFastener: s.isFastener,
      tStart,
      tEnd,
      liftArcMm,
      knollRotDeg: s.placement.knollRotDeg,
      knollTranslation: s.placement.knollTranslation,
      assembledCenter: s.placement.assembledCenter,
      knollCenter: s.placement.knollCenter,
    };
    steps.push(step);
    byKey.set(step.key, step);

    // Rigidly co-animate attached decals (`scale_ticks`, `emboss mode=decal`) with their host body.
    const decals = rigidChildrenByHost.get(step.key);
    if (decals) {
      for (const d of decals) {
        const decalStep: AssemblyStep = {
          key: d.key,
          name: d.name ?? d.key,
          order: orderCounter++,
          stage: step.stage,
          stageIndex: step.stageIndex,
          subassemblyId: step.subassemblyId,
          waveDepth: step.waveDepth,
          parentIds: [step.key],
          insertionAxis: step.insertionAxis,
          standoffDistance: step.standoffDistance,
          screwTurns: step.screwTurns,
          isFastener: false,
          tStart: step.tStart,
          tEnd: step.tEnd,
          liftArcMm: step.liftArcMm,
          knollRotDeg: step.knollRotDeg,
          knollTranslation: step.knollTranslation,
          assembledCenter: step.assembledCenter,
          knollCenter: step.knollCenter,
        };
        steps.push(decalStep);
        byKey.set(decalStep.key, decalStep);
      }
    }
  }

  return {
    assembleEndT,
    floorZ: layout.floorZ,
    motionMode,
    steps,
    byKey,
    layoutBounds: layout.bounds,
    assembledBounds: layout.assembledBounds,
  };
}

const STAGE1_END_U = 0.68;

/**
 * Evaluates exact per-body animation poses at normalized time `t ∈ [0, 1]`.
 * Finite `t` outside `[0, 1]` is clamped; non-finite `t` throws `RangeError`.
 * Guarantees exact knolling floor pose at `t = 0` and exact `[0,0,0]` assembled delta at `t = 1`.
 * In default `'linear-insert'` mode:
 * - Stage 1 (`u ∈ [0, 0.68]`): eased approach & orient to pre-insertion standoff along `insertionAxis`.
 * - Stage 2 (`u ∈ [0.68, 1.0]`): strictly linear slide along `-insertionAxis` (with helical spin for threaded fasteners).
 */
export function evaluateAssemblyPoseAt(
  sequence: AssemblySequence,
  t: number,
): readonly AssemblyBodyPose[] {
  const clamped = clamp(assertFinite(t, 't'), 0, 1);
  const mode = sequence.motionMode ?? 'linear-insert';
  return sequence.steps.map((step) => {
    const span = step.tEnd - step.tStart;
    const u = span > 0 ? clamp((clamped - step.tStart) / span, 0, 1) : (clamped >= step.tEnd ? 1 : 0);
    if (u <= 0) {
      return {
        key: step.key,
        translation: [step.knollTranslation[0], step.knollTranslation[1], step.knollTranslation[2]],
        rotationDeg: [step.knollRotDeg[0], step.knollRotDeg[1], step.knollRotDeg[2]],
        progress: 0,
      };
    }
    if (u >= 1) {
      return {
        key: step.key,
        translation: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        progress: 1,
      };
    }
    if (mode === 'arc') {
      const s = quinticEase(u);
      const inv = 1 - s;
      // C1-smooth parabolic lift: 0 at u=0 and u=1, exact peak `liftArcMm` at u=0.5.
      const liftZ = step.liftArcMm * 4 * s * inv;
      return {
        key: step.key,
        translation: [
          step.knollTranslation[0] * inv,
          step.knollTranslation[1] * inv,
          step.knollTranslation[2] * inv + liftZ,
        ],
        rotationDeg: [
          step.knollRotDeg[0] * inv,
          step.knollRotDeg[1] * inv,
          step.knollRotDeg[2] * inv,
        ],
        progress: s,
      };
    }

    const ax = step.insertionAxis;
    const standoff = step.standoffDistance;
    if (u <= STAGE1_END_U) {
      const u1 = u / STAGE1_END_U;
      const s1 = quinticEase(u1);
      const inv1 = 1 - s1;
      const liftZ = step.liftArcMm * 0.45 * 4 * s1 * inv1;
      const standoffTx = ax[0] * standoff;
      const standoffTy = ax[1] * standoff;
      const standoffTz = ax[2] * standoff;
      const spinStart = step.screwTurns > 0
        ? axisAngleToEulerXYZDeg(ax, step.screwTurns * 360)
        : ([0, 0, 0] as Vec3);
      return {
        key: step.key,
        translation: [
          step.knollTranslation[0] * inv1 + standoffTx * s1,
          step.knollTranslation[1] * inv1 + standoffTy * s1,
          step.knollTranslation[2] * inv1 + standoffTz * s1 + liftZ,
        ],
        rotationDeg: [
          step.knollRotDeg[0] * inv1 + spinStart[0] * s1,
          step.knollRotDeg[1] * inv1 + spinStart[1] * s1,
          step.knollRotDeg[2] * inv1 + spinStart[2] * s1,
        ],
        progress: STAGE1_END_U * s1,
      };
    }

    const u2 = (u - STAGE1_END_U) / (1 - STAGE1_END_U);
    const s2 = quinticEase(u2);
    const inv2 = 1 - s2;
    const dist = standoff * inv2;
    const rotDeg: Vec3 = step.screwTurns > 0
      ? axisAngleToEulerXYZDeg(ax, step.screwTurns * 360 * inv2)
      : [0, 0, 0];
    return {
      key: step.key,
      translation: [ax[0] * dist, ax[1] * dist, ax[2] * dist],
      rotationDeg: rotDeg,
      progress: STAGE1_END_U + (1 - STAGE1_END_U) * s2,
    };
  });
}

function smoothstepRange(lo: number, hi: number, x: number): number {
  const span = hi - lo;
  if (!(span > 0)) return x >= hi ? 1 : 0;
  const u = clamp((x - lo) / span, 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * Evaluates a continuous studio camera trajectory across `[0, 1]`:
 * overhead angled knolling flat-lay (`t = 0`) → Gaussian-smoothed active-zone focus tracking
 * (`0..assembleEndT`) → seamless 360° hero orbit (`assembleEndT..1`).
 */
export function evaluateAssemblyCameraAt(
  sequence: AssemblySequence,
  t: number,
): AssemblyCameraPose {
  const clamped = clamp(assertFinite(t, 't'), 0, 1);
  const knollTarget = boundsCenter(sequence.layoutBounds);
  const asmTarget = boundsCenter(sequence.assembledBounds);
  const knollSize = boundsSize(sequence.layoutBounds);
  const asmSize = boundsSize(sequence.assembledBounds);

  const knollDiag = Math.max(10, Math.hypot(knollSize[0], knollSize[1], knollSize[2]));
  const asmDiag = Math.max(10, Math.hypot(asmSize[0], asmSize[1], asmSize[2]));

  // Overhead angled knolling view (62° elevation, subtle -12° azimuth).
  const knollDist = knollDiag * 1.45;
  const knollElev = (62 * Math.PI) / 180;
  const knollAz = (-102 * Math.PI) / 180;
  const knollEye: Vec3 = [
    knollTarget[0] + Math.cos(knollElev) * Math.cos(knollAz) * knollDist,
    knollTarget[1] + Math.cos(knollElev) * Math.sin(knollAz) * knollDist,
    knollTarget[2] + Math.sin(knollElev) * knollDist,
  ];

  // Hero 3/4 view (28° elevation, -48° azimuth).
  const heroDist = asmDiag * 1.85;
  const heroElev = (28 * Math.PI) / 180;
  const heroAz0 = (-48 * Math.PI) / 180;
  const heroEyeAtAz = (az: number): Vec3 => [
    asmTarget[0] + Math.cos(heroElev) * Math.cos(az) * heroDist,
    asmTarget[1] + Math.cos(heroElev) * Math.sin(az) * heroDist,
    asmTarget[2] + Math.sin(heroElev) * heroDist,
  ];

  if (clamped <= 0) {
    return { eye: knollEye, target: knollTarget, up: [0, 0, 1], phase: 'knoll' };
  }
  if (clamped < sequence.assembleEndT) {
    const u = clamp(clamped / sequence.assembleEndT, 0, 1);
    const s = quinticEase(u);
    const baseTarget = lerpVec3(knollTarget, asmTarget, s);
    let target = baseTarget;
    const focusStart = Math.min(0.14, sequence.assembleEndT * 0.25);
    if (clamped > focusStart && sequence.steps.length > 1) {
      let sumW = 0;
      let cx = 0, cy = 0, cz = 0;
      for (const step of sequence.steps) {
        const tMid = 0.5 * (step.tStart + step.tEnd);
        const sigma = Math.max(0.06 * sequence.assembleEndT, 0.75 * (step.tEnd - step.tStart));
        const d = (clamped - tMid) / sigma;
        const w = Math.exp(-0.5 * d * d);
        sumW += w;
        cx += step.assembledCenter[0] * w;
        cy += step.assembledCenter[1] * w;
        cz += step.assembledCenter[2] * w;
      }
      if (sumW > 1e-9) {
        const activeCenter: Vec3Tuple = [cx / sumW, cy / sumW, cz / sumW];
        const env = Math.sin(Math.PI * smoothstepRange(focusStart, sequence.assembleEndT, clamped));
        const focusBlend = 0.42 * env;
        target = lerpVec3(baseTarget, activeCenter, focusBlend);
      }
    }
    return {
      eye: lerpVec3(knollEye, heroEyeAtAz(heroAz0), s),
      target,
      up: [0, 0, 1],
      phase: 'assemble',
    };
  }
  const orbitSpan = 1 - sequence.assembleEndT;
  const orbitU = orbitSpan > 0 ? clamp((clamped - sequence.assembleEndT) / orbitSpan, 0, 1) : 0;
  const az = heroAz0 + orbitU * Math.PI * 2;
  return {
    eye: heroEyeAtAz(az),
    target: asmTarget,
    up: [0, 0, 1],
    phase: 'orbit',
  };
}
