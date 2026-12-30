// Vector Network Planar Graph Engine & 2D Sketch Booleans (#3513) — Public Types.
import type { CurveRegion2 } from '@barocss/cad';
import type { SketchNode } from '../../doc/types';
import type { DetectedSketchRegion } from '../autoRegions';
import type { P2 } from '../profile';
import type { SketchShape } from '../types';

export interface VectorNetworkVertex {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** Pinned vertex that cannot move during rubber-band drags or constraint solves. */
  readonly fixed?: boolean;
  /** Non-destructive per-vertex fillet radius in mm (`0` or omitted = sharp corner). */
  readonly cornerRadius?: number;
}

export type VectorNetworkEdgeKind = 'line' | 'arc' | 'bezier';

export interface VectorNetworkEdge {
  readonly id: string;
  readonly startVertexId: string;
  readonly endVertexId: string;
  readonly kind: VectorNetworkEdgeKind;
  /** Circular arc bulge (`tan(sweep/4)`) when `kind === 'arc'`. Positive = CCW, negative = CW. */
  readonly bulge?: number;
  /** First cubic Bézier control point in sketch-plane mm when `kind === 'bezier'`. */
  readonly cp1?: P2;
  /** Second cubic Bézier control point in sketch-plane mm when `kind === 'bezier'`. */
  readonly cp2?: P2;
  /** Construction edges participate in snapping/constraints but do not bound enclosed regions. */
  readonly construction?: boolean;
  /** Optional construction role: marks this segment as a revolve axis for crossing checks (#3555). */
  readonly revolveAxis?: boolean;
}

export type VectorNetworkConstraint =
  | { readonly id: string; readonly kind: 'fixed'; readonly vertexId: string; readonly x?: number; readonly y?: number }
  | { readonly id: string; readonly kind: 'distance'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'horizontal'; readonly aVertexId: string; readonly bVertexId: string }
  | { readonly id: string; readonly kind: 'vertical'; readonly aVertexId: string; readonly bVertexId: string };

export type RegionFeatureRole = 'active' | 'hole' | 'inactive';
export type RegionFeatureOperation = 'extrude' | 'cut' | 'revolve' | 'loft';
export type RegionFeatureDirection = 'positive' | 'negative' | 'symmetric';

export interface VectorNetworkRegionBinding {
  readonly regionId: string;
  readonly role: RegionFeatureRole;
  readonly operation?: RegionFeatureOperation;
  readonly depth?: number;
  readonly direction?: RegionFeatureDirection;
  readonly label?: string;
}

export interface VectorNetwork {
  readonly vertices: readonly VectorNetworkVertex[];
  readonly edges: readonly VectorNetworkEdge[];
  readonly constraints?: readonly VectorNetworkConstraint[];
  readonly regionBindings?: readonly VectorNetworkRegionBinding[];
}

export interface VectorNetworkSplitResult {
  readonly network: VectorNetwork;
  readonly junctionVertexId: string;
  readonly firstEdgeId: string;
  readonly secondEdgeId: string;
  readonly splitParameter: number;
}

export interface VectorNetworkBranchResult extends VectorNetworkSplitResult {
  readonly branchEdgeId: string;
  readonly targetVertexId: string;
  readonly junctionDegree: number;
}

export interface VectorNetworkDragOptions {
  readonly tolerance?: number;
  readonly dragWeight?: number;
  readonly regionTolerance?: number;
}

export interface VectorNetworkDragResult {
  readonly network: VectorNetwork;
  readonly regions: readonly DetectedSketchRegion[];
  readonly converged: boolean;
  readonly maxResidual: number;
  readonly movedVertexIds: readonly string[];
}

export interface VectorNetworkBendOptions {
  /** `'arc'` (default CAD mode: exact circular arc) or `'bezier'` (cubic Bézier passing through drag point). */
  readonly mode?: 'arc' | 'bezier';
  /** Optional explicit circular arc radius (mm) when `mode === 'arc'`. */
  readonly radius?: number;
}

export interface VectorNetworkBendResult {
  readonly network: VectorNetwork;
  readonly edge: VectorNetworkEdge;
  readonly mode: 'arc' | 'bezier';
  /** Exact arc radius in mm when `mode === 'arc'`. */
  readonly radius?: number;
  /** Exact arc center in mm when `mode === 'arc'`. */
  readonly center?: P2;
  /** Exact signed sweep angle in radians when `mode === 'arc'`. */
  readonly sweep?: number;
  /** Live-updated minimal enclosed regions after bending the edge. */
  readonly regions: readonly DetectedSketchRegion[];
}

export interface VectorNetworkDeleteResult {
  readonly network: VectorNetwork;
  readonly regions: readonly DetectedSketchRegion[];
  readonly removedVertexIds: readonly string[];
  readonly removedEdgeIds: readonly string[];
  readonly createdEdgeIds: readonly string[];
}

export type SketchBooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude';

export type SketchBooleanOperand =
  | { readonly id: string; readonly kind: 'shapes'; readonly shapes: readonly SketchShape[]; readonly label?: string }
  | { readonly id: string; readonly kind: 'network'; readonly network: VectorNetwork; readonly label?: string }
  | { readonly id: string; readonly kind: 'regions'; readonly regions: readonly CurveRegion2[]; readonly label?: string };

export interface SketchBooleanGroup {
  readonly id: string;
  readonly operation: SketchBooleanOp;
  readonly operands: readonly SketchBooleanOperand[];
}

export interface SketchBooleanResult {
  readonly operation: SketchBooleanOp;
  readonly regions: readonly DetectedSketchRegion[];
  readonly elementaryRegions: readonly DetectedSketchRegion[];
  readonly selectedElementaryIds: readonly string[];
  readonly area: number;
  readonly node: SketchNode | null;
}

export interface RegionFeaturePlanEntry {
  readonly regionId: string;
  readonly role: RegionFeatureRole;
  readonly operation: RegionFeatureOperation;
  readonly depth: number;
  readonly direction: RegionFeatureDirection;
  readonly area: number;
  readonly holeRegionIds: readonly string[];
  readonly node: SketchNode;
  readonly label?: string;
}

export interface RegionFeaturePlan {
  readonly entries: readonly RegionFeaturePlanEntry[];
  readonly detectedRegions: readonly DetectedSketchRegion[];
  readonly holeRegionIds: readonly string[];
  readonly inactiveRegionIds: readonly string[];
}
