import { useId, useRef, useState, type Dispatch, type DragEvent, type MouseEvent, type PointerEvent, type SetStateAction } from 'react';
import { commands, type Command, type Ctx } from '@barocss/cad-model/app/commands';
import { ToolIconButton } from '@/components/ui/tool-button';
import { extrudeRailHelp } from '../app/extrudeRailHelp';
import { BOOLEAN_COMMANDS, CONSTRUCTION_PLANE_COMMANDS, DESIGN_QUICK_COMMANDS } from '../app/modelRail';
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
}

const LABELS = { shapes: 'Shapes', create: 'Create', modify: 'Modify', pattern: 'Pattern', combine: 'Combine', inspect: 'Inspect' } as const;
const GROUPS = [
  { name: 'shapes', list: PLACE_COMMANDS } as const,
  ...TOOL_GROUPS.map((name, index) => ({ name, list: GROUP_COMMANDS[index] })),
];

const findCmd = (id: string) => commands.find(c => c.id === id);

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

function AssembleCommandRail({ command, panels, assembleActions, domainPacks, openPalette }: Pick<ModelToolsProps, 'command' | 'panels' | 'assembleActions' | 'domainPacks' | 'openPalette'>) {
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
      {openPalette && (
        <div className="model-command-groups">
          <ToolIconButton className="model-group-trigger justify-between px-1.5" onClick={openPalette} aria-label="Command palette">
            <span>All tools</span><Kbd>⇧⌘K</Kbd>
          </ToolIconButton>
        </div>
      )}
    </div>
  );
}

function ManufactureCommandRail({ command, openPalette }: Pick<ModelToolsProps, 'command' | 'openPalette'>) {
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
      {openPalette && (
        <div className="model-command-groups">
          <ToolIconButton className="model-group-trigger justify-between px-1.5" onClick={openPalette} aria-label="Command palette">
            <span>All tools</span><Kbd>⇧⌘K</Kbd>
          </ToolIconButton>
        </div>
      )}
    </div>
  );
}

