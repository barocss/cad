# `@barocss/plugin-plm-streaming`

Official BaroCSS CAD SPI v3 (`CadPluginV3`) extension package providing:

- **CAD-Native PLM (`@barocss/plugin-plm-streaming/plm`)**: Immutable revision DAG (`PlmVault`), O(1) where-used index, multi-level EBOM/MBOM roll-up, ECO impact analysis, engineering release gates, and CSV/ERP JSON export.
- **Large-Assembly Out-of-Core Streaming (`@barocss/plugin-plm-streaming/streaming`)**: 10,000+ part SAH-BVH HLOD tree builder (`buildAssemblyHlodTree`), frustum/SSE culling (`evaluateAssemblyStreamingFrame`), memory-budgeted LRU chunk cache (`AssemblyStreamingCache`), OPFS/memory chunk stores, and O(log N) raycast / section-box spatial queries.
- **Unified SPI v3 Manifest (`@barocss/plugin-plm-streaming/plugin`)**: `plmStreamingPlugin` (`id: 'barocss.plugin.plm-streaming'`) ready for `CadPluginHostV3` registration.

## Micro-Kernel Boundary

This package depends strictly one-way on public `@barocss/cad` / `@barocss/cad/plugin` entrypoints (`@barocss/cad` never imports `@barocss/plugin-*`, enforced by `pnpm check:microkernel`).
