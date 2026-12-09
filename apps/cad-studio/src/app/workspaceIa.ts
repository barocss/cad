import type { StudioDoc } from '@barocss/cad-model/doc';

/** The 6 task-intent workspaces in BaroCSS CAD Studio. */
export type StudioWorkspace = 'Design' | 'Assemble' | 'Draw' | 'Manufacture' | 'Simulate' | 'Render';

/** Legacy workspace labels accepted for backward-compatible mode transitions. */
export type LegacyWorkspaceMode = StudioWorkspace | 'Model' | 'Drawing';

export interface WorkspaceMeta {
  readonly id: StudioWorkspace;
  readonly label: string;
  readonly icon: string;
  readonly tip: string;
}

export const STUDIO_WORKSPACES: readonly WorkspaceMeta[] = [
  { id: 'Design', label: 'Design', icon: 'deployed_code', tip: 'Model, sketch, and edit features' },
  { id: 'Assemble', label: 'Assemble', icon: 'widgets', tip: 'Place parts, mates, steps, and clearance' },
  { id: 'Draw', label: 'Draw', icon: 'draw', tip: '2D engineering drawings and dimensions' },
  { id: 'Manufacture', label: 'Manufacture', icon: 'print', tip: '3D print, sheet metal, frames, mould, and CAM' },
  { id: 'Simulate', label: 'Simulate', icon: 'science', tip: 'Structural FEA, B-Rep loads/supports, and 3D stress colormaps' },
  { id: 'Render', label: 'Render', icon: 'photo_camera', tip: 'Materials, lighting, camera, and animation' },
];

export function normalizeWorkspaceMode(mode: LegacyWorkspaceMode): StudioWorkspace {
  if (mode === 'Model') return 'Design';
  if (mode === 'Drawing') return 'Draw';
  return mode;
}

export function isLegacyModelWorkspace(workspace: StudioWorkspace): boolean {
  return workspace === 'Design' || workspace === 'Assemble' || workspace === 'Manufacture' || workspace === 'Simulate';
}

/** 3 clean tabs in the collapsible Left Panel (#934). */
export type LeftPanelTab = 'tree' | 'specs' | 'versions';

export interface LeftPanelTabMeta {
  readonly id: LeftPanelTab;
  readonly label: string;
  readonly icon: string;
}

export const LEFT_PANEL_TABS: readonly LeftPanelTabMeta[] = [
  { id: 'tree', label: 'Tree', icon: 'account_tree' },
  { id: 'specs', label: 'Specs', icon: 'tune' },
  { id: 'versions', label: 'Versions', icon: 'history' },
];

/** Sub-views consolidated inside the Manufacture workspace (#934). */
export type ManufactureTab = 'print' | 'cam' | 'sheet' | 'frame' | 'mould' | 'cost';

export interface ManufactureTabMeta {
  readonly id: ManufactureTab;
  readonly label: string;
  readonly badge?: string;
}

export const MANUFACTURE_TABS: readonly ManufactureTabMeta[] = [
  { id: 'print', label: 'Print' },
  { id: 'sheet', label: 'Sheet' },
  { id: 'frame', label: 'Frame' },
  { id: 'mould', label: 'Mould' },
  { id: 'cam', label: 'CAM', badge: 'Beta' },
  { id: 'cost', label: 'Cost' },
];

/** Opt-in specialized verticals hidden behind Domain Packs until needed (#934). */
export type DomainPackId = 'robotics' | 'frames' | 'mould' | 'subd' | 'developer';

export interface DomainPackMeta {
  readonly id: DomainPackId;
  readonly label: string;
  readonly shortLabel: string;
  readonly icon: string;
  readonly commandIds: readonly string[];
}

export const DOMAIN_PACKS: readonly DomainPackMeta[] = [
  {
    id: 'robotics',
    label: 'Robotics & URDF',
    shortLabel: 'Robotics',
    icon: 'settings',
    commandIds: [],
  },
  {
    id: 'frames',
    label: 'Structural Frames & Welds',
    shortLabel: 'Frames',
    icon: 'architecture',
    commandIds: ['frame', 'frame-member', 'gusset', 'end-cap', 'weld-bead', 'sketch3d'],
  },
  {
    id: 'mould',
    label: 'Mould & Casting',
    shortLabel: 'Mould',
    icon: 'texture',
    commandIds: ['draft'],
  },
  {
    id: 'subd',
    label: 'SubD Organic',
    shortLabel: 'SubD',
    icon: 'rounded_corner',
    commandIds: ['subd-box', 'subd-tube', 'subd-torus', 'subd-plane', 'subd-edit'],
  },
  {
    id: 'developer',
    label: 'Developer / WebMCP',
    shortLabel: 'Dev / MCP',
    icon: 'build',
    commandIds: ['decimate'],
  },
];

