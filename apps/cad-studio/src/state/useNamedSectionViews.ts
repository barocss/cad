import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  MAX_SECTION_NAME_LENGTH,
  MAX_SECTION_VIEWS,
  type SectionView,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import {
  composeActiveSectionViews,
  createNamedSectionView,
  editSectionViewPlane,
  toSavedSectionPlanes,
  type SectionBox,
} from '../app/namedSectionViews';
import type { Section } from '../viewport/sectionView';

const EMPTY_SECTION_VIEWS: readonly SectionView[] = [];

interface NamedSectionViewsInput {
  doc: StudioDoc;
  docGeneration: number;
  section: Section | null;
  sectionHatchOn: boolean;
  sectionBox: SectionBox;
  setSection: (next: Section | null | ((s: Section | null) => Section | null)) => void;
  setSectionHatchOn: (on: boolean) => void;
  setSectionFacePick: (index: number | null) => void;
  commitViews: (next: readonly SectionView[]) => boolean;
  disabledReason?: string;
}

export function useNamedSectionViews({
  doc,
  docGeneration,
  section,
  sectionHatchOn,
  sectionBox,
  setSection,
  setSectionHatchOn,
  setSectionFacePick,
  commitViews,
  disabledReason,
}: NamedSectionViewsInput) {
  const views = doc.sectionViews ?? EMPTY_SECTION_VIEWS;
  const activeIds = useMemo(() => views.filter(v => v.active).map(v => v.id), [views]);

  const applyComposedToViewport = useCallback((nextViews: readonly SectionView[]) => {
    const composed = composeActiveSectionViews(nextViews);
    setSectionFacePick(null);
    setSection(composed.section);
    if (composed.showHatch !== undefined) setSectionHatchOn(composed.showHatch);
  }, [setSection, setSectionFacePick, setSectionHatchOn]);

  // Restore active persisted section views whenever a different document revision loads from `.bcad`.
  const restoredGenRef = useRef(-1);
  useEffect(() => {
    if (restoredGenRef.current === docGeneration) return;
    restoredGenRef.current = docGeneration;
    const saved = doc.sectionViews ?? EMPTY_SECTION_VIEWS;
    if (saved.some(v => v.active)) {
      applyComposedToViewport(saved);
    }
  }, [applyComposedToViewport, doc.sectionViews, docGeneration]);

  const save = useCallback((name: string, opts?: { axis?: 'x' | 'y' | 'z'; activate?: boolean }): boolean => {
    if (disabledReason) return false;
    const nextView = createNamedSectionView(views, name, {
      section: opts?.axis ? null : section,
      box: sectionBox,
      axis: opts?.axis,
      showHatch: sectionHatchOn,
      activate: opts?.activate ?? true,
    });
    if (!nextView) return false;
    const nextList = [...views, nextView];
    if (!commitViews(nextList)) return false;
    if (nextView.active) applyComposedToViewport(nextList);
    return true;
  }, [applyComposedToViewport, commitViews, disabledReason, section, sectionBox, sectionHatchOn, views]);

  const toggle = useCallback((id: string): boolean => {
    if (disabledReason) return false;
    const target = views.find(v => v.id === id);
    if (!target) return false;
    const nextActive = !target.active;
    const nextList = views.map(v => {
      if (v.id !== id) return v;
      if (nextActive) return { ...v, active: true };
      const copy = { ...v };
      delete copy.active;
      return copy;
    });
    if (!commitViews(nextList)) return false;
    applyComposedToViewport(nextList);
    return true;
  }, [applyComposedToViewport, commitViews, disabledReason, views]);

  const activate = useCallback((id: string): boolean => {
    if (disabledReason) return false;
    if (!views.some(v => v.id === id)) return false;
    const nextList = views.map(v => {
      if (v.id === id) return { ...v, active: true };
      if (!v.active) return v;
      const copy = { ...v };
      delete copy.active;
      return copy;
    });
    if (!commitViews(nextList)) return false;
    applyComposedToViewport(nextList);
    return true;
  }, [applyComposedToViewport, commitViews, disabledReason, views]);

  const deactivateAll = useCallback((): boolean => {
    if (disabledReason) return false;
    const nextList = views.map(v => {
      if (!v.active) return v;
      const copy = { ...v };
      delete copy.active;
      return copy;
    });
    if (views.some(v => v.active) && !commitViews(nextList)) return false;
    setSectionFacePick(null);
    setSection(null);
    return true;
  }, [commitViews, disabledReason, setSection, setSectionFacePick, views]);

  const rename = useCallback((id: string, nextName: string): boolean => {
    if (disabledReason) return false;
    const trimmed = nextName.trim();
    if (!trimmed || trimmed.length > MAX_SECTION_NAME_LENGTH) return false;
    if (!views.some(v => v.id === id)) return false;
    const nextList = views.map(v => v.id === id ? { ...v, name: trimmed } : v);
    return commitViews(nextList);
  }, [commitViews, disabledReason, views]);

  const updateFromCurrent = useCallback((id: string): boolean => {
    if (disabledReason || !section || !section.planes.length) return false;
    const target = views.find(v => v.id === id);
    if (!target) return false;
    const nextList = views.map(v => v.id === id
      ? { ...v, mode: section.mode, planes: toSavedSectionPlanes(section), showHatch: sectionHatchOn, active: true }
      : v);
    if (!commitViews(nextList)) return false;
    applyComposedToViewport(nextList);
    return true;
  }, [applyComposedToViewport, commitViews, disabledReason, section, sectionHatchOn, views]);

  const editPlane = useCallback((id: string, patch: { axis?: 'x' | 'y' | 'z'; at?: number; flip?: boolean; showHatch?: boolean; name?: string }): boolean => {
    if (disabledReason) return false;
    const target = views.find(v => v.id === id);
    if (!target) return false;
    const edited = editSectionViewPlane(target, patch, sectionBox);
    if (!edited) return false;
    const nextList = views.map(v => v.id === id ? edited : v);
    if (!commitViews(nextList)) return false;
    if (edited.active) applyComposedToViewport(nextList);
    return true;
  }, [applyComposedToViewport, commitViews, disabledReason, sectionBox, views]);

  const remove = useCallback((id: string): boolean => {
    if (disabledReason) return false;
    const removed = views.find(v => v.id === id);
    if (!removed) return false;
    const nextList = views.filter(v => v.id !== id);
    if (!commitViews(nextList)) return false;
    if (removed.active) applyComposedToViewport(nextList);
    return true;
  }, [applyComposedToViewport, commitViews, disabledReason, views]);

  return {
    views,
    activeIds,
    hasLiveSection: !!section && section.planes.length > 0,
    canCreate: !disabledReason && views.length < MAX_SECTION_VIEWS,
    disabledReason,
    save,
    toggle,
    activate,
    deactivateAll,
    rename,
    updateFromCurrent,
    editPlane,
    remove,
  };
}
export type NamedSectionViewsController = ReturnType<typeof useNamedSectionViews>;
