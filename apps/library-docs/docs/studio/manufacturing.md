# Manufacturing

The **Manufacture** workspace checks your part against real manufacturing rules, estimates unit and batch costs across processes, prepares 3D prints (**Print**), unfolds **Sheet** metal, inspects **Frame** & **Mould** readiness, and previews CNC toolpaths (**CAM**). A check says what it cannot judge instead of passing it.

## Live walkthrough: Print prep, Cost/DFM KPIs & CAM preview

<ModelingVideo
  src="/videos/studio/manufacturing/manufacture-dfm-cam.mp4"
  poster="/shots/studio/manufacturing/stage-01-cost-dfm-kpi.jpg"
  caption="Manufacture workspace walkthrough on the Planetary Gearbox: inspect Print prep (Hollow, Lattice, Split to fit the bed, Export 3MF/STL, Send to Slicer), evaluate live Cost & DFM What-If savings with JSON/CSV export, and review CAM & 5-Axis workholding."
/>

## Cost, DFM & process comparison

Switch to the **Cost** tab inside the **Manufacture** panel to get live geometry-driven quotes directly from your solid's envelope, volume, face count, and bore count:

- Unified KPI cards summarize best **Unit Cost**, **DFM Check** optimization tips, and **Batch** total across selectable quantities (`1 u` to `5k u`), **Material**, and **Tolerance**.
- Inspect the live **Process Comparison** breakdown (`Sheet Metal`, `CNC Milling`, `Metal DMLS`), log-log cost-vs-volume curve, and actionable **DFM What-If Savings** (tolerance relaxation, setup consolidation, and corner-radius standardization).
- Export the complete Cost & DFM audit anytime via **Export JSON** or **Export CSV**.

![Manufacture Cost tab on the Planetary Gearbox showing live envelope metrics, unified Unit Cost / DFM Check / Batch KPI cards, log-log cost curve, DFM What-If Savings, and JSON/CSV export](/shots/studio/manufacturing/stage-01-cost-dfm-kpi.jpg)

## Print prep & direct Send to Slicer (`Print · Sheet · Frame · Mould · CAM · Cost`)

Switch across the six tabs inside the **Manufacture** panel to run fabrication checks and exports without leaving Studio:

![Manufacture Print tab showing bed Z slice contours, 3MF multi-body packaging, embedded thumbnail toggle, Send to Slicer handoff for Bambu Studio, and Printer & Bed Placement](/shots/studio/manufacturing/manufacture-workspace-5tabs.jpg)

- **Print**: Run **Hollow for printing**, **Fill with a lattice**, or **Split to fit the bed**; configure `3MF objects` (`Per body` / merged) and `3MF thumbnail`; export **Export 3MF** / **STL**; or click **Send to Slicer** (`Bambu Studio`, `OrcaSlicer`, `PrusaSlicer`, `Cura` URI handoff).
- **Sheet** & **Frame**: Jump straight into 1:1 sheet flat-pattern DXF or mitered structural cut-list nesting.
- **Mould** & **CAM**: Inspect WebGPU **Draft**, **Parting**, and **Halves** maps or preview multi-operation CNC roughing and finishing.

## Choosing the process

Open **Library** and set **Process**:

- injection moulding;
- 3D printing: FDM, resin (SLA), powder-bed sintering (SLS), multi-jet fusion (MJF);
- CNC milling and CNC turning;
- die casting and sand casting.

With no process chosen, the rules are unknown. Printing also takes a **Printer**, from generic FDM, SLA, SLS and MJF
build volumes. Moulding and casting take a **Pull direction**, and moulding takes a **Mould finish**, which sets the
least draft.

Choose a material as well: machining uses its family to select wall limits, and missing material leaves those
rules unknown. For printing, choose the build direction and printer before judging orientation and bed fit.
The report names missing inputs; a generic printer profile is not a measurement of your machine.

## The manufacturability report

Ask the agent to check the part. Its manufacturability query gives the report for the chosen process, for example
"check this for milling". The report gives each rule `pass`, `warn`, `fail`, `unknown` or `n/a`, with the faces or features it is about:

`pass` means that rule meets its stated limit. `warn` marks an unmet recommendation; `fail` marks an unmet feasible
limit. `unknown` means required information or a measurement is missing. `n/a` means the rule does not apply.
Read the rule's value, limit, source and reason before deciding what to change.

