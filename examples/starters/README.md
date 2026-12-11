# BaroCSS CAD — 5-Minute Quickstart & Killer Starter Kits

Three copy-pasteable reference implementations using only the public MIT `@barocss/*` SDKs (`0.1.0`, **zero WASM**):

| Starter | Use Case | Packages Used | Key Highlights |
| --- | --- | --- | --- |
| [**1. React 3D Product Configurator**](react-product-configurator/) | Web configurators & customizer storefronts | `@barocss/cad`, `@barocss/cad-projection`, `@barocss/cad-react` | `<120` lines React, live WebGPU 3D + 4-view 2D HLR drawing, Al 6061 mass readout, 1-click STEP AP242 download |
| [**2. DXF-to-3D CNC Sheet/Plate Quoter**](dxf-cnc-quoter/) | Online CNC/laser quoting & manufacturing portals | `@barocss/cad`, `@barocss/cad-projection` | ASCII DXF R12/2000+ upload → B-Rep 3D extrusion → DFM checks + volume/mass/cut-length quote + STEP + 4-view SVG |
| [**3. AI Code-to-STEP Agent Loop**](ai-code-to-step-loop/) | AI CAD copilots & automated design agents | `@barocss/cad`, `@barocss/cad-projection`, `@barocss/cad-react/dsl` | Headless JSX CAD evaluation → `checkBrep({ strict: true })` + wall/mass oracle → self-repair loop → STEP + 4-view SVG |

## Verify All 3 Starters Locally

From the workspace root:

```sh
node examples/starters/verify-starters.mjs
```
