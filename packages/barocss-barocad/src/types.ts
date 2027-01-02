import type { StudioDoc } from '@barocss/cad-model/doc';
import type { EvalResult } from '@barocss/cad-model/engine';
import type {
  BarocadBrokenRefKind,
  BarocadBrokenReference,
  BarocadDiagnostic,
  BarocadDiagnosticKind,
  BarocadDiagnosticSeverity,
} from './compiler/diagnostics.js';
export type {
  BarocadBrokenRefKind,
  BarocadBrokenReference,
  BarocadDiagnostic,
  BarocadDiagnosticKind,
  BarocadDiagnosticSeverity,
};

export type BarocadParamDimensionType = 'length' | 'angle' | 'mass' | 'count' | 'ratio';
export type BarocadParamUnit = 'mm' | 'cm' | 'm' | 'in' | 'deg' | 'rad' | 'g' | 'kg';

export interface BarocadParam {
  readonly name: string;
  readonly value: number;
  readonly expr: string;
  readonly min?: number;
  readonly max?: number;
  readonly dimensionType?: BarocadParamDimensionType;
  readonly unit?: BarocadParamUnit;
  readonly label?: string;
}

export interface BarocadCheckResult {
  readonly expr: string;
  readonly passed: boolean;
  readonly lhs: number;
  readonly rhs: number;
  readonly note?: string;
  /** Measured minimum wall thickness (mm) when this check evaluates `min_wall(...)`. */
  readonly minWallMm?: number;
  /** Required threshold (mm) when this check evaluates `min_wall(...)`. */
  readonly thresholdMm?: number;
}

/** Compatibility alias for `BarocadCheckResult`. */
export type BarocadCheck = BarocadCheckResult;

export type BarocadMaterialFinish =
  | 'none'
  | 'carbon_weave'
  | 'brushed_metal'
  | 'cast_grain'
  | 'knurled'
  | 'leather_grain'
  | 'bead_blasted'
  | 'straight_knurl'
  | 'wire_mesh'
  | 'wood_grain'
  | 'cast'
  | 'sand-cast'
  | 'machined'
  | 'turned'
  | 'brushed'
  | 'blasted';

export type BarocadFinishBrushDir = 'u' | 'v';
export type BarocadFinishMapping = 'radial' | 'triplanar' | 'axis';

export interface BarocadMaterialDef {
  readonly name: string;
  readonly base: string;
  readonly metalness?: number;
  readonly roughness?: number;
  readonly opacity?: number;
  readonly clearcoat?: number;
  readonly clearcoatRoughness?: number;
  readonly emissive?: string;
  readonly emissiveStrength?: number;
  readonly finish?: BarocadMaterialFinish;
  readonly finishScale?: number;
  readonly finishStrength?: number;
  readonly finishAxis?: readonly [number, number, number];
  readonly brushDir?: BarocadFinishBrushDir;
  readonly mapping?: BarocadFinishMapping;
  readonly transmission?: number;
  readonly ior?: number;
  readonly film?: number;
  readonly alphaCutoff?: number;
}

/** Compatibility alias for `BarocadMaterialDef`. */
export type BarocadMaterial = BarocadMaterialDef;

export type BarocadRenderLook = 'dark-rim' | 'studio-white' | 'matte-black' | 'warm-hero' | 'cad-clay';
export type BarocadRenderCamera =
  | 'iso'
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'side'
  | 'hero-low';

export type BarocadRenderResolution = '1k' | '2k' | '4k';
export type BarocadRenderFormat = 'png' | 'webp' | 'mp4';

export interface BarocadRenderSectionSpec {
  readonly axis: 'x' | 'y' | 'z';
  readonly offset: number;
  readonly flip?: boolean;
  readonly outline?: string;
  readonly outlineWidth?: number;
}

export interface BarocadRenderIsolateSpec {
  readonly targets: readonly string[];
  readonly ghostOpacity?: number;
}

export type BarocadRenderFloorMode = 'solid' | 'dots' | 'none';

export interface BarocadCalloutSpec {
  readonly label: string;
  readonly at: readonly [number, number, number];
  readonly offset?: readonly [number, number, number];
  readonly color?: string;
}

export type BarocadCalloutSide = 'left' | 'right' | 'top' | 'bottom';

export interface BarocadTourCalloutSpec extends BarocadCalloutSpec {
  readonly side?: BarocadCalloutSide;
}

