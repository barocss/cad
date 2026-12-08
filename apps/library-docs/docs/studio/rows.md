# Shop rows

## Why sizes come from your files

BaroCSS has no standards built in: no thread table, no fastener catalogue, no bearing list, no casting allowances.
Sizes like these depend on the edition of a standard and on what your supplier stocks. A design built on numbers
nobody supplied can't be trusted. So these sizes come from **rows**: JSON files that you supply, each value naming
where it came from, or saying it is an estimate.

- **The person loads them.** Rows are loaded only from a file a person supplies, in the studio or attached in the
  chat. The agent can suggest a file, but rows it wrote itself are refused with `[ROWS_NOT_FROM_PERSON]`.
- **A receipt is kept.** Every loaded row keeps a receipt naming its file.
- **Placed parts inherit them.** A placed part uses the rows of the document it is placed in.
- **Rows in use stay.** A row something uses stays loaded. A frame section row, when edited, moves every frame
  built on it.
  - Removing a ring, O-ring, bearing, connector, drive or mount row that a feature uses is refused with
    `[ROW_IN_USE]`, for example `[ROW_IN_USE] ring row R1 is used by a retaining ring: remove the ring first`.
  - Removing a row that isn't loaded is refused with `[ROW_UNKNOWN]`.

## Row kinds

| Kind | What it gives | Used by |
|---|---|---|
| `fastener-sizes` | Metric thread sizes: pitch, head and nut sizes, washers, the lengths offered, clearance holes and the tap drill | Tapped holes, **Fastener**, thread callouts, hole position tolerances, machining holes |
| `fasteners` | Bought screws, bolts, nuts and washers as your supplier lists them | The BOM's bought lines |
| `casting-rules` | Die and sand casting limits by alloy (least wall and draft, tolerance, section change) and sand casting's pattern allowances | The casting report and the sand pattern |
| `sections` | Frame sections by their dimensions | **Frame**, **Structural member** |
| `frame-stock` | Stock lengths for frame members | The cut list's nesting |
| `stock` | Stock blocks for machining | The CNC report's stock choice |
| `fits` | Fit tables: tolerance classes and their limits | **Fit class**, **Fit pair**, fit callouts on drawings |
| `bearings` | Bearings: bore, outside diameter, width, shoulder limits | **Bearing** and its housing |
| `orings` | O-rings | **O-ring gland** |
| `rings` | Retaining rings | **Retaining ring** |
| `drives` | Belts, chains and their wheels | **Pulley**, **Sprocket**, **Belt or chain** |
| `connectors` | Connector openings | **Connector opening** |
| `bend` | A sheet-metal bend table | A sheet part's bends |
| `mounts` | How motors, servos and bearing units fix to a face: bolt pattern, pilot, shaft and its height | **Mount** |

## Loading rows in the studio

![Library panel populated in one click via Load all starter samples, unlocking Drives and Fastener on the Parts ribbon immediately](/shots/studio/rows/library-starter-catalogs.jpg)

**Library** lists every row kind with what is currently loaded. You can either upload your own shop JSON file (`Add a … file…`) or try any catalog-backed command immediately with one click:

- **Load all starter samples** (top banner inside **Library**): loads all seven starter sample catalogs (**Fastener sizes**, **Mounts**, **Bearings**, **O-rings**, **Drives**, **Connectors**, and **Retaining rings**) at once.
- *Per-section sample buttons*: click **Load sample fastener sizes**, **Load sample casting rules**, `Load sample mounts`, **Load sample bearings**, **Load sample O-rings**, **Load sample drives**, **Load sample connectors**, or **Load sample retaining rings**.
- *1-click from any blocked command*: clicking a dimmed `Lib` command on the ribbon (for example **Pulley**, **Bearing**, **Fastener**, **O-ring gland**, or **Connector opening**) shows a notice with a 1-click `Load sample …` button so you can unlock and test immediately.

Every starter sample row is explicitly marked `estimate: true` (or cites its reference source in `samples/rows/`). Replace or verify starter estimates against your supplier datasheet before manufacturing.

### Copy-paste minimal JSON templates for custom shop files

Each row must specify **either** `"source": "…"` **or** `"estimate": true` (never both, and never neither):

```json
// Bearings (Add a bearing rows file…)
[{ "id": "6204", "designation": "6204", "bore": 20, "outside": 47, "width": 14, "chamfer": 1.0, "daMin": 25, "daMax": 26.5, "raMax": 1.0, "source": "SKF 6204 datasheet" }]

// O-Rings (Add an O-ring rows file…)
[{ "id": "214", "dash": "AS568-214", "insideDiameter": 24.99, "crossSection": 3.53, "source": "Parker O-Ring Handbook" }]

// Drives — chain, v-belt, flat-belt, coupling (Add a drive rows file…)
[
  { "kind": "v-belt", "id": "spz", "angle": 34, "datumWidth": 8.5, "aboveDatum": 2.0, "belowDatum": 9.0, "spacing": 12, "edge": 8, "thickness": 8, "source": "ISO 4184 SPZ" },
  { "kind": "coupling", "id": "jaw-40", "type": "jaw coupling", "bore": [12, 16], "outside": 36, "length": 44, "source": "DIN 740" }
]

// Connectors — shape: "stadium" | "rect" | "round" (Add a connector rows file…)
[{ "id": "usb-c", "name": "USB-C receptacle", "opening": { "shape": "stadium", "width": 8.34, "height": 2.56, "depth": 6.2 }, "body": { "shape": "stadium", "width": 8.25, "height": 2.4, "length": 6.51 }, "keepOut": { "margin": 1, "depth": 15 }, "source": "USB-C panel cutout spec" }]

// Retaining rings (Add a ring rows file…)
[{ "id": "din471-20", "designation": "DIN 471-20", "shaftDiameter": 20, "grooveDiameter": 19.0, "grooveWidth": 1.3, "source": "DIN 471" }]
```

The shipped sample files live in `@barocss/cad-model` at `samples/rows/`:

- `fastener-sizes.json`: metric coarse M3 to M12, with fields not cross-checked listed in `unchecked`;
- `casting-rules.json`: die and sand casting rules, each with the source page it was read from;
- `mounts.json`: UCP204 pillow block, UCFL204 flange unit, and NEMA 17 / NEMA 23 stepper flange estimates.

## Loading rows in the chat

Attach the file to your message and ask the agent to load it. The agent's `load_rows` action takes the kind and the
file from your conversation.

## Without rows

A command that needs a row it doesn't have is refused with the row it is missing:

- `[FASTENER_SIZE_ROW] no row for M6 — load your fastener sizes …`, for a tapped hole, a fastener or fitting a
  fastener to a hole;
- `[CASTING_RULE_ROW]` in a casting report, where every rule that reads a limit or an allowance is `unknown` and a
  sand pattern is refused.

A reading that only shows something carries on, and says what it lacks: no thread is drawn, no tap drill is given,
and the position tolerance is an estimate.
