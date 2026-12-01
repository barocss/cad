# Quick-Fit and Casual Studio

Not every hardware change requires opening a full feature tree or sketch solver. BaroCSS CAD provides two streamlined paths for fitting an existing parametric design to new dimensions: **Quick-Fit** inside Studio and the standalone **Casual Studio** workspace.

## Quick-Fit mode inside Studio

Quick-Fit switches Studio into a distraction-free parameter configurator backed by `@barocss/cad-worker`. Teammates, fabricators, or customers can open a shareable link, scrub exposed numeric sliders, inspect updated mass and bounds, and download STEP, STL, 3MF, or `.bcad` immediately.

### Built-in hardware presets

<StudioEmbed preset="nema17" chrome="minimal" />

| Preset key | Name | Exposed fit workflow |
| --- | --- | --- |
| `enclosure` | **Sensor Enclosure** | Fit board width, depth, height, and wall thickness |
| `nema17` | **NEMA-17 Bracket** | Fit plate dimensions, pilot bore, and M3 mounting pattern |
| `adapter` | **Cable Guide Adapter** | Fit dual mount holes and plate thickness |

### Shareable URL contract

Quick-Fit state is encoded directly in URL search parameters so any customized configuration can be bookmarked or shared:

```text
?mode=quickfit&preset=nema17&p.plate_width=72&p.thickness=8
```

- `mode=quickfit` (or `mode=configure`): enters Quick-Fit mode on load.
- `preset=enclosure|nema17|adapter`: loads a built-in parametric template.
- `p.<parameterName>=<number>`: overrides matching numeric parameters safely (unknown keys and non-finite numbers are ignored).

Click **Open in Studio** (or exit Quick-Fit) at any time to transition into the full [5-Workspace Studio](/studio/tour) with the complete parametric feature history intact.

## Casual Studio (`apps/casual-studio`)

For lightweight, code-first parametric recipes outside full Studio, run the standalone Casual Studio app:

```bash
pnpm dev:casual
```

Casual Studio focuses on two dedicated entry points:

- **Start from an example:** Pick a parametric template, click a hole or feature directly on the canvas, adjust its exposed dimension, preview before/after changes, and export.
- **Create from a recipe:** Write a declarative, sandboxed `recipe 1` script (`param`, `plate`, `hole`, `output`) with live line errors and two-way canvas synchronization. Exported `.bcad` files open directly in full CAD Studio with native parametric features.
