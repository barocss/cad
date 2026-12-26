import type { StudioDoc } from '@barocss/cad-model/doc';

export interface BarocadParam {
  readonly name: string;
  readonly value: number;
  readonly expr: string;
  readonly min?: number;
  readonly max?: number;
}

export interface BarocadCheckResult {
  readonly expr: string;
  readonly passed: boolean;
  readonly lhs: number;
  readonly rhs: number;
}

/** Compatibility alias for `BarocadCheckResult`. */
export type BarocadCheck = BarocadCheckResult;

export interface BarocadMaterialDef {
  readonly name: string;
  readonly base: string;
  readonly metalness?: number;
  readonly roughness?: number;
  readonly opacity?: number;
}

/** Compatibility alias for `BarocadMaterialDef`. */
export type BarocadMaterial = BarocadMaterialDef;

export type BarocadRenderLook = 'dark-rim' | 'studio-white' | 'matte-black' | 'warm-hero' | 'cad-clay';
export type BarocadRenderCamera = 'iso' | 'front' | 'side' | 'top';

export interface BarocadBodyAppearanceSpec {
  readonly color: string;
  readonly metallic?: number;
  readonly roughness?: number;
  readonly opacity?: number;
}

export interface BarocadRenderSpec {
  readonly look?: BarocadRenderLook;
  readonly exposure?: number;
  readonly rim?: number;
  readonly roughness?: number;
  readonly camera?: BarocadRenderCamera;
  readonly background?: string;
  readonly fov?: number;
  readonly groundShadow?: boolean;
  readonly bodyAppearances?: Readonly<Record<string, BarocadBodyAppearanceSpec>>;
}

export interface BarocadCompileSuccess {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly params: readonly BarocadParam[];
  readonly parts: readonly string[];
  readonly checks: readonly BarocadCheckResult[];
  readonly materials: readonly BarocadMaterialDef[];
  readonly render?: BarocadRenderSpec;
  readonly nodeCount: number;
  readonly evaluatedBodyCount: number;
  readonly warnings: readonly string[];
  readonly kernelErrors: readonly string[];
}

export interface BarocadCompileFailure {
  readonly ok: false;
  readonly errors: readonly string[];
  readonly kernelErrors: readonly string[];
}

export type BarocadCompileResult = BarocadCompileSuccess | BarocadCompileFailure;
