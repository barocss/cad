// #1311 / #1320: Batch Fastener Placement Proposal Preview, Dual-Endpoint Coaxiality Guard,
// Exclusive 1-to-1 Hole Ownership, Revision-Guarded Commit & Atomic Selection.

export interface AssemblyHoleCandidate {
  readonly holeId: string;
  readonly diameterMM: number;
  readonly depthMM: number;
  readonly through: boolean;
  readonly centerMM: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly occupiedByInstanceId?: string;
}

export type FastenerCandidateStatus = 'ready' | 'occupied' | 'ambiguous';

export interface BatchFastenerProposalRow {
  readonly holeId: string;
  readonly status: FastenerCandidateStatus;
  readonly recommendedSpec: string | null;
  readonly recommendedLengthMM: number | null;
  readonly reason: string;
  readonly selectedByDefault: boolean;
}

export interface BatchFastenerPreview {
  readonly rows: readonly BatchFastenerProposalRow[];
  readonly readyCount: number;
  readonly occupiedCount: number;
  readonly ambiguousCount: number;
}

const ISO_CLEARANCE_SIZES: readonly { readonly name: string; readonly minDia: number; readonly maxDia: number; readonly nominalDia: number }[] = [
  { name: 'M2', minDia: 2.1, maxDia: 2.4, nominalDia: 2 },
  { name: 'M2.5', minDia: 2.6, maxDia: 2.9, nominalDia: 2.5 },
  { name: 'M3', minDia: 3.1, maxDia: 3.6, nominalDia: 3 },
  { name: 'M4', minDia: 4.2, maxDia: 4.8, nominalDia: 4 },
  { name: 'M5', minDia: 5.2, maxDia: 5.8, nominalDia: 5 },
  { name: 'M6', minDia: 6.3, maxDia: 7.0, nominalDia: 6 },
  { name: 'M8', minDia: 8.3, maxDia: 9.2, nominalDia: 8 },
];

/**
 * Legacy single-hole batch fastener preview kept for backward compatibility.
 */
export function buildBatchFastenerPreview(holes: readonly AssemblyHoleCandidate[]): BatchFastenerPreview {
  const rows: BatchFastenerProposalRow[] = [];
  let readyCount = 0, occupiedCount = 0, ambiguousCount = 0;

  for (const h of holes) {
    if (h.occupiedByInstanceId) {
      occupiedCount++;
      rows.push({
        holeId: h.holeId,
        status: 'occupied',
        recommendedSpec: null,
        recommendedLengthMM: null,
        reason: `Already occupied by ${h.occupiedByInstanceId}`,
        selectedByDefault: false,
      });
      continue;
    }
    const matches = ISO_CLEARANCE_SIZES.filter(s => h.diameterMM >= s.minDia && h.diameterMM <= s.maxDia);
    if (matches.length !== 1) {
      ambiguousCount++;
      rows.push({
        holeId: h.holeId,
        status: 'ambiguous',
        recommendedSpec: null,
        recommendedLengthMM: null,
        reason: `Hole Ø${h.diameterMM} mm does not uniquely match a standard ISO clearance size`,
        selectedByDefault: false,
      });
      continue;
    }
    readyCount++;
    const lengthMM = Math.max(6, Math.ceil((h.depthMM + (h.through ? 4 : -1)) / 2) * 2);
    rows.push({
      holeId: h.holeId,
      status: 'ready',
      recommendedSpec: `${matches[0].name}x${lengthMM}`,
      recommendedLengthMM: lengthMM,
      reason: `Standard ${matches[0].name} clearance fit`,
      selectedByDefault: true,
    });
  }

  return { rows, readyCount, occupiedCount, ambiguousCount };
}

/**
 * Filters a preview to only user-approved `ready` rows for atomic batch placement.
 */
export function selectApprovedFastenerPlacements(
  preview: BatchFastenerPreview,
  approvedHoleIds: readonly string[],
): readonly BatchFastenerProposalRow[] {
  const wanted = new Set(approvedHoleIds);
  return preview.rows.filter(r => r.status === 'ready' && wanted.has(r.holeId));
}

