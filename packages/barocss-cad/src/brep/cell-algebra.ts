// V-E-F-B mixed-dimension cell model and Promote/Extract/Reverse-Edit/Heal operator algebra (#3593).
// Layer 0 (@barocss/cad) owns the cell dimension rules and operator contracts; @barocss/cad-model
// commands route selection-first actions through this interface.

export const CELL_ALGEBRA_SCHEMA = 'barocss-cell-algebra-v1' as const;

export const CELL_KINDS = ['point', 'wire', 'sheet', 'solid'] as const;
export type CellKind = (typeof CELL_KINDS)[number];

export type CellDimension = 0 | 1 | 2 | 3;

export const CELL_KIND_DIMENSION: Readonly<Record<CellKind, CellDimension>> = Object.freeze({
  point: 0,
  wire: 1,
  sheet: 2,
  solid: 3,
});

export const CELL_OPERATOR_KINDS = ['promote', 'extract', 'reverse-edit', 'heal'] as const;
export type CellOperatorKind = (typeof CELL_OPERATOR_KINDS)[number];

export interface CellRoundTripPolicy {
  readonly kind: CellKind;
  readonly dimension: CellDimension;
  readonly checkBrep: 'coordinates-only' | 'edge-continuity' | 'open-shell' | 'closed-manifold';
  readonly tessellation: 'point-cloud' | 'polyline' | 'open-mesh' | 'watertight-mesh';
  readonly stepEntity: string;
  readonly requireWatertight: boolean;
}

export const CELL_ROUNDTRIP_POLICIES: Readonly<Record<CellKind, CellRoundTripPolicy>> = Object.freeze({
  point: {
    kind: 'point',
    dimension: 0,
    checkBrep: 'coordinates-only',
    tessellation: 'point-cloud',
    stepEntity: 'CARTESIAN_POINT',
    requireWatertight: false,
  },
  wire: {
    kind: 'wire',
    dimension: 1,
    checkBrep: 'edge-continuity',
    tessellation: 'polyline',
    stepEntity: 'EDGE_CURVE',
    requireWatertight: false,
  },
  sheet: {
    kind: 'sheet',
    dimension: 2,
    checkBrep: 'open-shell',
    tessellation: 'open-mesh',
    stepEntity: 'SHELL_BASED_SURFACE_MODEL',
    requireWatertight: false,
  },
  solid: {
    kind: 'solid',
    dimension: 3,
    checkBrep: 'closed-manifold',
    tessellation: 'watertight-mesh',
    stepEntity: 'MANIFOLD_SOLID_BREP',
    requireWatertight: true,
  },
});