const COMMAND_TO_PACK = new Map<string, DomainPackId>();
for (const pack of DOMAIN_PACKS) {
  for (const id of pack.commandIds) COMMAND_TO_PACK.set(id, pack.id);
}

/** Returns the Domain Pack owning a specialized command, or null for core commands. */
export function domainPackForCommand(commandId: string): DomainPackId | null {
  return COMMAND_TO_PACK.get(commandId) ?? null;
}

const FRAME_NODE_KINDS = new Set(['frame', 'frame-member', 'gusset', 'end-cap', 'weld-bead', 'skeleton']);

/** Auto-detect specialized Domain Packs present in a StudioDoc. */
export function detectDocumentDomainPacks(doc: StudioDoc, hasJointTree = false): DomainPackId[] {
  const detected: DomainPackId[] = [];
  if (hasJointTree || doc.robot) {
    detected.push('robotics');
  }
  if (doc.frames || doc.nodes.some(node => FRAME_NODE_KINDS.has(node.kind))) {
    detected.push('frames');
  }
  if (doc.mould || doc.casting || doc.castingRules || doc.nodes.some(node => node.kind === 'draft')) {
    detected.push('mould');
  }
  if (doc.nodes.some(node => node.kind === 'subd')) {
    detected.push('subd');
  }
  if (doc.routeBundles?.length) {
    detected.push('developer');
  }
  return detected;
}

export interface ResolveDomainPacksOptions {
  hasJointTree?: boolean;
  manualOverrides?: Readonly<Partial<Record<DomainPackId, boolean>>>;
  invokedPacks?: readonly DomainPackId[];
}

/**
 * Resolves the active Domain Packs by combining:
 * 1. Document auto-detection (robot/frame/mould/subd/routeBundles)
 * 2. Packs activated via Cmd+K command palette or AI turns
 * 3. Explicit user manual opt-in/opt-out toggles
 */
export function resolveActiveDomainPacks(
  doc: StudioDoc,
  options: ResolveDomainPacksOptions = {},
): ReadonlySet<DomainPackId> {
  const active = new Set<DomainPackId>(detectDocumentDomainPacks(doc, options.hasJointTree));
  for (const id of options.invokedPacks ?? []) active.add(id);
  const overrides = options.manualOverrides;
  if (overrides) {
    for (const pack of DOMAIN_PACKS) {
      const explicit = overrides[pack.id];
      if (explicit === true) active.add(pack.id);
      else if (explicit === false) active.delete(pack.id);
    }
  }
  return active;
}

/** Single-purpose Contextual Inspector surface IDs (eliminating stacked scroll walls). */
export type InspectorSurfaceId =
  | 'command-hud'
  | 'step-export'
  | 'route-bundle'
  | 'inset-review'
  | 'midpoint-review'
  | 'sketch'
  | 'render'
  | 'manufacture'
  | 'simulate'
  | 'bom'
  | 'rebuild'
  | 'variants'
  | 'library'
  | 'measurement'
  | 'assembly-cut'
  | 'cage'
  | 'skeleton'
  | 'bridge-curve'
  | 'direct-fill'
  | 'direct'
  | 'interference'
  | 'assembly-steps'
  | 'nested-part'
  | 'selected-instances'
  | 'instance'
  | 'mate'
  | 'robot'
  | 'clearance'
  | 'selection';

export interface InspectorSurfaceInput {
  workspace: StudioWorkspace;
  hasActiveCommand: boolean;
  stepAsk: boolean;
  routePanelOpen: boolean;
  hasInsetReview: boolean;
  hasMidpointReview: boolean;
  sketching: boolean;
  bomOpen: boolean;
  rebuildOpen: boolean;
  variantsOpen: boolean;
  libraryOpen: boolean;
  hasMeasurement: boolean;
  hasCutDraft: boolean;
  cageActive: boolean;
  skeletonActive: boolean;
  hasBridgeActive: boolean;
  hasDirectFillActive: boolean;
  hasDirectSelection: boolean;
  hasInterference: boolean;
  stepsShown: boolean;
  hasNestedPart: boolean;
  instanceSelectionCount: number;
  hasAssemblyDraft: boolean;
  roboticsPackActive: boolean;
  hasJointTree: boolean;
  clearanceActive: boolean;
}

/**
 * Deterministic single-surface priority resolver for the Right Contextual Inspector.
 * Ensures only one focused editor/HUD occupies the right panel at a time.
 */