| Process | What it checks |
|---|---|
| CNC milling | Material, wall, size; holes (depth, size, threads deeper than 3 × d warned); pockets' inside corners against the tool radius; which faces each of the six directions reaches, and the setups; stock from your stock rows |
| CNC turning | Every surface turned; a milled feature on a turned part warned for live tools |
| Injection moulding | Draft on every side face, from the exact surface; undercuts and the side actions that free them; ribs and walls; sharp inside corners; the parting line, with the mould's two halves and shut-offs |
| Die and sand casting | Wall, draft, tolerance and section changes against your casting rules; hot spots for the gate you choose; for sand casting, the pattern's shrinkage scale and machining allowances |
| 3D printing | On the printer you chose: fit on the bed, overhangs, walls, holes (horizontal ones too), gaps, bosses, tips, warping, enclosed cavities, and pieces that only touch |

Casting needs your casting rules (see [Shop rows](/studio/rows)). Without them, every rule that reads a limit or an
allowance is unknown, and a sand pattern is refused.

## Previews in the viewport

![The CNC preview at the end of a pocket's program, NOT FOR PRODUCTION at its top](/shots/studio/manufacturing/cnc-preview.jpg)

The dock's **Preview & analysis** section shows one preview at a time: **CNC**, **Print**, **Clearance** or
**Analysis**. See [Display, sections and analysis](/studio/display#preview-analysis).

- **Analysis** colours the model with a map: wall thickness, draft or 3-axis access, with a legend. The maps draw only
  with WebGPU.

  ![The wall-thickness map on a moulded plate, with its legend (WebGPU)](/shots/studio/manufacturing/thickness-map.jpg)
- **CNC** steps through the milling program's moves for a pocket from its stock:
  - **Setup**;
  - a **Progress** slider with **End**;
  - **Grid**, the pitch it removes material on;
  - **Set tool**, the tool's shape and size.

  It opens with `NOT FOR PRODUCTION` and shows material removal and overcut. It is a display estimate, with no G-code,
  feeds, speeds or collision check.
- **Print** slices the part into its layers:
  - **Direction**;
  - **Set height** for the layer height;
  - a **Layer** slider;
  - **Printed up to layer**;
  - **Supports**.

  The settings are saved with the document.

  ![Print layers on the same plate: the layers drawn, with the Print layers panel](/shots/studio/manufacturing/print-layers.jpg)
- **Clearance** and the 3D annotations are in the same section; see
  [Display, sections and analysis](/studio/display).

## Preparing a print

Switch to the **Print** tab inside **Manufacture** to prepare parts directly for FDM, SLA, SLS, or MJF printers:

- Run **Hollow for printing**, **Fill with a lattice**, or **Split to fit the bed** directly from the panel or Manufacture command bar.
- Choose **Export 3MF** (with per-body grouping and embedded thumbnails) or **STL**, or launch directly into Bambu Studio / PrusaSlicer / OrcaSlicer with **Send to Slicer** after verifying fit in **Printer & Bed Placement**.

![Manufacture Print tab showing Hollow for printing, Split to fit the bed, Export 3MF/STL, Send to Slicer, and Printer & Bed Placement controls](/shots/studio/manufacturing/stage-02-print-prep.jpg)

**Hollow for printing** shells a part to a wall thickness with a drain into each cavity. **Fill with a lattice** fills
the cavity with a gyroid lattice as a separate mesh body. **Split to fit the bed** cuts a part too big for the printer
into pieces joined by dowels or plugs. **Export 3MF** writes the bodies, materials, colours and print orientation for a
slicer.

Writing a 3MF file does not run or pass the manufacturability report. Check the report separately before sending
the file to the slicer; exported bodies and orientation do not certify the print settings or machine program.

## CNC skipped operations and tool refusal diagnostics

Open the **CAM** tab inside **Manufacture** to inspect stock removal estimates, tool grid resolution, 3-2-1 **Workholding** clamp deflection, **5-Axis RTCP** swarf clearance, and **CMM DMIS / FAI** inspection moves (**Export 5-Axis NC** and **Export CMM DMIS**).

![Manufacture CAM tab showing CNC display estimate controls alongside Workholding 3-2-1 fixture, 5-Axis RTCP, and CMM DMIS / FAI readiness](/shots/studio/manufacturing/stage-03-cam-toolpath.jpg)

In the CAM preview, any machining operation that cannot reach a pocket, exceeds flute length, or violates tool clearance is surfaced explicitly with its skipped reason rather than silently omitted from the toolpath. Stock and overcut overlays render with depth-bias separation so coplanar inspection faces stay crisp while orbiting.

## Quote package

**Quote package** in the library panel downloads the part as STEP, its manufacturability report and the request
(material, finish, pull and quantity) in one zip. See [BOM and quotes](/studio/bom).

This package is for injection moulding. It can contain open items, including missing request inputs, failed or
unknown rules, or a failed STEP export. Read the package's `open` list and `complete` flag; a downloaded zip alone
does not mean the request is complete.

How these checks are computed, step by step: [Machining, printing and moulding checks](/how/manufacturing-previews).
