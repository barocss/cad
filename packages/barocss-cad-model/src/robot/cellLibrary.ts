/**
 * Parametric Robot Cell Component Library, Placement Conventions & E2E Cell Verifier (#4933, #4931).
 *
 * Provides 5 parametric solid B-Rep cell equipment generators:
 *   1. `conveyor`      (length, width, height, beltDirection, deckThickness, railHeight, legWidth)
 *   2. `safety_fence`  (panelWidth, panelCount, height, doorWidth, doorPosition, postSize, panelThickness)
 *   3. `work_table`    (length, width, height, topThickness, legSection)
 *   4. `turntable`     (diameter, height, rotationAxis, minAngleDeg, maxAngleDeg, platterThickness)
 *   5. `linear_rail`   (strokeLength, width, height, carriageLength, carriagePosition, carriageHeight)
 *
 * Every component declares typed dimension parameters, Studio-ready catalog metadata, explicit
 * reference frames (origin, entryDirection, pick/mount/carriage/door/rotation_axis), and real
 * solid B-Rep geometry that participates directly in assembly interference checks and BOM rollups.
 */
import { booleanAnalytic, brepMassProperties, transformBrep, type Brep } from '@barocss/cad';
import { emptyDoc, type DocPlane, type StudioDoc } from '../doc/types';
import { withNode } from '../doc/graph';
import { evaluateDoc, placeBody, snapshotOf, type BodyResult, type EvalResult } from '../engine/evaluate';
import { boundsOf } from '../engine/bounds';
import { rotationMatrix } from '../engine/placement';
import { addMate, addPart, withFrames } from '../assembly/edit';
import type { MateKind } from '../assembly/mates';
import { bomPanelDataOf, type BomPanelData } from '../bom/bom';
import { checkMotion, playMotion, poseOf, robotViewOf, treeOf, withJoints, withWaypoint } from './verbs';
import { jointValuesIn } from './units';

export const ROBOT_CELL_COMPONENT_SCHEMA = 'barocss.robot-cell-component/v1' as const;
export const ROBOT_CELL_CATEGORY = 'robot-cell' as const;

export const ROBOT_CELL_COMPONENT_KINDS = [
  'conveyor',
  'safety_fence',
  'work_table',
  'turntable',
  'linear_rail',
] as const;

export type RobotCellComponentKind = (typeof ROBOT_CELL_COMPONENT_KINDS)[number];
export type ConveyorBeltDirection = '+x' | '-x' | '+y' | '-y';
export type TurntableRotationAxis = 'x' | 'y' | 'z';
export type CellVec3 = readonly [number, number, number];

export const ROBOT_CELL_ERROR_CODES = {
  INVALID_COMPONENT_KIND: 'ROBOT_CELL_INVALID_COMPONENT_KIND',
  INVALID_DIMENSION: 'ROBOT_CELL_INVALID_DIMENSION',
  INVALID_PARAMETER_RANGE: 'ROBOT_CELL_INVALID_PARAMETER_RANGE',
  INVALID_DIRECTION: 'ROBOT_CELL_INVALID_DIRECTION',
  INVALID_PLACEMENT: 'ROBOT_CELL_INVALID_PLACEMENT',
  INVALID_KEY: 'ROBOT_CELL_INVALID_KEY',
  EVALUATION_FAILED: 'ROBOT_CELL_EVALUATION_FAILED',
} as const;

export type RobotCellErrorCode =
  (typeof ROBOT_CELL_ERROR_CODES)[keyof typeof ROBOT_CELL_ERROR_CODES];

export class RobotCellError extends Error {
  readonly code: RobotCellErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: RobotCellErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(`[${code}] ${message}`);
    this.name = 'RobotCellError';
    this.code = code;
    this.details = details;
  }
}

export interface RobotCellParameterDescriptor {
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  readonly kind: 'number' | 'integer' | 'enum';
  readonly defaultValue: number | string;
  readonly min?: number;
  readonly max?: number;
  readonly enumValues?: readonly string[];
  readonly description: string;
}

export interface RobotCellCatalogEntry {
  readonly id: string;
  readonly kind: RobotCellComponentKind;
  readonly name: string;
  readonly category: typeof ROBOT_CELL_CATEGORY;
  readonly description: string;
  readonly defaultMaterial: string;
  readonly bomRole: 'cell_equipment';
  readonly referenceFrameNames: readonly string[];
  readonly parameters: readonly RobotCellParameterDescriptor[];
}

export type RobotCellFrameRole =
  | 'origin'
  | 'entry'
  | 'exit'
  | 'pick'
  | 'mount'
  | 'carriage'
  | 'door'
  | 'rotation_axis';

export interface RobotCellReferenceFrame {
  readonly name: string;
  readonly role: RobotCellFrameRole;
  readonly origin: CellVec3;
  readonly direction: CellVec3;
  readonly up: CellVec3;
  readonly description?: string;
}

export interface RobotCellBomMetadata {
  readonly partNumber: string;
  readonly category: typeof ROBOT_CELL_CATEGORY;
  readonly componentKind: RobotCellComponentKind;
  readonly material: string;
  readonly description: string;
}

export interface RobotCellComponentArtifact {
  readonly schema: typeof ROBOT_CELL_COMPONENT_SCHEMA;
  readonly catalogId: string;
  readonly kind: RobotCellComponentKind;
  readonly name: string;
  readonly category: typeof ROBOT_CELL_CATEGORY;
  readonly parameters: Readonly<Record<string, number | string>>;
  readonly boundsMm: {
    readonly min: CellVec3;
    readonly max: CellVec3;
  };
  readonly origin: CellVec3;
  readonly entryDirection: CellVec3;
  readonly frames: readonly RobotCellReferenceFrame[];
  readonly doc: StudioDoc;
  readonly bomMetadata: RobotCellBomMetadata;
}

// ---------------------------------------------------------------------------
// Component Input Types
// ---------------------------------------------------------------------------

export interface ConveyorParams {
  readonly length?: number;
  readonly width?: number;
  readonly height?: number;
  readonly beltDirection?: ConveyorBeltDirection;
  readonly deckThickness?: number;
  readonly railHeight?: number;
  readonly legWidth?: number;
  readonly material?: string;
  readonly name?: string;
}

export interface SafetyFenceParams {
  readonly panelWidth?: number;
  readonly panelCount?: number;
  readonly height?: number;
  readonly doorWidth?: number;
  readonly doorPosition?: number;
  readonly postSize?: number;
  readonly panelThickness?: number;
  readonly material?: string;
  readonly name?: string;
}

export interface WorkTableParams {
  readonly length?: number;
  readonly width?: number;
  readonly height?: number;
  readonly topThickness?: number;
  readonly legSection?: number;
  readonly material?: string;
  readonly name?: string;
}

export interface TurntableParams {
  readonly diameter?: number;
  readonly height?: number;
  readonly rotationAxis?: TurntableRotationAxis;
  readonly minAngleDeg?: number;
  readonly maxAngleDeg?: number;
  readonly platterThickness?: number;
  readonly material?: string;
  readonly name?: string;
}

export interface LinearRailParams {
  readonly strokeLength?: number;
  readonly width?: number;
  readonly height?: number;
  readonly carriageLength?: number;
  readonly carriagePosition?: number;
  readonly carriageHeight?: number;
  readonly material?: string;
  readonly name?: string;
}

export type RobotCellComponentParamsMap = {
  readonly conveyor: ConveyorParams;
  readonly safety_fence: SafetyFenceParams;
  readonly work_table: WorkTableParams;
  readonly turntable: TurntableParams;
  readonly linear_rail: LinearRailParams;
};

// ---------------------------------------------------------------------------
// Studio-Consumable Catalog Metadata
// ---------------------------------------------------------------------------

