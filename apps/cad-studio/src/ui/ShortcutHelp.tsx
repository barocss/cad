import { commandIconName } from './commandIcons';
// The keyboard and mouse at a glance (? opens it): every command's key by group, the general keys, and
// how the mouse moves the view and picks.
import { useEffect } from 'react';
import { commands } from '@barocss/cad-model/app/commands';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ToolIconButton } from '@/components/ui/tool-button';
import { DEFAULT_REPEAT_SHORTCUT, formatShortcutKbd } from '../app/repeatCommand';
import { Icon, Kbd } from './atoms';

const GROUPS: [string, string][] = [['create', 'Create'], ['modify', 'Modify'], ['pattern', 'Pattern'], ['combine', 'Combine'], ['inspect', 'Inspect']];
export const WORKSPACE_SHORTCUTS: [string, string][] = [
  ['Design · Assemble · Draw', '3D modeling, mates & 2D drawings'],
  ['Manufacture · Simulate · Render', 'DFM/CAM, FEA & photoreal render'],
  ['⌥V', 'Generative Variants (design trade-offs)'],
  ['⌘L', 'Toggle AI Copilot (Instant CAD)'],
  ['⇧⌘K / Space', 'Command Palette'],
  ['⌘K', 'Ask AI inline (pins selection)'],
  ['Quick-Fit', 'Fit-to-dimensions configurator'],
];
const GENERAL: [string, string][] = [
  ['Space / ⇧⌘K', 'Find a command (Command Palette)'],
  ['⌥V', 'Open Generative Variants explorer'],
  ['⌘K', 'Ask AI inline (pins selected geometry)'],
  ['⌘L', 'Toggle AI Copilot pane (Instant CAD)'],
  ['Space / ⌘↵', 'Before/After · Accept previewed proposal'],
  ['Alt+M', 'Focus current measurement / pin (opens the dock)'],
  ['Alt+H', 'Restore hidden or ghost body under cursor'],
  ['⇧H', 'Hold to peek hidden or ghost body under cursor'],
  ['Enter', 'Apply'], ['⇧Enter', 'Apply, then the same command again'],
  ['Esc', 'Cancel, or clear the selection'], ['Del', 'Delete what is picked'],
  ['⌘Z / ⇧⌘Z', 'Undo / redo (shows undone/redone action)'], ['⌘D', 'Duplicate a body'], ['Ctrl+B / ⌘B', 'Set Print Face (orient planar face flat on Z=0 bed)'], ['⌘C / ⌘V', 'Copy a body / paste a copy beside it'],
  ['← → ↑ ↓', 'Nudge the picked body 1 mm in X / Y (Shift: 10 mm)'], ['PgUp / PgDn', 'Nudge it in Z'], ['⌘S', 'Save (.bcad)'], ['F', 'Fit the view (to what is picked)'], ['?', 'This list'],
];
export const MOUSE: [string, string][] = [['Click', 'Pick a face or an edge'], ['Shift-click', 'Add to the pick'], ['Drag', 'Window select (left to right: inside; right to left: touching)'],
  ['Right-drag / Alt-drag', 'Orbit (configurable preset)'], ['Right-drag (gesture)', 'Open customizable Mouse Gesture Ring'], ['Middle-drag / Shift-right-drag', 'Pan'], ['Space-hold + Left-drag', 'Pan viewport'], ['Wheel', 'Zoom'], ['Right-click', 'What can be done here'], ['Double-click a face', 'Pick the whole body'], ['Double-click an edge', 'Pick its tangent chain'], ['Double-click a name', 'Rename a body']];

