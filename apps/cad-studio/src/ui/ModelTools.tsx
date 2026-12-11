import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject, type SetStateAction, type WheelEvent } from 'react';
import { createPortal } from 'react-dom';
import { commands, type Command, type Ctx } from '@barocss/cad-model/app/commands';
import { Button } from '@/components/ui/button';
import { ToolIconButton } from '@/components/ui/tool-button';
import { classifyCommandPrereq, formatSelectionContext } from '../app/commandPrereq';
import { studioCommandAvailability } from '../app/starterCatalogs';
import { extrudeRailHelp } from '../app/extrudeRailHelp';
import { FILLET_LAUNCHER } from '../app/filletFamily';
import { BOOLEAN_COMMANDS, CONSTRUCTION_PLANE_COMMANDS } from '../app/modelRail';
import {
  DOMAIN_RIBBON_GROUPS,
  PARTS_HARDWARE_SPLITS,
  PARTS_MECHANISM_SPLITS,
  PARTS_SPLITS,
  SOLID_CREATE_DIRECT_IDS,
  SOLID_EXTRUDE_SPLIT,
  SOLID_FACE_SPLIT,
  SOLID_FILLET_SPLIT,
  SOLID_LOFT_SPLIT,
  SOLID_MODIFY_DIRECT_IDS,
  SOLID_PRIMITIVE_IDS,
  SOLID_SKETCH_SPLIT,
  SOLID_THREAD_ID,
  SOLID_DOME_ID,
  SOLID_KNURL_ID,
  SOLID_TRANSFORM_SPLIT,
  resolveCommandsById,
  ribbonShortLabel,
  visibleDesignDomains,
  type DesignRibbonDomainId,
  type DomainRibbonItem,
  type RibbonSplitSpec,
} from '../app/designRibbonDomains';
import { PROJECT_TO_SKETCH } from '../app/materialFootprint';
import { SKETCH_AT_MIDPOINT } from '../app/midpointSketch';
import { SKETCH_TOOL_GROUPS, switchTool, TOOLS } from '../app/sketchControls';
import { SKETCH3D_COMMAND } from '../skeleton/useSkeletonEditor';
import { GROUP_COMMANDS, TOOL_GROUPS } from '../app/studioConstants';
import type {
  DomainPackId,
  StudioWorkspace,
} from '../app/workspaceIa';
import type { SketchState, SketchTool } from '../viewport/Viewport';
import { Icon, Kbd } from './atoms';
import { commandIconName } from './commandIcons';
import { CommandButtons, ToolButton, commandStates } from './ToolButton';

const SKETCH_LAUNCH_FEATURE_IDS = ['extrude', 'thin-extrude', 'revolve', 'loft', 'sweep-curve'] as const;
const RIBBON_EXTRA_COMMANDS: readonly Command[] = [
  SKETCH3D_COMMAND,
  PROJECT_TO_SKETCH,
  SKETCH_AT_MIDPOINT,
];
const SKETCH_LAUNCH_FEATURES = SKETCH_LAUNCH_FEATURE_IDS
  .map(id => commands.find(c => c.id === id))
  .filter((c): c is Command => Boolean(c));

const SKETCH_TOOL_SHORT_LABEL: Record<SketchTool, string> = {
  rectangle: 'Rect',
  circle: 'Circle',
  polygon: 'Line',
  arc: 'Arc',
  carc: 'Ctr Arc',
  slot: 'Slot',
  ellipse: 'Ellipse',
  spline: 'Spline',
  bezier: 'Bézier',
  'equation-curve': 'Equation',
  text: 'Text',
  band: 'Band',
  trim: 'Trim',
  extend: 'Extend',
  split: 'Split',
  select: 'Select',
  dimension: 'Dim',
};

const SKETCH_CREATE_SHORT_LABEL: Record<(typeof SKETCH_LAUNCH_FEATURE_IDS)[number], string> = {
  extrude: 'Extrude',
  'thin-extrude': 'Thin',
  revolve: 'Revolve',
  loft: 'Loft',
  'sweep-curve': 'Sweep',
};

interface ModelToolsProps {
  workspace?: StudioWorkspace;
  initialDomain?: DesignRibbonDomainId;
  sketch: SketchState | null;
  setSketch: Dispatch<SetStateAction<SketchState | null>>;
  onSelectSketchTool?(tool: SketchTool): void;
  onToggleConstruction?(): void;
  clearSketchProfile(): void;
  sketchWorkspace: {
    request(event: MouseEvent<HTMLButtonElement>): void;
    rememberFocus(event: PointerEvent<HTMLButtonElement>): void;
  };
  command: {
    ctx: Ctx; current: boolean; activeId: string | null; startTool(command: Command): void;
    toolDragStart(command: Command, event: DragEvent): void; toolDragEnd(command: Command, event: DragEvent): void;
    onClearPickNotice?(): void;
  };
  panels: {
    bomOpen: boolean; setBomOpen: Dispatch<SetStateAction<boolean>>;
    rebuildOpen: boolean; setRebuildOpen: Dispatch<SetStateAction<boolean>>;
    variantsOpen: boolean; setVariantsOpen: Dispatch<SetStateAction<boolean>>;
  };
  domainPacks?: {
    active: ReadonlySet<DomainPackId>;
    toggle(id: DomainPackId): void;
  };
  openPalette?(): void;
  assembleActions?: {
    stepsActive?: boolean;
    openSteps(): void;
    toggleClearance(): void;
    clearanceActive: boolean;
  };
  referenceCanvases?: {
    count: number;
    hasSelection: boolean;
    addFromFile(file: File): void;
  };
  variantsLauncher?: {
    open: boolean;
    visible: boolean;
    onOpen(): void;
  };
}

const GROUP_BY_NAME: Record<(typeof TOOL_GROUPS)[number], readonly Command[]> = {
  create: GROUP_COMMANDS[0] ?? [],
  modify: GROUP_COMMANDS[1] ?? [],
  pattern: GROUP_COMMANDS[2] ?? [],
  combine: GROUP_COMMANDS[3] ?? [],
  inspect: GROUP_COMMANDS[4] ?? [],
};

const BOOLEAN_ID_SET = new Set<string>(BOOLEAN_COMMANDS.map(c => c.id));

const findCmd = (id: string) =>
  id === 'fillet'
    ? FILLET_LAUNCHER
    : commands.find(c => c.id === id) ?? RIBBON_EXTRA_COMMANDS.find(c => c.id === id);

const SKETCH_CMD = findCmd('sketch')!;
const SOLID_CREATE_DIRECT_CMDS = resolveCommandsById(SOLID_CREATE_DIRECT_IDS);
const SOLID_PRIMITIVE_CMDS = resolveCommandsById(SOLID_PRIMITIVE_IDS);
const SOLID_MODIFY_DIRECT_CMDS = resolveCommandsById(SOLID_MODIFY_DIRECT_IDS);
const SOLID_THREAD_CMD = findCmd(SOLID_THREAD_ID);
const SOLID_DOME_CMD = findCmd(SOLID_DOME_ID);
const SOLID_KNURL_CMD = findCmd(SOLID_KNURL_ID);

const PORTAL_VIEWPORT_MARGIN_PX = 8;
const PORTAL_ANCHOR_GAP_PX = 5;
const PORTAL_DEFAULT_WIDTH_PX = 224;
const RIBBON_SCROLL_STEP_PX = 260;
const RIBBON_OVERFLOW_TOLERANCE_PX = 2;
const INITIAL_RIBBON_SCROLL_STATE = { canLeft: false, canRight: false } as const;
const useIsomorphicLayoutEffect = typeof document !== 'undefined' ? useLayoutEffect : useEffect;

