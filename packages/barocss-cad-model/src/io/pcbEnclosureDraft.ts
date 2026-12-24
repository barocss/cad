/**
 * Parametric PCB → Enclosure Tray Draft Generator (`@barocss/cad-model/io/pcbEnclosureDraft`).
 *
 * Generates an editable parametric `StudioDoc` tray enclosure from PCB outline, mounting holes,
 * and panel connector definitions, paired with a matching `PcbEnclosureFitSpec` (`version: 1`).
 *
 * Features generated:
 * - Outer tray box with inner cavity cutout (`wallThicknessMM`, `floorThicknessMM`, `boardClearanceMM`).
 * - Cylindrical mounting standoffs aligned to each mounting hole XY center with matching bores.
 * - Side-wall panel cutouts for each connector `refdes` along its board edge (`+X`/`-X`/`+Y`/`-Y`).
 * - Optional automatic read-only fit validation via `checkPcbEnclosureFit`.
 */
import { emptyDoc, type ModelNode, type StudioDoc } from '../doc/types';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import {
  checkPcbEnclosureFit,
  type ConnectorInsertionAxis,
  type EnclosureConnectorPortExpectation,
  type EnclosureMountingFitExpectation,
  type PcbEnclosureFitReport,
  type PcbEnclosureFitSpec,
} from './pcbEnclosureFit';
import type { PcbStepManifest } from './pcbStepCheck';

export interface PcbMountingHoleInput {
  readonly id: string;
  readonly xMM: number;
  readonly yMM: number;
  readonly diameterMM: number;
  readonly standoffOuterDiameterMM?: number;
  readonly boreClearanceMM?: number;
}

export interface PcbConnectorPortInput {
  readonly id?: string;
  readonly refdes: string;
  readonly edge: ConnectorInsertionAxis;
  /** Center along the edge axis: world X for `+Y`/`-Y`, world Y for `+X`/`-X`. */
  readonly centerAlongEdgeMM: number;
  /** Vertical center above the PCB top surface (mm). Defaults to `heightMM / 2`. */
  readonly centerZOffsetMM?: number;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly cutoutMarginMM?: number;
  readonly minPortMarginUVMM?: readonly [number, number];
}

export interface PcbEnclosureBoardInput {
  readonly widthMM: number;
  readonly depthMM: number;
  readonly thicknessMM: number;
  /** Bottom-left-lower corner of the PCB in XY before standoff seating offset (default `[0, 0, 0]`). */
  readonly originMM?: readonly [number, number, number];
  readonly targetName?: string;
}

export interface PcbEnclosureDraftInput {
  readonly id: string;
  readonly name: string;
  readonly board: PcbEnclosureBoardInput;
  readonly mountingHoles: readonly PcbMountingHoleInput[];
  readonly connectorPorts: readonly PcbConnectorPortInput[];
  readonly tallestComponentHeightMM?: number;
  readonly tallestComponentRefdes?: string;
  /** Tallest component height on the bottom (`B.Cu`) side of the PCB (mm). Ensures standoff height >= this + bottomComponentClearanceMM. */
  readonly tallestBottomComponentHeightMM?: number;
}

export interface PcbEnclosureDraftOptions {
  readonly wallThicknessMM?: number;
  readonly floorThicknessMM?: number;
  readonly boardClearanceMM?: number;
  readonly standoffHeightMM?: number;
  readonly standoffOuterDiameterMM?: number;
  readonly standoffBoreClearanceMM?: number;
  readonly lidClearanceMM?: number;
  readonly extraCavityHeightMM?: number;
  readonly cutoutMarginMM?: number;
  readonly minTopRimThicknessMM?: number;
  readonly bottomComponentClearanceMM?: number;
  readonly toleranceMM?: number;
  readonly enclosureBaseTargetName?: string;
  readonly enclosureLidTargetName?: string;
}

export interface StandoffDraftSummary {
  readonly id: string;
  readonly centerMM: readonly [number, number];
  readonly outerDiameterMM: number;
  readonly boreDiameterMM: number;
  readonly heightMM: number;
  readonly baseZMM: number;
  readonly topZMM: number;
}