function DesignCommandRail({ command, panels, sketchWorkspace, domainPacks, openPalette, referenceCanvases }: Pick<ModelToolsProps, 'command' | 'panels' | 'sketchWorkspace' | 'domainPacks' | 'openPalette' | 'referenceCanvases'>) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [booleanOpen, setBooleanOpen] = useState(false);
  const [planesOpen, setPlanesOpen] = useState(false);
  const [packsOpen, setPacksOpen] = useState(false);
  const [expanded, setExpanded] = useState<keyof typeof LABELS | null>(null);
  const canvasInputRef = useRef<HTMLInputElement>(null);
  const groupId = useId();
  const { ctx, current, activeId, startTool, toolDragStart, toolDragEnd } = command;
  const handlers = { onStart: startTool, onDragStart: toolDragStart, onDragEnd: toolDragEnd };
  const booleanAvail = BOOLEAN_COMMANDS[0].available(ctx);
  const isPlaneActive = CONSTRUCTION_PLANE_COMMANDS.some(pc => pc.id === activeId);
  const activePackCount = domainPacks?.active.size ?? 0;

  return <div className="model-command-rail" data-rail-workspace="Design" onKeyDown={event => {
    // Enter activates the focused rail button. The workspace handler applies a draft from the canvas.
    if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button')) event.stopPropagation();
  }}>
    {/* Tier 1: 6 essential Design commands (Sketch, Extrude, Revolve, Hole, Fillet/Chamfer, Boolean) */}
    <div className="model-commands" role="group" aria-label="Design commands">
      {DESIGN_QUICK_COMMANDS.map(c => {
        if (c.id === 'union') {
          const isBoolActive = activeId === 'union' || activeId === 'difference' || activeId === 'intersect';
          return (
            <div key="boolean" className="rail-flyout-anchor">
              <ToolIconButton
                state={isBoolActive || booleanOpen ? 'on' : booleanAvail.ok ? 'idle' : 'off'}
                className="model-command justify-between px-2"
                aria-expanded={booleanOpen}
                aria-label="Boolean"
                data-tip="Boolean"
                data-tip-desc={booleanAvail.ok ? 'Union, Subtract, or Intersect two bodies' : booleanAvail.reason}
                onClick={() => setBooleanOpen(v => !v)}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="cad-union" small /><span>Boolean</span>
                </span>
                <Icon name={booleanOpen ? 'expand_more' : 'chevron_right'} small />
              </ToolIconButton>
              {booleanOpen && (
                <div className="rail-sublist" role="group" aria-label="Boolean operations">
                  {BOOLEAN_COMMANDS.map(bc => {
                    const av = bc.available(ctx);
                    return (
                      <ToolButton
                        key={bc.id}
                        c={bc}
                        ok={av.ok}
                        reason={av.ok ? '' : av.reason}
                        on={activeId === bc.id}
                        showLabel
                        onStart={cmd => { setBooleanOpen(false); startTool(cmd); }}
                        onDragStart={toolDragStart}
                        onDragEnd={toolDragEnd}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          );
        }
        const help = c.id === 'extrude' ? extrudeRailHelp(ctx, current) : undefined;
        const available = help ?? c.available(ctx);
        return <ToolButton key={c.id} c={c} ok={available.ok} reason={available.ok ? '' : available.reason}
          on={activeId === c.id} showLabel focusHelp={!!help} helpText={help?.description} {...handlers}
          onStart={c.id === 'sketch' ? (_, event) => sketchWorkspace.request(event) : startTool}
          onPointerDown={c.id === 'sketch' ? sketchWorkspace.rememberFocus : undefined} />;
      })}
    </div>

    {/* Tier 2: Progressive Disclosure ("Construction plane", "More ▾") + Domain Packs + Cmd+K */}
    <div className="model-command-groups">
      <div className="rail-flyout-anchor">
        <ToolIconButton
          className="model-group-trigger justify-between px-1.5"
          state={isPlaneActive || planesOpen ? 'on' : 'idle'}
          aria-expanded={planesOpen}
          aria-label="Construction plane"
          data-tip="Construction plane"
          data-tip-desc="Plane along path, Tangent plane, Plane at angle, 3-point plane, Midplane"
          onClick={() => setPlanesOpen(v => !v)}
        >
          <span className="inline-flex items-center gap-1.5">
            <Icon name="cad-sketch" small /><span>Construction plane</span>
          </span>
          <Icon name={planesOpen ? 'expand_more' : 'chevron_right'} small />
        </ToolIconButton>
        {planesOpen && (
          <div className="rail-sublist" role="group" aria-label="Construction planes">
            {CONSTRUCTION_PLANE_COMMANDS.map(pc => {
              const av = pc.available(ctx);
              return (
                <ToolButton
                  key={pc.id}
                  c={pc}
                  ok={av.ok}
                  reason={av.ok ? '' : av.reason}
                  on={activeId === pc.id}
                  showLabel
                  onStart={cmd => { setPlanesOpen(false); startTool(cmd); }}
                  onDragStart={toolDragStart}
                  onDragEnd={toolDragEnd}
                />
              );
            })}
          </div>
        )}
      </div>
      <ToolIconButton
        className="model-group-trigger justify-between px-1.5"
        aria-expanded={moreOpen}
        aria-label="More tools"
        onClick={() => setMoreOpen(v => !v)}
      >
        <span>More</span>
        <Icon name={moreOpen ? 'expand_more' : 'chevron_right'} small />
      </ToolIconButton>

      {referenceCanvases && (
        <>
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
          <ToolIconButton
            className="model-group-trigger justify-between px-1.5"
            state={referenceCanvases.hasSelection ? 'on' : 'idle'}
            aria-label="Reference Canvas"
            data-tip="Reference Canvas"
            data-tip-desc="Place a PNG, JPEG, or SVG image on a plane, calibrate scale, and trace into sketch"
            onClick={() => canvasInputRef.current?.click()}
          >
            <span className="inline-flex items-center gap-1.5">
              <Icon name="image" small /><span>Canvas{referenceCanvases.count > 0 ? ` (${referenceCanvases.count})` : ''}</span>
            </span>
          </ToolIconButton>
        </>
      )}

      {moreOpen && (
        <div className="rail-more-groups" data-rail-more>
          {GROUPS.map(({ name, list }) => {
            const visible = filterByDomainPacks(list, domainPacks?.active);
            if (!visible.length && name !== 'inspect') return null;
            const open = expanded === name, label = LABELS[name], id = groupId + '-' + name;
            return <div key={name}>
              <ToolIconButton className="model-group-trigger justify-between px-1.5" aria-expanded={open} aria-controls={id}
                onClick={() => setExpanded(open ? null : name)}>
                <span>{label}</span><Icon name={open ? 'expand_more' : 'chevron_right'} small />
              </ToolIconButton>
              <div id={id} className="tool-group" role="group" aria-label={label} hidden={!open}>
                {open && <>
                  <CommandButtons list={visible} {...commandStates(visible, ctx)} activeId={activeId} showLabel {...handlers} />
                  {name === 'inspect' && <InspectButtons {...panels} showDev={!domainPacks || domainPacks.active.has('developer')} />}
                </>}
              </div>
            </div>;
          })}
        </div>
      )}

      {domainPacks && (
        <div>
          <ToolIconButton
            className="model-group-trigger justify-between px-1.5"
            aria-expanded={packsOpen}
            aria-label="Domain Packs"
            onClick={() => setPacksOpen(v => !v)}
          >
            <span>Packs{activePackCount > 0 ? ` (${activePackCount})` : ''}</span>
            <Icon name={packsOpen ? 'expand_more' : 'chevron_right'} small />
          </ToolIconButton>
          {packsOpen && (
            <div className="domain-packs-list" role="group" aria-label="Domain Packs">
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

export function ModelTools({ workspace = 'Design', sketch, setSketch, onSelectSketchTool, onToggleConstruction, clearSketchProfile, command, panels, sketchWorkspace, domainPacks, openPalette, assembleActions, referenceCanvases }: ModelToolsProps) {
  if (!sketch) {
    if (workspace === 'Assemble') {
      return <AssembleCommandRail command={command} panels={panels} assembleActions={assembleActions} domainPacks={domainPacks} openPalette={openPalette} />;
    }
    if (workspace === 'Manufacture') {
      return <ManufactureCommandRail command={command} openPalette={openPalette} />;
    }
    return <DesignCommandRail command={command} panels={panels} sketchWorkspace={sketchWorkspace} domainPacks={domainPacks} openPalette={openPalette} referenceCanvases={referenceCanvases} />;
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
