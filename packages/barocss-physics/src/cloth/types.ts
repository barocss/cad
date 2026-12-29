export interface ClothDiagnostics {
  maxStructuralExtension: number;
  maxStructuralCompression: number;
  /** Distance to the sphere plus the collision offset, measured at vertices. */
  maxVertexPenetrationM: number;
  /** Distance to the sphere plus the collision offset, measured at closest points on triangles/edges. */
  maxTrianglePenetrationM: number;
  /** Maximum absolute strain across shear diagonal constraints. */
  maxShearStrain: number;
  /** Minimum ratio of current triangle area to rest triangle area (0 indicates collapsed/accordion-folded mesh). */
  minTriangleAreaRatio: number;
  maxPinDriftM: number;
  totalMassKg: number;
}


export interface ClothConstraint {
  a: number;
  b: number;
  rest: number;
  kind: 'stretch' | 'shear' | 'bend-distance';
  lambda: number;
  /** Optional per-constraint compliance override (m/N); defaults to profile compliance when omitted. */
  complianceMPerN?: number;
}

export interface ClothPinAnchor {
  readonly vertexIndex: number;
  /** 1 = hard fixed pin (inverseMass = 0), (0, 1) = soft weighted tether, 0 = free. */
  readonly weight: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  /** XPBD anchor compliance (m/N) for partial-weight pins (0 < weight < 1). */
  readonly complianceMPerN: number;
  lambda: number;
}

/** Internal topology and solver storage; never returned by the public world. */
export interface ClothSheet {
  positions: Float64Array;
  restPositions: Float64Array;
  inverseMasses: Float64Array;
  pins: number[];
  pinAnchors?: ClothPinAnchor[];
  triangles: Uint16Array | Uint32Array;
  constraints: ClothConstraint[];
  totalMassKg: number;
}
