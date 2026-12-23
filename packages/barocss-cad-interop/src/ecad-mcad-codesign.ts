export type Point2D = readonly [number, number];

export type EcoDecision = 'accept' | 'reject' | 'pending';

export interface MountingHole2D {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly drillMM: number;
}

export interface BoardKeepout2D {
  readonly id: string;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxHeightMM: number;
  readonly side: 'top' | 'bottom' | 'both';
}

export interface BoardOutlineSpec {
  readonly name: string;
  readonly thicknessMM: number;
  readonly outline: readonly Point2D[];
  readonly holes?: readonly MountingHole2D[];
  readonly keepouts?: readonly BoardKeepout2D[];
}

export interface EcoProposal {
  readonly id: string;
  readonly revision: number;
  readonly board: BoardOutlineSpec;
  readonly decisions: Readonly<Record<string, EcoDecision>>;
}

export interface RigidFlexBendParams {
  readonly foldAngleDeg: number;
  readonly bendRadiusMM: number;
  readonly flexThicknessMM: number;
  readonly copperThicknessUM?: number;
  /** Minimum bend radius multiplier relative to flex thickness (default: 10). */
  readonly minRadiusFactor?: number;
  /** Maximum allowable copper strain percentage (default: 1.5%). */
  readonly maxAllowedStrainPercent?: number;
}

export interface RigidFlexBendResult {
  readonly bendRadiusMM: number;
  readonly minAllowedRadiusMM: number;
  readonly copperStrainPercent: number;
  readonly maxAllowedStrainPercent: number;
  readonly arcLengthMM: number;
  readonly pass: boolean;
}

function fmt(n: number): string {
  return Number.isFinite(n) ? Number(n.toFixed(4)).toString() : '0';
}

function validateBoard(board: BoardOutlineSpec): void {
  if (!board.name || !board.name.trim()) {
    throw new RangeError('board.name must be non-empty');
  }
  if (!Number.isFinite(board.thicknessMM) || !(board.thicknessMM > 0)) {
    throw new RangeError('board.thicknessMM must be finite and positive');
  }
  if (board.outline.length < 3) {
    throw new RangeError('board.outline must contain at least 3 vertices');
  }
  for (let i = 0; i < board.outline.length; i++) {
    const [x, y] = board.outline[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError(`board.outline[${i}] must contain finite coordinates`);
    }
  }
  for (const h of board.holes ?? []) {
    if (!Number.isFinite(h.x) || !Number.isFinite(h.y) || !Number.isFinite(h.drillMM) || !(h.drillMM > 0)) {
      throw new RangeError(`mounting hole "${h.id}" must have finite coordinates and positive drillMM`);
    }
  }
  for (const k of board.keepouts ?? []) {
    if (
      !Number.isFinite(k.minX)
      || !Number.isFinite(k.minY)
      || !Number.isFinite(k.maxX)
      || !Number.isFinite(k.maxY)
      || k.maxX <= k.minX
      || k.maxY <= k.minY
      || !Number.isFinite(k.maxHeightMM)
      || k.maxHeightMM < 0
    ) {
      throw new RangeError(`keepout "${k.id}" must have valid positive bounds and non-negative maxHeightMM`);
    }
  }
}

/**
 * Exports a board outline, drilled mounting holes, and placement keepouts in IDF 3.0 (.emn) format.
 */
export function exportIdfEmnOutline(board: BoardOutlineSpec): string {
  validateBoard(board);
  const lines: string[] = [
    '.HEADER',
    `BOARD_FILE 3.0 "barocss-cad" 2026/12/18.00:00:00 1`,
    `"${board.name}" MM`,
    '.END_HEADER',
    '.BOARD_OUTLINE UNOWNED',
    fmt(board.thicknessMM),
  ];

  for (const [x, y] of board.outline) {
    lines.push(`0 ${fmt(x)} ${fmt(y)} 0`);
  }
  const [fx, fy] = board.outline[0];
  lines.push(`0 ${fmt(fx)} ${fmt(fy)} 0`, '.END_BOARD_OUTLINE');

  if (board.holes && board.holes.length > 0) {
    lines.push('.DRILLED_HOLES');
    for (const h of board.holes) {
      lines.push(`${fmt(h.drillMM)} ${fmt(h.x)} ${fmt(h.y)} NPTH BOARD MTG ECAD`);
    }
    lines.push('.END_DRILLED_HOLES');
  }

  for (const k of board.keepouts ?? []) {
    const sideToken = k.side === 'top' ? 'TOP' : k.side === 'bottom' ? 'BOTTOM' : 'BOTH';
    lines.push(
      '.PLACE_KEEPOUT MCAD',
      `${sideToken} ${fmt(k.maxHeightMM)}`,
      `0 ${fmt(k.minX)} ${fmt(k.minY)} 0`,
      `0 ${fmt(k.maxX)} ${fmt(k.minY)} 0`,
      `0 ${fmt(k.maxX)} ${fmt(k.maxY)} 0`,
      `0 ${fmt(k.minX)} ${fmt(k.maxY)} 0`,
      `0 ${fmt(k.minX)} ${fmt(k.minY)} 0`,
      '.END_PLACE_KEEPOUT',
    );
  }

  return lines.join('\n');
}