// ---------------------------------------------------------------------------
// #1311 + #1320: Two-Plate Coaxial Through-Hole Batch Fastener Preview
// ---------------------------------------------------------------------------

export type FastenerVec3 = readonly [number, number, number];

export interface PlateThroughHole {
  readonly holeId: string;
  readonly occurrenceId: string;
  readonly diameterMM: number;
  /** Entry point on the outer seating face of this plate (world mm). */
  readonly entryPointMM: FastenerVec3;
  /** Exit point on the opposite face of this plate (world mm). */
  readonly exitPointMM: FastenerVec3;
  /** Hole axis unit vector. */
  readonly axis: FastenerVec3;
  readonly occupiedByInstanceId?: string;
}

export interface TwoPlateFastenerScope {
  readonly scopeId: string;
  readonly plateAOccurrenceId: string;
  readonly plateBOccurrenceId: string;
  readonly plateAHoles: readonly PlateThroughHole[];
  readonly plateBHoles: readonly PlateThroughHole[];
  /** Revision key of the inspected assembly; commit refuses if document holes changed since preview. */
  readonly sourceRevisionKey: string;
  /** Maximum radial offset allowed at BOTH entry and exit ends of the clamping stack (default 0.05 mm). */
  readonly radialToleranceMM?: number;
  /** Maximum axis tilt allowed across the clamping stack (default 0.02°; catches #1320 0.05° tilt!). */
  readonly angularToleranceDeg?: number;
  /** Search radius to detect nearby misaligned or contested holes (default 2.0 mm). */
  readonly searchRadiusMM?: number;
  /** Washer + nut protrusion length added to clamping grip (default 6 mm). */
  readonly stackExtensionMM?: number;
}

export type TwoPlateFastenerStatus = 'ready' | 'occupied' | 'misaligned' | 'unsupported-spec' | 'ambiguous';

export interface TwoPlateFastenerRow {
  readonly rowId: string;
  readonly plateAOccurrenceId: string;
  readonly plateBOccurrenceId: string;
  readonly holeAId: string;
  readonly holeBId: string | null;
  readonly status: TwoPlateFastenerStatus;
  readonly reason: string;
  readonly recommendedSize: string | null;
  readonly recommendedSpec: string | null;
  readonly recommendedLengthMM: number | null;
  readonly placementOriginMM: FastenerVec3 | null;
  readonly placementAxis: FastenerVec3 | null;
  readonly entryOffsetMM: number | null;
  readonly exitOffsetMM: number | null;
  readonly angleErrorDeg: number | null;
  readonly selectedByDefault: boolean;
}

export interface TwoPlateBatchFastenerPreview {
  readonly scopeId: string;
  readonly sourceRevisionKey: string;
  readonly plateAOccurrenceId: string;
  readonly plateBOccurrenceId: string;
  readonly rows: readonly TwoPlateFastenerRow[];
  readonly readyCount: number;
  readonly occupiedCount: number;
  readonly misalignedCount: number;
  readonly unsupportedSpecCount: number;
  readonly ambiguousCount: number;
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function normalize3(v: FastenerVec3): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function pointToLineDist(p: FastenerVec3, lineOrigin: FastenerVec3, unitDir: readonly [number, number, number]): number {
  const vx = p[0] - lineOrigin[0], vy = p[1] - lineOrigin[1], vz = p[2] - lineOrigin[2];
  const proj = vx * unitDir[0] + vy * unitDir[1] + vz * unitDir[2];
  const rx = vx - proj * unitDir[0], ry = vy - proj * unitDir[1], rz = vz - proj * unitDir[2];
  return Math.hypot(rx, ry, rz);
}

/**
 * Evaluates coaxiality of hole A and hole B at BOTH ends of the actual clamping stack (#1320):
 * - Entry radial offset: distance from hole B's entry to hole A's axis AND hole A's entry to hole B's axis.
 * - Exit radial offset: distance from hole B's exit to hole A's axis AND hole A's exit to hole B's axis.
 * - Axis tilt angle in degrees (catches 0.05° tilt even when entry points coincide at 0 mm!).
 */
function measureDualEndpointAlignment(a: PlateThroughHole, b: PlateThroughHole): {
  readonly entryOffsetMM: number;
  readonly exitOffsetMM: number;
  readonly angleErrorDeg: number;
  readonly clampGripMM: number;
} {
  const ua = normalize3(a.axis);
  const ub = normalize3(b.axis);
  const absDot = Math.min(1, Math.abs(ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2]));
  const angleErrorDeg = (Math.acos(absDot) * 180) / Math.PI;