export const ROBOT_CELL_CATALOG: readonly RobotCellCatalogEntry[] = Object.freeze([
  Object.freeze({
    id: 'robot-cell/conveyor',
    kind: 'conveyor',
    name: 'Belt Conveyor',
    category: ROBOT_CELL_CATEGORY,
    description: 'Parametric belt conveyor with support legs, deck, optional side guide rails, and entry/pick/exit reference frames.',
    defaultMaterial: 'aluminum-6061',
    bomRole: 'cell_equipment',
    referenceFrameNames: Object.freeze(['origin', 'entry', 'pick', 'exit']),
    parameters: Object.freeze([
      Object.freeze({ key: 'length', label: 'Length', unit: 'mm', kind: 'number', defaultValue: 1200, min: 200, max: 10000, description: 'Conveyor belt length along travel axis.' }),
      Object.freeze({ key: 'width', label: 'Width', unit: 'mm', kind: 'number', defaultValue: 400, min: 100, max: 2500, description: 'Overall conveyor bed width.' }),
      Object.freeze({ key: 'height', label: 'Deck Height', unit: 'mm', kind: 'number', defaultValue: 750, min: 150, max: 2500, description: 'Top belt surface height above floor Z=0.' }),
      Object.freeze({ key: 'beltDirection', label: 'Belt Direction', unit: 'axis', kind: 'enum', defaultValue: '+x', enumValues: Object.freeze(['+x', '-x', '+y', '-y']), description: 'Product travel direction in local frame.' }),
      Object.freeze({ key: 'deckThickness', label: 'Deck Thickness', unit: 'mm', kind: 'number', defaultValue: 60, min: 20, max: 300, description: 'Conveyor frame bed thickness.' }),
      Object.freeze({ key: 'railHeight', label: 'Guide Rail Height', unit: 'mm', kind: 'number', defaultValue: 30, min: 0, max: 200, description: 'Optional side guide rail height above belt surface.' }),
      Object.freeze({ key: 'legWidth', label: 'Leg Section Width', unit: 'mm', kind: 'number', defaultValue: 50, min: 20, max: 200, description: 'Square leg column section size.' }),
    ]),
  }),
  Object.freeze({
    id: 'robot-cell/safety_fence',
    kind: 'safety_fence',
    name: 'Safety Fence',
    category: ROBOT_CELL_CATEGORY,
    description: 'Modular robot cell perimeter safety fence with stanchion posts, panels, and configurable access doorway.',
    defaultMaterial: 'steel-1018',
    bomRole: 'cell_equipment',
    referenceFrameNames: Object.freeze(['origin', 'entry', 'door']),
    parameters: Object.freeze([
      Object.freeze({ key: 'panelWidth', label: 'Panel Width', unit: 'mm', kind: 'number', defaultValue: 1000, min: 250, max: 3000, description: 'Width of each modular fence bay.' }),
      Object.freeze({ key: 'panelCount', label: 'Panel Count', unit: 'count', kind: 'integer', defaultValue: 3, min: 1, max: 20, description: 'Number of fence bays along X.' }),
      Object.freeze({ key: 'height', label: 'Fence Height', unit: 'mm', kind: 'number', defaultValue: 1800, min: 800, max: 3500, description: 'Overall guard height above floor Z=0.' }),
      Object.freeze({ key: 'doorWidth', label: 'Door Width', unit: 'mm', kind: 'number', defaultValue: 800, min: 0, max: 3000, description: 'Access door opening width (0 disables doorway).' }),
      Object.freeze({ key: 'doorPosition', label: 'Door Center Position', unit: 'mm', kind: 'number', defaultValue: 1500, min: 0, max: 60000, description: 'Doorway center measured from fence left edge (-L/2).' }),
      Object.freeze({ key: 'postSize', label: 'Post Section Size', unit: 'mm', kind: 'number', defaultValue: 50, min: 20, max: 150, description: 'Square structural post width.' }),
      Object.freeze({ key: 'panelThickness', label: 'Panel Thickness', unit: 'mm', kind: 'number', defaultValue: 20, min: 5, max: 100, description: 'Guard panel thickness.' }),
    ]),
  }),
  Object.freeze({
    id: 'robot-cell/work_table',
    kind: 'work_table',
    name: 'Work Table',
    category: ROBOT_CELL_CATEGORY,
    description: 'Rigid industrial work table with top slab, four structural legs, and top-center work surface frame.',
    defaultMaterial: 'steel-1018',
    bomRole: 'cell_equipment',
    referenceFrameNames: Object.freeze(['origin', 'entry', 'mount']),
    parameters: Object.freeze([
      Object.freeze({ key: 'length', label: 'Length', unit: 'mm', kind: 'number', defaultValue: 1000, min: 200, max: 5000, description: 'Tabletop dimension along X.' }),
      Object.freeze({ key: 'width', label: 'Width', unit: 'mm', kind: 'number', defaultValue: 700, min: 200, max: 3000, description: 'Tabletop dimension along Y.' }),
      Object.freeze({ key: 'height', label: 'Table Height', unit: 'mm', kind: 'number', defaultValue: 800, min: 200, max: 2000, description: 'Top work surface elevation above floor Z=0.' }),
      Object.freeze({ key: 'topThickness', label: 'Top Thickness', unit: 'mm', kind: 'number', defaultValue: 40, min: 10, max: 200, description: 'Worktop plate thickness.' }),
      Object.freeze({ key: 'legSection', label: 'Leg Section', unit: 'mm', kind: 'number', defaultValue: 50, min: 15, max: 200, description: 'Square leg column section size.' }),
    ]),
  }),
  Object.freeze({
    id: 'robot-cell/turntable',
    kind: 'turntable',
    name: 'Rotary Turntable',
    category: ROBOT_CELL_CATEGORY,
    description: 'Indexed rotary positioning turntable with stationary base, rotary platter, rotation axis, and angle range metadata.',
    defaultMaterial: 'aluminum-6061',
    bomRole: 'cell_equipment',
    referenceFrameNames: Object.freeze(['origin', 'rotation_axis', 'mount']),
    parameters: Object.freeze([
      Object.freeze({ key: 'diameter', label: 'Platter Diameter', unit: 'mm', kind: 'number', defaultValue: 600, min: 150, max: 3000, description: 'Outer rotary platter diameter.' }),
      Object.freeze({ key: 'height', label: 'Total Height', unit: 'mm', kind: 'number', defaultValue: 200, min: 50, max: 1500, description: 'Top platter height above floor Z=0.' }),
      Object.freeze({ key: 'rotationAxis', label: 'Rotation Axis', unit: 'axis', kind: 'enum', defaultValue: 'z', enumValues: Object.freeze(['x', 'y', 'z']), description: 'Principal indexing rotation axis.' }),
      Object.freeze({ key: 'minAngleDeg', label: 'Min Angle', unit: 'deg', kind: 'number', defaultValue: -180, min: -360, max: 360, description: 'Minimum rotary travel limit in degrees.' }),
      Object.freeze({ key: 'maxAngleDeg', label: 'Max Angle', unit: 'deg', kind: 'number', defaultValue: 180, min: -360, max: 360, description: 'Maximum rotary travel limit in degrees.' }),
      Object.freeze({ key: 'platterThickness', label: 'Platter Thickness', unit: 'mm', kind: 'number', defaultValue: 30, min: 10, max: 300, description: 'Rotary platter thickness.' }),
    ]),
  }),
  Object.freeze({
    id: 'robot-cell/linear_rail',
    kind: 'linear_rail',
    name: 'Linear Transfer Rail',
    category: ROBOT_CELL_CATEGORY,
    description: '7th-axis robot linear transfer track with rigid base bed and movable carriage positioned along stroke.',
    defaultMaterial: 'steel-1018',
    bomRole: 'cell_equipment',
    referenceFrameNames: Object.freeze(['origin', 'entry', 'carriage']),
    parameters: Object.freeze([
      Object.freeze({ key: 'strokeLength', label: 'Stroke Length', unit: 'mm', kind: 'number', defaultValue: 1500, min: 200, max: 12000, description: 'Total rail track length along X.' }),
      Object.freeze({ key: 'width', label: 'Track Width', unit: 'mm', kind: 'number', defaultValue: 240, min: 80, max: 1500, description: 'Rail bed width along Y.' }),
      Object.freeze({ key: 'height', label: 'Total Height', unit: 'mm', kind: 'number', defaultValue: 160, min: 50, max: 800, description: 'Top of carriage mounting surface above Z=0.' }),
      Object.freeze({ key: 'carriageLength', label: 'Carriage Length', unit: 'mm', kind: 'number', defaultValue: 300, min: 60, max: 3000, description: 'Carriage saddle length along X.' }),
      Object.freeze({ key: 'carriagePosition', label: 'Carriage Position', unit: 'mm', kind: 'number', defaultValue: 0, min: 0, max: 12000, description: 'Carriage offset from home end [0, strokeLength - carriageLength].' }),
      Object.freeze({ key: 'carriageHeight', label: 'Carriage Height', unit: 'mm', kind: 'number', defaultValue: 40, min: 15, max: 300, description: 'Carriage saddle plate thickness.' }),
    ]),
  }),
]);

const CATALOG_BY_KIND: ReadonlyMap<RobotCellComponentKind, RobotCellCatalogEntry> = new Map(
  ROBOT_CELL_CATALOG.map(entry => [entry.kind, entry]),
);

export function listRobotCellCatalog(): readonly RobotCellCatalogEntry[] {
  return ROBOT_CELL_CATALOG;
}

export function getRobotCellCatalogEntry(kind: RobotCellComponentKind): RobotCellCatalogEntry {
  const entry = CATALOG_BY_KIND.get(kind);
  if (!entry) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_COMPONENT_KIND,
      `Unknown robot cell component kind "${String(kind)}". Expected one of: ${ROBOT_CELL_COMPONENT_KINDS.join(', ')}.`,
    );
  }
  return entry;
}

// ---------------------------------------------------------------------------
// Fail-Closed Input Validation Helpers
// ---------------------------------------------------------------------------

const RESERVED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
]);

function assertSafeObject(input: unknown, context: string): Record<string, unknown> {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION,
      `${context} must be a plain object.`,
    );
  }
  const rec = input as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (RESERVED_KEYS.has(key)) {
      throw new RobotCellError(
        ROBOT_CELL_ERROR_CODES.INVALID_KEY,
        `${context} contains forbidden key "${key}".`,
      );
    }
  }
  if (Object.prototype.hasOwnProperty.call(rec, '__proto__')) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_KEY,
      `${context} contains forbidden key "__proto__".`,
    );
  }
  return rec;
}

function assertSafeName(value: unknown, fallback: string, label: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim() || RESERVED_KEYS.has(value.trim())) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_KEY,
      `${label} must be a non-empty safe string.`,
    );
  }
  return value.trim();
}

function assertNumberInRange(
  value: unknown,
  fallback: number,
  name: string,
  min: number,
  max: number,
  inclusiveMin = true,
): number {
  const v = value === undefined ? fallback : value;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION,
      `${name} must be a finite number (got ${String(v)}).`,
    );
  }
  const minFail = inclusiveMin ? v < min : v <= min;
  if (minFail || v > max) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE,
      `${name} (${v}) must be within ${inclusiveMin ? '[' : '('}${min}, ${max}].`,
    );
  }
  return v;
}

function assertIntegerInRange(
  value: unknown,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  const v = value === undefined ? fallback : value;
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION,
      `${name} must be an integer (got ${String(v)}).`,
    );
  }
  if (v < min || v > max) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE,
      `${name} (${v}) must be an integer in [${min}, ${max}].`,
    );
  }
  return v;
}

