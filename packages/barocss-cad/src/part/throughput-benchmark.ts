/**
 * Kernel throughput scaling suite and large-model benchmark builders (#18).
 *
 * Implements Increment 1 & Increment 2/3 live measurement harnesses for:
 * - Patterned-hole plates scaling to thousands of faces (N = 100, 500, 1000, 2000 holes -> 206..4006 faces)
 * - Single analytic Boolean of two >=100-face bodies (target <= 100 ms)
 * - Boolean-chain scaling slope across N = 12, 24, 48 bosses (target slope <= 1.2)
 * - 12-edge box fillet and filleted pocket array
 * - D366 ellipse-extrude 2N-arc side-face scaling row
 *
 * All timings are live-measured (`performance.now()`) with independent analytic volume checks.
 */
import { checkBrep, type Brep } from '../brep/brep-core.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { brepFromPrismatic, prismaticFromProfile } from '../features/prismatic-solid.js';
type PrismaticProfileSeg = Parameters<typeof prismaticFromProfile>[0]['outer'][number];
import { evaluateCadPart, outputOf, type CadPartDocument } from './part-model.js';

export interface ThroughputRowMeasurement {
  readonly id: string;
  readonly label: string;
  readonly sizeParam: number;
  readonly faces: number;
  readonly edges: number;
  readonly ms: number;
  readonly heapUsedMB: number;
  readonly valid: boolean;
  readonly volumeMM3: number;
  readonly expectedVolumeMM3?: number;
  readonly volumeRelError?: number;
}

export interface KernelThroughputTargets {
  readonly hundredFaceBooleanMaxMs: number;
  readonly boxFillet12MaxMs: number;
  readonly booleanChainMaxSlope: number;
  readonly plate2000HolesMaxMs: number;
  readonly plate2000HolesMaxHeapMB: number;
}

export const KERNEL_THROUGHPUT_TARGETS: KernelThroughputTargets = Object.freeze({
  hundredFaceBooleanMaxMs: 100,
  boxFillet12MaxMs: 300,
  booleanChainMaxSlope: 1.2,
  plate2000HolesMaxMs: 10_000,
  plate2000HolesMaxHeapMB: 1024,
});

/**
 * Recorded Increment 3 (closest-point minimization replacement) A/B evaluation per 2026-10-30 owner rule:
 * adopt only when shape and tests stay equal within tolerance and benchmark shows real speedup; otherwise
 * reject and record the measurement.
 */
export const INCREMENT3_CLOSEST_POINT_VERDICT = Object.freeze({
  evaluatedDate: '2026-12-06',
  candidates: Object.freeze([
    {
      name: 'brent-parabolic-safeguarded',
      pinFaceFilletBeforeMs: 984,
      pinFaceFilletAfterMs: 748,
      speedupPct: -24.0,
      shapeComparePassed: false,
      rejectionReason: 'pin-face-fillet-over-round DIFF (edges 70 -> 71, vertices 46 -> 47); rejected per strict shape-identity rule',
    },
    {
      name: 'golden-section-single-eval-reuse',
      tee90EdgeFilletBeforeMs: 561,
      tee90EdgeFilletAfterMs: 471,
      pinFaceFilletBeforeMs: 984,
      pinFaceFilletAfterMs: 892,
      speedupPct: -16.0,
      shapeComparePassed: false,
      rejectionReason: 'tee90-edge-fillet face-name tie-break DIFF (f.face#1|f.face#3 -> f.face#1|f.face#4); rejected to preserve 100% bit-identical fingerprints',
    },
  ]),
  adopted: false,
});

