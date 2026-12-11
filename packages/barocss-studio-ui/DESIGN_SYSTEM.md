# BaroCSS Studio UI — Precision Graphite & Cobalt Design System

Authoritative UI/UX contract for `@barocss/studio-ui`, `apps/cad-studio`, and `apps/cad-viewer`.
Designed specifically for **high-density professional 3D CAD workbenches** where the 3D viewport occupies ≥70% of the screen while ribbons, outliners, and parametric inspectors must remain razor-sharp, scannable, and WCAG 2.2 AA accessible.

---

## 1. Single Source of Truth (`@barocss/studio-ui/tokens.css`)
- **Never hardcode hex colors** (`#e8c25a`, `#9a9ea6`, `#2e3034`, `#4a4d53`) in app CSS or inline `style={{}}`.
- Always consume semantic tokens from `@barocss/studio-ui/tokens.css` (imported by `apps/cad-studio/src/tailwind.css`):

| Layer | Token | Dark (`#`) | Light (`#`) | Usage |
|---|---|---|---|---|
| Canvas | `--studio-canvas` | `#111317` | `#e8ecf2` | Viewport backdrop, deepest recessed strip |
| Panel | `--studio-panel` | `#181b21` | `#f7f9fc` | TopBar, Ribbon, Outliner, Inspector Dock |
| Field | `--studio-field` | `#12151a` | `#ffffff` | **Mandatory** for all `<input>`, `<select>`, `<textarea>`, search & toggle rails |
| Elevated | `--studio-elevated` | `#20242d` | `#ffffff` | Dropdown menus, Popovers, Dialogs, floating HUD pills |
| Secondary / Hover | `--studio-surface-secondary` / `-hover` | `#232833` / `#2a303d` | `#edf1f7` / `#e4eaf3` | Tactile secondary buttons, hover states |
| Borders | `--studio-border-subtle` / `--studio-border` / `-strong` | `#262c37` / `#363e4d` / `#4d586d` | `#dfe5ee` / `#c5cedc` / `#94a3b8` | Dividers, resting control outlines, hover outlines |

---

## 2. Unified Color Hierarchy (Zero Accent Clashes)
- **One Brand Accent — Precision Cobalt**: `--studio-accent` (`#3b82f6` dark / `#2563eb` light), `--studio-accent-ink` (`#ffffff`), `--studio-accent-soft`, `--studio-accent-text` (`#7db4ff` / `#1d4ed8`).
- **3D Selection — Harmonized Sky-Blue**: `--studio-selection` (`#38bdf8` dark / `#0284c7` light).
- **Semantic Status — Strictly Functional**:
  - `--studio-ok` (valid / ready checks only)
  - `--studio-warn` (warnings, constraint conflicts, missing prerequisites in error banners only — **never** for decorative badges or disclosure links)
  - `--studio-danger` (destructive actions / errors only)

---

## 3. Typography & Legibility Floors
- **Root UI font**: `13px` (`--studio-font-sans`).
- **Form labels, controls, tree rows, menu items**: **`12px`**, using `--studio-ink` (values/active) or `--studio-ink-secondary` (labels/resting items — ≥10:1 contrast). **Never use `--studio-ink-muted` for primary form labels.**
- **Section headers, ribbon tool labels, badges, shortcuts**: minimum **`11px`** (compact prerequisite micro-hints: `9.5px` neutral slate only; avoid sub-10px body/header text).
- **Numeric values & dimensions**: always apply `tabular-nums` (`--studio-font-mono` or `tabular-nums` utility).
- **Disabled controls/menu items**: keep legible (`opacity >= 0.62` or `--studio-ink-disabled`), never invisible.

---

## 4. Primitive Usage Rules (`@barocss/studio-ui`)
Always prefer `@barocss/studio-ui` primitives over raw HTML tags (`<button>`, `<input>`, `<select>`):

1. **`Input` / `UnitInput` / `Select` (Radix) / `NativeSelect`**:
   - Unified **`28px` (`h-7`)** height, recessed `bg-[var(--studio-field)]` surface, `border-input` resting border, `--studio-border-strong` hover, and `ring-2 ring-ring/35` focus ring.
   - Prefer **`Select`** (`@barocss/studio-ui/select`, `@radix-ui/react-select`) for custom-themed dropdown popups matching Precision Graphite & Cobalt. Use **`NativeSelect`** (`@barocss/studio-ui/native-select`) only when native `<select>` semantics or Playwright `.selectOption()` compatibility is required. Never use raw `<select>` tags.
   - Never use `bg-transparent` on form inputs or selects inside panels.
