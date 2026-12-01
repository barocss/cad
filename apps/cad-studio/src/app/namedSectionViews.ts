// Pure helpers bridging Studio's interactive Section state and persisted `.bcad` Named Section Views.
import {
  allocateSectionViewId,
  fmt,
  MAX_SECTION_NAME_LENGTH,
  MAX_SECTION_VIEW_PLANES,
  MAX_SECTION_VIEWS,
  type SectionView,
  type SectionViewPlane,
} from '@barocss/cad-model/doc';
import type { Vec3 } from '@barocss/cad-model/engine';
import { axisPlane, flipPlane, middlePlane, planeAxis, type Section, type SectionPlane } from '../viewport/sectionView';

export type SectionBox = { min: Vec3; max: Vec3 };

const cleanZero = (n: number) => (n === 0 ? 0 : n);

export function toSavedSectionPlanes(section: Section): SectionViewPlane[] {
  return section.planes.slice(0, MAX_SECTION_VIEW_PLANES).map(p => ({
    normal: [cleanZero(p.normal[0]), cleanZero(p.normal[1]), cleanZero(p.normal[2])],
    offset: cleanZero(p.offset),
    ...(p.axis ? { axis: p.axis } : {}),
    ...(p.face ? { face: p.face } : {}),
  }));
}

export function savedPlaneToRuntime(plane: SectionViewPlane): SectionPlane {
  return {
    normal: [plane.normal[0], plane.normal[1], plane.normal[2]],
    offset: plane.offset,
    ...(plane.axis ? { axis: plane.axis } : {}),
    ...(plane.face ? { face: plane.face } : {}),
  };
}

export function savedViewToSection(view: SectionView): Section {
  return {
    mode: view.mode,
    planes: view.planes.map(savedPlaneToRuntime),
  };
}

/** Compose all currently toggled-on named section views into a live viewport Section (max 6 planes). */
export function composeActiveSectionViews(views: readonly SectionView[]): {
  section: Section | null;
  showHatch: boolean | undefined;
} {
  const activeViews = views.filter(v => v.active);
  if (!activeViews.length) return { section: null, showHatch: undefined };
  if (activeViews.length === 1) {
    return {
      section: savedViewToSection(activeViews[0]),
      showHatch: activeViews[0].showHatch,
    };
  }
  const planes: SectionPlane[] = [];
  for (const view of activeViews) {
    for (const p of view.planes) {
      if (planes.length >= MAX_SECTION_VIEW_PLANES) break;
      planes.push(savedPlaneToRuntime(p));
    }
    if (planes.length >= MAX_SECTION_VIEW_PLANES) break;
  }
  const anyHatchExplicit = activeViews.some(v => v.showHatch !== undefined);
  return {
    section: planes.length ? { mode: 'planes', planes } : null,
    showHatch: anyHatchExplicit ? activeViews.some(v => v.showHatch === true) : undefined,
  };
}

/** Concise human summary of a saved named section view (for Outliner / Inspector rows). */
export function formatSectionViewSummary(view: SectionView): string {
  if (view.mode === 'box') return `Box (${view.planes.length})`;
  if (view.planes.length === 1) {
    const p = view.planes[0];
    const axis = planeAxis(savedPlaneToRuntime(p));
    if (axis) return `${'XYZ'[axis.k]} ${axis.keep === 'positive' ? '≥' : '≤'} ${fmt(axis.at)}`;
    return `Offset ${fmt(p.offset)}`;
  }
  return `${view.mode === 'cutout' ? 'Cut-out' : 'Planes'} (${view.planes.length})`;
}

/** Create a new Named Section View from either a live section or a default axis plane through `box`. */
export function createNamedSectionView(
  existing: readonly SectionView[],
  rawName: string,
  options: { section?: Section | null; box: SectionBox; axis?: 'x' | 'y' | 'z'; showHatch?: boolean; activate?: boolean },
): SectionView | null {
  if (existing.length >= MAX_SECTION_VIEWS) return null;
  const name = rawName.trim();
  if (!name || name.length > MAX_SECTION_NAME_LENGTH) return null;
  let mode: SectionView['mode'] = 'plane';
  let planes: SectionViewPlane[];
  if (options.section && options.section.planes.length > 0) {
    mode = options.section.mode;
    planes = toSavedSectionPlanes(options.section);
  } else {
    const axis = options.axis ?? 'y';
    const mid = middlePlane(axis, options.box) ?? axisPlane(axis, 0, 'positive');
    planes = toSavedSectionPlanes({ mode: 'plane', planes: [mid] });
  }
  return {
    id: allocateSectionViewId(existing),
    name,
    mode,
    planes,
    ...(options.activate ? { active: true } : {}),
    ...(options.showHatch !== undefined ? { showHatch: options.showHatch } : {}),
  };
}

export function editSectionViewPlane(
  view: SectionView,
  patch: { axis?: 'x' | 'y' | 'z'; at?: number; flip?: boolean; showHatch?: boolean; name?: string },
  box?: SectionBox,
): SectionView | null {
  let nextName = view.name;
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed || trimmed.length > MAX_SECTION_NAME_LENGTH) return null;
    nextName = trimmed;
  }
  const firstRuntime = savedPlaneToRuntime(view.planes[0]);
  const curAxis = planeAxis(firstRuntime);
  let nextPlanes = view.planes;
  let nextMode = view.mode;
  if (patch.axis !== undefined && (patch.at === undefined)) {
    const keep = curAxis?.keep ?? 'positive';
    const center = box ? middlePlane(patch.axis, box) : null;
    const plane = center ? (keep === 'negative' ? flipPlane(center) : center) : axisPlane(patch.axis, 0, keep);
    nextPlanes = [
      ...toSavedSectionPlanes({ mode: 'plane', planes: [plane] }),
      ...view.planes.slice(1),
    ];
    if (view.planes.length === 1) nextMode = 'plane';
  } else if (patch.at !== undefined && Number.isFinite(patch.at)) {
    if (curAxis || patch.axis) {
      const axis = patch.axis ?? (['x', 'y', 'z'] as const)[curAxis!.k];
      const keep = curAxis?.keep ?? 'positive';
      const updated = axisPlane(axis, patch.at, keep);
      nextPlanes = [
        ...toSavedSectionPlanes({ mode: 'plane', planes: [updated] }),
        ...view.planes.slice(1),
      ];
    } else {
      nextPlanes = [
        { ...view.planes[0], offset: cleanZero(patch.at) },
        ...view.planes.slice(1),
      ];
    }
  }
  if (patch.flip) {
    const flipped = flipPlane(savedPlaneToRuntime(nextPlanes[0]));
    nextPlanes = [
      ...toSavedSectionPlanes({ mode: 'plane', planes: [flipped] }),
      ...nextPlanes.slice(1),
    ];
  }
  const showHatch = patch.showHatch !== undefined ? patch.showHatch : view.showHatch;
  return {
    ...view,
    name: nextName,
    mode: nextMode,
    planes: nextPlanes,
    ...(showHatch !== undefined ? { showHatch } : {}),
  };
}
