// Grouped drawing tool definitions and pure state helpers for DrawingToolRail.
import { TOOLS, type Tool } from './workspaceTypes';

export type DrawingToolGroupId = 'select' | 'dimension' | 'gdt' | 'marks' | 'views' | 'note';
export type DrawingToolDef = (typeof TOOLS)[number];

export interface DrawingToolGroup {
  id: DrawingToolGroupId;
  label: string;
  tools: readonly Tool[];
}

export const DRAWING_TOOL_GROUPS: readonly DrawingToolGroup[] = [
  {
    id: 'select',
    label: 'Select',
    tools: ['select'],
  },
  {
    id: 'dimension',
    label: 'Dimension',
    tools: [
      'linear',
      'diameter',
      'radius',
      'angle',
      'reflex-angle',
      'arc-length',
      'chamfer',
      'radial-thickness',
      'cylinder-diameter',
      'circle-separation',
      'ordinate',
      'baseline',
    ],
  },
  {
    id: 'gdt',
    label: 'GD&T & Datum',
    tools: ['datum-target', 'edge-condition'],
  },
  {
    id: 'marks',
    label: 'Centerlines & Marks',
    tools: [
      'bisector-centerline',
      'arc-centerline',
      'center-mark-group',
      'virtual-sharp',
      'center-of-mass',
    ],
  },
  {
    id: 'views',
    label: 'Views & Tables',
    tools: ['detail', 'hole-table', 'revision-marker'],
  },
  {
    id: 'note',
    label: 'Note',
    tools: ['note'],
  },
];

const TOOL_BY_ID = new Map<Tool, DrawingToolDef>(TOOLS.map(item => [item.tool, item]));
const GROUP_BY_TOOL = new Map<Tool, DrawingToolGroup>(
  DRAWING_TOOL_GROUPS.flatMap(group => group.tools.map(tool => [tool, group] as const)),
);

export function drawingToolById(tool: Tool): DrawingToolDef {
  const found = TOOL_BY_ID.get(tool);
  if (!found) throw new Error(`Unknown drawing tool: ${tool}`);
  return found;
}

export function drawingToolGroupFor(tool: Tool): DrawingToolGroup {
  const found = GROUP_BY_TOOL.get(tool);
  if (!found) throw new Error(`Unmapped drawing tool: ${tool}`);
  return found;
}

export function isFlyoutGroup(group: DrawingToolGroup): boolean {
  return group.tools.length > 1;
}

const DEFAULT_LAST_TOOL_BY_GROUP: Readonly<Record<DrawingToolGroupId, Tool>> = {
  select: 'select',
  dimension: 'linear',
  gdt: 'datum-target',
  marks: 'bisector-centerline',
  views: 'detail',
  note: 'note',
};

export function defaultLastToolByGroup(): Record<DrawingToolGroupId, Tool> {
  return { ...DEFAULT_LAST_TOOL_BY_GROUP };
}

export function rememberGroupTool(
  lastByGroup: Record<DrawingToolGroupId, Tool>,
  tool: Tool,
): Record<DrawingToolGroupId, Tool> {
  const group = drawingToolGroupFor(tool);
  if (lastByGroup[group.id] === tool) return lastByGroup;
  return { ...lastByGroup, [group.id]: tool };
}

export function activeToolForGroup(
  group: DrawingToolGroup,
  activeTool: Tool,
  lastByGroup: Partial<Record<DrawingToolGroupId, Tool>>,
): DrawingToolDef {
  if (group.tools.includes(activeTool)) return drawingToolById(activeTool);
  const remembered = lastByGroup[group.id];
  if (remembered && group.tools.includes(remembered)) return drawingToolById(remembered);
  return drawingToolById(group.tools[0]);
}

export function nextOpenFlyout(
  current: DrawingToolGroupId | null,
  clicked: DrawingToolGroupId,
): DrawingToolGroupId | null {
  return current === clicked ? null : clicked;
}