function assertVec3(value: unknown, name: string): CellVec3 {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    typeof value[0] !== 'number' ||
    typeof value[1] !== 'number' ||
    typeof value[2] !== 'number' ||
    !Number.isFinite(value[0]) ||
    !Number.isFinite(value[1]) ||
    !Number.isFinite(value[2])
  ) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
      `${name} must be a finite [x, y, z] triple.`,
    );
  }
  return Object.freeze([value[0], value[1], value[2]] as const);
}

// ---------------------------------------------------------------------------
// Solid B-Rep Builder Helpers (Watertight Extruded Primitives on DocPlane Z)
// ---------------------------------------------------------------------------

function xyPlaneAt(z: number): DocPlane {
  return { origin: [0, 0, z], normal: [0, 0, 1], xAxis: [1, 0, 0] };
}

function addBoxSolid(
  doc: StudioDoc,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): StudioDoc {
  const sketchIdx = doc.nodes.length;
  let next = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [x0, y0],
    max: [x1, y1],
    ...(Math.abs(z0) > 1e-9 ? { plane: xyPlaneAt(z0) } : {}),
  });
  next = withNode(next, {
    kind: 'extrude',
    sketch: sketchIdx,
    height: z1 - z0,
  });
  return next;
}

function addCylinderSolid(
  doc: StudioDoc,
  cx: number,
  cy: number,
  z0: number,
  radius: number,
  height: number,
): StudioDoc {
  const sketchIdx = doc.nodes.length;
  let next = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [cx, cy],
    radius,
    ...(Math.abs(z0) > 1e-9 ? { plane: xyPlaneAt(z0) } : {}),
  });
  next = withNode(next, {
    kind: 'extrude',
    sketch: sketchIdx,
    height,
  });
  return next;
}

function beltDirectionVector(dir: ConveyorBeltDirection): CellVec3 {
  switch (dir) {
    case '+x':
      return Object.freeze([1, 0, 0]);
    case '-x':
      return Object.freeze([-1, 0, 0]);
    case '+y':
      return Object.freeze([0, 1, 0]);
    case '-y':
      return Object.freeze([0, -1, 0]);
  }
}

function axisVector(axis: TurntableRotationAxis): CellVec3 {
  switch (axis) {
    case 'x':
      return Object.freeze([1, 0, 0]);
    case 'y':
      return Object.freeze([0, 1, 0]);
    case 'z':
      return Object.freeze([0, 0, 1]);
  }
}

const UP_Z: CellVec3 = Object.freeze([0, 0, 1] as const);
const ORIGIN_ZERO: CellVec3 = Object.freeze([0, 0, 0] as const);

function vec3(x: number, y: number, z: number): CellVec3 {
  return Object.freeze([x, y, z] as const);
}

function r3(v: number): number {
  return Math.round(v * 1e3) / 1e3 + 0;
}

// ---------------------------------------------------------------------------
// 5 Parametric Robot Cell Component Generators
// ---------------------------------------------------------------------------

/** 1. Parametric Belt Conveyor generator (`conveyor`). */
export function createConveyorComponent(rawParams?: ConveyorParams): RobotCellComponentArtifact {
  const p = assertSafeObject(rawParams, 'conveyor params');
  const length = assertNumberInRange(p.length, 1200, 'conveyor.length', 200, 10000);
  const width = assertNumberInRange(p.width, 400, 'conveyor.width', 100, 2500);
  const height = assertNumberInRange(p.height, 750, 'conveyor.height', 150, 2500);
  const beltDirectionRaw = p.beltDirection === undefined ? '+x' : p.beltDirection;
  if (beltDirectionRaw !== '+x' && beltDirectionRaw !== '-x' && beltDirectionRaw !== '+y' && beltDirectionRaw !== '-y') {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_DIRECTION,
      `conveyor.beltDirection must be one of '+x', '-x', '+y', '-y' (got ${String(beltDirectionRaw)}).`,
    );
  }
  const beltDirection: ConveyorBeltDirection = beltDirectionRaw;
  const deckThickness = assertNumberInRange(p.deckThickness, 60, 'conveyor.deckThickness', 20, Math.min(300, height - 40));
  const railHeight = assertNumberInRange(p.railHeight, 30, 'conveyor.railHeight', 0, 200);
  const maxLeg = Math.min(200, Math.min(length, width) / 2 - 5);
  const legWidth = assertNumberInRange(p.legWidth, Math.min(50, maxLeg), 'conveyor.legWidth', 20, maxLeg);
  const material = assertSafeName(p.material, 'aluminum-6061', 'conveyor.material');
  const name = assertSafeName(p.name, `Conveyor_${length}x${width}x${height}`, 'conveyor.name');

  const alongY = beltDirection === '+y' || beltDirection === '-y';
  const spanX = alongY ? width : length;
  const spanY = alongY ? length : width;
  const halfX = spanX / 2;
  const halfY = spanY / 2;
  const deckBottom = height - deckThickness;

  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      length,
      width,
      height,
      deckThickness,
      railHeight,
      legWidth,
    },
  };

  // Conveyor deck slab
  doc = addBoxSolid(doc, -halfX, -halfY, deckBottom, halfX, halfY, height);

  // Four corner support legs from Z=0 to deckBottom
  const lx = halfX - legWidth;
  const ly = halfY - legWidth;
  doc = addBoxSolid(doc, -halfX, -halfY, 0, -lx, -ly, deckBottom);
  doc = addBoxSolid(doc, lx, -halfY, 0, halfX, -ly, deckBottom);
  doc = addBoxSolid(doc, -halfX, ly, 0, -lx, halfY, deckBottom);
  doc = addBoxSolid(doc, lx, ly, 0, halfX, halfY, deckBottom);

  // Optional side guide rails along travel axis
  const railThickness = Math.min(15, width * 0.08);
  if (railHeight > 0) {
    if (alongY) {
      doc = addBoxSolid(doc, -halfX, -halfY, height, -halfX + railThickness, halfY, height + railHeight);
      doc = addBoxSolid(doc, halfX - railThickness, -halfY, height, halfX, halfY, height + railHeight);
    } else {
      doc = addBoxSolid(doc, -halfX, -halfY, height, halfX, -halfY + railThickness, height + railHeight);
      doc = addBoxSolid(doc, -halfX, halfY - railThickness, height, halfX, halfY, height + railHeight);
    }
  }

  const dir = beltDirectionVector(beltDirection);
  const halfTravel = length / 2;
  const entryOrigin: CellVec3 = Object.freeze([r3(-dir[0] * halfTravel), r3(-dir[1] * halfTravel), height]);
  const exitOrigin: CellVec3 = Object.freeze([r3(dir[0] * halfTravel), r3(dir[1] * halfTravel), height]);
  const pickOrigin: CellVec3 = Object.freeze([0, 0, height]);

  const frames: readonly RobotCellReferenceFrame[] = Object.freeze([
    Object.freeze({ name: 'origin', role: 'origin', origin: ORIGIN_ZERO, direction: dir, up: UP_Z, description: 'Floor center datum of conveyor.' }),
    Object.freeze({ name: 'entry', role: 'entry', origin: entryOrigin, direction: dir, up: UP_Z, description: 'Infeed belt surface point.' }),
    Object.freeze({ name: 'pick', role: 'pick', origin: pickOrigin, direction: dir, up: UP_Z, description: 'Center robot pick surface point on belt.' }),
    Object.freeze({ name: 'exit', role: 'exit', origin: exitOrigin, direction: dir, up: UP_Z, description: 'Outfeed belt surface point.' }),
  ]);

  return {
    schema: ROBOT_CELL_COMPONENT_SCHEMA,
    catalogId: 'robot-cell/conveyor',
    kind: 'conveyor',
    name,
    category: ROBOT_CELL_CATEGORY,
    parameters: Object.freeze({ length, width, height, beltDirection, deckThickness, railHeight, legWidth }),
    boundsMm: {
      min: Object.freeze([-halfX, -halfY, 0]),
      max: Object.freeze([halfX, halfY, height + railHeight]),
    },
    origin: ORIGIN_ZERO,
    entryDirection: dir,
    frames,
    doc,
    bomMetadata: Object.freeze({
      partNumber: `RC-CONV-${Math.round(length)}x${Math.round(width)}`,
      category: ROBOT_CELL_CATEGORY,
      componentKind: 'conveyor',
      material,
      description: `Belt conveyor ${length}x${width}x${height} mm (${beltDirection})`,
    }),
  };
}