  const entryOffsetMM = Math.max(
    pointToLineDist(b.entryPointMM, a.entryPointMM, ua),
    pointToLineDist(a.entryPointMM, b.entryPointMM, ub),
  );
  const exitOffsetMM = Math.max(
    pointToLineDist(b.exitPointMM, a.entryPointMM, ua),
    pointToLineDist(a.exitPointMM, b.exitPointMM, ub),
  );
  const pts = [a.entryPointMM, a.exitPointMM, b.entryPointMM, b.exitPointMM];
  const projs = pts.map(p => (p[0] - a.entryPointMM[0]) * ua[0] + (p[1] - a.entryPointMM[1]) * ua[1] + (p[2] - a.entryPointMM[2]) * ua[2]);
  const clampGripMM = Math.max(...projs) - Math.min(...projs);

  return {
    entryOffsetMM: round6(entryOffsetMM),
    exitOffsetMM: round6(exitOffsetMM),
    angleErrorDeg: round6(angleErrorDeg),
    clampGripMM: round6(clampGripMM),
  };
}

function matchIsoClearanceSize(diaMM: number): typeof ISO_CLEARANCE_SIZES[number] | null {
  const matches = ISO_CLEARANCE_SIZES.filter(s => diaMM >= s.minDia && diaMM <= s.maxDia);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Inspects two parallel plates' circular through-holes, verifying coaxiality at BOTH ends of the
 * clamping stack (#1320) and enforcing exclusive 1-to-1 hole ownership (never assigning one hole
 * to two fasteners; marking contested pairings explicitly `ambiguous`).
 */
export function buildTwoPlateBatchFastenerPreview(scope: TwoPlateFastenerScope): TwoPlateBatchFastenerPreview {
  const radialTol = scope.radialToleranceMM ?? 0.05;
  const angularTolDeg = scope.angularToleranceDeg ?? 0.02;
  const searchRadius = scope.searchRadiusMM ?? 2.0;
  const stackExtension = scope.stackExtensionMM ?? 6.0;

  // Step 1: For every hole A, find all candidate partners in plate B within searchRadius at entry OR exit.
  const candidatesByA = new Map<string, { b: PlateThroughHole; align: ReturnType<typeof measureDualEndpointAlignment> }[]>();
  const claimantsByB = new Map<string, string[]>();

  for (const a of scope.plateAHoles) {
    const matches: { b: PlateThroughHole; align: ReturnType<typeof measureDualEndpointAlignment> }[] = [];
    for (const b of scope.plateBHoles) {
      const align = measureDualEndpointAlignment(a, b);
      if (Math.min(align.entryOffsetMM, align.exitOffsetMM) <= searchRadius) {
        matches.push({ b, align });
      }
    }
    matches.sort((x, y) => Math.max(x.align.entryOffsetMM, x.align.exitOffsetMM) - Math.max(y.align.entryOffsetMM, y.align.exitOffsetMM));
    candidatesByA.set(a.holeId, matches);
    for (const m of matches) {
      const list = claimantsByB.get(m.b.holeId) ?? [];
      list.push(a.holeId);
      claimantsByB.set(m.b.holeId, list);
    }
  }

  const rows: TwoPlateFastenerRow[] = [];
  let readyCount = 0;
  let occupiedCount = 0;
  let misalignedCount = 0;
  let unsupportedSpecCount = 0;
  let ambiguousCount = 0;

  for (const a of scope.plateAHoles) {
    const rowId = `${scope.plateAOccurrenceId}:${a.holeId}`;
    const matches = candidatesByA.get(a.holeId) ?? [];

    // Check ambiguous 1-to-many or many-to-1 contention first (exclusive 1-to-1 ownership rule!).
    if (matches.length > 1) {
      ambiguousCount++;
      rows.push({
        rowId,
        plateAOccurrenceId: scope.plateAOccurrenceId,
        plateBOccurrenceId: scope.plateBOccurrenceId,
        holeAId: a.holeId,
        holeBId: matches[0].b.holeId,
        status: 'ambiguous',
        reason: `Ambiguous pairing: hole ${a.holeId} matches ${matches.length} candidate holes in ${scope.plateBOccurrenceId} (${matches.map(m => m.b.holeId).join(', ')}).`,
        recommendedSize: null,
        recommendedSpec: null,
        recommendedLengthMM: null,
        placementOriginMM: null,
        placementAxis: null,
        entryOffsetMM: matches[0].align.entryOffsetMM,
        exitOffsetMM: matches[0].align.exitOffsetMM,
        angleErrorDeg: matches[0].align.angleErrorDeg,
        selectedByDefault: false,
      });
      continue;
    }

    if (matches.length === 1) {
      const claimants = claimantsByB.get(matches[0].b.holeId) ?? [];
      if (claimants.length > 1) {
        ambiguousCount++;
        rows.push({
          rowId,
          plateAOccurrenceId: scope.plateAOccurrenceId,
          plateBOccurrenceId: scope.plateBOccurrenceId,
          holeAId: a.holeId,
          holeBId: matches[0].b.holeId,
          status: 'ambiguous',
          reason: `Ambiguous 1-to-1 ownership: hole ${matches[0].b.holeId} is contested by multiple holes (${claimants.join(', ')}).`,
          recommendedSize: null,
          recommendedSpec: null,
          recommendedLengthMM: null,
          placementOriginMM: null,
          placementAxis: null,
          entryOffsetMM: matches[0].align.entryOffsetMM,
          exitOffsetMM: matches[0].align.exitOffsetMM,
          angleErrorDeg: matches[0].align.angleErrorDeg,
          selectedByDefault: false,
        });
        continue;
      }
    }

    // No matching partner in plate B within search radius -> misaligned / unpaired.
    if (matches.length === 0) {
      misalignedCount++;
      rows.push({
        rowId,
        plateAOccurrenceId: scope.plateAOccurrenceId,
        plateBOccurrenceId: scope.plateBOccurrenceId,
        holeAId: a.holeId,
        holeBId: null,
        status: 'misaligned',
        reason: `No coaxial partner hole found in ${scope.plateBOccurrenceId} within ${searchRadius} mm.`,
        recommendedSize: null,
        recommendedSpec: null,
        recommendedLengthMM: null,
        placementOriginMM: null,
        placementAxis: null,
        entryOffsetMM: null,
        exitOffsetMM: null,
        angleErrorDeg: null,
        selectedByDefault: false,
      });
      continue;
    }

    const { b, align } = matches[0];

    // Dual-endpoint coaxiality & tilt check (#1320): BOTH entry and exit offsets + axis angle must pass!
    if (
      align.entryOffsetMM > radialTol
      || align.exitOffsetMM > radialTol
      || align.angleErrorDeg > angularTolDeg
    ) {
      misalignedCount++;
      rows.push({
        rowId,
        plateAOccurrenceId: scope.plateAOccurrenceId,
        plateBOccurrenceId: scope.plateBOccurrenceId,
        holeAId: a.holeId,
        holeBId: b.holeId,
        status: 'misaligned',
        reason: `Misaligned/tilted across clamping stack (entry ${align.entryOffsetMM} mm, exit ${align.exitOffsetMM} mm, tilt ${align.angleErrorDeg}°; limits ${radialTol} mm / ${angularTolDeg}°).`,
        recommendedSize: null,
        recommendedSpec: null,
        recommendedLengthMM: null,
        placementOriginMM: null,
        placementAxis: null,
        entryOffsetMM: align.entryOffsetMM,
        exitOffsetMM: align.exitOffsetMM,
        angleErrorDeg: align.angleErrorDeg,
        selectedByDefault: false,
      });
      continue;
    }

    // Already occupied by an existing fastener instance on either plate.
    const occupiedBy = a.occupiedByInstanceId ?? b.occupiedByInstanceId;
    if (occupiedBy) {
      occupiedCount++;
      rows.push({
        rowId,
        plateAOccurrenceId: scope.plateAOccurrenceId,
        plateBOccurrenceId: scope.plateBOccurrenceId,
        holeAId: a.holeId,
        holeBId: b.holeId,
        status: 'occupied',
        reason: `Already occupied by fastener instance "${occupiedBy}".`,
        recommendedSize: null,
        recommendedSpec: null,
        recommendedLengthMM: null,
        placementOriginMM: null,
        placementAxis: null,
        entryOffsetMM: align.entryOffsetMM,
        exitOffsetMM: align.exitOffsetMM,
        angleErrorDeg: align.angleErrorDeg,
        selectedByDefault: false,
      });
      continue;
    }

    // Standard ISO clearance spec check on both holes.
    const sizeA = matchIsoClearanceSize(a.diameterMM);
    const sizeB = matchIsoClearanceSize(b.diameterMM);
    if (!sizeA || !sizeB || sizeA.name !== sizeB.name) {
      unsupportedSpecCount++;
      rows.push({
        rowId,
        plateAOccurrenceId: scope.plateAOccurrenceId,
        plateBOccurrenceId: scope.plateBOccurrenceId,
        holeAId: a.holeId,
        holeBId: b.holeId,
        status: 'unsupported-spec',
        reason: `Unsupported hole spec (Ø${a.diameterMM} / Ø${b.diameterMM} mm has no unique matching ISO M-series clearance size).`,
        recommendedSize: null,
        recommendedSpec: null,
        recommendedLengthMM: null,
        placementOriginMM: null,
        placementAxis: null,
        entryOffsetMM: align.entryOffsetMM,
        exitOffsetMM: align.exitOffsetMM,
        angleErrorDeg: align.angleErrorDeg,
        selectedByDefault: false,
      });
      continue;
    }

    // Ready candidate! Deterministic placement origin & axis independent of which other rows are checked/unchecked.
    readyCount++;
    const lengthMM = Math.max(8, Math.ceil((align.clampGripMM + stackExtension) / 2) * 2);
    const axis = normalize3(a.axis);
    rows.push({
      rowId,
      plateAOccurrenceId: scope.plateAOccurrenceId,
      plateBOccurrenceId: scope.plateBOccurrenceId,
      holeAId: a.holeId,
      holeBId: b.holeId,
      status: 'ready',
      reason: `Coaxial ${sizeA.name} through-hole stack (grip ${align.clampGripMM} mm, entry/exit offset ${align.entryOffsetMM}/${align.exitOffsetMM} mm).`,
      recommendedSize: sizeA.name,
      recommendedSpec: `${sizeA.name}x${lengthMM} (Bolt+Washer+Nut)`,
      recommendedLengthMM: lengthMM,
      placementOriginMM: [round6(a.entryPointMM[0]), round6(a.entryPointMM[1]), round6(a.entryPointMM[2])],
      placementAxis: [round6(axis[0]), round6(axis[1]), round6(axis[2])],
      entryOffsetMM: align.entryOffsetMM,
      exitOffsetMM: align.exitOffsetMM,
      angleErrorDeg: align.angleErrorDeg,
      selectedByDefault: true,
    });
  }

  return {
    scopeId: scope.scopeId,
    sourceRevisionKey: scope.sourceRevisionKey,
    plateAOccurrenceId: scope.plateAOccurrenceId,
    plateBOccurrenceId: scope.plateBOccurrenceId,
    rows,
    readyCount,
    occupiedCount,
    misalignedCount,
    unsupportedSpecCount,
    ambiguousCount,
  };
}

/**
 * Selects only user-approved `ready` rows from a two-plate preview without mutating positions or axes of any kept row.
 */
export function selectApprovedTwoPlateFasteners(
  preview: TwoPlateBatchFastenerPreview,
  approvedRowIds: readonly string[],
): readonly TwoPlateFastenerRow[] {
  const wanted = new Set(approvedRowIds);
  return preview.rows.filter(r => r.status === 'ready' && wanted.has(r.rowId));
}
