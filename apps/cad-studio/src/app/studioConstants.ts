import { FILLET_LAUNCHER } from './filletFamily';
import { commands, type Command, type Selection } from '@barocss/cad-model/app/commands';
import type { PartInstance } from '@barocss/cad-model/engine/doc';
import { SKETCH3D_COMMAND } from '../skeleton/useSkeletonEditor';
import type { DisplayMode } from '../viewport/renderer';
import { STEPS_COMMAND } from './assemblySteps';
import { SKETCH_AT_MIDPOINT } from './midpointSketch';
import { PROJECT_TO_SKETCH } from './materialFootprint';
import { LINKED_INSET_EXTRUDE } from './roundedInsetCommand';
export const emptySel: Selection = { faces: [], edges: [], bodies: [] };
export const NO_INSTANCES: PartInstance[] = [];
/** No assembly cuts (a stable empty list for the Browser's rows). */
export const NO_CUTS: readonly import('@barocss/cad-model/engine/doc').AssemblyCut[] = [];
// (The rail's groups and the shapes strip's commands, made once: the button lists compare them by identity.)
export const TOOL_GROUPS = ['create', 'modify', 'pattern', 'combine', 'inspect'] as const;
const modelCommands = [...commands, PROJECT_TO_SKETCH, LINKED_INSET_EXTRUDE];
export const GROUP_COMMANDS = TOOL_GROUPS.map(g => modelCommands
  .filter(c => c.group === g && !c.place && c.id !== 'face-fillet' && c.id !== 'full-round')
  .map(c => c.id === 'fillet' ? FILLET_LAUNCHER : c));
export const PLACE_COMMANDS = commands.filter(c => c.place);
/** What a command is about to add, in its preview. */
export const PREVIEW_TINT = '#7fb2f0';
/** A history entry's time, local and short (as stored, if not a time). */
export const whenOf = (at: string) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? at : d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }); };

const OK = { ok: true as const };

/** Where the Browser mounts (G12b): the dock's top section, or the stage's left as before. */
export const BROWSER_PLACEMENT = 'dock' as 'dock' | 'left';

export const SHOW_HIDDEN_UNDER_CURSOR_COMMAND: Command = {
  id: 'show-hidden-under-cursor',
  label: 'Show hidden body under cursor',
  icon: 'visibility',
  shortcut: 'Alt+H',
  group: 'inspect',
  keywords: 'show hidden ghost restore reveal unhide under cursor',
  hint: 'Restore the hidden or ghosted body or instance under the viewport cursor',
  available: () => OK,
};

export const PEEK_HIDDEN_UNDER_CURSOR_COMMAND: Command = {
  id: 'peek-hidden-under-cursor',
  label: 'Peek hidden body under cursor',
  icon: 'ghost',
  shortcut: 'Shift+H',
  group: 'inspect',
  keywords: 'peek preview hidden ghost body under cursor',
  hint: 'Toggle cursor hover preview and click-to-restore for hidden or ghosted parts',
  available: () => OK,
};

export const ISOLATE_SELECTION_COMMAND: Command = {
  id: 'isolate-selection',
  label: 'Isolate selection / Restore view',
  icon: 'filter_center_focus',
  group: 'inspect',
  keywords: 'isolate focus hide ghost wireframe context restore view',
  hint: 'Isolate the selected bodies or instances, or restore all parts',
  available: () => OK,
};

/** The studio's own commands in the palette, after the model's (G17's 3D sketch). */
export const PALETTE_EXTRA = [
  SKETCH3D_COMMAND,
  STEPS_COMMAND,
  PROJECT_TO_SKETCH,
  SKETCH_AT_MIDPOINT,
  LINKED_INSET_EXTRUDE,
  SHOW_HIDDEN_UNDER_CURSOR_COMMAND,
  PEEK_HIDDEN_UNDER_CURSOR_COMMAND,
  ISOLATE_SELECTION_COMMAND,
];
export const CAD_DISPLAY_MODES: readonly { readonly value: DisplayMode; readonly label: string }[] = [
  { value: 'shaded-with-edges', label: 'Shaded with edges' },
  { value: 'technical', label: 'Technical (Gooch)' },
  { value: 'matcap-clay', label: 'MatCap · Studio Clay' },
  { value: 'matcap-steel', label: 'MatCap · Brushed Steel' },
  { value: 'matcap-ceramic', label: 'MatCap · Ceramic White' },
  { value: 'matcap-anodized', label: 'MatCap · Anodized Aluminum' },
  { value: 'hidden-lines-removed', label: 'Hidden lines removed' },
  { value: 'hidden-lines-dashed', label: 'Hidden lines dashed' },
  { value: 'wireframe', label: 'Wireframe' },
  { value: 'x-ray', label: 'X-ray' },
];