/** 2. Parametric Safety Fence generator (`safety_fence`). */
export function createSafetyFenceComponent(rawParams?: SafetyFenceParams): RobotCellComponentArtifact {
  const p = assertSafeObject(rawParams, 'safety_fence params');
  const panelWidth = assertNumberInRange(p.panelWidth, 1000, 'safety_fence.panelWidth', 250, 3000);
  const panelCount = assertIntegerInRange(p.panelCount, 3, 'safety_fence.panelCount', 1, 20);
  const height = assertNumberInRange(p.height, 1800, 'safety_fence.height', 800, 3500);
  const postSize = assertNumberInRange(p.postSize, 50, 'safety_fence.postSize', 20, Math.min(150, panelWidth / 3));
  const panelThickness = assertNumberInRange(p.panelThickness, 20, 'safety_fence.panelThickness', 5, postSize);
  const totalLength = panelWidth * panelCount;
  const maxDoorWidth = Math.max(0, totalLength - 2 * postSize);
  const defaultDoorWidth = Math.min(800, Math.max(0, totalLength - 2 * postSize - 40));
  const doorWidth = assertNumberInRange(p.doorWidth, defaultDoorWidth, 'safety_fence.doorWidth', 0, maxDoorWidth);
  const defaultDoorPos = totalLength / 2;
  const doorPosition = assertNumberInRange(
    p.doorPosition,
    defaultDoorPos,
    'safety_fence.doorPosition',
    doorWidth > 0 ? postSize + doorWidth / 2 : 0,
    doorWidth > 0 ? totalLength - postSize - doorWidth / 2 : totalLength,
  );
  const material = assertSafeName(p.material, 'steel-1018', 'safety_fence.material');
  const name = assertSafeName(p.name, `SafetyFence_${panelCount}x${panelWidth}`, 'safety_fence.name');

  const halfL = totalLength / 2;
  const halfPost = postSize / 2;
  const halfPanel = panelThickness / 2;
  const doorStart = doorWidth > 0 ? -halfL + doorPosition - doorWidth / 2 : NaN;
  const doorEnd = doorWidth > 0 ? -halfL + doorPosition + doorWidth / 2 : NaN;
  const doorCenterX = doorWidth > 0 ? -halfL + doorPosition : 0;

  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      panelWidth,
      panelCount,
      height,
      doorWidth,
      doorPosition,
      postSize,
      panelThickness,
    },
  };

  // End and bay stanchion posts (skip posts strictly inside an active doorway opening)
  const postXs: number[] = [];
  for (let i = 0; i <= panelCount; i++) {
    const px = -halfL + i * panelWidth;
    if (doorWidth > 0 && px > doorStart + postSize * 0.5 && px < doorEnd - postSize * 0.5) continue;
    postXs.push(px);
  }
  if (doorWidth > 0) {
    // Ensure flanking door jamb posts exist cleanly
    const addJambIfFar = (x: number) => {
      if (postXs.every(px => Math.abs(px - x) > postSize + 1)) postXs.push(x);
    };
    addJambIfFar(doorStart - halfPost);
    addJambIfFar(doorEnd + halfPost);
  }
  postXs.sort((a, b) => a - b);

  for (const px of postXs) {
    const x0 = Math.max(-halfL, px - halfPost);
    const x1 = Math.min(halfL, px + halfPost);
    if (x1 - x0 > 1) {
      doc = addBoxSolid(doc, x0, -halfPost, 0, x1, halfPost, height);
    }
  }

  // Guard panel spans between posts, keeping doorway open below top lintel
  for (let i = 0; i < postXs.length - 1; i++) {
    const leftEdge = Math.min(halfL, postXs[i] + halfPost);
    const rightEdge = Math.max(-halfL, postXs[i + 1] - halfPost);
    if (rightEdge - leftEdge <= 2) continue;
    const mid = 0.5 * (leftEdge + rightEdge);
    const inDoorway = doorWidth > 0 && mid > doorStart && mid < doorEnd;
    if (inDoorway) {
      // Top header beam above doorway opening
      doc = addBoxSolid(doc, leftEdge, -halfPost, height - postSize, rightEdge, halfPost, height);
    } else {
      // Solid guard panel (leaving small 40mm floor sweep clearance)
      doc = addBoxSolid(doc, leftEdge, -halfPanel, 40, rightEdge, halfPanel, height - 20);
    }
  }

  const inwardDir: CellVec3 = vec3(0, 1, 0);
  const frames: RobotCellReferenceFrame[] = [
    Object.freeze({ name: 'origin', role: 'origin', origin: ORIGIN_ZERO, direction: inwardDir, up: UP_Z, description: 'Floor center datum of safety fence run.' }),
    Object.freeze({ name: 'entry', role: 'entry', origin: vec3(r3(doorCenterX), 0, 0), direction: inwardDir, up: UP_Z, description: 'Cell entry frame facing inward.' }),
  ];
  if (doorWidth > 0) {
    frames.push(
      Object.freeze({
        name: 'door',
        role: 'door',
        origin: vec3(r3(doorCenterX), 0, 0),
        direction: inwardDir,
        up: UP_Z,
        description: `Safety interlock doorway center (width ${doorWidth} mm).`,
      }),
    );
  }

  return {
    schema: ROBOT_CELL_COMPONENT_SCHEMA,
    catalogId: 'robot-cell/safety_fence',
    kind: 'safety_fence',
    name,
    category: ROBOT_CELL_CATEGORY,
    parameters: Object.freeze({ panelWidth, panelCount, height, doorWidth, doorPosition, postSize, panelThickness }),
    boundsMm: {
      min: Object.freeze([-halfL, -halfPost, 0]),
      max: Object.freeze([halfL, halfPost, height]),
    },
    origin: ORIGIN_ZERO,
    entryDirection: inwardDir,
    frames: Object.freeze(frames),
    doc,
    bomMetadata: Object.freeze({
      partNumber: `RC-FENCE-${panelCount}x${Math.round(panelWidth)}`,
      category: ROBOT_CELL_CATEGORY,
      componentKind: 'safety_fence',
      material,
      description: `Safety fence ${totalLength}x${height} mm (${panelCount} panels, door ${doorWidth} mm)`,
    }),
  };
}

/** 3. Parametric Work Table generator (`work_table`). */
export function createWorkTableComponent(rawParams?: WorkTableParams): RobotCellComponentArtifact {
  const p = assertSafeObject(rawParams, 'work_table params');
  const length = assertNumberInRange(p.length, 1000, 'work_table.length', 200, 5000);
  const width = assertNumberInRange(p.width, 700, 'work_table.width', 200, 3000);
  const height = assertNumberInRange(p.height, 800, 'work_table.height', 200, 2000);
  const topThickness = assertNumberInRange(p.topThickness, 40, 'work_table.topThickness', 10, Math.min(200, height - 40));
  const maxLeg = Math.min(200, Math.min(length, width) / 2 - 5);
  const legSection = assertNumberInRange(p.legSection, Math.min(50, maxLeg), 'work_table.legSection', 15, maxLeg);
  const material = assertSafeName(p.material, 'steel-1018', 'work_table.material');
  const name = assertSafeName(p.name, `WorkTable_${length}x${width}x${height}`, 'work_table.name');

  const halfX = length / 2;
  const halfY = width / 2;
  const topBottom = height - topThickness;
  const lx = halfX - legSection;
  const ly = halfY - legSection;

  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      length,
      width,
      height,
      topThickness,
      legSection,
    },
  };

  // Worktop plate
  doc = addBoxSolid(doc, -halfX, -halfY, topBottom, halfX, halfY, height);
  // Four corner legs
  doc = addBoxSolid(doc, -halfX, -halfY, 0, -lx, -ly, topBottom);
  doc = addBoxSolid(doc, lx, -halfY, 0, halfX, -ly, topBottom);
  doc = addBoxSolid(doc, -halfX, ly, 0, -lx, halfY, topBottom);
  doc = addBoxSolid(doc, lx, ly, 0, halfX, halfY, topBottom);

  const forwardX: CellVec3 = vec3(1, 0, 0);
  const frames: readonly RobotCellReferenceFrame[] = Object.freeze([
    Object.freeze({ name: 'origin', role: 'origin', origin: ORIGIN_ZERO, direction: forwardX, up: UP_Z, description: 'Floor center datum of work table.' }),
    Object.freeze({ name: 'entry', role: 'entry', origin: vec3(-halfX, 0, height), direction: forwardX, up: UP_Z, description: 'Table front approach edge.' }),
    Object.freeze({ name: 'mount', role: 'mount', origin: vec3(0, 0, height), direction: forwardX, up: UP_Z, description: 'Worktop center fixture/place frame.' }),
  ]);

  return {
    schema: ROBOT_CELL_COMPONENT_SCHEMA,
    catalogId: 'robot-cell/work_table',
    kind: 'work_table',
    name,
    category: ROBOT_CELL_CATEGORY,
    parameters: Object.freeze({ length, width, height, topThickness, legSection }),
    boundsMm: {
      min: Object.freeze([-halfX, -halfY, 0]),
      max: Object.freeze([halfX, halfY, height]),
    },
    origin: ORIGIN_ZERO,
    entryDirection: forwardX,
    frames,
    doc,
    bomMetadata: Object.freeze({
      partNumber: `RC-TABLE-${Math.round(length)}x${Math.round(width)}`,
      category: ROBOT_CELL_CATEGORY,
      componentKind: 'work_table',
      material,
      description: `Work table ${length}x${width}x${height} mm`,
    }),
  };
}

