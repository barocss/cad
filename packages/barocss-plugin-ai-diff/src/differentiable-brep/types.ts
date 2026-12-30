/**
 * #3505 — Differentiable B-Rep public and internal dual-number types.
 */

// ─── Public Types ────────────────────────────────────────────────────────────

export interface DualScalar {
  readonly value: number;
  readonly grad: Readonly<Record<string, number>>;
}

export interface DualVec3 {
  readonly x: DualScalar;
  readonly y: DualScalar;
  readonly z: DualScalar;
}

export type DifferentiableExpr =
  | number
  | string
  | { readonly op: 'add' | 'sub' | 'mul' | 'div' | 'pow' | 'min' | 'max'; readonly left: DifferentiableExpr; readonly right: DifferentiableExpr }
  | { readonly op: 'neg' | 'sqrt' | 'sin' | 'cos' | 'abs'; readonly arg: DifferentiableExpr };

export interface DifferentiableParameterSpec {
  readonly name: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly unit?: 'mm' | 'deg' | 'ratio';
}

export type DifferentiableSketchConstraint =
  | { readonly kind: 'equal'; readonly target: string; readonly source: string }
  | { readonly kind: 'ratio'; readonly target: string; readonly source: string; readonly factor: number; readonly offset?: number }
  | { readonly kind: 'expression'; readonly target: string; readonly expr: DifferentiableExpr };

export type DifferentiableExtrudeProfile =
  | { readonly kind: 'rectangle'; readonly width: DifferentiableExpr; readonly depth: DifferentiableExpr }
  | { readonly kind: 'circle'; readonly radius: DifferentiableExpr }
  | { readonly kind: 'polygon'; readonly vertices: readonly (readonly [DifferentiableExpr, DifferentiableExpr])[] };

export interface DifferentiableExtrudeFeature {
  readonly kind: 'extrude';
  readonly id: string;
  readonly profile: DifferentiableExtrudeProfile;
  readonly height: DifferentiableExpr;
  readonly draftAngleDeg?: DifferentiableExpr;
  readonly origin?: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
  readonly operation?: 'add' | 'cut';
}

export type DifferentiableRevolveProfile =
  | { readonly kind: 'rectangle'; readonly innerRadius: DifferentiableExpr; readonly outerRadius: DifferentiableExpr; readonly height: DifferentiableExpr }
  | { readonly kind: 'trapezoid'; readonly bottomRadius: DifferentiableExpr; readonly topRadius: DifferentiableExpr; readonly height: DifferentiableExpr }
  | { readonly kind: 'torus'; readonly majorRadius: DifferentiableExpr; readonly minorRadius: DifferentiableExpr };

export interface DifferentiableRevolveFeature {
  readonly kind: 'revolve';
  readonly id: string;
  readonly profile: DifferentiableRevolveProfile;
  readonly angleDeg?: DifferentiableExpr;
  readonly origin?: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
  readonly operation?: 'add' | 'cut';
}

export interface DifferentiableFilletFeature {
  readonly kind: 'fillet';
  readonly id: string;
  readonly radius: DifferentiableExpr;
  readonly edgeLength: DifferentiableExpr;
  readonly edgeCount?: number;
  readonly convexity?: 'convex' | 'concave';
  readonly anchorPoint?: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
}

export interface DifferentiableShellFeature {
  readonly kind: 'shell';
  readonly id: string;
  readonly wallThickness: DifferentiableExpr;
  readonly outerWidth?: DifferentiableExpr;
  readonly outerDepth?: DifferentiableExpr;
  readonly outerHeight?: DifferentiableExpr;
  readonly openTopFace?: boolean;
  readonly origin?: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
}

export interface DifferentiableHoleFeature {
  readonly kind: 'hole';
  readonly id: string;
  readonly diameter: DifferentiableExpr;
  readonly depth: DifferentiableExpr;
  readonly center: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr];
  readonly axis?: readonly [number, number, number];
  readonly counterbore?: {
    readonly diameter: DifferentiableExpr;
    readonly depth: DifferentiableExpr;
  };
}

export type DifferentiableBrepFeature =
  | DifferentiableExtrudeFeature
  | DifferentiableRevolveFeature
  | DifferentiableFilletFeature
  | DifferentiableShellFeature
  | DifferentiableHoleFeature;

export type DifferentiableClearanceProbe =
  | {
      readonly id: string;
      readonly kind: 'face-to-plane';
      readonly faceId: string;
      readonly planePoint: readonly [number, number, number];
      readonly planeNormal: readonly [number, number, number];
    }
  | {
      readonly id: string;
      readonly kind: 'face-to-point';
      readonly faceId: string;
      readonly targetPoint: readonly [number, number, number];
    }
  | {
      readonly id: string;
      readonly kind: 'hole-to-edge';
      readonly holeFeatureId: string;
      readonly edgeCoord: DifferentiableExpr;
      readonly axis: 'x' | 'y';
    };

