# Tour of the studio

## 5-Workspace IA and 3-panel layout

![The Studio workspace layout showing the viewport, tool rail, feature history bar, and right inspector dock](/shots/studio/tour/layout.jpg)

Studio uses a focused **3-panel layout** built around five task-intent workspaces:

- **Top bar:**
  - **Workspace switcher:** **Design**, **Assemble**, **Draw**, **Manufacture** (`Print`, `Sheet`, `Frame`, `Mould`, `CAM`, `Cost`), **Simulate**, and **Render**.
  - **Design Health Pill:** Live status badge showing geometry validity and requirement checks; click any error to highlight the failing 3D face/edge and run 1-click deterministic or AI repair.
  - **Document & Export menu:** **New part**, **Templates**, **Open**, **Save**, **Undo**/**Redo**, **Quick-Fit** toggle, and a consolidated **Export** menu (STEP, IGES, STL, 3MF, URDF/MJCF/SDF/USD).
  - **Domain Packs:** Toggle specialized command groups (**Robotics & URDF**, **Structural Frames & Welds**, **Mould**, **SubD**, **Developer**) on demand without cluttering the core toolbar.
- **Left panel (3 collapsible tabs):**
  - **Tree:** Bodies, placed assembly instances, drafts, reference geometry, and feature hierarchy.
  - **Specs:** Parameters, configurations, design brief, hard/soft requirements, and Shop Rows.
  - **Versions:** Local/project snapshots, branches, 3D visual diff comparisons, and merge tools.
  - **Chat & AI Copilot:** Opens as a resizable side column (320–520 px) with provider switcher, autonomy selector (`L1`–`L4`), and proposal history.
- **Centre viewport & overlays:**
  - **Tools rail:** Context-aware modeling or sketch tools along the left edge of the canvas.
  - **Floating parameter sliders:** Quick numeric scrubbing right over the viewport.
  - **⌘K 3D Spatial Pin & Floating Proposal Bar:** Inline face/edge AI prompts and instant **Preview** / **Accept** / **Reject** controls without leaving the 3D stage.
  - **Heads-up display (HUD):** Live numeric inputs and `preview` / `refused` status for the active command.
  - **Feature history & view bar:** Chronological feature strip at the bottom plus **Display**, standard camera views (**Iso**, **Top**, **Front**, **Right**), **Ortho**, **AO**, **Analyse**, **Maps**, selection filters, and **Snap**.
- **Right inspector dock:**
  - Context-sensitive geometry inspector (`SELECTION · FACE`, `SELECTION · EDGE`, or overall part mass, centre of mass, and bounding box).
  - Mass and volume display `…` while B-Rep integration runs asynchronously, never `0` or stale values.
  - Hosts active command parameters, measurement tools, joints, mates, and **Preview & analysis** panels.

## Commands and keys

Press <kbd>Space</kbd> to open the command palette, <kbd>⌘K</kbd> (`Ctrl+K`) for the 3D Spatial Pin inline AI prompt, or <kbd>?</kbd> to view all shortcuts.

![The command palette, searching for fillet](/shots/studio/tour/palette.png)

| Key | Command | Key | Command |
|---|---|---|---|
| <kbd>S</kbd> | Sketch | <kbd>E</kbd> | Extrude |
| <kbd>B</kbd> | Box | <kbd>Y</kbd> | Cylinder |
| <kbd>H</kbd> | Hole | <kbd>C</kbd> | Chamfer |
| <kbd>Shift</kbd> <kbd>F</kbd> | Fillet | <kbd>P</kbd> | Linear pattern |
| <kbd>M</kbd> | Mirror | <kbd>A</kbd> | Align |
| <kbd>G</kbd> | Move | <kbd>R</kbd> | Rotate |
| <kbd>U</kbd> / <kbd>D</kbd> / <kbd>I</kbd> | Union / Subtract / Intersect | <kbd>Shift</kbd> <kbd>M</kbd> | Measure |

While a command is active:

- <kbd>Enter</kbd> commits the preview.
- <kbd>Shift</kbd> <kbd>Enter</kbd> commits and repeats the same command.
- <kbd>Esc</kbd> cancels the command, or clears selection when idle.

General shortcuts:

| Key | Action |
|---|---|
| <kbd>⌘</kbd> <kbd>K</kbd> | Open 3D Spatial Pin inline AI prompt on selected entity |
| <kbd>⌘</kbd> <kbd>Z</kbd> / <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>Z</kbd> | Undo / redo |
| <kbd>⌘</kbd> <kbd>S</kbd> | Save document |
| <kbd>⌘</kbd> <kbd>D</kbd> | Duplicate body |
| <kbd>⌘</kbd> <kbd>C</kbd> / <kbd>⌘</kbd> <kbd>V</kbd> | Copy / paste body |
| <kbd>Del</kbd> | Delete selection |
| <kbd>Arrow keys</kbd> / <kbd>PgUp</kbd> / <kbd>PgDn</kbd> | Nudge picked body 1 mm (<kbd>Shift</kbd>: 10 mm) in X/Y or Z |
| <kbd>F</kbd> | Fit camera to selection or entire model |
| <kbd>Shift</kbd> <kbd>R</kbd> | Repeat last command |
| <kbd>Ctrl</kbd> <kbd>B</kbd> | Print Face — orient selected planar face flat onto the 3D print bed |

## Picking and navigation

| Mouse | Action |
|---|---|
| Click | Pick face or edge |
| Shift-click | Add to selection |
| Drag | Window select (left-to-right: enclosed; right-to-left: crossing) |
| Double-click face | Select entire body |
| Double-click edge | Select tangent edge chain |
| Double-click name | Rename body |
| Right-click | Open contextual actions |
| Right-drag or Alt-drag | Orbit (or customizable right-drag Mouse Gesture Ring when enabled) |
| Middle-drag, Space-drag, or Shift-right-drag | Pan |
| Wheel | Zoom |

Power-user navigation, selection, and quick inspection controls:

- CAD navigation presets, Free Orbit, cursor-centered pivot, and Space-bar panning can be configured in Studio navigation preferences.
- Selection tools include Select Other (cycle occluded faces/edges under the pointer), Freehand Lasso, and Select Sharp Edges.
- Selecting two entities or an edge/face displays a live Quick Measurement readout directly in the viewport status bar (distance, radius, diameter, length, or angle).

## WebGPU and WebGL2

The viewport uses WebGPU automatically when available and falls back cleanly to WebGL2 (force via `?renderer=webgl2`). Both backends render all 5 display modes, sections, overlays, and assemblies. WebGPU unlocks GPU compute analysis maps (wall thickness, draft, 3-axis access, mould parting/halves) and the **Render** workspace.
