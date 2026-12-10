/**
 * Display section plane contract (`apps/cad-viewer/SECTIONING.md`, #2914).
 *
 * Hides the clipped half-space of displayed geometry without mutating native CAD
 * topology, coordinates, or measurements. Kept half-space after unit-normal
 * normalization is `dot(normal, pointMM) >= offsetMM` (points on the plane are kept).
 */
import { check } from './viewer-math.js';
import { ownRecord, vector } from './viewer-parse.js';
import type { Vec3 } from './viewer-types.js';

export interface ViewerSectionPlaneInputV0 {
  readonly normal: readonly [number, number, number];
  readonly offsetMM: number;
}

export interface ViewerSectionPlaneV0 {
  readonly normal: [number, number, number];
  readonly offsetMM: number;
}

export interface SceneClipPlane {
  readonly normal: [number, number, number];
  readonly offset: number;
}

const SECTION_PLANE_KEYS: readonly string[] = ['normal', 'offsetMM'];
const MAX_NORMAL_COORD = 1e6;
const MAX_OFFSET_MM = 1e9;
const MAX_SCENE_OFFSET = 1000;
/**
 * Conservative boundary policy for CPU pick consistency with Float32 GPU clipping:
 * points strictly on the cut side (`< -eps`) are never returned, and hits within
 * the uncertain Float32 boundary band are not treated as confirmed hits on the cut side.
 */
export const SECTION_PLANE_PICK_EPSILON_SCENE = 1e-6;

export function parseSectionPlane(input: unknown, mmToSceneUnit: number): ViewerSectionPlaneV0 {
  check(typeof mmToSceneUnit === 'number' && Number.isFinite(mmToSceneUnit) && mmToSceneUnit > 0,
    'Section plane requires a positive finite mmToSceneUnit');
  const record = ownRecord(input, SECTION_PLANE_KEYS, 'Section plane');
  const rawNormal = vector(record.normal, 'Section plane normal', -MAX_NORMAL_COORD, MAX_NORMAL_COORD);
  const rawOffset = record.offsetMM;
  check(typeof rawOffset === 'number' && Number.isFinite(rawOffset) && Math.abs(rawOffset) <= MAX_OFFSET_MM,
    'Section plane offsetMM must be a finite number');
  const length = Math.hypot(rawNormal[0], rawNormal[1], rawNormal[2]);
  check(length > 0 && Number.isFinite(length), 'Section plane normal must be non-zero');
  const nx = rawNormal[0] / length;
  const ny = rawNormal[1] / length;
  const nz = rawNormal[2] / length;
  const offsetMM = rawOffset / length;
  check(
    Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz) && Number.isFinite(offsetMM),
    'Section plane normalization produced non-finite values',
  );
  const offsetScene = offsetMM * mmToSceneUnit;
  check(Number.isFinite(offsetScene) && Math.abs(offsetScene) <= MAX_SCENE_OFFSET,
    'Section plane offset exceeds Viewer scene bounds');
  return {
    normal: [nx, ny, nz],
    offsetMM,
  };
}

export function cloneSectionPlane(plane: ViewerSectionPlaneV0 | null): ViewerSectionPlaneV0 | null {
  if (!plane) return null;
  return {
    normal: [plane.normal[0], plane.normal[1], plane.normal[2]],
    offsetMM: plane.offsetMM,
  };
}

export function sectionPlaneToSceneClip(
  plane: ViewerSectionPlaneV0 | null,
  mmToSceneUnit: number,
): SceneClipPlane | null {
  if (!plane) return null;
  return {
    normal: [plane.normal[0], plane.normal[1], plane.normal[2]],
    offset: plane.offsetMM * mmToSceneUnit,
  };
}

/** Signed distance in scene units: `>= 0` is kept (including points on the plane), `< 0` is cut. */
export function signedSectionDistanceScene(
  positionScene: readonly [number, number, number] | Vec3,
  clip: SceneClipPlane,
): number {
  return (
    clip.normal[0] * positionScene[0]
    + clip.normal[1] * positionScene[1]
    + clip.normal[2] * positionScene[2]
    - clip.offset
  );
}

/** True when a scene-space point lies in the kept half-space (or on the plane). */
export function isScenePointKeptBySectionPlane(
  positionScene: readonly [number, number, number] | Vec3,
  clip: SceneClipPlane | null | undefined,
  epsilon = 0,
): boolean {
  if (!clip) return true;
  return signedSectionDistanceScene(positionScene, clip) >= epsilon;
}

/** True when an authored or assembly mm-space point lies in the kept half-space (`dot(n, p) >= offsetMM`). */
export function isPointMMKeptBySectionPlane(
  pointMM: readonly [number, number, number] | Vec3,
  plane: ViewerSectionPlaneV0 | null | undefined,
): boolean {
  if (!plane) return true;
  return (
    plane.normal[0] * pointMM[0]
    + plane.normal[1] * pointMM[1]
    + plane.normal[2] * pointMM[2]
  ) >= plane.offsetMM;
}