/** 4. Parametric Rotary Turntable generator (`turntable`). */
export function createTurntableComponent(rawParams?: TurntableParams): RobotCellComponentArtifact {
  const p = assertSafeObject(rawParams, 'turntable params');
  const diameter = assertNumberInRange(p.diameter, 600, 'turntable.diameter', 150, 3000);
  const height = assertNumberInRange(p.height, 200, 'turntable.height', 50, 1500);
  const rotationAxisRaw = p.rotationAxis === undefined ? 'z' : p.rotationAxis;
  if (rotationAxisRaw !== 'x' && rotationAxisRaw !== 'y' && rotationAxisRaw !== 'z') {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_DIRECTION,
      `turntable.rotationAxis must be 'x', 'y', or 'z' (got ${String(rotationAxisRaw)}).`,
    );
  }
  const rotationAxis: TurntableRotationAxis = rotationAxisRaw;
  const minAngleDeg = assertNumberInRange(p.minAngleDeg, -180, 'turntable.minAngleDeg', -360, 360);
  const maxAngleDeg = assertNumberInRange(p.maxAngleDeg, 180, 'turntable.maxAngleDeg', -360, 360);
  if (minAngleDeg >= maxAngleDeg) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE,
      `turntable.minAngleDeg (${minAngleDeg}) must be strictly less than maxAngleDeg (${maxAngleDeg}).`,
    );
  }
  const platterThickness = assertNumberInRange(p.platterThickness, 30, 'turntable.platterThickness', 10, Math.min(300, height - 10));
  const material = assertSafeName(p.material, 'aluminum-6061', 'turntable.material');
  const name = assertSafeName(p.name, `Turntable_D${diameter}x${height}`, 'turntable.name');

  const radius = diameter / 2;
  const baseRadius = radius * 0.84;
  const baseHeight = height - platterThickness;

  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      diameter,
      height,
      minAngleDeg,
      maxAngleDeg,
      platterThickness,
    },
  };

  // Stationary cylindrical housing + rotary platter
  doc = addCylinderSolid(doc, 0, 0, 0, baseRadius, baseHeight);
  doc = addCylinderSolid(doc, 0, 0, baseHeight, radius, platterThickness);

  const forwardX: CellVec3 = vec3(1, 0, 0);
  const axisDir = axisVector(rotationAxis);
  const frames: readonly RobotCellReferenceFrame[] = Object.freeze([
    Object.freeze({ name: 'origin', role: 'origin', origin: ORIGIN_ZERO, direction: forwardX, up: UP_Z, description: 'Floor center datum of turntable.' }),
    Object.freeze({ name: 'rotation_axis', role: 'rotation_axis', origin: vec3(0, 0, height), direction: axisDir, up: UP_Z, description: `Indexing axis (${rotationAxis}), range [${minAngleDeg}°, ${maxAngleDeg}°].` }),
    Object.freeze({ name: 'mount', role: 'mount', origin: vec3(0, 0, height), direction: forwardX, up: UP_Z, description: 'Top platter center mounting frame.' }),
  ]);

  return {
    schema: ROBOT_CELL_COMPONENT_SCHEMA,
    catalogId: 'robot-cell/turntable',
    kind: 'turntable',
    name,
    category: ROBOT_CELL_CATEGORY,
    parameters: Object.freeze({ diameter, height, rotationAxis, minAngleDeg, maxAngleDeg, platterThickness }),
    boundsMm: {
      min: Object.freeze([-radius, -radius, 0]),
      max: Object.freeze([radius, radius, height]),
    },
    origin: ORIGIN_ZERO,
    entryDirection: forwardX,
    frames,
    doc,
    bomMetadata: Object.freeze({
      partNumber: `RC-TURN-D${Math.round(diameter)}`,
      category: ROBOT_CELL_CATEGORY,
      componentKind: 'turntable',
      material,
      description: `Rotary turntable D${diameter}x${height} mm (${rotationAxis}-axis, ${minAngleDeg}..${maxAngleDeg} deg)`,
    }),
  };
}

/** 5. Parametric Linear Transfer Rail generator (`linear_rail`). */
export function createLinearRailComponent(rawParams?: LinearRailParams): RobotCellComponentArtifact {
  const p = assertSafeObject(rawParams, 'linear_rail params');
  const strokeLength = assertNumberInRange(p.strokeLength, 1500, 'linear_rail.strokeLength', 200, 12000);
  const width = assertNumberInRange(p.width, 240, 'linear_rail.width', 80, 1500);
  const height = assertNumberInRange(p.height, 160, 'linear_rail.height', 50, 800);
  const carriageLength = assertNumberInRange(
    p.carriageLength,
    Math.min(300, strokeLength * 0.4),
    'linear_rail.carriageLength',
    60,
    strokeLength - 1,
  );
  const maxTravel = strokeLength - carriageLength;
  const carriagePosition = assertNumberInRange(
    p.carriagePosition,
    0,
    'linear_rail.carriagePosition',
    0,
    maxTravel,
  );
  const carriageHeight = assertNumberInRange(p.carriageHeight, 40, 'linear_rail.carriageHeight', 15, Math.min(300, height - 20));
  const material = assertSafeName(p.material, 'steel-1018', 'linear_rail.material');
  const name = assertSafeName(p.name, `LinearRail_${strokeLength}x${width}`, 'linear_rail.name');

  const halfL = strokeLength / 2;
  const halfW = width / 2;
  const trackHeight = height - carriageHeight;
  const carriageX0 = -halfL + carriagePosition;
  const carriageX1 = carriageX0 + carriageLength;
  const carriageCenterX = r3(0.5 * (carriageX0 + carriageX1));

  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      strokeLength,
      width,
      height,
      carriageLength,
      carriagePosition,
      carriageHeight,
    },
  };

  // Base linear rail bed + moving carriage saddle
  doc = addBoxSolid(doc, -halfL, -halfW, 0, halfL, halfW, trackHeight);
  doc = addBoxSolid(doc, carriageX0, -halfW * 0.92, trackHeight, carriageX1, halfW * 0.92, height);

  const travelDir: CellVec3 = vec3(1, 0, 0);
  const frames: readonly RobotCellReferenceFrame[] = Object.freeze([
    Object.freeze({ name: 'origin', role: 'origin', origin: ORIGIN_ZERO, direction: travelDir, up: UP_Z, description: 'Floor center datum of linear rail.' }),
    Object.freeze({ name: 'entry', role: 'entry', origin: vec3(-halfL, 0, trackHeight), direction: travelDir, up: UP_Z, description: 'Home end of linear rail stroke.' }),
    Object.freeze({ name: 'carriage', role: 'carriage', origin: vec3(carriageCenterX, 0, height), direction: travelDir, up: UP_Z, description: `Carriage top mounting frame at position ${carriagePosition} mm.` }),
  ]);

  return {
    schema: ROBOT_CELL_COMPONENT_SCHEMA,
    catalogId: 'robot-cell/linear_rail',
    kind: 'linear_rail',
    name,
    category: ROBOT_CELL_CATEGORY,
    parameters: Object.freeze({ strokeLength, width, height, carriageLength, carriagePosition, carriageHeight }),
    boundsMm: {
      min: Object.freeze([-halfL, -halfW, 0]),
      max: Object.freeze([halfL, halfW, height]),
    },
    origin: ORIGIN_ZERO,
    entryDirection: travelDir,
    frames,
    doc,
    bomMetadata: Object.freeze({
      partNumber: `RC-RAIL-${Math.round(strokeLength)}`,
      category: ROBOT_CELL_CATEGORY,
      componentKind: 'linear_rail',
      material,
      description: `Linear rail stroke ${strokeLength} mm, carriage ${carriageLength} mm @ ${carriagePosition} mm`,
    }),
  };
}

/** Unified parametric robot cell component factory. */
export function createRobotCellComponent<K extends RobotCellComponentKind>(
  kind: K,
  params?: RobotCellComponentParamsMap[K],
): RobotCellComponentArtifact {
  switch (kind) {
    case 'conveyor':
      return createConveyorComponent(params as ConveyorParams | undefined);
    case 'safety_fence':
      return createSafetyFenceComponent(params as SafetyFenceParams | undefined);
    case 'work_table':
      return createWorkTableComponent(params as WorkTableParams | undefined);
    case 'turntable':
      return createTurntableComponent(params as TurntableParams | undefined);
    case 'linear_rail':
      return createLinearRailComponent(params as LinearRailParams | undefined);
    default:
      throw new RobotCellError(
        ROBOT_CELL_ERROR_CODES.INVALID_COMPONENT_KIND,
        `Unknown robot cell component kind "${String(kind)}". Expected one of: ${ROBOT_CELL_COMPONENT_KINDS.join(', ')}.`,
      );
  }
}

// ---------------------------------------------------------------------------
// Standard Placement Conventions & Placement Audit
// ---------------------------------------------------------------------------

export interface PlaceRobotCellComponentOptions {
  readonly name?: string;
  readonly position: CellVec3;
  readonly rotation?: CellVec3;
  /** Stationary floor-mounted cell equipment defaults to `grounded: true`. */
  readonly grounded?: boolean;
  /** Optional explicit mate applied after inserting the component. */
  readonly mate?: {
    readonly kind: MateKind;
    readonly a: { readonly part: string; readonly face: string };
    readonly bFace: string;
    readonly distance?: number;
    readonly angle?: number;
    readonly flip?: boolean;
  };
}

export interface PlacedRobotCellComponentResult {
  readonly doc: StudioDoc;
  readonly instanceId: string;
  readonly position: CellVec3;
  readonly rotation: CellVec3;
  readonly grounded: boolean;
  readonly worldFrames: readonly RobotCellReferenceFrame[];
}

function transformPoint(R: readonly number[], t: CellVec3, p: CellVec3): CellVec3 {
  return Object.freeze([
    r3(R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + t[0]),
    r3(R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + t[1]),
    r3(R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2]),
  ]);
}

function transformVector(R: readonly number[], v: CellVec3): CellVec3 {
  return Object.freeze([
    r3(R[0] * v[0] + R[1] * v[1] + R[2] * v[2]),
    r3(R[3] * v[0] + R[4] * v[1] + R[5] * v[2]),
    r3(R[6] * v[0] + R[7] * v[1] + R[8] * v[2]),
  ]);
}

/**
 * Standard placement procedure: inserts a parametric cell component into an assembly
 * as a named `PartInstance`, grounds it (default `true` for floor-mounted cell equipment)
 * or solves an optional mate, and returns its reference frames in assembly world coordinates.
 */