export interface BarocadTourCameraSpec {
  readonly view?: BarocadRenderCamera;
  readonly az?: number;
  readonly el?: number;
  readonly pos?: readonly [number, number, number];
  readonly target?: readonly [number, number, number];
  readonly fov?: number;
  readonly zoom?: number;
}

export interface BarocadTourStepSpec {
  readonly title: string;
  readonly caption?: string;
  readonly duration?: number;
  readonly camera?: BarocadTourCameraSpec;
  readonly section?: BarocadRenderSectionSpec | 'none';
  readonly isolate?: BarocadRenderIsolateSpec | 'none';
  readonly floor?: BarocadRenderFloorMode;
  readonly callouts?: readonly BarocadTourCalloutSpec[];
  readonly params?: Readonly<Record<string, number>>;
}

export interface BarocadTourSpec {
  readonly name: string;
  readonly steps: readonly BarocadTourStepSpec[];
}

export interface BarocadRenderTurntableSpec {
  readonly enabled: boolean;
  readonly seconds?: number;
}

export interface BarocadRenderOutputSpec {
  readonly resolution: BarocadRenderResolution;
  readonly format?: BarocadRenderFormat;
}

export interface BarocadBodyAppearanceSpec {
  readonly color: string;
  readonly metallic?: number;
  readonly roughness?: number;
  readonly opacity?: number;
  readonly clearcoat?: number;
  readonly clearcoatRoughness?: number;
  readonly emissive?: string;
  readonly emissiveStrength?: number;
  readonly finish?: Exclude<BarocadMaterialFinish, 'none'>;
  readonly finishScale?: number;
  readonly finishStrength?: number;
  readonly finishAxis?: readonly [number, number, number];
  readonly brushDir?: BarocadFinishBrushDir;
  readonly mapping?: BarocadFinishMapping;
  readonly transmission?: number;
  readonly ior?: number;
  readonly film?: number;
  readonly alphaCutoff?: number;
}

export interface BarocadRenderSpec {
  readonly look?: BarocadRenderLook;
  readonly exposure?: number;
  readonly rim?: number;
  readonly roughness?: number;
  readonly edgeBevelMm?: number;
  readonly camera?: BarocadRenderCamera;
  readonly cameraPos?: readonly [number, number, number];
  readonly cameraTarget?: readonly [number, number, number];
  readonly background?: string;
  readonly fov?: number;
  readonly groundShadow?: boolean;
  readonly section?: BarocadRenderSectionSpec;
  readonly isolate?: BarocadRenderIsolateSpec;
  readonly floor?: BarocadRenderFloorMode;
  readonly turntable?: BarocadRenderTurntableSpec;
  readonly output?: BarocadRenderOutputSpec;
  readonly bodyAppearances?: Readonly<Record<string, BarocadBodyAppearanceSpec>>;
}

export type BarocadMateKind = 'fastened' | 'revolute' | 'slider' | 'cylindrical' | 'gear';

export interface BarocadMateSpec {
  readonly id: string;
  readonly kind: BarocadMateKind;
  readonly partA: string;
  readonly partB: string;
  readonly axis?: 'x' | 'y' | 'z';
  readonly at?: readonly [number, number, number];
  readonly limits?: readonly [number, number];
  readonly ratio?: number;
  readonly effort?: number;
  readonly velocity?: number;
  readonly damping?: number;
}

export interface BarocadGearMeshingPeerSpec {
  readonly id: string;
  readonly bodyKey: string;
  readonly ratio: number;
}

export interface BarocadGearInstanceSpec {
  readonly id: string;
  readonly partName: string;
  readonly bodyKey: string;
  readonly teeth: number;
  readonly module: number;
  readonly pitchRadius: number;
  readonly internal?: boolean;
  readonly center: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly meshingWith: readonly BarocadGearMeshingPeerSpec[];
}

export type BarocadStudyMaterial = 'steel' | 'aluminum' | 'pla' | 'abs' | 'titanium' | 'carbon';
export type BarocadFaceDirection = 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right';

export interface BarocadStudyLoadSpec {
  readonly forceN: number;
  readonly on: BarocadFaceDirection;
  readonly dir?: readonly [number, number, number];
}

export interface BarocadStudySpec {
  readonly name: string;
  readonly material?: BarocadStudyMaterial;
  readonly fixes: readonly BarocadFaceDirection[];
  readonly loads: readonly BarocadStudyLoadSpec[];
}

export interface BarocadVerificationOptions {
  readonly checkRoundTrip?: boolean;
  readonly strictBrep?: boolean;
  /** Optional pre-compiled Stage-1 result so callers avoid compiling the same source twice. */
  readonly compiled?: BarocadCompileSuccess;
  /** Optional compile options (e.g. resolveImport / files / sourcePath) used when compiled is omitted. */
  readonly compileOptions?: BarocadCompileOptions;
}

