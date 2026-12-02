import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { DEFAULT_SHARP_EDGE_ANGLE_DEG } from '@barocss/cad-model/app';
import type { DragSelectMode } from '../viewport/lassoSelection';
import type { ViewportHandle } from '../viewport/Viewport';
import type { ThemeName } from '../viewport/renderer';

const pickFilters = ['all', 'face', 'edge', 'body'] as const;
const snapSteps = [1, 0.5, 0.1, 5, 10, 0];
export type PickFilter = typeof pickFilters[number];
export type { DragSelectMode };

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function write(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

/** Browser preferences are independent of the open part and its history. */
export function useStudioPreferences(viewport: RefObject<ViewportHandle | null>) {
  const [theme, setTheme] = useState<ThemeName>(() => (read('cad-studio-theme') as ThemeName) || 'dark');
  const [pickFilter, setPickFilterState] = useState<PickFilter>(() => {
    const stored = read('studio.pick');
    return stored === 'face' || stored === 'edge' || stored === 'body' ? stored : 'all';
  });
  const [dragSelectMode, setDragSelectModeState] = useState<DragSelectMode>(() => {
    const stored = read('studio.dragSelectMode');
    return stored === 'lasso' ? 'lasso' : 'box';
  });
  const [sharpEdgeAngle, setSharpEdgeAngleState] = useState<number>(() => {
    const raw = read('studio.sharpEdgeAngle');
    if (raw === null) return DEFAULT_SHARP_EDGE_ANGLE_DEG;
    const stored = Number(raw);
    return Number.isFinite(stored) ? Math.max(0, Math.min(180, stored)) : DEFAULT_SHARP_EDGE_ANGLE_DEG;
  });
  const [snapStep, setSnapStep] = useState(() => {
    const stored = Number(read('studio.snap') ?? '1');
    return snapSteps.includes(stored) ? stored : 1;
  });
  const [browserOpen, setBrowserOpen] = useState(() => read('cad-studio.browser') !== 'closed');
  const [material, setMaterial] = useState(() => read('studio.material') ?? 'al6061');
  const pickFilterRef = useRef(pickFilter);
  pickFilterRef.current = pickFilter;

  useEffect(() => { write('studio.material', material); }, [material]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    viewport.current?.setTheme(theme);
    write('cad-studio-theme', theme);
  }, [viewport, theme]);

  const setPickFilter = useCallback((next: PickFilter) => {
    setPickFilterState(next);
    write('studio.pick', next);
  }, []);

  const cyclePickFilter = useCallback(() => setPickFilterState(current => {
    const next = pickFilters[(pickFilters.indexOf(current) + 1) % pickFilters.length];
    write('studio.pick', next);
    return next;
  }), []);

  const setDragSelectMode = useCallback((next: DragSelectMode) => {
    setDragSelectModeState(next);
    write('studio.dragSelectMode', next);
  }, []);

  const setSharpEdgeAngle = useCallback((angle: number) => {
    const clamped = Number.isFinite(angle) ? Math.max(0, Math.min(180, angle)) : DEFAULT_SHARP_EDGE_ANGLE_DEG;
    setSharpEdgeAngleState(clamped);
    write('studio.sharpEdgeAngle', String(clamped));
  }, []);

  const cycleSnapStep = useCallback(() => setSnapStep(current => {
    const next = snapSteps[(snapSteps.indexOf(current) + 1) % snapSteps.length];
    write('studio.snap', String(next));
    return next;
  }), []);

  // A reveal can open the Browser for this visit. Only the user's toggle saves its preference.
  const toggleBrowser = useCallback(() => setBrowserOpen(current => {
    write('cad-studio.browser', current ? 'closed' : 'open');
    return !current;
  }), []);

  return {
    theme, setTheme,
    pickFilter, setPickFilter, pickFilterRef, cyclePickFilter,
    dragSelectMode, setDragSelectMode,
    sharpEdgeAngle, setSharpEdgeAngle,
    snapStep, cycleSnapStep,
    browserOpen, setBrowserOpen, toggleBrowser, material, setMaterial,
  };
}