export function resolveInspectorSurface(input: InspectorSurfaceInput): InspectorSurfaceId {
  if (input.hasActiveCommand) return 'command-hud';
  if (input.stepAsk) return 'step-export';
  if (input.routePanelOpen) return 'route-bundle';
  if (input.hasInsetReview) return 'inset-review';
  if (input.hasMidpointReview) return 'midpoint-review';
  if (input.sketching) return 'sketch';
  if (input.libraryOpen) return 'library';
  if (input.workspace === 'Render') return 'render';
  if (input.workspace === 'Manufacture') return 'manufacture';
  if (input.workspace === 'Simulate') return 'simulate';
  if (input.bomOpen) return 'bom';
  if (input.rebuildOpen) return 'rebuild';
  if (input.variantsOpen) return 'variants';
  if (input.hasMeasurement) return 'measurement';
  if (input.hasCutDraft) return 'assembly-cut';
  if (input.cageActive) return 'cage';
  if (input.skeletonActive) return 'skeleton';
  if (input.hasBridgeActive) return 'bridge-curve';
  if (input.hasDirectFillActive) return 'direct-fill';
  if (input.hasDirectSelection) return 'direct';
  if (input.hasInterference) return 'interference';
  if (input.stepsShown) return 'assembly-steps';
  if (input.hasNestedPart) return 'nested-part';
  if (input.hasAssemblyDraft) return 'mate';
  if (input.instanceSelectionCount > 1) return 'selected-instances';
  if (input.instanceSelectionCount === 1) return 'instance';
  if (input.workspace === 'Assemble' && input.clearanceActive) return 'clearance';
  if (input.roboticsPackActive && (input.hasJointTree || input.workspace === 'Assemble')) return 'robot';
  return 'selection';
}

export type WorkspacePreviewMode = 'none' | 'print' | 'cnc' | 'clearance' | 'analysis';

/**
 * Pure transition rule keeping Manufacture/Print/CAM/Analysis preview states cleanly isolated
 * when switching workspaces (so leaving Manufacture never leaks 2D print bed slices or blocks
 * 3D B-Rep face picking inside Simulate, Draw, Render, Design, or Assemble).
 */
export function resolvePreviewModeForWorkspace(
  current: WorkspacePreviewMode,
  nextWorkspace: StudioWorkspace,
  manufactureTab: ManufactureTab,
): WorkspacePreviewMode {
  if (nextWorkspace === 'Manufacture') {
    if (manufactureTab === 'print') return 'print';
    if (manufactureTab === 'cam') return 'cnc';
    return 'none';
  }
  if (nextWorkspace === 'Simulate' || nextWorkspace === 'Draw' || nextWorkspace === 'Render') {
    return 'none';
  }
  return current === 'print' || current === 'cnc' ? 'none' : current;
}

/**
 * Compact `Preview & Analysis` dock section belongs only to Design/Assemble;
 * Manufacture, Simulate, Render, and Draw own their dedicated workspace panels.
 */
export function shouldShowCompactPreview(
  workspace: StudioWorkspace,
  flags: { hasActiveCommand: boolean; stepAsk: boolean; routePanelOpen: boolean; sketching?: boolean },
): boolean {
  if (workspace !== 'Design' && workspace !== 'Assemble') return false;
  return !flags.hasActiveCommand && !flags.stepAsk && !flags.routePanelOpen && !flags.sketching;
}

/** 3D camera navigation, status readout, view controls, and feature history stay hidden on the 2D Draw sheet. */
export function shouldShow3dStageChrome(drawing: boolean): boolean {
  return !drawing;
}

/**
 * Floating bottom-center Selection actions bar belongs only to idle Design/Assemble viewports
 * and stays hidden while Section view (whose floating bar shares the bottom viewport edge) is active.
 */
export function shouldShowContextualActionChips(flags: {
  workspace: StudioWorkspace;
  rendering: boolean;
  drawing: boolean;
  sketching: boolean;
  hasActiveCommand: boolean;
  proposalsGhost: boolean;
  variantExplorerOpen: boolean;
  sectionActive: boolean;
}): boolean {
  if (flags.workspace !== 'Design' && flags.workspace !== 'Assemble') return false;
  return !flags.rendering
    && !flags.drawing
    && !flags.sketching
    && !flags.hasActiveCommand
    && !flags.proposalsGhost
    && !flags.variantExplorerOpen
    && !flags.sectionActive;
}

/** Entering a dedicated inspector workspace expands a collapsed right dock so its controls appear immediately. */
export function shouldAutoExpandDockForWorkspace(
  previousWorkspace: StudioWorkspace,
  nextWorkspace: StudioWorkspace,
): boolean {
  if (previousWorkspace === nextWorkspace) return false;
  return nextWorkspace === 'Render' || nextWorkspace === 'Manufacture' || nextWorkspace === 'Simulate';
}

/** Entering Measure or Interference expands a collapsed right dock once so its readout is immediately visible. */
export function shouldAutoExpandDockForInspect(
  wasInspecting: boolean,
  isInspecting: boolean,
): boolean {
  return !wasInspecting && isInspecting;
}