export interface DifferentiableCadModel {
  readonly parameters: readonly DifferentiableParameterSpec[];
  readonly constraints?: readonly DifferentiableSketchConstraint[];
  readonly features: readonly DifferentiableBrepFeature[];
  readonly clearanceProbes?: readonly DifferentiableClearanceProbe[];
  readonly densityKgPerM3?: number;
}

export interface DifferentiableFaceSample {
  readonly faceId: string;
  readonly featureId: string;
  readonly featureKind: DifferentiableBrepFeature['kind'];
  readonly pointMM: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly dPointDp: Readonly<Record<string, readonly [number, number, number]>>;
  readonly dNormalDp: Readonly<Record<string, readonly [number, number, number]>>;
}

export interface DifferentiableClearanceResult {
  readonly probeId: string;
  readonly clearanceMM: number;
  readonly dClearanceDp: Readonly<Record<string, number>>;
}

export interface DifferentiableFeatureContribution {
  readonly featureId: string;
  readonly kind: DifferentiableBrepFeature['kind'];
  readonly signedVolumeMM3: number;
  readonly dVolumeDp: Readonly<Record<string, number>>;
  readonly surfaceAreaDeltaMM2: number;
}

export interface DifferentiableBrepEvaluation {
  readonly parameterNames: readonly string[];
  readonly parameters: Readonly<Record<string, number>>;
  readonly volumeMM3: number;
  readonly dVolumeDp: Readonly<Record<string, number>>;
  readonly massKg: number;
  readonly dMassDp: Readonly<Record<string, number>>;
  readonly surfaceAreaMM2: number;
  readonly dSurfaceAreaDp: Readonly<Record<string, number>>;
  readonly centerOfMassMM: readonly [number, number, number];
  readonly dCenterOfMassDp: Readonly<Record<string, readonly [number, number, number]>>;
  readonly faces: readonly DifferentiableFaceSample[];
  readonly clearances: readonly DifferentiableClearanceResult[];
  readonly featureBreakdown: readonly DifferentiableFeatureContribution[];
}

export interface DifferentiableOptimizationObjective {
  readonly targetVolumeMM3?: number;
  readonly targetMassKg?: number;
  readonly minimizeVolumeWeight?: number;
  readonly targetCenterOfMassMM?: {
    readonly x?: number;
    readonly y?: number;
    readonly z?: number;
    readonly weight?: number;
  };
  readonly minClearanceMM?: number;
  readonly probeMinClearances?: Readonly<Record<string, number>>;
  readonly clearancePenaltyWeight?: number;
  readonly customLoss?: (evalResult: DifferentiableBrepEvaluation) => {
    readonly loss: number;
    readonly dLossDp: Readonly<Record<string, number>>;
  };
}

export interface DifferentiableOptimizationOptions {
  readonly maxIterations?: number;
  readonly tolerance?: number;
  readonly activeParameters?: readonly string[];
}

export interface DifferentiableOptimizationStep {
  readonly iteration: number;
  readonly loss: number;
  readonly gradNorm: number;
  readonly params: Readonly<Record<string, number>>;
}

export interface DifferentiableOptimizationResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly initialLoss: number;
  readonly finalLoss: number;
  readonly optimalParams: Readonly<Record<string, number>>;
  readonly evaluation: DifferentiableBrepEvaluation;
  readonly history: readonly DifferentiableOptimizationStep[];
}

// ─── Internal Dual-Number Engine Types ───────────────────────────────────────

export interface InternalDual {
  readonly v: number;
  readonly g: Float64Array;
}

export interface InternalDualVec3 {
  readonly x: InternalDual;
  readonly y: InternalDual;
  readonly z: InternalDual;
}

export interface InternalFaceDual {
  readonly faceId: string;
  readonly featureId: string;
  readonly featureKind: DifferentiableBrepFeature['kind'];
  readonly point: InternalDualVec3;
  readonly normal: InternalDualVec3;
}

export interface InternalHoleRecord {
  readonly featureId: string;
  readonly center: InternalDualVec3;
  readonly radius: InternalDual;
}

export interface InternalBoxEnvelope {
  readonly width: InternalDual;
  readonly depth: InternalDual;
  readonly height: InternalDual;
  readonly origin: InternalDualVec3;
}

export interface FeatureEvalOutput {
  readonly signedVolume: InternalDual;
  readonly firstMoment: InternalDualVec3;
  readonly surfaceAreaDelta: InternalDual;
  readonly faces: readonly InternalFaceDual[];
  readonly envelope?: InternalBoxEnvelope;
  readonly holeRecord?: InternalHoleRecord;
}