/**
 * Generates KiCad S-expression Edge.Cuts segments, NPTH hole markers, and keepout annotations
 * suitable for writing back to a `.kicad_pcb` file.
 */
export function exportKicadEdgeCuts(board: BoardOutlineSpec): string {
  validateBoard(board);
  const lines: string[] = [];
  const n = board.outline.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = board.outline[i];
    const [x2, y2] = board.outline[(i + 1) % n];
    lines.push(
      `  (gr_line (start ${fmt(x1)} ${fmt(y1)}) (end ${fmt(x2)} ${fmt(y2)}) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts"))`,
    );
  }
  for (const h of board.holes ?? []) {
    lines.push(
      `  (footprint "MountingHole:${h.id}" (at ${fmt(h.x)} ${fmt(h.y)}) (pad "" np_thru_hole circle (at 0 0) (size ${fmt(h.drillMM)} ${fmt(h.drillMM)}) (drill ${fmt(h.drillMM)}) (layers "*.Cu" "*.Mask")))`,
    );
  }
  for (const k of board.keepouts ?? []) {
    const layers = k.side === 'top' ? ['F.CrtYd'] : k.side === 'bottom' ? ['B.CrtYd'] : ['F.CrtYd', 'B.CrtYd'];
    for (const layer of layers) {
      lines.push(
        `  (zone (net 0) (net_name "") (layer "${layer}") (name "${k.id}") (keepout (tracks allowed) (vias allowed) (pads not_allowed) (copperpour allowed) (footprints not_allowed)) (polygon (pts (xy ${fmt(k.minX)} ${fmt(k.minY)}) (xy ${fmt(k.maxX)} ${fmt(k.minY)}) (xy ${fmt(k.maxX)} ${fmt(k.maxY)}) (xy ${fmt(k.minX)} ${fmt(k.maxY)}))))`,
      );
    }
  }
  return lines.join('\n');
}

/**
 * Creates an incremental ECO handshake proposal with all items initially marked pending.
 */
export function createEcoProposal(
  id: string,
  revision: number,
  board: BoardOutlineSpec,
): EcoProposal {
  validateBoard(board);
  if (!id || !id.trim()) {
    throw new RangeError('proposal id must be non-empty');
  }
  if (!Number.isInteger(revision) || revision < 1) {
    throw new RangeError('proposal revision must be a positive integer');
  }
  const decisions: Record<string, EcoDecision> = { outline: 'pending' };
  for (const h of board.holes ?? []) decisions[`hole:${h.id}`] = 'pending';
  for (const k of board.keepouts ?? []) decisions[`keepout:${k.id}`] = 'pending';
  return { id, revision, board, decisions };
}

/**
 * Applies accept/reject decisions to an ECO proposal without mutating the original.
 */
export function applyEcoDecisions(
  proposal: EcoProposal,
  updates: Readonly<Record<string, EcoDecision>>,
): EcoProposal {
  const nextDecisions: Record<string, EcoDecision> = { ...proposal.decisions };
  for (const [key, decision] of Object.entries(updates)) {
    if (decision !== 'accept' && decision !== 'reject' && decision !== 'pending') {
      throw new RangeError(`invalid ECO decision "${String(decision)}" for key "${key}"`);
    }
    if (!(key in nextDecisions)) {
      throw new RangeError(`unknown ECO item key "${key}"`);
    }
    nextDecisions[key] = decision;
  }
  return {
    ...proposal,
    decisions: nextDecisions,
  };
}

/**
 * Validates copper-trace bending strain and minimum bend radius for rigid-flex PCB folding.
 */
export function validateRigidFlexBend(params: RigidFlexBendParams): RigidFlexBendResult {
  if (!Number.isFinite(params.foldAngleDeg) || params.foldAngleDeg <= 0 || params.foldAngleDeg > 180) {
    throw new RangeError('foldAngleDeg must be in (0, 180]');
  }
  if (!Number.isFinite(params.bendRadiusMM) || !(params.bendRadiusMM > 0)) {
    throw new RangeError('bendRadiusMM must be finite and positive');
  }
  if (!Number.isFinite(params.flexThicknessMM) || !(params.flexThicknessMM > 0)) {
    throw new RangeError('flexThicknessMM must be finite and positive');
  }
  const copperMM = (params.copperThicknessUM ?? 35) / 1000;
  const minRadiusFactor = params.minRadiusFactor ?? 10;
  const maxAllowedStrainPercent = params.maxAllowedStrainPercent ?? 1.5;

  const minAllowedRadiusMM = params.flexThicknessMM * minRadiusFactor;
  const outerOffset = (params.flexThicknessMM + copperMM) / 2;
  const neutralRadius = params.bendRadiusMM + outerOffset;
  const copperStrainPercent = (outerOffset / neutralRadius) * 100;
  const arcLengthMM = neutralRadius * (params.foldAngleDeg * (Math.PI / 180));

  return {
    bendRadiusMM: params.bendRadiusMM,
    minAllowedRadiusMM,
    copperStrainPercent,
    maxAllowedStrainPercent,
    arcLengthMM,
    pass:
      params.bendRadiusMM >= minAllowedRadiusMM
      && copperStrainPercent <= maxAllowedStrainPercent,
  };
}
