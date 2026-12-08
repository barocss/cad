# Quick-Fit and Casual Studio

Not every hardware change requires opening a full feature tree or sketch solver. BaroCSS CAD provides two streamlined paths for fitting an existing parametric design to new dimensions: **Quick-Fit** inside Studio and the lightweight **Casual Studio** workspace.

## Quick-Fit mode inside Studio

Quick-Fit switches Studio into a distraction-free parameter configurator powered by background workers. Teammates, fabricators, or customers can open a shareable link, scrub exposed numeric sliders, inspect updated mass and bounds, and download STEP, STL, 3MF, or `.bcad` immediately.

![Quick-Fit mode in Studio displaying the parametric NEMA-17 Bracket preset with five live dimension sliders, bounding-box readout, Share link button, Open Studio handoff, and instant STEP / 3MF / STL / .bcad export bar](/shots/studio/quick-fit/quick-fit-studio.jpg)

### Built-in hardware presets

<StudioEmbed preset="nema17" chrome="minimal" />

| Preset | Name | Exposed fit workflow |
| --- | --- | --- |
| `enclosure` | **Sensor Enclosure** | Fit board width, depth, height, and wall thickness |
| `nema17` | **NEMA-17 Bracket** | Fit plate dimensions, pilot bore, and M3 mounting pattern |
| `adapter` | **Cable Guide Adapter** | Fit dual mount holes and plate thickness |

### Shareable preset links

Quick-Fit share links work with built-in named presets (`enclosure`, `nema17`, `adapter`). Shared links carry the preset and exact numeric parameter overrides so a customized part can be bookmarked or sent to a teammate without rounding drift:

```text
?mode=quickfit&preset=nema17&p.plate_width=72&p.thickness=8
```

When you open Quick-Fit from an existing part in Studio (**Current part**) or from a local `.bcad` file, Studio keeps your local history private rather than encoding it in the URL. Export a native `.bcad` copy or **STEP** / **3MF** / **STL** from the Quick-Fit sidebar to hand off custom parts.

Click **Open Studio** at any time to transition into the full [5-Workspace Studio](/studio/tour) with the complete parametric feature history intact.

## Casual Studio

For lightweight, guided parametric customization outside full Studio, Casual Studio offers two focused entry points:

- **Start from an example:** Pick a parametric template, click a hole or feature directly on the canvas, adjust its exposed dimension, preview before/after changes, and export.
- **Create from a recipe:** Write a short declarative parametric recipe with live validation and two-way canvas synchronization. Exported `.bcad` files open directly in full CAD Studio with native parametric features.