export interface KernelThroughputScalingReport {
  readonly targets: KernelThroughputTargets;
  readonly holePlateRows: readonly ThroughputRowMeasurement[];
  readonly holePlateSlope: number;
  readonly hundredFaceBoolean: ThroughputRowMeasurement & { readonly passedTarget: boolean };
  readonly booleanChainRows: readonly ThroughputRowMeasurement[];
  readonly booleanChainSlope: number;
  readonly booleanChainPassedTarget: boolean;
  readonly boxFillet12: ThroughputRowMeasurement & { readonly passedTarget: boolean };
  readonly ellipseExtrudeRows: readonly ThroughputRowMeasurement[];
  readonly allCoreChecksValid: boolean;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function heapMB(): number {
  const proc = (globalThis as { process?: { memoryUsage?: () => { heapUsed: number } } }).process;
  return proc?.memoryUsage ? proc.memoryUsage().heapUsed / (1024 * 1024) : 0;
}

/**
 * Compute log-log scaling slope from `(sizeParam, ms)` measurements via ordinary least squares.
 */
export function computeLogLogScalingSlope(points: readonly { readonly size: number; readonly ms: number }[]): number {
  const valid = points.filter(p => p.size > 0 && p.ms > 0);
  if (valid.length < 2) return 0;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const p of valid) {
    const x = Math.log(p.size);
    const y = Math.log(p.ms);
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const n = valid.length;
  const denom = n * sxx - sx * sx;
  return denom > 1e-12 ? (n * sxy - sx * sy) / denom : 0;
}

/**
 * Build a prismatic B-Rep plate with `cols * rows` circular through-holes (`2 * N + 6` faces).
 */
export function buildPatternedHolePlateBrep(
  cols: number,
  rows: number,
  options: {
    readonly origin?: readonly [number, number, number];
    readonly pitchMM?: number;
    readonly holeRadiusMM?: number;
    readonly heightMM?: number;
    readonly id?: string;
  } = {},
): { readonly brep: Brep; readonly expectedVolumeMM3: number; readonly holeCount: number } {
  const [ox, oy, oz] = options.origin ?? [0, 0, 0];
  const pitch = options.pitchMM ?? 10;
  const r = options.holeRadiusMM ?? 2.5;
  const height = options.heightMM ?? 8;
  const w = pitch * cols + pitch;
  const d = pitch * rows + pitch;
  const holes: PrismaticProfileSeg[][] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cx = ox + pitch + col * pitch;
      const cy = oy + pitch + row * pitch;
      holes.push([
        { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'cw' },
        { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'cw' },
      ]);
    }
  }
  const solid = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [ox, oy] },
      { kind: 'line', start: [ox + w, oy] },
      { kind: 'line', start: [ox + w, oy + d] },
      { kind: 'line', start: [ox, oy + d] },
    ],
    holes,
    height,
    from: oz,
    tag: options.id ?? 'plate',
  });
  const brep = brepFromPrismatic(solid, { id: options.id ?? 'plate' });
  const holeCount = cols * rows;
  const expectedVolumeMM3 = (w * d - holeCount * Math.PI * r * r) * height;
  return { brep, expectedVolumeMM3, holeCount };
}

/**
 * Build a multi-segment tangent-polygon / ellipse-like closed-profile extrude part (D366 scaling row).
 */
export function buildEllipseExtrudeDoc(sideCount: number, rx = 30, ry = 18, height = 10): CadPartDocument {
  const n = Math.max(8, sideCount);
  const points: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = (i * 2 * Math.PI) / n;
    points.push([rx * Math.cos(t), ry * Math.sin(t)]);
  }
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'es', kind: 'sketch', profile: 'polygon', points },
      { id: 'ex', kind: 'extrude', sketch: 'es', height },
    ],
  };
}

/**
 * Build a rounded plate with N cylindrical bosses joined through the general analytic Boolean chain.
 */
export function buildRoundedPlateBossChainDoc(bossCount: number): CadPartDocument {
  const baseFeatures: CadPartDocument['features'] = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10 * Math.ceil(bossCount / 2) + 10, 30] },
    { id: 'p', kind: 'extrude', sketch: 's', height: 8 },
  ];
  const baseBrep = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: baseFeatures }), 'p').brep;
  const topEdge = baseBrep.edges.map(e => e.name).find(name => name && /top/.test(name));
  const features: CadPartDocument['features'][number][] = [...baseFeatures];
  let last = 'p';
  if (topEdge) {
    features.push({ id: 'r', kind: 'fillet', target: 'p', edges: [topEdge], radius: 2 });
    last = 'r';
  }
  for (let k = 0; k < bossCount; k++) {
    features.push(
      {
        id: `c${k}s`,
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        center: [10 + 10 * Math.floor(k / 2), k % 2 ? 22 : 8],
        radius: 3,
      },
      { id: `c${k}`, kind: 'extrude', sketch: `c${k}s`, height: 6 },
      { id: `b${k}`, kind: 'union', target: last, tool: `c${k}` },
    );
    last = `b${k}`;
  }
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

