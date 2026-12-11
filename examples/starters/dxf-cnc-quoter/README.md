# Demo 2 — DXF-to-3D CNC Sheet/Plate Quoter

Turn any 2D ASCII DXF R12/2000+ profile into a verified 3D B-Rep solid, DFM check report, CNC manufacturing quote, **STEP AP242**, and **4-view 2D HLR SVG** — in milliseconds with zero WASM or native C++ servers.

## Install

```sh
npm install @barocss/cad@0.1.0 @barocss/cad-projection@0.1.0
```

## Run

```sh
node cli.mjs sample-bracket.dxf --thickness 6 --material al6061 --qty 10 --out ./quote-out
```

Supported materials: `al6061`, `steel304`, `brass360`.