interface RibbonPortalPosition {
  readonly top: number;
  readonly left: number;
  readonly maxHeight: number;
}

const DEFAULT_PORTAL_POS: RibbonPortalPosition = {
  top: 0,
  left: PORTAL_VIEWPORT_MARGIN_PX,
  maxHeight: 420,
};

function computePortalPosition(
  anchor: HTMLElement | null,
  menuWidth: number,
  align: 'left' | 'right',
): RibbonPortalPosition {
  if (!anchor || typeof window === 'undefined') return DEFAULT_PORTAL_POS;
  const rect = anchor.getBoundingClientRect();
  const top = Math.round(rect.bottom + PORTAL_ANCHOR_GAP_PX);
  const preferredLeft = align === 'right' ? rect.right - menuWidth : rect.left;
  const maxLeft = Math.max(PORTAL_VIEWPORT_MARGIN_PX, window.innerWidth - menuWidth - PORTAL_VIEWPORT_MARGIN_PX);
  const left = Math.round(Math.max(PORTAL_VIEWPORT_MARGIN_PX, Math.min(preferredLeft, maxLeft)));
  const maxHeight = Math.max(
    180,
    Math.min(Math.round(window.innerHeight * 0.62), Math.round(window.innerHeight - top - 12)),
  );
  return { top, left, maxHeight };
}

interface RibbonFlyoutPortalProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  align?: 'left' | 'right';
  className: string;
  ariaLabel: string;
  children: ReactNode;
}

function RibbonFlyoutPortal({ open, anchorRef, align = 'left', className, ariaLabel, children }: RibbonFlyoutPortalProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<RibbonPortalPosition>(() =>
    computePortalPosition(anchorRef.current, PORTAL_DEFAULT_WIDTH_PX, align),
  );

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    const width = menuRef.current?.offsetWidth || PORTAL_DEFAULT_WIDTH_PX;
    setPos(computePortalPosition(anchorRef.current, width, align));
  }, [open, anchorRef, align]);

  if (!open) return null;

  const content = (
    <div
      ref={menuRef}
      data-ribbon-portal="true"
      className={`ribbon-portal-menu ${className}`}
      role="group"
      aria-label={ariaLabel}
      style={typeof document !== 'undefined' ? { top: pos.top, left: pos.left, maxHeight: pos.maxHeight } : undefined}
    >
      {children}
    </div>
  );

  if (typeof document === 'undefined') return content;
  return createPortal(content, document.body);
}

function resolveSplitCommands(spec: RibbonSplitSpec): { primary: Command | undefined; items: Command[] } {
  const primary = findCmd(spec.primaryId);
  const items = spec.menuIds
    .map(findCmd)
    .filter((c): c is Command => Boolean(c));
  return { primary, items };
}

interface SplitToolButtonProps {
  spec: RibbonSplitSpec;
  ctx: Ctx;
  current: boolean;
  activeId: string | null;
  openMenu: string | null;
  showPrimaryLabel?: boolean;
  unlocked?: boolean;
  onToggleMenu(id: string): void;
  onStartPrimary(cmd: Command, event: MouseEvent<HTMLButtonElement>): void;
  onPrimaryPointerDown?(event: PointerEvent<HTMLButtonElement>): void;
  onStartFromMenu(cmd: Command, event: MouseEvent<HTMLButtonElement>): void;
  toolDragStart(command: Command, event: DragEvent): void;
  toolDragEnd(command: Command, event: DragEvent): void;
}

function SplitToolButton({
  spec,
  ctx,
  current,
  activeId,
  openMenu,
  showPrimaryLabel = false,
  stacked = false,
  unlocked = false,
  onToggleMenu,
  onStartPrimary,
  onPrimaryPointerDown,
  onStartFromMenu,
  toolDragStart,
  toolDragEnd,
}: SplitToolButtonProps & { stacked?: boolean }) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const { primary, items } = resolveSplitCommands(spec);
  if (!primary) return null;
  const isOpen = openMenu === spec.id;
  const help = primary.id === 'extrude' ? extrudeRailHelp(ctx, current) : undefined;
  const available = help ?? studioCommandAvailability(primary, ctx);
  const anyMenuActive = items.some(item => item.id === activeId);
  const menuHandlers = { onStart: onStartFromMenu, onDragStart: toolDragStart, onDragEnd: toolDragEnd };

  return (
    <div ref={anchorRef} className={'rail-flyout-anchor ribbon-split-group' + (stacked ? ' ribbon-split-tile' : '')} data-split-id={spec.id}>
      <ToolButton
        c={primary}
        ok={available.ok}
        reason={available.ok ? '' : available.reason}
        on={activeId === primary.id}
        showLabel={showPrimaryLabel}
        stacked={stacked}
        unlocked={unlocked}
        displayLabel={stacked ? ribbonShortLabel(primary) : undefined}
        focusHelp={!!help}
        helpText={help?.description}
        onStart={onStartPrimary}
        onPointerDown={onPrimaryPointerDown}
        onDragStart={toolDragStart}
        onDragEnd={toolDragEnd}
      />
      {items.length > 1 && (
        <ToolIconButton
          state={isOpen || (anyMenuActive && activeId !== primary.id) ? 'on' : 'idle'}
          className="ribbon-split-caret"
          aria-expanded={isOpen}
          aria-label={`${spec.label} options`}
          data-tip={`${spec.label} options`}
          data-tip-desc={items.map(i => i.label).join(' · ')}
          onClick={() => onToggleMenu(spec.id)}
        >
          <Icon name="expand_more" small />
        </ToolIconButton>
      )}
      <RibbonFlyoutPortal
        open={isOpen && items.length > 0}
        anchorRef={anchorRef}
        className="rail-sublist ribbon-dropdown"
        ariaLabel={`${spec.label} menu`}
      >
        <div className="ribbon-menu-section">{spec.sectionTitle}</div>
        <CommandButtons list={items} {...commandStates(items, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
      </RibbonFlyoutPortal>
    </div>
  );
}

function InspectButtons({ bomOpen, setBomOpen, rebuildOpen, setRebuildOpen, variantsOpen, setVariantsOpen, showDev }: ModelToolsProps['panels'] & { showDev: boolean }) {
  return <>
    <ToolIconButton state={bomOpen ? 'on' : 'idle'} className="model-command justify-start px-1.5" aria-label="BOM" data-tip="Bill of materials" data-tip-desc="Parts and purchase list"
      onClick={() => setBomOpen(v => !v)}><Icon name="cad-bom" small /><span>BOM</span></ToolIconButton>
    {showDev && <ToolIconButton state={rebuildOpen ? 'on' : 'idle'} className="model-command justify-start px-1.5" aria-label="Rebuild" data-tip="Rebuild" data-tip-desc="Rebuild timings and kernel calls"
      onClick={() => { setBomOpen(false); setRebuildOpen(v => !v); }}><Icon name="cad-rebuild" small /><span>Rebuild</span></ToolIconButton>}
    <ToolIconButton state={variantsOpen ? 'on' : 'idle'} className="model-command justify-start px-1.5" aria-label="Variants" data-tip="Variants" data-tip-desc="Assembly variants"
      onClick={() => setVariantsOpen(v => !v)}><Icon name="tune" small /><span>Variants</span></ToolIconButton>
  </>;
}

function RibbonVariantsButton({ variantsLauncher }: Pick<ModelToolsProps, 'variantsLauncher'>) {
  if (!variantsLauncher?.visible) return null;
  return (
    <ToolIconButton
      state={variantsLauncher.open ? 'on' : 'idle'}
      className="model-group-trigger ribbon-variants-btn"
      aria-label="Explore design variants"
      aria-pressed={variantsLauncher.open}
      data-tip="Variants"
      data-tip-key="⌥V"
      data-tip-desc="Explore parametric design variants side by side"
      onClick={variantsLauncher.onOpen}
    >
      <Icon name="hub" small />
      <span>Variants</span>
      <Kbd>⌥V</Kbd>
    </ToolIconButton>
  );
}

const SIMULATE_RAIL_CMD_IDS = ['measure', 'interference'] as const;
const ASSEMBLE_RAIL_CMD_IDS = ['assembly-cut', 'interference', 'measure', 'align', 'distribute', 'center-between-faces', 'snap-move', 'place-on-face'] as const;
const MANUFACTURE_RAIL_CMD_IDS = ['hollow', 'lattice', 'split-bed', 'sheet-plate', 'draft', 'measure'] as const;

function WorkspaceCommandScrollStrip({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState<{ readonly canLeft: boolean; readonly canRight: boolean }>(INITIAL_RIBBON_SCROLL_STATE);
  const syncScroll = useCallback(() => {
    const el = rowRef.current;
    if (!el) return;
    const canLeft = el.scrollLeft > 4;
    const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setScrollState(prev => (prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight }));
  }, []);
  useEffect(() => {
    syncScroll();
    const el = rowRef.current;
    if (!el) return;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncScroll) : null;
    ro?.observe(el);
    window.addEventListener('resize', syncScroll);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', syncScroll);
    };
  }, [syncScroll]);
  const scrollByStep = (delta: number) => {
    rowRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };
  return (
    <div
      className="ribbon-command-viewport workspace-ribbon-viewport"
      data-overflow-left={scrollState.canLeft ? '1' : '0'}
      data-overflow-right={scrollState.canRight ? '1' : '0'}
    >
      {scrollState.canLeft && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ribbon-scroll-btn ribbon-scroll-left h-full rounded-none"
          aria-label={`Scroll ${label.toLowerCase()} left`}
          data-tip="Scroll tools left"
          onClick={() => scrollByStep(-RIBBON_SCROLL_STEP_PX)}
        >
          <Icon name="chevron_left" small />
        </Button>
      )}
      <div
        ref={rowRef}
        className="model-commands"
        role="group"
        aria-label={label}
        onScroll={syncScroll}
        onWheel={e => {
          const el = rowRef.current;
          if (!el || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
          if (el.scrollWidth <= el.clientWidth + 2) return;
          el.scrollLeft += e.deltaY;
        }}
      >
        {children}
      </div>
      {scrollState.canRight && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ribbon-scroll-btn ribbon-scroll-right h-full rounded-none"
          aria-label={`Scroll ${label.toLowerCase()} right`}
          data-tip="Scroll tools right"
          onClick={() => scrollByStep(RIBBON_SCROLL_STEP_PX)}
        >
          <Icon name="chevron_right" small />
        </Button>
      )}
    </div>
  );
}

