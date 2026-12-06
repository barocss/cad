// #1311: Batch Fastener Placement Proposal Preview & Atomic Multi-Hole Commit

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

const ISO_CLEARANCE_SIZES: readonly { readonly name: string; readonly minDia: number; readonly maxDia: number }[] = [
  { name: 'M2', minDia: 2.1, maxDia: 2.4 },
  { name: 'M2.5', minDia: 2.6, maxDia: 2.9 },
  { name: 'M3', minDia: 3.1, maxDia: 3.6 },
  { name: 'M4', minDia: 4.2, maxDia: 4.8 },
  { name: 'M5', minDia: 5.2, maxDia: 5.8 },
  { name: 'M6', minDia: 6.3, maxDia: 7.0 },
  { name: 'M8', minDia: 8.3, maxDia: 9.2 },
];

/**
 * Inspects all candidate holes in an assembly scope, classifying each as `ready`, `occupied`,
 * or `ambiguous` so the user can review and commit approved fastener placements in one batch.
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
