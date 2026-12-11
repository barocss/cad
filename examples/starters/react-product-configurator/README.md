# Demo 1 — React 3D Product Configurator (<120 Lines)

Build a browser-native 3D parametric product configurator with **zero WASM**, live WebGPU 3D viewport + 4-view 2D HLR technical drawing, real-time Aluminum 6061 mass estimation, and 1-click **ISO 10303 STEP AP242** export.

## Install

```sh
npm install @barocss/cad@0.1.0 @barocss/cad-projection@0.1.0 @barocss/cad-react@0.1.0
```

## Files

- [`ConfiguratorApp.tsx`](ConfiguratorApp.tsx) — Full React component using `@barocss/cad-react/dsl` (`<Part>`, `<Box>`, `<Fillet>`, `<Hole>`) + `@barocss/cad-react/sdk` (`<CadEmbed mode="split" />`) + `@barocss/cad/io` (`exportStep`).
- [`configurator-model.ts`](configurator-model.ts) — Pure headless evaluation helper (`evaluateConfiguratorPart`) usable in Node, Edge Workers, or server-side quote APIs.