export interface CutoutDraftSummary {
  readonly id: string;
  readonly refdes: string;
  readonly edge: ConnectorInsertionAxis;
  readonly wallSpanMM: readonly [number, number];
  readonly openingCenterUVMM: readonly [number, number];
  readonly openingSizeUVMM: readonly [number, number];
  readonly cutoutBoxMinMM: readonly [number, number, number];
  readonly cutoutBoxMaxMM: readonly [number, number, number];
}

export interface TrayDimensionsMM {
  readonly outerMinMM: readonly [number, number, number];
  readonly outerMaxMM: readonly [number, number, number];
  readonly outerSizeMM: readonly [number, number, number];
  readonly innerMinMM: readonly [number, number, number];
  readonly innerMaxMM: readonly [number, number, number];
  readonly innerSizeMM: readonly [number, number, number];
  readonly floorThicknessMM: number;
  readonly wallThicknessMM: number;
  readonly standoffTopZMM: number;
  readonly lidInnerZMM: number;
}

export interface PcbEnclosureDraftResult {
  readonly doc: StudioDoc;
  readonly fitSpec: PcbEnclosureFitSpec;
  readonly trayDimensionsMM: TrayDimensionsMM;
  readonly standoffs: readonly StandoffDraftSummary[];
  readonly cutouts: readonly CutoutDraftSummary[];
  readonly warnings: readonly string[];
}

export interface PcbEnclosureDraftFitResult extends PcbEnclosureDraftResult {
  readonly fitReport: PcbEnclosureFitReport;
}


class SolidDocBuilder {
  private readonly nodes: ModelNode[] = [];
  private current = -1;
  private readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  private push(node: Record<string, unknown>): number {
    const idx = this.nodes.length;
    this.nodes.push({ ...node, id: `n${idx}` } as ModelNode);
    return idx;
  }

  private addBox(w: number, d: number, h: number, x: number, y: number, z: number): number {
    const sk = this.push({ kind: 'sketch', profile: 'rectangle', min: [x, y], max: [x + w, y + d] });
    return this.push({
      kind: 'extrude',
      sketch: sk,
      height: h,
      ...(z !== 0 ? { from: z } : {}),
      made: { command: 'box', values: { w, d, h, x, y, z } },
    });
  }

  private addCylinder(r: number, h: number, x: number, y: number, z: number): number {
    const sk = this.push({ kind: 'sketch', profile: 'circle', center: [x, y], radius: r });
    return this.push({
      kind: 'extrude',
      sketch: sk,
      height: h,
      ...(z !== 0 ? { from: z } : {}),
      made: { command: 'cylinder', values: { r, h, x, y, z } },
    });
  }

  box(o: { w: number; d: number; h: number; x: number; y: number; z: number }): this {
    this.current = this.addBox(o.w, o.d, o.h, o.x, o.y, o.z);
    return this;
  }

  subtractBox(o: { w: number; d: number; h: number; x: number; y: number; z: number }): this {
    const tool = this.addBox(o.w, o.d, o.h, o.x, o.y, o.z);
    this.current = this.push({
      kind: 'difference',
      parent: { node: this.current, side: 'solid' },
      tool: { node: tool, side: 'solid' },
    });
    return this;
  }

  unionBox(o: { w: number; d: number; h: number; x: number; y: number; z: number }): this {
    const tool = this.addBox(o.w, o.d, o.h, o.x, o.y, o.z);
    this.current = this.push({
      kind: 'union',
      left: { node: this.current, side: 'solid' },
      right: { node: tool, side: 'solid' },
    });
    return this;
  }

  unionCylinder(o: { r: number; h: number; x: number; y: number; z: number }): this {
    const tool = this.addCylinder(o.r, o.h, o.x, o.y, o.z);
    this.current = this.push({
      kind: 'union',
      left: { node: this.current, side: 'solid' },
      right: { node: tool, side: 'solid' },
    });
    return this;
  }

  subtractCylinder(o: { r: number; h: number; x: number; y: number; z: number }): this {
    const tool = this.addCylinder(o.r, o.h, o.x, o.y, o.z);
    this.current = this.push({
      kind: 'difference',
      parent: { node: this.current, side: 'solid' },
      tool: { node: tool, side: 'solid' },
    });
    return this;
  }

  get doc(): StudioDoc {
    const base = emptyDoc();
    return {
      ...base,
      nodes: this.nodes,
      outputs: this.current >= 0 ? { [`b${this.current}`]: { node: this.current, side: 'solid' } } : {},
      nextId: this.nodes.length,
    };
  }
}

