import { useEffect, useRef, useState, type Dispatch, type DragEvent, type MouseEvent, type PointerEvent, type SetStateAction } from 'react';
import { commands, type Command, type Ctx } from '@barocss/cad-model/app/commands';
import { ToolIconButton } from '@/components/ui/tool-button';
import { extrudeRailHelp } from '../app/extrudeRailHelp';
import { BOOLEAN_COMMANDS, CONSTRUCTION_PLANE_COMMANDS } from '../app/modelRail';
import { SKETCH_TOOL_GROUPS, switchTool, TOOLS } from '../app/sketchControls';
import { GROUP_COMMANDS, PLACE_COMMANDS, TOOL_GROUPS } from '../app/studioConstants';
import {
  DOMAIN_PACKS,
  domainPackForCommand,
  type DomainPackId,
  type StudioWorkspace,
} from '../app/workspaceIa';
import type { SketchState, SketchTool } from '../viewport/Viewport';
import { Icon, Kbd } from './atoms';
import { commandIconName } from './commandIcons';
import { CommandButtons, ToolButton, commandStates } from './ToolButton';

const SKETCH_LAUNCH_FEATURE_IDS = ['extrude', 'thin-extrude', 'revolve', 'loft', 'sweep-curve'] as const;
const SKETCH_LAUNCH_FEATURES = SKETCH_LAUNCH_FEATURE_IDS
  .map(id => commands.find(c => c.id === id))
  .filter((c): c is Command => Boolean(c));