function SimulateCommandRail({ command, openPalette, variantsLauncher }: Pick<ModelToolsProps, 'command' | 'openPalette' | 'variantsLauncher'>) {
  const { ctx, activeId, startTool, toolDragStart, toolDragEnd } = command;
  const handlers = { onStart: startTool, onDragStart: toolDragStart, onDragEnd: toolDragEnd };
  const railCommands = SIMULATE_RAIL_CMD_IDS.map(findCmd).filter((c): c is Command => !!c);
  return (
    <div className="model-command-rail" data-rail-workspace="Simulate">
      <WorkspaceCommandScrollStrip label="Simulate commands">
        {railCommands.map(c => {
          const available = c.available(ctx);
          return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
            on={activeId === c.id} showLabel {...handlers} />;
        })}
      </WorkspaceCommandScrollStrip>
      <div className="ribbon-spacer" />
      <div className="model-command-groups">
        <RibbonVariantsButton variantsLauncher={variantsLauncher} />
        {openPalette && (
          <ToolIconButton
            className="model-group-trigger justify-between px-1.5"
            onClick={openPalette}
            aria-label="Command palette"
            data-tip="Command palette"
            data-tip-key="⇧⌘K"
            data-tip-desc="Search and run any modeling, assembly, or inspection command"
          >
            <span>All tools</span><Kbd>⇧⌘K</Kbd>
          </ToolIconButton>
        )}
      </div>
    </div>
  );
}

function AssembleCommandRail({ command, panels, assembleActions, domainPacks, openPalette, variantsLauncher }: Pick<ModelToolsProps, 'command' | 'panels' | 'assembleActions' | 'domainPacks' | 'openPalette' | 'variantsLauncher'>) {
  const { ctx, activeId, startTool, toolDragStart, toolDragEnd } = command;
  const handlers = { onStart: startTool, onDragStart: toolDragStart, onDragEnd: toolDragEnd };
  const railCommands = ASSEMBLE_RAIL_CMD_IDS.map(findCmd).filter((c): c is Command => !!c);
  const jointsActive = !!domainPacks?.active.has('robotics');
  return (
    <div className="model-command-rail" data-rail-workspace="Assemble">
      <WorkspaceCommandScrollStrip label="Assemble commands">
        {railCommands.map(c => {
          const available = c.available(ctx);
          return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
            on={activeId === c.id} showLabel {...handlers} />;
        })}
        {assembleActions && (
          <>
            <ToolIconButton
              state={assembleActions.stepsActive ? 'on' : 'idle'}
              className="model-command justify-start"
              aria-label="Assembly steps"
              data-tip="Assembly steps"
              data-tip-desc="Build step-by-step assembly instructions, explode trails, and playback"
              onClick={assembleActions.openSteps}
            >
              <Icon name="list" small /><span>Steps</span>
            </ToolIconButton>
            <ToolIconButton
              state={assembleActions.clearanceActive ? 'on' : 'idle'}
              className="model-command justify-start"
              aria-label="Clearance preview"
              data-tip="Clearance"
              data-tip-desc="Inspect touching surfaces, near clearances, and overlaps between bodies"
              onClick={assembleActions.toggleClearance}
            >
              <Icon name="straighten" small /><span>Clearance</span>
            </ToolIconButton>
          </>
        )}
        <ToolIconButton
          state={panels.bomOpen ? 'on' : 'idle'}
          className="model-command justify-start"
          aria-label="Bill of materials"
          data-tip="Bill of materials"
          data-tip-desc="Inspect part quantities, mass rollup, and export purchase CSV"
          onClick={() => panels.setBomOpen(v => !v)}
        >
          <Icon name="cad-bom" small /><span>BOM</span>
        </ToolIconButton>
        {domainPacks && (
          <ToolIconButton
            state={jointsActive && !panels.bomOpen ? 'on' : 'idle'}
            className="model-command justify-start"
            aria-label="Joints and kinematics"
            data-tip="Joints & Kinematics"
            data-tip-desc="Toggle assembly joints, URDF/MJCF tree, and kinematics inspector"
            onClick={() => {
              if (panels.bomOpen) {
                panels.setBomOpen(false);
                if (!jointsActive) domainPacks.toggle('robotics');
              } else {
                domainPacks.toggle('robotics');
              }
            }}
          >
            <Icon name="settings" small /><span>Joints</span>
          </ToolIconButton>
        )}
      </WorkspaceCommandScrollStrip>
      <div className="ribbon-spacer" />
      <div className="model-command-groups">
        <RibbonVariantsButton variantsLauncher={variantsLauncher} />
        {openPalette && (
          <ToolIconButton
            className="model-group-trigger justify-between px-1.5"
            onClick={openPalette}
            aria-label="Command palette"
            data-tip="Command palette"
            data-tip-key="⇧⌘K"
            data-tip-desc="Search and run any modeling, assembly, or inspection command"
          >
            <span>All tools</span><Kbd>⇧⌘K</Kbd>
          </ToolIconButton>
        )}
      </div>
    </div>
  );
}