const DEFAULTS = {
  wallThicknessMM: 2.5,
  floorThicknessMM: 2.5,
  boardClearanceMM: 1.0,
  standoffHeightMM: 4.0,
  standoffBoreClearanceMM: 0.0,
  lidClearanceMM: 2.0,
  extraCavityHeightMM: 2.0,
  cutoutMarginMM: 0.5,
  toleranceMM: 0.15,
  enclosureBaseTargetName: 'Enclosure_Base',
  enclosureLidTargetName: 'Enclosure_Lid',
  boardTargetName: 'PCB_Board',
} as const;

const requirePositiveFinite = (value: number, label: string): number => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive finite number (got ${value})`);
  }
  return value;
};

const requireNonNegativeFinite = (value: number, label: string): number => {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number (got ${value})`);
  }
  return value;
};

const requireFinite = (value: number, label: string): number => {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number (got ${value})`);
  }
  return value;
};

/** Determines the nearest board edge (`+X`, `-X`, `+Y`, `-Y`) for a point in board XY coordinates. */
export function inferNearestBoardEdge(
  board: Pick<PcbEnclosureBoardInput, 'widthMM' | 'depthMM' | 'originMM'>,
  pointXY: readonly [number, number],
): ConnectorInsertionAxis {
  const ox = board.originMM?.[0] ?? 0;
  const oy = board.originMM?.[1] ?? 0;
  const dLeft = Math.abs(pointXY[0] - ox);
  const dRight = Math.abs(ox + board.widthMM - pointXY[0]);
  const dBottom = Math.abs(pointXY[1] - oy);
  const dTop = Math.abs(oy + board.depthMM - pointXY[1]);
  const candidates: readonly [ConnectorInsertionAxis, number][] = [
    ['-X', dLeft],
    ['+X', dRight],
    ['-Y', dBottom],
    ['+Y', dTop],
  ];
  let best = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (candidates[i][1] < best[1]) best = candidates[i];
  }
  return best[0];
}

/**
 * Generates a parametric enclosure tray `StudioDoc` and paired `PcbEnclosureFitSpec`
 * from PCB board geometry, mounting holes, and connector ports.
 */
export function generatePcbEnclosureDraft(
  input: PcbEnclosureDraftInput,
  options: PcbEnclosureDraftOptions = {},
): PcbEnclosureDraftResult {
  if (!input.id.trim()) throw new Error('input.id must be non-empty');
  if (!input.name.trim()) throw new Error('input.name must be non-empty');

  const boardW = requirePositiveFinite(input.board.widthMM, 'board.widthMM');
  const boardD = requirePositiveFinite(input.board.depthMM, 'board.depthMM');
  const boardT = requirePositiveFinite(input.board.thicknessMM, 'board.thicknessMM');
  const boardOx = requireFinite(input.board.originMM?.[0] ?? 0, 'board.originMM[0]');
  const boardOy = requireFinite(input.board.originMM?.[1] ?? 0, 'board.originMM[1]');
  const boardTargetName = input.board.targetName?.trim() || DEFAULTS.boardTargetName;

  const wallT = requirePositiveFinite(options.wallThicknessMM ?? DEFAULTS.wallThicknessMM, 'wallThicknessMM');
  const floorT = requirePositiveFinite(options.floorThicknessMM ?? DEFAULTS.floorThicknessMM, 'floorThicknessMM');
  const boardClearance = requireNonNegativeFinite(options.boardClearanceMM ?? DEFAULTS.boardClearanceMM, 'boardClearanceMM');
  const requestedStandoffH = requirePositiveFinite(options.standoffHeightMM ?? DEFAULTS.standoffHeightMM, 'standoffHeightMM');
  const tallestBottomH = requireNonNegativeFinite(
    input.tallestBottomComponentHeightMM ?? 0,
    'tallestBottomComponentHeightMM',
  );
  const bottomClearance = requireNonNegativeFinite(
    options.bottomComponentClearanceMM ?? 1.0,
    'bottomComponentClearanceMM',
  );
  const standoffH = Math.max(requestedStandoffH, tallestBottomH > 0 ? tallestBottomH + bottomClearance : 0);
  const defaultBoreClearance = requireNonNegativeFinite(
    options.standoffBoreClearanceMM ?? DEFAULTS.standoffBoreClearanceMM,
    'standoffBoreClearanceMM',
  );
  const lidClearance = requireNonNegativeFinite(options.lidClearanceMM ?? DEFAULTS.lidClearanceMM, 'lidClearanceMM');
  const extraCavityH = requireNonNegativeFinite(
    options.extraCavityHeightMM ?? DEFAULTS.extraCavityHeightMM,
    'extraCavityHeightMM',
  );
  const defaultCutoutMargin = requireNonNegativeFinite(options.cutoutMarginMM ?? DEFAULTS.cutoutMarginMM, 'cutoutMarginMM');
  const minTopRim = requireNonNegativeFinite(
    options.minTopRimThicknessMM ?? Math.max(wallT, 2.0),
    'minTopRimThicknessMM',
  );
  const toleranceMM = requirePositiveFinite(options.toleranceMM ?? DEFAULTS.toleranceMM, 'toleranceMM');
  const baseTargetName = options.enclosureBaseTargetName?.trim() || DEFAULTS.enclosureBaseTargetName;
  const lidTargetName = options.enclosureLidTargetName?.trim() || DEFAULTS.enclosureLidTargetName;

  const tallestH = requireNonNegativeFinite(input.tallestComponentHeightMM ?? 6.0, 'tallestComponentHeightMM');
  const standoffTopZ = floorT + standoffH;
  const boardTopZ = standoffTopZ + boardT;

  let maxPortVMax = -Infinity;
  for (const port of input.connectorPorts) {
    const portId = port.id?.trim() || `PORT_${port.refdes.trim()}`;
    const portH = requirePositiveFinite(port.heightMM, `port ${portId} heightMM`);
    const margin = requireNonNegativeFinite(port.cutoutMarginMM ?? defaultCutoutMargin, `port ${portId} cutoutMarginMM`);
    const zOffset = requireFinite(port.centerZOffsetMM ?? portH / 2, `port ${portId} centerZOffsetMM`);
    const vMax = boardTopZ + zOffset + (portH + 2 * margin) / 2;
    if (vMax > maxPortVMax) maxPortVMax = vMax;
  }
  const minOuterHForPorts = Number.isFinite(maxPortVMax) ? maxPortVMax + minTopRim : 0;
  const lidInnerZ = Math.max(boardTopZ + tallestH + lidClearance, minOuterHForPorts);
  const outerH = lidInnerZ + extraCavityH;

  const innerMinX = boardOx - boardClearance;
  const innerMinY = boardOy - boardClearance;
  const innerMaxX = boardOx + boardW + boardClearance;
  const innerMaxY = boardOy + boardD + boardClearance;

  const outerMinX = innerMinX - wallT;
  const outerMinY = innerMinY - wallT;
  const outerMaxX = innerMaxX + wallT;
  const outerMaxY = innerMaxY + wallT;

  const outerW = outerMaxX - outerMinX;
  const outerD = outerMaxY - outerMinY;
  const innerW = innerMaxX - innerMinX;
  const innerD = innerMaxY - innerMinY;

  const warnings: string[] = [];

  // 1. Base tray outer solid minus inner cavity
  const tray = new SolidDocBuilder(baseTargetName)
    .box({ w: outerW, d: outerD, h: outerH, x: outerMinX, y: outerMinY, z: 0 })
    .subtractBox({
      w: innerW,
      d: innerD,
      h: outerH - floorT + 1,
      x: innerMinX,
      y: innerMinY,
      z: floorT,
    });

  // 2. Mounting standoffs & bores
  const standoffs: StandoffDraftSummary[] = [];
  const fitHoles: EnclosureMountingFitExpectation[] = [];
  const seenHoleIds = new Set<string>();

  for (const hole of input.mountingHoles) {
    if (!hole.id.trim()) throw new Error('mounting hole id must be non-empty');
    if (seenHoleIds.has(hole.id)) throw new Error(`duplicate mounting hole id: ${hole.id}`);
    seenHoleIds.add(hole.id);

    const cx = requireFinite(hole.xMM, `hole ${hole.id} xMM`);
    const cy = requireFinite(hole.yMM, `hole ${hole.id} yMM`);
    const holeDia = requirePositiveFinite(hole.diameterMM, `hole ${hole.id} diameterMM`);
    const boreClearance = requireNonNegativeFinite(hole.boreClearanceMM ?? defaultBoreClearance, `hole ${hole.id} boreClearanceMM`);
    const boreDia = holeDia + boreClearance;
    const outerDia = requirePositiveFinite(
      hole.standoffOuterDiameterMM ?? options.standoffOuterDiameterMM ?? Math.max(boreDia + 2.8, 6.0),
      `hole ${hole.id} standoffOuterDiameterMM`,
    );

    if (outerDia <= boreDia) {
      throw new Error(`hole ${hole.id} standoffOuterDiameterMM (${outerDia}) must exceed boreDiameterMM (${boreDia})`);
    }
    if (
      cx - outerDia / 2 < innerMinX || cx + outerDia / 2 > innerMaxX ||
      cy - outerDia / 2 < innerMinY || cy + outerDia / 2 > innerMaxY
    ) {
      warnings.push(`Standoff ${hole.id} approaches or intersects inner cavity wall.`);
    }

    tray
      .unionCylinder({ r: outerDia / 2, h: standoffH, x: cx, y: cy, z: floorT })
      .subtractCylinder({ r: boreDia / 2, h: standoffH + 1, x: cx, y: cy, z: floorT });

    standoffs.push({
      id: hole.id,
      centerMM: [cx, cy],
      outerDiameterMM: outerDia,
      boreDiameterMM: boreDia,
      heightMM: standoffH,
      baseZMM: floorT,
      topZMM: standoffTopZ,
    });

    fitHoles.push({
      id: hole.id,
      enclosureDatumCenterMM: [cx, cy],
      expectedBoardDiameterMM: holeDia,
      expectedEnclosureBoreDiameterMM: boreDia,
      expectedStandoffOuterDiameterMM: outerDia,
      toleranceMM,
    });
  }

  // 3. Connector panel cutouts along board edges
  const cutouts: CutoutDraftSummary[] = [];
  const fitPorts: EnclosureConnectorPortExpectation[] = [];
  const seenPortIds = new Set<string>();
  const wallOvershoot = 0.5;

  for (const port of input.connectorPorts) {
    if (!port.refdes.trim()) throw new Error('connector port refdes must be non-empty');
    const portId = port.id?.trim() || `PORT_${port.refdes.trim()}`;
    if (seenPortIds.has(portId)) throw new Error(`duplicate connector port id: ${portId}`);
    seenPortIds.add(portId);

    const widthMM = requirePositiveFinite(port.widthMM, `port ${portId} widthMM`);
    const heightMM = requirePositiveFinite(port.heightMM, `port ${portId} heightMM`);
    const margin = requireNonNegativeFinite(port.cutoutMarginMM ?? defaultCutoutMargin, `port ${portId} cutoutMarginMM`);
    const centerU = requireFinite(port.centerAlongEdgeMM, `port ${portId} centerAlongEdgeMM`);
    const zOffset = requireFinite(port.centerZOffsetMM ?? heightMM / 2, `port ${portId} centerZOffsetMM`);
    const centerV = boardTopZ + zOffset;

    const openW = widthMM + 2 * margin;
    const openH = heightMM + 2 * margin;
    const uMin = centerU - openW / 2;
    const uMax = centerU + openW / 2;
    const vMin = centerV - openH / 2;
    const vMax = centerV + openH / 2;

    if (vMin < floorT) {
      warnings.push(`Cutout ${portId} (${port.refdes}) extends below tray floor Z=${floorT.toFixed(2)} mm.`);
    }
    if (vMax > outerH) {
      warnings.push(`Cutout ${portId} (${port.refdes}) extends above tray rim Z=${outerH.toFixed(2)} mm.`);
    }

    let boxMin: [number, number, number];
    let boxMax: [number, number, number];
    let wallSpan: [number, number];

    switch (port.edge) {
      case '-Y':
        wallSpan = [outerMinY, innerMinY];
        boxMin = [uMin, outerMinY - wallOvershoot, vMin];
        boxMax = [uMax, innerMinY + wallOvershoot, vMax];
        break;
      case '+Y':
        wallSpan = [innerMaxY, outerMaxY];
        boxMin = [uMin, innerMaxY - wallOvershoot, vMin];
        boxMax = [uMax, outerMaxY + wallOvershoot, vMax];
        break;
      case '-X':
        wallSpan = [outerMinX, innerMinX];
        boxMin = [outerMinX - wallOvershoot, uMin, vMin];
        boxMax = [innerMinX + wallOvershoot, uMax, vMax];
        break;
      case '+X':
        wallSpan = [innerMaxX, outerMaxX];
        boxMin = [innerMaxX - wallOvershoot, uMin, vMin];
        boxMax = [outerMaxX + wallOvershoot, uMax, vMax];
        break;
    }

    tray.subtractBox({
      w: boxMax[0] - boxMin[0],
      d: boxMax[1] - boxMin[1],
      h: boxMax[2] - boxMin[2],
      x: boxMin[0],
      y: boxMin[1],
      z: boxMin[2],
    });

    cutouts.push({
      id: portId,
      refdes: port.refdes,
      edge: port.edge,
      wallSpanMM: wallSpan,
      openingCenterUVMM: [centerU, centerV],
      openingSizeUVMM: [openW, openH],
      cutoutBoxMinMM: boxMin,
      cutoutBoxMaxMM: boxMax,
    });

    fitPorts.push({
      id: portId,
      connectorRefdes: port.refdes,
      panelTargetName: baseTargetName,
      insertionAxis: port.edge,
      wallSpanMM: wallSpan,
      expectedOpeningCenterUVMM: [centerU, centerV],
      expectedOpeningSizeUVMM: [openW, openH],
      ...(port.minPortMarginUVMM ? { minPortMarginUVMM: port.minPortMarginUVMM } : {}),
      toleranceMM,
    });
  }

  const trayDimensionsMM: TrayDimensionsMM = {
    outerMinMM: [outerMinX, outerMinY, 0],
    outerMaxMM: [outerMaxX, outerMaxY, outerH],
    outerSizeMM: [outerW, outerD, outerH],
    innerMinMM: [innerMinX, innerMinY, floorT],
    innerMaxMM: [innerMaxX, innerMaxY, outerH],
    innerSizeMM: [innerW, innerD, outerH - floorT],
    floorThicknessMM: floorT,
    wallThicknessMM: wallT,
    standoffTopZMM: standoffTopZ,
    lidInnerZMM: lidInnerZ,
  };

  const fitSpec: PcbEnclosureFitSpec = {
    version: 1,
    specimen: {
      id: input.id,
      name: input.name,
      description: `Auto-generated enclosure tray draft for ${input.name}`,
    },
    datum: {
      name: 'Tray_Standoff_Datum',
      boardTargetName,
      enclosureBaseTargetName: baseTargetName,
      enclosureLidTargetName: lidTargetName,
      standoffTopZMM: standoffTopZ,
      expectedBoardOriginWorldMM: [boardOx, boardOy, standoffTopZ],
      expectedBoardRotationDeg: [0, 0, 0],
      toleranceMM,
    },
    mountingHoles: fitHoles,
    lidClearance: {
      lidTargetName,
      ...(input.tallestComponentRefdes ? { tallestComponentRefdes: input.tallestComponentRefdes } : {}),
      minClearanceMM: lidClearance,
      expectedLidInnerZMM: lidInnerZ,
      toleranceMM,
    },
    connectorPorts: fitPorts,
  };

  return {
    doc: tray.doc,
    fitSpec,
    trayDimensionsMM,
    standoffs,
    cutouts,
    warnings,
  };
}

/**
 * Generates an enclosure tray draft, evaluates its geometry, and runs read-only
 * `checkPcbEnclosureFit` verification against the generated `StudioDoc`.
 */
export function generateAndCheckPcbEnclosureDraft(
  input: PcbEnclosureDraftInput,
  options: PcbEnclosureDraftOptions = {},
  evaluate: (doc: StudioDoc) => {
    readonly rootBodies?: readonly BodyResult[];
    readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  } = (doc) => {
    const res = evaluateDoc(doc, 1);
    return { rootBodies: res.ok ? res.bodies : [] };
  },
  manifest?: PcbStepManifest | null,
): PcbEnclosureDraftFitResult {
  const draft = generatePcbEnclosureDraft(input, options);
  const evaluated = evaluate(draft.doc);
  const fitReport = checkPcbEnclosureFit(draft.doc, evaluated, draft.fitSpec, manifest ?? null);
  return { ...draft, fitReport };
}
