import { NamedInspectionViews } from './NamedInspectionViews';
import type { useStudioInspectionViews } from '../app/useStudioInspectionViews';
import { Profiler, useEffect, useState, type ComponentProps, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from 'react';
import { Button } from '@/components/ui/button';
import { fmt, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { Selection, Command, Ctx, Values } from '@barocss/cad-model/app/commands';
import { commandById } from '@barocss/cad-model/app/commands';
import { CAD_DISPLAY_MODES, emptySel } from '../app/studioConstants';
import type { DragSelectMode, PickFilter } from '../app/useStudioPreferences';
import { onBlockRender } from '../devRenders';
import type { ViewportHandle } from '../viewport/Viewport';
import { lineDisplayMode, type DisplayMode } from '../viewport/renderer';
import { middlePlane, type Section } from '../viewport/sectionView';
import { SECTION_SPAN_UNAVAILABLE } from '../viewport/sectionSpan';
import type { MapSourceScope } from '../viewport/mapSourceScope';
import type { MapKind, ScalarMap } from '../viewport/scalarMaps';
import type { ValueStore } from '../state/valueStore';
import { Icon } from './atoms';
import { InfoTip } from './InfoTip';
import { ExplodeButton } from './ExplodeButton';
import { ContactStopToolbarChip } from './ContactStopControl';
import type { ContactStopController } from '../viewport/useContactStopController';
import { useExclusivePopover } from '../app/popoverBus';
import { MapLegend, MouldLegend, ThicknessUnavailableLegend } from './MapLegend';
import { SectionBar } from './SectionBar';
import { SelectMenu } from './SelectMenu';

import { NativeSelect } from '@/components/ui/native-select';

type StateSetter<T> = Dispatch<SetStateAction<T>>;
type SectionProps = ComponentProps<typeof SectionBar>;
type AnalysisMode = 'zebra' | 'draft' | 'curvature' | 'overhang' | null;
type AnalysisMap = MapKind | 'parting' | 'halves' | null;

const SHADING_STYLE_TILES: readonly { readonly value: DisplayMode; readonly short: string; readonly label: string }[] = [
  { value: 'shaded-with-edges', short: 'Shaded', label: 'Shaded with edges' },
  { value: 'technical', short: 'Tech', label: 'Technical (Gooch)' },
  { value: 'x-ray', short: 'X-Ray', label: 'X-ray' },
  { value: 'hidden-lines-removed', short: 'HLR', label: 'Hidden lines removed' },
  { value: 'hidden-lines-dashed', short: 'Hidden', label: 'Hidden lines dashed' },
  { value: 'wireframe', short: 'Wire', label: 'Wireframe' },
];

const MATCAP_SWATCHES: readonly {
  readonly value: DisplayMode;
  readonly short: string;
  readonly label: string;
  readonly swatchClass: string;
}[] = [
  { value: 'matcap-clay', short: 'Clay', label: 'MatCap · Studio Clay', swatchClass: 'matcap-swatch-clay' },
  { value: 'matcap-steel', short: 'Steel', label: 'MatCap · Brushed Steel', swatchClass: 'matcap-swatch-steel' },
  { value: 'matcap-ceramic', short: 'Ceramic', label: 'MatCap · Ceramic White', swatchClass: 'matcap-swatch-ceramic' },
  { value: 'matcap-anodized', short: 'Anodized', label: 'MatCap · Anodized Aluminum', swatchClass: 'matcap-swatch-anodized' },
];

function ShadingModeGlyph({ mode }: { readonly mode: DisplayMode }) {
  switch (mode) {
    case 'shaded-with-edges':
      return (
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <polygon points="10,2.5 17,6.2 10,10 3,6.2" fill="currentColor" fillOpacity="0.48" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <polygon points="3,6.2 10,10 10,17.5 3,13.8" fill="currentColor" fillOpacity="0.24" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <polygon points="17,6.2 10,10 10,17.5 17,13.8" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      );
    case 'hidden-lines-removed':
      return (
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <polygon points="10,2.5 17,6.2 10,10 3,6.2" fill="var(--bg)" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
          <polygon points="3,6.2 10,10 10,17.5 3,13.8" fill="var(--bg)" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
          <polygon points="17,6.2 10,10 10,17.5 17,13.8" fill="var(--bg)" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        </svg>
      );
    case 'technical':
      return (
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <polygon points="10,2.5 17,6.2 10,10 3,6.2" fill="#e6b86a" fillOpacity="0.55" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <polygon points="3,6.2 10,10 10,17.5 3,13.8" fill="#5b8ce6" fillOpacity="0.48" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <polygon points="17,6.2 10,10 10,17.5 17,13.8" fill="#2d4c8a" fillOpacity="0.55" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      );
    case 'x-ray':
      return (
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <polygon points="10,2.5 17,6.2 17,13.8 10,17.5 3,13.8 3,6.2" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.15" strokeLinejoin="round" />
          <path d="M10,2.5 V10 M10,10 L17,13.8 M10,10 L3,13.8" stroke="currentColor" strokeWidth="1" strokeDasharray="2 1.8" opacity="0.65" />
          <path d="M3,6.2 L10,10 L17,6.2 M10,10 V17.5" stroke="currentColor" strokeWidth="1.15" opacity="0.9" />
        </svg>
      );
    case 'hidden-lines-dashed':
      return (
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <polygon points="10,2.5 17,6.2 17,13.8 10,17.5 3,13.8 3,6.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M3,6.2 L10,10 L17,6.2 M10,10 V17.5" stroke="currentColor" strokeWidth="1.15" />
          <path d="M10,2.5 V10 M3,13.8 L10,10 L17,13.8" stroke="currentColor" strokeWidth="1" strokeDasharray="1.8 1.8" opacity="0.55" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <polygon points="10,2.5 17,6.2 17,13.8 10,17.5 3,13.8 3,6.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M3,6.2 L10,10 L17,6.2 M10,10 V17.5" stroke="currentColor" strokeWidth="1.15" />
        </svg>
      );
  }
}

function keepViewToggleKeys(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
}

export interface ViewDisplayState {
  displayOpen: boolean;
  setDisplayOpen: StateSetter<boolean>;
  displayMode: DisplayMode;
  setDisplayMode: StateSetter<DisplayMode>;
  effectiveDisplayMode: DisplayMode;
  displayScopeReason?: string;
  displayModeReason?: string;
  displayModeNotice?: string;
  clearDisplayModeFailure(): void;
  isolatedInstances: readonly string[] | undefined;
  setIsolatedInstances: StateSetter<readonly string[] | undefined>;
  isolationReason?: string;
  isolationSelection: readonly string[] | undefined;
  isolatedBodyKeys?: readonly string[] | undefined;
  setIsolatedBodyKeys?: StateSetter<readonly string[] | undefined>;
  isolationBodySelection?: readonly string[] | undefined;
  isolationContextMode?: 'hide' | 'ghost' | 'wireframe';
  setIsolationContextMode?: StateSetter<'hide' | 'ghost' | 'wireframe'>;
  peekHiddenActive?: boolean;
  onTogglePeekHidden?(): void;
}

export interface ViewCameraControls {
  ortho: boolean;
  sketching: boolean;
  wheelZoom?: { enabled: boolean; persistent: boolean; set(enabled: boolean): void };
  sketchReopenCamera?: { enabled: boolean; persistent: boolean; set(enabled: boolean): void };
  autoScaleSketchOnFirstDimension?: { enabled: boolean; persistent: boolean; set(enabled: boolean): void };
  sketchAlignmentGuides?: { enabled: boolean; persistent: boolean; set(enabled: boolean): void };
  quickMeasurement?: { enabled: boolean; persistent: boolean; set(enabled: boolean): void };
  navigationPreferences?: { presetLabel: string; open(): void };
  mouseGesturePreferences?: { label: string; open(): void };
  fitActiveSketch?(): void;
  ao: boolean;
  setAo: StateSetter<boolean>;
  theme: 'dark' | 'light';
  setTheme: StateSetter<'dark' | 'light'>;
  rendering: boolean;
  printing: boolean;
  viewBackend: 'webgpu' | 'webgl2' | null;
}

export interface ViewSectionControls {
  sectionExclusion?: SectionProps['sectionExclusion'];
  vertexMove?: SectionProps['vertexMove'];
  section: Section | null;
  documentSession: number;
  setSection: StateSetter<Section | null>;
  sectionHatchOn: boolean;
  setSectionHatchOn: SectionProps['setHatch'];
  sectionBox: SectionProps['box'];
  sectionFacePick: number | null;
  setSectionFacePick: SectionProps['setFacePick'];
  sketchSection: SectionProps['onSketch'];
  cameraEye: SectionProps['eye'];
}

export interface ViewAnalysisControls {
  analysis: AnalysisMode;
  setAnalysis: StateSetter<AnalysisMode>;
  mapKind: AnalysisMap;
  setMapKind: StateSetter<AnalysisMap>;
  mapLegend: ScalarMap | null;
  mapUnavailableReason?: string | null;
  mapNote?: string | null;
  mapScope: MapSourceScope;
  mapHover?: number | null;
  mapHoverStore?: ValueStore<number | null>;
  setMapHover: StateSetter<number | null>;
  mouldResult: ComponentProps<typeof MouldLegend>['result'];
  mouldSpread: number;
  setMouldSpread: StateSetter<number>;
}

export interface ViewPickingControls {
  pickFilter: PickFilter;
  setPickFilter?(filter: PickFilter): void;
  cyclePickFilter(): void;
  dragSelectMode?: DragSelectMode;
  setDragSelectMode?(mode: DragSelectMode): void;
  sharpEdgeAngle?: number;
  setSharpEdgeAngle?(angle: number): void;
  selectionCtx?: Ctx;
  hasSelection?: boolean;
  onRunCommand?(command: Command, initial?: Values): void;
  snapStep: number;
  cycleSnapStep(): void;
  setSelection(selection: Selection): void;
  contactStop?: ContactStopController;
}

export interface ViewDisplayControlsProps {
  inspection?: ReturnType<typeof useStudioInspectionViews>;
  doc: StudioDoc;
  viewport: RefObject<ViewportHandle | null>;
  cornerRight: RefObject<HTMLDivElement | null>;
  display: ViewDisplayState;
  view: ViewCameraControls;
  section: ViewSectionControls;
  analysis: ViewAnalysisControls;
  picking: ViewPickingControls;
  explodeStore: ValueStore<number>;
}

/** The existing corner view/display controls; all state and viewport ownership remain in App. */
export function ViewDisplayControls({ inspection, doc, viewport, cornerRight, display, view, section: sectionState, analysis: analysisState, picking, explodeStore }: ViewDisplayControlsProps) {
  const { displayOpen, setDisplayOpen, displayMode, setDisplayMode, effectiveDisplayMode, displayScopeReason,
    displayModeReason, displayModeNotice, clearDisplayModeFailure, isolatedInstances, setIsolatedInstances, isolationReason, isolationSelection,
    isolatedBodyKeys, setIsolatedBodyKeys, isolationBodySelection, isolationContextMode = 'ghost', setIsolationContextMode, peekHiddenActive, onTogglePeekHidden } = display;
  const isIsolated = !!(isolatedInstances?.length || isolatedBodyKeys?.length);
  const toggleIsolation = () => {
    if (isIsolated) {
      setIsolatedInstances(() => undefined);
      setIsolatedBodyKeys?.(() => undefined);
    } else {
      setIsolatedInstances(() => isolationSelection);
      setIsolatedBodyKeys?.(() => isolationBodySelection);
    }
  };
  const { ortho, sketching, ao, setAo, theme, setTheme, rendering, printing, viewBackend, wheelZoom, sketchReopenCamera, autoScaleSketchOnFirstDimension, sketchAlignmentGuides, quickMeasurement, navigationPreferences, mouseGesturePreferences, fitActiveSketch } = view;
  const aoAvailable = !lineDisplayMode(effectiveDisplayMode), aoActive = aoAvailable && ao;
  const { section, documentSession, setSection, sectionHatchOn, setSectionHatchOn, sectionBox, sectionFacePick, setSectionFacePick, sketchSection, cameraEye, sectionExclusion, vertexMove } = sectionState;
  const { analysis, setAnalysis, mapKind, setMapKind, mapLegend, mapUnavailableReason, mapNote, mapScope, mapHover = null, mapHoverStore, setMapHover, mouldResult, mouldSpread, setMouldSpread } = analysisState;
  const {
    pickFilter, setPickFilter, cyclePickFilter,
    dragSelectMode = 'box', setDragSelectMode,
    sharpEdgeAngle = 30, setSharpEdgeAngle,
    selectionCtx, hasSelection = false, onRunCommand,
    snapStep, cycleSnapStep, setSelection, contactStop,
  } = picking;
  const [selectOpen, setSelectOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [displayTab, setDisplayTab] = useState<'viewport' | 'preferences'>('viewport');
  useExclusivePopover('display', displayOpen, () => setDisplayOpen(false));
  useExclusivePopover('select', selectOpen, () => setSelectOpen(false));
  useExclusivePopover('tools', toolsOpen, () => setToolsOpen(false));
  useEffect(() => {
    if (!displayOpen && !toolsOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDisplayOpen(false);
        setToolsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [displayOpen, toolsOpen, setDisplayOpen]);
  const sharpCommand = commandById('select-sharp-edges');
  const selectMenuCommands = (['select-edge-loop', 'select-boundary-edges', 'invert-selection'] as const)
    .map(id => commandById(id))
    .filter((c): c is Command => !!c);
  const sharpAvail = sharpCommand && selectionCtx ? sharpCommand.available(selectionCtx) : { ok: false as const, reason: 'Unavailable' };
  const [sketchCameraProblem, setSketchCameraProblem] = useState<{ doc: StudioDoc; message: string } | null>(null);
  const sketchCameraAction = (action: () => void) => {
    if (document.activeElement?.matches('input, textarea, select') || document.activeElement?.closest('[contenteditable="true"], [role="textbox"]')) {
      setSketchCameraProblem({ doc, message: 'Finish or cancel the current input before changing the sketch camera. Your input has not been applied.' }); return;
    }
    setSketchCameraProblem(null); action();
  };
  const [sectionProblem, setSectionProblem] = useState<{ doc: StudioDoc; reason: string } | null>(null);
  const reportSectionProblem = (reason: string | null) => setSectionProblem(reason ? { doc, reason } : null);
  const toggleSection = () => {
    reportSectionProblem(null);
    if (section) { setSectionFacePick(null); setSection(null); return; }
    const plane = middlePlane('y', sectionBox);
    if (!plane) { reportSectionProblem(SECTION_SPAN_UNAVAILABLE); return; }
    setSelection(emptySel);
    setSectionFacePick(null);
    setSection({ mode: 'plane', planes: [plane] });
  };
  return <Profiler id="corner-right" onRender={onBlockRender}><div className="corner-right" ref={cornerRight}>
        {/* (What stands above the row, stacked so nothing overlaps: the maps' legends, the previews and display
            toggles, then the section bar nearest the row. None of it covers the history bar or the timeline.) */}
        <div className="corner-stack">
    {mapLegend ? (
      <MapLegend map={mapLegend} hover={mapHover} hoverStore={mapHoverStore} scope={mapScope} note={mapNote} />
    ) : mapKind === 'thickness' && mapUnavailableReason ? (
      <ThicknessUnavailableLegend scope={mapScope} reason={mapUnavailableReason} />
    ) : null}
    {(mapKind === 'parting' || mapKind === 'halves') && <MouldLegend kind={mapKind} result={mouldResult} pull={!!doc.mould?.pull} spread={mouldSpread} onSpread={setMouldSpread} />}
        {selectOpen && selectionCtx && setDragSelectMode && setPickFilter && setSharpEdgeAngle && onRunCommand && (
          <SelectMenu
            open={selectOpen}
            onClose={() => setSelectOpen(false)}
            dragSelectMode={dragSelectMode}
            onChangeDragSelectMode={setDragSelectMode}
            pickFilter={pickFilter}
            onChangePickFilter={setPickFilter}
            sharpEdgeAngle={sharpEdgeAngle}
            onChangeSharpEdgeAngle={setSharpEdgeAngle}
            onSelectSharpEdges={thresholdDeg => {
              if (sharpCommand) onRunCommand(sharpCommand, { thresholdDeg });
            }}
            sharpEdgesAvailable={sharpAvail.ok}
            sharpEdgesReason={sharpAvail.ok ? undefined : sharpAvail.reason}
            selectionCommands={selectMenuCommands}
            ctx={selectionCtx}
            onRunSelectCommand={cmd => onRunCommand(cmd)}
            hasSelection={hasSelection}
            onClearSelection={sel => { setSelection(sel); setSelectOpen(false); }}
          />
        )}
        {/* (The previews' toggles stacked above the row, at its right: never over the history bar or the timeline.) */}
        {displayOpen && <div className="previews" role="group" aria-label="Previews">
        {/* (G21's display mode and isolate, in the column too: the Views row stays as narrow as the history bar assumes.) */}
        <div className="card views display display-popover" role="group" aria-label="Display">
          <div className="display-popover-tabs" role="tablist" aria-label="Display sections">
            <button
              type="button"
              role="tab"
              aria-selected={displayTab === 'viewport'}
              className={`display-popover-tab${displayTab === 'viewport' ? ' active' : ''}`}
              onClick={() => setDisplayTab('viewport')}
            >
              Viewport
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={displayTab === 'preferences'}
              className={`display-popover-tab${displayTab === 'preferences' ? ' active' : ''}`}
              onClick={() => setDisplayTab('preferences')}
            >
              Preferences
            </button>
          </div>
          <div className="display-popover-body" role="tabpanel" aria-label={displayTab === 'viewport' ? 'Viewport display' : 'Display preferences'}>
            {displayTab === 'viewport' ? (
              <>
                <div className="display-section">
                  <div className="display-section-head">
                    <span className="display-section-title">Shading Style</span>
                    <label className="cad-display-control cad-display-control-compact"><span className="sr">CAD display mode</span>
                      <NativeSelect aria-label="CAD display mode" aria-describedby={displayModeNotice ? 'cad-display-mode-status' : undefined} value={effectiveDisplayMode} disabled={!!displayScopeReason}
                        data-display-mode-requested={displayMode} data-display-mode-effective={effectiveDisplayMode} data-display-mode-supported={!displayModeReason}
                        onChange={event => { clearDisplayModeFailure(); setDisplayMode(event.target.value as DisplayMode); }}>
                        {CAD_DISPLAY_MODES.map(mode => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
                      </NativeSelect>
                    </label>
                  </div>
                  <div className="display-shading-grid" role="group" aria-label="Shading styles">
                    {SHADING_STYLE_TILES.map(tile => {
                      const active = effectiveDisplayMode === tile.value;
                      return (
                        <button
                          key={tile.value}
                          type="button"
                          className={`display-shading-tile${active ? ' active' : ''}`}
                          aria-pressed={active}
                          disabled={!!displayScopeReason}
                          title={tile.label}
                          onClick={() => { clearDisplayModeFailure(); setDisplayMode(tile.value); }}
                        >
                          <ShadingModeGlyph mode={tile.value} />
                          <span>{tile.short}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="display-section">
                  <div className="display-section-head">
                    <span className="display-section-title">MatCap Studio</span>
                    <span className="display-section-badge">WebGPU</span>
                  </div>
                  <div className="display-matcap-grid" role="group" aria-label="MatCap shading presets">
                    {MATCAP_SWATCHES.map(swatch => {
                      const active = effectiveDisplayMode === swatch.value;
                      return (
                        <button
                          key={swatch.value}
                          type="button"
                          className={`display-matcap-tile${active ? ' active' : ''}`}
                          aria-pressed={active}
                          disabled={!!displayScopeReason}
                          title={swatch.label}
                          onClick={() => { clearDisplayModeFailure(); setDisplayMode(swatch.value); }}
                        >
                          <span className={`display-matcap-sphere ${swatch.swatchClass}`} aria-hidden="true" />
                          <span>{swatch.short}</span>
                        </button>
                      );
                    })}
                  </div>
                  {/* (Why a mode cannot apply, said where the mode is chosen: never over the panels.) */}
                  {displayModeNotice && <span id="cad-display-mode-status" className="cad-display-status" role="status">{displayModeNotice} Shaded with edges is active.</span>}
                </div>
                <div className="display-section display-section-divider">
                  <div className="display-section-head">
                    <span className="display-section-title">Isolation &amp; Visibility</span>
                    {setIsolationContextMode && (
                      <label className="cad-display-control cad-display-control-compact"><span className="sr">Isolate context</span>
                        <NativeSelect aria-label="Isolate context" title="Context display while isolating" value={isolationContextMode} disabled={!!displayScopeReason}
                          onChange={event => setIsolationContextMode(event.target.value as 'hide' | 'ghost' | 'wireframe')}>
                          <option value="ghost">Context: Ghost</option>
                          <option value="wireframe">Context: Wireframe</option>
                          <option value="hide">Context: Hide</option>
                        </NativeSelect>
                      </label>
                    )}
                  </div>
                  <div className="display-action-row">
                    <Button size="sm" variant={isIsolated ? 'default' : 'outline'} aria-label={isIsolated ? 'Restore view' : 'Isolate selection'} aria-pressed={isIsolated} className={`display-action-btn${isIsolated ? ' on' : ''}`}
                      disabled={!isIsolated && !!isolationReason} title={isIsolated ? 'Restore view' : isolationReason ?? 'Isolate selected bodies or instances'}
                      onClick={toggleIsolation}>{isIsolated ? 'Restore view' : 'Isolate selection'}</Button>
                    {onTogglePeekHidden && (
                      <Button size="sm" variant={peekHiddenActive ? 'default' : 'outline'} aria-label="Peek hidden under cursor" aria-pressed={!!peekHiddenActive}
                        className={`display-action-btn${peekHiddenActive ? ' on' : ''}`} title="Preview hidden/ghost parts under cursor (Shift+H)"
                        onClick={onTogglePeekHidden}>Peek hidden</Button>
                    )}
                  </div>
                </div>
                {inspection && (
                  <div className="display-section display-section-divider">
                    <NamedInspectionViews inspection={inspection} selectedKeys={inspection.selectedKeys} />
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="display-section">
                  <div className="display-section-title">Camera &amp; Input</div>
                  <div className="display-section-grid">
                    {wheelZoom && <Button size="sm" variant={wheelZoom.enabled ? 'default' : 'ghost'} aria-label="Reverse wheel zoom" aria-pressed={wheelZoom.enabled}
                      title="Reverse scroll zoom in Model and Sketch"
                      onPointerDown={event => event.preventDefault()} onKeyDown={keepViewToggleKeys}
                      onClick={() => sketchCameraAction(() => wheelZoom.set(!wheelZoom.enabled))}>Reverse wheel zoom</Button>}
                    {wheelZoom && !wheelZoom.persistent && <span className="cad-scope-row muted small" role="status" aria-label="Wheel zoom preference">Session only <InfoTip title="Session only" desc="Browser storage unavailable; applies to this session." auditId="wheel-zoom-session-only" /></span>}
                    {navigationPreferences && <Button size="sm" variant="ghost" aria-label="Navigation preferences"
                      title="CAD mouse presets, Space pan, Free Orbit"
                      onPointerDown={event => event.preventDefault()} onKeyDown={keepViewToggleKeys}
                      onClick={() => navigationPreferences.open()}>Navigation: {navigationPreferences.presetLabel}…</Button>}
                    {mouseGesturePreferences && <Button size="sm" variant="ghost" aria-label="Mouse gesture preferences"
                      title="Customize Mouse Gesture Ring & repeat shortcut"
                      onPointerDown={event => event.preventDefault()} onKeyDown={keepViewToggleKeys}
                      onClick={() => mouseGesturePreferences.open()}>Mouse Gestures: {mouseGesturePreferences.label}…</Button>}
                    {quickMeasurement && <Button size="sm" variant={quickMeasurement.enabled ? 'default' : 'ghost'} aria-label="Quick measurement" aria-pressed={quickMeasurement.enabled}
                      title="Live selection metrics in viewport status bar"
                      onPointerDown={event => event.preventDefault()} onKeyDown={keepViewToggleKeys}
                      onClick={() => quickMeasurement.set(!quickMeasurement.enabled)}>Quick measurement</Button>}
                    {quickMeasurement && !quickMeasurement.persistent && <span className="cad-scope-row muted small" role="status" aria-label="Quick measurement preference">Session only <InfoTip title="Session only" desc="Browser storage unavailable; applies to this session." auditId="quick-measurement-session-only" /></span>}
                  </div>
                </div>
                {(sketchReopenCamera || autoScaleSketchOnFirstDimension || sketchAlignmentGuides) && (
                  <details className="display-section display-sketch-details" open={sketching}>
                    <summary className="display-section-title" aria-label="Sketch">Sketch{sketching ? ' · Active' : ''}</summary>
                    <div className="display-section-grid">
                      {sketchReopenCamera && <Button size="sm" variant={sketchReopenCamera.enabled ? 'default' : 'ghost'} aria-label="Auto-frame reopened sketches" aria-pressed={sketchReopenCamera.enabled}
                        title="Face and fit existing sketches when reopened"
                        onPointerDown={event => event.preventDefault()} onKeyDown={keepViewToggleKeys}
                        onClick={() => sketchCameraAction(() => sketchReopenCamera.set(!sketchReopenCamera.enabled))}>Auto-frame reopened sketches</Button>}
                      {sketchReopenCamera && !sketchReopenCamera.persistent && <span className="cad-scope-row muted small" role="status" aria-label="Sketch camera preference">Session only <InfoTip title="Session only" desc="Browser storage unavailable; applies to this session." auditId="sketch-camera-session-only" /></span>}
                      {autoScaleSketchOnFirstDimension && <Button size="sm" variant={autoScaleSketchOnFirstDimension.enabled ? 'default' : 'ghost'} aria-label="Auto-scale sketch on first dimension" aria-pressed={autoScaleSketchOnFirstDimension.enabled}
                        title="Scale sketch proportionally on its first dimension."
                        onPointerDown={event => event.preventDefault()} onKeyDown={keepViewToggleKeys}
                        onClick={() => autoScaleSketchOnFirstDimension.set(!autoScaleSketchOnFirstDimension.enabled)}>Auto-scale sketch on first dimension</Button>}
                      {autoScaleSketchOnFirstDimension && !autoScaleSketchOnFirstDimension.persistent && <span className="cad-scope-row muted small" role="status" aria-label="Sketch first-dimension scale preference">Session only <InfoTip title="Session only" desc="Browser storage unavailable; applies to this session." auditId="sketch-first-dim-autoscale-session-only" /></span>}
                      {sketchAlignmentGuides && <Button size="sm" variant={sketchAlignmentGuides.enabled ? 'default' : 'ghost'} aria-label="Sketch alignment guides" aria-pressed={sketchAlignmentGuides.enabled}
                        title="Infer H/V alignment guides from sketch points"
                        onPointerDown={event => event.preventDefault()} onKeyDown={keepViewToggleKeys}
                        onClick={() => sketchAlignmentGuides.set(!sketchAlignmentGuides.enabled)}>Alignment guides</Button>}
                      {sketchAlignmentGuides && !sketchAlignmentGuides.persistent && <span className="cad-scope-row muted small" role="status" aria-label="Sketch alignment guides preference">Session only <InfoTip title="Session only" desc="Browser storage unavailable; applies to this session." auditId="sketch-alignment-guides-session-only" /></span>}
                    </div>
                  </details>
                )}
              </>
            )}
          </div>
        </div>
        </div>}
    {section && <SectionBar vertexMove={vertexMove} sectionExclusion={sectionExclusion} section={section} documentSession={documentSession} setSection={setSection} hatch={sectionHatchOn} setHatch={setSectionHatchOn} box={sectionBox} facePick={sectionFacePick} setFacePick={setSectionFacePick} onSketch={sketchSection} eye={cameraEye} onProblem={reportSectionProblem} />}
    {toolsOpen && (
      <div className="card viewport-tools-popover" role="dialog" aria-label="Snap and inspection tools">
        <div className="viewport-tools-row">
          <span className="viewport-tools-label">Snap &amp; Units</span>
          <Button size="sm" variant="secondary" className="chip snap" aria-label="Grid snap" data-tip="Grid snap" data-tip-desc="Cycle grid snap step (1, 0.5, 0.1, 5, 10 mm, off)"
            onClick={cycleSnapStep}>
            <Icon name="adjust" small />{snapStep ? `Grid ${fmt(snapStep)} mm` : 'Grid off'}
          </Button>
          {contactStop && <ContactStopToolbarChip controller={contactStop} />}
          <span className="chip mono">mm</span>
        </div>
        {!rendering && (
          <div className="viewport-tools-row">
            <span className="viewport-tools-label">Inspect</span>
            <Button size="sm" variant={analysis ? 'default' : 'ghost'} aria-label="Surface analysis" className={analysis ? 'on' : ''} data-tip={analysis === 'zebra' ? 'Zebra stripes' : analysis === 'draft' ? 'Draft angle' : analysis === 'curvature' ? 'Curvature map' : 'Surface analysis'}
              data-tip-desc="Cycle: Zebra · Draft · Curvature · Overhang · Off"
              onClick={() => { setMapHover(null); setMouldSpread(0); setAnalysis(a => a === null ? 'zebra' : a === 'zebra' ? 'draft' : a === 'draft' ? 'curvature' : a === 'curvature' && printing ? 'overhang' : null); }}>
              {analysis === 'zebra' ? 'Zebra' : analysis === 'draft' ? 'Draft' : analysis === 'curvature' ? 'Curv' : analysis === 'overhang' ? 'Overhang' : 'Surface'}
            </Button>
            {viewBackend === 'webgl2' ? (
              <Button size="sm" variant="ghost" aria-label="Analysis map" disabled data-tip="Analysis map" data-tip-desc="Maps require WebGPU (browser is on WebGL2)">Maps</Button>
            ) : (
              <Button size="sm" variant={mapKind ? 'default' : 'ghost'} aria-label="Analysis map" className={mapKind ? 'on' : ''} data-tip="Analysis map" data-tip-desc="Cycle: Thickness · Draft · Access · Mould · Off"
                onClick={() => { setMapHover(null); setMouldSpread(0); const pull = !!doc.mould?.pull; setMapKind(k => k === null ? 'thickness' : k === 'thickness' ? (pull ? 'draft' : 'access') : k === 'draft' ? 'access' : k === 'access' ? (pull ? 'parting' : null) : k === 'parting' ? 'halves' : null); }}>
                {mapKind === 'thickness' ? 'Thickness' : mapKind === 'draft' ? 'Draft' : mapKind === 'access' ? 'Access' : mapKind === 'parting' ? 'Parting' : mapKind === 'halves' ? 'Halves' : 'Maps'}
              </Button>
            )}
          </div>
        )}
      </div>
    )}
    {sketchCameraProblem?.doc === doc && <span className="muted small" role="status" aria-label="Sketch camera input">{sketchCameraProblem.message}</span>}
    {sectionProblem?.doc === doc && <span className="muted small" role="status">{sectionProblem.reason}</span>}
        </div>
        <div className="card views" role="group" aria-label="Views">
          <Button size="sm" variant={displayOpen || isIsolated || peekHiddenActive || displayMode !== 'shaded-with-edges' ? 'default' : 'ghost'} aria-label="Display and previews" aria-expanded={displayOpen} className={displayOpen || isIsolated || peekHiddenActive || displayMode !== 'shaded-with-edges' ? 'on' : ''}
            title="Display mode and isolation" onClick={() => setDisplayOpen(o => { if (!o) { setSelectOpen(false); setToolsOpen(false); } return !o; })}>Display</Button>
          {(['iso', 'top', 'front', 'right'] as const).map(v => <Button size="sm" variant="ghost" key={v} onClick={() => viewport.current?.setView(v)}>{v === 'iso' ? 'Iso' : v[0].toUpperCase() + v.slice(1)}</Button>)}
          {sketching && <Button size="sm" variant="ghost" aria-label="Normal to sketch" title="Normal to sketch"
            onClick={() => viewport.current?.faceActiveSketch()}><Icon name="filter_center_focus" small /></Button>}
          {sketching && fitActiveSketch && <Button size="sm" variant="ghost" aria-label="Normal and fit sketch" title="Face and fit sketch plane"
            onPointerDown={event => event.preventDefault()} onKeyDown={keepViewToggleKeys} onClick={() => sketchCameraAction(fitActiveSketch)}><Icon name="my_location" small /></Button>}
          <Button size="sm" variant="ghost" onClick={() => viewport.current?.fit()} title="Frame all (F)"><Icon name="fit_screen" small /></Button>
          <Button size="sm" variant={section ? 'default' : 'ghost'} className={section ? 'on' : ''} aria-label="Section view" data-tip="Section view" data-tip-desc="Slice part along a plane (view-only)"
            onClick={toggleSection}>
            <Icon name="cad-split" small /></Button>

          <Button size="sm" variant={ortho ? 'default' : 'ghost'} aria-pressed={ortho} className={ortho ? 'on' : ''}
            onKeyDown={keepViewToggleKeys} onClick={() => viewport.current?.toggleOrtho()}>Ortho</Button>
          {(!rendering || viewBackend === 'webgl2') && <Button size="sm" variant={aoActive ? 'default' : 'ghost'}
            aria-pressed={aoActive} disabled={!aoAvailable} className={aoActive ? 'on' : ''}
            title={aoAvailable ? 'Ambient occlusion' : 'Requires shaded view'}
            onKeyDown={keepViewToggleKeys} onClick={() => setAo(v => !v)}>AO</Button>}
          <Button size="sm" variant="ghost" onClick={() => setTheme(v => v === 'dark' ? 'light' : 'dark')} title="Toggle light / dark" aria-label="Toggle light or dark theme"><Icon name={theme === 'dark' ? 'light_mode' : 'dark_mode'} small /></Button>
        </div>
        {(doc.instances?.length ?? 0) > 0 && <ExplodeButton store={explodeStore} />}
        {!sketching && (
          <Button size="sm" variant="secondary" className="chip snap" aria-label="Selection filter" data-tip="Selection filter" data-tip-desc="Cycle pick filter (All / Faces / Edges / Bodies)"
            onClick={cyclePickFilter}>
            <Icon name="ads_click" small />{({ all: 'Pick all', face: 'Faces', edge: 'Edges', body: 'Bodies' } as const)[pickFilter]}</Button>
        )}
        {!sketching && setDragSelectMode && selectionCtx && (
          <Button
            size="sm"
            variant={selectOpen || dragSelectMode === 'lasso' ? 'default' : 'secondary'}
            className={`chip snap${selectOpen || dragSelectMode === 'lasso' ? ' on' : ''}`}
            data-select-menu-trigger="true"
            aria-label="Select menu"
            aria-expanded={selectOpen}
            data-tip="Select menu"
            data-tip-desc="Lasso mode, Select Sharp Edges & selection tools"
            onClick={() => setSelectOpen(o => { if (!o) { setDisplayOpen(false); setToolsOpen(false); } return !o; })}
          >
            <Icon name={dragSelectMode === 'lasso' ? 'lasso_select' : 'select_box'} small />
            {dragSelectMode === 'lasso' ? 'Lasso' : 'Select'}
          </Button>
        )}
        <Button
          size="sm"
          variant={toolsOpen || !!analysis || !!mapKind || !!contactStop?.enabled ? 'default' : 'secondary'}
          className={`chip snap${toolsOpen || !!analysis || !!mapKind || !!contactStop?.enabled ? ' on' : ''}`}
          data-viewport-tools-trigger="true"
          aria-label="Snap and inspection tools"
          aria-expanded={toolsOpen}
          data-tip="Snap & Inspect"
          data-tip-desc="Grid snap, Contact Stop, Surface analysis & WebGPU maps"
          onClick={() => setToolsOpen(o => { if (!o) { setDisplayOpen(false); setSelectOpen(false); } return !o; })}
        >
          <Icon name="adjust" small />
          {analysis ? (analysis === 'zebra' ? 'Zebra' : analysis === 'draft' ? 'Draft' : analysis === 'curvature' ? 'Curv' : 'Overhang')
            : mapKind ? mapKind[0].toUpperCase() + mapKind.slice(1)
            : snapStep ? `${fmt(snapStep)} mm` : 'Grid off'}
        </Button>
      </div></Profiler>;
}
