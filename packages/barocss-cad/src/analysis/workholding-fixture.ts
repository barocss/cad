// #1590: Automated Workholding / 3-2-1 Kinematic Fixture Design & Clamping Deflection Verification

export type FixVec3 = readonly [number, number, number];

export interface FixtureLocatorPin {
  readonly id: string;
  readonly plane: 'primary-z' | 'secondary-y' | 'tertiary-x';
  readonly positionMM: FixVec3;
  readonly normal: FixVec3;
}

export interface FixtureClampSpec {
  readonly id: string;
  readonly positionMM: FixVec3;
  readonly forceN: number;
}

export interface WorkholdingPlanResult {
  readonly locators: readonly FixtureLocatorPin[];
  readonly clamps: readonly FixtureClampSpec[];
  readonly deterministic321: boolean;
  readonly maxClampingDeflectionMM: number;
  readonly withinTolerance: boolean;
}

/**
 * Synthesizes a 3-2-1 kinematic locator scheme (3 primary Z, 2 secondary Y, 1 tertiary X)
 * and top hold-down clamps for a prismatic workpiece, then verifies clamping deflection.
 */
export function synthesize321FixturePlan(
  workpieceBounds: { readonly minMM: FixVec3; readonly maxMM: FixVec3 },
  options: {
    readonly cuttingForceN?: number;
    readonly youngsModulusMPa?: number;
    readonly maxAllowedDeflectionMM?: number;
  } = {},
): WorkholdingPlanResult {
  const [x0, y0, z0] = workpieceBounds.minMM;
  const [x1, y1, z1] = workpieceBounds.maxMM;
  const w = Math.max(1, x1 - x0);
  const d = Math.max(1, y1 - y0);
  const h = Math.max(1, z1 - z0);

  const locators: FixtureLocatorPin[] = [
    // 3 primary datum locators on bottom face (Z = z0)
    { id: 'P1', plane: 'primary-z', positionMM: [x0 + 0.15 * w, y0 + 0.15 * d, z0], normal: [0, 0, 1] },
    { id: 'P2', plane: 'primary-z', positionMM: [x0 + 0.85 * w, y0 + 0.15 * d, z0], normal: [0, 0, 1] },
    { id: 'P3', plane: 'primary-z', positionMM: [x0 + 0.50 * w, y0 + 0.85 * d, z0], normal: [0, 0, 1] },
    // 2 secondary datum locators on back face (Y = y0)
    { id: 'S1', plane: 'secondary-y', positionMM: [x0 + 0.20 * w, y0, z0 + 0.5 * h], normal: [0, 1, 0] },
    { id: 'S2', plane: 'secondary-y', positionMM: [x0 + 0.80 * w, y0, z0 + 0.5 * h], normal: [0, 1, 0] },
    // 1 tertiary datum locator on left face (X = x0)
    { id: 'T1', plane: 'tertiary-x', positionMM: [x0, y0 + 0.50 * d, z0 + 0.5 * h], normal: [1, 0, 0] },
  ];

  const fCut = options.cuttingForceN ?? 250;
  const clampForcePerClamp = Math.round(fCut * 1.5); // 3x safety factor split across 2 clamps
  const clamps: FixtureClampSpec[] = [
    { id: 'C1', positionMM: [x0 + 0.25 * w, y0 + 0.50 * d, z1], forceN: clampForcePerClamp },
    { id: 'C2', positionMM: [x0 + 0.75 * w, y0 + 0.50 * d, z1], forceN: clampForcePerClamp },
  ];

  // Simply-supported span beam clamping deflection estimate: delta = F * L^3 / (48 * E * I)
  const E = options.youngsModulusMPa ?? 69_000; // Al 6061 (N/mm^2)
  const I = (d * h * h * h) / 12;
  const L = 0.7 * w;
  const maxDefl = (clampForcePerClamp * L * L * L) / (48 * E * Math.max(1e-6, I));
  const tol = options.maxAllowedDeflectionMM ?? 0.02;

  return {
    locators,
    clamps,
    deterministic321: locators.length === 6,
    maxClampingDeflectionMM: Math.round(maxDefl * 1e6) / 1e6,
    withinTolerance: maxDefl <= tol,
  };
}
