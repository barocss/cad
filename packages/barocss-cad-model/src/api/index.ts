// R7: the object facade over cad-model's data-and-functions core, imported as `@barocss/cad-model/api`: the one part
// implementation (@barocss/cad/api's Part) over the StudioDoc, plus the studio layer. See
// apps/cad-studio/handover/api-conventions.md §11–§12 and apps/cad-studio/handover/notes/api-facade-design.md.
export { part, StudioPart, type DrawingSettingsInput, type StudioTextOptions, type StudioCylindricalWrapOptions, type StudioTextReliefOptions, type StudioLoftOptions, type StudioFaceLoftSection, type StudioLoftSection } from './part';
export { fontFromBytes, type FontSource, type FontSourceMetadata } from '../engine/font/source';
export {
  BUILTIN_FONT_IDS,
  TEXT_STYLES,
  builtinFontSource,
  isBuiltinFontSource,
  type BuiltinFontId,
  type BuiltinFontSource,
  type TextFontSource,
  type TextStyle,
} from '../doc/fontSource';
export {
  BUILTIN_VECTOR_FONT_ID,
  BUILTIN_VECTOR_FONTS,
  buildVectorFontProfiles,
  buildVectorTextStrokes,
  getBuiltinVectorGlyph,
  type BuiltinVectorFontInfo,
  type BuiltinVectorGlyph,
  type VectorStroke2D,
  type VectorTextOutlineOptions,
  type VectorTextStroke,
  type VectorTextStrokeOptions,
  type VectorTextStrokeRun,
} from '../engine/font/vectorFont';
export {
  extractTextEngravingPaths,
  planFollowLineEngraving,
  type EngraveMove,
  type EngraveMoveKind,
  type FollowLineEngravingOptions,
  type FollowLineEngravingPass,
  type FollowLineEngravingProgram,
  type TextEngravingPath,
  type TextEngravingPlane,
  type TextEngravingStroke3D,
} from '../machining/engrave';
export type { CastingOptions } from './outputs';
export { studioBackend } from './studio';
export type { MassResult, MeshData, StepReport } from './core';
export { BodyQuery, EdgeQuery, FaceQuery, meshSelection, type AxisName, type Direction, type EdgeInfo, type FaceInfo } from './select';
export { BarocssError, type FacadeCode, type RefusalWhere } from './refusal';
export type { LibraryPartInput } from './library';
export { Plane, Location, Sketch, sketch, param, withParameters, type PlaneData, type PoseData, type SketchData, type Param, type Dim, type FeatureInfo } from '@barocss/cad/api';
export type {
  RawNurbsSurface, ThickenOptions, SewOptions, BoxOptions, CylinderOptions, ExtrudeOptions, RevolveOptions, HoleOptions, FilletOptions, ChamferOptions, ShellOptions, LinearPatternOptions, RectangularFeaturePatternOptions, FillFeaturePatternOptions, FillFeaturePatternRegion, CurveFeaturePatternOptions, CurveFeaturePatternPath, RawNurbsPath, CircularPatternOptions, Density, Tool,
} from '@barocss/cad/api';
export { Robot, RobotPath } from './robot';
export { assembly, Assembly, type MateEnd, type MateOptions, type FrameOptions } from './assembly';
