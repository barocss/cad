import { useRef, useState, type ComponentProps, type MouseEvent, type PointerEvent, type ReactNode, type Ref } from 'react';
import { Button } from '@/components/ui/button';
import { ToolIconButton } from '@/components/ui/tool-button';
import { STUDIO_WORKSPACES, type LegacyWorkspaceMode, type StudioWorkspace } from '../app/workspaceIa';
import { Icon, Kbd } from './atoms';
import { DesignHealthPill, type DesignHealthPillProps } from './DesignHealthPill';
import { ExportMenu, type ExportMenuExchange } from './ExportMenu';
import { McpLiveBadge, type McpLiveBadgeProps } from './McpLiveBadge';
import { TemplatePicker } from './TemplatePicker';
import { ToolsTray } from './ToolsTray';

type ButtonClick = (event: MouseEvent<HTMLButtonElement>) => void;
type PanelToggle = { open: boolean; toggle(): void };
type TemplateActions = Pick<ComponentProps<typeof TemplatePicker>, 'doc' | 'onTemplate' | 'onNotice'>;

export interface StudioTopBarProps {
  file: {
    name: string;
    dirty: boolean;
    rename(name: string): void;
    newPart: ButtonClick;
    open(file: File, focus?: HTMLElement | null): Promise<boolean | void>;
    save(): void;
    saveHint?: string;
    insertPart(file: File): Promise<void>;
  };
  workspace: {
    /** Active 5-workspace mode (#934). Falls back to rendering/drawing flags for legacy callers. */
    active?: StudioWorkspace;
    sketchPlane?: string;
    rendering: boolean;
    drawing: boolean;
    sketchButton: Ref<HTMLButtonElement>;
    requestMode(mode: LegacyWorkspaceMode, event: MouseEvent<HTMLButtonElement>): void;
    requestSketch: ButtonClick;
    finishSketch(): void;
    finishAndExtrude?(): void;
    closedProfileReady?: boolean;
    cancelSketch?(): void;
    finishBlocked: boolean;
    focus: {
      remember(event: PointerEvent<HTMLButtonElement>): void;
      take(event: MouseEvent<HTMLButtonElement>): HTMLElement | null;
      dialog: ReactNode;
    };
  };
  history: {
    undo: { text: string; disabled: boolean };
    redo: { text: string; disabled: boolean };
    replay(forward: boolean, event: MouseEvent<HTMLButtonElement>): void;
  };
  panels: {
    chat: PanelToggle;
    inspector?: PanelToggle;
    library: PanelToggle;
    parameters: PanelToggle;
    versions: PanelToggle;
    quickFit?: { active: boolean; enter(): void };
    route?: { open: boolean; disabled: boolean; show(): void };
  };
  template: TemplateActions;
  exchange: ExportMenuExchange;
  health?: DesignHealthPillProps;
  mcpLive?: McpLiveBadgeProps;
}