export interface MixedCell {
  readonly id: string;
  readonly kind: CellKind;
  readonly dimension: CellDimension;
  readonly layer: 'kernel';
  readonly lineage: readonly string[];
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export type CellOperatorErrorCode =
  | 'EMPTY_SELECTION'
  | 'INVALID_DIMENSION_TRANSITION'
  | 'INVALID_TARGET_ID'
  | 'INVALID_TOLERANCE';

export interface CellOperatorFailure {
  readonly ok: false;
  readonly operator: CellOperatorKind;
  readonly code: CellOperatorErrorCode;
  readonly message: string;
}

export interface CellOperatorSuccess {
  readonly ok: true;
  readonly schema: typeof CELL_ALGEBRA_SCHEMA;
  readonly operator: CellOperatorKind;
  readonly output: MixedCell;
  readonly actions: readonly string[];
}

export type CellOperatorResult = CellOperatorSuccess | CellOperatorFailure;

export interface PromoteRequest {
  readonly sources: readonly MixedCell[];
  readonly targetKind: CellKind;
  readonly targetId: string;
  readonly method: string;
}

export interface ExtractRequest {
  readonly sources: readonly MixedCell[];
  readonly targetKind: CellKind;
  readonly targetId: string;
  readonly selector: string;
}

export interface ReverseEditRequest {
  readonly target: MixedCell;
  readonly editKind: string;
  readonly targetId: string;
}

export interface HealRequest {
  readonly target: MixedCell;
  readonly targetId: string;
  readonly toleranceMM: number;
  readonly actions?: readonly string[];
}

export interface CellOperatorAlgebra {
  promote(req: PromoteRequest): CellOperatorResult;
  extract(req: ExtractRequest): CellOperatorResult;
  reverseEdit(req: ReverseEditRequest): CellOperatorResult;
  heal(req: HealRequest): CellOperatorResult;
}

export function getCellPolicy(kind: CellKind): CellRoundTripPolicy {
  return CELL_ROUNDTRIP_POLICIES[kind];
}

export function createMixedCell(
  id: string,
  kind: CellKind,
  lineage: readonly string[] = [],
  metadata?: Readonly<Record<string, string | number | boolean>>,
): MixedCell {
  return {
    id,
    kind,
    dimension: CELL_KIND_DIMENSION[kind],
    layer: 'kernel',
    lineage: Array.from(new Set(lineage)),
    ...(metadata ? { metadata } : {}),
  };
}

function fail(
  operator: CellOperatorKind,
  code: CellOperatorErrorCode,
  message: string,
): CellOperatorFailure {
  return { ok: false, operator, code, message };
}

function ok(
  operator: CellOperatorKind,
  output: MixedCell,
  actions: readonly string[],
): CellOperatorSuccess {
  return {
    ok: true,
    schema: CELL_ALGEBRA_SCHEMA,
    operator,
    output,
    actions,
  };
}

export function createDefaultCellAlgebra(): CellOperatorAlgebra {
  return {
    promote(req) {
      if (req.sources.length === 0) {
        return fail('promote', 'EMPTY_SELECTION', 'Promote requires at least one source cell.');
      }
      if (!req.targetId.trim()) {
        return fail('promote', 'INVALID_TARGET_ID', 'Promote targetId must be non-empty.');
      }
      const maxSourceDim = Math.max(...req.sources.map((s) => s.dimension));
      const targetDim = CELL_KIND_DIMENSION[req.targetKind];
      if (targetDim <= maxSourceDim) {
        return fail(
          'promote',
          'INVALID_DIMENSION_TRANSITION',
          `Cannot promote from dimension ${maxSourceDim} to ${targetDim} (${req.targetKind}).`,
        );
      }
      const lineage = req.sources.flatMap((s) => [s.id, ...s.lineage]);
      return ok(
        'promote',
        createMixedCell(req.targetId, req.targetKind, lineage, { method: req.method }),
        [`promote:${maxSourceDim}D->${targetDim}D:${req.method}`],
      );
    },

    extract(req) {
      if (req.sources.length === 0) {
        return fail('extract', 'EMPTY_SELECTION', 'Extract requires at least one source cell.');
      }
      if (!req.targetId.trim()) {
        return fail('extract', 'INVALID_TARGET_ID', 'Extract targetId must be non-empty.');
      }
      const minSourceDim = Math.min(...req.sources.map((s) => s.dimension));
      const targetDim = CELL_KIND_DIMENSION[req.targetKind];
      if (targetDim >= minSourceDim) {
        return fail(
          'extract',
          'INVALID_DIMENSION_TRANSITION',
          `Cannot extract from dimension ${minSourceDim} to ${targetDim} (${req.targetKind}).`,
        );
      }
      const lineage = req.sources.flatMap((s) => [s.id, ...s.lineage]);
      return ok(
        'extract',
        createMixedCell(req.targetId, req.targetKind, lineage, { selector: req.selector }),
        [`extract:${minSourceDim}D->${targetDim}D:${req.selector}`],
      );
    },

    reverseEdit(req) {
      if (!req.targetId.trim()) {
        return fail('reverse-edit', 'INVALID_TARGET_ID', 'Reverse-edit targetId must be non-empty.');
      }
      const lineage = [req.target.id, ...req.target.lineage];
      return ok(
        'reverse-edit',
        createMixedCell(req.targetId, req.target.kind, lineage, {
          reversedEdit: req.editKind,
        }),
        [`reverse-edit:${req.editKind}`],
      );
    },

    heal(req) {
      if (!req.targetId.trim()) {
        return fail('heal', 'INVALID_TARGET_ID', 'Heal targetId must be non-empty.');
      }
      if (!Number.isFinite(req.toleranceMM) || req.toleranceMM <= 0) {
        return fail('heal', 'INVALID_TOLERANCE', 'Heal toleranceMM must be finite and > 0.');
      }
      const applied = req.actions && req.actions.length > 0
        ? req.actions
        : ['sew-gaps', 'orient-normals'];
      const lineage = [req.target.id, ...req.target.lineage];
      return ok(
        'heal',
        createMixedCell(req.targetId, req.target.kind, lineage, {
          healed: true,
          toleranceMM: req.toleranceMM,
        }),
        applied,
      );
    },
  };
}