2. **`Button`**:
   - Primary CTA (`variant="default"`): Cobalt fill + white text; disabled state automatically transitions to calm neutral secondary surface (never faded accent).
   - Cancel / Secondary actions: use `variant="secondary"` or `variant="outline"` so actions have clear tactile boundaries; reserve `variant="ghost"` for icon/toolbar chrome.
3. **Command Ribbon Tiles (SolidWorks Standard Scale)**:
   - Design 2-tier ribbon: `128px` (`34px` domain tabs + `94px` command row; total top chrome `166px`), Sketch ribbon: `94px`, 1-tier workspace ribbon (`Assemble`/`Manufacture`/`Simulate`): `48px`.
   - All stacked tiles (`70px` tall, `28px` CAD icons, `12px` labels, `11px` group footers) must align to a **single top baseline** (`justify-content: flex-start !important`) so icon and label rows never zigzag regardless of prerequisite hint badges.
   - Prerequisite hints use calm neutral slate (`--ui-secondary` + `--muted`, `10px`), transitioning to Cobalt on hover.
4. **Segmented Controls (`ToggleGroup`)**:
   - Use recessed `--studio-field` track with single-line `flex-nowrap` items (`flex-1` when placed inside narrow docks) so segments never wrap onto two uneven rows.
5. **CAD Inspector & Workspace Block Primitives (`@barocss/studio-ui/inspector`, `/fields`, `/panel`, `/kpi`)**:
   - Build Right Dock inspectors, Simulation/Manufacture/Render panels, and Verification Labs out of shared composable primitives instead of ad-hoc `<div className="kv">`, raw `<input type="range|checkbox|color">`, or inline `style={{}}` cards:
     - `@barocss/studio-ui/inspector`: `DockTabs` / `DockTab`, `InspectorSection`, `MetricGrid` / `MetricCard`, `TogglePillBar` / `TogglePill`, `InspectorAccordion`.
     - `@barocss/studio-ui/fields`: `FieldRow` (label + overflow-safe control slot), `PropertyRow` (tabular-nums key/value readout), `CheckboxField`, `SliderField` (slider + unit readout), `ColorField` (recessed colour swatch).
     - `@barocss/studio-ui/panel`: `PanelCard` (`default` | `inset`), `PanelHeader` (uppercase title + badge + actions), `StatusBanner` (`info` | `ok` | `warn` | `danger`).
     - `@barocss/studio-ui/kpi`: `KpiGrid` (engineering KPI summary cards), `ReportExportBar` (1-click JSON + CSV export with transient status banner).
     - Foundation blocks: `@barocss/studio-ui/popover` (`Popover*` via Radix), `/textarea` (`Textarea` `default`/`code`), `/kbd` (`Kbd`), `/search-input` (`SearchInput` with clear + shortcut), `/empty-state` (`EmptyState`), `/status-pill` (`StatusPill` with optional live dot).
     - CAD Workbench blocks: `@barocss/studio-ui/vec3-input` (`Vec3Input` with X/Y/Z axis colors), `/tree-row` (`TreeRow` with Cobalt selection rail), `/color-swatch-grid` (`ColorSwatchGrid`), `/floating-bar` (`FloatingBar` translucent HUD surface).
   - Keep CAD kernel/document-coupled components (`SelectionInspector`, `ModelBrowser`, `NodeEditor`, `PrintPanel`, etc.) inside `apps/cad-studio` while composing them from `@barocss/studio-ui` blocks.

---

## 5. Semantic DOM & Testability Contract (`data-cad-*`)
- Root `.app` exposes `data-cad-workspace` (`Design` | `Assemble` | `Manufacture` | `Simulate` | `Draw` | `Render`) and `data-cad-dock-tab` (`properties` | `display` | `labs`).
- Dock tabs expose `role="tab"`, `aria-selected`, and `data-cad-tab`.
- Run `node scripts/check-studio-ui.mjs` to guard against legacy amber hex regressions and verify token SSOT integrity.