export interface BarocadVerificationReport {
  readonly ok: boolean;
  readonly compileMs: number;
  readonly evalMs: number;
  readonly bodyCount: number;
  readonly totalVolumeMm3: number;
  readonly partsCount: number;
  readonly paramsCount: number;
  readonly checksPassed: number;
  readonly checksTotal: number;
  readonly hasRenderSpec: boolean;
  readonly roundTripVolRelErr: number | null;
  readonly errors: readonly string[];
  readonly diagnostics?: readonly BarocadDiagnostic[];
}

export interface BarocadVerifyOptions {
  readonly strictBrep?: boolean;
  readonly checkStepManifold?: boolean;
  readonly checkGearClash?: boolean;
  readonly requireExactTextFixedPoint?: boolean;
  readonly maxVolumeRelErr?: number;
  readonly maxAabbDiffMm?: number;
  readonly maxFixedPointVolRelErr?: number;
  /** Optional stage-aware decompiler hook for adversarial differential testing. */
  readonly decompileStageFn?: (doc: StudioDoc, stage: 1 | 2) => string;
  /** Optional compiler options forwarded to Stage 1 compileBarocad (e.g. variant, files, resolveImport). */
  readonly compileOptions?: BarocadCompileOptions;
  /** Shorthand for compileOptions.variant. */
  readonly variant?: BarocadCompileOptions['variant'];
  /** Shorthand for compileOptions.files. */
  readonly files?: BarocadCompileOptions['files'];
  /** Shorthand for compileOptions.resolveImport. */
  readonly resolveImport?: BarocadCompileOptions['resolveImport'];
}

export interface BarocadStepManifoldSummary {
  readonly valid: boolean;
  readonly closedShellCount: number;
  readonly faceCount: number;
  readonly loopCount: number;
  readonly edgeCurveCount: number;
  readonly openBoundaryEdgeCount: number;
  readonly unbalancedEdgeCount: number;
  readonly nonTwoManifoldEdgeCount: number;
  readonly brokenLoopCount: number;
  readonly danglingRefCount: number;
}

export interface BarocadRoundTripReport {
  readonly ok: boolean;
  readonly bodyCount: number;
  readonly roundTripBodyCount: number;
  readonly totalVolumeMm3: number;
  readonly roundTripVolumeMm3: number;
  readonly volRelErr: number;
  readonly maxAabbDiffMm: number;
  readonly gearCount: number;
  readonly roundTripGearCount: number;
  readonly gearClashPairsChecked: number;
  readonly maxGearClashVolumeMm3: number;
  readonly meshBoundaryEdges: number;
  readonly meshNonManifoldEdges: number;
  readonly stepManifold: BarocadStepManifoldSummary | null;
  readonly decompiled1: string;
  readonly decompiled2: string;
  readonly exactTextFixedPoint: boolean;
  readonly fixedPointSatisfied: boolean;
  readonly fixedPointVolRelErr: number;
  readonly astLineCountDiff: number;
  readonly elapsedMs: number;
  readonly errors: readonly string[];
}

export interface BarocadFlexPipeSpec {
  readonly id: string;
  readonly nodeIndex: number;
  readonly partA?: string;
  readonly anchorA: readonly [number, number, number];
  readonly dirFrom: readonly [number, number, number];
  readonly partB?: string;
  readonly anchorB: readonly [number, number, number];
  readonly dirTo: readonly [number, number, number];
  readonly r: number;
  readonly wall?: number;
  readonly length?: number;
  readonly sag: number;
  readonly minBendR?: number;
  readonly localAnchorA?: readonly [number, number, number];
  readonly localDirFrom?: readonly [number, number, number];
  readonly localAnchorB?: readonly [number, number, number];
  readonly localDirTo?: readonly [number, number, number];
  readonly sagDir?: readonly [number, number, number];
  readonly worldRot?: readonly [number, number, number];
  readonly worldAt?: readonly [number, number, number];
  readonly resolvedArcLength: number;
  readonly resolvedMinBendR: number;
  readonly color?: string;
  readonly material?: string;
}

export interface BarocadAnchorSpec {
  readonly at: readonly [number, number, number];
  readonly dir?: readonly [number, number, number];
}

export interface BarocadDatumPlaneSpec {
  readonly kind: 'plane';
  readonly name: string;
  readonly plane: 'xy' | 'xz' | 'yz';
  readonly offset: number;
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly xAxis: readonly [number, number, number];
}