export function placeRobotCellComponent(
  doc: StudioDoc,
  artifact: RobotCellComponentArtifact,
  options: PlaceRobotCellComponentOptions,
): PlacedRobotCellComponentResult {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.nodes)) {
    throw new RobotCellError(ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT, 'A valid target StudioDoc is required.');
  }
  if (!artifact || typeof artifact !== 'object' || artifact.schema !== ROBOT_CELL_COMPONENT_SCHEMA) {
    throw new RobotCellError(ROBOT_CELL_ERROR_CODES.INVALID_COMPONENT_KIND, 'A valid RobotCellComponentArtifact is required.');
  }
  if (options === undefined || options === null) {
    throw new RobotCellError(ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT, 'placeRobotCellComponent requires an options object.');
  }
  const safeOptions = assertSafeObject(options, 'placeRobotCellComponent options');
  if (safeOptions.mate !== undefined) {
    const safeMate = assertSafeObject(safeOptions.mate, 'placeRobotCellComponent options.mate');
    if (safeMate.a === undefined || safeMate.a === null) {
      throw new RobotCellError(ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT, 'placeRobotCellComponent options.mate.a is required.');
    }
    assertSafeObject(safeMate.a, 'placeRobotCellComponent options.mate.a');
  }
  const position = assertVec3(safeOptions.position, 'placement.position');
  const rotation = safeOptions.rotation !== undefined ? assertVec3(safeOptions.rotation, 'placement.rotation') : ORIGIN_ZERO;
  const grounded = safeOptions.grounded !== undefined ? Boolean(safeOptions.grounded) : !safeOptions.mate;
  const instanceName = assertSafeName(safeOptions.name, artifact.name, 'placement.name');

  const added = addPart(doc, {
    name: instanceName,
    doc: artifact.doc,
    position: [position[0], position[1], position[2]],
    rotation: [rotation[0], rotation[1], rotation[2]],
    grounded,
  });

  let nextDoc = added.doc;
  if (options.mate) {
    const mated = addMate(nextDoc, {
      kind: options.mate.kind,
      a: options.mate.a,
      b: { part: added.id, face: options.mate.bFace },
      ...(options.mate.distance !== undefined ? { distance: options.mate.distance } : {}),
      ...(options.mate.angle !== undefined ? { angle: options.mate.angle } : {}),
      ...(options.mate.flip !== undefined ? { flip: options.mate.flip } : {}),
    });
    nextDoc = mated.doc;
  }

  const placedInst = (nextDoc.instances ?? []).find(i => i.id === added.id)!;
  const finalPos: CellVec3 = Object.freeze([placedInst.position[0], placedInst.position[1], placedInst.position[2]]);
  const finalRot: CellVec3 = Object.freeze([placedInst.rotation[0], placedInst.rotation[1], placedInst.rotation[2]]);
  const R = rotationMatrix([finalRot[0], finalRot[1], finalRot[2]]);

  const worldFrames = Object.freeze(
    artifact.frames.map(f =>
      Object.freeze({
        ...f,
        origin: transformPoint(R, finalPos, f.origin),
        direction: transformVector(R, f.direction),
        up: transformVector(R, f.up),
      }),
    ),
  );

  return {
    doc: nextDoc,
    instanceId: added.id,
    position: finalPos,
    rotation: finalRot,
    grounded: Boolean(placedInst.grounded),
    worldFrames,
  };
}

export type RobotCellPlacementFindingCode =
  | 'UNGROUNDED_FLOATING'
  | 'ORIGIN_ABANDONED'
  | 'FLOOR_GAP'
  | 'FLOOR_PENETRATION';

export interface RobotCellPlacementFinding {
  readonly code: RobotCellPlacementFindingCode;
  readonly severity: 'error' | 'warning';
  readonly instanceId: string;
  readonly instanceName: string;
  readonly message: string;
  readonly position?: CellVec3;
  readonly minZMm?: number;
}

export interface RobotCellPlacementAuditOptions {
  /** Floor plane elevation in mm (default 0). */
  readonly floorZMm?: number;
  /** Tolerance in mm for origin-abandonment & floor contact checks (default 1.0 mm). */
  readonly toleranceMm?: number;
  /** Optional instance IDs that represent elevated robot links (skip floor-contact check; still require mates/grounding). */
  readonly elevatedInstanceIds?: readonly string[];
  /** Evaluate B-Rep bounds to verify floor contact for floor-mounted cell equipment (default true). */
  readonly checkFloorContact?: boolean;
}

export interface RobotCellPlacementAuditReport {
  readonly ok: boolean;
  readonly status: 'pass' | 'fail';
  readonly findings: readonly RobotCellPlacementFinding[];
  readonly summary: {
    readonly totalInstances: number;
    readonly groundedCount: number;
    readonly matedCount: number;
    readonly floatingCount: number;
    readonly originAbandonedCount: number;
    readonly floorIssueCount: number;
  };
}

function isNearOrigin(pos: readonly number[], tol: number): boolean {
  return Math.hypot(pos[0] ?? 0, pos[1] ?? 0, pos[2] ?? 0) <= tol;
}

/**
 * Audits robot cell placement conventions:
 *  - Flags floating / unconstrained instances (neither `grounded: true` nor participating in any mate).
 *  - Flags origin-abandoned instances left at `[0, 0, 0]` (especially stacked on the base or each other).
 *  - Optionally checks floor-mounted cell equipment Z-elevation against `floorZMm`.
 */
export function auditRobotCellPlacement(
  doc: StudioDoc,
  options?: RobotCellPlacementAuditOptions,
): RobotCellPlacementAuditReport {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.nodes)) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
      'auditRobotCellPlacement requires a valid StudioDoc.',
    );
  }
  const safeOptions = assertSafeObject(options, 'auditRobotCellPlacement options');
  const floorZ = safeOptions.floorZMm === undefined ? 0 : safeOptions.floorZMm;
  const tol = safeOptions.toleranceMm === undefined ? 1.0 : safeOptions.toleranceMm;
  if (typeof floorZ !== 'number' || !Number.isFinite(floorZ) || typeof tol !== 'number' || !Number.isFinite(tol) || tol < 0) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE,
      'auditRobotCellPlacement requires finite floorZMm and non-negative toleranceMm.',
    );
  }
  if (
    safeOptions.elevatedInstanceIds !== undefined &&
    (!Array.isArray(safeOptions.elevatedInstanceIds) ||
      safeOptions.elevatedInstanceIds.some(id => typeof id !== 'string'))
  ) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
      'auditRobotCellPlacement.elevatedInstanceIds must be an array of instance ID strings.',
    );
  }
  const elevatedSet = new Set((safeOptions.elevatedInstanceIds as readonly string[] | undefined) ?? []);
  const checkFloor = safeOptions.checkFloorContact !== false;

  const instances = doc.instances ?? [];
  const mates = doc.mates ?? [];
  const matedIds = new Set<string>();
  for (const m of mates) {
    matedIds.add(m.a.part.split('/')[0]);
    matedIds.add(m.b.part.split('/')[0]);
  }

  const baseHasGeometry = doc.nodes.length > 0;
  const findings: RobotCellPlacementFinding[] = [];
  let groundedCount = 0;
  let matedCount = 0;
  let floatingCount = 0;
  let originAbandonedCount = 0;
  let floorIssueCount = 0;

  const unmatedAtOrigin = instances.filter(
    inst => !matedIds.has(inst.id) && isNearOrigin(inst.position, tol),
  );

  for (const inst of instances) {
    const isGrounded = Boolean(inst.grounded);
    const isMated = matedIds.has(inst.id);
    if (isGrounded) groundedCount++;
    if (isMated) matedCount++;

    if (!isGrounded && !isMated) {
      floatingCount++;
      findings.push({
        code: 'UNGROUNDED_FLOATING',
        severity: 'error',
        instanceId: inst.id,
        instanceName: inst.name,
        position: Object.freeze([inst.position[0], inst.position[1], inst.position[2]]),
        message: `Instance "${inst.name}" (${inst.id}) is floating: neither grounded nor constrained by any mate.`,
      });
    }

    if (!isMated && isNearOrigin(inst.position, tol) && (baseHasGeometry || unmatedAtOrigin.length > 1)) {
      originAbandonedCount++;
      findings.push({
        code: 'ORIGIN_ABANDONED',
        severity: 'error',
        instanceId: inst.id,
        instanceName: inst.name,
        position: Object.freeze([inst.position[0], inst.position[1], inst.position[2]]),
        message: `Instance "${inst.name}" (${inst.id}) was left unplaced at origin [0, 0, 0].`,
      });
    }

    if (checkFloor && !isMated && !elevatedSet.has(inst.id)) {
      const ev = evaluateDoc(inst.doc, 0, 4, false);
      if (ev.ok && ev.bodies.length > 0) {
        const R = rotationMatrix(inst.rotation);
        const placedBodies = ev.bodies.map(b =>
          placeBody(
            {
              ...b,
              mesh: {
                ...b.mesh,
                positions: b.mesh.positions.slice(),
                normals: b.mesh.normals.slice(),
                edgeLines: b.mesh.edgeLines.slice(),
              },
            },
            R,
            inst.position,
          ),
        );
        const bounds = boundsOf(placedBodies);
        const minZ = r3(bounds.min[2]);
        if (minZ > floorZ + tol) {
          floorIssueCount++;
          findings.push({
            code: 'FLOOR_GAP',
            severity: 'error',
            instanceId: inst.id,
            instanceName: inst.name,
            minZMm: minZ,
            message: `Floor-mounted instance "${inst.name}" (${inst.id}) floats ${r3(minZ - floorZ)} mm above floor Z=${floorZ} mm.`,
          });
        } else if (minZ < floorZ - tol) {
          floorIssueCount++;
          findings.push({
            code: 'FLOOR_PENETRATION',
            severity: 'error',
            instanceId: inst.id,
            instanceName: inst.name,
            minZMm: minZ,
            message: `Floor-mounted instance "${inst.name}" (${inst.id}) penetrates ${r3(floorZ - minZ)} mm below floor Z=${floorZ} mm.`,
          });
        }
      }
    }
  }

  const ok = findings.every(f => f.severity !== 'error');
  return {
    ok,
    status: ok ? 'pass' : 'fail',
    findings: Object.freeze(findings),
    summary: {
      totalInstances: instances.length,
      groundedCount,
      matedCount,
      floatingCount,
      originAbandonedCount,
      floorIssueCount,
    },
  };
}