export function StudioTopBar({ file, workspace, history, panels, template, exchange, health, mcpLive }: StudioTopBarProps) {
  const partInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileOpenFocus = useRef<HTMLElement | null>(null);
  // The template picker and export menu can remount when ToolsTray moves them into or out of the overflow menu.
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const { sketchPlane, rendering, drawing, focus } = workspace;
  const activeWorkspace: StudioWorkspace = workspace.active ?? (rendering ? 'Render' : drawing ? 'Draw' : 'Design');
  const sketching = sketchPlane !== undefined;
  const hideModelTools = activeWorkspace === 'Render' || activeWorkspace === 'Draw';
  const { chat, inspector, library, parameters, versions, quickFit, route } = panels;

  return <header className={sketching ? 'topbar is-sketching' : 'topbar'}>
    <span className="brand"><Icon name="deployed_code" className="accent" />barocss</span>
    <div className="doc-tab">
      <label className="doc-tab-label"><span className="sr">File name</span>
        <input value={file.name} onChange={event => file.rename(event.target.value)} size={Math.max(8, file.name.length)} />
      </label>
      {file.dirty && <span className="dot" role="status" aria-label="Unsaved changes" />}
    </div>
    {health && <DesignHealthPill {...health} />}
    {mcpLive?.active && <McpLiveBadge {...mcpLive} />}
    <div className="grow" />
    <div className="mode" role="group" aria-label="Workspace" data-workspace-mode={activeWorkspace}>
      {STUDIO_WORKSPACES.map(ws => {
        const isCurrent = activeWorkspace === ws.id;
        return (
          <Button
            key={ws.id}
            size="sm"
            variant={isCurrent ? 'default' : 'ghost'}
            className={isCurrent ? (sketching && ws.id === 'Design' ? 'on sketching' : 'on') : ''}
            aria-pressed={isCurrent}
            data-workspace-btn={ws.id}
            title={ws.tip}
            onPointerDown={focus.remember}
            onClick={event => workspace.requestMode(ws.id, event)}
          >
            {ws.label}
          </Button>
        );
      })}
    </div>
    {sketching && (
      <div className="sketch-focus-pill" role="status" aria-label={`Sketching on ${sketchPlane}`} data-sketch-focus>
        <Icon name="draw" small />
        <span>Sketch · {sketchPlane}</span>
        <Button
          variant="default"
          size="sm"
          className="finish"
          disabled={workspace.finishBlocked}
          onClick={workspace.finishSketch}
        >
          <Icon name="check" small />Finish <Kbd className="bg-white/20! border-white/35! text-white!">⏎</Kbd>
        </Button>
        {workspace.closedProfileReady && workspace.finishAndExtrude && (
          <Button
            variant="secondary"
            size="sm"
            className="sketch-quick-extrude"
            data-sketch-quick-extrude
            disabled={workspace.finishBlocked}
            title="Finish sketch and immediately extrude the closed profile"
            onClick={workspace.finishAndExtrude}
          >
            <Icon name="cad-extrude" small />Extrude <Kbd>E</Kbd>
          </Button>
        )}
        {workspace.cancelSketch && (
          <Button variant="ghost" size="sm" className="sketch-exit-btn" onClick={workspace.cancelSketch} aria-label="Exit sketch">
            <Icon name="close" small />
          </Button>
        )}
      </div>
    )}
    {focus.dialog}
    <div className="grow" />
    <ToolsTray items={[
      <ToolIconButton key="tool1" aria-label="Undo" data-tip={history.undo.text} data-tip-key="⌘Z" disabled={history.undo.disabled}
        onPointerDown={focus.remember} onClick={event => history.replay(false, event)}><Icon name="undo" /></ToolIconButton>,
      <ToolIconButton key="tool2" aria-label="Redo" data-tip={history.redo.text} data-tip-key="⇧⌘Z" disabled={history.redo.disabled}
        onPointerDown={focus.remember} onClick={event => history.replay(true, event)}><Icon name="redo" /></ToolIconButton>,
      <ToolIconButton key="tool3" className="tool-group-start" aria-label="New part" data-tip="New part" onPointerDown={focus.remember}
        onClick={file.newPart}><Icon name="add_box" /></ToolIconButton>,
      <TemplatePicker key="tool4" {...template} state={{ templatesOpen, setTemplatesOpen, templateName, setTemplateName }} open={file.open} />,
      quickFit && <ToolIconButton key="tool-quickfit" state={quickFit.active ? 'on' : 'idle'} aria-label="Quick-Fit Configure" data-tip="Quick-Fit"
        data-tip-desc="Fit-to-dimensions parameter configurator" onClick={quickFit.enter} hidden={hideModelTools}><Icon name="tune" /></ToolIconButton>,
      <ToolIconButton key="tool5" state={library.open ? 'on' : 'idle'} aria-label="Library" data-tip="Library"
        data-tip-desc="Catalogue parts from libraries"
        onClick={library.toggle} hidden={hideModelTools}><Icon name="menu_book" /></ToolIconButton>,
      <ToolIconButton key="tool6" state={parameters.open ? 'on' : 'idle'} aria-label="Parameters" data-tip="Parameters"
        data-tip-desc="Named parameters and configurations"
        onClick={parameters.toggle} hidden={hideModelTools}><Icon name="function" /></ToolIconButton>,
      <ToolIconButton key="tool7" className="tool-group-start" aria-label="Open" data-tip="Open" data-tip-desc="Open .bcad, STEP, STL, OBJ, IGES, KiCad PCB, DXF, DWG"
        onPointerDown={focus.remember} onClick={event => { fileOpenFocus.current = focus.take(event); fileInput.current?.click(); }}>
        <Icon name="folder_open" />
      </ToolIconButton>,
      <ToolIconButton key="tool8" aria-label="Save" data-tip="Save" data-tip-key="⌘S" data-tip-desc={file.saveHint}
        onClick={file.save}><Icon name="save" /></ToolIconButton>,
      <ToolIconButton key="tool8b" state={versions.open ? 'on' : 'idle'} aria-label="Project and versions" data-tip="Versions"
        data-tip-desc="Project folder, branches, and history"
        onClick={versions.toggle} hidden={hideModelTools}><Icon name="history" /></ToolIconButton>,
      <ExportMenu key="tool9" exchange={exchange} state={{ open: exportOpen, setOpen: setExportOpen }} />,
      route && <ToolIconButton key="route-bundle" state={route.open ? 'on' : 'idle'} aria-label="Route bundle" data-tip="Route bundle"
        data-tip-desc="Link two curve control points and copied sweeps" disabled={route.disabled} onClick={route.show}>
        <Icon name="conversion_path" />
      </ToolIconButton>,
      <ToolIconButton key="tool13" aria-label="Insert part" data-tip="Insert part" data-tip-desc="Place another part (.bcad) as an instance"
        onClick={() => partInput.current?.click()}><Icon name="add_to_photos" /></ToolIconButton>,
    ]} />
    {inspector && (
      <ToolIconButton
        className="inspector-nav-btn"
        state="idle"
        aria-label={inspector.open ? 'Close the dock' : 'Open the dock'}
        aria-pressed={inspector.open}
        data-tip="Inspector"
        data-tip-desc="Show or hide the right Inspector & Properties dock"
        onClick={inspector.toggle}
      >
        <Icon name={inspector.open ? 'right_panel_close' : 'right_panel_open'} small />
      </ToolIconButton>
    )}
    <ToolIconButton
      className="tool-labeled ai-nav-btn"
      state={chat.open ? 'on' : 'idle'}
      aria-label="AI Copilot"
      aria-pressed={chat.open}
      data-tip="AI Copilot"
      data-tip-key="⌘L"
      data-tip-desc="Open or close the split AI Copilot pane"
      onClick={chat.toggle}
    >
      <Icon name="chat" small />
      <span>AI</span>
      <Kbd>⌘L</Kbd>
    </ToolIconButton>
    <input ref={partInput} type="file" accept=".bcad,.json" hidden aria-label="Part file" onChange={event => {
      const selected = event.target.files?.[0];
      if (selected) void file.insertPart(selected);
      event.target.value = '';
    }} />
    <input ref={fileInput} aria-label="Model file" type="file" accept=".bcad,.bcad-task,.bcad-run,.bcad-candidate,.json,.step,.stp,.stl,.obj,.igs,.iges,.barocad,.dxf,.dwg,.ply,.xyz,.csv,.pts,.e57,.kicad_pcb"
      hidden onChange={event => {
        const selected = event.target.files?.[0], origin = fileOpenFocus.current;
        fileOpenFocus.current = null;
        if (selected) void file.open(selected, origin);
        event.target.value = '';
      }} />
  </header>;
}