function ManufactureCommandRail({ command, openPalette, variantsLauncher }: Pick<ModelToolsProps, 'command' | 'openPalette' | 'variantsLauncher'>) {
  const { ctx, activeId, startTool, toolDragStart, toolDragEnd } = command;
  const handlers = { onStart: startTool, onDragStart: toolDragStart, onDragEnd: toolDragEnd };
  const railCommands = MANUFACTURE_RAIL_CMD_IDS.map(findCmd).filter((c): c is Command => !!c);
  return (
    <div className="model-command-rail" data-rail-workspace="Manufacture">
      <WorkspaceCommandScrollStrip label="Manufacture commands">
        {railCommands.map(c => {
          const available = c.available(ctx);
          return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
            on={activeId === c.id} showLabel {...handlers} />;
        })}
      </WorkspaceCommandScrollStrip>
      <div className="ribbon-spacer" />
      <div className="model-command-groups">
        <RibbonVariantsButton variantsLauncher={variantsLauncher} />
        {openPalette && (
          <ToolIconButton
            className="model-group-trigger justify-between px-1.5"
            onClick={openPalette}
            aria-label="Command palette"
            data-tip="Command palette"
            data-tip-key="⇧⌘K"
            data-tip-desc="Search and run any modeling, assembly, or inspection command"
          >
            <span>All tools</span><Kbd>⇧⌘K</Kbd>
          </ToolIconButton>
        )}
      </div>
    </div>
  );
}