// ---------------------------------------------------------------------------
// Complete Sample Robot Cell Assembly & E2E Flow Verification
// ---------------------------------------------------------------------------

export interface SampleRobotCellAssembly {
  readonly doc: StudioDoc;
  readonly robotBaseId: 'base';
  readonly robotLinkIds: readonly [string, string];
  readonly conveyorId: string;
  readonly workTableId: string;
  readonly safetyFenceId: string;
  readonly conveyorPickWorldPoint: CellVec3;
  readonly tablePlaceWorldPoint: CellVec3;
  readonly tcpFrameName: 'tcp';
  readonly motionName: 'pick_and_place';
  readonly jointKeys: readonly [string, string];
}

function makeRobotArmLinkDoc(
  lengthMm: number,
  widthMm: number,
  thicknessMm: number,
  hole1Radius: number,
  hole2OffsetX?: number,
  hole2Radius?: number,
): StudioDoc {
  const halfW = widthMm / 2;
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-halfW, -halfW],
    max: [lengthMm - halfW, halfW],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: thicknessMm,
  });
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [0, 0],
    radius: hole1Radius,
  });
  if (hole2OffsetX !== undefined && hole2Radius !== undefined) {
    doc = withNode(doc, {
      kind: 'hole',
      parent: { node: 2, side: 'solid' },
      center: [hole2OffsetX, 0],
      radius: hole2Radius,
    });
  }
  return doc;
}

/**
 * Builds a complete, interference-free sample robotic pick-and-place cell:
 *   - 2-DOF articulated SCARA robot arm (`base` pedestal + `RobotArm1` + `RobotArm2` + `tcp` frame + `pick_and_place` motion)
 *   - Grounded parametric `conveyor` at `[440, 0, 0]` (pick surface at `[440, 0, 560]`)
 *   - Grounded parametric `work_table` at `[0, 440, 0]` (place surface at `[0, 440, 560]`)
 *   - Grounded parametric `safety_fence` at `[0, -680, 0]` with access doorway
 */
export async function buildSampleRobotCellAssembly(): Promise<SampleRobotCellAssembly> {
  // 1. Robot base pedestal standing on Z=0..580 with central shoulder bore at [0, 0]
  let baseDoc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      pedestalWidth: 220,
      pedestalHeight: 580,
    },
  };
  baseDoc = withNode(baseDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-110, -110],
    max: [110, 110],
  });
  baseDoc = withNode(baseDoc, {
    kind: 'extrude',
    sketch: 0,
    height: 580,
  });
  baseDoc = withNode(baseDoc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [0, 0],
    radius: 25,
  });

  // 2. Add 2-DOF articulated robot links (`arm_1`: 240 mm pivot-to-pivot, `arm_2`: 200 mm to TCP)
  const arm1Doc = makeRobotArmLinkDoc(300, 60, 30, 25, 240, 20);
  const arm2Doc = makeRobotArmLinkDoc(250, 50, 25, 20);

  const addedArm1 = addPart(baseDoc, { name: 'RobotArm1', doc: arm1Doc, position: [0, 0, 580], rotation: [0, 0, 0] });
  let doc = addedArm1.doc;
  const arm1Id = addedArm1.id;

  const addedArm2 = addPart(doc, { name: 'RobotArm2', doc: arm2Doc, position: [240, 0, 610], rotation: [0, 0, 0] });
  doc = addedArm2.doc;
  const arm2Id = addedArm2.id;

  // Revolute shoulder joint (`base~arm1Id`) and elbow joint (`arm1Id~arm2Id`)
  doc = addMate(doc, { kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: arm1Id, face: 'n2.side0' } }).doc;
  doc = addMate(doc, { kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: arm1Id, face: 'n1.bottom' } }).doc;
  doc = addMate(doc, { kind: 'concentric', a: { part: arm1Id, face: 'n3.side0' }, b: { part: arm2Id, face: 'n2.side0' } }).doc;
  doc = addMate(doc, { kind: 'coincident', a: { part: arm1Id, face: 'n1.top' }, b: { part: arm2Id, face: 'n1.bottom' } }).doc;

  // 3. Place parametric cell equipment (conveyor, work_table, safety_fence) grounded cleanly on Z=0
  const conveyor = createConveyorComponent({
    name: 'InfeedConveyor',
    length: 700,
    width: 250,
    height: 550,
    beltDirection: '+y',
    deckThickness: 60,
    railHeight: 15,
    legWidth: 45,
  });
  const placedConveyor = placeRobotCellComponent(doc, conveyor, {
    position: [440, 0, 0],
    grounded: true,
  });
  doc = placedConveyor.doc;

  const workTable = createWorkTableComponent({
    name: 'AssemblyWorkTable',
    length: 500,
    width: 360,
    height: 550,
    topThickness: 40,
    legSection: 45,
  });
  const placedTable = placeRobotCellComponent(doc, workTable, {
    position: [0, 440, 0],
    grounded: true,
  });
  doc = placedTable.doc;

  const safetyFence = createSafetyFenceComponent({
    name: 'FrontSafetyFence',
    panelWidth: 800,
    panelCount: 3,
    height: 1800,
    doorWidth: 700,
    doorPosition: 1200,
    postSize: 50,
    panelThickness: 20,
  });
  const placedFence = placeRobotCellComponent(doc, safetyFence, {
    position: [0, -680, 0],
    grounded: true,
  });
  doc = placedFence.doc;

  // 4. Configure robot joint limits, TCP tool frame at arm_2 tip [200, 0, 0], and pick-and-place motion
  const j1 = `base~${arm1Id}`;
  const j2 = `${arm1Id}~${arm2Id}`;
  doc = withJoints(doc, {
    joints: {
      [j1]: { lower: -160, upper: 160, effort: 5000, velocity: 180 },
      [j2]: { lower: -150, upper: 150, effort: 3000, velocity: 180 },
    },
  });
  doc = withFrames(doc, {
    tcp: { link: arm2Id, position: [200, 0, 0], rotation: [0, 0, 0], kind: 'tool' },
  });

  const evalFn = async (d: StudioDoc): Promise<EvalResult | null> => evaluateDoc(d, 0, 6, false);
  const baseEv = evaluateDoc(doc, 0, 6, false);
  if (!baseEv.ok) {
    throw new RobotCellError(ROBOT_CELL_ERROR_CODES.EVALUATION_FAILED, `Sample robot cell base evaluation failed: ${baseEv.error.title}`);
  }
  let view = await robotViewOf(doc, baseEv.bodies, evalFn);
  // Waypoint 0: home [0, 0] (conveyor pick), Waypoint 1: standby [-40, 45], Waypoint 2: conveyor pick [0, 0], Waypoint 3: table place [90, 0]
  doc = withWaypoint(view, {
    motion: 'pick_and_place',
    values: { [j1]: -40, [j2]: 45 },
    limits: { default: { velocity: 90, acceleration: 180 } },
  });
  view = { ...view, doc };
  doc = withWaypoint(view, {
    motion: 'pick_and_place',
    values: { [j1]: 0, [j2]: 0 },
  });
  view = { ...view, doc };
  doc = withWaypoint(view, {
    motion: 'pick_and_place',
    values: { [j1]: 90, [j2]: 0 },
  });

  const pickFrame = placedConveyor.worldFrames.find(f => f.name === 'pick')!;
  const placeFrame = placedTable.worldFrames.find(f => f.name === 'mount')!;

  return {
    doc,
    robotBaseId: 'base',
    robotLinkIds: Object.freeze([arm1Id, arm2Id] as const),
    conveyorId: placedConveyor.instanceId,
    workTableId: placedTable.instanceId,
    safetyFenceId: placedFence.instanceId,
    conveyorPickWorldPoint: pickFrame.origin,
    tablePlaceWorldPoint: placeFrame.origin,
    tcpFrameName: 'tcp',
    motionName: 'pick_and_place',
    jointKeys: Object.freeze([j1, j2] as const),
  };
}

export interface CellInterferencePair {
  readonly partA: string;
  readonly partB: string;
  readonly overlapVolumeMm3: number;
}

export interface RobotCellEndToEndReport {
  readonly ok: boolean;
  readonly placementAudit: RobotCellPlacementAuditReport;
  readonly interference: {
    readonly ok: boolean;
    readonly checkedPairs: number;
    readonly interferences: readonly CellInterferencePair[];
  };
  readonly bom: {
    readonly ok: boolean;
    readonly lineCount: number;
    readonly totalMassG: number;
    readonly items: readonly string[];
    readonly panelData: BomPanelData;
  };
  readonly motionReach: {
    readonly ok: boolean;
    readonly motionName: string;
    readonly durationSec: number;
    readonly sampleCount: number;
    readonly motionClear: boolean;
    readonly minPickXyDistanceMm: number;
    readonly pickHoverClearanceZMm: number;
    readonly bestPickTimeSec: number;
    readonly bestPickTcpPosition: CellVec3;
  };
}

interface WorldSolidEntry {
  readonly partId: string;
  readonly brep: Brep;
  readonly min: CellVec3;
  readonly max: CellVec3;
}

function aabbsOverlap(aMin: CellVec3, aMax: CellVec3, bMin: CellVec3, bMax: CellVec3, eps = 1e-4): boolean {
  return (
    aMin[0] < bMax[0] - eps &&
    bMin[0] < aMax[0] - eps &&
    aMin[1] < bMax[1] - eps &&
    bMin[1] < aMax[1] - eps &&
    aMin[2] < bMax[2] - eps &&
    bMin[2] < aMax[2] - eps
  );
}

function toWorldBrep(brep: Brep, R: readonly number[], t: CellVec3): Brep {
  return transformBrep(brep, {
    matrix: [R[0], R[1], R[2], R[3], R[4], R[5], R[6], R[7], R[8]],
    offset: [t[0], t[1], t[2]],
  });
}