interface ModelToolsProps {
  workspace?: StudioWorkspace;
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

const INLINE_CREATE_IDS = ['sketch', 'extrude', 'revolve', 'hole'] as const;
const INLINE_MODIFY_IDS = ['fillet', 'chamfer', 'shell'] as const;
const INLINE_CREATE_SET = new Set<string>(INLINE_CREATE_IDS);
const INLINE_MODIFY_SET = new Set<string>(INLINE_MODIFY_IDS);
const BOOLEAN_ID_SET = new Set<string>(BOOLEAN_COMMANDS.map(c => c.id));

const findCmd = (id: string) => commands.find(c => c.id === id);

const INLINE_CREATE_COMMANDS = INLINE_CREATE_IDS.map(findCmd).filter((c): c is Command => Boolean(c));
const INLINE_MODIFY_COMMANDS = INLINE_MODIFY_IDS.map(findCmd).filter((c): c is Command => Boolean(c));

function filterByDomainPacks(list: readonly Command[], activePacks?: ReadonlySet<DomainPackId>): Command[] {
  if (!activePacks) return [...list];
  return list.filter(cmd => {
    const owner = domainPackForCommand(cmd.id);
    return !owner || activePacks.has(owner);
  });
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
      className="model-group-trigger ribbon-variants-btn px-2"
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

function SimulateCommandRail({ command, openPalette, variantsLauncher }: Pick<ModelToolsProps, 'command' | 'openPalette' | 'variantsLauncher'>) {
  const { ctx, activeId, startTool, toolDragStart, toolDragEnd } = command;
  const handlers = { onStart: startTool, onDragStart: toolDragStart, onDragEnd: toolDragEnd };
  const railCommands = ['measure', 'interference'].map(findCmd).filter((c): c is Command => !!c);
  return (
    <div className="model-command-rail" data-rail-workspace="Simulate">
      <div className="model-commands" role="group" aria-label="Simulate commands">
        {railCommands.map(c => {
          const available = c.available(ctx);
          return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
            on={activeId === c.id} showLabel {...handlers} />;
        })}
      </div>
      <div className="ribbon-spacer" />
      <div className="model-command-groups">
        <RibbonVariantsButton variantsLauncher={variantsLauncher} />
        {openPalette && (
          <ToolIconButton className="model-group-trigger justify-between px-1.5" onClick={openPalette} aria-label="Command palette">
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
  const railCommands = ['assembly-cut', 'interference', 'measure', 'align', 'distribute', 'center-between-faces', 'snap-move', 'place-on-face'].map(findCmd).filter((c): c is Command => !!c);
  const jointsActive = !!domainPacks?.active.has('robotics');
  return (
    <div className="model-command-rail" data-rail-workspace="Assemble">
      <div className="model-commands" role="group" aria-label="Assemble commands">
        {railCommands.map(c => {
          const available = c.available(ctx);
          return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
            on={activeId === c.id} showLabel {...handlers} />;
        })}
        {assembleActions && (
          <>
            <ToolIconButton className="model-command justify-start px-2" onClick={assembleActions.openSteps}>
              <Icon name="list" small /><span>Steps</span>
            </ToolIconButton>
            <ToolIconButton
              state={assembleActions.clearanceActive ? 'on' : 'idle'}
              className="model-command justify-start px-2"
              onClick={assembleActions.toggleClearance}
            >
              <Icon name="straighten" small /><span>Clearance</span>
            </ToolIconButton>
          </>
        )}
        <ToolIconButton
          state={panels.bomOpen ? 'on' : 'idle'}
          className="model-command justify-start px-2"
          onClick={() => panels.setBomOpen(v => !v)}
        >
          <Icon name="cad-bom" small /><span>BOM</span>
        </ToolIconButton>
        {domainPacks && (
          <ToolIconButton
            state={jointsActive ? 'on' : 'idle'}
            className="model-command justify-start px-2"
            aria-label="Joints and kinematics"
            data-tip="Joints & Kinematics"
            data-tip-desc="Toggle assembly joints, URDF/MJCF tree, and kinematics inspector"
            onClick={() => domainPacks.toggle('robotics')}
          >
            <Icon name="settings" small /><span>Joints</span>
          </ToolIconButton>
        )}
      </div>
      <div className="ribbon-spacer" />
      <div className="model-command-groups">
        <RibbonVariantsButton variantsLauncher={variantsLauncher} />
        {openPalette && (
          <ToolIconButton className="model-group-trigger justify-between px-1.5" onClick={openPalette} aria-label="Command palette">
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
  const railCommands = ['hollow', 'lattice', 'split-bed', 'sheet-plate', 'draft', 'measure'].map(findCmd).filter((c): c is Command => !!c);
  return (
    <div className="model-command-rail" data-rail-workspace="Manufacture">
      <div className="model-commands" role="group" aria-label="Manufacture commands">
        {railCommands.map(c => {
          const available = c.available(ctx);
          return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
            on={activeId === c.id} showLabel {...handlers} />;
        })}
      </div>
      <div className="ribbon-spacer" />
      <div className="model-command-groups">
        <RibbonVariantsButton variantsLauncher={variantsLauncher} />
        {openPalette && (
          <ToolIconButton className="model-group-trigger justify-between px-1.5" onClick={openPalette} aria-label="Command palette">
            <span>All tools</span><Kbd>⇧⌘K</Kbd>
          </ToolIconButton>
        )}
      </div>
    </div>
  );
}

type DesignRibbonMenuId = 'create' | 'modify' | 'pattern' | 'boolean' | 'construct' | 'inspect' | 'packs';

function DesignCommandRail({ command, panels, sketchWorkspace, domainPacks, openPalette, referenceCanvases, variantsLauncher }: Pick<ModelToolsProps, 'command' | 'panels' | 'sketchWorkspace' | 'domainPacks' | 'openPalette' | 'referenceCanvases' | 'variantsLauncher'>) {
  const [openMenu, setOpenMenu] = useState<DesignRibbonMenuId | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const canvasInputRef = useRef<HTMLInputElement>(null);

  const toggleMenu = (id: DesignRibbonMenuId) => setOpenMenu(prev => (prev === id ? null : id));

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (railRef.current && event.target instanceof Node && !railRef.current.contains(event.target)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const { ctx, current, activeId, startTool, toolDragStart, toolDragEnd } = command;
  const startFromMenu = (cmd: Command) => {
    setOpenMenu(null);
    startTool(cmd);
  };
  const handlers = { onStart: startTool, onDragStart: toolDragStart, onDragEnd: toolDragEnd };
  const menuHandlers = { onStart: startFromMenu, onDragStart: toolDragStart, onDragEnd: toolDragEnd };

  const primitiveCmds = filterByDomainPacks(PLACE_COMMANDS, domainPacks?.active);
  const moreCreateCmds = filterByDomainPacks(GROUP_BY_NAME.create, domainPacks?.active).filter(c => !INLINE_CREATE_SET.has(c.id));
  const moreModifyCmds = filterByDomainPacks(GROUP_BY_NAME.modify, domainPacks?.active).filter(c => !INLINE_MODIFY_SET.has(c.id));
  const patternCmds = filterByDomainPacks(GROUP_BY_NAME.pattern, domainPacks?.active);
  const extraCombineCmds = filterByDomainPacks(GROUP_BY_NAME.combine, domainPacks?.active).filter(c => !BOOLEAN_ID_SET.has(c.id));
  const booleanAllCmds = [...BOOLEAN_COMMANDS, ...extraCombineCmds];
  const inspectCmds = filterByDomainPacks(GROUP_BY_NAME.inspect, domainPacks?.active);

  const booleanAvail = BOOLEAN_COMMANDS[0].available(ctx);
  const isBoolActive = booleanAllCmds.some(c => c.id === activeId);
  const isPlaneActive = CONSTRUCTION_PLANE_COMMANDS.some(pc => pc.id === activeId);
  const isMoreCreateActive = primitiveCmds.some(c => c.id === activeId) || moreCreateCmds.some(c => c.id === activeId);
  const isMoreModifyActive = moreModifyCmds.some(c => c.id === activeId);
  const isPatternActive = patternCmds.some(c => c.id === activeId);
  const isInspectActive = inspectCmds.some(c => c.id === activeId) || panels.bomOpen || panels.variantsOpen || panels.rebuildOpen;
  const activePackCount = domainPacks?.active.size ?? 0;

  return <div
    ref={railRef}
    className="model-command-rail"
    data-rail-workspace="Design"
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
    {/* Group 1: Create (Sketch, Extrude, Revolve, Hole + Create ▾) */}
    <div className="model-commands" role="group" aria-label="Create commands">
      {INLINE_CREATE_COMMANDS.map(c => {
        const help = c.id === 'extrude' ? extrudeRailHelp(ctx, current) : undefined;
        const available = help ?? c.available(ctx);
        return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
          on={activeId === c.id} showLabel focusHelp={!!help} helpText={help?.description} {...handlers}
          onStart={c.id === 'sketch' ? (_, event) => sketchWorkspace.request(event) : startTool}
          onPointerDown={c.id === 'sketch' ? sketchWorkspace.rememberFocus : undefined} />;
      })}
      <div className="rail-flyout-anchor">
        <ToolIconButton
          state={isMoreCreateActive || openMenu === 'create' ? 'on' : 'idle'}
          className="model-group-trigger px-2"
          aria-expanded={openMenu === 'create'}
          aria-label="Create tools"
          data-tip="Create"
          data-tip-desc="Primitives (Box, Cylinder, Sphere) and features (Loft, Sweep, Rib, Pipe, Thread)"
          onClick={() => toggleMenu('create')}
        >
          <span>Create</span>
          <Icon name="expand_more" small />
        </ToolIconButton>
        {openMenu === 'create' && (
          <div className="rail-sublist ribbon-dropdown" role="group" aria-label="Create tools menu">
            {primitiveCmds.length > 0 && (
              <>
                <div className="ribbon-menu-section">Primitives</div>
                <CommandButtons list={primitiveCmds} {...commandStates(primitiveCmds, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
              </>
            )}
            {moreCreateCmds.length > 0 && (
              <>
                <div className="ribbon-menu-section">Features</div>
                <CommandButtons list={moreCreateCmds} {...commandStates(moreCreateCmds, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
              </>
            )}
          </div>
        )}
      </div>
    </div>

    {/* Group 2: Modify (Fillet, Chamfer, Shell + Modify ▾) */}
    <div className="model-command-groups" role="group" aria-label="Modify commands">
      {INLINE_MODIFY_COMMANDS.map(c => {
        const available = c.available(ctx);
        return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
          on={activeId === c.id} showLabel {...handlers} />;
      })}
      {moreModifyCmds.length > 0 && (
        <div className="rail-flyout-anchor">
          <ToolIconButton
            state={isMoreModifyActive || openMenu === 'modify' ? 'on' : 'idle'}
            className="model-group-trigger px-2"
            aria-expanded={openMenu === 'modify'}
            aria-label="Modify tools"
            data-tip="Modify"
            data-tip-desc="Draft, Offset, Split, Move, Scale, Mesh-to-BRep"
            onClick={() => toggleMenu('modify')}
          >
            <span>Modify</span>
            <Icon name="expand_more" small />
          </ToolIconButton>
          {openMenu === 'modify' && (
            <div className="rail-sublist ribbon-dropdown" role="group" aria-label="Modify tools menu">
              <div className="ribbon-menu-section">Modify Geometry</div>
              <CommandButtons list={moreModifyCmds} {...commandStates(moreModifyCmds, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
            </div>
          )}
        </div>
      )}
    </div>

    {/* Group 3: Pattern ▾ & Boolean ▾ */}
    <div className="model-command-groups" role="group" aria-label="Pattern and Boolean">
      {patternCmds.length > 0 && (
        <div className="rail-flyout-anchor">
          <ToolIconButton
            state={isPatternActive || openMenu === 'pattern' ? 'on' : 'idle'}
            className="model-group-trigger px-2"
            aria-expanded={openMenu === 'pattern'}
            aria-label="Pattern tools"
            data-tip="Pattern"
            data-tip-desc="Mirror, Linear, Circular, Curve, and Fill patterns"
            onClick={() => toggleMenu('pattern')}
          >
            <Icon name="grid_view" small />
            <span>Pattern</span>
            <Icon name="expand_more" small />
          </ToolIconButton>
          {openMenu === 'pattern' && (
            <div className="rail-sublist ribbon-dropdown" role="group" aria-label="Pattern tools menu">
              <div className="ribbon-menu-section">Pattern &amp; Mirror</div>
              <CommandButtons list={patternCmds} {...commandStates(patternCmds, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
            </div>
          )}
        </div>
      )}

      <div className="rail-flyout-anchor">
        <ToolIconButton
          state={isBoolActive || openMenu === 'boolean' ? 'on' : booleanAvail.ok ? 'idle' : 'off'}
          className="model-group-trigger px-2"
          aria-expanded={openMenu === 'boolean'}
          aria-label="Boolean"
          data-tip="Boolean"
          data-tip-desc={booleanAvail.ok ? 'Union, Subtract, or Intersect bodies' : booleanAvail.reason}
          onClick={() => toggleMenu('boolean')}
        >
          <Icon name="cad-union" small />
          <span>Boolean</span>
          <Icon name="expand_more" small />
        </ToolIconButton>
        {openMenu === 'boolean' && (
          <div className="rail-sublist ribbon-dropdown" role="group" aria-label="Boolean operations">
            <div className="ribbon-menu-section">Combine Bodies</div>
            <CommandButtons list={booleanAllCmds} {...commandStates(booleanAllCmds, ctx)} activeId={activeId} showLabel showShortcut {...menuHandlers} />
          </div>
        )}
      </div>
    </div>

    {/* Group 4: Construct ▾ (Planes, Axes, Points, Reference Canvas) & Inspect ▾ */}
    <div className="model-command-groups" role="group" aria-label="Construct and Inspect">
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
      <div className="rail-flyout-anchor">
        <ToolIconButton
          className="model-group-trigger px-2"
          state={isPlaneActive || openMenu === 'construct' ? 'on' : 'idle'}
          aria-expanded={openMenu === 'construct'}
          aria-label="Construction plane"
          data-tip="Construct"
          data-tip-desc="Offset, Tangent, Angle, 3-Point, Midplane, Axes, Points & Reference Canvas"
          onClick={() => toggleMenu('construct')}
        >
          <Icon name="cad-sketch" small />
          <span>Construct</span>
          <Icon name="expand_more" small />
        </ToolIconButton>
        {openMenu === 'construct' && (
          <div className="rail-sublist ribbon-dropdown" role="group" aria-label="Construction planes">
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
          </div>
        )}
      </div>

      <div className="rail-flyout-anchor">
        <ToolIconButton
          className="model-group-trigger px-2"
          state={isInspectActive || openMenu === 'inspect' ? 'on' : 'idle'}
          aria-expanded={openMenu === 'inspect'}
          aria-label="Inspect tools"
          data-tip="Inspect"
          data-tip-desc="Measure, Interference, BOM, Assembly Variants"
          onClick={() => toggleMenu('inspect')}
        >
          <Icon name="straighten" small />
          <span>Inspect</span>
          <Icon name="expand_more" small />
        </ToolIconButton>
        {openMenu === 'inspect' && (
          <div className="rail-sublist ribbon-dropdown" role="group" aria-label="Inspect tools menu">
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
              showDev={!domainPacks || domainPacks.active.has('developer')}
            />
          </div>
        )}
      </div>
    </div>

    <div className="ribbon-spacer" />

    {/* Right Utilities: Packs ▾ · Variants ⌥V · Search ⇧⌘K */}
    <div className="model-command-groups ribbon-end">
      {domainPacks && (
        <div className="rail-flyout-anchor">
          <ToolIconButton
            className="model-group-trigger px-2"
            state={openMenu === 'packs' ? 'on' : 'idle'}
            aria-expanded={openMenu === 'packs'}
            aria-label="Domain Packs"
            onClick={() => toggleMenu('packs')}
          >
            <span>Packs{activePackCount > 0 ? ` (${activePackCount})` : ''}</span>
            <Icon name="expand_more" small />
          </ToolIconButton>
          {openMenu === 'packs' && (
            <div className="domain-packs-list ribbon-dropdown ribbon-dropdown-right" role="group" aria-label="Domain Packs">
              <div className="ribbon-menu-section">Domain Packs</div>
              {DOMAIN_PACKS.map(pack => {
                const enabled = domainPacks.active.has(pack.id);
                return (
                  <label key={pack.id} className="domain-pack-row">
                    <input
                      type="checkbox"
                      checked={enabled}
                      aria-label={pack.label}
                      onChange={() => domainPacks.toggle(pack.id)}
                    />
                    <Icon name={pack.icon} small />
                    <span>{pack.shortLabel}</span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}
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
  </div>;
}

export function ModelTools({ workspace = 'Design', sketch, setSketch, onSelectSketchTool, onToggleConstruction, clearSketchProfile, command, panels, sketchWorkspace, domainPacks, openPalette, assembleActions, referenceCanvases, variantsLauncher }: ModelToolsProps) {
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
    return <DesignCommandRail command={command} panels={panels} sketchWorkspace={sketchWorkspace} domainPacks={domainPacks} openPalette={openPalette} referenceCanvases={referenceCanvases} variantsLauncher={variantsLauncher} />;
  }
  const toolById = new Map(TOOLS.map(t => [t.tool, t]));
  const renderSketchTool = (toolId: SketchTool) => {
    const t = toolById.get(toolId);
    if (!t) return null;
    return (
      <ToolIconButton
        key={t.tool}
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
      </ToolIconButton>
    );
  };
  return (
    <div className="sketch-tool-palette" data-sketch-palette="categorized">
      {SKETCH_TOOL_GROUPS.map(group => (
        <div key={group.id} className="sketch-tool-group" role="group" aria-label={group.label}>
          <div className="sketch-tool-group-label">{group.label}</div>
          <div className="sketch-tool-grid">
            {group.tools.map(renderSketchTool)}
            {group.id === 'modify' && (
              <>
                <ToolIconButton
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
                </ToolIconButton>
                {(sketch.done ?? []).some(d => d.construction) && (
                  <ToolIconButton
                    state={sketch.hideConstruction ? 'on' : 'idle'}
                    data-tip={sketch.hideConstruction ? 'Show construction' : 'Hide construction'}
                    data-tip-desc="Hidden reference shapes stay with the sketch. They are excluded from snapping and Trim."
                    aria-label={sketch.hideConstruction ? 'Show construction' : 'Hide construction'}
                    onClick={() => setSketch(s => s && { ...s, hideConstruction: !s.hideConstruction })}
                  >
                    <Icon name={sketch.hideConstruction ? 'visibility_off' : 'visibility'} />
                  </ToolIconButton>
                )}
                <ToolIconButton
                  data-tip="Clear profile"
                  data-tip-desc="Remove every shape drawn in this sketch"
                  aria-label="Clear profile"
                  onClick={clearSketchProfile}
                >
                  <Icon name="ink_eraser" />
                </ToolIconButton>
              </>
            )}
          </div>
        </div>
      ))}
      <div className="sketch-tool-group" role="group" aria-label="Create 3D">
        <div className="sketch-tool-group-label">Create</div>
        <div className="sketch-tool-grid">
          {SKETCH_LAUNCH_FEATURES.map(cmd => (
            <ToolIconButton
              key={cmd.id}
              data-tip={`${cmd.label} (finishes sketch)`}
              data-tip-desc="Auto-finish this sketch and start tool"
              aria-label={cmd.label}
              onClick={() => command.startTool(cmd)}
            >
              <Icon name={commandIconName(cmd.id, cmd.icon)} />
            </ToolIconButton>
          ))}
        </div>
      </div>
    </div>
  );
}
