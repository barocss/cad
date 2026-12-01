import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import type { RenderCamera } from '@barocss/cad-model/engine/render';
import type { QuickFitPresetId } from '../../app/quickFitMode';
import type { DomainPackId, LeftPanelTab, ManufactureTab, StudioWorkspace } from '../../app/workspaceIa';
import type { EngineClient } from '../../engine/client';
import type { PreviewMode } from '../../layout/PreviewSection';
import { DEFAULT_SURFACE_ANALYSIS_SETTINGS, type SurfaceAnalysisSettings } from '../../viewport/analysis';
import type { CamOptions } from '../../viewport/camDisplay';
import type { MapKind } from '../../viewport/scalarMaps';
import type { ViewportMenu } from '../../viewport/useViewportPicking';
import { createSliceStore, type SliceStore } from './createSlice';

export interface ViewportSliceState {
  workspace: StudioWorkspace;
  leftPanelTab: LeftPanelTab;
  manufactureTab: ManufactureTab;
  domainPackOverrides: Partial<Record<DomainPackId, boolean>>;
  invokedDomainPacks: readonly DomainPackId[];
  quickFitMode: boolean;
  quickFitPreset: QuickFitPresetId | null;
  rendering: boolean;
  drawing: boolean;
  time: number;
  playing: boolean;
  ortho: boolean;
  fov: number;
  ao: boolean;
  viewBackend: 'webgpu' | 'webgl2' | null;
  previewMode: PreviewMode;
  clearanceNear: number;
  camOptions: CamOptions;
  pmiEnabled: boolean;
  isolatedInstances: readonly string[] | undefined;
  isolatedBodyKeys: readonly string[] | undefined;
  hiddenSkeletonKeys: readonly string[];
  isolationContextMode: 'hide' | 'ghost' | 'wireframe';
  peekHiddenActive: boolean;
  analysis: 'zebra' | 'draft' | 'curvature' | 'overhang' | null;
  surfaceAnalysisSettings: SurfaceAnalysisSettings;
  mapKind: MapKind | 'parting' | 'halves' | null;
  mouldResult: Awaited<ReturnType<EngineClient['mould']>> | 'working' | null;
  mouldSpread: number;
  inertiaAt: 'centre' | 'origin';
  showBox: boolean;
  menu: ViewportMenu | null;
  benchCloud: { at: Vec3; t: number }[] | null;
  paramsOpen: boolean;
  libraryOpen: boolean;
  bomOpen: boolean;
  rebuildOpen: boolean;
  variantsOpen: boolean;
  versionsOpen: boolean;
  cutListView: boolean;
  help: boolean;
  palette: boolean;
  historyOpen: boolean;
  failingOnly: boolean;
  decidedShown: boolean;
}

export interface ViewportSliceRefs {
  turnFrom: { current: RenderCamera | null };
  halvesShownRef: { current: boolean };
}

export interface ViewportSlice {
  readonly store: SliceStore<ViewportSliceState>;
  readonly refs: ViewportSliceRefs;
}

export function createViewportSlice(): ViewportSlice {
  const store = createSliceStore<ViewportSliceState>({
    workspace: 'Design',
    leftPanelTab: 'tree',
    manufactureTab: 'print',
    domainPackOverrides: {},
    invokedDomainPacks: [],
    quickFitMode: false,
    quickFitPreset: null,
    rendering: false,
    drawing: false,
    time: 0,
    playing: false,
    ortho: false,
    fov: 32,
    ao: true,
    viewBackend: null,
    previewMode: 'none',
    clearanceNear: 1,
    camOptions: { setup: 0, progress: 0, cellPitch: 0.5 },
    pmiEnabled: false,
    isolatedInstances: undefined,
    isolatedBodyKeys: undefined,
    hiddenSkeletonKeys: [],
    isolationContextMode: 'ghost',
    peekHiddenActive: false,
    analysis: null,
    surfaceAnalysisSettings: DEFAULT_SURFACE_ANALYSIS_SETTINGS,
    mapKind: null,
    mouldResult: null,
    mouldSpread: 0,
    inertiaAt: 'centre',
    showBox: false,
    menu: null,
    benchCloud: null,
    paramsOpen: false,
    libraryOpen: false,
    bomOpen: false,
    rebuildOpen: false,
    variantsOpen: false,
    versionsOpen: false,
    cutListView: false,
    help: false,
    palette: false,
    historyOpen: false,
    failingOnly: false,
    decidedShown: false,
  });

  const refs: ViewportSliceRefs = {
    turnFrom: { current: null },
    halvesShownRef: { current: false },
  };

  return { store, refs };
}