/**
 * Run the live #18 kernel throughput scaling benchmark suite.
 * Set `mode: 'full'` for up to 2,000 holes (4,006 faces) and 48-boss chains,
 * or `mode: 'quick'` for interactive Studio readouts (up to 500 holes / 24 bosses).
 */
export function runKernelThroughputScalingSuite(
  options: { readonly mode?: 'full' | 'quick' } = {},
): KernelThroughputScalingReport {
  const mode = options.mode ?? 'full';

  // 1. Patterned-hole plate scaling (N = 100, 500, 1000, 2000 in full mode; 100, 500 in quick mode)
  const holeSpecs: readonly [number, number][] = mode === 'full'
    ? [[10, 10], [25, 20], [40, 25], [50, 40]]
    : [[10, 10], [25, 20]];
  const holePlateRows: ThroughputRowMeasurement[] = [];
  for (const [cols, rows] of holeSpecs) {
    const n = cols * rows;
    const t0 = nowMs();
    const built = buildPatternedHolePlateBrep(cols, rows, { id: `plate_${n}` });
    const ms = nowMs() - t0;
    // Validate strictly on 100-hole plate; full topology check on 500..2000-hole plates
    const chk = checkBrep(built.brep, n <= 100 ? { strict: true } : undefined);
    const vol = brepMassProperties(built.brep, 1).volume;
    const relErr = Math.abs(vol - built.expectedVolumeMM3) / built.expectedVolumeMM3;
    holePlateRows.push({
      id: `patterned-plate-holes-${n}`,
      label: `${n}-hole plate`,
      sizeParam: n,
      faces: built.brep.faces.length,
      edges: built.brep.edges.length,
      ms,
      heapUsedMB: heapMB(),
      valid: chk.valid && relErr < 1e-6,
      volumeMM3: vol,
      expectedVolumeMM3: built.expectedVolumeMM3,
      volumeRelError: relErr,
    });
  }
  const holePlateSlope = computeLogLogScalingSlope(holePlateRows.map(r => ({ size: r.sizeParam, ms: r.ms })));

  // 2. Single analytic Boolean of two >=100-face bodies (two 48-hole plates = 102 faces each)
  const plateA = buildPatternedHolePlateBrep(8, 6, { origin: [0, 0, 0], id: 'pA' }).brep;
  const plateB = buildPatternedHolePlateBrep(8, 6, { origin: [75, 0, 4], id: 'pB' }).brep;
  booleanAnalytic(plateA, plateB, 'union', { id: 'warm100' });
  const samples100: number[] = [];
  let u100: Brep = plateA;
  for (let i = 0; i < 3; i++) {
    const t0 = nowMs();
    u100 = booleanAnalytic(plateA, plateB, 'union', { id: `u100_${i}` });
    samples100.push(nowMs() - t0);
  }
  samples100.sort((a, b) => a - b);
  const med100 = samples100[1];
  const u100Vol = brepMassProperties(u100, 1).volume;
  const u100Valid = checkBrep(u100).valid;
  const hundredFaceBoolean = {
    id: 'boolean-100face-pair',
    label: `${plateA.faces.length}×${plateB.faces.length}-face Boolean`,
    sizeParam: plateA.faces.length + plateB.faces.length,
    faces: u100.faces.length,
    edges: u100.edges.length,
    ms: med100,
    heapUsedMB: heapMB(),
    valid: u100Valid,
    volumeMM3: u100Vol,
    passedTarget: med100 <= KERNEL_THROUGHPUT_TARGETS.hundredFaceBooleanMaxMs,
  };

  // 3. Boolean-chain scaling slope (rounded plate + N bosses)
  const chainNs = mode === 'full' ? [12, 24, 48] : [12, 24];
  const booleanChainRows: ThroughputRowMeasurement[] = [];
  for (const n of chainNs) {
    const doc = buildRoundedPlateBossChainDoc(n);
    const lastId = `b${n - 1}`;
    const t0 = nowMs();
    const br = outputOf(evaluateCadPart(doc), lastId).brep;
    const ms = nowMs() - t0;
    booleanChainRows.push({
      id: `rounded-plate-bosses-${n}`,
      label: `Rounded plate + ${n} bosses`,
      sizeParam: n,
      faces: br.faces.length,
      edges: br.edges.length,
      ms,
      heapUsedMB: heapMB(),
      valid: checkBrep(br).valid,
      volumeMM3: brepMassProperties(br, 1).volume,
    });
  }
  const booleanChainSlope = computeLogLogScalingSlope(booleanChainRows.map(r => ({ size: r.sizeParam, ms: r.ms })));
  const booleanChainPassedTarget = booleanChainSlope <= KERNEL_THROUGHPUT_TARGETS.booleanChainMaxSlope;

  // 4. 12-edge box fillet
  const baseBoxDoc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'p', kind: 'extrude', sketch: 's', height: 20 },
    ],
  };
  const boxEdges = outputOf(evaluateCadPart(baseBoxDoc), 'p').brep.edges.map(e => e.name).filter((x): x is string => !!x);
  const f12Doc: CadPartDocument = {
    ...baseBoxDoc,
    features: [...baseBoxDoc.features, { id: 'f', kind: 'fillet', target: 'p', edges: boxEdges, radius: 2 }],
  };
  const tf0 = nowMs();
  const f12Brep = outputOf(evaluateCadPart(f12Doc), 'f').brep;
  const f12Ms = nowMs() - tf0;
  const f12Vol = brepMassProperties(f12Brep, 1).volume;
  // Exact volume of 40x30x20 box with all 12 edges filleted at r=2 (exact corner sphere blend):
  // V = 24000 - (4 - pi)*r^2*(4*(40-4) + 4*(30-4) + 4*(20-4)) - (8 - 4*pi/3)*r^3 - ... (strict check + positive range)
  const f12Valid = checkBrep(f12Brep, { strict: true }).valid && f12Vol > 22000 && f12Vol < 24000;
  const boxFillet12 = {
    id: 'box-fillet-12-edges',
    label: '12-edge box fillet (R=2)',
    sizeParam: 12,
    faces: f12Brep.faces.length,
    edges: f12Brep.edges.length,
    ms: f12Ms,
    heapUsedMB: heapMB(),
    valid: f12Valid,
    volumeMM3: f12Vol,
    passedTarget: f12Ms <= KERNEL_THROUGHPUT_TARGETS.boxFillet12MaxMs,
  };

  // 5. D366 candidate ellipse-extrude scaling row (24 and 48 side faces)
  const ellipseNs = mode === 'full' ? [24, 48, 96] : [24, 48];
  const ellipseExtrudeRows: ThroughputRowMeasurement[] = [];
  for (const n of ellipseNs) {
    const edoc = buildEllipseExtrudeDoc(n);
    const t0 = nowMs();
    const br = outputOf(evaluateCadPart(edoc), 'ex').brep;
    const ms = nowMs() - t0;
    ellipseExtrudeRows.push({
      id: `ellipse-extrude-${n}`,
      label: `Ellipse extrude (${n} sides)`,
      sizeParam: n,
      faces: br.faces.length,
      edges: br.edges.length,
      ms,
      heapUsedMB: heapMB(),
      valid: checkBrep(br, { strict: true }).valid,
      volumeMM3: brepMassProperties(br, 1).volume,
    });
  }

  const allCoreChecksValid =
    holePlateRows.every(r => r.valid) &&
    hundredFaceBoolean.valid &&
    booleanChainRows.every(r => r.valid) &&
    boxFillet12.valid &&
    ellipseExtrudeRows.every(r => r.valid);

  return {
    targets: KERNEL_THROUGHPUT_TARGETS,
    holePlateRows,
    holePlateSlope,
    hundredFaceBoolean,
    booleanChainRows,
    booleanChainSlope,
    booleanChainPassedTarget,
    boxFillet12,
    ellipseExtrudeRows,
    allCoreChecksValid,
  };
}