export function buildShortcutHelpEntries(repeatShortcut = DEFAULT_REPEAT_SHORTCUT, gestureTriggerLabel?: string): {
  workspaces: [string, string][];
  general: [string, string][];
  mouse: [string, string][];
} {
  const repeatKey = formatShortcutKbd(repeatShortcut);
  const general: [string, string][] = [
    GENERAL[0],
    [repeatKey, 'Repeat the last modeling or sketch command'],
    ...GENERAL.slice(1),
  ];
  const mouse: [string, string][] = gestureTriggerLabel
    ? MOUSE.map(([k, what]) => (k === 'Right-drag (gesture)' ? [gestureTriggerLabel, what] : [k, what]))
    : [...MOUSE];
  return { workspaces: [...WORKSPACE_SHORTCUTS], general, mouse };
}

export function ShortcutHelp({ onClose, drawingTools, returnFocus, repeatShortcut = DEFAULT_REPEAT_SHORTCUT, gestureTriggerLabel }: {
  onClose(): void;
  drawingTools?: readonly { label: string; key: string; hint: string }[];
  returnFocus?: HTMLElement | null;
  repeatShortcut?: string;
  gestureTriggerLabel?: string;
}) {
  const { workspaces: workspaceRows, general: generalRows, mouse: mouseRows } = buildShortcutHelpEntries(repeatShortcut, gestureTriggerLabel);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (!e.isComposing && (e.key === 'Escape' || e.key === '?')) {
      e.preventDefault(); e.stopImmediatePropagation(); onClose();
    } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return (
    // (G12f: shadcn's Dialog — its overlay, focus kept inside, a click outside closing it.)
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="card help" overlayClassName="help-scrim bg-black/35" aria-label={drawingTools ? 'Drawing keyboard shortcuts' : 'Keyboard and mouse'} aria-describedby={undefined}
        onCloseAutoFocus={event => {
          if (!returnFocus?.isConnected) return;
          event.preventDefault();
          returnFocus.focus();
        }}>
        <div className="card-title">
          <DialogTitle>{drawingTools ? 'Drawing keyboard shortcuts' : 'Keyboard and mouse'}</DialogTitle>
          <ToolIconButton size="tiny" aria-label="Close" onClick={onClose}><Icon name="close" small /></ToolIconButton>
        </div>
        {drawingTools ? <div className="help-cols"><section>
          {drawingTools.map(tool => <div key={tool.key} className="help-row" style={{ height: 'auto', minHeight: 24, alignItems: 'start', marginBlock: 6 }}><span>{tool.label}<small className="muted block">{tool.hint}</small></span><Kbd>{tool.key}</Kbd></div>)}
        </section><section><h4>Drawing</h4><div className="help-row"><span>Cancel a placement or return to Select</span><Kbd>Esc</Kbd></div>
          <div className="help-row"><span>Remove the selected annotation</span><Kbd>Del</Kbd></div></section></div>
        : <div className="help-cols">
          <section>{GROUPS.map(([g, name]) => {
            const list = commands.filter(c => c.group === g && c.shortcut);
            return list.length ? <div key={g}><h4>{name}</h4>{list.map(c => <div key={c.id} className="help-row"><Icon name={commandIconName(c.id, c.icon)} small /><span>{c.label}</span><Kbd>{c.shortcut}</Kbd></div>)}</div> : null;
          })}</section>
          <section>
            <h4>Workspaces &amp; AI</h4>
            {workspaceRows.map(([k, what]) => <div key={k} className="help-row" style={{ height: 'auto', minHeight: 24, paddingBlock: 2 }}><span>{what}</span><Kbd>{k}</Kbd></div>)}
            <h4>General</h4>{generalRows.map(([k, what]) => <div key={k} className="help-row" style={{ height: 'auto', minHeight: 24, paddingBlock: 2 }}><span>{what}</span><Kbd>{k}</Kbd></div>)}
            <h4>Mouse</h4>{mouseRows.map(([k, what]) => <div key={k} className="help-row" style={{ height: 'auto', minHeight: 24, paddingBlock: 2 }}><span>{what}</span><span className="muted">{k}</span></div>)}</section>
        </div>}
      </DialogContent>
    </Dialog>
  );
}