function collectWorldSolids(doc: StudioDoc): {
  readonly baseBodies: readonly BodyResult[];
  readonly solids: readonly WorldSolidEntry[];
  readonly evalMap: ReadonlyMap<StudioDoc, EvalResult>;
} {
  const evalMap = new Map<StudioDoc, EvalResult>();
  const solids: WorldSolidEntry[] = [];

  const baseEv = evaluateDoc(doc, 0, 6, false);
  if (!baseEv.ok) {
    throw new RobotCellError(ROBOT_CELL_ERROR_CODES.EVALUATION_FAILED, `Base evaluation failed: ${baseEv.error.title}`);
  }
  evalMap.set(doc, baseEv);

  const baseSnap = snapshotOf(doc);
  baseSnap.outputs.forEach((out, idx) => {
    const body = baseEv.bodies[idx];
    if (!out.brep || !body) return;
    solids.push({
      partId: 'base',
      brep: out.brep,
      min: Object.freeze([body.mesh.bounds.min[0], body.mesh.bounds.min[1], body.mesh.bounds.min[2]]),
      max: Object.freeze([body.mesh.bounds.max[0], body.mesh.bounds.max[1], body.mesh.bounds.max[2]]),
    });
  });

  for (const inst of doc.instances ?? []) {
    const ev = evaluateDoc(inst.doc, 0, 6, false);
    if (!ev.ok) {
      throw new RobotCellError(ROBOT_CELL_ERROR_CODES.EVALUATION_FAILED, `Instance "${inst.id}" evaluation failed: ${ev.error.title}`);
    }
    evalMap.set(inst.doc, ev);
    const snap = snapshotOf(inst.doc);
    const R = rotationMatrix(inst.rotation);
    const t: CellVec3 = Object.freeze([inst.position[0], inst.position[1], inst.position[2]]);
    snap.outputs.forEach((out, idx) => {
      const body = ev.bodies[idx];
      if (!out.brep || !body) return;
      const placed = placeBody(
        {
          ...body,
          mesh: {
            ...body.mesh,
            positions: body.mesh.positions.slice(),
            normals: body.mesh.normals.slice(),
            edgeLines: body.mesh.edgeLines.slice(),
          },
        },
        R,
        [t[0], t[1], t[2]],
      );
      solids.push({
        partId: inst.id,
        brep: toWorldBrep(out.brep, R, t),
        min: Object.freeze([placed.mesh.bounds.min[0], placed.mesh.bounds.min[1], placed.mesh.bounds.min[2]]),
        max: Object.freeze([placed.mesh.bounds.max[0], placed.mesh.bounds.max[1], placed.mesh.bounds.max[2]]),
      });
    });
  }

  return { baseBodies: baseEv.bodies, solids, evalMap };
}

/**
 * Executes the complete `#4933` robot cell verification flow:
 *  1. Placement convention audit (zero floating, zero origin-abandoned, floor contact)
 *  2. Full-cell pairwise solid interference check across robot + cell equipment
 *  3. Full-cell BOM rollup via `bomPanelDataOf`
 *  4. Robot motion replay (`playMotion` + `checkMotion`) verifying TCP reaches the conveyor pick point
 */
export async function verifyRobotCellEndToEnd(
  cell: SampleRobotCellAssembly,
  options?: {
    readonly xyReachToleranceMm?: number;
    readonly motionSamples?: number;
  },
): Promise<RobotCellEndToEndReport> {
  if (cell === undefined || cell === null) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
      'verifyRobotCellEndToEnd requires a valid SampleRobotCellAssembly.',
    );
  }
  const safeCell = assertSafeObject(cell, 'verifyRobotCellEndToEnd cell');
  const cellDoc = safeCell.doc as StudioDoc | undefined;
  if (!cellDoc || typeof cellDoc !== 'object' || Array.isArray(cellDoc) || !Array.isArray(cellDoc.nodes)) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
      'verifyRobotCellEndToEnd requires a valid cell.doc StudioDoc.',
    );
  }
  if (!Array.isArray(safeCell.robotLinkIds) || safeCell.robotLinkIds.some(id => typeof id !== 'string')) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
      'verifyRobotCellEndToEnd requires cell.robotLinkIds as an array of instance IDs.',
    );
  }
  if (typeof safeCell.motionName !== 'string' || !safeCell.motionName.trim()) {
    throw new RobotCellError(
      ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
      'verifyRobotCellEndToEnd requires a non-empty cell.motionName.',
    );
  }
  assertVec3(safeCell.conveyorPickWorldPoint, 'cell.conveyorPickWorldPoint');

  const safeOptions = assertSafeObject(options, 'verifyRobotCellEndToEnd options');
  const xyTol = safeOptions.xyReachToleranceMm === undefined ? 2.0 : safeOptions.xyReachToleranceMm;
  if (typeof xyTol !== 'number' || !Number.isFinite(xyTol) || xyTol <= 0) {
    throw new RobotCellError(ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE, 'xyReachToleranceMm must be positive and finite.');
  }
  const motionSamples = assertIntegerInRange(
    safeOptions.motionSamples,
    31,
    'verifyRobotCellEndToEnd.motionSamples',
    2,
    1000,
  );

  // 1. Placement audit
  const placementAudit = auditRobotCellPlacement(cell.doc, {
    elevatedInstanceIds: cell.robotLinkIds,
    floorZMm: 0,
    toleranceMm: 1.0,
  });

  // 2. Full-cell solid interference check
  const { baseBodies, solids, evalMap } = collectWorldSolids(cell.doc);
  const interferences: CellInterferencePair[] = [];
  let checkedPairs = 0;
  const seenPartPairs = new Set<string>();

  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      const a = solids[i];
      const b = solids[j];
      if (a.partId === b.partId) continue;
      const pairKey = a.partId < b.partId ? `${a.partId}|${b.partId}` : `${b.partId}|${a.partId}`;
      if (!seenPartPairs.has(pairKey)) {
        seenPartPairs.add(pairKey);
        checkedPairs++;
      }
      if (!aabbsOverlap(a.min, a.max, b.min, b.max, 0.05)) continue;
      // Exact analytic B-Rep intersection volume check when world AABBs overlap
      let overlapVol = 0;
      const inter = booleanAnalytic(a.brep, b.brep, 'intersection', { allowEmpty: true });
      if (inter.faces.length > 0) {
        const mp = brepMassProperties(inter, 1.0);
        if (Number.isFinite(mp.volume) && mp.volume > 0) {
          overlapVol = mp.volume;
        }
      }
      if (overlapVol > 1e-3) {
        interferences.push({
          partA: a.partId,
          partB: b.partId,
          overlapVolumeMm3: r3(overlapVol),
        });
      }
    }
  }

  // 3. Full-cell BOM rollup
  const bomData = bomPanelDataOf(cell.doc, d => evalMap.get(d) ?? evaluateDoc(d, 0, 6, false), 'RobotCellBase');
  const bomItems = bomData.bom.lines.map(l => l.item);
  const totalMassG = r3(bomData.view.parts.reduce((sum, part) => sum + (Number.isFinite(part.mass) ? part.mass : 0), 0));
  const bomOk = bomData.bom.lines.length >= 4 && totalMassG > 0;

  // 4. Robot motion replay & conveyor pick-point reach verification
  const evalFn = async (d: StudioDoc): Promise<EvalResult | null> => evalMap.get(d) ?? evaluateDoc(d, 0, 6, false);
  const view = await robotViewOf(cell.doc, baseBodies, evalFn);
  const tree = treeOf(view);
  const playback = playMotion(view, cell.motionName, motionSamples, tree);
  const motionCheck = checkMotion(view, cell.motionName, tree);

  let minPickXyDist = Infinity;
  let pickHoverZ = Number.NaN;
  let bestPickTime = 0;
  let bestPickPos: CellVec3 = ORIGIN_ZERO;

  for (const sample of playback.samples) {
    const p = poseOf(view, jointValuesIn(tree, sample.values), tree, false).reply;
    const tcp = p.frames?.find(f => f.frame === cell.tcpFrameName);
    if (!tcp) continue;
    const dx = tcp.position[0] - cell.conveyorPickWorldPoint[0];
    const dy = tcp.position[1] - cell.conveyorPickWorldPoint[1];
    const xyDist = Math.hypot(dx, dy);
    if (xyDist < minPickXyDist) {
      minPickXyDist = xyDist;
      pickHoverZ = tcp.position[2] - cell.conveyorPickWorldPoint[2];
      bestPickTime = sample.time;
      bestPickPos = Object.freeze([r3(tcp.position[0]), r3(tcp.position[1]), r3(tcp.position[2])]);
    }
  }

  const reachOk =
    motionCheck.clear === true &&
    Number.isFinite(minPickXyDist) &&
    minPickXyDist <= xyTol &&
    Number.isFinite(pickHoverZ) &&
    pickHoverZ >= 0;

  return {
    ok: placementAudit.ok && interferences.length === 0 && bomOk && reachOk,
    placementAudit,
    interference: {
      ok: interferences.length === 0,
      checkedPairs,
      interferences: Object.freeze(interferences),
    },
    bom: {
      ok: bomOk,
      lineCount: bomData.bom.lines.length,
      totalMassG,
      items: Object.freeze(bomItems),
      panelData: bomData,
    },
    motionReach: {
      ok: reachOk,
      motionName: cell.motionName,
      durationSec: playback.duration,
      sampleCount: playback.samples.length,
      motionClear: motionCheck.clear,
      minPickXyDistanceMm: r3(minPickXyDist),
      pickHoverClearanceZMm: r3(pickHoverZ),
      bestPickTimeSec: bestPickTime,
      bestPickTcpPosition: bestPickPos,
    },
  };
}
