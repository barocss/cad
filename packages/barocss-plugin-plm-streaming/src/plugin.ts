/**
 * Official `@barocss/cad/plugin` SPI v3 manifest for `@barocss/plugin-plm-streaming`.
 *
 * Depends strictly one-way on public `@barocss/cad/plugin` exports (zero internal kernel paths,
 * zero Node-only imports — browser & Web Worker safe).
 */
import {
  PLUGIN_SPI_V3_VERSION,
  defineCadPluginV3,
  type CadPluginV3,
} from '@barocss/cad/plugin';
import {
  PlmVault,
  evaluateEcoReleaseGate,
  exportBomToCsv,
  exportBomToErpJson,
  runPlm500PartEcoBenchmark,
} from './plm-revision-graph.js';
import {
  AssemblyStreamingCache,
  LazyExactBrepLoader,
  MemoryOutOfCoreChunkStore,
  OpfsOutOfCoreChunkStore,
  benchmarkOutOfCoreAssembly10k,
  buildAssemblyHlodTree,
  evaluateAssemblyStreamingFrame,
  queryAssemblyBox,
  raycastAssemblyHlod,
} from './assembly-streaming-hlod.js';

export const PLM_STREAMING_PLUGIN_ID = 'barocss.plugin.plm-streaming' as const;
export const PLM_STREAMING_PLUGIN_VERSION = '0.5.17' as const;

export const PLM_STREAMING_ACTION_IDS = Object.freeze({
  ecoImpactAnalysis: 'barocss.plm.eco-impact-analysis',
  hlodDiagnostics: 'barocss.streaming.hlod-diagnostics',
} as const);

export const PLM_STREAMING_VIEW_IDS = Object.freeze({
  revisionVault: 'barocss.plm.revision-vault-view',
  hlodMonitor: 'barocss.streaming.hlod-monitor-view',
} as const);

const PLM_MODULE_EXPORTS = Object.freeze({
  PlmVault,
  evaluateEcoReleaseGate,
  exportBomToCsv,
  exportBomToErpJson,
  runPlm500PartEcoBenchmark,
});

const STREAMING_MODULE_EXPORTS = Object.freeze({
  buildAssemblyHlodTree,
  evaluateAssemblyStreamingFrame,
  AssemblyStreamingCache,
  raycastAssemblyHlod,
  queryAssemblyBox,
  MemoryOutOfCoreChunkStore,
  OpfsOutOfCoreChunkStore,
  LazyExactBrepLoader,
  benchmarkOutOfCoreAssembly10k,
});

/**
 * Creates a fresh validated `CadPluginV3` definition for the official PLM & Large-Assembly
 * Streaming extension pack.
 */
export function createPlmStreamingPlugin(): Readonly<CadPluginV3> {
  return defineCadPluginV3({
    apiVersion: PLUGIN_SPI_V3_VERSION,
    id: PLM_STREAMING_PLUGIN_ID,
    name: 'BaroCSS PLM & Large-Assembly Streaming',
    version: PLM_STREAMING_PLUGIN_VERSION,
    channel: 'stable',
    description: 'CAD-native immutable PLM revision DAG, EBOM/MBOM roll-up, ECO release gates, and 10,000+ part SAH-BVH HLOD out-of-core assembly streaming.',
    author: 'BaroCSS',
    permissions: ['brep:read'],
    contributes: {
      actions: [
        {
          id: PLM_STREAMING_ACTION_IDS.ecoImpactAnalysis,
          label: 'Run PLM ECO Impact Analysis',
          entities: ['body', 'empty'],
          group: 'plm',
          priority: 10,
          channel: 'stable',
          execute: () => ({
            pluginId: PLM_STREAMING_PLUGIN_ID,
            capability: 'plm-eco-impact',
            ready: true,
          }),
        },
        {
          id: PLM_STREAMING_ACTION_IDS.hlodDiagnostics,
          label: 'Inspect HLOD Streaming Budget',
          entities: ['body', 'empty'],
          group: 'streaming',
          priority: 20,
          channel: 'stable',
          execute: () => ({
            pluginId: PLM_STREAMING_PLUGIN_ID,
            capability: 'assembly-streaming-hlod',
            ready: true,
          }),
        },
      ],
      views: [
        {
          id: PLM_STREAMING_VIEW_IDS.revisionVault,
          slot: 'dock',
          label: 'PLM Revision Vault',
          order: 100,
          channel: 'stable',
          load: async () => PLM_MODULE_EXPORTS,
        },
        {
          id: PLM_STREAMING_VIEW_IDS.hlodMonitor,
          slot: 'overlay',
          label: 'Assembly HLOD Monitor',
          order: 110,
          channel: 'stable',
          load: async () => STREAMING_MODULE_EXPORTS,
        },
      ],
    },
  });
}

/** Pre-validated frozen singleton `CadPluginV3` manifest for `CadPluginHostV3.register(...)`. */
export const plmStreamingPlugin: Readonly<CadPluginV3> = createPlmStreamingPlugin();
