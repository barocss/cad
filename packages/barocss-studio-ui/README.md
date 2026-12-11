# @barocss/studio-ui

Shared accessible React + Radix + Tailwind v4 UI primitives for BaroCSS CAD Studio and BaroCSS CAD Viewer.

## Exported Primitives

| Entrypoint | Exports |
| --- | --- |
| `@barocss/studio-ui` | Full barrel of all UI primitives and `cn()` |
| `@barocss/studio-ui/tokens.css` | Precision Graphite & Cobalt dark/light design tokens (single source of truth) |
| `@barocss/studio-ui/fields` | `FieldRow`, `PropertyRow`, `CheckboxField`, `SliderField`, `ColorField` |
| `@barocss/studio-ui/panel` | `PanelCard`, `PanelHeader`, `StatusBanner` |
| `@barocss/studio-ui/popover` | `Popover`, `PopoverTrigger`, `PopoverAnchor`, `PopoverContent`, `PopoverClose` |
| `@barocss/studio-ui/kpi` | `KpiGrid`, `ReportExportBar`, `formatReportCsv`, `downloadTextReport` |
| `@barocss/studio-ui/inspector` | `DockTabs`, `DockTab`, `InspectorSection`, `MetricGrid`, `MetricCard`, `TogglePillBar`, `TogglePill`, `InspectorAccordion` |
| `@barocss/studio-ui/empty-state` | `EmptyState` (dashed CAD guidance card with optional icon, title, and CTA) |
| `@barocss/studio-ui/status-pill` | `StatusPill` (`neutral`/`accent`/`ok`/`warn`/`danger` + live dot) |
| `@barocss/studio-ui/search-input` | `SearchInput` (28px search input with inline clear button and shortcut hint) |
| `@barocss/studio-ui/textarea` | `Textarea` (`default` and monospace `code` variants) |
| `@barocss/studio-ui/kbd` | `Kbd` (compact keyboard shortcut keycap chip) |
| `@barocss/studio-ui/vec3-input` | `Vec3Input` (X/Y/Z axis-colored 3D CAD vector/coordinate input) |
| `@barocss/studio-ui/tree-row` | `TreeRow` (hierarchical Outliner / Assembly Tree row with Cobalt selection rail) |
| `@barocss/studio-ui/color-swatch-grid` | `ColorSwatchGrid` (CAD palette swatch strip with custom picker & reset) |
| `@barocss/studio-ui/floating-bar` | `FloatingBar` (translucent backdrop-blur viewport HUD / floating action bar) |
| `@barocss/studio-ui/button` | `Button`, `buttonVariants` |
| `@barocss/studio-ui/tool-button` | `ToolIconButton`, `toolButtonVariants` |
| `@barocss/studio-ui/unit-input` | `UnitInput` (tabular-nums CAD dimension input with accessible inline unit badge) |
| `@barocss/studio-ui/input` | `Input` |
| `@barocss/studio-ui/select` | `Select`, `SelectGroup`, `SelectValue`, `SelectTrigger`, `SelectContent`, `SelectLabel`, `SelectItem`, `SelectSeparator`, `SelectScrollUpButton`, `SelectScrollDownButton` (Radix shadcn/ui Select) |
| `@barocss/studio-ui/native-select` | `NativeSelect` (token-styled native `<select>` for native-form / `.selectOption()` compatibility) |
| `@barocss/studio-ui/badge` | `Badge`, `badgeVariants` |
| `@barocss/studio-ui/dialog` | `Dialog`, `DialogContent`, `DialogTitle`, `DialogDescription`, `DialogClose` |
| `@barocss/studio-ui/dropdown-menu` | `DropdownMenu`, `DropdownMenuTrigger`, `DropdownMenuGroup`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator` |
| `@barocss/studio-ui/command` | `Command`, `CommandInput`, `CommandList`, `CommandEmpty`, `CommandItem` |
| `@barocss/studio-ui/collapsible` | `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` |
| `@barocss/studio-ui/scroll-area` | `ScrollArea`, `ScrollBar` |
| `@barocss/studio-ui/table` | `Table`, `TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableCell` |
| `@barocss/studio-ui/toggle-group` | `ToggleGroup`, `ToggleGroupItem`, `toggleVariants` |
| `@barocss/studio-ui/tooltip` | `Tooltip`, `TooltipTrigger`, `TooltipContent`, `TooltipProvider` |
| `@barocss/studio-ui/utils` | `cn` |

## Accessibility Contract

- Every interactive control exposes keyboard `focus-visible` ring styling and explicit `data-slot` markers.
- `ToolIconButton` defaults to `type="button"` and supports `aria-pressed` stateful toggles.
- `UnitInput` wires `aria-describedby` to its unit suffix badge and sets `aria-invalid` + `data-invalid` when invalid.

## Commands

```sh
pnpm --filter @barocss/studio-ui lint
pnpm --filter @barocss/studio-ui type-check
pnpm --filter @barocss/studio-ui test
```