export interface BarocadDatumAxisSpec {
  readonly kind: 'axis';
  readonly name: string;
  readonly axis: 'x' | 'y' | 'z';
  readonly at: readonly [number, number, number];
}

export type BarocadDatumSpec = BarocadDatumPlaneSpec | BarocadDatumAxisSpec;

export interface BarocadInstanceSpec {
  readonly templateName: string;
  readonly instanceName: string;
  readonly at: readonly [number, number, number];
  readonly rot: readonly [number, number, number];
  readonly mirrored?: 'xy' | 'xz' | 'yz';
  /** Manufacturing process metadata declared on `part ... process=<val>:` (#6309). */
  readonly process?: string;
  /** Surface finish specification declared on `part ... finish_spec="<val>":` (#6309). */
  readonly finishSpec?: string;
  /** Dimensional tolerance metadata declared on `part ... tol="<val>":` (#6309). */
  readonly tol?: string;
  readonly bodyIds: readonly string[];
}

export interface BarocadSkippedBlend {
  readonly line: number;
  readonly op: 'fillet' | 'chamfer';
  readonly bodyId: string;
  readonly requestedValue: number;
  readonly edgeFilter?: string;
  readonly status: 'skipped' | 'partial';
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly totalCount: number;
  readonly reason: string;
  readonly code?: string;
  readonly shellThickness?: number;
  readonly maxSafeRadius?: number;
  readonly suggestedRadius?: number;
}

export interface BarocadCompileSuccess {
  readonly ok: true;
  /** Optional semantic version declared via `version <major>.<minor>` header (#6080). */
  readonly specVersion?: string;
  readonly doc: StudioDoc;
  readonly params: readonly BarocadParam[];
  /** Variant names declared via top-level `variant <name>:` blocks (#6309). */
  readonly variants?: readonly string[];
  readonly parts: readonly string[];
  readonly instances: readonly BarocadInstanceSpec[];
  readonly anchors?: Readonly<Record<string, BarocadAnchorSpec>>;
  /** Named reference planes and axes declared via top-level `datum` statements (#6309). */
  readonly datums?: Readonly<Record<string, BarocadDatumSpec>>;
  readonly callouts?: readonly BarocadCalloutSpec[];
  readonly checks: readonly BarocadCheckResult[];
  readonly materials: readonly BarocadMaterialDef[];
  readonly mates: readonly BarocadMateSpec[];
  readonly gears: readonly BarocadGearInstanceSpec[];
  readonly flexPipes: readonly BarocadFlexPipeSpec[];
  readonly studies: readonly BarocadStudySpec[];
  readonly tours?: readonly BarocadTourSpec[];
  readonly render?: BarocadRenderSpec;
  readonly nodeCount: number;
  readonly evaluatedBodyCount: number;
  /** Cached B-Rep evaluation result produced during compilation (#5553). */
  readonly evalResult?: EvalResult;
  readonly warnings: readonly string[];
  readonly warningDiagnostics?: readonly BarocadDiagnostic[];
  readonly skippedBlends?: readonly BarocadSkippedBlend[];
  readonly skippedBlendCount?: number;
  readonly kernelErrors: readonly string[];
}

export interface BarocadCompileFailure {
  readonly ok: false;
  readonly errors: readonly string[];
  readonly kernelErrors: readonly string[];
  readonly diagnostic?: BarocadDiagnostic;
}

export interface BarocadCompileOptions {
  /** Override the default maximum expanded placed instance count (`4096`). */
  readonly maxTotalInstances?: number;
  /** Optional synchronous resolver returning `.barocad` source for an `import "<path>"` specifier (#6079). */
  readonly resolveImport?: (specifier: string, fromFile?: string) => string | null | undefined;
  /** Optional in-memory virtual file map (`path -> .barocad source`) for sub-part `import` / `cut import` (#6079). */
  readonly files?: Readonly<Record<string, string>>;
  /** Logical source path of the entry script (used for relative `import` resolution and cycle traces). */
  readonly sourcePath?: string;
  /** Maximum nested `import` depth (default `16`). */
  readonly maxImportDepth?: number;
  /** Maximum flat sibling `import` read count per compile (default `1024`). */
  readonly maxImportReads?: number;
  /** Optional `variant <name>:` configuration to apply as base `param` overrides (#6309). */
  readonly variant?: string;
}

export type BarocadCompileResult = BarocadCompileSuccess | BarocadCompileFailure;
