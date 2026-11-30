import type { Brep, Curve, Surface } from '@barocss/cad';
import type { ProjectionDiagnostic, ProjectionDocument, ProjectionOptions } from './project.js';

export interface ProjectionTrimLoop { readonly uv: readonly (readonly [number, number])[]; readonly keep: 'inside' | 'outside' }
interface ProjectionItemIdentity { id: string; hidden?: boolean }
export type ProjectionItem =
  | (ProjectionItemIdentity & { kind: 'brep'; brep: Brep })
  | (ProjectionItemIdentity & { kind: 'curve'; curve: Curve; interval?: readonly [number, number] })
  | (ProjectionItemIdentity & { kind: 'surface'; surface: Surface; trims?: readonly ProjectionTrimLoop[] })
  | (ProjectionItemIdentity & { kind: 'mesh'; positions: ArrayLike<number>; indices: ArrayLike<number> | null; open?: boolean })
  | { kind: 'hidden'; id: string }
  /** An explicit operation result with no geometry; the reason is required. */
  | { kind: 'empty'; id: string; reason: string };
export interface SceneFillSelection { item: string; face?: string; color: string }
export interface SceneProjectionOptions extends Omit<ProjectionOptions, 'prefixes' | 'curves' | 'fills'> {
  /** Throw on failed adaptation or unexpectedly missing output. Default: true. */
  strict?: boolean;
  /** Optional opaque colors for a visible area item or one of its native faces. */
  fills?: readonly SceneFillSelection[];
  /** Sampling control in model millimetres. Not a certified global error bound. */
  chordTolerance?: number;
  surfaceSegments?: number;
}
export interface ProjectionCoverageView {
  id: string;
  edges: number;
  visiblePieces: number;
  hiddenPieces: number;
  pointLike: boolean;
}
export interface ProjectionCoverage {
  id: string;
  kind: ProjectionItem['kind'];
  status: 'projected' | 'empty' | 'failed';
  skipped?: true;
  reason?: string;
  views: ProjectionCoverageView[];
  diagnostics: readonly { code: string; message: string }[];
}
export interface GeometryProjectionDocument extends ProjectionDocument {
  coverage: ProjectionCoverage[];
  complete: boolean;
  /** True when at least one requested visible item failed. */
  partial: boolean;
  diagnostics: readonly ProjectionDiagnostic[];
}