function DesignCommandRail({ initialDomain = 'solid', command, panels, sketchWorkspace, openPalette, referenceCanvases, variantsLauncher }: Pick<ModelToolsProps, 'initialDomain' | 'command' | 'panels' | 'sketchWorkspace' | 'openPalette' | 'referenceCanvases' | 'variantsLauncher'>) {
  const [activeDomain, setActiveDomain] = useState<DesignRibbonDomainId>(initialDomain);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [scrollState, setScrollState] = useState<{ readonly canLeft: boolean; readonly canRight: boolean }>(INITIAL_RIBBON_SCROLL_STATE);
  const railRef = useRef<HTMLDivElement>(null);
  const commandRowRef = useRef<HTMLDivElement>(null);
  const primitivesAnchorRef = useRef<HTMLDivElement>(null);
  const patternAnchorRef = useRef<HTMLDivElement>(null);
  const booleanAnchorRef = useRef<HTMLDivElement>(null);
  const constructAnchorRef = useRef<HTMLDivElement>(null);
  const inspectAnchorRef = useRef<HTMLDivElement>(null);
  const canvasInputRef = useRef<HTMLInputElement>(null);

  const domains = visibleDesignDomains();
  const effectiveDomain: DesignRibbonDomainId = domains.some(d => d.id === activeDomain) ? activeDomain : 'solid';

  const toggleMenu = (id: string) => setOpenMenu(prev => (prev === id ? null : id));

  const updateScrollState = useCallback(() => {
    const el = commandRowRef.current;
    if (!el) return;
    const canLeft = el.scrollLeft > RIBBON_OVERFLOW_TOLERANCE_PX;
    const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - RIBBON_OVERFLOW_TOLERANCE_PX;
    setScrollState(prev => (prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight }));
  }, []);

  useEffect(() => {
    const el = commandRowRef.current;
    if (!el) return;
    el.scrollLeft = 0;
    updateScrollState();
    const rafId = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(updateScrollState)
      : null;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateScrollState) : null;
    ro?.observe(el);
    window.addEventListener('resize', updateScrollState);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', updateScrollState);
    };
  }, [effectiveDomain, updateScrollState]);

  const handleRibbonScroll = () => {
    updateScrollState();
    if (openMenu) setOpenMenu(null);
  };

  const handleRibbonWheel = (event: WheelEvent<HTMLDivElement>) => {
    const el = commandRowRef.current;
    if (!el) return;
    if (el.scrollWidth <= el.clientWidth + RIBBON_OVERFLOW_TOLERANCE_PX) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
      el.scrollLeft += event.deltaY;
      updateScrollState();
      if (openMenu) setOpenMenu(null);
    }
  };

  const scrollRibbonBy = (delta: number) => {
    const el = commandRowRef.current;
    if (!el) return;
    if (openMenu) setOpenMenu(null);
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: delta, behavior: 'smooth' });
    } else {
      el.scrollLeft += delta;
    }
  };

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (railRef.current?.contains(target)) return;
      if (target.closest('[data-ribbon-portal="true"]')) return;
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    const onResize = () => setOpenMenu(null);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [openMenu]);

  const { ctx, current, activeId, startTool, toolDragStart, toolDragEnd } = command;
  const startFromMenu = (cmd: Command) => {
    setOpenMenu(null);
    startTool(cmd);
  };
  const handlers = { onStart: startTool, onDragStart: toolDragStart, onDragEnd: toolDragEnd };
  const menuHandlers = { onStart: startFromMenu, onDragStart: toolDragStart, onDragEnd: toolDragEnd };

  const patternCmds = GROUP_BY_NAME.pattern;
  const extraCombineCmds = GROUP_BY_NAME.combine.filter(c => !BOOLEAN_ID_SET.has(c.id));
  const assemblyCutCmd = findCmd('assembly-cut');
  const booleanAllCmds = [
    ...BOOLEAN_COMMANDS,
    ...extraCombineCmds,
    ...(assemblyCutCmd ? [assemblyCutCmd] : []),
  ];
  const inspectCmds = GROUP_BY_NAME.inspect;

  const booleanAvail = BOOLEAN_COMMANDS[0].available(ctx);
  const booleanOpen = openMenu === 'boolean';
  const isBoolActive = booleanAllCmds.some(c => c.id === activeId);
  const isPlaneActive = CONSTRUCTION_PLANE_COMMANDS.some(pc => pc.id === activeId);
  const isPrimitiveActive = SOLID_PRIMITIVE_CMDS.some(c => c.id === activeId);
  const isPatternActive = patternCmds.some(c => c.id === activeId);
  const isInspectActive = inspectCmds.some(c => c.id === activeId) || panels.bomOpen || panels.variantsOpen || panels.rebuildOpen;

  const booleanPrereq = !booleanAvail.ok ? classifyCommandPrereq(booleanAvail.reason) : null;

  const sharedRibbonCommands: Command[] = [
    findCmd(SOLID_TRANSFORM_SPLIT.primaryId),
    BOOLEAN_COMMANDS[0],
  ].filter((c): c is Command => Boolean(c));

  const domainTileCommands: Command[] = [
    ...(effectiveDomain === 'solid'
      ? [
          SKETCH_CMD,
          findCmd(SOLID_EXTRUDE_SPLIT.primaryId),
          findCmd(SOLID_LOFT_SPLIT.primaryId),
          ...SOLID_CREATE_DIRECT_CMDS,
          findCmd(SOLID_FILLET_SPLIT.primaryId),
          ...SOLID_MODIFY_DIRECT_CMDS,
          findCmd(SOLID_FACE_SPLIT.primaryId),
          SOLID_THREAD_CMD,
          SOLID_DOME_CMD,
          SOLID_KNURL_CMD,
        ].filter((c): c is Command => Boolean(c))
      : effectiveDomain === 'parts'
        ? [
            ...PARTS_SPLITS.map(spec => findCmd(spec.primaryId)),
            ...PARTS_HARDWARE_SPLITS.map(spec => findCmd(spec.primaryId)),
            ...PARTS_MECHANISM_SPLITS.map(spec => findCmd(spec.primaryId)),
          ].filter((c): c is Command => Boolean(c))
        : DOMAIN_RIBBON_GROUPS[effectiveDomain].flatMap(group => {
            if (!group.items) return resolveCommandsById(group.ids, RIBBON_EXTRA_COMMANDS);
            const tileIds = group.items.map(item => (typeof item === 'string' ? item : item.primaryId));
            return resolveCommandsById(tileIds, RIBBON_EXTRA_COMMANDS);
          })),
    ...sharedRibbonCommands,
  ];

  const readyDomainIds = domainTileCommands
    .filter(c => (c.id === 'extrude' ? extrudeRailHelp(ctx, current).ok : studioCommandAvailability(c, ctx).ok))
    .map(c => c.id);
  const readySig = readyDomainIds.join(',');
  const selectionContext = formatSelectionContext(ctx.selection, readyDomainIds.length, domainTileCommands.length);

  const prevReadyRef = useRef<{ domain: DesignRibbonDomainId; ready: Set<string> }>({
    domain: effectiveDomain,
    ready: new Set(readyDomainIds),
  });
  const [unlockedIds, setUnlockedIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const currentReady = new Set(readySig ? readySig.split(',') : []);
    if (prevReadyRef.current.domain !== effectiveDomain) {
      prevReadyRef.current = { domain: effectiveDomain, ready: currentReady };
      setUnlockedIds(prev => (prev.size > 0 ? new Set() : prev));
      return;
    }
    const newlyUnlocked = [...currentReady].filter(id => !prevReadyRef.current.ready.has(id));
    prevReadyRef.current = { domain: effectiveDomain, ready: currentReady };
    if (newlyUnlocked.length === 0) return;
    setUnlockedIds(new Set(newlyUnlocked));
    const timer = globalThis.setTimeout(() => setUnlockedIds(new Set()), 900);
    return () => globalThis.clearTimeout(timer);
  }, [effectiveDomain, readySig]);

  const renderStackedTile = (c: Command) => {
    const available = studioCommandAvailability(c, ctx);
    return (
      <ToolButton
        key={c.id}
        c={c}
        ok={available.ok}
        reason={available.ok ? '' : available.reason}
        on={activeId === c.id}
        stacked
        unlocked={unlockedIds.has(c.id)}
        displayLabel={ribbonShortLabel(c)}
        {...handlers}
      />
    );
  };

  const renderDomainItem = (item: DomainRibbonItem) => {
    if (typeof item === 'string') {
      const cmd = findCmd(item);
      return cmd ? renderStackedTile(cmd) : null;
    }
    return (
      <SplitToolButton
        key={item.id}
        spec={item}
        ctx={ctx}
        current={current}
        activeId={activeId}
        openMenu={openMenu}
        stacked
        unlocked={unlockedIds.has(item.primaryId)}
        onToggleMenu={toggleMenu}
        onStartPrimary={startTool}
        onStartFromMenu={startFromMenu}
        toolDragStart={toolDragStart}
        toolDragEnd={toolDragEnd}
      />
    );
  };

  return <div
    ref={railRef}
    className="model-command-rail ribbon-2tier"
    data-rail-workspace="Design"
    data-design-domain={effectiveDomain}
    onKeyDown={event => {
      if (event.key === 'Escape' && openMenu) {
        event.stopPropagation();
        setOpenMenu(null);
        return;
      }
      // Enter activates the focused rail button. The workspace handler applies a draft from the canvas.
      if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button')) event.stopPropagation();
    }}
  >
    {/* Row 1: SolidCraft-style Domain Tab Strip + Right Utilities (Packs · Variants · Search) */}
    <div className="ribbon-tab-row">
      <div className="ribbon-domain-tabs" role="tablist" aria-label="Design domains">
        {domains.map(tab => {
          const selected = tab.id === effectiveDomain;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-domain-tab={tab.id}
              className={'ribbon-domain-tab' + (selected ? ' active' : '')}
              data-tip={tab.label}
              data-tip-desc={tab.hint}
              onClick={() => {
                setActiveDomain(tab.id);
                setOpenMenu(null);
                command.onClearPickNotice?.();
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="ribbon-spacer" />

      <div
        className={'ribbon-selection-chip' + (selectionContext.active ? ' active' : '')}
        data-selection-active={selectionContext.active ? '1' : '0'}
        data-tip="Selection context"
        data-tip-desc="Dimmed tools show the prerequisite badge they need (Sk, Face, Edge, 2+B, Lib) and unlock automatically when selected."
      >
        <span className="ribbon-selection-dot" aria-hidden="true" />
        <span>{selectionContext.label}</span>
      </div>

      <div className="model-command-groups ribbon-end">
        <RibbonVariantsButton variantsLauncher={variantsLauncher} />
        {openPalette && (
          <ToolIconButton
            className="model-group-trigger justify-between px-1.5"
            onClick={openPalette}
            aria-label="Command palette"
          >
            <span>Search</span>
            <Kbd>⇧⌘K</Kbd>
          </ToolIconButton>
        )}
      </div>
    </div>

    {/* Row 2: Full-width Stacked Icon + Label Command Ribbon with Semantic Group Footers & Overflow Scroll */}
    <div
      className="ribbon-command-viewport"
      data-overflow-left={scrollState.canLeft ? '1' : '0'}
      data-overflow-right={scrollState.canRight ? '1' : '0'}
    >
      {scrollState.canLeft && (
        <button
          type="button"
          className="ribbon-scroll-btn ribbon-scroll-left"
          aria-label="Scroll ribbon left"
          data-tip="Scroll tools left"
          onClick={() => scrollRibbonBy(-RIBBON_SCROLL_STEP_PX)}
        >
          <Icon name="chevron_left" small />
        </button>
      )}
      <div
        ref={commandRowRef}
        className="ribbon-command-row"
        onScroll={handleRibbonScroll}
        onWheel={handleRibbonWheel}
      >
      {effectiveDomain === 'solid' && (
        <>
          <div className="ribbon-group" role="group" aria-label="Create commands">
            <div className="ribbon-group-items">
              <SplitToolButton
                spec={SOLID_SKETCH_SPLIT}
                ctx={ctx}
                current={current}
                activeId={activeId}
                openMenu={openMenu}
                stacked
                unlocked={unlockedIds.has(SOLID_SKETCH_SPLIT.primaryId)}
                onToggleMenu={toggleMenu}
                onStartPrimary={(_, event) => sketchWorkspace.request(event)}
                onPrimaryPointerDown={sketchWorkspace.rememberFocus}
                onStartFromMenu={(cmd, event) => {
                  setOpenMenu(null);
                  if (cmd.id === 'sketch') {
                    sketchWorkspace.request(event);
                    return;
                  }
                  startTool(cmd);
                }}
                toolDragStart={toolDragStart}
                toolDragEnd={toolDragEnd}
              />
              <SplitToolButton
                spec={SOLID_EXTRUDE_SPLIT}
                ctx={ctx}
                current={current}
                activeId={activeId}
                openMenu={openMenu}
                stacked
                unlocked={unlockedIds.has(SOLID_EXTRUDE_SPLIT.primaryId)}
                onToggleMenu={toggleMenu}
                onStartPrimary={startTool}
                onStartFromMenu={startFromMenu}
                toolDragStart={toolDragStart}
                toolDragEnd={toolDragEnd}
              />
              <SplitToolButton
                spec={SOLID_LOFT_SPLIT}
                ctx={ctx}
                current={current}
                activeId={activeId}
                openMenu={openMenu}
                stacked
                unlocked={unlockedIds.has(SOLID_LOFT_SPLIT.primaryId)}
                onToggleMenu={toggleMenu}
                onStartPrimary={startTool}
                onStartFromMenu={startFromMenu}
                toolDragStart={toolDragStart}
                toolDragEnd={toolDragEnd}
              />
              {SOLID_CREATE_DIRECT_CMDS.map(renderStackedTile)}
              <div ref={primitivesAnchorRef} className="rail-flyout-anchor">
                <ToolIconButton
                  state={isPrimitiveActive || openMenu === 'primitives' ? 'on' : 'idle'}
                  className="model-group-trigger ribbon-tile ribbon-menu-tile"
                  aria-expanded={openMenu === 'primitives'}
                  aria-label="Primitives"
                  data-tip="Primitives"
                  data-tip-desc="Box, Cylinder, Sphere, Cone, Torus, Tube, Wedge, Prism, Text"
                  onClick={() => toggleMenu('primitives')}
                >
                  <Icon name="cad-box" />
                  <span className="tool-btn-label">Shapes <Icon name="expand_more" small className="ribbon-tile-caret" /></span>
                </ToolIconButton>
                <RibbonFlyoutPortal
                  open={openMenu === 'primitives'}
                  anchorRef={primitivesAnchorRef}
                  className="rail-sublist ribbon-dropdown ribbon-dropdown-grid"
                  ariaLabel="Primitives menu"
                >
                  <div className="ribbon-menu-section">Primitives &amp; Shapes</div>
                  <div className="ribbon-menu-grid">
                    <CommandButtons list={SOLID_PRIMITIVE_CMDS} {...commandStates(SOLID_PRIMITIVE_CMDS, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
                  </div>
                </RibbonFlyoutPortal>
              </div>
            </div>
            <div className="ribbon-group-footer">Create</div>
          </div>

          <div className="ribbon-group" role="group" aria-label="Modify commands">
            <div className="ribbon-group-items">
              <SplitToolButton
                spec={SOLID_FILLET_SPLIT}
                ctx={ctx}
                current={current}
                activeId={activeId}
                openMenu={openMenu}
                stacked
                unlocked={unlockedIds.has(SOLID_FILLET_SPLIT.primaryId)}
                onToggleMenu={toggleMenu}
                onStartPrimary={startTool}
                onStartFromMenu={startFromMenu}
                toolDragStart={toolDragStart}
                toolDragEnd={toolDragEnd}
              />
              {SOLID_MODIFY_DIRECT_CMDS.map(renderStackedTile)}
              <SplitToolButton
                spec={SOLID_FACE_SPLIT}
                ctx={ctx}
                current={current}
                activeId={activeId}
                openMenu={openMenu}
                stacked
                unlocked={unlockedIds.has(SOLID_FACE_SPLIT.primaryId)}
                onToggleMenu={toggleMenu}
                onStartPrimary={startTool}
                onStartFromMenu={startFromMenu}
                toolDragStart={toolDragStart}
                toolDragEnd={toolDragEnd}
              />
              {SOLID_THREAD_CMD && renderStackedTile(SOLID_THREAD_CMD)}
              {SOLID_DOME_CMD && renderStackedTile(SOLID_DOME_CMD)}
              {SOLID_KNURL_CMD && renderStackedTile(SOLID_KNURL_CMD)}
            </div>
            <div className="ribbon-group-footer">Modify</div>
          </div>
        </>
      )}

      {effectiveDomain === 'parts' && (
        <>
          <div className="ribbon-group" role="group" aria-label="Transmission commands">
            <div className="ribbon-group-items">
              {PARTS_SPLITS.map(spec => (
                <SplitToolButton
                  key={spec.id}
                  spec={spec}
                  ctx={ctx}
                  current={current}
                  activeId={activeId}
                  openMenu={openMenu}
                  stacked
                  unlocked={unlockedIds.has(spec.primaryId)}
                  onToggleMenu={toggleMenu}
                  onStartPrimary={startTool}
                  onStartFromMenu={startFromMenu}
                  toolDragStart={toolDragStart}
                  toolDragEnd={toolDragEnd}
                />
              ))}
            </div>
            <div className="ribbon-group-footer">Transmission</div>
          </div>

          <div className="ribbon-group" role="group" aria-label="Hardware commands">
            <div className="ribbon-group-items">
              {PARTS_HARDWARE_SPLITS.map(renderDomainItem)}
            </div>
            <div className="ribbon-group-footer">Hardware</div>
          </div>

          <div className="ribbon-group" role="group" aria-label="Mechanism commands">
            <div className="ribbon-group-items">
              {PARTS_MECHANISM_SPLITS.map(renderDomainItem)}
            </div>
            <div className="ribbon-group-footer">Mechanisms</div>
          </div>
        </>
      )}

      {effectiveDomain !== 'solid' && effectiveDomain !== 'parts' && (
        <>
          {DOMAIN_RIBBON_GROUPS[effectiveDomain].map(group => (
            <div key={group.label} className="ribbon-group" role="group" aria-label={`${effectiveDomain} ${group.label} commands`}>
              <div className="ribbon-group-items">
                {group.items
                  ? group.items.map(renderDomainItem)
                  : resolveCommandsById(group.ids, RIBBON_EXTRA_COMMANDS).map(renderStackedTile)}
              </div>
              <div className="ribbon-group-footer">{group.label}</div>
            </div>
          ))}
        </>
      )}

      <div className="ribbon-group" role="group" aria-label="Transform, Pattern, and Boolean" data-ribbon-shared="true">
        <div className="ribbon-group-items">
          <SplitToolButton
            spec={SOLID_TRANSFORM_SPLIT}
            ctx={ctx}
            current={current}
            activeId={activeId}
            openMenu={openMenu}
            stacked
            unlocked={unlockedIds.has(SOLID_TRANSFORM_SPLIT.primaryId)}
            onToggleMenu={toggleMenu}
            onStartPrimary={startTool}
            onStartFromMenu={startFromMenu}
            toolDragStart={toolDragStart}
            toolDragEnd={toolDragEnd}
          />
          {patternCmds.length > 0 && (
            <div ref={patternAnchorRef} className="rail-flyout-anchor">
              <ToolIconButton
                state={isPatternActive || openMenu === 'pattern' ? 'on' : 'idle'}
                className="model-group-trigger ribbon-tile ribbon-menu-tile"
                aria-expanded={openMenu === 'pattern'}
                aria-label="Pattern tools"
                data-tip="Pattern & Mirror"
                data-tip-desc="Mirror, Linear, Circular, Curve, and Fill patterns"
                onClick={() => toggleMenu('pattern')}
              >
                <Icon name="cad-pattern-linear" />
                <span className="tool-btn-label">Pattern <Icon name="expand_more" small className="ribbon-tile-caret" /></span>
              </ToolIconButton>
              <RibbonFlyoutPortal
                open={openMenu === 'pattern'}
                anchorRef={patternAnchorRef}
                className="rail-sublist ribbon-dropdown"
                ariaLabel="Pattern tools menu"
              >
                <div className="ribbon-menu-section">Pattern &amp; Mirror</div>
                <CommandButtons list={patternCmds} {...commandStates(patternCmds, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
              </RibbonFlyoutPortal>
            </div>
          )}
          <div ref={booleanAnchorRef} className="rail-flyout-anchor">
            <ToolIconButton
              state={isBoolActive || booleanOpen ? 'on' : booleanAvail.ok ? 'idle' : 'off'}
              className={'model-group-trigger ribbon-tile ribbon-menu-tile' + (unlockedIds.has(BOOLEAN_COMMANDS[0].id) ? ' ribbon-tile-unlocked' : '')}
              aria-expanded={booleanOpen}
              aria-label="Boolean"
              data-tip="Boolean"
              data-tip-desc="Union, Subtract, Intersect, Boundary fill, Assembly cut"
              data-tip-off={booleanPrereq ? booleanPrereq.reason : ''}
              data-tip-prereq={booleanPrereq ? booleanPrereq.pill : undefined}
              data-tip-ready={booleanAvail.ok ? '1' : undefined}
              data-tip-cta={booleanPrereq ? 'Add or select 2+ bodies to combine' : undefined}
              onClick={() => toggleMenu('boolean')}
            >
              <Icon name="cad-union" />
              <span className="tool-btn-label">Combine <Icon name="expand_more" small className="ribbon-tile-caret" /></span>
              {booleanPrereq && <span className="ribbon-prereq-badge" aria-hidden="true">{booleanPrereq.badge}</span>}
            </ToolIconButton>
            <RibbonFlyoutPortal
              open={booleanOpen}
              anchorRef={booleanAnchorRef}
              className="rail-sublist ribbon-dropdown"
              ariaLabel="Boolean operations"
            >
              <div className="ribbon-menu-section">Combine Bodies</div>
              <CommandButtons list={booleanAllCmds} {...commandStates(booleanAllCmds, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
            </RibbonFlyoutPortal>
          </div>
        </div>
        <div className="ribbon-group-footer">Transform &amp; Bool</div>
      </div>

      <div className="ribbon-group" role="group" aria-label="Construct and Inspect" data-ribbon-shared="true">
        <div className="ribbon-group-items">
          {referenceCanvases && (
            <input
              ref={canvasInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml"
              className="sr-only"
              aria-label="Import reference canvas file"
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) referenceCanvases.addFromFile(file);
              }}
            />
          )}
          <div ref={constructAnchorRef} className="rail-flyout-anchor">
            <ToolIconButton
              className="model-group-trigger ribbon-tile ribbon-menu-tile"
              state={isPlaneActive || openMenu === 'construct' ? 'on' : 'idle'}
              aria-expanded={openMenu === 'construct'}
              aria-label="Construction plane"
              data-tip="Construct"
              data-tip-desc="Offset, Along Path, Tangent, Angle, 3-Point, Midplane, Points, Axes & Reference Canvas"
              onClick={() => toggleMenu('construct')}
            >
              <Icon name="cad-sketch" />
              <span className="tool-btn-label">Planes <Icon name="expand_more" small className="ribbon-tile-caret" /></span>
            </ToolIconButton>
            <RibbonFlyoutPortal
              open={openMenu === 'construct'}
              anchorRef={constructAnchorRef}
              align="right"
              className="rail-sublist ribbon-dropdown"
              ariaLabel="Construction planes"
            >
              <div className="ribbon-menu-section">Planes &amp; Datums</div>
              <CommandButtons list={CONSTRUCTION_PLANE_COMMANDS} {...commandStates(CONSTRUCTION_PLANE_COMMANDS, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
              {referenceCanvases && (
                <>
                  <div className="ribbon-menu-section">Reference</div>
                  <ToolIconButton
                    className="model-command justify-start px-1.5"
                    state={referenceCanvases.hasSelection ? 'on' : 'idle'}
                    aria-label="Reference Canvas"
                    data-tip="Reference Canvas"
                    data-tip-desc="Place a PNG, JPEG, or SVG image on a plane, calibrate scale, and trace into sketch"
                    onClick={() => {
                      setOpenMenu(null);
                      canvasInputRef.current?.click();
                    }}
                  >
                    <Icon name="image" small />
                    <span className="tool-btn-label">Reference Canvas{referenceCanvases.count > 0 ? ` (${referenceCanvases.count})` : ''}</span>
                  </ToolIconButton>
                </>
              )}
            </RibbonFlyoutPortal>
          </div>

          <div ref={inspectAnchorRef} className="rail-flyout-anchor">
            <ToolIconButton
              className="model-group-trigger ribbon-tile ribbon-menu-tile"
              state={isInspectActive || openMenu === 'inspect' ? 'on' : 'idle'}
              aria-expanded={openMenu === 'inspect'}
              aria-label="Inspect tools"
              data-tip="Inspect"
              data-tip-desc="Measure, Interference, Fit class, Smart Selection, BOM"
              onClick={() => toggleMenu('inspect')}
            >
              <Icon name="straighten" />
              <span className="tool-btn-label">Inspect <Icon name="expand_more" small className="ribbon-tile-caret" /></span>
            </ToolIconButton>
            <RibbonFlyoutPortal
              open={openMenu === 'inspect'}
              anchorRef={inspectAnchorRef}
              align="right"
              className="rail-sublist ribbon-dropdown"
              ariaLabel="Inspect tools menu"
            >
              {inspectCmds.length > 0 && (
                <>
                  <div className="ribbon-menu-section">Measure &amp; Analyze</div>
                  <CommandButtons list={inspectCmds} {...commandStates(inspectCmds, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
                </>
              )}
              <div className="ribbon-menu-section">Part Panels</div>
              <InspectButtons
                bomOpen={panels.bomOpen}
                setBomOpen={v => { setOpenMenu(null); panels.setBomOpen(v); }}
                rebuildOpen={panels.rebuildOpen}
                setRebuildOpen={v => { setOpenMenu(null); panels.setRebuildOpen(v); }}
                variantsOpen={panels.variantsOpen}
                setVariantsOpen={v => { setOpenMenu(null); panels.setVariantsOpen(v); }}
                showDev
              />
            </RibbonFlyoutPortal>
          </div>
        </div>
        <div className="ribbon-group-footer">Construct</div>
      </div>
      </div>
      {scrollState.canRight && (
        <button
          type="button"
          className="ribbon-scroll-btn ribbon-scroll-right"
          aria-label="Scroll ribbon right"
          data-tip="Scroll tools right"
          onClick={() => scrollRibbonBy(RIBBON_SCROLL_STEP_PX)}
        >
          <Icon name="chevron_right" small />
        </button>
      )}
    </div>
  </div>;
}

export function ModelTools({ workspace = 'Design', initialDomain, sketch, setSketch, onSelectSketchTool, onToggleConstruction, clearSketchProfile, command, panels, sketchWorkspace, domainPacks, openPalette, assembleActions, referenceCanvases, variantsLauncher }: ModelToolsProps) {
  if (!sketch) {
    if (workspace === 'Assemble') {
      return <AssembleCommandRail command={command} panels={panels} assembleActions={assembleActions} domainPacks={domainPacks} openPalette={openPalette} variantsLauncher={variantsLauncher} />;
    }
    if (workspace === 'Manufacture') {
      return <ManufactureCommandRail command={command} openPalette={openPalette} variantsLauncher={variantsLauncher} />;
    }
    if (workspace === 'Simulate') {
      return <SimulateCommandRail command={command} openPalette={openPalette} variantsLauncher={variantsLauncher} />;
    }
    return <DesignCommandRail initialDomain={initialDomain} command={command} panels={panels} sketchWorkspace={sketchWorkspace} openPalette={openPalette} referenceCanvases={referenceCanvases} variantsLauncher={variantsLauncher} />;
  }
  const toolById = new Map(TOOLS.map(t => [t.tool, t]));
  const renderSketchTool = (toolId: SketchTool) => {
    const t = toolById.get(toolId);
    if (!t) return null;
    return (
      <ToolIconButton
        key={t.tool}
        className="sketch-ribbon-tile"
        state={sketch.tool === t.tool ? 'on' : 'idle'}
        data-tip={t.label}
        data-tip-key={t.key}
        data-tip-desc={t.hint}
        data-tip-focus
        aria-label={t.label}
        aria-pressed={sketch.tool === t.tool}
        onClick={() => (onSelectSketchTool ? onSelectSketchTool(t.tool) : setSketch(s => s && switchTool(s, t.tool)))}
      >
        <Icon name={t.icon} />
        <span className="tool-btn-label">{SKETCH_TOOL_SHORT_LABEL[t.tool] ?? t.label}</span>
      </ToolIconButton>
    );
  };
  return (
    <SketchScrollablePalette>
      {SKETCH_TOOL_GROUPS.map(group => (
        <div key={group.id} className="sketch-tool-group" role="group" aria-label={group.label}>
          <div className="sketch-tool-grid">
            {group.tools.map(renderSketchTool)}
            {group.id === 'modify' && (
              <>
                <ToolIconButton
                  className="sketch-ribbon-tile"
                  state={sketch.construct ? 'on' : 'idle'}
                  data-tip="Construction"
                  data-tip-focus
                  aria-pressed={!!sketch.construct}
                  data-tip-key="X"
                  data-tip-desc="Draw references: dashed shapes to snap to, not part of the profile"
                  aria-label="Construction"
                  onClick={() => (onToggleConstruction ? onToggleConstruction() : setSketch(s => s && { ...s, construct: !s.construct }))}
                >
                  <Icon name="cad-sk-construction" />
                  <span className="tool-btn-label">Const</span>
                </ToolIconButton>
                {(sketch.done ?? []).some(d => d.construction) && (
                  <ToolIconButton
                    className="sketch-ribbon-tile"
                    state={sketch.hideConstruction ? 'on' : 'idle'}
                    data-tip={sketch.hideConstruction ? 'Show construction' : 'Hide construction'}
                    data-tip-desc="Hidden reference shapes stay with the sketch. They are excluded from snapping and Trim."
                    aria-label={sketch.hideConstruction ? 'Show construction' : 'Hide construction'}
                    aria-pressed={!!sketch.hideConstruction}
                    title={sketch.hideConstruction ? 'Show construction' : 'Hide construction'}
                    onClick={() => setSketch(s => s && { ...s, hideConstruction: !s.hideConstruction })}
                  >
                    <Icon name={sketch.hideConstruction ? 'visibility_off' : 'visibility'} />
                    <span className="tool-btn-label">{sketch.hideConstruction ? 'Show' : 'Hide'}</span>
                  </ToolIconButton>
                )}
                <ToolIconButton
                  className="sketch-ribbon-tile"
                  data-tip="Clear profile"
                  data-tip-desc="Remove every shape drawn in this sketch"
                  aria-label="Clear profile"
                  onClick={clearSketchProfile}
                >
                  <Icon name="ink_eraser" />
                  <span className="tool-btn-label">Clear</span>
                </ToolIconButton>
              </>
            )}
          </div>
          <div className="sketch-tool-group-label">{group.label}</div>
        </div>
      ))}
      <div className="sketch-tool-group" role="group" aria-label="Create 3D">
        <div className="sketch-tool-grid">
          {SKETCH_LAUNCH_FEATURES.map(cmd => (
            <ToolIconButton
              key={cmd.id}
              className="sketch-ribbon-tile"
              data-tip={`${cmd.label} (finishes sketch)`}
              data-tip-desc="Auto-finish this sketch and start tool"
              aria-label={cmd.label}
              onClick={() => command.startTool(cmd)}
            >
              <Icon name={commandIconName(cmd.id, cmd.icon)} />
              <span className="tool-btn-label">{SKETCH_CREATE_SHORT_LABEL[cmd.id as (typeof SKETCH_LAUNCH_FEATURE_IDS)[number]] ?? cmd.label}</span>
            </ToolIconButton>
          ))}
        </div>
        <div className="sketch-tool-group-label">Create</div>
      </div>
    </SketchScrollablePalette>
  );
}

function SketchScrollablePalette({ children }: { children: ReactNode }) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState({ canLeft: false, canRight: false });
  const syncScroll = useCallback(() => {
    const el = rowRef.current;
    if (!el) return;
    const canLeft = el.scrollLeft > 4;
    const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setScrollState(prev => (prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight }));
  }, []);
  useEffect(() => {
    syncScroll();
    const el = rowRef.current;
    if (!el) return;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncScroll) : null;
    ro?.observe(el);
    window.addEventListener('resize', syncScroll);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', syncScroll);
    };
  }, [syncScroll]);
  const scrollByStep = (delta: number) => {
    rowRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };
  return (
    <div
      className="ribbon-command-viewport sketch-ribbon-viewport"
      data-overflow-left={scrollState.canLeft ? '1' : '0'}
      data-overflow-right={scrollState.canRight ? '1' : '0'}
    >
      {scrollState.canLeft && (
        <button
          type="button"
          className="ribbon-scroll-btn ribbon-scroll-left"
          aria-label="Scroll sketch tools left"
          onClick={() => scrollByStep(-RIBBON_SCROLL_STEP_PX)}
        >
          <Icon name="chevron_left" small />
        </button>
      )}
      <div
        ref={rowRef}
        className="sketch-tool-palette"
        data-sketch-palette="categorized"
        onScroll={syncScroll}
        onWheel={e => {
          const el = rowRef.current;
          if (!el || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
          if (el.scrollWidth <= el.clientWidth + 2) return;
          el.scrollLeft += e.deltaY;
        }}
      >
        {children}
      </div>
      {scrollState.canRight && (
        <button
          type="button"
          className="ribbon-scroll-btn ribbon-scroll-right"
          aria-label="Scroll sketch tools right"
          onClick={() => scrollByStep(RIBBON_SCROLL_STEP_PX)}
        >
          <Icon name="chevron_right" small />
        </button>
      )}
    </div>
  );
}
